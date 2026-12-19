// Runtime site address and outbound HTTP proxy settings. Stored in the database so the
// administrator can change them from /admin without redeploying the container. SITE_URL and
// EGRESS_PROXY_URL remain optional environment fallbacks for local development.
import { z } from "zod";
import type { RadarNetworkSettings } from "@aihot/contracts/radar";
import { audit } from "../audit.ts";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import {
  broadcastLocalCacheScope, dispatchLocalCacheInvalidation, matchesCacheScope, notifyPublicCache, registerLocalCacheInvalidator,
} from "./cache-notify.ts";

const KEY = "radar.network";
const CACHE_MS = 60_000;
let fallbackSiteUrl = config.siteUrl;
const initialProxyUrl = (config.egressProxyUrl ?? "").trim();

const NetworkSchema = z.object({
  siteUrl: z.string().trim().max(500).default(""),
  egressProxyUrl: z.string().trim().max(500).default(""),
});

let cached: { value: RadarNetworkSettings; until: number } | null = null;
let loading: Promise<RadarNetworkSettings> | null = null;
let refreshing: Promise<void> | null = null;

function envFallback(): RadarNetworkSettings {
  return { siteUrl: fallbackSiteUrl, egressProxyUrl: initialProxyUrl };
}

/** Resolve an ephemeral local listener port after startup. */
export function setFallbackSiteUrl(value: string): void {
  fallbackSiteUrl = value;
  if (cached) cached = { ...cached, value: { ...cached.value, siteUrl: value } };
}

function normalizeSiteUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw Object.assign(new Error("请填写站点地址，例如 http://192.168.1.50:3000"), { statusCode: 400 });
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw Object.assign(new Error("站点地址格式不正确，例如 http://192.168.1.50:3000"), { statusCode: 400 });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw Object.assign(new Error("站点地址只支持 http:// 或 https://"), { statusCode: 400 });
  }
  if (!url.hostname) throw Object.assign(new Error("站点地址缺少主机名"), { statusCode: 400 });
  if (url.username || url.password) {
    throw Object.assign(new Error("站点地址不能包含用户名或密码"), { statusCode: 400 });
  }
  if (url.port === "0") {
    throw Object.assign(new Error("站点地址端口不能是 0"), { statusCode: 400 });
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw Object.assign(new Error("站点地址只填协议、域名和端口，不要带路径或参数"), { statusCode: 400 });
  }
  return url.origin;
}

function apply(value: RadarNetworkSettings): void {
  config.siteUrl = value.siteUrl;
  process.env.SITE_URL = value.siteUrl;
}

function validateProxyUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw Object.assign(new Error("代理地址格式不正确，例如 http://192.168.1.2:7890"), { statusCode: 400 });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw Object.assign(new Error("代理地址只支持 http:// 或 https://"), { statusCode: 400 });
  }
  if (!url.hostname) throw Object.assign(new Error("代理地址缺少主机名"), { statusCode: 400 });
  return trimmed;
}

async function loadNetworkSettings(): Promise<RadarNetworkSettings> {
  try {
    const [row] = await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = ${KEY}`;
    if (!row) return envFallback();
    const parsed = NetworkSchema.safeParse(row.value);
    if (!parsed.success) return envFallback();
    let siteUrl = fallbackSiteUrl;
    if (parsed.data.siteUrl) {
      try { siteUrl = normalizeSiteUrl(parsed.data.siteUrl); } catch { siteUrl = fallbackSiteUrl; }
    }
    return { siteUrl, egressProxyUrl: parsed.data.egressProxyUrl };
  } catch {
    // The settings table may not exist yet during early startup or before migrations.
    return cached?.value ?? envFallback();
  }
}

export async function getNetworkSettings(): Promise<RadarNetworkSettings> {
  if (cached && cached.until > Date.now()) return cached.value;
  if (loading) return loading;
  loading = loadNetworkSettings()
    .then((value) => {
      cached = { value, until: Date.now() + CACHE_MS };
      apply(value);
      return value;
    })
    .finally(() => { loading = null; });
  return loading;
}

export async function getEgressProxyUrl(): Promise<string | null> {
  const { egressProxyUrl } = await getNetworkSettings();
  return egressProxyUrl.trim() || null;
}

function maskProxyUrl(value: string): string {
  if (!value) return "";
  try {
    const url = new URL(value);
    if (url.username || url.password) {
      url.username = "***";
      url.password = "***";
    }
    return url.toString();
  } catch {
    return value;
  }
}

export async function saveNetworkSettings(input: unknown, actor: string): Promise<RadarNetworkSettings> {
  const parsed = NetworkSchema.parse(input);
  const before = await getNetworkSettings();
  const next: RadarNetworkSettings = {
    siteUrl: normalizeSiteUrl(parsed.siteUrl || before.siteUrl),
    egressProxyUrl: validateProxyUrl(parsed.egressProxyUrl),
  };
  await sql`INSERT INTO settings (key, value, updated_by) VALUES (${KEY}, ${sql.json(next as never)}, ${actor})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
  await audit(actor, "radar.network.update", "radar:settings", null,
    { siteUrl: before.siteUrl, egressProxyUrl: maskProxyUrl(before.egressProxyUrl) },
    { siteUrl: next.siteUrl, egressProxyUrl: maskProxyUrl(next.egressProxyUrl) });
  apply(next);
  dispatchLocalCacheInvalidation("display");
  broadcastLocalCacheScope("display");
  cached = { value: next, until: Date.now() + CACHE_MS };
  await notifyPublicCache("display").catch(() => {});
  return next;
}

function refreshNetworkSettings(): void {
  if (refreshing) return;
  refreshing = (async () => {
    if (loading) await loading.catch(() => {});
    if (cached) cached = { ...cached, until: 0 };
    await getNetworkSettings();
  })().catch(() => {}).finally(() => { refreshing = null; });
}

registerLocalCacheInvalidator((scope) => {
  if (matchesCacheScope(scope, [], false)) {
    if (cached) cached = { ...cached, until: 0 };
    refreshNetworkSettings();
  }
});
