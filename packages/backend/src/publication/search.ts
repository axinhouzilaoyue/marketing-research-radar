// Search over `publications` and the narrow `pool_search` text table, executed directly in PostgreSQL.
// Terms are lower-cased substrings matched against the direct text (title, author, journal, summary)
// and, when the full text may be shown, the body prefix kept in `pool_search.body`.
import type { TimelineFilters } from "@aihot/contracts/site";
import type { PublicApiCategoryKey } from "@aihot/contracts/taxonomy";
import { sql, type Db } from "../db.ts";
import { categoryCondition, channelCondition, publicCategoryCondition, tagCondition } from "./items.ts";
import { listedCondition, selectedCondition } from "./scope.ts";

const searchable = (terms: readonly string[]) => sql`NOT EXISTS (
  SELECT 1 FROM unnest(${terms}::text[]) AS term
  WHERE strpos(ps.direct, term) = 0 AND strpos(ps.body, term) = 0
)`;

export async function searchPoolIds(
  db: Db,
  opts: {
    terms: readonly string[];
    tab: "time" | "relevance";
    filters: TimelineFilters;
    now: Date;
    offset: number;
    limit: number;
    cap: number;
  },
): Promise<{ ids: string[]; total: number }> {
  if (opts.terms.length === 0) return { ids: [], total: 0 };
  const filters = sql`${channelCondition(opts.filters.channel)} ${categoryCondition(opts.filters.category)} ${tagCondition(opts.filters.tag)}`;
  const where = sql`${listedCondition(opts.now)} ${filters} AND ${searchable(opts.terms)}`;

  const [{ n: total }] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n FROM (
      SELECT 1 FROM publications p JOIN pool_search ps ON ps.article_id = p.article_id
      WHERE ${where} LIMIT ${opts.cap}
    ) matched`;

  const order = opts.tab === "time"
    ? sql`p.timeline_at DESC, p.article_id DESC`
    : sql`(
        (SELECT coalesce(sum(
          (CASE WHEN strpos(ps.direct, term) > 0 THEN 3 ELSE 0 END)
          + (CASE WHEN strpos(ps.body, term) > 0 THEN 1 ELSE 0 END)), 0)
         FROM unnest(${opts.terms}::text[]) AS term)
        + (SELECT coalesce(sum(CASE WHEN strpos(lower(p.title), term) > 0 THEN 6 ELSE 0 END), 0)
           FROM unnest(${opts.terms}::text[]) AS term)
      ) DESC, ((CASE WHEN p.selected THEN 1000 ELSE 0 END) + coalesce(p.score, 0)) DESC, p.timeline_at DESC, p.article_id DESC`;

  const rows = await db<{ id: string }[]>`
    SELECT p.article_id AS id
    FROM publications p JOIN pool_search ps ON ps.article_id = p.article_id
    WHERE ${where}
    ORDER BY ${order}
    LIMIT ${opts.limit} OFFSET ${opts.offset}`;
  return { ids: rows.map((r) => r.id), total: Math.min(Number(total), opts.cap) };
}

export async function searchV1Ids(
  db: Db,
  opts: {
    mode: "selected" | "all";
    by: "timeline" | "published";
    category: PublicApiCategoryKey | null;
    terms: readonly string[];
    windowStartMs: number;
    nowMs: number;
    after: { a: number; i: string } | null;
    limit: number;
  },
): Promise<string[]> {
  if (opts.limit <= 0 || opts.terms.length === 0) return [];
  const now = new Date(opts.nowMs);
  const scope = opts.mode === "selected" ? selectedCondition(now) : listedCondition(now);
  const sortCol = opts.by === "published"
    ? sql`coalesce(p.published_at, p.discovered_at)`
    : opts.mode === "selected" ? sql`p.sort_at` : sql`p.timeline_at`;
  const after = opts.after
    ? sql`AND (${sortCol}, p.article_id) < (${new Date(opts.after.a)}, ${opts.after.i})`
    : sql``;
  const rows = await db<{ id: string }[]>`
    SELECT p.article_id AS id
    FROM publications p JOIN pool_search ps ON ps.article_id = p.article_id
    WHERE ${scope} ${publicCategoryCondition(opts.category)}
      AND ${sortCol} >= ${new Date(opts.windowStartMs)} AND ${sortCol} <= ${now}
      ${after}
      AND ${searchable(opts.terms)}
    ORDER BY ${sortCol} DESC, p.article_id DESC
    LIMIT ${opts.limit}`;
  return rows.map((r) => r.id);
}
