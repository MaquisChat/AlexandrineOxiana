/** FR-1151: a computer that slept while another one took the library over writes nothing into it. */
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { markOffline, markOnline } from "../library.js";
import { SimulatedCrash, seams } from "./testing.js";
import { NO_ANSWER, OPEN_GOV, REFUSED, SOON, STORE, at, cleanUp, computer, gate, holdAt, lockFile, log, markers, note, openLib, openRepoOn, root, said, silent, sleep10, soon, start, text, w, wait } from "./sleep-test-kit.js";

afterEach(cleanUp);

describe("the first change after waking", () => {
  it("another computer holds the library: refused, nothing written", async () => {
    const p = await start();
    const A = await computer("A");
    await sleep10();
    const B = await computer("B");
    await note(B.repo, p, "from B");
    const was = await log(p);
    expect(await said(note(A.repo, p, "from A"))).toBe(REFUSED);
    expect(await log(p)).toEqual(was);
    expect(was.ok).toBe(true);
    expect([A.lib.mode, A.lib.lockedBy, w.lost]).toEqual(["read-only", "host-B", ["A"]]);
    expect(JSON.parse(readFileSync(lockFile(), "utf8")).deviceId).toBe("dev-B");
  });
  it("only the clock that goes forward shows the gap (the wall clock was set back meanwhile): refused", async () => {
    const p = await start();
    w.mono = 1_000;
    const A = await computer("A");
    const asleep = w.kit.clock.now;
    await sleep10();
    const B = await computer("B");
    await note(B.repo, p, "from B");
    w.kit.clock.now = asleep;
    w.mono += 10 * 60_000;
    expect(await said(note(A.repo, p, "from A"))).toBe(REFUSED);
    expect((await log(p)).ok).toBe(true);
  });
  it("another computer took it, saved and closed it again (no lock file): refused", async () => {
    const p = await start();
    const A = await computer("A");
    await sleep10();
    const B = await computer("B");
    await note(B.repo, p, "from B");
    await B.lib.close();
    expect(await said(note(A.repo, p, "from A"))).toBe(REFUSED);
    expect((await log(p)).ok).toBe(true);
    expect(existsSync(lockFile())).toBe(false);
  });
  it("the same, and the heartbeat comes first: it does not take the lock again", async () => {
    const p = await start();
    const A = await computer("A");
    await sleep10();
    const B = await computer("B");
    await note(B.repo, p, "from B");
    await B.lib.close();
    await w.ticks.get("A")!();
    expect(await said(note(A.repo, p, "from A"))).toBe(REFUSED);
    expect(existsSync(lockFile())).toBe(false);
  });
  it("a new project: refused, no folder", async () => {
    await start();
    const A = await computer("A");
    await sleep10();
    await computer("B");
    expect(await said(A.repo.createProject({ name: "N", governanceYaml: OPEN_GOV, encryption: { enabled: false } } as never))).toBe(REFUSED);
    expect(readdirSync(join(root(), "Projects")).length).toBe(1);
  });
  it("nobody took it: saved, and the lock is renewed", async () => {
    const p = await start();
    const A = await computer("A");
    await sleep10();
    expect(await said(note(A.repo, p, "from A"))).toBe("saved");
    expect(JSON.parse(readFileSync(lockFile(), "utf8")).heartbeatAt).toBe(w.kit.clock.now.toISOString());
    expect((await log(p)).ok).toBe(true);
  });
  it("ordinary work reads no lock file", async () => {
    const p = await start();
    const A = await computer("A");
    let reads = 0;
    w.before = (e) => { if (e.path === lockFile()) reads++; };
    for (let i = 0; i < 5; i++) await note(A.repo, p, String(i));
    expect(reads).toBe(0);
  });
  it("the folder is not there yet after waking, then it is: the change waits and is saved", async () => {
    const p = await start();
    const A = await computer("A");
    await sleep10();
    let n = 0;
    w.before = (e) => { if (e.path === lockFile() || e.path === join(root(), "library.json")) { if (n++ < 4) throw Object.assign(new Error("gone"), { code: "ENOENT" }); } };
    expect(await said(note(A.repo, p, "from A"))).toBe("saved");
    expect(n).toBeGreaterThanOrEqual(4);
  });
  it("the drive is taken out during the doubt (offline): a change under way does not go on when it is back", async () => {
    const p = await start();
    const A = await computer("A");
    const f = `${p.folder}/Sources/lines.jsonl`;
    const there = gate(), go = gate();
    const o = said(A.repo.mutate(p.id, STORE, async (tx) => { there.go(); await go.at; await tx.appendLine(f, "A1"); }));
    await there.at;
    await markOffline(A.lib);
    await sleep10();
    go.go();
    expect(await o).toBe("ReadOnlyLibraryError:offline");
    expect(existsSync(join(root(), f))).toBe(false);
  });
  it("the drive was taken out in a change and is back: the project takes no change while that one is half done", async () => {
    const p = await start();
    const A = await computer("A");
    const f = `${p.folder}/Sources/lines.jsonl`;
    const there = gate(), go = gate();
    const o = said(A.repo.mutate(p.id, STORE, async (tx) => { await tx.appendLine(f, "A1"); there.go(); await go.at; await tx.appendLine(f, "A2"); }));
    await there.at;
    await markOffline(A.lib);
    await sleep10();
    go.go();
    expect(await o).toBe("ReadOnlyLibraryError:offline");
    await markOnline(A.lib);
    expect([A.lib.mode, await said(note(A.repo, p, "next"))]).toEqual(["read-write", "RecoveryPendingError:interrupted-change"]);
  });
  it("the drive does not answer: this change alone is refused; it does not hang, and the library is not given up", async () => {
    const p = await start();
    const A = await computer("A", SOON);
    await sleep10();
    const end = silent();
    expect(await soon(said(note(A.repo, p, "from A")))).toBe(NO_ANSWER);
    end();
    expect([A.lib.mode, w.lost]).toEqual(["read-write", []]);
    expect(await said(note(A.repo, p, "again"))).toBe("saved");
  });
  it("the lock file cannot be read at first, then it can: saved; it stays unreadable: refused", async () => {
    const p = await start();
    const A = await computer("A");
    await sleep10();
    let n = 0;
    w.before = (e) => { if (e.name === "readFile" && e.path === lockFile() && n++ < 3) throw Object.assign(new Error("io"), { code: "EIO" }); };
    expect(await said(note(A.repo, p, "1"))).toBe("saved");
    expect(n).toBeGreaterThan(3);
    await sleep10();
    w.before = (e) => { if (e.name === "readFile" && e.path === lockFile()) throw Object.assign(new Error("io"), { code: "EIO" }); };
    expect(await said(note(A.repo, p, "2"))).toBe(REFUSED);
    w.before = undefined;
    expect((await log(p)).ok).toBe(true);
  });
  it("a slow drive that fails each time: the whole check has one limit", async () => {
    const p = await start();
    const A = await computer("A", { lockAnswerMs: 300 });
    await sleep10();
    w.before = (e) => (e.name === "readFile" && e.path === lockFile() ? wait(200).then(() => { throw Object.assign(new Error("io"), { code: "EIO" }); }) : undefined);
    expect(await soon(said(note(A.repo, p, "from A")), 2_000)).toMatch(/^ReadOnlyLibraryError:/);
  });
});

describe("asleep in the middle", () => {
  /** A is held inside its change; meanwhile B takes the library, opens it and appends a line to the same file. */
  async function middle(end: "goes on" | "fails") {
    const p = await start();
    const A = await computer("A");
    const f = `${p.folder}/Sources/lines.jsonl`;
    const there = gate(), go = gate();
    const o = said(A.repo.mutate(p.id, STORE, async (tx) => {
      await tx.appendLine(f, "A1");
      there.go(); await go.at;
      if (end === "fails") throw new Error("a later step failed");
      await tx.appendLine(f, "A2");
    }));
    await there.at;
    await sleep10();
    const B = await computer("B");
    await B.repo.mutate(p.id, STORE, async (tx) => tx.appendLine(f, "B1"));
    go.go();
    return { p, o: await o, text: readFileSync(join(root(), f), "utf8"), ...(await log(p)), markers: readdirSync(join(root(), ".tmp")) };
  }
  it("the change goes on: nothing more is written, the other computer's roll-back stands", async () => {
    const r = await middle("goes on");
    expect([r.o, r.text, r.ok, r.markers]).toEqual([REFUSED, "B1\n", true, []]);
  });
  it("the change fails: its own undo does not cut the other computer's line", async () => {
    const r = await middle("fails");
    expect([r.o, r.text, r.ok, r.markers]).toEqual([REFUSED, "B1\n", true, []]);
  });
  it.each(["writeFile", "copyFile"] as const)("asleep before the last step of a large copy (%s): the other computer's file of that name stands", async (how) => {
    const p = await start();
    const A = await computer("A");
    const f = `${p.folder}/Sources/big.bin`;
    const src = join(w.kit.tmp, "big.bin");
    writeFileSync(src, Buffer.alloc(400_000, 65));
    const there = gate(), go = gate();
    let copying = false;
    w.before = (e) => { if (copying && e.name === "open" && e.path.includes("big.bin.tmp-")) { copying = false; there.go(); return go.at; } };
    const o = said(A.repo.mutate(p.id, STORE, async (tx) => { copying = true; await (how === "writeFile" ? tx.writeFile(f, readFileSync(src)) : tx.copyFile(src, f)); }));
    await there.at;
    await sleep10();
    const B = await computer("B");
    await B.repo.mutate(p.id, STORE, async (tx) => tx.writeFile(f, "B's"));
    go.go();
    expect(await o).toBe(REFUSED);
    expect(readFileSync(join(root(), f), "utf8")).toBe("B's");
  });
  it("the heartbeat itself sleeps between its reading and its writing: the other's lock stands", async () => {
    await start();
    const A = await computer("A");
    const h = holdAt((e) => e.name === "open" && e.path.startsWith(`${lockFile()}.tmp-`));
    const t = w.ticks.get("A")!();
    await h.there;
    await sleep10();
    await computer("B");
    h.go();
    await t;
    expect(JSON.parse(readFileSync(lockFile(), "utf8")).deviceId).toBe("dev-B");
    expect(A.lib.mode).toBe("read-only");
  });
  it("an opening: it stops before the first write after waking, and ends read-only", async () => {
    const p = await start();
    const c = join(root(), p.folder, "audit");
    appendFileSync(join(c, readdirSync(c).sort().at(-1)!), '{"cut');
    const lib = await openLib("A");
    const h = holdAt((e) => relative(root(), e.path) === `${p.folder}/project.json`);
    const o = openRepoOn(lib);
    await h.there;
    await sleep10();
    const B = await computer("B");
    await note(B.repo, p, "from B");
    const was = await log(p);
    h.go();
    const repo = await o;
    expect(await log(p)).toEqual(was);
    expect(was.ok).toBe(true);
    expect(lib.mode).toBe("read-only");
    expect(await said(note(repo, p, "from A"))).toBe(REFUSED);
  });
  it("an undo at the opening stops at the next step", async () => {
    const p = await start();
    const f = `${p.folder}/Sources/lines.jsonl`;
    const K = await computer("K");
    seams.crashAt = "before-audit";
    await expect(K.repo.mutate(p.id, STORE, async (tx) => { await tx.appendLine(f, "K1"); await tx.writeFile(`${p.folder}/Sources/x.txt`, "x"); })).rejects.toBeInstanceOf(SimulatedCrash);
    await K.lib.close();
    const lib = await openLib("A");
    const h = holdAt((e) => e.name === "readFile" && e.path.endsWith("x.txt"));
    const o = openRepoOn(lib);
    await h.there;
    await sleep10();
    const B = await computer("B");
    await B.repo.mutate(p.id, STORE, async (tx) => tx.appendLine(f, "B1"));
    h.go();
    await o;
    expect(readFileSync(join(root(), f), "utf8")).toBe("B1\n");
    expect((await log(p)).ok).toBe(true);
  });
});
