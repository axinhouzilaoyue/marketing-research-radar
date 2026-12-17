// Report prompts live in industry/prompts/*.md, so changing the wording is a text edit.
// Two template forms:
//   {{name}}     a value the calling step passes (plus siteName, from site/site.ts)
//   {{> file}}   another prompt file, inserted as it is
// A missing value or file is an error, never a silent blank. Versions are content hashes.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SITE } from "@aihot/site";
import { REPO_ROOT } from "../config.ts";

const DIR = path.join(REPO_ROOT, "industry/prompts");
const TOKEN = /\{\{(>\s*)?([A-Za-z][\w.-]*)\s*\}\}/g;

const files = new Map<string, string>();

function raw(name: string): string {
  let text = files.get(name);
  if (text === undefined) {
    text = readFileSync(path.join(DIR, `${name}.md`), "utf8");
    files.set(name, text);
  }
  return text;
}

function expandText(text: string, seen: string[]): { text: string; used: string[] } {
  const used: string[] = [];
  const expanded = text.replace(TOKEN, (token, include: string | undefined, key: string) => {
    if (!include) return token;
    const inner = expand(key, seen);
    used.push(...inner.used);
    return inner.text;
  });
  return { text: expanded, used };
}

function expand(name: string, seen: string[] = []): { text: string; used: string[] } {
  if (seen.includes(name)) throw new Error(`prompt include cycle: ${[...seen, name].join(" → ")}`);
  const inner = expandText(raw(name), [...seen, name]);
  return { text: inner.text, used: [name, ...inner.used] };
}

function fill(name: string, text: string, values: Record<string, string>): string {
  const all: Record<string, string> = { siteName: SITE.name, ...values };
  return text.replace(TOKEN, (_token, _include, key: string) => {
    const value = all[key];
    if (value === undefined) throw new Error(`prompt ${name}: no value for {{${key}}}`);
    return value;
  });
}

/** A prompt with its values filled in. */
export function promptText(name: string, values: Record<string, string> = {}): string {
  return fill(name, expand(name).text, values);
}

/** `name@hash` over the files a prompt reads, so any edit shows up as a new version. */
export function promptVersion(...names: string[]): string {
  const used = [...new Set(names.flatMap((n) => expand(n).used))].sort();
  const hash = createHash("sha256");
  for (const n of used) hash.update(`${n}\n${raw(n)}\n`);
  return `${names.join("+")}@${hash.digest("hex").slice(0, 10)}`;
}
