// Marketing Research Radar's academic taxonomy. Categories are stored on publications and appear in category
// filters, RSS category feeds and report sections, so their keys are kept stable once used.

export const CATEGORIES = [
  {
    key: "research",
    tagColor: "indigo",
    label: "研究论文",
    feedLabel: "研究论文",
    section: "研究论文",
    guide: "以实证、实验、田野、案例或计算研究回答营销问题的原创论文。",
  },
  {
    key: "review",
    tagColor: "turquoise",
    label: "综述与元分析",
    feedLabel: "综述与元分析",
    section: "综述与方法",
    guide: "系统综述、文献计量、元分析、研究议程与领域回顾。",
  },
  {
    key: "methods",
    tagColor: "green",
    label: "方法与测量",
    feedLabel: "方法与测量",
    section: "综述与方法",
    guide: "营销模型、因果识别、机器学习、量表开发、测量与数据方法论文。",
  },
  {
    key: "theory",
    tagColor: "purple",
    label: "理论与观点",
    feedLabel: "理论与观点",
    section: "理论与观点",
    guide: "概念论文、理论建构、研究评论、编辑展望和有明确学术论证的争议文章。",
  },
  {
    key: "industry",
    tagColor: "orange",
    label: "产业与政策",
    feedLabel: "产业与政策",
    section: "产业与政策",
    guide: "有研究价值或数据支撑的营销行业报告、监管政策、平台规则与市场变化；纯公关稿不收录。",
  },
] as const satisfies ReadonlyArray<{ key: string; tagColor: string; label: string; feedLabel?: string; section: string; guide: string; commentary?: true }>;

/** No headline release metric in an academic research radar. */
export const RELEASE: { category: string; tag: string; unit: string } | null = null;

/** Generic terms that report writers may use without grounding them in a cited paper. */
export const PLAIN_TERMS: readonly string[] = ["ai", "doi", "rss", "journal", "marketing", "research"];

/** Kept for the shared editorial vocabulary; the radar pipeline uses its own compact output schema. */
export const ITEM_TYPES = ["empirical_research", "review_meta", "methods_measurement", "theory_conceptual", "industry_policy", "other"] as const;

export const CATEGORY_TAGS = ["研究论文", "综述/元分析", "方法/测量", "理论/观点", "产业/政策", "其他"] as const;

export const TOPIC_TAGS = [
  "消费者行为", "品牌", "定价", "数字营销", "广告", "渠道与零售", "营销模型", "服务营销", "国际营销", "营销战略", "AI与营销", "公共政策",
] as const;

export const ENTITY_TAGS = [
  "Journal of Marketing", "Journal of Marketing Research", "Marketing Science", "Journal of Consumer Research",
  "管理世界", "南开管理评论", "外国经济与管理",
] as const;

export const TAG_SYNONYMS: Readonly<Record<string, string>> = {
  消费者: "消费者行为",
  consumer: "消费者行为",
  branding: "品牌",
  pricing: "定价",
  advertising: "广告",
  retail: "渠道与零售",
  retailing: "渠道与零售",
  "digital marketing": "数字营销",
  "ai marketing": "AI与营销",
  "artificial intelligence": "AI与营销",
};

export const TAG_DISPLAY: Readonly<Record<string, string | null>> = {
  "综述/元分析": "综述与元分析",
  "方法/测量": "方法与测量",
  "理论/观点": "理论与观点",
  "产业/政策": "产业与政策",
};

/** No company entities are hardcoded; research directions are configured in the admin instead. */
export const ENTITIES: Record<string, { name: string; displayTag: string | null; aliases: string[]; orgNames?: string[]; otherNames?: string[]; ownerOnly?: true }> = {};

export const IDENTITY_LEXICON: ReadonlyArray<{ id: string; name: string; patterns: RegExp[] }> = [];

export const PUBLISHER_DOMAINS: ReadonlyArray<{ entityId: string; domains: readonly string[] }> = [];

export const IDENTITY_CONTEXT_ALIASES: ReadonlyArray<{ entityId: string; pattern: RegExp }> = [];

export const GROUPING_PACK = {
  entities: [],
  productFamilies: [],
  hostSurfaces: [],
  benchmarks: [],
  researchOrgs: [],
  rollingUrlPrefixes: [],
} as const;
