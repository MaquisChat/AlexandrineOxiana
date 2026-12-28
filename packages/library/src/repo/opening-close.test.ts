/**
 * FR-1131: an opening that runs while its library is closed, or while its lock is lost and the heartbeat has seen it. A
 * computer that has just woken, whose heartbeat has not run yet, is not covered (FR-1151).
 */
import { AsyncResource } from "node:async_hooks";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { appendFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { verifyChain, type AuditEvent, type Project } from "@ao/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Deps } from "../deps.js";
import { FAST, PASS, PSEUDO_GOV, auditEvents, makeKit, makeProject, walk, type Kit } from "../export/test-kit.js";
import { markOffline, markOnline, openLibrary, type Library } from "../library.js";
import { newAttentionId, readOutbox, writeAttention, writeOutbox } from "./attention.js";
import { CloseInsideChangeError, LibraryClosedError, ReadOnlyLibraryError } from "./errors.js";
import { importChange, onLibraryOpened, onProjectOpened, type Repo } from "./repo.js";
import { SimulatedCrash, openTestRepo, seams } from "./testing.js";
import { inspectMarkers, pendingMarkers, recordResolve } from "./txn.js";

/** Called before each durable cut and append of the library (this file only): a test can hold it, or act at it. */
const io = vi.hoisted(() => ({ before: undefined as undefined | ((what: "cut" | "append", path: string) => unknown) }));
vi.mock("./io.js", async (orig) => {
  const m = await orig<typeof import("./io.js")>();
  return {
    ...m,
    truncateDurable: async (...a: Parameters<typeof m.truncateDurable>) => {
      await io.before?.("cut", a[0]);
      return m.truncateDurable(...a);
    },
    appendDurable: async (...a: Parameters<typeof m.appendDurable>) => {
      await io.before?.("append", a[0]);
      return m.appendDurable(...a);
    },
  };
});

/** Called when the recovery of an opening comes to each interrupted change, before it acts on it (this file only). */
const recovery = vi.hoisted(() => ({ at: undefined as undefined | (() => void) }));
/** Called before the markers are inspected, and before an entry of the work folder is looked at (this file only). */
const look = vi.hoisted(() => ({ markers: undefined as undefined | (() => unknown), leftover: undefined as undefined | ((name: string) => unknown) }));
/** Called when the kept warnings have been read and written (this file only). */
const kept = vi.hoisted(() => ({ after: undefined as undefined | (() => unknown) }));
vi.mock("./kept-warnings.js", async (orig) => {
  const m = await orig<typeof import("./kept-warnings.js")>();
  return {
    ...m,
    keepRecoveryWarnings: async (...a: Parameters<typeof m.keepRecoveryWarnings>) => {
      await m.keepRecoveryWarnings(...a);
      await kept.after?.();
    },
  };
});
vi.mock("./txn.js", async (orig) => {
  const m = await orig<typeof import("./txn.js")>();
  return {
    ...m,
    recoverTransactions: (...[root, anchorOf, leave, ...rest]: Parameters<typeof m.recoverTransactions>) =>
      m.recoverTransactions(root, anchorOf, (i) => { recovery.at?.(); return leave?.(i) ?? false; }, ...rest),
    inspectMarkers: async (...a: Parameters<typeof m.inspectMarkers>) => {
      await look.markers?.();
      return m.inspectMarkers(...a);
    },
    isOrphanBackup: async (...a: Parameters<typeof m.isOrphanBackup>) => {
      await look.leftover?.(a[1]);
      return m.isOrphanBackup(...a);
    },
  };
});

/** Called after each entry of the work folder that the opening removes (this file only). */
const swept = vi.hoisted(() => ({ after: undefined as undefined | ((path: string) => unknown) }));
vi.mock("../destroy-jobs.js", async (orig) => {
  const m = await orig<typeof import("../destroy-jobs.js")>();
  return {
    ...m,
    removeStaleEntry: async (path: string) => {
      await m.removeStaleEntry(path);
      swept.after?.(path);
    },
  };
});

const TRIMMED = "audit.trimmed-incomplete-line";
const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };
let hook: ((repo: Repo) => Promise<void>) | undefined;
onLibraryOpened(async (r) => hook?.(r));
let after: ((repo: Repo) => Promise<void>) | undefined;
onLibraryOpened(async (r) => after?.(r));
let projectHook: ((repo: Repo, projectId: string) => Promise<void>) | undefined;
onProjectOpened(async (r, id) => projectHook?.(r, id));

let kit: Kit;
const libs: Library[] = [];
afterEach(async () => {
  hook = after = projectHook = undefined;
  io.before = recovery.at = look.markers = look.leftover = kept.after = swept.after = undefined;
  seams.crashAt = undefined;
  for (const l of libs.splice(0)) await l.close().catch(() => {});
  await kit.close().catch(() => {});
});

async function snapshot(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const rel of (await walk(dir)).sort()) {
    if (rel === ".lock") continue;
    out.push(`${rel} ${await readFile(join(dir, rel)).then((b) => createHash("sha256").update(b).digest("hex"), () => "dir")}`);
  }
  return out;
}
/** The library and this computer's own app folder (anchors, outbox). */
const all = async () => [...(await snapshot(kit.lib.root)), "--", ...(await snapshot(join(kit.tmp, "config")))];

const ticks: Array<() => unknown> = [];
const deps = (): Deps => ({
  clock: () => kit.clock.now, deviceId: "dev-A", hostname: "host-A", pid: process.pid, isPidAlive: () => true,
  appConfigDir: join(kit.tmp, "config"), settleMs: 0,
  setInterval: (fn) => { ticks.push(fn); return {}; }, clearInterval: () => {},
});
const handle = async () => { const l = await openLibrary(kit.lib.root, deps()); libs.push(l); expect(l.mode).toBe("read-write"); return l; };
const open = (l: Library, clock = () => kit.clock.now) => openTestRepo(l, kit.ring, { clock, tz: "UTC", actor: "tester", scryptN: FAST });

/** A library left by a crash: `n` interrupted changes (each in a project of its own, the first in `a`), a cut line in B and C, a leftover work folder. */
async function broken(n = 1): Promise<{ a: Project; b: Project; c: Project }> {
  kit = await makeKit("ao-fr1131-");
  const a = await makeProject(kit, undefined, false, "A1"), b = await makeProject(kit, undefined, false, "B1"), c = await makeProject(kit, undefined, false, "C1");
  for (let i = 0; i < n; i++) {
    seams.crashAt = "before-audit";
    const p = i === 0 ? a : await (async () => { seams.crashAt = undefined; const q = await makeProject(kit); seams.crashAt = "before-audit"; return q; })();
    await expect(kit.repo.mutate(p.id, STORE, async (tx) => tx.writeFile(`${p.folder}/half.txt`, "half\n"))).rejects.toBeInstanceOf(SimulatedCrash);
    seams.crashAt = undefined;
  }
  await kit.lib.close();
  for (const p of [b, c]) {
    const dir = join(kit.lib.root, p.folder, "audit");
    await appendFile(join(dir, (await readdir(dir)).sort().at(-1)!), '{"cut');
  }
  await mkdir(join(kit.lib.root, ".tmp", "capture-other"), { recursive: true });
  await writeFile(join(kit.lib.root, ".tmp", "capture-other", "page.html"), "synthetic");
  return { a, b, c };
}
const outcomeOf = (p: Promise<unknown>) => p.then(() => "opened", (e: unknown) => e);
const outside = () => { const r = new AsyncResource("outside"); return <T>(fn: () => T): T => r.runInAsyncScope(fn); };

/** After it all, the library opens again whole: nothing pending, every chain verifies. */
async function whole(ps: Project[]) {
  const l = await handle();
  const r = await open(l);
  expect(await pendingMarkers(l.root)).toBe(0);
  expect(existsSync(join(l.root, ".tmp", "capture-other"))).toBe(false);
  for (const p of ps) {
    expect(verifyChain(await auditEvents({ ...kit, lib: l, repo: r } as Kit, p))).toMatchObject({ ok: true });
  }
  return r;
}

describe("FR-1131: close", () => {
  it("first opening: once close() has returned, nothing changes any more", async () => {
    const { a, b, c } = await broken();
    const l = await handle();
    const o = outcomeOf(open(l));
    await l.close();
    const then = await all();
    await o;
    expect(await all()).toEqual(then);
    await whole([a, b, c]);
  });

  it("a later opening on the handle: the same", async () => {
    await broken();
    const l = await handle();
    await open(l);
    await mkdir(join(l.root, ".tmp", "capture-late"), { recursive: true });
    const o = outcomeOf(open(l));
    for (let i = 0; i < 12; i++) await Promise.resolve(); // past its wait for the earlier opening
    await l.close();
    const then = await all();
    await o;
    expect(await all()).toEqual(then);
  });

  it("closed at any time the opening asks its clock: nothing after, and every cut line taken away is in the audit log", async () => {
    let reached = 0;
    for (let at = 1; at <= 12; at++) {
      const { a, b, c } = await broken();
      const l = await handle();
      const from = outside();
      let calls = 0;
      let closed: Promise<unknown> | undefined;
      const o = outcomeOf(open(l, () => { if (++calls === at) closed = from(() => l.close()); return kit.clock.now; }));
      while (closed === undefined && (await Promise.race([o, new Promise((r) => setImmediate(() => r("go")))])) === "go");
      if (!closed) { await o; await l.close(); await kit.close(); break; }
      reached++;
      await closed;
      const then = await all();
      await o;
      expect(await all(), `clock call ${at}`).toEqual(then);
      const r = await whole([a, b, c]);
      for (const p of [b, c]) {
        const ev = await auditEvents({ ...kit, lib: l, repo: r } as Kit, p);
        expect(ev.filter((e) => e.action === TRIMMED), `clock call ${at}`).toHaveLength(1);
      }
      for (const x of libs.splice(0)) await x.close();
      await kit.close();
    }
    expect(reached).toBeGreaterThan(3);
  });

  it("closed between two roll-backs: the later opening still says each one once", async () => {
    await broken(6);
    const l = await handle();
    const left = () => readdirSync(join(l.root, ".tmp")).filter((n) => /^txn-[^.]*\.json$/.test(n)).length;
    expect(left()).toBe(6);
    const from = outside();
    let n = 0;
    let closed: Promise<void> | undefined;
    recovery.at = () => { if (++n === 3) closed = from(() => l.close()); };
    const o = outcomeOf(open(l));
    while (!closed) await new Promise((r) => setImmediate(r));
    expect(left()).toBeGreaterThan(0);
    await closed;
    const then = await all();
    await o;
    expect(await all()).toEqual(then);
    const r = await whole([]);
    expect(r.integrityWarnings.filter((w) => w.kind === "rolled-back-incomplete-write")).toHaveLength(6);
  });

  it("close() waits for the hook of the opening that runs", async () => {
    await broken();
    const l = await handle();
    let go!: () => void, entered!: () => void;
    const gate = new Promise<void>((r) => (go = r)), inside = new Promise<void>((r) => (entered = r));
    hook = async () => { entered(); await gate; await writeFile(join(l.root, "late.txt"), "x"); };
    const o = outcomeOf(open(l));
    await inside;
    let done = false;
    const closed = l.close().then(() => (done = true));
    await new Promise((r) => setTimeout(r, 50));
    const early = done;
    go();
    await closed;
    const then = await all();
    await o;
    expect(early).toBe(false);
    expect(await all()).toEqual(then);
  });

  it("a change the opening's hook began and did not wait for still ends before the lock goes", async () => {
    const { b } = await broken();
    const l = await handle();
    let go!: () => void, entered!: () => void;
    const gate = new Promise<void>((r) => (go = r)), inside = new Promise<void>((r) => (entered = r));
    let change: Promise<unknown> | undefined;
    hook = async (r) => { change = importChange(r, b.id, STORE, async (ops) => { entered(); await gate; ops.tx.record("project", b.id, { note: "" }, { note: "late" }); }, { op: "test.late" }); await inside; };
    const o = outcomeOf(open(l));
    await inside;
    let done = false;
    const closed = l.close().then(() => (done = true));
    expect(await o).toBe("opened");
    await new Promise((r) => setTimeout(r, 50));
    const early = done;
    go();
    await change;
    await closed;
    expect(early).toBe(false);
  });

  it("a hook of the opening that closes its own library is refused, and does not wait for itself", async () => {
    await broken();
    const l = await handle();
    let got: unknown;
    hook = async () => { got = await outcomeOf(l.close()); };
    expect(await outcomeOf(open(l))).toBe("opened");
    expect(got).toBeInstanceOf(CloseInsideChangeError);
    await l.close();
  });

  it("work a hook of the opening began and did not wait for may close the library once the opening has ended", async () => {
    await broken();
    const l = await handle();
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    let later: Promise<unknown> | undefined;
    hook = async () => { later = outcomeOf(gate.then(() => l.close())); };
    await open(l);
    go();
    expect(await later).toBe("opened"); // the close was accepted
    expect(existsSync(join(l.root, ".lock"))).toBe(false);
  });

  it("the first opening on a closed handle is refused and does nothing; one for checking only opens and does nothing", async () => {
    await broken();
    const l = await handle();
    await l.close();
    const then = await all();
    const first = await outcomeOf(open(l));
    expect(await all()).toEqual(then);
    expect(first).toBeInstanceOf(LibraryClosedError);
    expect(await outcomeOf(openTestRepo(l, kit.ring, { noHeal: true }))).toBe("opened");
    expect(await all()).toEqual(then);
  });
});

describe("FR-1131: the lock lost while the library opens", () => {
  /** Another computer has the lock file now, and the heartbeat sees it. */
  const other = async (l: Library) => {
    await writeFile(join(l.root, ".lock"), JSON.stringify({ deviceId: "dev-B", hostname: "host-B", pid: 1, openedAt: kit.clock.now.toISOString(), heartbeatAt: kit.clock.now.toISOString() }));
    await ticks.at(-1)!();
    expect(l.mode).toBe("read-only");
  };

  it("nothing more is written, and the opening ends as a read-only one", async () => {
    await broken();
    const l = await handle();
    let then: string[] = [];
    let ran = false;
    hook = async () => { await other(l); then = await all(); };
    after = async () => { ran = true; };
    expect(await outcomeOf(open(l))).toBe("opened");
    expect(ran).toBe(false);
    expect(await all()).toEqual(then);
  });

  it("lost while interrupted changes are rolled back: the rest stay, and are said as a read-only opening says them", async () => {
    await broken(6);
    const l = await handle();
    const left = () => readdirSync(join(l.root, ".tmp")).filter((n) => /^txn-[^.]*\.json$/.test(n)).length;
    let come = 0;
    recovery.at = () => { if (++come === 3) void markOffline(l); };
    const r = await open(l);
    const n = left();
    expect(n).toBe(3); // the third is undone to its end
    // FR-729 keeps what recovery did until dismissed, but a read-only library is not written to: said this time only.
    expect(existsSync(join(l.root, "recovery-warnings.json"))).toBe(false);
    expect(existsSync(join(l.root, ".tmp", "capture-other"))).toBe(true);
    expect(r.integrityWarnings.filter((w) => w.kind === "rolled-back-incomplete-write")).toHaveLength(6 - n);
    expect(r.integrityWarnings.find((w) => w.kind === "incomplete-write-pending")?.detail).toBe(`${n} interrupted change(s) will be finished or rolled back when the library is opened read-write`);
    expect(r.integrityWarnings.filter((w) => w.kind === "incomplete-audit-line-pending").every((w) => w.detail.includes("it will be removed when the library is opened read-write"))).toBe(true);
    expect(r.integrityWarnings.filter((w) => w.kind === "incomplete-audit-line-pending")).toHaveLength(2);
  });

  it("lost between two projects' entries: the second project's log and this computer's record of it stay as they are", async () => {
    await broken();
    const l = await handle();
    let calls = 0;
    const count = await outcomeOf(open(l, () => (calls++, kit.clock.now)));
    expect(count).toBe("opened");
    await l.close();
    await kit.close();
    // The same again, the handle turned read-only (as a lost lock does, in one step) at each call of the clock in turn.
    let between = 0;
    for (let at = 1; at <= calls; at++) {
      const { b, c } = await broken();
      const h = await handle();
      let n = 0;
      expect(await outcomeOf(open(h, () => { if (++n === at) void markOffline(h); return kit.clock.now; }))).toBe("opened");
      const said = await Promise.all([b, c].map(async (p) => (await readFile(join(h.root, p.folder, "audit", "0001.jsonl"), "utf8")).includes(TRIMMED)));
      if (said.filter(Boolean).length === 1) between++;
      for (const x of libs.splice(0)) await x.close();
      await kit.close();
    }
    expect(between).toBeGreaterThan(0);
  });

  /** The record this computer keeps of these projects' logs is gone: the opening records that in each of them. */
  const forget = async (...ps: Array<{ id: string }>) => {
    const path = join(kit.tmp, "config", "audit-anchors.json");
    const j = JSON.parse(await readFile(path, "utf8")) as { anchors: Record<string, unknown> };
    for (const p of ps) delete j.anchors[`${kit.lib.id}/${p.id}`];
    await writeFile(path, JSON.stringify(j));
  };
  const chainOf = async (p: Project) => auditEvents(kit, p);

  it("two computers: B takes the library and saves a change while A's opening is held; A, whose heartbeat saw it, adds nothing to B's log", async () => {
    const { b, c } = await broken();
    await forget(c);
    const l = await handle();
    const beat = ticks.at(-1)!;
    let go!: () => void, entered!: () => void;
    const gate = new Promise<void>((r) => (go = r)), inside = new Promise<void>((r) => (entered = r));
    io.before = async (what, path) => {
      if (what !== "append" || !path.startsWith(join(l.root, b.folder))) return;
      io.before = undefined;
      entered();
      await gate;
    };
    const o = outcomeOf(open(l));
    await inside;
    await rm(join(l.root, ".lock"));
    const other = await openLibrary(l.root, { ...deps(), deviceId: "dev-B", hostname: "host-B", appConfigDir: join(kit.tmp, "config-B"), setInterval: () => ({}) });
    libs.push(other);
    expect(other.mode).toBe("read-write");
    const rb = await openTestRepo(other, kit.ring, { clock: () => kit.clock.now, tz: "UTC", actor: "other", scryptN: FAST });
    await rb.createCollection(c.id, "made on B");
    await beat();
    expect(l.mode).toBe("read-only");
    const then = await chainOf(c);
    go();
    expect(await o).toBe("opened");
    expect(await chainOf(c)).toEqual(then);
    for (const p of [b, c]) expect(verifyChain(await chainOf(p))).toMatchObject({ ok: true });
  });

  it("lost at any cut or entry of the opening: a line that was cut has its entry, the rest stay, and the next opening makes the library whole", async () => {
    let ended = false, left = 0;
    for (let at = 1; !ended; at++) {
      const { a, b, c } = await broken();
      const l = await handle();
      let n = 0;
      io.before = () => {
        if (++n === at) void markOffline(l);
      };
      const r = await open(l);
      io.before = undefined;
      ended = n < at;
      for (const p of [b, c]) {
        const cut = !(await readFile(join(l.root, p.folder, "audit", "0001.jsonl"), "utf8")).includes('{"cut');
        const said = r.integrityWarnings.filter((w) => w.projectId === p.id).map((w) => w.kind);
        const entries = cut ? (await chainOf(p)).filter((e) => e.action === TRIMMED).length : 0;
        expect(entries, `write ${at}`).toBe(cut ? 1 : 0);
        expect(said, `write ${at}`).toEqual([cut ? "trimmed-incomplete-audit-line" : "incomplete-audit-line-pending"]);
        if (!cut) left++;
      }
      await l.close();
      await whole([a, b, c]);
      for (const p of [b, c]) expect((await chainOf(p)).filter((e) => e.action === TRIMMED), `write ${at}`).toHaveLength(1);
      for (const x of libs.splice(0)) await x.close();
      await kit.close();
      if (at > 40) throw new Error("the opening never ended");
    }
    expect(left).toBeGreaterThan(0);
  });

  it("lost before the interrupted change is undone, and the handle read-write again later: this repository takes no change; the next opening undoes it", async () => {
    const { a, b, c } = await broken();
    const l = await handle();
    const o = open(l);
    await markOffline(l);
    const r = await o;
    expect(await pendingMarkers(l.root)).toBe(1);
    await markOnline(l);
    expect(l.mode).toBe("read-write");
    await expect(r.createCollection(a.id, "x")).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    // A later opening on the same handle has the lock from its start: it makes the library whole and takes changes.
    const again = await open(l);
    expect(await pendingMarkers(l.root)).toBe(0);
    await expect(again.createCollection(a.id, "x")).resolves.toBeDefined();
    await l.close();
    await whole([a, b, c]);
  });

  it("lost in the last project's step: this computer's note for a project that is gone stays with this computer", async () => {
    await broken();
    const note = { formatVersion: 1 as const, id: newAttentionId(), kind: "audit-unrecorded" as const, occurredAt: "2026-11-08T10:00:00.000Z", actor: "someone", device: "dev-A", action: "library.reconnect", details: { hint: "host-A:Lib" }, state: "ready" as const, reason: "EIO" };
    await writeOutbox(join(kit.tmp, "config"), kit.lib.id, "no-such-project", note);
    const l = await handle();
    let entries = 0;
    io.before = (what) => {
      if (what === "append" && ++entries === 2) void markOffline(l); // the second of the two cut logs
    };
    await open(l);
    io.before = undefined;
    expect(entries).toBe(2);
    expect((await readOutbox(join(kit.tmp, "config"), l.id)).map((e) => e.record.id)).toEqual([note.id]);
    expect(existsSync(join(l.root, "audit"))).toBe(false);
  });

  const note = () => ({ formatVersion: 1 as const, id: newAttentionId(), kind: "audit-unrecorded" as const, occurredAt: "2026-11-08T10:00:00.000Z", actor: "someone", device: "dev-A", action: "library.reconnect", details: { hint: "host-A:Lib" }, state: "ready" as const, reason: "EIO" });
  const cutLine = async (rel: string) => {
    await mkdir(join(kit.lib.root, rel, ".."), { recursive: true });
    await appendFile(join(kit.lib.root, rel), '{"cut');
  };
  const isCut = async (rel: string) => !(await readFile(join(kit.lib.root, rel), "utf8")).endsWith('{"cut');
  const isLogOf = (p: Project, path: string) => path.startsWith(join(kit.lib.root, p.folder, "audit"));

  for (const at of ["cut", "append"] as const) {
    it(`lost at the first ${at === "cut" ? "cut" : "entry"} of a project with three cut lines: that line has its entry, the other two stay and are said`, async () => {
      const { a, b, c } = await broken();
      const months = (await readdir(join(kit.lib.root, a.folder, "changes"))).sort();
      const files = [`${a.folder}/audit/0001.jsonl`, `${a.folder}/changes/${months.at(-1)!}`, `${a.folder}/jobs/journal.jsonl`];
      for (const f of files) await cutLine(f);
      const l = await handle();
      io.before = (what, path) => {
        if (what === at && isLogOf(a, path)) void markOffline(l);
      };
      const r = await open(l);
      io.before = undefined;
      expect(await Promise.all(files.map(isCut))).toEqual([true, false, false]);
      expect((await chainOf(a)).filter((e) => e.action === TRIMMED).map((e) => e.details?.file)).toEqual([files[0]]);
      const said = r.integrityWarnings.filter((w) => w.projectId === a.id && w.kind.includes("incomplete-audit-line"));
      expect(said.map((w) => [w.kind, w.file])).toEqual([["trimmed-incomplete-audit-line", files[0]], ["incomplete-audit-line-pending", files[1]], ["incomplete-audit-line-pending", files[2]]]);
      for (const w of said.slice(1)) expect(w.detail).toMatch(/; it will be removed when the library is opened read-write$/u);
      await l.close();
      await whole([a, b, c]);
      expect((await chainOf(a)).filter((e) => e.action === TRIMMED).map((e) => e.details?.file)).toEqual(files);
    });
  }

  for (const by of ["the entry of a cut line", "the entry about the missing record of the log"] as const) {
    it(`lost at ${by}: the later steps of that project are left to the next opening`, async () => {
      kit = await makeKit("ao-fr1131-");
      const p = await makeProject(kit, PSEUDO_GOV, true, "A1");
      await kit.lib.close();
      if (by === "the entry of a cut line") await cutLine(`${p.folder}/audit/0001.jsonl`);
      else await forget(p);
      // A staged key file that no issue recorded (an opening removes it), and an action whose audit entry waits.
      const staged = join(kit.lib.root, p.folder, "keys", "project-key.next.json");
      await writeFile(staged, "synthetic");
      const waiting = note();
      await writeAttention(kit.lib.root, p.folder, waiting);
      const mark = join(kit.lib.root, p.folder, "attention", `${waiting.id}.json`);
      const l = await handle();
      let entries = 0;
      io.before = (what, path) => {
        if (what === "append" && isLogOf(p, path) && ++entries === 1) void markOffline(l);
      };
      await open(l);
      io.before = undefined;
      expect(entries).toBe(1);
      expect([existsSync(staged), existsSync(mark)]).toEqual([true, true]);
      await l.close();
      await open(await handle());
      expect([existsSync(staged), existsSync(mark)]).toEqual([false, false]);
    });
  }

  it("lost at a cut in a project whose log does not verify: nothing is recorded there, and this computer's note for it stays with this computer", async () => {
    const { b } = await broken();
    const log = join(kit.lib.root, b.folder, "audit", "0001.jsonl");
    await writeFile(log, (await readFile(log, "utf8")).replace('"actor":"tester"', '"actor":"changed"'));
    const waiting = note();
    await writeOutbox(join(kit.tmp, "config"), kit.lib.id, b.id, waiting);
    const l = await handle();
    let then = "";
    io.before = async (what, path) => {
      if (what !== "cut" || !isLogOf(b, path)) return;
      then = await readFile(path, "utf8");
      void markOffline(l);
    };
    const r = await open(l);
    io.before = undefined;
    expect(await readFile(log, "utf8")).toBe(then.slice(0, -'{"cut'.length));
    expect((await readOutbox(join(kit.tmp, "config"), l.id)).map((e) => e.record.id)).toEqual([waiting.id]);
    expect(r.integrityWarnings.filter((w) => w.projectId === b.id).map((w) => w.kind)).toEqual(["trimmed-incomplete-audit-line", "chain-broken"]);
  });

  it("an entry that fails as the library is lost is still said", async () => {
    const { b } = await broken();
    const l = await handle();
    io.before = (what, path) => {
      if (what !== "append" || !isLogOf(b, path)) return;
      void markOffline(l);
      throw new Error("the drive is gone");
    };
    const r = await open(l);
    io.before = undefined;
    expect(r.integrityWarnings.filter((w) => w.projectId === b.id).map((w) => w.kind)).toEqual(["trimmed-incomplete-audit-line", "audit-append-failed-at-open"]);
  });

  it("lost while interrupted changes are rolled back: the library's own log and this computer's record of it stay as they are", async () => {
    kit = await makeKit("ao-fr1131-");
    const a = await makeProject(kit, undefined, false, "A1");
    // A refused project: the library's own log has an entry.
    await expect(kit.repo.createProject({ name: "No", governanceYaml: "identifiability:\n  containsIdentifiable: true\nencryption:\n  atRest: required\n", encryption: { enabled: false } })).rejects.toThrow();
    seams.crashAt = "before-audit";
    await expect(kit.repo.mutate(a.id, STORE, async (tx) => tx.writeFile(`${a.folder}/half.txt`, "half\n"))).rejects.toBeInstanceOf(SimulatedCrash);
    seams.crashAt = undefined;
    await kit.lib.close();
    await cutLine("audit/0001.jsonl");
    await forget({ id: "*" });
    const files = [join(kit.lib.root, "audit", "0001.jsonl"), join(kit.tmp, "config", "audit-anchors.json")];
    const read = () => Promise.all(files.map((f) => readFile(f, "utf8")));
    const then = await read();
    const l = await handle();
    recovery.at = () => void markOffline(l);
    const r = await open(l);
    expect(await read()).toEqual(then);
    expect(r.integrityWarnings.filter((w) => w.projectId === "*").map((w) => w.kind)).toEqual(["incomplete-audit-line-pending", "anchor-missing"]);
    expect(r.integrityWarnings.find((w) => w.projectId === "*" && w.kind === "incomplete-audit-line-pending")?.detail).toMatch(/; it will be removed when the library is opened read-write$/u);
  });

  /** A library with an entry in its own log and one project. */
  const withOwnLog = async () => {
    kit = await makeKit("ao-fr1131-");
    await makeProject(kit, undefined, false, "A1");
    await expect(kit.repo.createProject({ name: "No", governanceYaml: "identifiability:\n  containsIdentifiable: true\nencryption:\n  atRest: required\n", encryption: { enabled: false } })).rejects.toThrow();
    await kit.lib.close();
  };
  const OWN = "audit/0001.jsonl", MONTH = "changes/2026-11.jsonl", REASONS = "audit-reasons.jsonl";
  const isOwn = (path: string) => path === join(kit.lib.root, OWN);
  const ownLog = async () => (await readFile(join(kit.lib.root, OWN), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as AuditEvent);
  const ownSaid = (r: Repo) => r.integrityWarnings.filter((w) => w.projectId === "*").map((w) => [w.kind, w.file]);

  for (const at of ["cut", "append"] as const) {
    it(`lost at the ${at === "cut" ? "cut" : "entry"} of the library's own log: that line has its entry, and the other lines at the library's root stay and are said`, async () => {
      await withOwnLog();
      for (const f of [OWN, MONTH, REASONS]) await cutLine(f);
      const l = await handle();
      io.before = (what, path) => {
        if (what === at && isOwn(path)) void markOffline(l);
      };
      const r = await open(l);
      io.before = undefined;
      expect(l.mode).toBe("read-only");
      expect(await Promise.all([OWN, MONTH, REASONS].map(isCut))).toEqual([true, false, false]);
      expect((await ownLog()).filter((e) => e.action === TRIMMED).map((e) => e.details?.file)).toEqual([OWN]);
      expect(ownSaid(r)).toEqual([["trimmed-incomplete-audit-line", OWN], ["incomplete-audit-line-pending", MONTH]]);
      expect(r.integrityWarnings.find((w) => w.file === MONTH)?.detail).toMatch(/; it will be removed when the library is opened read-write$/u);
      await l.close();
      const again = await open(await handle());
      expect(ownSaid(again)).toEqual([["trimmed-incomplete-audit-line", MONTH]]);
      expect(await Promise.all([OWN, MONTH, REASONS].map(isCut))).toEqual([true, true, true]);
      expect((await ownLog()).filter((e) => e.action === TRIMMED)).toHaveLength(1);
      expect(verifyChain(await ownLog())).toMatchObject({ ok: true });
    });
  }

  for (const by of [MONTH, REASONS]) {
    it(`lost at the cut of ${by}: what the comparison of the library's own log found is recorded by the next opening`, async () => {
      await withOwnLog();
      await cutLine(by);
      await forget({ id: "*" });
      const anchors = () => readFile(join(kit.tmp, "config", "audit-anchors.json"), "utf8");
      const then = [await ownLog(), await anchors()];
      const l = await handle();
      io.before = (what, path) => {
        if (what === "cut" && path === join(l.root, by)) void markOffline(l);
      };
      const r = await open(l);
      io.before = undefined;
      expect(l.mode).toBe("read-only");
      expect(await isCut(by)).toBe(true);
      expect([await ownLog(), await anchors()]).toEqual(then);
      expect(ownSaid(r).at(-1)).toEqual(["anchor-missing", undefined]);
      await l.close();
      await open(await handle());
      expect((await ownLog()).slice(then[0]!.length).map((e) => e.action)).toEqual(["audit.anchor-missing"]);
    });
  }

  it("an entry of the library's own log that fails as the library is lost is still said, and nothing else is cut there", async () => {
    await withOwnLog();
    for (const f of [OWN, REASONS]) await cutLine(f);
    const l = await handle();
    io.before = (what, path) => {
      if (what !== "append" || !isOwn(path)) return;
      void markOffline(l);
      throw new Error("the drive is gone");
    };
    const r = await open(l);
    io.before = undefined;
    expect(ownSaid(r)).toEqual([["trimmed-incomplete-audit-line", OWN], ["audit-append-failed-at-open", undefined]]);
    expect(await isCut(REASONS)).toBe(false);
  });

  it("lost, and the handle read-write again before the opening has ended: it still writes nothing, and takes no change", async () => {
    const { b, c } = await broken(2);
    const l = await handle();
    let away: Promise<void> | undefined;
    recovery.at = () => { away ??= markOffline(l); };
    look.markers = async () => {
      if (!away) return;
      await away;
      await markOnline(l);
    };
    const r = await open(l);
    look.markers = undefined;
    expect(l.mode).toBe("read-write");
    expect(await pendingMarkers(l.root)).toBe(1);
    for (const p of [b, c]) expect(await isCut(`${p.folder}/audit/0001.jsonl`)).toBe(false);
    expect(existsSync(join(l.root, ".tmp", "capture-other"))).toBe(true);
    await expect(r.createCollection(b.id, "x")).rejects.toBeInstanceOf(ReadOnlyLibraryError);
  });

  it("lost at the first of two recorded choices: the second stays recorded, and the next opening carries it out", async () => {
    const { a, b, c } = await broken(2);
    for (const i of await inspectMarkers(kit.lib.root, () => undefined)) {
      await recordResolve(kit.lib.root, i.marker!, { choice: "roll-back", status: "uncommitted", at: kit.clock.now.toISOString() });
    }
    const resolved = async () => {
      const of = await Promise.all((await readdir(join(kit.lib.root, "Projects"))).map((n) => readFile(join(kit.lib.root, "Projects", n, "audit", "0001.jsonl"), "utf8")));
      return of.join("").split('"action":"txn.resolve"').length - 1;
    };
    const l = await handle();
    io.before = (what) => {
      if (what === "append") void markOffline(l);
    };
    await open(l);
    io.before = undefined;
    expect(await resolved()).toBe(1);
    const left = await inspectMarkers(l.root, () => undefined);
    expect(left.map((i) => i.marker?.resolve?.choice)).toEqual(["roll-back"]);
    await l.close();
    await whole([a, b, c]);
    expect(await resolved()).toBe(2);
  });

  it("lost while leftovers are cleared: the temporary files beside the library's own files stay", async () => {
    await broken();
    const temp = join(kit.lib.root, `tags.json.tmp-${"0".repeat(16)}`);
    await writeFile(temp, "synthetic");
    // The copy of a replaced file whose change is gone: looked at before it is removed.
    const copy = join(kit.lib.root, ".tmp", `txn-${"0".repeat(8)}.orig-0`);
    await writeFile(copy, "synthetic");
    const l = await handle();
    look.leftover = () => void markOffline(l);
    await open(l);
    look.leftover = undefined;
    expect(l.mode).toBe("read-only");
    expect([existsSync(temp), existsSync(copy)]).toEqual([true, true]);
    await l.close();
    await open(await handle());
    expect([existsSync(temp), existsSync(copy)]).toEqual([false, false]);
  });

  it("lost at the first of several leftovers in the work folder: the others stay, for they may be another computer's by then", async () => {
    await broken();
    for (const n of ["capture-p", "capture-q", "capture-r"]) await mkdir(join(kit.lib.root, ".tmp", n), { recursive: true });
    const left = () => readdirSync(join(kit.lib.root, ".tmp")).filter((n) => n.startsWith("capture-")).length;
    expect(left()).toBe(4);
    const l = await handle();
    swept.after = () => void markOffline(l);
    await open(l);
    swept.after = undefined;
    expect(l.mode).toBe("read-only");
    expect(left()).toBe(3);
    await l.close();
    await open(await handle());
    expect(left()).toBe(0);
  });

  it("lost just after the kept warnings were written: each is said once", async () => {
    await broken();
    const l = await handle();
    kept.after = () => markOffline(l);
    const r = await open(l);
    expect(existsSync(join(l.root, "recovery-warnings.json"))).toBe(true);
    expect(r.integrityWarnings.filter((w) => w.kind === "rolled-back-incomplete-write")).toHaveLength(1);
  });

  it("lost in the hook of one project: the hook does not run for the next", async () => {
    await broken();
    const l = await handle();
    let ran = 0;
    projectHook = async () => { ran++; void markOffline(l); };
    await open(l);
    expect(ran).toBe(1);
  });

  it("lost before the interrupted change of an encrypted project is undone, and the handle read-write again later: unlocking adds nothing to its log, and the next opening undoes the change", async () => {
    kit = await makeKit("ao-fr1131-");
    const p = await makeProject(kit, PSEUDO_GOV, true, "A1");
    seams.crashAt = "before-audit";
    await expect(kit.repo.mutate(p.id, { action: "store", store: { identifiable: true, hasLocation: false } }, async (tx) => tx.writeFile(`${p.folder}/half.txt`, "half\n"))).rejects.toBeInstanceOf(SimulatedCrash);
    seams.crashAt = undefined;
    await kit.lib.close();
    kit.ring.clear();
    const l = await handle();
    const o = open(l);
    await markOffline(l);
    const r = await o;
    await markOnline(l);
    expect(l.mode).toBe("read-write");
    const then = await chainOf(p);
    await r.unlockProject(p.id, PASS); // as in a library that is open read-only: unlocked, and not recorded
    expect(r.isUnlocked(p.id)).toBe(true);
    expect(await chainOf(p)).toEqual(then);
    await l.close();
    kit.ring.clear();
    const again = await open(await handle());
    expect(await pendingMarkers(kit.lib.root)).toBe(0);
    expect(again.integrityWarnings.map((w) => w.kind)).toEqual(["rolled-back-incomplete-write"]);
    // An ordinary opening records the unlock as ever.
    await again.unlockProject(p.id, PASS);
    expect((await chainOf(p)).slice(then.length).map((e) => e.action)).toEqual(["key.unlock"]);
  });

  it("lost after an encrypted project was held back, and the handle read-write again later: it is unlocked as in a library open read-only, by passphrase and by a key carried over", async () => {
    kit = await makeKit("ao-fr1131-");
    const p = await makeProject(kit, PSEUDO_GOV, true, "A1");
    const keyId = p.encryption.keyId!;
    const carried = Buffer.from(kit.ring.get(keyId)!);
    await kit.lib.close();
    kit.ring.clear();
    await cutLine(`${p.folder}/audit/0001.jsonl`);
    const l = await handle();
    io.before = (what, path) => {
      if (what === "cut" && isLogOf(p, path)) throw new Error("simulated trim failure");
    };
    hook = async () => void markOffline(l);
    const r = await open(l);
    io.before = hook = undefined;
    await markOnline(l);
    expect(l.mode).toBe("read-write");
    const read = () => readFile(join(l.root, p.folder, "audit", "0001.jsonl"), "utf8");
    const then = await read();
    await r.unlockProject(p.id, PASS);
    expect(r.isUnlocked(p.id)).toBe(true);
    await r.lockProject(p.id);
    expect(r.isUnlocked(p.id)).toBe(false);
    await r.unlockProjectWithKey(p.id, keyId, carried);
    expect(r.isUnlocked(p.id)).toBe(true);
    expect(await read()).toBe(then);
  });

  it("a move's own opening leaves the cut lines at the library's root and says the two it looks at; the next ordinary opening removes all three (FR-1158)", async () => {
    await withOwnLog();
    for (const f of [OWN, MONTH, REASONS]) await cutLine(f);
    const l = await handle();
    const r = await openTestRepo(l, kit.ring, { clock: () => kit.clock.now, tz: "UTC", actor: "tester", scryptN: FAST, leaveAsCopied: true });
    expect(l.mode).toBe("read-write");
    // `isCut` answers true once the cut line is gone: all three are still there.
    expect(await Promise.all([OWN, MONTH, REASONS].map(isCut))).toEqual([false, false, false]);
    // (The log still ends in its cut line, so it is read as text here.)
    expect(await readFile(join(kit.lib.root, OWN), "utf8")).not.toContain(TRIMMED);
    const lines = r.integrityWarnings.filter((w) => w.projectId === "*" && /incomplete-audit-line/u.test(w.kind));
    expect(lines.map((w) => [w.kind, w.file])).toEqual([["incomplete-audit-line-pending", OWN], ["incomplete-audit-line-pending", MONTH]]);
    expect(lines.map((w) => w.detail)).toEqual([OWN, MONTH].map((f) => `${f} ended in an incomplete line of 5 byte(s) (an interrupted write); it will be removed when the library is opened read-write`));
    expect(ownSaid(r)).toEqual([["incomplete-audit-line-pending", OWN], ["incomplete-audit-line-pending", MONTH]]);
    await l.close();
    const again = await open(await handle());
    expect(ownSaid(again)).toEqual([["trimmed-incomplete-audit-line", OWN], ["trimmed-incomplete-audit-line", MONTH]]);
    expect(await Promise.all([OWN, MONTH, REASONS].map(isCut))).toEqual([true, true, true]);
    expect((await ownLog()).filter((e) => e.action === TRIMMED).map((e) => e.details?.file)).toEqual([OWN]);
    expect(verifyChain(await ownLog())).toMatchObject({ ok: true });
  });

  it("a move's own opening follows the handle too, and still tidies nothing (FR-1113)", async () => {
    await broken();
    const l = await handle();
    let calls = 0;
    await openTestRepo(l, kit.ring, { clock: () => (calls++, kit.clock.now), tz: "UTC", actor: "tester", scryptN: FAST, leaveAsCopied: true });
    await l.close();
    await kit.close();
    let between = 0;
    for (let at = 1; at <= calls; at++) {
      const { a, b, c } = await broken();
      // Two whole logs whose record is gone: each takes an entry about that; the cut one takes none.
      for (const p of [b]) {
        const log = join(kit.lib.root, p.folder, "audit", "0001.jsonl");
        await writeFile(log, (await readFile(log, "utf8")).replace('{"cut', ""));
      }
      await forget(a, b, c);
      const h = await handle();
      let n = 0;
      await openTestRepo(h, kit.ring, { clock: () => { if (++n === at) void markOffline(h); return kit.clock.now; }, tz: "UTC", actor: "tester", scryptN: FAST, leaveAsCopied: true });
      const [inA, inB] = await Promise.all([a, b].map(async (p) => (await chainOf(p)).some((e) => e.action === "audit.anchor-missing")));
      if (inA && !inB) between++;
      expect(await readFile(join(h.root, c.folder, "audit", "0001.jsonl"), "utf8")).toMatch(/\{"cut$/u);
      expect(existsSync(join(h.root, ".tmp", "capture-other"))).toBe(true);
      for (const x of libs.splice(0)) await x.close();
      await kit.close();
    }
    expect(between).toBeGreaterThan(0);
  });
});
