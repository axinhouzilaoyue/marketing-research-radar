// Public pool (/all) with numeric pages, and search in its two orderings.
import { isCacheNotifyConnected, matchesCacheScope, registerLocalCacheInvalidator } from "../lib/cache-notify.ts";
import { POOL_MAX_ITEMS, POOL_MAX_PAGES, POOL_PAGE_SIZE, type PoolResponse, type TimelineFilters } from "@aihot/contracts/site";
import { beijingDate, beijingMidnight } from "@aihot/contracts/time";
import { one, sql, type Db } from "../db.ts";
import { cachedByKey, sharedSearch } from "../lib/cache.ts";
import {
  categoryCondition, channelCondition, ITEM_COLUMNS, ITEM_FROM, tagCondition, toFeedItemSummary,
  type ItemRow,
} from "./items.ts";
import { browsedCondition, listedCondition } from "./scope.ts";
import { searchPoolIds } from "./search.ts";

export class SearchBusyError extends Error {
  readonly retryAfter: number;
  constructor(retryAfter: number) {
    super("search capacity exhausted");
    this.retryAfter = retryAfter;
  }
}

// Search capacity guard: bounded concurrency with a short queue. Overflow answers 503 + Retry-After
// instead of letting machine traffic drag list browsing down.
const MAX_CONCURRENT_SEARCHES = 4;
const MAX_QUEUED_SEARCHES = 8;
let running = 0;
const waiters: Array<() => void> = [];

export async function withSearchCapacity<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_SEARCHES) {
    if (waiters.length >= MAX_QUEUED_SEARCHES) throw new SearchBusyError(5);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = waiters.indexOf(go);
        if (i >= 0) waiters.splice(i, 1);
        reject(new SearchBusyError(5));
      }, 3000);
      const go = () => {
        clearTimeout(timer);
        resolve();
      };
      waiters.push(go);
    });
  }
  running += 1;
  try {
    return await fn(sql);
  } finally {
    running -= 1;
    waiters.shift()?.();
  }
}

/** Search terms: whitespace separated, lower-cased; matched literally by the shared disk index (search-index.ts). */
export function searchTerms(q: string): string[] {
  return q
    .toLowerCase()
    // "多模态RAG" means 多模态 and rag: split where Han meets a Latin word. Digits alone stay attached,
    // so "10月" is still one term rather than 10 and 月.
    .replace(/(\p{Script=Han})(?=[a-z])/gu, "$1 ")
    .replace(/([a-z][a-z0-9]*)(?=\p{Script=Han})/gu, "$1 ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 6);
}

/** The listed items under the filters, up to the pages the pool offers. */
async function listedCount(f: TimelineFilters, now: Date): Promise<number> {
  return Number(one(await sql<{ n: number }[]>`
    SELECT count(*) AS n FROM (SELECT 1 FROM publications p WHERE ${browsedCondition(now)}
      ${channelCondition(f.channel)} ${categoryCondition(f.category)} ${tagCondition(f.tag)} LIMIT ${POOL_MAX_ITEMS}) t`).n);
}

/** Without a search the total only sets the page count: it is reused for 30 seconds per filter. */
const poolTotal = cachedByKey((f: TimelineFilters) => JSON.stringify([f.channel, f.category, f.tag]), (f) => listedCount(f, new Date()), { freshMs: 30_000, maxStaleMs: 60_000, maxKeys: 200, listenHealthy: isCacheNotifyConnected });

type PoolMetaQuery = { filters: TimelineFilters; now: Date };

async function readPoolMeta({ filters: f, now }: PoolMetaQuery) {
  const filters = sql`${channelCondition(f.channel)} ${categoryCondition(f.category)} ${tagCondition(f.tag)}`;
  const today = beijingDate(now);
  return one(await sql<{ today_count: number; updated_at: Date | null }[]>`
    SELECT (SELECT count(*) FROM publications p
      WHERE ${browsedCondition(now)} AND p.timeline_at >= ${beijingMidnight(today)} ${filters}) AS today_count,
      (SELECT max(p.updated_at) FROM publications p WHERE p.eligible) AS updated_at`);
}

const poolMeta = cachedByKey(({ filters: f, now }: PoolMetaQuery) => JSON.stringify([beijingDate(now), f.channel, f.category, f.tag]),
  readPoolMeta, { freshMs: 30_000, maxStaleMs: 60_000, maxKeys: 200, listenHealthy: isCacheNotifyConnected, requireListen: true });

registerLocalCacheInvalidator((scope) => {
  if (matchesCacheScope(scope, ["lists"])) {
    poolTotal.clear();
    poolMeta.clear();
  }
});

export interface PoolQuery extends TimelineFilters {
  q?: string | null;
  tab?: "time" | "relevance";
  page?: number;
  now?: Date;
}

// Identical searches share their read before taking search capacity.
const searchPool = sharedSearch(
  (q: PoolQuery) => JSON.stringify([q.channel, q.category, q.tag, q.q, q.tab, q.page]),
  queryPool, (q) => !!q.q?.trim(),
);

export function loadPool(query: PoolQuery): Promise<PoolResponse> {
  return searchPool(query, query.now);
}

async function queryPool(query: PoolQuery, now: Date): Promise<PoolResponse> {
  const page = Math.min(Math.max(query.page ?? 1, 1), POOL_MAX_PAGES);
  const q = query.q?.trim() || null;
  const tab = q && query.tab === "relevance" ? "relevance" : "time";
  const terms = q ? searchTerms(q) : [];
  const filters = sql`${channelCondition(query.channel)} ${categoryCondition(query.category)} ${tagCondition(query.tag)}`;
  const offset = (page - 1) * POOL_PAGE_SIZE;
  const cap = POOL_MAX_ITEMS;

  const run = async (db: Db) => {
    if (!q || terms.length === 0) {
      // Page ids from the timeline index first, then the joins for those rows only.
      const [rows, total] = await Promise.all([
        db<ItemRow[]>`
          WITH page AS (
            SELECT p.article_id FROM publications p WHERE ${browsedCondition(now)} ${filters}
            ORDER BY p.timeline_at DESC, p.article_id DESC LIMIT ${POOL_PAGE_SIZE} OFFSET ${offset})
          SELECT ${ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id IN (SELECT article_id FROM page)
          ORDER BY p.timeline_at DESC, p.article_id DESC`,
        query.now ? listedCount(query, now) : poolTotal(query),
      ]);
      return { rows, total };
    }

    const { ids, total } = await searchPoolIds(db, {
      terms,
      tab,
      filters: { channel: query.channel, category: query.category, tag: query.tag },
      now,
      offset,
      limit: POOL_PAGE_SIZE,
      cap,
    });
    if (ids.length === 0) return { rows: [] as ItemRow[], total };
    const hydrated = await db<ItemRow[]>`
      SELECT ${ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id = ANY(${ids}::text[]) AND ${listedCondition(now)} ${filters}`;
    const byId = new Map(hydrated.map((r) => [r.id, r]));
    const rows = ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
    return { rows, total };
  };

  const args = { filters: query, now };
  const metadata = () => query.now ? readPoolMeta(args) : poolMeta(args);
  const pageAndMeta = (db: Db) => Promise.all([run(db), metadata()] as const);
  const [{ rows, total }, meta] = q ? await withSearchCapacity(pageAndMeta) : await pageAndMeta(sql);
  const items = rows.map(toFeedItemSummary);
  return {
    filters: { channel: query.channel, category: query.category, tag: query.tag, q, tab },
    items,
    page,
    pageCount: Math.min(POOL_MAX_PAGES, Math.max(1, Math.ceil(total / POOL_PAGE_SIZE))),
    total,
    todayCount: Number(meta.today_count),
    freshness: (meta.updated_at ?? now).toISOString(),
  };
}
