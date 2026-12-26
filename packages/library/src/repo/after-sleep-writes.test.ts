/** FR-1188: the writes into the library that a change's own checks do not cover: each asks for the lock directly before it. */
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Project } from "@ao/core";
import { addCustomStyle, bundleAvailable } from "../citation/custom-styles.js";
import { KeyRing } from "../crypto/keys.js";
import { MOVED_AWAY_RECORD, backupProject, backupSeams, forgetRecordedMovedAwayBackups, listBackups, recordMovedAwayBackups } from "../export/backup.js";
import { addSource, makeKit } from "../export/test-kit.js";
import { tempPathFor } from "../fs/atomic.js";
import { openIndex } from "../index/db.js";
import { appendJobRecords, claimJobRecord, compactJobJournal, markLegacyJobs, upgradeLegacyJobs, type JobRecord } from "../job-journal.js";
import { createRun } from "../lists/run-journal.js";
import { setTranscriptionListState } from "../lists/transcription-list.js";
import { MOVE_JOURNAL, holdLibrary, holdsLibrary } from "../library.js";
import { deleteOldCopy, executeMove, finishMoveAt, moveSeams } from "../move.js";
import { destroyRaw, recordOldCopyDeleted, resumeDestruction } from "../retention.js";
import { WorkerClient } from "../worker-client.js";
import { stubWorker } from "../worker-testing.js";
import { markForSetAside, readOutbox, removeAttention, settleAttention, writeAttention, type AttentionRecord } from "./attention.js";
import { removeProjectAttention, writeProjectAttention } from "./repo.js";
import type { RepoCore } from "./state.js";
import { OPEN_GOV, REFUSED, SOON, at, cleanUp, computer, deps, gate, holdAt, holder, lockOfB, makeProject, root, said, silent, sleep10, start, text, w, type Call } from "./sleep-test-kit.js";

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
  backupSeams.crashAt = backupSeams.beforeCommit = moveSeams.fail = undefined;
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
  it("the record of moved backups to forget: not put there without the lock", async () => {
    const { A, made } = await backedUp();
    const name = made.path.split("/").pop()!;
    const r = await asleepIn("Backups", (e) => e.name === "open" && e.path.includes(".tmp-"), () => recordMovedAwayBackups(root(), [name], () => holdLibrary(A.lib)));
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

  /** A worker client on A's library, and a job for it. */
  async function client(A: Computer) {
    const token = "stub-token-0123456789";
    const worker = await stubWorker(async (job) => {
      mkdirSync(job.body.output, { recursive: true });
      return { status: "done", result: { output: job.body.output, meta: {} } };
    }, { token, closers });
    const dir = at(".tmp", "test-files");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "in.txt"), "input");
    return { c: new WorkerClient({ repo: A.repo, worker, pollMs: 5 } as never), job: { type: "audio.transcribe", input: join(dir, "in.txt"), inputEncrypted: false, output: join(dir, "out"), params: {} } as never };
  }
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
  /** A split of P1 (P2 stays), finished; the old copy of P1 can be deleted. */
  async function split(over = {}) {
    w.kit = await makeKit("ao-1188-");
    const p = await makeProject(w.kit, OPEN_GOV, false, "P1");
    const q = await makeProject(w.kit, OPEN_GOV, false, "P2");
    await w.kit.lib.close();
    const A = await computer("A");
    const dest = join(w.kit.tmp, "Moved");
    await executeMove(A.lib, dest, { env, deps: deps("A"), sourceRepo: A.repo, excludeProjectIds: [q.id] } as never);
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
    return { p, del, beats };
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
    expect([await o, holder(), files(p.folder)]).toEqual(["old-copy-in-use", "dev-B", was]);
  });
  it("the same, told by the heartbeat", async () => {
    const { p, del } = await split();
    const h = holdAt((e) => e.path.startsWith(at(p.folder)) && e.name === "lstat" && holder() === "dev-A");
    const o = del();
    await taken(h, o);
    await w.ticks.get("A")!();
    const was = files(p.folder);
    h.go();
    expect([await o, files(p.folder)]).toEqual(["old-copy-in-use", was]);
  });
  it("the last steps too: neither the mark nor an empty folder is taken away", async () => {
    const { p, del } = await split();
    const h = holdAt((e) => e.path === at(p.folder, "MOVED.json") && e.name === "lstat" && Object.keys(files(p.folder)).length === 1);
    const o = del();
    await taken(h, o);
    h.go();
    expect([await o, existsSync(at(p.folder, "MOVED.json"))]).toEqual(["old-copy-in-use", true]);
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
    expect([await o, files(p.folder), await holdsLibrary(A.lib)]).toEqual(["old-copy-in-use", was, false]);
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
