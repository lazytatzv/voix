// Shared helpers for the headless renderer and its render workers.
// Kept dependency-light so both the main process and `node --import tsx`
// workers can import it cheaply.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, GlobalFonts, Image as NapiImage } from '@napi-rs/canvas';

export const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname);

export function log(message: string): void {
  process.stderr.write(`[voix-headless] ${message}\n`);
}

export function expandHome(p: string): string {
  return p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
}

/** Install the browser-ish globals the image cache expects (napi-rs canvas). */
export function setupCanvasGlobals(): void {
  // skia's Image implements the browser API used by imageCache, including
  // asynchronous data-URL decoding and naturalWidth/naturalHeight.
  (globalThis as Record<string, unknown>).Image = NapiImage;
  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => (tag === 'canvas' ? createCanvas(1, 1) : {}),
  };
}

export function registerFonts(verbose = true): void {
  const dirs = [
    process.env.VOIX_FONTS_DIR,
    path.join(REPO_ROOT, 'scripts', 'fonts'),
    path.join(os.homedir(), '.local', 'share', 'fonts'),
  ].filter(Boolean) as string[];
  let registered = 0;
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!/\.(ttf|otf|ttc)$/i.test(file)) continue;
      try {
        const alias = /zenkaku/i.test(file)
          ? 'Zen Kaku Gothic New'
          : /zenmaru/i.test(file)
            ? 'Zen Maru Gothic'
            : /yusei/i.test(file)
              ? 'Yusei Magic'
              : /notosans(jp|cjk)/i.test(file)
                ? 'Noto Sans JP'
                : undefined;
        if (GlobalFonts.registerFromPath(path.join(dir, file), alias)) registered += 1;
      } catch {
        // Skip unreadable fonts; system fallbacks still apply.
      }
    }
  }
  // System fallback: Noto Sans CJK installed via fontconfig.
  const systemCandidates = [
    '/usr/share/fonts/noto-cjk/NotoSansCJK-Bold.ttc',
    '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
  ];
  for (const candidate of systemCandidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      if (GlobalFonts.registerFromPath(candidate, 'Noto Sans JP')) registered += 1;
    } catch {
      // Ignore duplicate registrations.
    }
  }
  if (verbose) log(`Fonts registered: ${registered}`);
}

/* ------------------------------------------------------------------ *
 * PiP video frame expansion (headless export)
 * ------------------------------------------------------------------ */

import type { VideoItem } from '../src/types';

export interface PipExtractPlan {
  /** Directory the PNG frames (f_000001.png…) are written to. */
  dir: string;
  /** Frames are sampled from the clip at this rate (≤ overlayFps, ≤ 30). */
  fps: number;
  /** Number of frames actually extracted (≤ ceil(duration * fps)). */
  count: number;
  /** Ready-to-spawn ffmpeg arguments (input already opened by caller). */
  args: string[];
  /** Source seek/trim window. */
  seek: number;
  trim: number;
}

/** Compute a deterministic frame count for an overlay frame budget. */
export function pipFrameCount(duration: number, fps: number): number {
  if (!Number.isFinite(duration) || duration <= 0 || fps <= 0) return 0;
  return Math.min(1200, Math.max(1, Math.ceil(duration * fps)));
}

/** Build the ffmpeg filter chain + output pattern for one PiP clip. */
export function pipExtractPlan(
  item: VideoItem,
  framesDir: string,
  overlayFps: number,
  sourceDuration?: number
): PipExtractPlan {
  const fps = Math.max(1, Math.min(overlayFps || 30, 30));
  const speed = Math.max(0.25, Math.min(4, item.speed ?? 1));
  const w = Math.max(2, Math.round((item.width ?? 640) / 2) * 2);
  const h = Math.max(2, Math.round((item.height ?? 360) / 2) * 2);
  const fit = item.fit ?? 'cover';
  const fitChain = fit === 'stretch'
    ? `scale=${w}:${h}`
    : fit === 'contain'
      ? `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black`
      : `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`;
  const count = pipFrameCount(item.duration, fps);
  // Sample the item timeline at `fps`; account for playback speed so the
  // clip plays at the rate the GUI preview shows.
  const trim = count / fps * speed;
  const seek = Math.max(0, item.offsetTime ?? 0);
  return {
    dir: framesDir,
    fps,
    count,
    seek,
    trim,
    args: [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', seek.toFixed(3),
      '-t', trim.toFixed(3),
      '-i', item.src,
      '-vf', `fps=${(fps * speed).toFixed(6)},${fitChain},setsar=1`,
      '-frames:v', String(count),
      path.join(framesDir, 'f_%06d.png'),
    ],
    ...(sourceDuration !== undefined ? {} : {}),
  };
}

/**
 * Synchronous PiP frame loader for workers: decodes `f_%06d.png` on demand
 * with a small LRU so strided (parallel) and sequential (serial) frame loops
 * both stay memory-bounded. Returns the decoded image or null.
 */
export function createVideoFrameLoader(cacheSize = 16) {
  const cache = new Map<string, unknown>();
  return (item: VideoItem, index: number): unknown | null => {
    if (!item.framesDir) return null;
    const file = path.join(item.framesDir, `f_${String(index + 1).padStart(6, '0')}.png`);
    const hit = cache.get(file);
    if (hit) return hit;
    try {
      const img = new NapiImage();
      img.src = fs.readFileSync(file);
      cache.set(file, img);
      if (cache.size > cacheSize) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      return img;
    } catch {
      return null;
    }
  };
}
