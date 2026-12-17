// Shared operational types for backend admin source management and JSON timestamp helpers.
// Never a public HTTP contract. Rows mirror their SQL columns (snake_case); timestamps are ISO strings.

declare const iso: unique symbol;

/** An ISO 8601 time in a JSON body. The pages read it as a string; the api may produce it from a Date. */
export type Timestamp = string & { readonly [iso]: true };

/**
 * What the api may hand to JSON.stringify for a body of type T: a Date or an ISO string where the body
 * carries a Timestamp, everything else exactly as declared. Backend functions return `BeforeJson<AdminX>`;
 * the pages read `AdminX`.
 */
export type BeforeJson<T> = T extends Timestamp ? string | Date : T extends readonly (infer U)[] ? BeforeJson<U>[] : T extends object ? { [K in keyof T]: BeforeJson<T[K]> } : T;

/** One manual change (audit_log), as a history list shows it. */
export interface AdminAuditEntry {
  created_at: Timestamp;
  actor: string;
  action: string;
  reason: string | null;
  before: unknown;
  after: unknown;
}

export interface AdminAuditRow extends AdminAuditEntry {
  id: number;
  subject: string | null;
}

export interface AdminAudit {
  page: number;
  rows: AdminAuditRow[];
}

// Sources

/** Ordinary collectors may replace one another while retaining a source's identity and history. */
export const REPLACEABLE_SOURCE_KINDS = ["rss", "web_list", "json_list"] as const;
export type ReplaceableSourceKind = typeof REPLACEABLE_SOURCE_KINDS[number];

export interface AdminSourceRow {
  id: string;
  name: string;
  kind: string;
  tier: string;
  selection_class: string | null;
  participation_mode: string;
  uses: string[];
  enabled: boolean;
  health: string;
  fail_count: number;
  interval_minutes: number;
  last_ok_at: Timestamp | null;
  last_fetch_at: Timestamp | null;
  last_error: string | null;
  first_party: boolean;
  next_fetch_at: Timestamp | null;
  items_7d: number;
  selected_30d: number;
}

export interface AdminSources {
  page: number;
  rows: AdminSourceRow[];
  totals: { total: number; enabled: number; failing: number; degraded: number };
  /** The uses the installed modules declare, by name: what the admin calls each. */
  useLabels: Record<string, string>;
}

export interface AdminSource {
  id: string;
  name: string;
  kind: string;
  config: Record<string, unknown>;
  tags: string[];
  owner_entity_id: string | null;
  tier: string;
  /** A class of the industry pack's selection rules (industry/selection.ts): raises the tier's threshold. */
  selection_class: string | null;
  participation_mode: string;
  /** Uses besides the news pipeline, each declared by an installed module. */
  uses: string[];
  signal_group_id: string | null;
  interval_minutes: number;
  site_fulltext: boolean;
  syndicate_fulltext: boolean;
  enabled: boolean;
  health: string;
  fail_count: number;
  last_fetch_at: Timestamp | null;
  last_ok_at: Timestamp | null;
  last_error: string | null;
  cursor: Record<string, unknown> | null;
  next_fetch_at: Timestamp | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface AdminSourceDetail {
  source: AdminSource;
  runs: Array<{
    id: number; started_at: Timestamp; finished_at: Timestamp | null; status: string; found_count: number | null; new_count: number | null; error: string | null;
    detail: { pages?: number; backlog?: number; dropped?: number } | null;
  }>;
  items: Array<{ id: string; title: string; url: string; discovered_at: Timestamp; published_at: Timestamp | null; processing_state: string; selected: boolean | null; visibility: string | null; title_zh: string | null }>;
  stats: { total: number; last7d: number; selected: number };
  history: AdminAuditEntry[];
  /** Progress of the re-derivation queued after the last change of licences, tier or participation. */
  republish: Record<string, unknown> | null;
  /** The uses the installed modules declare, by name: what the admin calls each. */
  useLabels: Record<string, string>;
}

/** Creating a source: refused as a duplicate of an existing one, or created. */
export type AdminSourceCreated =
  | { created: false; duplicate: { id: string; name: string } }
  | { created: true; source: AdminSource };

/** A fetch without storing: what a draft or an existing source would collect now. */
export interface AdminSourcePreview {
  ms: number;
  count: number;
  items: Array<{ title: string; url: string; publishedAt: Timestamp | null; excerpt: string }>;
}
