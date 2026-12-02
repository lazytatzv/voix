import { describe, expect, it } from 'vitest';
import { collectCharacterImageSources } from '../imageCache';

describe('collectCharacterImageSources', () => {
  it('includes expression and per-vowel mouth sprites without duplicates', () => {
    const sources = collectCharacterImageSources([
      {
        avatar: {
          idle: 'idle.png',
          speaking: 'speaking.png',
          blinking: 'blinking.png',
          expressions: { smile: 'smile.png', shock: 'idle.png' },
          mouths: { a: 'mouth_a.png', i: 'mouth_i.png', o: 'mouth_a.png' },
        },
      },
    ]);

    expect(sources).toEqual([
      'idle.png',
      'speaking.png',
      'blinking.png',
      'smile.png',
      'mouth_a.png',
      'mouth_i.png',
    ]);
  });
});
