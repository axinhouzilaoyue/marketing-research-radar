# 部署与运维

Marketing Research Radar 只运行两个容器：PostgreSQL（必需）和应用容器（内部同时启动 API 与 worker 两个 Node 进程）。只保留论文抓取、筛选、日报/周报、研究方向和备份，适合个人服务器和树莓派长期运行。

## 1. Docker 快速开始

服务器只需要 Docker 和 Docker Compose v2，不需要 Node.js，也不需要在本地或服务器上打包镜像。树莓派请使用 64 位系统（`aarch64`）；镜像会自动选择 `linux/amd64` 或 `linux/arm64`。

```bash
git clone https://github.com/axinhouzilaoyue/marketing-research-radar.git
cd marketing-research-radar

# 先把 docker-compose.yml 里的 ADMIN_PASSWORD 改成你自己的密码
docker compose pull
docker compose up -d
```

镜像由 GitHub Actions 在推送到 `main`、推送 `v*` 标签或手动触发时自动构建并推送到 GHCR；本仓库的镜像包为公开状态，服务器可以直接拉取。

Compose 只需要把 `app.environment` 的 `ADMIN_PASSWORD` 改成你自己的密码（至少 8 位），没有其他必填变量。用 Dockge 部署时，新建一个 stack，Stack Name 填 `marketing-research-radar`（只支持小写字母、数字、`_`、`-`），把仓库里的 `docker-compose.yml` 粘贴进去并填好 `ADMIN_PASSWORD` 即可。

启动后打开 `http://服务器地址:3000`，管理后台在 `/admin`。首次登录后，在后台「站点与网络」里把站点地址改为你实际访问的地址（例如 `http://192.168.1.50:3000` 或 `https://radar.example.com`）。首次启动时：

- 应用容器会自动生成内部密钥并保存到数据卷 `/data/secrets.json`；后台登录密码取自 compose 里的 `ADMIN_PASSWORD`，不会随机生成。
- 数据库迁移和默认信源导入会根据需要自动执行，重复启动不会覆盖后台已修改的信源。
- 应用容器同时运行 API（网页、RSS、公开 API 和 `/api/radar/*` 管理接口）与 worker（抓取、模型分析、定时生成报告和备份）两个进程。
- `postgres` 是 PostgreSQL 17，只暴露给同一 Docker 网络，不对公网开放。

查看状态和日志：

```bash
docker compose ps
docker compose logs -f --tail 100 app
```

后台登录密码就是 `docker-compose.yml` 的 `app.environment` 中填写的 `ADMIN_PASSWORD`。

## 2. 配置

Docker Compose 只需要填写 `app.environment` 的 `ADMIN_PASSWORD`，其余日常配置都在后台 `/admin`：

| 位置 | 说明 |
|---|---|
| 后台「站点与网络」→「站点地址」 | 读者实际访问的地址，例如 `http://192.168.1.50:3000` 或 `https://radar.example.com`；首次启动默认 `http://localhost:3000`。RSS、原文跳转、分享链接和后台 Cookie 都以它为准，保存后立即生效 |
| 后台「站点与网络」→「出网代理」 | 抓海外期刊（Crossref / OpenAlex）或海外网页时的 HTTP 代理；留空直连，保存后立即生效，无需重启 |
| 后台「模型 API」 | 模型服务商、Base URL、模型名、API Key、超时等，加密存入数据库 |
| `ADMIN_PASSWORD` | 后台登录密码（至少 8 位），在 `docker-compose.yml` 的 `app.environment` 中设置；留空会拒绝启动，不会随机生成 |
| `COLLECT_ENABLED` / `MODEL_CALLS_ENABLED`（可选） | 镜像默认开启；需要暂停抓取或模型调用时设为 `false` |
| `OPENALEX_API_KEY`（可选） | 补全 Crossref 缺失摘要时使用的 OpenAlex API Key；不填也可用公共额度 |

数据库账号、数据目录、容器端口和内部密钥都有默认值，不需要在 compose 里填写。`/data/secrets.json` 保存自动生成的 `SESSION_SECRET`、`IMG_PROXY_SIGN_SECRET` 和 `RADAR_MASTER_KEY`，随 `data` 数据卷持久化；环境变量可以覆盖它们，但一般不需要。

`SITE_URL` 和 `EGRESS_PROXY_URL` 环境变量仅作为本地开发或自动化的启动兜底；后台保存的值优先，Docker 部署不需要设置。
`ADMIN_PASSWORD` 如果包含 `$`，Compose 会做变量替换，请写成 `$$`。

修改 `docker-compose.yml` 后执行：

```bash
docker compose up -d
```

### 配置站点地址与出网代理

站点地址和出网代理都在后台「站点与网络」里配置，不需要写进 compose，也不需要重启容器。容器里的 `127.0.0.1` 指容器自身，不是宿主机，所以代理运行在宿主机时，请填宿主机的局域网 IP：

```text
http://192.168.1.50:7890
```

把 `192.168.1.50` 换成树莓派/服务器的局域网 IP。代理软件需要监听 `0.0.0.0`（或允许 Docker 网段访问），不能只绑定 `127.0.0.1`。也可以填局域网内其他机器的代理地址。模型 API 请求使用后台配置的地址，不走出网代理。保存后 API 和 worker 会立即读取新设置。

## 3. 模型 API 与后台

登录 `/admin` 后：

1. 在「模型 API」填写服务商备注、Base URL、模型名称和 API Key，点击「保存并测试」即可加密保存并验证连接。
2. Base URL 填 OpenAI 兼容接口的根路径，例如 `https://api.deepseek.com/v1` 或 `https://dashscope.aliyuncs.com/compatible-mode/v1`，程序会请求其下的 `/chat/completions`。
3. API Key 使用 AES-256-GCM 加密保存到数据库，页面和接口只返回脱敏值；保存时留空表示沿用旧密钥。
4. 在「研究方向」按需新增、修改、停用或删除方向；留空表示按市场营销学整体判断，不会在代码里写死。
5. 在「筛选与展示」调整最低入选分数、学术优先、产业与政策开关、征稿排除开关，以及作者、期刊、阶段、DOI、原标题、原摘要、PDF、卷期页码的公开展示。
6. 在「站点与网络」设置站点地址，并按需填写抓海外期刊所需的 HTTP 代理；留空表示直连。
7. 在「信源」通过 ISSN 添加国际期刊（经 Crossref 抓取），或添加中文期刊/机构 RSS；可修改名称、期刊、来源类型、发表阶段、作者/摘要 CSS 选择器和抓取间隔。

自动生成的 `RADAR_MASTER_KEY` 保存在 `/data/secrets.json`，备份数据库时请一并备份 `data` 卷；否则已保存的模型 API Key 无法解密，需要在后台重新填写。需要独立文件时也可以用 `RADAR_MASTER_KEY_FILE` 覆盖。不要把模型密钥写进公开仓库或聊天记录。

## 4. 出刊与抓取节奏

- 所有定时任务按 `Asia/Shanghai` 计算。
- 日报每天北京时间 `08:00` 生成，覆盖此前 24 小时。
- 周报每周一北京时间 `09:00` 生成，汇总上一自然周。
- 只生成日报与周报，不提供月报。
- 应用容器内的 worker 每半小时检查一次到期报告，停机或失败后会自动补刊；已生成的期次不会自动重写，除非后台手动触发生成。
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

项目不内置 Caddy/Nginx，也不自动申请证书。把域名解析到服务器后，用你已有的反向代理指向 `127.0.0.1:3000`，然后在后台「站点与网络」把站点地址改成最终公开地址，例如 `https://radar.example.com`，保存即可生效，不需要重启容器。如果希望端口只对本机反向代理开放，可把 compose 的 `ports` 改成 `"127.0.0.1:3000:3000"`。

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

- 后台「站点与网络」里的站点地址必须与读者访问的协议和域名一致。使用 HTTPS 时，后台会话 Cookie 会自动带 `Secure`。
- 不要给 `/admin`、`/api/radar/admin/*` 或登录接口配置共享缓存。
- 公开页面、RSS 和 API 会返回自己的 `Cache-Control`、`ETag` 和压缩信息；若使用 CDN，请遵循这些响应头，不要设置更长的过期时间或离线返回过期内容。
- 若公开站点流量较大，可在反向代理层对 `/api/v1/*`、`/feed*` 做限流；程序自身也会返回 `429` 和 `Retry-After`。

## 7. 树莓派与多架构镜像

`.github/workflows/docker.yml` 每次推送都会构建 `linux/amd64` 与 `linux/arm64` 两个架构，并推送到：

```text
ghcr.io/axinhouzilaoyue/marketing-research-radar:latest
```

树莓派 4/5 使用 64 位系统（`uname -m` 显示 `aarch64`）时，`docker compose pull` 会自动拉取 arm64 版本；普通 x86 服务器拉取 amd64 版本。不需要在树莓派上编译，也不需要修改 `docker-compose.yml` 里的镜像配置。

本仓库和镜像包为公开状态，通常不需要登录 GHCR；如果以后改成私有，先在服务器执行一次 `docker login ghcr.io`，或把容器包可见性改回 Public。

低配置设备的建议：

- 只运行一份应用容器；应用容器内已固定运行一个 worker，不要再额外启动副本。
- 期刊抓取间隔保持 6–24 小时，不要设成几分钟。
- 优先关闭暂时不看的信源，或把 `COLLECT_ENABLED` / `MODEL_CALLS_ENABLED` 设为 `false` 暂停抓取和模型调用。
- 镜像已默认设置 `NODE_OPTIONS=--max-old-space-size=384` 和 `DATABASE_POOL_MAX=6`，适配 2GB 以上的 64 位设备。

## 8. 备份与恢复

需要备份两部分：PostgreSQL 和 `data` 数据卷（包含自动生成的密钥、上传的图片、本地缓存与临时文件）。由于内部密钥在 `data` 卷里，数据库和 `data` 卷应尽量成对备份、成对恢复。

手动导出数据库：

```bash
mkdir -p backups
docker compose exec -T postgres pg_dump -U mrr -d mrr | gzip > backups/mrr-db-$(date +%F).sql.gz
```

备份 `data` 卷（卷名取决于 Dockge 的 stack 名，可用 `docker volume ls` 确认，通常是 `<stack名>_data`）：

```bash
docker run --rm \
  -v marketing-research-radar_data:/data \
  -v "$PWD/backups":/backup alpine \
  tar czf /backup/mrr-data-$(date +%F).tar.gz -C /data .
```

恢复时先停止应用：

```bash
docker compose stop app
```

把 `.sql.gz` 恢复到 PostgreSQL，把 `data` 压缩包恢复到对应数据卷，再执行 `docker compose up -d`。不要在没有备份的情况下执行 `docker compose down -v`，它会删除数据库卷和数据卷。

## 9. 更新

```bash
mkdir -p backups
docker compose exec -T postgres pg_dump -U mrr -d mrr | gzip > backups/mrr-before-update-$(date +%F).sql.gz
docker compose pull
docker compose up -d
```

代码推送后，等 GitHub Actions 的 **Build and publish Docker image** 完成，再执行上面的拉取命令。`docker-compose.yml` 设置了 `pull_policy: always`，会使用刚构建好的 `latest` 镜像。应用容器启动时会自动执行数据库迁移和默认信源导入，然后启动 API 与 worker。升级后检查：

```bash
docker compose ps
docker compose logs --tail 100 app
curl -fsS https://radar.example.com/api/health
```

## 10. 常见问题

- **忘记后台密码或登录失败**：在 `docker-compose.yml` 的 `app.environment` 中修改 `ADMIN_PASSWORD`，然后执行 `docker compose up -d` 重新创建容器。
- **抓取正常但内容不显示**：镜像默认开启抓取和模型调用；如果 `docker-compose.yml` 里覆盖成了 `false`，改回 `true`。同时检查后台「模型 API」是否已保存并测试通过，以及「研究方向」和「筛选与展示」是否符合预期。
- **中文期刊缺作者**：在「信源」编辑对应 RSS 或网页列表信源，填写作者 CSS 选择器（RSS 从文章页读取；网页列表先读列表页，缺失时再读文章页）；没有作者或期刊元数据的期刊论文按规则不会进入推荐。
- **论文没有摘要**：先在后台「信源」确认该信源最近一次抓取成功。Crossref 本身经常没有摘要，程序会自动用 OpenAlex 补；若 OpenAlex 也没有，就只能按标题等已有信息做轻量判断，不会抓取出版社全文。配置 `OPENALEX_API_KEY` 可以提高补全额度。
- **Docker 抓取海外期刊超时**：到后台「站点与网络」检查代理地址是否写成了容器内的 `127.0.0.1`，应改为宿主机局域网 IP（例如 `http://192.168.1.50:7890`），并确认代理软件监听 `0.0.0.0`。
- **图片或外部链接无法打开**：点击“原文”直接访问期刊/DOI 页面；站点不缓存论文 PDF，也不绕过出版商的访问控制。
- **RSS 没有新内容**：确认后台「站点与网络」里的站点地址正确（不是 `http://localhost:3000`）、应用容器日志中的 worker 正常运行，并查看 `/feed.xml`、`/feed/daily.xml`、`/feed/weekly.xml`。日报在 08:00、周报在周一 09:00 后才可能生成新一期。
- **模型 API Key 无法解密**：确认 `data` 卷里的 `/data/secrets.json` 没有丢失；如果 `RADAR_MASTER_KEY` 变了，进入 `/admin` 的「模型 API」重新填写 API Key 即可，不需要清空数据库。
