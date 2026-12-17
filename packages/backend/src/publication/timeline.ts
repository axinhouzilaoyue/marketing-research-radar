// Selected papers timeline: one card per selected paper, newest first.
import type { TimelineCard, TimelineFilters, TimelineResponse } from "@aihot/contracts/site";
import { BEIJING_TIMEZONE } from "@aihot/contracts/time";
import { sql } from "../db.ts";
import { decodeCursor, encodeCursor, InvalidCursorError, queryBinding } from "../lib/cursor.ts";
import {
  ITEM_COLUMNS, ITEM_FROM, categoryCondition, channelCondition, tagCondition, toFeedItemSummary,
  type ItemRow,
} from "./items.ts";
import { selectedCondition } from "./scope.ts";

export interface TimelineQuery extends TimelineFilters {
  cursor?: string | null;
  limit?: number;
  now?: Date;
}

const CURSOR = "tl4";

function filterSql(q: TimelineQuery) {
  return sql`${channelCondition(q.channel)} ${categoryCondition(q.category)} ${tagCondition(q.tag)}`;
}

function binding(q: TimelineQuery): string {
  return queryBinding({ c: q.channel, k: q.category, t: q.tag });
}

export async function loadTimeline(q: TimelineQuery): Promise<TimelineResponse> {
  const now = q.now ?? new Date();
  const limit = Math.min(Math.max(q.limit ?? 20, 1), 40);
  const bind = binding(q);
  let after: { at: Date; id: string } | null = null;
  if (q.cursor) {
    const c = decodeCursor<{ a: string; id: string; b: string }>(CURSOR, q.cursor);
    const at = typeof c.a === "string" ? new Date(c.a) : null;
    if (c.b !== bind || !at || !Number.isFinite(at.getTime()) || typeof c.id !== "string") {
      throw new InvalidCursorError("cursor does not match this query");
    }
    after = { at, id: c.id };
  }

  const [rows, counts] = await Promise.all([
    sql<Array<ItemRow & { sort_at: Date }>>`
      SELECT ${ITEM_COLUMNS}, p.sort_at ${ITEM_FROM}
      WHERE ${selectedCondition(now)} ${filterSql(q)}
        ${after ? sql`AND (p.sort_at, p.article_id) < (${after.at}, ${after.id})` : sql``}
      ORDER BY p.sort_at DESC, p.article_id DESC
      LIMIT ${limit + 1}`,
    sql<{ day: string; n: number }[]>`
      SELECT to_char(p.sort_at AT TIME ZONE ${BEIJING_TIMEZONE}, 'YYYY-MM-DD') AS day, count(*)::int AS n
      FROM publications p
      WHERE ${selectedCondition(now)} ${filterSql(q)}
      GROUP BY 1`,
  ]);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const cards: TimelineCard[] = page.map((row) => ({
    key: `a${row.id}`,
    anchorAt: row.sort_at.toISOString(),
    item: toFeedItemSummary(row),
  }));
  const last = page.at(-1);
  return {
    filters: { channel: q.channel, category: q.category, tag: q.tag },
    cards,
    nextCursor: hasMore && last ? encodeCursor(CURSOR, { a: last.sort_at.toISOString(), id: last.id, b: bind }) : null,
    dayCounts: Object.fromEntries(counts.filter((row) => row.n > 0).map((row) => [row.day, row.n])),
  };
}
