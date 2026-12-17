import { defineModule } from "@aihot/contracts/modules";

export default defineModule({
  name: "radar",
  pages: [
    { path: "directions", file: "web/directions.tsx", id: "radar-directions" },
    { path: "admin", file: "web/admin.tsx", id: "radar-admin" },
  ],
  apiPaths: [/^\/api\/radar\//],
});
