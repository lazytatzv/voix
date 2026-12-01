// Normalization + resolution helpers for mid-speech expression changes.
// Example: a voice item with expressionTimeline [{ time: 1.2, expression: 'shock' }]
// keeps its base expression for 1.2s, then switches to "shock" for the rest
// of the line — so a character can react "at this word".

import { ExpressionKeyframe } from '../types';

/** Normalize YAML/user input defensively (unknown entries are dropped). */
export function normalizeExpressionTimeline(
  raw: unknown
): ExpressionKeyframe[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const result: ExpressionKeyframe[] = [];
  raw.forEach((entry) => {
    if (!entry || typeof entry !== 'object') return;
    const record = entry as Record<string, unknown>;
    const time = Number(record.time);
    const expression = String(record.expression ?? '').trim();
    if (!Number.isFinite(time) || !expression) return;
    result.push({ time: Math.max(0, time), expression });
  });
  if (result.length === 0) return undefined;
  result.sort((a, b) => a.time - b.time);
  return result;
}

/**
 * Resolve the expression shown at `absoluteTime` for a voice item.
 * The last key at or before the current time wins; before the first key the
 * item's base `expression` is used. Falls back to 'default'.
 */
export function resolveExpressionAt(
  voice: { startTime: number; duration: number; expression?: string; expressionTimeline?: ExpressionKeyframe[] } | undefined,
  absoluteTime: number
): string {
  if (!voice) return 'default';
  const timeline = voice.expressionTimeline;
  if (timeline && timeline.length > 0) {
    const localTime = Math.max(0, Math.min(voice.duration, absoluteTime - voice.startTime));
    let expression = voice.expression || 'default';
    for (const key of timeline) {
      if (localTime >= key.time && key.expression) {
        expression = key.expression;
      } else if (localTime < key.time) {
        break;
      }
    }
    return expression;
  }
  return voice.expression || 'default';
}
