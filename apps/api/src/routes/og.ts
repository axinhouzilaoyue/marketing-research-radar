// Share images (1200×630 PNG) for pages, items, posters and reports. Only public content gets a card;
// anything else is a real 404.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { isReportKey, isReportKind, REPORT_NAMES, reportDateLabel } from "@aihot/contracts/reports";
import { itemOgCard, itemPoster, loadItemShare } from "@aihot/backend/publication/og";
import { loadReport } from "@aihot/backend/publication/reports";
import { findOgFile, ogCacheRelPath, ogEtag, renderOg, type OgCard } from "@aihot/backend/media/og";
import { posterEtag, renderPoster } from "@aihot/backend/media/poster";
import { CARDS, REPORTS, withSubject } from "@aihot/site";
import { etagMatches } from "../http/respond.ts";
import { canAccelRedirect } from "./media.ts";

const PAGES: Record<string, OgCard> = { ...CARDS };
const CONTENT_IMAGE_CACHE = "public, max-age=300, s-maxage=3600, must-revalidate";
const HISTORICAL_IMAGE_CACHE = "public, max-age=300, s-maxage=604800, must-revalidate";
const HISTORICAL_AGE_MS = 24 * 3600_000;

function contentImageCache(timestamp: string | null | undefined): string {
  const ageMs = Date.now() - Date.parse(timestamp ?? "");
  return Number.isFinite(ageMs) && ageMs >= HISTORICAL_AGE_MS ? HISTORICAL_IMAGE_CACHE : CONTENT_IMAGE_CACHE;
}

const images = new Map<string, Buffer>();
const rendering = new Map<string, Promise<Buffer>>();
const renderingFile = new Map<string, Promise<string>>();
const waiting: Array<() => void> = [];
let bytes = 0;
let active = 0;

async function withRenderSlot<T>(run: () => Promise<T>): Promise<T> {
  if (active < 3) active++;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

async function renderImage(tag: string, render: () => Promise<{ png: Buffer }>) {
  return withRenderSlot(async () => {
    const { png } = await render();
    const previous = images.get(tag);
    if (previous) {
      bytes -= previous.length;
      images.delete(tag);
    }
    images.set(tag, png);
    bytes += png.length;
    while (images.size > 400 || bytes > 32 * 1024 * 1024) {
      const [oldest, body] = images.entries().next().value!;
      images.delete(oldest);
      bytes -= body.length;
    }
    return png;
  });
}

function pngFor(tag: string, render: () => Promise<{ png: Buffer }>) {
  const hit = images.get(tag);
  if (hit) {
    images.delete(tag);
    images.set(tag, hit);
    return hit;
  }
  let pending = rendering.get(tag);
  if (!pending) {
    pending = renderImage(tag, render).finally(() => rendering.delete(tag));
    rendering.set(tag, pending);
  }
  return pending;
}

async function accelPathFor(fileName: string, render: () => Promise<{ png: Buffer }>): Promise<string> {
  const cached = await findOgFile(fileName);
  if (cached) return cached.relPath;
  let pending = renderingFile.get(fileName);
  if (!pending) {
    pending = withRenderSlot(async () => {
      const hit = await findOgFile(fileName);
      if (hit) return hit.relPath;
      await render();
      return (await findOgFile(fileName))?.relPath ?? ogCacheRelPath(fileName);
    }).finally(() => renderingFile.delete(fileName));
    renderingFile.set(fileName, pending);
  }
  return pending;
}

async function sendPng(
  req: FastifyRequest,
  reply: FastifyReply,
  opts: { tag: string; fileName: string; cacheControl: string; render: () => Promise<{ png: Buffer }> },
) {
  reply.header("ETag", opts.tag).header("Cache-Control", opts.cacheControl);
  if (etagMatches(req.headers["if-none-match"], opts.tag)) return reply.code(304).send();
  if (canAccelRedirect(req)) {
    const relPath = await accelPathFor(opts.fileName, opts.render);
    return reply.type("image/png").header("X-Accel-Redirect", `/_internal_ogcache/${relPath}`).send();
  }
  return reply.type("image/png").send(await pngFor(opts.tag, opts.render));
}

async function send(req: FastifyRequest, reply: FastifyReply, card: OgCard, maxAge: number, cacheControl = `public, max-age=${maxAge}, s-maxage=${maxAge * 7}, stale-while-revalidate=86400`) {
  const hash = ogEtag(card);
  return sendPng(req, reply, {
    tag: `"og-${hash}"`,
    fileName: hash,
    cacheControl,
    render: () => renderOg(card),
  });
}

function notFound(reply: FastifyReply) {
  return reply.code(404).header("Cache-Control", "public, max-age=300").type("text/plain; charset=utf-8").send("Not found");
}

export function registerOg(app: FastifyInstance) {
  app.get("/og/site.png", (req, reply) => send(req, reply, PAGES.site!, 86400));

  app.get("/og/pages/:file", async (req, reply) => {
    const raw = (req.params as { file: string }).file;
    const name = raw.replace(/\.png$/, "");
    const card = Object.hasOwn(PAGES, name) ? PAGES[name] : undefined;
    if (!card || !raw.endsWith(".png")) return notFound(reply);
    return send(req, reply, card, 86400);
  });

  app.get("/og/items/:file", async (req, reply) => {
    const file = (req.params as { file: string }).file;
    if (!file.endsWith(".png")) return notFound(reply);
    const item = await loadItemShare(file.slice(0, -4));
    if (!item) return notFound(reply);
    return send(req, reply, itemOgCard(item), 3600, contentImageCache(item.timelineAt));
  });

  app.get("/og/posters/:file", async (req, reply) => {
    const file = (req.params as { file: string }).file;
    if (!file.endsWith(".png")) return notFound(reply);
    const item = await loadItemShare(file.slice(0, -4));
    if (!item) return notFound(reply);
    const poster = itemPoster(item);
    const hash = posterEtag(poster);
    return sendPng(req, reply, {
      tag: `"poster-${hash}"`,
      fileName: `poster-${hash}`,
      cacheControl: contentImageCache(item.timelineAt),
      render: () => renderPoster(poster),
    });
  });

  app.get("/og/reports/:kind/:file", async (req, reply) => {
    const { kind, file } = req.params as { kind: string; file: string };
    const key = file.endsWith(".png") ? file.slice(0, -4) : "";
    if (!isReportKind(kind) || !key || !isReportKey(kind, key)) return notFound(reply);
    const r = await loadReport(kind, key);
    if (!r) return notFound(reply);
    const count = r.sections.reduce((n, s) => n + s.items.length, 0);
    return send(req, reply, {
      kicker: `${withSubject(REPORT_NAMES[r.kind])} · ${reportDateLabel(r.kind, r.key)}`,
      title: r.lead?.title ?? r.title,
      subtitle: r.lead?.leadParagraph ?? r.overview,
      meta: count > 0 ? `${count} ${REPORTS.shareUnit} · 约 ${r.readingMinutes} 分钟读完` : null,
    }, 3600, contentImageCache(r.generatedAt));
  });
}
