import { useEffect, useState, type ComponentType } from "react";
import { useLoaderData, useNavigate, useSearchParams } from "react-router";
import type { Route } from "./+types/agent";
import { PUBLIC_INTERFACE_VERSION } from "@aihot/contracts/http-policy";
import { SEO_TITLES, SITE, withSubject } from "@aihot/site";
import { cachedPage } from "../lib/api.server";
import { isCrawlerUserAgent } from "../lib/hydration";
import { pageReuse } from "../lib/page-reuse";
import { breadcrumbLd, listPath, pageMeta, siteUrl } from "../lib/seo";
import { IconArrowUpRight, IconCode, IconRss } from "../components/icons";
import { Kicker } from "../components/ui/Kicker";
import { AsideCard, ReadingLayout } from "../components/ui/Page";
import { ApiPanel, RssPanel } from "../features/agent/panels";
import { PhoneBar } from "../components/shell/PhoneBar";
import type { Screen } from "../components/shell/screens";
import { scrollBehavior, useSwapped } from "../lib/motion";
import { L, t, type Text } from "../lib/i18n";

export const handle: Screen = { tab: "me", name: L("Agent 接入") };
export { pageHeaders as headers } from "../lib/api.server";

const V = PUBLIC_INTERFACE_VERSION;

interface AgentTrack {
  key: string;
  name: string;
  short: string;
  pitch: string;
  fit: string;
  icon: ComponentType<{ size?: number }>;
  Panel: ComponentType<{ base: string }>;
  anchors?: string[];
}

const TRACKS: AgentTrack[] = [
  { key: "rss", name: "RSS", short: "RSS", pitch: "复制地址，用阅读器订阅", fit: "Reeder、Folo、Inoreader、n8n", icon: IconRss, Panel: RssPanel },
  { key: "api", name: "REST API", short: "API", pitch: "匿名 GET，自己写程序取数", fit: "脚本、机器人、小程序、看板", icon: IconCode, Panel: ApiPanel, anchors: ["agent-api-recovery"] },
];
const FIRST = TRACKS[0]!.key;
const tabKey = (key: string | null) => key && TRACKS.some((track) => track.key === key) ? key : FIRST;
const hrefOf = (key: string) => (key === FIRST ? "/agent" : `/agent?tab=${key}`);

const RESOURCES: Array<[label: Text, href: string, note: Text]> = [
  ["llms.txt", "/llms.txt", "给大模型读的站点说明"],
  ["Agent 使用说明", "/api/v1/agent", "Agent 读了就能查"],
  ["OpenAPI 3.1", "/openapi-v1.json", `REST API 的完整定义 · ${V}`],
];

export function loader() {
  return cachedPage(86_400, { base: siteUrl() });
}

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>((url) => {
  const params = new URLSearchParams(url.search);
  params.delete("tab");
  return url.pathname + (params.size ? `?${params}` : "");
});

function tabMeta(tab: string, track: AgentTrack | undefined): { title: string; description: string } {
  if (tab === FIRST) {
    return {
      title: SEO_TITLES.agent,
      description: `把 ${SITE.name} 接进你的 Agent：RSS 与 REST API 两种方式，匿名只读，无需 API Key。`,
    };
  }
  if (tab === "rss") {
    return {
      title: `${withSubject("论文")} RSS 订阅：精选、全部内容与日报`,
      description: `订阅 ${SITE.name} 的论文 RSS（精选、全部内容、日报、周报）：支持 Reeder、Folo、Inoreader、n8n，免费匿名订阅。`,
    };
  }
  if (tab === "api") {
    return {
      title: `${withSubject("论文")}免费 REST API 与 OpenAPI 文档`,
      description: `${SITE.name} 公开只读 REST API（v${V}）：匿名 GET 请求，提供精选论文、搜索、研究方向与日报 JSON 接口及 OpenAPI 3.1 定义。`,
    };
  }
  return {
    title: track ? `${track.name} · ${SEO_TITLES.agent}` : SEO_TITLES.agent,
    description: track ? `${SITE.name} ${track.name} 接入：${track.pitch}，适合${track.fit}。` : `把 ${SITE.name} 接进你的 Agent。`,
  };
}

export function meta({ location }: Route.MetaArgs) {
  const tab = tabKey(new URLSearchParams(location.search).get("tab"));
  const track = TRACKS.find((item) => item.key === tab);
  const path = listPath("/agent", { tab: tab !== FIRST ? tab : null });
  const copy = tabMeta(tab, track);
  return pageMeta({
    title: copy.title,
    description: copy.description,
    path,
    markdown: "/api/v1/agent",
    image: "/og/pages/agent.png",
    jsonLd: breadcrumbLd([
      { name: SITE.name, path: "/" },
      { name: t("Agent 接入"), path: "/agent" },
      ...(tab !== FIRST && track ? [{ name: track.name, path }] : []),
    ]),
  });
}

export default function AgentPage() {
  const { base } = useLoaderData<typeof loader>();
  const [healthy, setHealthy] = useState(true);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const tab = tabKey(params.get("tab"));
  const chosen = useSwapped(tab);
  const track = TRACKS.find((item) => item.key === tab);

  useEffect(() => {
    if (isCrawlerUserAgent()) return;
    const controller = new AbortController();
    let timedOut = false;
    let unmounted = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 3000);
    fetch("/api/health", { signal: controller.signal })
      .then((res) => { if (!unmounted) setHealthy(res.ok); })
      .catch(() => { if (!unmounted && (timedOut || !controller.signal.aborted)) setHealthy(false); })
      .finally(() => clearTimeout(timer));
    return () => {
      unmounted = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, []);

  const select = (key: string) => {
    if (key === tab) return;
    navigate(hrefOf(key), { replace: true, preventScrollReset: true });
  };

  const chip = "inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 text-ui-caption text-ink-3";
  const aside = (
    <>
      <AsideCard title="接入方式" className="hidden side:block">
        <nav aria-label="接入方式" className="-mx-2 -mb-1 space-y-0.5">
          {TRACKS.map((item) => {
            const on = item.key === tab;
            return (
              <a
                key={item.key}
                href={hrefOf(item.key)}
                onClick={(event) => {
                  event.preventDefault();
                  select(item.key);
                  window.scrollTo({ top: 0, behavior: scrollBehavior() });
                }}
                aria-current={on ? "true" : undefined}
                className={`flex items-center gap-2.5 rounded-control px-2 py-2 text-ui-label-lg transition-colors ${on ? "bg-accent-soft font-medium text-accent" : "text-ink-2 hover:bg-bg-sunk hover:text-ink"}`}
              >
                <item.icon size={16} />
                <span className="min-w-0 flex-1">{item.name}</span>
                {on && <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />}
              </a>
            );
          })}
        </nav>
      </AsideCard>
      <AsideCard title="接入资源">
        <nav aria-label="接入资源" className="-mx-2 -mb-1">
          {RESOURCES.map(([label, href, note]) => (
            <a key={href} href={href} className="group flex items-start gap-2 rounded-control px-2 py-2 transition-colors hover:bg-bg-sunk">
              <span className="min-w-0 flex-1">
                <span className="block text-ui-label-lg text-ink-2 group-hover:text-ink">{t(label)}</span>
                <span className="mt-0.5 block text-ui-caption text-ink-4">{t(note)}</span>
              </span>
              <IconArrowUpRight size={13} className="mt-1 shrink-0 text-ink-4" />
            </a>
          ))}
        </nav>
      </AsideCard>
    </>
  );

  return (
    <>
      <PhoneBar back={{ to: "/more", label: L("我的") }} title={t("Agent 接入")} />
      <ReadingLayout aside={aside}>
        <header className="lg:pt-5">
          <Kicker>{t("AGENT 接入")}</Kicker>
          <h1 data-page-title="" className="mt-4 text-ui-title-4 font-semibold leading-[1.3] text-ink sm:text-ui-title-6">{t(`把 ${SITE.name} 接进你的 Agent`)}</h1>
          <p className="mt-3 max-w-[40em] text-ui-body leading-[1.8] text-ink-3">
            {t("RSS 与 API 两种方式读的是同一份数据：精选论文、研究方向、日报与周报，按你用的工具选一种就行。全部匿名只读，不用注册，也不用 API Key。")}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span className={`${chip} ${healthy ? "text-ok" : "text-hot"}`}>
              <span className={`size-1.5 rounded-full ${healthy ? "bg-ok" : "bg-hot"}`} aria-hidden="true" />
              {healthy ? t("服务正常") : t("服务异常")}
            </span>
            <span className={chip}>{t("版本 ")}<span className="mono text-ink-2">{V}</span></span>
            <span className={chip}>{t("匿名只读 · 无需 Key")}</span>
          </div>
        </header>

        <div role="tablist" aria-label="接入方式" className="mt-8 grid grid-cols-2 gap-2.5 sm:gap-3">
          {TRACKS.map((item) => {
            const on = item.key === tab;
            return (
              <a
                key={item.key}
                href={hrefOf(item.key)}
                role="tab"
                id={`agent-tab-${item.key}`}
                aria-selected={on}
                aria-controls="agent-panel"
                onClick={(event) => {
                  event.preventDefault();
                  select(item.key);
                }}
                className={`press group flex flex-col rounded-card border p-3.5 sm:p-4 ${on ? "border-accent/50 bg-accent-softer shadow-[inset_0_0_0_1px_var(--accent)]" : "border-line bg-surface shadow-[var(--shadow-card)] hover:border-line-strong hover:shadow-[var(--shadow-card-hover)]"}`}
              >
                <span className={`grid size-9 place-items-center rounded-control transition-colors ${on ? "bg-accent text-accent-contrast" : "bg-bg-sunk text-ink-3 group-hover:text-ink"}`}>
                  <item.icon size={18} />
                </span>
                <span className="mt-3 text-ui-body-plus font-semibold text-ink">{item.name}</span>
                <span className="mt-1 text-ui-label leading-snug text-ink-2">{item.pitch}</span>
                <span className="mt-2 hidden text-ui-caption leading-snug text-ink-4 sm:block">{item.fit}</span>
              </a>
            );
          })}
        </div>

        <section id="agent-panel" role="tabpanel" aria-labelledby={`agent-tab-${tab}`} className="mt-9">
          <div key={tab} className={chosen ? "anim-fade-in" : undefined}>
            {track && <track.Panel key={track.key} base={base} />}
          </div>
        </section>
      </ReadingLayout>
    </>
  );
}
