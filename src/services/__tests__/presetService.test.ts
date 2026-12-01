import { describe, expect, it } from 'vitest';
import { capturePresetData, PRESET_FIELDS } from '../presetService';
import { AudioItem, ShapeItem, TextItem, VoiceItem } from '../../types';

const base = {
  id: 'item_1',
  layer: 1,
  startTime: 0,
  duration: 2,
  name: 'sample',
};

describe('capturePresetData', () => {
  it('captures only whitelisted text fields that are explicitly set', () => {
    const item = {
      ...base,
      type: 'text',
      text: 'hello',
      style: { font: 'Arial' },
      fadeIn: 0.3,
      xPercent: 50,
      opacity: 0.8,
    } as unknown as TextItem;
    const data = capturePresetData(item);
    expect(data.style).toBeDefined();
    expect(data.fadeIn).toBe(0.3);
    expect(data.opacity).toBe(0.8);
    // Position stays item-specific; content is not part of a style preset.
    expect(data.xPercent).toBeUndefined();
    expect(data.text).toBeUndefined();
  });

  it('captures voice tuning fields', () => {
    const item = {
      ...base,
      type: 'voice',
      characterId: 'zundamon',
      text: 'よろしくなのだ',
      speedScale: 1.1,
      pitchScale: 0.2,
    } as VoiceItem;
    const data = capturePresetData(item);
    expect(data.speedScale).toBe(1.1);
    expect(data.pitchScale).toBe(0.2);
    // The dialogue itself is never captured.
    expect(data.text).toBeUndefined();
    expect(data.characterId).toBeUndefined();
  });

  it('captures shape colors and skips undefined fields', () => {
    const item = {
      ...base,
      type: 'shape',
      shape: 'rect',
      fillColor: '#ff0000',
      cornerRadius: 12,
    } as unknown as ShapeItem;
    const data = capturePresetData(item);
    expect(data.fillColor).toBe('#ff0000');
    expect(data.cornerRadius).toBe(12);
    expect(data.strokeColor).toBeUndefined();
  });

  it('captures audio fields', () => {
    const item = {
      ...base,
      type: 'audio',
      src: '/music/bgm.mp3',
      volume: 0.5,
    } as AudioItem;
    const data = capturePresetData(item);
    expect(data.volume).toBe(0.5);
    expect(data.src).toBeUndefined();
  });

  it('has a whitelist entry for every item type', () => {
    const types = ['voice', 'text', 'image', 'shape', 'audio', 'video'] as const;
    types.forEach((type) => {
      expect(Array.isArray(PRESET_FIELDS[type])).toBe(true);
    });
  });
});
