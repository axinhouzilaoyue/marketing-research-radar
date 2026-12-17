// Site navigation in one place: the desktop sidebar's sections and the phone tab bar's tabs.
import type { ReactNode } from "react";
import { L, type Text } from "../../lib/i18n";
import { IconBolt, IconBookmark, IconDoc, IconGrid, IconHeart, IconList, IconPlug, IconUser } from "../icons";

export interface NavItem {
  to: string;
  label: Text;
  icon: (p: { size?: number }) => ReactNode;
  /** Match the path exactly (the home page). */
  end?: boolean;
  /** Other pages the entry stands for: they and the pages under them light it too. */
  covers?: string[];
  /** Shows the unread dot while the changelog has news. */
  changelog?: boolean;
  /** Keep crawlers from wasting budget on utility/disallowed entries (e.g. /starred, /more). */
  nofollow?: boolean;
}

/** A sidebar section; one without a title sits apart by a line (the last one: "更多" there would name the 更多 menu below it). */
interface Section { key: string; title?: Text; items: NavItem[] }

const SECTIONS: Section[] = [
  {
    key: "content",
    title: L("阅读"),
    items: [
      { to: "/", label: L("精选论文"), icon: IconBolt, end: true },
      { to: "/all", label: L("全部论文"), icon: IconList },
      { to: "/directions", label: L("研究方向"), icon: IconGrid },
      { to: "/daily", label: L("简报与周报"), icon: IconDoc, covers: ["/weekly"] },
      { to: "/starred", label: L("收藏"), icon: IconBookmark, nofollow: true },
    ],
  },
  {
    key: "more",
    items: [
      { to: "/agent", label: L("RSS 与 API"), icon: IconPlug },
      { to: "/about", label: L("关于"), icon: IconHeart },
    ],
  },
];

/**
 * The sidebar: the engine's sections with the modules' between 内容 and the last one; a module naming a section
 * that is already there adds to it. A section takes its title from the first module with an entry in it here.
 */
export function sidebar(): Section[] {
  return SECTIONS.map((section) => ({ ...section, items: [...section.items] }));
}

/** A sidebar entry is lit on its pages and the ones it covers (日报 also covers 周报). */
export function sidebarIsActive(item: Pick<NavItem, "to" | "end" | "covers">, pathname: string): boolean {
  if (item.end) return pathname === item.to;
  return [item.to, ...(item.covers ?? [])].some((to) => pathname === to || pathname.startsWith(`${to}/`));
}

/**
 * The deepest entry a path belongs to: a page can sit under more than one entry of its section (a module's
 * list and a detail page under it), and only the most specific one is lit.
 */
export function activeSidebarItem(items: readonly NavItem[], pathname: string): NavItem | null {
  let lit: NavItem | null = null;
  for (const item of items) {
    if (sidebarIsActive(item, pathname) && (!lit || item.to.length > lit.to.length)) lit = item;
  }
  return lit;
}

/**
 * The phone tab bar: 精选, 研究方向, 简报 and 我的. 全部 lives beside 精选 as a switch.
 */
export type TabKey =
  | "featured"
  | "daily"
  | "me"
  // A module's tab.
  | (string & {});

export interface Tab {
  key: TabKey;
  to: string;
  label: Text;
  icon: (p: { size?: number }) => ReactNode;
  /** As NavItem.covers. */
  covers?: string[];
  changelog?: boolean;
}

const ENGINE_TABS: Tab[] = [
  { key: "featured", to: "/", label: L("精选"), icon: IconBolt },
  { key: "directions", to: "/directions", label: L("研究方向"), icon: IconGrid },
  { key: "daily", to: "/daily", label: L("简报"), icon: IconDoc, covers: ["/weekly"] },
  { key: "me", to: "/more", label: L("我的"), icon: IconUser, changelog: true },
];

/** The tab bar. */
export function tabs(): Tab[] {
  return ENGINE_TABS.map((tab) => ({ ...tab }));
}

/**
 * The rail that stands in for the sidebar on narrow desktops (unfolded foldables, tablets upright): the
 * tabs, with 全部 after 精选 since desktop pages have no 精选 | 全部 switch.
 */
export function rail(): Tab[] {
  const all = tabs();
  const at = all.findIndex((t) => t.key === "featured") + 1;
  return [...all.slice(0, at), { key: "all", to: "/all", label: L("全部"), icon: IconList }, ...all.slice(at)];
}

/** A rail entry is lit on its pages; 我的 also on the pages that sit under it on phones. */
export function railIsActive(tab: Tab, pathname: string, screenTab: TabKey | undefined): boolean {
  if (tab.key === "me") return pathname === tab.to || screenTab === "me";
  return sidebarIsActive({ to: tab.to, end: tab.to === "/", covers: tab.covers }, pathname);
}
