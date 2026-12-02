/**
 * Debug probe: render a single overlay frame of a project to a PNG so
 * character/edge rendering can be verified without launching the GUI.
 * Usage: pnpm exec tsx scripts/probe-frame.mts <project.yaml> <out.png> [time]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, GlobalFonts, Image as NapiImage } from '@napi-rs/canvas';

import { projectFromYaml } from '../src/utils/projectYaml';
import { drawOverlayFrame } from '../src/render/overlayRenderer';
import { loadImage } from '../src/render/imageCache';
import { setProjectBaseDir } from '../src/utils/imageUtils';

(globalThis as Record<string, unknown>).document = {
  createElement: (tag: string) => (tag === 'canvas' ? createCanvas(1, 1) : {}),
};
(globalThis as Record<string, unknown>).Image = NapiImage;

const [,, projectPath, outPath, timeArg] = process.argv;
const time = Number(timeArg ?? 2);

// Register fonts (same set as render-headless).
const fontDirs = ['/usr/share/fonts', `${process.env.HOME}/.local/share/fonts`];
for (const dir of fontDirs) {
  if (!fs.existsSync(dir)) continue;
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ttf|otf|ttc)$/i.test(e.name)) {
        try { GlobalFonts.registerFromPath(p); } catch { /* ignore */ }
      }
    }
  };
  walk(dir);
}

const yamlText = fs.readFileSync(projectPath, 'utf8');
const project = projectFromYaml(yamlText);
const baseDir = path.dirname(path.resolve(projectPath));
setProjectBaseDir(baseDir);

// Same rewrite render-headless does: convert local files to data URLs so
// the Tauri-only invoke path is bypassed in Node.
const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
};
const fileToDataUrl = (p: string): string => {
  const mime = MIME_BY_EXT[path.extname(p).toLowerCase()] || 'image/png';
  return `data:${mime};base64,${fs.readFileSync(p).toString('base64')}`;
};
const resolveLocal = (src: string | undefined): string | undefined => {
  if (!src || src.startsWith('data:')) return src;
  const p = path.isAbsolute(src) ? src : path.resolve(baseDir, src);
  return fs.existsSync(p) ? fileToDataUrl(p) : src;
};
for (const character of project.characters) {
  const avatar = character.avatar;
  avatar.idle = resolveLocal(avatar.idle) || avatar.idle;
  avatar.speaking = resolveLocal(avatar.speaking);
  avatar.blinking = resolveLocal(avatar.blinking);
  if (avatar.expressions) {
    for (const k of Object.keys(avatar.expressions)) {
      avatar.expressions[k] = resolveLocal(avatar.expressions[k]) || '';
    }
  }
  if (avatar.mouths) {
    for (const k of Object.keys(avatar.mouths) as Array<'a' | 'i' | 'u' | 'e' | 'o'>) {
      avatar.mouths[k] = resolveLocal(avatar.mouths[k]);
    }
  }
}
for (const item of project.items) {
  if (item.type === 'image') item.src = resolveLocal(item.src) || item.src;
}

const width = project.timeline?.width ?? 1920;
const height = project.timeline?.height ?? 1080;
const canvas = createCanvas(width, height);
const ctx = canvas.getContext('2d');

// Preload every avatar image (silhouette needs natural sizes).
const sources = new Set<string>();
for (const c of project.characters) {
  sources.add(c.avatar.idle);
  if (c.avatar.speaking) sources.add(c.avatar.speaking);
  Object.values(c.avatar.expressions ?? {}).forEach((s) => s && sources.add(s));
  Object.values(c.avatar.mouths ?? {}).forEach((s) => s && sources.add(s));
}
await Promise.all(Array.from(sources).map((s) => loadImage(s)));

const voices = project.items.filter((i): i is Extract<typeof i, { type: 'voice' }> => i.type === 'voice');
const activeVoice = voices.find((v) => time >= v.startTime && time < v.startTime + v.duration) ?? voices[0];

ctx.fillStyle = project.timeline?.backgroundColor ?? '#000';
ctx.fillRect(0, 0, width, height);

drawOverlayFrame(ctx, {
  width,
  height,
  time,
  characters: project.characters,
  items: project.items,
  isPlaying: true,
  showCharacters: true,
} as Parameters<typeof drawOverlayFrame>[1]);

fs.writeFileSync(outPath, canvas.toBuffer('image/png'));
console.log(`probe frame written: ${outPath} (t=${time}s, voice=${activeVoice?.characterId ?? 'none'})`);
