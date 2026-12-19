// RSS feeds. GUID = article id (isPermaLink=false), <link> = the site's page, pubDate = source
// publication time (none when it is unknown). Summary feeds never carry content:encoded; full feeds
// inline bodies only for sources that explicitly allow redistribution.
import { REPORT_NAMES, type ReportKind } from "@aihot/contracts/reports";
import { PUBLIC_API_CATEGORY_KEYS, feedCategoryLabel, toPublicApiCategory, type PublicApiCategoryKey } from "@aihot/contracts/taxonomy";
import { EDITION_WHEN, REPORTS, SITE, subjectAfter } from "@aihot/site";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import { escapeXml } from "../lib/text.ts";
import { filterCover, filterMediaItems, LONGEST_CACHE_SECONDS, proxyBodyImages, stripBodyImages } from "../media/imgproxy.ts";
import { withCover, type Cover } from "../content/cover.ts";
import { feedIssues, type FeedIssue } from "./reports.ts";
import { textToHtml } from "../content/sanitize.ts";
import { quotedTweetIdSql, xArticleBody } from "../content/posts.ts";
import { PUBLIC_ITEM_COLUMNS, exportTranslation, publicCategoryCondition, xView, type ItemRow } from "./items.ts";
import { publicSourceName } from "./rules.ts";
import { browsedCondition, selectedCondition } from "./scope.ts";
import { siteUrl } from "./links.ts";
import { applyDisplayToPaper, getDisplay } from "../radar/settings.ts";

const SELECTED_ITEMS_KEPT = 50;
const ALL_ITEMS_KEPT = 200;
const ISSUES_KEPT: Record<ReportKind, number> = { daily: 30, weekly: 12 };

const FEEDS = {
  selected: {
    path: "/feed.xml", homePath: "/", pollHintMinutes: 30,
    title: `${SITE.name} — 精选`,
    description: `最新 ${SELECTED_ITEMS_KEPT} 条 ${SITE.name} 精选摘要，附期刊与作者信息、站内阅读与原文链接；想在阅读器里直接看全文，可改订 /feed/full.xml。`,
  },
  "selected-full": {
    path: "/feed/full.xml", homePath: "/", pollHintMinutes: 30,
    title: `${SITE.name} — 精选全文`,
    description: `最新 ${SELECTED_ITEMS_KEPT} 条 ${SITE.name} 精选；允许转载的来源会直接附上全文，其余提供摘要与阅读链接。`,
  },
  all: {
    path: "/feed/all.xml", homePath: "/all", pollHintMinutes: 30,
    title: `${SITE.name} — ${subjectAfter("全部", "论文与动态")}`,
    description: `${subjectAfter("最近 7 天发布的", "论文与动态")}，按发布时间倒序，已过滤重复和低价值内容。`,
  },
  daily: {
    path: "/feed/daily.xml", homePath: "/daily", pollHintMinutes: 30,
    title: `${SITE.name} ${REPORT_NAMES.daily}`,
    description: `${SITE.name} ${EDITION_WHEN.daily}（北京时间）发布的精选日报，保留最近 ${ISSUES_KEPT.daily} 期。`,
  },
  weekly: {
    path: "/feed/weekly.xml", homePath: "/weekly", pollHintMinutes: 180,
    title: `${SITE.name} ${REPORT_NAMES.weekly}`,
    description: `${SITE.name} ${EDITION_WHEN.weekly}（北京时间）发布的周报：整理自上周日报的${REPORTS.entry.noun}，按栏目归类并附总述，保留最近 ${ISSUES_KEPT.weekly} 期。`,
  },
};

/** A category feed inherits the metadata of the feed it narrows. */
export function feedMeta(id: ItemFeedKind | ReportKind) {
  return FEEDS[id];
}

/** RSS <author> needs an address: a no-reply one on the site's own domain. */
function author(): string {
  return `noreply@${new URL(config.siteUrl).hostname}`;
}

function cdata(s: string): string {
  return `<![CDATA[${s.replace(/]]>/g, "]]]]><![CDATA[>").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")}]]>`;
}

function channel(meta: { title: string; description: string; homePath: string; selfPath: string; ttl: number }, items: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${escapeXml(meta.title)}</title>
    <link>${escapeXml(siteUrl(meta.homePath))}</link>
    <description>${escapeXml(meta.description)}</description>
    <language>zh-CN</language>
    <atom:link href="${escapeXml(siteUrl(meta.selfPath))}" rel="self" type="application/rss+xml" />
    <ttl>${meta.ttl}</ttl>
    <generator>${escapeXml(`${SITE.name} (${siteUrl("/agent")})`)}</generator>
${items.join("\n")}
  </channel>
</rss>
`;
}

type FeedRow = Pick<ItemRow, "id" | "title" | "summary" | "url" | "category" | "published_at" | "source_name" | "paper_meta"> &
  { selected: boolean; original_title: string | null } &
  Partial<Pick<ItemRow, "channel" | "x_post" | "x_article" | "zh_text" | "quoted_zh" | "language" | "stripped_images"> & {
    syndicate: boolean; body_text: string | null; body_html: string | null; cover: Cover | null; tr_html: string | null; tr_complete: boolean | null;
  }>;

const FEED_IMAGE_SECONDS = LONGEST_CACHE_SECONDS;

/** The body a full feed carries: a Chinese translation when available, else the original, with attribution. */
function fullContent(r: FeedRow, aihot: string): string | null {
  let html: string | null = null;
  const x = r.channel === "x" ? xView({ x_post: r.x_post ?? null, x_article: r.x_article ?? null, zh_text: r.zh_text ?? null, quoted_zh: r.quoted_zh ?? null, stripped_images: r.stripped_images }) : null;
  if (x) {
    const article = r.x_article?.html;
    html = article
      ? exportTranslation({ language: r.language, body_text: r.x_article?.text ?? "", tr_html: r.tr_html, tr_complete: r.tr_complete }) ?? xArticleBody(String(r.x_post?.text ?? ""), article)
      : textToHtml(x.translation ?? x.text);
    if (x.quoted?.text) {
      const quoted = x.quoted.translation ?? x.quoted.text;
      html += `<blockquote><p>引用 @${escapeXml(x.quoted.handle)}：</p>${textToHtml(quoted)}${x.quoted.url ? `<p><a href="${escapeXml(x.quoted.url)}">${escapeXml(x.quoted.url)}</a></p>` : ""}</blockquote>`;
    }
    for (const media of filterMediaItems(r.x_post?.media, r.stripped_images)) {
      const url = String(media.url ?? "");
      if (!/^https?:\/\//i.test(url)) continue;
      html += media.kind === "video"
        ? `<p><a href="${escapeXml(url)}">视频</a></p>`
        : `<p><img src="${escapeXml(url)}" alt="${escapeXml(String(media.alt ?? ""))}"></p>`;
    }
  } else if (r.body_html) {
    html = withCover(exportTranslation(r) ?? r.body_html, filterCover(r.cover, r.stripped_images), r.body_html);
  }
  if (!html) return null;
  html = stripBodyImages(html, r.stripped_images);
  const credit = `<p>—— 本文由 ${escapeXml(SITE.name)} 聚合整理，完整版与${escapeXml(subjectAfter("更多", "动态"))}见 <a href="${aihot}">${aihot}</a></p>`;
  return `${proxyBodyImages(html, true, FEED_IMAGE_SECONDS)}${credit}`;
}

function itemXml(r: FeedRow, includeContent: boolean): string {
  const aihot = siteUrl(`/items/${r.id}`);
  const summary = r.summary ? `<p>${escapeXml(r.summary)}</p>\n` : "";
  const paper = r.paper_meta;
  const citation = paper ? [
    paper.journal,
    paper.stage,
    paper.volume ? `第 ${paper.volume} 卷` : null,
    paper.issue ? `第 ${paper.issue} 期` : null,
    paper.pages,
    paper.doi ? `DOI: ${paper.doi}` : null,
  ].filter(Boolean).join(" · ") : "";
  const bibliographic = paper ? [
    paper.authors.length ? `<p>${escapeXml(paper.authors.join("、"))}</p>` : "",
    citation ? `<p>${escapeXml(citation)}</p>` : "",
    r.original_title && r.original_title !== r.title ? `<p>原标题：${escapeXml(r.original_title)}</p>` : "",
  ].filter(Boolean).join("\n") : "";
  const pdf = paper?.pdfUrl ? ` · <a href="${escapeXml(paper.pdfUrl)}">查看 PDF</a>` : "";
  const description = `${summary}${bibliographic ? `${bibliographic}\n` : ""}<p>🔗 <a href="${escapeXml(r.url)}">阅读原文</a>${pdf}</p>\n<p>via ${escapeXml(SITE.name)} · <a href="${aihot}">${aihot}</a></p>`;
  const publicCategory = toPublicApiCategory(r.category);
  const category = publicCategory ? `\n      <category>${escapeXml(feedCategoryLabel(publicCategory))}</category>` : "";
  let content = "";
  if (includeContent && r.syndicate) {
    const html = fullContent(r, aihot);
    if (html) content = `\n      <content:encoded>${cdata(html)}</content:encoded>`;
  }
  const pubDate = r.published_at ? `\n      <pubDate>${r.published_at.toUTCString()}</pubDate>` : "";
  return `    <item>
      <title>${cdata(r.title)}</title>
      <link>${aihot}</link>
      <description>${cdata(description)}</description>${content}${category}${pubDate}
      <guid isPermaLink="false">${escapeXml(r.id)}</guid>
      <author>${escapeXml(author())} (${escapeXml(r.source_name)})</author>
    </item>`;
}

export type ItemFeedKind = "selected" | "selected-full" | "all";

export async function itemFeed(kind: ItemFeedKind, category: PublicApiCategoryKey | null, { now = new Date() }: { now?: Date } = {}): Promise<string> {
  const includeContent = kind === "selected-full";
  const scope = kind === "all"
    ? sql`${browsedCondition(now)} ${publicCategoryCondition(category)} AND coalesce(p.published_at, p.discovered_at) > ${now}::timestamptz - interval '7 days'
        AND coalesce(p.published_at, p.discovered_at) <= ${now}`
    : sql`${selectedCondition(now)} ${publicCategoryCondition(category)}
        ${category ? sql`AND coalesce(p.published_at, p.discovered_at) >= ${new Date(now.getTime() - 7 * 86400_000)}` : sql``}`;
  const itemsKept = kind === "all" ? ALL_ITEMS_KEPT : SELECTED_ITEMS_KEPT;
  const rows = await sql<FeedRow[]>`
    WITH page AS MATERIALIZED (
      SELECT p.article_id FROM publications p WHERE ${scope}
      ORDER BY coalesce(p.published_at, p.discovered_at) DESC, p.article_id DESC LIMIT ${itemsKept}
    )
    SELECT ${PUBLIC_ITEM_COLUMNS}, p.original_title, p.selected
      ${includeContent ? sql`, p.channel, p.syndicate, p.stripped_images, a.language, a.x_post, a.x_article,
        CASE WHEN p.channel = 'x' THEN tr.body_text END AS zh_text, qt.text_zh AS quoted_zh,
        a.body_text, a.body_html, a.cover, tr.body_html AS tr_html, tr.complete AS tr_complete` : sql``}
    FROM page JOIN publications p ON p.article_id = page.article_id JOIN sources s ON s.id = p.source_id
    LEFT JOIN articles a ON a.id = p.article_id
    ${includeContent ? sql`LEFT JOIN translations tr ON tr.article_id = p.article_id AND tr.lang = 'zh' AND tr.revision >= a.revision
      LEFT JOIN quote_translations qt ON p.channel = 'x' AND qt.tweet_id = ${quotedTweetIdSql()}` : sql``}
    ORDER BY coalesce(p.published_at, p.discovered_at) DESC, p.article_id DESC`;
  const display = await getDisplay();
  const visible = rows.map((r) => ({
    ...r,
    source_name: publicSourceName(r.source_name),
    original_title: display.originalTitle ? r.original_title : null,
    paper_meta: applyDisplayToPaper(r.paper_meta, display),
  }));
  const base = feedMeta(kind);
  let meta = { ...base, selfPath: base.path, ttl: base.pollHintMinutes };
  if (category) {
    const label = feedCategoryLabel(category);
    const selfPath = includeContent ? `/feed/full/category/${category}.xml` : `/feed/category/${category}.xml`;
    meta = {
      ...meta,
      title: includeContent ? `${SITE.name} — ${label}全文` : `${SITE.name} — ${label}`,
      description: includeContent
        ? `${SITE.name}「${label}」分类精选：允许转载的来源直接附上全文，其余提供摘要与阅读链接。`
        : `${SITE.name}「${label}」分类精选摘要，方便只订阅自己关心的方向。`,
      homePath: "/",
      selfPath,
    };
  }
  return channel(meta, visible.map((r) => itemXml(r, includeContent)));
}

function issueXml(kind: ReportKind, r: FeedIssue): string {
  const url = siteUrl(`/${kind}/${r.key}`);
  const name = `${SITE.name} ${REPORT_NAMES[kind]}`;
  const title = r.headline ? `${name} · ${r.key} — ${r.headline}` : `${name} · ${r.key}`;
  const link = (id: string) => siteUrl(`/items/${id}`);
  const contents = r.sections.map((s) => `<p><strong>${escapeXml(s.label)}</strong></p>\n<ul>${s.items.map((i) => {
    const bibliographic = [i.paper?.journal, i.paper?.stage, i.paper?.authors.length ? i.paper.authors.join("、") : null].filter(Boolean).join(" · ");
    const originalLink = i.sourceUrl && /^https?:\/\//i.test(i.sourceUrl) ? `<a href="${escapeXml(i.sourceUrl)}">阅读原文</a>` : "";
    const original = i.originalTitle && i.originalTitle !== i.title ? `<br><span>原标题：${escapeXml(i.originalTitle)}</span>` : "";
    const details = [bibliographic ? `<span>${escapeXml(bibliographic)}</span>` : null, originalLink || null].filter(Boolean).join(" · ");
    return `<li><a href="${escapeXml(link(i.id))}">${escapeXml(i.title)}</a>${details ? `<br><small>${details}</small>` : ""}${original}</li>`;
  }).join("")}</ul>`);
  const description = [`<p>${escapeXml(r.leadParagraph ?? r.headline ?? "")}</p>`, ...contents, `<p>via ${escapeXml(SITE.name)} · <a href="${url}">${url}</a></p>`].join("\n");
  return `    <item>
      <title>${cdata(title)}</title>
      <link>${url}</link>
      <description>${cdata(description)}</description>
      <pubDate>${r.generatedAt.toUTCString()}</pubDate>
      <guid isPermaLink="false">${kind}-${escapeXml(r.key)}</guid>
      <author>${escapeXml(author())} (${escapeXml(SITE.name)})</author>
    </item>`;
}

export async function reportFeed(kind: ReportKind): Promise<string> {
  const base = feedMeta(kind);
  const meta = { ...base, selfPath: base.path, ttl: base.pollHintMinutes };
  const issues = await feedIssues(kind, ISSUES_KEPT[kind]);
  return channel(meta, issues.map((r) => issueXml(kind, r)));
}

export function isFeedCategory(v: string): v is PublicApiCategoryKey {
  return (PUBLIC_API_CATEGORY_KEYS as readonly string[]).includes(v);
}
