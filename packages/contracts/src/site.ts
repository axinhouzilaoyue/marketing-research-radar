// First-party site API (/api/site/*). Served from the same public read layer as v1 and RSS.
import type { CategoryKey, ChannelKey } from "./taxonomy.ts";

export interface SourceRef {
  id?: string;
  name: string;
}

export type PaperSourceType = "journal" | "conference" | "preprint" | "industry" | "policy" | "other";

export interface PaperMeta {
  sourceType: PaperSourceType;
  authors: string[];
  journal: string | null;
  stage: string | null;
  doi: string | null;
  issn: string[];
  volume: string | null;
  issue: string | null;
  pages: string | null;
  publisher: string | null;
  pdfUrl: string | null;
  originalAbstract: string | null;
}

export interface MediaView {
  kind: "image" | "video";
  url: string;
  fullUrl?: string;
  width: number | null;
  height: number | null;
  alt: string | null;
  poster: string | null;
  srcSet?: string;
}

export interface QuotedPostView {
  authorName: string;
  handle: string;
  url: string;
  html: string;
  translationHtml: string | null;
}

export interface XPostView {
  authorName: string;
  handle: string;
  avatarUrl: string | null;
  avatarSrcSet?: string;
  text: string;
  translation: string | null;
  quoted: { authorName: string; handle: string; text: string; url: string; translation: string | null } | null;
  media: MediaView[];
  article: boolean;
}

export interface ItemSummary {
  id: string;
  title: string;
  originalTitle: string | null;
  summary: string | null;
  reason: string | null;
  source: SourceRef;
  links: { original: string };
  paper?: PaperMeta | null;
  publishedAt: string | null;
  discoveredAt: string;
  timelineAt: string;
  category: CategoryKey | null;
  tags: string[];
  score: number | null;
  selected: boolean;
  channel: "news" | "x";
}

export interface FeedItemSummary extends Pick<ItemSummary, "id" | "title" | "originalTitle" | "summary" | "reason" | "source" | "links" | "paper" | "publishedAt" | "timelineAt" | "category" | "tags" | "score" | "selected" | "channel"> {
  x: (Pick<XPostView, "authorName" | "handle" | "avatarUrl" | "avatarSrcSet" | "media" | "article"> & {
    quoted: Omit<NonNullable<XPostView["quoted"]>, "url"> | null;
  }) | null;
}

export interface TimelineCard {
  key: string;
  anchorAt: string;
  item: FeedItemSummary;
}

export interface TimelineFilters {
  channel: ChannelKey;
  category: CategoryKey | null;
  tag: string | null;
}

export interface TimelineResponse {
  filters: TimelineFilters;
  cards: TimelineCard[];
  nextCursor: string | null;
  dayCounts: Record<string, number>;
}

export const POOL_PAGE_SIZE = 40;
export const POOL_MAX_PAGES = 500;
export const POOL_MAX_ITEMS = POOL_PAGE_SIZE * POOL_MAX_PAGES;

export interface PoolResponse {
  filters: TimelineFilters & { q: string | null; tab: "time" | "relevance" };
  items: FeedItemSummary[];
  page: number;
  pageCount: number;
  total: number;
  todayCount: number;
  freshness: string;
}

export interface OutlineEntry {
  id: string;
  text: string;
  level: number;
}

export interface SiteItemDetail extends ItemSummary {
  publishedDay: string | null;
  x: (Omit<XPostView, "text" | "translation" | "quoted"> & { quoted: QuotedPostView | null }) | null;
  readingMode: "full" | "summary-only";
  author: string | null;
  body: { zh: string | null; original: string | null; zhKind: "translation" | "original" | null; complete: boolean } | null;
  outline: OutlineEntry[];
  daily: { key: string; lead: boolean } | null;
  indexable: boolean;
  googleNoindex: boolean;
  markdownAvailable: boolean;
  hasTranslation: boolean;
  bodyLanguage: "zh" | "original";
}

export interface SiteMeta {
  changelogVersion: string;
}

export interface ChangelogRelease {
  id?: string;
  date: string;
  time: string;
  kind: "更新" | "优化" | "公告" | "下线";
  title: string;
  body: string[];
  urgent?: true;
  feature?: unknown;
}

export interface ChangelogResponse {
  latestVersion: string;
  releases: ChangelogRelease[];
}

export interface SiteContact {
  wechatQr: string | null;
  feishuQr: string | null;
  makerAvatar: string | null;
}

export interface SiteStats {
  sources: number;
  sourceKinds: Record<string, number>;
  items: number;
  selected: number;
  dailies: number;
  day: { collected: number; selected: number };
  sampleSources: Array<{ name: string; kind: string; heatOnly: boolean }>;
  latest: Array<{ id: string; title: string; source: string }>;
}

export interface ItemAvailability {
  status: "public" | "summary-only" | "unavailable";
  sourceName?: string;
  title?: string;
  summary?: string | null;
}
