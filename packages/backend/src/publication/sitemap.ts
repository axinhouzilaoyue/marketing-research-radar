// XML sitemaps generated from the same public read layer as pages and feeds. The index points at
// pages, reports, items and a 48-hour news section; each file is regenerated at most every five minutes.
import type { ReportKind } from "@aihot/contracts/reports";
import { SITE } from "@aihot/site";
import { sql } from "../db.ts";
import { escapeXml } from "../lib/text.ts";
import { serverModules } from "../modules.ts";
import { thinPageCondition } from "./items.ts";
import { siteUrl } from "./links.ts";

const MAX_ITEMS = 45_000;
const MAX_NEWS = 1000;
const TTL_MS = 5 * 60 * 1000;
const NEWS_WINDOW_MS = 48 * 60 * 60 * 1000;
const NEWS_LANGUAGE = SITE.locale.toLowerCase().startsWith("zh-") ? SITE.locale.toLowerCase() : SITE.locale.split("-")[0]!.toLowerCase();

interface SitemapDocument {
  files: Record<string, string>;
  expiresAt: number;
}

interface Entry {
  loc: string;
  lastmod?: Date | null;
  newsTitle?: string | null;
}

const URLSET_OPEN = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;
const URLSET_CLOSE = `\n</urlset>\n`;

function urlset(entries: readonly Entry[]): string {
  const body = entries
    .map((entry) => {
      const parts = [`<loc>${escapeXml(siteUrl(entry.loc))}</loc>`];
      if (entry.lastmod) parts.push(`<lastmod>${entry.lastmod.toISOString()}</lastmod>`);
      return `<url>\n${parts.join("\n")}\n</url>`;
    })
    .join("\n");
  return `${URLSET_OPEN}${body}${URLSET_CLOSE}`;
}

function newsUrlset(entries: readonly Entry[]): string {
  const body = entries
    .filter((entry): entry is Entry & { lastmod: Date; newsTitle: string } => !!entry.lastmod && !!entry.newsTitle?.trim())
    .map((entry) => {
      const iso = entry.lastmod.toISOString();
      return `<url>\n<loc>${escapeXml(siteUrl(entry.loc))}</loc>\n<lastmod>${iso}</lastmod>\n<news:news>\n<news:publication>\n<news:name>${escapeXml(SITE.name)}</news:name>\n<news:language>${escapeXml(NEWS_LANGUAGE)}</news:language>\n</news:publication>\n<news:publication_date>${iso}</news:publication_date>\n<news:title>${escapeXml(entry.newsTitle.trim())}</news:title>\n</news:news>\n</url>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">\n${body}\n</urlset>\n`;
}

function indexOf(files: readonly string[]): string {
  const body = files.map((file) => `<sitemap><loc>${escapeXml(siteUrl(`/sitemaps/${file}`))}</loc></sitemap>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>\n`;
}

export async function loadSitemap(): Promise<SitemapDocument> {
  const now = new Date();
  const since = new Date(now.getTime() - NEWS_WINDOW_MS);
  const [reportRows, itemRows, newsRows] = await Promise.all([
    sql<{ kind: ReportKind; key: string; generated_at: Date }[]>`
      SELECT kind, key, generated_at FROM reports
      WHERE kind IN ('daily', 'weekly') ORDER BY kind, key DESC LIMIT 1000`,
    sql<{ id: string; timeline_at: Date; lastmod: Date }[]>`
      SELECT p.article_id AS id, p.timeline_at,
        greatest(p.updated_at, coalesce(p.visible_after, p.timeline_at)) AS lastmod
      FROM publications p JOIN articles a ON a.id = p.article_id JOIN sources s ON s.id = p.source_id
      WHERE p.visibility = 'public' AND p.eligible AND p.indexable AND NOT ${thinPageCondition()}
      ORDER BY p.timeline_at DESC, p.article_id DESC LIMIT ${MAX_ITEMS}`,
    sql<{ id: string; title: string; visible_after: Date }[]>`
      SELECT p.article_id AS id, p.title, p.visible_after
      FROM publications p JOIN articles a ON a.id = p.article_id JOIN sources s ON s.id = p.source_id
      WHERE p.visibility = 'public' AND p.selected AND p.indexable AND NOT ${thinPageCondition()}
        AND p.visible_after >= ${since}
      ORDER BY p.visible_after DESC, p.article_id DESC LIMIT ${MAX_NEWS}`,
  ]);

  const moduleEntries = (await Promise.all(serverModules().map(async (m) => (await m.sitemap?.entries?.(false)) ?? []))).flat();
  const pages: Entry[] = [
    { loc: "/" },
    { loc: "/all" },
    { loc: "/directions" },
    { loc: "/daily" },
    { loc: "/weekly" },
    { loc: "/about" },
    { loc: "/agent" },
    { loc: "/terms" },
    { loc: "/privacy" },
    { loc: "/changelog" },
    ...moduleEntries.filter((entry) => !["/", "/all", "/daily", "/weekly"].includes(entry.loc)).map((entry) => ({
      loc: entry.loc, lastmod: entry.lastmod ?? null,
    })),
  ];
  const reports: Entry[] = reportRows.map((row) => ({
    loc: `/${row.kind}/${row.key}`,
    lastmod: row.generated_at,
  }));
  const items: Entry[] = itemRows.map((row) => ({ loc: `/items/${row.id}`, lastmod: row.lastmod }));
  const news: Entry[] = newsRows.map((row) => ({
    loc: `/items/${row.id}`,
    lastmod: row.visible_after,
    newsTitle: row.title,
  }));

  const files: Record<string, string> = {
    "pages.xml": urlset(pages),
    "reports.xml": urlset(reports),
    "items.xml": urlset(items),
    "news.xml": newsUrlset(news),
  };
  files["sitemap.xml"] = indexOf(Object.keys(files));
  return { files, expiresAt: Date.now() + TTL_MS };
}
