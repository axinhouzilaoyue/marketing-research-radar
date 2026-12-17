const CROSSREF_SELECT = [
  "DOI", "title", "author", "container-title", "published-online", "published-print", "published", "issued", "created",
  "abstract", "type", "ISSN", "volume", "issue", "page", "publisher", "link",
].join(",");

/** Each poll overlaps the previous two weeks, so late Crossref deposits are still picked up. */
export const CROSSREF_LOOKBACK_DAYS = 14;

/**
 * Existing sources saved before the overlap changed keep their old `since` offset in the database.
 * Widen it at read time, so an upgrade gets the same 14-day recovery window without rewriting
 * admin-edited source configuration. A wider admin window is kept as-is.
 */
export function normalizeCrossrefLookback(config: Record<string, any>): Record<string, any> {
  const aihot = config._aihot && typeof config._aihot === "object" && !Array.isArray(config._aihot)
    ? config._aihot as Record<string, unknown>
    : {};
  let next = config;
  const vars = config.urlDateVars;
  const since = vars && typeof vars === "object" && !Array.isArray(vars)
    ? (vars as Record<string, unknown>).since
    : null;
  if (since && typeof since === "object" && !Array.isArray(since)) {
    const current = Number((since as Record<string, unknown>).offsetDays);
    if (!Number.isInteger(current) || current > -CROSSREF_LOOKBACK_DAYS) {
      next = {
        ...next,
        urlDateVars: {
          ...(vars as Record<string, unknown>),
          since: { ...(since as Record<string, unknown>), offsetDays: -CROSSREF_LOOKBACK_DAYS },
        },
      };
    }
  }
  if (aihot.initialBackfillMonths === undefined) {
    next = { ...next, _aihot: { ...aihot, initialBackfillMonths: 1 } };
  }
  return next;
}

/** Shared Crossref collector config for a journal source, used by the seed preset and the admin form. */
export function crossrefJournalConfig(issn: string, name: string): Record<string, unknown> {
  return {
    url: `https://api.crossref.org/journals/${issn}/works?filter=from-pub-date:{since},until-pub-date:{until}&rows=100&sort=published&order=desc&select=${CROSSREF_SELECT}`,
    urlDateVars: { since: { offsetDays: -CROSSREF_LOOKBACK_DAYS }, until: { offsetDays: 0 } },
    itemsPath: "message.items",
    titlePaths: ["title.0"],
    summaryPaths: ["abstract"],
    summaryIsBody: true,
    paperMetaFormat: "crossref",
    requireAuthors: true,
    externalIdPath: "DOI",
    urlTemplate: "https://doi.org/{raw:DOI}",
    headers: { "User-Agent": "MarketingResearchRadar/1.0" },
    sortByPublishedAt: true,
    skipPageExtraction: true,
    academicMeta: { sourceType: "journal", journal: name, stage: "正式发表" },
    _aihot: { initialBackfillMonths: 1 },
  };
}
