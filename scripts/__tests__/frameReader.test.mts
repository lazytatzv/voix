import { describe, it, expect } from 'vitest';
import { FrameReader, FRAME_END_MARKER, encodeFrameRecord } from '../frameReader.mts';

function pattern(len: number, seed = 0): Buffer {
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) buf[i] = (i + seed) & 0xff;
  return buf;
}

describe('FrameReader', () => {
  it('returns null when fewer than n bytes are buffered (peek and read)', () => {
    const r = new FrameReader();
    r.push(pattern(4));
    expect(r.peek(8)).toBeNull();
    expect(r.read(8)).toBeNull();
    expect(r.available()).toBe(4);
  });

  it('does not consume on peek and consumes exactly n on read', () => {
    const r = new FrameReader();
    r.push(pattern(16));
    const first = r.peek(8)!;
    expect(first.readUInt32BE(0)).toBe(0x00010203);
    expect(r.available()).toBe(16); // peek must not consume
    const got = r.read(8)!;
    expect(got.equals(pattern(8))).toBe(true);
    expect(r.available()).toBe(8);
    expect(r.read(8)!.equals(pattern(8, 8))).toBe(true);
    expect(r.available()).toBe(0);
  });

  it('reassembles records that straddle chunk boundaries', () => {
    const r = new FrameReader();
    const payload = pattern(1000, 7);
    const record = encodeFrameRecord(3, payload);
    // Feed in awkward 100-byte slices so nothing lines up.
    for (let i = 0; i < record.length; i += 100) {
      r.push(record.subarray(i, Math.min(record.length, i + 100)));
    }
    const header = r.peek(8)!;
    expect(header.readUInt32BE(0)).toBe(3);
    expect(header.readUInt32BE(4)).toBe(1000);
    r.read(8);
    const body = r.read(1000)!;
    expect(body.equals(payload)).toBe(true);
    expect(r.available()).toBe(0);
  });

  it('handles multiple records arriving in a single chunk', () => {
    const r = new FrameReader();
    const one = encodeFrameRecord(0, pattern(50));
    const two = encodeFrameRecord(1, pattern(50, 100));
    r.push(Buffer.concat([one, two]));
    expect(r.read(8)!.readUInt32BE(0)).toBe(0);
    expect(r.read(50)!.equals(pattern(50))).toBe(true);
    expect(r.read(8)!.readUInt32BE(0)).toBe(1);
    expect(r.read(50)!.equals(pattern(50, 100))).toBe(true);
    expect(r.available()).toBe(0);
  });

  it('keeps accounting correct when a read consumes a chunk exactly (total bug)', () => {
    // Regression: shifting a fully-consumed chunk must decrease the
    // available count, otherwise peek() reads past the queue end.
    const r = new FrameReader();
    r.push(pattern(8)); // exactly one header-sized chunk
    expect(r.read(8)!.length).toBe(8);
    expect(r.available()).toBe(0);
    r.push(pattern(8));
    expect(r.peek(8)).not.toBeNull();
    expect(r.read(8)!.length).toBe(8);
    expect(r.available()).toBe(0);
    expect(r.peek(1)).toBeNull();
  });

  it('parses a full worker stream: frames then the end marker', () => {
    const r = new FrameReader();
    const frames = [encodeFrameRecord(0, pattern(64)), encodeFrameRecord(1, pattern(64, 11))];
    const end = Buffer.alloc(8);
    end.writeUInt32BE(FRAME_END_MARKER, 0);
    end.writeUInt32BE(0, 4);
    // Interleave slice sizes to hit both contiguous and spanning paths.
    const stream = Buffer.concat([...frames, end]);
    r.push(stream.subarray(0, 40));
    r.push(stream.subarray(40, 300));
    r.push(stream.subarray(300));

    const parsed: number[] = [];
    for (let guard = 0; guard < 100; guard++) {
      const header = r.peek(8);
      if (!header) break;
      const idx = header.readUInt32BE(0);
      if (idx === FRAME_END_MARKER) {
        r.read(8);
        continue;
      }
      const len = header.readUInt32BE(4);
      if (r.available() < 8 + len) break;
      r.read(8);
      r.read(len);
      parsed.push(idx);
    }
    expect(parsed).toEqual([0, 1]);
    expect(r.available()).toBe(0);
  });
});
