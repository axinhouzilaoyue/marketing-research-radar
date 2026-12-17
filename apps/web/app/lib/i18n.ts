// 中文站点的文本与站内 API 路径辅助。
export { L, pagePath, t } from "@aihot/contracts/i18n";
export type { Phrase, Text, Translate } from "@aihot/contracts/i18n";

export function apiIn(path: string): string {
  return `/api/site${path}`;
}
