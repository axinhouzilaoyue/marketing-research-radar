import type { PaperMeta, PaperSourceType } from "@aihot/contracts/site";
import { collapseWhitespace, stripTags } from "../lib/text.ts";

const SOURCE_TYPES = new Set<PaperSourceType>(["journal", "conference", "preprint", "industry", "policy", "other"]);

function text(value: unknown, max = 500): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const cleaned = collapseWhitespace(stripTags(String(value)));
  return cleaned ? cleaned.slice(0, max) : null;
}

function stringList(value: unknown, max = 30): string[] {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  const out: string[] = [];
  for (const entry of raw) {
    const item = text(entry, 200);
    if (item && !out.includes(item)) out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

/** Authors from Crossref objects, RSS strings, or already split arrays. */
export function parseAuthors(value: unknown): string[] {
  const out: string[] = [];
  const add = (name: string) => {
    const cleaned = collapseWhitespace(name).replace(/^[,，、;；\s]+|[,，、;；\s]+$/g, "");
    if (!cleaned || out.includes(cleaned)) return;
    out.push(cleaned.slice(0, 160));
  };
  const one = (entry: unknown) => {
    if (typeof entry === "string") {
      let cleaned = collapseWhitespace(entry);
      const emailName = /^[^\s()]+@[^\s()]+\s*\((.+)\)$/.exec(cleaned);
      if (emailName?.[1]) cleaned = collapseWhitespace(emailName[1]);
      const parts = cleaned.split(/\s*[,，、;；]\s*|\s+(?:and|&)\s+/i).filter(Boolean);
      const spaced = parts.length === 1 && /^[\p{Script=Han}]{2,4}(?:\s+[\p{Script=Han}]{2,4})+$/u.test(cleaned)
        ? cleaned.split(/\s+/)
        : parts;
      for (const part of spaced) add(part);
      return;
    }
    if (!entry || typeof entry !== "object") return;
    const author = entry as Record<string, unknown>;
    if (typeof author.name === "string") {
      add(author.name);
      return;
    }
    if (typeof author.display_name === "string") {
      add(author.display_name);
      return;
    }
    const given = text(author.given, 100);
    const family = text(author.family, 100);
    if (given || family) add([given, family].filter(Boolean).join(" "));
  };
  if (Array.isArray(value)) for (const entry of value) one(entry);
  else one(value);
  return out.slice(0, 40);
}

function sourceType(value: unknown, fallback: PaperSourceType = "other"): PaperSourceType {
  return typeof value === "string" && SOURCE_TYPES.has(value as PaperSourceType) ? value as PaperSourceType : fallback;
}

export function normalizePaperMeta(value: unknown, fallback?: Partial<PaperMeta>): PaperMeta | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fallback ? normalizePaperMeta(fallback) : null;
  const raw = value as Record<string, unknown>;
  const base = fallback ?? {};
  const merged = {
    sourceType: raw.sourceType ?? base.sourceType,
    authors: raw.authors ?? base.authors,
    journal: raw.journal ?? base.journal,
    stage: raw.stage ?? base.stage,
    doi: raw.doi ?? base.doi,
    issn: raw.issn ?? base.issn,
    volume: raw.volume ?? base.volume,
    issue: raw.issue ?? base.issue,
    pages: raw.pages ?? base.pages,
    publisher: raw.publisher ?? base.publisher,
    pdfUrl: raw.pdfUrl ?? base.pdfUrl,
    originalAbstract: raw.originalAbstract ?? base.originalAbstract,
  };
  const result: PaperMeta = {
    sourceType: sourceType(merged.sourceType),
    authors: parseAuthors(merged.authors),
    journal: text(merged.journal, 300),
    stage: text(merged.stage, 80),
    doi: text(merged.doi, 200)?.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "") ?? null,
    issn: stringList(merged.issn, 10).map((v) => v.replace(/[^0-9Xx-]/g, "")).filter(Boolean),
    volume: text(merged.volume, 40),
    issue: text(merged.issue, 40),
    pages: text(merged.pages, 80),
    publisher: text(merged.publisher, 200),
    pdfUrl: /^https?:\/\//i.test(String(merged.pdfUrl ?? "")) ? String(merged.pdfUrl) : null,
    originalAbstract: text(merged.originalAbstract, 8000),
  };
  return result;
}

export function academicMetaFromConfig(config: Record<string, unknown>): Partial<PaperMeta> | null {
  const raw = config.academicMeta;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  return normalizePaperMeta({
    sourceType: r.sourceType ?? "journal",
    journal: r.journal,
    stage: r.stage,
    authors: r.authors,
  });
}

function firstString(item: Record<string, unknown>, key: string): string | null {
  const value = item[key];
  if (Array.isArray(value)) return text(value.find((v) => typeof v === "string" || typeof v === "number"));
  return text(value);
}

function crossrefPublished(item: Record<string, unknown>): { publishedAt: Date | null; publicationTime: string | null } {
  for (const key of ["published-online", "published-print", "published", "issued", "created"]) {
    const part = item[key];
    if (!part || typeof part !== "object") continue;
    const p = part as Record<string, unknown>;
    const dateTime = text(p["date-time"], 40);
    if (dateTime) {
      const d = new Date(dateTime);
      if (Number.isFinite(d.getTime())) return { publishedAt: d, publicationTime: dateTime.slice(0, 10) };
    }
    const dateParts = p["date-parts"];
    const first = Array.isArray(dateParts) ? dateParts[0] : null;
    if (!Array.isArray(first) || !first.length) continue;
    const [year, month = 1, day = 1] = first.map(Number);
    if (!Number.isInteger(year) || year < 1900) continue;
    const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const d = new Date(`${iso}T00:00:00Z`);
    if (Number.isFinite(d.getTime())) return { publishedAt: d, publicationTime: iso };
  }
  return { publishedAt: null, publicationTime: null };
}

export interface CrossrefPaper {
  paperMeta: PaperMeta;
  publishedAt: Date | null;
  publicationTime: string | null;
}

/** Crossref `message.items[]` entry → bibliographic metadata. */
export function fromCrossref(item: unknown): CrossrefPaper | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const r = item as Record<string, unknown>;
  const type = text(r.type, 60);
  const authors = parseAuthors(r.author);
  const journal = firstString(r, "container-title") ?? firstString(r, "short-container-title");
  const doi = text(r.DOI, 200)?.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "") ?? null;
  const title = firstString(r, "title");
  if (!title || !doi) return null;
  const links = Array.isArray(r.link) ? r.link as Array<Record<string, unknown>> : [];
  const pdfUrl = links.find((l) => {
    const url = typeof l.URL === "string" ? l.URL : "";
    return /^https?:\/\//i.test(url) && (/pdf/i.test(String(l["content-type"] ?? "")) || /\.pdf(?:$|[?#])/i.test(url));
  })?.["URL"];
  const published = crossrefPublished(r);
  const hasPrint = !!r["published-print"];
  const hasOnline = !!r["published-online"];
  const stage = type === "posted-content"
    ? "预印本"
    : hasOnline && !hasPrint
      ? "在线优先"
      : type === "proceedings-article"
        ? "会议论文"
        : "正式发表";
  const paperMeta = normalizePaperMeta({
    sourceType: type === "proceedings-article" ? "conference" : type === "posted-content" ? "preprint" : "journal",
    authors,
    journal: journal ?? undefined,
    stage,
    doi,
    issn: stringList(r.ISSN, 10),
    volume: r.volume,
    issue: r.issue,
    pages: r.page,
    publisher: r.publisher,
    pdfUrl: typeof pdfUrl === "string" ? pdfUrl : null,
    originalAbstract: r.abstract,
  });
  return paperMeta ? { paperMeta, publishedAt: published.publishedAt, publicationTime: published.publicationTime } : null;
}

/** The author and journal a source itself declares, for RSS and HTML journals. */
export function mergePaperMeta(input: unknown, fallback?: Partial<PaperMeta>): PaperMeta | null {
  if (!fallback) return normalizePaperMeta(input);
  const normalized = normalizePaperMeta(input);
  if (!normalized) return normalizePaperMeta(fallback);
  return normalizePaperMeta({
    ...fallback,
    ...normalized,
    authors: normalized.authors.length ? normalized.authors : fallback.authors,
    journal: normalized.journal ?? fallback.journal,
    stage: normalized.stage ?? fallback.stage,
    sourceType: normalized.sourceType !== "other" ? normalized.sourceType : fallback.sourceType,
  });
}
