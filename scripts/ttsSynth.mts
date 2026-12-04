// Shared TTS synthesis for node-side tools (headless renderer, script
// compiler, batch utilities). Extracted from render-headless.mts so the
// script compiler measures voice durations with the exact same engine,
// cache keys and phoneme timings as the renderer.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { expandHome, log as defaultLog } from './headless-common.mts';
import type { Character, VoiceItem } from '../src/types';

export const VOICEVOX = process.env.VOICEVOX_URL || 'http://localhost:50021';
/** Directory containing the AquesTalk.js CLI synth (synth.mjs + node_modules). */
export const AQUESTALK_DIR = expandHome(process.env.VOIX_AQUESTALK_DIR || '~/yukkurier');

export async function postJson(url: string, body: unknown): Promise<unknown> {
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

export function wavDuration(wavPath: string): number {
  // Parse the WAV header directly (PCM fmt/data chunks) — no ffprobe needed.
  // Duration is computed as nframes / sampleRate, exactly like Python's
  // wave module in build_dialogue.py, so timing matches to the last bit.
  const buf = fs.readFileSync(wavPath);
  if (buf.toString('ascii', 0, 4) !== 'RIFF') return 0;
  let offset = 12;
  let sampleRate = 0;
  let blockAlign = 0;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ') {
      const channels = buf.readUInt16LE(offset + 10);
      sampleRate = buf.readUInt32LE(offset + 12);
      const bits = buf.readUInt16LE(offset + 22);
      blockAlign = channels * (bits / 8);
    }
    if (chunkId === 'data') dataSize = chunkSize;
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  if (sampleRate <= 0 || blockAlign <= 0) return 0;
  // Python wave.getnframes() = data chunk size // block alignment (integer),
  // then nframes / framerate. Keep the integer floor for bit-identical timing.
  const nframes = Math.floor(dataSize / blockAlign);
  return nframes / sampleRate;
}

/**
 * Synthesize with AquesTalk.js (yukkurier/synth.mjs) and share the WAV +
 * phoneme cache with the Python project builder. Cache key matches
 * build_aurora.py: sha256(`aquestalk|${voice}|${speed}|${text}`).slice(0, 24).
 */
export function synthesizeAquestalk(
  item: VoiceItem,
  character: Character,
  index: number,
  jobDir: string,
  cacheDir: string,
  log: (msg: string) => void = defaultLog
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
    // Python measure() always reads the WAV (nframes/framerate); do the same
    // so accumulated line cursors are bit-identical to the Python builder.
    item.duration = Math.max(0.2, wavDuration(cachedWav) || meta.duration);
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
  item.duration = Math.max(0.2, wavDuration(wavPath) || meta.duration);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.copyFileSync(wavPath, cachedWav);
  fs.writeFileSync(cachedMeta, JSON.stringify({ duration: item.duration, phonemes: item.phonemes }));
  return wavPath;
}

/**
 * Synthesize one voice item for a character (AquesTalk or VOICEVOX),
 * filling item.duration / item.phonemes. Returns the WAV path.
 */
export async function synthesizeVoice(
  item: VoiceItem,
  character: Character,
  index: number,
  jobDir: string,
  cacheDir: string,
  log: (msg: string) => void = defaultLog
): Promise<string> {
  const speaker = character.speakerId ?? 3;
  if ((character.ttsProviderId || 'voicevox') === 'aquestalk') {
    return synthesizeAquestalk(item, character, index, jobDir, cacheDir, log);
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
  fs.mkdirSync(cacheDir, { recursive: true });
  const cached = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(cachedWav, cached);
  item.phonemes = phonemes;
  item.duration = Math.max(0.2, wavDuration(cachedWav));
  fs.writeFileSync(cachedMeta, JSON.stringify({ duration: item.duration, phonemes }));
  return cachedWav;
}
