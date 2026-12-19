import type { PaperMeta } from "./site.ts";

export interface RadarDirection {
  id: string;
  name: string;
  description: string;
  keywords: string;
  enabled: boolean;
}

export interface RadarSelectionSettings {
  minScore: number;
  academicFirst: boolean;
  includeIndustryPolicy: boolean;
  excludeCalls: boolean;
}

export interface RadarDisplaySettings {
  authors: boolean;
  journal: boolean;
  stage: boolean;
  doi: boolean;
  originalTitle: boolean;
  originalAbstract: boolean;
  pdfLink: boolean;
  volumeIssuePages: boolean;
}

export interface RadarNetworkSettings {
  siteUrl: string;
  egressProxyUrl: string;
}

export interface RadarModelView {
  configured: boolean;
  source: "admin" | "environment" | "none";
  provider: string;
  baseUrl: string;
  model: string;
  apiKeyMasked: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  jsonMode: boolean;
  extraJson: string;
  updatedAt: string | null;
}

export interface RadarPublicSettings {
  display: RadarDisplaySettings;
}

export interface RadarDirectionSummary {
  name: string;
  description: string | null;
  configured: boolean;
  count7d: number;
  count30d: number;
  countTotal: number;
  firstSeenAt: string | null;
  latestAt: string | null;
  latestTitle: string | null;
  latestItemId: string | null;
  latestOriginalUrl: string | null;
  emerging: boolean;
}

export interface RadarDirectionsResponse {
  generatedAt: string;
  windowDays: number;
  baselineReady: boolean;
  active: RadarDirectionSummary[];
  emerging: RadarDirectionSummary[];
  configured: Array<{ name: string; description: string; count30d: number }>;
}

export interface RadarSiteInfo {
  siteUrl: string;
  timezone: string;
  dailyTime: string;
  weeklyTime: string;
  rss: {
    selected: string;
    all: string;
    daily: string;
    weekly: string;
    directions: string;
  };
  collectionEnabled: boolean;
  modelCallsEnabled: boolean;
}

export interface RadarAdminConfig {
  directions: RadarDirection[];
  selection: RadarSelectionSettings;
  display: RadarDisplaySettings;
  network: RadarNetworkSettings;
  model: RadarModelView;
  site: RadarSiteInfo;
}

export interface RadarAdminOverview {
  counts: {
    sources: number;
    sourcesEnabled: number;
    sourcesFailing: number;
    articlesTotal: number;
    articles24h: number;
    articlesPending: number;
    articlesBlocked: number;
    processingErrors: number;
    selected: number;
    selected24h: number;
    dailies: number;
    weeklies: number;
  };
  recent: Array<{
    id: string;
    title: string;
    journal: string | null;
    score: number | null;
    selected: boolean;
    publishedAt: string | null;
    category: string | null;
  }>;
  runs: Array<{
    job: string;
    status: string;
    started_at: string;
    finished_at: string | null;
    error: string | null;
  }>;
  model: RadarModelView;
}

export interface RadarAdminSourceRow {
  id: string;
  name: string;
  kind: string;
  enabled: boolean;
  health: string;
  interval_minutes: number;
  last_ok_at: string | null;
  last_fetch_at: string | null;
  last_error: string | null;
  items_7d: number;
  selected_30d: number;
  journal: string | null;
  stage: string | null;
  sourceType: PaperMeta["sourceType"] | null;
  tags: string[];
  authorSelector: string | null;
  summarySelector: string | null;
  updated_at: string;
}

export interface RadarAdminSources {
  rows: RadarAdminSourceRow[];
  totals: { total: number; enabled: number; failing: number; degraded: number };
}
