import {
  isRouteErrorResponse, Links, Meta, Outlet, Scripts, ScrollRestoration, useLoaderData, useLocation, useNavigation, useRevalidator, useRouteError, useRouteLoaderData, type ShouldRevalidateFunction,
} from "react-router";
import { latestVersion } from "./lib/changelog-version.server";
import { SITE } from "@aihot/site";
import { RingMark } from "@aihot/site/brand/Logo.tsx";
import { useEffect, useState, type ReactNode } from "react";
import type { Route } from "./+types/root";
import "./app.css";
import { Sidebar } from "./components/shell/Sidebar";
import { TabBar } from "./components/shell/TabBar";
import { PullToRefresh } from "./components/shell/PullToRefresh";
import { usePageTransition } from "./components/shell/transitions";
import { useDisclosureMotion } from "./lib/disclosure";
import { SearchOverlay } from "./features/search/SearchOverlay";
import { BackToTop, NavigationProgress, refreshAsked } from "./components/shell/Chrome";
import { buttonClass } from "./components/ui/Controls";
import { rememberPage, APPEARANCE_BOOT_SCRIPT, THEME_COLOR, useAppearanceSync } from "./lib/local-state";
import { documentRead } from "./lib/api.server";
import { useHydrated, useHydratedFlag } from "./lib/hydration";
import { titled } from "./lib/seo";
import { Link } from "./lib/link";
import { t } from "./lib/i18n";

export const links: Route.LinksFunction = () => [
  { rel: "icon", href: "/favicon.ico", sizes: "any" },
  { rel: "icon", type: "image/png", href: "/icon.png" },
  { rel: "apple-touch-icon", href: "/apple-icon.png" },
  { rel: "manifest", href: "/manifest.webmanifest" },
];

/** The release rendering this document: once a newer one is deployed, a render error reloads the page (entry.client). */
export function loader({ context }: Route.LoaderArgs) {
  context.set(documentRead, {});
  return { changelogVersion: latestVersion, release: process.env.AIHOT_RELEASE ?? null };
}

export const shouldRevalidate: ShouldRevalidateFunction = () => false;

export function Layout({ children }: { children: React.ReactNode }) {
  const site = useRouteLoaderData<typeof loader>("root");
  const [documentRelease] = useState(site?.release ?? null);
  return (
    <html lang={SITE.locale} suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        {documentRelease && <meta name="aihot-release" content={documentRelease} />}
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" media="(prefers-color-scheme: light)" content={THEME_COLOR.light} />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content={THEME_COLOR.dark} />
        <meta name="apple-mobile-web-app-title" content={SITE.name} />
        <script dangerouslySetInnerHTML={{ __html: APPEARANCE_BOOT_SCRIPT }} />
        <Meta />
        <Links />
        <link rel="alternate" type="application/rss+xml" title={t(`${SITE.name} — 精选`)} href="/feed.xml" />
      </head>
      <body>
        {children}
        <ScrollRestoration getKey={(location) => location.key} />
        <Scripts />
      </body>
    </html>
  );
}

/** Only a page nobody matched falls back to this; every page names itself. */
export function meta({ error }: Route.MetaArgs) {
  if (!error) return [];
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const label = status === 410
    ? t("页面已下架")
    : status === 404
      ? t("页面不存在")
      : t("暂时无法加载");
  return [{ title: titled(label) }, { name: "robots", content: "noindex" }];
}

/** Sidebar, main column and phone tab bar around a page (or an error). */
function SiteShell({ changelogVersion, children }: { changelogVersion: string | null; children: ReactNode }) {
  const navigation = useNavigation();
  const revalidator = useRevalidator();
  const asked = revalidator.state === "loading" && refreshAsked.current;
  // The phone search and pull-to-refresh are client-side, mounted once the page is interactive.
  const interactive = useHydrated();
  return (
    // The desktop shell also opens on large phones held sideways, where the notch takes a side: the whole
    // shell keeps clear of it (the phone shell does so through its gutters).
    <div className="flex min-h-dvh lg:pl-[env(safe-area-inset-left)] lg:pr-[env(safe-area-inset-right)]">
      <NavigationProgress active={navigation.state === "loading" || asked} immediate={asked} />
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-control focus:bg-surface focus:px-3 focus:py-2">
        {t("跳到正文")}
      </a>
      <Sidebar changelogVersion={changelogVersion} />
      {/* Phone shell (≤ 699px): each page's top bar (PhoneBar), one centred column, the tab bar below.
          Desktop: the page fills the main area up to the list width (--page-max-wide), centred beyond it. */}
      <main id="main" className="min-w-0 flex-1 pb-[calc(72px+env(safe-area-inset-bottom))] lg:px-5 lg:pb-[72px] lg:pt-6 wide:px-7">
        <div className="mx-auto w-full max-w-[640px] pl-[var(--gutter-l)] pr-[var(--gutter-r)] lg:max-w-[var(--page-max-wide)] lg:px-0">
          {children}
        </div>
      </main>
      <TabBar changelogVersion={changelogVersion} />
      {interactive && <SearchOverlay />}
      {interactive && <PullToRefresh />}
      <BackToTop />
    </div>
  );
}

export default function App() {
  const meta = useLoaderData<typeof loader>();
  useHydratedFlag();
  useAppearanceSync();
  const { pathname, search } = useLocation();
  useEffect(() => rememberPage(pathname + search), [pathname, search]);
  usePageTransition();
  useDisclosureMotion();
  // iOS Safari only shows :active (pressed) styles once the document listens for touches.
  useEffect(() => {
    const noop = () => {};
    document.addEventListener("touchstart", noop, { passive: true });
    return () => document.removeEventListener("touchstart", noop);
  }, []);
  // 管理后台自带页面框架。
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return <Outlet />;
  return (
    <>
      <SiteShell changelogVersion={meta.changelogVersion}>
        <Outlet />
      </SiteShell>
    </>
  );
}

export function ErrorBoundary() {
  useAppearanceSync();
  const error = useRouteError();
  const site = useRouteLoaderData<typeof loader>("root");
  const { pathname, search, hash } = useLocation();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const missing = status === 404 || status === 410;
  const gone = status === 410;
  useEffect(() => {
    if (!isRouteErrorResponse(error)) {
      (window as Window & { __aihotReportError?: (err: unknown, phase: string) => void }).__aihotReportError?.(error, "boundary");
    }
  }, [error]);
  const body = (
    <div className="flex min-h-[70vh] items-center justify-center px-2 py-16">
      <div className="max-w-sm text-center">
        <RingMark className="mx-auto mb-5 size-10 text-accent" />
        <div className="mono text-ui-caption text-ink-4">{status}</div>
        <h1 className="mt-1.5 text-ui-heading font-bold text-ink">
          {gone ? t("这条内容已下架") : missing ? t("找不到这个页面") : t("暂时无法加载")}
        </h1>
        <p className="mt-2 text-ui-label-lg leading-relaxed text-ink-3">
          {gone
            ? t("这条内容已经下架或撤回，可以去看看最新动态。")
            : missing
              ? t("链接可能有误，或者这条内容已经下架。")
              : t("页面暂时无法显示，请重新加载后再试。")}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2.5">
          {!missing && <Link reloadDocument to={pathname + search + hash} className={buttonClass("primary")}>
            {t("重新加载")}
          </Link>}
          <Link reloadDocument to="/" className={buttonClass(missing ? "primary" : "secondary")}>
            {t("回到精选")}
          </Link>
          <Link reloadDocument to="/all" className={buttonClass("secondary")}>
            {t("浏览全部动态")}
          </Link>
        </div>
      </div>
    </div>
  );
  // 管理后台错误也不套读者页框架。
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return body;
  return (
    <>
      <SiteShell changelogVersion={site?.changelogVersion ?? null}>{body}</SiteShell>
    </>
  );
}
