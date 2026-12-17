// Names, dates and archive grouping for daily and weekly reports.
import {
  REPORT_KINDS, REPORT_NAMES, reportDateLabel,
  type ReportIndexEntry, type ReportKind,
} from "@aihot/contracts/reports";
import { beijingDate, beijingTime, isoWeekLabel, isoWeekRange, monthDay as engineMonthDay } from "@aihot/contracts/time";
import { EDITION_WHEN, REPORTS, SITE, subjectAfter } from "@aihot/site";
import { monthDay, weekdayLong, weekdayShort } from "../../lib/format.ts";
import { L, pagePath, t, type Phrase } from "../../lib/i18n.ts";

export const KINDS: readonly ReportKind[] = REPORT_KINDS;
export const KIND_PATH: Record<ReportKind, string> = { daily: "/daily", weekly: "/weekly" };

export function kindFromPath(pathname: string): ReportKind {
  return pagePath(pathname).startsWith("/weekly") ? "weekly" : "daily";
}

export const kindName = (kind: ReportKind): string => REPORT_NAMES[kind];
export const feedLink = (kind: ReportKind) => ({
  tagName: "link" as const,
  rel: "alternate",
  type: "application/rss+xml",
  title: `${SITE.name} ${kindName(kind)}`,
  href: `/feed/${kind}.xml`,
});

export function reportPath(kind: ReportKind, key: string): string {
  return `${KIND_PATH[kind]}/${key}`;
}

const pad = (n: number) => String(n).padStart(2, "0");
const { measure, noun } = REPORTS.entry;
export const entriesUnit = (_count?: number): string => `${measure}${noun}`;

export function headline(kind: ReportKind, _key: string, count: number): string {
  return kind === "daily"
    ? subjectAfter(`这一天的 ${count} ${measure}`, noun)
    : subjectAfter(`本周的 ${count} ${measure}`, noun);
}

export function shortDay(iso: string): string {
  return beijingDate(iso).slice(5).replace("-", ".");
}

export interface ArchiveGroup {
  id: string;
  label: string;
  entries: ReportIndexEntry[];
}

export function archiveGroups(kind: ReportKind, index: ReportIndexEntry[]): ArchiveGroup[] {
  const groups: ArchiveGroup[] = [];
  for (const entry of index) {
    const id = kind === "weekly" ? isoWeekRange(entry.key)!.start.slice(0, 7) : entry.key.slice(0, 7);
    const previous = groups.at(-1);
    if (previous?.id === id) previous.entries.push(entry);
    else groups.push({ id, label: `${id.slice(0, 4)} 年 ${Number(id.slice(5))} 月`, entries: [entry] });
  }
  return groups;
}

export function archiveMark(kind: ReportKind, key: string): { big: string; small: string | null } {
  if (kind === "daily") return { big: key.slice(8, 10), small: weekdayShort(key) };
  const { start } = isoWeekRange(key)!;
  return { big: key.slice(6), small: `${Number(start.slice(5, 7))}.${Number(start.slice(8, 10))} 起` };
}

export function recentIssues(kind: ReportKind, groups: ArchiveGroup[], today: string): Array<{ key: string; label: string }> {
  const recent: Array<{ key: string; label: string }> = [];
  for (const group of groups) {
    for (const issue of group.entries) {
      const { key } = issue;
      const label = kind === "daily"
        ? (key === today ? "今天" : engineMonthDay(key, today))
        : reportDateLabel("weekly", key);
      recent.push({ key, label });
      if (recent.length === 3) return recent;
    }
  }
  return recent;
}

export function dateMark(kind: ReportKind, key: string): { figure: string; top: string; bottom: string } {
  if (kind === "daily") {
    return {
      figure: key.slice(8, 10),
      top: `${key.slice(0, 4)} 年 ${Number(key.slice(5, 7))} 月`,
      bottom: weekdayLong(key),
    };
  }
  const { start, end } = isoWeekRange(key)!;
  return {
    figure: key.slice(6),
    top: `${key.slice(0, 4)} 年第 ${Number(key.slice(6))} 周`,
    bottom: `${start.slice(5).replace("-", ".")} — ${end.slice(5).replace("-", ".")}`,
  };
}

export function dailyWindowLabel(windowStart: string | undefined, windowEnd: string | undefined): string | null {
  if (!windowStart || !windowEnd) return null;
  const startMs = Date.parse(windowStart);
  const endMs = Date.parse(windowEnd);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  const startDay = beijingDate(startMs);
  const endDay = beijingDate(endMs);
  return `收录 ${engineMonthDay(startDay, endDay)} ${beijingTime(startMs)} — ${engineMonthDay(endDay)} ${beijingTime(endMs)}`;
}

export const EDITION: Record<ReportKind, Phrase> = {
  daily: L(`${EDITION_WHEN.daily} 出刊`),
  weekly: L("每周一出刊"),
};

const UNIT_KEYS: Array<[key: string, unit: string]> = [
  ["totalEvents", entriesUnit()],
  ["totalStories", entriesUnit()],
  ["sourcesCount", REPORTS.metricUnits.sourcesCount],
  ["selectedCount", REPORTS.metricUnits.selectedCount],
  ["reportsCovered", REPORTS.metricUnits.reportsCovered],
];

export function metricItems(metrics: Record<string, number>): Array<{ value: number; unit: string }> {
  return UNIT_KEYS
    .filter(([key]) => typeof metrics[key] === "number")
    .map(([key, unit]) => ({ value: metrics[key]!, unit: t(unit) }));
}

export function neighbourLabel(kind: ReportKind, key: string, direction: "prev" | "next", now: number = Date.now()): string {
  if (kind === "daily") return `${direction === "prev" ? "前一日" : "后一日"} · ${monthDay(key, now)}`;
  return `${direction === "prev" ? "上一期" : "下一期"} · ${reportDateLabel("weekly", key)}`;
}

const CN = "零一二三四五六七八九十";
function cnNumber(n: number): string {
  if (n <= 10) return CN[n]!;
  if (n < 20) return `${CN[10]}${CN[n - 10]}`;
  return `${CN[Math.floor(n / 10)]}${CN[10]}${n % 10 ? CN[n % 10] : ""}`;
}

export function dateLine(kind: ReportKind, key: string): string {
  const mark = dateMark(kind, key);
  if (kind === "daily") return `${mark.top} ${Number(key.slice(8, 10))} 日 · ${mark.bottom}`;
  return `${mark.top} · ${mark.bottom}`;
}

export const MOTTO: Record<ReportKind, Phrase> = {
  daily: L(`${REPORTS.motto} · 每日要闻`),
  weekly: L(`${REPORTS.motto} · 每周综述`),
};

export interface PeriodCell {
  key: string | null;
  label: string;
  state: "current" | "issue" | "none" | "pad";
}

export function periodGrid(
  kind: ReportKind,
  key: string,
  index: ReportIndexEntry[],
  current: number,
): { title: string; note: string; columns: number; heads: string[] | null; cells: PeriodCell[] } {
  const numbers = new Map(index.map((entry) => [entry.key, entry.issueNumber]));
  const cell = (k: string, name: string): PeriodCell => {
    const n = k === key ? current : numbers.get(k);
    return {
      key: k,
      label: n ? `${name} · 第 ${n} 期` : `${name} · 未出刊`,
      state: k === key ? "current" : n !== undefined ? "issue" : "none",
    };
  };
  const count = (cells: PeriodCell[]) => cells.filter((c) => c.state === "issue" || c.state === "current").length;
  const year = key.slice(0, 4);
  if (kind === "daily") {
    const month = Number(key.slice(5, 7));
    const days = new Date(Date.UTC(Number(year), month, 0)).getUTCDate();
    const lead = (new Date(Date.UTC(Number(year), month - 1, 1)).getUTCDay() + 6) % 7;
    const cells: PeriodCell[] = [
      ...Array.from({ length: lead }, (): PeriodCell => ({ key: null, label: "", state: "pad" })),
      ...Array.from({ length: days }, (_, i) => {
        const day = `${key.slice(0, 7)}-${pad(i + 1)}`;
        return cell(day, monthDay(day));
      }),
    ];
    return {
      title: `${cnNumber(month)}月`,
      note: `本月 ${count(cells)} 期`,
      columns: 7,
      heads: ["一", "二", "三", "四", "五", "六", "日"],
      cells,
    };
  }
  const weeks = Number(isoWeekLabel(`${year}-12-28`).slice(6));
  const cells = Array.from({ length: weeks }, (_, i) => {
    const k = `${year}-W${pad(i + 1)}`;
    const { start, end } = isoWeekRange(k)!;
    return cell(k, `第 ${i + 1} 周（${start.slice(5).replace("-", ".")}—${end.slice(5).replace("-", ".")}）`);
  });
  return { title: `${year} 年`, note: `全年 ${count(cells)} 期`, columns: 13, heads: null, cells };
}
