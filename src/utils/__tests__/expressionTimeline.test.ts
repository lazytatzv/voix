import { describe, expect, it } from 'vitest';
import { normalizeExpressionTimeline, resolveExpressionAt } from '../expressionTimeline';
import { extractExpressionTags } from '../scriptParser';

describe('expressionTimeline', () => {
  it('normalizes YAML input defensively', () => {
    const normalized = normalizeExpressionTimeline([
      { time: '1.5', expression: ' shock ' },
      { time: 0, expression: '' },
      { expression: 'smile' },
      null,
      { time: 0.5, expression: 'smile' },
    ]);
    expect(normalized).toEqual([
      { time: 0.5, expression: 'smile' },
      { time: 1.5, expression: 'shock' },
    ]);
    expect(normalizeExpressionTimeline('nope')).toBeUndefined();
    expect(normalizeExpressionTimeline([])).toBeUndefined();
  });

  it('uses the base expression before the first key', () => {
    const voice = {
      startTime: 10,
      duration: 5,
      expression: 'smile',
      expressionTimeline: [{ time: 2, expression: 'shock' }],
    };
    expect(resolveExpressionAt(voice, 11)).toBe('smile');
    expect(resolveExpressionAt(voice, 12)).toBe('shock');
    expect(resolveExpressionAt(voice, 99)).toBe('shock');
  });

  it('falls back to default without keys', () => {
    expect(resolveExpressionAt({ startTime: 0, duration: 2 }, 1)).toBe('default');
    expect(resolveExpressionAt(undefined, 1)).toBe('default');
  });
});

describe('extractExpressionTags', () => {
  it('parses {{expr}} and {{expr@t}} and strips them from text', () => {
    const { text, timeline } = extractExpressionTags('本当に{{shock@0.8}}そんなことが{{smile}}あるのか');
    expect(text).toBe('本当にそんなことがあるのか');
    // Keys are sorted by time; {{smile}} has no @time so it lands at 0.
    expect(timeline).toEqual([
      { time: 0, expression: 'smile' },
      { time: 0.8, expression: 'shock' },
    ]);
  });

  it('leaves plain text untouched', () => {
    const result = extractExpressionTags('ふつうのセリフ');
    expect(result.text).toBe('ふつうのセリフ');
    expect(result.timeline).toBeUndefined();
  });
});
