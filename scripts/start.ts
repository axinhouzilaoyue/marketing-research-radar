// Container entrypoint: initialize runtime secrets in the data volume, wait for PostgreSQL, apply
// migrations and the default sources, then run the API and worker as two child processes.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const DATA_DIR = process.env.AIHOT_DATA_DIR || path.join(ROOT, ".data");
const SECRETS_FILE = path.join(DATA_DIR, "secrets.json");

interface StoredSecrets {
  sessionSecret?: string;
  imgProxySignSecret?: string;
  radarMasterKey?: string;
  adminPassword?: string;
}

const SECRET_ENV = [
  ["SESSION_SECRET", "sessionSecret"],
  ["IMG_PROXY_SIGN_SECRET", "imgProxySignSecret"],
  ["RADAR_MASTER_KEY", "radarMasterKey"],
  ["ADMIN_PASSWORD", "adminPassword"],
] as const;

function readSecrets(): StoredSecrets {
  if (!existsSync(SECRETS_FILE)) return {};
  try {
    const parsed = JSON.parse(readFileSync(SECRETS_FILE, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed as StoredSecrets;
  } catch (error) {
    throw new Error(`无法读取 ${SECRETS_FILE}，请检查文件内容或从备份恢复：${(error as Error).message}`, { cause: error });
  }
}

function writeSecrets(secrets: StoredSecrets): void {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const temporary = `${SECRETS_FILE}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, SECRETS_FILE);
}

function ensureSecrets(): void {
  if (process.env.AIHOT_CREDENTIALS_DIR) return;
  const adminFromEnv = Boolean(process.env.ADMIN_PASSWORD?.trim());
  const stored = readSecrets();
  let changed = false;
  let generatedAdmin: string | null = null;

  for (const [envName, field] of SECRET_ENV) {
    if (envName === "RADAR_MASTER_KEY" && process.env.RADAR_MASTER_KEY_FILE) continue;
    if (process.env[envName]?.trim()) continue;
    let value = stored[field]?.trim();
    if (!value) {
      value = field === "adminPassword" ? randomBytes(12).toString("base64url") : randomBytes(32).toString("hex");
      stored[field] = value;
      changed = true;
      if (field === "adminPassword") generatedAdmin = value;
    }
    process.env[envName] = value;
  }

  if (changed || (!existsSync(SECRETS_FILE) && Object.keys(stored).length > 0)) writeSecrets(stored);
  if (process.env.ADMIN_PASSWORD) {
    mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    const passwordFile = path.join(DATA_DIR, "admin-password");
    writeFileSync(passwordFile, `${process.env.ADMIN_PASSWORD}\n`, { mode: 0o600 });
    chmodSync(passwordFile, 0o600);
  }
  if (generatedAdmin) {
    console.log(`[start] 已生成管理后台密码：${generatedAdmin}（保存在 ${SECRETS_FILE}）`);
  } else if (!adminFromEnv) {
    console.log(`[start] 管理后台密码使用 ${SECRETS_FILE} 中已保存的配置`);
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForDatabase(timeoutMs = 90_000): Promise<void> {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("缺少 DATABASE_URL，无法连接 PostgreSQL");
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) return;
  const port = Number(url.port || 5432);
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      await new Promise<void>((resolve, reject) => {
        const socket = connect({ host, port });
        const timer = setTimeout(() => {
          socket.destroy();
          reject(new Error("connect timeout"));
        }, 3_000);
        socket.once("connect", () => {
          clearTimeout(timer);
          socket.end();
          resolve();
        });
        socket.once("error", (error) => {
          clearTimeout(timer);
          socket.destroy();
          reject(error);
        });
      });
      return;
    } catch (error) {
      lastError = error;
      await wait(2_000);
    }
  }
  throw new Error(`等待 PostgreSQL 超时（${host}:${port}）：${(lastError as Error)?.message ?? "unknown error"}`, { cause: lastError });
}

function runNode(script: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(process.execPath, [path.join(ROOT, script)], { cwd: ROOT, stdio: "inherit", env: process.env });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      if (code === 0) resolve();
      else reject(new Error(`${script} 退出（code=${code ?? "null"}, signal=${signal ?? "null"}）`));
    });
  });
}

async function runApp(): Promise<never> {
  const children: Array<{ name: string; child: ChildProcess }> = [
    { name: "api", child: spawn(process.execPath, [path.join(ROOT, "apps/api/src/main.ts")], { cwd: ROOT, stdio: "inherit", env: process.env }) },
    { name: "worker", child: spawn(process.execPath, [path.join(ROOT, "apps/worker/src/main.ts")], { cwd: ROOT, stdio: "inherit", env: process.env }) },
  ];

  let shuttingDown = false;
  let failed = false;
  const stop = (signal: NodeJS.Signals) => {
    for (const { child } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    }
  };
  process.on("SIGTERM", () => {
    shuttingDown = true;
    stop("SIGTERM");
  });
  process.on("SIGINT", () => {
    shuttingDown = true;
    stop("SIGINT");
  });

  await new Promise<void>((resolve) => {
    let remaining = children.length;
    for (const { name, child } of children) {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        remaining -= 1;
        if (remaining === 0) resolve();
      };
      child.once("error", (error) => {
        if (!shuttingDown) {
          failed = true;
          console.error(`[start] ${name} 启动失败：${error.message}`);
          stop("SIGTERM");
        }
        done();
      });
      child.once("exit", (code, signal) => {
        if (!shuttingDown) {
          failed = true;
          console.error(`[start] ${name} 已退出（code=${code ?? "null"}, signal=${signal ?? "null"}），正在停止整个容器`);
          stop("SIGTERM");
        }
        done();
      });
    }
  });
  process.exit(failed ? 1 : 0);
}

try {
  ensureSecrets();
  await waitForDatabase();
  await runNode("scripts/migrate.ts");
  await runNode("scripts/seed.ts");
  await runApp();
} catch (error) {
  console.error(`[start] 启动失败：${(error as Error).message}`);
  process.exit(1);
}
