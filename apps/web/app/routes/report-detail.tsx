import { data, useLoaderData } from "react-router";
import type { Route } from "./+types/report-detail";
import { isReportKey, REPORT_NAMES, reportDateLabel, type ReportDetail, type ReportIndexResponse } from "@aihot/contracts/reports";
import { SITE, subjectAfter, withSubject } from "@aihot/site";
import { cachedPage, loadOr404, pagePathname } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { breadcrumbLd, pageMeta, reportDescription, reportLd, reportTitle, titled } from "../lib/seo";
import { beijingDate } from "@aihot/contracts/time";
import { ReportLayout } from "../features/report/ReportLayout";
import { ReportPaper, reportOutline } from "../features/report/ReportPaper";
import { KIND_PATH, archiveGroups, feedLink, kindFromPath, reportPath } from "../features/report/format";
import type { Screen } from "../components/shell/screens";
import { apiIn } from "../lib/i18n";

export const handle: Screen = { tab: "daily", name: (path) => REPORT_NAMES[kindFromPath(path)] };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request, params }: Route.LoaderArgs) {
  const kind = kindFromPath(pagePathname(request));
  const key = params.key ?? "";
  if (!isReportKey(kind, key)) throw data({ message: "not_found" }, { status: 404 });
  const upstream = new Headers();
  const [report, { items: index }] = await Promise.all([
    loadOr404<ReportDetail>(apiIn(`/reports/${kind}/${key}`), { responseHeaders: upstream, signal: request.signal }),
    loadOr404<ReportIndexResponse>(apiIn(`/reports/${kind}`), { signal: request.signal }),
  ]);
  const title = reportTitle(report);
  const generatedMs = Date.parse(report.generatedAt ?? "");
  const sharedSeconds = Number.isFinite(generatedMs) && Date.now() - generatedMs >= 24 * 3600_000 ? 86_400 : 3600;
  return cachedPage(sharedSeconds, { report, title, index, today: beijingDate(Date.now()) }, upstream);
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [{ title: titled("报告不存在") }, { name: "robots", content: "noindex" }];
  const r = loaderData.report;
  const description = reportDescription(r) ?? `${SITE.name} ${r.key} ${subjectAfter("的", REPORT_NAMES[r.kind])}。`;
  const path = reportPath(r.kind, r.key);
  return [...pageMeta({
    title: loaderData.title,
    description,
    path,
    markdown: `/api/v1/agent/${r.kind}/${r.key}`,
    image: `/og/reports/${r.kind}/${r.key}.png`,
    type: "article",
    jsonLd: [
      reportLd(r, path, description),
      breadcrumbLd([
        { name: SITE.name, path: "/" },
        { name: withSubject(REPORT_NAMES[r.kind]), path: KIND_PATH[r.kind] },
        { name: reportDateLabel(r.kind, r.key), path },
      ]),
    ],
  }), feedLink(r.kind)];
}

export default function ReportDetailPage() {
  const { report, index, today } = useLoaderData<typeof loader>();
  return (
    <ReportLayout kind={report.kind} groups={archiveGroups(report.kind, index)} current={report.key} today={today} outline={reportOutline(report)}>
      <ReportPaper report={report} index={index} />
    </ReportLayout>
  );
}
