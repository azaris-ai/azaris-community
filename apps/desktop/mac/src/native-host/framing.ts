// Chrome native-messaging framing: a 32-bit length in native byte order
// (little-endian on every Mac) followed by that many bytes of UTF-8 JSON.
// The app's Unix socket uses the same framing, so the host (`nc -U`,
// see browser/nativeHost.ts) relays bytes without parsing them.

/** Chrome refuses (and kills the host for) host → extension messages over 1 MiB. */
export const MAX_TO_CHROME = 1024 * 1024;
/** Extension → host: Chrome allows up to 64 MiB. */
export const MAX_FRAME = 64 * 1024 * 1024;

export function encodeFrame(payload: Buffer | string | object): Buffer {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

export class FrameTooLargeError extends Error {
  constructor(public readonly size: number) {
    super(`frame of ${size} bytes exceeds the limit`);
  }
}

/** Incremental decoder: feed arbitrary chunks, get whole frame bodies back. */
export class FrameDecoder {
  private chunks: Buffer[] = [];
  private buffered = 0;

  constructor(private readonly maxFrame = MAX_FRAME) {}

  push(chunk: Buffer): Buffer[] {
    this.chunks.push(chunk);
    this.buffered += chunk.length;
    const out: Buffer[] = [];
    for (;;) {
      if (this.buffered < 4) break;
      const head = this.peek(4);
      const len = head.readUInt32LE(0);
      if (len > this.maxFrame) throw new FrameTooLargeError(len);
      if (this.buffered < 4 + len) break;
      const all = this.take(4 + len);
      out.push(all.subarray(4));
    }
    return out;
  }

  private peek(n: number): Buffer {
    if (this.chunks[0]!.length >= n) return this.chunks[0]!.subarray(0, n);
    const merged = Buffer.concat(this.chunks);
    this.chunks = [merged];
    return merged.subarray(0, n);
  }

  private take(n: number): Buffer {
    const merged = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    const head = merged.subarray(0, n);
    const rest = merged.subarray(n);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.buffered = rest.length;
    return head;
  }
}
