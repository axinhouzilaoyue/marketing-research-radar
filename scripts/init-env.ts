// Creates .env from .env.example with fresh random secrets (local development / manual overrides).
// Docker Compose does not need .env; the image generates and stores its own secrets on first start.
// Refuses to overwrite an existing .env.   node scripts/init-env.ts [--llm-key <key>]
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

if (existsSync(".env")) {
  console.error(".env 已经存在，没有覆盖。要重新生成，先把它改名或删掉。");
  process.exit(1);
}
const keyAt = process.argv.indexOf("--llm-key");
const llmKey = keyAt > 0 ? (process.argv[keyAt + 1] ?? "") : "";
const text = readFileSync(".env.example", "utf8")
  .replace(/^SESSION_SECRET=$/m, `SESSION_SECRET=${randomBytes(32).toString("hex")}`)
  .replace(/^IMG_PROXY_SIGN_SECRET=$/m, `IMG_PROXY_SIGN_SECRET=${randomBytes(32).toString("hex")}`)
  .replace(/^ADMIN_PASSWORD=$/m, `ADMIN_PASSWORD=${randomBytes(15).toString("base64url")}`)
  .replace(/^RADAR_MASTER_KEY=$/m, `RADAR_MASTER_KEY=${randomBytes(32).toString("hex")}`)
  .replace(/^LLM_API_KEY=$/m, `LLM_API_KEY=${llmKey}`);
writeFileSync(".env", text, { mode: 0o600 });
console.log("已生成 .env（权限 600），写入本地开发用的管理员密码和随机密钥。");
console.log("查看 .env 里的 ADMIN_PASSWORD 即可登录 /admin；模型 API 也可以在启动后进入后台填写。");
console.log("Docker Compose 部署不需要这个文件：容器首次启动会自动生成内部密钥。");
if (!llmKey) console.log("提示：LLM_API_KEY 仍为空；你可以现在填，或启动后在管理后台“模型 API”里填写并测试连接。");
