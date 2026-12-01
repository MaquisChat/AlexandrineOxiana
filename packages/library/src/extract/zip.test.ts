import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import yauzl from "yauzl";
import yazl from "yazl";
import { isDiskFull } from "../fs/disk-full.js";
import { UnsafeFileError } from "./errors.js";
import { DUPLICATE_NAME_REASON, extractArchive } from "./zip.js";

// The sparse writer's open of the target can be held (R454 tests below); by default it is the real one.
const hold = vi.hoisted(() => ({ until: undefined as (() => Promise<void> | undefined) | undefined }));
/**
 * R781: the disk fills in the middle of an entry, at the writers the unpacking writes through: `code` set, the next
 * entry written (createWriteStream, or the sparse writer's file handle) takes its first chunk and then fails with it.
 */
const full = vi.hoisted(() => ({ code: undefined as string | undefined, err: (code: string) => Object.assign(new Error(`${code}: no space left on device, write`), { code, syscall: "write" }) }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const open = (async (...a: Parameters<typeof actual.open>) => {
    if (a[1] === "wx") await hold.until?.();
    const fh = await actual.open(...a);
    const code = a[1] === "wx" ? full.code : undefined;
    if (code) {
      full.code = undefined;
      const write = fh.write.bind(fh) as (...x: unknown[]) => Promise<{ bytesWritten: number }>;
      let n = 0;
      (fh as unknown as { write: unknown }).write = async (...x: unknown[]) => {
        if (n++ > 0) throw full.err(code);
        return write(...x);
      };
    }
    return fh;
  }) as typeof actual.open;
  return { ...actual, default: { ...actual, open }, open };
});
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const { Writable } = await import("node:stream");
  const createWriteStream = ((p: unknown, ...rest: unknown[]) => {
    const real = (actual.createWriteStream as (...a: unknown[]) => import("node:fs").WriteStream)(p, ...rest);
    const code = full.code;
    if (!code) return real;
    full.code = undefined;
    // The first chunk reaches the file (half an entry is on disk), the next one finds the disk full.
    let n = 0;
    return new Writable({
      write(chunk, enc, cb) {
        if (n++ > 0) return real.end(() => cb(full.err(code)));
        real.write(chunk, enc, cb);
      },
      final(cb) {
        real.end(() => (n > 1 ? cb() : cb(full.err(code))));
      },
    });
  }) as typeof actual.createWriteStream;
  return { ...actual, default: { ...actual, createWriteStream }, createWriteStream };
});

/** A zip of one deflated entry whose compressed data starts with 0xFF: a reserved block type, so inflating fails at once. */
async function corruptZip(path: string): Promise<void> {
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from("hello ".repeat(2000)), "a.txt", { compress: true });
  zip.end();
  const parts: Buffer[] = [];
  for await (const c of zip.outputStream as AsyncIterable<Buffer>) parts.push(c);
  const b = Buffer.concat(parts);
  const dataStart = 30 + b.readUInt16LE(26) + b.readUInt16LE(28); // the first entry's local header is at 0
  b[dataStart] = 0xff;
  await writeFile(path, b);
}

/**
 * R454: an entry's read stream starts reading (yauzl pipes it into the inflater) as soon as it is opened; nothing may be
 * awaited between opening it and handing it to `pipeline`, or its error has no listener. The sparse writer's open of
 * the target is held here until the entry's stream has emitted its error: no reliance on the machine's speed.
 */
describe("extractArchive: an entry that fails at once (R454)", () => {
  let dir: string;
  const seen: unknown[] = [];
  const onUncaught = (e: unknown) => seen.push(e);
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ao-zip-r454-"));
    seen.length = 0;
    process.on("uncaughtException", onUncaught);
    process.on("unhandledRejection", onUncaught);
  });
  afterEach(async () => {
    process.off("uncaughtException", onUncaught);
    process.off("unhandledRejection", onUncaught);
    hold.until = undefined;
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it("sparse (a restore): a corrupt entry is refused as zip-invalid, nothing uncaught, no hang", async () => {
    const zipPath = join(dir, "x.zip");
    await corruptZip(zipPath);
    let failed!: () => void;
    const entryFailed = new Promise<void>((r) => (failed = r));
    let opened = false;
    const real = yauzl.ZipFile.prototype.openReadStream;
    vi.spyOn(yauzl.ZipFile.prototype, "openReadStream").mockImplementation(function (this: yauzl.ZipFile, ...a: unknown[]) {
      const cb = a[a.length - 1] as (err: Error | null, s?: NodeJS.ReadableStream) => void;
      return (real as (...x: unknown[]) => void).call(this, ...a.slice(0, -1), (err: Error | null, s?: NodeJS.ReadableStream) => {
        if (s) {
          opened = true;
          // Seen without being a listener (a listener would hide the fault).
          const emit = s.emit.bind(s);
          s.emit = ((ev: string, ...x: unknown[]) => {
            if (ev === "error") setImmediate(failed);
            return emit(ev, ...x);
          }) as typeof s.emit;
        }
        cb(err, s);
      });
    });
    // Held only while the entry's stream is open and has not failed yet.
    hold.until = () => (opened ? entryFailed : undefined);
    const out = join(dir, "out");
    const r = await Promise.race([
      extractArchive(zipPath, out, undefined, undefined, { sparse: true }).then(() => "extracted", (e: unknown) => e),
      new Promise((res) => setTimeout(() => res("hung"), 5000)),
    ]);
    expect(r).toBeInstanceOf(UnsafeFileError);
    expect((r as UnsafeFileError).message).toMatch(/could not be read/u);
    await new Promise((res) => setImmediate(res));
    expect(seen, "an uncaught exception or unhandled rejection").toEqual([]);
  });
});

/** A zip of the given entries (name → text). */
async function zipOf(path: string, names: string[]): Promise<void> {
  const zip = new yazl.ZipFile();
  for (const n of names) zip.addBuffer(Buffer.from(`body of ${n}`), n);
  zip.end();
  const parts: Buffer[] = [];
  for await (const c of zip.outputStream as AsyncIterable<Buffer>) parts.push(c);
  await writeFile(path, Buffer.concat(parts));
}

/**
 * FR-654 M1: on a case-insensitive disk (a Mac's) a file `notes` and a folder `Notes/` are one name, so writing the
 * second fails and used to refuse the WHOLE archive. Folder prefixes are folded with the file names: only the later
 * entry is refused, as a duplicate name; folders that differ only in case from each other merge, as they would there.
 */
describe("extractArchive: names that are one on a case-insensitive disk (FR-654 M1)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ao-zip-m1-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const run = async (names: string[]) => {
    const zipPath = join(dir, "a.zip");
    await zipOf(zipPath, names);
    const out = await extractArchive(zipPath, join(dir, "out"));
    return out.map((e) => [e.name, e.refused ?? "written"]);
  };

  it("a file `notes` then a file inside `Notes/`: only the later entry is refused", async () => {
    expect(await run(["notes", "Notes/a.pdf", "other.pdf"])).toEqual([
      ["notes", "written"],
      ["Notes/a.pdf", DUPLICATE_NAME_REASON],
      ["other.pdf", "written"],
    ]);
  });

  it("a file inside `Notes/` then a file `notes`: only the later entry is refused", async () => {
    expect(await run(["Notes/a.pdf", "notes", "other.pdf"])).toEqual([
      ["Notes/a.pdf", "written"],
      ["notes", DUPLICATE_NAME_REASON],
      ["other.pdf", "written"],
    ]);
  });

  it("a deeper folder that is a file's name in another case: refused, the rest written", async () => {
    expect(await run(["a/B", "A/b/c.pdf", "a/d.pdf"])).toEqual([
      ["a/B", "written"],
      ["A/b/c.pdf", DUPLICATE_NAME_REASON],
      ["a/d.pdf", "written"],
    ]);
  });

  it("folders that differ only in case from each other are not refused", async () => {
    expect(await run(["Data/x.pdf", "data/y.pdf", "DATA/sub/z.pdf"])).toEqual([
      ["Data/x.pdf", "written"],
      ["data/y.pdf", "written"],
      ["DATA/sub/z.pdf", "written"],
    ]);
  });

  it("two files that are one name ignoring case: the later is refused (as before)", async () => {
    expect(await run(["Data/x.pdf", "data/X.pdf"])).toEqual([
      ["Data/x.pdf", "written"],
      ["data/X.pdf", DUPLICATE_NAME_REASON],
    ]);
  });
});

/**
 * R781: a full disk (or a quota) met while an entry is written is not an unsafe archive: it leaves the unpacking as it
 * is (the caller stops the batch, resumable); an unsafe archive, and any other failure, is still UnsafeFileError.
 */
describe("extractArchive: a full disk in the middle of an entry is let through (R781)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ao-zip-full-"));
  });
  afterEach(async () => {
    full.code = undefined;
    await rm(dir, { recursive: true, force: true });
  });
  /** A zip of one deflated entry big enough to come in several chunks. */
  const bigZip = async (path: string, extra: Record<string, unknown> = {}) => {
    const zip = new yazl.ZipFile();
    const body = Buffer.alloc(512 * 1024);
    for (let i = 0; i < body.length; i++) body[i] = (i * 7919) % 251;
    zip.addBuffer(body, "big.bin", { compress: true, ...extra });
    zip.end();
    const parts: Buffer[] = [];
    for await (const c of zip.outputStream as AsyncIterable<Buffer>) parts.push(c);
    await writeFile(path, Buffer.concat(parts));
  };
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e);

  for (const code of ["ENOSPC", "EDQUOT"]) {
    it(`${code} while an entry is written: the disk-full error leaves the unpacking, not UnsafeFileError; half the entry is on disk for the caller to remove`, async () => {
      const zipPath = join(dir, "a.zip");
      await bigZip(zipPath);
      full.code = code;
      const err = await failure(extractArchive(zipPath, join(dir, "out")));
      expect(full.code).toBeUndefined(); // the write was made, and failed
      expect(err).not.toBeInstanceOf(UnsafeFileError);
      expect(isDiskFull(err)).toBe(true);
      expect((err as { code?: string }).code).toBe(code);
      // What was written before the disk filled is left in the caller's own folder (the callers remove it).
      expect((await stat(join(dir, "out", "big.bin"))).size).toBeGreaterThan(0);
    });
  }

  it("the same in a sparse unpacking (a restore): the disk-full error leaves it", async () => {
    const zipPath = join(dir, "a.zip");
    await bigZip(zipPath);
    full.code = "ENOSPC";
    const err = await failure(extractArchive(zipPath, join(dir, "out"), undefined, undefined, { sparse: true }));
    expect(full.code).toBeUndefined();
    expect(err).not.toBeInstanceOf(UnsafeFileError);
    expect(isDiskFull(err)).toBe(true);
  });

  it("another write failure (EIO) is still wrapped as an unreadable archive, as before", async () => {
    const zipPath = join(dir, "a.zip");
    await bigZip(zipPath);
    full.code = "EIO";
    const err = await failure(extractArchive(zipPath, join(dir, "out")));
    expect(full.code).toBeUndefined();
    expect(err).toBeInstanceOf(UnsafeFileError);
    expect(err).toMatchObject({ code: "zip-invalid" });
  });

  it("an archive that IS unsafe is still UnsafeFileError, whatever the disk: a path that escapes, a link; two entries on one file are still refused", async () => {
    // A path that escapes: the name is written `aa/x.txt` (yazl refuses `..`), then made `../x.txt` in both headers.
    const zip = new yazl.ZipFile();
    zip.addBuffer(Buffer.from("escape"), "aa/x.txt");
    zip.end();
    const parts: Buffer[] = [];
    for await (const c of zip.outputStream as AsyncIterable<Buffer>) parts.push(c);
    const escaping = join(dir, "escape.zip");
    await writeFile(escaping, Buffer.from(Buffer.concat(parts).toString("latin1").replaceAll("aa/x.txt", "../x.txt"), "latin1"));
    full.code = "ENOSPC";
    expect(await failure(extractArchive(escaping, join(dir, "out1")))).toMatchObject({ name: "UnsafeFileError", code: "zip-path" });
    // A symbolic link entry.
    const link = join(dir, "link.zip");
    await bigZip(link, { mode: 0o120777 });
    expect(await failure(extractArchive(link, join(dir, "out2")))).toMatchObject({ name: "UnsafeFileError", code: "zip-path" });
    // Neither wrote anything: the disk was never reached.
    expect(full.code).toBe("ENOSPC");
    full.code = undefined;
    expect(await readdir(dir)).toEqual(expect.not.arrayContaining(["out1", "out2"]));
    // Two entries on one file: the later is refused, as before.
    const twice = join(dir, "twice.zip");
    await zipOf(twice, ["Data/x.pdf", "data/X.pdf"]);
    expect((await extractArchive(twice, join(dir, "out3"))).map((e) => [e.name, e.refused ?? "written"])).toEqual([
      ["Data/x.pdf", "written"],
      ["data/X.pdf", DUPLICATE_NAME_REASON],
    ]);
  });
});
