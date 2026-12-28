/** FR-1151: the places beyond a plain change where a computer that slept could still write into another's library. */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MockAgent } from "undici";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import { backupProject, backupSeams, listBackups, pruneBackups, restoreBackup } from "../export/backup.js";
import { PSEUDO_GOV, addSource, makeKit } from "../export/test-kit.js";
import { bibtexAdapter } from "../import/refman.js";
import { createBulkImport } from "../import/bulk/index.js";
import { IndexHandle } from "../index/db.js";
import { createIndexSink } from "../index/sink.js";
import { HttpClient } from "../lookup/index.js";
import { deleteOldCopy, executeMove, finishMoveAt, moveSeams } from "../move.js";
import type { Library } from "../library.js";
import { relinkMissing, relinkSeams } from "../reconnect.js";
import { reasonMac } from "./audit-reasons.js";
import { KEPT_WARNINGS_FILE } from "./kept-warnings.js";
import { appendLibraryAuditWithReason, readLibraryAudit } from "./library-audit.js";
import { publishRecorded, type Repo } from "./repo.js";
import { restoreSeams } from "./restore.js";
import type { RepoCore } from "./state.js";
import { SimulatedCrash, openTestRepo, seams } from "./testing.js";
import { FAST, OPEN_GOV, PASS, REFUSED, SOON, at, cleanUp, computer, deps, gate, holdAt, holder, lockFile, lockOfB, log, makeProject, note, openLib, openRepoOn, root, said, silent, sleep10, soon, start, text, w, wait } from "./sleep-test-kit.js";

const env = { homeDir: "/nowhere", platform: "linux", mounts: [{ path: "/", removable: false, network: false }] } as never;
const silentFor = (ms: number) => {
  const end = silent();
  setTimeout(end, ms);
};
const coreOf = (r: unknown) => (r as { core: RepoCore }).core;
/** `h` is reached before `o` ends. */
const reached = async (h: { there: Promise<void> }, o: Promise<unknown>) => expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there");
const projects = () => readdirSync(at("Projects")).filter((n) => !n.startsWith("."));

afterEach(async () => {
  backupSeams.crashAt = backupSeams.beforeCommit = moveSeams.fail = restoreSeams.beforeAdopt = relinkSeams.beforeCopy = undefined;
  await cleanUp();
});

describe("no answer from the drive", () => {
  it("a short silence while the library opens: it says that it is read-only, for nothing would ask again", async () => {
    const p = await start();
    const lib = await openLib("A", SOON);
    const h = holdAt((e) => e.path.endsWith("project.json"));
    const opening = openRepoOn(lib);
    await h.there;
    await sleep10();
    silentFor(700);
    h.go();
    const repo = await opening;
    await wait(900);
    await w.ticks.get("A")!();
    expect([lib.mode, await said(note(repo, p, "a")), w.lost]).toEqual(["read-only", REFUSED, ["A"]]);
  });
});

describe("a running import", () => {
  const lines = Array.from({ length: 80 }, (_, i) => `@article{k${i}, author={Souza, Ana}, title={Harbour ledgers number ${i} of the coast}, year={2001}}`).join("\n");
  it.each([["a short silence after waking", false], ["another computer took the library", true]])("%s: no item is counted as failed", async (_name, taken) => {
    const p = await start();
    const lib = await openLib("A", SOON);
    const ring = new KeyRing();
    const index = new IndexHandle(root());
    const repo = await openTestRepo(lib, ring, { clock: () => w.kit.clock.now, tz: "UTC", actor: "tester", scryptN: FAST, index: createIndexSink(index, { root: root(), keyRing: ring }) });
    const agent = new MockAgent();
    agent.disableNetConnect();
    agent.get(/.*/).intercept({ path: () => true, method: () => true }).reply(404, "").persist();
    const bib = join(w.kit.tmp, "refs.bib");
    writeFileSync(bib, lines);
    let slept = false;
    w.before = (e) => {
      if (slept || !(e.name === "rm" || e.name === "unlink") || !/txn-[^/]*json$/.test(e.path) || repo.listSourceIds(p.id).length < 2) return;
      slept = true;
      w.kit.clock.now = new Date(w.kit.clock.now.getTime() + 10 * 60_000);
      if (taken) lockOfB();
      else silentFor(500);
    };
    try {
      const h = await createBulkImport({ repo, http: new HttpClient({ libraryRoot: root(), dispatcher: agent }), index }).startBatch(p.id, bibtexAdapter(bib));
      const r = await h.done;
      expect([slept, r.counts.failed, r.state, lib.mode]).toEqual([true, 0, "paused", taken ? "read-only" : "read-write"]);
    } finally {
      index.close();
      await agent.close();
    }
  }, 60_000);
});

describe("files of the whole library", () => {
  it("the list of library-wide tags: the other's tag stands", async () => {
    await start();
    const A = await computer("A");
    await A.repo.createTag("workspace", "old");
    const h = holdAt((e) => e.name === "open" && e.path.includes("tags.json.tmp-"));
    const o = said(A.repo.createTag("workspace", "from A"));
    await reached(h, o);
    await sleep10();
    const B = await computer("B");
    await B.repo.createTag("workspace", "from B");
    h.go();
    expect(await o).toBe(REFUSED);
    expect(text("tags.json")).toContain("from B");
    expect(text("tags.json")).not.toContain("from A");
  });
  it("the kept warnings: nothing is taken out of the other's list", async () => {
    const p = await start();
    const ids = ["019a7000-0000-7000-8000-000000000001", "019a7000-0000-7000-8000-000000000002"];
    const list = JSON.stringify({ formatVersion: 1, warnings: ids.map((id) => ({ id, kind: "interrupted-change-closed", projectId: p.id, at: "2026-11-10T09:00:00.000Z" })) });
    writeFileSync(at(KEPT_WARNINGS_FILE), list);
    const A = await computer("A");
    const h = holdAt((e) => e.name === "readFile" && e.path === at(KEPT_WARNINGS_FILE));
    const o = said(A.repo.dismissRecoveryWarning(ids[0]!));
    await reached(h, o);
    await sleep10();
    await computer("B");
    h.go();
    expect([await o, text(KEPT_WARNINGS_FILE)]).toEqual([REFUSED, list]);
  });
  it("the library's own log: the refusal of a new project does not follow the other's entry", async () => {
    await start();
    const K = await computer("K");
    const refused = (r: typeof K.repo, name: string) => said(r.createProject({ name, governanceYaml: PSEUDO_GOV, encryption: { enabled: false } } as never));
    await refused(K.repo, "first"); // the log begins
    await K.lib.close();
    const A = await computer("A");
    const h = holdAt((e) => e.path.startsWith(at("audit")));
    const o = refused(A.repo, "from A");
    await reached(h, o);
    await sleep10();
    const B = await computer("B");
    await refused(B.repo, "from B");
    const was = await readLibraryAudit(root());
    h.go();
    expect(await o).toBe("GovernanceViolationError:"); // the refusal stands; only its entry is not written
    expect(await readLibraryAudit(root())).toEqual(was);
    expect(was.verify.ok).toBe(true);
  });
  it("the reason beside an entry of that log: taken back only while the library is still this computer's", async () => {
    const p = await start(true);
    const A = await computer("A");
    await A.repo.unlockProject(p.id, PASS);
    const core = coreOf(A.repo);
    const give = (reason: string) => said(core.serial(() => appendLibraryAuditWithReason(core, { at: w.kit.clock.now.toISOString(), actor: "tester", device: "dev-A", projectId: p.id, action: "set-aside", entity: { type: "project", id: p.id }, decision: { result: "allow" }, details: { reasonGiven: true, reasonMac: reasonMac(core.key(core.state(p.id)).key, reason) } } as never, core.key(core.state(p.id)), reason)));
    expect(await give("one")).toBe("saved");
    const h = holdAt((e) => e.path.startsWith(at("audit")));
    const o = give("two");
    await reached(h, o);
    await sleep10();
    await computer("B");
    const now = `${text("audit-reasons.jsonl")}{"of":"B"}\n`;
    writeFileSync(at("audit-reasons.jsonl"), now);
    h.go();
    expect([await o, text("audit-reasons.jsonl")]).toEqual([REFUSED, now]);
  });
});

describe("a project's own places", () => {
  it("a new recovery code: the key file of the code the other gave out since stands", async () => {
    const p = await start(true);
    const A = await computer("A");
    await A.repo.unlockProject(p.id, PASS);
    const h = holdAt((e) => e.name === "open" && e.path.includes("project-key.json.tmp-") && !e.path.includes("staged"));
    const o = A.repo.issueRecoveryCode(p.id, PASS).then(() => "shown", (e: Error) => e.message);
    await reached(h, o);
    await sleep10();
    const B = await computer("B");
    await B.repo.unlockProject(p.id, PASS);
    await B.repo.issueRecoveryCode(p.id, PASS);
    const key = `${p.folder}/keys/project-key.json`;
    const was = text(key);
    h.go();
    expect(await o).toMatch(/^The new recovery code was recorded but could not be put in place/u);
    expect(text(key)).toBe(was);
  });
  it("what an opening found in a log that had not arrived: no entry once the log is there and the library is another's", async () => {
    w.kit = await makeKit("ao-1151-");
    const p = await makeProject(w.kit, OPEN_GOV, false, "P1");
    await makeProject(w.kit, OPEN_GOV, false, "P2");
    await w.kit.lib.close();
    const [folder, away] = [at(p.folder, "audit"), join(w.kit.tmp, "audit-away")];
    renameSync(folder, away);
    const C = await computer("C");
    const h = holdAt((e) => e.path.startsWith(folder));
    const o = said(note(C.repo, p, "C's work"));
    await reached(h, o);
    await sleep10();
    rmSync(folder, { recursive: true, force: true });
    renameSync(away, folder);
    await computer("B");
    const was = await log(p);
    h.go();
    expect(await o).not.toBe("saved");
    expect(await log(p)).toEqual(was);
  });
  it("an opening that puts a recovery code in place: the same", async () => {
    const p = await start(true);
    const K = await computer("A");
    await K.repo.unlockProject(p.id, PASS);
    seams.crashAt = "recovery-before-activate";
    await expect(K.repo.issueRecoveryCode(p.id, PASS)).rejects.toBeInstanceOf(SimulatedCrash);
    await K.lib.close();
    const lib = await openLib("A");
    const h = holdAt((e) => e.name === "open" && e.path.includes("project-key.json.tmp-") && !e.path.includes("staged"));
    const o = openRepoOn(lib);
    await h.there;
    await sleep10();
    const B = await computer("B");
    await B.repo.unlockProject(p.id, PASS);
    await B.repo.issueRecoveryCode(p.id, PASS);
    const key = `${p.folder}/keys/project-key.json`;
    const was = [text(key), await log(p)];
    h.go();
    await o;
    expect([text(key), await log(p)]).toEqual(was);
    expect(lib.mode).toBe("read-only");
  });
  it("an export: no entry, and no file, once the library is another's", async () => {
    const p = await start();
    const A = await computer("A");
    const there = gate(), go = gate();
    let put = false;
    const o = said(publishRecorded(A.repo, p.id, "export.bibliography", { exported: 1 }, async (_clock, _tz, started) => {
      there.go();
      await go.at;
      await started();
      put = true;
    }));
    await there.at;
    await sleep10();
    const B = await computer("B");
    await note(B.repo, p, "from B");
    const was = await log(p);
    go.go();
    expect([await o, put, await log(p)]).toEqual([REFUSED, false, was]);
  });
  it("a missing original found again: no copy is put into the other's library", async () => {
    w.kit = await makeKit("ao-1151-");
    const p = await makeProject(w.kit, OPEN_GOV, false, "P1");
    const found = join(w.kit.tmp, "Found", "copy.pdf");
    mkdirSync(join(w.kit.tmp, "Found"));
    writeFileSync(found, "the original");
    const s = await addSource(w.kit, p, { title: "Harbour ledgers", files: [{ path: found, role: "original", handling: "copy" }] });
    await w.kit.lib.close();
    const original = s.assets[0]!.path;
    unlinkSync(at(original));
    const A = await computer("A");
    const h = { there: gate(), go: gate() };
    relinkSeams.beforeCopy = async () => {
      h.there.go();
      await h.go.at;
    };
    const o = relinkMissing(A.lib, join(w.kit.tmp, "Found"), A.repo, {});
    await h.there.at;
    await sleep10();
    await computer("B");
    h.go.go();
    expect([await o.then((r) => r.relinked, () => 0), existsSync(at(original))]).toEqual([0, false]);
  });
  it("a project from a backup: it does not appear in the other's library", async () => {
    const p = await start();
    const A = await computer("A");
    const made = await backupProject(A.repo, p.id, { locationEnv: env });
    const there = gate(), go = gate();
    restoreSeams.beforeAdopt = async () => {
      there.go();
      await go.at;
    };
    const o = said(restoreBackup(A.repo, made.path));
    await there.at;
    restoreSeams.beforeAdopt = undefined;
    await sleep10();
    lockOfB(); // its opening has not cleared away what A was making
    const was = projects();
    go.go();
    expect(await o).toBe(REFUSED);
    expect(projects()).toEqual(was);
  });
});

/** Another program: its own memory of what runs. */
async function otherProgram(id: string) {
  vi.resetModules();
  const L = await import("../library.js"), T = await import("./testing.js"), backup = await import("../export/backup.js"), K = await import("../crypto/keys.js");
  const lib = await L.openLibrary(root(), deps(id), {});
  w.libs.push(lib as never);
  expect(lib.mode).toBe("read-write");
  const repo = await T.openTestRepo(lib, new K.KeyRing(), { clock: () => w.kit.clock.now, tz: "UTC", actor: "tester", scryptN: FAST });
  return { lib, repo, backup };
}

describe("backups", () => {
  it.each([["before its first step", false], ["as it settles what was interrupted", true]])("a backup of the computer that slept (%s) leaves the one the other is making", async (_name, inside) => {
    const p = await start();
    const A = await computer("A");
    const h = inside ? holdAt((e) => e.path.includes("backups-state.json") || e.path === at("Backups")) : undefined;
    const held = h && said(backupProject(A.repo, p.id, { locationEnv: env }));
    if (h) await reached(h, held!);
    await sleep10();
    const B = await otherProgram("B");
    const there = gate(), go = gate();
    B.backup.backupSeams.beforeCommit = async () => {
      there.go();
      await go.at;
    };
    const ob = said(B.backup.backupProject(B.repo, p.id, { locationEnv: env }));
    await there.at;
    h?.go();
    const a = await (held ?? said(backupProject(A.repo, p.id, { locationEnv: env })));
    go.go();
    expect([a, await ob, (await B.backup.listBackups(B.repo, p.id)).length]).toEqual([REFUSED, "saved", 1]);
  });
  it("settling an interrupted backup, asleep in it: its archive is left to the other computer", async () => {
    const p = await start();
    const K = await computer("K");
    backupSeams.crashAt = "before-commit";
    await expect(backupProject(K.repo, p.id, { locationEnv: env })).rejects.toBeInstanceOf(SimulatedCrash);
    await K.lib.close();
    const files = () => readdirSync(at("Backups")).map((n) => [n, statSync(at("Backups", n)).size]);
    const archive = String(files().find(([n]) => String(n).includes(".zip"))![0]);
    const A = await openLib("A");
    // Settling happens as the library opens, or at the first operation on backups: held at its look at the archive.
    const h = holdAt((e) => e.path === at("Backups", archive));
    const oa = openRepoOn(A).then((r) => said(listBackups(r, p.id)));
    await reached(h, oa);
    await sleep10();
    lockOfB(); // taken over, and not settled there yet
    const was = [files(), text("Backups/backups-state.json")];
    h.go();
    await oa;
    expect([files(), text("Backups/backups-state.json")]).toEqual(was);
  });
  it("removing older backups by hand: none is removed from the other's library", async () => {
    const p = await start();
    const A = await computer("A");
    for (let i = 0; i < 3; i++) {
      w.kit.clock.now = new Date(w.kit.clock.now.getTime() + 1_000);
      await note(A.repo, p, String(i));
      await backupProject(A.repo, p.id, { locationEnv: env, keep: 5 });
    }
    const zips = () => readdirSync(at("Backups")).filter((n) => n.endsWith(".zip"));
    expect(zips().length).toBe(3);
    const h = holdAt((e) => e.name === "open" && e.path.includes("backups-state.json.tmp-"));
    const o = said(pruneBackups(A.repo, p.id, 1));
    await reached(h, o);
    await sleep10();
    await computer("B");
    h.go();
    expect([await o, zips().length]).toEqual([REFUSED, 3]);
  });
});

describe("a move of the library", () => {
  const move = (A: Awaited<ReturnType<typeof computer>>, dest: string, more = {}) => said(executeMove(A.lib, dest, { env, deps: deps("A"), sourceRepo: A.repo, ...more } as never));
  const notesIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).map((n) => readFileSync(join(dir, n), "utf8")).join("") : "");

  it("asleep in it, nobody else came: it ends as always", async () => {
    const p = await start();
    const A = await computer("A");
    await note(A.repo, p, "A's work");
    const h = holdAt((e) => e.name === "open" && e.path.includes("MOVED.json.tmp-"));
    const o = move(A, join(w.kit.tmp, "Moved"));
    await reached(h, o);
    await sleep10();
    h.go();
    expect([await o, existsSync(at("MOVED.json"))]).toEqual(["saved", true]);
  });
  it("after the check, before the old place is marked: the other's work is not left behind, and the move can be made again", async () => {
    const p = await start();
    const A = await computer("A");
    const dest = join(w.kit.tmp, "Moved");
    const h = holdAt((e) => e.name === "open" && e.path.includes("MOVED.json.tmp-"));
    const o = move(A, dest);
    await reached(h, o);
    await sleep10();
    const B = await computer("B");
    await note(B.repo, p, "B's work");
    h.go();
    expect(await o).toMatch(/^MoveVerificationError:/u);
    expect(existsSync(at("MOVED.json"))).toBe(false);
    expect(await said(note(B.repo, p, "B goes on"))).toBe("saved");
    await B.lib.close();
    await A.lib.close();
    const A2 = await computer("A");
    expect(await move(A2, `${dest} 2`)).toBe("saved");
    const now = notesIn(join(`${dest} 2`, p.folder, "changes"));
    expect([now.includes("B's work"), now.includes("B goes on")]).toEqual([true, true]);
  });
  it("the old place was marked and the note of it failed: asked again after the old place was opened anew, the move ends", async () => {
    await start();
    const A = await computer("A");
    const dest = join(w.kit.tmp, "Moved");
    moveSeams.fail = { at: "journal", after: "mark-old" };
    expect(await move(A, dest)).not.toBe("saved");
    expect(existsSync(at("MOVED.json"))).toBe(true);
    await A.lib.close();
    const lib = await openLib("A");
    expect([lib.mode, lib.readOnlyReason]).toEqual(["read-only", "moved"]);
    expect((await executeMove(lib, dest, { env, deps: deps("A") } as never)).verified).toBe(true);
  });
  it("a split: neither the project's folder is marked nor the old library's id changed", async () => {
    w.kit = await makeKit("ao-1151-");
    const p = await makeProject(w.kit, OPEN_GOV, false, "P1");
    const q = await makeProject(w.kit, OPEN_GOV, false, "P2");
    await w.kit.lib.close();
    const A = await computer("A");
    const h = holdAt((e) => e.name === "open" && e.path.includes("MOVED.json.tmp-"));
    const o = move(A, join(w.kit.tmp, "Moved"), { excludeProjectIds: [q.id] });
    await reached(h, o);
    await sleep10();
    const B = await computer("B");
    await note(B.repo, p, "B's work");
    const was = text("library.json");
    h.go();
    expect(await o).toMatch(/^MoveVerificationError:/u);
    expect([text("library.json"), existsSync(at(p.folder, "MOVED.json")), await said(note(B.repo, p, "B goes on"))]).toEqual([was, false, "saved"]);
  });
  it("the loss is known already and the other has closed again: the old place is not marked", async () => {
    const p = await start();
    const A = await computer("A");
    const dest = join(w.kit.tmp, "Moved");
    const switching = () => readdirSync(dest).some((n) => n.includes(".tmp-") && readFileSync(join(dest, n), "utf8").includes('"switching"'));
    const h = holdAt((e) => e.name === "rename" && e.path.startsWith(dest) && switching());
    const o = move(A, dest);
    await reached(h, o);
    await sleep10();
    const B = await computer("B");
    await note(B.repo, p, "B's work");
    await B.lib.close();
    await w.ticks.get("A")!();
    expect(A.lib.mode).toBe("read-only");
    h.go();
    expect(await o).toMatch(/^MoveVerificationError:/u);
    expect(existsSync(at("MOVED.json"))).toBe(false);
  });
  it("the old place opened anew after its mark, asleep before the mark is written again: refused, the other's lock stands", async () => {
    await start();
    const A = await computer("A");
    const dest = join(w.kit.tmp, "Moved");
    moveSeams.fail = { at: "journal", after: "mark-old" };
    expect(await move(A, dest)).not.toBe("saved");
    await A.lib.close();
    const lib = await openLib("A");
    const was = text("MOVED.json");
    const h = holdAt((e) => e.name === "open" && e.path.includes("MOVED.json.tmp-"));
    const o = executeMove(lib, dest, { env, deps: deps("A") } as never).then(() => "moved", (e: Error & { code?: string }) => e.code);
    await reached(h, o);
    await sleep10();
    lockOfB();
    h.go();
    expect([await o, text("MOVED.json"), holder()]).toEqual(["old-copy-in-use", was, "dev-B"]);
  });
});

describe("the old place's drive gives no answer from its mark on", () => {
  /** From the moment the old place is marked, no call on its lock file is answered; the returned call ends that. */
  function silentOnceMarked(): () => void {
    let end = () => {};
    w.after = (e) => {
      if (e.name !== "rename" || e.path !== at("MOVED.json")) return;
      w.after = undefined;
      end = silent();
    };
    return () => end();
  }
  const move = (lib: Library, dest: string, repo?: Repo) =>
    executeMove(lib, dest, { env, deps: deps("A", SOON), ...(repo ? { sourceRepo: repo } : {}) } as never).then((r) => r.verified, (e: Error & { code?: string }) => e.code ?? e.name);
  /** The three ways a move answers; each gives the old place's lock back by itself. */
  const WAYS: Array<[string, (dest: string) => Promise<() => Promise<unknown>>]> = [
    ["a move from the open library", async (dest) => {
      const A = await computer("A", SOON);
      return () => move(A.lib, dest, A.repo);
    }],
    ["a stopped move finished at its new place", async (dest) => {
      await stopped(dest);
      return () => finishMoveAt(dest, deps("A", SOON)).then((r) => r?.verified);
    }],
    ["a stopped move asked for again from the old place", async (dest) => {
      await stopped(dest);
      const lib = await openLib("A", SOON);
      return () => move(lib, dest);
    }],
  ];
  async function stopped(dest: string) {
    const A = await computer("A", SOON);
    moveSeams.fail = { at: "journal", after: "mark-old" };
    expect(await move(A.lib, dest, A.repo)).not.toBe(true);
    await A.lib.close();
    expect([existsSync(at("MOVED.json")), holder()]).toEqual([true, "none"]);
  }
  /** `way` asked with that silence: it has answered, and the lock file is there still. */
  async function answered(way: (dest: string) => Promise<() => Promise<unknown>>): Promise<() => void> {
    await start();
    const go = await way(join(w.kit.tmp, "Moved"));
    const end = silentOnceMarked();
    expect(await soon(go(), 4_000)).toBe(true);
    expect([existsSync(at("MOVED.json")), holder()]).toEqual([true, "dev-A"]);
    return end;
  }
  it.each(WAYS)("%s: it answers, and the lock goes once the drive answers", async (_name, way) => {
    const end = await answered(way);
    end();
    await vi.waitFor(() => expect(holder()).toBe("none"));
  });
  it.each(WAYS)("%s: another computer's lock laid there meanwhile stands", async (_name, way) => {
    const end = await answered(way);
    lockOfB();
    end();
    await wait(100);
    expect(holder()).toBe("dev-B");
  });
  it.each(WAYS)("%s: the lock cannot be removed when the drive answers: nothing is thrown late", async (_name, way) => {
    const late: unknown[] = [];
    const told = (e: unknown) => void late.push(e);
    process.on("unhandledRejection", told);
    try {
      const end = await answered(way);
      const failed = gate();
      end();
      w.before = (e) => {
        if (e.name !== "unlink" || e.path !== lockFile()) return undefined;
        failed.go();
        throw Object.assign(new Error("i/o error"), { code: "EIO" });
      };
      expect(await soon(failed.at.then(() => "failed"))).toBe("failed");
      await wait(50);
      expect([late, holder()]).toEqual([[], "dev-A"]);
    } finally {
      process.off("unhandledRejection", told);
    }
  });
  /** FR-1199 (3): from the moment the old place is marked, only the removal of its lock file is not answered (reads are). */
  function removalHeldOnceMarked() {
    const there = gate(), go = gate();
    w.after = (e) => {
      if (e.name !== "rename" || e.path !== at("MOVED.json")) return;
      w.after = undefined;
      w.before = (c) => {
        if (c.name !== "unlink" || c.path !== lockFile()) return undefined;
        w.before = undefined;
        there.go();
        return go.at;
      };
    };
    return { there: there.at, go: go.go };
  }
  it.each(WAYS)("%s: only the removal of the lock is late: it answers all the same, and the lock goes once the drive answers", async (_name, way) => {
    await start();
    const go = await way(join(w.kit.tmp, "Moved"));
    const h = removalHeldOnceMarked();
    expect(await soon(go(), 4_000)).toBe(true);
    expect([await soon(h.there.then(() => "removal under way"), 1_000), existsSync(at("MOVED.json")), holder()]).toEqual(["removal under way", true, "dev-A"]);
    h.go();
    await vi.waitFor(() => expect(holder()).toBe("none"));
  });
  it("FR-1199 (3): the deletion of the old copy asked for while that removal is late takes the lock only once it has ended", async () => {
    await start();
    const A = await computer("A", SOON);
    const h = removalHeldOnceMarked();
    expect(await move(A.lib, join(w.kit.tmp, "Moved"), A.repo)).toBe(true);
    await h.there;
    // The removal is held; from here on the lock's own writes are counted.
    const wrote: string[] = [];
    w.before = (e) => void (e.name === "open" && e.path.startsWith(`${lockFile()}.tmp-`) && wrote.push("lock"));
    const o = deleteOldCopy(root(), { confirm: true }, { deps: deps("A", SOON) }).then((r) => ({ kept: r.kept, rootRemoved: r.rootRemoved }), (e: Error & { code?: string }) => e.code ?? e.name);
    await wait(300);
    const early = [...wrote];
    h.go();
    expect({ early, answer: await soon(o), wrote }).toEqual({ early: [], answer: { kept: [], rootRemoved: true }, wrote: ["lock"] });
  });
  it("an ordinary close waits for the drive as ever", async () => {
    await start();
    const lib = await openLib("A", SOON);
    const end = silent();
    const closing = lib.close().then(() => "closed");
    expect(await Promise.race([closing, wait(600).then(() => "waits")])).toBe("waits");
    end();
    expect([await closing, holder()]).toEqual(["closed", "none"]);
  });
});

describe("a split stopped after its first mark, finished at its new place, asleep before the next mark in the old place", () => {
  /** A's split of P1 and P2 (P3 stays), stopped after its first mark; `open` is the one of the two that has none yet. */
  async function stopped(over = {}) {
    w.kit = await makeKit("ao-1151-");
    const two = [await makeProject(w.kit, OPEN_GOV, false, "P1"), await makeProject(w.kit, OPEN_GOV, false, "P2")];
    const stays = await makeProject(w.kit, OPEN_GOV, false, "P3");
    await w.kit.lib.close();
    const A = await computer("A");
    const dest = join(w.kit.tmp, "Moved");
    moveSeams.fail = { at: "split-mark", afterFolders: 1 };
    expect(await said(executeMove(A.lib, dest, { env, deps: deps("A"), sourceRepo: A.repo, excludeProjectIds: [stays.id] } as never))).not.toBe("saved");
    await A.lib.close();
    const marked = (p: { folder: string }) => existsSync(at(p.folder, "MOVED.json"));
    expect(two.filter(marked).length).toBe(1);
    const open = two.find((p) => !marked(p))!;
    const told: unknown[] = [];
    const finish = () => finishMoveAt(dest, deps("A", over)).then((r) => (r?.verified ? "finished" : "nothing"), (e: Error & { code?: string; kind?: string; detail?: unknown }) => {
      told.push(e.detail);
      return e.code ?? e.kind;
    });
    const again = (lib: Awaited<ReturnType<typeof openLib>>) => executeMove(lib, dest, { env, deps: deps("A", over), excludeProjectIds: [stays.id] } as never).then(() => "finished", (e: Error) => e.name);
    return { told, dest, stays, open, again, marked: () => marked(open), id: () => (JSON.parse(text("library.json")) as { libraryId: string }).libraryId, finish };
  }
  /** The finishing by A, held directly before it writes the mark of `open`. */
  async function finishing(over = {}) {
    const s = await stopped(over);
    const { open, finish } = s;
    const h = holdAt((e) => e.name === "open" && e.path.startsWith(at(open.folder, "MOVED.json.tmp-")));
    const o = finish();
    await reached(h, o);
    await sleep10();
    return { ...s, h, o };
  }
  it.each([["and goes on", false], ["and closes again", true]])("another computer works there %s: no mark, the old library keeps its id, and its work is not left behind", async (_name, closes) => {
    const { open, marked, id, h, o, finish } = await finishing();
    const B = await computer("B");
    expect(await said(note(B.repo, open, "B's work"))).toBe("saved");
    if (closes) await B.lib.close();
    const was = id();
    h.go();
    expect([await o, marked(), id(), holder()]).toEqual(["old-copy-in-use", false, was, closes ? "none" : "dev-B"]);
    if (!closes) {
      expect(await said(note(B.repo, open, "B goes on"))).toBe("saved");
      await B.lib.close();
    }
    expect([await finish(), marked()]).toEqual(["source-changed", false]); // what B saved there is seen
  });
  it("nobody else came: it ends as always, and the old place's lock is given back", async () => {
    const { marked, h, o } = await finishing();
    h.go();
    expect([await o, marked(), holder()]).toEqual(["finished", true, "none"]);
  });
  /** The finishing by A, asleep at the reading of the old place's lock before (`taken`: after) its own is written there. */
  async function asleepAtLock(taken: boolean, asked = false) {
    const s = await stopped();
    const lib = asked ? await openLib("A") : undefined;
    let written = false;
    w.before = (e) => {
      if (e.name === "rename" && e.path === lockFile()) written = true;
    };
    const h = holdAt((e) => written === taken && e.name === "readFile" && e.path === lockFile(), taken ? "after" : "before");
    const o = lib ? s.again(lib) : s.finish();
    await reached(h, o);
    await sleep10();
    return { ...s, h, o, lib };
  }
  it("asleep before the old place's lock is taken, another computer saves and closes: no mark", async () => {
    const { open, marked, h, o, finish } = await asleepAtLock(false);
    const B = await computer("B");
    expect(await said(note(B.repo, open, "B's work"))).toBe("saved");
    await B.lib.close();
    h.go();
    expect([await o, marked(), holder()]).toEqual(["source-changed", false, "none"]);
    expect([await finish(), marked(), holder()]).toEqual(["source-changed", false, "none"]);
  });
  it("asleep in the last reading as that lock is taken, another computer opens the old library: no mark, its lock stands", async () => {
    const { open, marked, h, o } = await asleepAtLock(true);
    const B = await computer("B");
    h.go();
    expect([await o, marked(), holder()]).toEqual(["old-copy-in-use", false, "dev-B"]);
    expect(await said(note(B.repo, open, "B goes on"))).toBe("saved");
    await B.lib.close();
  });
  it("another computer worked there and closed; the same move asked again from the old place: no mark", async () => {
    const { dest, stays, open, marked, id } = await stopped();
    const was = id();
    const B = await computer("B");
    expect(await said(note(B.repo, open, "B's work"))).toBe("saved");
    await B.lib.close();
    const lib = await openLib("A");
    expect(await executeMove(lib, dest, { env, deps: deps("A"), excludeProjectIds: [stays.id] } as never).catch((e: Error) => e.name)).toBe("MoveVerificationError");
    expect([marked(), id(), holder()]).toEqual([false, was, "none"]);
    await lib.close();
  });
  it("the same move asked again from the old place, asleep before that lock is taken, while another computer saves and closes: no mark", async () => {
    const { h, o, open, marked, lib } = await asleepAtLock(false, true);
    const B = await computer("B");
    expect(await said(note(B.repo, open, "B's work"))).toBe("saved");
    await B.lib.close();
    h.go();
    expect([await o, marked(), holder()]).toEqual(["MoveVerificationError", false, "none"]);
    await lib!.close();
  });
  it("the same move asked again from the old place, where nobody worked, ends and gives the lock back", async () => {
    let on = 0;
    const { again, marked } = await stopped({ setInterval: () => (on++, {}), clearInterval: () => void on-- });
    const lib = await openLib("A");
    expect([await again(lib), marked(), holder(), on]).toEqual(["finished", true, "none", 0]);
    await lib.close();
  });
  it("the heartbeat on the old place ends with its lock", async () => {
    let on = 0;
    const { finish } = await stopped({ setInterval: () => (on++, {}), clearInterval: () => void on-- });
    expect([await finish(), on, holder()]).toEqual(["finished", 0, "none"]);
  });
  it("no answer from the old place: not marked; asked again when the drive answers, it ends", async () => {
    const { told, marked, h, o, finish } = await finishing(SOON);
    silentFor(600);
    h.go();
    expect([await o, marked(), holder()]).toEqual(["old-copy-unreachable", false, "none"]);
    expect(told).toEqual([{ oldRoot: root() }]); // the sentence names the place
    expect([await finish(), marked()]).toEqual(["finished", true]);
  });
});
