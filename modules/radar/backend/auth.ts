import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { cookie, parseCookies } from "@aihot/backend/admin/auth";
import { config } from "@aihot/backend/config";

const COOKIE_NAME = "mrr_admin";
const SESSION_SECONDS = 7 * 86_400;

function password(): string {
  return process.env.ADMIN_PASSWORD?.trim() || "";
}

function signingKey(): string {
  return process.env.SESSION_SECRET || process.env.RADAR_MASTER_KEY || "";
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

function sign(payload: string): string {
  return createHmac("sha256", signingKey()).update(password()).update("\0").update(payload).digest("base64url");
}

function secureCookie(): boolean {
  return config.siteUrl.startsWith("https://");
}

export function adminAuthConfigured(): boolean {
  return password().length > 0 && signingKey().length >= 16;
}

export function verifyPassword(input: string): boolean {
  const expected = password();
  if (!expected || !signingKey()) return false;
  const a = createHash("sha256").update(input).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export function issueSession(reply: FastifyReply): void {
  const now = Math.floor(Date.now() / 1000);
  const payload = base64url(JSON.stringify({ sub: "admin", iat: now, exp: now + SESSION_SECONDS }));
  const value = `${payload}.${sign(payload)}`;
  reply.header("Set-Cookie", cookie(COOKIE_NAME, value, SESSION_SECONDS, secureCookie()));
}

export function clearSession(reply: FastifyReply): void {
  reply.header("Set-Cookie", cookie(COOKIE_NAME, "", 0, secureCookie()));
}

export function hasAdminCookie(cookieHeader: string | undefined): boolean {
  if (!adminAuthConfigured()) return false;
  const token = parseCookies(cookieHeader)[COOKIE_NAME];
  if (!token) return false;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  const expected = sign(payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { sub?: string; exp?: number };
    return parsed.sub === "admin" && typeof parsed.exp === "number" && parsed.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

export function hasAdminSession(req: FastifyRequest): boolean {
  return hasAdminCookie(req.headers.cookie);
}

export function requireAdmin(req: FastifyRequest, reply: FastifyReply): boolean {
  if (!hasAdminSession(req)) {
    reply.code(401).header("Cache-Control", "no-store").send({ error: "unauthorized", detail: "请先登录管理后台" });
    return false;
  }
  return true;
}

export function requireWriteHeader(req: FastifyRequest, reply: FastifyReply): boolean {
  if (req.method === "GET" || req.method === "HEAD") return true;
  if (req.headers["x-radar-request"] !== "1") {
    reply.code(403).header("Cache-Control", "no-store").send({ error: "forbidden", detail: "缺少请求来源标记" });
    return false;
  }
  return true;
}
