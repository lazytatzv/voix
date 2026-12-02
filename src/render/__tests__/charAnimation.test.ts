import { describe, expect, it } from 'vitest';
import {
  charAnimationState,
  characterIdleState,
  characterPhaseSeed,
} from '../charAnimation';

describe('charAnimationState', () => {
  it('keeps a neutral transform for none / undefined', () => {
    expect(charAnimationState('none', 1, 0)).toEqual({
      offsetX: 0,
      offsetY: 0,
      scale: 1,
      rotation: 0,
    });
    expect(charAnimationState(undefined, 1, 0).scale).toBe(1);
  });

  it('waves characters vertically and with a tiny rotation', () => {
    const atPeak = charAnimationState('wave', 0.25, 0, 6, 1, 0);
    expect(atPeak.offsetY).toBeCloseTo(6);
    expect(atPeak.rotation).toBeGreaterThan(0);
    const atTrough = charAnimationState('wave', 0.75, 0, 6, 1, 0);
    expect(atTrough.offsetY).toBeCloseTo(-6);
  });

  it('pops in with an overshoot then settles', () => {
    const before = charAnimationState('pop', 0, 1, 6, 1, 0.05);
    expect(before.scale).toBeLessThan(1);
    const during = charAnimationState('pop', 0.16, 0, 6, 1, 0);
    expect(during.scale).toBeGreaterThan(1);
    const settled = charAnimationState('pop', 1, 0, 6, 1, 0);
    expect(settled.scale).toBe(1);
    expect(settled.offsetY).toBe(0);
  });

  it('bounces without rotating', () => {
    const state = charAnimationState('bounce', 0.5, 0, 6, 1, 0);
    expect(state.offsetY).toBeLessThanOrEqual(0);
    expect(state.rotation).toBe(0);
  });
});

describe('characterIdleState', () => {
  it('bobs up and down', () => {
    const up = characterIdleState('bob', 0.25, 0, 4, 1);
    expect(up.offsetY).toBeCloseTo(4);
    const down = characterIdleState('bob', 0.75, 0, 4, 1);
    expect(down.offsetY).toBeCloseTo(-4);
  });

  it('sways by rotating around the feet', () => {
    const state = characterIdleState('sway', 0.25, 0, 4, 1);
    expect(state.rotation).toBeGreaterThan(0);
    expect(state.offsetY).toBe(0);
  });

  it('combines float motion with a subtle breath scale', () => {
    const state = characterIdleState('float', 0.4, 1, 4, 1);
    expect(state.scale).not.toBe(1);
    expect(Math.abs(state.offsetY)).toBeLessThanOrEqual(4);
  });

  it('is disabled by default', () => {
    expect(characterIdleState(undefined, 1, 0).offsetY).toBe(0);
    expect(characterIdleState('none', 1, 0).scale).toBe(1);
  });
});

describe('characterPhaseSeed', () => {
  it('is deterministic and separates the two characters', () => {
    expect(characterPhaseSeed('reimu')).toBe(characterPhaseSeed('reimu'));
    expect(characterPhaseSeed('reimu')).not.toBe(characterPhaseSeed('marisa'));
    expect(characterPhaseSeed('reimu')).toBeGreaterThanOrEqual(0);
    expect(characterPhaseSeed('reimu')).toBeLessThanOrEqual(Math.PI * 2);
  });
});
