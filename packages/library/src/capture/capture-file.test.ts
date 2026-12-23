import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transform } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as format from "../crypto/format.js";
import { LibraryClosedError, ProjectLockedError } from "../repo/errors.js";
import * as io from "../repo/io.js";
import { writeCaptureFile } from "./browser-capture.js";

vi.mock("node:fs/promises", async orig => {
  const real = await orig<typeof fs>();
  return { ...real, writeFile: vi.fn(real.writeFile) };
});

const key = { key: Buffer.alloc(32, 1), keyId: "12345678-1234-1234-1234-123456789abc" };
const chunk = 64 * 1024;
const marker = "capture-file-private-text";
// Make the first pair straddle a chunk boundary. Include lone halves, three-byte
// units, and enough text to cross multiple seal boundaries.
const html = "a".repeat(chunk - 1) + "🙂\ud800!\udc00" + marker + "漢".repeat(12 * chunk) + "\ud800";
let dir: string;
let path: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), "ao-capture-file-"));
  path = join(dir, "page.html");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(fs.writeFile).mockClear();
  await fs.rm(dir, { recursive: true, force: true });
});

it.each([false, true])("writes bounded parts with exact UTF-8 after the guard (encrypted=%s)", async encrypted => {
  const seal = vi.spyOn(format, "encryptStream");
  const whole = vi.spyOn(io, "encryptBytes");
  const guard = vi.fn(() => {
    expect(existsSync(path)).toBe(false);
    expect(fs.writeFile).not.toHaveBeenCalled();
    if (encrypted) expect(seal.mock.results[0]?.value).toMatchObject({ readableEnded: true });
  });
  const limit = encrypted ? format.CHUNK_SIZE + format.TAG_LEN : chunk;
  const sizes: number[] = [];
  const write = vi.mocked(fs.writeFile);
  const real = await vi.importActual<typeof fs>("node:fs/promises");
  write.mockImplementationOnce(async (target, data, options) => {
    expect(guard).toHaveBeenCalledOnce();
    expect(typeof data).not.toBe("string");
    expect(Buffer.isBuffer(data)).toBe(false);
    function* observe() {
      for (const part of data as Iterable<Buffer>) {
        expect(Buffer.isBuffer(part)).toBe(true);
        // Small subarrays must not keep a whole-file allocation alive.
        expect(part.buffer.byteLength).toBeLessThanOrEqual(limit);
        if (encrypted) expect(part.includes(marker)).toBe(false);
        sizes.push(part.length);
        yield part;
      }
    }
    await real.writeFile(target, observe(), options);
  });

  await writeCaptureFile("project", encrypted ? key : null, path, html, guard);
  expect(write).toHaveBeenCalledOnce();
  expect(whole).not.toHaveBeenCalled();
  expect(sizes.length).toBeGreaterThan(2);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(limit);
  if (process.platform !== "win32") expect((await fs.stat(path)).mode & 0o777).toBe(0o600);
  const raw = await fs.readFile(path);
  const bytes = encrypted ? await io.decryptBytes(() => key.key, raw) : raw;
  expect(bytes.equals(Buffer.from(html, "utf8"))).toBe(true);
});

it("keeps the existing path for small strings and binary captures", async () => {
  const whole = vi.spyOn(io, "encryptBytes");
  for (const data of ["漢".repeat(chunk - 1), Buffer.alloc(2 * chunk)]) {
    await writeCaptureFile("project", null, path, data);
    expect(vi.mocked(fs.writeFile).mock.lastCall?.[1]).toBe(data);
    await writeCaptureFile("project", key, path, data);
    expect(whole.mock.lastCall?.[2]).toBe(data);
    expect(Buffer.isBuffer(vi.mocked(fs.writeFile).mock.lastCall?.[1])).toBe(true);
  }
});

it("honours backpressure on bounded plaintext and propagates an interrupted seal before staging", async () => {
  const failure = new Error("interrupted seal");
  const guard = vi.fn();
  const encode = vi.spyOn(TextEncoder.prototype, "encodeInto");
  let buffered = 0;
  let backing = 0;
  let first = 0;
  const slow = new Transform({
    writableHighWaterMark: 1,
    transform(bytes: Buffer, _encoding, done) {
      first = bytes.length;
      backing = bytes.buffer.byteLength;
      this.push(Buffer.from("partial output"));
      setImmediate(() => {
        buffered = this.writableLength;
        done(failure);
      });
    },
  });
  vi.spyOn(format, "encryptStream").mockReturnValueOnce(slow);
  await expect(writeCaptureFile("project", key, path, html, guard)).rejects.toBe(failure);
  expect(first).toBeGreaterThan(0);
  expect(first).toBeLessThanOrEqual(chunk);
  expect(backing).toBeLessThanOrEqual(chunk);
  expect(buffered).toBe(first);
  // Allow one lookahead while the first write is blocked, but never encode the whole page up front.
  expect(encode).toHaveBeenCalled();
  expect(encode.mock.calls.length).toBeLessThanOrEqual(2);
  expect(slow.destroyed).toBe(true);
  expect(guard).not.toHaveBeenCalled();
  expect(fs.writeFile).not.toHaveBeenCalled();
  expect(await fs.readdir(dir)).toEqual([]);
});

it("maps a wiped key and preserves the closing guard's refusal without touching disk", async () => {
  const closed = new LibraryClosedError();
  const guard = vi.fn(() => { throw closed; });
  const wiped = { ...key, key: Buffer.alloc(32) };
  await expect(writeCaptureFile("project", wiped, path, html, guard)).rejects.toBeInstanceOf(ProjectLockedError);
  expect(guard).not.toHaveBeenCalled();
  await expect(writeCaptureFile("project", key, path, html, guard)).rejects.toBe(closed);
  expect(guard).toHaveBeenCalledOnce();
  expect(fs.writeFile).not.toHaveBeenCalled();
  expect(await fs.readdir(dir)).toEqual([]);
});
