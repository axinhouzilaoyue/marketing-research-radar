// Pure HTTP origin-cache helpers shared by apps/api and apps/web: Accept-Encoding selection,
// remaining-TTL rewriting (so origin caching never restarts an edge or browser lifetime), and
// scope-based invalidation matching.
import { PUBLIC_API_CATEGORY_KEYS } from "./taxonomy.ts";

export type PrecompressedEncoding = "br" | "gzip";

/** Parse an Accept-Encoding header and pick the best supported pre-compressed encoding (or null for identity). */
export function selectContentEncoding(header: string | string[] | undefined): PrecompressedEncoding | null {
  if (!header) return null;
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (!raw) return null;
  let brQ = -1;
  let gzipQ = -1;
  let identityQ = -1;
  let starQ = -1;
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const semi = trimmed.indexOf(";");
    const token = (semi >= 0 ? trimmed.slice(0, semi) : trimmed).trim().toLowerCase();
    let q = 1;
    if (semi >= 0) {
      const m = /(?:^|;)\s*q=([0-9.]+)/i.exec(trimmed.slice(semi + 1));
      if (m) {
        const parsed = Number(m[1]);
        q = Number.isFinite(parsed) ? parsed : 0;
      }
    }
    if (token === "br") brQ = q;
    else if (token === "gzip") gzipQ = q;
    else if (token === "identity") identityQ = q;
    else if (token === "*") starQ = q;
  }
  const br = brQ >= 0 ? brQ : starQ > 0 ? starQ : 0;
  const gzip = gzipQ >= 0 ? gzipQ : starQ > 0 ? starQ : 0;
  if (identityQ > Math.max(br, gzip)) return null;
  if (br > 0 && br >= gzip) return "br";
  if (gzip > 0) return "gzip";
  return null;
}

export interface ParsedCacheLifetime {
  /** Absolute wall-clock expiry in ms for shared caches (CDN/origin). Never serve after this instant. */
  expiresAtMs: number;
  /** Absolute wall-clock expiry in ms for browser caches. Never renewed past original max-age deadline. */
  browserExpiresAtMs: number;
  /** Original max-age in seconds (null if absent). */
  origMaxAge: number | null;
  /** Original s-maxage in seconds (null if absent). */
  origSMaxAge: number | null;
  /** Original Cache-Control header value. */
  origCacheControl: string;
  /** True if X-Accel-Expires carried an absolute @timestamp deadline. */
  hasAbsoluteDeadline: boolean;
}

const PRIVATE_OR_NOCACHE = /(?:^|,)\s*(?:private|no-store|no-cache)(?:,|$|=)/i;

/** Decodes percent-encoding in a URL pathname safely so cache eviction matches routed paths. */
export function canonicalCachePath(pathname: string): string {
  if (!pathname.includes("%")) return pathname;
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

/**
 * Computes the absolute expiry of a cacheable 200 response from Cache-Control and optional X-Accel-Expires.
 * Returns null when the response must not enter the shared origin cache (or has < 2 s left).
 */
export function parseCacheLifetime(
  cacheControl: string | undefined,
  xAccelExpires: string | undefined,
  nowMs: number,
): ParsedCacheLifetime | null {
  if (!cacheControl || PRIVATE_OR_NOCACHE.test(cacheControl)) return null;
  const sMaxMatch = /(?:^|,)\s*s-maxage=(\d+)/i.exec(cacheControl);
  const maxMatch = /(?:^|,)\s*max-age=(\d+)/i.exec(cacheControl);
  const origSMaxAge = sMaxMatch ? Number(sMaxMatch[1]) : null;
  const origMaxAge = maxMatch ? Number(maxMatch[1]) : null;
  const ttlSec = origSMaxAge ?? origMaxAge ?? 0;
  if (!Number.isFinite(ttlSec) || ttlSec < 2) return null;

  const baseSec = Math.floor(nowMs / 1000);
  let expiresAtSec = baseSec + ttlSec;
  let hasAbsoluteDeadline = false;
  if (xAccelExpires) {
    const trimmed = xAccelExpires.trim();
    if (trimmed === "0") return null;
    if (trimmed.startsWith("@")) {
      const deadlineSec = Number(trimmed.slice(1));
      if (!Number.isFinite(deadlineSec)) return null;
      expiresAtSec = Math.min(expiresAtSec, deadlineSec);
      hasAbsoluteDeadline = true;
    }
  }
  if (expiresAtSec - baseSec < 2) return null;
  const browserExpiresAtSec = origMaxAge !== null
    ? Math.min(expiresAtSec, baseSec + origMaxAge)
    : expiresAtSec;
  return {
    expiresAtMs: expiresAtSec * 1000,
    browserExpiresAtMs: browserExpiresAtSec * 1000,
    origMaxAge,
    origSMaxAge,
    origCacheControl: cacheControl,
    hasAbsoluteDeadline,
  };
}

/**
 * Rewrites Cache-Control for a cached response served at `nowMs`.
 * Uses HTTP integer-second alignment (matching the Date header) so cold responses preserve
 * their exact configured TTL while subsequent hits strictly tick down without restarting either deadline.
 */
export function rewriteCacheControl(lifetime: ParsedCacheLifetime, nowMs: number): string {
  const nowSec = Math.floor(nowMs / 1000);
  const remainingShared = Math.floor(lifetime.expiresAtMs / 1000) - nowSec;
  if (remainingShared <= 0) return "no-cache";
  const remainingBrowser = Math.max(0, Math.min(remainingShared, Math.floor(lifetime.browserExpiresAtMs / 1000) - nowSec));
  let out = lifetime.origCacheControl;
  if (lifetime.origSMaxAge !== null) {
    out = out.replace(/((?:^|,)\s*s-maxage=)\d+/i, `$1${Math.min(lifetime.origSMaxAge, remainingShared)}`);
  }
  if (lifetime.origMaxAge !== null) {
    out = out.replace(/((?:^|,)\s*max-age=)\d+/i, `$1${Math.min(lifetime.origMaxAge, remainingBrowser)}`);
  }
  return out;
}

const LIST_PATH = /^\/(?:$|all(?:\/|\.data|$)|directions(?:\/|\.data|$)|feed(?:\/|\.xml|$)|sitemap\.xml$|api\/site\/(?:timeline|pool|stats)$|api\/v1\/(?:items|selected)(?:\/|$)|api\/v1\/agent\/(?:latest|search)$|api\/radar\/public\/directions$)/;
const REPORT_PATH = /^\/(?:daily|weekly)(?:\/|\.data|$)|^\/feed\/(?:daily|weekly)(?:\.xml|\/|$)|^\/og\/reports\/|^\/api\/(?:site\/reports|v1\/(?:dailies|weeklies)|v1\/agent\/(?:daily|weekly))(?:\/|$)|^\/sitemap\.xml$/;

/** Single source of truth for every static public-cache invalidation scope. */
export const STATIC_CACHE_SCOPES = [
  "all",
  "display",
  "lists",
  "reports",
  "media-revocations",
] as const;

/** Single source of truth for every parameterized public-cache invalidation scope prefix. */
export const PREFIXED_CACHE_SCOPES = [
  "article:",
  "content-wide:",
] as const;

export type StaticCacheScope = (typeof STATIC_CACHE_SCOPES)[number];
export type PrefixedCacheScopePrefix = (typeof PREFIXED_CACHE_SCOPES)[number];
export type PrefixedCacheScope = `${PrefixedCacheScopePrefix}${string}`;
export type PublicCacheScope = StaticCacheScope | PrefixedCacheScope;

/**
 * Decides whether a cached response at `pathname` (without query string) must be evicted for `scope`.
 * Unknown scopes fail closed (evict everything).
 */
export function shouldEvictPath(pathname: string, scope: string): boolean {
  if (!scope || scope === "all") return true;
  if (scope === "display") return true;
  if (scope === "media-revocations") return false;
  const path = canonicalCachePath(pathname);
  if (scope === "lists") {
    return LIST_PATH.test(path) || /^\/(?:og\/pages\/|api\/radar\/public\/directions$)/.test(path);
  }
  if (scope.startsWith("article:")) {
    const id = scope.slice("article:".length);
    if (!id) return true;
    return path.includes(`/${id}`) || /^\/feed\/full|^\/sitemap\.xml$/.test(path);
  }
  if (scope.startsWith("content-wide:")) {
    const id = scope.slice("content-wide:".length);
    if (!id) return true;
    return path.includes(`/${id}`) || LIST_PATH.test(path) || REPORT_PATH.test(path);
  }
  if (scope === "reports") return REPORT_PATH.test(path);
  return true;
}

const QUERYLESS_FILES = /^\/(?:robots\.txt|manifest\.webmanifest|openapi-v1\.json|llms\.txt|sitemap\.xml|favicon\.ico|icon\.png|icon-192\.png|apple-icon\.png|logo\.svg|feed\.xml|feed\/.*)$/;
const SITE_QUERYLESS = /^\/(?:meta|contact|stats|changelog|items\/(?!availability$)[^/]+(?:\/original)?)$/;
const HOME_PARAMS = new Set(["channel", "category", "tag", "q"]);
const POOL_PARAMS = new Set([...HOME_PARAMS, "tab", "page"]);
const TIMELINE_PARAMS = new Set(["channel", "category", "tag", "limit", "cursor"]);
const TRACKING_PARAM = /^(?:utm_.*|fbclid|gclid|spm|from|ref|_routes)$/i;

function sortedKey(path: string, params: URLSearchParams, allow?: Set<string>, dropTracking = false): string {
  const kept = new URLSearchParams();
  for (const [name, value] of params) {
    if ((!allow || allow.has(name)) && !(dropTracking && TRACKING_PARAM.test(name))) kept.append(name, value);
  }
  kept.sort();
  return kept.size ? path + "?" + kept : path;
}

/** Keep the wire path. Different spellings need not reach the same router endpoint. */
export function originCacheKey(path: string, search: string): string | null {
  if (!search || QUERYLESS_FILES.test(path)) return path;
  if (!path.startsWith("/api/v1/") && !path.startsWith("/api/site/")) return path + search;
  const params = new URLSearchParams(search);
  if (path === "/api/v1/selected/snapshot" && params.has("page")) return null;
  if (path.startsWith("/api/site/")) {
    for (const [key, value] of params) if (key.includes("\0") || value.includes("\0")) return null;
    const route = path.slice("/api/site".length) || "/";
    if (SITE_QUERYLESS.test(route)) return path;
    if (route === "/timeline") return sortedKey(path, params, TIMELINE_PARAMS);
    if (route === "/pool") return sortedKey(path, params, POOL_PARAMS);
  }
  if (new Set(params.keys()).size !== params.size) return path + search;
  return sortedKey(path, params);
}

export function pageCacheKey(path: string, search: string): string {
  if (!search || QUERYLESS_FILES.test(path)) return path;
  const route = path.replace(/\.data$/, "") || "/";
  if (/^\/(?:about|changelog|privacy|terms|more|starred|items\/.+|daily(?:\/.*)?|weekly(?:\/.*)?|directions)$/.test(route)) return path;
  const allow = route === "/" || route === "/_" ? HOME_PARAMS : route === "/all" ? POOL_PARAMS : undefined;
  return sortedKey(path, new URLSearchParams(search), allow, true);
}

/** No route serves stale data while the database listener is down; keep the hook for callers. */
export function isFailOpenReadPath(_pathname: string): boolean {
  return false;
}

export type L0SnapshotKind = "page" | "md" | "rss" | "sitemap" | "v1";

/** Canonical queryless public route eligible for L0 pre-compressed disk snapshots. */
export interface L0SnapshotRoute {
  /** Exact canonical queryless pathname (e.g. "/", "/feed.xml", "/api/v1/items"). */
  path: string;
  /** Fixed relative path under `<AIHOT_DATA_DIR>/snapshots/slot-<port>/` (never derived from untrusted `$uri`). */
  file: string;
  kind: L0SnapshotKind;
}

/** Core engine canonical routes materialized into L0 disk snapshots (module routes append via ServerModule.l0Routes). */
export function engineL0Routes(): L0SnapshotRoute[] {
  const rss: L0SnapshotRoute[] = [
    { path: "/feed.xml", file: "xml/feed.xml", kind: "rss" },
    { path: "/feed/full.xml", file: "xml/feed-full.xml", kind: "rss" },
    { path: "/feed/all.xml", file: "xml/feed-all.xml", kind: "rss" },
    { path: "/feed/daily.xml", file: "xml/feed-daily.xml", kind: "rss" },
    { path: "/feed/weekly.xml", file: "xml/feed-weekly.xml", kind: "rss" },
    ...PUBLIC_API_CATEGORY_KEYS.flatMap((cat): L0SnapshotRoute[] => [
      { path: `/feed/category/${cat}.xml`, file: `xml/feed-cat-${cat}.xml`, kind: "rss" },
      { path: `/feed/full/category/${cat}.xml`, file: `xml/feed-full-cat-${cat}.xml`, kind: "rss" },
    ]),
  ];
  return [
    { path: "/", file: "pages/index.html", kind: "page" },
    { path: "/all", file: "pages/all.html", kind: "page" },
    { path: "/daily", file: "pages/daily.html", kind: "page" },
    { path: "/weekly", file: "pages/weekly.html", kind: "page" },
    ...rss,
    { path: "/sitemap.xml", file: "xml/sitemap.xml", kind: "sitemap" },
    { path: "/api/v1/items", file: "v1/items.json", kind: "v1" },
    { path: "/api/v1/dailies", file: "v1/dailies.json", kind: "v1" },
    { path: "/api/v1/weeklies", file: "v1/weeklies.json", kind: "v1" },
  ];
}
