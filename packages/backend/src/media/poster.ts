// Share posters (1080×1440 PNG) for articles, made for phones: saved from the page or long-pressed in
// chat apps. Same font pipeline as the share cards; the QR code opens the article on the site.
import { createHash } from "node:crypto";
import { renderSVG } from "uqr";
import { SITE } from "@aihot/site";
import { brandMark, clamp, ensurePngFile, FALLBACK_FONTS, h, nameMark, renderPng, siteHost, type Node } from "./og.ts";

export const POSTER_TEMPLATE_VERSION = "poster-2026-09-29.1";
const WIDTH = 1080;
const HEIGHT = 1440;

export interface Poster {
  url: string;
  kicker: string;
  title: string;
  summary: string | null;
  source: string;
  date: string;
  score: number | null;
}

const INK = "#0e191b";
const ACCENT = "#176b75";

/** The poster's own words. */
interface Words { score: (n: number) => string; source: (name: string) => string; scan: string; read: string; tagline: string }
const WORDS: Words = {
  score: (n: number) => `精选 · ${n} 分`,
  source: (name: string) => `来源：${name}`,
  scan: "长按识别二维码",
  read: "阅读全文、中文译文与原文链接",
  tagline: SITE.tagline,
};

/** Every word a poster shows. */
export interface PosterText {
  kicker: string; title: string; titleSize: number; summary: string | null; source: string;
  score: string | null; scan: string; read: string; footer: string; date: string; host: string;
}

/** What a poster shows. */
export function posterText(p: Poster): PosterText {
  const words = WORDS;
  const text = chineseText(p, words);
  return {
    ...text, score: p.score !== null ? words.score(Math.round(p.score)) : null, scan: words.scan, read: words.read,
    footer: `${SITE.name} · ${words.tagline}`, date: p.date, host: siteHost(),
  };
}

type SetText = Omit<PosterText, "score" | "scan" | "read" | "footer" | "date" | "host">;

/** A poster's text cut by characters, as Chinese is: the summary takes the room the title leaves. */
function chineseText(p: Poster, words: Words): SetText {
  const title = clamp(p.title, 72);
  const len = [...title].length;
  return {
    kicker: clamp(p.kicker, 20),
    title,
    titleSize: len > 48 ? 58 : len > 30 ? 66 : 76,
    summary: p.summary ? clamp(p.summary, len > 48 ? 120 : len > 30 ? 150 : 180) : null,
    source: clamp(words.source(p.source), 34),
  };
}

async function tree(p: Poster): Promise<Node> {
  const { kicker, title, titleSize, summary, source, score, scan, read, footer, date, host } = posterText(p);
  const wrap = {};
  const qr = `data:image/svg+xml;base64,${Buffer.from(renderSVG(p.url, { border: 0, ecc: "M", blackColor: INK, whiteColor: "#ffffff" })).toString("base64")}`;
  return h(
    "div",
    {
      width: WIDTH,
      height: HEIGHT,
      display: "flex",
      flexDirection: "column",
      padding: "84px 88px 72px",
      fontFamily: "Noto Sans SC",
      color: INK,
      backgroundColor: "#f5f6f5",
      backgroundImage: "radial-gradient(circle at 100% 0%, rgba(23,107,117,0.16), rgba(245,246,245,0) 52%), radial-gradient(circle at 0% 100%, rgba(44,226,232,0.10), rgba(245,246,245,0) 45%)",
    },
    [
      h("div", { display: "flex", alignItems: "center", justifyContent: "space-between" }, [
        (await brandMark("wordmark.svg", 50)) ?? nameMark(44, INK, ACCENT),
        h("div", { display: "flex", fontSize: 26, color: "#66757a" }, date),
      ]),
      h("div", { display: "flex", alignItems: "center", marginTop: 96 }, [
        h("div", { width: 12, height: 12, borderRadius: 999, backgroundColor: ACCENT, marginRight: 16 }),
        h("div", { display: "flex", fontSize: 30, fontWeight: 700, color: ACCENT, letterSpacing: 1, ...wrap }, kicker),
        score !== null
          ? h("div", { display: "flex", marginLeft: 20, padding: "4px 16px", borderRadius: 999, backgroundColor: "rgba(23,107,117,0.09)", fontSize: 26, color: "#0f5a63" }, score)
          : null,
      ].filter(Boolean)),
      h("div", { display: "flex", marginTop: 30, fontSize: titleSize, fontWeight: 700, lineHeight: 1.3, color: INK, ...wrap }, title),
      summary ? h("div", { display: "flex", marginTop: 36, fontSize: 34, lineHeight: 1.7, color: "#3a484c", ...wrap }, summary) : null,
      h("div", { display: "flex", marginTop: 36, fontSize: 28, color: "#66757a", ...wrap }, source),
      h("div", { display: "flex", flex: 1 }),
      h(
        "div",
        { display: "flex", alignItems: "center", padding: "36px 40px", borderRadius: 32, backgroundColor: "#ffffff", boxShadow: "0 1px 2px rgba(14,25,27,0.06), 0 12px 32px rgba(14,25,27,0.07)" },
        [
          h("img", { width: 200, height: 200 }, undefined, { src: qr, width: 200, height: 200 }),
          h("div", { display: "flex", flexDirection: "column", marginLeft: 44, flex: 1 }, [
            h("div", { display: "flex", fontSize: 36, fontWeight: 700, color: INK }, scan),
            h("div", { display: "flex", marginTop: 14, fontSize: 28, lineHeight: 1.5, color: "#66757a" }, read),
            h("div", { display: "flex", marginTop: 22, fontSize: 26, color: ACCENT }, host),
          ]),
        ],
      ),
      h("div", { display: "flex", justifyContent: "center", marginTop: 40, fontSize: 24, color: "#98a4a7" }, footer),
    ].filter(Boolean),
  );
}

export function posterEtag(p: Poster): string {
  const hash = createHash("sha256").update(POSTER_TEMPLATE_VERSION).update(FALLBACK_FONTS.join()).update(siteHost());
  return hash.update(JSON.stringify(p)).digest("hex").slice(0, 24);
}

/** PNG bytes for a poster, from the disk cache when this exact poster was rendered before. */
export async function renderPoster(p: Poster): Promise<{ png: Buffer; etag: string }> {
  const etag = posterEtag(p);
  return { png: await renderPng(`poster-${etag}`, { width: WIDTH, height: HEIGHT }, () => tree(p)), etag };
}

/** Ensures the poster PNG exists on disk for zero-copy serving without loading bytes into RAM when already cached. */
export async function ensurePosterFile(p: Poster): Promise<{ file: string; relPath: string; etag: string }> {
  const etag = posterEtag(p);
  const loc = await ensurePngFile(`poster-${etag}`, { width: WIDTH, height: HEIGHT }, () => tree(p));
  return { ...loc, etag };
}
