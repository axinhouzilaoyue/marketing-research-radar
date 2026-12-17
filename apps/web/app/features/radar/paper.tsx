import type { PaperMeta } from "@aihot/contracts/site";
import { CATEGORY_LABELS } from "@aihot/contracts/taxonomy";
import { Link } from "../../lib/link";
import { t } from "../../lib/i18n";

function doiHref(doi: string): string {
  return `https://doi.org/${doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")}`;
}

const CATEGORY_LABEL_SET = new Set<string>(Object.values(CATEGORY_LABELS));

export function PaperMetaLine({ paper, originalTitle, title, sourceName, tags, originalUrl, className = "" }: {
  paper: PaperMeta | null | undefined;
  originalTitle?: string | null;
  title?: string;
  sourceName?: string | null;
  tags?: string[];
  originalUrl?: string | null;
  className?: string;
}) {
  const journal = [paper?.journal && paper.journal !== sourceName ? paper.journal : null, paper?.stage].filter(Boolean).join(" · ");
  const authors = paper?.authors.join(t("、")) ?? "";
  const showOriginal = originalTitle && originalTitle !== title;
  const directionTags = (tags ?? []).filter((tag) => tag.trim() && !CATEGORY_LABEL_SET.has(tag.trim())).slice(0, 2);
  if (!journal && !authors && !paper?.doi && !showOriginal && directionTags.length === 0 && !originalUrl) return null;
  return (
    <div className={`space-y-1 text-ui-caption leading-relaxed text-ink-3 ${className}`}>
      {(journal || authors || paper?.doi || directionTags.length > 0 || originalUrl) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          {journal && <span className="font-medium text-ink-2">{journal}</span>}
          {authors && <span>{authors}</span>}
          {directionTags.map((tag) => (
            <Link key={tag} to={`/all?tag=${encodeURIComponent(tag)}`} className="relative z-10 text-accent hover:underline">#{tag}</Link>
          ))}
          {paper?.doi && (
            <a href={doiHref(paper.doi)} target="_blank" rel="noopener noreferrer" className="relative z-10 underline decoration-line-strong underline-offset-2 hover:text-accent">DOI</a>
          )}
          {originalUrl && (
            <a href={originalUrl} target="_blank" rel="noopener noreferrer" className="relative z-10 font-medium text-accent underline decoration-accent/30 underline-offset-2 hover:decoration-accent">{t("原文 ↗")}</a>
          )}
        </div>
      )}
      {showOriginal && <p className="line-clamp-1 text-ink-4">{originalTitle}</p>}
    </div>
  );
}

export function PaperMetaCard({ paper }: { paper: PaperMeta | null | undefined }) {
  if (!paper) return null;
  const volume = [
    paper.volume ? t(`第 ${paper.volume} 卷`) : null,
    paper.issue ? t(`第 ${paper.issue} 期`) : null,
    paper.pages,
  ].filter(Boolean).join(t("，"));
  const hasAny = paper.journal || paper.authors.length > 0 || paper.stage || paper.doi || volume || paper.pdfUrl || paper.originalAbstract;
  if (!hasAny) return null;
  return (
    <section className="mt-6 rounded-card border border-line bg-surface p-4">
      <div className="grid gap-x-6 gap-y-2.5 text-ui-label leading-relaxed sm:grid-cols-[88px_1fr]">
        {paper.journal && (<><div className="text-ui-caption text-ink-4">{t("期刊 / 来源")}</div><div className="font-medium text-ink">{paper.journal}</div></>)}
        {paper.authors.length > 0 && (<><div className="text-ui-caption text-ink-4">{t("作者")}</div><div className="text-ink-2">{paper.authors.join(t("、"))}</div></>)}
        {paper.stage && (<><div className="text-ui-caption text-ink-4">{t("发表阶段")}</div><div className="text-ink-2">{paper.stage}</div></>)}
        {volume && (<><div className="text-ui-caption text-ink-4">{t("卷期页码")}</div><div className="text-ink-2">{volume}</div></>)}
        {paper.doi && (
          <>
            <div className="text-ui-caption text-ink-4">DOI</div>
            <div><a href={doiHref(paper.doi)} target="_blank" rel="noopener noreferrer" className="break-all font-mono text-ui-caption-lg text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-accent">{paper.doi}</a></div>
          </>
        )}
        {paper.pdfUrl && (
          <>
            <div className="text-ui-caption text-ink-4">PDF</div>
            <div><a href={paper.pdfUrl} target="_blank" rel="noopener noreferrer" className="text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-accent">{t("打开原文 PDF")}</a></div>
          </>
        )}
      </div>
      {paper.originalAbstract && (
        <details className="mt-3 border-t border-line-soft pt-3">
          <summary className="cursor-pointer text-ui-caption-lg font-medium text-ink-3 hover:text-accent">{t("查看原摘要")}</summary>
          <p className="mt-2 whitespace-pre-line text-ui-caption-lg leading-[1.75] text-ink-3">{paper.originalAbstract}</p>
        </details>
      )}
    </section>
  );
}
