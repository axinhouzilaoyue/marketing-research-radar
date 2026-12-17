# 部署与运维

Marketing Research Radar 只运行三个角色：PostgreSQL（必需）、单进程 API（同时提供网页、RSS 和 REST API）和单个 worker。只保留论文抓取、筛选、日报/周报、研究方向和备份，适合个人服务器和树莓派长期运行。

## 1. Docker 快速开始

服务器只需要 Docker 和 Docker Compose v2，不需要 Node.js，也不需要在本地或服务器上打包镜像。树莓派请使用 64 位系统（`aarch64`）；镜像会自动选择 `linux/amd64` 或 `linux/arm64`。

```bash
git clone <你的仓库地址> marketing-research-radar
cd marketing-research-radar

# 用一次性容器生成 .env，不需要在服务器上安装 Node.js
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD":/app -w /app \
  node:24-trixie-slim node scripts/init-env.ts \
  --image ghcr.io/<GitHub用户名>/marketing-research-radar:latest

docker compose pull
docker compose up -d
```

镜像由 GitHub Actions 在推送到 `main`、推送 `v*` 标签或手动触发时自动构建并推送到 GHCR。`init-env` 会生成带随机密码和密钥的 `.env`，并拒绝覆盖已有文件。如果生成时没有传 `--image`，编辑 `.env` 补上 `MRR_IMAGE` 即可。

启动后打开 `http://服务器地址:3000`，管理后台在 `/admin`。登录密码在 `.env` 的 `ADMIN_PASSWORD` 中。

首次启动时：

- `setup` 容器执行数据库迁移、导入 `industry/sources.json` 中的默认信源，然后退出；重复启动不会覆盖后台已修改的信源。
- `db` 是 PostgreSQL 17，只暴露给同一 Docker 网络，不对公网开放。
- `api` 在 3000 端口提供网页、RSS、公开 API 与 `/api/radar/*` 管理接口。
- `worker` 负责抓取、模型分析和定时生成报告。

查看状态和日志：

```bash
docker compose ps
docker compose logs -f --tail 100 api worker
```

## 2. 配置 `.env`

至少检查以下几项：

| 变量 | 说明 |
|---|---|
| `MRR_IMAGE` | GitHub Actions 构建的镜像地址，例如 `ghcr.io/<GitHub用户名>/marketing-research-radar:latest` |
| `SITE_URL` | 读者实际访问的地址，例如 `https://radar.example.com`；本机试用保持 `http://localhost:3000`。RSS、原文跳转和分享链接都以它为准 |
| `ADMIN_PASSWORD` | `/admin` 登录密码；修改后需要重启 `api`，旧会话随之失效 |
| `SESSION_SECRET` | 后台会话签名密钥，至少 16 位随机字符 |
| `RADAR_MASTER_KEY` | 模型 API Key 的加密主密钥，32 字节（64 位十六进制或 Base64）；丢失后需要在后台重新填写模型密钥 |
| `IMG_PROXY_SIGN_SECRET` | 图片代理签名密钥，生产环境必填 |
| `POSTGRES_PASSWORD` | Docker 内置 PostgreSQL 密码 |
| `COLLECT_ENABLED` / `MODEL_CALLS_ENABLED` | 只认小写 `true`；调试时可临时改为 `false`，停止抓取或停止模型调用 |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | 未在后台保存模型配置时的环境变量兜底，也可先留空，启动后在后台填写 |
| `PORT` | 对外映射端口，默认 `3000`。前面有反向代理时可写 `127.0.0.1:3000`，只允许本机代理访问 |
| `EGRESS_PROXY_URL` | 可选；抓海外期刊或网页时使用的 HTTP 代理。Docker 内应写 `http://host.docker.internal:7890`，不能写 `127.0.0.1`；模型调用不走它 |
| `OPENALEX_API_KEY` | 可选；补全 Crossref 缺失摘要时使用的 OpenAlex API Key，不填也可用公共额度 |
| `DATABASE_POOL_MAX` / `NODE_OPTIONS` | 性能参数；Compose 默认连接池 6、Node 旧生代上限 384 MB，小内存机器可保持默认 |

所有密钥都只给后端进程使用，不要提交 `.env`，也不要写进镜像或前端代码。修改 `.env` 后执行：

```bash
docker compose up -d --force-recreate api worker
```

### Docker 内使用宿主机代理

`EGRESS_PROXY_URL` 是给 API/worker 容器里的采集器用的。容器里的 `127.0.0.1` 指的是容器自身，不是你的 Mac 或 Linux 宿主机，所以本机代理需要让容器能访问到：

```dotenv
EGRESS_PROXY_URL=http://host.docker.internal:7890
```

`docker-compose.yml` 已通过 `extra_hosts: host.docker.internal:host-gateway` 提供这个域名，macOS Docker Desktop 和 Linux 都适用。代理软件要监听 `0.0.0.0`（或允许 Docker 网段访问），而不是只绑定 `127.0.0.1`。模型 API 请求使用后台或 `LLM_BASE_URL` 配置的地址，不经过 `EGRESS_PROXY_URL`。

## 3. 模型 API 与后台

登录 `/admin` 后：

1. 在「模型 API」填写服务商备注、Base URL、模型名称和 API Key，点击「保存并测试」即可加密保存并验证连接。
2. Base URL 填 OpenAI 兼容接口的根路径，例如 `https://api.deepseek.com/v1` 或 `https://dashscope.aliyuncs.com/compatible-mode/v1`，程序会请求其下的 `/chat/completions`。
3. API Key 使用 AES-256-GCM 加密保存到数据库，页面和接口只返回脱敏值；保存时留空表示沿用旧密钥。
4. 在「研究方向」按需新增、修改、停用或删除方向；留空表示按市场营销学整体判断，不会在代码里写死。
5. 在「筛选与展示」调整最低入选分数、学术优先、产业与政策开关、征稿排除开关，以及作者、期刊、阶段、DOI、原标题、原摘要、PDF、卷期页码的公开展示。
6. 在「信源」通过 ISSN 添加国际期刊（经 Crossref 抓取），或添加中文期刊/机构 RSS；可修改名称、期刊、来源类型、发表阶段、作者/摘要 CSS 选择器和抓取间隔。

模型 API Key 也可以通过 `RADAR_MASTER_KEY_FILE` 从文件读取主密钥，适合 Docker secrets 或 systemd 凭据管理。不要把模型密钥直接写进公开仓库或聊天记录。

## 4. 出刊与抓取节奏

- 所有定时任务按 `Asia/Shanghai` 计算。
- 日报每天北京时间 `08:00` 生成，覆盖此前 24 小时。
- 周报每周一北京时间 `09:00` 生成，汇总上一自然周。
- 只生成日报与周报，不提供月报。
- worker 每半小时检查一次到期报告，停机或失败后会自动补刊；已生成的期次不会自动重写，除非后台手动触发生成。
- 默认信源按 `journal_list_2026.csv` 配置：44 本国际期刊（42 本主清单默认启用、2 本备选默认关闭）、9 本中文期刊和 1 个行业补充源。首次导入会写入回填窗口内的清单，模型分析与单轮详情页补全按队列逐步完成，初始内容会分批出现。
- 中文期刊分别使用官网 RSS、文章列表或公开 OA 接口；《管理评论》的列表地址来自其官网跳转到的期刊平台地址。若站点改版，可在后台修改对应信源的选择器或暂停它。
- 国际期刊首次导入按 `initialBackfillMonths` 回填（默认近 1 个月），不再限制“只取 2–4 篇”；Crossref 每轮最多翻 10 页（1000 条），后续轮询每次回看 14 天，迟到入库的记录也会被接纳。中文期刊按各自列表抓取（《营销科学学报》按 6 个月跨期回填），单轮详情页读取有上限，未读完的条目在后续轮次补全。
- 国际期刊优先使用 Crossref 返回的摘要；缺失时按 DOI 从 OpenAlex 批量补全，补到的摘要会保留在后续轮次。OpenAlex 也没有摘要的论文只按标题、作者和期刊做轻量判断，不逐个抓取出版社页面，避免无谓的网络请求和失败重试。
- `/directions` 页面和 `/feed/directions.xml` 按已入选论文的方向标签自动汇总近 7 天/30 天活跃方向；有至少 28 天历史后，会标出近 21 天首次出现的活跃方向，不额外调用模型。
- 抓取层对 Crossref 请求全局串行并保持约 1 秒间隔，遇到 429 按 `Retry-After` 退避；其余 RSS/网页信源不受此限制。
- 推荐规则：每篇论文调用一次模型输出相关性、分数、中文标题摘要和方向标签；相关且达到最低分（默认 60，学术优先时对非期刊提高门槛）的进入精选，进入每日 08:00 日报；周报每周一 09:00 从当周日报挑选重点。核心期刊论文不会被模型低分隐藏：`/all` 最多翻最近 20,000 条，站内搜索会匹配全部已收录内容（结果最多翻 20,000 条）；`/feed/all.xml` 保留最近 7 天最多 200 条，`mode=all` 接口支持 7 天/24 小时窗口。

征稿启事、特刊/专刊公告和会议通知默认在规则层直接排除，不调用模型。期刊论文缺少作者或期刊信息时也不会进入推荐。

## 5. 公开展示字段与缓存

`/admin` 的「筛选与展示」保存后，系统会清理公开网页、RSS、REST API、Markdown 导出和图片/报告缓存的旧结果，并向所有进程广播展示配置变更；其他进程收到通知后会重新读取设置。

展示开关不会删除数据库中的元数据。关闭作者、期刊、阶段、DOI、原标题、原摘要、PDF 或卷期页码后，相关字段在公开输出中分别变成空数组或 `null`，原文链接仍然保留。

## 6. 域名、HTTPS 与反向代理

项目不内置 Caddy/Nginx，也不自动申请证书。把域名解析到服务器后，用你已有的反向代理指向 `127.0.0.1:3000`，并把 `.env` 中的 `SITE_URL` 改成最终公开地址，例如 `https://radar.example.com`。

Caddy 最小配置：

```caddyfile
radar.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

Nginx 最小配置（TLS 证书按你的现有方式配置）：

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Real-IP $remote_addr;
}
```

注意事项：

- `SITE_URL` 必须与读者访问的协议和域名一致。使用 HTTPS 时，后台会话 Cookie 会自动带 `Secure`。
- 不要给 `/admin`、`/api/radar/admin/*` 或登录接口配置共享缓存。
- 公开页面、RSS 和 API 会返回自己的 `Cache-Control`、`ETag` 和压缩信息；若使用 CDN，请遵循这些响应头，不要设置更长的过期时间或离线返回过期内容。
- 若公开站点流量较大，可在反向代理层对 `/api/v1/*`、`/feed*` 做限流；程序自身也会返回 `429` 和 `Retry-After`。

## 7. 树莓派与多架构镜像

`.github/workflows/docker.yml` 每次推送都会构建 `linux/amd64` 与 `linux/arm64` 两个架构，并推送到：

```text
ghcr.io/<GitHub用户名>/<仓库名>:latest
```

树莓派 4/5 使用 64 位系统（`uname -m` 显示 `aarch64`）时，`docker compose pull` 会自动拉取 arm64 版本；普通 x86 服务器拉取 amd64 版本。不需要在树莓派上编译，也不需要修改 `docker-compose.yml` 里的镜像配置。

如果 GitHub 仓库或容器包是私有的，先在服务器执行一次 `docker login ghcr.io`。如果希望服务器不登录也能拉取，可以在 GitHub 仓库的 Packages 页面把容器包可见性改为 Public。

低配置设备的建议：

- 保持单 `worker` 实例，不要增加并发 worker。
- 期刊抓取间隔保持 6–24 小时，不要设成几分钟。
- 优先关闭暂时不看的信源，或把 `COLLECT_ENABLED` / `MODEL_CALLS_ENABLED` 设为 `false` 暂停抓取和模型调用。
- 保持 Compose 默认的 `NODE_OPTIONS=--max-old-space-size=384` 和较小的 PostgreSQL 内存参数。

## 8. 备份与恢复

需要备份两部分：`.env` 和 PostgreSQL。上传的图片、本地缓存与临时文件在 Docker 的 `data` 卷（`marketing-research-radar_data`）；如果站点没有上传附件，数据库通常已足够。

手动导出数据库：

```bash
mkdir -p backups
docker compose exec -T db pg_dump -U mrr -d mrr | gzip > backups/mrr-db-$(date +%F).sql.gz
```

备份 `data` 卷：

```bash
docker run --rm \
  -v marketing-research-radar_data:/data \
  -v "$PWD/backups":/backup alpine \
  tar czf /backup/mrr-data-$(date +%F).tar.gz -C /data .
```

同时把 `.env` 单独保存在安全位置。恢复时先停止 `api` 和 `worker`，把 `.dump`/`.sql.gz` 恢复到新的 PostgreSQL 数据库，必要时解压 `data` 卷，再启动服务。不要在没有备份的情况下执行 `docker compose down -v`，它会删除数据库卷和数据卷。

## 9. 更新

```bash
docker compose exec -T db pg_dump -U mrr -d mrr | gzip > backups/mrr-before-update-$(date +%F).sql.gz
docker compose pull
docker compose up -d
```

代码推送后，等 GitHub Actions 的 **Build and publish Docker image** 完成，再执行上面的拉取命令。`docker-compose.yml` 设置了 `pull_policy: always`，会使用刚构建好的 `latest` 镜像。`setup` 会在新 `api` 和 `worker` 启动前执行迁移，并自动回填旧库的历史期刊可见性标记；旧的 Crossref 信源会按新的 14 天窗口抓取，无需手工改库。升级后检查：

```bash
docker compose ps
docker compose logs --tail 100 api worker
curl -fsS https://radar.example.com/api/health
```

## 10. 常见问题

- **后台提示页面打不开或登录失败**：检查 `ADMIN_PASSWORD`、`SESSION_SECRET`、`RADAR_MASTER_KEY` 是否已写入 `.env`，修改后是否重启了 `api`；生产环境缺少必填密钥会拒绝启动。
- **抓取正常但内容不显示**：检查 `COLLECT_ENABLED`、`MODEL_CALLS_ENABLED` 是否为 `true`，后台「模型 API」是否已保存并测试通过，以及「研究方向」和「筛选与展示」是否符合预期。
- **中文期刊缺作者**：在「信源」编辑对应 RSS 或网页列表信源，填写作者 CSS 选择器（RSS 从文章页读取；网页列表先读列表页，缺失时再读文章页）；没有作者或期刊元数据的期刊论文按规则不会进入推荐。
- **论文没有摘要**：先在后台「信源」确认该信源最近一次抓取成功。Crossref 本身经常没有摘要，程序会自动用 OpenAlex 补；若 OpenAlex 也没有，就只能按标题等已有信息做轻量判断，不会抓取出版社全文。配置 `OPENALEX_API_KEY` 可以提高补全额度。
- **Docker 抓取海外期刊超时**：检查 `EGRESS_PROXY_URL` 是否写成了容器内的 `127.0.0.1`，应改为 `http://host.docker.internal:7890`，并确认宿主机代理允许 Docker 访问。
- **图片或外部链接无法打开**：点击“原文”直接访问期刊/DOI 页面；站点不缓存论文 PDF，也不绕过出版商的访问控制。
- **RSS 没有新内容**：确认 `SITE_URL` 正确、worker 正在运行，并查看 `/feed.xml`、`/feed/daily.xml`、`/feed/weekly.xml`。日报在 08:00、周报在周一 09:00 后才可能生成新一期。
- **忘记 `RADAR_MASTER_KEY`**：已保存的模型密钥无法解密，进入 `/admin` 的「模型 API」重新填写 API Key 即可；不需要清空数据库。
