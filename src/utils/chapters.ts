// Timeline markers → YouTube description chapter list.
// Output format: one "MM:SS Label" line per marker (H:MM:SS past one hour).

import { Marker } from '../types';

/** Format seconds as a YouTube chapter timestamp (MM:SS or H:MM:SS). */
export function formatChapterTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Build a YouTube-ready chapter list from timeline markers.
 * - Sorted by time, duplicates at the same second are collapsed to the last label
 * - YouTube requires the list to start at 00:00; an "Intro" line is added when missing
 * - Returns an empty string when there are no usable markers
 */
export function buildChapterList(
  markers: Marker[] | undefined,
  duration: number
): string {
  if (!markers || markers.length === 0) return '';
  const sorted = [...markers]
    .filter((m) => Number.isFinite(m.time) && m.time >= 0)
    .sort((a, b) => a.time - b.time);

  const entries: Array<{ time: number; label: string }> = [];
  for (const marker of sorted) {
    if (entries.length > 0 && Math.abs(entries[entries.length - 1].time - marker.time) < 0.5) {
      entries[entries.length - 1].label = marker.label || entries[entries.length - 1].label;
      continue;
    }
    entries.push({
      time: Math.min(marker.time, Math.max(0, duration)),
      label: marker.label?.trim() || `Chapter ${entries.length + 1}`,
    });
  }
  if (entries.length === 0) return '';
  if (entries[0].time > 0.5) {
    entries.unshift({ time: 0, label: 'Intro' });
  }
  return entries.map((e) => `${formatChapterTime(e.time)} ${e.label}`).join('\n');
}
