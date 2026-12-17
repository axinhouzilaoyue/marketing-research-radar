import { type ReactNode } from "react";
import { useRouteLoaderData } from "react-router";
import { POLICY, SITE } from "@aihot/site";
import type { loader as rootLoader } from "../root";
import { useChangelogDot } from "../components/shell/Sidebar";
import { PhoneBar } from "../components/shell/PhoneBar";
import type { Screen } from "../components/shell/screens";
import { edgeTtl } from "../lib/api.server";
import { useHydrated } from "../lib/hydration";
import { pageMeta } from "../lib/seo";
import { useStarred } from "../lib/local-state";
import { FontSelect } from "../components/shell/FontSelect";
import { ThemeSwitch } from "../components/shell/ThemeSwitch";
import { Filings } from "../components/shell/Filings";
import { IconBookmark, IconChevronRight, IconHeart, IconMoon, IconPlug, IconSparkles } from "../components/icons";
import { Link } from "../lib/link";
import { L, t, type Text } from "../lib/i18n";

export const handle: Screen = { tab: "me", name: L("我的") };

export function headers() {
  return edgeTtl(300);
}

export function meta() {
  return pageMeta({ title: "我的", path: "/more", noindex: true });
}

/**
 * "我的", the phone's last tab (the address stays /more): this browser's bookmarks and appearance first,
 * then the tools, then the site's own pages.
 */
type Row = { to: string; label: Text; icon: ReactNode; detail?: ReactNode; nofollow?: boolean };

const tools = (): Row[] => [
  { to: "/agent", label: L("Agent 接入"), icon: <IconPlug size={20} />, detail: "RSS · API" },
];

function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section>
      {title && <h2 className="px-4 pb-2 pt-6 text-ui-label font-semibold text-ink-3">{title}</h2>}
      <ul className="card divide-y divide-line-soft overflow-hidden">{children}</ul>
    </section>
  );
}

function RowLink({ row, dot = false }: { row: Row; dot?: boolean }) {
  return (
    <li>
      <Link viewTransition to={row.to} rel={row.nofollow ? "nofollow" : undefined} className="flex min-h-[52px] items-center gap-3 px-4 text-ui-body-lg font-medium text-ink transition-colors active:bg-bg-sunk lg:hover:bg-bg-sunk">
        <span className="text-ink-3">{row.icon}</span>
        <span className="flex flex-1 items-center gap-2">
          {t(row.label)}
          {dot && <span className="size-[7px] rounded-full bg-hot" aria-label={t("有新的更新")} />}
        </span>
        {row.detail && <span className="text-ui-body-sm font-normal text-ink-4">{row.detail}</span>}
        <IconChevronRight size={16} className="text-ink-4" />
      </Link>
    </li>
  );
}

export default function MorePage() {
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const changelogDot = useChangelogDot(root?.changelogVersion ?? null);
  const starred = useStarred();
  // The count is this browser's: shown once the page runs here, never in the shared server copy.
  const here = useHydrated();
  return (
    <div className="mx-auto max-w-[var(--page-max-reading)] pb-8">
      <PhoneBar title={t("我的")} />
      <h1 data-page-title="" className="pb-3 pt-0.5 text-ui-title-5 font-bold leading-[1.25] tracking-[-0.01em] text-ink lg:pb-4 lg:pt-1 lg:text-ui-heading-lg-sm">{t("我的")}</h1>
      <div className="wide:grid wide:grid-cols-2 wide:items-start wide:gap-x-4 2xl:grid-cols-3">
        <Group>
          <RowLink row={{ to: "/starred", label: L("收藏"), icon: <IconBookmark size={20} />, detail: here && starred.length > 0 ? <span className="num">{starred.length}</span> : undefined, nofollow: true }} />
          <li className="flex min-h-[56px] items-center gap-3 px-4 text-ui-body-lg font-medium text-ink">
            <span className="text-ink-3">
              <IconMoon size={20} />
            </span>
            <span className="flex-1">{t("外观")}</span>
            <ThemeSwitch className="w-[138px]" />
          </li>
          <li className="flex min-h-[56px] items-center gap-3 px-4 text-ui-body-lg font-medium text-ink">
            <span className="w-5 text-center text-ink-3" aria-hidden="true">Aa</span>
            <span className="flex-1">{t("字体")}</span>
            <FontSelect />
          </li>
        </Group>
        <Group title={t("工具")}>
          {tools().map((r) => (
            <RowLink key={r.to} row={r} />
          ))}
        </Group>
        <Group title={t("关于")}>
          <RowLink row={{ to: "/about", label: L(`关于 ${SITE.name}`), icon: <IconHeart size={20} /> }} />
          <RowLink row={{ to: "/changelog", label: L("更新日志"), icon: <IconSparkles size={20} /> }} dot={changelogDot} />
        </Group>
      </div>
      <div className="mt-6 flex flex-wrap justify-center gap-x-4 gap-y-1 text-ui-caption leading-[2] text-ink-4">
        <Link viewTransition to="/terms" className="hover:text-ink-2">{POLICY.terms.name}</Link>
        <Link viewTransition to="/privacy" className="hover:text-ink-2">隐私说明</Link>
        <a href="/feed.xml" className="hover:text-ink-2">RSS</a>
        {SITE.github && <a href={SITE.github} target="_blank" rel="noopener noreferrer" className="hover:text-ink-2">{t("GitHub 开源")}</a>}
        {SITE.poweredBy && <a href={SITE.poweredBy.url} target="_blank" rel="noopener" className="hover:text-ink-2">{t(<>由 {SITE.poweredBy.name} 驱动</>)}</a>}
        <Filings className="hover:text-ink-2" badgeSize={13} />
      </div>
    </div>
  );
}
