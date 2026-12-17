// Best-effort abstract enrichment for Crossref records whose metadata omits `abstract`.
// OpenAlex is free and returns abstracts as an inverted index; failures never fail collection.
import { credential } from "../config.ts";
import { guardedFetch, requireOk } from "../lib/http-fetch.ts";
import { collapseWhitespace } from "../lib/text.ts";
import { setTimeout as delay } from "node:timers/promises";
import type { Candidate } from "./types.ts";

const OPENALEX_WORKS = "https://api.openalex.org/works";
const BATCH_SIZE = 50;
const MAX_ABSTRACT_CHARS = 8000;
const MAX_ATTEMPTS = 3;
const MIN_INTERVAL_MS = 200;
let lastRequestAt = 0;

function retryDelayMs(headers: Headers, attempt: number): number {
  const raw = headers.get("retry-after")?.trim();
  if (raw) {
    if (/^\d+$/.test(raw)) return Math.min(30_000, Math.max(500, Number(raw) * 1000));
    const at = Date.parse(raw);
    if (Number.isFinite(at)) return Math.min(30_000, Math.max(500, at - Date.now()));
  }
  return Math.min(30_000, 1000 * 2 ** attempt);
}

function doiKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const key = value.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "").toLowerCase();
  return key || null;
}

function reconstructAbstract(index: unknown): string {
  if (!index || typeof index !== "object" || Array.isArray(index)) return "";
  const entries: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(index as Record<string, unknown>)) {
    if (!Array.isArray(positions)) continue;
    for (const raw of positions) {
      const pos = Number(raw);
      if (Number.isInteger(pos) && pos >= 0) entries.push([pos, word]);
    }
  }
  if (entries.length === 0) return "";
  entries.sort((a, b) => a[0] - b[0]);
  return collapseWhitespace(entries.map(([, word]) => word).join(" "));
}

async function fetchOpenAlexBatch(url: string): Promise<unknown> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const res = await guardedFetch(url, {
      timeoutMs: 25_000,
      maxBytes: 3 * 1024 * 1024,
      headers: { accept: "application/json", "user-agent": "MarketingResearchRadar/1.0" },
    });
    if ((res.status === 429 || res.status === 503) && attempt < MAX_ATTEMPTS - 1) {
      await delay(retryDelayMs(res.headers, attempt));
      continue;
    }
    return JSON.parse(requireOk(res).text());
  }
  throw new Error("OpenAlex request failed");
}

async function fetchOpenAlexAbstracts(dois: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (let offset = 0; offset < dois.length; offset += BATCH_SIZE) {
    const batch = dois.slice(offset, offset + BATCH_SIZE);
    const url = new URL(OPENALEX_WORKS);
    url.searchParams.set("filter", `doi:${batch.join("|")}`);
    url.searchParams.set("per-page", String(BATCH_SIZE));
    url.searchParams.set("select", "doi,abstract_inverted_index");
    const apiKey = credential("collectors", "OPENALEX_API_KEY");
    if (apiKey) url.searchParams.set("api_key", apiKey);
    try {
      const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
      if (wait > 0) await delay(wait);
      lastRequestAt = Date.now();
      const data = await fetchOpenAlexBatch(url.toString()) as {
        results?: Array<{ doi?: string; abstract_inverted_index?: unknown }>;
      };
      for (const work of data.results ?? []) {
        const key = doiKey(work.doi);
        const abstract = reconstructAbstract(work.abstract_inverted_index);
        if (key && abstract.length >= 80) found.set(key, abstract.slice(0, MAX_ABSTRACT_CHARS));
      }
    } catch {
      // Enrichment is best-effort; leave the article title-only rather than failing the source run.
    }
  }
  return found;
}

/** Fill missing Crossref abstracts from OpenAlex in place; returns how many candidates were enriched. */
export async function enrichCrossrefAbstracts(candidates: Candidate[]): Promise<number> {
  const missing: Array<{ candidate: Candidate; doi: string }> = [];
  for (const candidate of candidates) {
    if (candidate.excerpt?.trim() || candidate.paperMeta?.originalAbstract?.trim()) continue;
    const doi = doiKey(candidate.paperMeta?.doi);
    if (doi) missing.push({ candidate, doi });
  }
  if (missing.length === 0) return 0;
  const abstracts = await fetchOpenAlexAbstracts([...new Set(missing.map((entry) => entry.doi))]);
  let enriched = 0;
  for (const { candidate, doi } of missing) {
    const abstract = abstracts.get(doi);
    if (!abstract) continue;
    candidate.excerpt = abstract.slice(0, 2000);
    if (candidate.paperMeta) candidate.paperMeta = { ...candidate.paperMeta, originalAbstract: abstract };
    enriched += 1;
  }
  return enriched;
}
