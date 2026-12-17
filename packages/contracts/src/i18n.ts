// Single-language text helpers shared by the web app and the backend.

export type Phrase = string;
export type Text = string;
export type Translate = <T>(text: T) => T;

export const t: Translate = (text) => text;
export const L: Translate = (text) => text;

export function pagePath(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}
