#!/usr/bin/env node
/**
 * Voix headless renderer — turn a .voix.yaml project into an MP4 without
 * launching the desktop app. Uses the exact same overlay renderer as the
 * preview/export path, VOICEVOX for speech (with phoneme-driven lip sync),
 * and FFmpeg for compositing + encoding.
 *
 *   pnpm render:headless project.voix.yaml out.mp4 [options]
 *
 * Options:
 *   --overlay-fps N   Overlay render rate (default: project overlayFps or 15)
 *   --crf N           x264 quality (default 20)
 *   --srt             Also write <out>.srt subtitles
 *   --chapters        Also write <out>_chapters.txt from timeline markers
 *   --thumbnail=SEC   Also save a composed PNG of the frame at SEC seconds
 *   --audio-only      Write only the mixed audio (codec from extension)
 *
 * Environment:
 *   VOICEVOX_URL      VOICEVOX engine endpoint (default http://localhost:50021)
 *   VOIX_FONTS_DIR    Directory with Zen Kaku Gothic New / Noto Sans JP fonts
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createCanvas, Image as NapiImage, GlobalFonts } from '@napi-rs/canvas';
import { projectFromYaml } from '../src/utils/projectYaml';
import { drawOverlayFrame } from '../src/render/overlayRenderer';
import { loadImage, collectCharacterImageSources } from '../src/render/imageCache';
import { buildSrt } from '../src/utils/srt';
import { buildChapterList } from '../src/utils/chapters';
import type { Character, VoiceItem, TimelineItem, VoixProject } from '../src/types';

/* ------------------------------------------------------------------ *
 * Browser shims for the Node canvas runtime.
 * ------------------------------------------------------------------ */

// skia's Image implements the browser API used by imageCache, including
// asynchronous data-URL decoding and naturalWidth/naturalHeight.
(globalThis as Record<string, unknown>).Image = NapiImage;
(globalThis as Record<string, unknown>).document = {
  createElement: (tag: string) => (tag === 'canvas' ? createCanvas(1, 1) : {}),
};

/* ------------------------------------------------------------------ *
 * Small helpers
 * ------------------------------------------------------------------ */

const VOICEVOX = process.env.VOICEVOX_URL || 'http://localhost:50021';
/** Directory containing the AquesTalk.js CLI synth (synth.mjs + node_modules). */
const AQUESTALK_DIR = expandHome(process.env.VOIX_AQUESTALK_DIR || '~/yukkurier');
const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname);

function log(message: string): void {
  process.stderr.write(`[voix-headless] ${message}\n`);
}

function expandHome(p: string): string {
  return p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
}

function probeHasAudio(filePath: string): boolean {
  const result = spawnSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', filePath],
    { encoding: 'utf8' }
  );
  return result.status === 0 && result.stdout.includes('audio');
}

function probeDuration(filePath: string): number | null {
  const result = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', filePath],
    { encoding: 'utf8' }
  );
  const value = Number(result.stdout.trim());
  return result.status === 0 && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Extract one background-video frame for the still thumbnail, matching the
 * export's fit/crop behaviour. Returns false when FFmpeg cannot decode it.
 */
function extractVideoFrame(
  filePath: string,
  time: number,
  width: number,
  height: number,
  fit: string,
  outPath: string
): boolean {
  const fitChain = fit === 'cover'
    ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
    : fit === 'stretch'
      ? `scale=${width}:${height}`
      : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`;
  const result = spawnSync(
    'ffmpeg',
    [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', Math.max(0, time).toFixed(3),
      '-i', filePath,
      '-frames:v', '1',
      '-vf', `${fitChain},setsar=1`,
      outPath,
    ],
    { encoding: 'utf8' }
  );
  if (result.status !== 0) {
    log(`WARNING: could not extract background frame: ${result.stderr.trim()}`);
    return false;
  }
  return fs.existsSync(outPath);
}

/** Map an app asset reference to a real file path on disk. */
function assetToFilePath(src: string, projectDir: string): string {
  const expanded = expandHome(src);
  if (expanded.startsWith('/characters/')) {
    return path.join(REPO_ROOT, 'public', expanded);
  }
  if (path.isAbsolute(expanded)) return expanded;
  return path.resolve(projectDir, expanded);
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function fileToDataUrl(filePath: string): string {
  const mime = MIME_BY_EXT[path.extname(filePath).toLowerCase()] || 'image/png';
  return `data:${mime};base64,${fs.readFileSync(filePath).toString('base64')}`;
}

function rewriteImageSource(src: string | undefined, projectDir: string): string | undefined {
  if (!src || src.startsWith('data:')) return src;
  const filePath = assetToFilePath(src, projectDir);
  if (!fs.existsSync(filePath)) {
    log(`WARNING: image not found: ${filePath}`);
    return src;
  }
  return fileToDataUrl(filePath);
}

function registerFonts(): void {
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
  log(`Fonts registered: ${registered}`);
}

async function postJson(url: string, body: unknown): Promise<unknown> {
  const res = await fetch(url, {
    method: 'POST',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

/* ------------------------------------------------------------------ *
 * VOICEVOX synthesis (mirrors VoicevoxProvider incl. phoneme timings)
 * ------------------------------------------------------------------ */

interface AudioQueryMora {
  consonant_length?: number;
  vowel: string;
  vowel_length: number;
}
interface AudioQueryPhrase {
  moras: AudioQueryMora[];
  pause_mora?: { vowel_length?: number };
}
interface AudioQuery {
  speedScale?: number;
  pitchScale?: number;
  intonationScale?: number;
  prePhonemeLength?: number;
  postPhonemeLength?: number;
  pauseLengthScale?: number;
  accent_phrases: AudioQueryPhrase[];
}

function wavDuration(wavPath: string): number {
  // Parse the WAV header directly (PCM fmt/data chunks) — no ffprobe needed.
  const buf = fs.readFileSync(wavPath);
  if (buf.toString('ascii', 0, 4) !== 'RIFF') return 0;
  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ') {
      const channels = buf.readUInt16LE(offset + 10);
      const sampleRate = buf.readUInt32LE(offset + 12);
      const bits = buf.readUInt16LE(offset + 22);
      byteRate = sampleRate * channels * (bits / 8);
    }
    if (chunkId === 'data') dataSize = chunkSize;
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return byteRate > 0 ? dataSize / byteRate : 0;
}

/**
 * Synthesize with AquesTalk.js (yukkurier/synth.mjs) and share the WAV +
 * phoneme cache with the Python project builder. Cache key matches
 * build_aurora.py: sha256(`aquestalk|${voice}|${speed}|${text}`).slice(0, 24).
 */
function synthesizeAquestalk(
  item: VoiceItem,
  character: Character,
  index: number,
  jobDir: string,
  cacheDir: string
): string {
  const voice = character.ttsVoice || (character.speakerId === 2 ? 'f1' : 'f2');
  const speedScale = item.speedScale ?? character.speedScale ?? 1;
  const speed = Math.max(50, Math.min(300, Math.round(speedScale * 100)));
  const cacheKey = createHash('sha256')
    .update(`aquestalk|${voice}|${speed}|${item.text}`)
    .digest('hex')
    .slice(0, 24);
  const cachedWav = path.join(cacheDir, `${cacheKey}.wav`);
  const cachedMeta = path.join(cacheDir, `${cacheKey}.json`);
  if (fs.existsSync(cachedWav) && fs.existsSync(cachedMeta)) {
    const meta = JSON.parse(fs.readFileSync(cachedMeta, 'utf8'));
    item.phonemes = meta.phonemes ?? [];
    item.duration = Math.max(0.2, meta.duration ?? wavDuration(cachedWav));
    log(`TTS cache hit: ${cacheKey}`);
    return cachedWav;
  }

  const wavPath = path.join(jobDir, `voice_${index}.wav`);
  const result = spawnSync(
    'node',
    [path.join(AQUESTALK_DIR, 'synth.mjs'), '--voice', voice, '--speed', String(speed), '--out', wavPath],
    { input: item.text, cwd: AQUESTALK_DIR, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );
  if (result.status !== 0 || !fs.existsSync(wavPath)) {
    throw new Error(`AquesTalk.js synthesis failed for: ${item.text}\n${result.stderr}`);
  }
  const meta = JSON.parse(result.stdout.trim().split('\n').pop() ?? '{}');
  item.phonemes = meta.phonemes ?? [];
  item.duration = Math.max(0.2, meta.duration ?? wavDuration(wavPath));
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.copyFileSync(wavPath, cachedWav);
  fs.writeFileSync(cachedMeta, JSON.stringify({ duration: item.duration, phonemes: item.phonemes }));
  return wavPath;
}

async function synthesizeVoice(
  item: VoiceItem,
  character: Character,
  index: number,
  jobDir: string,
  cacheDir: string
): Promise<string> {
  const speaker = character.speakerId ?? 3;
  if ((character.ttsProviderId || 'voicevox') === 'aquestalk') {
    return synthesizeAquestalk(item, character, index, jobDir, cacheDir);
  }
  const query = (await postJson(
    `${VOICEVOX}/audio_query?speaker=${speaker}&text=${encodeURIComponent(item.text)}`,
    null
  )) as AudioQuery;

  query.speedScale = item.speedScale ?? character.speedScale ?? 1;
  query.pitchScale = item.pitchScale ?? character.pitchScale ?? 0;
  const intonation = item.intonationScale ?? character.intonationScale;
  if (intonation !== undefined) {
    query.intonationScale = Math.max(0, Math.min(2, intonation));
  }
  query.prePhonemeLength = Math.max(item.prePhonemeLength ?? 0.1, 0.01);
  query.postPhonemeLength = Math.max(item.postPhonemeLength ?? 0.2, 0.01);
  query.pauseLengthScale = item.pauseLengthScale ?? 1;

  // Phoneme timeline (speedScale-adjusted), identical to the app provider.
  const phonemes: Array<{ time: number; vowel: string }> = [];
  const speed = query.speedScale || 1;
  const pauseScale = query.pauseLengthScale ?? 1;
  let currentTime = (query.prePhonemeLength || 0.1) / speed;
  for (const phrase of query.accent_phrases) {
    for (const mora of phrase.moras) {
      if (mora.consonant_length) currentTime += mora.consonant_length / speed;
      phonemes.push({ time: currentTime, vowel: mora.vowel.toLowerCase() });
      currentTime += mora.vowel_length / speed;
    }
    if (phrase.pause_mora) {
      currentTime += ((phrase.pause_mora.vowel_length || 0) * pauseScale) / speed;
    }
  }

  const cacheKey = createHash('sha256')
    .update(`${VOICEVOX}|${speaker}|${JSON.stringify(query)}`)
    .digest('hex')
    .slice(0, 24);
  const cachedWav = path.join(cacheDir, `${cacheKey}.wav`);
  const cachedMeta = path.join(cacheDir, `${cacheKey}.json`);
  if (fs.existsSync(cachedWav) && fs.existsSync(cachedMeta)) {
    item.phonemes = JSON.parse(fs.readFileSync(cachedMeta, 'utf8'));
    item.duration = Math.max(0.2, wavDuration(cachedWav));
    log(`TTS cache hit: ${cacheKey}`);
    return cachedWav;
  }

  const res = await fetch(`${VOICEVOX}/synthesis?speaker=${speaker}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(query),
  });
  if (!res.ok) throw new Error(`VOICEVOX synthesis failed (${res.status}) for: ${item.text}`);
  const wavPath = path.join(jobDir, `voice_${index}.wav`);
  fs.writeFileSync(wavPath, Buffer.from(await res.arrayBuffer()));
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.copyFileSync(wavPath, cachedWav);
  fs.writeFileSync(cachedMeta, JSON.stringify(phonemes));

  item.phonemes = phonemes;
  item.duration = Math.max(0.2, wavDuration(wavPath));
  return wavPath;
}

function atempoChain(speed: number): string {
  let remaining = Math.max(0.25, Math.min(4, Number.isFinite(speed) ? speed : 1));
  if (Math.abs(remaining - 1) < 0.0001) return '';
  const parts: string[] = [];
  while (remaining > 2) {
    parts.push('atempo=2.0');
    remaining /= 2;
  }
  while (remaining < 0.5) {
    parts.push('atempo=0.5');
    remaining /= 0.5;
  }
  if (Math.abs(remaining - 1) > 0.0001) parts.push(`atempo=${remaining.toFixed(6)}`);
  return parts.join(',');
}

/** Same per-frame BGM ducking curve as the desktop Rust exporter. */
function duckingVolumeFilter(
  voices: VoiceItem[],
  settings: { enabled: boolean; level: number; attack: number; release: number } | undefined
): string {
  if (!settings?.enabled || settings.level >= 0.999) return '';
  const level = Math.max(0, Math.min(1, settings.level));
  const attack = Math.max(0, settings.attack);
  const release = Math.max(0, settings.release);
  const span = 1 - level;
  const terms: string[] = [];
  for (const voice of voices) {
    const start = Math.max(0, voice.startTime);
    const end = Math.max(start, voice.startTime + voice.duration);
    if (end - start < 0.001) continue;
    const down = Math.max(0, start - attack);
    const before = attack > 0.0001 && start > down + 0.0001
      ? `if(lt(t,${down.toFixed(3)}),1,1-${span.toFixed(6)}*(t-${down.toFixed(3)})/${attack.toFixed(4)})`
      : '1';
    const releaseEnd = end + release;
    const after = release > 0.0001
      ? `if(lt(t,${releaseEnd.toFixed(3)}),${level.toFixed(6)}+${span.toFixed(6)}*(t-${end.toFixed(3)})/${release.toFixed(4)},1)`
      : '1';
    terms.push(
      `if(lt(t,${start.toFixed(3)}),${before},if(lt(t,${end.toFixed(3)}),${level.toFixed(6)},${after}))`
    );
  }
  if (terms.length === 0) return '';
  const expression = terms.reduce((a, b) => `min(${a},${b})`);
  return `,volume=volume='${expression}':eval=frame`;
}

/* ------------------------------------------------------------------ *
 * Image preparation and still-frame rendering
 * ------------------------------------------------------------------ */

/** Rewrite every project image reference to a data URL and preload it. */
async function prepareImages(project: VoixProject, projectDir: string): Promise<void> {
  for (const character of project.characters) {
    const avatar = character.avatar;
    avatar.idle = rewriteImageSource(avatar.idle, projectDir) || avatar.idle;
    avatar.speaking = rewriteImageSource(avatar.speaking, projectDir);
    avatar.blinking = rewriteImageSource(avatar.blinking, projectDir);
    if (avatar.expressions) {
      for (const key of Object.keys(avatar.expressions)) {
        avatar.expressions[key] = rewriteImageSource(avatar.expressions[key], projectDir) || '';
      }
    }
    if (avatar.mouths) {
      for (const key of Object.keys(avatar.mouths) as Array<'a' | 'i' | 'u' | 'e' | 'o'>) {
        avatar.mouths[key] = rewriteImageSource(avatar.mouths[key], projectDir);
      }
    }
  }
  for (const item of project.items) {
    if (item.type === 'image') {
      item.src = rewriteImageSource(item.src, projectDir) || item.src;
    }
  }
  const sources = new Set<string>(collectCharacterImageSources(project.characters));
  for (const item of project.items) if (item.type === 'image') sources.add(item.src);
  for (const src of sources) await loadImage(src);
  log(`Images preloaded: ${sources.size}`);
}

/**
 * Compose a single PNG without running TTS or the video encoder. Used for
 * quick layout iteration and for thumbnail generation.
 */
async function renderStillFrame(
  project: VoixProject,
  projectDir: string,
  time: number,
  duration: number,
  outPath: string
): Promise<void> {
  const width = project.timeline.width;
  const height = project.timeline.height;
  const overlayCanvas = createCanvas(width, height);
  const overlayCtx = overlayCanvas.getContext('2d');
  drawOverlayFrame(overlayCtx as unknown as CanvasRenderingContext2D, {
    width,
    height,
    time,
    characters: project.characters,
    items: project.items as TimelineItem[],
    tracks: project.tracks,
    isPlaying: true,
    showTerminal: false,
    showSafeArea: false,
    backgroundVideo: null,
    backgroundFit: project.timeline.videoFit,
    backgroundMotion: 'none',
    duration,
  });

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const bgPath = project.timeline.videoPath
    ? assetToFilePath(project.timeline.videoPath, projectDir)
    : '';
  let drewBackground = false;
  if (bgPath && fs.existsSync(bgPath)) {
    const bgDuration = probeDuration(bgPath);
    const sourceTime =
      Math.max(0, project.timeline.videoOffset ?? 0) +
      time * Math.max(0.25, Math.min(4, project.timeline.videoSpeed ?? 1));
    const seekTime = bgDuration ? sourceTime % bgDuration : sourceTime;
    const framePath = path.join(os.tmpdir(), `voix-still-${process.pid}-${Date.now()}.png`);
    try {
      if (extractVideoFrame(bgPath, seekTime, width, height, project.timeline.videoFit ?? 'contain', framePath)) {
        const frame = await loadImage(fileToDataUrl(framePath));
        if (frame) {
          ctx.drawImage(frame as unknown as NapiImage, 0, 0, width, height);
          drewBackground = true;
        }
      }
    } finally {
      fs.rmSync(framePath, { force: true });
    }
  }
  if (!drewBackground) {
    ctx.fillStyle = project.timeline.backgroundColor || '#0f0f11';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(overlayCanvas, 0, 0);
  fs.writeFileSync(outPath, canvas.toBuffer('image/png'));
  log(`Still frame: ${outPath}`);
}

/* ------------------------------------------------------------------ *
 * Main
 * ------------------------------------------------------------------ */

interface CliOptions {
  projectPath: string;
  outputPath: string;
  overlayFps?: number;
  crf: number;
  srt: boolean;
  srtName?: string;
  chapters: boolean;
  thumbnail?: number;
  still?: number;
  preset: string;
  audioOnly: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const positional: string[] = [];
  const options: Partial<CliOptions> = { crf: 20, srt: false, chapters: false, audioOnly: false, preset: 'medium' };
  for (const arg of argv) {
    if (arg === '--srt') options.srt = true;
    else if (arg === '--chapters') options.chapters = true;
    else if (arg === '--audio-only') options.audioOnly = true;
    else if (arg.startsWith('--overlay-fps=')) options.overlayFps = Number(arg.split('=')[1]);
    else if (arg.startsWith('--crf=')) options.crf = Number(arg.split('=')[1]);
    else if (arg.startsWith('--preset=')) options.preset = arg.split('=')[1] || 'medium';
    else if (arg.startsWith('--srt-name=')) {
      options.srtName = arg.split('=')[1];
      options.srt = true;
    }
    else if (arg.startsWith('--thumbnail=')) options.thumbnail = Number(arg.split('=')[1]);
    else if (arg.startsWith('--still=')) options.still = Number(arg.split('=')[1]);
    else if (!arg.startsWith('--')) positional.push(arg);
  }
  if (positional.length < 2) {
    console.error(
      'Usage: tsx scripts/render-headless.mts <project.voix.yaml> <out.mp4> [--overlay-fps=N] [--crf=N] [--preset=slow] [--srt] [--srt-name=NAME] [--chapters] [--thumbnail=SEC] [--still=SEC] [--audio-only]'
    );
    process.exit(1);
  }
  return {
    projectPath: positional[0],
    outputPath: positional[1],
    crf: 20,
    srt: false,
    chapters: false,
    audioOnly: false,
    preset: 'medium',
    ...options,
  } as CliOptions;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const projectPath = path.resolve(expandHome(options.projectPath));
  const outputPath = path.resolve(expandHome(options.outputPath));
  const projectDir = path.dirname(projectPath);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const project = projectFromYaml(fs.readFileSync(projectPath, 'utf8'));
  registerFonts();

  // Fast path for layout work: draw one PNG and stop before any TTS work.
  if (options.still !== undefined) {
    await prepareImages(project, projectDir);
    const stillDuration = Math.max(
      0.5,
      project.items.reduce((max, it) => Math.max(max, it.startTime + it.duration), 0)
    );
    const stillTime = Math.max(0, Math.min(stillDuration - 0.001, options.still));
    const stillPath = outputPath.toLowerCase().endsWith('.png')
      ? outputPath
      : `${outputPath.replace(/\.[^.]+$/, '')}_still_${stillTime.toFixed(2)}.png`;
    await renderStillFrame(project, projectDir, stillTime, stillDuration, stillPath);
    return;
  }

  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voix-headless-'));
  const cacheDir = path.join(projectDir, '.voix-cache');
  log(`Job directory: ${jobDir}`);

  // 1. Synthesize every voice line and fill durations/phonemes.
  const audioClips: Array<{
    path: string;
    start: number;
    volume: number;
    duration: number;
    fadeIn: number;
    fadeOut: number;
    loop: boolean;
    speed: number;
    offset: number;
    ducking: boolean;
  }> = [];
  const voices = project.items.filter((it): it is VoiceItem => it.type === 'voice');
  voices.sort((a, b) => a.startTime - b.startTime);
  for (let i = 0; i < voices.length; i += 1) {
    const item = voices[i];
    if (item.hidden) continue;
    const character =
      project.characters.find((c) => c.id === item.characterId) || project.characters[0];
    if (!character) throw new Error('No characters in project');
    log(`TTS ${i + 1}/${voices.length} [${character.name}] ${item.text.slice(0, 32)}`);
    const wavPath = await synthesizeVoice(item, character, i, jobDir, cacheDir);
    audioClips.push({
      path: wavPath,
      start: item.startTime,
      volume: (item.volumeScale ?? 1) * (character.voiceVolume ?? 1),
      duration: item.duration,
      fadeIn: item.fadeIn ?? 0,
      fadeOut: item.fadeOut ?? 0,
      loop: false,
      speed: 1,
      offset: 0,
      ducking: false,
    });
  }

  // 2. BGM / audio items.
  for (const item of project.items) {
    if (item.type !== 'audio' || item.hidden || !item.src) continue;
    const src = assetToFilePath(item.src, projectDir);
    if (!fs.existsSync(src)) {
      log(`WARNING: audio not found: ${src}`);
      continue;
    }
    audioClips.push({
      path: src,
      start: item.startTime,
      volume: item.volume ?? 1,
      duration: item.duration,
      fadeIn: item.fadeIn ?? 0,
      fadeOut: item.fadeOut ?? 0,
      loop: Boolean(item.loop),
      speed: item.speed ?? 1,
      offset: item.offset ?? 0,
      ducking: Boolean(item.isBgm),
    });
  }

  const duration = Math.max(
    0.5,
    project.items.reduce((max, it) => Math.max(max, it.startTime + it.duration), 0)
  );
  const width = project.timeline.width;
  const height = project.timeline.height;
  const fps = project.timeline.fps;
  const overlayFps = options.overlayFps ?? project.timeline.overlayFps ?? 15;
  log(`Timeline: ${duration.toFixed(2)}s ${width}x${height} @${fps}fps (overlay ${overlayFps}fps)`);

  // 3. Rewrite every image source to a data URL and preload it.
  await prepareImages(project, projectDir);

  // 4. FFmpeg command (mirrors src-tauri prepare_export_command).
  const ffArgs: string[] = ['-y'];
  const bgPath = project.timeline.videoPath
    ? assetToFilePath(project.timeline.videoPath, projectDir)
    : '';
  const videoSpeed = Math.max(0.25, Math.min(4, project.timeline.videoSpeed ?? 1));
  let hasBgAudio = false;
  if (bgPath && fs.existsSync(bgPath)) {
    ffArgs.push(
      '-ss', Math.max(0, project.timeline.videoOffset ?? 0).toFixed(3),
      '-stream_loop', '-1', '-i', bgPath
    );
    hasBgAudio = (project.timeline.videoVolume ?? 1) > 0.001 && probeHasAudio(bgPath);
  } else {
    ffArgs.push(
      '-f', 'lavfi', '-i',
      `color=c=${project.timeline.backgroundColor || '#0f0f11'}:s=${width}x${height}:r=${fps}:d=${duration}`
    );
  }
  if (!options.audioOnly) {
    ffArgs.push('-f', 'image2pipe', '-framerate', String(overlayFps), '-c:v', 'png', '-i', 'pipe:0');
  }
  const audioBase = options.audioOnly ? 1 : 2;
  audioClips.forEach((clip) => {
    if (clip.loop) ffArgs.push('-stream_loop', '-1');
    ffArgs.push('-i', clip.path);
  });

  let filter = '';
  if (!options.audioOnly) {
    const fit = project.timeline.videoFit ?? 'contain';
    const fitChain = fit === 'cover'
      ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
      : fit === 'stretch'
        ? `scale=${width}:${height}`
        : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`;
    const setpts = Math.abs(videoSpeed - 1) > 0.0001 ? `setpts=PTS/${videoSpeed.toFixed(6)},` : '';
    filter += `[0:v]${setpts}${fitChain},setsar=1,tpad=stop_mode=clone:stop_duration=${duration}[bgv];`;
    filter += '[1:v]format=rgba[ovl];[bgv][ovl]overlay=0:0:format=auto:shortest=0[v];';
  }
  const mixLabels: string[] = [];
  if (hasBgAudio) {
    const atempo = atempoChain(videoSpeed);
    filter += `[0:a]aformat=sample_rates=48000:channel_layouts=stereo${atempo ? `,${atempo}` : ''},volume=${project.timeline.videoVolume ?? 1}[abg];`;
    mixLabels.push('[abg]');
  }
  audioClips.forEach((clip, i) => {
    const speed = Math.max(0.25, Math.min(4, clip.speed));
    const offset = Math.max(0, clip.offset);
    const sourceEnd = offset + Math.max(0.05, clip.duration) * speed;
    let chain = `[${audioBase + i}:a]atrim=start=${offset}:end=${sourceEnd},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo`;
    const atempo = atempoChain(speed);
    if (atempo) chain += `,${atempo}`;
    chain += `,volume=${Math.max(0, clip.volume)}`;
    if (clip.fadeIn > 0) chain += `,afade=t=in:st=0:d=${clip.fadeIn}`;
    if (clip.fadeOut > 0) chain += `,afade=t=out:st=${Math.max(0, clip.duration - clip.fadeOut)}:d=${clip.fadeOut}`;
    if (clip.ducking) chain += duckingVolumeFilter(voices, project.timeline.ducking);
    const delay = Math.max(0, Math.round(clip.start * 1000));
    chain += `,adelay=${delay}|${delay},asetpts=PTS-STARTPTS[a${i}];`;
    filter += chain;
    mixLabels.push(`[a${i}]`);
  });
  const loudnessStage = project.timeline.loudness?.enabled
    ? `,loudnorm=I=${(project.timeline.loudness.target || -16).toFixed(1)}:TP=-1.5:LRA=11`
    : '';
  if (mixLabels.length > 0) {
    filter += `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=longest:normalize=0${loudnessStage},alimiter=limit=0.95,atrim=0:${duration}[outa]`;
  }

  const finalArgs = [...ffArgs];
  if (filter) finalArgs.push('-filter_complex', filter);
  if (!options.audioOnly) finalArgs.push('-map', '[v]');
  if (mixLabels.length > 0) finalArgs.push('-map', '[outa]');
  else if (options.audioOnly) throw new Error('No audio clips to export');
  finalArgs.push('-t', duration.toFixed(3));
  if (options.audioOnly) {
    finalArgs.push('-vn');
    const ext = path.extname(outputPath).toLowerCase();
    if (ext === '.wav') finalArgs.push('-c:a', 'pcm_s16le');
    else if (ext === '.mp3') finalArgs.push('-c:a', 'libmp3lame', '-q:a', '2');
    else finalArgs.push('-c:a', 'aac', '-b:a', '192k');
  } else {
    finalArgs.push('-r', String(fps), '-c:v', 'libx264', '-preset', options.preset, '-crf', String(options.crf), '-pix_fmt', 'yuv420p');
    if (mixLabels.length > 0) finalArgs.push('-c:a', 'aac', '-b:a', '192k');
    if (outputPath.endsWith('.mp4')) finalArgs.push('-movflags', '+faststart');
  }
  finalArgs.push('-progress', 'pipe:2', '-nostats', outputPath);

  log('Starting FFmpeg encode...');
  const ff = spawn('ffmpeg', finalArgs, { stdio: ['pipe', 'inherit', 'pipe'] });
  let ffLog = '';
  ff.stderr.on('data', (chunk) => {
    ffLog += chunk.toString();
    if (ffLog.length > 16000) ffLog = ffLog.slice(-8000);
  });

  if (!options.audioOnly) {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    const totalFrames = Math.max(1, Math.ceil(duration * overlayFps));
    for (let frame = 0; frame < totalFrames; frame += 1) {
      const time = Math.min(duration - 0.0001, frame / overlayFps);
      drawOverlayFrame(ctx as unknown as CanvasRenderingContext2D, {
        width,
        height,
        time,
        characters: project.characters,
        items: project.items as TimelineItem[],
        tracks: project.tracks,
        isPlaying: true,
        showTerminal: false,
        showSafeArea: false,
        backgroundVideo: null,
        backgroundFit: project.timeline.videoFit,
        backgroundMotion: 'none',
        duration,
      });
      const png = canvas.toBuffer('image/png');
      if (!ff.stdin.write(png)) await once(ff.stdin, 'drain');
      if (frame % Math.max(1, Math.round(overlayFps * 5)) === 0) {
        log(`Overlay ${frame + 1}/${totalFrames} frames`);
      }
    }
  }
  ff.stdin.end();
  const [code] = (await once(ff, 'close')) as [number];
  if (code !== 0) {
    log(`FFmpeg failed (${code}):\n${ffLog.slice(-4000)}`);
    process.exit(1);
  }
  log(`Video written: ${outputPath}`);

  // 5. Side artifacts: subtitles, chapters, thumbnail.
  if (options.srt) {
    const srtName = options.srtName
      ? (options.srtName.endsWith('.srt') ? options.srtName : `${options.srtName}.srt`)
      : undefined;
    const srtPath = srtName
      ? path.resolve(path.dirname(outputPath), srtName)
      : outputPath.replace(/\.[^.]+$/, '.srt');
    fs.writeFileSync(srtPath, buildSrt(project.items, 0, duration));
    log(`Subtitles: ${srtPath}`);
  }
  if (options.chapters) {
    const chaptersPath = outputPath.replace(/\.[^.]+$/, '_chapters.txt');
    fs.writeFileSync(chaptersPath, buildChapterList(project.markers, duration));
    log(`Chapters: ${chaptersPath}`);
  }
  if (options.thumbnail !== undefined) {
    const thumbTime = Math.min(duration - 0.001, options.thumbnail);
    const overlayCanvas = createCanvas(width, height);
    const overlayCtx = overlayCanvas.getContext('2d');
    drawOverlayFrame(overlayCtx as unknown as CanvasRenderingContext2D, {
      width,
      height,
      time: thumbTime,
      characters: project.characters,
      items: project.items as TimelineItem[],
      tracks: project.tracks,
      isPlaying: true,
      showTerminal: false,
      showSafeArea: false,
      backgroundVideo: null,
      duration,
    });
    // drawOverlayFrame intentionally clears its target for transparent video
    // overlays. Rebuild the real background underneath it: a decoded frame for
    // video projects, or the project colour for still-only projects.
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    let drewBackground = false;
    if (bgPath && fs.existsSync(bgPath)) {
      const bgDuration = probeDuration(bgPath);
      const sourceTime = Math.max(0, project.timeline.videoOffset ?? 0) + thumbTime * videoSpeed;
      const seekTime = bgDuration ? sourceTime % bgDuration : sourceTime;
      const framePath = path.join(os.tmpdir(), `voix-thumb-${process.pid}-${Date.now()}.png`);
      try {
        if (extractVideoFrame(bgPath, seekTime, width, height, project.timeline.videoFit ?? 'contain', framePath)) {
          const frame = await loadImage(fileToDataUrl(framePath));
          if (frame) {
            ctx.drawImage(frame as unknown as NapiImage, 0, 0, width, height);
            drewBackground = true;
          }
        }
      } finally {
        fs.rmSync(framePath, { force: true });
      }
    }
    if (!drewBackground) {
      ctx.fillStyle = project.timeline.backgroundColor || '#0f0f11';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(overlayCanvas, 0, 0);
    const thumbPath = outputPath.replace(/\.[^.]+$/, '_thumbnail.png');
    fs.writeFileSync(thumbPath, canvas.toBuffer('image/png'));
    log(`Thumbnail: ${thumbPath}`);
  }
}

main().catch((err) => {
  log(String(err instanceof Error ? err.stack : err));
  process.exit(1);
});
