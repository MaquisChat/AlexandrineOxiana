/** FR-1151: the lock after a sleep, and a computer that sleeps inside a single step of its work. "A" sleeps, "B" takes over. */
import { existsSync, readdirSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { importChange } from "./repo.js";
import { SimulatedCrash, seams } from "./testing.js";
import { NO_ANSWER, PASS, REFUSED, SOON, STORE, at, byHand, cleanUp, computer, gate, holdAt, holder, lockFile, lockOfB, log, markers, note, openLib, root, said, silent, sleep10, soon, start, text, w, wait, type Call } from "./sleep-test-kit.js";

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
