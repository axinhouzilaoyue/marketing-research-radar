// The config keys each kind of source implements. Anything else is refused: a key a collector does not
// know would otherwise fall back silently to the generic parse (menus and sentence fragments as
// articles, dates never found).
import { isValidPublisherPrefix } from "../content/provenance.ts";
import { serverModules } from "../modules.ts";
import type { SourceRow } from "./types.ts";

// Rules applied in collect.ts to every kind read through collectSource.
const PUBLISHER = ["publisherRole", "publisherUrlPrefixes", "publisherRequiresDiscovery"];
const COLLECTED = [...PUBLISHER, "_aihot", "allowUrlPrefixes", "denyUrlPrefixes", "ingestNoiseFilter", "itemUrlPrefixRewrite", "sortByPublishedAt", "detail", "fetchPublicContent", "publishedAfter", "acceptLanguage", "academicMeta"];

const KEYS: Record<SourceRow["kind"], string[]> = {
  rss: [...COLLECTED, "feedUrl", "summaryIsBody", "preserveUrlFragment", "allowCategories", "denyCategories", "publishedAtUtcOffset"],
  web_list: [
    ...COLLECTED, "url", "baseUrl", "parseMode", "adapter", "cacheToleranceSeconds", "linksStartLine", "preserveUrlFragment",
    "itemSelector", "linkSelector", "titleSelector", "authorSelector", "publishedAtSelector", "publishedAtRegex", "publishedAtUtcOffset",
  ],
  json_list: [
    ...COLLECTED, "url", "mode", "method", "headers", "bodyJson", "jsonKey", "windowVar", "adapter", "journalId", "issueCount",
    "itemsPath", "itemsObjectValues", "skipPageExtraction",
    "titlePaths", "summaryPaths", "summaryIsBody", "authorPaths", "publishedAtPath", "publishedAtUnit", "publishedAtUtcOffset", "externalIdPath",
    "urlTemplate", "urlTemplateFallback", "publishedAtForFallbackUrl", "requireBoolean", "minNumeric",
    "paperMetaFormat", "requireAuthors", "urlDateVars",
  ],
  // X accounts are mostly read in shards, which apply only these.
  x_search: [...PUBLISHER, "_aihot", "ingestNoiseFilter", "itemUrlPrefixRewrite", "query", "searchType", "xUserId"],
  mp_account: [...PUBLISHER, "wxid", "ghid", "nickname"],
  external: [...PUBLISHER],
};

// Objects with fixed keys (headers and bodyJson are request data, free-form).
const NESTED: Record<string, string[]> = {
  // initialBackfillLimit is ignored since first imports are no longer capped; still accepted for saved sources.
  _aihot: ["initialBackfillMonths", "initialBackfillLimit"],
  ingestNoiseFilter: ["dropMarkers", "dropMarkersTitleOnly", "keepIfMatches"],
  itemUrlPrefixRewrite: ["from", "to"],
  requireBoolean: ["path", "equals"],
  minNumeric: ["path", "min"],
  detail: [
    "maxFetches", "publishedAtSelector", "publishedAtRegex", "publishedAtUtcOffset", "publishedAtAuthoritative", "upgradeDatePrecision",
    "titleSelector", "titleRegex", "titleAuthoritative", "summarySelector", "authorSelector", "preserve", "bodyUrlSuffix",
  ],
};

/** Article widgets to preserve (PreserveRule in content/readable.ts): { selector, as: "pre" | "table" }, a code block's `code` and `caption` parts. */
const preserveRules = (value: unknown) => Array.isArray(value) && value.every((rule) => {
  if (!rule || typeof rule !== "object") return false;
  const selector = (key: string) => typeof rule[key] === "string" && rule[key].trim() !== "";
  const parts = rule.as === "pre" ? ["code", "caption"] : rule.as === "table" ? [] : null;
  return parts !== null && selector("selector") && Object.keys(rule).every((key) => key === "selector" || key === "as" || parts.includes(key) && selector(key));
});

const VALUES: Record<string, string[]> = {
  publisherRole: ["organization", "person"],
  paperMetaFormat: ["crossref"],
  parseMode: ["html", "markdown", "docusaurus_changelog", "markdown_changelog", "intercom_changelog"],
};

// An Accept-Language value: language ranges with optional weights, e.g. "en-US,en;q=0.9".
const LANGUAGE_RANGE = String.raw`(?:[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*|\*)(?:;q=(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?))?`;
const ACCEPT_LANGUAGE = new RegExp(`^${LANGUAGE_RANGE}(?: *, *${LANGUAGE_RANGE})*$`);

function utcInstant(value: unknown): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === (value.includes(".") ? value : value.replace(/Z$/, ".000Z"));
}

/** The config entries a source of this kind would ignore or cannot run, e.g. ["adapter=site_cards", "detail.titleFoo"]. */
export function unsupportedConfig(kind: SourceRow["kind"], config: Record<string, unknown>): string[] {
  const allowed = new Set(KEYS[kind] ?? []);
  const moduleKeys = new Map<string, (value: unknown) => boolean>();
  for (const mod of serverModules()) {
    for (const use of Object.values(mod.sourceUses ?? {})) {
      for (const [k, validate] of Object.entries(use.configKeys ?? {})) moduleKeys.set(k, validate);
    }
  }
  const out: string[] = [];
  for (const [key, value] of Object.entries(config ?? {})) {
    const moduleValidator = moduleKeys.get(key);
    if (moduleValidator) {
      if (!moduleValidator(value)) out.push(key);
    } else if (!allowed.has(key)) out.push(key);
    else if (key === "adapter") {
      const adapters = kind === "json_list" ? ["cqvip_journal"] : ["mimo_home"];
      if (!adapters.includes(String(value))) out.push(`${key}=${String(value)}`);
    }
    else if (key === "journalId" && (kind !== "json_list" || typeof value !== "string" || !value.trim())) out.push(key);
    else if (key === "issueCount" && !(Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 4)) out.push(key);
    else if (key === "skipPageExtraction" && typeof value !== "boolean") out.push(key);
    else if (key === "publisherRequiresDiscovery" && (typeof value !== "boolean"
      || value && (!Array.isArray(config.publisherUrlPrefixes) || config.publisherUrlPrefixes.length === 0))) out.push(key);
    else if (key === "xUserId" && (typeof value !== "string" || !/^\d+$/.test(value))) out.push(key);
    else if (key === "publishedAfter" && !utcInstant(value)) out.push(key);
    else if (key === "publishedAtForFallbackUrl" && (typeof value !== "boolean"
      || value && (!config.urlTemplate || !config.urlTemplateFallback || !config.publishedAtPath))) out.push(key);
    else if (key === "requireAuthors" && typeof value !== "boolean") out.push(key);
    else if (key === "authorSelector" && (typeof value !== "string" || !value.trim())) out.push(key);
    else if (key === "academicMeta") {
      const m = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
      const allowed = new Set(["sourceType", "journal", "stage", "language"]);
      const types = new Set(["journal", "conference", "preprint", "industry", "policy", "other"]);
      if (!m || Object.keys(m).some((k) => !allowed.has(k))
        || !types.has(String(m.sourceType ?? "journal"))) out.push(key);
    } else if (key === "urlDateVars") {
      const vars = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
      const valid = vars && Object.keys(vars).length <= 10 && Object.entries(vars).every(([name, spec]) => {
        const s = spec && typeof spec === "object" && !Array.isArray(spec) ? spec as Record<string, unknown> : null;
        const offset = Number(s?.offsetDays);
        return /^[a-zA-Z][a-zA-Z0-9_]*$/.test(name) && s && Object.keys(s).every((k) => k === "offsetDays")
          && Number.isInteger(offset) && offset >= -3650 && offset <= 0;
      });
      if (!valid) out.push(key);
    }
    else if (key === "acceptLanguage" && (typeof value !== "string" || !ACCEPT_LANGUAGE.test(value))) out.push(key);
    else if (key === "publisherUrlPrefixes" && (!Array.isArray(value) || !value.every(isValidPublisherPrefix))) out.push(key);
    else if (VALUES[key] && !VALUES[key]!.includes(String(value))) out.push(`${key}=${String(value)}`);
    else if (NESTED[key] && value && typeof value === "object") {
      for (const sub of Object.keys(value)) if (!NESTED[key]!.includes(sub)) out.push(`${key}.${sub}`);
      if (key === "detail" && "preserve" in value && !preserveRules((value as { preserve: unknown }).preserve)) out.push("detail.preserve");
    }
  }
  if (config?.adapter === "cqvip_journal" && (kind !== "json_list" || typeof config.journalId !== "string" || !config.journalId.trim())) {
    out.push("adapter=cqvip_journal");
  }
  return out;
}

export class UnsupportedConfig extends Error {
  readonly statusCode = 400;
}

/** Refuses a config with entries its kind does not implement (admin create, edit and preview). */
export function assertSupportedConfig(kind: SourceRow["kind"], config: Record<string, unknown>): void {
  const bad = unsupportedConfig(kind, config);
  if (bad.length) throw new UnsupportedConfig(`不支持的配置项：${bad.join("、")}`);
}
