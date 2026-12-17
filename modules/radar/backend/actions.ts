import { defineQueue } from "@aihot/backend/modules";
import { composeDaily, composeDueReports, composeWeekly, dueDaily, dueWeekly } from "@aihot/backend/reports/compose";

export interface RadarAction {
  target: "due" | "daily" | "weekly";
}

export const RADAR_ACTIONS = defineQueue<RadarAction>({
  name: "radar.actions",
  options: { retryLimit: 1, retryDelay: 60, expireInSeconds: 900, deleteAfterSeconds: 86_400 },
  worker: { localConcurrency: 1, pollingIntervalSeconds: 5 },
  run: async (jobs) => {
    const results = [];
    for (const job of jobs) {
      if (job.target === "daily") results.push(await composeDaily(dueDaily(), "后台手动生成"));
      else if (job.target === "weekly") results.push(await composeWeekly(dueWeekly(), "后台手动生成"));
      else results.push(await composeDueReports());
    }
    return results;
  },
});
