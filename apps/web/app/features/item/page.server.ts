import type { SiteItemDetail } from "@aihot/contracts/site";
import { cachedPage, loadOr404 } from "../../lib/api.server";
import { apiIn } from "../../lib/i18n";
import { attachServerBody } from "./ssr-body";

const HISTORICAL_ARTICLE_AGE_MS = 24 * 3600_000;
const HISTORICAL_ARTICLE_SHARED_SECONDS = 86_400;

/** Both article views read the same detail; /original opens the original-language text directly. */
export async function loadItemPage(request: Request, id: string, edition: "default" | "original") {
  const url = new URL(request.url);
  const suffix = edition === "original" ? "/original" : "";
  const path = apiIn(`/items/${encodeURIComponent(id)}${suffix}`);
  const upstream = new Headers();
  const detail = await loadOr404<SiteItemDetail>(path, { responseHeaders: upstream, signal: request.signal });
  // Document SSR emits the active body once in the HTML DOM; keep it out of turbo-stream loaderData
  // while leaving `.data` navigation responses intact.
  let item: SiteItemDetail = detail;
  if (!url.pathname.endsWith(".data") && detail.body) {
    const activeHtml = detail.bodyLanguage === "zh"
      ? (detail.body.zh ?? detail.body.original)
      : (detail.body.original ?? detail.body.zh);
    if (activeHtml) {
      item = { ...detail, body: { ...detail.body, zh: null, original: null } };
      attachServerBody(item, activeHtml);
    }
  }
  // Historical articles (>24 h old) rarely change and are purged explicitly by ops.purge on edits/withdrawals;
  // browser reuse remains capped at BROWSER_MAX_SECONDS (5 min).
  const publishedMs = Date.parse(item.timelineAt ?? item.publishedAt ?? "");
  const sharedSeconds = Number.isFinite(publishedMs) && Date.now() - publishedMs >= HISTORICAL_ARTICLE_AGE_MS
    ? HISTORICAL_ARTICLE_SHARED_SECONDS
    : 600;
  return cachedPage(sharedSeconds, { item }, upstream);
}
