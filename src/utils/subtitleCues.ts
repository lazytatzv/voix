import type { VoiceItem } from '../types';

/** Resolve the visible phrase without changing the full text used by SRT/export. */
export function subtitleTextAtTime(item: VoiceItem, time: number): string {
  const fallback = item.subtitleText || item.text;
  const cues = item.subtitleCues;
  if (!cues?.length) return fallback;

  const localTime = Math.max(0, time - item.startTime);
  let active = cues[0].text || fallback;
  for (const cue of cues) {
    if (cue.start > localTime) break;
    if (cue.text) active = cue.text;
  }
  return active;
}
