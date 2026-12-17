# 行业包

这里保存市场营销研究雷达的分类、默认信源、方向同义词和选择常量。日常调整优先在 `/admin` 完成；代码级定制见 [配置与定制](../docs/customize.md)。

| 文件 | 内容 |
|---|---|
| `taxonomy.ts` | 论文分类、标签、方向同义词和通用词 |
| `sources.json` | 首次启动导入的 54 个默认信源条目（52 个默认启用，2 本备选期刊默认关闭） |
| `prompts/` | 周报的总述与栏目导读提示词；论文分析提示词在 `packages/backend/src/radar/analyze.ts` |
| `selection.ts` | “全部论文”的浏览分数下限 `browseFloor` |

默认期刊来自项目根目录的 [`journal_list_2026.csv`](../journal_list_2026.csv)。国际期刊在 `sources.json` 中使用 `crossref-journal` 预设，由 `scripts/seed.ts` 在首次导入时展开成完整的 Crossref 采集配置；中文期刊保留各自的 RSS、网页列表或公开接口配置。
