// Headless render worker. Draws a strided subset of overlay frames
// (frame % workers === workerId) and streams raw RGBA buffers to the parent
// process with a tiny length-prefixed protocol:
//
//   [u32 frameIndex][u32 byteLength][RGBA bytes]  ... one per frame
//   [u32 0xFFFFFFFF][u32 0]                       ... end marker
//
// The parent re-orders frames before piping them into FFmpeg, so workers can
// run fully independently. drawOverlayFrame is stateless per timestamp, which
// is what makes this split safe.

import fs from 'node:fs';
import { once } from 'node:events';
import { createCanvas } from '@napi-rs/canvas';
import { drawOverlayFrame } from '../src/render/overlayRenderer';
import { loadImage, collectCharacterImageSources } from '../src/render/imageCache';
import { setupCanvasGlobals, registerFonts, log, createVideoFrameLoader } from './headless-common.mts';
import { FRAME_END_MARKER } from './frameReader.mts';
import type { TimelineItem, VoixProject } from '../src/types';

interface WorkerArgs {
  projectFile: string;
  workerId: number;
  workers: number;
  width: number;
  height: number;
  overlayFps: number;
  duration: number;
}

function parseArgs(argv: string[]): WorkerArgs {
  const args: Record<string, string> = {};
  for (const arg of argv) {
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 0) args[arg.slice(2, eq)] = arg.slice(eq + 1);
    }
  }
  return {
    projectFile: args.project || '',
    workerId: Number(args['worker-id'] ?? 0),
    workers: Math.max(1, Number(args.workers ?? 1)),
    width: Number(args.width ?? 1920),
    height: Number(args.height ?? 1080),
    overlayFps: Number(args['overlay-fps'] ?? 30),
    duration: Number(args.duration ?? 1),
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.projectFile) throw new Error('worker: --project=<file> is required');

  setupCanvasGlobals();
  registerFonts(false);

  const project: VoixProject = JSON.parse(fs.readFileSync(args.projectFile, 'utf8'));

  // Preload every image this worker might draw (own process, own texture set).
  const sources = new Set<string>(collectCharacterImageSources(project.characters));
  for (const item of project.items) if (item.type === 'image') sources.add(item.src);
  await Promise.all(
    Array.from(sources).map((src) =>
      loadImage(src).catch((err) => log(`WARNING: worker image failed: ${src} (${String(err)})`))
    )
  );

  const canvas = createCanvas(args.width, args.height);
  const ctx = canvas.getContext('2d');
  const totalFrames = Math.max(1, Math.ceil(args.duration * args.overlayFps));
  const stdout = process.stdout;

  for (let frame = args.workerId; frame < totalFrames; frame += args.workers) {
    const time = Math.min(args.duration - 0.0001, frame / args.overlayFps);
    drawOverlayFrame(ctx as unknown as CanvasRenderingContext2D, {
      width: args.width,
      height: args.height,
      time,
      characters: project.characters,
      items: project.items as TimelineItem[],
      tracks: project.tracks,
      isPlaying: true,
      showTerminal: false,
      showSafeArea: false,
      backgroundVideo: null,
      videoFrameLoader: createVideoFrameLoader(),
      backgroundFit: project.timeline.videoFit,
      backgroundMotion: 'none',
      duration: args.duration,
    });
    const raw = canvas.data();
    const header = Buffer.alloc(8);
    header.writeUInt32BE(frame, 0);
    header.writeUInt32BE(raw.length, 4);
    if (!stdout.write(header)) await once(stdout, 'drain');
    if (!stdout.write(raw)) await once(stdout, 'drain');
  }

  const end = Buffer.alloc(8);
  end.writeUInt32BE(FRAME_END_MARKER, 0);
  end.writeUInt32BE(0, 4);
  stdout.write(end);
  await new Promise<void>((resolve) => stdout.end(() => resolve()));
}

main().catch((err) => {
  log(`Worker failed: ${String(err?.stack || err)}`);
  process.exit(1);
});
