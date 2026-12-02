import { invoke } from '@tauri-apps/api/core';
import { Speaker, PhonemeTiming } from '../../types';
import { isTauriRuntime, base64ToBlob } from '../audioCache';
import { TTSOptions, TTSProvider } from './VoicevoxProvider';

/**
 * AquesTalk.js provider — synthesizes ゆっくり-style voices by shelling out to
 * the local CLI (`node synth.mjs --voice <key> --speed <n> --out <wav>`) through
 * a Rust command. `synth.mjs` lives in the configured directory (default
 * ~/yukkurier) together with the aquestalk.js node_modules.
 *
 * The numeric speakerId is a stable index into AQUESTALK_VOICE_LIST so that
 * Character.ttsVoice (e.g. "f1") and Character.speakerId stay interchangeable.
 */

export interface AquestalkVoice {
  key: string;
  speakerId: number;
  name: string;
  desc: string;
}

export const AQUESTALK_VOICE_LIST: AquestalkVoice[] = [
  { key: 'f1', speakerId: 1, name: 'ゆっくり霊夢', desc: 'f1 —標準的な女声' },
  { key: 'f2', speakerId: 2, name: 'ゆっくり魔理沙', desc: 'f2 — 明るい女声' },
  { key: 'm1', speakerId: 3, name: 'ゆっくり男声', desc: 'm1 — 男声' },
  { key: 'm2', speakerId: 4, name: 'ゆっくり男声2', desc: 'm2 — 低めの男声' },
  { key: 'jgr', speakerId: 5, name: 'ゆっくりじんぐる', desc: 'jgr — 小さめ' },
  { key: 'imd1', speakerId: 6, name: 'ゆっくり女性', desc: 'imd1' },
  { key: 'dvd', speakerId: 7, name: 'ゆっくりディーブイディー', desc: 'dvd' },
  { key: 'r1', speakerId: 8, name: 'ゆっくりロボ', desc: 'r1 — ロボット声' },
];

export function aquestalkSpeakerIdToVoice(speakerId: number): string | undefined {
  return AQUESTALK_VOICE_LIST.find((v) => v.speakerId === speakerId)?.key;
}

export function aquestalkVoiceToSpeakerId(voice?: string): number {
  return AQUESTALK_VOICE_LIST.find((v) => v.key === voice)?.speakerId ?? 1;
}

/**
 * Resolve the numeric speakerId to pass to ttsManager.synthesize for a
 * character. Returns undefined when the character does not use AquesTalk.
 */
export function aquestalkSpeakerIdForCharacter(character: {
  ttsProviderId?: string;
  ttsVoice?: string;
  speakerId?: number;
}): number | undefined {
  if ((character.ttsProviderId || 'voicevox') !== 'aquestalk') return undefined;
  return aquestalkVoiceToSpeakerId(character.ttsVoice);
}

interface AquestalkSynthMeta {
  duration: number;
  kana?: string;
  phonemes?: PhonemeTiming[];
  wav_base64: string;
}

export class AquestalkProvider implements TTSProvider {
  id = 'aquestalk';
  name = 'AquesTalk.js (ゆっくり)';
  /** The provider "endpoint" doubles as the CLI directory path. */
  endpoint: string;
  defaultVoice: string;
  defaultSpeed: number;

  constructor(dir = '~/yukkurier', defaultVoice = 'f1', defaultSpeed = 100) {
    this.endpoint = dir;
    this.defaultVoice = defaultVoice;
    this.defaultSpeed = defaultSpeed;
  }

  /** Update runtime settings (called when config.yaml is loaded/saved). */
  configure(dir: string, defaultVoice: string, defaultSpeed: number): void {
    this.endpoint = dir || this.endpoint;
    this.defaultVoice = defaultVoice || this.defaultVoice;
    this.defaultSpeed = defaultSpeed || this.defaultSpeed;
  }

  private async fileExists(path: string): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    try {
      return await invoke<boolean>('file_exists', { path });
    } catch {
      return false;
    }
  }

  async isAvailable(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    const dir = this.endpoint.replace(/\/+$/, '');
    const synth = `${dir}/synth.mjs`;
    const modules = `${dir}/node_modules`;
    return (await this.fileExists(synth)) && (await this.fileExists(modules));
  }

  async getSpeakers(): Promise<Speaker[]> {
    return AQUESTALK_VOICE_LIST.map((v) => ({
      id: String(v.speakerId),
      name: v.name,
      styles: [{ id: v.speakerId, name: `${v.key} — ${v.desc}` }],
    }));
  }

  async synthesize(
    speakerId: number,
    text: string,
    options?: TTSOptions
  ): Promise<{ audioBlob: Blob; duration: number; phonemes: PhonemeTiming[] }> {
    if (!isTauriRuntime()) {
      throw new Error('AquesTalk.js はデスクトップ版 (Tauri) でのみ動作します');
    }
    const voice =
      aquestalkSpeakerIdToVoice(speakerId) ?? this.defaultVoice;
    const baseSpeed = options?.speedScale !== undefined ? options.speedScale * this.defaultSpeed : this.defaultSpeed;
    const speed = Math.max(50, Math.min(300, Math.round(baseSpeed)));

    const meta = await invoke<AquestalkSynthMeta>('aquestalk_synthesize', {
      dir: this.endpoint,
      voice,
      speed,
      text,
    });
    if (!meta?.wav_base64) {
      throw new Error('AquesTalk.js returned no audio data');
    }
    const audioBlob = await base64ToBlob(meta.wav_base64, 'audio/wav');
    return {
      audioBlob,
      duration: Math.max(0.2, meta.duration || 0),
      phonemes: Array.isArray(meta.phonemes) ? meta.phonemes : [],
    };
  }
}
