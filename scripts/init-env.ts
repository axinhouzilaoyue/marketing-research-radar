// Creates .env from .env.example with fresh random secrets.
// Refuses to overwrite an existing .env.   node scripts/init-env.ts [--image <ghcr image>] [--llm-key <key>]
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

if (existsSync(".env")) {
  console.error(".env 已经存在，没有覆盖。要重新生成，先把它改名或删掉。");
  process.exit(1);
}
const keyAt = process.argv.indexOf("--llm-key");
const llmKey = keyAt > 0 ? (process.argv[keyAt + 1] ?? "") : "";
const imageAt = process.argv.indexOf("--image");
const image = imageAt > 0 ? (process.argv[imageAt + 1] ?? "").trim() : "";
const text = readFileSync(".env.example", "utf8")
  .replace(/^SESSION_SECRET=$/m, `SESSION_SECRET=${randomBytes(32).toString("hex")}`)
  .replace(/^IMG_PROXY_SIGN_SECRET=$/m, `IMG_PROXY_SIGN_SECRET=${randomBytes(32).toString("hex")}`)
  .replace(/^ADMIN_PASSWORD=$/m, `ADMIN_PASSWORD=${randomBytes(15).toString("base64url")}`)
  .replace(/^RADAR_MASTER_KEY=$/m, `RADAR_MASTER_KEY=${randomBytes(32).toString("hex")}`)
  .replace(/^POSTGRES_PASSWORD=$/m, `POSTGRES_PASSWORD=${randomBytes(18).toString("hex")}`)
  .replace(/^LLM_API_KEY=$/m, `LLM_API_KEY=${llmKey}`)
  .replace(/^MRR_IMAGE=$/m, `MRR_IMAGE=${image}`);
writeFileSync(".env", text, { mode: 0o600 });
console.log("已生成 .env（权限 600），并写入随机管理员密码、会话密钥、模型加密主密钥和数据库密码。");
console.log("查看 .env 里的 ADMIN_PASSWORD 即可登录 /admin；模型 API 也可以在启动后进入后台填写。");
if (!image) console.log("提示：请编辑 .env 的 MRR_IMAGE，填入 GitHub Actions 构建的镜像地址（ghcr.io/<用户名>/<仓库名>:latest）。");
if (!llmKey) console.log("提示：LLM_API_KEY 仍为空；你可以现在填，或启动后在管理后台“模型 API”里填写并测试连接。");
