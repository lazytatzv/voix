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
