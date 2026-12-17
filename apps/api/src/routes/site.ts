// First-party site API (/api/site/*). Reads through the same public read layer as v1 and RSS.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ARTICLE_ID_PATTERN, isCategoryKey, isChannelKey, type CategoryKey } from "@aihot/contracts/taxonomy";
import { isReportKey, isReportKind, type ReportIndexResponse, type ReportLatestPage } from "@aihot/contracts/reports";
import type { SiteContact, TimelineFilters } from "@aihot/contracts/site";
import { InvalidCursorError } from "@aihot/backend/lib/cursor";
import { exportMarkdown, loadItemDetail } from "@aihot/backend/publication/detail";
import { itemUrl } from "@aihot/backend/publication/links";
import { loadPool, SearchBusyError } from "@aihot/backend/publication/pool";
import { loadTimeline } from "@aihot/backend/publication/timeline";
import { loadChangelog, siteMeta } from "@aihot/backend/site/meta";
import { loadContact, loadMakerAvatar } from "@aihot/backend/site/contact";
import { loadSiteStats } from "@aihot/backend/site/stats";
import { itemAvailability } from "@aihot/backend/publication/availability";
import { listReports, loadReport } from "@aihot/backend/publication/reports";
import { clampedInt, looseQuery, QueryError, sendJsonWithEtag, sendProblem } from "../http/respond.ts";

type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

class BadRequest extends Error {}

export function siteHandler(fn: Handler): Handler {
  return async (req, reply) => {
    try {
      return await fn(req, reply);
    } catch (error) {
      if (error instanceof BadRequest || error instanceof QueryError) {
        return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: error.message });
      }
      if (error instanceof InvalidCursorError) {
        return sendProblem(req, reply, { status: 400, code: "invalid_cursor", detail: error.message });
      }
      if (error instanceof SearchBusyError) {
        req.log = req.log.child({ reason: "search_capacity_exhausted" });
        return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "search busy", retryAfter: error.retryAfter });
      }
      req.log.error({ err: error, path: req.url.split("?")[0] }, "site api error");
      return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "temporarily unavailable", retryAfter: 10 });
    }
  };
}

function parseFilters(q: Record<string, string>): TimelineFilters {
  const channel = q.channel ?? "all";
  if (!isChannelKey(channel)) throw new BadRequest("invalid channel");
  const category = q.category ?? null;
  if (category !== null && !isCategoryKey(category)) throw new BadRequest("invalid category");
  const tag = q.tag?.trim() ? q.tag.trim().slice(0, 60) : null;
  return { channel, category: category as CategoryKey | null, tag };
}

function sendItem(req: FastifyRequest, reply: FastifyReply, item: Awaited<ReturnType<typeof loadItemDetail>>, etagPrefix: string) {
  if (item.kind === "gone") {
    return sendProblem(req, reply, { status: 410, title: "Gone", code: "withdrawn", detail: "item withdrawn", cacheControl: "public, max-age=60, s-maxage=3600", extensions: { error: "gone" } });
  }
  if (item.kind === "not_found") {
    return sendProblem(req, reply, { status: 404, code: "not_found", detail: "item not found", cacheControl: "public, max-age=60" });
  }
  const ageMs = Date.now() - Date.parse(item.item.timelineAt ?? item.item.publishedAt ?? "");
  const cacheControl = Number.isFinite(ageMs) && ageMs >= 24 * 3600_000
    ? "public, max-age=300, s-maxage=3600, must-revalidate"
    : "public, max-age=60, s-maxage=300, must-revalidate";
  return sendJsonWithEtag(req, reply, item.item, { etagPrefix, cacheControl });
}

export function registerSite(app: FastifyInstance) {
  app.get("/api/site/meta", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, siteMeta(), { etagPrefix: "meta", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/contact", siteHandler(async (req, reply) => {
    const [contact, makerAvatar] = await Promise.all([loadContact(), loadMakerAvatar()]);
    const body: SiteContact = { ...contact, makerAvatar };
    return sendJsonWithEtag(req, reply, body, { etagPrefix: "contact", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/items/:id/markdown", siteHandler(async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ARTICLE_ID_PATTERN.test(id)) return reply.code(404).type("text/plain; charset=utf-8").send("Not found");
    const md = await exportMarkdown(id);
    if (!md) return reply.code(404).header("Cache-Control", "public, max-age=60").type("text/plain; charset=utf-8").send("Not found");
    return reply
      .header("Content-Type", "text/markdown; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="${md.filename}"`)
      .header("Cache-Control", "public, max-age=300, s-maxage=3600, must-revalidate")
      .header("X-Robots-Tag", "noindex")
      .header("Link", `<${itemUrl(id)}>; rel="canonical"`)
      .send(md.body);
  }));

  app.get("/api/site/changelog", siteHandler(async (req, reply) =>
    sendJsonWithEtag(req, reply, loadChangelog(), { etagPrefix: "changelog", cacheControl: "public, max-age=300, s-maxage=300" })));

  app.get("/api/site/timeline", siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    const filters = parseFilters(q);
    const limit = clampedInt(q.limit, 1, 40, 20);
    const data = await loadTimeline({ ...filters, cursor: q.cursor || null, limit });
    reply.header("X-Accel-Expires", `@${Math.floor(Date.now() / 1000) + 60}`);
    return sendJsonWithEtag(req, reply, data, { etagPrefix: "tl", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/pool", siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    const filters = parseFilters(q);
    const page = clampedInt(q.page, 1, 50, 1);
    const search = q.q?.trim() ? q.q.trim().slice(0, 200) : null;
    const tab = q.tab === "relevance" ? "relevance" : "time";
    return sendJsonWithEtag(req, reply, await loadPool({ ...filters, q: search, tab, page }), {
      etagPrefix: "pool", cacheControl: "public, max-age=60, s-maxage=60",
    });
  }));

  app.get("/api/site/items/availability", siteHandler(async (req, reply) => {
    const ids = (looseQuery(req).ids ?? "").split(",").filter(Boolean);
    reply.header("Cache-Control", "no-store");
    return reply.send(await itemAvailability(ids));
  }));

  app.get("/api/site/items/:id", siteHandler(async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ARTICLE_ID_PATTERN.test(id)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "item not found" });
    return sendItem(req, reply, await loadItemDetail(id, "zh"), "item");
  }));

  app.get("/api/site/items/:id/original", siteHandler(async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ARTICLE_ID_PATTERN.test(id)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "item not found" });
    return sendItem(req, reply, await loadItemDetail(id, "original"), "item-original");
  }));

  app.get("/api/site/stats", siteHandler(async (req, reply) => {
    return sendJsonWithEtag(req, reply, await loadSiteStats(), { etagPrefix: "stats", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get("/api/site/reports/:kind", siteHandler(async (req, reply) => {
    const kind = (req.params as { kind: string }).kind;
    if (!isReportKind(kind)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "unknown report kind" });
    const body: ReportIndexResponse = { kind, items: await listReports(kind) };
    return sendJsonWithEtag(req, reply, body, { etagPrefix: "reports", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/reports/:kind/latest-page", siteHandler(async (req, reply) => {
    const kind = (req.params as { kind: string }).kind;
    if (!isReportKind(kind)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "unknown report kind" });
    const index = await listReports(kind);
    const report = index[0] ? await loadReport(kind, index[0].key) : null;
    const body: ReportLatestPage = { index, report };
    return sendJsonWithEtag(req, reply, body, { etagPrefix: "report-latest", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get("/api/site/reports/:kind/:key", siteHandler(async (req, reply) => {
    const { kind, key } = req.params as { kind: string; key: string };
    if (!isReportKind(kind) || !isReportKey(kind, key)) {
      return sendProblem(req, reply, { status: 404, code: "not_found", detail: "report not found" });
    }
    const data = await loadReport(kind, key);
    if (!data) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "report not found", cacheControl: "public, max-age=60" });
    const ageMs = Date.now() - Date.parse(data.generatedAt ?? "");
    const cacheControl = Number.isFinite(ageMs) && ageMs >= 24 * 3600_000
      ? "public, max-age=300, s-maxage=3600, must-revalidate"
      : "public, max-age=120, s-maxage=300, must-revalidate";
    return sendJsonWithEtag(req, reply, data, { etagPrefix: "report", cacheControl });
  }));
}
