import { config } from "../config.ts";

// Absolute links use the address from /admin (or the SITE_URL startup fallback), never the request Host:
// a CDN or proxy may send a different Host to the origin.
export const siteUrl = (path: string): string => `${config.siteUrl}${path}`;
export const itemUrl = (id: string): string => siteUrl(`/items/${id}`);
export const dailyUrl = (date: string): string => siteUrl(`/daily/${date}`);
export const periodUrl = (kind: "weekly", key: string): string => siteUrl(`/${kind}/${key}`);
