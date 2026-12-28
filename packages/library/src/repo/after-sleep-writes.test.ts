/** FR-1188: the writes into the library that a change's own checks do not cover: each asks for the lock directly before it. */
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyChain, type Project } from "@ao/core";
import { addCustomStyle, bundleAvailable } from "../citation/custom-styles.js";
import { KeyRing } from "../crypto/keys.js";
import { MOVED_AWAY_RECORD, backupProject, backupSeams, forgetRecordedMovedAwayBackups, listBackups, recordMovedAwayBackups, setRetentionRetry } from "../export/backup.js";
import { addSource, makeKit } from "../export/test-kit.js";
import { tempPathFor } from "../fs/atomic.js";
import { IndexHandle, openIndex } from "../index/db.js";
import { rebuildIndex } from "../index/rebuild.js";
import { createIndexSink } from "../index/sink.js";
import { appendJobRecords, claimJobRecord, compactJobJournal, markLegacyJobs, readJobJournal, upgradeLegacyJobs, type JobRecord } from "../job-journal.js";
import { createRun, discardRun, recordRunItem, requeueFailedItems, setRunItems, setRunState, setRunTitle } from "../lists/run-journal.js";
import { addToTranscriptionList, markTranscriptionEntry, readTranscriptionList, setTranscriptionListState, stopTranscriptionList } from "../lists/transcription-list.js";
import { MOVE_JOURNAL, giveUpLock, holdLibrary, holdsLibrary, markOffline, markOnline, openLibrary } from "../library.js";
import { deleteOldCopy, executeMove, finishMoveAt, moveSeams } from "../move.js";
import { reconnect } from "../reconnect.js";
import { destroyRaw, recordOldCopyDeleted, resumeDestruction } from "../retention.js";
import { transcriptVersions } from "../source-actions.js";
import { transcriptionJob, transcriptionRerun } from "../transcription-jobs.js";
import { WorkerClient, cancelPendingJob, type JobResult, type ResumeExtras } from "../worker-client.js";
import { stubWorker, type StubJob } from "../worker-testing.js";
import { AuditStore } from "./audit-store.js";
import { attentionSeams, markForSetAside, moveOutboxIntoProject, readOutbox, removeAttention, settleAttention, writeAttention, writeOutbox, type AttentionRecord } from "./attention.js";
import { projectDataKey, recordOrMark, removeProjectAttention, writeProjectAttention } from "./repo.js";
import { openTestRepo, seams } from "./testing.js";
import type { RepoCore } from "./state.js";
import { FAST, OPEN_GOV, PASS, REFUSED, SOON, at, cleanUp, computer, deps, gate, holdAt, holder, lockFile, lockOfB, makeProject, note, openLib, openRepoOn, root, said, silent, sleep10, soon, start, text, w, wait, type Call } from "./sleep-test-kit.js";

const env = { homeDir: "/nowhere", platform: "linux", mounts: [{ path: "/", removable: false, network: false }] } as never;
const coreOf = (r: unknown) => (r as { core: RepoCore }).core;
const closers: Array<() => Promise<void> | void> = [];
type Computer = Awaited<ReturnType<typeof computer>>;

/** Every file below `rel` with what is in it. */
function files(rel: string): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (r: string) => {
    for (const e of existsSync(at(r)) ? readdirSync(at(r), { withFileTypes: true }) : []) {
      if (e.isDirectory()) visit(`${r}/${e.name}`);
      else out[`${r}/${e.name}`] = readFileSync(at(r, e.name), "latin1");
    }
  };
  visit(rel);
  return out;
}

/** What came first: `work` ended, or it was held. Then the computer sleeps, and another has the library. */
async function taken(h: ReturnType<typeof holdAt>, work: Promise<unknown>): Promise<void> {
  expect(await Promise.race([h.there.then(() => "there"), work])).toBe("there");
  await sleep10();
  lockOfB();
}
/** Every file put in its place below `dir` from now on, also one that is replaced again or goes. */
function putBelow(dir: string): string[] {
  const put: string[] = [];
  w.before = (e) => void (e.name === "rename" && e.path.startsWith(dir) && put.push(e.path));
  w.afterRename = (path) => void (path.startsWith(dir) && put.push(path));
  return put;
}
/** `work`, asleep at `when` while another computer takes the library: its answer, and whether what lies at `rel` is as it was. */
async function asleepIn(rel: string, when: (e: Call) => boolean, work: () => Promise<unknown>, side: "before" | "after" = "before") {
  const h = holdAt(when, side);
  const o = said(work());
  await taken(h, o);
  const was = files(rel);
  const put = putBelow(at(rel));
  h.go();
  const answer = await o;
  // A temporary copy that waits beside its place is this computer's own, and goes.
  const real = (all: Record<string, string>) => Object.fromEntries(Object.entries(all).filter(([n]) => !n.includes(".tmp-")));
  return { answer, same: !put.length && JSON.stringify(real(files(rel))) === JSON.stringify(real(was)) };
}
const UNTOUCHED = { answer: REFUSED, same: true };

afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  backupSeams.crashAt = backupSeams.beforeCommit = backupSeams.stateWrite = moveSeams.fail = moveSeams.crashInDelete = undefined;
  attentionSeams.failRestrict = seams.failAuditAppendFor = undefined;
  await cleanUp();
});

describe("the backups' own files", () => {
  const LIST = "Backups/backups-manifest.json";
  const STATE = "Backups/backups-state.json";
  async function backedUp(): Promise<{ p: Project; A: Computer; made: { path: string } }> {
    const p = await start();
    const A = await computer("A");
    return { p, A, made: await backupProject(A.repo, p.id, { locationEnv: env }) };
  }

  it("the list: the other's list stands, and the finished backup is found by the next opening", async () => {
    const { p, A } = await backedUp();
    w.kit.clock.now = new Date(w.kit.clock.now.getTime() + 120_000);
    const h = holdAt((e) => e.name === "open" && e.path.includes("backups-manifest.json.tmp-"));
    const o = said(backupProject(A.repo, p.id, { locationEnv: env }));
    await taken(h, o);
    const was = [text(LIST), text(STATE)];
    h.go();
    await o;
    expect([text(LIST), text(STATE)]).toEqual(was);
    await A.lib.close();
    await sleep10();
    const C = await computer("C");
    expect((await listBackups(C.repo, p.id)).length).toBe(2);
  });
  it("the list, no answer for a moment as it is written: the record of the finished backup stays, and it is listed next time", async () => {
    const p = await start();
    const A = await computer("A", SOON);
    await backupProject(A.repo, p.id, { locationEnv: env }); // a list is there, so that a missing entry is not found again by itself
    w.kit.clock.now = new Date(w.kit.clock.now.getTime() + 120_000);
    const h = holdAt((e) => e.name === "open" && e.path.includes("backups-manifest.json.tmp-"));
    const o = said(backupProject(A.repo, p.id, { locationEnv: env }));
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there");
    await sleep10();
    const end = silent();
    // The drive answers again directly after the list was refused: the record must not go without it.
    let refused = false;
    w.after = (e) => {
      if ((e.name !== "rm" && e.name !== "unlink") || !e.path.includes("backups-manifest.json.tmp-")) return;
      refused = true;
      end();
    };
    h.go();
    await o;
    end();
    expect(refused).toBe(true);
    expect([A.lib.mode, (await listBackups(A.repo, p.id)).length]).toEqual(["read-write", 2]);
  });
  it("the notes on backups: the other's notes stand", async () => {
    const { p, A } = await backedUp();
    const r = await asleepIn("Backups", (e) => e.name === "open" && e.path.includes("backups-state.json.tmp-"), () => backupProject(A.repo, p.id, { locationEnv: env }));
    expect(r).toEqual(UNTOUCHED);
  });
  it("a backup not recorded yet: what it made is left to the other computer, as after a crash", async () => {
    const p = await start();
    const A = await computer("A");
    const there = gate(), go = gate();
    backupSeams.beforeCommit = async () => {
      there.go();
      await go.at;
    };
    const o = said(backupProject(A.repo, p.id, { locationEnv: env }));
    await there.at;
    await sleep10();
    lockOfB();
    const was = files("Backups");
    go.go();
    expect([await o, files("Backups")]).toEqual([REFUSED, was]);
    backupSeams.beforeCommit = undefined;
    await A.lib.close();
    await sleep10();
    const C = await computer("C");
    expect(await listBackups(C.repo, p.id)).toEqual([]);
    expect(Object.keys(files("Backups")).filter((n) => n.includes(".zip"))).toEqual([]);
  });
  it("a list that cannot be read is not put aside there", async () => {
    const { p, A } = await backedUp();
    writeFileSync(at(LIST), "not a list");
    const r = await asleepIn("Backups", (e) => e.name === "readFile" && e.path === at(LIST), () => listBackups(A.repo, p.id), "after");
    expect(r).toEqual({ answer: "saved", same: true });
  });
  it("such a list read anew is not written into the other's library", async () => {
    const { p, A } = await backedUp();
    writeFileSync(at(LIST), "not a list");
    const r = await asleepIn("Backups", (e) => e.name === "open" && e.path.includes("backups-manifest.json.tmp-"), () => listBackups(A.repo, p.id));
    expect(r).toEqual({ answer: "saved", same: true }); // a reading: its answer stands
  });
  const RETRY = { firstFailedAt: "2026-11-10T09:00:00.000Z", lastRecordedAt: "2026-11-10T09:00:00.000Z", attemptsSinceRecord: 1 };
  it("the notes, gone when the last one goes: the other's file is not taken away, nor a folder made for a first one", async () => {
    await start();
    const A = await computer("A");
    await setRetentionRetry(A.repo, "a", RETRY);
    backupSeams.stateWrite = async () => {
      await sleep10();
      lockOfB();
    };
    const was = files("Backups");
    expect([await said(setRetentionRetry(A.repo, "a", undefined, { dropIfEmpty: true })), files("Backups")]).toEqual([REFUSED, was]);
    backupSeams.stateWrite = undefined;
    await A.lib.close();
    await sleep10();
    const C = await computer("C");
    rmSync(at("Backups"), { recursive: true });
    await sleep10();
    lockOfB();
    expect([await said(setRetentionRetry(C.repo, "a", RETRY)), existsSync(at("Backups"))]).toEqual([REFUSED, false]);
  });
  it("a finished archive, on a drive without hard links: it does not get its name there", async () => {
    const p = await start();
    const A = await computer("A");
    let tried = false;
    const h = holdAt((e) => tried && e.name === "rename" && e.path === at(STATE), "after"); // its record says that it is named now
    w.before = (e) => {
      if (e.name !== "link") return;
      tried = true;
      throw Object.assign(new Error("no links"), { code: "ENOTSUP" });
    };
    const o = said(backupProject(A.repo, p.id, { locationEnv: env }));
    await taken(h, o);
    const named = () => Object.keys(files("Backups")).filter((n) => n.endsWith(".zip"));
    expect(named()).toEqual([]);
    h.go();
    expect([await o, named()]).toEqual([REFUSED, []]);
  });
  it("the record of moved backups to forget: not put there without the lock", async () => {
    const { A, made } = await backedUp();
    const name = made.path.split("/").pop()!;
    const r = await asleepIn("Backups", (e) => e.name === "open" && e.path.includes(".tmp-"), () => recordMovedAwayBackups(root(), [name], [], () => holdLibrary(A.lib)));
    expect(r).toEqual(UNTOUCHED);
  });
});

describe("the record of moved backups", () => {
  it("acted on, it is not taken away there", async () => {
    await start();
    const A = await computer("A");
    mkdirSync(at("Backups"), { recursive: true });
    writeFileSync(at("Backups", MOVED_AWAY_RECORD), "not a record");
    let n = 0;
    const r = await asleepIn("Backups", (e) => e.path === at("Backups", MOVED_AWAY_RECORD) && e.name === "readFile" && ++n === 2, () => forgetRecordedMovedAwayBackups(A.repo), "after");
    expect(r).toEqual({ answer: "saved", same: true });
  });
});

describe("the later look at a destruction", () => {
  const RAW = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;
  /** A recording with a backup that holds it. */
  async function recorded() {
    w.kit = await makeKit("ao-1188-");
    const p = await makeProject(w.kit, RAW, false, "P1");
    const f = join(w.kit.tmp, "interview.mp3");
    writeFileSync(f, "RAW interview audio bytes");
    const sf = await addSource(w.kit, p, { type: "interview", title: "Interview one", identifiable: true, files: [{ path: f, role: "original", handling: "copy" }] });
    const old = await backupProject(w.kit.repo, p.id, { locationEnv: env });
    await w.kit.lib.close();
    w.kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const A = await computer("A");
    return { p, A, old, destroy: () => destroyRaw(A.repo, p.id, [sf.assets[0]!.id], "tester") };
  }
  it("a backup that a destruction names is not removed from the other's library", async () => {
    const { A, old, destroy } = await recorded();
    // Held at its last look at the archive once the file itself is gone from the project.
    const h = holdAt((e) => e.path === old.path && !Object.values(files("Projects")).includes("RAW interview audio bytes"), "after");
    const o = said(destroy());
    await taken(h, o);
    const was = readFileSync(old.path);
    h.go();
    await o;
    expect(existsSync(old.path) && readFileSync(old.path).equals(was)).toBe(true);
    expect(A.lib.mode).toBe("read-only");
  });
  it("the look after a sleep, no answer about the lock: it looks at nothing and writes nothing", async () => {
    const { p, A, destroy } = await recorded();
    await destroy();
    await A.lib.close();
    const C = await computer("C", SOON);
    await sleep10();
    const end = silent();
    const read: string[] = [];
    w.after = (e) => { if (e.path.includes("/audit/") || e.path.includes("/retention/")) read.push(e.path); };
    const was = files("Projects");
    expect(await resumeDestruction(C.repo, p.id)).toEqual([]);
    await recordOldCopyDeleted(C.repo, p.id, "an old copy"); // the look after an old copy was deleted: the same
    expect([read, files("Projects")]).toEqual([[], was]);
    end();
  });
});

describe("the jobs' journal", () => {
  const journal = (p: Project) => `${p.folder}/jobs/journal.jsonl`;
  const rec = (p: Project, id: string, status = "done"): JobRecord => ({ v: 1, id, projectId: p.id, kind: "ocr", status, createdAt: "2026-11-10T09:00:00.000Z", updatedAt: "2026-11-10T09:00:00.000Z" }) as JobRecord;
  async function journalled() {
    const p = await start();
    const A = await computer("A");
    await appendJobRecords(root(), p.folder, null, [rec(p, "one", "queued")]);
    return { p, A, hold: () => holdLibrary(A.lib) };
  }
  const reading = (p: Project) => (e: Call) => e.path === at(journal(p));

  it("a new line is not added to the other's journal", async () => {
    const { p, hold } = await journalled();
    expect(await asleepIn(p.folder, reading(p), () => appendJobRecords(root(), p.folder, null, [rec(p, "two")], hold), "after")).toEqual(UNTOUCHED);
  });
  it("a claim: the same", async () => {
    const { p, hold } = await journalled();
    const old = JSON.parse(text(journal(p)).trim()) as JobRecord;
    expect(await asleepIn(p.folder, reading(p), () => claimJobRecord(root(), p.folder, null, old, { ...old, status: "running" } as JobRecord, hold), "after")).toEqual(UNTOUCHED);
  });
  it("the first line of all: no folder is made there", async () => {
    const p = await start();
    const A = await computer("A");
    await sleep10();
    lockOfB();
    expect(await said(appendJobRecords(root(), p.folder, null, [rec(p, "one")], () => holdLibrary(A.lib)))).toBe(REFUSED);
    expect(existsSync(at(p.folder, "jobs"))).toBe(false);
  });
  it("a cut line is not taken away: the other computer may be writing it", async () => {
    const { p, hold } = await journalled();
    writeFileSync(at(journal(p)), `${text(journal(p))}{"v":1,"id":"tw`);
    expect(await asleepIn(p.folder, reading(p), () => appendJobRecords(root(), p.folder, null, [rec(p, "three")], hold), "after")).toEqual(UNTOUCHED);
  });
  it("a line whose writing fails after the library was taken over: the other's line is not cut away", async () => {
    const { p, hold } = await journalled();
    const was = text(journal(p));
    let on = true;
    w.beforeFsync = () => {
      if (!on || !text(journal(p)).includes('"two"')) return;
      on = false;
      w.kit.clock.now = new Date(w.kit.clock.now.getTime() + 10 * 60_000);
      lockOfB();
      writeFileSync(at(journal(p)), `${was}{"of":"B"}\n`);
      throw Object.assign(new Error("io"), { code: "EIO" });
    };
    await said(appendJobRecords(root(), p.folder, null, [rec(p, "two")], hold));
    expect([on, text(journal(p))]).toEqual([false, `${was}{"of":"B"}\n`]);
  });
  it("the journal made smaller does not take the place of the other's", async () => {
    const { p, hold } = await journalled();
    for (let i = 0; i < 6; i++) await appendJobRecords(root(), p.folder, null, [rec(p, "one", "queued")]);
    const r = await asleepIn(p.folder, (e) => e.name === "open" && e.path.includes("journal.jsonl.tmp-"), () => compactJobJournal(root(), p.folder, p.id, null, 1, undefined, hold));
    expect(r).toEqual(UNTOUCHED);
  });
  it("the leftover of a journal being made smaller: the other computer's is not removed", async () => {
    const { p, hold } = await journalled();
    const own = tempPathFor(at(journal(p)));
    writeFileSync(own, "B's");
    await sleep10();
    lockOfB();
    expect([await said(compactJobJournal(root(), p.folder, p.id, null, 1, undefined, hold)), existsSync(own)]).toEqual([REFUSED, true]);
  });
  it("jobs an older version kept in the index: not carried into the other's journal", async () => {
    const { p, A, hold } = await journalled();
    const db = openIndex(root());
    try {
      db.prepare("INSERT INTO jobs (id, project_id, kind, status, payload_json, created_at) VALUES ('old', ?, 'ocr', 'queued', '{}', '2026-11-01T00:00:00.000Z')").run(p.id);
      markLegacyJobs(db);
      const was = text(journal(p));
      await sleep10();
      lockOfB();
      const out = await upgradeLegacyJobs(db, root(), A.repo && new KeyRing(), hold);
      expect([text(journal(p)), out.errors.length]).toEqual([was, 1]);
    } finally {
      db.close();
    }
  });

  /** Such jobs of an encrypted project, met at its unlock; `other`: the library is open on another computer already. */
  async function older(other = false) {
    const p = await start(true);
    if (other) lockOfB();
    const lib = await openLib("A");
    const ring = new KeyRing();
    const handle = new IndexHandle(root());
    closers.push(() => handle.close());
    handle.db.prepare("INSERT INTO jobs (id, project_id, kind, status, payload_json, created_at) VALUES ('old', ?, 'ocr', 'done', '{}', '2026-11-01T00:00:00.000Z')").run(p.id);
    markLegacyJobs(handle.db);
    const repo = await openTestRepo(lib, ring, { clock: () => w.kit.clock.now, tz: "UTC", actor: "tester", scryptN: FAST, index: createIndexSink(handle, { root: root(), keyRing: ring }) });
    const load = handle.loadOnLiveDb.bind(handle);
    /** Runs once the unlock is recorded, as the index begins to read the project. */
    const asItReads = (fn: () => Promise<void>) => (handle.loadOnLiveDb = (async (f: never) => (await fn(), load(f))) as never);
    return { p, lib, ring, handle, repo, asItReads };
  }
  it("the same at the unlock of an encrypted project: asleep before it, asleep in it, or the library was open elsewhere from the start", async () => {
    const before = await older();
    await sleep10();
    lockOfB();
    await before.repo.unlockProject(before.p.id, PASS);
    expect([before.lib.mode, text(journal(before.p))]).toEqual(["read-only", "GONE"]);
    await cleanUp();

    const during = await older();
    during.asItReads(async () => {
      await sleep10();
      lockOfB();
    });
    await during.repo.unlockProject(during.p.id, PASS);
    expect([during.lib.mode, text(journal(during.p))]).toEqual(["read-only", "GONE"]);
    await cleanUp();

    const elsewhere = await older(true);
    await elsewhere.repo.unlockProject(elsewhere.p.id, PASS);
    expect([elsewhere.lib.mode, text(journal(elsewhere.p))]).toEqual(["read-only", "GONE"]);
    // Kept for a computer that may write.
    expect(elsewhere.handle.db.prepare("SELECT id FROM jobs").all()).toEqual([{ id: "old" }]);
  });
  it("asleep in the unlock, and nobody else came: they are carried over", async () => {
    const { p, repo, asItReads } = await older();
    asItReads(sleep10);
    await repo.unlockProject(p.id, PASS);
    expect(text(journal(p))).not.toBe("GONE");
    expect(text(journal(p)).trim().split("\n").length).toBe(1);
  });
  it("the same as the index is built anew", async () => {
    const { p, lib, ring, handle, repo, asItReads } = await older();
    asItReads(() => Promise.reject(new Error("not read"))); // the unlock leaves them, so that the building meets them
    await repo.unlockProject(p.id, PASS);
    await sleep10();
    lockOfB();
    await said(rebuildIndex(handle, ring, lib));
    expect(text(journal(p))).toBe("GONE");
  });

  const oneFile = (job: StubJob) => writeFileSync(join(job.body.output, "t.json"), "{}");
  /** A worker client on A's library, and a job for it. */
  async function client(A: Computer, made: (job: StubJob) => unknown = oneFile) {
    const token = "stub-token-0123456789";
    const worker = await stubWorker(async (job) => {
      mkdirSync(job.body.output, { recursive: true });
      await made(job);
      return { status: "done", result: { output: job.body.output, meta: {} } };
    }, { token, closers });
    const dir = at(".tmp", "test-files");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "in.txt"), "input");
    return { worker, c: new WorkerClient({ repo: A.repo, worker, pollMs: 5 } as never), job: { type: "audio.transcribe", input: join(dir, "in.txt"), inputEncrypted: false, output: join(dir, "out"), params: {} } as never };
  }
  it("a job that ended while the drive gives no answer about the lock: recorded as done once it answers, never as failed", async () => {
    const p = await start();
    const A = await computer("A", SOON);
    const { c, job } = await client(A);
    let stored = 0;
    const finish = async () => {
      stored++;
      await sleep10();
      setTimeout(silent(), 500);
    };
    expect(await said(c.submit(p.id, { ...(job as object), finish } as never))).toBe("saved");
    expect([stored, text(journal(p)).trim().split("\n").map((l) => (JSON.parse(l) as JobRecord).status)]).toEqual([1, ["queued", "running", "done"]]);
  });
  it("the same, and the library is closed meanwhile: the wait ends, and the job stays unfinished", async () => {
    const p = await start();
    const A = await computer("A", SOON);
    const { c, job } = await client(A);
    let end = () => {};
    let closing: Promise<void> | undefined;
    const finish = async () => {
      await sleep10();
      end = silent();
      setTimeout(() => (closing = A.lib.close()), 50);
    };
    expect(await soon(said(c.submit(p.id, { ...(job as object), finish } as never)))).toBe("ReadOnlyLibraryError:");
    end();
    await closing;
    expect(text(journal(p)).trim().split("\n").map((l) => (JSON.parse(l) as JobRecord).status)).toEqual(["queued", "running"]);
  });
  /** A job of an encrypted project whose outcome is stored, waiting for an answer about the lock. */
  async function waitsForAnswer(over = SOON) {
    const p = await start(true);
    const A = await computer("A", over);
    await A.repo.unlockProject(p.id, PASS);
    const { c, job } = await client(A);
    let end = () => {};
    const stored = gate();
    const finish = async () => {
      await sleep10();
      end = silent();
      stored.go();
    };
    const o = said(c.submit(p.id, { ...(job as object), finish } as never));
    await Promise.race([stored.at, o]);
    await wait(50);
    const keys = [...(c as unknown as { keys: Map<string, { key: Uint8Array }> }).keys.values()];
    expect(keys.map((k) => k.key.some((x) => x !== 0))).toEqual([true]);
    return { p, A, c, o, end: () => end(), wiped: () => keys.every((k) => k.key.every((x) => x === 0)) };
  }
  const lines = (p: Project) => text(journal(p)).trim().split("\n").length;
  it("the same, and its project is locked meanwhile: within the bound the job is left unfinished and its key is gone", async () => {
    const { p, A, o, end, wiped } = await waitsForAnswer();
    A.repo.lockProject(p.id);
    expect([await soon(o), wiped()]).toEqual(["ProjectLockedError:", true]);
    end();
    await wait(300);
    expect(lines(p)).toBe(2);
  });
  it("the same with a drive that is waited for longer: the lock does not wait for it a second time", async () => {
    const { A, o, end, wiped } = await waitsForAnswer({ lockAnswerMs: 4_000 });
    A.repo.lockProject((A.repo.listProjects()[0] as Project).id);
    expect([await soon(o, 3_200), wiped()]).toEqual(["ProjectLockedError:", true]);
    end();
  });
  it("the same, and its project is locked, but the drive answers soon after: done", async () => {
    const { p, A, o, end, wiped } = await waitsForAnswer();
    A.repo.lockProject(p.id);
    setTimeout(end, 300);
    expect([await soon(o), wiped(), lines(p)]).toEqual(["saved", true, 3]);
  });
  it("the same, and the client is closed first, as the app does: the close does not wait for the drive", async () => {
    const { p, c, o, end, wiped } = await waitsForAnswer();
    expect([await soon(c.close().then(() => "closed")), await soon(o), wiped()]).toEqual(["closed", "WorkerUnavailableError:", true]);
    end();
    await wait(300);
    expect(lines(p)).toBe(2);
  });

  type Ran = Awaited<ReturnType<typeof outcomeStored>>;
  /** A job of an encrypted project whose outcome is stored, left unfinished because the drive gave no answer; it answers again. */
  async function outcomeStored(end: "locked" | "closed" | "offline" | "lost", made?: (job: StubJob) => unknown, real = false) {
    w.kit = await makeKit("ao-1188-");
    const p = await makeProject(w.kit, OPEN_GOV, true, "P1");
    const f = join(w.kit.tmp, "talk.mp3");
    writeFileSync(f, "sound");
    const sourceId = (await addSource(w.kit, p, { type: "audio" as never, title: "Talk", files: [{ path: f, role: "original", handling: "copy" }] })).source.id;
    await w.kit.lib.close();
    const A = await computer("A", SOON);
    await A.repo.unlockProject(p.id, PASS);
    const { c, job, worker } = await client(A, made);
    const it = { p, A, c, worker, sourceId, finished: 0, ended: [] as unknown[], input: (job as { input: string }).input };
    const store = real ? await transcriptionJob(A.repo, p.id, sourceId, { model: "small" }, { id: "019a7000-0000-7000-8000-000000000001" }) : undefined;
    let answer = () => {};
    const stored = gate();
    const finish = async (r: JobResult) => {
      it.finished++;
      await store?.finish!(r);
      await sleep10();
      answer = silent();
      stored.go();
    };
    const o = said(c.submit(p.id, { ...(store ?? (job as object)), finish } as never));
    expect(await Promise.race([stored.at.then(() => "stored"), o])).toBe("stored");
    await wait(50);
    if (end === "locked") A.repo.lockProject(p.id);
    else if (end === "closed") await c.close();
    else if (end === "offline") void markOffline(A.lib);
    else giveUpLock(A.lib);
    // Read-only by now, the library records no end, and the caller has its result.
    expect(await soon(o)).toBe({ locked: "ProjectLockedError:", closed: "WorkerUnavailableError:", offline: "saved", lost: "saved" }[end]);
    answer();
    await wait(50);
    // The job's wait for the drive goes on behind it, one check after another, each with its own limit. A step that joins
    // a check begun in the silence is refused with it: the lock is sure again before the test goes on.
    if (end === "locked") while (!(await holdsLibrary(A.lib))) await wait(5);
    return it;
  }
  /** The pending jobs taken up again, as the service does it. */
  const resumed = (r: Ran, A = r.A, c = r.c, before: () => unknown = () => {}) =>
    c.resumePending(r.p.id, {
      prepare: async (rec): Promise<ResumeExtras> => {
        await before();
        return {
          input: r.input,
          output: at(rec.job!.output),
          finish: async () => void r.finished++,
          onEnd: (o) => void r.ended.push({ claimed: o.claimed, ...(o.error === undefined ? {} : { error: String(o.error) }) }),
        };
      },
    });
  const newest = async (r: Ran, repo = r.A.repo) => [...(await readJobJournal(root(), r.p.folder, r.p.id, projectDataKey(repo, r.p.id))).records.values()].map((x) => x.status);

  it("a job whose outcome is stored, left unfinished by the lock of its project: at the unlock it is recorded as done and does not run again", async () => {
    const r = await outcomeStored("locked");
    await r.A.repo.unlockProject(r.p.id, PASS);
    expect(await newest(r)).toEqual(["running"]);
    expect(await resumed(r)).toEqual([{ id: expect.any(String), projectId: r.p.id }]);
    expect([r.worker.jobs.size, r.finished, await newest(r), r.ended]).toEqual([1, 1, ["done"], [{ claimed: true }]]);
    expect(await resumed(r)).toEqual([]);
  });
  it("the same, and the library is closed and opened again here", async () => {
    const r = await outcomeStored("closed");
    await r.A.lib.close();
    const again = await computer("A", SOON);
    await again.repo.unlockProject(r.p.id, PASS);
    const c = new WorkerClient({ repo: again.repo, worker: r.worker, pollMs: 5 } as never);
    expect(await resumed(r, again, c)).toEqual([{ id: expect.any(String), projectId: r.p.id }]);
    expect([r.worker.jobs.size, r.finished, await newest(r, again.repo), r.ended]).toEqual([1, 1, ["done"], [{ claimed: true }]]);
  });
  it("the same when the library's folder was found gone meanwhile, and is back", async () => {
    const r = await outcomeStored("offline");
    expect(await newest(r)).toEqual(["running"]);
    await markOnline(r.A.lib);
    expect(await resumed(r)).toEqual([{ id: expect.any(String), projectId: r.p.id }]);
    expect([r.worker.jobs.size, r.finished, await newest(r), r.ended]).toEqual([1, 1, ["done"], [{ claimed: true }]]);
  });
  it("the same when the lock was given up meanwhile, and the library is opened again here", async () => {
    const r = await outcomeStored("lost");
    expect(await newest(r)).toEqual(["running"]);
    await r.c.close();
    await r.A.lib.close();
    const again = await computer("A", SOON);
    await again.repo.unlockProject(r.p.id, PASS);
    const c = new WorkerClient({ repo: again.repo, worker: r.worker, pollMs: 5 } as never);
    expect(await resumed(r, again, c)).toEqual([{ id: expect.any(String), projectId: r.p.id }]);
    expect([r.worker.jobs.size, r.finished, await newest(r, again.repo), r.ended]).toEqual([1, 1, ["done"], [{ claimed: true }]]);
  });
  it("the same, and the drive gives no answer again as that is written: nothing is sent, and the next time it is recorded", async () => {
    const r = await outcomeStored("locked");
    await r.A.repo.unlockProject(r.p.id, PASS);
    let answer = () => {};
    expect(await resumed(r, r.A, r.c, async () => {
      await sleep10();
      answer = silent();
    })).toEqual([]);
    answer();
    await wait(50);
    expect([r.worker.jobs.size, r.finished, await newest(r), r.ended]).toEqual([1, 1, ["running"], [{ claimed: false }]]);
    await resumed(r);
    expect([r.worker.jobs.size, r.finished, await newest(r), r.ended]).toEqual([1, 1, ["done"], [{ claimed: false }, { claimed: true }]]);
  });
  it("the same with a real transcription: the recording has one transcript", async () => {
    const r = await outcomeStored("locked", (job) => {
      writeFileSync(join(job.body.output, "segments.json"), JSON.stringify([{ start: 0, end: 2, text: `Welcome ${job.id}.`, lang: "en", flags: [] }]));
      writeFileSync(join(job.body.output, "transcript.vtt"), `WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome ${job.id}.\n`);
    }, true);
    await r.A.repo.unlockProject(r.p.id, PASS);
    const out = await r.c.resumePending(r.p.id, { prepare: (rec) => transcriptionRerun(r.A.repo, rec) });
    expect(out.map((x) => x.error)).toEqual([undefined]);
    expect([r.worker.jobs.size, transcriptVersions(await r.A.repo.getSource(r.p.id, r.sourceId)).length, await newest(r)]).toEqual([1, 2, ["done"]]);
  });
  it("a job without such a step, and one whose step did not succeed, run again as before", async () => {
    const p = await start(true);
    const A = await computer("A", SOON);
    await A.repo.unlockProject(p.id, PASS);
    const { ProjectLockedError } = await import("./errors.js");
    const { c, job, worker } = await client(A);
    let tried = 0;
    const finish = async () => {
      if (++tried === 1) throw new ProjectLockedError(p.id);
    };
    expect(await said(c.submit(p.id, { ...(job as object), finish } as never))).toBe("ProjectLockedError:");
    expect((await c.resumePending(p.id, { prepare: () => ({ finish }) })).map((x) => x.error)).toEqual([undefined]);
    expect([tried, worker.jobs.size]).toEqual([2, 2]);

    let answer = () => {};
    const asked = gate();
    const second = await client(A);
    const check = async () => {
      await sleep10();
      answer = silent();
      asked.go();
    };
    const o = said(second.c.submit(p.id, { ...(second.job as object), check } as never));
    await asked.at;
    await wait(50);
    await second.c.close();
    expect(await soon(o)).toBe("WorkerUnavailableError:");
    answer();
    await wait(50);
    const next = new WorkerClient({ repo: A.repo, worker: second.worker, pollMs: 5 } as never);
    expect((await next.resumePending(p.id)).map((x) => x.error)).toEqual([undefined]);
    expect(second.worker.jobs.size).toBe(2);
  });
  it("a job whose id was chosen before: the same", async () => {
    const { p, A } = await journalled();
    const { c, job } = await client(A);
    const own = { ...(job as object), id: "019a7000-0000-7000-8000-000000000001" } as never;
    expect((await asleepIn(p.folder, reading(p), () => c.submit(p.id, own), "after")).same).toBe(true);
  });
  it("a job sent to the media helper: its line does not go into the other's journal", async () => {
    const { p, A } = await journalled();
    const { c, job } = await client(A);
    expect((await asleepIn(p.folder, reading(p), () => c.submit(p.id, job), "after")).same).toBe(true);
    expect(text(journal(p)).trim().split("\n").length).toBe(1);
  });
  it("the jobs taken up again at an opening: none is claimed in the other's library", async () => {
    const { p, A } = await journalled();
    const { c } = await client(A);
    let n = 0;
    expect((await asleepIn(p.folder, (e) => reading(p)(e) && ++n === 3, () => c.resumePending(), "after")).same).toBe(true);
  });
  it("a download run, and the transcription list: the same", async () => {
    const { p, A } = await journalled();
    expect(await asleepIn(p.folder, reading(p), () => createRun(A.repo, p.id, "run-1", { url: "https://example.org/c", options: {} } as never), "after")).toEqual(UNTOUCHED);
    await A.lib.close();
    await sleep10();
    const C = await computer("C");
    expect(await asleepIn(p.folder, reading(p), () => setTranscriptionListState(C.repo, p.id, "paused"), "after")).toEqual(UNTOUCHED);
  });
  const RUN = { url: "https://example.org/c", options: {} } as never;
  const LIST_ACTS: Array<[string, (A: Computer, p: Project, entry: string, sourceId: string) => Promise<unknown>]> = [
    ["the videos of a run", (A, p) => setRunItems(A.repo, p.id, "run-1", [{ postId: "b", url: "https://example.org/b" }])],
    ["one video's outcome", (A, p) => recordRunItem(A.repo, p.id, "run-1", "a", { status: "done" })],
    ["failed videos tried again", (A, p) => requeueFailedItems(A.repo, p.id, "run-1")],
    ["a run's state", (A, p) => setRunState(A.repo, p.id, "run-1", "paused")],
    ["a run's title", (A, p) => setRunTitle(A.repo, p.id, "run-1", "A title")],
    ["a run put away", (A, p) => discardRun(A.repo, p.id, "run-1")],
    ["a recording for the list", (A, p, _entry, sourceId) => addToTranscriptionList(A.repo, p.id, [{ sourceId }])],
    ["an entry of the list", (A, p, entry) => markTranscriptionEntry(A.repo, p.id, entry, { status: "done" })],
    ["the list stopped", (A, p) => stopTranscriptionList(A.repo, p.id)],
    ["a waiting job cancelled", (A, p) => cancelPendingJob(A.repo, p.id, "one")],
  ];
  it.each(LIST_ACTS)("%s: the same", async (name, act) => {
    w.kit = await makeKit("ao-1188-");
    const p = await makeProject(w.kit, OPEN_GOV, false, "P1");
    const recording = async (title: string) => {
      const f = join(w.kit.tmp, `${title}.mp3`);
      writeFileSync(f, `sound of ${title}`);
      return (await addSource(w.kit, p, { type: "interview", title, files: [{ path: f, role: "original", handling: "copy" }] })).source.id;
    };
    const [listed, other] = [await recording("One"), await recording("Two")];
    await w.kit.lib.close();
    const A = await computer("A");
    await appendJobRecords(root(), p.folder, null, [rec(p, "one", "queued")]);
    await createRun(A.repo, p.id, "run-1", RUN);
    await setRunItems(A.repo, p.id, "run-1", [{ postId: "a", url: "https://example.org/a" }]);
    await recordRunItem(A.repo, p.id, "run-1", "a", { status: "failed", errorCode: "FAILED" });
    await addToTranscriptionList(A.repo, p.id, [{ sourceId: listed }]);
    const entry = (await readTranscriptionList(A.repo, p.id)).pending[0]!.entryId;
    expect(await asleepIn(`${p.folder}/jobs`, reading(p), () => act(A, p, entry, other), "after"), name).toEqual(UNTOUCHED);
  });
  it.each([["before the jobs are taken up", 1], ["after it", 2]])("the journal made smaller at an opening, %s: it does not take the place of the other's", async (_name, nth) => {
    const { p, A, hold } = await journalled();
    const outside = { type: "ocr", input: "/elsewhere/a.jpg", output: ".tmp/a", params: {} };
    await appendJobRecords(root(), p.folder, null, [{ ...rec(p, "two", "queued"), job: outside } as never], hold); // a journal that is made smaller whatever its size
    const { c } = await client(A);
    let n = 0;
    expect((await asleepIn(p.folder, (e) => e.name === "open" && e.path.includes("journal.jsonl.tmp-") && ++n === nth, () => c.resumePending())).same).toBe(true);
  });
  it("jobs an older version kept in the index, as an opening takes up the jobs: the same", async () => {
    const { p, A } = await journalled();
    const db = openIndex(root());
    closers.push(() => void db.close());
    db.prepare("INSERT INTO jobs (id, project_id, kind, status, payload_json, created_at) VALUES ('old', ?, 'ocr', 'done', '{}', '2026-11-01T00:00:00.000Z')").run(p.id);
    markLegacyJobs(db);
    const { worker } = await client(A);
    const c = new WorkerClient({ repo: A.repo, worker, pollMs: 5, index: { db } } as never);
    const was = text(journal(p));
    await sleep10();
    lockOfB();
    await said(c.resumePending());
    expect(text(journal(p))).toBe(was);
  });
  it("asleep, and nobody else came: the line is written", async () => {
    const { p, hold } = await journalled();
    const h = holdAt(reading(p), "after");
    const o = said(appendJobRecords(root(), p.folder, null, [rec(p, "two")], hold));
    await h.there;
    await sleep10();
    h.go();
    expect([await o, text(journal(p)).trim().split("\n").length]).toEqual(["saved", 2]);
  });
});

const STYLE = `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0" default-locale="en-US">
  <info><title>My Lab Style</title><id>http://www.zotero.org/styles/my-lab-style</id><updated>2026-11-01T00:00:00+00:00</updated></info>
  <citation><layout><names variable="author"><name form="short"/></names></layout></citation>
  <bibliography><layout><names variable="author" suffix=". "><name/></names><text variable="title"/></layout></bibliography>
</style>
`;
describe.skipIf(!bundleAvailable())("a citation style of one's own", () => {
  it("asleep as it is written: it does not appear in the other's library", async () => {
    const p = await start();
    const A = await computer("A");
    mkdirSync(at("styles"));
    expect(await asleepIn("styles", (e) => e.name === "stat" && e.path === at("styles"), () => addCustomStyle(A.repo, p.id, STYLE), "after")).toEqual(UNTOUCHED);
  }, 60_000);
  it("asleep before: no folder for it is made there", async () => {
    const p = await start();
    const A = await computer("A");
    await sleep10();
    lockOfB();
    expect([await said(addCustomStyle(A.repo, p.id, STYLE)), existsSync(at("styles"))]).toEqual([REFUSED, false]);
  }, 60_000);
});

describe("marks that need attention", () => {
  const ID = "0123456789abcdef0123456789abcdef";
  const mark: AttentionRecord = { formatVersion: 1, id: ID, kind: "permissions-not-set", occurredAt: "2026-11-10T09:00:00.000Z", actor: "tester", device: "dev-A", sourceIds: ["019a7000-0000-7000-8000-000000000001"], action: "library.relink" };
  it("written: not into the other's library", async () => {
    const p = await start();
    const A = await computer("A");
    const hold = () => coreOf(A.repo).holdLock();
    expect(await asleepIn(p.folder, (e) => e.name === "open" && e.path.includes(`${ID}.json.tmp-`), () => writeAttention(root(), p.folder, mark, hold))).toEqual(UNTOUCHED);
  });
  it("before it is written: no folder for it is made there; nor by the project's own mark, nor is one taken away", async () => {
    const p = await start();
    const A = await computer("A");
    await sleep10();
    lockOfB();
    expect([await said(writeAttention(root(), p.folder, mark, () => coreOf(A.repo).holdLock())), existsSync(at(p.folder, "attention"))]).toEqual([REFUSED, false]);
    await writeAttention(root(), p.folder, mark); // B's
    const was = files(p.folder);
    expect([await said(removeProjectAttention(A.repo, p.id, ID)), files(p.folder)]).toEqual([REFUSED, was]);
  });
  it("the project's own mark, asleep as it is written: the same", async () => {
    const p = await start();
    const A = await computer("A");
    expect(await asleepIn(p.folder, (e) => e.name === "open" && e.path.includes(`${ID}.json.tmp-`), () => writeProjectAttention(A.repo, p.id, mark))).toEqual(UNTOUCHED);
  });
  it("removed, or put aside: the other's mark stands", async () => {
    const p = await start();
    const A = await computer("A");
    const core = coreOf(A.repo);
    await writeAttention(root(), p.folder, mark);
    const aside = await markForSetAside(core, core.state(p.id), ID);
    await sleep10();
    lockOfB();
    const was = files(p.folder);
    expect([await said(removeAttention(root(), p.folder, ID, () => core.holdLock())), await said(aside!.remove())]).toEqual([REFUSED, REFUSED]);
    expect([files(p.folder), existsSync(at(p.folder, "attention-set-aside"))]).toEqual([was, false]);
  });
  it("put aside, asleep between the folder for it and the move: the other's mark stands", async () => {
    const p = await start();
    const A = await computer("A");
    const core = coreOf(A.repo);
    await writeAttention(root(), p.folder, mark);
    const aside = (await markForSetAside(core, core.state(p.id), ID))!;
    const folder = at(p.folder, "attention-set-aside");
    expect(await asleepIn(p.folder, (e) => e.path === folder && existsSync(folder), aside.remove, "after")).toEqual(UNTOUCHED);
  });
  it("settled already: the mark in the other's library is not taken away", async () => {
    const p = await start();
    const A = await computer("A");
    const core = coreOf(A.repo);
    await writeAttention(root(), p.folder, mark);
    await sleep10();
    lockOfB();
    const was = files(p.folder);
    const logged = [{ details: { attentionId: ID } }] as never;
    expect([await said(settleAttention(core, core.state(p.id), logged, mark.occurredAt)), files(p.folder)]).toEqual([REFUSED, was]);
  });
  it.each(["settling it does not work", "nothing can be settled now"])("a mark kept on this computer, and %s: it is not put into the other's library, and stays here", async (how) => {
    w.kit = await makeKit("ao-1188-");
    const p = await makeProject(w.kit, OPEN_GOV, false, "P1");
    const f = join(w.kit.tmp, "a.pdf");
    writeFileSync(f, "a file");
    const sf = await addSource(w.kit, p, { title: "Harbour ledgers", files: [{ path: f, role: "original", handling: "copy" }] });
    await w.kit.lib.close();
    const A = await computer("A");
    const core = coreOf(A.repo);
    await writeOutbox(A.lib.appConfigDir, A.lib.id, p.id, { ...mark, sourceIds: [sf.source.id] } as AttentionRecord);
    attentionSeams.failRestrict = true;
    await sleep10();
    lockOfB();
    const was = files(p.folder);
    await said(how.startsWith("settling") ? settleAttention(core, core.state(p.id), [], mark.occurredAt) : moveOutboxIntoProject(core, core.state(p.id)));
    expect([files(p.folder), (await readOutbox(A.lib.appConfigDir, A.lib.id)).map((e) => e.record.id)]).toEqual([was, [ID]]);
  });
  it("an event that could not be recorded, asleep as its mark is written: it is kept on this computer", async () => {
    const p = await start();
    const A = await computer("A");
    seams.failAuditAppendFor = p.id;
    const r = await asleepIn(`${p.folder}/attention`, (e) => e.name === "open" && e.path.includes("/attention/"), () => recordOrMark(A.repo, p.id, "library.relink", {}));
    expect(r).toEqual({ answer: "saved", same: true });
    expect((await readOutbox(A.lib.appConfigDir, A.lib.id)).map((e) => e.projectId)).toEqual([p.id]);
  });
  it("a library found again whose projects do not open: the same", async () => {
    const p = await start();
    const D = deps("A");
    const id = w.kit.lib.id;
    let first = true;
    const opts = {
      get actor() {
        if (!first) return "tester";
        first = false;
        throw new Error("the projects do not open");
      },
    };
    const r = await asleepIn(`${p.folder}/attention`, (e) => e.name === "open" && e.path.includes("/attention/"), async () => void w.libs.push((await reconnect(root(), id, D, opts)).library));
    expect(r).toEqual({ answer: "saved", same: true });
    expect((await readOutbox(D.appConfigDir, id)).map((e) => e.projectId)).toEqual([p.id]);
  });
  it("the permissions of a source's files are not changed there", async () => {
    w.kit = await makeKit("ao-1188-");
    const p = await makeProject(w.kit, OPEN_GOV, false, "P1");
    const f = join(w.kit.tmp, "a.pdf");
    writeFileSync(f, "a file");
    const sf = await addSource(w.kit, p, { title: "Harbour ledgers", files: [{ path: f, role: "original", handling: "copy" }] });
    await w.kit.lib.close();
    const A = await computer("A");
    const core = coreOf(A.repo);
    const file = at(sf.assets[0]!.path);
    chmodSync(file, 0o644);
    await sleep10();
    lockOfB();
    await writeAttention(root(), p.folder, { ...mark, sourceIds: [sf.source.id] } as AttentionRecord); // B's, met by A as it settles the marks
    await said(settleAttention(core, core.state(p.id), [], "2026-11-10T09:30:00.000Z"));
    expect(statSync(file).mode & 0o777).toBe(0o644);
  });
});

describe("the old copy of a move", () => {
  /** A split of P1 (P2 stays), or with `whole` a move of both, finished; the old copy can be deleted. */
  async function split(over = {}, whole = false, backup = false, lay: (p: Project) => void = () => {}) {
    w.kit = await makeKit("ao-1188-");
    const p = await makeProject(w.kit, OPEN_GOV, false, "P1");
    lay(p);
    const q = await makeProject(w.kit, OPEN_GOV, false, "P2");
    await w.kit.lib.close();
    const A = await computer("A");
    if (backup) await backupProject(A.repo, p.id, { locationEnv: env });
    const dest = join(w.kit.tmp, "Moved");
    const m = await executeMove(A.lib, dest, { env, deps: deps("A", over), sourceRepo: A.repo, excludeProjectIds: whole ? [] : [q.id] } as never);
    await A.lib.close();
    const beats = { begun: 0, ended: 0 };
    const beat = {
      setInterval: (fn: () => void) => {
        beats.begun++;
        w.ticks.set("A", fn as never);
        return {};
      },
      clearInterval: () => {
        beats.ended++;
      },
    };
    const del = (more = {}) => deleteOldCopy(root(), { confirm: true }, { deps: deps("A", { ...over, ...beat }), ...more } as never).then((r) => ({ deleted: r.filesDeleted, kept: r.kept }), (e: Error & { code?: string }) => e.code);
    /** As the service asks for it: with the move's own token, which counts once. */
    const press = () => deleteOldCopy(root(), m.confirmToken).then((r) => ({ kept: r.kept, leftovers: r.leftovers, warnings: r.warnings, rootRemoved: r.rootRemoved }), (e: Error & { code?: string }) => e.code ?? e.name);
    return { p, q, dest, del, press, beats };
  }
  const inOld = (p: Project) => (e: Call) => e.name === "unlink" && e.path.startsWith(at(p.folder));

  it("another computer opens the library that stayed there in the middle: nothing more is deleted, its lock stands", async () => {
    const { p, del } = await split();
    // Held at the look at its first file, before that would go.
    const h = holdAt((e) => e.path.startsWith(at(p.folder)) && e.name === "lstat" && holder() === "dev-A");
    const o = del();
    await taken(h, o);
    const was = files(p.folder);
    h.go();
    expect([await o, holder(), files(p.folder)]).toEqual(["old-copy-taken", "dev-B", was]);
  });
  it("the same, told by the heartbeat", async () => {
    const { p, del } = await split();
    const h = holdAt((e) => e.path.startsWith(at(p.folder)) && e.name === "lstat" && holder() === "dev-A");
    const o = del();
    await taken(h, o);
    await w.ticks.get("A")!();
    const was = files(p.folder);
    h.go();
    expect([await o, files(p.folder)]).toEqual(["old-copy-taken", was]);
  });
  it("FR-1208 (3): the Finder's own file of the move, rewritten since, is asked for like every other: it is not taken away either", async () => {
    const { p, dest, del } = await split({}, false, false, (q) => writeFileSync(at(q.folder, ".DS_Store"), "one"));
    expect(readFileSync(join(dest, p.folder, ".DS_Store"), "utf8")).toBe("one");
    writeFileSync(at(p.folder, ".DS_Store"), "two");
    const h = holdAt((e) => e.path === at(p.folder, ".DS_Store") && e.name === "lstat" && holder() === "dev-A");
    const o = del();
    await taken(h, o);
    const was = files(p.folder);
    h.go();
    expect([await o, holder(), files(p.folder)]).toEqual(["old-copy-taken", "dev-B", was]);
    expect(was[`${p.folder}/.DS_Store`]).toBe("two");
  });
  it("the last steps too: neither the mark nor an empty folder is taken away", async () => {
    const { p, del } = await split();
    const h = holdAt((e) => e.path === at(p.folder, "MOVED.json") && e.name === "lstat" && Object.keys(files(p.folder)).length === 1);
    const o = del();
    await taken(h, o);
    h.go();
    expect([await o, existsSync(at(p.folder, "MOVED.json"))]).toEqual(["old-copy-taken", true]);
  });
  it("nor a folder that is empty by then; nor the index's side files of a whole library", async () => {
    const one = await split();
    const h = holdAt((e) => e.path === at(one.p.folder, "MOVED.json") && e.name === "unlink", "after");
    const o = one.press();
    await taken(h, o);
    h.go();
    expect([await o, existsSync(at(one.p.folder))]).toEqual(["old-copy-taken", true]);
    await cleanUp();

    const all = await split({}, true);
    const side = at("library.sqlite-wal");
    writeFileSync(side, "side");
    const g = holdAt((e) => e.path === side && e.name === "lstat", "after");
    const u = all.press();
    await taken(g, u);
    g.go();
    expect([await u, existsSync(side)]).toEqual(["old-copy-taken", true]);
  });
  it("nor is the record of the moved backups put there", async () => {
    const { p, press } = await split({}, false, true);
    const h = holdAt((e) => e.name === "open" && e.path.includes(`${MOVED_AWAY_RECORD}.tmp-`));
    const o = press();
    await taken(h, o);
    const was = files(p.folder);
    h.go();
    expect([await o, existsSync(at("Backups", MOVED_AWAY_RECORD)), files(p.folder)]).toEqual(["old-copy-taken", false, was]);
  });
  it("deleted, and the new place was taken over as that is noted there: the mark is kept on this computer", async () => {
    const { p, dest, press } = await split();
    seams.failAuditAppendFor = p.id;
    const h = holdAt((e) => e.name === "open" && e.path.startsWith(dest) && e.path.includes("/attention/"));
    const o = press();
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there");
    await sleep10();
    lockOfB();
    copyFileSync(lockFile(), join(dest, ".lock"));
    h.go();
    expect(await o).toMatchObject({ kept: [], warnings: [expect.stringContaining("it is kept on this computer")] });
    expect(readdirSync(join(dest, p.folder)).includes("attention") ? readdirSync(join(dest, p.folder, "attention")) : []).toEqual([]);
  });
  it("stopped so, it is asked again and ends", async () => {
    const { p, del } = await split();
    const h = holdAt((e) => e.path.startsWith(at(p.folder)) && e.name === "lstat" && holder() === "dev-A");
    const o = del();
    await taken(h, o);
    h.go();
    await o;
    await sleep10();
    expect(await del()).toMatchObject({ kept: [] });
    expect(existsSync(at(p.folder))).toBe(false);
  });
  it("the same with the move's token: it counts until the deletion has ended", async () => {
    const { p, press } = await split();
    const h = holdAt(inOld(p), "after"); // one file is gone
    const o = press();
    await taken(h, o);
    expect(await press()).toBe("InvalidConfirmTokenError"); // pressed twice: one deletion runs
    h.go();
    expect(await o).toBe("old-copy-taken");
    await sleep10();
    expect(await press()).toMatchObject({ kept: [], leftovers: [] });
    expect([existsSync(at(p.folder)), await press()]).toEqual([false, "InvalidConfirmTokenError"]);
  });
  describe("FR-1188 (5): a deletion that removed a file says so in the log of the new place, also when it was stopped", () => {
    type Entry = { filesDeleted: number; filesKept: number; leftovers: number; rootRemoved: boolean; scope: string; oldHint: string; recordedLate?: unknown };
    /** The entries of the deletion in a moved project's log at the new place, and whether that log verifies. */
    async function entries(dest: string, p: Project): Promise<{ of: Entry[]; ok: boolean }> {
      const ev = await AuditStore.read(join(dest, p.folder, "audit"));
      return { of: ev.filter((e) => e?.action === "library.old-copy-deleted").map((e) => e!.details as Entry), ok: verifyChain(ev as never).ok };
    }
    /** The files of the old copy below `rel` that a deletion counts: not the mark, nor the lock and its own files. */
    const counted = (rel: string) => Object.keys(files(rel)).filter((n) => !n.endsWith("/MOVED.json") && !n.includes("/.lock")).length;
    const KEYS = ["filesDeleted", "filesKept", "leftovers", "oldHint", "rootRemoved", "scope"];

    it("stopped by another computer after one file is gone: one entry with what went; asked again and ended: a second one, and they add up", async () => {
      const { p, dest, press } = await split();
      const all = counted(p.folder);
      const h = holdAt(inOld(p), "after"); // one file is gone
      const o = press();
      await taken(h, o);
      h.go();
      expect(await o).toBe("old-copy-taken");
      const gone = all - counted(p.folder);
      const first = await entries(dest, p);
      expect([gone >= 1, first.of.length, first.ok]).toEqual([true, 1, true]);
      expect(first.of[0]).toEqual({ oldHint: "host-A:Lib", scope: "moved-projects-only", filesDeleted: gone, filesKept: 0, leftovers: 0, rootRemoved: false });
      expect(Object.keys(first.of[0]!).sort()).toEqual(KEYS);
      await sleep10();
      expect(await press()).toMatchObject({ kept: [], leftovers: [] });
      const both = await entries(dest, p);
      expect([both.of.length, both.ok, both.of.map((e) => e.filesDeleted).reduce((a, b) => a + b, 0), counted(p.folder)]).toEqual([2, true, all, 0]);
      expect(both.of[1]).toMatchObject({ scope: "moved-projects-only", rootRemoved: false });
    });
    it("stopped before any file is gone: nothing is recorded", async () => {
      const { p, dest, del } = await split();
      const h = holdAt((e) => e.path.startsWith(at(p.folder)) && e.name === "lstat" && holder() === "dev-A");
      const all = counted(p.folder);
      const o = del();
      await taken(h, o);
      h.go();
      expect([await o, counted(p.folder), (await entries(dest, p)).of]).toEqual(["old-copy-taken", all, []]);
    });
    it("a whole library, stopped in the middle: one entry in each moved project's log", async () => {
      const { p, q, dest, press } = await split({}, true);
      const all = counted(".");
      const h = holdAt(inOld(p), "after");
      const o = press();
      await taken(h, o);
      h.go();
      expect(await o).toBe("old-copy-taken");
      const gone = all - counted(".");
      expect(gone).toBeGreaterThanOrEqual(1);
      for (const each of [p, q]) {
        expect((await entries(dest, each)).of).toEqual([{ oldHint: "host-A:Lib", scope: "whole-library", filesDeleted: gone, filesKept: 0, leftovers: 0, rootRemoved: false }]);
      }
    });
    it("a file that cannot be removed in the middle: the very error is the answer, and what went before it is recorded", async () => {
      const { p, dest } = await split();
      const all = counted(p.folder);
      const busy = Object.assign(new Error("EBUSY: resource busy or locked, unlink"), { code: "EBUSY" });
      let n = 0;
      let lockThen: string | undefined; // as the entry is written: the old copy's lock is given back by then
      w.before = (e) => {
        if (e.name === "open" && e.path.startsWith(join(dest, p.folder, "audit"))) lockThen ??= holder();
        if (inOld(p)(e) && ++n === 3) throw busy;
      };
      const answer = await deleteOldCopy(root(), { confirm: true }, { deps: deps("A") }).catch((e: unknown) => e);
      w.before = undefined;
      expect(answer).toBe(busy);
      expect(lockThen).toBe("none");
      expect([(answer as Error).message, all - counted(p.folder)]).toEqual(["EBUSY: resource busy or locked, unlink", 2]);
      expect((await entries(dest, p)).of).toMatchObject([{ filesDeleted: 2, rootRemoved: false, scope: "moved-projects-only" }]);
    });
    it("stopped by a file that cannot be removed, asked with the move's token: the token is not put back, as before", async () => {
      const { p, dest, press } = await split();
      let n = 0;
      w.before = (e) => {
        if (inOld(p)(e) && ++n === 2) throw Object.assign(new Error("EBUSY: resource busy or locked, unlink"), { code: "EBUSY" });
      };
      expect(await press()).toBe("EBUSY");
      w.before = undefined;
      expect((await entries(dest, p)).of).toMatchObject([{ filesDeleted: 1 }]);
      expect(await press()).toBe("InvalidConfirmTokenError");
      expect((await entries(dest, p)).of.length).toBe(1);
    });
    it("stopped after a changed file was kept, with a file that was never part of the move: the entry counts both as they stood", async () => {
      const { p, dest } = await split();
      writeFileSync(at(p.folder, "added-since.txt"), "not part of the move");
      const all = counted(p.folder);
      const busy = Object.assign(new Error("EBUSY: resource busy or locked, unlink"), { code: "EBUSY" });
      let changed: string | undefined;
      let n = 0;
      w.before = (e) => {
        // The first file the deletion looks at is changed under it, so it is kept before anything is removed.
        if (changed === undefined && e.name === "lstat" && e.path.startsWith(at(p.folder)) && !e.path.endsWith("MOVED.json") && statSync(e.path).isFile()) {
          changed = e.path;
          writeFileSync(e.path, `${readFileSync(e.path, "latin1")} changed since the move`, "latin1");
        }
        if (inOld(p)(e) && ++n === 2) throw busy;
      };
      const answer = await deleteOldCopy(root(), { confirm: true }, { deps: deps("A") }).catch((e: unknown) => e);
      w.before = undefined;
      expect(answer).toBe(busy);
      expect([changed !== undefined && existsSync(changed), all - counted(p.folder)]).toEqual([true, 1]);
      expect((await entries(dest, p)).of).toEqual([{ oldHint: "host-A:Lib", scope: "moved-projects-only", filesDeleted: 1, filesKept: 1, leftovers: 1, rootRemoved: false }]);
    });
    it("the entry of a stopped deletion cannot be written: the answer is the stop, and the entry is recorded late, once", async () => {
      const { p, dest, press } = await split();
      const all = counted(p.folder);
      seams.failAuditAppendFor = p.id;
      const h = holdAt(inOld(p), "after");
      const o = press();
      await taken(h, o);
      h.go();
      expect(await o).toBe("old-copy-taken");
      const gone = all - counted(p.folder);
      expect((await entries(dest, p)).of).toEqual([]);
      const marks = existsSync(join(dest, p.folder, "attention")) ? readdirSync(join(dest, p.folder, "attention")).length : 0;
      expect(marks + (await readOutbox(deps("A").appConfigDir, w.kit.lib.id)).length).toBe(1);
      seams.failAuditAppendFor = undefined;
      for (let i = 0; i < 2; i++) {
        const lib = await openLibrary(dest, deps("A"));
        await openRepoOn(lib);
        await lib.close();
      }
      const late = await entries(dest, p);
      expect([late.of.length, late.ok]).toEqual([1, true]);
      expect(late.of[0]).toMatchObject({ filesDeleted: gone, rootRemoved: false, recordedLate: { by: "dev-A" } });
    });
    it("the process dies as that entry's mark is written: it is a death, not an answer of the deletion", async () => {
      const { p, dest, press } = await split();
      seams.failAuditAppendFor = p.id;
      seams.crashAt = "before-attention-mark";
      const h = holdAt(inOld(p), "after");
      const o = press();
      await taken(h, o);
      h.go();
      expect(await o).toBe("SimulatedCrash");
      expect((await entries(dest, p)).of).toEqual([]);
      // A process that died holds no token: the death does not put it back.
      expect(await press()).toBe("InvalidConfirmTokenError");
    });
    it("the process dies in the middle: no entry is written for it", async () => {
      const { p, dest, press } = await split({}, false, true);
      const all = counted(p.folder);
      moveSeams.crashInDelete = { afterBackups: 0 };
      expect(await press()).toBe("SimulatedMoveCrash");
      expect(all - counted(p.folder)).toBeGreaterThanOrEqual(1); // files were gone by then
      expect((await entries(dest, p)).of).toEqual([]);
    });
    it.each([["a split", false], ["a whole library", true]])("%s, all deleted, and this computer's list of old copies cannot be written: the error is the answer, and the entry is there", async (_name, whole) => {
      const { p, q, dest } = await split({}, whole);
      const all = counted(whole ? "." : p.folder);
      const full = Object.assign(new Error("ENOSPC: no space left on device, open"), { code: "ENOSPC" });
      let done = false;
      w.before = (e) => {
        if (done || e.name !== "open" || !e.path.startsWith(join(deps("A").appConfigDir, "pending-old-copies.json")) || existsSync(whole ? root() : at(p.folder))) return;
        done = true;
        throw full;
      };
      const answer = await deleteOldCopy(root(), { confirm: true }, { deps: deps("A") }).catch((e: unknown) => e);
      w.before = undefined;
      expect([answer, done]).toEqual([full, true]);
      expect(answer).toBe(full);
      for (const each of whole ? [p, q] : [p]) {
        expect((await entries(dest, each)).of).toEqual([{ oldHint: "host-A:Lib", scope: whole ? "whole-library" : "moved-projects-only", filesDeleted: all, filesKept: 0, leftovers: 0, rootRemoved: whole }]);
      }
    });
    it("pressed again while the entry of the stopped deletion is being written: still one deletion; once it has answered, the next press runs", async () => {
      const { p, dest, press } = await split();
      const h = holdAt(inOld(p), "after");
      const o = press();
      await taken(h, o);
      const g = holdAt((e) => e.name === "open" && e.path.startsWith(join(dest, p.folder, "audit")));
      h.go();
      expect(await Promise.race([g.there.then(() => "there"), o])).toBe("there");
      expect(holder()).toBe("dev-B"); // the old copy's lock is not this deletion's any more
      expect(await press()).toBe("InvalidConfirmTokenError");
      g.go();
      expect(await o).toBe("old-copy-taken");
      await sleep10();
      expect(await press()).toMatchObject({ kept: [], leftovers: [] });
      expect((await entries(dest, p)).of.length).toBe(2);
    });
  });
  it.each([["a whole library", true], ["a split", false]])("%s, no answer about the lock for a while in the middle: it goes on once the drive answers", async (_name, whole) => {
    const { p, press } = await split(SOON, whole);
    const h = holdAt(inOld(p), "after");
    const o = press();
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there");
    await sleep10();
    setTimeout(silent(), 600); // longer than one asking waits
    h.go();
    expect([await o, existsSync(at(p.folder))]).toEqual([{ kept: [], leftovers: [], warnings: [], rootRemoved: whole }, false]);
  });
  it("the same where the library that stayed is open here", async () => {
    const { p, del } = await split();
    const A = await computer("A", SOON);
    const h = holdAt(inOld(p), "after");
    const o = del({ remainingRepo: A.repo });
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there");
    await sleep10();
    setTimeout(silent(), 600);
    h.go();
    expect([await o, existsSync(at(p.folder)), A.lib.mode]).toEqual([expect.objectContaining({ kept: [] }), false, "read-write"]);
  });
  it("the heartbeat renews the lock as the old folder is looked through: its own file is not taken for one of the person's", async () => {
    const { p, press } = await split({}, true);
    // Held once the lock is taken, before the look; the renewal then waits with its temporary file in the folder.
    const h = holdAt((e) => e.name === "readFile" && e.path.includes("config-A") && holder() === "dev-A", "after");
    const o = press();
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there");
    const renewing = gate(), go = gate();
    w.before = (e) => (e.name === "rename" && e.path === lockFile() ? (renewing.go(), go.at) : undefined);
    const beat = w.ticks.get("A")!();
    await renewing.at;
    expect(readdirSync(root()).some((n) => n.startsWith(".lock.tmp-"))).toBe(true);
    w.after = (e) => void (inOld(p)(e) && go.go()); // the look is over
    h.go();
    expect([await o, existsSync(root())]).toEqual([{ kept: [], leftovers: [], warnings: [], rootRemoved: true }, false]);
    await beat;
  });
  it("such a file that a crash left there goes with the old copy", async () => {
    const { press } = await split({}, true);
    writeFileSync(tempPathFor(lockFile()), '{"deviceId":"dev-A","hos');
    writeFileSync(tempPathFor(lockFile()), "");
    expect([await press(), existsSync(root())]).toEqual([{ kept: [], leftovers: [], warnings: [], rootRemoved: true }, false]);
  });
  it.each(["a file", "a link"])("%s of the person's under such a name is none: it stays and is named, with what makes the old copy a library", async (what) => {
    const { press } = await split({}, true);
    const name = ".lock.tmp-0123456789abcdef";
    if (what === "a file") writeFileSync(at(name), "mine");
    else symlinkSync("elsewhere", at(name));
    expect(await press()).toMatchObject({ leftovers: [name], rootRemoved: false, warnings: [expect.stringContaining("1 file(s)")] });
    expect([lstatSync(at(name)).isFile(), existsSync(at("library.json")), existsSync(at("MOVED.json"))]).toEqual([what === "a file", true, true]);
  });
  it("a lock file of this computer's that nobody holds any more (it could not be removed) is taken anew, and goes at the end", async () => {
    const { press, beats } = await split({}, true);
    const was = beats.begun;
    writeFileSync(lockFile(), JSON.stringify({ deviceId: "dev-A", hostname: "host-A", pid: deps("A").pid, openedAt: "2026-11-10T09:00:00.000Z", heartbeatAt: "2026-11-10T09:00:00.000Z" }));
    expect([was, await press(), existsSync(root())]).toEqual([was, { kept: [], leftovers: [], warnings: [], rootRemoved: true }, false]);
  });
  it("the library that stayed is open here and gave its lock up for want of an answer: the old copy can be deleted all the same", async () => {
    const { p, del } = await split();
    const A = await computer("A");
    giveUpLock(A.lib);
    expect(A.lib.mode).toBe("read-only");
    expect([await del({ remainingRepo: A.repo }), existsSync(at(p.folder))]).toEqual([expect.objectContaining({ kept: [] }), false]);
  });
  it("the same, and that library is closed here in the middle: the deletion keeps its lock, and gives it back at the end", async () => {
    const { p, del } = await split();
    const A = await computer("A");
    giveUpLock(A.lib);
    const h = holdAt(inOld(p), "after");
    const o = del({ remainingRepo: A.repo });
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there");
    await A.lib.close();
    expect(holder()).toBe("dev-A");
    h.go();
    expect([await o, existsSync(at(p.folder)), holder()]).toEqual([expect.objectContaining({ kept: [] }), false, "none"]);
  });
  it("two deletions at once: the one that ends first leaves the lock to the other", async () => {
    const { p, del } = await split();
    const h = holdAt(inOld(p));
    const first = del();
    expect(await Promise.race([h.there.then(() => "there"), first])).toBe("there");
    await del();
    expect(holder()).toBe("dev-A");
    h.go();
    await first;
    expect([existsSync(at(p.folder)), holder()]).toEqual([false, "none"]);
  });
  it("the library that stayed is opened here in the middle: it has the lock when the deletion has ended", async () => {
    const { p, del } = await split();
    const h = holdAt(inOld(p), "after");
    const o = del();
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there");
    const A = await computer("A");
    h.go();
    expect([await o, holder(), await holdsLibrary(A.lib)]).toEqual([expect.objectContaining({ kept: [] }), "dev-A", true]);
    await A.lib.close();
    expect(holder()).toBe("none");
  });
  it("the library that stayed is closed here in the middle, and another computer opens it: nothing more is deleted, and it can be asked again", async () => {
    const { p, q, del, press } = await split();
    const A = await computer("A");
    const h = holdAt(inOld(p), "after");
    const o = del({ remainingRepo: A.repo });
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there");
    await A.lib.close();
    expect(await holdsLibrary(A.lib)).toBe(false);
    lockOfB();
    expect(await said(createRun(A.repo, q.id, "run-1", { url: "https://example.org/c", options: {} } as never))).toBe("ReadOnlyLibraryError:");
    const was = files(p.folder);
    h.go();
    expect([await o, holder(), files(p.folder)]).toEqual(["old-copy-taken", "dev-B", was]);
    rmSync(lockFile());
    expect([await press(), existsSync(at(p.folder))]).toEqual([expect.objectContaining({ kept: [], leftovers: [] }), false]);
  });
  const there = async (h: { there: Promise<void> }, o: Promise<unknown>) => expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there");
  const lockRead = (e: Call) => e.name === "readFile" && e.path === lockFile();
  const lockWrite = (e: Call) => e.name === "open" && e.path.startsWith(`${lockFile()}.tmp-`);
  /** A deletion that has read the lock file to give it back, and goes no further yet. */
  async function givingBack() {
    const s = await split();
    const h = holdAt((e) => lockRead(e) && !existsSync(at(s.p.folder)), "after");
    const o = s.del();
    await there(h, o);
    expect(holder()).toBe("dev-A");
    return { ...s, h, o };
  }
  /** An opening that has written its lock and read it again, and does not know that yet. */
  function takingIt(open: () => Promise<unknown>) {
    let wrote = false;
    w.before = (e) => void (e.name === "rename" && e.path === lockFile() && (wrote = true));
    const g = holdAt((e) => wrote && lockRead(e), "after");
    return { g, opening: open() };
  }
  it("the library that stayed is opened here as the lock is given back: it keeps the lock", async () => {
    const { q, h, o } = await givingBack();
    const A = await computer("A");
    h.go();
    expect([await o, holder(), await said(note(A.repo, q, "saved"))]).toEqual([expect.objectContaining({ kept: [] }), "dev-A", "saved"]);
    await A.lib.close();
    expect(holder()).toBe("none");
  });
  it("the same while that opening is still taking the lock", async () => {
    const { h, o } = await givingBack();
    const { g, opening } = takingIt(() => openLib("A"));
    await there(g, opening);
    h.go();
    await o;
    expect(holder()).toBe("dev-A");
    g.go();
    expect([((await opening) as { mode: string }).mode, holder()]).toEqual(["read-write", "dev-A"]);
  });
  it("an opening that gives way beside it leaves no lock file", async () => {
    const { h, o } = await givingBack();
    let wanted = true;
    const { g, opening } = takingIt(() => openLibrary(root(), deps("A"), { stillWanted: () => wanted }));
    await there(g, opening);
    h.go();
    await o;
    wanted = false;
    g.go();
    expect([((await opening) as { mode: string }).mode, holder()]).toEqual(["read-only", "none"]);
  });
  it("a second deletion takes the lock as the first gives it back: it keeps it to its end", async () => {
    const { p, del, h, o } = await givingBack();
    const g = holdAt((e) => e.name === "lstat" && e.path.startsWith(at(p.folder)));
    const second = del();
    await there(g, second);
    h.go();
    await o;
    expect(holder()).toBe("dev-A");
    g.go();
    await second;
    expect(holder()).toBe("none");
  });
  it("the same while that deletion is still taking the lock", async () => {
    const { del, h, o } = await givingBack();
    const { g, opening } = takingIt(() => del());
    await there(g, opening);
    h.go();
    await o;
    expect(holder()).toBe("dev-A");
    g.go();
    await opening;
    expect(holder()).toBe("none");
  });
  it.each([["cannot write the lock", "none"], ["finds another computer's lock", "dev-B"]])("a second deletion %s after the first has ended: %s is left there", async (_name, left) => {
    const { p, del } = await split();
    const h = holdAt(inOld(p));
    const first = del();
    await there(h, first);
    const writing = gate(), go = gate();
    w.before = (e) => {
      if (!lockWrite(e)) return undefined;
      writing.go();
      return go.at.then(() => {
        if (left === "none") throw Object.assign(new Error("read-only"), { code: "EACCES" });
      });
    };
    const second = del();
    await there({ there: writing.at }, second);
    h.go();
    await first;
    if (left === "dev-B") lockOfB();
    go.go();
    expect([await second, holder()]).toEqual(["old-copy-in-use", left]);
    // The refused one no longer counts: the library that stayed gives its lock back as ever.
    w.before = undefined;
    rmSync(lockFile(), { force: true });
    const lib = await openLib("A");
    expect([lib.mode, holder()]).toEqual(["read-write", "dev-A"]);
    await lib.close();
    expect(holder()).toBe("none");
  });
  it("a drive that gives no answer as the lock is given back is waited for: then the old folder goes", async () => {
    const { press } = await split(SOON, true);
    let end = () => {};
    w.after = (e) => {
      if (e.name === "unlink" && e.path === at("MOVED.json")) end = silent();
    };
    const o = press();
    expect(await Promise.race([o, wait(1_000).then(() => "waits")])).toBe("waits");
    expect(existsSync(lockFile())).toBe(true);
    end();
    expect([await o, existsSync(root())]).toEqual([{ kept: [], leftovers: [], warnings: [], rootRemoved: true }, false]);
  });
  it("nobody else came: it ends as always, its heartbeat with it, and the lock is given back", async () => {
    const { p, del, beats } = await split();
    const h = holdAt(inOld(p));
    const o = del();
    expect(await Promise.race([h.there.then(() => "there"), o])).toBe("there");
    await sleep10();
    h.go();
    expect(await o).toMatchObject({ kept: [] });
    expect([existsSync(at(p.folder)), holder(), beats.begun >= 1, beats.begun - beats.ended]).toEqual([false, "none", true, 0]);
  });
  it("the library that stayed is open here, and is lost in the middle: nothing more is deleted", async () => {
    const { p, del } = await split();
    const A = await computer("A");
    const h = holdAt((e) => e.path.startsWith(at(p.folder)) && e.name === "lstat");
    const o = del({ remainingRepo: A.repo });
    await taken(h, o);
    const was = files(p.folder);
    h.go();
    expect([await o, files(p.folder), await holdsLibrary(A.lib)]).toEqual(["old-copy-taken", was, false]);
  });
  it("a move that a project's rules refuse: its mark is not put into the other's library, and waits on this computer", async () => {
    w.kit = await makeKit("ao-1188-");
    const p = await makeProject(w.kit, "profiles: [hipaa]\n", true, "P1");
    await w.kit.lib.close();
    const A = await computer("A");
    const homeDir = join(w.kit.tmp, "home");
    const cloud = { homeDir, platform: "darwin", mounts: [{ path: "/", removable: false, network: false }] } as never;
    const r = await asleepIn(p.folder, (e) => e.name === "open" && e.path.includes("/attention/"), () => executeMove(A.lib, join(homeDir, "Library/CloudStorage/OneDrive-Contoso/Lib"), { env: cloud, deps: deps("A") } as never));
    expect(r).toEqual({ answer: "MoveNotAllowedError:", same: true });
    expect((await readOutbox(A.lib.appConfigDir, A.lib.id)).map((e) => e.projectId)).toEqual([p.id]);
  });
  it("a move finished meanwhile at its new place: its journal is not written there again", async () => {
    await start();
    const A = await computer("A");
    const dest = join(w.kit.tmp, "Moved");
    moveSeams.fail = { at: "journal", after: "mark-old" };
    expect(await said(executeMove(A.lib, dest, { env, deps: deps("A"), sourceRepo: A.repo } as never))).not.toBe("saved");
    await A.lib.close();
    const journal = join(dest, MOVE_JOURNAL);
    expect(existsSync(journal)).toBe(true);
    let n = 0; // the second writing: the old place's lock is given back by then
    const h = holdAt((e) => e.name === "open" && e.path.includes(`${MOVE_JOURNAL}.tmp-`) && ++n === 2);
    const first = finishMoveAt(dest, deps("A")).then((r) => !!r?.verified, (e: Error) => e.message);
    expect(await Promise.race([h.there.then(() => "there"), first])).toBe("there");
    expect((await finishMoveAt(dest, deps("A", { pid: process.pid + 1, isPidAlive: () => false })))?.verified).toBe(true); // a second program of the same computer
    expect(existsSync(journal)).toBe(false);
    const put = putBelow(journal);
    h.go();
    await first;
    expect([put, existsSync(journal)]).toEqual([[], false]);
  });
});
