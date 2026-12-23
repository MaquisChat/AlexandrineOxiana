import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { encryptStream } from "../crypto/format.js";
import type { BoundedHtml } from "../helper-frames.mjs";

const CHUNK = 64 * 1024;
/** The most UTF-16 units a BoundedHtml gives in one read. */
const READ = 512 * 1024;

/** Leave binary captures and small strings on the original whole-file path. */
export function captureChunks(data: Buffer | string | BoundedHtml): Buffer | string | Iterable<Buffer> {
  if (typeof data === "string") return data.length >= CHUNK ? utf8Chunks(data) : data;
  return Buffer.isBuffer(data) ? data : boundedChunks(data);
}

/** The bytes of the whole string, holding one decoded slice at a time. */
function* boundedChunks(html: BoundedHtml): Generator<Buffer> {
  for (let offset = 0; offset < html.length;) {
    const text = html.slice(offset, Math.min(offset + READ, html.length));
    // Leave a first half at the cut for the next slice, which may begin with its other half.
    const last = text.charCodeAt(text.length - 1);
    const cut = offset + text.length < html.length && last >= 0xd800 && last <= 0xdbff;
    offset += text.length - (cut ? 1 : 0);
    yield* utf8Chunks(cut ? text.slice(0, -1) : text);
  }
}

/** The whole HTML as a string. A capture makes one only of a page short enough to be handed to a text worker. */
export function wholeHtml(html: BoundedHtml): string {
  let text = "";
  while (text.length < html.length) text += html.slice(text.length, Math.min(text.length + READ, html.length));
  return text;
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
