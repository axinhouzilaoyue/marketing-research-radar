# 架构

Marketing Research Radar 是一个轻量的个人学术雷达，只保留论文采集、筛选、中文呈现、报告和公开订阅这条主链路。

```mermaid
flowchart LR
  S["信源<br/>Crossref 期刊 · 中文期刊 RSS / 网页 / 公开接口 · 少量行业 RSS"] --> C["采集<br/>元数据 · 判重 · 摘要 / 原文链接"]
  C --> A["论文分析<br/>一次模型调用<br/>相关性 · 分数 · 中文标题摘要 · 方向标签"]
  A --> P["公开读取层<br/>publication/"]
  P --> W["网页与 RSS"]
  P --> O["REST API · Agent Markdown"]
  P --> R["每日日报 · 周一 09:00 周报"]
  P --> D["研究方向汇总与 RSS"]
```

## 运行角色

| 进程 | 位置 | 做什么 |
|---|---|---|
| api | `apps/api/` | Fastify，提供网页 SSR、REST API、RSS、公开研究方向接口与管理后台接口 |
| worker | `apps/worker/` | 定时抓取信源、调用模型分析论文、发布内容、生成日报和周报 |
| postgres | PostgreSQL | 必需；保存信源、文章、分析结果、公开内容、报告、任务队列和后台设置 |

生产环境只有 API 和 worker 两个 Node 进程，由同一个应用容器启动（`scripts/start.ts` 负责迁移、默认信源导入和进程管理），API 直接托管 `apps/web` 的构建产物；不需要单独的 web 服务。

## 核心目录

| 位置 | 内容 |
|---|---|
| `site/` | 站名、文案、出刊时间、品牌、使用规则与隐私说明、固定公开文件 |
| `industry/` | 营销研究分类、默认信源、研究方向同义词、选择规则常量 |
| `modules/radar/` | 后台鉴权与页面、研究方向页面和接口、模型 API 配置 |
| `packages/backend/src/radar/` | 论文元数据、单次模型分析、研究方向聚合、后台设置与加密 |
| `packages/backend/src/sources/` | RSS、Crossref JSON 列表、网页列表等抓取器 |
| `packages/backend/src/publication/` | 所有公开出口共用的读取层 |
| `packages/backend/src/reports/` | 日报和周报编排 |
| `apps/web/app/` | React Router 页面与组件 |
| `database/migrations/` | 数据库迁移 |

## 设计约束

- **简单**：论文主流程只调用一次模型，同时生成相关性、分数、中文标题摘要和方向标签；只保留论文抓取、筛选、日报/周报、研究方向与备份。
- **学术优先**：默认按 `journal_list_2026.csv` 配置 44 本国际期刊（42 本默认启用、2 本备选默认关闭）、9 本中文期刊和 1 个 AMA 行业补充源；期刊论文缺少作者或期刊信息时不进入推荐，征稿/特刊/会议公告默认排除。
- **方向可配置**：`/admin` 的“研究方向”可随时增删改停用；留空时由模型按营销学整体视角生成方向标签。研究方向页只聚合已入选论文的标签，不再调用模型。
- **元数据可修改、可控制展示**：作者、期刊、阶段、DOI、卷期页码、PDF、原标题和原摘要保存在 `articles.paper_meta`；后台“筛选与展示”控制公开网页、RSS、Markdown 和 API 是否展示这些字段，原文链接始终保留。
- **摘要补全**：Crossref 缺摘要时按 DOI 批量查 OpenAlex，补全后的摘要写入 `excerpt` 与 `paper_meta.originalAbstract`；后续重抓不会覆盖已有摘要。
- **公开展示匿名**：网页、RSS 和 API 都不需要登录；后台 `/admin` 和管理接口需要密码会话。
- **密钥不进入前端**：模型 API Key 使用 `RADAR_MASTER_KEY` 以 AES-256-GCM 加密写入数据库，管理接口只返回脱敏值；容器部署时内部密钥自动生成并保存到 `/data/secrets.json`，`.env` 被 `.dockerignore` 排除，不会进入镜像。
- **运行配置可在后台修改**：站点地址、出网代理等运行设置保存在数据库，由后台「站点与网络」管理，变更后通过 PostgreSQL NOTIFY 让 API 与 worker 立即生效。
- **低配置友好**：分析并发为 2，Gzip/ETag 缓存公开响应；Crossref 全局串行且约 1 秒间隔，429 按 `Retry-After` 退避；没有摘要的国际期刊论文只做标题级轻量判断，不逐个请求出版社页面；Compose 默认 Node 堆 384 MB、数据库连接池 6。
- **不漏看核心期刊**：核心期刊论文（规则排除的征稿/内容拒绝除外）不会被模型低分隐藏；`/all` 最多翻最近 20,000 条，站内搜索会匹配全部已收录内容（结果最多翻 20,000 条），`/feed/all.xml` 保留最近 7 天最多 200 条，`mode=all` 接口支持 7 天/24 小时窗口。模型分数只决定是否进入首页、日报和周报精选。
- **公开读取统一**：所有公开出口从 `packages/backend/src/publication/` 和模块公开路由读取，页面打开不触发模型调用。

## 定时任务

所有 cron 按北京时间（`Asia/Shanghai`）执行，由 worker 内的轻量调度器驱动：

- `sources.schedule`：按信源间隔抓取。
- `content.sweep`：处理待分析或重试中的文章。
- `reports.compose`：每半小时检查一次；每天 08:00 生成日报，周一 09:00 生成周报；停机或失败后自动补刊。
- `ops.recover`、`ops.retention`、`ops.backup`：恢复中断任务、清理过期数据、可选备份。

抓取上，首次导入按信源的 `initialBackfillMonths` 回填且不设篇数上限（Crossref 每轮最多 10 页/1000 条，CQVIP 按月份跨期读取），后续 Crossref 轮询回看 14 天。MCP、反馈页、飞书/钉钉推送、模型预算保护、IndexNow/百度推送及热点/事件/月报等旧引擎路由均已移除。

## 对外出口

| 地址 | 内容 |
|---|---|
| `/` `/all` `/directions` | 精选、全部论文、研究方向 |
| `/daily` `/weekly` | 日报与周报 |
| `/feed.xml` `/feed/all.xml` `/feed/directions.xml` `/feed/daily.xml` `/feed/weekly.xml` | RSS |
| `/api/v1/items` `/api/radar/public/directions` | 公开 JSON |
| `/api/v1/agent` `/api/v1/agent/directions` | 给 Agent 的中文 Markdown |
| `/llms.txt` `/sitemap.xml` `/robots.txt` `/openapi-v1.json` | 机器可读说明与站点发现文件 |

## 数据库迁移

已经发布的迁移不能修改。新增迁移放在 `database/migrations/`，文件名按完整路径排序执行；从 `0055` 起，每个文件只放一条可在线执行的语句。新增列优先使用可空列，避免发布时长时间锁表。

## 构建与部署

- 推送代码后，`.github/workflows/docker.yml` 自动构建 `linux/amd64` 和 `linux/arm64` 镜像并推送到 GHCR。
- 服务器执行 `docker compose pull && docker compose up -d` 即可更新，不需要本地打包镜像。
- Compose 只包含 PostgreSQL 与应用容器；应用容器启动时自动执行数据库迁移、默认信源导入，并同时启动 API 与 worker 两个进程。
- 内部密钥首次启动自动生成到 `/data/secrets.json`，随 `data` 数据卷持久化；备份和恢复时需与 PostgreSQL 一起保存。
