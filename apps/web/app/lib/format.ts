import { beijingDate, beijingTime, beijingWeekday, monthDay as engineMonthDay } from "@aihot/contracts/time";
import { t } from "./i18n.ts";

/**
 * "9月28日" of a calendar date (YYYY-MM-DD). A day of another year than `now` (Beijing) carries its year, so
 * an archived item is not read as this year's: "2019年2月19日".
 */
export function monthDay(date: string, now: number = Date.now()): string {
  return engineMonthDay(date, beijingDate(now));
}

/** A list cut into runs of the same Beijing day, in the list's own order. */
export function byBeijingDay<T>(list: readonly T[], at: (entry: T) => string): Array<{ day: string; entries: T[] }> {
  const days: Array<{ day: string; entries: T[] }> = [];
  for (const entry of list) {
    const day = beijingDate(at(entry));
    const last = days.at(-1);
    if (last?.day === day) last.entries.push(entry);
    else days.push({ day, entries: [entry] });
  }
  return days;
}

/** "周六" of a calendar date (YYYY-MM-DD). */
export function weekdayShort(date: string): string {
  return beijingWeekday(date).replace("星期", "周");
}

/** "星期六" of a calendar date (YYYY-MM-DD). */
export function weekdayLong(date: string): string {
  return beijingWeekday(date);
}

export function relativeTime(iso: string, now = Date.now()): string {
  return timeAgo(iso, now) ?? beijingDate(iso);
}

/** "3 天前" while that is under a month, else null: beside a full time, the date it would fall back to says nothing new. */
export function timeAgo(iso: string, now = Date.now()): string | null {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return t("刚刚");
  const m = Math.round(s / 60);
  if (m < 60) return t(`${m} 分钟前`);
  const h = Math.round(m / 60);
  if (h < 24) return t(`${h} 小时前`);
  const d = Math.round(h / 24);
  return d < 30 ? t(`${d} 天前`) : null;
}

export function fullDateTime(iso: string): string {
  return `${beijingDate(iso)} ${beijingTime(iso)}`;
}

/** "9月24日 10:51" (Beijing, carrying the year on archived dates), for lists that span days. */
export function monthDayTime(iso: string): string {
  const date = monthDay(beijingDate(iso));
  return `${date} ${beijingTime(iso)}`;
}

export function formatCount(n: number): string {
  return String(n);
}

export function sourceInitial(name: string): string {
  const s = name.replace(/^[^\p{L}\p{N}]+/u, "");
  return (s[0] ?? "A").toUpperCase();
}
