// /llms.txt — generated from the site's own configuration; only real, available resources are listed.
import { PUBLIC_INTERFACE_VERSION } from "@aihot/contracts/http-policy";
import { hasRegisteredPage, registeredPages } from "@aihot/contracts/reader-pages";
import { PUBLIC_API_CATEGORY_KEYS } from "@aihot/contracts/taxonomy";
import { ACCESS, EDITION_WHEN, POLICY, REPORTS, SITE, subjectAfter, withSubject } from "@aihot/site";
import { siteUrl } from "./links.ts";
import { sql } from "../db.ts";
import { serverModules, type LlmsLines } from "../modules.ts";
import { feedMeta } from "./feeds.ts";

export interface LlmsAvailability {
  hasDailies: boolean;
  hasWeekly: boolean;
  modules: Omit<Required<LlmsLines>, "inactiveZhPaths"> & { inactiveZhPaths?: string[] };
  registered?: readonly string[];
}

export async function loadLlmsAvailability(): Promise<LlmsAvailability> {
  const [[row], extra] = await Promise.all([
    sql<{ hasDailies: boolean; hasWeekly: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM reports WHERE kind = 'daily') AS "hasDailies",
             EXISTS (SELECT 1 FROM reports WHERE kind = 'weekly') AS "hasWeekly"`,
    Promise.all(serverModules().map(async (m) => (await m.llms?.()) ?? {})),
  ]);
  return {
    hasDailies: !!row?.hasDailies,
    hasWeekly: !!row?.hasWeekly,
    modules: {
      api: extra.flatMap((l) => l.api ?? []),
      pace: extra.flatMap((l) => l.pace ?? []),
      pages: extra.flatMap((l) => l.pages ?? []),
      access: extra.flatMap((l) => l.access ?? []),
      guideClients: extra.flatMap((l) => l.guideClients ?? []),
      ways: extra.flatMap((l) => l.ways ?? []),
      inactiveZhPaths: extra.flatMap((l) => l.inactiveZhPaths ?? []),
    },
  };
}

export function llmsTxt(opts: LlmsAvailability): string {
  const u = siteUrl;
  const v = PUBLIC_INTERFACE_VERSION;
  const routes = opts.registered ?? registeredPages();
  const inactiveZh = new Set(opts.modules.inactiveZhPaths ?? []);
  const hasRoute = (pattern: string) => !inactiveZh.has(pattern) && (opts.registered ? routes.includes(pattern) : hasRegisteredPage(pattern) || routes.includes(pattern));
  const rss = (name: string, id: Parameters<typeof feedMeta>[0]) => {
    const { path, description } = feedMeta(id);
    return `- [${name}](${u(path)}): ${description}`;
  };
  const page = (name: string, path: string, covers: string | null) => `- [${name}](${u(path)})${covers ? `: ${covers}` : ""}`;
  const sample = PUBLIC_API_CATEGORY_KEYS.at(-2) ?? PUBLIC_API_CATEGORY_KEYS[0];
  const lines: string[] = [];
  lines.push(`# ${SITE.name}`, "");
  lines.push(`> ${SITE.description}`, "");
  if (SITE.llmsIntro) lines.push(SITE.llmsIntro, "");
  lines.push("## 给 Agent 的接入方式", "");
  lines.push(`全部匿名只读、无需 API Key，版本统一为 ${v}。选法和配置见 [Agent 接入页](${u("/agent")})。${opts.modules.access.join("")}`);
  lines.push("");
  const clients = opts.modules.guideClients.join("、");
  lines.push(
    `- [给 Agent 的使用说明](${u("/api/v1/agent")}): 按问题列出该请求的地址，返回整理好的中文 Markdown 和回答提示；`
    + (clients ? `不装 ${clients} 的 Agent 读它就能查，${clients} 用的也是这些地址` : "Agent 读它就能查"),
  );
  lines.push(...opts.modules.ways);
  lines.push(rss("精选摘要 RSS（推荐）", "selected"), rss("精选全文 RSS（按需）", "selected-full"), rss("全部动态 RSS", "all"));
  if (opts.hasDailies) lines.push(rss("日报 RSS", "daily"));
  if (opts.hasWeekly) lines.push(rss("周报 RSS", "weekly"));
  lines.push(`- [分类 RSS](${u(`/feed/category/${sample}.xml`)}): 按分类订阅精选，slug 支持 ${PUBLIC_API_CATEGORY_KEYS.join(" / ")}`);
  lines.push(`- [OpenAPI 规范](${u("/openapi-v1.json")}): REST API 的机器可读定义（版本 ${v}，路径是 /api/v1）`);
  lines.push(`- [公开 API · 最近论文与动态](${u("/api/v1/items")}): JSON，支持 mode=selected/all、window=24h/7d、by=timeline/published、category、q、limit 与 cursor`);
  lines.push(...opts.modules.api);
  if (opts.hasDailies) {
    lines.push(`- [公开 API · 最新日报](${u("/api/v1/dailies/latest")}): 最新一期结构化日报`);
    lines.push(`- [公开 API · 日报列表](${u("/api/v1/dailies")}): 历史日报索引；指定日期使用 /api/v1/dailies/{YYYY-MM-DD}`);
  }
  if (opts.hasWeekly) {
    lines.push(`- [公开 API · 最新周报](${u("/api/v1/weeklies/latest")}): 最新一期结构化周报`);
    lines.push(`- [公开 API · 周报列表](${u("/api/v1/weeklies")}): 历史周报索引；指定一周使用 /api/v1/weeklies/{YYYY-Www}`);
  }
  lines.push(`- [公开 API · 当前全部精选](${u("/api/v1/selected/snapshot")}): 首次完整快照；后续使用响应 cursor 调 selected/changes`);
  lines.push(`- [公开 API · 精选增量](${u("/api/v1/selected/changes")}): 只返回新增、修改和撤选`);
  lines.push(`- [站点地图索引](${u("/sitemap.xml")}): 分栏目 XML 索引，含最近 48 小时内容地图 ${u("/sitemaps/news.xml")}`);
  lines.push(page(POLICY.terms.name, "/terms", POLICY.terms.covers));
  lines.push(page("隐私说明", "/privacy", POLICY.privacy.covers), "");
  lines.push("## 用得省、跑得快（写接入代码时请照做）", "");
  lines.push("- 开压缩：请求带 Accept-Encoding: gzip 或 br（curl 加 --compressed），JSON 压缩后约为原来的 1/4 到 1/8。");
  lines.push("- 带条件请求：保存响应的 ETag，下次带 If-None-Match；内容没变时返回 304，没有正文。");
  lines.push(
    `- 按节奏轮询：items 最快每 60 秒一次；日报${EDITION_WHEN.daily}（北京时间）后取新一期，周报${EDITION_WHEN.weekly}后取新一期；`
    + opts.modules.pace.join("")
    + "RSS 每 30 分钟一次。",
  );
  lines.push("- 只取变化：跟进新条目时往回翻页，翻到已经有的那条就停；要维护全部精选，用一次 snapshot 加之后的 changes。");
  if (ACCESS.ratePerMinute) lines.push(`- 单个 IP 超过约每分钟 ${ACCESS.ratePerMinute} 次会收到 429；请按 Retry-After 等待，不要并发重试。`);
  lines.push("");
  lines.push("## 网站主要页面", "");
  lines.push(`- [首页 · 精选](${u("/")}): ${subjectAfter("每日", "精选动态")}`);
  lines.push(`- [全部论文与动态](${u("/all")}): ${subjectAfter("全量", "论文与动态")}，可按分类筛选`);
  if (opts.hasDailies) {
    lines.push(`- [${withSubject("日报")}](${u("/daily")}): ${REPORTS.descriptions.daily}`);
    lines.push(`- [日报存档](${u("/daily/archive")}): ${subjectAfter("历史", "日报归档")}`);
  }
  if (opts.hasWeekly) lines.push(`- [${withSubject("周报")}](${u("/weekly")}): ${REPORTS.descriptions.weekly}（含往期）`);
  lines.push(...opts.modules.pages);
  if (!hasRoute("/directions")) lines.push(`- [研究方向](${u("/directions")}): 按近 7 天和近 30 天入选论文自动汇总活跃研究方向`);
  lines.push("", "## 使用说明", "");
  lines.push("- 内容为第三方原文的聚合摘要与整理，原文版权归各来源所有。" + (POLICY.terms.license?.llms ?? ""));
  lines.push(`- API 区分原文发布时间 publishedAt 与 ${SITE.name} 首次收到时间 discoveredAt；links.aihot 回到站内阅读页，links.original 指向第三方原文。RSS 默认使用摘要，明确的 full feed 也只对可再分发来源内联正文。`);
  lines.push("- API 不提供按条目 ID 获取单篇正文的端点；不要猜测 /api/v1/items/{id} 或抓网页绕过正文展示限制。");
  lines.push("- API 匿名只读，无需 API Key。");
  if (SITE.contactEmail) lines.push(`- [${POLICY.terms.name}](${u("/terms")}): 需要授权的对外使用请联系 ${SITE.contactEmail}。`);
  return `${lines.join("\n")}\n`;
}
