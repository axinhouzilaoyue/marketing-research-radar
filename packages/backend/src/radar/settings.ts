import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import type {
  RadarAdminConfig, RadarDirection, RadarDisplaySettings, RadarModelView, RadarPublicSettings, RadarSelectionSettings, RadarSiteInfo,
} from "@aihot/contracts/radar";
import type { PaperMeta } from "@aihot/contracts/site";
import { EDITION_TIMES, SITE } from "@aihot/site";
import { collectionEnabled, config, credential, modelCallsEnabled } from "../config.ts";
import { sql } from "../db.ts";
import { audit } from "../audit.ts";
import { getNetworkSettings } from "../lib/network-settings.ts";
import {
  broadcastLocalCacheScope, dispatchLocalCacheInvalidation, matchesCacheScope, notifyPublicCache, registerLocalCacheInvalidator,
} from "../lib/cache-notify.ts";
import type { ModelConnection } from "../modules.ts";

const KEYS = {
  directions: "radar.directions",
  selection: "radar.selection",
  display: "radar.display",
  model: "radar.model",
} as const;

const DEFAULT_SELECTION: RadarSelectionSettings = {
  minScore: 60,
  academicFirst: true,
  includeIndustryPolicy: true,
  excludeCalls: true,
};

const DEFAULT_DISPLAY: RadarDisplaySettings = {
  authors: true,
  journal: true,
  stage: true,
  doi: true,
  originalTitle: true,
  originalAbstract: true,
  pdfLink: true,
  volumeIssuePages: true,
};

let displayCache: RadarDisplaySettings | null = null;
let displayRefresh: Promise<void> | null = null;

/** Refresh the synchronous public projection after another process changes display settings. */
function refreshDisplayCache(): void {
  if (displayRefresh) return;
  displayRefresh = getDisplay().then(() => undefined).catch(() => {}).finally(() => {
    displayRefresh = null;
  });
}

registerLocalCacheInvalidator((scope) => {
  if (matchesCacheScope(scope, [], false)) refreshDisplayCache();
});

const DirectionSchema = z.object({
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default(""),
  keywords: z.string().trim().max(300).default(""),
  enabled: z.boolean().default(true),
});

const DirectionsSchema = z.array(DirectionSchema).max(30).refine(
  (items) => new Set(items.map((item) => item.id)).size === items.length,
  "研究方向 id 不能重复",
).refine(
  (items) => new Set(items.map((item) => item.name.trim().toLowerCase().replace(/\s+/g, ""))).size === items.length,
  "研究方向名称不能重复",
);

const SelectionSchema = z.object({
  minScore: z.coerce.number().int().min(0).max(100),
  academicFirst: z.boolean(),
  includeIndustryPolicy: z.boolean(),
  excludeCalls: z.boolean(),
});

const DisplaySchema = z.object({
  authors: z.boolean(),
  journal: z.boolean(),
  stage: z.boolean(),
  doi: z.boolean(),
  originalTitle: z.boolean(),
  originalAbstract: z.boolean(),
  pdfLink: z.boolean(),
  volumeIssuePages: z.boolean(),
});

const ModelInputSchema = z.object({
  provider: z.string().trim().min(1).max(100).default("OpenAI 兼容"),
  baseUrl: z.string().trim().url().max(500),
  model: z.string().trim().min(1).max(200),
  apiKey: z.string().trim().max(500).optional().default(""),
  temperature: z.coerce.number().min(0).max(2),
  maxTokens: z.coerce.number().int().min(512).max(8192),
  timeoutMs: z.coerce.number().int().min(10_000).max(300_000),
  jsonMode: z.boolean().default(true),
  extraJson: z.string().max(2000).optional().default(""),
});

interface EncryptedSecret {
  iv: string;
  tag: string;
  data: string;
}

interface StoredModelConfig {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey?: EncryptedSecret;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  jsonMode: boolean;
  extraJson: string;
  updatedAt: string;
}

async function readSetting<T>(key: string): Promise<T | null> {
  const [row] = await sql<{ value: T }[]>`SELECT value FROM settings WHERE key = ${key}`;
  return row?.value ?? null;
}

async function writeSetting(key: string, value: unknown, actor: string): Promise<void> {
  await sql`INSERT INTO settings (key, value, updated_by) VALUES (${key}, ${sql.json(value as never)}, ${actor})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
}

export async function getDirections(): Promise<RadarDirection[]> {
  const saved = await readSetting<unknown>(KEYS.directions);
  const parsed = DirectionsSchema.safeParse(saved);
  return parsed.success ? parsed.data : [];
}

export async function saveDirections(input: unknown, actor: string): Promise<RadarDirection[]> {
  const next = DirectionsSchema.parse(input);
  const before = await getDirections();
  await writeSetting(KEYS.directions, next, actor);
  await audit(actor, "radar.directions.update", "radar:settings", null, before, next);
  dispatchLocalCacheInvalidation("display");
  broadcastLocalCacheScope("display");
  await notifyPublicCache("display").catch(() => {});
  return next;
}

export async function getSelection(): Promise<RadarSelectionSettings> {
  const saved = await readSetting<unknown>(KEYS.selection);
  const parsed = SelectionSchema.safeParse(saved);
  return parsed.success ? parsed.data : DEFAULT_SELECTION;
}

export async function saveSelection(input: unknown, actor: string): Promise<RadarSelectionSettings> {
  const next = SelectionSchema.parse(input);
  const before = await getSelection();
  await writeSetting(KEYS.selection, next, actor);
  await audit(actor, "radar.selection.update", "radar:settings", null, before, next);
  return next;
}

export async function getDisplay(): Promise<RadarDisplaySettings> {
  const saved = await readSetting<Partial<RadarDisplaySettings>>(KEYS.display);
  const parsed = DisplaySchema.safeParse({ ...DEFAULT_DISPLAY, ...(saved ?? {}) });
  displayCache = parsed.success ? parsed.data : DEFAULT_DISPLAY;
  return displayCache;
}

export function publicDisplay(): RadarDisplaySettings {
  return displayCache ?? DEFAULT_DISPLAY;
}

export function applyDisplayToPaper(paper: PaperMeta | null | undefined, display: RadarDisplaySettings): PaperMeta | null {
  if (!paper) return null;
  return {
    ...paper,
    authors: display.authors ? paper.authors : [],
    journal: display.journal ? paper.journal : null,
    issn: display.journal ? paper.issn : [],
    publisher: display.journal ? paper.publisher : null,
    stage: display.stage ? paper.stage : null,
    doi: display.doi ? paper.doi : null,
    volume: display.volumeIssuePages ? paper.volume : null,
    issue: display.volumeIssuePages ? paper.issue : null,
    pages: display.volumeIssuePages ? paper.pages : null,
    pdfUrl: display.pdfLink ? paper.pdfUrl : null,
    originalAbstract: display.originalAbstract ? paper.originalAbstract : null,
  };
}

export async function saveDisplay(input: unknown, actor: string): Promise<RadarDisplaySettings> {
  const next = DisplaySchema.parse(input);
  const before = await getDisplay();
  await writeSetting(KEYS.display, next, actor);
  await audit(actor, "radar.display.update", "radar:settings", null, before, next);
  displayCache = next;
  dispatchLocalCacheInvalidation("display");
  broadcastLocalCacheScope("display");
  await notifyPublicCache("display").catch(() => {});
  return next;
}

export async function publicSettings(): Promise<RadarPublicSettings> {
  return { display: await getDisplay() };
}

function masterKey(): Buffer {
  const file = process.env.RADAR_MASTER_KEY_FILE;
  const raw = (process.env.RADAR_MASTER_KEY || (file && existsSync(file) ? readFileSync(file, "utf8") : "")).trim();
  if (!raw) throw Object.assign(new Error("尚未设置 RADAR_MASTER_KEY（或 RADAR_MASTER_KEY_FILE），无法加密或解密模型密钥"), { statusCode: 400 });
  const bytes = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (bytes.length !== 32) throw Object.assign(new Error("RADAR_MASTER_KEY 必须是 32 字节：64 位十六进制，或 Base64"), { statusCode: 400 });
  return bytes;
}

function encryptSecret(value: string): EncryptedSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey(), iv);
  cipher.setAAD(Buffer.from("marketing-research-radar:model-api-key"));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}

function decryptSecret(secret: EncryptedSecret): string {
  const decipher = createDecipheriv("aes-256-gcm", masterKey(), Buffer.from(secret.iv, "base64"));
  decipher.setAAD(Buffer.from("marketing-research-radar:model-api-key"));
  decipher.setAuthTag(Buffer.from(secret.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(secret.data, "base64")), decipher.final()]).toString("utf8");
}

function maskSecret(value: string): string {
  if (!value) return "";
  const tail = value.slice(-4);
  return `${value.startsWith("sk-") ? "sk-" : ""}••••••••${tail}`;
}

function parsedExtra(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw Object.assign(new Error("额外请求参数必须是合法的 JSON 对象"), { statusCode: 400 });
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw Object.assign(new Error("额外请求参数必须是 JSON 对象"), { statusCode: 400 });
  }
  const reserved = ["model", "messages", "temperature", "max_tokens", "response_format", "stream"];
  const blocked = reserved.filter((key) => Object.hasOwn(data as object, key));
  if (blocked.length) {
    throw Object.assign(new Error(`额外请求参数不能覆盖 ${blocked.join("、")}，请使用页面中的对应配置`), { statusCode: 400 });
  }
  return data as Record<string, unknown>;
}

function validateBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw Object.assign(new Error("Base URL 格式不正确"), { statusCode: 400 });
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw Object.assign(new Error("Base URL 必须是 http(s) 地址，且不能包含用户名或密码"), { statusCode: 400 });
  }
  return url.toString().replace(/\/+$/, "");
}

async function storedModel(): Promise<StoredModelConfig | null> {
  const raw = await readSetting<StoredModelConfig>(KEYS.model);
  if (!raw || typeof raw !== "object") return null;
  return raw;
}

function envModelView(): RadarModelView {
  const baseUrl = credential("models", "LLM_BASE_URL") ?? "";
  const apiKey = credential("models", "LLM_API_KEY") ?? "";
  const model = process.env.LLM_MODEL?.trim() ?? "";
  const configured = !!(baseUrl && apiKey && model);
  const extra = process.env.LLM_EXTRA_JSON?.trim() ?? "";
  let extraJson = "";
  if (extra) {
    try {
      extraJson = JSON.stringify(JSON.parse(extra), null, 2);
    } catch {
      extraJson = "";
    }
  }
  return {
    configured,
    source: configured ? "environment" : "none",
    provider: "环境变量",
    baseUrl,
    model,
    apiKeyMasked: configured ? maskSecret(apiKey) : "",
    temperature: 0.2,
    maxTokens: 1800,
    timeoutMs: 120_000,
    jsonMode: process.env.LLM_JSON_MODE !== "false",
    extraJson,
    updatedAt: null,
  };
}

export async function modelView(): Promise<RadarModelView> {
  const stored = await storedModel();
  if (!stored) return envModelView();
  let masked = "";
  let decryptable = false;
  if (stored.apiKey) {
    try {
      masked = maskSecret(decryptSecret(stored.apiKey));
      decryptable = true;
    } catch {
      masked = "密钥无法解密（请重新填写）";
    }
  }
  return {
    configured: !!(stored.baseUrl && stored.model && decryptable),
    source: "admin",
    provider: stored.provider,
    baseUrl: stored.baseUrl,
    model: stored.model,
    apiKeyMasked: masked,
    temperature: stored.temperature,
    maxTokens: stored.maxTokens,
    timeoutMs: stored.timeoutMs,
    jsonMode: stored.jsonMode !== false,
    extraJson: stored.extraJson ?? "",
    updatedAt: stored.updatedAt,
  };
}

export async function saveModel(input: unknown, actor: string): Promise<RadarModelView> {
  const parsed = ModelInputSchema.parse(input);
  const baseUrl = validateBaseUrl(parsed.baseUrl);
  parsedExtra(parsed.extraJson);
  const existing = await storedModel();
  let apiKey = parsed.apiKey;
  if (!apiKey) {
    try {
      apiKey = existing?.apiKey ? decryptSecret(existing.apiKey) : credential("models", "LLM_API_KEY") ?? "";
    } catch {
      throw Object.assign(new Error("现有模型密钥无法用当前 RADAR_MASTER_KEY 解密，请重新填写模型 API Key"), { statusCode: 400 });
    }
  }
  if (!apiKey) throw Object.assign(new Error("请填写模型 API Key"), { statusCode: 400 });
  if (apiKey.length < 8) throw Object.assign(new Error("模型 API Key 长度不正确"), { statusCode: 400 });
  const next: StoredModelConfig = {
    provider: parsed.provider,
    baseUrl,
    model: parsed.model,
    apiKey: encryptSecret(apiKey),
    temperature: parsed.temperature,
    maxTokens: parsed.maxTokens,
    timeoutMs: parsed.timeoutMs,
    jsonMode: parsed.jsonMode,
    extraJson: parsed.extraJson,
    updatedAt: new Date().toISOString(),
  };
  await writeSetting(KEYS.model, next, actor);
  await audit(actor, "radar.model.update", "radar:model", null,
    existing ? { provider: existing.provider, baseUrl: existing.baseUrl, model: existing.model, updatedAt: existing.updatedAt } : null,
    { provider: next.provider, baseUrl: next.baseUrl, model: next.model, apiKey: "[encrypted]", updatedAt: next.updatedAt });
  return modelView();
}

export async function modelConnection(): Promise<ModelConnection | null> {
  const stored = await storedModel();
  if (!stored?.apiKey) return null;
  let apiKey: string;
  try {
    apiKey = decryptSecret(stored.apiKey);
  } catch {
    throw Object.assign(new Error("模型 API Key 无法用当前 RADAR_MASTER_KEY 解密，请在后台“模型 API”重新填写并保存"), { statusCode: 400 });
  }
  return {
    service: "llm",
    baseUrl: stored.baseUrl,
    apiKey,
    model: stored.model,
    extra: parsedExtra(stored.extraJson ?? ""),
    jsonMode: stored.jsonMode !== false,
    temperature: stored.temperature,
    maxTokens: stored.maxTokens,
    timeoutMs: stored.timeoutMs,
  };
}

export async function testModel(): Promise<{ ok: true; model: string }> {
  const view = await modelView();
  if (!view.configured) throw Object.assign(new Error("模型尚未配置"), { statusCode: 400 });
  const { chatJson } = await import("../providers/llm.ts");
  await chatJson({
    purpose: "radar_model_test",
    subject: "model:test",
    promptVersion: "radar-model-test-v1",
    system: "Return only a JSON object: {\"ok\":true}",
    user: "请返回 {\"ok\":true}。",
    schema: z.object({ ok: z.boolean() }),
    attemptTag: `test-${Date.now()}`,
  });
  return { ok: true, model: view.model };
}

export async function siteInfo(): Promise<RadarSiteInfo> {
  const origin = config.siteUrl;
  return {
    siteUrl: origin,
    timezone: "Asia/Shanghai",
    dailyTime: EDITION_TIMES.daily,
    weeklyTime: EDITION_TIMES.weekly,
    rss: {
      selected: `${origin}/feed.xml`,
      all: `${origin}/feed/all.xml`,
      daily: `${origin}/feed/daily.xml`,
      weekly: `${origin}/feed/weekly.xml`,
      directions: `${origin}/feed/directions.xml`,
    },
    collectionEnabled: collectionEnabled(),
    modelCallsEnabled: modelCallsEnabled(),
  };
}

export async function adminConfig(): Promise<RadarAdminConfig> {
  const network = await getNetworkSettings();
  const [directions, selection, display, model, site] = await Promise.all([
    getDirections(), getSelection(), getDisplay(), modelView(), siteInfo(),
  ]);
  return { directions, selection, display, network, model, site };
}

export function configFingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 12);
}

export function siteName(): string {
  return SITE.name;
}
