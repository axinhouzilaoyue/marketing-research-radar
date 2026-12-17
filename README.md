# Marketing Research Radar

一个面向市场营销学研究者的个人学术雷达：自动跟踪国际营销及相关领域期刊、中文管理与心理学期刊和少量行业动态，用中文筛选每天值得打开的研究论文，并通过网页和 RSS 公开呈现。

它不是文献综述或深度解读工具。每天只做三件事：找到新材料、判断是否值得看、用中文说清楚它研究了什么，并始终保留原文链接。

## 主要特点

- **学术优先**：国际期刊为主，同时支持中文期刊；没有作者或期刊信息的期刊论文不会进入推荐，征稿启事、特刊/专刊公告、会议通知默认排除。
- **研究方向可后期配置**：不把研究方向写死在代码里。后台可以新增、修改、停用或删除方向，保存后对后续分析生效；需要回看旧材料时可手动重新评估。
- **摘要补全**：优先使用 Crossref 返回的摘要；少数出版方没有提交摘要的论文，按 DOI 从 OpenAlex 批量补全，补到的摘要会持续保留。
- **中文呈现**：论文标题、摘要和推荐理由由 OpenAI 兼容模型生成中文版本；原标题、原摘要、期刊、作者、DOI、PDF、卷期页码可按需显示。
- **公开阅读**：网页和 RSS 无需登录；RSS 包括精选、全部近期内容、日报、周报和分类订阅。
- **固定出刊**：北京时间每天 08:00 生成日报，每周一 09:00 生成周报；不生成月报。
- **轻量部署**：每篇材料只调用一次模型，不启用向量聚类、事件归并和全文翻译等重任务；单个 worker 进程加一个 PostgreSQL 容器即可运行，镜像同时支持 `linux/amd64` 与 `linux/arm64`。
- **后台配置简单**：密码登录后，可在网页里管理研究方向、筛选规则、展示字段、信源和模型 API。模型 API Key 使用 `RADAR_MASTER_KEY` 以 AES-256-GCM 加密保存，页面只显示脱敏值，日志和公开接口不会包含密钥。
- **明确不做**：不包含 MCP、模型预算限制、飞书/钉钉推送或反馈页，也不会默认向邮箱、微信等渠道主动推送；每日更新的默认出口是网页和 RSS。

## 默认信源

默认信源按项目根目录的 `journal_list_2026.csv` 配置。首次启动会写入 54 个条目，其中 52 个默认启用，之后都可以在后台修改、停用或启用：

- 44 本国际期刊：通过 Crossref 读取标题、作者、期刊、DOI、卷期页码、摘要和 PDF 链接；其中 42 本主清单期刊默认启用，2 本备选期刊（Journal of Consumer Behaviour、International Journal of Advertising）保留但默认关闭。
- 9 本中文期刊：《南开管理评论》《心理学报》《营销科学学报》《管理世界》《管理科学学报》《管理评论》《外国经济与管理》《心理科学进展》《心理科学》。通过官网 RSS、期刊文章列表或公开 OA 接口读取标题、作者、日期、摘要和原文链接。
- 1 个行业补充源：American Marketing Association。

期刊清单中的“追踪方式”只用于设置默认抓取节奏和首次回填量，不会限制后续推荐；研究方向仍然不写死，可随时在后台调整。

## 抓取与每日推荐策略

- **首次导入**：按信源的回填窗口读取历史内容（国际期刊默认近 1 个月，中文期刊 3–12 个月），不再限制“只取 2–4 篇”；《营销科学学报》按配置的 6 个月跨期回填。Crossref 每轮最多翻 10 页（1000 条），公共接口约每秒 1 次请求，遇到 429 按 `Retry-After` 退避。
- **后续轮询**：国际期刊每次回看最近 14 天，只新增未见过的论文，并更新已收录论文的元数据；中文期刊按各自的 RSS、网页列表或公开接口抓取，配置了单轮详情页上限（`maxFetches`），未读完的条目会在后续轮次补全。
- **每日推荐**：每篇论文只调用一次模型，输出相关性、0–100 分、中文标题、中文摘要、推荐理由和方向标签。满足“相关且分数达到后台最低分（默认 60，开启学术优先时对非期刊提高门槛）”的论文进入精选。
- **日报与周报**：日报每天北京时间 08:00 汇总过去 24 小时的全部精选；周报每周一 09:00 从当周日报中挑选重点。
- **不漏看保障**：核心期刊论文即使模型评分较低或未入选，也不会被模型低分隐藏：`/all` 最多翻最近 20,000 条，站内搜索会匹配全部已收录内容（结果最多翻 20,000 条）；`/feed/all.xml` 保留最近 7 天最多 200 条，`api/v1/items?mode=all` 支持 7 天/24 小时窗口；征稿启事等规则排除项除外。首页和日报仍只展示模型精选，避免低质量内容干扰推荐。
- **无摘要论文**：优先用 Crossref 摘要，缺失时按 DOI 批量查 OpenAlex；两者都没有时只依据标题、作者、期刊等已有信息轻量判断，不抓取出版社页面。

## 自动构建镜像

仓库内置 GitHub Actions 工作流 `.github/workflows/docker.yml`。每次推送到 `main`、推送 `v*` 标签或手动触发，都会自动构建 `linux/amd64` 和 `linux/arm64` 镜像并推送到 GitHub Container Registry：

```text
ghcr.io/<GitHub用户名>/<仓库名>:latest
```

GitHub Actions 构建完成后，直接拉取即可，不需要在本机或树莓派上执行 `docker build` / `docker compose build`。树莓派使用 64 位系统时，Docker 会自动选择 `linux/arm64`。

第一次推送后，如果镜像包是私有的而服务器没有登录 GHCR，可以到 GitHub 仓库的 **Packages** 页面把容器包可见性改为 **Public**；或者保持私有，在服务器执行一次 `docker login ghcr.io`。

## 快速开始

服务器只需要 Docker 和 Docker Compose v2，不需要安装 Node.js，也不需要本地打包镜像。

```bash
git clone <你的仓库地址> marketing-research-radar
cd marketing-research-radar

docker run --rm --user "$(id -u):$(id -g)" -v "$PWD":/app -w /app \
  node:24-trixie-slim node scripts/init-env.ts \
  --image ghcr.io/<GitHub用户名>/marketing-research-radar:latest

docker compose pull
docker compose up -d
```

打开 `http://localhost:3000`。管理后台在 `http://localhost:3000/admin`，登录密码在 `.env` 的 `ADMIN_PASSWORD` 中（`init-env` 会随机生成）。部署到服务器后，把 `.env` 里的 `SITE_URL` 改成实际访问地址；如果生成 `.env` 时没有传 `--image`，再补填 `MRR_IMAGE`。

也可以生成配置时直接填入模型 API Key：

```bash
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD":/app -w /app \
  node:24-trixie-slim node scripts/init-env.ts \
  --image ghcr.io/<GitHub用户名>/marketing-research-radar:latest \
  --llm-key <你的模型 API Key>
```

模型地址和模型名默认指向 DeepSeek；使用其他 OpenAI 兼容服务时，修改 `.env` 里的 `LLM_BASE_URL`、`LLM_MODEL`，或启动后进入后台「模型 API」填写。模型可以随时在后台修改，点击「保存并测试」即可加密保存并验证连接。

首次启动后，`setup` 会执行数据库迁移并导入默认信源；`api` 同时提供网页、REST API 和 RSS，`worker` 负责抓取、分析和定时报告。`.env` 中的 `MRR_IMAGE` 必须是实际镜像地址。

项目必须使用 PostgreSQL；Compose 已内置 PostgreSQL 17 容器，不对公网开放端口，不需要另外安装或购买数据库。

## 后台使用

登录 `/admin` 后：

| 页面 | 可以做什么 |
|---|---|
| 总览 | 查看信源、材料、精选、日报/周报数量与最近运行记录 |
| 研究方向 | 新增、修改、停用或删除研究方向；留空时按市场营销学整体判断。可手动重新评估最近材料 |
| 筛选与展示 | 调整最低分、学术优先、是否纳入产业与政策、是否排除征稿；控制作者、期刊、阶段、DOI、原标题、原摘要、PDF、卷期页码的公开展示 |
| 信源 | 搜索并按启用状态、国际期刊、中文期刊或备选筛选；通过 ISSN 添加国际期刊（Crossref），或添加 RSS；修改名称、期刊、类型、发表阶段、作者/摘要选择器和抓取间隔；暂停、启用或立即抓取 |
| 模型 API | 填写服务商、Base URL、模型名、API Key、温度、最大输出、超时、JSON 模式和额外请求参数；测试连接 |
| 站务与 RSS | 查看站点地址、北京时间排程和 RSS 地址，补齐到期报告 |

展示字段会同时作用于公开网页、RSS、Markdown 导出和公开 API；原文链接始终保留。后台里的模型 API Key 只显示脱敏值，留空保存表示沿用现有密钥。

## RSS 与接口

| 地址 | 内容 |
|---|---|
| `/feed.xml` | 最新精选论文与动态 |
| `/feed/all.xml` | 最近 7 天全部公开内容（最多 200 条） |
| `/feed/directions.xml` | 近期活跃与新出现的营销研究方向 |
| `/feed/daily.xml` | 日报 |
| `/feed/weekly.xml` | 周报 |
| `/api/v1/items` | 公开 JSON 列表 |
| `/api/radar/public/directions` | 研究方向 JSON（近 7 天/30 天论文数、新方向） |
| `/api/site/timeline` | 网页列表数据 |
| `/api/radar/public/display` | 当前公开展示字段 |
| `/api/v1/agent` | 给 Agent 使用的中文 Markdown 说明 |
| `/api/v1/agent/directions` | 研究方向中文 Markdown |
| `/openapi-v1.json` | OpenAPI 3.1 定义 |

网页端还提供 `/directions`：按论文方向标签自动汇总近期活跃方向，并标出已有足够历史时新出现的方向，每张卡片都能打开最新论文和直达原文链接。

公开访问不需要注册或 API Key；这些入口不会读取或写入读者登录状态。

## 配置说明

核心环境变量都在 `.env.example` 中：

| 变量 | 说明 |
|---|---|
| `MRR_IMAGE` | GitHub Actions 构建出的镜像地址，例如 `ghcr.io/<GitHub用户名>/marketing-research-radar:latest` |
| `SITE_URL` | 对外访问地址，用于生成 RSS、原文跳转和分享链接；部署到服务器时改成实际域名 |
| `ADMIN_PASSWORD` | 后台登录密码；修改后旧会话失效 |
| `SESSION_SECRET` | 后台会话签名密钥，至少 16 位随机字符 |
| `RADAR_MASTER_KEY` | 模型 API Key 的加密主密钥，必须是 32 字节（64 位十六进制或 Base64）；务必备份 |
| `IMG_PROXY_SIGN_SECRET` | 生产环境启动必填的图片签名密钥 |
| `POSTGRES_PASSWORD` | Docker 内置 PostgreSQL 密码 |
| `COLLECT_ENABLED` / `MODEL_CALLS_ENABLED` | 只认小写 `true`；关闭后不采集、不调用模型，便于调试 |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | 后台未保存模型配置时使用的环境变量兜底 |
| `EGRESS_PROXY_URL` | 可选：抓取海外期刊时的出网代理；Docker 内填 `http://host.docker.internal:7890`，不要填 `127.0.0.1` |
| `OPENALEX_API_KEY` | 可选：补全 Crossref 缺失摘要时使用的 OpenAlex API Key |
| `NODE_OPTIONS` | Docker 默认 `--max-old-space-size=384`，适配低内存设备 |

完整部署、反向代理、树莓派、备份和排障说明见 [部署文档](docs/deploy.md)。

## 更新部署

修改代码并推送到 GitHub 后，等 GitHub Actions 中的 **Build and publish Docker image** 变为绿色，在服务器执行：

```bash
docker compose pull
docker compose up -d
```

Compose 配置了 `pull_policy: always`，会拉取新的 `latest` 镜像；`setup` 会先执行数据库迁移和默认信源导入，再启动 `api` 与 `worker`。树莓派使用 64 位系统（`aarch64`），会直接拉取 `linux/arm64` 版本；普通服务器使用 `linux/amd64` 版本。

## 许可与来源

代码使用 [MIT 许可证](LICENSE)。引擎基于一个 MIT 许可的开源项目改造，原项目版权与商标声明见 [NOTICE](NOTICE)；本站对外只使用 Marketing Research Radar 名称与视觉。上线前请根据实际部署主体、联系方式和所在地要求确认 `site/pages/` 中的使用规则与隐私说明。
