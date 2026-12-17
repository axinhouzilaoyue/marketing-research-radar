import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import { Await, useLoaderData, type ClientLoaderFunctionArgs } from "react-router";
import type { Route } from "./+types/item";
import { REPORT_NAMES, reportDateLabel } from "@aihot/contracts/reports";
import type { FeedItemSummary, SiteItemDetail } from "@aihot/contracts/site";
import { addressRuns } from "@aihot/contracts/addresses";
import { categoryLabel, displayTagIn } from "@aihot/contracts/taxonomy";
import { ITEM_COPY, SITE, withSubject } from "@aihot/site";
import { loadItemPage } from "../features/item/page.server";
import { pageReuse } from "../lib/page-reuse";
import { articleLd, breadcrumbLd, pageMeta, siteUrl, titled } from "../lib/seo";
import { useHydrated } from "../lib/hydration";
import { fullDateTime, timeAgo } from "../lib/format";
import { markRead } from "../lib/local-state";
import { copyText } from "../lib/clipboard";
import { SelectedBadge } from "../components/ui/Badge";
import { ScoreLabel, shownScore } from "../components/ui/Score";
import { PillTabs } from "../components/ui/Tabs";
import { ArticleLayout, RailSection, useContainedScroll } from "../components/ui/Page";
import { Menu, MenuItem } from "../components/ui/Menu";
import { StarButton } from "../features/feed/parts";
import { MediaGallery } from "../features/item/MediaGallery";
import { PaperMetaCard } from "../features/radar/paper";
import { QuotedPost } from "../features/item/QuotedPost";
import { ArticleBody } from "../features/item/ArticleBody";
import { resolveArticleBody } from "../features/item/ssr-body";
import { MentionText } from "../components/ui/MentionText";
import { ActionsSheet, inWeChat, ReaderToolbar, type ActionRow } from "../features/item/ReaderTools";
import { ItemGone, ItemPreview, ReadingProgress, shareOrCopy, sharesBySheet, Toast, useToast } from "../features/item/ItemChrome";
import { OutlineSheet } from "../components/ui/OutlineSheet";
import { jumpTo, useSwapped } from "../lib/motion";
import { takePreview } from "../features/item/preview";
import { IconCopy, IconDownload, IconExternal, IconImage, IconList, IconMore, IconShare } from "../components/icons";
import { BackLink } from "../components/shell/BackLink";
import { BarButton, PhoneBar } from "../components/shell/PhoneBar";
import { isPhone, type Screen } from "../components/shell/screens";
import { Link } from "../lib/link";
import { L, t } from "../lib/i18n";

export const handle: Screen = { home: "featured", toolbar: true };
export { pageHeaders as headers } from "../lib/api.server";

const PosterSheet = lazy(() => import("../features/item/PosterSheet"));

export function loader({ params, request, pattern }: Route.LoaderArgs) {
  return loadItemPage(request, params.id, pattern.endsWith("/original") ? "original" : "default");
}

type Loaded = { item: SiteItemDetail };
type Preview = { item: null; preview: FeedItemSummary; detail: Promise<Loaded> };

/** Capture SSR-rendered body HTML from the DOM before hydration effects mutate code blocks, preserving back-nav reuse. */
function hydrateBody<T extends Loaded>(loaded: T): T {
  const html = resolveArticleBody(loaded.item);
  if (html && loaded.item.body) {
    if (loaded.item.bodyLanguage === "zh" && !loaded.item.body.zh) loaded.item.body.zh = html;
    else if (loaded.item.bodyLanguage === "original" && !loaded.item.body.original) loaded.item.body.original = html;
  }
  return loaded;
}

/**
 * Phones: an article tapped in a list opens at once with what the card showed (title, summary, reason),
 * while its full text loads. Opened any other way, or on desktop, the page waits for its data as usual.
 */
const reuse = pageReuse<typeof loader>();
export const { shouldRevalidate } = reuse;
export async function clientLoader(args: ClientLoaderFunctionArgs) {
  const { params } = args;
  const preview = isPhone() && params.id && !args.pattern.endsWith("/original") ? takePreview(params.id) : null;
  if (!preview) return hydrateBody(await reuse.clientLoader(args));
  return { item: null, preview, detail: reuse.clientLoader(args).then(hydrateBody) } satisfies Preview;
}
clientLoader.hydrate = true as const;

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [{ title: titled(t("内容不存在")) }, { name: "robots", content: "noindex" }];
  const { item } = loaderData;
  if (!item) return [{ title: titled(loaderData.preview.title) }];
  const section = item.category ? [categoryLabel(item.category)] : undefined;
  return pageMeta({
    title: item.title,
    description: item.summary ?? undefined,
    path: `/items/${item.id}`,
    markdown: item.markdownAvailable ? `/items/${item.id}/markdown` : undefined,
    image: `/og/items/${item.id}.png`,
    type: "article",
    noindex: !item.indexable,
    googleNoindex: item.googleNoindex,
    jsonLd: [
      articleLd({ path: `/items/${item.id}`, headline: item.title, description: item.summary, publishedAt: item.publishedDay ?? item.publishedAt ?? item.discoveredAt, image: `/og/items/${item.id}.png`, basedOn: item.links.original, section }),
      breadcrumbLd([
        { name: SITE.name, path: "/" },
        { name: item.selected ? t("精选") : t("全部动态"), path: item.selected ? "/" : "/all" },
        { name: item.title, path: `/items/${item.id}` },
      ]),
    ],
  });
}

/**
 * The outline takes what is left of its rail and scrolls within it; with room for fewer than six entries it
 * keeps six (an entry is its 12.5px line at leading-snug plus 8px of padding, 44px on touch screens), and the
 * rail scrolls instead.
 */
function ArticleOutline({ outline }: { outline: SiteItemDetail["outline"] }) {
  const [nav, overscroll] = useContainedScroll<HTMLElement>();
  const containKeys = (e: React.KeyboardEvent<HTMLElement>) => {
    const nav = e.currentTarget;
    if (nav.scrollHeight <= nav.clientHeight || e.altKey || e.ctrlKey || e.metaKey) return;
    const up = ["ArrowUp", "PageUp", "Home"].includes(e.key) || (e.key === " " && e.shiftKey);
    const down = ["ArrowDown", "PageDown", "End"].includes(e.key) || (e.key === " " && !e.shiftKey);
    // WebKit can chain keyboard scrolling even with overscroll-behavior: contain.
    if ((up && nav.scrollTop <= 0) || (down && nav.scrollTop + nav.clientHeight >= nav.scrollHeight - 1)) e.preventDefault();
  };
  return (
    <RailSection title={t("本文目录")} shrink>
      <nav ref={nav} data-scroll-top="" aria-label={t("本文目录")} tabIndex={overscroll ? 0 : undefined} onKeyDown={containKeys} className={`scrollbar-thin min-h-[calc(6*(12.5px*1.375+8px))] overflow-y-auto touch:min-h-[calc(6*2.75rem)] ${overscroll}`}>
        <ol className="space-y-0.5 border-l border-line">
          {outline.map((o) => (
            <li key={o.id}>
              <a href={`#${o.id}`} onClick={(e) => jumpTo(e, o.id)} className={`-ml-px block border-l border-transparent py-1 text-ui-caption-lg leading-snug text-ink-3 transition-colors hover:border-accent hover:text-ink focus-visible:outline-offset-[-2px] touch:flex touch:min-h-11 touch:items-center ${o.level > 2 ? "pl-5" : "pl-3"}`}>
                {o.text}
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </RailSection>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** The byline, unless the source's name already says it (公众号：卡尔的AI沃茨 by AI沃茨, Claude：YouTube by Claude). */
function bylineOf(author: string | null, source: string): string | null {
  const key = (s: string) => s.toLowerCase().replace(/[\s\p{P}]/gu, "");
  const a = author ? key(author) : "";
  const s = key(source);
  return a && !s.includes(a) && !a.includes(s) ? author : null;
}

/** "11月7日 营销研究日报 · 头条"：entry's daily issue as the site names it. */
function dailyName(daily: NonNullable<SiteItemDetail["daily"]>): string {
  return `${reportDateLabel("daily", daily.key)} ${withSubject(REPORT_NAMES.daily)}${daily.lead ? " · 头条" : ""}`;
}

/** Tag chips link to a filtered list. */
function tagChips(item: SiteItemDetail): Array<{ tag: string; label: string; to: string }> {
  return item.tags.flatMap((tag) => {
    const label = displayTagIn(tag);
    if (!label) return [];
    return [{ tag, label, to: `/all?tag=${encodeURIComponent(tag)}` }];
  });
}

export default function ItemPage() {
  const data = useLoaderData<typeof clientLoader>() as Loaded | Preview;
  if (data.item) return <ItemView key={data.item.id} item={data.item} />;
  return (
    <Suspense fallback={<ItemPreview preview={data.preview} />}>
      <Await resolve={data.detail} errorElement={<ItemGone />}>
        {(loaded) => <ItemView key={loaded.item.id} item={loaded.item} arrived />}
      </Await>
    </Suspense>
  );
}

interface ItemActionSpec {
  key: string;
  label: string;
  icon: (size: number) => ReactNode;
  onSelect?: () => void;
  href?: string;
  download?: boolean;
  /** Shown only in the desktop menu (phones already have Share on the bottom toolbar). */
  menuOnly?: boolean;
}

/** `arrived`: shown in place of the phone's preview, its text fading in over the placeholder lines. */
function ItemView({ item, arrived = false }: Loaded & { arrived?: boolean }) {
  const hasTranslation = item.hasTranslation;
  const lang = item.bodyLanguage;
  const [posterRequested, setPosterRequested] = useState(false);
  const [posterOpen, setPosterOpen] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [toast, setToast] = useToast();
  useEffect(() => { markRead(item.id); }, [item.id]);
  // Switched between 中文 and 原文, the new text fades in where the old one was while the bars, the toolbar and the
  // place on the page stay; arriving at the article, it is just there.
  const switched = useSwapped(lang);
  const closePoster = useCallback(() => setPosterOpen(false), []);
  const openPoster = () => {
    setPosterRequested(true);
    setPosterOpen(true);
  };
  const share = () => void shareOrCopy(item, setToast);
  const copyLink = async () => {
    try {
      await copyText(`${siteUrl()}/items/${item.id}`);
      setToast(t("链接已复制"));
    } catch {
      setToast(t("复制失败"), true);
    }
  };
  const copyMarkdown = async () => {
    try {
      const res = await fetch(`/items/${item.id}/markdown`);
      if (!res.ok) throw new Error(String(res.status));
      await copyText(await res.text());
      setToast(t("Markdown 已复制"));
    } catch {
      setToast(t("复制失败，请在浏览器中打开后导出"), true);
    }
  };

  const bodyHtml = resolveArticleBody(item);
  const bodyLabel = !item.body ? null : lang === "zh" && item.body.zhKind === "translation" ? t("正文 · AI 翻译") : lang === "original" ? t("正文 · 原文") : t("正文");
  const isX = item.channel === "x" && !!item.x;
  // A post reads under its author; one that publishes a long X Article reads like an article, under its headline.
  const isPost = isX && !item.x!.article;
  const byline = isX ? null : bylineOf(item.author, item.source.name);
  // Without a reliable date from the original, the time shown is when it was collected, labelled as such.
  const shownAt = item.publishedDay ?? item.publishedAt ?? item.discoveredAt;
  const shownDate = item.publishedDay ?? fullDateTime(shownAt);
  const hydrated = useHydrated();
  const relative = hydrated && !item.publishedDay ? timeAgo(shownAt) : null;
  const timeLabel = item.publishedAt ? t("发布时间") : t("收录时间");
  const summaryOnly = item.readingMode === "summary-only";
  const showOutline = item.outline.length >= 3;
  const originalLabel = isX ? t("在 X 查看原推") : t("打开原文");

  const summaryRuns = addressRuns(item.summary ?? "");
  const daily = item.daily && { to: `/daily/${item.daily.key}`, name: dailyName(item.daily) };
  const tags = tagChips(item);
  const tagLinks = tags.slice(0, 8).map(({ tag, label, to }) => (
    <Link key={tag} to={to} rel={to.startsWith("/all?") ? "nofollow" : undefined} className="chip">
      #{label}
    </Link>
  ));
  const reasonLabel = t(ITEM_COPY.reasonLabel);

  // In the left rail (a flex column) it keeps its own height and width. Kept as a real link (BackLink) so
  // middle-click / Cmd-click opens the parent list in a new tab while normal clicks follow browser history.
  const backButton = (
    <BackLink
      to={item.selected ? "/" : "/all"}
      label={L("返回")}
      showPrevious={false}
      iconSize={16}
      className="-ml-1.5 inline-flex h-8 shrink-0 items-center gap-1.5 self-start rounded-full px-1.5 text-ui-label text-ink-3 transition-colors hover:text-ink touch:h-11"
    />
  );
  // One source of truth for secondary article actions: desktop renders them in a dropdown menu, phones in a bottom sheet.
  const itemActions: ItemActionSpec[] = [
    ...(sharesBySheet() ? [{ key: "share", label: t("分享链接"), icon: (s: number) => <IconShare size={s} />, onSelect: share, menuOnly: true }] : []),
    { key: "poster", label: t("生成分享海报"), icon: (s) => <IconImage size={s} />, onSelect: openPoster },
    { key: "copy", label: t("复制链接"), icon: (s) => <IconCopy size={s} />, onSelect: () => void copyLink() },
    ...(item.markdownAvailable
      ? [inWeChat()
        ? { key: "markdown", label: t("复制 Markdown"), icon: (s: number) => <IconDownload size={s} />, onSelect: () => void copyMarkdown() }
        : { key: "markdown", label: t("导出 Markdown"), icon: (s: number) => <IconDownload size={s} />, href: `/items/${item.id}/markdown`, download: true }]
      : []),
  ];
  const moreMenu = (
    <Menu label={t("更多操作")} trigger={<IconMore size={18} />}>
      {(close) => (
        <>
          {itemActions.map((a) => (
            <MenuItem
              key={a.key}
              icon={a.icon(15)}
              href={a.href}
              download={a.download}
              onSelect={() => {
                close();
                a.onSelect?.();
              }}
            >
              {a.label}
            </MenuItem>
          ))}
        </>
      )}
    </Menu>
  );
  // Phones: the same actions as a sheet from the bar (分享 and 原文 are on the toolbar).
  const phoneActions: ActionRow[] = itemActions
    .filter((a) => !a.menuOnly)
    .map(({ key, label, icon, onSelect, href, download }) => ({ key, label, icon: icon(20), onSelect, href, download }));
  const originalLink = (className: string) => (
    <a
      href={item.links.original}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-full border border-line-strong bg-surface px-3.5 text-ui-caption-lg font-medium text-ink-2 transition-colors hover:border-ink-4 hover:text-ink ${className}`}
    >
      {originalLabel} <IconExternal size={13} />
    </a>
  );
  // Desktop actions head the right rail, one row as tall as 返回 at the head of the left one.
  const actions = (
    <div className="flex items-center gap-1">
      {originalLink("flex-1 touch:h-11")}
      <StarButton item={item} className="size-8 touch:size-11" />
      {moreMenu}
    </div>
  );
  const verdict = (item.selected || shownScore(item.score) !== null) && (
    <div className="flex items-center gap-2">
      {item.selected && <SelectedBadge />}
      <ScoreLabel score={item.score} />
    </div>
  );

  // Rails: the piece's facts on the left (wide screens), the editor's notes on the right, the outline
  // under the facts (or under the notes when only the right rail shows).
  const facts = (
    <RailSection title={t("来源")}>
      <div className="text-ui-body-sm font-semibold leading-snug text-ink">{isX ? item.x!.authorName : item.source.name}</div>
      <div className="mt-1 text-ui-caption-lg leading-relaxed text-ink-3">
        {isX ? `@${item.x!.handle} · X` : byline ?? hostOf(item.links.original)}
      </div>
      <div className="mt-3 text-ui-caption text-ink-4">{timeLabel}</div>
      <time dateTime={shownAt} className="mono mt-0.5 block text-ui-caption-lg text-ink-2">
        {shownDate}
      </time>
      <div className="mt-0.5 text-ui-caption text-ink-4 empty:hidden">
        {relative}
      </div>
    </RailSection>
  );
  const outline = showOutline && <ArticleOutline outline={item.outline} />;
  const notes = (
    <>
      {item.reason && !summaryOnly ? (
        <RailSection title={reasonLabel}>
          {verdict && <div className="mb-3">{verdict}</div>}
          <p className="text-ui-label-lg leading-[1.8] text-ink-2">{item.reason}</p>
        </RailSection>
      ) : (
        verdict && <RailSection title={shownScore(item.score) !== null ? t("AI 评分") : undefined}>{verdict}</RailSection>
      )}
      {daily && (
        <RailSection title={t("收录于")}>
          <div className="flex flex-wrap gap-1.5">
            <Link viewTransition to={daily.to} className="chip">
              {daily.name}
            </Link>
          </div>
        </RailSection>
      )}
      {tags.length > 0 && (
        <RailSection title={t("标签")}>
          <div className="flex flex-wrap gap-1.5 touch:gap-y-4.5">
            {tagLinks}
          </div>
        </RailSection>
      )}
    </>
  );

  return (
    <div className="mx-auto max-w-[var(--page-max-reading)] pb-8">
      {item.body && <ReadingProgress />}

      {/* Phones: back to where the reader came from, the title once it has scrolled away, more actions. */}
      <PhoneBar
        back={{ to: item.selected ? "/" : "/all", label: item.selected ? t("精选") : t("全部") }}
        title={isPost ? item.x!.authorName : item.title}
        actions={
          <BarButton label={t("更多操作")} onClick={() => setActionsOpen(true)}>
            <IconMore size={22} />
          </BarButton>
        }
      />

      {/* The text on the page in one column; back and the facts in the left rail, actions and notes in the right. */}
      <ArticleLayout
        left={
          <>
            {backButton}
            {facts}
            {outline}
          </>
        }
        right={
          <>
            {actions}
            {notes}
            <div className="flex min-h-0 flex-col space-y-8 2xl:hidden">{outline}</div>
          </>
        }
      >
        {/* Between lg and 2xl the left rail is hidden: 返回 stays at the top while reading, as on the original site.
            Below side the right rail is hidden too, and its actions and the outline join 返回. */}
        <div className="sticky top-0 z-20 -mx-2 hidden items-center justify-between gap-3 bg-bg/95 px-2 py-1.5 backdrop-blur lg:flex 2xl:hidden">
          {backButton}
          <div className="flex items-center gap-1 side:hidden">
            {showOutline && (
              <button type="button" onClick={() => setOutlineOpen(true)} className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-ui-caption-lg font-medium text-ink-3 transition-colors hover:bg-bg-sunk hover:text-ink touch:h-11">
                <IconList size={15} />{t(" 目录")}
              </button>
            )}
            {originalLink("touch:h-11")}
            <StarButton item={item} className="size-8 touch:size-11" />
            {moreMenu}
          </div>
        </div>
        <article className="pb-6 pt-3 lg:pt-2 2xl:pt-1">
          <div className={`flex flex-wrap items-center gap-x-1.5 gap-y-1 text-ui-label text-ink-3 2xl:hidden ${isPost ? "" : "mb-3"}`}>
            <span className="font-semibold text-ink-2">{isX ? item.x!.authorName : item.source.name}</span>
            {isX && <span>· @{item.x!.handle} · X</span>}
            {byline && <span>· {byline}</span>}
            <span>·</span>
            {!item.publishedAt && <span>{t("收录时间")}</span>}
            <time dateTime={shownAt} className="mono">{shownDate}</time>
            <span className="empty:hidden">{relative && `· ${relative}`}</span>
            {item.selected && (
              <span className="ml-1 side:hidden">
                <SelectedBadge />
              </span>
            )}
            {shownScore(item.score) !== null && (
              <span className="ml-1 side:hidden">
                <ScoreLabel score={item.score} />
              </span>
            )}
          </div>
          {isPost ? <h1 className="sr-only">{item.title}</h1> : <h1 data-page-title="" className="text-ui-title-2 font-bold leading-[1.38] tracking-[-0.01em] text-ink lg:text-ui-title-6 lg:leading-[1.34] xl:text-ui-display-2 xl:leading-[1.3]">{item.title}</h1>}
          {!isPost && item.originalTitle && <p className="mt-2.5 text-ui-body-sm leading-relaxed text-ink-4">{item.originalTitle}</p>}

          {item.summary && (!isPost || item.summary.replace(/\s+/g, " ").trim() !== item.title) && (
            <section className={isPost ? "mt-4" : "mt-7 xl:mt-8"}>
              <div className="mb-2 text-ui-caption font-semibold text-accent">{summaryOnly ? t("摘要") : t("AI 导读")}</div>
              <p className="text-ui-heading-sm leading-[1.7] text-ink xl:text-ui-heading xl:leading-[1.7]"><MentionText runs={summaryRuns} /></p>
            </section>
          )}

          {!isPost && <PaperMetaCard paper={item.paper} />}

          {item.reason && !summaryOnly && (
            <section className="mt-6 border-t border-line pt-4 side:hidden">
              <div className="mb-1 text-ui-caption font-semibold text-ink-3">{reasonLabel}</div>
              <p className="text-ui-body leading-[1.75] text-ink-2">{item.reason}</p>
            </section>
          )}

          {summaryOnly && <p className="mt-7 rounded-control bg-bg-sunk px-4 py-3 text-ui-label-lg leading-relaxed text-ink-3">{t("本站只提供摘要与原文链接。")}</p>}

          {item.body && bodyHtml && (
            <section className="mt-9 border-t border-line pt-4 xl:mt-10">
              <div className="mb-6 flex items-center justify-between gap-3">
                <span className="text-ui-caption text-ink-4">{bodyLabel}</span>
                {hasTranslation && (
                  <PillTabs
                    size="xs"
                    layoutId="item-body-lang"
                    label={t("正文语言")}
                    active={lang}
                    items={[
                      { key: "zh", label: t("中文"), prefetchOnPress: true, replace: true, to: `/items/${item.id}` },
                      { key: "original", label: t("原文"), prefetchOnPress: true, replace: true, to: `/items/${item.id}/original`, rel: "nofollow" },
                    ]}
                  />
                )}
              </div>
              {hasTranslation && lang === "zh" && !item.body.complete && (
                <p className="mb-5 rounded-control bg-bg-sunk px-3 py-2 text-ui-label text-ink-3">{t("译文尚不完整，完整内容请切换到原文。")}</p>
              )}
              <div key={lang} className={switched || arrived ? "anim-fade-in" : undefined}>
                <ArticleBody bodyKey={`${item.id}:${lang}`} html={bodyHtml} />
              </div>
            </section>
          )}

          {isX && item.x!.media.length > 0 && <MediaGallery media={item.x!.media} postUrl={item.links.original} />}
          {isX && item.x!.quoted?.html && <QuotedPost quoted={item.x!.quoted} original={lang === "original"} />}

          <p className="mt-8 text-ui-label text-ink-4">
            {t("来源：")}
            <a href={item.links.original} target="_blank" rel="noopener noreferrer" className="text-ink-3 hover:text-accent">
              {isX ? item.x!.authorName : item.source.name}
            </a>
            <span> · {hostOf(item.links.original)}</span>
          </p>

          {(daily || tags.length > 0) && (
            <div className="mt-4 flex flex-wrap gap-1.5 side:hidden touch:gap-y-4.5">
              {daily && (
                <Link viewTransition to={daily.to} className="chip">
                  {t(<>收录于 {daily.name}</>)}
                </Link>
              )}
              {tagLinks.slice(0, 6)}
            </div>
          )}
        </article>
      </ArticleLayout>

      <ReaderToolbar
        item={item}
        originalUrl={item.links.original}
        originalLabel={isX ? t("原推") : t("原文")}
        onOutline={showOutline ? () => setOutlineOpen(true) : undefined}
        onShare={share}
      />
      {showOutline && <OutlineSheet open={outlineOpen} onClose={() => setOutlineOpen(false)} outline={item.outline} />}
      <ActionsSheet open={actionsOpen} onClose={() => setActionsOpen(false)} rows={phoneActions} />

      {posterRequested && (
        <Suspense fallback={null}>
          <PosterSheet id={item.id} title={item.title} open={posterOpen} onClose={closePoster} />
        </Suspense>
      )}
      <Toast text={toast} />
    </div>
  );
}
