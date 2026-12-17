import { type RouteConfig, type RouteConfigEntry, index, layout, route } from "@react-router/dev/routes";
import type { ModulePage } from "@aihot/contracts/modules";
import { MODULES } from "@aihot/site/modules";
import { READER_PAGES } from "@aihot/contracts/reader-pages";

/** A module's route module, from the app directory. */
const file = (module: string, path: string) => `../../../modules/${module}/${path}`;
const page = (module: string, p: ModulePage) => route(p.path, file(module, p.file), p.id ? { id: p.id } : {});

/** The site's modules' pages, after the engine's. */
const modulePages: RouteConfigEntry[] = MODULES.flatMap((m) =>
  (m.pages ?? [])
    .map((p) => ("layout" in p ? layout(file(m.name, p.layout), p.id ? { id: p.id } : {}, p.pages.map((c) => page(m.name, c))) : page(m.name, p))),
);

const PAGES: RouteConfigEntry[] = [
  ...READER_PAGES.map((p) => p.path ? route(p.path, p.file, p.id ? { id: p.id } : {}) : index(p.file)),
  ...modulePages,
];

export default PAGES satisfies RouteConfig;
