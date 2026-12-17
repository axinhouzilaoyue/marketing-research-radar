import { CATEGORY_LABELS, displayTag } from "@aihot/contracts/taxonomy";
import { CATEGORY_TAGS, TAG_SYNONYMS } from "@aihot/industry/taxonomy";
import { beijingTime, beijingDate } from "@aihot/contracts/time";
import type { RadarDirection, RadarDirectionsResponse, RadarDirectionSummary } from "@aihot/contracts/radar";
import { SITE } from "@aihot/site";
import { sql } from "../db.ts";
import { collapseWhitespace, escapeXml } from "../lib/text.ts";
import { siteUrl } from "../publication/links.ts";
import { selectedCondition } from "../publication/scope.ts";
import { getDirections } from "./settings.ts";

const DAY_MS = 86_400_000;
const ACTIVE_DAYS = 30;
const EMERGING_DAYS = 21;
const MIN_HISTORY_DAYS = 28;
const MAX_SELECTED_PAPERS = 5000;
const normalizeName = (value: string) => value.trim().toLowerCase().replace(/\s+/g, "");

const HIDDEN_DIRECTION_TAGS = new Set<string>([
  ...Object.values(CATEGORY_LABELS),
  ...Object.values(CATEGORY_LABELS).flatMap((label) => [displayTag(label) ?? label, label]),
  ...CATEGORY_TAGS,
  ...CATEGORY_TAGS.map((tag) => displayTag(tag) ?? tag),
  "征稿/特刊",
  "征稿启事",
]);

const SYNONYMS = new Map(
  Object.entries(TAG_SYNONYMS).map(([label, canonical]) => [normalizeName(label), canonical.trim()]),
);

/** Make model-written direction labels line up with configured research directions and common synonyms. */
export function canonicalDirectionTag(value: string, configured: readonly RadarDirection[] = []): string {
  const cleaned = collapseWhitespace(value).slice(0, 80);
  if (!cleaned) return "";
  const normalized = normalizeName(cleaned);
  const direct = configured.find((direction) => normalizeName(direction.name) === normalized);
  if (direct) return direct.name.trim();
  const synonym = SYNONYMS.get(normalized) ?? cleaned;
  const matched = configured.find((direction) => normalizeName(direction.name) === normalizeName(synonym));
  return matched ? matched.name.trim() : synonym;
}

/** Public direction labels from stored tags, without categories and internal markers. */
export function publicDirectionTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of tags) {
    if (!raw || raw.startsWith("entity:")) continue;
    const shown = displayTag(raw);
    if (!shown || HIDDEN_DIRECTION_TAGS.has(shown) || HIDDEN_DIRECTION_TAGS.has(raw)) continue;
    if (!out.includes(shown)) out.push(shown);
    if (out.length >= 6) break;
  }
  return out;
}

interface SelectedPaperRow {
  article_id: string;
  title: string | null;
  url: string;
  at: Date;
  tags: string[];
}

/**
 * Recent research directions, read from the direction tags of selected public papers. This is intentionally
 * a lightweight aggregate over saved analyses: no event clustering, embeddings or extra model calls.
 */
export async function loadRadarDirections(now = new Date()): Promise<RadarDirectionsResponse> {
  const since7 = new Date(now.getTime() - 7 * DAY_MS);
  const since30 = new Date(now.getTime() - ACTIVE_DAYS * DAY_MS);
  const emergingBefore = new Date(now.getTime() - EMERGING_DAYS * DAY_MS);
  const [directions, rows] = await Promise.all([
    getDirections(),
    sql<SelectedPaperRow[]>`
      SELECT p.article_id, p.title, p.url, coalesce(p.published_at, p.timeline_at) AS at, p.tags
      FROM publications p
      WHERE ${selectedCondition(now)}
      ORDER BY coalesce(p.published_at, p.timeline_at) DESC, p.article_id DESC
      LIMIT ${MAX_SELECTED_PAPERS}`,
  ]);

  const enabled = directions.filter((direction) => direction.enabled && direction.name.trim());
  const byName = new Map(enabled.map((direction) => [normalizeName(direction.name), direction]));
  const merged = new Map<string, RadarDirectionSummary>();
  let historyFloor: Date | null = null;
  for (const row of rows) {
    if (!historyFloor || row.at < historyFloor) historyFloor = row.at;
    const names = new Set<string>();
    for (const raw of publicDirectionTags(row.tags)) {
      const name = canonicalDirectionTag(raw, enabled);
      if (name && !HIDDEN_DIRECTION_TAGS.has(name)) names.add(name);
    }
    const at = row.at.toISOString();
    for (const name of names) {
      const configured = byName.get(normalizeName(name));
      const existing = merged.get(name);
      if (existing) {
        existing.countTotal += 1;
        if (row.at >= since7) existing.count7d += 1;
        if (row.at >= since30) existing.count30d += 1;
        if (!existing.firstSeenAt || at < existing.firstSeenAt) existing.firstSeenAt = at;
        if (!existing.latestAt || at > existing.latestAt) {
          existing.latestAt = at;
          existing.latestTitle = row.title;
          existing.latestItemId = row.article_id;
          existing.latestOriginalUrl = row.url;
        }
        continue;
      }
      merged.set(name, {
        name,
        description: configured?.description.trim() || null,
        configured: !!configured,
        count7d: row.at >= since7 ? 1 : 0,
        count30d: row.at >= since30 ? 1 : 0,
        countTotal: 1,
        firstSeenAt: at,
        latestAt: at,
        latestTitle: row.title,
        latestItemId: row.article_id,
        latestOriginalUrl: row.url,
        emerging: false,
      });
    }
  }
  const baselineReady = !!historyFloor && historyFloor <= new Date(now.getTime() - MIN_HISTORY_DAYS * DAY_MS);
  const active = [...merged.values()].filter((direction) => direction.count30d > 0).sort((a, b) =>
    b.count7d - a.count7d || b.count30d - a.count30d
    || Date.parse(b.latestAt ?? "") - Date.parse(a.latestAt ?? "") || a.name.localeCompare(b.name, "zh-CN")
  ).slice(0, 30);
  for (const direction of active) {
    direction.emerging = baselineReady && !!direction.firstSeenAt && Date.parse(direction.firstSeenAt) >= emergingBefore.getTime() && direction.count30d > 0;
  }
  const emerging = active.filter((direction) => direction.emerging);
  const configured = enabled.map((direction) => ({
    name: direction.name.trim(),
    description: direction.description.trim(),
    count30d: merged.get(canonicalDirectionTag(direction.name, enabled))?.count30d ?? 0,
  }));
  return {
    generatedAt: now.toISOString(),
    windowDays: ACTIVE_DAYS,
    baselineReady,
    active,
    emerging,
    configured,
  };
}

/** Markdown for agents: the same counts the directions page and feed show. */
export function directionsAnswer(data: RadarDirectionsResponse, limit = 10): string {
  const active = data.active.slice(0, Math.max(1, Math.min(limit, 30)));
  const emerging = data.emerging.slice(0, Math.max(1, Math.min(limit, 30)));
  const when = `${beijingDate(data.generatedAt)} ${beijingTime(data.generatedAt)}（北京时间）`;
  const lines = [
    `# ${SITE.name} 研究方向`,
    "",
    `统计时间：${when}。按近 ${data.windowDays} 天入选论文的方向标签排序；同一篇论文可以计入多个方向，不需要人工整理。`,
    "",
    "## 近期活跃方向",
  ];
  if (!active.length) {
    lines.push("", "暂时没有足够的新入选论文形成方向统计。");
  } else {
    active.forEach((direction, index) => {
      lines.push(`${index + 1}. **${direction.name}** · 近 7 天 ${direction.count7d} 篇 / 近 30 天 ${direction.count30d} 篇`);
      if (direction.description) lines.push(`   - 说明：${direction.description}`);
      if (direction.latestTitle) lines.push(`   - 最新入选：${direction.latestTitle}`);
      lines.push(`   - 查看该方向论文：${siteUrl(`/all?tag=${encodeURIComponent(direction.name)}`)}`);
    });
  }
  lines.push("", "## 新出现的方向");
  if (!emerging.length) {
    lines.push("", data.baselineReady ? "近 21 天内没有首次出现且仍在活跃的新方向。" : "目前历史数据不足 28 天，暂不判断新出现方向。");
  } else {
    emerging.forEach((direction) => {
      lines.push(`- **${direction.name}**：近 7 天 ${direction.count7d} 篇，最早出现于 ${beijingDate(direction.firstSeenAt!)}。${direction.latestTitle ? `最新：${direction.latestTitle}` : ""}`);
    });
  }
  lines.push(
    "",
    "## 使用提示",
    "",
    "- 这是论文方向标签的近期活跃度，不是事件热度；新出现只表示本站已收录论文中该方向最早出现在近 21 天（且已有至少 28 天历史）。",
    "- 点击方向链接可查看该方向的论文列表，每篇都保留作者、期刊和原文链接。",
    `- 网页版：${siteUrl("/directions")}`,
    `- RSS：${siteUrl("/feed/directions.xml")}`,
  );
  return `${lines.join("\n")}\n`;
}

const cdata = (value: string) => `<![CDATA[${value.replace(/]]>/g, "]]]]><![CDATA[>").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")}]]>`;

/** RSS feed of active research directions, for readers who want direction trends alongside paper feeds. */
export function directionsRss(data: RadarDirectionsResponse): string {
  const home = siteUrl("/directions");
  const self = siteUrl("/feed/directions.xml");
  const items = data.active.map((direction) => {
    const link = siteUrl(`/all?tag=${encodeURIComponent(direction.name)}`);
    const description = [
      `<p>近 7 天入选 ${direction.count7d} 篇，近 30 天入选 ${direction.count30d} 篇。${direction.emerging ? "这是近 21 天内新出现的方向。" : ""}</p>`,
      direction.description ? `<p>${escapeXml(direction.description)}</p>` : "",
      direction.latestTitle ? `<p>最新入选：${escapeXml(direction.latestTitle)}</p>` : "",
      `<p><a href="${escapeXml(link)}">查看该方向论文</a></p>`,
      direction.latestOriginalUrl ? `<p><a href="${escapeXml(direction.latestOriginalUrl)}">查看最新论文原文</a></p>` : "",
    ].filter(Boolean).join("");
    return `    <item>
      <title>${cdata(`${direction.emerging ? "新方向" : "研究方向"}：${direction.name}`)}</title>
      <link>${escapeXml(link)}</link>
      <description>${cdata(description)}</description>
      ${direction.latestAt ? `<pubDate>${new Date(direction.latestAt).toUTCString()}</pubDate>` : ""}
      <guid isPermaLink="false">direction-${escapeXml(direction.name)}</guid>
    </item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(`${SITE.name} — 研究方向`)}</title>
    <link>${escapeXml(home)}</link>
    <description>${escapeXml(`近期活跃与新出现的市场营销研究方向，统计自近 ${data.windowDays} 天入选论文的方向标签。`)}</description>
    <language>zh-CN</language>
    <atom:link href="${escapeXml(self)}" rel="self" type="application/rss+xml" />
    <ttl>60</ttl>
    <generator>${escapeXml(`${SITE.name} (${siteUrl("/agent")})`)}</generator>
${items.join("\n")}
  </channel>
</rss>
`;
}
