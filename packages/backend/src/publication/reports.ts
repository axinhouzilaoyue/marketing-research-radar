// Reports through the public read layer: website DTOs, RSS issues and the v1 shapes. Only real
// reports are listed; a missing date is a 404. Withdrawn citations are marked, not shown.
import type { PeriodKind, ReportCitation, ReportDetail, ReportIndexEntry, ReportKind } from "@aihot/contracts/reports";
import type { PaperMeta } from "@aihot/contracts/site";
import { isoWeekRange } from "@aihot/contracts/time";
import { SITE, withSubject } from "@aihot/site";
import { sql } from "../db.ts";
import { isCacheNotifyConnected, matchesCacheScope, registerLocalCacheInvalidator } from "../lib/cache-notify.ts";
import { cached, type Cached } from "../lib/cache.ts";
import { proxiedImage, proxiedImageSet } from "../media/imgproxy.ts";
import { dailyUrl, itemUrl, periodUrl } from "./links.ts";
import { COVER_IMAGE_JOIN } from "./items.ts";
import { listedCondition } from "./scope.ts";
import { publicSourceName } from "./rules.ts";
import { applyDisplayToPaper, getDisplay, publicDisplay } from "../radar/settings.ts";

export type { PeriodKind, ReportKind };

export interface V1ReportLinks { aihot: string | null; original: string }
export interface V1ReportSource { id?: string; name: string }
export interface V1ReportAttribution { name: string; url: string }
export interface V1DailyItem {
  id: string | null;
  title: string;
  originalTitle?: string | null;
  summary: string;
  source: V1ReportSource;
  links: V1ReportLinks;
  paper?: PaperMeta | null;
  attribution: V1ReportAttribution;
}
export interface V1DailyFlash {
  id: string | null;
  title: string;
  originalTitle?: string | null;
  source: V1ReportSource;
  links: V1ReportLinks;
  paper?: PaperMeta | null;
  publishedAt: string;
  attribution: V1ReportAttribution;
}
export interface V1DailySection {
  label: string;
  items: V1DailyItem[];
}
export interface V1DailyReport {
  date: string;
  generatedAt: string;
  windowStart: string;
  windowEnd: string;
  links: { aihot: string };
  attribution: V1ReportAttribution;
  lead: { title: string; leadParagraph: string } | null;
  sections: V1DailySection[];
  flashes: V1DailyFlash[];
  highlights: V1DailyItem[];
}
export interface V1DailyResponse {
  schemaVersion: 1;
  report: V1DailyReport;
}
export interface V1PeriodItem {
  id: string | null;
  title: string;
  originalTitle?: string | null;
  summary: string;
  source: V1ReportSource;
  links: V1ReportLinks;
  paper?: PaperMeta | null;
  publishedAt: string | null;
  attribution: V1ReportAttribution;
}
export interface V1PeriodSection {
  label: string;
  summary: string | null;
  items: V1PeriodItem[];
}
export interface V1PeriodReport {
  week?: string;
  periodStart: string | null;
  periodEnd: string | null;
  generatedAt: string;
  windowStart: string;
  windowEnd: string;
  links: { aihot: string };
  attribution: V1ReportAttribution;
  headline: string | null;
  overview: string | null;
  sections: V1PeriodSection[];
}
export interface V1PeriodResponse {
  schemaVersion: 1;
  report: V1PeriodReport;
}

interface ReportRow {
  kind: ReportKind;
  key: string;
  window_start: Date;
  window_end: Date;
  content: Record<string, any>;
  generated_at: Date;
  issue_number?: number;
}

interface Availability {
  available: boolean;
  summary: string | null;
  firstParty: boolean;
  sourceId: string | null;
  sourceName: string | null;
  sourceUrl: string | null;
  sourceIcon: string | null;
  publishedAt: Date | null;
  paper: PaperMeta | null;
  originalTitle: string | null;
}

async function availability(ids: string[]): Promise<Map<string, Availability>> {
  const out = new Map<string, Availability>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return out;
  const display = await getDisplay();
  const rows = await sql<{
    id: string; available: boolean; summary: string | null; first_party: boolean; source_id: string; source_name: string | null;
    source_url: string | null; icon_url: string | null; at: Date | null; paper_meta: PaperMeta | null; original_title: string | null;
  }[]>`
    SELECT p.article_id AS id, (${listedCondition(new Date())}) AS available, p.summary, (s.tier = 'T1') AS first_party,
      p.source_id, s.name AS source_name, p.url AS source_url, s.icon_url,
      coalesce(p.published_at, p.discovered_at) AS at, a.paper_meta, p.original_title
    FROM publications p LEFT JOIN sources s ON s.id = p.source_id
    LEFT JOIN articles a ON a.id = p.article_id
    WHERE p.article_id = ANY(${unique}::text[])`;
  for (const r of rows) {
    out.set(r.id, {
      available: r.available,
      summary: r.summary,
      firstParty: r.first_party,
      sourceId: r.source_id,
      sourceName: r.source_name,
      sourceUrl: r.source_url,
      sourceIcon: r.icon_url,
      publishedAt: r.at,
      paper: applyDisplayToPaper(r.paper_meta, display),
      originalTitle: display.originalTitle ? r.original_title : null,
    });
  }
  return out;
}

function citationMetadata(raw: Record<string, any>, a: Availability | undefined) {
  const display = publicDisplay();
  return {
    summary: raw.summary ?? a?.summary ?? null,
    sourceName: String(a?.sourceName ?? raw.sourceName ?? raw.source?.name ?? ""),
    sourceUrl: String(raw.sourceUrl ?? raw.links?.original ?? ""),
    publishedAt: a?.publishedAt?.toISOString() ?? (raw.publishedAt ? new Date(raw.publishedAt).toISOString() : null),
    paper: a ? a.paper : applyDisplayToPaper(raw.paper ?? null, display),
    originalTitle: a?.originalTitle ?? (display.originalTitle && typeof raw.originalTitle === "string" ? raw.originalTitle : null),
  };
}

function citationFrom(raw: Record<string, any>, avail: Map<string, Availability>): ReportCitation {
  const id = raw.itemId ? String(raw.itemId) : null;
  const a = id ? avail.get(id) : undefined;
  if (id && a && !a.available) {
    return {
      itemId: id, title: String(raw.title ?? ""), summary: null, sourceName: "", sourceUrl: "", sourceIconUrl: null,
      firstParty: false, publishedAt: null, available: false,
    };
  }
  const metadata = citationMetadata(raw, a);
  const iconSrcSet = a?.sourceIcon ? proxiedImageSet(a.sourceIcon, "avatar") : null;
  return {
    itemId: id,
    title: String(raw.title ?? ""),
    ...metadata,
    sourceId: a?.sourceId ?? (typeof raw.sourceId === "string" ? raw.sourceId : null),
    sourceName: publicSourceName(metadata.sourceName),
    sourceIconUrl: a?.sourceIcon ? proxiedImage(a.sourceIcon, "avatar") : null,
    ...(iconSrcSet ? { sourceIconSrcSet: iconSrcSet } : {}),
    firstParty: a?.firstParty ?? false,
    available: true,
  };
}

function entriesOf(content: Record<string, any>, kind: ReportKind): Array<Record<string, any>> {
  return kind === "daily"
    ? (content.sections ?? []).flatMap((s: any) => s.items ?? [])
    : (content.themes ?? []).flatMap((t: any) => t.storyRefs ?? []);
}

function issueIds(content: Record<string, any>, kind: ReportKind): string[] {
  return [...entriesOf(content, kind), ...(content.flashes ?? []), ...(content.picks ?? [])]
    .map((i) => i?.itemId)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
}

const goneIn = (avail: Map<string, Availability>) => new Set([...avail].filter(([, a]) => !a.available).map(([id]) => id));
const stillPublic = (raw: Record<string, any>, avail: Map<string, Availability>) => !raw.itemId || (avail.get(raw.itemId)?.available ?? true);

function sectionSummary(section: Record<string, any>, avail: Map<string, Availability>): string | null {
  if ((section.storyRefs ?? []).some((e: Record<string, any>) => !stillPublic(e, avail))) return null;
  return typeof section.summary === "string" && section.summary ? section.summary : null;
}

function sectionItems(content: Record<string, any>, kind: ReportKind, avail: Map<string, Availability>) {
  if (kind === "daily") {
    return (content.sections ?? []).map((s: any) => ({
      ...(typeof s.key === "string" ? { key: s.key } : {}),
      label: String(s.label),
      summary: null as string | null,
      items: (s.items ?? []).map((i: Record<string, any>) => citationFrom(i, avail)),
    }));
  }
  return (content.themes ?? []).map((t: any) => ({
    ...(typeof t.key === "string" ? { key: t.key } : {}),
    label: String(t.heading),
    summary: sectionSummary(t, avail),
    items: (t.storyRefs ?? []).map((i: Record<string, any>) => citationFrom(i, avail)),
  }));
}

function periodHeadline(content: Record<string, any>): string | null {
  const text = String(content.headline ?? "");
  const issueName = text.startsWith(`${SITE.name} `) && /^周报 · /.test(text.slice(SITE.name.length + 1));
  return text && !issueName ? text : null;
}

function issueLead(content: Record<string, any>, kind: ReportKind, avail: Map<string, Availability>): { itemId: string | null; title: string; leadParagraph: string | null } | null {
  const items = entriesOf(content, kind);
  const leadId = typeof content.leadItemId === "string" ? content.leadItemId : null;
  const leadItem = leadId ? items.find((i) => i.itemId === leadId) : undefined;
  if (leadItem && stillPublic(leadItem, avail)) {
    const meta = citationMetadata(leadItem, avail.get(leadId!));
    return { itemId: leadId, title: String(leadItem.title ?? ""), leadParagraph: kind === "daily" ? meta.summary : (content.overview ?? meta.summary) };
  }
  if (kind === "daily" && content.lead?.title) {
    return { itemId: null, title: String(content.lead.title), leadParagraph: content.lead.leadParagraph ?? null };
  }
  const headline = periodHeadline(content);
  if (kind === "weekly" && headline) return { itemId: null, title: headline, leadParagraph: content.overview ?? null };
  return null;
}

async function leadCover(itemId: string) {
  const [row] = await sql<{ m: { url: string; width?: number; height?: number } }[]>`
    SELECT img.m
    FROM publications p JOIN articles a ON a.id = p.article_id
    ${COVER_IMAGE_JOIN}
    WHERE p.article_id = ${itemId} AND ${listedCondition(new Date())} AND p.body_mode <> 'summary'
    LIMIT 1`;
  if (!row) return null;
  const url = proxiedImage(row.m.url, "full");
  if (!url) return null;
  const srcSet = proxiedImageSet(row.m.url, "hero");
  return { url, ...(srcSet ? { srcSet } : {}), width: typeof row.m.width === "number" ? row.m.width : null, height: typeof row.m.height === "number" ? row.m.height : null };
}

async function neighbors(kind: ReportKind, key: string): Promise<{ prev: string | null; next: string | null }> {
  const [row] = await sql<{ prev: string | null; next: string | null }[]>`
    SELECT (SELECT key FROM reports WHERE kind = ${kind} AND key < ${key} ORDER BY key DESC LIMIT 1) AS prev,
      (SELECT key FROM reports WHERE kind = ${kind} AND key > ${key} ORDER BY key ASC LIMIT 1) AS next`;
  return { prev: row?.prev ?? null, next: row?.next ?? null };
}

export async function loadReport(kind: ReportKind, key: string): Promise<ReportDetail | null> {
  const [r] = await sql<(ReportRow & { issue_number: number })[]>`
    SELECT r.kind, r.key, r.window_start, r.window_end, r.content, r.generated_at, r.issue_number
    FROM reports r WHERE r.kind = ${kind} AND r.key = ${key}`;
  if (!r) return null;
  const c = r.content;
  const avail = await availability(issueIds(c, kind));
  const sections = sectionItems(c, kind, avail);
  const all = sections.flatMap((s) => s.items);
  const byId = new Map(all.filter((i) => i.itemId).map((i) => [i.itemId!, i]));
  const highlightIds: string[] = (c.highlights ?? []).map((h: any) => typeof h === "string" ? h : h?.itemId).filter(Boolean);
  const highlights = highlightIds.length
    ? highlightIds.flatMap((id) => byId.get(id) ?? [])
    : all.slice(0, 3);
  const flashes = (c.flashes ?? []).map((i: Record<string, any>) => citationFrom(i, avail));
  const named = issueLead(c, kind, avail);
  const leadItem = named?.itemId ? byId.get(named.itemId) : undefined;
  const cover = leadItem?.itemId && leadItem.available
    ? await leadCover(leadItem.itemId).then((picture) => picture ? { ...picture, caption: kind === "daily" ? null : leadItem.title } : null)
    : null;
  const overview = kind === "weekly" ? (typeof c.overview === "string" ? c.overview : null) : null;
  const lead = named
    ? { title: named.title, leadParagraph: (kind === "daily" ? named.leadParagraph : overview) ?? "" }
    : null;
  const [{ prev, next }] = await Promise.all([neighbors(kind, key)]);
  const text = [lead?.leadParagraph ?? "", overview ?? "", ...all.map((i) => `${i.title}${i.summary ?? ""}`)].join("");
  return {
    kind,
    key,
    issueNumber: r.issue_number,
    title: kind === "daily" ? `${withSubject("日报")} · ${key}` : String(c.title ?? `${SITE.name} 周报 · ${key}`),
    generatedAt: r.generated_at.toISOString(),
    windowStart: r.window_start.toISOString(),
    windowEnd: r.window_end.toISOString(),
    lead,
    leadItemId: leadItem?.available ? leadItem.itemId : null,
    overview,
    highlights,
    sections,
    flashes,
    cover,
    metrics: c.metrics ?? {},
    readingMinutes: Math.max(1, Math.round([...text].length / 450)),
    prev,
    next,
  };
}

async function reportIndexRows(kind: ReportKind, limit: number): Promise<ReportRow[]> {
  return sql<ReportRow[]>`
    SELECT kind, key, window_start, window_end, content, generated_at,
      coalesce(issue_number, (SELECT count(*)::int FROM reports earlier WHERE earlier.kind = r.kind AND earlier.key <= r.key)) AS issue_number
    FROM reports r WHERE kind = ${kind} ORDER BY key DESC LIMIT ${limit}`;
}

export async function listReports(kind: ReportKind, limit = 400): Promise<ReportIndexEntry[]> {
  const rows = await reportIndexRows(kind, limit);
  return rows.map((r) => ({
    key: r.key,
    issueNumber: r.issue_number ?? 0,
    title: r.content.lead?.title ?? periodHeadline(r.content) ?? null,
    count: entriesOf(r.content, kind).length,
  }));
}

const firstDailyMap = cached(async () => {
  const issues = await sql<{ key: string; content: Record<string, any> }[]>`
    SELECT key, content FROM reports WHERE kind = 'daily' ORDER BY key ASC`;
  const ids = issues.flatMap((r) => issueIds(r.content, "daily"));
  const avail = await availability(ids);
  const first = new Map<string, { key: string; lead: boolean }>();
  for (const { key, content } of issues) {
    const leadId = typeof content.leadItemId === "string" ? content.leadItemId : null;
    for (const item of [...entriesOf(content, "daily"), ...(content.flashes ?? [])]) {
      const id = item?.itemId ? String(item.itemId) : null;
      if (id && stillPublic(item, avail) && !first.has(id)) first.set(id, { key, lead: id === leadId });
    }
  }
  return first;
}, { freshMs: 5 * 60_000, maxStaleMs: 10 * 60_000, listenHealthy: isCacheNotifyConnected, requireListen: true });

export async function firstDaily(itemId: string): Promise<{ key: string; lead: boolean } | null> {
  if (isCacheNotifyConnected()) return (await firstDailyMap.get()).get(itemId) ?? null;
  const issues = await sql<{ key: string; content: Record<string, any> }[]>`
    SELECT key, content FROM reports
    WHERE kind = 'daily' AND jsonb_path_query_array(content, 'strict $.**.itemId') ? ${itemId}
    ORDER BY key`;
  for (const { key, content } of issues) {
    const leadId = typeof content.leadItemId === "string" ? content.leadItemId : null;
    if (issueIds(content, "daily").includes(itemId)) return { key, lead: leadId === itemId };
  }
  return null;
}

const indexes = new Map<ReportKind, Cached<ReportIndexEntry[]>>();
registerLocalCacheInvalidator((scope) => {
  if (matchesCacheScope(scope, ["reports", "lists"])) {
    firstDailyMap.clear();
    for (const index of indexes.values()) index.clear();
  }
});

function reportIndex(kind: ReportKind) {
  let entry = indexes.get(kind);
  if (!entry) {
    entry = cached(() => listReports(kind, 400), { freshMs: 60_000, maxStaleMs: 300_000, listenHealthy: isCacheNotifyConnected });
    indexes.set(kind, entry);
  }
  return entry.get();
}

const attribution = (url: string) => ({ name: SITE.name, url });

export async function v1Dailies(limit: number) {
  const rows = await reportIndexRows("daily", limit);
  const avail = await availability(rows.flatMap((r) => issueIds(r.content, "daily")));
  return {
    schemaVersion: 1 as const,
    count: rows.length,
    items: rows.map((row) => {
      const url = dailyUrl(row.key);
      const lead = issueLead(row.content, "daily", avail);
      return {
        date: row.key,
        generatedAt: row.generated_at.toISOString(),
        leadTitle: lead?.title ?? null,
        leadParagraph: lead?.leadParagraph ?? null,
        links: { aihot: url },
        attribution: attribution(url),
      };
    }),
  };
}

export async function dailyWithNotes(date: string | "latest"): Promise<{ body: V1DailyResponse; leadItemId: string | null } | null> {
  const [r] = date === "latest"
    ? await sql<ReportRow[]>`SELECT kind, key, window_start, window_end, content, generated_at FROM reports WHERE kind = 'daily' ORDER BY key DESC LIMIT 1`
    : await sql<ReportRow[]>`SELECT kind, key, window_start, window_end, content, generated_at FROM reports WHERE kind = 'daily' AND key = ${date}`;
  if (!r) return null;
  const c = r.content;
  const avail = await availability(issueIds(c, "daily"));
  const ok = (i: Record<string, any>) => stillPublic(i, avail);
  const metadata = (i: Record<string, any>) => citationMetadata(i, avail.get(String(i.itemId ?? "")));
  const links = (i: Record<string, any>): V1ReportLinks => ({ aihot: i.itemId ? itemUrl(i.itemId) : null, original: metadata(i).sourceUrl });
  const sourceOf = (i: Record<string, any>): V1ReportSource => {
    const id = (i.itemId ? avail.get(i.itemId)?.sourceId : null) ?? (typeof i.sourceId === "string" ? i.sourceId : null);
    return { ...(id ? { id } : {}), name: metadata(i).sourceName };
  };
  const url = dailyUrl(r.key);
  const lead = issueLead(c, "daily", avail);
  const items = (c.sections ?? []).flatMap((s: any) => s.items ?? []);
  const pick = (i: Record<string, any>): V1DailyItem => ({
    id: i.itemId ? String(i.itemId) : null,
    title: String(i.title),
    originalTitle: metadata(i).originalTitle,
    summary: String(metadata(i).summary ?? ""),
    source: sourceOf(i),
    links: links(i),
    paper: metadata(i).paper,
    attribution: attribution(i.itemId ? itemUrl(i.itemId) : url),
  });
  const named: string[] = c.highlights?.length ? c.highlights : items.slice(0, 3).map((i: any) => i.itemId);
  const highlights = named
    .map((id) => [...items, ...(c.picks ?? [])].find((i: any) => i.itemId === id))
    .filter((i): i is Record<string, any> => !!i && ok(i) && i.itemId !== lead?.itemId)
    .slice(0, 3)
    .map(pick);
  const report: V1DailyReport = {
    date: r.key,
    generatedAt: r.generated_at.toISOString(),
    windowStart: r.window_start.toISOString(),
    windowEnd: r.window_end.toISOString(),
    links: { aihot: url },
    attribution: attribution(url),
    lead: lead ? { title: lead.title, leadParagraph: lead.leadParagraph ?? "" } : null,
    sections: (c.sections ?? []).map((s: any) => ({
      label: String(s.label),
      items: (s.items ?? []).filter(ok).map(pick),
    })),
    flashes: (c.flashes ?? []).filter(ok).map((i: any): V1DailyFlash => ({
      id: i.itemId ? String(i.itemId) : null,
      title: String(i.title),
      originalTitle: metadata(i).originalTitle,
      source: sourceOf(i),
      links: links(i),
      paper: metadata(i).paper,
      publishedAt: metadata(i).publishedAt ?? r.generated_at.toISOString(),
      attribution: attribution(i.itemId ? itemUrl(i.itemId) : url),
    })),
    highlights,
  };
  return { body: { schemaVersion: 1, report }, leadItemId: lead?.itemId ?? null };
}

export async function v1Daily(date: string | "latest"): Promise<V1DailyResponse | null> {
  return (await dailyWithNotes(date))?.body ?? null;
}

export interface FeedIssue {
  key: string;
  generatedAt: Date;
  headline: string | null;
  leadParagraph: string | null;
  leadItemId: string | null;
  sections: Array<{ key?: string; label: string; items: Array<{ id: string; title: string; sourceUrl?: string | null; paper: PaperMeta | null; originalTitle: string | null }> }>;
}

export async function feedIssues(kind: ReportKind, limit: number): Promise<FeedIssue[]> {
  const rows = await sql<{ key: string; generated_at: Date; content: Record<string, any> }[]>`
    SELECT key, generated_at, content FROM reports WHERE kind = ${kind} ORDER BY key DESC LIMIT ${limit}`;
  const avail = await availability(rows.flatMap((r) => issueIds(r.content, kind)));
  return rows.map((r) => {
    const lead = issueLead(r.content, kind, avail);
    const groups: Array<{ key?: string; label: unknown; items?: Array<Record<string, any>> }> = kind === "daily"
      ? (r.content.sections ?? []).map((s: any) => ({ ...(typeof s.key === "string" ? { key: s.key } : {}), label: s.label, items: s.items }))
      : (r.content.themes ?? []).map((t: any) => ({ label: t.heading, items: t.storyRefs }));
    return {
      key: r.key,
      generatedAt: r.generated_at,
      headline: lead?.title ?? null,
      leadParagraph: lead?.leadParagraph ?? (typeof r.content.overview === "string" ? r.content.overview : null),
      leadItemId: lead?.itemId ?? null,
      sections: groups.map((g) => ({
        ...(g.key ? { key: g.key } : {}),
        label: String(g.label),
        items: (g.items ?? []).filter((i) => i.itemId && stillPublic(i, avail)).map((i) => {
          const a = avail.get(String(i.itemId));
          return { id: String(i.itemId), title: String(i.title), sourceUrl: a?.sourceUrl ?? null, paper: a?.paper ?? null, originalTitle: a?.originalTitle ?? null };
        }),
      })).filter((s) => s.items.length > 0),
    };
  });
}

function periodOf(kind: PeriodKind, key: string) {
  const range = isoWeekRange(key);
  return { ...(kind === "weekly" ? { week: key } : {}), periodStart: range?.start ?? null, periodEnd: range?.end ?? null };
}

export async function v1Periods(kind: PeriodKind, limit: number) {
  const rows = await reportIndexRows(kind, limit);
  const avail = await availability(rows.flatMap((r) => issueIds(r.content, kind)));
  const items = rows.slice(0, limit).map((row) => {
    const url = periodUrl("weekly", row.key);
    return {
      ...periodOf(kind, row.key),
      generatedAt: row.generated_at.toISOString(),
      headline: issueLead(row.content, kind, avail)?.title ?? null,
      links: { aihot: url },
      attribution: attribution(url),
    };
  });
  return { schemaVersion: 1 as const, count: items.length, items };
}

export async function v1Period(kind: PeriodKind, key: string | "latest"): Promise<V1PeriodResponse | null> {
  const [r] = key === "latest"
    ? await sql<ReportRow[]>`SELECT kind, key, window_start, window_end, content, generated_at FROM reports WHERE kind = ${kind} ORDER BY key DESC LIMIT 1`
    : await sql<ReportRow[]>`SELECT kind, key, window_start, window_end, content, generated_at FROM reports WHERE kind = ${kind} AND key = ${key}`;
  if (!r) return null;
  const c = r.content;
  const avail = await availability(issueIds(c, kind));
  const ok = (i: Record<string, any>) => stillPublic(i, avail);
  const url = periodUrl("weekly", r.key);
  const sections: V1PeriodSection[] = (c.themes ?? []).map((t: any): V1PeriodSection => ({
    label: String(t.heading),
    summary: sectionSummary(t, avail),
    items: (t.storyRefs ?? []).filter(ok).map((i: any): V1PeriodItem => {
      const a = i.itemId ? avail.get(i.itemId) : undefined;
      const metadata = citationMetadata(i, a);
      const sourceId = a?.sourceId ?? (typeof i.sourceId === "string" ? i.sourceId : null);
      return {
        id: i.itemId ? String(i.itemId) : null,
        title: String(i.title),
        originalTitle: metadata.originalTitle,
        summary: String(metadata.summary ?? ""),
        source: { ...(sourceId ? { id: sourceId } : {}), name: metadata.sourceName },
        links: { aihot: i.itemId ? itemUrl(i.itemId) : null, original: metadata.sourceUrl },
        paper: metadata.paper,
        publishedAt: metadata.publishedAt,
        attribution: attribution(i.itemId ? itemUrl(i.itemId) : url),
      };
    }),
  })).filter((s) => s.items.length > 0);
  return {
    schemaVersion: 1,
    report: {
      ...periodOf(kind, r.key),
      generatedAt: r.generated_at.toISOString(),
      windowStart: r.window_start.toISOString(),
      windowEnd: r.window_end.toISOString(),
      links: { aihot: url },
      attribution: attribution(url),
      headline: issueLead(c, kind, avail)?.title ?? null,
      overview: typeof c.overview === "string" ? c.overview : null,
      sections,
    },
  };
}
