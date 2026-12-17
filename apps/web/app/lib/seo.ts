// Page metadata and structured data for the Chinese site.
import type { MetaDescriptor } from "react-router";
import type { TimelineFilters } from "@aihot/contracts/site";
import { REPORT_NAMES, reportDateLabel, type ReportDetail } from "@aihot/contracts/reports";
import { isCategoryKey, isChannelKey, sectionLabelIn } from "@aihot/contracts/taxonomy";
import { SITE, subjectAfter, withSubject } from "@aihot/site";
import { t } from "./i18n.ts";

/** The site's address: SITE_URL on the server, the page's own origin in the browser. */
export function siteUrl(): string {
  if (typeof window !== "undefined") return window.location.origin;
  return (process.env.SITE_URL || SITE.defaultUrl).replace(/\/+$/, "");
}

const address = (path: string) => `${siteUrl()}${path}`;

export interface PageMetaInput {
  title?: string | null;
  /** Use `title` verbatim as the document title (no " · <site>" suffix). */
  rawTitle?: boolean;
  description?: string | null;
  path: string;
  markdown?: string;
  image?: string | null;
  noindex?: boolean;
  googleNoindex?: boolean;
  nofollow?: boolean;
  type?: "website" | "article";
  jsonLd?: Record<string, unknown> | Array<Record<string, unknown>>;
}

export function listPath(path: string, params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== "") sp.set(key, String(value));
  }
  const query = sp.toString();
  return query ? `${path}?${query}` : path;
}

export function readFilters(params: URLSearchParams): TimelineFilters {
  const channel = params.get("channel") ?? "all";
  const category = params.get("category");
  return {
    channel: isChannelKey(channel) ? channel : "all",
    category: category && isCategoryKey(category) ? category : null,
    tag: params.get("tag")?.trim() || null,
  };
}

export function filterParams(filters: TimelineFilters) {
  return {
    channel: filters.channel === "all" ? null : filters.channel,
    category: filters.category,
    tag: filters.tag,
  };
}

export function filterKeep(filters: Pick<TimelineFilters, "channel" | "category">): Record<string, string | null> {
  return { channel: filters.channel === "all" ? null : filters.channel, category: filters.category };
}

export function feedListPath(
  base: string,
  params: URLSearchParams,
  changes: Partial<Record<"q" | "tab" | "page" | "tag" | "category" | "channel", string | number | null>>,
): string {
  const q = base === "/all" ? params.get("q")?.trim().slice(0, 200) : null;
  return listPath(base, {
    ...filterParams(readFilters(params)),
    q,
    tab: q && params.get("tab") === "relevance" ? "relevance" : null,
    ...changes,
  });
}

export function hasFeedFilters(filters: TimelineFilters | undefined): boolean {
  return !!filters && (filters.channel !== "all" || !!filters.category || !!filters.tag);
}

export function titled(title: string): string {
  return `${title} · ${SITE.name}`;
}

export function pageMeta(input: PageMetaInput): MetaDescriptor[] {
  const base = siteUrl();
  const title = input.title ? (input.rawTitle ? input.title : titled(input.title)) : SITE.homeTitle;
  const description = input.description ?? SITE.description;
  const url = address(input.path);
  const image = input.image?.startsWith("http") ? input.image : `${base}${input.image?.startsWith("/") ? input.image : "/og/site.png"}`;
  const tags: MetaDescriptor[] = [
    { title },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: url },
    { property: "og:site_name", content: SITE.name },
    { property: "og:type", content: input.type ?? "website" },
    { property: "og:title", content: input.title ?? SITE.homeTitle },
    { property: "og:description", content: description },
    { property: "og:url", content: url },
    { property: "og:image", content: image },
    { property: "og:image:width", content: "1200" },
    { property: "og:image:height", content: "630" },
    { property: "og:locale", content: SITE.locale.replace("-", "_") },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: input.title ?? SITE.homeTitle },
    { name: "twitter:description", content: description },
    { name: "twitter:image", content: image },
  ];
  if (input.markdown) tags.push({ tagName: "link", rel: "alternate", type: "text/markdown", href: `${base}${input.markdown}` });
  if (input.noindex) tags.push({ name: "robots", content: input.nofollow ? "noindex, nofollow" : "noindex, follow" });
  else {
    tags.push({ name: "robots", content: "max-image-preview:large" });
    if (input.googleNoindex) tags.push({ name: "googlebot", content: "noindex" });
  }
  if (input.jsonLd) {
    for (const node of Array.isArray(input.jsonLd) ? input.jsonLd : [input.jsonLd]) {
      tags.push({
        "script:ld+json": typeof node["@context"] === "string" ? node : { "@context": "https://schema.org", ...node },
      });
    }
  }
  return tags;
}

export function organizationLd() {
  const base = siteUrl();
  const founder = SITE.organization.founder;
  const orgSameAs = (SITE.organization as { sameAs?: readonly string[] }).sameAs ?? [];
  const sameAs = [...new Set([...orgSameAs, ...(SITE.github ? [SITE.github] : [])])];
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${base}/#organization`,
    name: SITE.organization.name,
    url: base,
    logo: `${base}/icon.png`,
    ...(sameAs.length ? { sameAs } : {}),
    ...(founder ? {
      founder: {
        "@type": "Person",
        name: founder.name,
        ...(founder.alternateName ? { alternateName: founder.alternateName } : {}),
        ...(founder.jobTitle ? { jobTitle: founder.jobTitle } : {}),
        ...(founder.description ? { description: founder.description } : {}),
        ...(founder.sameAs?.length ? { sameAs: founder.sameAs } : {}),
      },
    } : {}),
  };
}

export function breadcrumbLd(items: Array<{ name: string; path: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: address(item.path),
    })),
  };
}

const orgRef = () => ({ "@id": `${siteUrl()}/#organization` });

function siteOrganization() {
  const base = siteUrl();
  return {
    "@type": "Organization",
    "@id": `${base}/#organization`,
    name: SITE.organization.name,
    url: base,
    logo: { "@type": "ImageObject", url: `${base}/icon.png` },
  };
}

export function siteLd() {
  const base = siteUrl();
  return [
    organizationLd(),
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      "@id": `${base}/#website`,
      name: SITE.name,
      url: base,
      description: SITE.description,
      inLanguage: SITE.locale,
      publisher: orgRef(),
    },
    {
      "@context": "https://schema.org",
      "@type": "Dataset",
      "@id": `${base}/#dataset`,
      name: t(`${SITE.name} — ${withSubject("论文数据集")}`),
      description: t(`${subjectAfter("持续更新的中文", "论文与动态")}：每条附中文摘要、推荐理由与原文出处，另有每日简报和周报，可通过 RSS 与公开 API 获取。`),
      url: base,
      inLanguage: SITE.locale,
      isAccessibleForFree: true,
      ...(SITE.since ? { temporalCoverage: `${SITE.since}/..` } : {}),
      keywords: SITE.keywords,
      creator: orgRef(),
      publisher: orgRef(),
      distribution: [
        { "@type": "DataDownload", name: t("精选 RSS"), encodingFormat: "application/rss+xml", contentUrl: `${base}/feed.xml` },
        { "@type": "DataDownload", name: t("全部论文与动态 RSS"), encodingFormat: "application/rss+xml", contentUrl: `${base}/feed/all.xml` },
        { "@type": "DataDownload", name: t(`${withSubject("日报")} RSS`), encodingFormat: "application/rss+xml", contentUrl: `${base}/feed/daily.xml` },
        { "@type": "DataDownload", name: t(`${withSubject("周报")} RSS`), encodingFormat: "application/rss+xml", contentUrl: `${base}/feed/weekly.xml` },
        { "@type": "DataDownload", name: "公开 API v1", encodingFormat: "application/json", contentUrl: `${base}/api/v1/items` },
        { "@type": "DataDownload", name: "OpenAPI", encodingFormat: "application/json", contentUrl: `${base}/openapi-v1.json` },
      ],
    },
  ];
}

export function itemListLd(path: string, name: string, titles: string[]) {
  const names = titles.slice(0, 30);
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: `${SITE.name} · ${name}`,
    url: address(path),
    numberOfItems: names.length,
    itemListElement: names.map((title, index) => ({ "@type": "ListItem", position: index + 1, name: title })),
  };
}

export function articleLd(input: {
  path: string;
  headline: string;
  description?: string | null;
  publishedAt?: string | null;
  modifiedAt?: string | null;
  image?: string | null;
  basedOn?: string | null;
  section?: string[];
}) {
  const base = siteUrl();
  const url = address(input.path);
  const description = input.description?.trim();
  return {
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    "@id": `${url}#article`,
    isPartOf: { "@id": `${base}/#website` },
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    url,
    headline: input.headline.slice(0, 110),
    ...(description ? { description: description.slice(0, 300) } : {}),
    inLanguage: SITE.locale,
    ...(input.publishedAt ? { datePublished: input.publishedAt } : {}),
    ...(input.modifiedAt ? { dateModified: input.modifiedAt } : {}),
    ...(input.image ? { image: new URL(input.image, base).href } : {}),
    ...(input.section?.length ? { articleSection: input.section } : {}),
    isAccessibleForFree: true,
    author: siteOrganization(),
    publisher: siteOrganization(),
    ...(input.basedOn ? { isBasedOn: input.basedOn } : {}),
  };
}

export function archiveLd(path: string, name: string, entries: Array<{ path: string; name: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name,
    url: address(path),
    numberOfItems: entries.length,
    itemListOrder: "https://schema.org/ItemListOrderDescending",
    itemListElement: entries.map((entry, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: entry.name,
      url: address(entry.path),
    })),
  };
}

export function reportTitle(report: ReportDetail): string {
  let lead = report.lead?.title.trim();
  if (!lead) {
    const entries = new Set(report.sections.flatMap((section) => section.items.map((item) => item.itemId)));
    lead = report.highlights.find((item) => item.available && entries.has(item.itemId))?.title.trim();
  }
  const name = `${withSubject(REPORT_NAMES[report.kind])}｜${reportDateLabel(report.kind, report.key)}`;
  return lead ? `${name}：${lead}` : name;
}

export function reportDescription(report: ReportDetail): string | null {
  const date = reportDateLabel(report.kind, report.key);
  if (report.kind === "daily") {
    const titles = [...new Set([
      report.lead?.title,
      ...report.highlights.filter((item) => item.available).map((item) => item.title),
    ].map((title) => title?.trim()).filter((title): title is string => !!title))];
    if (titles.length) {
      let text = titles[0]!;
      for (const title of titles.slice(1)) {
        if (text.length + title.length > 120) break;
        text += `；${title}`;
      }
      return `${date} ${withSubject("论文")}：${text}${/[。！？!?]$/.test(text) ? "" : "。"}`;
    }
  }
  const lead = report.lead?.leadParagraph ?? report.overview?.slice(0, 150);
  return lead ? `${date} ${withSubject("论文")}：${lead}` : null;
}

export function reportLd(report: ReportDetail, path: string, description: string) {
  return articleLd({
    path,
    headline: reportTitle(report),
    description,
    publishedAt: report.generatedAt,
    image: `/og/reports/${report.kind}/${report.key}.png`,
    section: [...new Set(report.sections.map((section) => sectionLabelIn(section.label, "zh", section.key)))],
  });
}

export function reportHubLd(report: ReportDetail, hubPath: string, title: string, description: string) {
  const base = siteUrl();
  const url = address(hubPath);
  const issueUrl = address(`/${report.kind}/${report.key}`);
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": `${url}#collection`,
    url,
    name: title,
    description,
    inLanguage: SITE.locale,
    isPartOf: { "@id": `${base}/#website` },
    image: `${base}/og/reports/${report.kind}/${report.key}.png`,
    publisher: siteOrganization(),
    dateModified: report.generatedAt,
    mainEntity: {
      "@type": "NewsArticle",
      "@id": `${issueUrl}#article`,
      url: issueUrl,
      headline: reportTitle(report),
      datePublished: report.generatedAt,
    },
  };
}
