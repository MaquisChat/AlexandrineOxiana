/**
 * FR-967 (the owner's decision A7, R1170): on one Library handle, one repository at a time makes changes — its latest
 * opening that is not for checking only. When a later one opens, the earlier one begins no further change: it refuses
 * as it does after the library is closed (`LibraryClosedError`), and the change in its turn finishes. The later opening
 * reads and writes nothing until the earlier one's opening has ended and that change has finished.
 *
 * Before, each repository on a handle kept the head of every audit log as it read it at its own opening, so two of
 * them gave two events the same number, and the log no longer verified.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { verifyChain, type AuditEvent, type Project } from "@ao/core";
import { afterEach, describe, expect, it } from "vitest";
import type { Deps } from "../deps.js";
import { FAST, addSource, auditEvents, makeKit, makeProject, scratchFile, walk, type Kit } from "../export/test-kit.js";
import { markOffline, markOnline, openLibrary, type Library } from "../library.js";
import { reconnect } from "../reconnect.js";
import { GovernanceViolationError, LibraryClosedError, ReadOnlyLibraryError } from "./errors.js";
import { appendRefusalEvent, importChange, writeQueueTurn, type Repo } from "./repo.js";
import type { RepoOptions } from "./state.js";
import { SimulatedCrash, openTestRepo, sameRepository, seams, type InternalOptions } from "./testing.js";
import { pendingMarkers } from "./txn.js";

const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };
/** Encryption at rest required: an unencrypted project is refused, and the refusal goes to the library's own log. */
const NEEDS_ENCRYPTION = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: required
`;

let kit: Kit | undefined;
/** Lets go of every change a test still holds in its turn, before the kit closes (a close waits for that change). */
const letGo: Array<() => void> = [];
afterEach(async () => {
  seams.crashAt = undefined;
  for (const release of letGo.splice(0)) release();
  await kit?.close().catch(() => {});
  kit = undefined;
});

/** A smallest governed change: one change-log line and one audit event carrying `op`. */
const change = (repo: Repo, p: Project, op: string) =>
  importChange(repo, p.id, STORE, async (ops) => { ops.tx.record("project", p.id, { note: "" }, { note: op }); }, { op });

/** The outcome of `fn` as a promise: a refusal thrown on the spot (`assertWritable`) is a rejection like any other. */
const asked = <T>(fn: () => Promise<T>): Promise<T> => Promise.resolve().then(fn);

/** Another repository on the kit's handle (or on `lib`), opened as the kit opens its own; `kit.repo` stays as it is. */
const open = (k: Kit, over: RepoOptions & InternalOptions = {}, lib: Library = k.lib) =>
  openTestRepo(lib, k.ring, { clock: () => k.clock.now, tz: "UTC", actor: "tester", scryptN: FAST, ...over });

/** The project's audit events: numbered 1, 2, 3 … with no number twice, and their chain verifies. */
async function wholeChain(k: Kit, p: Project): Promise<AuditEvent[]> {
  const events = await auditEvents(k, p);
  expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
  expect(verifyChain(events)).toMatchObject({ ok: true });
  return events;
}
const opsOf = (events: AuditEvent[]) => events.map((e) => e.details?.op);

/**
 * A change held inside its turn of `repo`'s queue until `release`; `inside` resolves once it is there. `body` runs in
 * the turn once it is let go, before the change records its line. `stop` is the turn's own stop, once it is inside.
 */
function heldChange(repo: Repo, p: Project, op: string, body?: () => Promise<void>) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  letGo.push(release);
  let entered!: () => void;
  const inside = new Promise<void>((r) => (entered = r));
  let stop: AbortSignal | undefined;
  const done = importChange(repo, p.id, STORE, async (ops) => {
    stop = ops.tx.sourceStop();
    entered();
    await gate;
    await body?.();
    ops.tx.record("project", p.id, { note: "" }, { note: op });
  }, { op });
  return { done, inside, release, stop: () => stop };
}

/** Every file under the library with its bytes' digest (folders by name): equal snapshots mean nothing was written. */
async function snapshot(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const rel of (await walk(root)).sort()) {
    let digest = "dir";
    try {
      digest = createHash("sha256").update(await readFile(join(root, rel))).digest("hex");
    } catch {
      // a folder
    }
    out.push(`${rel} ${digest}`);
  }
  return out;
}

describe("FR-967: on one handle, the latest opening is the repository that makes changes", () => {
  it.each(["the later repository changes first", "the earlier repository is asked first"] as const)(
    "no two audit events get one number, and the earlier repository is refused as after a close (%s)",
    async (order) => {
      kit = await makeKit("ao-fr967-");
      const p = await makeProject(kit);
      const earlier = kit.repo;
      const later = await kit.reopen();
      const throughEarlier = () => asked(() => change(earlier, p, "test.earlier")).then(() => "changed", (e: unknown) => e);
      let outcome: unknown;
      if (order === "the earlier repository is asked first") outcome = await throughEarlier();
      await change(later, p, "test.later");
      if (order === "the later repository changes first") outcome = await throughEarlier();
      const events = await wholeChain(kit, p);
      expect(outcome).toBeInstanceOf(LibraryClosedError);
      expect(opsOf(events)).not.toContain("test.earlier");
      expect(opsOf(events)).toContain("test.later");
      expect(await later.verifyAudit(p.id)).toMatchObject({ ok: true });
      expect(await pendingMarkers(kit.lib.root)).toBe(0);
    },
  );

  it("the library's own log: a refused creation through the earlier repository is not recorded a second time under number 1", async () => {
    kit = await makeKit("ao-fr967-library-log-");
    const earlier = kit.repo;
    const later = await kit.reopen();
    await expect(later.createProject({ name: "Secret study", governanceYaml: NEEDS_ENCRYPTION, encryption: { enabled: false } })).rejects.toBeInstanceOf(GovernanceViolationError);
    const outcome = await earlier.createProject({ name: "Other study", governanceYaml: NEEDS_ENCRYPTION, encryption: { enabled: false } }).then(() => "created", (e: unknown) => e);
    const { events, verify } = await later.libraryAudit();
    expect(events.map((e) => e.seq)).toEqual([1]);
    expect(verify.ok).toBe(true);
    expect(events[0]!.details).toMatchObject({ op: "project.create", name: "Secret study" });
    expect(outcome).toBeInstanceOf(LibraryClosedError);
    expect(await later.verifyLibraryAudit()).toMatchObject({ ok: true });
  });

  it("a later opening waits for the change in the earlier repository's turn; a change waiting behind that one never begins", async () => {
    kit = await makeKit("ao-fr967-turn-");
    const p = await makeProject(kit);
    const first = kit.repo;
    const held = heldChange(first, p, "test.held");
    await held.inside;
    // Asked after the turn began, still waiting for its own turn when the later repository is opened.
    const queued = importChange(first, p.id, STORE, async () => undefined, { op: "test.queued" }).then(() => "ran", (e: unknown) => e);
    const later = kit.reopen();
    // The bound is the time an opening that does NOT wait would need (well under it on a library this small).
    const early = await Promise.race([later.then(() => "opened"), new Promise<string>((r) => setTimeout(() => r("waiting"), 300))]);
    expect(early).toBe("waiting");
    held.release();
    await held.done;
    const second = await later;
    expect(await queued).toBeInstanceOf(LibraryClosedError);
    expect(second.integrityWarnings).toEqual([]);
    await change(second, p, "test.after");
    const ops = opsOf(await wholeChain(kit, p));
    expect(ops).toContain("test.held");
    expect(ops).toContain("test.after");
    expect(ops).not.toContain("test.queued");
    expect(await second.verifyAudit(p.id)).toMatchObject({ ok: true });
    expect(await pendingMarkers(kit.lib.root)).toBe(0);
  });

  it("the change in the earlier repository's turn is asked to end as a close asks it — its stop carries LibraryClosedError — and still finishes", async () => {
    kit = await makeKit("ao-fr967-asked-");
    const p = await makeProject(kit);
    const held = heldChange(kit.repo, p, "test.held");
    await held.inside;
    // The turn's own stop (FR-780): once it is aborted, a copy in the change whose source has stopped answering is
    // given up after the stall limit, so the later opening does not wait for it for ever. A change that answers is not cut.
    expect(held.stop()).toBeDefined();
    expect(held.stop()!.aborted).toBe(false);
    const later = kit.reopen();
    expect(held.stop()!.aborted).toBe(true);
    expect(held.stop()!.reason).toBeInstanceOf(LibraryClosedError);
    held.release();
    await held.done;
    await change(await later, p, "test.after");
    const ops = opsOf(await wholeChain(kit, p));
    expect(ops).toContain("test.held");
    expect(ops).toContain("test.after");
  });

  it("the earlier repository refuses from the moment a later opening is asked for, not only once that opening has ended", async () => {
    kit = await makeKit("ao-fr967-at-once-refused-");
    const p = await makeProject(kit);
    const first = kit.repo;
    const later = kit.reopen();
    // The same step: nothing has been awaited since the later opening was asked for.
    expect(() => { change(first, p, "test.first").catch(() => {}); }).toThrow(LibraryClosedError);
    await change(await later, p, "test.later");
    const ops = opsOf(await wholeChain(kit, p));
    expect(ops).toContain("test.later");
    expect(ops).not.toContain("test.first");
  });

  it("a later opening still waiting when the library is closed is refused: it does nothing in a library whose lock is given back", async () => {
    kit = await makeKit("ao-fr967-closed-waiting-");
    const k = kit;
    const p = await makeProject(kit);
    const root = kit.lib.root;
    const before = opsOf(await auditEvents(kit, p));
    // A change in another project, cut off before its audit entry: an opening that writes rolls it back.
    const cut = await makeProject(kit, undefined, false, "Cut off");
    const cutProject = async () => (await snapshot(root)).filter((f) => f.startsWith(`${cut.folder}/`));
    const whole = await cutProject();
    seams.crashAt = "before-audit";
    await expect(change(kit.repo, cut, "test.cut")).rejects.toBeInstanceOf(SimulatedCrash);
    seams.crashAt = undefined;
    const halfWritten = await cutProject();
    expect(halfWritten).not.toEqual(whole);
    const held = heldChange(kit.repo, p, "test.held");
    await held.inside;
    // As the capture of another computer that has the library by then: an opening that writes sweeps such a folder.
    const planted = join(root, ".tmp", "capture-other");
    await mkdir(planted, { recursive: true });
    await writeFile(join(planted, "page.html"), "<p>synthetic</p>");
    const there = () => stat(join(planted, "page.html")).then(() => true, () => false);
    const outcome = kit.reopen().then(() => "opened", (e: unknown) => e);
    const closed = kit.lib.close();
    held.release();
    await held.done;
    await closed;
    const ended = await outcome;
    expect(await there()).toBe(true);
    expect(await pendingMarkers(root)).toBe(1);
    expect(await cutProject()).toEqual(halfWritten);
    expect(ended).toBeInstanceOf(LibraryClosedError);
    expect(opsOf(await wholeChain(kit, p))).toEqual([...before, "test.held"]);

    const deps: Deps = { clock: () => k.clock.now, deviceId: "dev-A", hostname: "host-A", pid: process.pid, isPidAlive: () => true, appConfigDir: join(k.tmp, "config"), settleMs: 0, setInterval: () => ({}), clearInterval: () => {} };
    const again = await openLibrary(root, deps);
    try {
      expect(again.mode).toBe("read-write");
      const repo = await open(kit, {}, again);
      expect(repo.integrityWarnings.map((w) => [w.kind, w.projectId])).toEqual([["rolled-back-incomplete-write", cut.id]]);
      expect(await pendingMarkers(root)).toBe(0);
      expect(await cutProject()).toEqual(whole);
      expect(await there()).toBe(false);
      await change(repo, p, "test.after");
      expect(opsOf(await wholeChain(kit, p))).toEqual([...before, "test.held", "test.after"]);
    } finally {
      await again.close();
    }
  });

  it("an opening refused because the library was closed lets the openings behind it go on: each is refused too, and none waits for ever", async () => {
    kit = await makeKit("ao-fr967-closed-line-");
    const k = kit;
    const p = await makeProject(kit);
    const held = heldChange(kit.repo, p, "test.held");
    await held.inside;
    const outcome = (o: Promise<unknown>) => o.then(() => "opened", (e: unknown) => e);
    const waiting = [outcome(open(k)), outcome(open(k))];
    const closed = kit.lib.close().then(() => "closed");
    waiting.push(outcome(open(k)));
    held.release();
    await held.done;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<string>((r) => (timer = setTimeout(() => r("still waiting"), 3000)));
    const ended = await Promise.all([...waiting, closed].map((o) => Promise.race([o, bound])));
    clearTimeout(timer);
    expect(ended).toEqual([expect.any(LibraryClosedError), expect.any(LibraryClosedError), expect.any(LibraryClosedError), "closed"]);
  });

  it("an opening for checking only (noHeal) is not refused on a closed handle, and writes nothing there", async () => {
    kit = await makeKit("ao-fr967-closed-check-");
    const p = await makeProject(kit);
    const root = kit.lib.root;
    await kit.lib.close();
    const planted = join(root, ".tmp", "capture-other");
    await mkdir(planted, { recursive: true });
    await writeFile(join(planted, "page.html"), "<p>synthetic</p>");
    const before = await snapshot(root);
    const check = await open(kit, { noHeal: true });
    expect(check.integrityWarnings).toEqual([]);
    expect(check.getProject(p.id).id).toBe(p.id);
    expect(await snapshot(root)).toEqual(before);
  });

  it("an opening for checking only (noHeal) takes nothing over and is not taken over; nor does an opening on a copy of the handle", async () => {
    kit = await makeKit("ao-fr967-check-");
    const p = await makeProject(kit);
    const writer = kit.repo;
    const check = await open(kit, { noHeal: true });
    // A copy of the handle object is another key: a repository on it is not a later opening of this handle.
    await open(kit, {}, { ...kit.lib, mode: "read-only", readOnlyReason: "locked-by-other-device" });
    await change(writer, p, "test.still-writer");
    await expect(asked(() => change(check, p, "test.check"))).rejects.toBeInstanceOf(ReadOnlyLibraryError);
    // A later full opening takes over from the writer only: the check-only repository's reads in its queue still answer.
    const later = await kit.reopen();
    expect(await check.verifyAudit(p.id)).toMatchObject({ ok: true });
    await change(later, p, "test.later");
    const ops = opsOf(await wholeChain(kit, p));
    expect(ops).toContain("test.still-writer");
    expect(ops).toContain("test.later");
    expect(ops).not.toContain("test.check");
  });

  it("the service's order — reconnect, then a repository on the handle it returns — records one reconnect, and the project goes on", async () => {
    kit = await makeKit("ao-fr967-reconnect-");
    const p = await makeProject(kit);
    await addSource(kit, p, { title: "Harbour ledger" });
    const k = kit;
    const deps: Deps = { clock: () => k.clock.now, deviceId: "dev-A", hostname: "host-A", pid: process.pid, isPidAlive: () => true, appConfigDir: join(k.tmp, "config"), settleMs: 0, setInterval: () => ({}), clearInterval: () => {} };
    await kit.lib.close();
    const r = await reconnect(kit.lib.root, kit.lib.id, deps, { keyRing: kit.ring });
    try {
      expect(r.library.mode).toBe("read-write");
      // As `State.adopt` does after `POST /libraries/reconnect`: a second repository on the handle reconnect opened one on.
      const repo = await open(kit, {}, r.library);
      expect(repo.integrityWarnings).toEqual([]);
      await change(repo, p, "test.after-reconnect");
      const events = await wholeChain(kit, p);
      expect(events.filter((e) => e.action === "library.reconnect")).toHaveLength(1);
      expect(opsOf(events).at(-1)).toBe("test.after-reconnect");
      expect(await repo.verifyAudit(p.id)).toMatchObject({ ok: true });
    } finally {
      await r.library.close();
    }
  });

  it("an opening asked from inside the earlier repository's own change is refused at once; that repository goes on", async () => {
    kit = await makeKit("ao-fr967-inside-");
    const p = await makeProject(kit);
    const k = kit;
    const first = kit.repo;
    const r = await importChange(first, p.id, STORE, async () => k.reopen().then(() => "opened", (e: unknown) => e), { op: "test.inside" });
    expect(r).toBeInstanceOf(TypeError);
    expect(kit.repo).toBe(first);
    await change(first, p, "test.goes-on");
    const ops = opsOf(await wholeChain(kit, p));
    expect(ops).toContain("test.inside");
    expect(ops).toContain("test.goes-on");
  });

  it("an opening asked from inside a change is refused also while another opening already waits for that change", async () => {
    kit = await makeKit("ao-fr967-inside-waiting-");
    const p = await makeProject(kit);
    const k = kit;
    const first = kit.repo;
    // The third opening would wait for the second, the second for this change, and this change for the third.
    let third: unknown;
    const held = heldChange(first, p, "test.held", async () => {
      third = await open(k).then(() => "opened", (e: unknown) => e);
    });
    await held.inside;
    const waiting = kit.reopen();
    held.release();
    await held.done;
    const second = await waiting;
    expect(third).toBeInstanceOf(TypeError);
    await change(second, p, "test.after");
    const ops = opsOf(await wholeChain(kit, p));
    expect(ops).toContain("test.held");
    expect(ops).toContain("test.after");
  });

  // The refusal is only for an opening that would wait for the change that asks for it. The four below are let through.
  it("an opening for checking only, asked from inside a change, is not refused: it waits for nothing", async () => {
    kit = await makeKit("ao-fr967-inside-check-");
    const p = await makeProject(kit);
    const k = kit;
    const first = kit.repo;
    const r = await importChange(first, p.id, STORE, async () => open(k, { noHeal: true }).then(() => "opened", (e: unknown) => e), { op: "test.inside" });
    expect(r).toBe("opened");
    await change(first, p, "test.goes-on");
    const ops = opsOf(await wholeChain(kit, p));
    expect(ops).toContain("test.inside");
    expect(ops).toContain("test.goes-on");
  });

  it("an opening on another library's handle, asked from inside a change, is not refused", async () => {
    kit = await makeKit("ao-fr967-inside-other-");
    const p = await makeProject(kit);
    const other = await makeKit("ao-fr967-inside-other-b-");
    try {
      const q = await makeProject(other);
      const r = await importChange(kit.repo, p.id, STORE, async () => other.reopen().then(() => "opened", (e: unknown) => e), { op: "test.inside" });
      expect(r).toBe("opened");
      await change(other.repo, q, "test.other");
      expect(opsOf(await wholeChain(other, q))).toContain("test.other");
      expect(opsOf(await wholeChain(kit, p))).toContain("test.inside");
    } finally {
      await other.close().catch(() => {});
    }
  });

  it("an opening asked from a turn of a check-only repository is not refused: no opening waits for that repository", async () => {
    kit = await makeKit("ao-fr967-check-turn-");
    const p = await makeProject(kit);
    const k = kit;
    const check = await open(kit, { noHeal: true });
    const r = await writeQueueTurn(check)(() => k.reopen().then(() => "opened", (e: unknown) => e));
    expect(r).toBe("opened");
    await change(kit.repo, p, "test.later");
    expect(opsOf(await wholeChain(kit, p))).toContain("test.later");
  });

  it("an opening asked by a callback that only carries the context of a change that has ended is not refused", async () => {
    kit = await makeKit("ao-fr967-ended-");
    const p = await makeProject(kit);
    const k = kit;
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    let outcome!: Promise<unknown>;
    await importChange(kit.repo, p.id, STORE, async () => {
      // Set up inside the change and run after it: the callback still carries the change's turn of the queue.
      outcome = gate.then(() => k.reopen()).then(() => "opened", (e: unknown) => e);
    }, { op: "test.before" });
    go();
    expect(await outcome).toBe("opened");
    await change(kit.repo, p, "test.after");
    const ops = opsOf(await wholeChain(kit, p));
    expect(ops).toContain("test.before");
    expect(ops).toContain("test.after");
  });

  it("a later opening that fails still leaves the earlier repository stopped; the next opening goes on", async () => {
    kit = await makeKit("ao-fr967-failed-");
    const p = await makeProject(kit);
    const first = kit.repo;
    await expect(kit.reopen({ clock: () => { throw new Error("no clock"); } })).rejects.toThrow("no clock");
    expect(kit.repo).toBe(first);
    await expect(asked(() => change(first, p, "test.first"))).rejects.toBeInstanceOf(LibraryClosedError);
    const third = await kit.reopen();
    expect(third.integrityWarnings).toEqual([]);
    await change(third, p, "test.third");
    const ops = opsOf(await wholeChain(kit, p));
    expect(ops).toContain("test.third");
    expect(ops).not.toContain("test.first");
  });

  it("openings asked at once line up: each begins when the one before it has ended, and only the last makes changes", async () => {
    kit = await makeKit("ao-fr967-at-once-");
    const p = await makeProject(kit);
    const k = kit;
    // A writable opening reads its clock (for the library's log, and once for each project): `order` holds each reading
    // by the opening's name, and the moment each opening ended.
    const order: string[] = [];
    const opening = (name: string) => {
      const o = open(k, { clock: () => (order.push(name), k.clock.now) });
      void o.then(() => order.push(`${name} opened`), () => {});
      return o;
    };
    const [a, b, c] = await Promise.all([opening("a"), opening("b"), opening("c")]);
    expect(order.indexOf("a")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("a opened")).toBeLessThan(order.indexOf("b"));
    expect(order.indexOf("b opened")).toBeLessThan(order.indexOf("c"));
    for (const [repo, op] of [[kit.repo, "test.first"], [a, "test.a"], [b, "test.b"]] as const) {
      await expect(asked(() => change(repo, p, op)), op).rejects.toBeInstanceOf(LibraryClosedError);
    }
    expect(c.integrityWarnings).toEqual([]);
    await change(c, p, "test.c");
    const ops = opsOf(await wholeChain(kit, p));
    expect(ops.filter((op) => typeof op === "string" && op.startsWith("test."))).toEqual(["test.c"]);
    expect(await c.verifyAudit(p.id)).toMatchObject({ ok: true });
  });

  it("the handle's mode at the opening does not matter: a repository opened while the handle is read-only takes over too", async () => {
    kit = await makeKit("ao-fr967-mode-");
    const p = await makeProject(kit);
    const earlier = kit.repo;
    await markOffline(kit.lib);
    expect(kit.lib.mode).toBe("read-only");
    const later = await kit.reopen();
    await markOnline(kit.lib);
    expect(kit.lib.mode).toBe("read-write");
    // The handle writes again: were both still repositories of it, each would number the next event from its own head.
    await expect(asked(() => change(earlier, p, "test.earlier"))).rejects.toBeInstanceOf(LibraryClosedError);
    await change(later, p, "test.later");
    const ops = opsOf(await wholeChain(kit, p));
    expect(ops).toContain("test.later");
    expect(ops).not.toContain("test.earlier");
  });

  it("each family of write through the earlier repository refuses with LibraryClosedError and leaves no file and no marker", async () => {
    kit = await makeKit("ao-fr967-families-");
    const k = kit;
    const p = await makeProject(kit);
    const sf = await addSource(kit, p, { title: "Harbour ledger" });
    const pdf = await scratchFile(kit, "late.pdf", "%PDF-1.7\nlate\n%%EOF\n");
    const repo = kit.repo;
    const root = kit.lib.root;
    const { sha256: governanceSha } = await repo.getGovernance(p.id);
    await kit.reopen();
    const before = await snapshot(root);

    const draft = { projectIds: [p.id], type: "article-journal" as const, title: { variants: [{ lang: "en", kind: "original" as const, value: "Late" }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" as const }, collectionIds: [], tagIds: [], participantIds: [] };
    const provenance = { captureMethod: "manual_upload" as const, capturedAt: kit.clock.now.toISOString(), tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "public" as const, basis: "test" }, identifiable: false };
    // The families of `closed-library.test.ts`: the earlier repository refuses each as a closed library does.
    const writes: Array<[string, () => Promise<unknown>]> = [
      ["a new source, with a review entry", () => repo.createSource(p.id, draft, [{ path: pdf, role: "original", handling: "copy" }], { provenance, reviewItem: { fields: { title: "Late" }, reasons: ["check"] } })],
      ["a record's fields", () => repo.updateSource(p.id, sf.source.id, { title: { variants: [{ lang: "en", kind: "original", value: "Changed" }] } })],
      ["an import's own change", () => importChange(repo, p.id, STORE, async () => undefined, { op: "test.late" })],
      ["an annotation", () => repo.createAnnotation(p.id, sf.source.id, { kind: "note", anchors: [], body: "late note" } as never)],
      ["a collection", () => repo.createCollection(p.id, "Late")],
      ["the project's rules", () => repo.setGovernance(p.id, "identifiability:\n  containsIdentifiable: false\n", { baseSha256: governanceSha, reason: "late" })],
      ["a refusal's audit entry", () => appendRefusalEvent(repo, p.id, "capture", "late", {})],
      ["a watched folder's register", () => repo.recordWatchedFiles(p.id, "w1", [{ key: "k", file: "a.pdf", sourceId: sf.source.id, sha256: "0".repeat(64), size: 1, mtimeNs: "1", state: "in-library", at: k.clock.now.toISOString() }])],
      ["a recovery warning's dismissal", () => repo.dismissRecoveryWarning("none")],
      ["a new project", () => repo.createProject({ name: "Late project", governanceYaml: "identifiability:\n  containsIdentifiable: false\n", encryption: { enabled: false } })],
    ];
    for (const [what, write] of writes) {
      await expect(asked(write), what).rejects.toBeInstanceOf(LibraryClosedError);
    }
    expect(await snapshot(root)).toEqual(before);
    expect(await pendingMarkers(root)).toBe(0);
  });
});

describe("FR-967: a second way in to the same repository (tests only)", () => {
  it("is one repository: changes through either way are numbered in one row", async () => {
    kit = await makeKit("ao-fr967-same-");
    const p = await makeProject(kit);
    const other = sameRepository(kit.repo);
    expect(other).not.toBe(kit.repo);
    await change(other, p, "test.other");
    await change(kit.repo, p, "test.first");
    await Promise.all([change(other, p, "test.other-again"), change(kit.repo, p, "test.first-again")]);
    const ops = opsOf(await wholeChain(kit, p));
    expect(ops.filter((op) => typeof op === "string" && op.startsWith("test.")).sort()).toEqual(["test.first", "test.first-again", "test.other", "test.other-again"]);
    expect(await other.verifyAudit(p.id)).toMatchObject({ ok: true });
  });

  it("is refused outside NODE_ENV=test", async () => {
    kit = await makeKit("ao-fr967-same-env-");
    const repo = kit.repo;
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      expect(() => sameRepository(repo)).toThrow(/NODE_ENV=test/);
    } finally {
      if (env === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = env;
    }
  });
});
