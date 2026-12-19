import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { RingMark } from "@aihot/site/brand/Logo.tsx";
import { pageMeta } from "@aihot/web/lib/seo";
import type {
  RadarAdminConfig, RadarAdminOverview, RadarAdminSourceRow, RadarAdminSources, RadarDirection,
  RadarDisplaySettings, RadarModelView, RadarNetworkSettings, RadarSelectionSettings,
} from "@aihot/contracts/radar";

export function meta() {
  return pageMeta({
    title: "管理后台",
    description: "Marketing Research Radar 管理后台",
    path: "/admin",
    noindex: true,
    nofollow: true,
  });
}

type Tab = "overview" | "directions" | "selection" | "sources" | "model" | "site";
type SourceType = "journal" | "conference" | "preprint" | "industry" | "policy" | "other";

interface SessionInfo {
  authenticated: boolean;
  adminConfigured: boolean;
}

interface ModelForm {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  temperature: number;
  maxTokens: number;
  timeoutSeconds: number;
  jsonMode: boolean;
  extraJson: string;
}

const TABS: Array<{ key: Tab; label: string }> = [
  { key: "overview", label: "总览" },
  { key: "directions", label: "研究方向" },
  { key: "selection", label: "筛选与展示" },
  { key: "sources", label: "信源" },
  { key: "model", label: "模型 API" },
  { key: "site", label: "站点与网络" },
];

const SOURCE_TYPE_LABEL: Record<SourceType, string> = {
  journal: "期刊论文",
  conference: "会议论文",
  preprint: "预印本",
  industry: "行业动态",
  policy: "政策报告",
  other: "其他",
};

const CATEGORY_LABEL: Record<string, string> = {
  research: "研究论文",
  review: "综述与元分析",
  methods: "方法与测量",
  theory: "理论与观点",
  industry: "产业与政策",
};

const inputClass = "w-full rounded-control border border-line bg-bg px-3 py-2 text-ui-label-lg text-ink outline-none transition-colors placeholder:text-ink-4 focus:border-accent disabled:opacity-60";
const btnPrimary = "inline-flex min-h-10 items-center justify-center rounded-control bg-ink px-4 text-ui-label font-semibold text-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";
const btnSecondary = "inline-flex min-h-10 items-center justify-center rounded-control border border-line bg-surface px-3.5 text-ui-label font-medium text-ink transition-colors hover:bg-bg-sunk disabled:cursor-not-allowed disabled:opacity-50";
const btnDanger = "inline-flex min-h-9 items-center justify-center rounded-control px-2.5 text-ui-caption-lg font-medium text-hot transition-colors hover:bg-hot/10 disabled:opacity-50";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/radar/admin${path}`, {
    credentials: "same-origin",
    ...init,
    headers: {
      "content-type": "application/json",
      "x-radar-request": "1",
      ...(init.headers ?? {}),
    },
  });
  let data: Record<string, unknown> = {};
  try {
    data = await res.json() as Record<string, unknown>;
  } catch {
    // Empty or non-JSON error response.
  }
  if (!res.ok) throw new Error(String(data.detail ?? data.error ?? `请求失败（${res.status}）`));
  return data as T;
}

function modelFormFrom(view: RadarModelView): ModelForm {
  return {
    provider: view.provider || "OpenAI 兼容",
    baseUrl: view.baseUrl || "https://api.deepseek.com/v1",
    model: view.model || "deepseek-chat",
    apiKey: "",
    temperature: view.temperature,
    maxTokens: view.maxTokens,
    timeoutSeconds: Math.max(10, Math.round(view.timeoutMs / 1000)),
    jsonMode: view.jsonMode,
    extraJson: view.extraJson,
  };
}

function Card({ title, description, children, actions }: { title: string; description?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-card border border-line bg-surface p-4 shadow-sm lg:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-ui-subheading-sm font-semibold text-ink">{title}</h2>
          {description && <p className="mt-1 max-w-3xl text-ui-caption-lg leading-relaxed text-ink-3">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1.5 block text-ui-label font-medium text-ink-2">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-ui-caption text-ink-4">{hint}</span>}
    </label>
  );
}

function CheckRow({ title, description, checked, onChange, disabled }: {
  title: string; description?: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-control border border-line-soft bg-bg px-3 py-2.5">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} className="mt-0.5 size-4 accent-[var(--accent)]" />
      <span className="min-w-0">
        <span className="block text-ui-label font-medium text-ink">{title}</span>
        {description && <span className="mt-0.5 block text-ui-caption leading-relaxed text-ink-3">{description}</span>}
      </span>
    </label>
  );
}

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-card border border-line bg-surface p-3.5">
      <div className="text-ui-caption text-ink-4">{label}</div>
      <div className="mt-1 text-2xl font-black tracking-tight text-ink">{value}</div>
      {hint && <div className="mt-1 text-ui-caption text-ink-3">{hint}</div>}
    </div>
  );
}

function Loading() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg text-ink">
      <div className="flex items-center gap-3 text-ui-label text-ink-3">
        <RingMark className="size-5 text-accent" spinning /> 正在加载…
      </div>
    </div>
  );
}

export default function RadarAdminPage() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [password, setPassword] = useState("");
  const [tab, setTab] = useState<Tab>("overview");
  const [config, setConfig] = useState<RadarAdminConfig | null>(null);
  const [overview, setOverview] = useState<RadarAdminOverview | null>(null);
  const [sources, setSources] = useState<RadarAdminSources | null>(null);
  const [directions, setDirections] = useState<RadarDirection[]>([]);
  const [selection, setSelection] = useState<RadarSelectionSettings | null>(null);
  const [display, setDisplay] = useState<RadarDisplaySettings | null>(null);
  const [network, setNetwork] = useState<RadarNetworkSettings | null>(null);
  const [modelForm, setModelForm] = useState<ModelForm | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingSource, setEditingSource] = useState<string | null>(null);
  const [sourceDraft, setSourceDraft] = useState({
    name: "", journal: "", stage: "", interval_minutes: 720, sourceType: "journal" as SourceType,
    authorSelector: "", summarySelector: "",
  });
  const [sourceQuery, setSourceQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<"all" | "enabled" | "international" | "chinese" | "alternative">("all");
  const [sourceMode, setSourceMode] = useState<"journal" | "rss">("journal");
  const [journalForm, setJournalForm] = useState({ name: "", issn: "", interval: 720 });
  const [rssForm, setRssForm] = useState({ name: "", url: "", journal: "", sourceType: "journal" as SourceType, stage: "正式发表", authorSelector: "", summarySelector: "", interval: 1440 });
  const [reeval, setReeval] = useState({ days: 7, limit: 30 });

  const loadData = useCallback(async () => {
    const [nextConfig, nextOverview, nextSources] = await Promise.all([
      api<RadarAdminConfig>("/config"),
      api<RadarAdminOverview>("/overview"),
      api<RadarAdminSources>("/sources"),
    ]);
    setConfig(nextConfig);
    setOverview(nextOverview);
    setSources(nextSources);
    setDirections(nextConfig.directions);
    setSelection(nextConfig.selection);
    setDisplay(nextConfig.display);
    setNetwork(nextConfig.network);
    setModelForm(modelFormFrom(nextConfig.model));
  }, []);

  useEffect(() => {
    api<SessionInfo>("/session")
      .then((info) => {
        setSession(info);
        if (info.authenticated) void loadData().catch((err) => setError(messageOf(err)));
      })
      .catch((err) => setError(messageOf(err)));
  }, [loadData]);

  const run = async (label: string, task: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      await task();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(null);
    }
  };

  const retryLoad = () => void run("load", loadData);

  const login = (event: FormEvent) => {
    event.preventDefault();
    void run("login", async () => {
      await api("/login", { method: "POST", body: JSON.stringify({ password }) });
      setPassword("");
      setSession({ authenticated: true, adminConfigured: true });
      await loadData();
    });
  };

  const logout = () => {
    void run("logout", async () => {
      await api("/logout", { method: "POST", body: "{}" });
      setSession({ authenticated: false, adminConfigured: session?.adminConfigured ?? true });
      setConfig(null);
      setOverview(null);
      setSources(null);
      setModelForm(null);
      setSelection(null);
      setDisplay(null);
      setNetwork(null);
      setDirections([]);
      setError(null);
      setNotice(null);
    });
  };

  if (!session) {
    if (!error) return <Loading />;
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg px-4 text-ink">
        <div className="w-full max-w-[440px] rounded-card border border-line bg-surface p-6 shadow-xl">
          <h1 className="text-xl font-black tracking-tight">管理后台暂时无法连接</h1>
          <p className="mt-2 text-ui-label leading-relaxed text-hot">{error}</p>
          <div className="mt-4 flex gap-2">
            <button type="button" onClick={() => window.location.reload()} className={btnPrimary}>重新加载</button>
            <a href="/" className={btnSecondary}>回到网站</a>
          </div>
        </div>
      </div>
    );
  }

  if (!session.authenticated) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg px-4 py-10 text-ink">
        <div className="w-full max-w-[440px] rounded-card border border-line bg-surface p-6 shadow-xl">
          <div className="flex items-center gap-2.5">
            <RingMark className="size-6 text-accent" />
            <span className="text-ui-caption font-semibold uppercase tracking-[0.14em] text-ink-4">Marketing Research Radar</span>
          </div>
          <h1 className="mt-4 text-2xl font-black tracking-tight">管理后台</h1>
          <p className="mt-2 text-ui-label-lg leading-relaxed text-ink-3">
            在这里配置研究方向、筛选门槛、信源与模型 API。公开网页和 RSS 不需要登录。
          </p>
          {error && <div className="mt-4 rounded-control border border-hot/30 bg-hot/10 px-3 py-2 text-ui-label text-hot">{error}</div>}
          {!session.adminConfigured ? (
            <div className="mt-5 space-y-3 rounded-control border border-line bg-bg p-4 text-ui-label leading-relaxed text-ink-2">
              <p className="font-semibold text-ink">后台密码尚未配置</p>
              <p>请在 <code className="rounded-control bg-bg-sunk px-1 py-0.5">docker-compose.yml</code> 的 <code className="rounded-control bg-bg-sunk px-1 py-0.5">app.environment</code> 中设置 <code className="rounded-control bg-bg-sunk px-1 py-0.5">ADMIN_PASSWORD</code>，再重启容器；密码不会随机生成。</p>
              <p>本地开发可在 <code className="rounded-control bg-bg-sunk px-1 py-0.5">.env</code> 中设置 <code className="rounded-control bg-bg-sunk px-1 py-0.5">ADMIN_PASSWORD</code> 和 <code className="rounded-control bg-bg-sunk px-1 py-0.5">SESSION_SECRET</code>；<code className="rounded-control bg-bg-sunk px-1 py-0.5">npm run init-env</code> 只生成内部密钥，后台密码需要自己填写。</p>
            </div>
          ) : (
            <form onSubmit={login} className="mt-5 space-y-3">
              <Field label="管理员密码">
                <input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className={inputClass} placeholder="输入 ADMIN_PASSWORD" required />
              </Field>
              <button type="submit" disabled={busy !== null} className={`${btnPrimary} w-full`}>
                {busy === "login" ? "正在验证…" : "登录"}
              </button>
            </form>
          )}
          <div className="mt-5 border-t border-line pt-3 text-ui-caption text-ink-4">
            <a href="/" className="hover:text-accent">← 回到网站</a>
          </div>
        </div>
      </div>
    );
  }

  if (!config || !overview || !sources || !selection || !display || !network || !modelForm) {
    if (error) {
      return (
        <div className="flex min-h-dvh items-center justify-center bg-bg px-4 text-ink">
          <div className="w-full max-w-[520px] rounded-card border border-line bg-surface p-6 shadow-xl">
            <h1 className="text-xl font-black tracking-tight">后台数据加载失败</h1>
            <p className="mt-2 text-ui-label leading-relaxed text-hot">{error}</p>
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={retryLoad} disabled={busy !== null} className={btnPrimary}>{busy === "load" ? "重试中…" : "重试"}</button>
              <button type="button" onClick={logout} disabled={busy !== null} className={btnSecondary}>退出登录</button>
            </div>
          </div>
        </div>
      );
    }
    return <Loading />;
  }

  const updateDirection = (index: number, patch: Partial<RadarDirection>) => {
    setDirections((current) => current.map((item, i) => i === index ? { ...item, ...patch } : item));
  };

  const addDirection = () => {
    setDirections((current) => [...current, {
      id: `direction-${Date.now().toString(36)}-${current.length + 1}`,
      name: "",
      description: "",
      keywords: "",
      enabled: true,
    }]);
  };

  const saveDirections = () => void run("directions", async () => {
    const input = directions.map((item) => ({ ...item, name: item.name.trim() })).filter((item) => item.name);
    const res = await api<{ directions: RadarDirection[] }>("/directions", { method: "PUT", body: JSON.stringify({ directions: input }) });
    setDirections(res.directions);
    setConfig((current) => current ? { ...current, directions: res.directions } : current);
    setNotice("研究方向已保存。之后抓取的新论文会按新方向判断；如需回看旧论文，可在“总览”里重新评估。");
  });

  const saveSelection = () => void run("selection", async () => {
    const res = await api<{ selection: RadarSelectionSettings }>("/selection", { method: "PUT", body: JSON.stringify(selection) });
    setSelection(res.selection);
    setConfig((current) => current ? { ...current, selection: res.selection } : current);
    setNotice("筛选规则已保存。");
  });

  const saveDisplay = () => void run("display", async () => {
    const res = await api<{ display: RadarDisplaySettings }>("/display", { method: "PUT", body: JSON.stringify(display) });
    setDisplay(res.display);
    setConfig((current) => current ? { ...current, display: res.display } : current);
    setNotice("展示字段已保存，刷新网页或 RSS 后生效。");
  });

  const saveNetwork = () => void run("network", async () => {
    const res = await api<{ network: RadarNetworkSettings }>("/network", { method: "PUT", body: JSON.stringify(network) });
    setNetwork(res.network);
    setConfig((current) => {
      if (!current) return current;
      const origin = res.network.siteUrl;
      return {
        ...current,
        network: res.network,
        site: {
          ...current.site,
          siteUrl: origin,
          rss: {
            selected: `${origin}/feed.xml`,
            all: `${origin}/feed/all.xml`,
            daily: `${origin}/feed/daily.xml`,
            weekly: `${origin}/feed/weekly.xml`,
            directions: `${origin}/feed/directions.xml`,
          },
        },
      };
    });
    setNotice("站点地址与出网代理已保存，链接和后续抓取立即生效。");
  });

  const persistModel = async () => {
    const res = await api<{ model: RadarModelView }>("/model", {
      method: "PUT",
      body: JSON.stringify({
        provider: modelForm.provider,
        baseUrl: modelForm.baseUrl,
        model: modelForm.model,
        ...(modelForm.apiKey.trim() ? { apiKey: modelForm.apiKey.trim() } : {}),
        temperature: modelForm.temperature,
        maxTokens: modelForm.maxTokens,
        timeoutMs: Math.round(modelForm.timeoutSeconds * 1000),
        jsonMode: modelForm.jsonMode,
        extraJson: modelForm.extraJson,
      }),
    });
    setModelForm(modelFormFrom(res.model));
    setConfig((current) => current ? { ...current, model: res.model } : current);
    setOverview((current) => current ? { ...current, model: res.model } : current);
    return res.model;
  };

  const saveModel = () => void run("model", async () => {
    await persistModel();
    setNotice("模型配置已加密保存。页面只显示脱敏后的密钥。");
  });

  const saveAndTestModel = () => void run("test-model", async () => {
    await persistModel();
    const res = await api<{ ok: true; model: string }>("/model/test", { method: "POST", body: "{}" });
    setNotice(`配置已保存，模型连接成功：${res.model}`);
  });

  const addJournal = (event: FormEvent) => {
    event.preventDefault();
    void run("add-journal", async () => {
      await api("/sources", {
        method: "POST",
        body: JSON.stringify({ type: "journal", name: journalForm.name, issn: journalForm.issn, intervalMinutes: journalForm.interval }),
      });
      setJournalForm({ name: "", issn: "", interval: 720 });
      await loadData();
      setNotice("期刊信源已添加（通过 Crossref 抓取）。首次抓取由 worker 在下一轮调度时执行，也可在列表里点“立即抓取”。");
    });
  };

  const addRss = (event: FormEvent) => {
    event.preventDefault();
    void run("add-rss", async () => {
      await api("/sources", {
        method: "POST",
        body: JSON.stringify({
          type: "rss",
          name: rssForm.name,
          url: rssForm.url,
          journal: rssForm.journal,
          sourceType: rssForm.sourceType,
          stage: rssForm.stage,
          authorSelector: rssForm.authorSelector,
          summarySelector: rssForm.summarySelector,
          intervalMinutes: rssForm.interval,
        }),
      });
      setRssForm({ name: "", url: "", journal: "", sourceType: "journal", stage: "正式发表", authorSelector: "", summarySelector: "", interval: 1440 });
      await loadData();
      setNotice("RSS 信源已添加。");
    });
  };

  const beginEditSource = (row: RadarAdminSourceRow) => {
    setEditingSource(row.id);
    setSourceDraft({
      name: row.name,
      journal: row.journal ?? "",
      stage: row.stage ?? "",
      interval_minutes: row.interval_minutes,
      sourceType: row.sourceType ?? (row.kind === "rss" || row.kind === "web_list" || row.kind === "json_list" ? "journal" : "industry"),
      authorSelector: row.authorSelector ?? "",
      summarySelector: row.summarySelector ?? "",
    });
  };

  const saveSource = (id: string, kind: string) => void run(`source-${id}`, async () => {
    const selectorSupported = kind === "rss" || kind === "web_list";
    await api(`/sources/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({
        name: sourceDraft.name,
        journal: sourceDraft.journal,
        stage: sourceDraft.stage,
        sourceType: sourceDraft.sourceType,
        interval_minutes: sourceDraft.interval_minutes,
        ...(selectorSupported ? {
          authorSelector: sourceDraft.authorSelector,
          summarySelector: sourceDraft.summarySelector,
        } : {}),
      }),
    });
    setEditingSource(null);
    await loadData();
    setNotice("信源信息已更新。");
  });

  const toggleSource = (row: RadarAdminSourceRow, enabled: boolean) => void run(`toggle-${row.id}`, async () => {
    await api(`/sources/${encodeURIComponent(row.id)}`, { method: "PATCH", body: JSON.stringify({ enabled }) });
    await loadData();
    setNotice(enabled ? "信源已启用。" : "信源已暂停。");
  });

  const fetchSource = (row: RadarAdminSourceRow) => void run(`fetch-${row.id}`, async () => {
    await api<{ jobId: string | null }>(`/sources/${encodeURIComponent(row.id)}/fetch`, { method: "POST", body: "{}" });
    await loadData();
    setNotice(`已把 ${row.name} 的抓取任务交给 worker，稍后刷新查看结果。`);
  });

  const reevaluate = () => void run("reevaluate", async () => {
    const res = await api<{ queued: number; days: number; limit: number }>("/actions/reevaluate", { method: "POST", body: JSON.stringify(reeval) });
    setNotice(`已排队重新评估最近 ${res.days} 天的 ${res.queued} 篇材料。`);
  });

  const compose = (target: "daily" | "weekly" | "due") => void run(`compose-${target}`, async () => {
    await api("/actions/compose", { method: "POST", body: JSON.stringify({ target }) });
    setNotice(target === "daily" ? "已排队重新生成最新一期日报，旧版本会保留为修订历史。" : target === "weekly" ? "已排队重新生成最新一期周报，旧版本会保留为修订历史。" : "已排队补齐缺失的到期报告。");
  });

  const modelConfigured = config.model.configured;
  const sourceTerm = sourceQuery.trim().toLowerCase();
  const visibleSources = sources.rows.filter((row) => {
    if (sourceFilter === "enabled" && !row.enabled) return false;
    if (sourceFilter === "international" && !row.tags.includes("国际期刊")) return false;
    if (sourceFilter === "chinese" && !row.tags.includes("中文期刊")) return false;
    if (sourceFilter === "alternative" && !row.tags.includes("备选")) return false;
    if (!sourceTerm) return true;
    return [row.name, row.id, row.journal ?? "", ...row.tags].some((value) => value.toLowerCase().includes(sourceTerm));
  });

  return (
    <div className="min-h-dvh bg-bg text-ink">
      <header className="sticky top-0 z-30 border-b border-line bg-surface/90 backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1120px] items-center gap-3 px-4 py-3">
          <RingMark className="size-6 shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-ui-label-lg font-semibold">Marketing Research Radar</div>
            <div className="text-ui-caption text-ink-4">管理后台</div>
          </div>
          <a href="/" className={btnSecondary}>查看网站</a>
          <button type="button" onClick={logout} disabled={busy !== null} className={btnSecondary}>退出</button>
        </div>
        <nav aria-label="后台导航" className="scrollbar-none mx-auto flex max-w-[1120px] gap-1 overflow-x-auto px-3 pb-2">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => { setTab(item.key); setError(null); setNotice(null); }}
              className={`min-h-9 shrink-0 rounded-full px-3.5 text-ui-label transition-colors ${tab === item.key ? "bg-ink font-semibold text-bg" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"}`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-[1120px] space-y-4 px-4 py-5 pb-14">
        {error && <div className="rounded-control border border-hot/30 bg-hot/10 px-4 py-3 text-ui-label text-hot">{error}</div>}
        {notice && <div className="rounded-control border border-accent/30 bg-accent/10 px-4 py-3 text-ui-label text-ink">{notice}</div>}

        {tab === "overview" && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Stat label="启用信源" value={`${overview.counts.sourcesEnabled}/${overview.counts.sources}`} hint={overview.counts.sourcesFailing ? `${overview.counts.sourcesFailing} 个异常` : "全部正常"} />
              <Stat label="24 小时新材料" value={overview.counts.articles24h} hint={`累计 ${overview.counts.articlesTotal}`} />
              <Stat label="待分析" value={overview.counts.articlesPending} hint={overview.counts.processingErrors ? `${overview.counts.processingErrors} 个错误` : "队列正常"} />
              <Stat label="已入选" value={overview.counts.selected} hint={`近 24 小时 +${overview.counts.selected24h}`} />
              <Stat label="已排除" value={overview.counts.articlesBlocked} hint="低相关或征稿公告" />
              <Stat label="报告" value={`${overview.counts.dailies}/${overview.counts.weeklies}`} hint="日报 / 周报" />
            </div>

            <div className="grid gap-4 lg:grid-cols-[1.2fr_0.8fr]">
              <Card title="最近入库与精选" description="按发布时间与入选状态展示最近 12 条记录。">
                {overview.recent.length === 0 ? (
                  <p className="text-ui-label text-ink-3">还没有内容。先在“信源”里添加期刊，或点“立即抓取”。</p>
                ) : (
                  <div className="divide-y divide-line-soft">
                    {overview.recent.map((item) => (
                      <div key={item.id} className="py-2.5 first:pt-0 last:pb-0">
                        <div className="flex items-start gap-2">
                          <a href={`/items/${item.id}`} className="min-w-0 flex-1 text-ui-label-lg font-medium leading-snug text-ink hover:text-accent">{item.title}</a>
                          {item.score !== null && <span className="shrink-0 rounded-full bg-bg-sunk px-2 py-0.5 text-ui-caption font-semibold text-ink-2">{Math.round(item.score)}</span>}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-2 text-ui-caption text-ink-4">
                          {item.journal && <span>{item.journal}</span>}
                          {item.category && <span>{CATEGORY_LABEL[item.category] ?? item.category}</span>}
                          {item.selected ? <span className="text-accent">已入选</span> : <span>未入选</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <div className="space-y-4">
                <Card title="快速操作" description="任务由 worker 异步执行，可稍后在下方运行记录查看结果。">
                  <div className="grid gap-2">
                    <div className="flex items-center gap-2">
                      <input type="number" min={1} max={90} value={reeval.days} onChange={(event) => setReeval((v) => ({ ...v, days: Number(event.target.value) || 1 }))} className={`${inputClass} w-20`} aria-label="重新评估天数" />
                      <span className="text-ui-label text-ink-3">天内</span>
                      <input type="number" min={1} max={100} value={reeval.limit} onChange={(event) => setReeval((v) => ({ ...v, limit: Number(event.target.value) || 1 }))} className={`${inputClass} w-20`} aria-label="重新评估条数" />
                      <span className="text-ui-label text-ink-3">篇</span>
                      <button type="button" onClick={reevaluate} disabled={busy !== null} className={`${btnSecondary} ml-auto`}>重新评估</button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => compose("daily")} disabled={busy !== null} className={btnSecondary}>重生成最新日报</button>
                      <button type="button" onClick={() => compose("weekly")} disabled={busy !== null} className={btnSecondary}>重生成本周周报</button>
                    </div>
                  </div>
                </Card>

                <Card title="最近运行" description="采集、分析与报告任务的结果。">
                  {overview.runs.length === 0 ? <p className="text-ui-label text-ink-3">暂无记录。</p> : (
                    <div className="space-y-2">
                      {overview.runs.slice(0, 8).map((run, index) => (
                        <div key={`${run.job}-${run.started_at}-${index}`} className="flex items-start gap-2 text-ui-caption-lg">
                          <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${run.status === "failed" ? "bg-hot" : run.status === "ok" ? "bg-accent" : "bg-ink-4"}`} />
                          <div className="min-w-0 flex-1">
                            <div className="flex justify-between gap-2"><span className="font-medium text-ink-2">{run.job}</span><span className="text-ink-4">{run.status}</span></div>
                            {run.error && <div className="mt-0.5 line-clamp-2 text-ink-4">{run.error}</div>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </div>
            </div>
          </>
        )}

        {tab === "directions" && (
          <Card
            title="研究方向"
            description="可以随时增删、暂停或修改，不需要一开始就定死。模型会优先把论文归到启用的方向；留空时按营销学整体视角判断。保存后只影响之后的分析，旧论文可在“总览”里重新评估。"
            actions={<>
              <button type="button" onClick={addDirection} disabled={busy !== null} className={btnSecondary}>新增方向</button>
              <button type="button" onClick={saveDirections} disabled={busy !== null} className={btnPrimary}>{busy === "directions" ? "保存中…" : "保存方向"}</button>
            </>}
          >
            {directions.length === 0 ? (
              <div className="rounded-control border border-dashed border-line-strong px-4 py-8 text-center text-ui-label text-ink-3">
                当前没有固定研究方向。系统会从营销学整体视角筛选，并在每篇论文上生成方向标签。
              </div>
            ) : (
              <div className="space-y-3">
                {directions.map((direction, index) => (
                  <div key={direction.id} className="rounded-control border border-line bg-bg p-3">
                    <div className="grid gap-3 md:grid-cols-[1fr_1.4fr_1fr_auto]">
                      <Field label="方向名称">
                        <input value={direction.name} onChange={(event) => updateDirection(index, { name: event.target.value })} className={inputClass} placeholder="例如：消费者行为" />
                      </Field>
                      <Field label="说明（可选）">
                        <input value={direction.description} onChange={(event) => updateDirection(index, { description: event.target.value })} className={inputClass} placeholder="这个方向关注什么问题？" />
                      </Field>
                      <Field label="关键词（逗号分隔）">
                        <input value={direction.keywords} onChange={(event) => updateDirection(index, { keywords: event.target.value })} className={inputClass} placeholder="品牌, 消费者, 实验" />
                      </Field>
                      <div className="flex items-end gap-2 pb-1">
                        <label className="flex min-h-10 cursor-pointer items-center gap-2 rounded-control border border-line bg-surface px-3 text-ui-label text-ink-2">
                          <input type="checkbox" checked={direction.enabled} onChange={(event) => updateDirection(index, { enabled: event.target.checked })} className="size-4 accent-[var(--accent)]" />
                          启用
                        </label>
                        <button type="button" onClick={() => setDirections((current) => current.filter((_, i) => i !== index))} className={btnDanger}>删除</button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        )}

        {tab === "selection" && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Card
              title="筛选规则"
              description="学术优先是默认策略：期刊论文用基础门槛，预印本和会议论文提高 5 分，行业与政策材料提高 10 分。"
              actions={<button type="button" onClick={saveSelection} disabled={busy !== null} className={btnPrimary}>{busy === "selection" ? "保存中…" : "保存筛选"}</button>}
            >
              <div className="space-y-3">
                <Field label="最低入选分数（0–100）" hint="默认 60：65 分以上值得关注，80 分以上标为必读。">
                  <input type="number" min={0} max={100} value={selection.minScore} onChange={(event) => setSelection({ ...selection, minScore: Number(event.target.value) || 0 })} className={inputClass} />
                </Field>
                <CheckRow title="学术优先" description="同等新意下优先推荐同行评议期刊论文，并提高非期刊材料的最低分。" checked={selection.academicFirst} onChange={(value) => setSelection({ ...selection, academicFirst: value })} />
                <CheckRow title="纳入少量产业与政策材料" description="关闭后只保留期刊、会议和预印本论文。" checked={selection.includeIndustryPolicy} onChange={(value) => setSelection({ ...selection, includeIndustryPolicy: value })} />
                <CheckRow title="排除征稿与特刊公告" description="征稿启事、特刊/专刊公告、会议通知不是研究论文，默认直接排除。" checked={selection.excludeCalls} onChange={(value) => setSelection({ ...selection, excludeCalls: value })} />
              </div>
            </Card>

            <Card
              title="公开展示字段"
              description="期刊、作者等元数据始终会完整保存在数据里；这里控制公开网页、RSS、Markdown 导出和公开 API 是否展示对应字段。原文链接始终可见。"
              actions={<button type="button" onClick={saveDisplay} disabled={busy !== null} className={btnPrimary}>{busy === "display" ? "保存中…" : "保存展示"}</button>}
            >
              <div className="grid gap-2.5">
                <CheckRow title="作者" checked={display.authors} onChange={(value) => setDisplay({ ...display, authors: value })} />
                <CheckRow title="期刊 / 会议" checked={display.journal} onChange={(value) => setDisplay({ ...display, journal: value })} />
                <CheckRow title="发表阶段（在线优先 / 正式发表）" checked={display.stage} onChange={(value) => setDisplay({ ...display, stage: value })} />
                <CheckRow title="DOI" checked={display.doi} onChange={(value) => setDisplay({ ...display, doi: value })} />
                <CheckRow title="英文原标题" checked={display.originalTitle} onChange={(value) => setDisplay({ ...display, originalTitle: value })} />
                <CheckRow title="英文原摘要" checked={display.originalAbstract} onChange={(value) => setDisplay({ ...display, originalAbstract: value })} />
                <CheckRow title="PDF 链接" checked={display.pdfLink} onChange={(value) => setDisplay({ ...display, pdfLink: value })} />
                <CheckRow title="卷 / 期 / 页码" checked={display.volumeIssuePages} onChange={(value) => setDisplay({ ...display, volumeIssuePages: value })} />
              </div>
            </Card>
          </div>
        )}

        {tab === "sources" && (
          <>
            <Card title="添加信源" description="国际期刊推荐直接填 ISSN，系统会通过 Crossref 获取标题、作者、期刊、DOI 和摘要；中文期刊可添加官网 RSS。">
              <div className="mb-4 flex gap-2">
                <button type="button" onClick={() => setSourceMode("journal")} className={sourceMode === "journal" ? btnPrimary : btnSecondary}>国际期刊（ISSN）</button>
                <button type="button" onClick={() => setSourceMode("rss")} className={sourceMode === "rss" ? btnPrimary : btnSecondary}>RSS 订阅源</button>
              </div>
              {sourceMode === "journal" ? (
                <form onSubmit={addJournal} className="grid gap-3 md:grid-cols-[1.2fr_0.8fr_0.5fr_auto] md:items-end">
                  <Field label="期刊名称"><input value={journalForm.name} onChange={(event) => setJournalForm((v) => ({ ...v, name: event.target.value }))} className={inputClass} placeholder="Journal of Marketing" required /></Field>
                  <Field label="ISSN"><input value={journalForm.issn} onChange={(event) => setJournalForm((v) => ({ ...v, issn: event.target.value }))} className={inputClass} placeholder="0022-2429" required /></Field>
                  <Field label="抓取间隔（分钟）"><input type="number" min={30} max={1440} value={journalForm.interval} onChange={(event) => setJournalForm((v) => ({ ...v, interval: Number(event.target.value) || 720 }))} className={inputClass} /></Field>
                  <button type="submit" disabled={busy !== null} className={btnPrimary}>添加期刊</button>
                </form>
              ) : (
                <form onSubmit={addRss} className="grid gap-3 md:grid-cols-2">
                  <Field label="来源名称"><input value={rssForm.name} onChange={(event) => setRssForm((v) => ({ ...v, name: event.target.value }))} className={inputClass} placeholder="南开管理评论" required /></Field>
                  <Field label="RSS 地址"><input type="url" value={rssForm.url} onChange={(event) => setRssForm((v) => ({ ...v, url: event.target.value }))} className={inputClass} placeholder="https://…/rss.xml" required /></Field>
                  <Field label="期刊 / 机构名称"><input value={rssForm.journal} onChange={(event) => setRssForm((v) => ({ ...v, journal: event.target.value }))} className={inputClass} placeholder="留空则使用来源名称" /></Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="来源类型">
                      <select value={rssForm.sourceType} onChange={(event) => setRssForm((v) => ({ ...v, sourceType: event.target.value as SourceType }))} className={inputClass}>
                        {Object.entries(SOURCE_TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </Field>
                    <Field label="抓取间隔（分钟）"><input type="number" min={30} max={1440} value={rssForm.interval} onChange={(event) => setRssForm((v) => ({ ...v, interval: Number(event.target.value) || 1440 }))} className={inputClass} /></Field>
                  </div>
                  <Field label="发表阶段"><input value={rssForm.stage} onChange={(event) => setRssForm((v) => ({ ...v, stage: event.target.value }))} className={inputClass} placeholder="正式发表" /></Field>
                  <Field label="作者 CSS 选择器（可选）" hint="RSS 没提供作者时，从文章页读取作者，例如 .article-detail-authors"><input value={rssForm.authorSelector} onChange={(event) => setRssForm((v) => ({ ...v, authorSelector: event.target.value }))} className={inputClass} placeholder=".article-detail-authors" /></Field>
                  <Field label="摘要 CSS 选择器（可选）" hint="RSS 只有标题时，从文章页读取摘要，例如 .mrt20"><input value={rssForm.summarySelector} onChange={(event) => setRssForm((v) => ({ ...v, summarySelector: event.target.value }))} className={inputClass} placeholder=".mrt20" /></Field>
                  <div className="md:col-span-2"><button type="submit" disabled={busy !== null} className={btnPrimary}>添加 RSS 信源</button></div>
                </form>
              )}
            </Card>

            <Card
              title="已配置信源"
              description={`共 ${sources.totals.total} 个，启用 ${sources.totals.enabled} 个；异常 ${sources.totals.failing} 个，降级 ${sources.totals.degraded} 个。当前显示 ${visibleSources.length} 个。`}
              actions={<>
                <input
                  value={sourceQuery}
                  onChange={(event) => setSourceQuery(event.target.value)}
                  className={`${inputClass} w-48`}
                  placeholder="搜索期刊、ID 或标签"
                  aria-label="搜索信源"
                />
                <select
                  value={sourceFilter}
                  onChange={(event) => setSourceFilter(event.target.value as typeof sourceFilter)}
                  className={`${inputClass} w-36`}
                  aria-label="筛选信源"
                >
                  <option value="all">全部信源</option>
                  <option value="enabled">仅已启用</option>
                  <option value="international">国际期刊</option>
                  <option value="chinese">中文期刊</option>
                  <option value="alternative">备选期刊</option>
                </select>
              </>}
            >
              <div className="space-y-2.5">
                {visibleSources.length === 0 && (
                  <p className="rounded-control border border-dashed border-line-strong px-4 py-8 text-center text-ui-label text-ink-3">没有匹配的信源。</p>
                )}
                {visibleSources.map((row) => {
                  const editing = editingSource === row.id;
                  const kindLabel = row.tags.includes("Crossref") ? "Crossref" : row.tags.includes("维普OA") ? "维普 OA" : row.kind === "json_list" ? "JSON" : row.kind === "rss" ? "RSS" : row.kind;
                  return (
                    <div key={row.id} className="rounded-control border border-line bg-bg p-3">
                      <div className="flex flex-wrap items-start gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-ink">{row.name}</span>
                            <span className="rounded-full bg-bg-sunk px-2 py-0.5 text-ui-caption text-ink-3">{kindLabel}</span>
                            {row.tags.includes("备选") && <span className="rounded-full bg-bg-sunk px-2 py-0.5 text-ui-caption text-ink-3">备选</span>}
                            <span className={`rounded-full px-2 py-0.5 text-ui-caption ${row.health === "failing" ? "bg-hot/10 text-hot" : row.health === "ok" ? "bg-accent/10 text-accent" : "bg-bg-sunk text-ink-3"}`}>{row.enabled ? row.health : "paused"}</span>
                          </div>
                          <div className="mt-1 text-ui-caption text-ink-4">
                            {row.journal && <span>{row.journal} · </span>}近 7 天 {row.items_7d} 条 · 近 30 天入选 {row.selected_30d} 条 · 每 {row.interval_minutes} 分钟
                          </div>
                          {row.last_error && <div className="mt-1 line-clamp-2 text-ui-caption text-hot">最近错误：{row.last_error}</div>}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button type="button" onClick={() => toggleSource(row, !row.enabled)} disabled={busy !== null} className={btnSecondary}>{row.enabled ? "暂停" : "启用"}</button>
                          <button type="button" onClick={() => fetchSource(row)} disabled={busy !== null || !row.enabled} className={btnSecondary}>{busy === `fetch-${row.id}` ? "抓取中…" : "立即抓取"}</button>
                          <button type="button" onClick={() => editing ? setEditingSource(null) : beginEditSource(row)} className={btnSecondary}>{editing ? "取消" : "编辑"}</button>
                        </div>
                      </div>
                      {editing && (
                        <div className="mt-3 space-y-3 border-t border-line-soft pt-3">
                          <div className="grid gap-3 md:grid-cols-5">
                            <Field label="名称"><input value={sourceDraft.name} onChange={(event) => setSourceDraft((v) => ({ ...v, name: event.target.value }))} className={inputClass} /></Field>
                            <Field label="期刊 / 机构"><input value={sourceDraft.journal} onChange={(event) => setSourceDraft((v) => ({ ...v, journal: event.target.value }))} className={inputClass} /></Field>
                            <Field label="类型">
                              <select value={sourceDraft.sourceType} onChange={(event) => setSourceDraft((v) => ({ ...v, sourceType: event.target.value as SourceType }))} className={inputClass}>
                                {Object.entries(SOURCE_TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                              </select>
                            </Field>
                            <Field label="阶段"><input value={sourceDraft.stage} onChange={(event) => setSourceDraft((v) => ({ ...v, stage: event.target.value }))} className={inputClass} placeholder="正式发表" /></Field>
                            <Field label="间隔（分）"><input type="number" min={30} max={1440} value={sourceDraft.interval_minutes} onChange={(event) => setSourceDraft((v) => ({ ...v, interval_minutes: Number(event.target.value) || 720 }))} className={inputClass} /></Field>
                          </div>
                          {(row.kind === "rss" || row.kind === "web_list") && (
                            <div className="grid gap-3 md:grid-cols-2">
                              <Field
                                label={row.kind === "web_list" ? "作者 CSS 选择器（列表页，缺失时查文章页）" : "作者 CSS 选择器（文章页，可选）"}
                                hint={row.kind === "web_list" ? "先从列表条目读取，例如 .auth；列表未提供时再从文章页用同一选择器读取" : "RSS 没提供作者时，从文章页读取作者，例如 .article-detail-authors"}
                              >
                                <input value={sourceDraft.authorSelector} onChange={(event) => setSourceDraft((v) => ({ ...v, authorSelector: event.target.value }))} className={inputClass} placeholder={row.kind === "web_list" ? ".auth" : ".article-detail-authors"} />
                              </Field>
                              <Field
                                label="摘要 CSS 选择器（文章页，可选）"
                                hint={row.kind === "web_list" ? "列表没有摘要时，从文章页读取，例如 .mrt20" : "RSS 只有标题时，从文章页读取摘要，例如 .mrt20"}
                              >
                                <input value={sourceDraft.summarySelector} onChange={(event) => setSourceDraft((v) => ({ ...v, summarySelector: event.target.value }))} className={inputClass} placeholder=".mrt20" />
                              </Field>
                            </div>
                          )}
                          <div><button type="button" onClick={() => saveSource(row.id, row.kind)} disabled={busy !== null} className={btnPrimary}>保存</button></div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </Card>
          </>
        )}

        {tab === "model" && (
          <div className="grid gap-4 lg:grid-cols-[1.3fr_0.7fr]">
            <Card
              title="模型 API"
              description="支持任何 OpenAI 兼容的 /chat/completions 接口。API Key 使用 AES-256-GCM 加密后存入数据库，前端只拿到脱敏值，日志和公开接口不会包含密钥。"
              actions={<>
                <button type="button" onClick={saveAndTestModel} disabled={busy !== null} className={btnSecondary}>{busy === "test-model" ? "保存并测试中…" : "保存并测试"}</button>
                <button type="button" onClick={saveModel} disabled={busy !== null} className={btnPrimary}>{busy === "model" ? "保存中…" : "保存配置"}</button>
              </>}
            >
              <div className="grid gap-3 md:grid-cols-2">
                <Field label="服务商名称（备注用）"><input value={modelForm.provider} onChange={(event) => setModelForm({ ...modelForm, provider: event.target.value })} className={inputClass} placeholder="DeepSeek / OpenAI / 通义" /></Field>
                <Field label="模型名称"><input value={modelForm.model} onChange={(event) => setModelForm({ ...modelForm, model: event.target.value })} className={inputClass} placeholder="deepseek-chat" required /></Field>
                <div className="md:col-span-2">
                  <Field label="Base URL" hint="例如 https://api.deepseek.com/v1 或 https://dashscope.aliyuncs.com/compatible-mode/v1">
                    <input value={modelForm.baseUrl} onChange={(event) => setModelForm({ ...modelForm, baseUrl: event.target.value })} className={inputClass} placeholder="https://api.openai.com/v1" required />
                  </Field>
                </div>
                <div className="md:col-span-2">
                  <Field label="API Key" hint={modelConfigured ? "留空表示继续使用当前密钥。输入新值后保存会替换旧密钥。" : "首次保存必须填写，或在环境变量 LLM_API_KEY 中提供。"}>
                    <input type="password" autoComplete="new-password" value={modelForm.apiKey} onChange={(event) => setModelForm({ ...modelForm, apiKey: event.target.value })} className={inputClass} placeholder={config.model.apiKeyMasked ? `当前：${config.model.apiKeyMasked}` : "sk-…"} />
                  </Field>
                </div>
                <Field label="温度（0–2）"><input type="number" step="0.1" min={0} max={2} value={modelForm.temperature} onChange={(event) => setModelForm({ ...modelForm, temperature: Number(event.target.value) })} className={inputClass} /></Field>
                <Field label="最大输出 Tokens（512–8192）"><input type="number" min={512} max={8192} value={modelForm.maxTokens} onChange={(event) => setModelForm({ ...modelForm, maxTokens: Number(event.target.value) || 1800 })} className={inputClass} /></Field>
                <Field label="超时（秒，10–300）"><input type="number" min={10} max={300} value={modelForm.timeoutSeconds} onChange={(event) => setModelForm({ ...modelForm, timeoutSeconds: Number(event.target.value) || 120 })} className={inputClass} /></Field>
                <div className="flex items-end">
                  <label className="flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-control border border-line bg-bg px-3 text-ui-label text-ink-2">
                    <input type="checkbox" checked={modelForm.jsonMode} onChange={(event) => setModelForm({ ...modelForm, jsonMode: event.target.checked })} className="size-4 accent-[var(--accent)]" />
                    使用 JSON 模式（response_format）
                  </label>
                </div>
                <div className="md:col-span-2">
                  <Field label="额外请求参数（JSON，可选）" hint={'仅填写服务商特有的 body 字段，例如 {"enable_thinking": false}；不能覆盖 model、messages、temperature、max_tokens、response_format。'}>
                    <textarea rows={3} value={modelForm.extraJson} onChange={(event) => setModelForm({ ...modelForm, extraJson: event.target.value })} className={`${inputClass} font-mono text-ui-caption-lg`} placeholder='{"enable_thinking": false}' />
                  </Field>
                </div>
              </div>
            </Card>

            <Card title="当前状态">
              <dl className="space-y-3 text-ui-label">
                <div><dt className="text-ink-4">配置状态</dt><dd className="mt-0.5 font-semibold text-ink">{config.model.configured ? "已配置" : "未配置"}</dd></div>
                <div><dt className="text-ink-4">配置来源</dt><dd className="mt-0.5 text-ink-2">{config.model.source === "admin" ? "后台加密保存" : config.model.source === "environment" ? "环境变量" : "无"}</dd></div>
                <div><dt className="text-ink-4">当前密钥</dt><dd className="mt-0.5 break-all font-mono text-ui-caption-lg text-ink-2">{config.model.apiKeyMasked || "—"}</dd></div>
                <div><dt className="text-ink-4">最近更新</dt><dd className="mt-0.5 text-ink-2">{config.model.updatedAt ? new Date(config.model.updatedAt).toLocaleString("zh-CN") : "—"}</dd></div>
                <div><dt className="text-ink-4">模型调用开关</dt><dd className="mt-0.5 text-ink-2">{config.site.modelCallsEnabled ? "已开启" : "已关闭（可用 MODEL_CALLS_ENABLED=true 开启）"}</dd></div>
                <div><dt className="text-ink-4">采集开关</dt><dd className="mt-0.5 text-ink-2">{config.site.collectionEnabled ? "已开启" : "已关闭（可用 COLLECT_ENABLED=true 开启）"}</dd></div>
              </dl>
              <p className="mt-4 rounded-control border border-line-soft bg-bg p-3 text-ui-caption-lg leading-relaxed text-ink-3">
                保存模型配置后，论文分析与周报摘要都会优先使用这里的连接；测试连接会产生一次很小的模型调用。
              </p>
            </Card>
          </div>
        )}

        {tab === "site" && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Card
              title="站点与网络"
              description="站点地址用于 RSS、分享链接和原文跳转；出网代理用于抓取海外期刊（Crossref / OpenAlex）。保存后立即生效，无需重启。"
              actions={<button type="button" onClick={saveNetwork} disabled={busy !== null} className={btnPrimary}>{busy === "network" ? "保存中…" : "保存"}</button>}
            >
              <div className="space-y-3">
                <Field label="站点地址" hint="你实际访问这个站点的地址，例如 http://192.168.1.50:3000 或 https://radar.example.com。只填协议、域名/IP 和端口，不要带路径。">
                  <input
                    type="url"
                    value={network.siteUrl}
                    onChange={(event) => setNetwork({ ...network, siteUrl: event.target.value })}
                    className={inputClass}
                    placeholder="http://localhost:3000"
                  />
                </Field>
                <Field label="HTTP 代理地址（可选）" hint="抓取海外期刊时使用，例如 http://192.168.1.50:7890（宿主机局域网 IP）；留空表示直连。不要填 127.0.0.1，容器里的 127.0.0.1 指容器自身。">
                  <input
                    type="url"
                    value={network.egressProxyUrl}
                    onChange={(event) => setNetwork({ ...network, egressProxyUrl: event.target.value })}
                    className={inputClass}
                    placeholder="http://192.168.1.50:7890"
                  />
                </Field>
              </div>
              <dl className="mt-5 grid gap-3 border-t border-line-soft pt-4 text-ui-label sm:grid-cols-3">
                <div><dt className="text-ink-4">时区</dt><dd className="mt-0.5 text-ink-2">{config.site.timezone}</dd></div>
                <div><dt className="text-ink-4">日报</dt><dd className="mt-0.5 text-ink-2">每天 {config.site.dailyTime}</dd></div>
                <div><dt className="text-ink-4">周报</dt><dd className="mt-0.5 text-ink-2">每周一 {config.site.weeklyTime}</dd></div>
              </dl>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" onClick={() => compose("due")} disabled={busy !== null} className={btnSecondary}>补齐到期报告</button>
              </div>
            </Card>

            <Card title="RSS 订阅" description="所有 RSS 均为公开地址，可直接添加到任意阅读器。">
              <div className="space-y-2.5 text-ui-label">
                {[
                  ["精选论文", config.site.rss.selected],
                  ["全部公开内容", config.site.rss.all],
                  ["研究方向", config.site.rss.directions],
                  ["每日简报", config.site.rss.daily],
                  ["每周周报", config.site.rss.weekly],
                ].map(([label, href]) => (
                  <a key={href} href={href} target="_blank" rel="noreferrer" className="flex items-center justify-between gap-3 rounded-control border border-line bg-bg px-3 py-2.5 transition-colors hover:border-accent">
                    <span className="font-medium text-ink">{label}</span>
                    <span className="truncate font-mono text-ui-caption text-ink-4">{href}</span>
                  </a>
                ))}
              </div>
              <p className="mt-4 text-ui-caption-lg leading-relaxed text-ink-3">
                另外还提供 `/feed/full.xml`、`/feed/all.xml` 等完整地址；分类订阅在 `/feed/category/&lt;类别&gt;.xml`。
              </p>
            </Card>
          </div>
        )}
      </main>
    </div>
  );
}
