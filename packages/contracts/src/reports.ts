// Daily and weekly report contracts: kinds, calendar validation, names, date labels and DTOs.
import type { PaperMeta } from "./site.ts";
import { isoWeekRange, isValidDate, monthDay } from "./time.ts";

export const REPORT_KINDS = ["daily", "weekly"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export type PeriodKind = "weekly";

export function isReportKind(value: string): value is ReportKind {
  return value === "daily" || value === "weekly";
}

export function isReportKey(kind: ReportKind, key: string): boolean {
  return kind === "daily" ? isValidDate(key) : isoWeekRange(key) !== null;
}

export const REPORT_NAMES: Record<ReportKind, string> = { daily: "日报", weekly: "周报" };

export function reportDateLabel(kind: ReportKind, key: string): string {
  if (kind === "daily") return monthDay(key);
  const { start, end } = isoWeekRange(key)!;
  return `${monthDay(start)}—${start.slice(5, 7) === end.slice(5, 7) ? `${Number(end.slice(8, 10))}日` : monthDay(end)}`;
}

export interface ReportCitation {
  itemId: string | null;
  title: string;
  summary: string | null;
  sourceId?: string | null;
  sourceName: string;
  sourceUrl: string;
  sourceIconUrl: string | null;
  sourceIconSrcSet?: string;
  firstParty: boolean;
  paper?: PaperMeta | null;
  originalTitle?: string | null;
  publishedAt: string | null;
  available: boolean;
}

export interface ReportDetail {
  kind: ReportKind;
  key: string;
  issueNumber: number;
  title: string;
  generatedAt: string;
  windowStart?: string;
  windowEnd?: string;
  lead: { title: string; leadParagraph: string } | null;
  leadItemId: string | null;
  overview: string | null;
  highlights: ReportCitation[];
  sections: Array<{ key?: string; label: string; summary: string | null; items: ReportCitation[] }>;
  flashes: ReportCitation[];
  cover: { url: string; srcSet?: string; width: number | null; height: number | null; caption: string | null } | null;
  metrics: Record<string, number>;
  readingMinutes: number;
  prev: string | null;
  next: string | null;
}

export interface ReportIndexEntry {
  key: string;
  issueNumber: number;
  title: string | null;
  count: number;
}

export interface ReportIndexResponse {
  kind: ReportKind;
  items: ReportIndexEntry[];
}

export interface ReportLatestPage {
  index: ReportIndexEntry[];
  report: ReportDetail | null;
}
