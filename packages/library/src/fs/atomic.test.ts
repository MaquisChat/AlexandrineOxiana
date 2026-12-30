import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import * as realFs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { newId } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptStream, encryptStream } from "../crypto/format.js";
import { generateDataKey } from "../crypto/keys.js";
import { SimulatedCrash } from "../repo/seams.js";
import { _renameRetry, beforePlaceSync, checkWrite, copyFileAtomic, isTempNameOf, removeTempFilesOf, writeFileAtomic, writeFileAtomicSync, writeSmallFileAtomic } from "./atomic.js";
import { sourceTest } from "./source-stop.js";

// Wrap rename/unlink so individual tests can make them fail; by default they
// delegate to the real implementation.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: vi.fn(actual.open),
    rename: vi.fn(actual.rename),
    unlink: vi.fn(actual.unlink),
  };
});

// Every file stream copyFileAtomic makes is recorded (the R454 tests hold the temp file's chmod until it has closed).
// `steps` (FR-1291 (1)): while a test has set it, the synchronous save's sync, close and rename are noted in it, in order.
const made = vi.hoisted(() => ({ raw: undefined as import("node:stream").Readable | undefined, steps: undefined as string[] | undefined }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const createReadStream = ((...a: Parameters<typeof actual.createReadStream>) => {
    const s = actual.createReadStream(...a);
    made.raw = s;
    return s;
  }) as typeof actual.createReadStream;
  const noted = <K extends "fsyncSync" | "closeSync" | "renameSync">(name: K, word: string): (typeof actual)[K] =>
    ((...a: unknown[]) => {
      const out = (actual[name] as (...x: unknown[]) => unknown)(...a);
      made.steps?.push(word);
      return out;
    }) as (typeof actual)[K];
  const sync = { fsyncSync: noted("fsyncSync", "sync"), closeSync: noted("closeSync", "close"), renameSync: noted("renameSync", "rename") };
  return { ...actual, default: { ...actual, createReadStream, ...sync }, createReadStream, ...sync };
});

const { lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } = realFs;

function sha256(b: Buffer): string {
  return createHash("sha256").update(b).digest("hex");
}

describe("atomic file writes", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ao-atomic-"));
  });
  afterEach(async () => {
    vi.mocked(realFs.rename).mockClear();
    vi.mocked(realFs.unlink).mockClear();
    vi.mocked(realFs.open).mockClear();
    _renameRetry.force = false;
    await rm(dir, { recursive: true, force: true });
  });

  describe("writeFileAtomic", () => {
    it("writes strings and bytes, replacing an existing file", async () => {
      const p = join(dir, "a.json");
      await writeFileAtomic(p, "first");
      expect(await readFile(p, "utf8")).toBe("first");
      await writeFileAtomic(p, new Uint8Array([1, 2, 3]));
      expect([...(await readFile(p))]).toEqual([1, 2, 3]);
      expect(await readdir(dir)).toEqual(["a.json"]);
    });

    it("a crash before rename leaves the original intact and only a *.tmp-* file, which the sweep of its destination removes (FR-784)", async () => {
      const p = join(dir, "data.json");
      await writeFile(p, "original");
      // Simulated crash: rename never happens and the process gets no chance to clean up.
      vi.mocked(realFs.rename).mockRejectedValueOnce(new Error("simulated crash"));
      vi.mocked(realFs.unlink).mockResolvedValueOnce(undefined);
      await expect(writeFileAtomic(p, "replacement")).rejects.toThrow("simulated crash");

      expect(await readFile(p, "utf8")).toBe("original");
      const entries = (await readdir(dir)).sort();
      expect(entries).toHaveLength(2);
      const tmp = entries.find((e) => e !== "data.json")!;
      expect(tmp).toMatch(/^data\.json\.tmp-[0-9a-f]{16}$/);
      expect(isTempNameOf(tmp, "data.json")).toBe(true);
      expect(await readFile(join(dir, tmp), "utf8")).toBe("replacement");

      await removeTempFilesOf(p);
      expect(await readdir(dir)).toEqual(["data.json"]);
      expect(await readFile(p, "utf8")).toBe("original");
    });

    it("removes its temp file when a write fails in-process", async () => {
      const p = join(dir, "b.txt");
      await writeFile(p, "original");
      vi.mocked(realFs.rename).mockRejectedValueOnce(new Error("EIO"));
      await expect(writeFileAtomic(p, "new")).rejects.toThrow("EIO");
      expect(await readdir(dir)).toEqual(["b.txt"]);
      expect(await readFile(p, "utf8")).toBe("original");
    });

    it("uses a unique temp name per write", async () => {
      const p = join(dir, "c.txt");
      await Promise.all(Array.from({ length: 10 }, (_, i) => writeFileAtomic(p, `v${i}`)));
      expect(await readdir(dir)).toEqual(["c.txt"]);
      expect(await readFile(p, "utf8")).toMatch(/^v\d$/);
    });
  });

  describe("removeTempFilesOf (FR-784)", () => {
    it("removes only regular files named <dest's name>.tmp-<16 hex>: never another name, a look-alike, a folder, or a symbolic link (nor what it points to)", async () => {
      const dest = join(dir, "paper.pdf");
      const own = ["paper.pdf.tmp-0123456789abcdef", "paper.pdf.tmp-fedcba9876543210"];
      const kept = [
        "paper.pdf",
        "other.pdf.tmp-0123456789abcdef",
        "paper.pdf.tmp-0123abcd",
        "paper.pdf.tmp-0123456789abcdef0",
        "paper.pdf.tmp-0123456789ABCDEF",
        "xpaper.pdf.tmp-0123456789abcdef",
        "paper.pdf.tmp-0123456789abcdef.bak",
      ];
      for (const n of [...own, ...kept]) await writeFile(join(dir, n), n);
      await mkdir(join(dir, "paper.pdf.tmp-1111111111111111"));
      const outside = join(dir, "..", `${newId()}.txt`);
      await writeFile(outside, "outside");
      await symlink(outside, join(dir, "paper.pdf.tmp-2222222222222222"));
      try {
        await removeTempFilesOf(dest);
        expect((await readdir(dir)).sort()).toEqual([...kept, "paper.pdf.tmp-1111111111111111", "paper.pdf.tmp-2222222222222222"].sort());
        expect((await lstat(join(dir, "paper.pdf.tmp-2222222222222222"))).isSymbolicLink()).toBe(true);
        expect(await readFile(outside, "utf8")).toBe("outside");
      } finally {
        await rm(outside, { force: true });
      }
    });

    it("a folder that is not there: nothing to do, no error", async () => {
      await expect(removeTempFilesOf(join(dir, "nope", "x.json"))).resolves.toBeUndefined();
    });

    it("a leftover that cannot be removed fails the sweep (after trying the others)", async () => {
      const dest = join(dir, "a.json");
      await writeFile(join(dir, "a.json.tmp-0000000000000000"), "");
      await writeFile(join(dir, "a.json.tmp-1111111111111111"), "");
      const refuse = (abs: string) => {
        if (abs.endsWith("0000000000000000")) throw new Error("simulated read failure");
      };
      await expect(removeTempFilesOf(dest, { beforeLook: refuse })).rejects.toThrow("simulated read failure");
      expect(await readdir(dir)).toEqual(["a.json.tmp-0000000000000000"]);
    });
  });

  describe("copyFileAtomic: the process killed in the middle of a copy (the crash seam, FR-784)", () => {
    afterEach(() => {
      sourceTest.before = undefined;
    });

    it("a SimulatedCrash at the held copy leaves the temporary file, as a kill does; any other failure there still removes it", async () => {
      const src = join(dir, "src.bin");
      await writeFile(src, "bytes");
      sourceTest.before = async (step) => {
        if (step === "copy") throw new SimulatedCrash("killed");
      };
      await expect(copyFileAtomic(src, join(dir, "dest.bin"))).rejects.toBeInstanceOf(SimulatedCrash);
      const left = (await readdir(dir)).filter((n) => n !== "src.bin");
      expect(left).toHaveLength(1);
      expect(isTempNameOf(left[0]!, "dest.bin")).toBe(true);
      await rm(join(dir, left[0]!));
      sourceTest.before = async (step) => {
        if (step === "copy") throw new Error("the drive went away");
      };
      await expect(copyFileAtomic(src, join(dir, "dest.bin"))).rejects.toThrow("the drive went away");
      expect(await readdir(dir)).toEqual(["src.bin"]);
    });
  });

  describe("copyFileAtomic", () => {
    it("copies and returns the sha256 and size of the content", async () => {
      const src = join(dir, "src.bin");
      const dest = join(dir, "dest.bin");
      const data = randomBytes(2.5 * 1024 * 1024);
      await writeFile(src, data);
      const r = await copyFileAtomic(src, dest);
      // R534 a: a plain copy stores the content as it is, so the hash as stored is the content's.
      expect(r).toEqual({ sha256: sha256(data), bytes: data.length, storedSha256: sha256(data) });
      expect((await readFile(dest)).equals(data)).toBe(true);
      expect((await readdir(dir)).sort()).toEqual(["dest.bin", "src.bin"]);
    });

    it.skipIf(process.platform === "win32")("noFollow refuses a source that is a symbolic link (R70) and leaves no temp file", async () => {
      const target = join(dir, "target.bin");
      await writeFile(target, "secret");
      const link = join(dir, "link.bin");
      await realFs.symlink(target, link);
      await expect(copyFileAtomic(link, join(dir, "dest.bin"), { noFollow: true })).rejects.toMatchObject({ code: "ELOOP" });
      expect((await readdir(dir)).sort()).toEqual(["link.bin", "target.bin"]);
      expect(await copyFileAtomic(target, join(dir, "ok.bin"), { noFollow: true })).toEqual({ sha256: sha256(Buffer.from("secret")), bytes: 6, storedSha256: sha256(Buffer.from("secret")) });
    });

    it("with a transform, hashes the source plaintext and writes the transformed bytes", async () => {
      const src = join(dir, "plain.txt");
      const dest = join(dir, "plain.txt.enc");
      const data = randomBytes(1024 * 1024 + 17);
      await writeFile(src, data);
      const key = generateDataKey();
      const keyId = newId();
      const r = await copyFileAtomic(src, dest, {
        transform: (r) => r.pipe(encryptStream(key, keyId)),
      });
      const written = await readFile(dest);
      // R534 a: the hash as stored is of the TRANSFORMED bytes as written to disk, not of the source's.
      expect(r).toEqual({ sha256: sha256(data), bytes: data.length, storedSha256: sha256(written) });
      expect(written.equals(data)).toBe(false);
      expect(sha256(written)).not.toBe(r.sha256);
      expect(r.storedSha256).not.toBe(r.sha256);

      const back: Buffer[] = [];
      const d = decryptStream(() => key);
      d.on("data", (c: Buffer) => back.push(c));
      await new Promise<void>((resolve, reject) => {
        d.on("end", resolve).on("error", reject);
        d.end(written);
      });
      expect(Buffer.concat(back).equals(data)).toBe(true);
    });

    it("hashes an empty file", async () => {
      const src = join(dir, "empty");
      await writeFile(src, "");
      const r = await copyFileAtomic(src, join(dir, "empty2"));
      // R534 a: the hash as stored of an empty file is the hash of nothing.
      expect(r).toEqual({ sha256: sha256(Buffer.alloc(0)), bytes: 0, storedSha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" });
    });

    it("leaves dest untouched and no temp file when the source is missing", async () => {
      const dest = join(dir, "dest");
      await writeFile(dest, "keep");
      await expect(copyFileAtomic(join(dir, "missing"), dest)).rejects.toThrow();
      expect(await readFile(dest, "utf8")).toBe("keep");
      expect(await readdir(dir)).toEqual(["dest"]);
    });

    it("leaves dest untouched and no temp file when the transform fails", async () => {
      const src = join(dir, "src");
      const dest = join(dir, "dest");
      await writeFile(src, "data");
      await writeFile(dest, "keep");
      const { Transform } = await import("node:stream");
      const failing = () =>
        new Transform({
          transform(_c, _e, cb) {
            cb(new Error("transform boom"));
          },
        });
      await expect(copyFileAtomic(src, dest, { transform: (r) => r.pipe(failing()) })).rejects.toThrow(
        "transform boom",
      );
      expect(await readFile(dest, "utf8")).toBe("keep");
      expect((await readdir(dir)).sort()).toEqual(["dest", "src"]);
    });
  });
  describe("hardening", () => {
    const posix = process.platform !== "win32";
    const errno = (code: string) => Object.assign(new Error(code), { code });

    it.runIf(posix)("writeFileAtomic applies mode to the file (0600)", async () => {
      const p = join(dir, "key.json");
      await writeFileAtomic(p, "secret", { mode: 0o600 });
      expect((await stat(p)).mode & 0o777).toBe(0o600);
      // Replacing keeps the requested mode.
      await writeFileAtomic(p, "secret2", { mode: 0o600 });
      expect((await stat(p)).mode & 0o777).toBe(0o600);
    });

    it.runIf(posix)("copyFileAtomic applies mode to the file (0600)", async () => {
      const src = join(dir, "src");
      await writeFile(src, "data");
      const dest = join(dir, "dest");
      await copyFileAtomic(src, dest, { mode: 0o600 });
      expect((await stat(dest)).mode & 0o777).toBe(0o600);
    });

    it("does not unlink the temp path when the exclusive open itself failed", async () => {
      vi.mocked(realFs.open).mockRejectedValueOnce(errno("EEXIST"));
      await expect(writeFileAtomic(join(dir, "x"), "data")).rejects.toThrow("EEXIST");
      expect(realFs.unlink).not.toHaveBeenCalled();
    });

    it("retries a rename on EPERM/EACCES/EBUSY with bounded backoff on Windows", async () => {
      _renameRetry.force = true;
      const sleeps: number[] = [];
      const realSleep = _renameRetry.sleep;
      _renameRetry.sleep = async (ms) => {
        sleeps.push(ms);
      };
      try {
        vi.mocked(realFs.rename).mockRejectedValueOnce(errno("EPERM")).mockRejectedValueOnce(errno("EBUSY"));
        const p = join(dir, "w.txt");
        await writeFileAtomic(p, "ok");
        expect(await readFile(p, "utf8")).toBe("ok");
        expect(sleeps).toEqual([20, 40]);

        sleeps.length = 0;
        vi.mocked(realFs.rename).mockClear();
        vi.mocked(realFs.rename).mockRejectedValue(errno("EACCES"));
        await expect(writeFileAtomic(join(dir, "never.txt"), "x")).rejects.toThrow("EACCES");
        expect(sleeps).toEqual([20, 40, 80, 160, 320]);
        expect(realFs.rename).toHaveBeenCalledTimes(6);
        expect(await readdir(dir)).toEqual(["w.txt"]);
      } finally {
        vi.mocked(realFs.rename).mockReset();
        vi.mocked(realFs.rename).mockImplementation((await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).rename);
        _renameRetry.sleep = realSleep;
      }
    });

    it("does not retry renames off Windows, nor on other error codes", async () => {
      vi.mocked(realFs.rename).mockRejectedValueOnce(errno("EPERM"));
      await expect(writeFileAtomic(join(dir, "a"), "x")).rejects.toThrow("EPERM");
      expect(realFs.rename).toHaveBeenCalledTimes(1);
      _renameRetry.force = true;
      vi.mocked(realFs.rename).mockClear();
      vi.mocked(realFs.rename).mockRejectedValueOnce(errno("ENOSPC"));
      await expect(writeFileAtomic(join(dir, "b"), "x")).rejects.toThrow("ENOSPC");
      expect(realFs.rename).toHaveBeenCalledTimes(1);
    });
  });
});

/**
 * FR-1291 (1): a writer may hand the save a synchronous check that runs once the temporary file is written, synced
 * and closed, directly before the rename. A throw leaves the destination as it was and removes the temporary file.
 * Both paths: the synchronous one, and the one Windows takes (`_renameRetry.force`), where it runs before each attempt.
 */
describe("writeSmallFileAtomic: a check directly before the file goes to its place (FR-1291 (1))", () => {
  let dir: string;
  const posix = process.platform !== "win32";
  const errno = (code: string) => Object.assign(new Error(code), { code });
  /** What lies in the folder at the moment of the check: the temporary files of `name` and the destination. */
  const look = (name: string) => {
    const temps = readdirSync(dir).filter((n) => isTempNameOf(n, name));
    return {
      temps: temps.map((t) => readFileSync(join(dir, t), "utf8")),
      modes: temps.map((t) => (posix ? statSync(join(dir, t)).mode & 0o777 : 0o600)),
      dest: readdirSync(dir).includes(name) ? readFileSync(join(dir, name), "utf8") : undefined,
    };
  };
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ao-atomic-place-"));
  });
  afterEach(async () => {
    vi.mocked(realFs.rename).mockClear();
    vi.mocked(realFs.unlink).mockClear();
    vi.mocked(realFs.open).mockClear();
    _renameRetry.force = false;
    made.steps = undefined;
    await rm(dir, { recursive: true, force: true });
  });

  // The comparison a writer makes in the check is only as late as the check: with the sync still to come, the time
  // of the sync would lie open between the check and the rename again.
  it.skipIf(!posix)("the synchronous path: the check comes after the temporary file's sync and close, and the rename directly after it", async () => {
    const p = join(dir, "s.json");
    await writeFile(p, "old");
    const steps: string[] = [];
    made.steps = steps;
    await writeSmallFileAtomic(p, "new", { [beforePlaceSync]: () => void steps.push("check") });
    made.steps = undefined;
    // After the rename: the folder's own sync and close.
    expect(steps).toEqual(["sync", "close", "check", "rename", "sync", "close"]);
    expect(await readFile(p, "utf8")).toBe("new");
  });

  // FR-1320 (7): where the synchronous rename is not to be had (Windows, or the retry forced), the synchronous save
  // says so before it makes its temporary file: nothing is written, so nothing is left beside the destination.
  it("a direct synchronous save that may not rename gives up before it makes a temporary file", async () => {
    const p = join(dir, "s.json");
    await writeFile(p, "old");
    _renameRetry.force = true;
    const steps: string[] = [];
    made.steps = steps;
    let checked = 0;
    let thrown: unknown;
    try {
      writeFileAtomicSync(p, "new", { [beforePlaceSync]: () => void checked++ });
    } catch (err) {
      thrown = err;
    }
    made.steps = undefined;
    expect(thrown).toBeInstanceOf(Error);
    // Not a file-system error: the save's own refusal carries no code.
    expect((thrown as NodeJS.ErrnoException).code).toBeUndefined();
    // And it says nothing: the refusal has no message.
    expect((thrown as Error).message).toBe("");
    expect(readdirSync(dir)).toEqual(["s.json"]);
    expect(look("s.json")).toEqual({ temps: [], modes: [], dest: "old" });
    expect(checked).toBe(0);
    // No sync, no close, no rename: no file was opened.
    expect(steps).toEqual([]);
  });

  // The open alone gives no more than the process's mask allows: the mode asked for is set on the open file itself,
  // so that the temporary file has it at the check already and the destination after the rename (FR-1320 (7)).
  it.skipIf(!posix)("the synchronous path: a mode wider than the process's mask allows is the file's mode all the same", async () => {
    const p = join(dir, "s.json");
    await writeFile(p, "old");
    const seen: Array<ReturnType<typeof look>> = [];
    const mask = process.umask(0o077);
    try {
      await writeSmallFileAtomic(p, "new", { mode: 0o644, [beforePlaceSync]: () => void seen.push(look("s.json")) });
    } finally {
      process.umask(mask);
    }
    expect(seen).toEqual([{ temps: ["new"], modes: [0o644], dest: "old" }]);
    expect((await stat(p)).mode & 0o777).toBe(0o644);
    expect(await readdir(dir)).toEqual(["s.json"]);
  });

  it("the path Windows takes: the check comes after the temporary file's sync and close, and the rename directly after it", async () => {
    _renameRetry.force = true;
    const p = join(dir, "s.json");
    await writeFile(p, "old");
    const steps: string[] = [];
    const open = vi.mocked(realFs.open);
    const plain = open.getMockImplementation()!;
    open.mockImplementationOnce(async (...a) => {
      const fh = await plain(...a);
      const sync = fh.sync.bind(fh);
      const close = fh.close.bind(fh);
      fh.sync = async () => {
        await sync();
        steps.push("sync");
      };
      fh.close = async () => {
        await close();
        steps.push("close");
      };
      return fh;
    });
    const rename = vi.mocked(realFs.rename);
    const plainRename = rename.getMockImplementation()!;
    rename.mockImplementationOnce(async (...a) => {
      steps.push("rename");
      return plainRename(...a);
    });
    await writeSmallFileAtomic(p, "new", { [beforePlaceSync]: () => void steps.push("check") });
    expect(steps).toEqual(["sync", "close", "check", "rename"]);
    expect(await readFile(p, "utf8")).toBe("new");
  });

  for (const forced of [false, true]) {
    const path = forced ? "the path Windows takes" : "the synchronous path";

    it(`${path}: called once, when the temporary file lies whole beside the old destination`, async () => {
      _renameRetry.force = forced;
      const p = join(dir, "s.json");
      await writeFile(p, "old");
      const seen: Array<ReturnType<typeof look>> = [];
      await writeSmallFileAtomic(p, "the new content", { mode: 0o600, [beforePlaceSync]: () => void seen.push(look("s.json")) });
      expect(seen).toEqual([{ temps: ["the new content"], modes: [0o600], dest: "old" }]);
      expect(await readFile(p, "utf8")).toBe("the new content");
      if (posix) expect((await stat(p)).mode & 0o777).toBe(0o600);
      expect(await readdir(dir)).toEqual(["s.json"]);
    });

    it(`${path}: no destination yet: there is none at the check either, and the file is there afterwards`, async () => {
      _renameRetry.force = forced;
      const p = join(dir, "s.json");
      const seen: Array<ReturnType<typeof look>> = [];
      await writeSmallFileAtomic(p, Buffer.from("bytes"), { [beforePlaceSync]: () => void seen.push(look("s.json")) });
      expect(seen.map((s) => [s.temps, s.dest])).toEqual([[["bytes"], undefined]]);
      expect(await readFile(p, "utf8")).toBe("bytes");
      expect(await readdir(dir)).toEqual(["s.json"]);
    });

    it(`${path}: the check throws: that error comes out, the destination keeps its bytes, no temporary file stays`, async () => {
      _renameRetry.force = forced;
      const p = join(dir, "s.json");
      await writeFile(p, "old");
      const refusal = new Error("refused");
      let calls = 0;
      const refuse = () => {
        calls++;
        throw refusal;
      };
      await expect(writeSmallFileAtomic(p, "new", { mode: 0o600, [beforePlaceSync]: refuse })).rejects.toBe(refusal);
      expect(calls).toBe(1);
      expect(await readFile(p, "utf8")).toBe("old");
      expect(await readdir(dir)).toEqual(["s.json"]);
      // Where there was no file, there is none.
      await expect(writeSmallFileAtomic(join(dir, "none.json"), "new", { [beforePlaceSync]: refuse })).rejects.toBe(refusal);
      expect(calls).toBe(2);
      expect(await readdir(dir)).toEqual(["s.json"]);
      if (forced) expect(realFs.rename).not.toHaveBeenCalled();
    });
  }

  it("the path Windows takes: the check runs before each attempt of a rename that is tried again, after the writer's own check", async () => {
    _renameRetry.force = true;
    const sleeps: number[] = [];
    const realSleep = _renameRetry.sleep;
    _renameRetry.sleep = async (ms) => {
      sleeps.push(ms);
    };
    try {
      vi.mocked(realFs.rename).mockRejectedValueOnce(errno("EPERM"));
      const p = join(dir, "w.json");
      await writeFile(p, "old");
      const order: string[] = [];
      await writeSmallFileAtomic(p, "new", {
        [checkWrite]: () => void order.push("check"),
        [beforePlaceSync]: () => void order.push(`place:${look("w.json").temps.join()}:${look("w.json").dest}`),
      });
      // The writer's check: before the open, before the write, and before each attempt; the new one only before each attempt.
      expect(order).toEqual(["check", "check", "check", "place:new:old", "check", "place:new:old"]);
      expect(sleeps).toEqual([20]);
      expect(realFs.rename).toHaveBeenCalledTimes(2);
      expect(await readFile(p, "utf8")).toBe("new");
      expect(await readdir(dir)).toEqual(["w.json"]);
    } finally {
      _renameRetry.sleep = realSleep;
    }
  });

  it("the path Windows takes: a check that throws before a second attempt ends the save: not tried again, nothing left", async () => {
    _renameRetry.force = true;
    const sleeps: number[] = [];
    const realSleep = _renameRetry.sleep;
    _renameRetry.sleep = async (ms) => {
      sleeps.push(ms);
    };
    try {
      vi.mocked(realFs.rename).mockRejectedValueOnce(errno("EBUSY"));
      const p = join(dir, "w.json");
      await writeFile(p, "old");
      const refusal = new Error("refused");
      let calls = 0;
      const second = () => {
        if (++calls === 2) throw refusal;
      };
      await expect(writeSmallFileAtomic(p, "new", { [beforePlaceSync]: second })).rejects.toBe(refusal);
      expect(calls).toBe(2);
      expect(sleeps).toEqual([20]);
      expect(realFs.rename).toHaveBeenCalledTimes(1);
      expect(await readFile(p, "utf8")).toBe("old");
      expect(await readdir(dir)).toEqual(["w.json"]);
    } finally {
      _renameRetry.sleep = realSleep;
    }
  });
});

/**
 * R454: copyFileAtomic makes its streams only after the temp file's mode is set, and attaches every listener with no
 * `await` between making a stream and consuming it. Each test holds the temp file's chmod until the stream it names
 * has closed (failed): the source's failure then always comes "during" the chmod — no reliance on the machine's speed.
 */
describe("copyFileAtomic: a source that fails at once (R454)", () => {
  let dir: string;
  let held: (() => Readable | undefined) | undefined;
  let chmodFails: Error | undefined;
  const handles: realFs.FileHandle[] = [];
  const seen: unknown[] = [];
  const onUncaught = (e: unknown) => seen.push(e);
  const closed = (s: Readable) => new Promise<void>((r) => (s.closed ? r() : s.on("close", () => r()))); // never an 'error' listener

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ao-atomic-r454-"));
    held = undefined;
    chmodFails = undefined;
    handles.length = 0;
    seen.length = 0;
    made.raw = undefined;
    process.on("uncaughtException", onUncaught);
    process.on("unhandledRejection", onUncaught);
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(realFs.open).mockImplementation((async (...a: Parameters<typeof actual.open>) => {
      const h = await actual.open(...a);
      handles.push(h);
      return h;
    }) as typeof actual.open);
    const probe = await actual.open(join(dir, ".probe"), "w");
    const proto = Object.getPrototypeOf(probe) as { chmod: (mode: number) => Promise<void> };
    await probe.close();
    await rm(join(dir, ".probe"));
    const real = proto.chmod;
    vi.spyOn(proto, "chmod").mockImplementation(async function (this: unknown, mode: number) {
      const s = held?.();
      if (s && !s.closed) await closed(s);
      if (chmodFails) throw chmodFails;
      return real.call(this, mode);
    });
  });
  afterEach(async () => {
    process.off("uncaughtException", onUncaught);
    process.off("unhandledRejection", onUncaught);
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(realFs.open).mockImplementation(actual.open);
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  /** After a refused copy: no temp file, no destination, every handle closed, nothing uncaught. */
  async function nothingLeft(keep: string[]) {
    await new Promise((r) => setImmediate(r));
    expect((await readdir(dir)).sort()).toEqual(keep.sort());
    expect(handles.length).toBeGreaterThan(0);
    for (const h of handles) expect(h.fd, "a file handle left open").toBe(-1);
    expect(seen, "an uncaught exception or unhandled rejection").toEqual([]);
  }

  it("a decode that fails on its first bytes: rejects with its error", async () => {
    const src = join(dir, "plain.bin");
    await writeFile(src, "not the encrypted format, at all");
    let dec: Readable | undefined;
    held = () => dec;
    const p = copyFileAtomic(src, join(dir, "dest"), {
      mode: 0o600,
      noFollow: true,
      decode: (r) => (dec = r.pipe(decryptStream(() => undefined))),
    });
    const r = await Promise.race([p.then(() => "copied", (e: unknown) => e), new Promise((res) => setTimeout(() => res("hung"), 5000))]);
    expect(r).toMatchObject({ name: "EncryptionFormatError" });
    await nothingLeft(["plain.bin"]);
  });

  it("a missing source with a mode: rejects with ENOENT", async () => {
    held = () => made.raw;
    const p = copyFileAtomic(join(dir, "missing"), join(dir, "dest"), { mode: 0o600 });
    const r = await Promise.race([p.then(() => "copied", (e: unknown) => e), new Promise((res) => setTimeout(() => res("hung"), 5000))]);
    expect(r).toMatchObject({ code: "ENOENT" });
    await nothingLeft([]);
  });

  it("a missing source with a decode that throws when called: rejects with decode's error, nothing uncaught (R455 M1)", async () => {
    const p = copyFileAtomic(join(dir, "missing"), join(dir, "dest"), {
      mode: 0o600,
      decode: () => {
        throw new Error("decode boom");
      },
    });
    const r = await Promise.race([p.then(() => "copied", (e: unknown) => e), new Promise((res) => setTimeout(() => res("hung"), 5000))]);
    expect(r).toMatchObject({ message: "decode boom" });
    for (let i = 0; i < 5; i++) await new Promise((res) => setImmediate(res)); // the source's own failure comes later
    await new Promise((res) => setTimeout(res, 50));
    expect(await readdir(dir)).toEqual([]);
    expect(seen, "an uncaught exception or unhandled rejection").toEqual([]);
  });

  it("a missing source with a decode: the raw stream's own failure ends the copy, with ENOENT (R455 M2)", async () => {
    const { PassThrough } = await import("node:stream");
    const p = copyFileAtomic(join(dir, "missing"), join(dir, "dest"), { mode: 0o600, decode: (r) => r.pipe(new PassThrough()) });
    const r = await Promise.race([p.then(() => "copied", (e: unknown) => e), new Promise((res) => setTimeout(() => res("hung"), 5000))]);
    expect(r).toMatchObject({ code: "ENOENT" });
    await nothingLeft([]);
  });

  it("a transform that fails at once: rejects with its error", async () => {
    const src = join(dir, "src");
    await writeFile(src, "data");
    let t: Readable | undefined;
    held = () => t;
    const { Transform } = await import("node:stream");
    const p = copyFileAtomic(src, join(dir, "dest"), {
      mode: 0o600,
      noFollow: true,
      transform: (r) =>
        (t = r.pipe(
          new Transform({
            construct(cb) {
              cb(new Error("transform boom"));
            },
            transform(c, _e, cb) {
              cb(null, c);
            },
          }),
        )),
    });
    const r = await Promise.race([p.then(() => "copied", (e: unknown) => e), new Promise((res) => setTimeout(() => res("hung"), 5000))]);
    expect(r).toMatchObject({ message: "transform boom" });
    await nothingLeft(["src"]);
  });

  it("a chmod that itself fails: rejects with its error, both handles closed", async () => {
    const src = join(dir, "plain.bin");
    await writeFile(src, randomBytes(4096));
    chmodFails = Object.assign(new Error("EPERM"), { code: "EPERM" });
    const p = copyFileAtomic(src, join(dir, "dest"), { mode: 0o600, noFollow: true, decode: (r) => r.pipe(decryptStream(() => undefined)) });
    const r = await Promise.race([p.then(() => "copied", (e: unknown) => e), new Promise((res) => setTimeout(() => res("hung"), 5000))]);
    expect(r).toMatchObject({ code: "EPERM" });
    expect(handles.length).toBe(2);
    await nothingLeft(["plain.bin"]);
  });
});
