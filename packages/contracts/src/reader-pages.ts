import { MODULES } from "@aihot/site/modules";

/** Matches a route pattern (e.g. `/items/:id/original`) against a pathname. */
export function matchRoutePattern(pattern: string, pathname: string): boolean {
  const split = (p: string) => p.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  const pat = split(pattern);
  const segs = split(pathname);
  if (pathname.replace(/\/+$/, "").includes("//")) return false;
  let i = 0;
  for (; i < pat.length; i++) {
    const p = pat[i]!;
    if (p === "*") return true;
    const optional = p.endsWith("?");
    const core = optional ? p.slice(0, -1) : p;
    if (i >= segs.length) return optional && i === pat.length - 1;
    const s = segs[i]!;
    if (core.startsWith(":")) {
      if (!s) return false;
      continue;
    }
    if (core.toLowerCase() !== s.toLowerCase()) return false;
  }
  return i === segs.length;
}

interface ReaderPage {
  path: string;
  file: string;
  id?: string;
}

/** Public reader pages served by the web app. */
export const READER_PAGES: readonly ReaderPage[] = [
  { path: "", file: "routes/home.tsx" },
  { path: "all", file: "routes/all.tsx" },
  { path: "all/search-busy", file: "routes/search-busy.tsx", id: "all-search-busy" },
  { path: "search-busy", file: "routes/search-busy.tsx", id: "search-busy" },
  { path: "items/:id", file: "routes/item.tsx" },
  { path: "items/:id/original", file: "routes/item.tsx", id: "item-original" },
  { path: "daily", file: "routes/report-latest.tsx", id: "daily-latest" },
  { path: "daily/archive", file: "routes/daily-archive.tsx" },
  { path: "daily/:key", file: "routes/report-detail.tsx", id: "daily-detail" },
  { path: "weekly", file: "routes/report-latest.tsx", id: "weekly-latest" },
  { path: "weekly/:key", file: "routes/report-detail.tsx", id: "weekly-detail" },
  { path: "about", file: "routes/about.tsx" },
  { path: "terms", file: "routes/terms.tsx" },
  { path: "privacy", file: "routes/privacy.tsx" },
  { path: "changelog", file: "routes/changelog.tsx" },
  { path: "more", file: "routes/more.tsx" },
  { path: "starred", file: "routes/starred.tsx" },
  { path: "agent", file: "routes/agent.tsx" },
];

let registered: readonly string[] | null = null;

/** Every public page registered on this site (engine pages plus installed modules). */
export function registeredPages(): readonly string[] {
  registered ??= [
    ...READER_PAGES.map((p) => `/${p.path}`),
    ...MODULES.flatMap((m) => (m.pages ?? []).flatMap((p) => ("layout" in p ? p.pages : [p]))
      .filter((p) => !p.gray && !p.admin)
      .map((p) => `/${p.path}`)),
  ];
  return registered;
}

export function hasRegisteredPage(pathname: string): boolean {
  return registeredPages().some((pattern) => matchRoutePattern(pattern, pathname));
}
