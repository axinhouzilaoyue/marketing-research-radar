// Public scope at read time. Every query that decides whether an item is public, listed or selected
// uses these predicates over `publications p`; publish.ts derives the stored values once at write time.
import { SELECTION } from "@aihot/industry/selection";
import { sql } from "../db.ts";

/** Only confirmed selections are released after their public timestamp. */
export function releasedCondition(now: Date) {
  return sql`(NOT p.selected OR p.visible_after <= ${now})`;
}

/** Listed on public surfaces at `now`: public, pool eligible and released. */
export function listedCondition(now: Date) {
  return sql`p.visibility = 'public' AND p.eligible AND ${releasedCondition(now)}`;
}

/**
 * Browsing 全部论文: every collected journal paper, plus other listed items scoring at least the
 * browse floor. Searches still reach every listed item.
 */
export function browsedCondition(now: Date) {
  return sql`${listedCondition(now)} AND (p.journal_article OR p.score IS NULL OR p.score >= ${SELECTION.browseFloor})`;
}

/** Selected set: public, selected and released. */
export function selectedCondition(now: Date) {
  return sql`p.visibility = 'public' AND p.selected AND p.visible_after <= ${now}`;
}
