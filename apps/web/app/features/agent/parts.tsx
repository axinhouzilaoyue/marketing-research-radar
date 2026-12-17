// Building blocks of the Agent page: panel heads, section blocks, tip tiles and tables.
import type { ReactNode } from "react";

/** A panel's head: the track and version in small mono, the promise, and one line of context. */
export function PanelHead({ label, title, children }: { label: string; title: string; children?: ReactNode }) {
  return (
    <header>
      <div className="mono text-ui-caption-md uppercase tracking-[0.14em] text-ink-4">{label}</div>
      <h2 className="mt-1.5 text-ui-heading-lg-sm font-semibold leading-[1.35] text-ink">{title}</h2>
      {children && <p className="mt-2 text-ui-body-sm-plus leading-[1.8] text-ink-3">{children}</p>}
    </header>
  );
}

/** A section inside a panel, under a hairline. */
export function Block({ title, id, children }: { title: string; id?: string; children: ReactNode }) {
  return (
    <section id={id} className="mt-10 scroll-mt-24 border-t border-line pt-6">
      <h3 className="mb-3 text-ui-body-lg font-semibold text-ink">{title}</h3>
      <div className="text-ui-body-sm leading-[1.8] text-ink-2">{children}</div>
    </section>
  );
}

/** Quiet tiles for short rules of thumb; each has a small number, a title and one or two lines. */
export function Tips({ items }: { items: Array<{ title: string; text: ReactNode }> }) {
  return (
    <ol className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
      {items.map((t, i) => (
        <li key={t.title} className="well rounded-panel p-4">
          <div className="mono text-ui-caption-sm text-ink-4">0{i + 1}</div>
          <div className="mt-1 text-ui-body-sm-plus font-semibold text-ink">{t.title}</div>
          <p className="mt-1 text-ui-label leading-[1.7] text-ink-3">{t.text}</p>
        </li>
      ))}
    </ol>
  );
}

export function Mono({ children }: { children: ReactNode }) {
  return <code className="mono rounded-mark bg-bg-sunk px-1.5 py-0.5 text-[0.88em] text-ink">{children}</code>;
}

/** A plain table on a card; long rows scroll sideways on phones. Group rows name a block of rows. */
export function Table({ head, rows, minWidth = 560 }: { head: string[]; rows: Array<{ group: string } | ReactNode[]>; minWidth?: number }) {
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-surface">
      <table className="w-full text-left text-ui-label-lg" style={{ minWidth }}>
        <thead className="bg-bg-sunk text-ui-caption-lg text-ink-3">
          <tr>{head.map((h) => <th key={h} className="px-3.5 py-2 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) =>
            "group" in r ? (
              <tr key={`g${i}`} className="border-t border-line">
                <td colSpan={head.length} className="bg-bg-sunk/40 px-3.5 pb-1.5 pt-3 text-ui-caption font-semibold text-ink-3">{r.group}</td>
              </tr>
            ) : (
              <tr key={i} className="border-t border-line-soft align-top">
                {r.map((c, j) => <td key={j} className="px-3.5 py-2.5">{c}</td>)}
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}
