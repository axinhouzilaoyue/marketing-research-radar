// Worker process: queues and schedules for collection, processing, events, reports and ops, and the site's
// modules (site/modules/server.ts).
import { assertProductionSecrets, collectionEnabled } from "@aihot/backend/config";
import { setHotImageCacheLimit } from "@aihot/backend/media/images";
import { setOriginConcurrencyLimit } from "@aihot/backend/lib/http-fetch";
import { dispatchLocalCacheInvalidation, listenPublicCache } from "@aihot/backend/lib/cache-notify";
import { closeDb, setDbSessionTimeouts } from "@aihot/backend/db";
import { getBoss, stopBoss, workModuleQueues } from "@aihot/backend/jobs/queue";
import { stopScheduler } from "@aihot/backend/jobs/scheduler";
import { getNetworkSettings } from "@aihot/backend/lib/network-settings";
import { installModules, startModules, stopModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { getDisplay } from "@aihot/backend/radar/settings";
import { registerContentJobs } from "@aihot/backend/jobs/content";
import { registerSourceJobs } from "@aihot/backend/jobs/sources";
import { registerPublicationJobs } from "@aihot/backend/jobs/publication";
import { registerSchedules } from "./schedules.ts";
import { startHeartbeat } from "@aihot/backend/operations/heartbeat";
import { closeInterruptedRuns } from "@aihot/backend/jobs/runs";

setDbSessionTimeouts({ statementTimeoutMs: 120_000, idleInTransactionTimeoutMs: 60_000 });
setHotImageCacheLimit(0);
setOriginConcurrencyLimit(4);
installModules(SERVER_MODULES);
try {
  await getNetworkSettings();
} catch {
  // Startup continues with the environment/default site address.
}
try {
  await getDisplay();
} catch {
  // Startup continues against an unmigrated database; the first display change refreshes the cache.
}
assertProductionSecrets([
  ["auth", "IMG_PROXY_SIGN_SECRET"],
  ["auth", "RADAR_MASTER_KEY"],
]);

await closeInterruptedRuns();
const boss = await getBoss({ supervise: true });
const clearLocalCaches = () => dispatchLocalCacheInvalidation("all");
const stopCacheListener = await listenPublicCache(dispatchLocalCacheInvalidation, { onConnect: clearLocalCaches, onDisconnect: clearLocalCaches });
await registerContentJobs(boss);
if (collectionEnabled()) await registerSourceJobs(boss);
await registerPublicationJobs(boss);
await workModuleQueues(boss);
await registerSchedules(boss);
const heartbeat = startHeartbeat("worker");
await startModules();
const release = process.env.AIHOT_RELEASE ?? "dev";
console.log(JSON.stringify({ level: "info", svc: "worker", release, msg: "worker started", pid: process.pid }));

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  const started = performance.now();
  console.log(JSON.stringify({ level: "info", svc: "worker", release, msg: "worker stopping" }));
  clearInterval(heartbeat);
  await Promise.all([stopScheduler(), stopBoss()]);
  await stopCacheListener();
  await stopModules();
  const closing = performance.now();
  await closeDb();
  console.log(JSON.stringify({ level: "info", svc: "worker", release, msg: "worker stopped", elapsedMs: Math.round(performance.now() - started),
    databaseCloseMs: Math.round(performance.now() - closing) }));
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
