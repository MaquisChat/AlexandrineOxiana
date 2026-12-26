/**
 * Decision 38 (b): the private folder for working copies (working-copies.ts) on its own: how it is made and looked at
 * again, which leftovers a clearing takes and which it leaves, and the last step of the process. The jobs that use it are
 * in fr825-private-copies.test.ts, a real second process in fr825-private-copies-killed.test.ts.
 *
 * Every test has a temporary place of its own (TMPDIR).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { chmod, chown, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeKit } from "./export/test-kit.js";
import type { LocationEnv, MountInfo } from "./location.js";
import { activeTemp, heldTemp } from "./tmp-registry.js";
import * as copies from "./working-copies.js";

const fsHooks = vi.hoisted(() => ({
  /** A removal (`fs/promises` rm) of a path it matches is refused (EPERM). */
  refuse: undefined as undefined | ((path: string) => boolean),
  /** Waited for once a private folder has been made, before the caller is told its path. */
  folderMade: undefined as undefined | (() => Promise<void>),
}));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const rm = (async (path: unknown, ...rest: unknown[]) => {
    if (fsHooks.refuse?.(String(path))) throw Object.assign(new Error(`EPERM: operation not permitted, unlink '${String(path)}'`), { code: "EPERM", path: String(path) });
    return (real.rm as (...a: unknown[]) => Promise<void>)(path, ...rest);
  }) as typeof real.rm;
  const mkdtemp = (async (prefix: string, ...rest: unknown[]) => {
    const path = await (real.mkdtemp as (...a: unknown[]) => Promise<string>)(prefix, ...rest);
    if (prefix.includes("ao-copies-")) await fsHooks.folderMade?.();
    return path;
  }) as typeof real.mkdtemp;
  return { ...real, default: { ...real, rm, mkdtemp }, rm, mkdtemp };
});

const MARK = "FR825C-readable-words-Ws5Kd1";
const saved = process.env.TMPDIR;
/** This test's own folder, by its real path, and the temporary place in it. */
let own: string;
let temp: string;
const children: ChildProcess[] = [];

beforeEach(async () => {
  own = realpathSync(await mkdtemp(join(tmpdir(), "ao-working-copies-")));
  temp = join(own, "T");
  await mkdir(temp);
  process.env.TMPDIR = temp;
});
afterEach(async () => {
  fsHooks.refuse = undefined;
  fsHooks.folderMade = undefined;
  copies.onCopiesLeft(undefined);
  copies.workingCopySeams.locationEnv = undefined;
  copies.workingCopySeams.beforeClearing = undefined;
  copies.workingCopySeams.exitBoundMs = undefined;
  for (const n of [...activeTemp]) if (n.includes("cw-test")) activeTemp.delete(n);
  for (const n of [...heldTemp]) if (n.includes("cw-test")) heldTemp.delete(n);
  for (const c of children.splice(0)) c.kill("SIGKILL");
  if (saved === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = saved;
  await rm(own, { recursive: true, force: true });
});

const library = () => join(own, "Lib");
const names = async () => (await readdir(temp)).sort();
const isEmptyFile = async (path: string) => {
  const st = await lstat(path);
  return st.isFile() && st.size === 0;
};

/** A program of ours that does nothing, running; its number. */
async function running(): Promise<number> {
  const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  children.push(c);
  await new Promise<void>((r) => c.once("spawn", () => r()));
  return c.pid!;
}
/** The number of a program that has ended (and that nothing else has now). */
async function ended(): Promise<number> {
  const c = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise<void>((r) => c.once("exit", () => r()));
  return c.pid!;
}

const OTHER_MOMENT = "0123456789ab";
let last = 0;
/** A folder as an app that is gone left it: a job's folder with a readable copy in it. */
async function leftover(pid: number, moment = OTHER_MOMENT, job = `worker-${randomUUID()}`): Promise<string> {
  const path = join(temp, `ao-copies-${pid}-${moment}-Ab${String(++last).padStart(4, "0")}`);
  await mkdir(join(path, job, "in"), { recursive: true, mode: 0o700 });
  await chmod(path, 0o700);
  await writeFile(join(path, job, "in", "interview.m4a"), `a readable copy ${MARK}`);
  return path;
}
async function readable(dir = temp): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await readable(p)));
    else if (e.isFile() && (await readFile(p)).includes(MARK)) out.push(p);
  }
  return out;
}
const never = "00000000-0000-4000-8000-000000000000";

// ---------- the moment ----------

describe("the moment a program was started", () => {
  it("of this process and of a real second one: the same each time it is asked, not the same for the two; none once the program has ended", async () => {
    const mine = await copies.momentOf(process.pid);
    expect(mine).toMatch(/^[0-9a-f]{12}$/);
    expect(await copies.momentOf(process.pid)).toBe(mine);
    const pid = await running();
    const other = await copies.momentOf(pid);
    expect(other).toMatch(/^[0-9a-f]{12}$/);
    expect(other).not.toBe(mine);
    expect(await copies.momentOf(pid)).toBe(other);
    expect(await copies.momentOf(await ended())).toBe(copies.GONE);
  });

  const linux = (stat: string, boot = "b00t\n"): copies.Programs => ({
    platform: "linux",
    running: () => true,
    read: async (path) => (path === "/proc/77/stat" ? stat : path === "/proc/sys/kernel/random/boot_id" ? boot : Promise.reject(new Error("no such file"))),
    ps: () => Promise.reject(new Error("not asked on Linux")),
  });
  const statOf = (state: string, start: string, name = "node") => `77 (${name}) ${state} 1 77 77 0 -1 4194304 100 0 0 0 5 5 0 0 20 0 11 0 ${start} 700000 9000 18446744073709551615`;

  it("Linux: the program's name may hold spaces and brackets; another start, or another start of the computer, reads otherwise; one that has ended counts as gone; an answer that says nothing is unknown", async () => {
    const at = await copies.momentOf(77, linux(statOf("S", "4242")));
    expect(at).toMatch(/^[0-9a-f]{12}$/);
    expect(await copies.momentOf(77, linux(statOf("R", "4242", "a b) S 1 2 (c")))).toBe(at);
    expect(await copies.momentOf(77, linux(statOf("S", "4243")))).not.toBe(at);
    expect(await copies.momentOf(77, linux(statOf("S", "4242"), "an0ther\n"))).not.toBe(at);
    expect(await copies.momentOf(77, linux(statOf("Z", "4242")))).toBe(copies.GONE);
    expect(await copies.momentOf(77, linux("77 (node) S"))).toBe(copies.UNKNOWN);
    expect(await copies.momentOf(77, linux(statOf("S", "4242"), ""))).toBe(copies.UNKNOWN);
  });

  const mac = (ps: () => Promise<string>, running: () => boolean = () => true): copies.Programs => ({ platform: "darwin", running, read: () => Promise.reject(new Error("no /proc")), ps });

  it("Mac: from ps; no answer is unknown while the program runs, and gone when it does not; other systems say nothing", async () => {
    const at = await copies.momentOf(77, mac(async () => "Ss   Fri Dec 25 05:03:12 2026    \n"));
    expect(at).toMatch(/^[0-9a-f]{12}$/);
    expect(await copies.momentOf(77, mac(async () => "R+   Fri Dec 25 05:03:12 2026\n"))).toBe(at);
    expect(await copies.momentOf(77, mac(async () => "Ss   Fri Dec 25 05:03:13 2026\n"))).not.toBe(at);
    expect(await copies.momentOf(77, mac(async () => "Z    Fri Dec 25 05:03:12 2026\n"))).toBe(copies.GONE);
    expect(await copies.momentOf(77, mac(async () => ""))).toBe(copies.UNKNOWN);
    expect(await copies.momentOf(77, mac(() => Promise.reject(new Error("no ps"))))).toBe(copies.UNKNOWN);
    let asked = 0;
    expect(await copies.momentOf(77, mac(() => Promise.reject(new Error("ended")), () => ++asked === 1))).toBe(copies.GONE);
    expect(await copies.momentOf(77, { ...mac(async () => "Ss Fri Dec 25 05:03:12 2026"), platform: "win32" })).toBe(copies.UNKNOWN);
    expect(await copies.momentOf(77, { ...mac(async () => ""), platform: "win32", running: () => false })).toBe(copies.GONE);
  });
});

// ---------- where ----------

describe("where the working copies of an encrypted project lie", () => {
  const mount = (over: Partial<MountInfo> = {}): MountInfo => ({ path: "/", removable: false, network: false, ...over });
  const env = (mounts: MountInfo[]): LocationEnv => ({ homeDir: "/home/person", platform: "linux", mounts, mountsKnown: true });
  const where = async (root: string, allowed: string[] | undefined, e: LocationEnv) => {
    copies.workingCopySeams.locationEnv = e;
    return copies.copiesArePrivate(root, allowed);
  };
  const drive = env([mount(), mount({ path: "/Volumes/Drive", removable: true })]);

  it("in the private folder whenever the rules allow this computer, or cannot be read, wherever the library is", async () => {
    for (const root of ["/Volumes/Drive/Lib", "/home/person/Lib", "/home/person/Dropbox/Lib"]) {
      expect(await where(root, ["device", "removable"], drive)).toBe(true);
      expect(await where(root, undefined, drive)).toBe(true);
    }
  });

  it("the rules leave out this computer: in the library's folder on a drive, and where the app cannot tell; in the private folder for a synced folder, a network place, or a library on this computer's own disk", async () => {
    const rules = ["removable", "network", "cloud_folder"];
    expect(await where("/Volumes/Drive/Lib", rules, drive)).toBe(false);
    expect(await where("/home/person/Lib", rules, env([]))).toBe(false);
    expect(await where("/far/Lib", rules, env([mount(), mount({ path: "/far", uncertain: true })]))).toBe(false);
    expect(await where("/home/person/Dropbox/Lib", rules, drive)).toBe(true);
    expect(await where("/far/Lib", rules, env([mount(), mount({ path: "/far", network: true })]))).toBe(true);
    expect(await where("/home/person/Lib", rules, drive)).toBe(true);
  });

  it("a library reached through a link: a synced folder behind it counts", async () => {
    await mkdir(join(own, "Dropbox", "Lib"), { recursive: true });
    await symlink(join(own, "Dropbox", "Lib"), join(own, "Linked"));
    const e = { ...env([]), homeDir: own };
    expect(await where(join(own, "Linked"), ["removable"], e)).toBe(true);
    expect(await where(join(own, "Dropbox"), ["removable"], e)).toBe(true);
    expect(await where(own, ["removable"], e)).toBe(false);
  });
});

// ---------- the folder ----------

describe("the private folder", () => {
  it("is made in the real path of the person's temporary place, for this person only, named by this process and the moment it was started; the next job gets the same one, and two at once share one", async () => {
    await symlink(temp, join(own, "spelled"));
    process.env.TMPDIR = join(own, "spelled");
    const [a, b] = await Promise.all([copies.privateFolder(library()), copies.privateFolder(library())]);
    expect(b).toBe(a);
    expect(a.startsWith(join(temp, `ao-copies-${process.pid}-${await copies.momentOf(process.pid)}-`))).toBe(true);
    const st = await lstat(a);
    expect(st.isDirectory()).toBe(true);
    expect(st.mode & 0o777).toBe(0o700);
    expect(await copies.privateFolder(library())).toBe(a);
    expect(await names()).toEqual([basename(a)]);
  });

  it("is made anew when the system cleared the temporary place; a link, another folder or a folder others may open in its place is never used", async () => {
    const a = await copies.privateFolder(library());
    await rm(a, { recursive: true });
    const b = await copies.privateFolder(library());
    expect(b).not.toBe(a);
    expect((await lstat(b)).isDirectory()).toBe(true);

    const elsewhere = join(own, "elsewhere");
    await mkdir(elsewhere, { mode: 0o700 });
    await rm(b, { recursive: true });
    await symlink(elsewhere, b);
    const c = await copies.privateFolder(library());
    expect(c).not.toBe(b);
    expect(await readdir(elsewhere)).toEqual([]);

    await rename(c, `${c}-moved`);
    await mkdir(c, { mode: 0o700 });
    const d = await copies.privateFolder(library());
    expect(d).not.toBe(c);

    await chmod(d, 0o755);
    const e = await copies.privateFolder(library());
    expect(e).not.toBe(d);
    expect((await lstat(e)).mode & 0o777).toBe(0o700);
  });

  it("is refused when the temporary place lies in the library, or is not there; the error names no place", async () => {
    await mkdir(library());
    await mkdir(join(library(), ".tmp"));
    for (const place of [join(library(), ".tmp"), library()]) {
      process.env.TMPDIR = place;
      const err = await copies.privateFolder(library()).catch((e: unknown) => e as Error);
      expect(err).toBeInstanceOf(copies.NoPrivateFolderError);
      expect(String((err as Error).message)).toBe("the job failed");
    }
    expect(await readdir(join(library(), ".tmp"))).toEqual([]);
    process.env.TMPDIR = join(own, "not-there");
    const gone = (await copies.privateFolder(library()).catch((e: unknown) => e)) as NodeJS.ErrnoException;
    expect(gone.code).toBe("ENOENT");
    expect(`${gone.message} ${gone.stack} ${JSON.stringify(gone)}`).not.toContain(join(own, "not-there"));
    // The library may lie in the temporary place: the folder is beside it.
    process.env.TMPDIR = own;
    expect((await copies.privateFolder(library())).startsWith(join(own, "ao-copies-"))).toBe(true);
  });

  it("a text loses every path in a private folder, up to the end of the quoted name or of the line; another text stays as it is", async () => {
    const at = "/tmp/ao-copies-12-0123456789ab-Ab0001";
    expect(copies.withoutPrivatePlaces(`EACCES: permission denied, open '${at}/worker-1/in/My talk.m4a'`)).toBe("EACCES: permission denied, open '<path>'");
    expect(copies.withoutPrivatePlaces(`rename '${at}/a b' -> '${at}/c'`)).toBe("rename '<path>' -> '<path>'");
    expect(copies.withoutPrivatePlaces(`cannot read ${at}/in/a.mp4: Invalid data\nnext line`)).toBe("cannot read <path>\nnext line");
    for (const same of ["the ao-copies of the interview", "ENOENT: no such file, open '/lib/.tmp/worker-1/x'", ""]) expect(copies.withoutPrivatePlaces(same)).toBe(same);
    // A temporary place with a space in its name: all of the path goes, when it is this app's own.
    process.env.TMPDIR = join(own, "a place of mine");
    await mkdir(process.env.TMPDIR);
    const mine = await copies.privateFolder(library());
    expect(copies.withoutPrivatePlaces(`cannot read ${mine}/worker-1/in/a.mp4`)).toBe("cannot read <path>");
    expect(copies.privateFolders()).toContain(mine);
    // A long text without a space is read in one go.
    const long = `${"x".repeat(2_000_000)}ao-copies-12-0-Ab0001`;
    const from = Date.now();
    expect(copies.withoutPrivatePlaces(long)).toBe("<path>");
    expect(Date.now() - from).toBeLessThan(5_000);
  });

  it("an error keeps its kind and its code, and names no private folder, nor does what caused it", () => {
    const at = "/tmp/ao-copies-12-0123456789ab-Ab0001/worker-1/in/a.m4a";
    class Odd extends Error {}
    const cause = Object.assign(new Error(`ENOSPC: no space left on device, open '${at}'`), { code: "ENOSPC", path: at, dest: at });
    const err = Object.assign(new Odd(`could not copy ${at}`, { cause }), { detail: `tool: ${at}: failed` });
    copies.leaveOutPlaces(err);
    expect(err).toBeInstanceOf(Odd);
    expect(err.message).toBe("could not copy <path>");
    expect(cause.code).toBe("ENOSPC");
    expect(cause.message).toBe("ENOSPC: no space left on device, open '<path>'");
    for (const e of [err, cause]) expect(`${e.stack} ${JSON.stringify(e)} ${JSON.stringify(Object.values(e))}`).not.toContain("ao-copies-");
    const other = Object.assign(new Error("ENOENT: no such file, open '/lib/x'"), { code: "ENOENT", path: "/lib/x" });
    copies.leaveOutPlaces(other);
    expect(other).toMatchObject({ message: "ENOENT: no such file, open '/lib/x'", path: "/lib/x" });
    for (const odd of [undefined, null, "text", 3]) expect(() => copies.leaveOutPlaces(odd)).not.toThrow();
  });
});

// ---------- the clearing ----------

describe("the clearing: whose folder it is", () => {
  it("a folder of a program that is gone goes; an empty file keeps its place, so that a helper that is still there cannot make it again", async () => {
    const path = await leftover(await ended());
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 1, left: 0 });
    expect(await readable()).toEqual([]);
    expect(await names()).toEqual([basename(path)]);
    expect(await isEmptyFile(path)).toBe(true);
    await expect(mkdir(join(path, `worker-${never}`, "out"), { recursive: true })).rejects.toThrow();
    // Later clearings of the same app leave the file where it is.
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 0, left: 0 });
    expect(await isEmptyFile(path)).toBe(true);
  });

  it("a folder whose number another program has now, or this process itself, goes when that one was started at another moment", async () => {
    const byOther = await leftover(await running());
    const byThis = await leftover(process.pid);
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 2, left: 0 });
    expect(await readable()).toEqual([]);
    expect(await isEmptyFile(byOther)).toBe(true);
    expect(await isEmptyFile(byThis)).toBe(true);
  });

  it("the folder of a program that still runs stays, whole; so does one of which the system does not say when its program was started, until no program has the number", async () => {
    const pid = await running();
    const other = await leftover(pid, await copies.momentOf(pid));
    const unsaid = await leftover(pid, "0");
    const gone = await leftover(await ended(), "0");
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 1, left: 0 });
    expect((await readable()).map((p) => p.split("/ao-copies-")[1]!.split("/")[0])).toEqual([other, unsaid].map((p) => basename(p).slice("ao-copies-".length)).sort());
    expect(await isEmptyFile(gone)).toBe(true);
  });

  it("a folder with this process's own number that it did not make goes, also when its name does not say when its program was started; the one it made stays", async () => {
    const dir = await copies.privateFolder(library());
    const path = await leftover(process.pid, "0");
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 1, left: 0 });
    expect(await readable()).toEqual([]);
    expect(await isEmptyFile(path)).toBe(true);
    expect((await lstat(dir)).isDirectory()).toBe(true);
  });

  it("the folder this process is just making stays, also on a system that does not say when a program was started", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    let go!: () => void;
    const held = new Promise<void>((r) => (go = r));
    let made!: () => void;
    const there = new Promise<void>((r) => (made = r));
    fsHooks.folderMade = () => (made(), held);
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
      vi.resetModules(); // this process's own moment is asked once
      const fresh = await import("./working-copies.js");
      const making = fresh.privateFolder(library());
      await Promise.race([there, making]);
      const [name] = await names();
      expect(name).toMatch(new RegExp(`^ao-copies-${process.pid}-`));
      const clearing = fresh.clearWorkingCopies();
      await Promise.race([clearing, new Promise((r) => setTimeout(r, 500))]); // time enough to take the folder
      go();
      expect(await clearing).toEqual({ removed: 0, left: 0 });
      expect(await making).toBe(join(temp, name!));
      expect((await lstat(join(temp, name!))).isDirectory()).toBe(true);
    } finally {
      go();
      Object.defineProperty(process, "platform", platform);
    }
  });

  it("nothing else is touched: a link with such a name (and what it leads to), a file with something in it, names that are only like it", async () => {
    const pid = await ended();
    const target = join(own, "my papers");
    await mkdir(target, { mode: 0o700 });
    await writeFile(join(target, "thesis.txt"), MARK);
    const linkTo = join(temp, `ao-copies-${pid}-${OTHER_MOMENT}-LINK01`);
    await symlink(target, linkTo);
    const file = join(temp, `ao-copies-${pid}-${OTHER_MOMENT}-FILE01`);
    await writeFile(file, MARK);
    const like = [`ao-copies-${pid}-${OTHER_MOMENT}`, `ao-copies-${pid}-${OTHER_MOMENT}-toolong1`, `x-ao-copies-${pid}-${OTHER_MOMENT}-Ab0001`, `ao-copies-0${pid}-${OTHER_MOMENT}-Ab0001`, `ao-copies-name-${OTHER_MOMENT}-Ab0001`];
    for (const n of like) {
      await mkdir(join(temp, n), { mode: 0o700 });
      await writeFile(join(temp, n, "x"), MARK);
    }
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 0, left: 0 });
    expect((await lstat(linkTo)).isSymbolicLink()).toBe(true);
    expect(await readFile(join(target, "thesis.txt"), "utf8")).toBe(MARK);
    expect(await readFile(file, "utf8")).toBe(MARK);
    for (const n of like) expect(await readFile(join(temp, n, "x"), "utf8")).toBe(MARK);
  });

  it("a link inside a leftover is removed as a link", async () => {
    const path = await leftover(await ended());
    const target = join(own, "my papers");
    await mkdir(target);
    await writeFile(join(target, "thesis.txt"), MARK);
    await symlink(target, join(path, "linked"));
    await symlink(join(target, "thesis.txt"), join(path, `worker-${never}-${never}`));
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 1, left: 0 });
    expect(await readFile(join(target, "thesis.txt"), "utf8")).toBe(MARK);
    expect(await readable()).toEqual([]);
  });

  it.runIf(process.getuid?.() === 0)("another person's folder with such a name stays", async () => {
    const path = await leftover(await ended());
    await chown(path, 65534, 65534);
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 0, left: 0 });
    expect(await readable()).toHaveLength(1);
  });

  it("the empty file goes at a later start of the app, once it has stood for a minute; not while its program runs", async () => {
    const path = await leftover(await ended());
    await copies.clearWorkingCopies();
    vi.resetModules(); // the next start of the app: it knows nothing of this one
    const next = await import("./working-copies.js");
    expect(await next.clearWorkingCopies()).toEqual({ removed: 0, left: 0 });
    expect(await isEmptyFile(path)).toBe(true);
    const old = new Date(Date.now() - copies.KEEP_PLACE_MS - 1_000);
    await utimes(path, old, old);
    const pid = await running();
    const held = join(temp, `ao-copies-${pid}-${await copies.momentOf(pid)}-Ab9999`);
    await writeFile(held, "");
    await utimes(held, old, old);
    expect(await next.clearWorkingCopies()).toEqual({ removed: 0, left: 0 });
    expect(await names()).toEqual([basename(held)]);
  });
});

describe("the clearing: how it removes", () => {
  it("what a destruction had set aside is overwritten first, every file of it, also when there are more than 64; everything else is only removed", async () => {
    const path = await leftover(await ended());
    const aside = join(path, `worker-${randomUUID()}-${randomUUID()}`);
    await mkdir(join(aside, "out", "deep"), { recursive: true });
    const linked: string[] = [];
    const keep = join(own, "links");
    await mkdir(keep);
    for (let i = 0; i < 70; i++) {
      const f = join(aside, i % 2 ? "out" : "out/deep", `part-${i}.txt`);
      await writeFile(f, `${MARK} ${i}`);
      await link(f, join(keep, `aside-${i}`));
      linked.push(join(keep, `aside-${i}`));
    }
    const plain = (await readable()).find((p) => p.endsWith("interview.m4a"))!;
    await link(plain, join(keep, "plain"));
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 1, left: 0 });
    for (const l of linked) {
      const b = await readFile(l);
      expect(b.length).toBeGreaterThan(MARK.length);
      expect(b.every((x) => x === 0)).toBe(true);
    }
    expect(await readFile(join(keep, "plain"), "utf8")).toContain(MARK);
    expect(await readable()).toEqual([]);
  });

  it("a helper that writes on while a leftover is removed reaches nothing: its folder is out of its reach before the first file goes", async () => {
    const job = `worker-${randomUUID()}`;
    const path = await leftover(await ended(), OTHER_MOMENT, job);
    const wrote: string[] = [];
    let on = true;
    const helper = (async () => {
      while (on) {
        await mkdir(join(path, job, "out"), { recursive: true })
          .then(() => writeFile(join(path, job, "out", `late-${wrote.length}.txt`), MARK))
          .then(() => wrote.push("late"), () => {});
        await new Promise((r) => setTimeout(r, 1));
      }
    })();
    for (let i = 0; i < 300; i++) await writeFile(join(path, job, "in", `part-${i}`), MARK);
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 1, left: 0 });
    await new Promise((r) => setTimeout(r, 30));
    on = false;
    await helper;
    expect(wrote.length).toBeGreaterThan(0); // it wrote before the clearing
    expect(await readable()).toEqual([]);
    expect(await isEmptyFile(path)).toBe(true);
  });

  it("a removal the system refuses is tried again at the next clearing; the other entries go all the same; the log gets a number only", async () => {
    const path = await leftover(await ended(), OTHER_MOMENT, "worker-stubborn");
    await mkdir(join(path, "worker-other"));
    await writeFile(join(path, "worker-other", "x"), MARK);
    const told: unknown[][] = [];
    copies.onCopiesLeft((...a: unknown[]) => void told.push(a));
    fsHooks.refuse = (p) => p.includes("worker-stubborn");
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 0, left: 1 });
    expect((await readable()).map((p) => basename(p))).toEqual(["interview.m4a"]);
    expect(told).toEqual([[1]]);
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 0, left: 1 });
    fsHooks.refuse = undefined;
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 1, left: 0 });
    expect(told).toEqual([[1], [1]]);
    expect(await readable()).toEqual([]);
    expect(await names()).toEqual([basename(path)]); // the empty file in the first place, and nothing more
  });

  it("in the app's own folder whatever no job uses goes, and what a job uses or a lock holds stays", async () => {
    const dir = await copies.privateFolder(library());
    for (const n of ["worker-cw-test-runs", "worker-cw-test-held", "worker-cw-test-left", `worker-${randomUUID()}-${randomUUID()}`]) {
      await mkdir(join(dir, n), { mode: 0o700 });
      await writeFile(join(dir, n, "x"), MARK);
    }
    activeTemp.add("worker-cw-test-runs");
    heldTemp.add("worker-cw-test-held");
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 2, left: 0 });
    expect((await readdir(dir)).sort()).toEqual(["worker-cw-test-held", "worker-cw-test-runs"]);
    expect(await copies.privateFolder(library())).toBe(dir);
  });

  it("a call that comes while a clearing runs does not miss what was left meanwhile", async () => {
    await leftover(await ended());
    const pid = await ended();
    let second: Promise<copies.Cleared> | undefined;
    let late = "";
    copies.workingCopySeams.beforeClearing = async () => {
      if (second) return;
      late = await leftover(pid);
      second = copies.clearWorkingCopies();
    };
    // The first one meets it when it reads the temporary place again; the second finds nothing more.
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 2, left: 0 });
    expect(await second).toEqual({ removed: 0, left: 0 });
    expect(await isEmptyFile(late)).toBe(true);
    expect(await readable()).toEqual([]);
  });

  /** What another running copy of the app does first with a leftover it clears: a new name of the same kind, an empty file in its place. */
  const movedByAnother = (path: string) => {
    renameSync(path, `${path.slice(0, -6)}cccccc`);
    writeFileSync(path, "");
  };

  it("another copy of the app clears at the same time: a later leftover it has moved to a new name is not missed, and is not moved again", async () => {
    const paths = [await leftover(await ended()), await leftover(await ended())];
    let moved = false;
    copies.workingCopySeams.beforeClearing = async () => {
      if (moved) return;
      moved = true;
      movedByAnother(join(temp, (await readdir(temp))[1]!)); // in the order in which the clearing takes them
    };
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 2, left: 0 });
    expect(await readable()).toEqual([]);
    expect(await names()).toEqual(paths.map((p) => basename(p)).sort());
    for (const p of paths) expect(await isEmptyFile(p)).toBe(true);
  });

  it.each(["before its first file goes", "while its files go"])("another copy of the app takes the leftover in hand %s: it is found under its new name, and nothing counts as left", async (when) => {
    await leftover(await ended());
    let moved = false;
    const once = (path: string) => {
      if (!moved) movedByAnother(path);
      moved = true;
    };
    if (when === "before its first file goes") copies.workingCopySeams.beforeClearing = async () => once(join(temp, (await readdir(temp))[0]!));
    else fsHooks.refuse = (p) => (once(join(p, "..")), false);
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 1, left: 0 });
    expect(moved).toBe(true);
    expect(await readable()).toEqual([]);
    for (const n of await names()) expect(await isEmptyFile(join(temp, n))).toBe(true);
  });

  it("an opening of a library for writing waits for it", async () => {
    const kit = await makeKit("lib-");
    try {
      await leftover(await ended());
      let go!: () => void;
      const held = new Promise<void>((r) => (go = r));
      let clearing!: () => void;
      const began = new Promise<void>((r) => (clearing = r));
      copies.workingCopySeams.beforeClearing = () => (clearing(), held);
      let opened = false;
      const opening = kit.reopen().finally(() => (opened = true));
      await Promise.race([began, opening]);
      await new Promise((r) => setTimeout(r, 200));
      expect({ opened, copies: (await readable()).length }).toEqual({ opened: false, copies: 1 });
      go();
      await opening;
      expect(await readable()).toEqual([]);
    } finally {
      await kit.close();
    }
  });

  it("no temporary place, or nothing in it: nothing happens", async () => {
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 0, left: 0 });
    process.env.TMPDIR = join(own, "not-there");
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 0, left: 0 });
  });
});

// ---------- the last step of the process ----------

describe("the last step of the process", () => {
  it("removes what is left, helper jobs first; an empty file keeps the place only when a helper may still be writing", async () => {
    const dir = await copies.privateFolder(library());
    for (const n of ["batch-cw-test", "worker-cw-test-left"]) {
      await mkdir(join(dir, n, "in"), { recursive: true });
      await writeFile(join(dir, n, "in", "x"), MARK);
    }
    copies.removeAtExit();
    expect(await names()).toEqual([]);

    const again = await copies.privateFolder(library());
    await mkdir(join(again, "worker-cw-test-runs", "out"), { recursive: true });
    await writeFile(join(again, "worker-cw-test-runs", "out", "x"), MARK);
    activeTemp.add("worker-cw-test-runs");
    copies.removeAtExit();
    expect(await names()).toEqual([basename(again)]);
    expect(await isEmptyFile(again)).toBe(true);
  });

  it("what a destruction had set aside is overwritten before it goes, after the helper jobs that are only removed; with no time left for it, it stays whole for the next start", async () => {
    const aside = `worker-${randomUUID()}-${randomUUID()}`;
    const keep = join(own, "links");
    await mkdir(keep);
    for (const [bound, zeros] of [[undefined, true], [0, false]] as const) {
      const dir = await copies.privateFolder(library());
      await mkdir(join(dir, aside, "out"), { recursive: true });
      const f = join(dir, aside, "out", "words.txt");
      await writeFile(f, `${MARK} `.repeat(100_000)); // more than one piece of a megabyte
      const linked = join(keep, String(bound));
      await link(f, linked);
      if (bound !== undefined) copies.workingCopySeams.exitBoundMs = bound;
      copies.removeAtExit();
      const bytes = await readFile(linked);
      expect(bytes.length).toBe((MARK.length + 1) * 100_000);
      expect([bound, bytes.every((b) => b === 0)]).toEqual([bound, zeros]);
      expect([bound, existsSync(f)]).toEqual([bound, !zeros]);
    }
  });

  it("ends in time: past its bound it leaves the rest, the helper jobs gone first, and the next start of the app takes it", async () => {
    const dir = await copies.privateFolder(library());
    await mkdir(join(dir, "batch-cw-test"));
    for (let i = 0; i < 4_000; i++) await writeFile(join(dir, "batch-cw-test", `f${i}`), MARK);
    await mkdir(join(dir, "worker-cw-test-left"));
    await writeFile(join(dir, "worker-cw-test-left", "x"), MARK);
    copies.workingCopySeams.exitBoundMs = 5;
    const from = Date.now();
    copies.removeAtExit();
    expect(Date.now() - from).toBeLessThan(1_000);
    expect(existsSync(join(dir, "worker-cw-test-left"))).toBe(false);
    expect((await readdir(join(dir, "batch-cw-test"))).length).toBeGreaterThan(0);
    // As the next start finds it: the program that made it is gone.
    const moved = join(temp, basename(dir).replace(String(process.pid), String(await ended())));
    await rename(dir, moved);
    expect(await copies.clearWorkingCopies()).toEqual({ removed: 1, left: 0 });
    expect(await readable()).toEqual([]);
  });

  it("takes at most three seconds", () => {
    expect(copies.EXIT_BOUND_MS).toBe(3_000);
  });
});
