import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { WorkOptions } from "pg-boss";
import { engineL0Routes, type L0SnapshotRoute, type PublicCacheScope } from "@aihot/contracts/http-cache";
import type { Db } from "./db.ts";
import type { QueueOptions } from "./jobs/queue.ts";
import { notifyPublicCache } from "./lib/cache-notify.ts";

export interface ModelConnection {
  service: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  extra?: Record<string, unknown>;
  jsonMode?: boolean;
  reasoningTokens?: number;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface Scheduled {
  name: string;
  cron: string;
  run: () => Promise<unknown>;
  missed?: "skip" | "once";
  when?: () => boolean;
  quietHeartbeatMs?: number;
  hasWork?: (result: unknown) => boolean;
  isAnomaly?: (result: unknown) => boolean;
}

export interface AgentAbility {
  path: string;
  title: string;
  ask: string;
  answer: () => Promise<string>;
  etagPrefix: string;
  cacheControl: string;
}

export interface LlmsLines {
  api?: string[];
  pace?: string[];
  pages?: string[];
  access?: string[];
  guideClients?: string[];
  ways?: string[];
  inactiveZhPaths?: string[];
}

export interface ModuleQueue<T = never> {
  name: string;
  options: QueueOptions;
  worker: WorkOptions;
  run: (data: T[]) => Promise<unknown>;
}

export function defineQueue<T>(queue: ModuleQueue<T>): ModuleQueue<T> {
  return queue;
}

export interface SitemapEntry {
  loc: string;
  revision?: string;
  lastmod?: Date | null;
  changefreq?: string;
  priority?: number;
}

export interface ServerErrorEvent {
  source: "api" | "media" | "worker";
  phase: "request" | "job";
  msg: string;
  error: unknown;
  reqId?: string;
  method?: string;
  path?: string;
  route?: string;
  status?: number;
  ms?: number;
  job?: string;
  ua?: string;
}

export interface EngineHooks {
  articleChanged: (change: {
    id: string;
    kind: "detail" | "body" | "content";
    reduced?: boolean;
    reason: string;
    extraMediaUrls?: string[];
  }, tx: Db) => Promise<void>;
  sourceRepublished: (change: { sourceId: string }) => Promise<void>;
  mediaRevoked: (change: { urls: string[] }, tx: Db) => Promise<void>;
  reportsChanged: (change: { reason: string }, tx: Db) => Promise<void>;
  requestAnswered: (req: FastifyRequest, reply: FastifyReply, path: string) => void;
  exitServed: (exit: string, req: FastifyRequest) => void;
  serverError: (event: ServerErrorEvent) => void;
}

export interface JsonNotice {
  notice: object;
  private?: boolean;
}

export interface SourceBodyCheck {
  title: string;
  excerpt: string | null;
  bodyText: string | null;
  url: string;
}

export interface SourceUse {
  label: string;
  minutes?: number;
  unfilteredX?: boolean;
  needsBody?: (post: SourceBodyCheck) => boolean;
  configKeys?: Record<string, (value: unknown) => boolean>;
}

export interface ServerModule {
  name: string;
  http?: (app: FastifyInstance) => void;
  start?: () => Promise<void>;
  stop?: () => Promise<void>;
  agent?: {
    abilities?: AgentAbility[];
    pages?: Array<{ ask: string; where: string }>;
    requests?: string[];
  };
  llms?: () => Promise<LlmsLines> | LlmsLines;
  sitemap?: {
    entries?: (withRevisions: boolean) => Promise<SitemapEntry[]>;
  };
  modelConnection?: () => Promise<ModelConnection | null>;
  schedules?: Scheduled[];
  retention?: (now: Date) => Promise<Record<string, unknown>>;
  queues?: ModuleQueue[];
  jsonNotice?: (req: FastifyRequest) => JsonNotice | null;
  l0Routes?: readonly L0SnapshotRoute[];
  sourceUses?: Record<string, SourceUse>;
  sourceKinds?: Record<string, {
    resumed?: (sourceId: string, tx: Db) => Promise<void>;
    fetchNow?: (source: { id: string; config: Record<string, unknown> }) => Promise<Record<string, unknown>>;
  }>;
  on?: Partial<EngineHooks>;
}

export function defineServerModule(module: ServerModule): ServerModule {
  return module;
}

let installed: readonly ServerModule[] = [];

function assertUniqueKeys(kind: string, entries: Iterable<readonly [string, string]>) {
  const owners = new Map<string, string>();
  for (const [key, mod] of entries) {
    const previous = owners.get(key);
    if (previous !== undefined) throw new Error(`Duplicate module ${kind} "${key}" in "${previous}" and "${mod}"`);
    owners.set(key, mod);
  }
}

export function installModules(modules: readonly ServerModule[]): void {
  assertUniqueKeys("name", modules.map((m) => [m.name, m.name] as const));
  assertUniqueKeys("agent path", modules.flatMap((m) => (m.agent?.abilities ?? []).map((a) => [a.path, m.name] as const)));
  assertUniqueKeys("schedule", modules.flatMap((m) => (m.schedules ?? []).map((s) => [s.name, m.name] as const)));
  assertUniqueKeys("queue", modules.flatMap((m) => (m.queues ?? []).map((q) => [q.name, m.name] as const)));
  installed = modules;
}

export function serverModules(): readonly ServerModule[] {
  return installed;
}

export function allL0Routes(): L0SnapshotRoute[] {
  const routes = [...engineL0Routes()];
  const seen = new Set(routes.map((r) => r.path));
  for (const m of installed) {
    for (const route of m.l0Routes ?? []) {
      if (seen.has(route.path)) continue;
      seen.add(route.path);
      routes.push(route);
    }
  }
  return routes;
}

export function requestJsonNotice(req: FastifyRequest): JsonNotice | null {
  for (const m of installed) {
    const notice = m.jsonNotice?.(req);
    if (notice) return notice;
  }
  return null;
}

export function notifyServerError(event: ServerErrorEvent): void {
  for (const m of installed) {
    try {
      m.on?.serverError?.(event);
    } catch {
      // Error hooks must never break error handling.
    }
  }
}

export async function startModules(): Promise<void> {
  for (const m of installed) {
    if (!m.start) continue;
    try {
      await m.start();
    } catch (error) {
      notifyServerError({ source: "worker", phase: "job", msg: `module ${m.name} start failed`, error, job: `${m.name}.start` });
    }
  }
}

export async function stopModules(): Promise<void> {
  for (const m of installed) {
    await m.stop?.().catch(() => {});
  }
}

type AsyncHook = Exclude<keyof EngineHooks, "requestAnswered" | "exitServed" | "serverError">;

export async function emit<K extends AsyncHook>(hook: K, ...args: Parameters<EngineHooks[K]>): Promise<void> {
  if (hook === "articleChanged") {
    const [change, tx] = args as Parameters<EngineHooks["articleChanged"]>;
    const scope: PublicCacheScope = change.reduced
      ? "all"
      : change.kind === "content"
        ? `content-wide:${change.id}`
        : `article:${change.id}`;
    await notifyPublicCache(scope, tx);
  } else if (hook === "sourceRepublished") {
    await notifyPublicCache("all");
  } else if (hook === "reportsChanged") {
    const [, tx] = args as Parameters<EngineHooks["reportsChanged"]>;
    await notifyPublicCache("reports", tx);
  }
  for (const m of installed) {
    const handler = m.on?.[hook] as ((...a: Parameters<EngineHooks[K]>) => Promise<void>) | undefined;
    if (handler) await handler(...args);
  }
}
