import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";
import { etagMatches, PUBLIC_API_CORS } from "@aihot/contracts/http-policy";
import type {
  RadarAdminOverview, RadarAdminSources, RadarModelView, RadarPublicSettings,
} from "@aihot/contracts/radar";
import { sql } from "@aihot/backend/db";
import { collectionEnabled } from "@aihot/backend/config";
import { createSource, fetchNow, updateSource } from "@aihot/backend/admin/sources";
import { queueProcessing } from "@aihot/backend/jobs/content";
import { enqueueOn } from "@aihot/backend/jobs/queue";
import { saveNetworkSettings } from "@aihot/backend/lib/network-settings";
import { crossrefJournalConfig } from "@aihot/backend/sources/crossref-journal";
import {
  adminConfig, modelView, publicSettings, saveDirections, saveDisplay, saveModel, saveSelection, testModel,
} from "@aihot/backend/radar/settings";
import { directionsRss, loadRadarDirections } from "@aihot/backend/radar/directions";
import { RADAR_ACTIONS } from "./actions.ts";
import {
  adminAuthConfigured, clearSession, hasAdminSession, issueSession, requireAdmin, requireWriteHeader, verifyPassword,
} from "./auth.ts";

const loginAttempts = new Map<string, { count: number; since: number }>();

function fail(reply: FastifyReply, status: number, error: string, detail: string) {
  return reply.code(status).header("Cache-Control", "no-store").send({ error, detail: detail.slice(0, 400) });
}

function handleError(req: FastifyRequest, reply: FastifyReply, error: unknown) {
  if (error instanceof ZodError) {
    const detail = error.issues.map((issue) => `${issue.path.join(".") || "参数"}: ${issue.message}`).join("；");
    return fail(reply, 400, "invalid_request", detail);
  }
  const status = typeof (error as { statusCode?: unknown })?.statusCode === "number"
    ? (error as { statusCode: number }).statusCode
    : 500;
  if (status >= 400 && status < 500) return fail(reply, status, "invalid_request", String((error as Error).message ?? error));
  req.log.error({ err: error, path: (req.url ?? "").split("?")[0] }, "radar admin error");
  return fail(reply, 500, "internal_error", "操作失败，请稍后重试");
}

function rateLimitLogin(ip: string): boolean {
  const now = Date.now();
  if (loginAttempts.size >= 5000) {
    for (const [key, value] of loginAttempts) {
      if (now - value.since > 15 * 60_000) loginAttempts.delete(key);
    }
    if (loginAttempts.size >= 5000) loginAttempts.delete(loginAttempts.keys().next().value!);
  }
  const current = loginAttempts.get(ip);
  if (!current || now - current.since > 15 * 60_000) {
    loginAttempts.set(ip, { count: 1, since: now });
    return true;
  }
  if (current.count >= 8) return false;
  current.count += 1;
  return true;
}

function clearLoginLimit(ip: string): void {
  loginAttempts.delete(ip);
}

function iso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value) return value;
  return null;
}

function slugFor(prefix: string, value: string): string {
  const hash = createHash("sha256").update(value).digest("hex").slice(0, 10);
  const ascii = value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return `${prefix}-${ascii ? `${ascii}-` : ""}${hash}`.slice(0, 80);
}

function sendCachedText(
  req: FastifyRequest,
  reply: FastifyReply,
  text: string,
  opts: { type: string; etagPrefix: string; cacheControl: string; cors?: boolean; etagSource?: unknown },
) {
  if (opts.cors) for (const [key, value] of Object.entries(PUBLIC_API_CORS)) reply.header(key, value);
  const source = opts.etagSource === undefined ? text : JSON.stringify(opts.etagSource);
  const etag = `W/"${opts.etagPrefix}-${createHash("sha256").update(source).digest("hex").slice(0, 16)}"`;
  reply.header("ETag", etag).header("Cache-Control", opts.cacheControl).header("Vary", "Accept-Encoding");
  if (etagMatches(req.headers["if-none-match"], etag)) return reply.code(304).send();
  return reply.header("Content-Type", opts.type).send(text);
}

function normalizeIssn(input: string): string | null {
  const cleaned = input.trim().toUpperCase().replace(/\s+/g, "");
  const compact = cleaned.replace(/-/g, "");
  if (!/^\d{7}[\dX]$/.test(compact)) return null;
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

function validateHttpUrl(raw: unknown): string {
  let url: URL;
  try {
    url = new URL(String(raw ?? ""));
  } catch {
    throw Object.assign(new Error("请输入有效的 http(s) 地址"), { statusCode: 400 });
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw Object.assign(new Error("地址必须是 http(s) 链接，且不能包含用户名或密码"), { statusCode: 400 });
  }
  return url.toString();
}

export function registerRadarRoutes(app: FastifyInstance): void {
  app.get("/api/radar/public/directions", async (req, reply) => {
    const data = await loadRadarDirections();
    const { generatedAt: _generatedAt, ...stable } = data;
    return sendCachedText(req, reply, JSON.stringify(data), {
      type: "application/json; charset=utf-8",
      etagPrefix: "radar-directions",
      cacheControl: "public, max-age=60, s-maxage=60, must-revalidate",
      cors: true,
      etagSource: stable,
    });
  });

  app.get("/feed/directions.xml", async (req, reply) => {
    const xml = directionsRss(await loadRadarDirections());
    return sendCachedText(req, reply, xml, {
      type: "application/rss+xml; charset=utf-8",
      etagPrefix: "radar-directions-rss",
      cacheControl: "public, max-age=300, s-maxage=300, must-revalidate",
    });
  });

  app.get("/api/radar/public/display", async (_req, reply) => {
    const data: RadarPublicSettings = await publicSettings();
    return reply.header("Cache-Control", "public, max-age=60, s-maxage=60").send(data);
  });

  app.get("/api/radar/admin/session", async (req, reply) => {
    return reply.header("Cache-Control", "no-store").send({
      authenticated: hasAdminSession(req),
      adminConfigured: adminAuthConfigured(),
    });
  });

  app.post("/api/radar/admin/login", async (req, reply) => {
    if (!requireWriteHeader(req, reply)) return reply;
    if (!adminAuthConfigured()) return fail(reply, 503, "not_configured", "尚未设置 ADMIN_PASSWORD 或 SESSION_SECRET");
    if (!rateLimitLogin(req.ip)) return fail(reply, 429, "rate_limited", "尝试次数过多，请 15 分钟后再试");
    const body = (req.body ?? {}) as { password?: unknown };
    if (typeof body.password !== "string" || !verifyPassword(body.password)) {
      return fail(reply, 401, "unauthorized", "管理员密码不正确");
    }
    clearLoginLimit(req.ip);
    issueSession(reply);
    return reply.header("Cache-Control", "no-store").send({ ok: true });
  });

  app.post("/api/radar/admin/logout", async (req, reply) => {
    if (!requireWriteHeader(req, reply)) return reply;
    clearSession(reply);
    return reply.header("Cache-Control", "no-store").send({ ok: true });
  });

  const admin = (handler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      reply.header("Cache-Control", "no-store");
      if (!requireWriteHeader(req, reply)) return reply;
      if (!requireAdmin(req, reply)) return reply;
      try {
        return await handler(req, reply);
      } catch (error) {
        return handleError(req, reply, error);
      }
    };

  app.get("/api/radar/admin/config", admin(async (_req, reply) => reply.send(await adminConfig())));

  app.put("/api/radar/admin/directions", admin(async (req, reply) => {
    const body = req.body as { directions?: unknown } | unknown[];
    const input = Array.isArray(body) ? body : body?.directions;
    return reply.send({ directions: await saveDirections(input, "admin") });
  }));

  app.put("/api/radar/admin/selection", admin(async (req, reply) => {
    return reply.send({ selection: await saveSelection(req.body, "admin") });
  }));

  app.put("/api/radar/admin/display", admin(async (req, reply) => {
    return reply.send({ display: await saveDisplay(req.body, "admin") });
  }));

  app.put("/api/radar/admin/network", admin(async (req, reply) => {
    return reply.send({ network: await saveNetworkSettings(req.body, "admin") });
  }));

  app.put("/api/radar/admin/model", admin(async (req, reply) => {
    const model = await saveModel(req.body, "admin");
    await sql`UPDATE articles SET processing_retry_at = NULL, processing_error = NULL
      WHERE processing_state = 'new' AND processing_error IS NOT NULL
        AND (processing_error ILIKE '%not configured%' OR processing_error LIKE '%模型%')`;
    return reply.send({ model });
  }));

  app.post("/api/radar/admin/model/test", admin(async (_req, reply) => {
    const result = await testModel();
    return reply.send(result);
  }));

  app.get("/api/radar/admin/overview", admin(async (_req, reply) => {
    const [countsRow, recentRows, runRows, model] = await Promise.all([
      sql<{
        sources: number; sources_enabled: number; sources_failing: number; articles_total: number; articles_24h: number;
        articles_pending: number; articles_blocked: number; processing_errors: number;
        selected: number; selected_24h: number; dailies: number; weeklies: number;
      }[]>`
        SELECT
          (SELECT count(*)::int FROM sources) AS sources,
          (SELECT count(*)::int FROM sources WHERE enabled) AS sources_enabled,
          (SELECT count(*)::int FROM sources WHERE health = 'failing') AS sources_failing,
          (SELECT count(*)::int FROM articles) AS articles_total,
          (SELECT count(*)::int FROM articles WHERE discovered_at > now() - interval '1 day') AS articles_24h,
          (SELECT count(*)::int FROM articles WHERE processing_state IN ('new', 'processing')) AS articles_pending,
          (SELECT count(*)::int FROM articles WHERE processing_state = 'blocked') AS articles_blocked,
          (SELECT count(*)::int FROM articles WHERE processing_error IS NOT NULL) AS processing_errors,
          (SELECT count(*)::int FROM publications WHERE selected AND visibility = 'public') AS selected,
          (SELECT count(*)::int FROM publications WHERE selected AND visibility = 'public' AND coalesce(visible_after, timeline_at) > now() - interval '1 day') AS selected_24h,
          (SELECT count(*)::int FROM reports WHERE kind = 'daily') AS dailies,
          (SELECT count(*)::int FROM reports WHERE kind = 'weekly') AS weeklies`,
      sql<{
        id: string; title: string; journal: string | null; score: number | null; selected: boolean; published_at: Date | null; category: string | null;
      }[]>`
        SELECT p.article_id AS id, p.title, a.paper_meta->>'journal' AS journal, p.score, p.selected, p.published_at, p.category
        FROM publications p JOIN articles a ON a.id = p.article_id
        WHERE p.visibility = 'public' AND p.eligible
        ORDER BY coalesce(p.published_at, p.discovered_at) DESC LIMIT 12`,
      sql<{ job: string; status: string; started_at: Date; finished_at: Date | null; error: string | null }[]>`
        SELECT job, status, started_at, finished_at, error FROM job_runs
        WHERE job IN ('sources.schedule', 'content.sweep', 'reports.compose', 'radar.actions')
           OR status = 'failed'
        ORDER BY id DESC LIMIT 12`,
      modelView(),
    ]);
    const c = countsRow[0]!;
    const overview: RadarAdminOverview = {
      counts: {
        sources: c.sources,
        sourcesEnabled: c.sources_enabled,
        sourcesFailing: c.sources_failing,
        articlesTotal: c.articles_total,
        articles24h: c.articles_24h,
        articlesPending: c.articles_pending,
        articlesBlocked: c.articles_blocked,
        processingErrors: c.processing_errors,
        selected: c.selected,
        selected24h: c.selected_24h,
        dailies: c.dailies,
        weeklies: c.weeklies,
      },
      recent: recentRows.map((row) => ({
        ...row,
        score: row.score === null ? null : Number(row.score),
        publishedAt: iso(row.published_at),
      })),
      runs: runRows.map((row) => ({ ...row, started_at: iso(row.started_at) ?? "", finished_at: iso(row.finished_at) })),
      model,
    };
    return reply.send(overview);
  }));

  app.get("/api/radar/admin/sources", admin(async (_req, reply) => {
    const [rows, totalsRows] = await Promise.all([
      sql<{
        id: string; name: string; kind: string; enabled: boolean; health: string; interval_minutes: number;
        last_ok_at: Date | null; last_fetch_at: Date | null; last_error: string | null; updated_at: Date; tags: string[];
        items_7d: number; selected_30d: number; journal: string | null; stage: string | null; source_type: string | null;
        author_selector: string | null; summary_selector: string | null;
      }[]>`
        SELECT s.id, s.name, s.kind, s.enabled, s.health, s.interval_minutes, s.last_ok_at, s.last_fetch_at,
               s.last_error, s.updated_at, s.tags,
               (SELECT count(*)::int FROM articles a WHERE a.source_id = s.id AND a.discovered_at > now() - interval '7 days') AS items_7d,
               (SELECT count(*)::int FROM publications p WHERE p.source_id = s.id AND p.selected AND p.discovered_at > now() - interval '30 days') AS selected_30d,
               coalesce(s.config->'academicMeta'->>'journal', CASE WHEN s.kind = 'json_list' THEN s.name END) AS journal,
               s.config->'academicMeta'->>'stage' AS stage,
               coalesce(s.config->'academicMeta'->>'sourceType', CASE WHEN s.kind = 'json_list' THEN 'journal' END) AS source_type,
               CASE WHEN s.kind = 'web_list'
                 THEN coalesce(s.config->>'authorSelector', s.config->'detail'->>'authorSelector')
                 ELSE s.config->'detail'->>'authorSelector'
               END AS author_selector,
               s.config->'detail'->>'summarySelector' AS summary_selector
        FROM sources s ORDER BY s.enabled DESC, s.name`,
      sql<{ total: number; enabled: number; failing: number; degraded: number }[]>`
        SELECT count(*)::int AS total, count(*) FILTER (WHERE enabled)::int AS enabled,
               count(*) FILTER (WHERE health = 'failing')::int AS failing,
               count(*) FILTER (WHERE health = 'degraded')::int AS degraded
        FROM sources`,
    ]);
    const totals = totalsRows[0]!;
    const data: RadarAdminSources = {
      rows: rows.map((row) => ({
        id: row.id, name: row.name, kind: row.kind, enabled: row.enabled, health: row.health,
        interval_minutes: row.interval_minutes, last_ok_at: iso(row.last_ok_at), last_fetch_at: iso(row.last_fetch_at),
        last_error: row.last_error, items_7d: row.items_7d, selected_30d: row.selected_30d,
        journal: row.journal, stage: row.stage, sourceType: row.source_type as RadarAdminSources["rows"][number]["sourceType"],
        tags: row.tags ?? [],
        authorSelector: row.author_selector, summarySelector: row.summary_selector,
        updated_at: iso(row.updated_at) ?? "",
      })),
      totals,
    };
    return reply.send(data);
  }));

  app.post("/api/radar/admin/sources", admin(async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = String(body.name ?? "").trim();
    if (!name) return fail(reply, 400, "invalid_request", "请填写信源名称");
    const interval = Math.min(1440, Math.max(30, Number(body.intervalMinutes) || 1440));
    let input: Record<string, unknown>;
    if (body.type === "journal") {
      const issn = normalizeIssn(String(body.issn ?? ""));
      if (!issn) return fail(reply, 400, "invalid_request", "ISSN 格式应为 1234-5678（最后一位可以是 X）");
      input = {
        id: `journal-${issn.toLowerCase()}`, name, kind: "json_list", config: crossrefJournalConfig(issn, name),
        tier: "T1", selection_class: null, participation_mode: "editorial", owner_entity_id: null,
        interval_minutes: interval, tags: ["国际期刊", "Crossref"], uses: [], site_fulltext: false, syndicate_fulltext: false,
      };
    } else if (body.type === "rss") {
      const url = validateHttpUrl(body.url);
      const journal = String(body.journal ?? "").trim();
      const sourceType = ["journal", "industry", "policy", "preprint", "conference", "other"].includes(String(body.sourceType))
        ? String(body.sourceType)
        : (journal ? "journal" : "industry");
      const stage = String(body.stage ?? "").trim() || (sourceType === "journal" ? "正式发表" : sourceType === "industry" ? "行业动态" : sourceType === "policy" ? "政策与报告" : "");
      const config: Record<string, unknown> = {
        feedUrl: url,
        _aihot: { initialBackfillMonths: 1 },
      };
      if (sourceType !== "other") {
        config.academicMeta = { sourceType, journal: journal || name, stage };
      }
      const authorSelector = String(body.authorSelector ?? "").trim();
      const summarySelector = String(body.summarySelector ?? "").trim();
      if (authorSelector || summarySelector) {
        config.detail = {
          ...(authorSelector ? { authorSelector: authorSelector.slice(0, 200) } : {}),
          ...(summarySelector ? { summarySelector: summarySelector.slice(0, 200) } : {}),
          maxFetches: 8,
        };
      }
      input = {
        id: slugFor("rss", url), name, kind: "rss", config,
        tier: sourceType === "journal" ? "T1" : "T2", selection_class: null, participation_mode: "editorial",
        owner_entity_id: null, interval_minutes: interval,
        tags: [sourceType === "journal" ? "期刊" : sourceType === "industry" ? "行业" : "其他", "RSS"],
        uses: [], site_fulltext: false, syndicate_fulltext: false,
      };
    } else {
      return fail(reply, 400, "invalid_request", "只支持添加期刊（Crossref）或 RSS 信源");
    }
    const created = await createSource(input, "admin");
    if (!created.created) {
      return fail(reply, 409, "conflict", `已存在相同地址的信源：${created.duplicate.name}（${created.duplicate.id}）`);
    }
    return reply.code(201).send({ source: created.source });
  }));

  app.patch("/api/radar/admin/sources/:id", admin(async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const [current] = await sql<{ updated_at: Date; name: string; kind: string; config: Record<string, unknown> }[]>`
      SELECT updated_at, name, kind, config FROM sources WHERE id = ${id}`;
    if (!current) return fail(reply, 404, "not_found", "信源不存在");
    const patch: Record<string, unknown> = {};
    if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
    if (body.interval_minutes !== undefined) {
      const value = Number(body.interval_minutes);
      if (!Number.isInteger(value) || value < 30 || value > 1440) return fail(reply, 400, "invalid_request", "抓取间隔应为 30–1440 分钟");
      patch.interval_minutes = value;
    }
    if (typeof body.name === "string" && body.name.trim()) patch.name = body.name.trim().slice(0, 200);
    const metaPatch: Record<string, unknown> = {};
    if (typeof body.journal === "string") metaPatch.journal = body.journal.trim().slice(0, 200);
    if (typeof body.stage === "string") metaPatch.stage = body.stage.trim().slice(0, 80);
    if (typeof body.sourceType === "string" && ["journal", "conference", "preprint", "industry", "policy", "other"].includes(body.sourceType)) {
      metaPatch.sourceType = body.sourceType;
    }
    const nextConfig = { ...current.config };
    let configChanged = false;
    if (Object.keys(metaPatch).length) {
      const previous = current.config.academicMeta && typeof current.config.academicMeta === "object" && !Array.isArray(current.config.academicMeta)
        ? current.config.academicMeta as Record<string, unknown>
        : {};
      const nextMeta: Record<string, unknown> = { sourceType: "journal", journal: patch.name ?? current.name, stage: "正式发表", ...previous, ...metaPatch };
      for (const key of Object.keys(nextMeta)) if (nextMeta[key] === "") delete nextMeta[key];
      nextConfig.academicMeta = nextMeta;
      configChanged = true;
    }
    const selectorSupported = current.kind === "rss" || current.kind === "web_list";
    if (!selectorSupported && (body.authorSelector !== undefined || body.summarySelector !== undefined)) {
      return fail(reply, 400, "invalid_request", "只有 RSS 或网页列表信源支持修改作者/摘要选择器");
    }
    if (selectorSupported && (body.authorSelector !== undefined || body.summarySelector !== undefined)) {
      const previous = current.config.detail && typeof current.config.detail === "object" && !Array.isArray(current.config.detail)
        ? current.config.detail as Record<string, unknown>
        : {};
      const nextDetail = { ...previous };
      if (body.authorSelector !== undefined) {
        const selector = String(body.authorSelector ?? "").trim().slice(0, 200);
        if (current.kind === "web_list") {
          // The listing parser reads the top-level selector; the same selector also lets a missing
          // listing author fall back to the article page.
          if (selector) nextConfig.authorSelector = selector;
          else delete nextConfig.authorSelector;
        }
        if (selector) nextDetail.authorSelector = selector;
        else delete nextDetail.authorSelector;
      }
      if (body.summarySelector !== undefined) {
        const selector = String(body.summarySelector ?? "").trim().slice(0, 200);
        if (selector) nextDetail.summarySelector = selector;
        else delete nextDetail.summarySelector;
      }
      if (Object.keys(nextDetail).length) {
        if (!(Number(nextDetail.maxFetches) > 0)) nextDetail.maxFetches = 8;
        nextConfig.detail = nextDetail;
      } else {
        delete nextConfig.detail;
      }
      configChanged = true;
    }
    if (configChanged) patch.config = nextConfig;
    if (!Object.keys(patch).length) return fail(reply, 400, "invalid_request", "没有可修改的字段");
    const updated = await updateSource(id, { patch, version: current.updated_at.toISOString(), reason: "后台调整" }, "admin");
    return reply.send({ source: updated });
  }));

  app.post("/api/radar/admin/sources/:id/fetch", admin(async (req, reply) => {
    if (!collectionEnabled()) return fail(reply, 400, "disabled", "当前 COLLECT_ENABLED 未开启，无法抓取");
    const result = await fetchNow((req.params as { id: string }).id, "admin");
    if (!result) return fail(reply, 404, "not_found", "信源不存在");
    return reply.send(result);
  }));

  app.post("/api/radar/admin/actions/reevaluate", admin(async (req, reply) => {
    const body = (req.body ?? {}) as { days?: unknown; limit?: unknown };
    const days = Math.min(90, Math.max(1, Number(body.days) || 7));
    const limit = Math.min(100, Math.max(1, Number(body.limit) || 30));
    const rows = await sql<{ id: string }[]>`
      SELECT a.id FROM articles a JOIN sources s ON s.id = a.source_id
      WHERE s.participation_mode = 'editorial'
        AND coalesce(a.published_at, a.discovered_at) >= now() - make_interval(days => ${days})
      ORDER BY coalesce(a.published_at, a.discovered_at) DESC LIMIT ${limit}`;
    const tag = `radar-reeval-${Date.now()}`;
    let queued = 0;
    for (const row of rows) if (await queueProcessing(row.id, { step: "analyze", attemptTag: tag })) queued += 1;
    return reply.send({ queued, days, limit });
  }));

  app.post("/api/radar/admin/actions/compose", admin(async (req, reply) => {
    const body = (req.body ?? {}) as { target?: unknown };
    const target = body.target === "daily" || body.target === "weekly" ? body.target : "due";
    const jobId = await enqueueOn(RADAR_ACTIONS, { target });
    return reply.send({ jobId, target });
  }));

  app.get("/api/radar/admin/model", admin(async (_req, reply) => {
    const model: RadarModelView = await modelView();
    return reply.send({ model });
  }));
}
