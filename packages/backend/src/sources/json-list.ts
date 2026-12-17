// JSON sources: plain JSON APIs, JSON embedded in HTML (script tags, window variables).
import { load } from "cheerio";
import { credential } from "../config.ts";
import { languageHeaders, requireOk } from "../lib/http-fetch.ts";
import { JINA_PREFIX, jinaRead } from "../providers/jina.ts";
import { fetchConditionalListing, fetchListing, type ListingRead, type ListingValidator } from "./listing-fetch.ts";
import { collapseWhitespace, stripTags } from "../lib/text.ts";
import { readPublicationDate, type PublicationDate } from "./dates.ts";
import { FetchError, type Candidate, type SourceRow } from "./types.ts";
import { fromCrossref, parseAuthors } from "../radar/paper-meta.ts";
import { normalizeCrossrefLookback } from "./crossref-journal.ts";
import { setTimeout as delay } from "node:timers/promises";

let crossrefTail: Promise<void> = Promise.resolve();
let crossrefNextStart = 0;
const CROSSREF_MIN_INTERVAL_MS = 1000;
const CROSSREF_MAX_ATTEMPTS = 4;

function isCrossrefUrl(input: string): boolean {
  try {
    return new URL(input).hostname === "api.crossref.org";
  } catch {
    return false;
  }
}

function retryAfterMs(headers: Headers, attempt: number): number {
  const raw = headers.get("retry-after")?.trim();
  if (raw) {
    if (/^\d+$/.test(raw)) return Math.min(30_000, Math.max(1_000, Number(raw) * 1000));
    const at = Date.parse(raw);
    if (Number.isFinite(at)) return Math.min(30_000, Math.max(1_000, at - Date.now()));
  }
  return Math.min(30_000, 1000 * 2 ** attempt);
}

/**
 * Crossref asks public API clients to keep one request in flight and at least a second between
 * requests. Holding the slot through the request (and any 429 backoff) bounds concurrency too.
 */
async function withCrossrefPace<T>(input: string, task: () => Promise<T>): Promise<T> {
  if (!isCrossrefUrl(input)) return task();
  const previous = crossrefTail;
  let release!: () => void;
  crossrefTail = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    const wait = crossrefNextStart - Date.now();
    if (wait > 0) await delay(wait);
    return await task();
  } finally {
    crossrefNextStart = Date.now() + CROSSREF_MIN_INTERVAL_MS;
    release();
  }
}

async function fetchCrossrefJson(url: string, headers: Record<string, string>): Promise<unknown> {
  for (let attempt = 0; attempt < CROSSREF_MAX_ATTEMPTS; attempt += 1) {
    const res = await fetchListing(url, {
      redirectPolicy: "same-origin",
      method: "GET",
      headers,
      timeoutMs: 25_000,
    });
    if (res.status === 429 && attempt < CROSSREF_MAX_ATTEMPTS - 1) {
      await delay(retryAfterMs(res.headers, attempt));
      continue;
    }
    return JSON.parse(requireOk(res).text());
  }
  throw new FetchError("Crossref rate limited");
}

export function getPath(obj: unknown, path: string): unknown {
  if (!path) return obj;
  let cur: unknown = obj;
  for (const seg of path.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur) && /^\d+$/.test(seg)) cur = cur[Number(seg)];
    else if (typeof cur === "object") cur = (cur as Record<string, unknown>)[seg];
    else return undefined;
  }
  return cur;
}

function firstString(obj: unknown, paths: string[] | undefined): string | null {
  for (const p of paths ?? []) {
    const v = getPath(obj, p);
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return null;
}

function firstAuthors(obj: unknown, paths: string[] | undefined): string[] {
  for (const path of paths ?? []) {
    const authors = parseAuthors(getPath(obj, path));
    if (authors.length) return authors;
  }
  return [];
}

/**
 * `{since}` / `{until}` style date placeholders in a JSON endpoint URL. A first import widens negative
 * offsets to `_aihot.initialBackfillMonths`, so APIs such as Crossref return archive entries instead of
 * only the normal polling window.
 */
export function resolveUrlDateVars(
  template: string,
  config: Record<string, unknown>,
  now = new Date(),
  opts: { firstImport?: boolean } = {},
): string {
  const vars = config.urlDateVars;
  if (!vars || typeof vars !== "object" || Array.isArray(vars)) return template;
  const months = opts.firstImport ? Number((config._aihot as Record<string, unknown> | undefined)?.initialBackfillMonths ?? 0) : 0;
  const backfillDays = Number.isFinite(months) && months > 0 ? Math.ceil(months * 30) : 0;
  return template.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (match, name: string) => {
    const spec = (vars as Record<string, unknown>)[name];
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) return match;
    const rawOffset = Number((spec as Record<string, unknown>).offsetDays ?? 0);
    const offsetDays = Number.isInteger(rawOffset)
      ? (backfillDays && rawOffset < 0 ? Math.min(rawOffset, -backfillDays) : rawOffset)
      : rawOffset;
    if (!Number.isInteger(offsetDays)) return match;
    return new Date(now.getTime() + offsetDays * 86_400_000).toISOString().slice(0, 10);
  });
}

/** "{path}" → encoded value, "{raw:path}" → raw value. Returns null when a referenced value is missing. */
export function renderTemplate(template: string, item: unknown): string | null {
  let missing = false;
  const out = template.replace(/\{(raw:)?([^}]+)\}/g, (_m, raw: string | undefined, path: string) => {
    const v = getPath(item, path);
    if (v === undefined || v === null || v === "") {
      missing = true;
      return "";
    }
    return raw ? String(v) : encodeURIComponent(String(v)).replace(/%2F/g, "/");
  });
  return missing ? null : out;
}

/** Calendar days and exact epoch/ISO times preserve the source's stated precision. */
export function toDate(v: unknown, unit: string | undefined, utcOffset: string | undefined): PublicationDate {
  const unknown = { publishedAt: null, publicationTime: null };
  if (v === null || v === undefined || v === "") return unknown;
  let text: string;
  try { text = String(v).trim(); } catch { return unknown; }
  if (unit === "epoch_ms" || unit === "epoch_s") {
    const date = new Date(Number(text) * (unit === "epoch_s" ? 1000 : 1));
    return Number.isFinite(date.getTime()) ? { publishedAt: date, publicationTime: date.toISOString() } : unknown;
  }
  if (unit === "yyyymmdd") {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
    return m ? readPublicationDate(`${m[1]}-${m[2]}-${m[3]}`, utcOffset) : unknown;
  }
  return readPublicationDate(text, utcOffset);
}

function findKey(obj: unknown, key: string, depth = 0): unknown {
  if (depth > 12 || obj === null || typeof obj !== "object") return undefined;
  if (!Array.isArray(obj) && key in (obj as Record<string, unknown>)) {
    const v = (obj as Record<string, unknown>)[key];
    if (Array.isArray(v)) return v;
  }
  for (const v of Object.values(obj as Record<string, unknown>)) {
    const found = findKey(v, key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Where the object or array literal starting at `start` ends (exclusive), skipping brackets inside strings; -1 when it does not. */
function literalEnd(text: string, start: number): number {
  let depth = 0, inStr: string | null = null, esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") inStr = ch;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function embeddedJson(html: string, source: SourceRow): unknown {
  const mode = source.config.mode;
  if (mode === "html_window_var") {
    const name = String(source.config.windowVar);
    const re = new RegExp(`(?:window\\.)?${name.replace(/[$]/g, "\\$")}\\s*=\\s*`);
    const m = re.exec(html);
    if (!m) throw new FetchError(`window.${name} not found`);
    const start = m.index + m[0].length;
    const end = literalEnd(html, start);
    if (end > 0) return JSON.parse(html.slice(start, end));
    throw new FetchError(`window.${name} not terminated`);
  }
  // html_json_key: a JSON array can be named by its script's ID or by a key in the payload.
  const key = String(source.config.jsonKey);
  for (const m of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = m[1]!.trim();
    if (body.startsWith("[")) {
      const script = load(m[0])("script[type='application/json']");
      if (script.attr("id") === key) return { [key]: JSON.parse(body) };
    }
    // Flight payloads carry the key escaped inside a string (\"items\").
    if (!body.includes(`"${key}"`) && !body.includes(`\\"${key}\\"`)) continue;
    const candidates = [body, body.replace(/^[^{[]*/, "").replace(/;?\s*$/, "")];
    for (const c of candidates) {
      try {
        const parsed = JSON.parse(c);
        const found = findKey(parsed, key);
        if (found) return { [key]: found };
      } catch {
        // Next.js flight payloads: self.__next_f.push([1,"..."])
      }
    }
    const flight = /"((?:[^"\\]|\\.)*)"\]\)\s*$/.exec(body);
    if (flight) {
      try {
        const decoded = JSON.parse(`"${flight[1]}"`) as string;
        // The key's own array, up to its matching bracket: its items may hold arrays of their own.
        const at = new RegExp(`"${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s*:\\s*\\[`).exec(decoded);
        const start = at ? at.index + at[0].length - 1 : -1;
        const end = start < 0 ? -1 : literalEnd(decoded, start);
        if (end > 0) return { [key]: JSON.parse(decoded.slice(start, end)) };
      } catch {
        // keep scanning
      }
    }
  }
  throw new FetchError(`embedded key ${key} not found`);
}

/** The keys an operator needs at the layer where a path stopped. */
function keyList(obj: unknown): string {
  return Object.keys(obj as object).slice(0, 8).join(", ") || "none";
}

/** The deepest layer a path still reached: a wrong path and a field the upstream moved differ exactly here. */
function stoppedAt(data: unknown, path: string): string {
  let cur: unknown = data;
  let at = "(root)";
  for (const seg of path.split(".")) {
    if (cur === null || typeof cur !== "object") break;
    const next = Array.isArray(cur) && /^\d+$/.test(seg) ? cur[Number(seg)] : (cur as Record<string, unknown>)[seg];
    if (next === undefined) return `${at} (keys: ${keyList(cur)})`;
    cur = next;
    at = at === "(root)" ? seg : `${at}.${seg}`;
  }
  // A layer that is null or a scalar has no keys to list: failure envelopes often answer "data": null.
  return cur !== null && typeof cur === "object" ? `${at} (keys: ${keyList(cur)})` : `${at} (${cur === null ? "null" : `a ${typeof cur}`})`;
}

/** Failure envelopes answer 200 with the reason in a string field; a body without one still shows its keys. */
function upstreamReason(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  for (const key of ["message", "msg", "error"]) {
    const v = (data as Record<string, unknown>)[key];
    if (typeof v === "string" && v.trim()) return collapseWhitespace(v).slice(0, 120);
  }
  return null;
}

/** What an items path found instead of an array, where it stopped, and what the API itself said. */
function notAnArray(data: unknown, items: unknown, path: string | undefined): string {
  const found = items === undefined ? `nothing at ${stoppedAt(data, path ?? "")}`
    : items === null ? "null"
    : typeof items === "object" ? `an object with keys ${keyList(items)}`
    : `a ${typeof items}`;
  const reason = upstreamReason(data);
  return `items path ${path ?? "(root)"} did not resolve to an array: found ${found}${reason ? `; upstream said: ${reason}` : ""}`;
}

async function postJsonBody(url: string, body: unknown, headers: Record<string, string>): Promise<unknown> {
  const res = requireOk(await fetchListing(url, {
    redirectPolicy: "same-origin",
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
    timeoutMs: 25_000,
  }));
  try {
    return JSON.parse(res.text());
  } catch {
    throw new FetchError("response is not JSON");
  }
}

const CQVIP_MAX_BACKFILL_ISSUES = 24;

function cqvipIssueIds(response: unknown): string[] {
  const issues = getPath(response, "data");
  if (!Array.isArray(issues)) throw new FetchError(notAnArray(response, issues, "data"));
  const rows = issues.flatMap((issue) => {
    const id = getPath(issue, "id");
    if (typeof id !== "string" && typeof id !== "number") return [];
    const rawName = getPath(issue, "name");
    const number = typeof rawName === "string" || typeof rawName === "number" ? Number(rawName) : NaN;
    return [{ id: String(id), number: Number.isFinite(number) ? number : null }];
  });
  if (rows.every((row) => row.number !== null)) rows.sort((a, b) => b.number! - a.number!);
  return rows.map((row) => row.id);
}

/**
 * CQVIP's public OA API orders a journal's complete archive arbitrarily. Normal polls read the latest
 * issues; the first import follows `initialBackfillMonths` across issues, using article dates to stop
 * once the window is covered.
 */
async function readCqvipIssues(source: SourceRow, headers: Record<string, string>, firstImport: boolean): Promise<unknown[]> {
  const c = source.config;
  const journalId = String(c.journalId ?? "").trim();
  const endpoint = String(c.url ?? "");
  if (!journalId) throw new FetchError("cqvip: journalId missing");
  if (!/^https?:\/\//i.test(endpoint)) throw new FetchError("cqvip: url missing");
  const base = endpoint.replace(/[^/]+(?:\?.*)?$/, "");
  const issueCount = Math.min(4, Math.max(1, Number(c.issueCount) || 2));
  const backfillMonths = firstImport ? Number(c._aihot?.initialBackfillMonths ?? 12) : 0;
  const backfillDays = Number.isFinite(backfillMonths) && backfillMonths > 0 ? Math.ceil(backfillMonths * 30) : 0;
  const cutoffMs = backfillDays ? Date.now() - backfillDays * 86_400_000 : null;
  const issueLimit = firstImport ? CQVIP_MAX_BACKFILL_ISSUES : issueCount;
  const yearLimit = firstImport ? Math.min(6, Math.max(2, Math.ceil((backfillMonths || 12) / 12) + 1)) : 2;
  const yearsResponse = await postJsonBody(`${base}getYears`, { id: journalId }, headers);
  const rawYears = getPath(yearsResponse, "data");
  if (!Array.isArray(rawYears)) throw new FetchError(notAnArray(yearsResponse, rawYears, "data"));
  const years = rawYears.map(String).filter((year) => /^\d{4}$/.test(year))
    .sort((a, b) => Number(b) - Number(a)).slice(0, yearLimit);
  const issueIds: string[] = [];
  for (const year of years) {
    const issuesResponse = await postJsonBody(`${base}getNums`, { id: journalId, year }, headers);
    issueIds.push(...cqvipIssueIds(issuesResponse));
    if (issueIds.length >= issueLimit) break;
  }
  if (!issueIds.length) throw new FetchError("cqvip: no published issues found");
  const selected = [...new Set(issueIds)].slice(0, issueLimit);
  const rows: unknown[] = [];
  for (const bookId of selected) {
    const response = await postJsonBody(endpoint, {
      journalId,
      page: 1,
      size: 100,
      noLoad: false,
      bookId,
    }, headers);
    const page = getPath(response, "data.rows");
    if (!Array.isArray(page)) throw new FetchError(notAnArray(response, page, "data.rows"));
    rows.push(...page);
    if (cutoffMs !== null) {
      const dates = page
        .map((row) => toDate(getPath(row, c.publishedAtPath), c.publishedAtUnit, c.publishedAtUtcOffset).publishedAt?.getTime() ?? null)
        .filter((value): value is number => value !== null);
      if (dates.length && Math.max(...dates) < cutoffMs) break;
    }
  }
  return rows;
}

/** Crossref supports offset paging with publication sorting; cursor paging does not allow that sort. */
async function readCrossrefPages(
  c: Record<string, any>,
  headers: Record<string, string>,
  firstImport: boolean,
): Promise<unknown[]> {
  const base = resolveUrlDateVars(String(c.url ?? ""), normalizeCrossrefLookback(c), new Date(), { firstImport });
  const rows = Math.min(100, Math.max(1, Number(new URL(base).searchParams.get("rows")) || 100));
  const items: unknown[] = [];
  for (let page = 0; page < 10; page += 1) {
    const url = new URL(base);
    url.searchParams.set("offset", String(page * rows));
    const data = await withCrossrefPace(url.toString(), () => fetchCrossrefJson(url.toString(), headers)) as {
      message?: { items?: unknown[]; "total-results"?: number };
    };
    const pageItems = data.message?.items;
    if (!Array.isArray(pageItems)) throw new FetchError("Crossref response has no message.items");
    items.push(...pageItems);
    const total = Number(data.message?.["total-results"] ?? 0);
    if (pageItems.length === 0 || pageItems.length < rows || (total > 0 && items.length >= total)) break;
  }
  return items;
}

export async function readJsonList(source: SourceRow, opts: { force?: boolean; firstImport?: boolean } = {}): Promise<ListingRead> {
  const c = source.config;
  const crossref = c.paperMetaFormat === "crossref";
  const headers: Record<string, string> = { accept: "application/json, text/html;q=0.9", ...languageHeaders(c.acceptLanguage), ...(c.headers ?? {}) };
  let validator: ListingValidator | null = null;
  let items: unknown[];
  if (crossref) {
    items = await readCrossrefPages(c, headers, opts.firstImport === true);
  } else if (c.adapter === "cqvip_journal") {
    items = await readCqvipIssues(source, headers, opts.firstImport === true);
  } else {
    const url = resolveUrlDateVars(String(c.url ?? ""), c, new Date(), { firstImport: opts.firstImport });
    if (/^https:\/\/api\.github\.com\//.test(url)) {
      const token = credential("collectors", "GITHUB_TOKEN");
      if (token) headers.authorization = `Bearer ${token}`;
    }
    const embedded = c.mode === "html_json_key" || c.mode === "html_window_var";
    const method = String(c.method ?? "GET").toUpperCase();
    let text: string;
    // A page that blocks our addresses can be read through Jina's rendered HTML, which keeps its scripts.
    if (embedded && url.startsWith(JINA_PREFIX)) {
      text = (await jinaRead(url.slice(JINA_PREFIX.length), { purpose: "source_listing", subject: `source:${source.id}`, format: "html", removeSelector: "style,svg", perRead: true })).markdown;
    } else if (!url.startsWith(JINA_PREFIX) && method === "GET" && !c.bodyJson) {
      const cond = await withCrossrefPace(url, () => fetchConditionalListing(url, source, headers, {
        force: opts.force,
        cursorKey: "listing",
        redirectPolicy: "same-origin",
        method,
        timeoutMs: 25_000,
      }));
      validator = cond.validator;
      if (cond.notModified) return { candidates: [], validator, notModified: true };
      text = requireOk(cond.res).text();
    } else {
      text = requireOk(await withCrossrefPace(url, () => fetchListing(url, {
        redirectPolicy: "same-origin",
        method: c.method ?? "GET",
        headers: c.bodyJson ? { ...headers, "content-type": "application/json" } : headers,
        body: c.bodyJson ? JSON.stringify(c.bodyJson) : undefined,
        timeoutMs: 25_000,
      }))).text();
    }
    let data: unknown;
    if (embedded) data = embeddedJson(text, source);
    else {
      try {
        data = JSON.parse(text);
      } catch {
        throw new FetchError("response is not JSON");
      }
    }
    const itemsPath = c.itemsPath || c.jsonKey || undefined;
    let resolved = itemsPath ? getPath(data, itemsPath) : data;
    if (c.itemsObjectValues && resolved && typeof resolved === "object" && !Array.isArray(resolved)) resolved = Object.values(resolved);
    if (!Array.isArray(resolved)) throw new FetchError(notAnArray(data, resolved, itemsPath));
    items = resolved;
  }

  const out: Candidate[] = [];
  const titlePaths = c.titlePaths ?? (crossref ? ["title.0"] : undefined);
  const summaryPaths = c.summaryPaths ?? (crossref ? ["abstract"] : undefined);
  for (const item of items) {
    if (c.requireBoolean && getPath(item, c.requireBoolean.path) !== c.requireBoolean.equals) continue;
    if (c.minNumeric && !(Number(getPath(item, c.minNumeric.path)) >= Number(c.minNumeric.min))) continue;
    const crossrefPaper = crossref ? fromCrossref(item) : null;
    if (crossref) {
      const itemType = getPath(item, "type");
      if (typeof itemType === "string" && !["journal-article", "proceedings-article", "posted-content"].includes(itemType)) continue;
      if (!crossrefPaper) continue;
      if (c.requireAuthors !== false && !crossrefPaper.paperMeta.authors.length) continue;
    }
    const title = firstString(item, titlePaths);
    const linkedUrl = c.urlTemplate && renderTemplate(c.urlTemplate, item);
    const url = linkedUrl || (c.urlTemplateFallback && renderTemplate(c.urlTemplateFallback, item));
    if (!title || !url) continue;
    const externalId = c.externalIdPath ? getPath(item, c.externalIdPath) : null;
    const authors = firstAuthors(item, c.authorPaths);
    const summary = firstString(item, summaryPaths) ?? crossrefPaper?.paperMeta.originalAbstract ?? null;
    const summaryIsBody = !c.detail?.bodyUrlSuffix && c.summaryIsBody === true && !!summary;
    const skipPage = c.skipPageExtraction === true || crossref;
    const date = crossrefPaper && crossrefPaper.publishedAt
      ? { publishedAt: crossrefPaper.publishedAt, publicationTime: crossrefPaper.publicationTime }
      : toDate(getPath(item, c.publishedAtPath), c.publishedAtUnit, c.publishedAtUtcOffset);
    const paperMeta = crossrefPaper?.paperMeta ?? null;
    out.push({
      url,
      title: collapseWhitespace(stripTags(title)),
      author: authors.length ? authors.join(", ") : (paperMeta?.authors.length ? paperMeta.authors.join(", ") : null),
      paperMeta,
      ...date,
      ...(!linkedUrl && c.publishedAtForFallbackUrl === true && date.publishedAt ? { listingDatesOriginal: true } : {}),
      excerpt: summary ? collapseWhitespace(stripTags(summary)).slice(0, 2000) : null,
      bodyText: summaryIsBody ? stripTags(summary!) : null,
      bodyStatus: summaryIsBody ? "ok" : skipPage ? "none" : "pending",
      raw: { externalId: externalId ?? paperMeta?.doi ?? null, paperMeta },
    });
  }
  if (!crossref && items.length > 0 && out.length === 0 && !c.requireBoolean && !c.minNumeric) throw new FetchError("no items mapped (check title/url paths)");
  return { candidates: out, validator, notModified: false };
}

export async function fetchJsonList(source: SourceRow): Promise<Candidate[]> {
  return (await readJsonList(source, { force: true })).candidates;
}
