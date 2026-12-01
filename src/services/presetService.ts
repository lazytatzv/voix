// Item presets: save a telop/image/shape/voice configuration under a name and
// re-apply it to other items with one click. Stored as human-readable YAML at
// ~/.config/voix/presets.yaml (localStorage fallback outside Tauri) so presets
// survive reinstalls and can be hand-edited or synced like every other Voix
// config file.

import YAML from 'yaml';
import { invoke } from '@tauri-apps/api/core';
import { TimelineItem } from '../types';
import { isTauriRuntime } from './audioCache';

export interface ItemPreset {
  id: string;
  name: string;
  itemType: TimelineItem['type'];
  createdAt: number;
  /** Whitelisted fields captured from the source item. */
  data: Record<string, unknown>;
}

const FILE_NAME = 'presets.yaml';
const LS_KEY = 'voix-presets';

/** Fields worth reusing per item type. Position/size stay item-specific. */
export const PRESET_FIELDS: Record<TimelineItem['type'], string[]> = {
  voice: [
    'speedScale',
    'pitchScale',
    'intonationScale',
    'volumeScale',
    'prePhonemeLength',
    'postPhonemeLength',
    'pauseLengthScale',
  ],
  text: [
    'style',
    'widthPercent',
    'align',
    'rotation',
    'opacity',
    'displayInterval',
    'displayDirection',
    'hideInterval',
    'hideDirection',
    'fadeIn',
    'fadeOut',
    'animIn',
    'animOut',
    'effects',
    'blendMode',
  ],
  image: ['opacity', 'fadeIn', 'fadeOut', 'animIn', 'animOut', 'effects', 'blendMode', 'keyframes'],
  shape: [
    'fillColor',
    'strokeColor',
    'strokeWidth',
    'cornerRadius',
    'opacity',
    'fadeIn',
    'fadeOut',
    'animIn',
    'animOut',
    'effects',
    'blendMode',
  ],
  audio: ['volume', 'speed', 'fadeIn', 'fadeOut', 'loop'],
  video: [],
};

/** Capture the preset-worthy fields of an item (only those explicitly set). */
export function capturePresetData(item: TimelineItem): Record<string, unknown> {
  const fields = PRESET_FIELDS[item.type] ?? [];
  const source = item as unknown as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  fields.forEach((field) => {
    if (source[field] !== undefined) data[field] = source[field];
  });
  return data;
}

function normalizePresets(raw: unknown): ItemPreset[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
    .map((entry, index) => ({
      id: String(entry.id ?? `preset_${index}`),
      name: String(entry.name ?? 'Preset'),
      itemType: String(entry.itemType ?? 'text') as TimelineItem['type'],
      createdAt: Number(entry.createdAt) || 0,
      data: (entry.data && typeof entry.data === 'object' ? entry.data : {}) as Record<string, unknown>,
    }));
}

function readLocal(): ItemPreset[] {
  try {
    return normalizePresets(JSON.parse(localStorage.getItem(LS_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

function writeLocal(presets: ItemPreset[]): void {
  localStorage.setItem(LS_KEY, JSON.stringify(presets));
}

async function presetsPath(): Promise<string> {
  const dir = await invoke<string>('get_config_dir_path');
  return `${dir.replace(/\/$/, '')}/${FILE_NAME}`;
}

async function readAll(): Promise<ItemPreset[]> {
  if (!isTauriRuntime()) return readLocal();
  try {
    const path = await presetsPath();
    const exists = await invoke<boolean>('file_exists', { path });
    if (!exists) return [];
    const text = await invoke<string>('read_text_file', { path });
    return normalizePresets(YAML.parse(text));
  } catch {
    return [];
  }
}

async function writeAll(presets: ItemPreset[]): Promise<void> {
  if (!isTauriRuntime()) {
    writeLocal(presets);
    return;
  }
  const path = await presetsPath();
  const body =
    '# Voix item presets — reusable telop/shape/voice configurations.\n' +
    '# Applied from the inspector Preset section; safe to edit by hand.\n' +
    YAML.stringify(presets, { lineWidth: 0 });
  await invoke('write_text_file', { path, content: body });
}

export async function listPresets(): Promise<ItemPreset[]> {
  return readAll();
}

export async function savePreset(name: string, item: TimelineItem): Promise<ItemPreset[]> {
  const presets = await readAll();
  const preset: ItemPreset = {
    id: `preset_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e4).toString(36)}`,
    name: name.trim() || 'Preset',
    itemType: item.type,
    createdAt: Date.now(),
    data: capturePresetData(item),
  };
  const next = [preset, ...presets];
  await writeAll(next);
  return next;
}

export async function deletePreset(id: string): Promise<ItemPreset[]> {
  const presets = await readAll();
  const next = presets.filter((preset) => preset.id !== id);
  await writeAll(next);
  return next;
}
