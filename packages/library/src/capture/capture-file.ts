import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { encryptStream } from "../crypto/format.js";

const CHUNK = 64 * 1024;

/** Leave binary captures and small strings on the original whole-file path. */
export function captureTextChunks(data: Buffer | string): Iterable<Buffer> | undefined {
  if (typeof data === "string" && data.length >= CHUNK) return utf8Chunks(data);
}

function* utf8Chunks(text: string): Generator<Buffer> {
  const encoder = new TextEncoder();
  for (let offset = 0; offset < text.length;) {
    // encodeInto stops at a complete code point. Include one extra unit so it
    // can see the low surrogate of a pair spanning the input slice boundary.
    const bytes = Buffer.allocUnsafe(CHUNK);
    const { read, written } = encoder.encodeInto(text.slice(offset, offset + CHUNK + 1), bytes);
    offset += read;
    yield bytes.subarray(0, written);
  }
}

/** Keep only the sealed parts until the session guard permits opening the file. */
export async function sealCaptureChunks(key: Uint8Array, keyId: string, chunks: Iterable<Buffer>): Promise<Buffer[]> {
  const sealed: Buffer[] = [];
  await pipeline(chunks, encryptStream(key, keyId), new Writable({
    write(part: Buffer, _encoding, done) {
      sealed.push(part);
      done();
    },
  }));
  return sealed;
}
