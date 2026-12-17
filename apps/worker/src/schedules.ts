// Cron-style schedules (Asia/Shanghai) for the paper radar. Runs inside the single worker's
// EventLoopScheduler; high-frequency ticks throttle idle job_runs heartbeats to 1h.
import { collectionEnabled } from "@aihot/backend/config";
import type { PgBoss } from "pg-boss";
import { startScheduler, type SchedulerHandle } from "@aihot/backend/jobs/scheduler";
import { serverModules, type Scheduled } from "@aihot/backend/modules";
import { sweepUnprocessed } from "@aihot/backend/jobs/content";
import { scheduleDueSources } from "@aihot/backend/sources/collect";
import { composeDueReports } from "@aihot/backend/reports/compose";
import { dailyRetention } from "@aihot/backend/operations/retention";
import { recoverStaleWork } from "@aihot/backend/operations/recover";
import { backupConfigured, runBackup } from "@aihot/backend/operations/backup";

const QUIET_HEARTBEAT_MS = 3600_000;

const asRecord = (value: unknown): Record<string, any> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {};

/**
 * Marketing Research Radar runs a deliberately small pipeline: collect, one-pass paper analysis, publish,
 * daily/weekly reports, cleanup, recovery and backup. Old engine schedules are not registered.
 */
export const ENGINE_SCHEDULES: Scheduled[] = [
  {
    name: "content.sweep", cron: "*/5 * * * *",
    run: () => sweepUnprocessed(),
    quietHeartbeatMs: QUIET_HEARTBEAT_MS,
    hasWork: (r) => Number(asRecord(r).enqueued ?? 0) > 0,
  },
  { name: "reports.compose", cron: "0,30 * * * *", missed: "once", run: () => composeDueReports() },
  { name: "ops.retention", cron: "30 3 * * *", missed: "once", run: () => dailyRetention() },
  {
    name: "ops.recover", cron: "*/10 * * * *", run: () => recoverStaleWork(), quietHeartbeatMs: QUIET_HEARTBEAT_MS,
    hasWork: (r) => {
      const o = asRecord(r);
      return Number(o.runs?.jobs ?? 0) > 0 || Number(o.runs?.fetches ?? 0) > 0
        || Number(o.receipts ?? 0) > 0
        || Number(o.released?.released ?? 0) > 0 || Number(o.released?.requeued ?? 0) > 0
        || Number(o.jobs ?? 0) > 0;
    },
  },
  { name: "ops.backup", cron: "10 4 * * *", missed: "once", run: () => runBackup(), when: backupConfigured },
  {
    name: "sources.schedule", cron: "* * * * *", run: () => scheduleDueSources(), when: collectionEnabled,
    quietHeartbeatMs: QUIET_HEARTBEAT_MS,
    hasWork: (r) => Number(asRecord(r).enqueued ?? 0) > 0 || Number(asRecord(r).shards ?? 0) > 0,
  },
];

export async function registerSchedules(boss: PgBoss, opts?: { autoTick?: boolean }): Promise<SchedulerHandle> {
  const schedules = [
    ...ENGINE_SCHEDULES,
    ...serverModules().flatMap((m) => m.schedules ?? []),
  ].filter((s) => s.when?.() ?? true);
  return startScheduler(boss, schedules, { autoTick: opts?.autoTick });
}
