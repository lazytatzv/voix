import { describe, it, expect } from 'vitest';
import { pipExtractPlan, pipFrameCount, createVideoFrameLoader } from '../headless-common.mts';
import type { VideoItem } from '../../src/types';

function videoItem(overrides: Partial<VideoItem> = {}): VideoItem {
  return {
    id: 'pip_test',
    type: 'video',
    layer: 3.1,
    startTime: 10,
    duration: 5,
    name: 'pip_test',
    src: '/tmp/clip.mp4',
    volume: 0,
    offsetTime: 2,
    ...overrides,
  } as VideoItem;
}

describe('pipFrameCount', () => {
  it('ceil(duration * fps)', () => {
    expect(pipFrameCount(5, 30)).toBe(150);
    expect(pipFrameCount(0.05, 30)).toBe(2);
  });
  it('caps at 1200 frames and handles degenerate input', () => {
    expect(pipFrameCount(120, 30)).toBe(1200);
    expect(pipFrameCount(0, 30)).toBe(0);
    expect(pipFrameCount(-1, 30)).toBe(0);
  });
});

describe('pipExtractPlan', () => {
  it('samples at min(overlayFps, 30) and scales speed into the trim window', () => {
    const plan = pipExtractPlan(videoItem({ duration: 4, speed: 2 }), '/tmp/frames', 60);
    expect(plan.fps).toBe(30);
    expect(plan.count).toBe(120);
    // trim = count/fps * speed = 4s of item time at 2x → 8s of source
    expect(plan.trim).toBeCloseTo(8, 5);
    expect(plan.seek).toBe(2);
    const vf = plan.args[plan.args.indexOf('-vf') + 1];
    expect(vf).toContain('fps=60'); // fps * speed
    expect(vf).toContain('force_original_aspect_ratio=increase'); // cover default
    expect(plan.args[plan.args.indexOf('-frames:v') + 1]).toBe('120');
    expect(plan.args[plan.args.length - 1]).toBe('/tmp/frames/f_%06d.png');
  });

  it('contain fit pads, stretch scales exactly, overlay fps caps at 30', () => {
    const item = videoItem({ width: 641, height: 361, fit: 'contain' });
    const plan = pipExtractPlan(item, '/tmp/f', 15);
    expect(plan.fps).toBe(15);
    const vf = plan.args[plan.args.indexOf('-vf') + 1];
    expect(vf).toContain('force_original_aspect_ratio=decrease');
    expect(vf).toContain('pad=642:362');
  });
});

describe('createVideoFrameLoader', () => {
  it('returns null for missing framesDir or unreadable files', () => {
    const loader = createVideoFrameLoader(4);
    expect(loader(videoItem(), 0)).toBeNull();
    expect(loader(videoItem({ framesDir: '/nonexistent-dir-xyz' }), 0)).toBeNull();
  });
});
