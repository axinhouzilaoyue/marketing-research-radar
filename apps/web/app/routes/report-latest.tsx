import { useLoaderData } from "react-router";
import type { Route } from "./+types/report-latest";
import { REPORT_NAMES, reportDateLabel, type ReportLatestPage } from "@aihot/contracts/reports";
import { REPORTS, SEO_TITLES, SITE, withSubject } from "@aihot/site";
import { cachedPage, loadOr404, pagePathname } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { breadcrumbLd, pageMeta, reportDescription, reportHubLd, titled } from "../lib/seo";
import { beijingDate } from "@aihot/contracts/time";
import { EmptyState } from "../components/ui/Page";
import { ReportLayout } from "../features/report/ReportLayout";
import { ReportPaper, reportOutline } from "../features/report/ReportPaper";
import { KIND_PATH, archiveGroups, feedLink, kindFromPath } from "../features/report/format";
import type { Screen } from "../components/shell/screens";
import { apiIn } from "../lib/i18n";

export const handle: Screen = { tab: "daily", name: (path) => REPORT_NAMES[kindFromPath(path)] };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: Route.LoaderArgs) {
  const upstream = new Headers();
  const kind = kindFromPath(pagePathname(request));
  const { index, report } = await loadOr404<ReportLatestPage>(apiIn(`/reports/${kind}/latest-page`), { responseHeaders: upstream, signal: request.signal });
  const generated = Date.parse(report?.generatedAt ?? "");
  const ttl = report && Number.isFinite(generated) && Date.now() - generated >= 24 * 3600_000 ? 86_400 : 600;
  return cachedPage(ttl, { kind, report, index, today: beijingDate(Date.now()) }, upstream);
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const kind = loaderData?.kind ?? kindFromPath(location.pathname);
  const name = withSubject(REPORT_NAMES[kind]);
  if (!loaderData) return [{ title: titled(name) }];
  const report = loaderData.report;
  // What this issue says, so a search result shows today's date and news rather than what the page is.
  const description = (report && reportDescription(report)) ?? `${REPORTS.descriptions[kind]}。`;
  // One address however it was written (/daily/, a different case): the router matches them all.
  const path = KIND_PATH[kind];
  const title = report ? SEO_TITLES.latestReport(kind, reportDateLabel(kind, report.key)) : name;
  return [...pageMeta({
    title,
    description,
    path,
    markdown: `/api/v1/agent/${kind}`,
    image: `/og/pages/${kind}.png`,
    // Keep the dated issue as the sole NewsArticle canonical; the latest hub is a CollectionPage pointing to it.
    jsonLd: [
      ...(report ? [reportHubLd(report, path, title, description)] : []),
      breadcrumbLd([{ name: SITE.name, path: "/" }, { name, path }]),
    ],
  }), feedLink(kind)];
}

export default function ReportLatestPage() {
  const { kind, report, index, today } = useLoaderData<typeof loader>();
  return (
    <ReportLayout key={kind} kind={kind} groups={archiveGroups(kind, index)} current={report?.key ?? null} today={today} outline={report ? reportOutline(report) : []}>
      {report ? <ReportPaper report={report} index={index} /> : <EmptyState title={`还没有发布${withSubject(REPORT_NAMES[kind])}`}>第一期发布后会出现在这里。</EmptyState>}
    </ReportLayout>
  );
}
