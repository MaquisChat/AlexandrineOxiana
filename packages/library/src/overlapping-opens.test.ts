/** FR-975: overlapping openings of one library folder in one process, with the real settle time: at most one may write. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { KeyRing } from "./crypto/keys.js";
import type { Deps } from "./deps.js";
import { MOVE_JOURNAL, createLibrary, markOffline, markOnline, openLibrary, openLibraryInternal, type Library } from "./library.js";
import { reconnect } from "./reconnect.js";
import { openRepo } from "./repo/index.js";
import { openTestRepo } from "./repo/testing.js";

interface Hold {
  op: "readFile" | "rename";
  /** How the path (of a rename: the new path) ends. */
  end: string;
  /** How many such calls pass before the held one. */
  skip?: number;
  /** A read: it is done before the wait, and gives that answer after it. */
  after?: boolean;
  /** A rename: it fails with this code once let go. */
  fail?: string;
}
/** The call to hold until let go (a drive that does not answer), once. */
const held = vi.hoisted(() => ({ next: undefined as (Hold & { skip: number; gate: Promise<void>; reached: () => void }) | undefined }));
vi.mock("node:fs/promises", async (orig) => {
  const actual = await orig<typeof import("node:fs/promises")>();
  const take = (op: Hold["op"], path: unknown) => {
    const h = held.next;
    if (h?.op !== op || !String(path).endsWith(h.end) || h.skip-- > 0) return undefined;
    held.next = undefined;
    return h;
  };
  const readFile = async (...a: Parameters<typeof actual.readFile>) => {
    const h = take("readFile", a[0]);
    const answer = h?.after ? actual.readFile(...a) : undefined;
    await answer?.catch(() => {});
    h?.reached();
    await h?.gate;
    return answer ?? actual.readFile(...a);
  };
  const rename = async (...a: Parameters<typeof actual.rename>) => {
    const h = take("rename", a[1]);
    h?.reached();
    await h?.gate;
    if (h?.fail) throw Object.assign(new Error(h.fail), { code: h.fail });
    return actual.rename(...a);
  };
  return { ...actual, readFile, rename, default: { ...actual, readFile, rename } };
});
function hold(h: Hold): { reached: Promise<void>; letGo: () => void } {
  let letGo!: () => void;
  const gate = new Promise<void>((r) => (letGo = r));
  const reached = new Promise<void>((r) => (held.next = { skip: 0, ...h, gate, reached: r }));
  onTestFinished(letGo);
  return { reached, letGo };
}
const holdNextRead = (end: string, after = false) => hold({ op: "readFile", end, after });

/** Starts an opening and returns once it has its claim (its next step reads the lock), so that it is certainly the earlier one. */
async function claimed<T>(start: () => Promise<T>): Promise<{ ended: Promise<T> }> {
  const h = holdNextRead(".lock");
  const ended = start();
  await h.reached;
  h.letGo();
  return { ended };
}

const GOV = "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\n";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let tmp: string;
let root: string;
let id: string;
let deps: Deps;
let open: Library[];

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const lockThere = () => existsSync(join(root, ".lock"));
const keep = <T extends Library>(l: T): T => (open.push(l), l);

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-overlap-"));
  root = join(tmp, "Lib");
  open = [];
  deps = { clock: () => new Date(), deviceId: "dev-A", hostname: "host-A", pid: process.pid, isPidAlive: alive, appConfigDir: join(tmp, "config") };
  const lib = await createLibrary(root, "Lib", { ...deps, settleMs: 0 });
  id = lib.id;
  const repo = await openTestRepo(lib, new KeyRing(), { scryptN: 1024 });
  await writeFile(join(tmp, "a.pdf"), "%PDF-1.7 body\n");
  const draft = {
    projectIds: [], type: "article-journal" as const, title: { variants: [{ lang: "en", kind: "original" as const, value: "One" }] }, creators: [], identifiers: {}, caseAttributes: {},
    availability: { status: "available" as const }, collectionIds: [], tagIds: [], participantIds: [],
  };
  const provenance = { captureMethod: "manual_upload" as const, capturedAt: "2026-11-09T14:30:00.000Z", tool: { name: "ao", version: "0" }, fileHashes: {}, legal: { status: "public" as const }, identifiable: false };
  for (const name of ["P", "Q"]) {
    const { project } = await repo.createProject({ name, governanceYaml: GOV, encryption: { enabled: false } });
    for (let i = 0; i < 2; i++) await repo.createSource(project.id, draft, [{ path: join(tmp, "a.pdf"), role: "original", handling: "copy" }], { provenance });
  }
  await lib.close();
});
afterEach(async () => {
  held.next = undefined;
  for (const l of open) await l.close().catch(() => {});
  await rm(tmp, { recursive: true, force: true });
});

/** Every project's audit chain, read by a fresh opening. */
async function chains(): Promise<string[]> {
  for (const l of open) await l.close();
  const lib = await openLibrary(root, { ...deps, settleMs: 0 });
  try {
    expect(lib.mode).toBe("read-write");
    const repo = await openRepo(lib, new KeyRing());
    return await Promise.all(repo.listProjects().map(async (p) => ((c) => (c.ok ? "ok" : JSON.stringify(c)))(await repo.verifyAudit(p.id))));
  } finally {
    await lib.close();
  }
}

describe.each([0, 600, 1200])("two openings %i ms apart, the real settle time", (gap) => {
  it("opens: the later one writes, the earlier is read-only, and its close leaves the lock", async () => {
    const first = await claimed(() => openLibrary(root, deps));
    await sleep(gap);
    const [a, b] = (await Promise.all([first.ended, openLibrary(root, deps)])).map(keep);
    expect([a!.mode, b!.mode]).toEqual(["read-only", "read-write"]);
    await a!.close();
    expect(lockThere()).toBe(true);
    // The claim is still the later one's: a third opening is refused write access.
    expect(keep(await openLibrary(root, deps)).mode).toBe("read-only");
    await b!.close();
    expect(lockThere()).toBe(false);
  });

  it.each([false, true])("reconnects with a slow file check (the earlier told it is superseded: %s): one writes, no chain forks", async (told) => {
    const slow = { stat: async (p: string) => (await sleep(400), stat(p)) };
    const ac = new AbortController();
    const first = await claimed(() => reconnect(root, id, deps, { sample: "full", integrity: slow, ...(told ? { signal: ac.signal } : {}) }).then((r) => keep(r.library), (e: Error) => e.message));
    await sleep(gap);
    if (told) ac.abort(new Error("superseded"));
    const b = keep((await reconnect(root, id, deps, { sample: "full", integrity: slow })).library);
    const a = await first.ended;
    if (told) expect(a).toBe("superseded");
    else expect((a as Library).mode).toBe("read-only");
    expect(b.mode).toBe("read-write");
    if (typeof a !== "string") await a.close();
    expect(lockThere()).toBe(true);
    // Reconnect, then the repository the service opens on the same handle.
    const repo = await openRepo(b, new KeyRing());
    await repo.createProject({ name: "R", governanceYaml: GOV, encryption: { enabled: false } });
    expect(await chains()).toEqual(["ok", "ok", "ok"]);
  }, 30_000);
});

it("a reconnect superseded during its file check stops there, records nothing and gives the lock back", async () => {
  const ac = new AbortController();
  let checked = 0;
  const integrity = { stat: async (p: string) => (++checked === 1 && ac.abort(new Error("superseded")), stat(p)) };
  await expect(reconnect(root, id, deps, { sample: "full", integrity, signal: ac.signal })).rejects.toThrow("superseded");
  expect(checked).toBeGreaterThan(0);
  expect(lockThere()).toBe(false);
  const lib = keep(await openLibrary(root, deps));
  const repo = await openRepo(lib, new KeyRing());
  for (const p of repo.listProjects()) expect((await repo.readAudit(p.id)).events.map((e) => e.action)).not.toContain("library.reconnect");
}, 20_000);

it("a reconnect superseded once it has the lock opens no project", async () => {
  const ac = new AbortController();
  // The third read of library.json: the reconnect's own, the opening's, and the opening's again once it has the lock.
  const stuck = hold({ op: "readFile", end: "library.json", skip: 2 });
  const first = reconnect(root, id, deps, { signal: ac.signal }).then(() => "opened", (e: Error) => e.message);
  await stuck.reached;
  expect(lockThere()).toBe(true);
  const project = holdNextRead("project.json");
  project.letGo();
  ac.abort(new Error("superseded"));
  stuck.letGo();
  expect(await first).toBe("superseded");
  expect(held.next?.end).toBe("project.json"); // none was read
  expect(lockThere()).toBe(false);
}, 20_000);

it("a reconnect superseded at the end of its file check does not rebuild the index", async () => {
  const ac = new AbortController();
  const index = join(root, "library.sqlite"); // not made yet: a reconnect makes it
  expect(existsSync(index)).toBe(false);
  let checked = 0;
  const integrity = {
    stat: async (p: string) => {
      if (++checked < 4) return stat(p);
      // The last file, not there: nothing in the check looks at the signal after it.
      ac.abort(new Error("superseded"));
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    },
  };
  await expect(reconnect(root, id, deps, { sample: "full", integrity, signal: ac.signal })).rejects.toThrow("superseded");
  expect(checked).toBe(4);
  expect(existsSync(index)).toBe(false);
  expect(lockThere()).toBe(false);
}, 20_000);

it("a reconnect superseded while it rebuilds the index records nothing", async () => {
  const ac = new AbortController();
  let checked = 0;
  let stuck!: ReturnType<typeof hold>;
  const integrity = {
    stat: async (p: string) => {
      if (++checked === 4) stuck = holdNextRead("project.json"); // the last file: the next to read a project is the rebuild
      return stat(p);
    },
  };
  const first = reconnect(root, id, deps, { sample: "full", integrity, signal: ac.signal }).then(() => "opened", (e: Error) => e.message);
  await vi.waitFor(() => expect(stuck).toBeDefined(), 10_000);
  await stuck.reached;
  ac.abort(new Error("superseded"));
  stuck.letGo();
  expect(await first).toBe("superseded");
  const lib = keep(await openLibrary(root, deps));
  const repo = await openRepo(lib, new KeyRing());
  for (const p of repo.listProjects()) expect((await repo.readAudit(p.id)).events.map((e) => e.action)).not.toContain("library.reconnect");
}, 20_000);

it("a reconnect superseded while it is stuck, and let go while the later opening waits for the lock, takes nothing from it", async () => {
  const ac = new AbortController();
  const stuck = holdNextRead("library.json");
  const first = reconnect(root, id, deps, { signal: ac.signal }).then((r) => keep(r.library).mode, (e: Error) => e.message);
  await stuck.reached;
  ac.abort(new Error("superseded"));
  const later = openLibrary(root, deps);
  await vi.waitFor(() => expect(lockThere()).toBe(true), 10_000);
  stuck.letGo();
  expect(await first).toBe("superseded");
  expect(keep(await later).mode).toBe("read-write");
  expect(lockThere()).toBe(true);
}, 20_000);

it("a symbolic link to the folder is the same folder", async () => {
  const link = join(tmp, "Link");
  await symlink(root, link, "junction");
  const first = await claimed(() => openLibrary(root, deps));
  const [a, b] = (await Promise.all([first.ended, openLibrary(link, deps)])).map(keep);
  expect([a!.mode, b!.mode]).toEqual(["read-only", "read-write"]);
  const c = keep(await openLibrary(root, deps));
  expect(c.mode).toBe("read-only");
  await a!.close();
  await c.close();
  expect(lockThere()).toBe(true);
});

describe.each(["library.json", ".lock"])("a first opening stuck reading %s", (file) => {
  it("does not hold up a later one; let go, it writes nothing and leaves the later one's lock and claim", async () => {
    const stuck = holdNextRead(file);
    let wanted = true;
    const first = openLibrary(root, deps, { stillWanted: () => wanted });
    await stuck.reached;
    wanted = false;
    const t0 = Date.now();
    const b = keep(await openLibrary(root, deps));
    expect(b.mode).toBe("read-write");
    expect(Date.now() - t0).toBeLessThan(6_000);
    const lock = await readFile(join(root, ".lock"), "utf8");
    stuck.letGo();
    const a = keep(await first);
    expect(a.mode).toBe("read-only");
    await a.close();
    expect(await readFile(join(root, ".lock"), "utf8")).toBe(lock);
    expect(keep(await openLibrary(root, deps)).mode).toBe("read-only");
  }, 20_000);

  it("let go after the later one has closed, it leaves no lock behind", async () => {
    const stuck = holdNextRead(file);
    let wanted = true;
    const first = openLibrary(root, deps, { stillWanted: () => wanted });
    await stuck.reached;
    wanted = false;
    await (await openLibrary(root, deps)).close();
    stuck.letGo();
    expect(keep(await first).mode).toBe("read-only");
    expect(lockThere()).toBe(false);
    expect(keep(await openLibrary(root, deps)).mode).toBe("read-write");
  }, 20_000);
});

it("a first opening whose lock lands only after the later one has closed removes it", async () => {
  const stuck = hold({ op: "rename", end: ".lock" });
  const first = openLibrary(root, deps);
  await stuck.reached;
  await (await openLibrary(root, deps)).close();
  expect(lockThere()).toBe(false);
  stuck.letGo();
  expect(keep(await first).mode).toBe("read-only");
  expect(lockThere()).toBe(false);
}, 20_000);

it("a later opening whose lock write fails leaves no lock of the earlier one, which gave way to it", async () => {
  const first = openLibrary(root, deps);
  await vi.waitFor(() => expect(lockThere()).toBe(true), 10_000);
  const stuck = hold({ op: "rename", end: ".lock", fail: "ENOSPC" });
  const later = openLibrary(root, deps).then((l) => keep(l).mode, (e: Error) => e.message);
  await stuck.reached;
  expect(keep(await first).mode).toBe("read-only");
  expect(lockThere()).toBe(true); // it may be the later one's
  stuck.letGo();
  expect(await later).toBe("ENOSPC");
  expect(lockThere()).toBe(false);
}, 20_000);

it("a first opening whose lock file is read before the later one writes it, and answered only after, writes nothing", async () => {
  const stuck = holdNextRead(".lock", true);
  const first = openLibrary(root, deps); // not told that a later one superseded it
  await stuck.reached;
  const b = keep(await openLibrary(root, deps));
  const lock = await readFile(join(root, ".lock"), "utf8");
  stuck.letGo();
  const a = keep(await first);
  expect([a.mode, b.mode]).toEqual(["read-only", "read-write"]);
  expect(await readFile(join(root, ".lock"), "utf8")).toBe(lock);
  await a.close();
  expect(lockThere()).toBe(true);
});

it("a close keeps write access until its last step before the release (FR-971) has ended; an opening during the release itself keeps the lock", async () => {
  const a = keep(await openLibrary(root, deps));
  let written!: () => void;
  const closing = a.close({ beforeRelease: () => new Promise<void>((r) => (written = r)) });
  await vi.waitFor(() => expect(written).toBeDefined());
  expect(keep(await openLibrary(root, deps)).mode).toBe("read-only");
  const stuck = holdNextRead(".lock", true); // the release reads whose lock it is
  written();
  await stuck.reached;
  const b = keep(await openLibrary(root, deps));
  expect(b.mode).toBe("read-write");
  stuck.letGo();
  await closing;
  expect(lockThere()).toBe(true);
  expect(keep(await openLibrary(root, deps)).mode).toBe("read-only");
}, 20_000);

it("a real second process is refused while the later opening is open, and allowed once it has closed", async () => {
  const first = await claimed(() => openLibrary(root, deps));
  const b = keep(await openLibrary(root, deps));
  await keep(await first.ended).close();
  const other = () =>
    new Promise<string>((done, fail) => {
      const code = `import { openLibrary } from ${JSON.stringify(new URL("./library.ts", import.meta.url).href)};
        const l = await openLibrary(${JSON.stringify(root)}, { clock: () => new Date(), deviceId: "dev-A", hostname: "host-A", pid: process.pid,
          isPidAlive: (p) => { try { process.kill(p, 0); return true; } catch { return false; } }, appConfigDir: ${JSON.stringify(join(tmp, "config"))} });
        process.stdout.write(l.mode); await l.close();`;
      const p = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      p.stdout.on("data", (d) => (out += String(d)));
      p.on("error", fail);
      p.on("close", () => done(out));
    });
  expect(await other()).toBe("read-only");
  expect(lockThere()).toBe(true);
  await b.close();
  expect(await other()).toBe("read-write");
}, 60_000);

/** A lock file as a program that is not this one leaves it: `pid` 1 is alive, 2 ** 30 is no process. */
const lockOf = (pid: number, hostname = "host-A") => {
  const at = new Date().toISOString();
  return writeFile(join(root, ".lock"), JSON.stringify({ deviceId: "dev-B", hostname, pid, openedAt: at, heartbeatAt: at }));
};

it("the lock of a program that crashed is taken over by the later of two openings", async () => {
  await lockOf(2 ** 30);
  const first = await claimed(() => openLibrary(root, deps));
  const [a, b] = (await Promise.all([first.ended, openLibrary(root, deps)])).map(keep);
  expect([a!.mode, b!.mode]).toEqual(["read-only", "read-write"]);
  await a!.close();
  expect(JSON.parse(await readFile(join(root, ".lock"), "utf8"))).toMatchObject({ deviceId: "dev-A", pid: process.pid });
});

it("another program's lock refuses both of two openings, and stays", async () => {
  await lockOf(1, "host-B");
  const before = await readFile(join(root, ".lock"), "utf8");
  for (const l of (await Promise.all([openLibrary(root, deps), openLibrary(root, deps)])).map(keep)) {
    expect(l).toMatchObject({ mode: "read-only", lockedBy: "host-B" });
    await l.close();
  }
  expect(await readFile(join(root, ".lock"), "utf8")).toBe(before);
});

it("an opening refused by another's lock does not cost the open library its write access", async () => {
  const now = { ...deps, settleMs: 0 };
  const a = keep(await openLibrary(root, now));
  const own = await readFile(join(root, ".lock"), "utf8");
  await lockOf(1, "host-B");
  expect(keep(await openLibrary(root, now)).mode).toBe("read-only");
  await writeFile(join(root, ".lock"), own); // gone again before the open library's next heartbeat
  expect(a.mode).toBe("read-write");
  expect(keep(await openLibrary(root, now)).mode).toBe("read-only");
});

describe("two openings that overlap are refused by another's lock while the library is open", () => {
  /** The open library, another's lock in place of its own, and an opening whose claim is made and which has read that lock. */
  async function refusing() {
    const now = { ...deps, settleMs: 0 };
    const a = keep(await openLibrary(root, now));
    const own = await readFile(join(root, ".lock"), "utf8");
    await lockOf(1, "host-B");
    const stuck = hold({ op: "readFile", end: ".lock", skip: 1, after: true });
    const refused = openLibrary(root, now);
    await stuck.reached;
    return { a, now, refused, stuck, ownLockBack: () => writeFile(join(root, ".lock"), own) };
  }

  it("once both have ended, the open library still has its write access", async () => {
    const { a, now, refused, stuck, ownLockBack } = await refusing();
    expect(keep(await openLibrary(root, now)).mode).toBe("read-only");
    stuck.letGo();
    expect(keep(await refused).mode).toBe("read-only");
    await ownLockBack();
    expect(a.mode).toBe("read-write");
    expect(keep(await openLibrary(root, now)).mode).toBe("read-only");
  });

  it("its own lock back while one is still under way: another opening is refused too", async () => {
    const { a, now, refused, stuck, ownLockBack } = await refusing();
    await ownLockBack();
    expect(a.mode).toBe("read-write");
    expect(keep(await openLibrary(root, now)).mode).toBe("read-only");
    stuck.letGo();
    expect(keep(await refused).mode).toBe("read-only");
  });
});

it("an opening whose lock write fails leaves the lock the open library has written again meanwhile", async () => {
  const now = { ...deps, settleMs: 0 };
  keep(await openLibrary(root, now));
  const own = await readFile(join(root, ".lock"), "utf8");
  await lockOf(2 ** 30);
  const stuck = hold({ op: "rename", end: ".lock", fail: "ENOSPC" });
  const failing = openLibrary(root, now).then((l) => keep(l).mode, (e: Error) => e.message);
  await stuck.reached;
  await writeFile(join(root, ".lock"), own);
  stuck.letGo();
  expect(await failing).toBe("ENOSPC");
  expect(await readFile(join(root, ".lock"), "utf8")).toBe(own);
  expect(keep(await openLibrary(root, now)).mode).toBe("read-only");
});

it("a check-only opening of an unfinished move takes nothing from the opening that finishes it", async () => {
  await writeFile(join(root, MOVE_JOURNAL), "{}");
  const check = keep(await openLibrary(root, deps));
  expect(check.readOnlyReason).toBe("move-incomplete");
  expect(lockThere()).toBe(false);
  const finishing = openLibraryInternal(root, deps, {}, { ignoreMoveJournal: true });
  await sleep(300);
  keep(await openLibrary(root, deps));
  const a = keep(await finishing);
  expect(a.mode).toBe("read-write");
  await check.close();
  expect(lockThere()).toBe(true);
});

describe("a drive that returns", () => {
  it("the library opened again meanwhile and closed leaves no lock, and the returning one writes again", async () => {
    const a = keep(await openLibrary(root, deps));
    await markOffline(a);
    await rm(join(root, ".lock"));
    await (await openLibrary(root, deps)).close();
    expect(lockThere()).toBe(false);
    await markOnline(a);
    expect(a.mode).toBe("read-write");
    expect(keep(await openLibrary(root, deps)).mode).toBe("read-only");
  }, 20_000);

  it("the returning one, about to write its lock when another opening has taken over, does not write it", async () => {
    const a = keep(await openLibrary(root, deps));
    await markOffline(a);
    await rm(join(root, ".lock"));
    const stuck = hold({ op: "readFile", end: ".lock", skip: 1, after: true });
    const back = markOnline(a);
    await stuck.reached;
    const b = keep(await openLibrary(root, deps));
    const lock = await readFile(join(root, ".lock"), "utf8");
    stuck.letGo();
    await back;
    expect([a.mode, b.mode]).toEqual(["read-only", "read-write"]);
    expect(await readFile(join(root, ".lock"), "utf8")).toBe(lock);
  }, 20_000);

  it("the library opened again meanwhile keeps its write access and its lock", async () => {
    const a = keep(await openLibrary(root, deps));
    await markOffline(a);
    await rm(join(root, ".lock"));
    const b = keep(await openLibrary(root, deps));
    expect(b.mode).toBe("read-write");
    await markOnline(a);
    expect([a.mode, b.mode]).toEqual(["read-only", "read-write"]);
    await a.close();
    expect(lockThere()).toBe(true);
  });

  it("an opening that takes over while the returning one waits for the lock is the only one to write", async () => {
    const a = keep(await openLibrary(root, deps));
    await markOffline(a);
    await rm(join(root, ".lock"));
    // The opening reads that there is no lock, and hears so only once the returning one has written its own.
    const stuck = holdNextRead(".lock", true);
    const opening = openLibrary(root, deps);
    await stuck.reached;
    const back = markOnline(a);
    await vi.waitFor(() => expect(lockThere()).toBe(true));
    stuck.letGo();
    const b = keep(await opening);
    await back;
    expect([a.mode, b.mode]).toEqual(["read-only", "read-write"]);
    await a.close();
    expect(lockThere()).toBe(true);
  });
});
