// Item detail and Markdown export, both behind the same visibility and licence rules.
import type { OutlineEntry, SiteItemDetail } from "@aihot/contracts/site";
import { ITEM_COPY, SITE } from "@aihot/site";
import { bodyToMarkdown } from "../content/markdown.ts";
import { withCover, type Cover } from "../content/cover.ts";
import { sql } from "../db.ts";
import { isChineseText, stripTagMarkup } from "../lib/text.ts";
import { filterCover, proxyBodyImages, stripBodyImages } from "../media/imgproxy.ts";
import { textToHtml } from "../content/sanitize.ts";
import { xArticleBody } from "../content/posts.ts";
import { exportTranslation, isChineseBody, ITEM_COLUMNS, ITEM_FROM, showsPost, thinPageCondition, toItemSummary, xView, type ItemRow } from "./items.ts";
import { itemUrl, siteUrl } from "./links.ts";
import { hasItemPage, isConfirmedWithdrawnItem, publicSourceName } from "./rules.ts";
import { firstDaily } from "./reports.ts";
import { applyDisplayToPaper, getDisplay, publicDisplay } from "../radar/settings.ts";

interface DetailRow extends ItemRow {
  published_day: string | null;
  /** A post's long X Article as its page shows it (xArticleHtml); lists leave it out. */
  x_article_html: string | null;
  body_html: string | null;
  body_text: string | null;
  body_status: string;
  cover: Cover | null;
  tr_html: string | null;
  tr_complete: boolean | null;
  thin: boolean;
  analysis_id: number | null;
  has_withdrawn_override: boolean;
}

export type DetailResult =
  | { kind: "found"; item: SiteItemDetail; row: DetailRow }
  | { kind: "gone" }
  | { kind: "not_found" };

/** Adds stable ids to h2–h4 and returns the outline. */
function withOutline(html: string): { html: string; outline: OutlineEntry[] } {
  const outline: OutlineEntry[] = [];
  let n = 0;
  const out = html.replace(/<h([2-4])(?: id="sec-\d+")?>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => {
    n += 1;
    const id = `sec-${n}`;
    const text = stripTagMarkup(inner, "").trim();
    if (text) outline.push({ id, text: text.slice(0, 80), level: Number(level) });
    return `<h${level} id="${id}">${inner}</h${level}>`;
  });
  return { html: out, outline };
}

async function loadRow(id: string): Promise<DetailRow | null> {
  const [row] = await sql<DetailRow[]>`
    SELECT ${ITEM_COLUMNS},
      CASE WHEN p.published_at = a.published_at AND length(a.publication_time) = 10 THEN a.publication_time END AS published_day,
      CASE WHEN p.body_mode = 'full' THEN a.x_article->>'html' END AS x_article_html,
      a.body_html, a.body_text, a.body_status, a.cover, tr.body_html AS tr_html, tr.complete AS tr_complete,
      ${thinPageCondition()} AS thin,
      p.analysis_id,
      EXISTS (SELECT 1 FROM editorial_overrides o WHERE o.article_id = p.article_id AND o.visibility = 'withdrawn') AS has_withdrawn_override
    ${ITEM_FROM}
    WHERE p.article_id = ${id}`;
  return row ?? null;
}

/**
 * The body a page reads in `language` when it has it, else in the other: Chinese is the article's own text
 * or a translation (shown even before it is complete), the original only the article's own. `page` turns
 * the HTML shown into what is sent, with its outline.
 */
function readingBody(
  language: "zh" | "original",
  zh: { html: string; kind: "translation" | "original" } | null,
  original: string | null,
  complete: boolean,
  page: (html: string) => { html: string; outline: OutlineEntry[] },
): Pick<SiteItemDetail, "body" | "outline" | "hasTranslation" | "bodyLanguage"> {
  const bodyLanguage = language === "original" && original ? "original" : zh?.html ? "zh" : "original";
  const shown = bodyLanguage === "zh" ? zh!.html : original;
  const sent = shown ? page(shown) : { html: shown, outline: [] };
  return {
    body: { zh: bodyLanguage === "zh" ? sent.html : null, original: bodyLanguage === "original" ? sent.html : null, zhKind: zh?.kind ?? null, complete },
    outline: sent.outline,
    hasTranslation: zh?.kind === "translation" && !!zh.html && !!original,
    bodyLanguage,
  };
}

/**
 * Public detail in Chinese, or the original text when asked for. Items the lists leave out keep a
 * noindex page; withdrawn and non-editorial items are a 404.
 */
export async function loadItemDetail(id: string, language: "zh" | "original" = "zh"): Promise<DetailResult> {
  const row = await loadRow(id);
  if (!row) return { kind: "not_found" };
  if (!hasItemPage({ visibility: row.visibility, sourceMode: row.source_mode })) {
    return isConfirmedWithdrawnItem({
      visibility: row.visibility,
      sourceMode: row.source_mode,
      analysisId: row.analysis_id,
      hasWithdrawnOverride: row.has_withdrawn_override,
      title: row.title,
    })
      ? { kind: "gone" }
      : { kind: "not_found" };
  }

  const summary = { ...toItemSummary(row), publishedDay: row.published_day };
  const display = publicDisplay();
  if (row.visibility === "summary-only") {
    const item: SiteItemDetail = {
      ...summary,
      selected: false,
      score: null,
      category: null,
      reason: null,
      tags: [],
      x: null,
      readingMode: "summary-only",
      author: null,
      body: null,
      outline: [],
      daily: null,
      indexable: false,
      googleNoindex: false,
      markdownAvailable: false,
      hasTranslation: false,
      bodyLanguage: "original",
    };
    return { kind: "found", item, row };
  }

  let x: SiteItemDetail["x"] = null;
  let reading: Pick<SiteItemDetail, "body" | "outline" | "hasTranslation" | "bodyLanguage"> = { body: null, outline: [], hasTranslation: false, bodyLanguage: "original" };
  if (showsPost(row)) {
    const post = xView(row, false, true);
    if (row.x_article_html) {
      // A long X Article reads as an article: what the post says besides its link, then the article as
      // its author laid it out, with pictures and an outline; selected, it is in Chinese as an article is.
      const html = xArticleBody(String(row.x_post?.text ?? ""), row.x_article_html);
      const chinese = isChineseText(row.x_article?.text ?? "", row.language);
      const zh = chinese ? { html, kind: "original" as const } : row.tr_html ? { html: row.tr_html, kind: "translation" as const } : null;
      reading = readingBody(language, zh, chinese ? null : html, chinese ? true : row.tr_complete ?? false, (shown) => withOutline(proxyBodyImages(stripBodyImages(shown, row.stripped_images))));
    } else {
      const text = post?.text ?? String(row.x_post?.text ?? row.body_text ?? "");
      // A post's text is sent as written: its headings make the outline, without anchors. One written in
      // Chinese is the Chinese text, as an article's own Chinese body is.
      const own = text.trim() ? textToHtml(text) : null;
      // Judged on what the author wrote, not on the 【X 长文】 mark joined to it.
      const written = row.x_article?.text ?? String(row.x_post?.text ?? row.body_text ?? "");
      const chinese = !post?.translation && !!own && isChineseText(written, row.language);
      if (post?.translation || own) reading = readingBody(language, post?.translation ? { html: textToHtml(post.translation), kind: "translation" } : chinese ? { html: own!, kind: "original" } : null, chinese ? null : own, true,
        (html) => ({ html, outline: withOutline(html).outline }));
    }
    if (post) {
      const { text: _text, translation: _translation, quoted, ...shown } = post;
      x = {
        ...shown,
        quoted: quoted && {
          authorName: quoted.authorName, handle: quoted.handle, url: quoted.url,
          html: textToHtml(quoted.text), translationHtml: quoted.translation ? textToHtml(quoted.translation) : null,
        },
      };
    }
  } else if (row.body_mode === "full" && row.body_html) {
    const chinese = isChineseBody(row);
    const zh = chinese ? { html: row.body_html, kind: "original" as const } : row.tr_html ? { html: row.tr_html, kind: "translation" as const } : null;
    const cover = filterCover(row.cover, row.stripped_images);
    reading = readingBody(language, zh, chinese ? null : row.body_html, chinese ? true : row.tr_complete ?? false,
      (html) => withOutline(proxyBodyImages(stripBodyImages(withCover(html, cover, row.body_html), row.stripped_images))));
  }

  const daily = await firstDaily(id);
  const item: SiteItemDetail = {
    ...summary,
    x,
    readingMode: "full",
    author: display.authors ? row.author : null,
    body: reading.body,
    outline: reading.outline,
    daily,
    indexable: row.indexable,
    googleNoindex: row.indexable && row.thin,
    markdownAvailable: markdownAvailable(row),
    hasTranslation: reading.hasTranslation,
    bodyLanguage: reading.bodyLanguage,
  };
  return { kind: "found", item, row };
}

/**
 * Same predicate for the export button and the export route: a public page with something to export
 * (a summary, the post where pages show it, or a full-text body).
 */
export function markdownAvailable(row: {
  visibility: string; source_mode: string; summary: string | null; body_mode: string; body_html?: string | null; channel: string; x_post: Record<string, any> | null;
}): boolean {
  if (row.visibility !== "public" || !hasItemPage({ visibility: row.visibility, sourceMode: row.source_mode })) return false;
  return !!row.summary || (showsPost(row) && (!!row.x_post?.text || !!row.x_post?.media?.length || !!row.x_post?.quoted?.text)) || (row.body_mode === "full" && !!row.body_html);
}

export async function exportMarkdown(id: string): Promise<{ filename: string; body: string } | null> {
  const row = await loadRow(id);
  if (!row || !markdownAvailable(row)) return null;
  const display = await getDisplay();
  const paper = applyDisplayToPaper(row.paper_meta, display);
  const originalTitle = display.originalTitle ? row.original_title : null;
  const lines: string[] = [];
  lines.push(`# ${row.title}`, "");
  if (originalTitle) lines.push(`> 原标题：${originalTitle}`, "");
  lines.push(`- 来源：${publicSourceName(row.source_name)}`);
  if (paper?.authors.length) lines.push(`- 作者：${paper.authors.join("、")}`);
  if (paper?.journal) lines.push(`- 期刊：${paper.journal}${paper.stage ? `（${paper.stage}）` : ""}`);
  if (paper?.volume || paper?.issue || paper?.pages) {
    lines.push(`- 卷期页码：${[
      paper.volume ? `第 ${paper.volume} 卷` : null,
      paper.issue ? `第 ${paper.issue} 期` : null,
      paper.pages,
    ].filter(Boolean).join("，")}`);
  }
  if (paper?.doi) lines.push(`- DOI：${paper.doi}`);
  if (paper?.pdfUrl) lines.push(`- PDF：${paper.pdfUrl}`);
  // Without a reliable date from the original, the time it was collected says so.
  lines.push(row.published_at ? `- 发布时间：${row.published_day ?? row.published_at.toISOString()}` : `- 收录时间：${row.discovered_at.toISOString()}`);
  lines.push(`- ${SITE.name}：${itemUrl(row.id)}`);
  lines.push(`- 原文：${row.url}`, "");
  if (row.summary) lines.push("## 摘要", "", row.summary, "");
  if (paper?.originalAbstract) lines.push("## 原摘要", "", paper.originalAbstract, "");
  if (row.selected && row.reason) lines.push(`## ${ITEM_COPY.reasonLabel}`, "", row.reason, "");
  if (showsPost(row) && row.x_post) {
    const post = xView(row);
    if (row.x_article_html) {
      // As an article's body is exported: a complete translation first, then the article as its page reads it.
      const written = { language: row.language, body_text: row.x_article?.text ?? "" };
      const translation = exportTranslation({ ...written, tr_html: row.tr_html, tr_complete: row.tr_complete });
      if (translation) lines.push("## 正文 · 中文译文", "", bodyToMarkdown(stripBodyImages(translation, row.stripped_images), row.url), "");
      lines.push(isChineseBody(written) ? "## 正文" : "## 正文 · 原文", "", bodyToMarkdown(stripBodyImages(xArticleBody(String(row.x_post.text ?? ""), row.x_article_html), row.stripped_images), row.url), "");
    } else if (post?.text) lines.push("## 正文", "", post.text, "");
    if (post?.translation) lines.push("## 中文译文", "", post.translation, "");
    for (const media of post?.media ?? []) {
      const url = media.url.startsWith("/") ? siteUrl(media.url) : media.url;
      lines.push(media.kind === "image" ? `![${media.alt ?? ""}](${url})` : `[视频](${url})`, "");
    }
    const q = post?.quoted;
    if (q?.text) lines.push(`## 引用 @${q.handle ?? ""}`, "", ...String(q.text).split("\n").map((l) => `> ${l}`), "", ...(q.url ? [q.url, ""] : []));
    if (q?.text && q.translation) lines.push("### 引用中文译文", "", ...q.translation.split("\n").map((l) => `> ${l}`), "");
  } else if (row.body_mode === "full" && row.body_html) {
    const translation = exportTranslation(row);
    const cover = filterCover(row.cover, row.stripped_images);
    if (translation) lines.push("## 正文 · 中文译文", "", bodyToMarkdown(stripBodyImages(withCover(translation, cover, row.body_html), row.stripped_images), row.url), "");
    lines.push(isChineseBody(row) ? "## 正文" : "## 正文 · 原文", "", bodyToMarkdown(stripBodyImages(withCover(row.body_html, cover, row.body_html), row.stripped_images), row.url), "");
  }
  return { filename: `${SITE.filePrefix}-${row.id}.md`, body: lines.join("\n").replace(/\n{3,}/g, "\n\n") };
}
