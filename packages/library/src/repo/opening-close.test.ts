/**
 * FR-1131: an opening that runs while its library is closed, or while its lock is lost and the heartbeat has seen it. A
 * computer that has just woken, whose heartbeat has not run yet, is not covered (FR-1151).
 */
import { AsyncResource } from "node:async_hooks";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { appendFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { verifyChain, type Project } from "@ao/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Deps } from "../deps.js";
import { FAST, auditEvents, makeKit, makeProject, walk, type Kit } from "../export/test-kit.js";
import { markOffline, markOnline, openLibrary, type Library } from "../library.js";
import { newAttentionId, readOutbox, writeOutbox } from "./attention.js";
import { CloseInsideChangeError, LibraryClosedError, ReadOnlyLibraryError } from "./errors.js";
import { importChange, onLibraryOpened, type Repo } from "./repo.js";
import { SimulatedCrash, openTestRepo, seams } from "./testing.js";
import { pendingMarkers } from "./txn.js";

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
vi.mock("./txn.js", async (orig) => {
  const m = await orig<typeof import("./txn.js")>();
  return {
    ...m,
    recoverTransactions: (...[root, anchorOf, leave, ...rest]: Parameters<typeof m.recoverTransactions>) =>
      m.recoverTransactions(root, anchorOf, (i) => { recovery.at?.(); return leave?.(i) ?? false; }, ...rest),
  };
});

const TRIMMED = "audit.trimmed-incomplete-line";
const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };
let hook: ((repo: Repo) => Promise<void>) | undefined;
onLibraryOpened(async (r) => hook?.(r));
let after: ((repo: Repo) => Promise<void>) | undefined;
onLibraryOpened(async (r) => after?.(r));

let kit: Kit;
const libs: Library[] = [];
afterEach(async () => {
  hook = after = undefined;
  io.before = recovery.at = undefined;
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
  const forget = async (...ps: Project[]) => {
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
