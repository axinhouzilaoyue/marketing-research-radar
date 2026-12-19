// Container entrypoint: initialize runtime secrets in the data volume, wait for PostgreSQL, apply
// migrations and the default sources, then run the API and worker as two child processes.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";

const ROOT = path.resolve(import.meta.dirname, "..");
const DATA_DIR = process.env.AIHOT_DATA_DIR || path.join(ROOT, ".data");
const SECRETS_FILE = path.join(DATA_DIR, "secrets.json");

interface StoredSecrets {
  sessionSecret?: string;
  imgProxySignSecret?: string;
  radarMasterKey?: string;
}

const SECRET_ENV = [
  ["SESSION_SECRET", "sessionSecret"],
  ["IMG_PROXY_SIGN_SECRET", "imgProxySignSecret"],
  ["RADAR_MASTER_KEY", "radarMasterKey"],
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
  const stored = readSecrets();
  let changed = false;
  const legacy = stored as StoredSecrets & { adminPassword?: unknown };
  if ("adminPassword" in legacy) {
    delete legacy.adminPassword;
    changed = true;
  }

  const adminPassword = process.env.ADMIN_PASSWORD?.trim();
  if (!adminPassword) {
    throw new Error("缺少 ADMIN_PASSWORD：请在 docker-compose.yml 的 app.environment 中设置后台登录密码");
  }
  if (adminPassword.length < 8) {
    throw new Error("ADMIN_PASSWORD 至少需要 8 位：请在 docker-compose.yml 的 app.environment 中修改");
  }
  process.env.ADMIN_PASSWORD = adminPassword;
  const legacyPasswordFile = path.join(DATA_DIR, "admin-password");
  if (existsSync(legacyPasswordFile)) unlinkSync(legacyPasswordFile);

  for (const [envName, field] of SECRET_ENV) {
    if (envName === "RADAR_MASTER_KEY" && process.env.RADAR_MASTER_KEY_FILE) continue;
    if (process.env[envName]?.trim()) continue;
    let value = stored[field]?.trim();
    if (!value) {
      value = randomBytes(32).toString("hex");
      stored[field] = value;
      changed = true;
    }
    process.env[envName] = value;
  }

  if (changed || (!existsSync(SECRETS_FILE) && Object.keys(stored).length > 0)) writeSecrets(stored);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForDatabase(timeoutMs = 90_000): Promise<void> {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("缺少 DATABASE_URL，无法连接 PostgreSQL");
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    const client = postgres(raw, { max: 1, connect_timeout: 3, idle_timeout: 1, onnotice: () => {} });
    try {
      await client`SELECT 1`;
      return;
    } catch (error) {
      lastError = error;
    } finally {
      await client.end({ timeout: 1 }).catch(() => {});
    }
    await wait(2_000);
  }
  throw new Error(`等待 PostgreSQL 就绪超时（${timeoutMs / 1000}s）：${(lastError as Error)?.message ?? "unknown error"}`, { cause: lastError });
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
