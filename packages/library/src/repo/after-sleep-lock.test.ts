/** FR-1151: the lock after a sleep, and a computer that sleeps inside a single step of its work. "A" sleeps, "B" takes over. */
import { existsSync, readdirSync, readFileSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { markOffline, markOnline, openLibrary } from "../library.js";
import { importChange } from "./repo.js";
import { SimulatedCrash, seams } from "./testing.js";
import { NO_ANSWER, PASS, REFUSED, SOON, STORE, at, byHand, cleanUp, computer, deps, gate, holdAt, holder, lockFile, lockOfB, log, markers, note, openLib, openRepoOn, root, said, silent, sleep10, soon, start, text, w, wait, wall, type Call } from "./sleep-test-kit.js";

afterEach(cleanUp);

const lockTmp = (e: Call) => e.name === "open" && e.path.startsWith(`${lockFile()}.tmp-`);

describe("taking, renewing and giving back the lock", () => {
  it("a heartbeat hangs in its reading as the computer falls asleep: the next change ends", async () => {
    const p = await start(); const A = await computer("A", SOON);
    const go = gate(); w.before = (e) => (e.path === lockFile() ? go.at : undefined);
    void w.ticks.get("A")!(); await sleep10();
    const r = await soon(said(note(A.repo, p, "A"))); w.before = undefined; go.go();
    expect(r).toMatch(/^ReadOnlyLibraryError:/);
  });
  it("the check after waking writes slowly while B opens: not both hold it", async () => {
    const p = await start(); const A = await computer("A"); await sleep10();
    const h = holdAt(lockTmp);
    const o = said(note(A.repo, p, "A")); await h.there;
    const B = await computer("B"); const b1 = await said(note(B.repo, p, "B"));
    h.go(); const a = await o; const b2 = await said(note(B.repo, p, "B2"));
    expect({ both: a === "saved" && b2 === "saved", ok: (await log(p)).ok }).toEqual({ both: false, ok: true }); expect(b1).toBe("saved");
  });
  it("the opener stands still between its judging and its writing, A wakes and works: not both hold it", async () => {
    const p = await start(); const A = await computer("A"); await sleep10();
    const h = holdAt(lockTmp);
    const ob = computer("B").then((B) => B, (e) => e as Error); await h.there;
    expect(await said(note(A.repo, p, "A1"))).toBe("saved");
    h.go(); const B = await ob;
    if (B instanceof Error) return; // refused: good
    const b = await said(note(B.repo, p, "B1")); const a = await said(note(A.repo, p, "A2"));
    expect({ both: a === "saved" && b === "saved", ok: (await log(p)).ok }).toEqual({ both: false, ok: true });
  });
  // Known and accepted (the coordinator's ruling 4 of 26 December 2026): one call lies between the look and the removal.
  it("asleep in a close, between reading the lock and removing it: the other's lock goes, and its next heartbeat writes it anew", async () => {
    await start(); const A = await computer("A");
    const h = holdAt((e) => e.name === "unlink" && e.path === lockFile());
    const c = A.lib.close(); await h.there; await sleep10(); const B = await computer("B"); h.go(); await c;
    expect(holder()).toBe("none");
    await w.ticks.get("B")!();
    expect([holder(), B.lib.mode]).toEqual(["dev-B", "read-write"]);
  });
  // FR-1199 (3): a removal still with the drive would take away the lock of this computer's next opening.
  it("a close stands still in its removal of the lock while this computer opens the library again: the opening waits, and its lock stays", async () => {
    await start(); const A = await computer("A");
    const h = holdAt((e) => e.name === "unlink" && e.path === lockFile());
    const c = A.lib.close(); await h.there;
    const o = openLib("A"); const early = await Promise.race([o.then((l) => l.mode), wait(150).then(() => "waits")]);
    h.go(); await c; const lib = await o;
    expect([early, holder(), lib.mode]).toEqual(["waits", "dev-A", "read-write"]);
    await w.ticks.get("A")!();
    expect([holder(), lib.mode]).toEqual(["dev-A", "read-write"]);
  });
  // FR-1199 (3): the folder is told by where it really is, so another spelling of it (a link) waits for the same removal.
  it("a close stands still in its removal of the lock while this computer opens the library through a link to its folder: the opening waits, and its lock stays", async () => {
    await start(); const A = await computer("A");
    const link = join(w.kit.tmp, "link-to-library"); symlinkSync(root(), link);
    const h = holdAt((e) => e.name === "unlink" && e.path === lockFile());
    const c = A.lib.close(); await h.there;
    const o = openLibrary(link, deps("A"), {}).then((l) => (w.libs.push(l), l));
    const early = await Promise.race([o.then((l) => l.mode), wait(150).then(() => "waits")]);
    h.go(); await c; const lib = await o;
    expect([early, holder(), lib.mode]).toEqual(["waits", "dev-A", "read-write"]);
  });
  it("a check given up writes nothing later", async () => {
    const p = await start(); const A = await computer("A", SOON); await sleep10();
    const h = holdAt(lockTmp);
    expect(await soon(said(note(A.repo, p, "A")))).toBe(NO_ANSWER);
    await wait(100); await computer("B"); h.go(); await wait(100);
    expect(holder()).toBe("dev-B");
  });
  it("a heartbeat finds another's lock directly before it writes its own: lost at once", async () => {
    await start(); const A = await computer("A");
    const h = holdAt(lockTmp); const t = w.ticks.get("A")!(); await h.there; lockOfB(); h.go(); await t;
    expect([A.lib.mode, A.lib.lockedBy, holder()]).toEqual(["read-only", "host-B", "dev-B"]);
  });
  it("an opening whose lock changes under it both times names who is there, not this computer", async () => {
    await start();
    const old = () => { lockOfB(); const t = new Date(Date.now() - 600_000); utimesSync(lockFile(), t, t); };
    old(); w.kit.clock.now = new Date(w.kit.clock.now.getTime() + 600_000);
    let n = 0;
    w.before = (e) => {
      if (!lockTmp(e)) return;
      if (n++ === 0) writeFileSync(lockFile(), readFileSync(lockFile(), "utf8").replaceAll("-B", "-C")), utimesSync(lockFile(), new Date(Date.now() - 600_000), new Date(Date.now() - 600_000));
      else lockOfB();
    };
    const lib = await openLib("A");
    expect([n, lib.mode, lib.lockedBy, holder()]).toEqual([2, "read-only", "host-B", "dev-B"]);
  });
  it("awake, the lock cannot be written for two minutes, then again: still writable, as today", async () => {
    const p = await start(); const A = await computer("A");
    w.before = (e) => { if (lockTmp(e)) throw Object.assign(new Error("io"), { code: "EIO" }); };
    for (let i = 0; i < 4; i++) { w.kit.clock.now = new Date(w.kit.clock.now.getTime() + 30_000); await w.ticks.get("A")!(); }
    w.before = undefined; w.kit.clock.now = new Date(w.kit.clock.now.getTime() + 30_000); await w.ticks.get("A")!();
    expect([A.lib.mode, await said(note(A.repo, p, "A"))]).toEqual(["read-write", "saved"]);
  });
  it("nobody took it; the drive answers a little too late after waking: writable again once it answers (as today)", async () => {
    const p = await start(); const A = await computer("A", SOON); await sleep10();
    const go = gate(); w.before = (e) => (e.path === lockFile() ? go.at : undefined);
    void said(note(A.repo, p, "first")); const t = w.ticks.get("A")!(); await new Promise((r) => setTimeout(r, 400));
    w.before = undefined; go.go(); await t; await w.ticks.get("A")!();
    expect([A.lib.mode, await said(note(A.repo, p, "second"))]).toEqual(["read-write", "saved"]);
  });
  it("silent in the middle of a change: refused, the handle is given up, the next opening undoes it", async () => {
    const p = await start(); const f = `${p.folder}/Sources/lines.jsonl`; const A = await computer("A", SOON);
    const there = gate(), go = gate(), hush = gate();
    const o = said(A.repo.mutate(p.id, STORE, async (tx) => { await tx.appendLine(f, "A1"); there.go(); await go.at; await tx.appendLine(f, "A2"); }));
    await there.at; await sleep10(); w.before = (e) => (e.path === lockFile() ? hush.at : undefined); go.go();
    const a = await o; w.before = undefined; hush.go();
    expect([a, A.lib.mode]).toEqual([REFUSED, "read-only"]);
    await A.lib.close(); const C = await computer("C");
    expect([existsSync(join(root(), f)), await said(note(C.repo, p, "c")), (await log(p)).ok]).toEqual([false, "saved", true]);
  });
  it("a second program of the same computer takes the lock of the program that slept, which then writes nothing", async () => {
    const p = await start(); const A = await computer("A"); await sleep10();
    const lib = await openLib("A", { pid: process.pid + 1 });
    expect([lib.mode, await said(note(A.repo, p, "A")), A.lib.mode]).toEqual(["read-write", REFUSED, "read-only"]);
  });
  it("twenty changes waiting share one check, and all are saved", async () => {
    const p = await start(); const A = await computer("A"); await sleep10();
    let n = 0; w.before = (e) => { if (e.name === "readFile" && e.path === lockFile()) n++; };
    const r = await Promise.all(Array.from({ length: 20 }, (_, i) => said(note(A.repo, p, String(i)))));
    expect([new Set(r).size, r[0], (await log(p)).ok]).toEqual([1, "saved", true]);
    expect(n).toBeLessThanOrEqual(3); // looked at, looked at again directly before the new one goes to its place, and after
  });
  it("FR-1068: after waking, the lock file is half there: refused, not lost, not touched; whole again, the next change is saved", async () => {
    const p = await start(); const A = await computer("A"); await sleep10();
    const own = readFileSync(lockFile(), "utf8"); const half = own.slice(0, 30);
    writeFileSync(lockFile(), half); utimesSync(lockFile(), new Date(Date.now() - 1_000), new Date(Date.now() - 1_000));
    const first = await said(note(A.repo, p, "a"));
    expect(first).toMatch(/^ReadOnlyLibraryError:/);
    expect([A.lib.mode, w.lost, readFileSync(lockFile(), "utf8")]).toEqual(["read-write", [], half]);
    writeFileSync(lockFile(), own);
    expect([await said(note(A.repo, p, "b")), (await log(p)).ok]).toEqual(["saved", true]);
  });
  it("the wall clock set back alone: saved", async () => {
    const p = await start(); const A = await computer("A"); w.kit.clock.now = new Date(w.kit.clock.now.getTime() - 3_600_000);
    expect([await said(note(A.repo, p, "A")), A.lib.mode]).toEqual(["saved", "read-write"]);
  });
  it("by turns: A, B, A again; the one that lost it is refused, the log holds", async () => {
    const p = await start(); const A = await computer("A"); await note(A.repo, p, "a"); await sleep10();
    const B = await computer("B"); await note(B.repo, p, "b");
    expect(await said(note(A.repo, p, "x"))).toBe(REFUSED); await A.lib.close();
    await sleep10(); const A2 = await computer("A"); await note(A2.repo, p, "a2");
    expect([await said(note(B.repo, p, "y")), (await log(p)).ok]).toEqual([REFUSED, true]);
  });
});

describe("asleep inside a step", () => {
  it("A's undo stands still while it puts a kept copy back: B's file stands", async () => {
    const p = await start(); const f = `${p.folder}/Sources/x.txt`; const A = await computer("A");
    await A.repo.mutate(p.id, STORE, async (tx) => tx.writeFile(f, "first"));
    let failed = false; const there = gate(), go = gate(); let on = true;
    w.before = (e) => { if (failed && on && e.name === "open" && e.path.includes("x.txt.tmp-")) { on = false; there.go(); return go.at; } };
    const o = said(A.repo.mutate(p.id, STORE, async (tx) => { await tx.writeFile(f, "A's"); failed = true; throw new Error("later"); }));
    await there.at; await sleep10();
    const B = await computer("B"); await B.repo.mutate(p.id, STORE, async (tx) => tx.writeFile(f, "B's"));
    go.go(); await o;
    expect(readFileSync(join(root(), f), "utf8")).toBe("B's");
  });
  it("A's undo stands still while it reads a made file: B's file stands", async () => {
    const p = await start(); const f = `${p.folder}/Sources/x.txt`; const A = await computer("A");
    let failed = false; const there = gate(), go = gate(); let on = true;
    w.before = (e) => { if (failed && on && e.name === "rm" && e.path.endsWith("x.txt")) { on = false; there.go(); return go.at; } if (failed && on && e.name === "readFile" && e.path.endsWith("x.txt")) { on = false; there.go(); return go.at; } };
    const o = said(A.repo.mutate(p.id, STORE, async (tx) => { await tx.writeFile(f, "A's"); failed = true; throw new Error("later"); }));
    await there.at; await sleep10();
    const B = await computer("B"); await B.repo.mutate(p.id, STORE, async (tx) => tx.writeFile(f, "B's"));
    go.go(); await o;
    expect(text(f)).toBe("B's");
  });
  it("a folder found made by B: A does not write its note of the change again", async () => {
    const p = await start(); const f = `${p.folder}/Sources/lines.jsonl`; const A = await computer("A");
    const there = gate(), go = gate(); let on = true;
    seams.beforeMkdir = async (abs) => { if (on && abs.endsWith("new")) { on = false; there.go(); await go.at; } };
    const o = said(A.repo.mutate(p.id, STORE, async (tx) => { await tx.appendLine(f, "A1"); await tx.mkdir(`${p.folder}/Sources/new`); await tx.appendLine(f, "A2"); }));
    await there.at; await sleep10();
    const B = await computer("B"); await B.repo.mutate(p.id, STORE, async (tx) => { await tx.appendLine(f, "B1"); await tx.mkdir(`${p.folder}/Sources/new`); });
    go.go(); const a = await o;
    const left = markers().length;
    await B.lib.close(); await A.lib.close();
    const C = await computer("C"); const c = await said(note(C.repo, p, "C"));
    expect([a, left, text(f), c]).toEqual([REFUSED, 0, "B1\n", "saved"]);
  });
  it("stopped after the note's line, before a small file goes to its place: B's file stands", async () => {
    const p = await start(); const f = `${p.folder}/Sources/x.txt`; const A = await computer("A"); let on = true;
    w.afterRename = (path) => { if (on && /txn-[^/]*json$/.test(path)) { on = false; byHand(() => writeFileSync(join(root(), f), "B's")); } };
    const o = await said(A.repo.mutate(p.id, STORE, async (tx) => tx.writeFile(f, "A's")));
    expect([o, readFileSync(join(root(), f), "utf8")]).toEqual([REFUSED, "B's"]);
  });
  it("stopped after the note's line, before a file goes to the trash: B's file stands", async () => {
    const p = await start(); const f = `${p.folder}/Sources/x.txt`; const A = await computer("A"); let on = false;
    await A.repo.mutate(p.id, STORE, async (tx) => tx.writeFile(f, "first"));
    w.afterRename = (path) => { if (on && /txn-[^/]*json$/.test(path)) { on = false; byHand(() => { unlinkSync(join(root(), f)); writeFileSync(join(root(), f), "B's"); }); } };
    on = true; const o = await said(A.repo.mutate(p.id, STORE, async (tx) => tx.trash(f)));
    expect([o, text(f)]).toEqual([REFUSED, "B's"]);
  });
  it("stopped after the note of the change's last line, before the line that makes it valid: B's entry stands alone", async () => {
    const p = await start(); const A = await computer("A"); await note(A.repo, p, "old");
    const dir = `${p.folder}/audit`; const file = `${dir}/${readdirSync(at(dir)).at(-1)!}`; const was = text(file); let on = true;
    w.afterRename = (path) => { if (on && /txn-[^/]*json$/.test(path) && readFileSync(path, "utf8").includes(file)) { on = false; byHand(() => writeFileSync(at(file), `${was}{"b":1}\n`)); } };
    const o = await said(note(A.repo, p, "A"));
    expect([on, o, text(file)]).toEqual([false, REFUSED, `${was}{"b":1}\n`]);
  });
  it("stopped inside the write of a line, which then fails: B's line is not cut away", async () => {
    const p = await start(); const f = `${p.folder}/Sources/lines.jsonl`; const A = await computer("A"); let on = false;
    await A.repo.mutate(p.id, STORE, async (tx) => tx.appendLine(f, "old"));
    w.beforeFsync = () => { if (on && readFileSync(join(root(), f), "utf8").includes("A1")) { on = false; byHand(() => writeFileSync(join(root(), f), "old\nB1\n")); throw Object.assign(new Error("io"), { code: "EIO" }); } };
    on = true; await said(A.repo.mutate(p.id, STORE, async (tx) => tx.appendLine(f, "A1")));
    expect(readFileSync(join(root(), f), "utf8")).toBe("old\nB1\n");
  });
  it("undoing an interrupted change by hand, asleep in the middle: B's line stands", async () => {
    const p = await start(); const f = `${p.folder}/Sources/lines.jsonl`; const K = await computer("K");
    seams.crashAt = "before-audit";
    await expect(K.repo.mutate(p.id, STORE, async (tx) => { await tx.appendLine(f, "K1"); await tx.writeFile(`${p.folder}/Sources/x.txt`, "x"); })).rejects.toBeInstanceOf(SimulatedCrash);
    await K.lib.close();
    seams.failUndo = "append"; const A = await computer("A"); seams.failUndo = undefined;
    const [w] = await A.repo.pendingWrites();
    const mark = join(root(), ".tmp", `txn-${w!.txn}.json`);
    const h = holdAt((e) => e.path.endsWith("Sources/x.txt") && existsSync(mark) && readFileSync(mark, "utf8").includes('"resolve"'));
    const o = said(A.repo.resolvePendingWrite(w!.txn, "roll-back")); await h.there; await sleep10();
    const B = await computer("B"); await B.repo.mutate(p.id, STORE, async (tx) => tx.appendLine(f, "B1"));
    h.go(); const a = await o;
    expect([a, text(f), (await log(p)).ok]).toEqual([REFUSED, "B1\n", true]);
  });
  it("closing an interrupted change as it is, asleep in the middle: B's line stands", async () => {
    const p = await start(); const f = `${p.folder}/Sources/lines.jsonl`; const gone = `${p.folder}/Sources/gone.txt`; const K = await computer("K");
    await K.repo.mutate(p.id, STORE, async (tx) => tx.writeFile(gone, "x"));
    seams.crashAt = "before-audit";
    await expect(K.repo.mutate(p.id, STORE, async (tx) => { await tx.appendLine(f, "K1"); await tx.trash(gone); })).rejects.toBeInstanceOf(SimulatedCrash);
    for (const n of readdirSync(at(".tmp"))) if (n.startsWith("trash-")) unlinkSync(at(".tmp", n)); // the copy the app kept is gone
    await K.lib.close(); const A = await computer("A");
    const [pw] = await A.repo.pendingWrites(); expect(pw!.canClose).toBe(true);
    const h = holdAt((e) => e.path.includes("Sources") && text(`.tmp/txn-${pw!.txn}.json`).includes('"close"'));
    const o = said(A.repo.closePendingWrite(pw!.txn, p.id)); await h.there; await sleep10();
    const B = await computer("B"); for (const x of await B.repo.pendingWrites()) await B.repo.closePendingWrite(x.txn, p.id);
    await B.repo.mutate(p.id, STORE, async (tx) => tx.appendLine(f, "B1")); const was = await log(p);
    h.go();
    expect([await o, text(f), await log(p)]).toEqual([REFUSED, "B1\n", was]);
  });
  it("a folder just made, then asleep before its line: the note of the change is not written again", async () => {
    const p = await start(); const dir = `${p.folder}/Sources/new`; const A = await computer("A");
    const h = holdAt((e) => e.name === "lstat" && e.path === at(dir) && existsSync(at(dir)));
    const o = said(A.repo.mutate(p.id, STORE, async (tx) => tx.mkdir(dir)));
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there"); await sleep10();
    const B = await computer("B"); h.go();
    expect([await o, markers(), await said(note(B.repo, p, "b"))]).toEqual([REFUSED, [], "saved"]);
  });
  it("the change log's and the audit log's line fails after waking: the other's lines are not cut away", async () => {
    for (const file of ["changes", "audit"]) {
      const p = await start(); const A = await computer("A"); await note(A.repo, p, "old");
      const dir = at(p.folder, file); const name = readdirSync(dir).at(-1)!; const was = text(`${p.folder}/${file}/${name}`); let on = true;
      w.beforeFsync = () => {
        if (!on || text(`${p.folder}/${file}/${name}`) === was) return;
        on = false; byHand(() => writeFileSync(join(dir, name), `${was}{"b":1}\n`)); throw Object.assign(new Error("io"), { code: "EIO" });
      };
      const o = await said(note(A.repo, p, "A"));
      expect([file, on, o, text(`${p.folder}/${file}/${name}`)]).toEqual([file, false, REFUSED, `${was}{"b":1}\n`]);
      await cleanUp();
    }
  });
  it("asleep after the commit point: said to be saved, B's work stands", async () => {
    const p = await start(); const A = await computer("A");
    const h = holdAt((e) => (e.name === "rm" || e.name === "unlink") && /txn-[^/]*json$/.test(e.path));
    const o = said(note(A.repo, p, "a")); await h.there; await sleep10();
    const B = await computer("B"); await note(B.repo, p, "b"); h.go();
    const a = await o; const l = await log(p);
    expect([a, l.ok, l.changes.includes('"a"'), l.changes.includes('"b"')]).toEqual(["saved", true, true, true]);
  });
  it("A wakes while B's opening is in the middle of undoing A's change", async () => {
    const p = await start(); const f = `${p.folder}/Sources/lines.jsonl`; const A = await computer("A");
    const there = gate(), go = gate();
    const o = said(A.repo.mutate(p.id, STORE, async (tx) => { await tx.appendLine(f, "A1"); await tx.writeFile(`${p.folder}/Sources/x.txt`, "x"); there.go(); await go.at; await tx.appendLine(f, "A2"); }));
    await there.at; await sleep10();
    const h = holdAt((e) => e.name === "readFile" && e.path.endsWith("x.txt"));
    const ob = computer("B"); await h.there; go.go(); const a = await o; h.go(); const B = await ob;
    const b = await said(note(B.repo, p, "b"));
    expect([a, b, existsSync(join(root(), f)), (await log(p)).ok, readdirSync(join(root(), ".tmp"))]).toEqual([REFUSED, "saved", false, true, []]);
  });
});

describe("an encrypted project", () => {
  async function unlocked(over = {}) {
    const p = await start(true); const A = await computer("A", over); await A.repo.unlockProject(p.id, PASS); return { p, A };
  }
  it("taken over: refused, nothing written; nobody took it: saved", async () => {
    const { p, A } = await unlocked(); await sleep10(); expect(await said(note(A.repo, p, "1"))).toBe("saved");
    await sleep10(); await computer("B"); const was = await log(p);
    expect([await said(note(A.repo, p, "2")), await log(p)]).toEqual([REFUSED, was]);
    await A.repo.lockProject(p.id); expect(A.repo.isUnlocked(p.id)).toBe(false);
  });
  it("asleep in the middle of a change: its sealed lines do not follow the other computer's", async () => {
    const { p, A } = await unlocked(); const f = `${p.folder}/Sources/lines.jsonl`; const there = gate(), go = gate();
    const o = said(importChange(A.repo, p.id, STORE, async (ops) => { await ops.tx.appendLine(f, "A1"); ops.tx.record("project", p.id, { note: "" }, { note: "a" }); there.go(); await go.at; }, { op: "test.note" }));
    await there.at; await sleep10();
    const B = await computer("B"); await B.repo.unlockProject(p.id, PASS); await note(B.repo, p, "b"); const was = await log(p);
    go.go();
    expect([await o, await log(p), text(f), markers()]).toEqual([REFUSED, was, "GONE", []]);
  });
  it("a silent drive and an idle queue: the project's lock waits for nothing", async () => {
    const { p, A } = await unlocked({ lockAnswerMs: 60_000 }); await sleep10(); const end = silent();
    expect([await soon(A.repo.lockProject(p.id).then(() => "locked")), A.repo.isUnlocked(p.id)]).toEqual(["locked", false]);
    end();
  });
  it("a silent drive and a change that waits for the check: counted as locked at once, the key goes when the check's one limit ends", async () => {
    const { p, A } = await unlocked({ lockAnswerMs: 400 }); await sleep10(); const end = silent();
    const o = said(note(A.repo, p, "1")); await wait(20);
    const done = A.repo.lockProject(p.id);
    expect(A.repo.isUnlocked(p.id)).toBe(false);
    expect([await soon(done.then(() => "locked"), 3_000), await o]).toEqual(["locked", NO_ANSWER]);
    end();
  });
  it("a silent drive: an unlock that is refused has not happened", async () => {
    const p = await start(true); const A = await computer("A", SOON); await sleep10(); const end = silent();
    expect([await said(A.repo.unlockProject(p.id, PASS)), A.repo.isUnlocked(p.id)]).toEqual([NO_ANSWER, false]);
    end();
    expect([await said(A.repo.unlockProject(p.id, PASS)), A.repo.isUnlocked(p.id), (await log(p)).ok]).toEqual(["saved", true, true]);
  });
});

describe("how long the lock counts as ours", () => {
  const eio = () => Object.assign(new Error("io"), { code: "EIO" });
  const unreadable = (e: Call) => { if (e.name === "readFile" && e.path === lockFile()) throw eio(); };
  /** How often the lock file is read while A saves. */
  async function readsIn(save: () => Promise<string>) {
    let n = 0; w.before = (e) => { if (e.name === "readFile" && e.path === lockFile()) n++; };
    expect(await save()).toBe("saved"); w.before = undefined; return n;
  }
  it("59 seconds after the last good check nothing is asked, after 61 the lock file is, by either clock", async () => {
    const p = await start(); w.mono = 1_000; const A = await computer("A"); const save = () => said(note(A.repo, p, "A"));
    const seen: boolean[] = [];
    for (const on of [(ms: number) => wall(ms), (ms: number) => (w.mono! += ms)]) for (const ms of [59_000, 2_000]) { on(ms); seen.push((await readsIn(save)) > 0); }
    expect(seen).toEqual([false, true, false, true]);
  });
  it("failures: 119 seconds after the last good check the library is kept, after 121 it is lost", async () => {
    await start(); const A = await computer("A"); w.before = unreadable;
    wall(119_000); await w.ticks.get("A")!(); const kept = A.lib.mode;
    wall(2_000); await w.ticks.get("A")!();
    expect([kept, A.lib.mode]).toEqual(["read-write", "read-only"]);
  });
  it.each([["the lock cannot be read", unreadable], ["the lock cannot be written", (e: Call) => { if (lockTmp(e)) throw eio(); }]])("the wall clock was set back and for a moment %s: kept; for two minutes by the clock that goes forward: lost", async (_n, fails) => {
    const p = await start(); w.mono = 1_000; const A = await computer("A"); wall(-3_600_000);
    w.before = fails; await w.ticks.get("A")!(); w.before = undefined; await w.ticks.get("A")!();
    expect([A.lib.mode, w.lost, await said(note(A.repo, p, "A"))]).toEqual(["read-write", [], "saved"]);
    wall(-3_600_000); w.mono += 121_000; w.before = fails; await w.ticks.get("A")!();
    expect(A.lib.mode).toBe("read-only");
  });
  it("another computer holds it, and only the wall clock, which went back, can tell: refused", async () => {
    const p = await start(); w.mono = 1_000; const A = await computer("A"); lockOfB(); wall(-1_000);
    expect([await said(note(A.repo, p, "A")), A.lib.lockedBy]).toEqual([REFUSED, "host-B"]);
  });
  it("a heartbeat that writes for 50 seconds: its time counts from before it", async () => {
    const p = await start(); const A = await computer("A");
    const h = holdAt(lockTmp); const t = w.ticks.get("A")!(); await h.there; wall(50_000); h.go(); await t; wall(20_000);
    expect(await readsIn(() => said(note(A.repo, p, "A")))).toBeGreaterThan(0);
  });
  it("after a sleep, another computer's lock comes while the check waits after its writing: lost", async () => {
    const p = await start(); const A = await computer("A"); await sleep10(); let on = true;
    w.after = (e) => { if (on && e.name === "rename" && e.path === lockFile()) { on = false; lockOfB(); } };
    expect([await said(note(A.repo, p, "A")), A.lib.lockedBy, holder()]).toEqual([REFUSED, "host-B", "dev-B"]);
  });
  it("the drive comes back between the look for the lock and the look for the library: not lost", async () => {
    const p = await start(); const A = await computer("A"); await sleep10(); let n = 0;
    w.before = (e) => { if (e.name === "readFile" && e.path === lockFile() && n++ === 0) throw Object.assign(new Error("gone"), { code: "ENOENT" }); };
    expect([await said(note(A.repo, p, "A")), A.lib.mode, holder()]).toEqual(["saved", "read-write", "dev-A"]);
  });
  it.each([["reading", (e: Call) => e.name === "readFile" && e.path === lockFile()], ["writing", lockTmp]])("a silent drive: one %s of the lock at most is under way, however often it is asked", async (_n, hangs) => {
    const p = await start(); const A = await computer("A", SOON); await sleep10();
    const go = gate(); let under = 0; w.before = (e) => (hangs(e) ? (under++, go.at) : undefined);
    for (let i = 0; i < 6; i++) await (i % 2 ? w.ticks.get("A")!() : said(note(A.repo, p, "A")));
    const most = under; w.before = undefined; go.go();
    expect([most, A.lib.mode, await said(note(A.repo, p, "A"))]).toEqual([1, "read-write", "saved"]);
  });
});

describe("asleep as the library opens", () => {
  it("in the last reading of the lock just taken: the old answer is not good for another minute", async () => {
    const p = await start();
    const h = holdAt((e) => e.name === "readFile" && e.path === lockFile() && holder() === "dev-A", "after");
    const o = openLib("A"); await h.there; await sleep10(); lockOfB(); const was = await log(p); h.go();
    const lib = await o; const repo = await openRepoOn(lib);
    expect([await said(note(repo, p, "a")), lib.mode, holder(), await log(p)]).toEqual([REFUSED, "read-only", "dev-B", was]);
  });
  it("the same as the library is taken back after the drive was out", async () => {
    const p = await start(); const A = await computer("A"); await markOffline(A.lib); let written = false;
    w.before = (e) => { if (e.name === "rename" && e.path === lockFile()) written = true; };
    const h = holdAt((e) => written && e.name === "readFile" && e.path === lockFile(), "after");
    const o = markOnline(A.lib); expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there"); await sleep10(); lockOfB(); h.go(); await o;
    expect([await said(note(A.repo, p, "a")), A.lib.mode, holder()]).toEqual([REFUSED, "read-only", "dev-B"]);
  });
  it("no answer about the lock before library.json goes to its place: it is not written; the library works once the drive answers", async () => {
    const p = await start(); const h = holdAt((e) => e.name === "open" && e.path.startsWith(at("library.json.tmp-")));
    const o = openLib("Z", SOON); expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there"); await sleep10();
    const was = text("library.json"); const end = silent(); h.go();
    const lib = await o; const now = [lib.mode, text("library.json") === was]; end(); await wait(50);
    expect([now, await said(note(await openRepoOn(lib), p, "z")), lib.mode]).toEqual([["read-write", true], "saved", "read-write"]);
  });
  it("before library.json goes to its place: the other computer's stands", async () => {
    await start();
    const h = holdAt((e) => e.name === "open" && e.path.startsWith(at("library.json.tmp-")));
    const o = openLib("Z"); expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there"); await sleep10(); lockOfB();
    writeFileSync(at("library.json"), JSON.stringify({ ...JSON.parse(text("library.json")), libraryId: "019a7000-0000-7000-8000-000000000009" })); const was = text("library.json");
    h.go(); const lib = await o;
    expect([text("library.json"), lib.mode, lib.lockedBy]).toEqual([was, "read-only", "host-B"]);
  });
  it("before a cut-off last reason is cut away: the other's reason stands", async () => {
    await start(); const file = "audit-reasons.jsonl"; writeFileSync(at(file), '{"of":"old"}\n{"cut'); const lib = await openLib("A");
    const h = holdAt((e) => e.name === "readFile" && e.path === at(file), "after"); const o = openRepoOn(lib); await h.there; await sleep10(); lockOfB();
    const now = '{"of":"old"}\n{"of":"B"}\n'; writeFileSync(at(file), now); h.go(); await o;
    expect(text(file)).toBe(now);
  });
});

describe("asleep between a question and its step", () => {
  it("before the first line of the note of a change: no note is left, and the project takes changes at the next opening", async () => {
    const p = await start(); const A = await computer("A");
    const h = holdAt((e) => e.name === "stat" && e.path === at(".tmp")); const o = said(note(A.repo, p, "A"));
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there"); await sleep10();
    const B = await computer("B"); await note(B.repo, p, "b"); h.go(); const a = await o; const left = markers();
    await B.lib.close(); const C = await computer("C");
    expect([a, left, await said(note(C.repo, p, "c"))]).toEqual([REFUSED, [], "saved"]);
  });
  it("after the note's line, before a line of a file: B's line stands alone", async () => {
    const p = await start(); const f = `${p.folder}/Sources/lines.jsonl`; const A = await computer("A"); let on = false;
    await A.repo.mutate(p.id, STORE, async (tx) => tx.appendLine(f, "old"));
    w.afterRename = (path) => { if (on && /txn-[^/]*json$/.test(path)) { on = false; byHand(() => writeFileSync(at(f), "old\nB1\n")); } };
    on = true; const o = await said(A.repo.mutate(p.id, STORE, async (tx) => tx.appendLine(f, "A1")));
    expect([on, o, text(f)]).toEqual([false, REFUSED, "old\nB1\n"]);
  });
  it("in the undo of a line, as the file is looked at: B's line is not cut away", async () => {
    const p = await start(); const f = `${p.folder}/Sources/lines.jsonl`; const A = await computer("A"); let failed = false;
    await A.repo.mutate(p.id, STORE, async (tx) => tx.appendLine(f, "old"));
    const h = holdAt((e) => failed && e.name === "lstat" && e.path === at(f));
    const o = said(A.repo.mutate(p.id, STORE, async (tx) => { await tx.appendLine(f, "A1"); failed = true; throw new Error("later"); }));
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there"); await sleep10(); lockOfB(); writeFileSync(at(f), "old\nB1\n"); h.go();
    expect([await o, text(f)]).toEqual([REFUSED, "old\nB1\n"]);
  });
  it("the change log's line of a library-wide tag fails after a sleep: the other's list of tags stands", async () => {
    await start(); const A = await computer("A"); await A.repo.createTag("workspace", "old"); let on = true;
    const lines = () => readdirSync(at("changes")).map((n) => text(`changes/${n}`)).join("");
    w.beforeFsync = () => { if (!on || !lines().includes("from A")) return; on = false; byHand(() => writeFileSync(at("tags.json"), '{"of":"B"}')); throw Object.assign(new Error("io"), { code: "EIO" }); };
    await said(A.repo.createTag("workspace", "from A"));
    expect([on, text("tags.json")]).toEqual([false, '{"of":"B"}']);
  });
});

describe.each(["undone", "closed"] as const)("an interrupted change %s by hand", (how) => {
  /** C holds the library with one interrupted change that waits for a choice (the library was made on A: C has no record to miss). */
  async function waiting() {
    const p = await start(); const f = `${p.folder}/Sources/lines.jsonl`; const gone = `${p.folder}/Sources/gone.txt`; const K = await computer("K");
    await K.repo.mutate(p.id, STORE, async (tx) => tx.writeFile(gone, "x"));
    seams.crashAt = "before-audit";
    await expect(K.repo.mutate(p.id, STORE, async (tx) => { await tx.appendLine(f, "K1"); if (how === "closed") await tx.trash(gone); })).rejects.toBeInstanceOf(SimulatedCrash);
    if (how === "closed") for (const n of readdirSync(at(".tmp"))) if (n.startsWith("trash-")) unlinkSync(at(".tmp", n)); // the copy the app kept is gone
    await K.lib.close(); if (how === "undone") seams.failUndo = "append";
    const A = await computer("C"); seams.failUndo = undefined; const [pw] = await A.repo.pendingWrites();
    const choose = () => (how === "closed" ? A.repo.closePendingWrite(pw!.txn, p.id) : A.repo.resolvePendingWrite(pw!.txn, "roll-back"));
    const chosen = () => text(`.tmp/txn-${pw!.txn}.json`).includes('"resolve"') && text(f) === "GONE";
    const segment = () => `${p.folder}/audit/${readdirSync(at(p.folder, "audit")).at(-1)!}`;
    return { p, choose, chosen, segment };
  }
  it("asleep before its entry: nothing follows the other's entries", async () => {
    const { p, choose, chosen } = await waiting();
    const h = holdAt((e) => e.path === at(p.folder, "audit") && chosen()); const o = said(choose());
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there"); await sleep10();
    const B = await computer("B"); for (const x of await B.repo.pendingWrites()) await B.repo.closePendingWrite(x.txn, p.id);
    await note(B.repo, p, "b"); const was = await log(p); h.go();
    expect([await o, await log(p), await said(note(B.repo, p, "b2")), (await log(p)).ok]).toEqual([REFUSED, was, "saved", true]);
  });
  it("asleep before a cut-off entry of an earlier try is cut away: the other's entry stands", async () => {
    const { choose, segment } = await waiting(); const file = segment(); const whole = text(file);
    seams.crashAt = "torn-audit"; await expect(choose()).rejects.toBeInstanceOf(SimulatedCrash); expect(text(file).endsWith("\n")).toBe(false);
    const there = gate(), go = gate(); let opened = false, on = true; // the look for a cut-off end opens the file, then reads it
    w.before = (e) => { if (e.path === at(file) && e.name !== "readFile") opened = e.name === "open"; };
    w.after = (e) => { if (on && opened && e.name === "readFile" && e.path === at(file)) { on = false; there.go(); return go.at; } };
    const o = said(choose()); expect(await Promise.race([there.at.then(() => "there"), o])).toBe("there"); await sleep10(); lockOfB();
    writeFileSync(at(file), `${whole}{"b":1}\n`); go.go();
    expect([await o, text(file)]).toEqual([REFUSED, `${whole}{"b":1}\n`]);
  });
  it("the writing of its entry fails after waking: the other's entry is not cut away", async () => {
    const { choose, segment } = await waiting(); const file = segment(); const whole = text(file); let on = true;
    w.beforeFsync = () => {
      if (!on || !text(file).includes("txn.resolve")) return;
      on = false; byHand(() => writeFileSync(at(file), `${whole}{"b":1}\n`)); throw Object.assign(new Error("io"), { code: "EIO" });
    };
    const a = await said(choose());
    expect([on, a === "saved", text(file)]).toEqual([false, false, `${whole}{"b":1}\n`]);
  });
  it("asleep after its entry: the note of the change is left to the other computer", async () => {
    const { choose, segment } = await waiting(); const file = segment();
    const h = holdAt((e) => e.path.startsWith(join(w.kit.tmp, "config-C")) && text(file).includes("txn.resolve")); const o = said(choose());
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there"); await sleep10(); lockOfB(); h.go();
    expect([await o, markers().length]).toEqual([REFUSED, 1]);
  });
});
