import { describe, expect, it } from 'vitest';
import type { VoiceItem } from '../../types';
import { subtitleTextAtTime } from '../subtitleCues';

function voice(cues?: VoiceItem['subtitleCues']): VoiceItem {
  return {
    id: 'voice_1',
    type: 'voice',
    layer: 2,
    startTime: 10,
    duration: 6,
    name: 'Test',
    characterId: 'reimu',
    text: '合成用の全文',
    subtitleText: '表示用の全文',
    subtitleCues: cues,
  };
}

describe('subtitleTextAtTime', () => {
  it('keeps the full subtitle when no phrase cues are present', () => {
    expect(subtitleTextAtTime(voice(), 12)).toBe('表示用の全文');
    expect(subtitleTextAtTime(voice([]), 12)).toBe('表示用の全文');
  });

  it('shows the first phrase immediately and advances at relative cue times', () => {
    const item = voice([
      { start: 0, text: '最初の句。' },
      { start: 1.25, text: '次の句。' },
      { start: 4.5, text: '最後の句。' },
    ]);
    expect(subtitleTextAtTime(item, 10)).toBe('最初の句。');
    expect(subtitleTextAtTime(item, 11.24)).toBe('最初の句。');
    expect(subtitleTextAtTime(item, 11.25)).toBe('次の句。');
    expect(subtitleTextAtTime(item, 15.9)).toBe('最後の句。');
  });

  it('ignores empty cue text rather than blanking the band', () => {
    const item = voice([
      { start: 0, text: '表示する句' },
      { start: 1, text: '' },
    ]);
    expect(subtitleTextAtTime(item, 12)).toBe('表示する句');
  });
});
