// Runtime network settings (currently the outbound HTTP proxy). Stored in the database so the
// administrator can change it from /admin without redeploying the container. EGRESS_PROXY_URL
// remains an optional environment fallback for existing deployments.
import { z } from "zod";
import type { RadarNetworkSettings } from "@aihot/contracts/radar";
import { audit } from "../audit.ts";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import {
  dispatchLocalCacheInvalidation, matchesCacheScope, notifyPublicCache, registerLocalCacheInvalidator,
} from "./cache-notify.ts";

const KEY = "radar.network";
const CACHE_MS = 60_000;

const NetworkSchema = z.object({
  egressProxyUrl: z.string().trim().max(500).default(""),
});

let cached: { value: RadarNetworkSettings; until: number } | null = null;
let loading: Promise<RadarNetworkSettings> | null = null;

function envFallback(): RadarNetworkSettings {
  return { egressProxyUrl: (config.egressProxyUrl ?? "").trim() };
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
    return parsed.success ? parsed.data : envFallback();
  } catch {
    // The settings table may not exist yet during early startup or before migrations.
    return cached?.value ?? envFallback();
  }
}

export async function getNetworkSettings(): Promise<RadarNetworkSettings> {
  if (cached && cached.until > Date.now()) return cached.value;
  if (!loading) {
    loading = loadNetworkSettings()
      .then((value) => {
        cached = { value, until: Date.now() + CACHE_MS };
        return value;
      })
      .finally(() => { loading = null; });
  }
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
  const next: RadarNetworkSettings = { egressProxyUrl: validateProxyUrl(parsed.egressProxyUrl) };
  const before = await getNetworkSettings();
  await sql`INSERT INTO settings (key, value, updated_by) VALUES (${KEY}, ${sql.json(next as never)}, ${actor})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
  await audit(actor, "radar.network.update", "radar:settings", null,
    { egressProxyUrl: maskProxyUrl(before.egressProxyUrl) },
    { egressProxyUrl: maskProxyUrl(next.egressProxyUrl) });
  dispatchLocalCacheInvalidation("display");
  cached = { value: next, until: Date.now() + CACHE_MS };
  await notifyPublicCache("display").catch(() => {});
  return next;
}

registerLocalCacheInvalidator((scope) => {
  if (matchesCacheScope(scope, [], false)) cached = null;
});
