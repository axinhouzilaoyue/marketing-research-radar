// Runtime configuration. Secrets are loaded per group (models, collectors, integrations, auth)
// from dotenv files, and only by the backend processes that need them.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { DEPLOYMENT, SITE } from "@aihot/site";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

const env = process.env;

function str(name: string, fallback?: string): string {
  const value = env[name];
  if (value !== undefined && value !== "") return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required environment variable ${name}`);
}

function int(name: string, fallback: number): number {
  const value = env[name];
  if (value === undefined || value === "") return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) throw new Error(`Environment variable ${name} must be an integer`);
  return parsed;
}

/** On only when set to true, like every switch read straight from the environment. */
function bool(name: string, fallback: boolean): boolean {
  const value = env[name];
  if (value === undefined || value === "") return fallback;
  return value === "true";
}

/** Collection schedules, workers and ingest endpoints all honor the same opt-in. */
export const collectionEnabled = () => bool("COLLECT_ENABLED", false);
/** Model calls honor the same runtime opt-in. */
export const modelCallsEnabled = () => bool("MODEL_CALLS_ENABLED", false);
export const isProduction = env.NODE_ENV === "production";

/** AIHOT_CREDENTIALS_DIR, else the site's own default (relative to the repository). */
const credentialsDir = env.AIHOT_CREDENTIALS_DIR || DEPLOYMENT.credentialsDir;

export const config = {
  databaseUrl: str("DATABASE_URL", "postgres://127.0.0.1:5432/aihot"),
  apiPort: int("API_PORT", 3001),
  // Startup default for absolute links; the site address saved in /admin overrides it at runtime.
  siteUrl: str("SITE_URL", SITE.defaultUrl).replace(/\/+$/, ""),
  /** Optional environment fallback; the admin network setting takes precedence. */
  egressProxyUrl: env.EGRESS_PROXY_URL || null,
  /** DoH upstreams for resolving proxied hostnames, tried in order; default keeps the original first. */
  egressDnsUpstreams: (env.EGRESS_DNS_UPSTREAMS || "https://cloudflare-dns.com/dns-query, https://dns.google/resolve")
    .split(",").map((v) => v.trim()).filter(Boolean),
  /** false: after the public-address check, CONNECT carries the hostname and the proxy resolves it. */
  egressPinDns: env.EGRESS_PIN_DNS !== "false",
  allowPrivateNetworkFetch: bool("ALLOW_PRIVATE_NETWORK_FETCH", false),
  /** Whole host names of self-hosted feed services on private addresses; only listing fetches use them. */
  privateFeedHosts: (env.PRIVATE_FEED_HOSTS || "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean),
  /** Optional directory of per-group dotenv files (models.env, collectors.env, …); normally everything is in .env. */
  credentialsDir: credentialsDir ? path.resolve(REPO_ROOT, credentialsDir) : null,
  dataDir: str("AIHOT_DATA_DIR", path.join(REPO_ROOT, ".data")),
  // Deployment name; development login bypass is disabled when this is "production".
  environmentName: str("AIHOT_ENVIRONMENT", isProduction ? "production" : "development"),
  devAdmin: env.DEV_AUTH_ROLE === "admin" ? { displayName: env.DEV_AUTH_DISPLAY_NAME || "Dev Admin" } : null,
};

export type CredentialGroup = "models" | "collectors" | "integrations" | "auth";

const groupCache = new Map<CredentialGroup, Record<string, string>>();

/** The file a group is kept in, under AIHOT_CREDENTIALS_DIR: the site's name for it, else <group>.env. */
function groupFile(group: CredentialGroup): string {
  return DEPLOYMENT.credentialFiles[group] ?? `${group}.env`;
}

/**
 * Loads one credential group from an optional dotenv file (AIHOT_CREDENTIALS_DIR/<group>.env). Values
 * in the environment always win; a normal deployment only uses environment variables (.env).
 */
export function credentials(group: CredentialGroup): Record<string, string> {
  const cached = groupCache.get(group);
  if (cached) return cached;
  const file = config.credentialsDir ? path.join(config.credentialsDir, groupFile(group)) : null;
  const parsed: Record<string, string> = file && existsSync(file) ? (parseEnv(readFileSync(file, "utf8")) as Record<string, string>) : {};
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) merged[key] = env[key] ?? value;
  groupCache.set(group, merged);
  return merged;
}

export function credential(group: CredentialGroup, name: string): string | null {
  const value = env[name] ?? credentials(group)[name];
  if (value && value.trim() !== "") return value;
  if (name === "RADAR_MASTER_KEY" && env.RADAR_MASTER_KEY_FILE) {
    try {
      const fromFile = readFileSync(env.RADAR_MASTER_KEY_FILE, "utf8").trim();
      if (fromFile) return fromFile;
    } catch {
      // Missing or unreadable key files are reported as a missing credential.
    }
  }
  return null;
}

const PLACEHOLDER = /^(changeme|placeholder|dummy|test|xxx+|your[-_ ].*|<.*>)$/i;

/** Production refuses to start with missing or placeholder critical secrets, or dev-login bypasses. */
export function assertProductionSecrets(names: ReadonlyArray<readonly [CredentialGroup, string]>): void {
  if (!isProduction) return;
  const problems: string[] = [];
  for (const [group, name] of names) {
    const value = credential(group, name);
    if (!value || PLACEHOLDER.test(value) || value.length < 8) problems.push(name);
  }
  for (const key of Object.keys(env)) if (key.startsWith("DEV_AUTH_")) problems.push(`${key} (dev login bypass)`);
  if (config.allowPrivateNetworkFetch) problems.push("ALLOW_PRIVATE_NETWORK_FETCH");
  if (problems.length > 0) throw new Error(`Refusing to start in production: ${problems.join(", ")}`);
}
