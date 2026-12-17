import { useLoaderData } from "react-router";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import type { RadarDirectionSummary, RadarDirectionsResponse } from "@aihot/contracts/radar";
import { SITE } from "@aihot/site";
import { cachedPage, loadOr404 } from "@aihot/web/lib/api.server";
import { pageReuse } from "@aihot/web/lib/page-reuse";
import { breadcrumbLd, pageMeta, siteUrl } from "@aihot/web/lib/seo";
import { formatCount } from "@aihot/web/lib/format";
import { buttonClass } from "@aihot/web/components/ui/Controls";
import { IntentLink } from "@aihot/web/components/ui/IntentLink";
import { AsideCard, EmptyState, ReadingLayout } from "@aihot/web/components/ui/Page";
import { IconRss } from "@aihot/web/components/icons";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import { t } from "@aihot/web/lib/i18n";
import type { LoaderArgs } from "@aihot/web/lib/route-types";

export const handle: Screen = { tab: "directions", name: "研究方向" };
export { pageHeaders as headers } from "@aihot/web/lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: LoaderArgs) {
  const upstream = new Headers();
  const directions = await loadOr404<RadarDirectionsResponse>("/api/radar/public/directions", {
    signal: request.signal,
    responseHeaders: upstream,
  });
  return cachedPage(60, { directions }, upstream);
}

export function meta({ loaderData }: {
  loaderData?: { directions: RadarDirectionsResponse };
}) {
  const directions = loaderData?.directions;
  const base = siteUrl();
  const url = `${base}/directions`;
  const title = "研究方向";
  return pageMeta({
    title,
    description: "按近 7 天与近 30 天入选论文自动汇总的营销学研究方向，标出近期活跃方向与新出现方向，并保留最新论文和原文入口。",
    path: "/directions",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        "@id": `${url}#collection`,
        url,
        name: title,
        inLanguage: SITE.locale,
        isPartOf: { "@id": `${base}/#website` },
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: directions?.active.length ?? 0,
          itemListElement: (directions?.active ?? []).slice(0, 20).map((direction, index) => ({
            "@type": "ListItem",
            position: index + 1,
            name: direction.name,
            url: `${base}/all?tag=${encodeURIComponent(direction.name)}`,
          })),
        },
      },
      breadcrumbLd([{ name: SITE.name, path: "/" }, { name: title, path: "/directions" }]),
    ],
  });
}

function DirectionCard({ direction }: { direction: RadarDirectionSummary }) {
  const filterHref = `/all?tag=${encodeURIComponent(direction.name)}`;
  return (
    <article className="card p-4 lg:p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-5 gap-y-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 text-ui-subheading-sm font-semibold leading-snug text-ink">
              <IntentLink viewTransition to={filterHref} className="transition-colors hover:text-accent">
                {direction.name}
              </IntentLink>
            </h3>
            {direction.emerging && (
              <span className="inline-flex h-[20px] items-center rounded-full bg-accent-soft px-2 text-ui-caption-sm font-medium text-accent">
                {t("新方向")}
              </span>
            )}
            {direction.configured && (
              <span className="inline-flex h-[20px] items-center rounded-full bg-bg-sunk px-2 text-ui-caption-sm font-medium text-ink-3">
                {t("已关注")}
              </span>
            )}
          </div>
          {direction.description && (
            <p className="mt-1.5 text-ui-label leading-relaxed text-ink-3">{direction.description}</p>
          )}
          {direction.emerging && direction.firstSeenAt && (
            <p className="mt-1 text-ui-caption text-ink-4">
              {t(`最早出现：${beijingDate(direction.firstSeenAt)}`)}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-end gap-4 text-right">
          <div>
            <span className="num block text-ui-title-5 font-bold leading-none text-ink">{formatCount(direction.count7d)}</span>
            <span className="mt-1 block text-ui-caption text-ink-4">{t("近 7 天")}</span>
          </div>
          <div>
            <span className="num block text-ui-title-5 font-bold leading-none text-ink-2">{formatCount(direction.count30d)}</span>
            <span className="mt-1 block text-ui-caption text-ink-4">{t("近 30 天")}</span>
          </div>
        </div>
      </div>
      {direction.latestTitle && (
        <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line-soft pt-3 text-ui-caption leading-relaxed">
          <span className="shrink-0 text-ink-4">{t("最新论文")}</span>
          {direction.latestItemId ? (
            <IntentLink viewTransition to={`/items/${direction.latestItemId}`} className="min-w-0 font-medium text-ink-2 transition-colors hover:text-accent">
              {direction.latestTitle}
            </IntentLink>
          ) : (
            <span className="min-w-0 text-ink-2">{direction.latestTitle}</span>
          )}
          {direction.latestOriginalUrl && (
            <a
              href={direction.latestOriginalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 font-medium text-accent underline decoration-accent/30 underline-offset-2 hover:decoration-accent"
            >
              {t("原文 ↗")}
            </a>
          )}
        </div>
      )}
      <div className="mt-3 flex items-center justify-between gap-3 text-ui-caption">
        <span className="text-ink-4">共 {direction.countTotal} 篇入选论文</span>
        <IntentLink viewTransition to={filterHref} className="font-medium text-accent hover:underline">
          {t("查看该方向论文 →")}
        </IntentLink>
      </div>
    </article>
  );
}

export default function DirectionsPage() {
  const { directions } = useLoaderData<typeof loader>();
  return (
    <div className="pb-10">
      <PhoneBar title={t("研究方向")} />
      <ReadingLayout
        aside={
          <>
            <AsideCard title={t("怎么看这些方向")}>
              <ul className="space-y-2.5 text-ui-label leading-relaxed text-ink-3">
                <li>{t("从已入选的公开论文自动汇总，不用人工整理，打开页面也不会额外调用模型。")}</li>
                <li>{t("近 7 天、近 30 天按论文发表时间统计；一篇论文可以同时属于多个方向。")}</li>
                <li>{t("“新方向”表示在至少 28 天历史中，近 21 天才首次出现的活跃方向，不是事件热度。")}</li>
              </ul>
            </AsideCard>
            {directions.configured.length > 0 && (
              <AsideCard title={t("已配置方向")}>
                <ul className="space-y-2">
                  {directions.configured.map((direction) => (
                    <li key={direction.name} className="flex items-start justify-between gap-3 text-ui-label">
                      <IntentLink viewTransition to={`/all?tag=${encodeURIComponent(direction.name)}`} className="min-w-0 font-medium text-ink-2 hover:text-accent">
                        #{direction.name}
                      </IntentLink>
                      <span className="shrink-0 text-ui-caption text-ink-4">
                        {`近 30 天 ${formatCount(direction.count30d)} 篇`}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-ui-caption leading-relaxed text-ink-4">
                  {t("这些方向在后台随时可以增删、修改或停用，不会写死在代码里。")}
                </p>
              </AsideCard>
            )}
            <AsideCard title={t("订阅与接入")}>
              <p className="text-ui-label leading-relaxed text-ink-3">
                {t("RSS 订阅方向汇总；每张方向卡片都带最新论文和直达原文链接。")}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <a href="/feed/directions.xml" className={buttonClass("secondary", "sm")}>
                  <IconRss size={15} />
                  {t("方向 RSS")}
                </a>
                <IntentLink viewTransition to="/agent" className={buttonClass("secondary", "sm")}>
                  {t("Agent 接入")}
                </IntentLink>
              </div>
            </AsideCard>
          </>
        }
      >
        <header className="pb-4 pt-1">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 data-page-title="" className="text-ui-heading-lg font-semibold leading-[1.3] text-ink">
                {t("研究方向")}
              </h1>
              <p className="mt-1.5 max-w-2xl text-ui-label leading-relaxed text-ink-3">
                {t("按已入选论文的方向标签自动汇总近期活跃方向，并标出可能刚出现的新方向。")}
              </p>
            </div>
            <a
              href="/feed/directions.xml"
              className={buttonClass("secondary", "sm")}
              aria-label={t("订阅研究方向 RSS")}
            >
              <IconRss size={15} />
              RSS
            </a>
          </div>
          <p className="mt-2 text-ui-caption text-ink-4">
            {t(`更新于 ${beijingDate(directions.generatedAt)} ${beijingTime(directions.generatedAt)}（北京时间）`)}
          </p>
        </header>

        {directions.emerging.length > 0 && (
          <section className="mb-4 rounded-card border border-accent/25 bg-accent-soft/55 px-4 py-3.5" aria-labelledby="emerging-directions">
            <h2 id="emerging-directions" className="text-ui-label font-semibold text-accent">
              {t("近 21 天新出现的方向")}
            </h2>
            <div className="mt-2 flex flex-wrap gap-2">
              {directions.emerging.map((direction) => (
                <IntentLink
                  key={direction.name}
                  viewTransition
                  to={`/all?tag=${encodeURIComponent(direction.name)}`}
                  className="inline-flex min-h-9 items-center rounded-full border border-accent/25 bg-surface px-3 text-ui-caption-lg font-medium text-accent transition-colors hover:border-accent/50"
                >
                  {direction.name}
                  <span className="num ml-1.5 text-ink-4">{direction.count7d}</span>
                </IntentLink>
              ))}
            </div>
          </section>
        )}

        {!directions.baselineReady && directions.active.length > 0 && (
          <p className="mb-4 rounded-card border border-line-soft bg-bg-sunk px-4 py-3 text-ui-caption leading-relaxed text-ink-3">
            {t("新方向需要至少 28 天的历史数据才能判断；目前先展示近期活跃度。")}
          </p>
        )}

        <section aria-labelledby="active-directions">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="active-directions" className="text-ui-body font-bold text-ink">
              {t("近期活跃方向")}
            </h2>
            <span className="text-ui-caption text-ink-4">{t("按近 7 天论文数排序")}</span>
          </div>
          {directions.active.length === 0 ? (
            <div className="mt-3 card">
              <EmptyState title={t("暂时还没有方向统计")}>
                {t("需要先有入选论文及其方向标签；抓取和筛选运行后会在这里自动汇总。")}
              </EmptyState>
            </div>
          ) : (
            <div className="mt-3 space-y-3">
              {directions.active.map((direction) => (
                <DirectionCard key={direction.name} direction={direction} />
              ))}
            </div>
          )}
        </section>
      </ReadingLayout>
    </div>
  );
}
