import type { CharacterIdleMotion, TextCharAnimation } from '../types';

export type { CharacterIdleMotion, TextCharAnimation };

export interface CharAnimationState {
  offsetX: number;
  offsetY: number;
  scale: number;
  rotation: number;
}

export interface CharacterIdleState {
  offsetX: number;
  offsetY: number;
  scale: number;
  rotation: number;
}

const IDENTITY: CharAnimationState = {
  offsetX: 0,
  offsetY: 0,
  scale: 1,
  rotation: 0,
};

const IDENTITY_IDLE: CharacterIdleState = {
  offsetX: 0,
  offsetY: 0,
  scale: 1,
  rotation: 0,
};

const TAU = Math.PI * 2;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function easeOutCubic(value: number): number {
  return 1 - Math.pow(1 - clamp01(value), 3);
}

/**
 * Computes the transform for one character. `elapsed` is the time since the
 * text item appeared, `index` the character's position in the line.
 *
 * - `wave` keeps a soft sine sway going for the whole item.
 * - `pop` plays a one-time overshoot, cascading character by character.
 * - `bounce` hops continuously, `float` drifts diagonally.
 */
export function charAnimationState(
  animation: TextCharAnimation | undefined,
  elapsed: number,
  index: number,
  amplitude = 6,
  speed = 1,
  delay = 0.045
): CharAnimationState {
  if (!animation || animation === 'none') return IDENTITY;
  const amp = Math.max(0, amplitude);
  const local = elapsed - index * Math.max(0, delay);
  const phase = local * Math.max(0.01, speed) * TAU;

  switch (animation) {
    case 'wave':
      return {
        offsetX: 0,
        offsetY: Math.sin(phase) * amp,
        scale: 1,
        rotation: Math.sin(phase) * amp * 0.22,
      };
    case 'bounce':
      return {
        offsetX: 0,
        offsetY: -Math.abs(Math.sin(phase * 0.5)) * amp * 1.4,
        scale: 1,
        rotation: 0,
      };
    case 'float':
      return {
        offsetX: Math.cos(phase * 0.7) * amp * 0.55,
        offsetY: Math.sin(phase) * amp,
        scale: 1,
        rotation: Math.sin(phase * 0.5) * amp * 0.1,
      };
    case 'pop': {
      // Characters pop in one after another, then rest.
      if (local <= 0) return { offsetX: 0, offsetY: amp * 0.8, scale: 0.55, rotation: 0 };
      const p = clamp01(local / 0.32);
      const overshoot = Math.sin(p * Math.PI) * 0.28;
      return {
        offsetX: 0,
        offsetY: (1 - easeOutCubic(p)) * amp * 0.8,
        scale: 1 + overshoot,
        rotation: 0,
      };
    }
    default:
      return IDENTITY;
  }
}

/** Stable per-character phase offset so both tachie never bob in lockstep. */
export function characterPhaseSeed(id: string): number {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) % 1000;
  return (hash / 1000) * TAU;
}

/**
 * Subtle continuous idle motion for a standing character. Amount is measured
 * in project pixels at 1080p; rotation is derived from the same amount so the
 * sway stays gentle.
 */
export function characterIdleState(
  motion: CharacterIdleMotion | undefined,
  time: number,
  seed = 0,
  amount = 4,
  speed = 0.65
): CharacterIdleState {
  if (!motion || motion === 'none') return IDENTITY_IDLE;
  const amp = Math.max(0, amount);
  const phase = time * Math.max(0.01, speed) * TAU + seed;
  switch (motion) {
    case 'bob':
      return {
        offsetX: 0,
        offsetY: Math.sin(phase) * amp,
        scale: 1 + Math.sin(phase * 2) * 0.0015,
        rotation: 0,
      };
    case 'sway':
      return {
        offsetX: Math.sin(phase * 0.5) * amp * 0.35,
        offsetY: 0,
        scale: 1,
        rotation: Math.sin(phase) * amp * 0.18,
      };
    case 'float':
      return {
        offsetX: Math.sin(phase * 0.5) * amp * 0.5,
        offsetY: Math.sin(phase) * amp,
        scale: 1 + Math.sin(phase * 1.3) * 0.002,
        rotation: Math.sin(phase * 0.6) * amp * 0.1,
      };
    default:
      return IDENTITY_IDLE;
  }
}
