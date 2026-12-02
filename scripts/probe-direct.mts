/** Direct drawCharacters probe: isolates sprite drawing from the rest of the overlay. */
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, Image as NapiImage } from '@napi-rs/canvas';
import { projectFromYaml } from '../src/utils/projectYaml';
// drawCharacters is not exported; exercise it through drawOverlayFrame with
// characters only (no items) so any sprite-draw error surfaces directly.
import { drawOverlayFrame } from '../src/render/overlayRenderer';
import { loadImage } from '../src/render/imageCache';
import { setProjectBaseDir } from '../src/utils/imageUtils';

(globalThis as Record<string, unknown>).document = {
  createElement: (tag: string) => (tag === 'canvas' ? createCanvas(1, 1) : {}),
};
(globalThis as Record<string, unknown>).Image = NapiImage;

const project = projectFromYaml(fs.readFileSync('/home/tatsv/voix-videos/aurora_yukkuri.voix.yaml', 'utf8'));
setProjectBaseDir('/home/tatsv/voix-videos');

// Rewrite avatar paths to data URLs (same as render-headless) because the
// Tauri-only invoke path cannot work in Node.
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg' };
const toData = (p?: string): string | undefined => {
  if (!p || p.startsWith('data:')) return p;
  const abs = path.isAbsolute(p) ? p : path.join('/home/tatsv/voix-videos', p);
  return fs.existsSync(abs) ? `data:${MIME[path.extname(abs)] ?? 'image/png'};base64,${fs.readFileSync(abs).toString('base64')}` : p;
};
for (const ch of project.characters) {
  ch.avatar.idle = toData(ch.avatar.idle) ?? ch.avatar.idle;
  ch.avatar.speaking = toData(ch.avatar.speaking);
  ch.avatar.blinking = toData(ch.avatar.blinking);
  for (const k of Object.keys(ch.avatar.expressions ?? {})) {
    ch.avatar.expressions![k] = toData(ch.avatar.expressions![k]) ?? '';
  }
  for (const k of Object.keys(ch.avatar.mouths ?? {}) as Array<'a'|'i'|'u'|'e'|'o'>) {
    ch.avatar.mouths![k] = toData(ch.avatar.mouths![k]);
  }
}
const c = project.characters[0];
const idle = await loadImage(c.avatar.idle);
console.log('idle loaded:', !!idle, idle ? idle.naturalWidth : 0);
for (const ch of project.characters) {
  const img = await loadImage(ch.avatar.idle);
  console.log(ch.id, 'idle:', !!img, img ? `${img.naturalWidth}x${img.naturalHeight}` : 'FAIL', ch.avatar.idle.slice(0, 50));
}

const canvas = createCanvas(1920, 1080);
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#fff';
ctx.fillRect(0, 0, 1920, 1080);
try {
  drawOverlayFrame(ctx, {
    width: 1920,
    height: 1080,
    time: 5,
    characters: project.characters,
    items: [],
    isPlaying: true,
    showCharacters: true,
  });
  console.log('draw OK');
} catch (err) {
  console.log('draw THREW:', err);
}
fs.writeFileSync('/tmp/opencode/probe_direct.png', canvas.toBuffer('image/png'));
console.log('written');
