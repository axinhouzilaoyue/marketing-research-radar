import type { ServerModule } from "@aihot/backend/modules";
import { configFingerprint, modelConnection } from "@aihot/backend/radar/settings";
import { directionsAnswer, loadRadarDirections } from "@aihot/backend/radar/directions";
import { siteUrl } from "@aihot/backend/publication/links";
import { RADAR_ACTIONS } from "./backend/actions.ts";
import { registerRadarRoutes } from "./backend/routes.ts";

const radarServer: ServerModule = {
  name: "radar",
  http: (app) => registerRadarRoutes(app),
  queues: [RADAR_ACTIONS],
  modelConnection,
  agent: {
    abilities: [
      {
        path: "/directions",
        title: "研究方向",
        ask: "近期哪些营销研究方向最活跃或刚出现？",
        answer: async () => directionsAnswer(await loadRadarDirections(), 15),
        etagPrefix: "agent-directions",
        cacheControl: "public, max-age=60, s-maxage=60, must-revalidate",
      },
    ],
  },
  llms: () => ({
    api: [
      `- [公开 API · 研究方向](${siteUrl("/api/radar/public/directions")}): 按近 7 天与近 30 天入选论文的方向标签自动聚合的活跃方向和新方向；[研究方向 RSS](${siteUrl("/feed/directions.xml")}) 可单独订阅`,
    ],
    pages: [
      `- [研究方向](${siteUrl("/directions")}): 按近 7 天和近 30 天入选论文自动汇总活跃研究方向，并标出近 21 天内新出现的方向（需至少 28 天历史）；不是事件热度`,
    ],
    pace: ["研究方向 JSON 最快每分钟一次；"],
  }),
  sitemap: {
    entries: async (withRevisions) => {
      const data = await loadRadarDirections();
      const latest = data.active.map((item) => item.latestAt).filter((value): value is string => !!value).sort().at(-1);
      return [{
        loc: "/directions",
        lastmod: latest ? new Date(latest) : null,
        revision: withRevisions ? undefined : configFingerprint({ active: data.active, emerging: data.emerging }),
      }];
    },
  },
};

export default radarServer;
