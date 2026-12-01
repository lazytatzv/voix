import { describe, expect, it } from 'vitest';
import { buildChapterList, formatChapterTime } from '../chapters';

describe('chapters', () => {
  it('formats timestamps as MM:SS and H:MM:SS', () => {
    expect(formatChapterTime(0)).toBe('0:00');
    expect(formatChapterTime(83)).toBe('1:23');
    expect(formatChapterTime(3675)).toBe('1:01:15');
  });

  it('builds a sorted chapter list with labels', () => {
    const list = buildChapterList(
      [
        { id: 'b', time: 95, label: 'Clownfish' },
        { id: 'a', time: 12, label: 'Overview' },
      ],
      300
    );
    // A 00:00 opener is prepended because YouTube requires it.
    expect(list).toBe('0:00 Intro\n0:12 Overview\n1:35 Clownfish');
  });

  it('adds a 00:00 opener for YouTube compliance', () => {
    const list = buildChapterList([{ id: 'a', time: 10, label: 'Main' }], 100);
    expect(list).toBe('0:00 Intro\n0:10 Main');
  });

  it('returns empty without markers and labels duplicates last', () => {
    expect(buildChapterList(undefined, 100)).toBe('');
    expect(buildChapterList([], 100)).toBe('');
    const dupes = buildChapterList(
      [
        { id: 'a', time: 5, label: 'First' },
        { id: 'b', time: 5.2, label: 'Second' },
      ],
      100
    );
    expect(dupes).toBe('0:00 Intro\n0:05 Second');
  });
});
