// Seeds a fresh site from the industry pack: the demo sources (industry/sources.json, only the ones not
// there yet, so admin edits are never undone), then runs small idempotent backfills for existing databases.
// Topics need no seeding: they are read from industry/topics.json.
// Re-runnable:  node --env-file=.env scripts/seed.ts
import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "@aihot/backend/config";
import { closeDb, inBatches, sql } from "@aihot/backend/db";
import { assertSupportedConfig } from "@aihot/backend/sources/config-keys";
import { crossrefJournalConfig } from "@aihot/backend/sources/crossref-journal";

interface SeedSource {
  id: string;
  name: string;
  kind: "rss" | "web_list" | "json_list" | "x_search" | "mp_account" | "external";
  config: Record<string, unknown>;
  tier?: string;
  owner_entity_id?: string | null;
  participation_mode?: string;
  interval_minutes?: number;
  tags?: string[];
  site_fulltext?: boolean;
  syndicate_fulltext?: boolean;
  enabled?: boolean;
}

const { sources } = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/sources.json"), "utf8")) as { sources: SeedSource[] };

/**
 * Publication rows created before journal_article existed default to false. Backfill only eligible
 * journal publications whose latest analysis was not rule-excluded, in bounded batches so setup
 * stays short on an existing archive. The query is idempotent and becomes a no-op after the first run.
 */
async function backfillJournalArticles(): Promise<number> {
  return inBatches(1000, limit => sql`
    WITH batch AS (
      SELECT p.article_id
      FROM publications p
      JOIN articles a ON a.id = p.article_id
      JOIN sources s ON s.id = p.source_id
      WHERE NOT p.journal_article
        AND p.eligible
        AND coalesce(nullif(a.paper_meta->>'sourceType', 'other'), s.config->'academicMeta'->>'sourceType') = 'journal'
        AND NOT EXISTS (
          SELECT 1 FROM analyses an
          WHERE an.article_id = a.id
            AND an.id = (
              SELECT latest.id FROM analyses latest
              WHERE latest.article_id = a.id
              ORDER BY latest.input_revision DESC, latest.id DESC
              LIMIT 1
            )
            AND (nullif(an.output->>'rule', '') IS NOT NULL OR an.output->>'contentRefused' = 'true')
        )
      ORDER BY p.article_id
      LIMIT ${limit}
      FOR UPDATE OF p SKIP LOCKED
    )
    UPDATE publications p
    SET journal_article = true, updated_at = now()
    FROM batch b
    WHERE p.article_id = b.article_id
    RETURNING 1`);
}

let added = 0;
for (const source of sources) {
  let config = source.config;
  if (config.preset === "crossref-journal") {
    const issn = String(config.issn ?? "").trim().toUpperCase();
    if (!/^\d{4}-\d{3}[\dX]$/.test(issn)) throw new Error(`${source.id}: invalid Crossref preset ISSN ${JSON.stringify(config.issn)}`);
    const base = crossrefJournalConfig(issn, source.name);
    const overrides = { ...config };
    delete overrides.preset;
    delete overrides.issn;
    const baseAihot = base._aihot as Record<string, unknown>;
    const overrideAihot = overrides._aihot && typeof overrides._aihot === "object" && !Array.isArray(overrides._aihot)
      ? overrides._aihot as Record<string, unknown>
      : {};
    config = { ...base, ...overrides, _aihot: { ...baseAihot, ...overrideAihot } };
  }
  assertSupportedConfig(source.kind, config);
  const tier = source.tier ?? "T2";
  const inserted = await sql`
    INSERT INTO sources (id, name, kind, config, tier, owner_entity_id, participation_mode, interval_minutes, tags, site_fulltext, syndicate_fulltext, enabled, next_fetch_at)
    VALUES (${source.id}, ${source.name}, ${source.kind}, ${sql.json(config as never)}, ${tier}, ${source.owner_entity_id ?? null},
            ${source.participation_mode ?? "editorial"}, ${source.interval_minutes ?? 60}, ${source.tags ?? []}, ${source.site_fulltext ?? false}, ${source.syndicate_fulltext ?? false},
            ${source.enabled ?? true}, now())
    ON CONFLICT (id) DO NOTHING RETURNING id`;
  added += inserted.length;
}
console.log(`sources: ${added} added, ${sources.length - added} already there`);
const backfilled = await backfillJournalArticles();
if (backfilled > 0) console.log(`journal_article: backfilled ${backfilled} publication(s)`);
await closeDb();
