/**
 * Chunk-queue byte reader for the headless render worker protocol
 * (`[u32 frameIndex][u32 byteLength][frame bytes]` records streamed from
 * worker processes).
 *
 * Why not `Buffer.concat` per stdout chunk: worker stdout arrives as ~64KB
 * chunks while a single 1080p frame is 8.3MB, so concatenating the
 * accumulation on every chunk re-copies the whole buffer each time —
 * quadratic, measured ~600GB of memcpy over a 700s 1080p render. This reader
 * hands out subarray views for contiguous reads and does a single exact-size
 * copy only when a record straddles chunk boundaries.
 */
export class FrameReader {
  private chunks: Buffer[] = [];
  private offset = 0;
  /** Bytes remaining across all buffered chunks (drops as chunks are consumed). */
  private total = 0;

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.total += chunk.length;
  }

  /** Drops chunks[0] (fully consumed) and books its bytes as gone. */
  private shiftChunk(): void {
    const head = this.chunks.shift()!;
    this.total -= head.length;
    this.offset = 0;
  }

  available(): number {
    return this.total - this.offset;
  }

  /** Copies up to n bytes without consuming; null if fewer are buffered. */
  peek(n: number): Buffer | null {
    if (this.available() < n) return null;
    const first = this.chunks[0];
    if (first.length - this.offset >= n) {
      return first.subarray(this.offset, this.offset + n);
    }
    const out = Buffer.allocUnsafe(n);
    let filled = 0;
    let ci = 0;
    let off = this.offset;
    while (filled < n) {
      const head = this.chunks[ci];
      const take = Math.min(head.length - off, n - filled);
      head.copy(out, filled, off, off + take);
      filled += take;
      off += take;
      if (off === head.length) {
        ci += 1;
        off = 0;
      }
    }
    return out;
  }

  /** Consumes exactly n bytes, or returns null without consuming. */
  read(n: number): Buffer | null {
    if (this.available() < n) return null;
    const first = this.chunks[0];
    const contiguous = first.length - this.offset;
    if (contiguous >= n) {
      const out = first.subarray(this.offset, this.offset + n);
      this.offset += n;
      if (this.offset === first.length) this.shiftChunk();
      return out;
    }
    const out = Buffer.allocUnsafe(n);
    let filled = 0;
    while (filled < n) {
      const head = this.chunks[0];
      const take = Math.min(head.length - this.offset, n - filled);
      head.copy(out, filled, this.offset, this.offset + take);
      filled += take;
      this.offset += take;
      if (this.offset === head.length) this.shiftChunk();
    }
    return out;
  }
}

/** Frame index value that marks the end of a worker's stream. */
export const FRAME_END_MARKER = 0xffffffff;

/** Serializes one record: [u32 frameIndex][u32 byteLength][bytes]. */
export function encodeFrameRecord(frameIndex: number, bytes: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(frameIndex, 0);
  header.writeUInt32BE(bytes.length, 4);
  return Buffer.concat([header, bytes]);
}
