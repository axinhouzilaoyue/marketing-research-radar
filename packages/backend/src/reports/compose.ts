// Daily and weekly reports. Windows are Beijing calendar based and written into the report; missed
// schedule points are caught up; regeneration creates a revision. A daily is computed by rule; a
// weekly is compiled from its dailies and a model only writes its overview and section introductions.
import { z } from "zod";
import { EDITION_TIMES, REPORTS, SITE } from "@aihot/site";
import { PLAIN_TERMS } from "@aihot/industry/taxonomy";
import { promptText, promptVersion } from "./prompts.ts";
import type { ReportKind } from "@aihot/contracts/reports";
import { addDays, beijingAt, beijingDate, beijingTime, isoWeekLabel, isoWeekRange } from "@aihot/contracts/time";
import { sql } from "../db.ts";
import { logError } from "../lib/log-error.ts";
import { chatJson } from "../providers/llm.ts";
import { completeReceipt } from "../providers/receipts.ts";
import { shutdownSignal } from "../lib/shutdown.ts";
import { emit } from "../modules.ts";
import { dailyEdition, periodEntries, sectionKeyOf, SECTIONS, type Candidate } from "./edition.ts";

export const REPORT_VERSION = promptVersion("report-period", "report-period-sections", "report-period-no-sections");

export function dailyMetrics(main: Array<{ entry: { sourceId: string } }>) {
  return {
    totalEvents: main.length,
    sourcesCount: new Set(main.map((e) => e.entry.sourceId)).size,
  };
}

async function savedReport(kind: ReportKind, key: string) {
  const [row] = await sql<{ entries: number }[]>`
    SELECT coalesce(CASE WHEN kind = 'daily' THEN (content->'metrics'->>'totalEvents')::int ELSE jsonb_array_length(content->'storyOrder') END, 0) AS entries
    FROM reports WHERE kind = ${kind} AND key = ${key}`;
  return row;
}

/** Without a reason (scheduled run) only a missing issue is written; with a reason the issue is replaced. */
async function saveReport(kind: ReportKind, key: string, start: Date, end: Date, content: Record<string, unknown>, reason: string | undefined, receiptIds: number[]): Promise<boolean> {
  return sql.begin(async (tx) => {
    const insert = async () => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`report_issue_number:${kind}`}))`;
      const [next] = await tx<{ n: number }[]>`
        SELECT (greatest(coalesce(max(issue_number), 0), count(*)::int) + 1)::int AS n FROM reports WHERE kind = ${kind}`;
      return (await tx`INSERT INTO reports (kind, key, issue_number, window_start, window_end, content, generated_at)
        VALUES (${kind}, ${key}, ${next!.n}, ${start}, ${end}, ${tx.json(content as never)}, now()) ON CONFLICT (kind, key) DO NOTHING`).count > 0;
    };
    let written: boolean;
    if (reason === undefined) written = await insert();
    else {
      const [existing] = await tx<{ id: number; revision: number; content: unknown; generated_at: Date }[]>`
        SELECT id, revision, content, generated_at FROM reports WHERE kind = ${kind} AND key = ${key} FOR UPDATE`;
      if (existing) {
        await tx`INSERT INTO report_revisions (report_id, revision, content, generated_at, reason)
                 VALUES (${existing.id}, ${existing.revision}, ${tx.json(existing.content as never)}, ${existing.generated_at}, ${reason}) ON CONFLICT DO NOTHING`;
        await tx`UPDATE reports SET content = ${tx.json(content as never)}, window_start = ${start}, window_end = ${end}, generated_at = now(),
                   revision = revision + 1, updated_at = now() WHERE id = ${existing.id}`;
        written = true;
      } else written = await insert();
    }
    if (written) await emit("reportsChanged", { reason: `${kind} ${key} published` }, tx);
    for (const id of receiptIds) await completeReceipt(tx, id);
    return written;
  });
}

function windowPoint(at: Date): string {
  const day = beijingDate(at);
  return `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8, 10))} 日 ${beijingTime(at)}`;
}

const DAILY_HIGHLIGHTS = 3;

/** Daily report for Beijing date D covers the 24 hours up to the edition time on D. */
export async function composeDaily(date: string, reason?: string): Promise<{ key: string; entries: number }> {
  const previous = await savedReport("daily", date);
  if (previous && reason === undefined) return { key: date, entries: previous.entries };
  const end = beijingAt(date, EDITION_TIMES.daily);
  const start = new Date(end.getTime() - 86400000);
  const edition = await dailyEdition(date, start, end);
  const main = edition.entries;
  const [lead, ...rest] = main;
  const highlights = rest.slice(0, DAILY_HIGHLIGHTS).map((e) => e.entry.itemId);
  const content = {
    date,
    lead: lead
      ? { title: lead.entry.title, leadParagraph: lead.entry.summary }
      : { title: REPORTS.quiet.title, leadParagraph: REPORTS.quiet.paragraph.replace("{start}", windowPoint(start)).replace("{end}", windowPoint(end)) },
    leadItemId: lead?.entry.itemId ?? null,
    highlights,
    sections: SECTIONS
      .map((s) => ({ key: s.key, label: s.label, items: main.filter((e) => sectionKeyOf(e.category) === s.key).map((e) => e.entry) }))
      .filter((s) => s.items.length > 0),
    flashes: [],
    metrics: dailyMetrics(main),
    windowStart: start.toISOString(),
    windowEnd: end.toISOString(),
    generator: { version: REPORT_VERSION, ...edition.stats },
  };
  await saveReport("daily", date, start, end, content, reason, []);
  return { key: date, entries: main.length };
}

const PERIOD_EVENTS = 20;
const INTRO_EVENTS = 3;
const OVERVIEW_CHARS = 240;
const INTRO_CHARS = 90;

export const PeriodSchema = z.object({
  overview: z.string().max(1500).catch(""),
  sections: z.record(z.string(), z.string().max(600)).catch({}),
});

export function periodPrompt(startDate: string, endDateInclusive: string, groups: Array<{ label: string; items: Candidate[] }>) {
  const list = groups.map((g) => [`【${g.label}】`, ...g.items.map((e) => `- ${e.title}｜${e.summary.slice(0, 140)}`)].join("\n")).join("\n");
  const introduced = groups.filter((g) => g.items.length >= INTRO_EVENTS).map((g) => g.label);
  return {
    system: promptText("report-period", {
      kindName: "周报",
      span: "一周",
      sentences: "三句话",
      chars: "160",
      sections: introduced.length ? promptText("report-period-sections", { columns: introduced.map((l) => `「${l}」`).join("") }) : promptText("report-period-no-sections"),
      sectionsExample: introduced.length ? `{"${introduced[0]}": "..."}` : "{}",
    }),
    user: `本期：${startDate} 至 ${endDateInclusive}\n${list}`,
  };
}

const PLAIN = new Set([...PLAIN_TERMS, SITE.name.toLowerCase()]);

/** Written text must only name what the listed items name. */
export function grounded(text: string, corpus: string): boolean {
  const known = corpus.toLowerCase();
  const named = (word: string) => PLAIN.has(word) || known.includes(word);
  const words = (text.match(/[A-Za-z][A-Za-z0-9.+-]*/g) ?? []).map((w) => w.replace(/[.+-]+$/, "")).filter((w) => /[A-Z0-9]/.test(w));
  const figures = (text.match(/\d+(?:\.\d+)?%?/g) ?? []).filter((f) => f.length >= 3 || /[.%]/.test(f));
  return words.every((w) => named(w.toLowerCase())) && figures.every((f) => known.includes(f));
}

export function fitted(text: string, max: number): string | null {
  let out = "";
  for (const sentence of text.trim().match(/[^。！？]+(?:[。！？]+[」”’）]*|$)/g) ?? []) {
    if ([...out + sentence].length > max) break;
    out += sentence;
  }
  return out.trim() || null;
}

async function composeWeeklyIssue(key: string, startDate: string, endDateInclusive: string, reason: string | undefined) {
  const previous = await savedReport("weekly", key);
  if (previous && reason === undefined) return { key, entries: previous.entries };
  const start = beijingAt(addDays(startDate, -1), EDITION_TIMES.daily);
  const end = beijingAt(endDateInclusive, EDITION_TIMES.daily);
  const { entries, issues, hasEntries } = await periodEntries(startDate, endDateInclusive);
  const top = entries.slice(0, PERIOD_EVENTS);
  if (!top.length) {
    const [{ first }] = await sql<{ first: string | null }[]>`SELECT min(key) AS first FROM reports WHERE kind = 'daily'`;
    if (reason === undefined && !first) return null;
    const firstDate = first && first > startDate ? first : startDate;
    const days = (Date.parse(endDateInclusive) - Date.parse(firstDate)) / 86400000 + 1;
    if (!hasEntries && issues >= days && (issues > 0 || reason !== undefined)) {
      const paragraph = REPORTS.quiet.paragraph.replace("{start}", windowPoint(start)).replace("{end}", windowPoint(end));
      const content = {
        kind: "weekly",
        title: `${SITE.name} 周报 · ${key}`,
        isoLabel: key,
        periodStart: startDate,
        periodEnd: endDateInclusive,
        headline: REPORTS.quiet.title,
        leadItemId: null,
        highlights: [],
        overview: paragraph,
        themes: [],
        storyOrder: [],
        metrics: { totalStories: 0, reportsCovered: issues },
        generator: { version: REPORT_VERSION, model: null, written: false },
      };
      await saveReport("weekly", key, start, end, content, reason, []);
      return { key, entries: 0 };
    }
    throw new Error(`weekly ${key}: no daily entries in the period`);
  }
  const groups = SECTIONS
    .map((s) => ({ key: s.key, label: s.label, items: top.filter((e) => sectionKeyOf(e.category) === s.key) }))
    .filter((g) => g.items.length > 0);
  const corpus = [`${startDate} ${endDateInclusive}`, ...top.map((e) => `${e.title} ${e.summary}`)].join("\n");
  let written: z.infer<typeof PeriodSchema> = { overview: "", sections: {} };
  let receiptId: number | null = null;
  try {
    const res = await chatJson({
      purpose: "report_weekly", subject: `report:weekly:${key}`, promptVersion: REPORT_VERSION,
      ...periodPrompt(startDate, endDateInclusive, groups), schema: PeriodSchema,
    });
    written = res.data;
    receiptId = res.receiptId;
  } catch (error) {
    if (shutdownSignal.signal.aborted) throw error;
    console.error(JSON.stringify({ level: "warn", msg: "weekly writer failed; the issue goes out with its plain overview", report: `weekly:${key}`, error: logError(error) }));
  }
  const usable = (text: string | undefined, max: number) => {
    const fit = fitted(text ?? "", max);
    return fit && grounded(fit, corpus) ? fit : null;
  };
  const overview = usable(written.overview, OVERVIEW_CHARS);
  const intro = (g: { label: string; items: Candidate[] }) => g.items.length >= INTRO_EVENTS ? usable(written.sections[g.label], INTRO_CHARS) : null;
  const [lead] = top as [Candidate, ...Candidate[]];
  const content = {
    kind: "weekly",
    title: `${SITE.name} 周报 · ${key}`,
    isoLabel: key,
    periodStart: startDate,
    periodEnd: endDateInclusive,
    headline: lead.title,
    leadItemId: lead.itemId,
    highlights: top.slice(1, 4).map((e) => e.itemId),
    overview,
    themes: groups.map((g) => ({ key: g.key, heading: g.label, summary: intro(g), storyRefs: g.items })),
    storyOrder: top.map((e) => e.itemId),
    metrics: { totalStories: top.length, reportsCovered: issues },
    generator: { version: REPORT_VERSION, model: "default", written: overview !== null },
  };
  await saveReport("weekly", key, start, end, content, reason, receiptId === null ? [] : [receiptId]);
  return { key, entries: top.length };
}

export async function composeWeekly(label: string, reason?: string) {
  const range = isoWeekRange(label);
  if (!range) throw new Error(`bad week label ${label}`);
  return composeWeeklyIssue(label, range.start, range.end, reason);
}

export function dueDaily(now = new Date()): string {
  const today = beijingDate(now);
  return beijingTime(now) >= EDITION_TIMES.daily ? today : addDays(today, -1);
}

export function dueWeekly(now = new Date()): string {
  const today = beijingDate(now);
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const due = dow > 0 || beijingTime(now) >= EDITION_TIMES.weekly;
  return isoWeekLabel(addDays(today, -dow - (due ? 7 : 14)));
}

const nextWeek = (label: string) => isoWeekLabel(addDays(isoWeekRange(label)!.start, 7));

/** The scheduled run: every issue due by `now` that does not exist yet, oldest first. */
export async function composeDueReports(now = new Date(), limit = 8): Promise<{ generated: string[]; failed: string[] }> {
  const generated: string[] = [];
  const failed: string[] = [];
  const allKinds: Array<{ kind: ReportKind; due: string; next: (k: string) => string; end: (k: string) => string; compose: (k: string) => Promise<unknown> }> = [
    { kind: "daily", due: dueDaily(now), next: (k) => addDays(k, 1), end: (k) => k, compose: composeDaily },
    { kind: "weekly", due: dueWeekly(now), next: nextWeek, end: (k) => isoWeekRange(k)!.end, compose: composeWeekly },
  ];
  const [{ first: firstDaily }] = await sql<{ first: string | null }[]>`SELECT min(key) AS first FROM reports WHERE kind = 'daily'`;
  kinds: for (const k of allKinds) {
    const have = new Set((await sql<{ key: string }[]>`SELECT key FROM reports WHERE kind = ${k.kind}`).map((r) => r.key));
    const first = [...have].sort()[0] ?? k.due;
    for (let key = first; key <= k.due; key = k.next(key)) {
      if (have.has(key)) continue;
      if (k.kind !== "daily" && (!firstDaily || k.end(key) < firstDaily)) continue;
      if (shutdownSignal.signal.aborted || generated.length >= limit) break kinds;
      try {
        if (await k.compose(key) !== null) generated.push(`${k.kind}:${key}`);
      } catch (error) {
        if (shutdownSignal.signal.aborted) break kinds;
        failed.push(`${k.kind}:${key}`);
        console.error(JSON.stringify({ level: "error", msg: "report failed", report: `${k.kind}:${key}`, error: logError(error) }));
      }
    }
  }
  if (failed.length) throw new Error(`reports: ${failed.join(", ")} failed${generated.length ? `; ${generated.join(", ")} written` : ""}`);
  return { generated, failed };
}
