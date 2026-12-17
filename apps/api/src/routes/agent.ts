// /api/v1/agent: Markdown answers for AI agents; errors are the usual v1 Problem JSON.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { isReportKey } from "@aihot/contracts/reports";
import { PUBLIC_API_CATEGORY_KEYS, type PublicApiCategoryKey } from "@aihot/contracts/taxonomy";
import { AGENT_ITEM_LIMIT, agentGuide, dailyAnswer, latestAnswer, periodAnswer, searchAnswer, searchItems } from "@aihot/backend/publication/agent";
import { v1Items } from "@aihot/backend/publication/v1";
import { dailyWithNotes, v1Period } from "@aihot/backend/publication/reports";
import { serverModules } from "@aihot/backend/modules";
import { QueryError, sendProblem, sendTextWithEtag, strictQuery } from "../http/respond.ts";
import { enumParam, intParam, publicHandler, V1_OPERATIONS } from "./v1.ts";

export const AGENT_OPERATIONS = {
  guide: { path: "/api/v1/agent", queryKeys: [], cacheControl: "public, max-age=300, must-revalidate" },
  latest: { path: "/api/v1/agent/latest", queryKeys: ["window", "mode", "category", "limit"], cacheControl: V1_OPERATIONS.items.cacheControl },
  search: { path: "/api/v1/agent/search", queryKeys: ["q", "window", "category", "limit"], cacheControl: V1_OPERATIONS.items.cacheControl },
  latestDaily: { path: "/api/v1/agent/daily", queryKeys: [], cacheControl: V1_OPERATIONS.latestDaily.cacheControl },
  dailyByDate: { path: "/api/v1/agent/daily/{date}", queryKeys: [], cacheControl: V1_OPERATIONS.dailyByDate.cacheControl },
  latestWeekly: { path: "/api/v1/agent/weekly", queryKeys: [], cacheControl: V1_OPERATIONS.latestWeekly.cacheControl },
  weeklyByWeek: { path: "/api/v1/agent/weekly/{week}", queryKeys: [], cacheControl: V1_OPERATIONS.weeklyByWeek.cacheControl },
} as const;

function markdown(req: FastifyRequest, reply: FastifyReply, text: string, etagPrefix: string, cacheControl: string) {
  return sendTextWithEtag(req, reply, text, { etagPrefix, cacheControl, contentType: "text/markdown; charset=utf-8" });
}

function listParams(q: Record<string, string>) {
  return {
    window: enumParam(q.window, "window", ["24h", "7d"] as const, "24h"),
    category: q.category === undefined ? null : enumParam<PublicApiCategoryKey>(q.category, "category", PUBLIC_API_CATEGORY_KEYS, PUBLIC_API_CATEGORY_KEYS[0]),
    limit: intParam(q.limit, "limit", 1, AGENT_ITEM_LIMIT.max, AGENT_ITEM_LIMIT.default),
  };
}

export function registerAgent(app: FastifyInstance) {
  app.get("/api/v1/agent", publicHandler(async (req, reply) => {
    strictQuery(req, AGENT_OPERATIONS.guide.queryKeys);
    return markdown(req, reply, agentGuide(), "agent-guide", AGENT_OPERATIONS.guide.cacheControl);
  }));

  app.get("/api/v1/agent/latest", publicHandler(async (req, reply) => {
    const q = strictQuery(req, AGENT_OPERATIONS.latest.queryKeys);
    const p = { ...listParams(q), mode: enumParam(q.mode, "mode", ["selected", "all"] as const, "selected") };
    const res = await v1Items({ ...p, by: "timeline", q: null, cursor: null });
    return markdown(req, reply, latestAnswer(res, p), "agent-latest", AGENT_OPERATIONS.latest.cacheControl);
  }));

  app.get("/api/v1/agent/search", publicHandler(async (req, reply) => {
    const q = strictQuery(req, AGENT_OPERATIONS.search.queryKeys);
    const text = (q.q ?? "").trim();
    if ([...text].length < 2 || [...text].length > 200) throw new QueryError("q must contain 2 to 200 characters.");
    const p = { ...listParams(q), window: enumParam(q.window, "window", ["24h", "7d"] as const, "7d") };
    const found = await searchItems(text, p.window, p.category, p.limit);
    return markdown(req, reply, searchAnswer(found, { q: text, window: p.window, category: p.category }), "agent-search", AGENT_OPERATIONS.search.cacheControl);
  }));

  app.get("/api/v1/agent/daily", publicHandler(async (req, reply) => {
    strictQuery(req, AGENT_OPERATIONS.latestDaily.queryKeys);
    const res = await dailyWithNotes("latest");
    if (!res) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "还没有发布过日报。" });
    return markdown(req, reply, dailyAnswer(res.body.report, res.leadItemId), "agent-daily", AGENT_OPERATIONS.latestDaily.cacheControl);
  }));

  app.get("/api/v1/agent/daily/:date", publicHandler(async (req, reply) => {
    strictQuery(req, AGENT_OPERATIONS.dailyByDate.queryKeys);
    const date = (req.params as { date: string }).date;
    if (!isReportKey("daily", date)) throw new QueryError("date must be a real YYYY-MM-DD calendar date.");
    const res = await dailyWithNotes(date);
    if (!res) {
      return sendProblem(req, reply, { status: 404, code: "not_found", detail: `没有 ${date} 的日报；不要换一天冒充。`, cacheControl: "public, max-age=60" });
    }
    return markdown(req, reply, dailyAnswer(res.body.report, res.leadItemId), "agent-daily", AGENT_OPERATIONS.dailyByDate.cacheControl);
  }));

  app.get("/api/v1/agent/weekly", publicHandler(async (req, reply) => {
    strictQuery(req, AGENT_OPERATIONS.latestWeekly.queryKeys);
    const body = await v1Period("weekly", "latest");
    if (!body) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "还没有发布过周报。" });
    return markdown(req, reply, periodAnswer(body.report), "agent-weekly", AGENT_OPERATIONS.latestWeekly.cacheControl);
  }));

  app.get("/api/v1/agent/weekly/:week", publicHandler(async (req, reply) => {
    strictQuery(req, AGENT_OPERATIONS.weeklyByWeek.queryKeys);
    const week = (req.params as { week: string }).week;
    if (!isReportKey("weekly", week)) throw new QueryError("week must be a real ISO week such as 2026-W39.");
    const body = await v1Period("weekly", week);
    if (!body) {
      return sendProblem(req, reply, { status: 404, code: "not_found", detail: `没有 ${week} 的周报；不要换一期冒充。`, cacheControl: "public, max-age=60" });
    }
    return markdown(req, reply, periodAnswer(body.report), "agent-weekly", AGENT_OPERATIONS.weeklyByWeek.cacheControl);
  }));

  for (const ability of serverModules().flatMap((m) => m.agent?.abilities ?? [])) {
    app.get(`/api/v1/agent${ability.path}`, publicHandler(async (req, reply) => {
      strictQuery(req, []);
      return markdown(req, reply, await ability.answer(), ability.etagPrefix, ability.cacheControl);
    }));
  }
}
