// Image fetch, resize and cache, shared by the signed image proxy and the vision analysis: a (mode, url)
// is fetched once through the egress route and both get the same file.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants } from "node:zlib";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp, { type Metadata, type Sharp } from "sharp";
import { config } from "../config.ts";
import { guardedFetch, HttpStatusError, type GuardedResponse } from "../lib/http-fetch.ts";
import { sha256 } from "../lib/ids.ts";
import { originalImageSource } from "../lib/image-url.ts";
import { IMAGE_WIDTHS } from "./renditions.ts";
import { isGifUrl, X_VIDEO_MODE } from "./imgproxy.ts";
import { isXVideoUrl } from "../lib/video-url.ts";
import { recordUpstream, upstreamAllowed } from "./upstream.ts";

// Bound libvips native thread pool and operation cache so media transcoding stays within predictable CPU and memory.
sharp.concurrency(2);
sharp.cache({ memory: 32, files: 10, items: 50 });

/** Maximum decoded pixel count for a single still image (e.g. 8000×8000 or 4000×16000 infographic). */
export const IMAGE_MAX_PIXELS = 64_000_000;

function isGifHeader(buf: Buffer): boolean {
  if (buf.length < 13) return false;
  const sig = buf.subarray(0, 6).toString("ascii");
  return sig === "GIF89a" || sig === "GIF87a";
}

function isCompleteGifBytes(buf: Buffer): boolean {
  return isGifHeader(buf) && buf[buf.length - 1] === 0x3b;
}

const CACHE_DIR = path.join(config.dataDir, "imgcache");
const ORIGINAL_TTL_MS = 60_000;
const PROXY_MAX_BYTES = 15 * 1024 * 1024;
const ORIGINAL_MAX_BYTES = 32 * 1024 * 1024;
const ORIGINAL_MAX_ENTRIES = 32;
export const SVG_PASSTHROUGH_MAX_BYTES = 128 * 1024;
interface OriginalEntry { value: GuardedResponse; until: number; urlHash: string }
const recentOriginals = new Map<string, OriginalEntry>();
const originalKeysByHash = new Map<string, Set<string>>();
let originalBytes = 0;
export interface PreparedImage {
  body: Buffer;
  type: string;
}
export interface MediaFileResult {
  file: string;
  relPath: string;
  size: number;
  type: string;
  etag: string;
  /** Only set when bytes are already in RAM (small hot cache hit or cold produce); never readFile'd on large disk hits. */
  body?: Buffer;
}
const inflight = new Map<string, Promise<PreparedImage>>();
const originals = new Map<string, Promise<GuardedResponse>>();
const failures = new Map<string, { until: number; error: unknown }>();

// Bounded hot memory LRU for small finalized renditions (avatars, icons, thumbnails) and a lightweight
// metadata LRU for finalized disk renditions so X-Accel-Redirect and streaming avoid reading file bodies.
// Validated by file mtime + size so cross-process cache replacements stay coherent.
const compressSvg = promisify(brotliCompress);
let hotImageLimit = 48 * 1024 * 1024;
const HOT_IMAGE_MAX_ITEM_BYTES = 192 * 1024;
const DISK_META_MAX_ENTRIES = 8_192;
interface HotImageEntry { body: Buffer; type: string; mtimeMs: number; etag: string; urlHash: string }
interface DiskMetaEntry { file: string; relPath: string; size: number; mtimeMs: number; type: string; etag: string; urlHash: string }
const hotImages = new Map<string, HotImageEntry>();
const hotKeysByHash = new Map<string, Set<string>>();
let hotImageBytes = 0;
const diskMeta = new Map<string, DiskMetaEntry>();
const diskMetaKeysByHash = new Map<string, Set<string>>();
/** Side-channel ETag table keyed by the returned Buffer, preserving PreparedImage's exact object shape. */
const bufferEtags = new WeakMap<Buffer, string>();

function addHashIndex(index: Map<string, Set<string>>, hash: string, key: string): void {
  let set = index.get(hash);
  if (!set) {
    set = new Set();
    index.set(hash, set);
  }
  set.add(key);
}

function removeHashIndex(index: Map<string, Set<string>>, hash: string, key: string): void {
  const set = index.get(hash);
  if (!set) return;
  set.delete(key);
  if (set.size === 0) index.delete(hash);
}

function deleteHotImage(key: string): void {
  const prev = hotImages.get(key);
  if (!prev) return;
  hotImageBytes -= prev.body.length;
  hotImages.delete(key);
  removeHashIndex(hotKeysByHash, prev.urlHash, key);
}

function deleteDiskMeta(key: string): void {
  const prev = diskMeta.get(key);
  if (!prev) return;
  diskMeta.delete(key);
  removeHashIndex(diskMetaKeysByHash, prev.urlHash, key);
}

function deleteOriginal(key: string): void {
  const prev = recentOriginals.get(key);
  if (!prev) return;
  originalBytes -= prev.value.body.length;
  recentOriginals.delete(key);
  removeHashIndex(originalKeysByHash, prev.urlHash, key);
}

function rememberDiskMeta(key: string, entry: DiskMetaEntry): void {
  if (diskMeta.has(key)) deleteDiskMeta(key);
  while (diskMeta.size >= DISK_META_MAX_ENTRIES) {
    const oldest = diskMeta.keys().next().value;
    if (oldest === undefined) break;
    deleteDiskMeta(oldest);
  }
  diskMeta.set(key, entry);
  addHashIndex(diskMetaKeysByHash, entry.urlHash, key);
}

export function computeImageEtag(type: string, body: Buffer): string {
  return `"${createHash("sha256").update(type).update("\0").update(body).digest("hex")}"`;
}

async function streamFileEtag(file: string, type: string): Promise<string> {
  const hash = createHash("sha256").update(type).update("\0");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return `"${hash.digest("hex")}"`;
}

export function preparedImageEtag(image: Pick<PreparedImage, "body" | "type">): string {
  let etag = bufferEtags.get(image.body);
  if (!etag) {
    etag = computeImageEtag(image.type, image.body);
    bufferEtags.set(image.body, etag);
  }
  return etag;
}

function parseEtagSidecar(raw: string | null, bytes: number, type: string): string | null {
  if (!raw) return null;
  const parts = raw.split("\t");
  if (parts.length !== 3 || Number(parts[0]) !== bytes || parts[1] !== type || !parts[2]) return null;
  return parts[2];
}

export function setHotImageCacheLimit(maxBytes: number): void {
  hotImageLimit = maxBytes;
  for (const key of [...hotImages.keys()]) {
    if (hotImageBytes <= maxBytes) break;
    deleteHotImage(key);
  }
}

const EVICTABLE_MODES = [
  ...Object.keys(IMAGE_WIDTHS),
  X_VIDEO_MODE,
];

/** Whether any in-memory media caches currently hold entries (used to skip needless background refreshes). */
export function hasHotMedia(): boolean {
  return hotImages.size > 0 || diskMeta.size > 0 || recentOriginals.size > 0;
}

/** Drops all in-memory cached images, disk metadata and originals. */
export function clearHotMediaCaches(): void {
  hotImages.clear();
  hotKeysByHash.clear();
  hotImageBytes = 0;
  diskMeta.clear();
  diskMetaKeysByHash.clear();
  recentOriginals.clear();
  originalKeysByHash.clear();
  originalBytes = 0;
}

function evictIndexByHashes(index: Map<string, Set<string>>, hashes: ReadonlySet<string>, removeKey: (key: string) => void): void {
  if (index.size === 0 || hashes.size === 0) return;
  if (hashes.size <= index.size) {
    for (const hash of hashes) {
      const keys = index.get(hash);
      if (!keys) continue;
      for (const key of [...keys]) removeKey(key);
    }
    return;
  }
  for (const [hash, keys] of [...index.entries()]) {
    if (!hashes.has(hash)) continue;
    for (const key of [...keys]) removeKey(key);
  }
}

/** Precisely evicts only the revoked upstream URL hashes from in-memory caches without clearing unrelated entries. */
export function evictHotMediaByHashes(hashes: ReadonlySet<string> | Iterable<string>): void {
  const set = hashes instanceof Set ? hashes : new Set(hashes);
  if (set.size === 0) return;
  evictIndexByHashes(hotKeysByHash, set, deleteHotImage);
  evictIndexByHashes(diskMetaKeysByHash, set, deleteDiskMeta);
  evictIndexByHashes(originalKeysByHash, set, deleteOriginal);
}

/** Evicts every cached rendition on disk and in memory for revoked upstream media URLs. */
export async function evictCachedMedia(urls: Iterable<string>): Promise<void> {
  const unique = [...new Set(urls)];
  if (unique.length === 0) return;
  const urlSet = new Set(unique);
  evictHotMediaByHashes(new Set(unique.map(sha256)));
  for (const key of failures.keys()) {
    const sep = key.lastIndexOf("|");
    if (sep >= 0 && urlSet.has(key.slice(sep + 1))) failures.delete(key);
  }
  const deletions: Promise<void>[] = [];
  for (const url of unique) {
    for (const mode of EVICTABLE_MODES) {
      const file = cacheFile(url, mode);
      for (const suffix of ["", ".type", ".etag", ".prepared"]) {
        deletions.push(rm(`${file}${suffix}`, { force: true }).catch(() => {}));
      }
    }
  }
  await Promise.all(deletions);
}

function rememberHotImage(key: string, entry: HotImageEntry): void {
  if (!hotImageLimit || entry.body.length > Math.min(HOT_IMAGE_MAX_ITEM_BYTES, hotImageLimit)) return;
  if (hotImages.has(key)) deleteHotImage(key);
  while (hotImageBytes + entry.body.length > hotImageLimit) {
    const oldest = hotImages.keys().next().value;
    if (oldest === undefined) break;
    deleteHotImage(oldest);
  }
  hotImages.set(key, entry);
  hotImageBytes += entry.body.length;
  addHashIndex(hotKeysByHash, entry.urlHash, key);
}

function attachEtag(
  file: string,
  relPath: string,
  key: string,
  url: string,
  image: PreparedImage,
  sidecar: string | null,
  mtimeMs: number | null,
): PreparedImage {
  const cached = parseEtagSidecar(sidecar, image.body.length, image.type);
  const etag = cached ?? computeImageEtag(image.type, image.body);
  bufferEtags.set(image.body, etag);
  if (!cached) {
    void writeFile(`${file}.etag`, `${image.body.length}\t${image.type}\t${etag}`).catch(() => {});
  }
  if (mtimeMs !== null) {
    const urlHash = sha256(url);
    rememberDiskMeta(key, { file, relPath, size: image.body.length, mtimeMs, type: image.type, etag, urlHash });
    rememberHotImage(key, { body: image.body, type: image.type, mtimeMs, etag, urlHash });
  }
  return image;
}

/**
 * How long a failed image is kept failed, in seconds (here and at the CDN). A server that refuses it or no
 * longer has it keeps doing so: production 10-20..10-28, the same images were refused for days and fetched
 * ~1,400 times each at a minute apiece. A timeout, a 5xx or a dropped connection may be gone a minute later.
 */
export function failureSeconds(error: unknown): number {
  return error instanceof HttpStatusError && [401, 403, 404, 410].includes(error.status) ? 6 * 3600 : 60;
}

// Responsive candidates and a later lightbox can request the same source in successive turns.
// Keep at most 32 MiB / 32 originals for one minute as well as sharing in-flight downloads.
function pruneOriginals(now: number): void {
  for (const [key, entry] of [...recentOriginals.entries()]) {
    if (entry.until <= now) deleteOriginal(key);
  }
}

function rememberOriginal(key: string, url: string, value: GuardedResponse): void {
  const now = Date.now();
  pruneOriginals(now);
  if (value.body.length > ORIGINAL_MAX_BYTES) return;
  if (recentOriginals.has(key)) deleteOriginal(key);
  while (recentOriginals.size >= ORIGINAL_MAX_ENTRIES || originalBytes + value.body.length > ORIGINAL_MAX_BYTES) {
    const first = recentOriginals.keys().next().value;
    if (first === undefined) break;
    deleteOriginal(first);
  }
  const urlHash = sha256(url);
  recentOriginals.set(key, { value, until: now + ORIGINAL_TTL_MS, urlHash });
  originalBytes += value.body.length;
  addHashIndex(originalKeysByHash, urlHash, key);
}
function original(url: string, maxBytes = PROXY_MAX_BYTES): Promise<GuardedResponse> {
  const gif = isGifUrl(url);
  const key = `${maxBytes}|${gif ? "gif|" : ""}${url}`;
  pruneOriginals(Date.now());
  const recent = recentOriginals.get(key);
  if (recent) {
    recentOriginals.delete(key);
    recentOriginals.set(key, recent);
    return Promise.resolve(recent.value);
  }
  const failed = failures.get(key);
  if (failed && failed.until > Date.now()) return Promise.reject(failed.error);
  failures.delete(key);
  let job = originals.get(key);
  if (!job) {
    job = fetchOriginal(url, maxBytes).then((res) => {
      rememberOriginal(key, url, res);
      return res;
    }).catch((error: unknown) => {
      // A failed original is not refetched while its failure is kept; this also coalesces failures across signed
      // modes. Budget failures must be rechecked against the current minute instead of being cached.
      if (error instanceof ImageBudgetExceeded) throw error;
      failures.set(key, { until: Date.now() + failureSeconds(error) * 1000, error });
      if (failures.size > 512) failures.delete(failures.keys().next().value!);
      throw error;
    }).finally(() => originals.delete(key));
    originals.set(key, job);
  }
  return job;
}

async function fetchOriginal(url: string, maxBytes: number): Promise<GuardedResponse> {
  const allowed = upstreamAllowed();
  if (!allowed.ok) throw new ImageBudgetExceeded(allowed.reason);
  const video = isXVideoUrl(url);
  const gif = isGifUrl(url);
  // Request image/gif ahead of WebP/AVIF for .gif URLs so auto-format CDNs do not convert GIFs to
  // WebP/AVIF and lose their animation.
  const accept = video ? "video/mp4"
    : gif ? "image/gif,image/*;q=0.8"
    : "image/avif,image/webp,image/*,*/*;q=0.8";
  const source = originalImageSource(url);
  const res = await guardedFetch(source, {
    timeoutMs: 20_000, maxBytes,
    headers: { accept },
    ...(video || source !== url ? { redirectPolicy: "same-origin" as const } : {}),
  });
  recordUpstream(res.body.length);
  if (res.status !== 200) throw new HttpStatusError(res.status, `upstream ${res.status}`);
  if (res.body.length > PROXY_MAX_BYTES && !isGifHeader(res.body)) throw new Error("large preview source is not GIF");
  return res;
}

/**
 * The largest picture in a Windows icon (favicon.ico), as something sharp reads: PNG entries as they
 * are, 32- and 24-bit bitmap entries as raw RGBA. Other depths are skipped.
 */
export function decodeIco(buf: Buffer): Buffer | { raw: Buffer; width: number; height: number } | null {
  if (buf.length < 6 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return null;
  const entries = Array.from({ length: buf.readUInt16LE(4) }, (_, i) => 6 + i * 16)
    .filter((at) => at + 16 <= buf.length)
    .map((at) => ({ size: buf[at] || 256, bytes: buf.readUInt32LE(at + 8), offset: buf.readUInt32LE(at + 12) }))
    .filter((e) => e.offset + e.bytes <= buf.length)
    .sort((a, b) => b.size - a.size);
  for (const e of entries) {
    const data = buf.subarray(e.offset, e.offset + e.bytes);
    if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return Buffer.from(data);
    if (data.length < 40) continue;
    const width = data.readInt32LE(4);
    const height = Math.abs(data.readInt32LE(8)) / 2;
    const bits = data.readUInt16LE(14);
    if ((bits !== 32 && bits !== 24) || width <= 0 || height <= 0) continue;
    const stride = Math.ceil((width * bits) / 32) * 4;
    const pixels = data.subarray(data.readUInt32LE(0));
    if (pixels.length < stride * height) continue;
    const raw = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
      const row = pixels.subarray((height - 1 - y) * stride);
      for (let x = 0; x < width; x++) {
        const p = x * (bits / 8);
        const o = (y * width + x) * 4;
        raw[o] = row[p + 2]!;
        raw[o + 1] = row[p + 1]!;
        raw[o + 2] = row[p]!;
        raw[o + 3] = bits === 32 ? row[p + 3]! : 255;
      }
    }
    return { raw, width, height };
  }
  return null;
}

/** The upstream budget is spent (upstream.ts): uncached images wait for the window to reset. */
export class ImageBudgetExceeded extends Error {}

/** The cached rendition of an image for a mode, fetched and resized on first use. */
export function produceImage(url: string, mode: string): Promise<PreparedImage> {
  const key = `${mode}|${url}`;
  let job = inflight.get(key);
  if (!job) {
    job = produce(url, mode).finally(() => inflight.delete(key));
    inflight.set(key, job);
  }
  return job;
}

function cacheRelPath(url: string, mode: string): string {
  const key = createHash("sha256").update(`${mode}|${url}`).digest("hex");
  return `${key.slice(0, 2)}/${key}`;
}

function cacheFile(url: string, mode: string): string {
  return path.join(CACHE_DIR, cacheRelPath(url, mode));
}

async function tryFinalizedDiskHit(url: string, mode: string): Promise<MediaFileResult | null> {
  const key = `${mode}|${url}`;
  const relPath = cacheRelPath(url, mode);
  const file = path.join(CACHE_DIR, relPath);

  const metaHit = diskMeta.get(key);
  const hotHit = hotImages.get(key);
  if (metaHit || hotHit) {
    const info = await stat(file, { throwIfNoEntry: false });
    if (info) {
      if (metaHit && metaHit.size === info.size && metaHit.mtimeMs === info.mtimeMs) {
        diskMeta.delete(key);
        diskMeta.set(key, metaHit);
        let body: Buffer | undefined;
        if (hotHit && hotHit.body.length === info.size && hotHit.mtimeMs === info.mtimeMs) {
          hotImages.delete(key);
          hotImages.set(key, hotHit);
          bufferEtags.set(hotHit.body, hotHit.etag);
          body = hotHit.body;
        } else if (hotHit) {
          deleteHotImage(key);
        }
        return {
          file,
          relPath,
          size: metaHit.size,
          type: metaHit.type,
          etag: metaHit.etag,
          ...(body ? { body } : {}),
        };
      }
      if (hotHit && hotHit.body.length === info.size && hotHit.mtimeMs === info.mtimeMs) {
        hotImages.delete(key);
        hotImages.set(key, hotHit);
        bufferEtags.set(hotHit.body, hotHit.etag);
        rememberDiskMeta(key, { file, relPath, size: info.size, mtimeMs: info.mtimeMs, type: hotHit.type, etag: hotHit.etag, urlHash: hotHit.urlHash });
        return {
          file,
          relPath,
          size: info.size,
          type: hotHit.type,
          etag: hotHit.etag,
          body: hotHit.body,
        };
      }
    }
    if (metaHit) deleteDiskMeta(key);
    if (hotHit) deleteHotImage(key);
  }

  // Finalized disk hit without reading file bytes into V8 heap (zero-copy for X-Accel-Redirect and large MP4/image streams).
  const info = await stat(file, { throwIfNoEntry: false });
  if (!info) return null;
  const [meta, sidecar] = await Promise.all([
    readFile(`${file}.type`, "utf8").catch(() => null),
    readFile(`${file}.etag`, "utf8").catch(() => null),
  ]);
  if (!meta) return null;
  let etag = parseEtagSidecar(sidecar, info.size, meta);
  if (meta === "video/mp4") {
    if (!etag) {
      etag = await streamFileEtag(file, meta);
      void writeFile(`${file}.etag`, `${info.size}\t${meta}\t${etag}`).catch(() => {});
    }
    rememberDiskMeta(key, { file, relPath, size: info.size, mtimeMs: info.mtimeMs, type: meta, etag, urlHash: sha256(url) });
    return { file, relPath, size: info.size, type: meta, etag };
  }
  if (!etag) return null;
  if (meta === "image/svg+xml" && info.size > SVG_PASSTHROUGH_MAX_BYTES && !(await stat(`${file}.prepared`, { throwIfNoEntry: false }))) return null;
  rememberDiskMeta(key, { file, relPath, size: info.size, mtimeMs: info.mtimeMs, type: meta, etag, urlHash: sha256(url) });
  return { file, relPath, size: info.size, type: meta, etag };
}

/**
 * Resolves a cached or freshly prepared rendition as a disk descriptor for HTTP serving (X-Accel-Redirect
 * or streaming createReadStream), avoiding full-file readFile into V8 heap on finalized disk hits.
 */
export async function prepareMediaFile(url: string, mode: string): Promise<MediaFileResult> {
  const hit = await tryFinalizedDiskHit(url, mode);
  if (hit) return hit;
  const relPath = cacheRelPath(url, mode);
  const file = path.join(CACHE_DIR, relPath);
  const image = await produceImage(url, mode);
  return {
    file,
    relPath,
    size: image.body.length,
    type: image.type,
    etag: preparedImageEtag(image),
    body: image.body,
  };
}

async function saveImage(file: string, image: { body: Buffer; type: string }): Promise<string> {
  const tmp = `${file}.${randomUUID()}.tmp`;
  const etag = computeImageEtag(image.type, image.body);
  bufferEtags.set(image.body, etag);
  await Promise.all([
    writeFile(tmp, image.body),
    writeFile(`${tmp}.type`, image.type),
    writeFile(`${tmp}.etag`, `${image.body.length}\t${image.type}\t${etag}`),
  ]);
  await rename(tmp, file);
  await rename(`${tmp}.type`, `${file}.type`);
  await rename(`${tmp}.etag`, `${file}.etag`).catch(() => {});
  return etag;
}

async function cachedImage(file: string, body: Buffer, type: string, mode: string): Promise<PreparedImage> {
  if (type === "image/svg+xml" && body.length > SVG_PASSTHROUGH_MAX_BYTES) {
    if (await readFile(`${file}.prepared`).then(() => true, () => false)) return { body, type };
    const image = await resizeImage(body, type, mode);
    if (image.type === "image/svg+xml") await writeFile(`${file}.prepared`, "original");
    else await saveImage(file, image);
    return image;
  }
  return { body, type };
}

// Previously published images can still have a full rendition after their upstream URL goes away.
async function readingSource(url: string): Promise<Buffer> {
  const gif = isGifUrl(url);
  try {
    const body = await readFile(cacheFile(url, "full"));
    if (!gif || isGifHeader(body)) return body;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return (await original(url, gif ? ORIGINAL_MAX_BYTES : PROXY_MAX_BYTES)).body;
}

async function produce(url: string, mode: string): Promise<PreparedImage> {
  const key = `${mode}|${url}`;
  const relPath = cacheRelPath(url, mode);
  const file = path.join(CACHE_DIR, relPath);
  const hot = hotImages.get(key);
  if (hot) {
    const info = await stat(file).catch(() => null);
    if (info && info.size === hot.body.length && info.mtimeMs === hot.mtimeMs) {
      hotImages.delete(key);
      hotImages.set(key, hot);
      bufferEtags.set(hot.body, hot.etag);
      return { body: hot.body, type: hot.type };
    }
    deleteHotImage(key);
  }
  try {
    const [body, meta, sidecar, info] = await Promise.all([
      readFile(file),
      readFile(`${file}.type`, "utf8"),
      readFile(`${file}.etag`, "utf8").catch(() => null),
      stat(file),
    ]);
    const img = await cachedImage(file, body, meta, mode);
    return attachEtag(file, relPath, key, url, img, sidecar, info.mtimeMs);
  } catch {
    // not cached
  }
  if (mode === "reading") {
    const body = await readingSource(url);
    const preview = await resizeImage(body, "", mode);
    await mkdir(path.dirname(file), { recursive: true });
    const etag = await saveImage(file, preview);
    const info = await stat(file).catch(() => null);
    return attachEtag(file, relPath, key, url, preview, `${preview.body.length}\t${preview.type}\t${etag}`, info?.mtimeMs ?? null);
  }
  const res = await original(url, isGifUrl(url) ? ORIGINAL_MAX_BYTES : PROXY_MAX_BYTES);
  const suppliedType = res.headers.get("content-type") ?? "";
  if (mode === X_VIDEO_MODE && (suppliedType.split(";")[0] !== "video/mp4" || res.body.toString("ascii", 4, 8) !== "ftyp")) {
    throw new Error("upstream did not serve an MP4");
  }
  const image = mode === X_VIDEO_MODE ? { body: res.body, type: "video/mp4" } : await resizeImage(res.body, suppliedType, mode);
  await mkdir(path.dirname(file), { recursive: true });
  const etag = await saveImage(file, image);
  if (image.type === "image/svg+xml" && image.body.length > SVG_PASSTHROUGH_MAX_BYTES) await writeFile(`${file}.prepared`, "original");
  const prepared = await cachedImage(file, image.body, image.type, mode);
  const info = await stat(file).catch(() => null);
  return attachEtag(file, relPath, key, url, prepared, `${prepared.body.length}\t${prepared.type}\t${etag}`, info?.mtimeMs ?? null);
}

/** Deterministic output for a signed rendition: the request's Accept header never changes the bytes. */
export function resizeImage(body: Buffer, upstreamType: string, mode: string): Promise<{ body: Buffer; type: string }> {
  return encodeImage(body, upstreamType, mode, true);
}

/** A bitmap for consumers that cannot read SVG, using the same dimensions and encoder. */
export function rasterImage(body: Buffer, upstreamType: string, mode: string): Promise<{ body: Buffer; type: string }> {
  return encodeImage(body, upstreamType, mode, false);
}

/** A picture resized for its rendition and not yet encoded, or bytes that stay as they are (animations, compact vectors). */
type Still = { kept: { body: Buffer; type: string } } | { image: Sharp; type: string; ico: boolean; avatar: boolean };

async function stillRendition(body: Buffer, upstreamType: string, mode: string, vectors: boolean): Promise<Still> {
  const ico = decodeIco(body);
  const suppliedType = upstreamType.split(";")[0]!.trim().toLowerCase();
  // Google Storage serves some real WebP images as generic binary. Decode their metadata before
  // accepting them; a missing MIME type must not turn HTML/error pages into successful images.
  const binary = suppliedType === "application/octet-stream" || suppliedType === "binary/octet-stream" || suppliedType === "";
  if (!suppliedType.startsWith("image/") && !ico && !binary) throw new Error("upstream is not an image");
  // Some favicon endpoints label a standalone PNG as an icon. Recognize its bytes before
  // requiring the ICO container; the image decoder still verifies the complete payload.
  const pngIcon = /icon$/.test(suppliedType) && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  let type = ico || pngIcon ? "image/png" : suppliedType;
  if (/icon$/.test(type) && !ico) throw new Error("unreadable icon");
  const avatar = mode === "avatar" || mode.startsWith("avatar-");
  const width = IMAGE_WIDTHS[mode as keyof typeof IMAGE_WIDTHS] ?? 1600;
  const raw = ico && !Buffer.isBuffer(ico) ? { raw: { width: ico.width, height: ico.height, channels: 4 as const } } : {};
  const input = ico && !Buffer.isBuffer(ico) ? ico.raw : ico ?? body;
  let meta: Metadata;
  try {
    meta = await sharp(input, { ...raw, failOn: "none", limitInputPixels: IMAGE_MAX_PIXELS }).metadata();
  } catch (error) {
    // An oversized complete GIF passes through untouched; truncated or corrupt files still fail.
    if (
      (type === "image/gif" || isGifHeader(body))
      && isCompleteGifBytes(body)
      && error instanceof Error
      && /pixel limit/i.test(error.message)
    ) {
      return { kept: { body, type } };
    }
    throw error;
  }
  if (binary && !ico) {
    if (!meta.mediaType?.startsWith("image/")) throw new Error("upstream is not an image");
    type = meta.mediaType;
  }
  // Animations are served as-is in every rendition: resizing would flatten them to a single frame.
  if ((meta.pages ?? 1) > 1 || type === "image/gif" || isGifHeader(body)) return { kept: { body, type: type === "image/gif" || isGifHeader(body) ? "image/gif" : type } };
  // Small vectors are already compact and remain sharp at every zoom level. Rasterize oversized
  // SVGs (often screenshots embedded as base64) and avatars at their actual display rendition.
  if (vectors && type === "image/svg+xml" && !avatar && (body.length <= SVG_PASSTHROUGH_MAX_BYTES || (meta.width !== undefined && meta.width < width))) return { kept: { body, type } };
  const density = type === "image/svg+xml" && meta.width ? Math.max(72, Math.min(300, Math.ceil(width / meta.width * 72))) : 72;
  let image = sharp(input, { ...raw, failOn: "none", density, limitInputPixels: IMAGE_MAX_PIXELS }).rotate();
  image = avatar ? image.resize(width, width, { fit: "cover" }) : image.resize({ width, withoutEnlargement: true });
  return { image, type, ico: Boolean(ico), avatar };
}

async function encodeImage(body: Buffer, upstreamType: string, mode: string, vectors: boolean): Promise<{ body: Buffer; type: string }> {
  const still = await stillRendition(body, upstreamType, mode, vectors);
  if ("kept" in still) return still.kept;
  const { image, type, ico, avatar } = still;
  if (mode === "reading") {
    const webp = await image.webp({ quality: 76, alphaQuality: 100, smartSubsample: true, effort: 4 }).toBuffer();
    return { body: webp, type: "image/webp" };
  }
  // Screenshots and transparent PNGs benefit most from modern encoding. Already lossy JPEGs
  // measured larger at WebP 88, so retain their established encoder/quality instead of growing them.
  if (ico || type === "image/png" || type === "image/svg+xml") {
    const webp = await image.webp({ quality: 88, alphaQuality: 100, smartSubsample: true, effort: 4 }).toBuffer();
    // SVG is compressed as text in transit. Rasterizing a compact transfer would add bytes even
    // when its uncompressed file is larger; retain its sharp vector representation in that case.
    if (vectors && type === "image/svg+xml" && !avatar && webp.length >= (await compressSvg(body, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 },
    })).length) return { body, type };
    return { body: webp, type: "image/webp" };
  }
  if (type === "image/webp") return { body: await image.webp({ quality: 82 }).toBuffer(), type };
  return { body: await image.jpeg({ quality: 82, mozjpeg: true }).toBuffer(), type: "image/jpeg" };
}
