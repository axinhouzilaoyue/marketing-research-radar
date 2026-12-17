// The Agent page's RSS and API panels.
import { useRef, useState } from "react";
import { useHeightTween, useSwapped } from "../../lib/motion";
import { PUBLIC_INTERFACE_VERSION } from "@aihot/contracts/http-policy";
import { feedCategoryLabel, PUBLIC_API_CATEGORY_KEYS } from "@aihot/contracts/taxonomy";
import { ACCESS, EDITION_TIMES, EDITION_WHEN, POLICY, REPORTS, withSubject } from "@aihot/site";
import { CodeBlock, CopyButton } from "./CodeBlock";
import { PillTabs } from "../../components/ui/Tabs";
import { Block, Mono, PanelHead, Table, Tips } from "./parts";
import { Link } from "../../lib/link";
import { L, t } from "../../lib/i18n";

const V = PUBLIC_INTERFACE_VERSION;
const link = "text-accent hover:underline";

function addressOf(base: string, path: string): string {
  return `${base}${path}`;
}

const FEEDS = [
  { name: L("精选摘要"), badge: L("推荐"), path: "/feed.xml", desc: L("最新 50 条精选，带标题、摘要、站内阅读和原文链接。") },
  { name: L("精选全文"), path: "/feed/full.xml", desc: L("同样的 50 条；允许转载的来源直接附全文，其余仍是摘要。") },
  { name: L("全部论文与动态"), path: "/feed/all.xml", desc: L("最近 7 天的公开论文与动态（最多 200 条），按原文发布时间倒序。") },
  { name: L("研究方向"), path: "/feed/directions.xml", desc: L("自动汇总近期活跃与新出现的营销研究方向，附 7 天/30 天论文数和最新论文原文入口。") },
  { name: L(withSubject("日报")), path: "/feed/daily.xml", desc: L(`${EDITION_WHEN.daily}（北京时间）一期：头条导语加整期目录，保留最近 30 期。`) },
  { name: L(withSubject("周报")), path: "/feed/weekly.xml", desc: L(`${EDITION_WHEN.weekly}（北京时间）一期：总述加按栏目分好的${REPORTS.entry.noun}，保留最近 12 期。`) },
];

const FEED_CATEGORIES = PUBLIC_API_CATEGORY_KEYS.map((key) => [key, feedCategoryLabel(key)] as const);

export function RssPanel({ base }: { base: string }) {
  return (
    <>
      <PanelHead label="RSS" title={t("复制地址，用阅读器订阅")}>
        {t("兼容主流 RSS 2.0 阅读器，也能接 n8n、Zapier 这类自动化工具。地址长期不变。")}
      </PanelHead>
      <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {FEEDS.map((feed) => (
          <div key={feed.path} className="card flex flex-col p-4">
            <div className="flex items-center gap-2">
              <span className="text-ui-body font-semibold text-ink">{t(feed.name)}</span>
              {feed.badge && <span className="inline-flex h-[18px] items-center rounded-full bg-accent-soft px-2 text-ui-caption-sm font-medium text-accent">{t(feed.badge)}</span>}
            </div>
            <p className="mt-1 flex-1 text-ui-label leading-[1.7] text-ink-3">{t(feed.desc)}</p>
            <div className="mt-3 flex items-center gap-2 border-t border-line-soft pt-3">
              <code className="mono min-w-0 flex-1 truncate text-ui-caption text-ink-4">{base}{feed.path}</code>
              <CopyButton text={addressOf(base, feed.path)} label={t("复制地址")} className="shrink-0" />
            </div>
          </div>
        ))}
      </div>

      <Block title={t("按分类订阅")}>
        <Table
          head={[t("分类"), t("摘要"), t("全文")]}
          minWidth={420}
          rows={FEED_CATEGORIES.map(([slug, label]) => [
            <span className="font-medium text-ink">{t(label)}</span>,
            ...[`/feed/category/${slug}.xml`, `/feed/full/category/${slug}.xml`].map((path) => (
              <span className="inline-flex items-center gap-2">
                <Mono>{path}</Mono>
                <CopyButton text={addressOf(base, path)} className="!h-6 !px-1.5" />
              </span>
            )),
          ])}
        />
      </Block>

      <Block title={t("刷新多快合适")}>
        <p>{t("阅读器会带着上次的 ETag 来问，内容没变时只回一个很小的 304，不重复下载。30 分钟刷新一次就够。")}</p>
        <p className="mt-3 text-ui-label text-ink-3">
          {t(`条目链接指向站内阅读页，原文链接在摘要里。能匿名订阅不等于所有用途都获许可${POLICY.terms.notes ? `：${POLICY.terms.notes.rss}` : ""}，见`)}
          <Link viewTransition to="/terms" className={link}>{t(POLICY.terms.name)}</Link>{t("。")}
        </p>
      </Block>
    </>
  );
}

const RECIPES = [
  { key: "latest", label: L("盯最新论文") },
  { key: "sync", label: L("同步全部精选") },
];

export function ApiPanel({ base }: { base: string }) {
  const userAgent = ACCESS.userAgent ?? "";
  const curl = `curl --compressed${userAgent ? ` -A '${userAgent}'` : ""}`;
  const items = `${base}/api/v1/items?mode=selected&window=24h&limit=20`;
  const [recipe, setRecipe] = useState<string>("latest");
  const picked = useSwapped(recipe);
  const recipeBox = useRef<HTMLDivElement>(null);
  useHeightTween(recipeBox, recipe);
  let pace = `论文和研究方向最快一分钟一次；日报${EDITION_WHEN.daily}、周报${EDITION_WHEN.weekly}（北京时间）各一期。`;
  if (ACCESS.ratePerMinute) pace += `同一个 IP 每分钟超过约 ${ACCESS.ratePerMinute} 次会收到 429，请按 Retry-After 等待。`;
  pace += " 同步精选时保存快照游标，下次从 changes 取变化。普通论文从第一页检查更新，列表游标只用来向后翻页。";

  return (
    <>
      <PanelHead label={`REST API · ${V}`} title={t("匿名 GET，拿来就能用")}>
        {t(<>不用 token；浏览器跨域、curl 和各语言的 HTTP 客户端都能直接调。路径是 /api/v1，字段和错误码以 <a href="/openapi-v1.json" className={link}>OpenAPI</a> 为准。</>)}
      </PanelHead>
      <CodeBlock className="mt-6" title={t("第一个请求")} lang="bash" code={`${curl} '${items}'`} />

      <Block title={t("按分类筛选")}>
        <p>{t(<>在论文请求中加上 <Mono>category</Mono>，只取对应分类；不传则包含全部分类。返回条目的 <Mono>category</Mono> 也使用下表中的值。</>)}</p>
        <Table head={[t("分类"), t("请求参数")]} rows={FEED_CATEGORIES.map(([key, name]) => [t(name), <Mono>{`category=${key}`}</Mono>])} />
      </Block>

      <Block title={t("用得省，也更快")}>
        <Tips
          items={[
            { title: t("开压缩"), text: t(<>curl 加 <Mono>--compressed</Mono>，其他客户端打开 gzip 或 br。JSON 压缩后只有原来的 1/4 到 1/8。</>) },
            { title: t("带上 ETag"), text: t(<>保存响应里的 ETag，下次带 <Mono>If-None-Match</Mono>；内容没变时返回 304，不传正文。</>) },
            { title: t("按节奏取"), text: t(`论文和研究方向最快一分钟一次；日报${EDITION_WHEN.daily} 后取一次，周报周一 ${EDITION_TIMES.weekly} 后取一次；往回翻页翻到已有的那条就停。`) },
          ]}
        />
        <p className="mt-3 text-ui-label leading-[1.75] text-ink-3">{pace}</p>
      </Block>

      <Block title={t("接口一览")}>
        <Table
          head={[t("路径"), t("用来做什么"), t("多久取一次")]}
          minWidth={640}
          rows={[
            { group: t("论文与内容") },
            [<Mono>/api/v1/items</Mono>, t("精选或最近 7 天全部动态，可按分类、时间窗、关键词筛"), t("最快 1 分钟一次")],
            [<Mono>/api/v1/agent/directions</Mono>, t("近 7 天与近 30 天的活跃和新出现研究方向"), t("最快 1 分钟一次")],
            { group: t("日报") },
            [<Mono>/api/v1/dailies/latest</Mono>, t("最新一期日报"), t(`${EDITION_WHEN.daily} 后一次`)],
            [<Mono>{"/api/v1/dailies/{date}"}</Mono>, t("指定日期日报；撤稿会移除引用"), t("缓存过期后须带 ETag 验证更新")],
            [<Mono>/api/v1/dailies</Mono>, t("日报日期索引"), t("每天一次")],
            { group: t("周报") },
            [<Mono>/api/v1/weeklies/latest</Mono>, t("最新一期周报：头条、总述和一周重点，按栏目分好"), t(`${EDITION_WHEN.weekly} 后一次`)],
            [<Mono>{"/api/v1/weeklies/{week}"}</Mono>, t("指定一周，ISO 周如 2026-W39；撤稿会移除引用"), t("缓存过期后须带 ETag 验证更新")],
            [<Mono>/api/v1/weeklies</Mono>, t("周报索引"), t("每周一次")],
            { group: t("给 AI 助手") },
            [<Mono>/api/v1/agent</Mono>, t("给 Agent 的使用说明，列出的地址返回整理好的中文 Markdown"), t("需要时")],
            { group: t("完整精选同步") },
            [<Mono>/api/v1/selected/snapshot</Mono>, t("当前全部精选，分页一次拿全"), t("只在第一次")],
            [<Mono>/api/v1/selected/changes</Mono>, t("之后的新增、修改和撤选"), t("几分钟一次")],
          ]}
        />
      </Block>

      <Block title={t("常见用法")}>
        <PillTabs size="xs" layoutId="agent-api-recipe" label={t("用法")} active={recipe} onSelect={setRecipe} items={RECIPES.map((item) => ({ key: item.key, label: t(item.label) }))} />
        <div ref={recipeBox}>
          <div key={recipe} className={picked ? "anim-fade-in" : undefined}>
            {recipe === "latest" && (
              <>
                <CodeBlock className="mb-3 mt-3" lang="bash" code={`# 第一次：保存响应头里的 ETag\n${curl} -i '${items}'\n# 之后最快每分钟一次，带上 ETag；返回 304 就是没变化\n${curl} -i -H 'If-None-Match: <上次的 ETag>' '${items}'`} />
                <p>{t(<>需要往回翻页时，把 <Mono>page.nextCursor</Mono> 作为 cursor 传回去，翻到已经有的那条就停，不要每次把 7 天重翻一遍。</>)}</p>
              </>
            )}
            {recipe === "sync" && (
              <>
                <CodeBlock className="mb-3 mt-3" lang="bash" code={`# 第一次：分页拿全。保存第一页响应里的 cursor（每页都一样）\n${curl} '${base}/api/v1/selected/snapshot?fields=minimal&limit=500'\n# hasMore 为 true 就带上 nextPage 继续翻，直到翻完\n${curl} '${base}/api/v1/selected/snapshot?fields=minimal&limit=500&page=<上一页的 nextPage>'\n# 之后：原样传回 cursor，只拿新增、修改和撤选\n${curl} '${base}/api/v1/selected/changes?cursor=<第一页的 cursor>&limit=100'`} />
                <p>{t(<>每页成功写进本地后再保存新的 cursor。cursor 是同步位置，不会自动过期；若返回 409 <Mono>snapshot_required</Mono>，说明增量无法续接，请重新拉取一次完整快照。</>)}</p>
              </>
            )}
          </div>
        </div>
      </Block>

      <Block title={t("出错了怎么办")} id="agent-api-recovery">
        <dl className="grid grid-cols-[76px_minmax(0,1fr)] gap-x-3 gap-y-2.5">
          <dt className="mono text-ui-label text-ink">400</dt>
          <dd>{t("参数不对：按 OpenAPI 和返回的 code 修正，不要自动换成更宽的查询。cursor 无效或滑出时间窗返回 invalid_cursor，从第一页重来。")}</dd>
          <dt className="mono text-ui-label text-ink">409</dt>
          <dd>{t("snapshot_required：增量没法安全续上，重新取一次完整快照。")}</dd>
          <dt className="mono text-ui-label text-ink">429</dt>
          <dd>{t("请求太密：按 Retry-After 等待，不要并发重试。")}</dd>
          <dt className="mono text-ui-label text-ink">5xx</dt>
          <dd>{t("指数退避，先用上次成功的结果；公开服务不承诺 SLA。")}</dd>
        </dl>
        <p className="mt-4 text-ui-label text-ink-3">
          {t(`能匿名调用不等于所有用途都获许可${POLICY.terms.notes ? `：${POLICY.terms.notes.api}` : ""}，见`)}
          <Link viewTransition to="/terms" className={link}>{t(POLICY.terms.name)}</Link>{t("。")}
        </p>
      </Block>
    </>
  );
}
