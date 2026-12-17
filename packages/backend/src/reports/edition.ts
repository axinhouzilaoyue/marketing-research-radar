// What a daily or weekly issue carries: selected papers in a time window, computed by rule without
// model judgement. Sections come from the industry pack's categories.
import { CATEGORIES } from "@aihot/industry/taxonomy";
import { STALE_ON_DISCOVERY_MS } from "../content/materials.ts";
import { sql } from "../db.ts";

export interface ReportSectionDef { key: string; label: string }

export const SECTIONS: readonly ReportSectionDef[] = (() => {
  const seen = new Map<string, ReportSectionDef>();
  for (const category of CATEGORIES) if (!seen.has(category.section)) seen.set(category.section, { key: category.key, label: category.section });
  return [...seen.values()];
})();

const SECTION_OF: Record<string, string> = Object.fromEntries(CATEGORIES.map((category) => [category.key, category.section]));
const SECTION_KEY_OF: Record<string, string> = Object.fromEntries(
  CATEGORIES.map((category) => [category.key, SECTIONS.find((section) => section.label === category.section)!.key]),
);
const DEFAULT_SECTION = SECTIONS.find((section) => section.label === SECTION_OF.industry) ?? SECTIONS.at(-1)!;
export const sectionKeyOf = (category: string | null) => SECTION_KEY_OF[category ?? ""] ?? DEFAULT_SECTION.key;

const notHistoricalBackfill = sql`(NOT p.backfill OR (p.published_at IS NOT NULL AND p.discovered_at - p.published_at <= make_interval(secs => ${STALE_ON_DISCOVERY_MS / 1000})))`;

export interface ReportEntry {
  itemId: string;
  title: string;
  summary: string;
  sourceName: string;
  sourceUrl: string;
  sourceId: string;
  firstParty: boolean;
  role: string;
  score: number | null;
  publishedAt: string;
}

export interface Candidate extends ReportEntry {
  category: string | null;
}

export interface EditionEntry {
  entry: ReportEntry;
  category: string | null;
}

type ReportRow = {
  id: string;
  title: string;
  summary: string | null;
  url: string;
  category: string | null;
  score: number | null;
  first_party: boolean;
  timeline_at: Date;
  source_id: string;
  source_name: string;
};

const REPORT_FIELDS = sql`p.article_id AS id, p.title, p.summary, p.url, p.category, p.score,
  (s.tier = 'T1') AS first_party, p.timeline_at, s.id AS source_id, s.name AS source_name`;

/** Selected papers first seen in [start, end), each counted once at its arrival or release time. */
async function periodReports(start: Date, end: Date): Promise<ReportRow[]> {
  return sql.begin("isolation level read committed", async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('report_candidates'))`;
    return tx<ReportRow[]>`
      SELECT ${REPORT_FIELDS}
      FROM publications p JOIN sources s ON s.id = p.source_id
      WHERE p.visibility = 'public' AND p.selected AND ${notHistoricalBackfill}
        AND (
          (p.visible_after <= p.timeline_at AND p.timeline_at >= ${start} AND p.timeline_at < ${end})
          OR (p.visible_after > p.timeline_at AND p.visible_after >= ${start} AND p.visible_after < ${end})
        )
        AND p.timeline_at >= ${start}::timestamptz - interval '24 hours'`;
  });
}

function reportEntry(row: ReportRow): ReportEntry {
  return {
    itemId: row.id,
    title: row.title,
    summary: row.summary ?? "",
    sourceName: row.source_name,
    sourceUrl: row.url,
    sourceId: row.source_id,
    firstParty: row.first_party,
    role: row.first_party ? "核心期刊" : "期刊",
    score: row.score,
    publishedAt: row.timeline_at.toISOString(),
  };
}

/** Weekly candidates: every selected paper in the window once, best scored first. */
export async function candidates(start: Date, end: Date): Promise<Candidate[]> {
  const rows = await periodReports(start, end);
  return rows
    .map((row): Candidate => ({ ...reportEntry(row), category: row.category }))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.itemId.localeCompare(b.itemId));
}

/**
 * A weekly's candidates, compiled from the dailies in the period: papers carried by the dailies,
 * ranked by how prominently the dailies treated them and their score. Withdrawn papers drop out.
 */
export async function periodEntries(startDate: string, endDate: string): Promise<{ entries: Candidate[]; issues: number; hasEntries: boolean }> {
  const issues = await sql<{ key: string; content: Record<string, any> }[]>`
    SELECT key, content FROM reports WHERE kind = 'daily' AND key >= ${startDate} AND key <= ${endDate} ORDER BY key`;
  const carried = new Map<string, { days: Set<string>; lead: boolean; highlight: boolean }>();
  for (const issue of issues) {
    for (const section of issue.content.sections ?? []) {
      for (const item of section.items ?? []) {
        if (!item.itemId) continue;
        const id = String(item.itemId);
        const state = carried.get(id) ?? { days: new Set<string>(), lead: false, highlight: false };
        state.days.add(issue.key);
        state.lead ||= issue.content.leadItemId === id;
        state.highlight ||= (issue.content.highlights ?? []).includes(id);
        carried.set(id, state);
      }
    }
  }
  if (carried.size === 0) return { entries: [], issues: issues.length, hasEntries: false };
  const rows = await sql<ReportRow[]>`
    SELECT ${REPORT_FIELDS}
    FROM publications p JOIN sources s ON s.id = p.source_id
    WHERE p.article_id = ANY(${[...carried.keys()]}::text[]) AND p.visibility = 'public' AND p.eligible`;
  const entries = rows.map((row): { entry: Candidate; rank: number } => {
    const state = carried.get(row.id)!;
    const rank = (row.score ?? 0) + (state.lead ? 6 : 0) + (state.highlight ? 3 : 0) + 4 * (state.days.size - 1);
    return { entry: { ...reportEntry(row), category: row.category }, rank };
  }).sort((a, b) => b.rank - a.rank || a.entry.itemId.localeCompare(b.entry.itemId));
  return { entries: entries.map(({ entry }) => entry), issues: issues.length, hasEntries: true };
}

async function judgedReports(start: Date, end: Date): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM publications p
    WHERE p.visibility = 'public' AND p.eligible AND p.score IS NOT NULL AND ${notHistoricalBackfill}
      AND p.timeline_at >= ${start} AND p.timeline_at < ${end}`;
  return row?.n ?? 0;
}

/** The daily's selected papers for [start, end), most important first. */
export async function dailyEdition(_date: string, start: Date, end: Date): Promise<{ entries: EditionEntry[]; stats: Record<string, number> }> {
  const [selected, judged] = await Promise.all([periodReports(start, end), judgedReports(start, end)]);
  const entries = selected
    .map((row): EditionEntry => ({ entry: reportEntry(row), category: row.category }))
    .sort((a, b) => (b.entry.score ?? 0) - (a.entry.score ?? 0) || a.entry.itemId.localeCompare(b.entry.itemId));
  return {
    entries,
    stats: { judgedReports: judged, selectedReports: selected.length, events: entries.length },
  };
}
