/**
 * FR-755 (R573, R577 (2), R578): a move that fails once it has closed (or marked) the old copy leaves no library open,
 * with one true sentence; opening the library at its new place finishes the move (the open route, reconnect, the
 * reopening at start); the old place says where to open it while the move has not finished.
 */
import { createHash } from "node:crypto";
import { existsSync, renameSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireLock, deviceDeps, openLibrary, releaseLock, type Deps } from "@ao/library";
import { MOVE_FOLDER_STALE_COPY_TEXT, MOVE_FOLDER_UNFINISHED_TEXT, MOVE_NOT_FINISHED_REASON, MOVE_NOT_FINISHED_SPLIT_REASON, MOVE_STOPPED_BEFORE_SWITCH_REASON, moveNotFinishedSplitText, moveNotFinishedText, moveStoppedBeforeSwitchText } from "@ao/shared";
import { backupProject, backupSeams, pruneBackups } from "../../../packages/library/src/export/backup.js";
import { moveSeams } from "../../../packages/library/src/move.js";
import { seams } from "../../../packages/library/src/repo/seams.js";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { createService, type LibraryService, type ServiceOptions } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
`;

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;

async function start(over: Partial<ServiceOptions> = {}): Promise<LibraryService> {
  svc = await createService({ token: TOKEN, deps, worker: null, logLevel: "silent", ...over });
  return svc;
}
async function restart(over: Partial<ServiceOptions> = {}): Promise<LibraryService> {
  await svc?.close();
  svc = undefined;
  return start(over);
}

type Inject = { method?: "GET" | "POST"; url: string; body?: unknown };
async function call(r: Inject) {
  const res = await svc!.app.inject({
    method: r.method ?? "GET",
    url: r.url,
    headers: { ...auth, ...(r.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(r.body !== undefined ? { payload: JSON.stringify(r.body) } : {}),
  });
  let json: any;
  try {
    json = res.json();
  } catch {
    json = undefined;
  }
  return { status: res.statusCode, json, body: res.body };
}

async function pdf(name: string, title: string): Promise<string> {
  const p = join(tmp, "in", name);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, await buildPdf({ title, author: "Ana Souza", lines: [`${title}.`] }));
  return p;
}

/** Every file under `root` (relative, `/`-separated) with its SHA-256; `skip` leaves some out. */
async function hashes(root: string, skip: (rel: string) => boolean = () => false): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const rel = relative(root, join(e.parentPath, e.name)).split(sep).join("/");
    if (!skip(rel)) out[rel] = createHash("sha256").update(await readFile(join(root, rel))).digest("hex");
  }
  return out;
}
const changedFiles = (a: Record<string, string>, b: Record<string, string>) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();

/**
 * What the move's plan counts of the library at `root` as it is now: its files, less those a move never copies (the
 * lock, `.tmp`, the index's side files, the move's own marks); in Backups/, only the names in `backupsListed`.
 */
async function plannedNow(root: string, backupsListed: readonly string[]): Promise<{ fileCount: number; totalBytes: number }> {
  const never = new Set([".lock", ".tmp", "library.sqlite-wal", "library.sqlite-shm", "library.sqlite-journal", ".move-journal.json", "MOVED.json"]);
  let fileCount = 0;
  let totalBytes = 0;
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const rel = relative(root, join(e.parentPath, e.name)).split(sep).join("/");
    const top = rel.split("/")[0]!;
    if (never.has(top) || /^Projects\/[^/]+\/MOVED\.json$/u.test(rel)) continue;
    if (top === "Backups" && !backupsListed.includes(rel.slice("Backups/".length))) continue;
    fileCount++;
    totalBytes += (await stat(join(root, rel))).size;
  }
  return { fileCount, totalBytes };
}

/** A library with a plain project holding two sources (through the service); `dest` is where it is to go. */
async function libraryWithSources(): Promise<{ path: string; pid: string; dest: string }> {
  const path = join(tmp, "Lib");
  expect((await call({ method: "POST", url: "/libraries", body: { path, name: "Lib" } })).status).toBe(200);
  const p = await call({ method: "POST", url: "/projects", body: { name: "Study", governanceYaml: OPEN_GOV, encryption: { enabled: false } } });
  expect(p.status, p.body).toBe(200);
  const pid = p.json.project.id as string;
  const att = await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [await pdf("a.pdf", "Harbour ledger of 1932"), await pdf("b.pdf", "Salt marsh survey")] } });
  expect(att.status, att.body).toBe(200);
  const dest = join(tmp, "Moved", "Lib");
  await mkdir(dirname(dest), { recursive: true });
  return { path, pid, dest };
}

/** The move's NDJSON lines. */
async function move(dest: string, excludeProjectIds?: string[]): Promise<any[]> {
  const r = await call({ method: "POST", url: "/libraries/move", body: { dest, attempt: "a1", ...(excludeProjectIds ? { excludeProjectIds } : {}) } });
  return r.body
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}
const lastLine = (lines: any[]) => lines[lines.length - 1];
const stateOf = () => svc!.state.libraryState() as { open: boolean; mode?: string; readOnlyReason?: string; moveUnfinishedTo?: string; integrityWarnings?: Array<{ kind: string; detail?: string; projectId?: string; project?: string }> };
const kindsNow = () => (stateOf().integrityWarnings ?? []).map((w) => w.kind);
const saidNow = () => (stateOf().integrityWarnings ?? []).map((w) => [w.kind, w.projectId, w.project]);
const libraryMoveEvents = async (root: string) => {
  let n = 0;
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || !/\/audit\/[^/]+\.jsonl$/u.test(join(e.parentPath, e.name).split(sep).join("/"))) continue;
    for (const line of (await readFile(join(e.parentPath, e.name), "utf8")).split("\n")) if (line.includes('"library.move"')) n++;
  }
  return n;
};

/** What a normal finished move leaves: the library read-write at `dest` with its sources and search; the old copy marked. */
async function assertWholeAtNewPlace(path: string, pid: string, dest: string) {
  const st = stateOf();
  expect([st.open, st.mode]).toEqual([true, "read-write"]);
  expect(svc!.state.session!.lib.root).toBe(dest);
  expect(existsSync(join(dest, ".move-journal.json"))).toBe(false);
  await svc!.state.idle();
  expect((await call({ url: `/projects/${pid}/sources` })).json.total).toBe(2);
  expect((await call({ url: `/projects/${pid}/sources?text=harbour` })).json.total).toBe(1);
  expect(await libraryMoveEvents(dest)).toBe(1);
  expect(existsSync(join(path, "MOVED.json"))).toBe(true);
  const old = await openLibrary(path, deps);
  expect([old.readOnlyReason, old.movedTo]).toEqual(["moved", { newRoot: dest, unfinished: false }]);
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-move-finish-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
});
afterEach(async () => {
  moveSeams.crashAfter = undefined;
  moveSeams.fail = undefined;
  moveSeams.beforeReaddir = undefined;
  moveSeams.afterReaddir = undefined;
  backupSeams.beforeCommit = undefined;
  seams.failAuditAppendFor = undefined;
  await svc?.close();
  svc = undefined;
  await rm(tmp, { recursive: true, force: true });
});

describe("FR-755: a move that fails once it has closed the old copy", () => {
  it("leaves no library open and answers the one sentence; a change and a search get the ordinary answers; nothing is written after the failure; opening the new place finishes the move", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    moveSeams.crashAfter = "close-source";
    const lines = await move(dest);
    expect(lastLine(lines)).toEqual({ error: { code: "UNAVAILABLE", message: moveNotFinishedText(), reason: MOVE_NOT_FINISHED_REASON } });
    expect(JSON.stringify(lines)).not.toContain(tmp);
    expect(moveNotFinishedText()).toBe("The move did not finish, so the library has been closed. Open it at its new place, and the move will be finished then; nothing is lost.");
    expect(moveNotFinishedText("/Volumes/Drive/Lib")).toBe("The move did not finish, so the library has been closed. Open it at its new place, /Volumes/Drive/Lib, and the move will be finished then; nothing is lost.");
    // Kept as the last failed move, without the path.
    expect((await call({ url: "/libraries/move/status" })).json.failed).toEqual({ newRoot: dest, attempt: "a1", error: { code: "UNAVAILABLE", message: moveNotFinishedText(), reason: MOVE_NOT_FINISHED_REASON } });
    await svc!.state.idle();
    // No library open: the same answers as after "Close library".
    const list = await call({ url: "/libraries" });
    expect(list.json.current).toBeUndefined();
    const [oldAt, destAt] = [await hashes(path), await hashes(dest)];
    const change = await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [await pdf("c.pdf", "Third")] } });
    expect([change.status, change.json.error]).toEqual([503, { code: "LIBRARY_OFFLINE", message: "No library is open." }]);
    const search = await call({ url: `/projects/${pid}/sources?text=harbour` });
    expect([search.status, search.json.error]).toEqual([503, { code: "LIBRARY_OFFLINE", message: "No library is open." }]);
    expect(change.body + search.body).not.toMatch(/closed|INTERNAL/u);
    expect(await hashes(path)).toEqual(oldAt);
    expect(await hashes(dest)).toEqual(destAt);
    // The old copy: marked, its index closed (no working file), every other file at the new place byte for byte.
    expect(Object.keys(oldAt).filter((f) => f.startsWith("library.sqlite-") || f === ".lock")).toEqual([]);
    for (const f of Object.keys(oldAt).filter((f) => f !== "MOVED.json")) {
      if (/\/audit\/[^/]+\.jsonl$/u.test(f)) continue;
      expect(destAt[f], f).toBe(oldAt[f]);
    }
    // Opened again as the sentence says: the move is finished, the library whole at the new place, told once.
    const opened = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
    expect([opened.status, opened.json.mode]).toEqual([200, "read-write"]);
    expect(kindsNow()).toEqual(["move-finished-at-opening"]);
    await assertWholeAtNewPlace(path, pid, dest);
    // Once: the next opening says nothing of it.
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
    expect(kindsNow()).toEqual([]);
  });

  for (const fail of [{ at: "journal", after: "close-source" }, { at: "mark-complete" }, { at: "unlink" }] as const) {
    it(`a failure at "${fail.at}" after close-source: closed, the sentence; the next opening of the new place finishes it`, async () => {
      await start();
      const { path, pid, dest } = await libraryWithSources();
      moveSeams.fail = fail;
      const lines = await move(dest);
      expect(lastLine(lines).error).toMatchObject({ reason: MOVE_NOT_FINISHED_REASON, message: moveNotFinishedText() });
      expect((await call({ url: "/libraries" })).json.current).toBeUndefined();
      const journal = JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8"));
      expect(journal.switch.done).toEqual(fail.at === "journal" ? ["mark-old", "register"] : ["mark-old", "register", "close-source", "audit-move"]);
      expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
      expect(kindsNow()).toEqual(["move-finished-at-opening"]);
      await assertWholeAtNewPlace(path, pid, dest);
    });
  }

  it("R583 M2: after a failure at the journal's removal, the old place names the new place to open, like every unfinished state", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    moveSeams.fail = { at: "unlink" };
    expect(lastLine(await move(dest)).error.reason).toBe(MOVE_NOT_FINISHED_REASON);
    const old = await call({ method: "POST", url: "/libraries/open", body: { path } });
    expect([old.json.mode, old.json.readOnlyReason, old.json.moveUnfinishedTo]).toEqual(["read-only", "moved", dest]);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
    await assertWholeAtNewPlace(path, pid, dest);
  });

  it("a failure once the old copy is marked, before it is closed (the journal's write after mark-old): closed too, since the old copy may not be written any more; opening the new place finishes it", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    moveSeams.fail = { at: "journal", after: "mark-old" };
    const lines = await move(dest);
    expect(lastLine(lines).error).toMatchObject({ reason: MOVE_NOT_FINISHED_REASON });
    expect((await call({ url: "/libraries" })).json.current).toBeUndefined();
    expect(existsSync(join(path, ".lock"))).toBe(false);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
    expect(kindsNow()).toEqual(["move-finished-at-opening"]);
    await assertWholeAtNewPlace(path, pid, dest);
  });

  it("a failure before the switch keeps today's behaviour: the old library carries on, with its own sentence", async () => {
    await start({ beforeExecuteMove: async () => Promise.reject(new Error("the destination went away")) });
    const { path, pid, dest } = await libraryWithSources();
    const lines = await move(dest);
    expect(lastLine(lines).error.reason).not.toBe(MOVE_NOT_FINISHED_REASON);
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
    expect(svc!.state.session!.lib.root).toBe(path);
    expect((await call({ url: `/projects/${pid}/sources?text=harbour` })).json.total).toBe(1);
  });
});

describe("FR-755 (R578 (1)): opening the new place of an unfinished move finishes it", () => {
  /** A move whose switch stopped after `step`; the service that made it is gone (a new one runs). */
  async function stoppedAfter(step: "mark-old" | "register" | "close-source") {
    await start();
    const f = await libraryWithSources();
    moveSeams.crashAfter = step;
    expect(lastLine(await move(f.dest)).error.reason).toBe(MOVE_NOT_FINISHED_REASON);
    await restart();
    return f;
  }

  for (const step of ["mark-old", "register", "close-source"] as const) {
    it(`the service ended after "${step}": a new service, the library opened at the new place (at start where the record names it), finished, read-write, told once`, async () => {
      const { path, pid, dest } = await stoppedAfter(step);
      await svc!.state.reopenLast();
      if (step === "mark-old") {
        // The record still names the old place first (the new one was not yet registered): it opens read-only and says
        // where to open the library to finish the move.
        expect(stateOf()).toMatchObject({ mode: "read-only", readOnlyReason: "moved", moveUnfinishedTo: dest });
        expect((await call({ url: "/libraries" })).json.current.moveUnfinishedTo).toBe(dest);
        expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
      }
      expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
      expect(kindsNow()).toEqual(["move-finished-at-opening"]);
      await assertWholeAtNewPlace(path, pid, dest);
    });
  }

  it("reconnect finishes it too", async () => {
    const { path, pid, dest } = await stoppedAfter("close-source");
    const libraryId = (await call({ url: "/libraries" })).json.libraries[0].libraryId;
    const r = await call({ method: "POST", url: "/libraries/reconnect", body: { path: dest, libraryId } });
    expect([r.status, r.json.mode, r.json.moveIncomplete]).toEqual([200, "read-write", undefined]);
    expect(kindsNow()).toEqual(["move-finished-at-opening"]);
    await assertWholeAtNewPlace(path, pid, dest);
  });

  it("two openings at once finish it once", async () => {
    const { path, pid, dest } = await stoppedAfter("close-source");
    const [a, b] = await Promise.all([call({ method: "POST", url: "/libraries/open", body: { path: dest } }), call({ method: "POST", url: "/libraries/open", body: { path: dest } })]);
    // FR-798 (R801 ruling 31): the later open supersedes the earlier, which is answered 409 OPEN_SUPERSEDED.
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.status === 409)!.json.error.code).toBe("OPEN_SUPERSEDED");
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
    await assertWholeAtNewPlace(path, pid, dest);
  });

  it("finishing that fails (the disk is full): read-only as before, the cause said, nothing worse; the next opening tries again", async () => {
    const { path, pid, dest } = await stoppedAfter("close-source");
    const [oldAt, destAt] = [await hashes(path), await hashes(dest)];
    const journalAt = await readFile(join(dest, ".move-journal.json"), "utf8");
    moveSeams.fail = { at: "journal", after: "register" };
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
    expect([r.status, r.json.mode, r.json.readOnlyReason]).toEqual([200, "read-only", "move-incomplete"]);
    expect(kindsNow()).toEqual(["move-not-finished-disk-full"]);
    // FR-793: the note's detail is the sentence a route answers for the failure, never the error's own text.
    expect(stateOf().integrityWarnings![0]!.detail).toBe("The disk is full. Free some space and try again.");
    expect(await hashes(path)).toEqual(oldAt);
    expect(await readFile(join(dest, ".move-journal.json"), "utf8")).toBe(journalAt);
    // The new place byte for byte as before. (A read-write opening of a place records the place in library.json's
    // location history when it is not the last one recorded; here the new place has the old one's name, so nothing.)
    expect(changedFiles(destAt, await hashes(dest))).toEqual([]);
    // Again: finished.
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
    expect(kindsNow()).toEqual(["move-finished-at-opening"]);
    await assertWholeAtNewPlace(path, pid, dest);
  });

  it("R583 M5: a PDF removed by hand at the new place, or a file changed: not finished, read-only, the count and the old copy's place said; nothing written; a clean library still finishes", async () => {
    const { path, pid, dest } = await stoppedAfter("close-source");
    const pdfs = Object.keys(await hashes(dest)).filter((f) => f.endsWith(".pdf"));
    const gone = join(dest, pdfs[0]!);
    const kept = await readFile(gone);
    await rm(gone);
    const [oldAt, destAt] = [await hashes(path), await hashes(dest)];
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
    expect([r.json.mode, r.json.readOnlyReason]).toEqual(["read-only", "move-incomplete"]);
    expect(stateOf().integrityWarnings).toEqual([{ projectId: "*", project: "library", kind: "move-not-finished-files-differ", detail: expect.any(String), count: 1, place: path }]);
    expect(stateOf().integrityWarnings![0]!.detail).not.toContain(tmp);
    expect(await hashes(path)).toEqual(oldAt);
    expect(await hashes(dest)).toEqual(destAt);
    // A file changed instead.
    await writeFile(gone, kept);
    await writeFile(join(dest, pdfs[1]!), "changed by hand");
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-only");
    expect(kindsNow()).toEqual(["move-not-finished-files-differ"]);
    // Put right: it finishes.
    await writeFile(join(dest, pdfs[1]!), await readFile(join(path, pdfs[1]!)));
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
    expect(kindsNow()).toEqual(["move-finished-at-opening"]);
    await assertWholeAtNewPlace(path, pid, dest);
  });

  it("FR-1143: a .DS_Store copied with the project and rewritten by the Finder at the new place does not hold the finishing back: read-write, no warning of files that differ", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    const folder = (await readdir(join(path, "Projects")))[0]!;
    for (const d of [join("Projects", folder), join("Projects", folder, "Sources")]) await writeFile(join(path, d, ".DS_Store"), "one");
    moveSeams.crashAfter = "close-source";
    expect(lastLine(await move(dest)).error.reason).toBe(MOVE_NOT_FINISHED_REASON);
    await restart();
    expect(await readFile(join(dest, "Projects", folder, "Sources", ".DS_Store"), "utf8")).toBe("one");
    await writeFile(join(dest, "Projects", folder, ".DS_Store"), "two");
    await rm(join(dest, "Projects", folder, "Sources", ".DS_Store"));
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
    expect([r.json.mode, r.json.readOnlyReason]).toEqual(["read-write", undefined]);
    expect(kindsNow()).toEqual(["move-finished-at-opening"]);
    expect(await readFile(join(dest, "Projects", folder, ".DS_Store"), "utf8")).toBe("two");
    await assertWholeAtNewPlace(path, pid, dest);
  });

  it("R583 M4: a damaged journal: read-only, and the words say the app cannot finish it", async () => {
    const { dest } = await stoppedAfter("close-source");
    await writeFile(join(dest, ".move-journal.json"), "{ damaged");
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
    expect([r.json.mode, r.json.readOnlyReason]).toEqual(["read-only", "move-incomplete"]);
    expect(kindsNow()).toEqual(["move-cannot-finish-journal-damaged"]);
  });

  it("R583 M4: the old copy's drive not connected when its mark must be looked at: says so, with the place; connected again, it finishes", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    moveSeams.fail = { at: "journal", after: "mark-old" };
    expect(lastLine(await move(dest)).error.reason).toBe(MOVE_NOT_FINISHED_REASON);
    const away = join(tmp, "Unplugged");
    await rename(path, away);
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
    expect(r.json.mode).toBe("read-only");
    expect(stateOf().integrityWarnings).toEqual([{ projectId: "*", project: "library", kind: "move-not-finished-old-copy-unreachable", detail: expect.any(String), place: path }]);
    await rename(away, path);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
    await assertWholeAtNewPlace(path, pid, dest);
  });

  it("R583 M4: a newer format at the new place: read-only, and the words say this version cannot finish it", async () => {
    const { dest } = await stoppedAfter("close-source");
    const meta = JSON.parse(await readFile(join(dest, "library.json"), "utf8"));
    await writeFile(join(dest, "library.json"), JSON.stringify({ ...meta, formatVersion: 99 }));
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
    expect(r.json.mode).toBe("read-only");
    expect(kindsNow()).toEqual(["move-not-finished-newer-format"]);
  });

  it("R583 M4: the new place held by another program on this computer: the words do not say another computer", async () => {
    const { dest } = await stoppedAfter("close-source");
    expect((await acquireLock(dest, { ...deps, pid: process.ppid })).acquired).toBe(true);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-only");
    expect(kindsNow()).toEqual(["move-not-finished-in-use"]);
  });

  it("the new place held by another computer: read-only as before, said so, nothing written", async () => {
    const { path, dest } = await stoppedAfter("close-source");
    expect((await acquireLock(dest, { ...deps, deviceId: "dev-other", hostname: "other-mac", pid: 4242, isPidAlive: () => true })).acquired).toBe(true);
    const [oldAt, destAt] = [await hashes(path), await hashes(dest)];
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
    expect([r.json.mode, r.json.readOnlyReason]).toEqual(["read-only", "move-incomplete"]);
    expect(kindsNow()).toEqual(["move-not-finished-in-use"]);
    expect(await hashes(path)).toEqual(oldAt);
    expect(await hashes(dest)).toEqual(destAt);
  });

  it("a copy of the new place made by hand, journal and all, is opened read-only as today and not finished", async () => {
    const { path, dest } = await stoppedAfter("close-source");
    const copy = join(tmp, "Copy");
    for (const rel of Object.keys(await hashes(dest))) {
      await mkdir(dirname(join(copy, rel)), { recursive: true });
      await writeFile(join(copy, rel), await readFile(join(dest, rel)));
    }
    const [oldAt, destAt, copyAt] = [await hashes(path), await hashes(dest), await hashes(copy)];
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: copy } });
    expect([r.json.mode, r.json.readOnlyReason]).toEqual(["read-only", "move-incomplete"]);
    expect(kindsNow()).toEqual([]);
    expect(await hashes(copy)).toEqual(copyAt);
    expect(await hashes(dest)).toEqual(destAt);
    expect(await hashes(path)).toEqual(oldAt);
  });

  for (const [how, cut] of [
    ["cut to nothing", () => ""],
    ["cut to its first line", (t: string) => `${t.split("\n")[0]}\n`],
  ] as const) {
    it(`R590 N2: an audit log at the new place ${how} by hand (the reviewer's D5): not finished, read-only, counted among the files that differ; nothing written`, async () => {
      const { path, dest } = await stoppedAfter("close-source");
      const log = Object.keys(await hashes(dest)).find((f) => /^Projects\/[^/]+\/audit\/[^/]+\.jsonl$/u.test(f))!;
      await writeFile(join(dest, log), cut(await readFile(join(dest, log), "utf8")));
      const [oldAt, destAt] = [await hashes(path), await hashes(dest)];
      const r = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
      expect([r.json.mode, r.json.readOnlyReason]).toEqual(["read-only", "move-incomplete"]);
      // FR-068 (R607 c): the old copy is marked, so this is not the stale copy of a move: its faults are still said, as today.
      expect([r.json.staleMoveOf, stateOf()]).toEqual([undefined, expect.not.objectContaining({ staleMoveOf: expect.anything() })]);
      // The read-only opening's own check reports the log's fault too (empty, or shortened).
      expect(stateOf().integrityWarnings).toContainEqual({ projectId: "*", project: "library", kind: "move-not-finished-files-differ", detail: expect.any(String), count: 1, place: path });
      expect(kindsNow().filter((k) => k !== "move-not-finished-files-differ")).toEqual([how === "cut to nothing" ? "empty" : "truncated"]);
      expect(await hashes(path)).toEqual(oldAt);
      expect(await hashes(dest)).toEqual(destAt);
    });
  }

  it("R590 N3: the old copy's mark the journal records, removed by hand (the reviewer's C2): not finished, read-only, the words say the app cannot finish it", async () => {
    const { path, dest } = await stoppedAfter("close-source");
    await rm(join(path, "MOVED.json"));
    const [oldAt, destAt] = [await hashes(path), await hashes(dest)];
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
    expect([r.json.mode, r.json.readOnlyReason]).toEqual(["read-only", "move-incomplete"]);
    expect(kindsNow()).toEqual(["move-cannot-finish-mark-missing"]);
    expect(await hashes(path)).toEqual(oldAt);
    expect(await hashes(dest)).toEqual(destAt);
  });

  it("R590 N5: the old place of a move whose journal at the new place is damaged: read-only, naming the new place and that the app cannot finish the move", async () => {
    const { path, dest } = await stoppedAfter("close-source");
    await writeFile(join(dest, ".move-journal.json"), "{ damaged");
    const r = await call({ method: "POST", url: "/libraries/open", body: { path } });
    expect([r.json.mode, r.json.readOnlyReason, r.json.moveUnfinishedTo, r.json.moveCannotFinish]).toEqual(["read-only", "moved", dest, true]);
    expect(stateOf()).toMatchObject({ moveUnfinishedTo: dest, moveCannotFinish: true });
  });

  it("R596 b: the old place of a FINISHED move whose new place cannot be read shows the plain moved words; of an unfinished one, the new place to open", async () => {
    await start();
    const { path, dest } = await libraryWithSources();
    expect(lastLine(await move(dest)).done).toBe(true);
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    await rename(dest, join(tmp, "Unplugged"));
    const old = await call({ method: "POST", url: "/libraries/open", body: { path } });
    expect([old.json.mode, old.json.readOnlyReason, old.json.moveUnfinishedTo, old.json.moveCannotFinish]).toEqual(["read-only", "moved", undefined, undefined]);
    expect(stateOf().moveUnfinishedTo).toBeUndefined();
  });

  it("R596 b: the record not complete and the new place unreadable: the old place says the move has not finished", async () => {
    const { path, dest } = await stoppedAfter("close-source");
    await rename(dest, join(tmp, "Unplugged"));
    const old = await call({ method: "POST", url: "/libraries/open", body: { path } });
    expect([old.json.readOnlyReason, old.json.moveUnfinishedTo]).toEqual(["moved", dest]);
  });
});

describe("R573 Minor 2: during a successful move, between the close of the old copy and the switch", () => {
  it("a search answers the plain 'being moved' refusal, not an error from the closed index", async () => {
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const inWindow = new Promise<void>((r) => (entered = r));
    let dest = "";
    await start({
      openLibrary: async (root, d, o) => {
        if (dest && root === dest) {
          entered();
          await held;
        }
        return openLibrary(root, d, o);
      },
    });
    const f = await libraryWithSources();
    dest = f.dest;
    const moving = move(f.dest);
    await inWindow;
    try {
      const search = await call({ url: `/projects/${f.pid}/sources?text=harbour` });
      expect([search.status, search.json.error]).toEqual([503, { code: "MOVE_IN_PROGRESS", message: "The library is being moved. Try again when the move has finished." }]);
    } finally {
      release();
    }
    expect(lastLine(await moving).done).toBe(true);
    expect((await call({ url: `/projects/${f.pid}/sources?text=harbour` })).json.total).toBe(1);
  });
});

describe("FR-755 (R583 I1): a split move (some projects stay behind) that fails late", () => {
  /** Projects Study and Field (moved, a source each) and Kept (stays, one source). */
  async function splitLibrary() {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    const mk = async (name: string, file: string) => {
      const p = await call({ method: "POST", url: "/projects", body: { name, governanceYaml: OPEN_GOV, encryption: { enabled: false } } });
      const id = p.json.project.id as string;
      expect((await call({ method: "POST", url: `/projects/${id}/attach`, body: { paths: [await pdf(file, `${name} notebook`)] } })).status).toBe(200);
      return id;
    };
    const field = await mk("Field", "f.pdf");
    const kept = await mk("Kept", "k.pdf");
    return { path, dest, study: pid, field, kept };
  }
  const names = async () => ((await call({ url: "/projects" })).json.projects as Array<{ name: string }>).map((p) => p.name).sort();

  const cases: Array<[string, () => void]> = [
    ["after the first project's mark", () => void (moveSeams.fail = { at: "split-mark", afterFolders: 1 })],
    ["after the last project's mark", () => void (moveSeams.fail = { at: "split-mark", afterFolders: 2 })],
    ["at the journal's write after the marking", () => void (moveSeams.fail = { at: "journal", after: "mark-old" })],
    ["after register", () => void (moveSeams.crashAfter = "register")],
    ["after close-source", () => void (moveSeams.crashAfter = "close-source")],
    ["at the record's marking as complete", () => void (moveSeams.fail = { at: "mark-complete" })],
    ["at the journal's removal", () => void (moveSeams.fail = { at: "unlink" })],
  ];
  for (const [when, arm] of cases) {
    it(`${when}: closed in the service, the split's sentence; the new place's opening finishes it; both libraries whole`, async () => {
      const f = await splitLibrary();
      arm();
      const lines = await move(f.dest, [f.kept]);
      expect(lastLine(lines)).toEqual({ error: { code: "UNAVAILABLE", message: moveNotFinishedSplitText(), reason: MOVE_NOT_FINISHED_SPLIT_REASON } });
      expect((await call({ url: "/libraries" })).json.current).toBeUndefined();
      // No change is taken into a marked project (the reviewer's probe).
      const late = await call({ method: "POST", url: `/projects/${f.study}/attach`, body: { paths: [await pdf("late.pdf", "Late")] } });
      expect([late.status, late.json.error?.code]).toEqual([503, "LIBRARY_OFFLINE"]);
      // The new place: finished, the moved projects whole.
      const opened = await call({ method: "POST", url: "/libraries/open", body: { path: f.dest } });
      expect([opened.status, opened.json.mode]).toEqual([200, "read-write"]);
      expect(kindsNow()).toEqual(["move-finished-at-opening"]);
      expect(existsSync(join(f.dest, ".move-journal.json"))).toBe(false);
      expect(await names()).toEqual(["Field", "Study"]);
      await svc!.state.idle();
      expect((await call({ url: `/projects/${f.study}/sources` })).json.total).toBe(2);
      expect((await call({ url: `/projects/${f.field}/sources` })).json.total).toBe(1);
      // The library they came from: the projects that stayed, read-write.
      const rest = await call({ method: "POST", url: "/libraries/open", body: { path: f.path } });
      expect([rest.status, rest.json.mode]).toEqual([200, "read-write"]);
      expect(await names()).toEqual(["Kept"]);
      await svc!.state.idle();
      expect((await call({ url: `/projects/${f.kept}/sources` })).json.total).toBe(1);
    });
  }

  it("the sentence for a split, word for word (R590 N1: the new library first)", () => {
    expect(moveNotFinishedSplitText()).toBe(
      "The move of the projects did not finish, so the library has been closed. Open the new library first, at its new place: the move will be finished then. Until then the library they came from opens only read-only; after that it opens again for the projects that stayed. Nothing is lost.",
    );
    expect(moveNotFinishedSplitText("/Volumes/Drive/Lib")).toBe(
      "The move of the projects did not finish, so the library has been closed. Open the new library first, at its new place, /Volumes/Drive/Lib: the move will be finished then. Until then the library they came from opens only read-only; after that it opens again for the projects that stayed. Nothing is lost.",
    );
  });

  it("R590 N1: after a split whose marking failed after the first moved project, the old place opens read-only naming the new place: no backup runs and nothing under it changes, at the opening and at the reopening at start; the new place then finishes; then the old place opens for changes with the project that stayed only", async () => {
    const f = await splitLibrary();
    moveSeams.fail = { at: "split-mark", afterFolders: 1 };
    expect(lastLine(await move(f.dest, [f.kept])).error.reason).toBe(MOVE_NOT_FINISHED_SPLIT_REASON);
    const before = await hashes(f.path);
    const old = await call({ method: "POST", url: "/libraries/open", body: { path: f.path } });
    expect([old.status, old.json.mode, old.json.readOnlyReason, old.json.moveUnfinishedTo]).toEqual([200, "read-only", "moved", f.dest]);
    await svc!.state.idle();
    expect(changedFiles(before, await hashes(f.path))).toEqual([]);
    const late = await call({ method: "POST", url: `/projects/${f.study}/attach`, body: { paths: [await pdf("late.pdf", "Late")] } });
    expect(late.status).toBe(409);
    // Quit and start: the reopening at start opens the old place (the new one was not yet registered), read-only too.
    await restart();
    await svc!.state.reopenLast();
    expect(stateOf()).toMatchObject({ open: true, mode: "read-only", readOnlyReason: "moved", moveUnfinishedTo: f.dest });
    expect(svc!.state.session!.lib.root).toBe(f.path);
    await svc!.state.idle();
    expect(changedFiles(before, await hashes(f.path))).toEqual([]);
    // The new library first: the move is finished.
    const opened = await call({ method: "POST", url: "/libraries/open", body: { path: f.dest } });
    expect([opened.status, opened.json.mode]).toEqual([200, "read-write"]);
    expect(kindsNow()).toEqual(["move-finished-at-opening"]);
    expect(await names()).toEqual(["Field", "Study"]);
    // Then the library they came from opens again, for changes, with the project that stayed only.
    const rest = await call({ method: "POST", url: "/libraries/open", body: { path: f.path } });
    expect([rest.status, rest.json.mode, rest.json.moveUnfinishedTo]).toEqual([200, "read-write", undefined]);
    expect(await names()).toEqual(["Kept"]);
  });

  it("R772 M1: after a split, with the library that stayed open in the service, 'Delete the old copy' has it forget the moved backups; the staying project's stay listed; at the new place (the usual case) the old bookkeeping is not written", async () => {
    const manifestOf = async (root: string) => (JSON.parse(await readFile(join(root, "Backups", "backups-manifest.json"), "utf8")) as { backups: Array<{ file: string; projectId: string }> }).backups;
    const run = async (openRemaining: boolean) => {
      const f = await splitLibrary();
      const backup = async (id: string) => {
        const b = await call({ method: "POST", url: `/projects/${id}/backups` });
        expect(b.status, b.body).toBe(200);
        return b.json.backup.file as string;
      };
      const studyBackup = await backup(f.study);
      const keptBackup = await backup(f.kept);
      const done = lastLine(await move(f.dest, [f.kept]));
      expect(done.done, JSON.stringify(done)).toBe(true);
      if (openRemaining) {
        const rest = await call({ method: "POST", url: "/libraries/open", body: { path: f.path } });
        expect([rest.status, rest.json.mode]).toEqual([200, "read-write"]);
        await svc!.state.idle();
      }
      const before = await readFile(join(f.path, "Backups", "backups-manifest.json"), "utf8");
      const r = await call({ method: "POST", url: "/libraries/move/delete-old", body: { token: done.result.confirmToken } });
      expect(r.status, r.body).toBe(200);
      expect(existsSync(join(f.path, "Backups", studyBackup))).toBe(false);
      expect(existsSync(join(f.path, "Backups", keptBackup))).toBe(true);
      return { f, before, studyBackup, keptBackup };
    };
    const a = await run(true);
    expect((await manifestOf(a.f.path)).map((b) => [b.file, b.projectId])).toEqual([[a.keptBackup, a.f.kept]]);
    await svc!.close();
    svc = undefined;
    await rm(tmp, { recursive: true, force: true });
    tmp = await mkdtemp(join(tmpdir(), "ao-move-finish-"));
    deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
    const b = await run(false);
    expect(await readFile(join(b.f.path, "Backups", "backups-manifest.json"), "utf8")).toBe(b.before);
    expect((await manifestOf(b.f.path)).map((x) => x.file).sort()).toEqual([b.studyBackup, b.keptBackup].sort());
  });

  it("FR-1105 (5): the entries of a split and of deleting the old copy name the person at this computer, whether or not a library is open then", async () => {
    const person = userInfo().username;
    expect(person).not.toBe("local-user");
    /** Who the project's log at `root` names for `action`, one name per entry. */
    const namedIn = async (root: string, name: string, action: string) => {
      const dir = join(root, "Projects", name, "audit");
      const lines = (await Promise.all((await readdir(dir)).sort().map((n) => readFile(join(dir, n), "utf8")))).join("").split("\n");
      return lines.filter((l) => l).map((l) => JSON.parse(l) as { action: string; actor: string }).filter((e) => e.action === action).map((e) => e.actor);
    };
    for (const openThen of [true, false]) {
      const f = await splitLibrary();
      const done = lastLine(await move(f.dest, [f.kept]));
      expect(done.done, JSON.stringify(done)).toBe(true);
      expect(await namedIn(f.dest, "Study", "library.move")).toEqual([person]);
      expect(await namedIn(f.dest, "Field", "library.move")).toEqual([person]);
      expect(await namedIn(f.path, "Kept", "library.split")).toEqual([person]);
      if (!openThen) expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
      const r = await call({ method: "POST", url: "/libraries/move/delete-old", body: { token: done.result.confirmToken } });
      expect(r.status, r.body).toBe(200);
      expect(await namedIn(f.dest, "Study", "library.old-copy-deleted")).toEqual([person]);
      expect(await namedIn(f.dest, "Field", "library.old-copy-deleted")).toEqual([person]);
      await svc!.close();
      svc = undefined;
      await rm(tmp, { recursive: true, force: true });
      tmp = await mkdtemp(join(tmpdir(), "ao-move-finish-"));
      deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
    }
  });

  it("R590 N3: a moved project's mark removed by hand after the journal recorded it (the reviewer's C): not finished, the words say the app cannot finish it", async () => {
    const f = await splitLibrary();
    moveSeams.crashAfter = "register";
    expect(lastLine(await move(f.dest, [f.kept])).error.reason).toBe(MOVE_NOT_FINISHED_SPLIT_REASON);
    const markedNow: string[] = [];
    for (const n of await readdir(join(f.path, "Projects"))) if (existsSync(join(f.path, "Projects", n, "MOVED.json"))) markedNow.push(n);
    expect(markedNow).toHaveLength(2);
    await rm(join(f.path, "Projects", markedNow[0]!, "MOVED.json"));
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: f.dest } });
    expect([r.json.mode, r.json.readOnlyReason]).toEqual(["read-only", "move-incomplete"]);
    expect(kindsNow()).toEqual(["move-cannot-finish-mark-missing"]);
  });
});

describe("FR-068 (R607 a): a folder holding the copy of a move that stopped before its old copy was marked is refused, by the plan and by the move asked without it; nothing is written", () => {
  const STALE = "That folder holds the copy of an earlier move that did not finish. Choose another, empty folder, or delete that folder first.";
  const refusalStale = { code: "POLICY_DENIED", message: "The library cannot be moved there.", reason: STALE };
  // R612 I-A: where the folder may hold the library itself, the words never advise deleting it.
  const refusalUnfinished = { ...refusalStale, reason: MOVE_FOLDER_UNFINISHED_TEXT };
  const total = async (pid: string) => (await call({ url: `/projects/${pid}/sources` })).json.total as number;

  /** A whole-library move that fails before the old copy is marked (a folder stands where the mark must go); the obstacle then removed. */
  async function failedBeforeMark(path: string, dest: string) {
    await mkdir(join(path, "MOVED.json"));
    expect(lastLine(await move(dest)).error).toBeDefined();
    await rm(join(path, "MOVED.json"), { recursive: true });
    expect(JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8")).phase).toBe("switching");
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
    expect(svc!.state.session!.lib.root).toBe(path);
  }

  /** The dialog's plan, then the move without it: both refused in those words, nothing written at `places` or this computer's records. */
  async function refusedTwice(dest: string, places: string[], refusal = refusalStale) {
    await svc!.state.idle();
    const before = await Promise.all([join(tmp, "config"), ...places].map((p) => hashes(p)));
    const plan = await call({ method: "POST", url: "/libraries/move/plan", body: { dest } });
    expect([plan.status, plan.json.error]).toEqual([403, refusal]);
    expect(lastLine(await move(dest))).toEqual({ error: refusal });
    await svc!.state.idle();
    expect(await Promise.all([join(tmp, "config"), ...places].map((p) => hashes(p)))).toEqual(before);
  }

  it("the FR-068 sequence: the move fails before the mark; the old library takes a change; the move asked again to that folder is refused; nothing changed; the old library is still the library, with its change", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    await failedBeforeMark(path, dest);
    expect((await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [await pdf("c.pdf", "Lighthouse keeper diary")] } })).status).toBe(200);
    await refusedTwice(dest, [path, dest]);
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
    expect(svc!.state.session!.lib.root).toBe(path);
    expect(await total(pid)).toBe(3);
  });

  it("C-1 (the review's sequence): A→B fails before the mark; A→C succeeds; a change at C; the plan to B and the move to B without it are both refused; B and C byte for byte unchanged; C is still the library", async () => {
    await start();
    const { path, pid, dest: b } = await libraryWithSources();
    await failedBeforeMark(path, b);
    const c = join(tmp, "Moved", "C");
    expect((await call({ method: "POST", url: "/libraries/move/plan", body: { dest: c } })).status).toBe(200);
    expect(lastLine(await move(c)).done).toBe(true);
    expect(svc!.state.session!.lib.root).toBe(c);
    expect((await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [await pdf("c.pdf", "Lighthouse keeper diary")] } })).status).toBe(200);
    await refusedTwice(b, [b, c, path]);
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
    expect(svc!.state.session!.lib.root).toBe(c);
    expect(await total(pid)).toBe(3);
  });

  // FR-823 (1): C-1's first plan failed twice (404) on busy machines. The failed move hands the library back (activate),
  // which starts the project's first backup; it is still writing in Backups/ when the plan walks the library. Here the
  // backup's own temporary file goes between the walk's listing of Backups/ and its look at that file, every time.
  it("FR-823 (1): C-1's plan, asked while the backup the failed move's end started is still writing, is answered: a temporary file of that backup removed between the walk's listing and its look is not 'could not be found'", async () => {
    await start();
    const { path, dest: b } = await libraryWithSources();
    let reached!: () => void;
    const atCommit = new Promise<void>((r) => (reached = r));
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    // The backup is held once its archive is complete under its temporary name (before it is named and committed).
    backupSeams.beforeCommit = async () => {
      reached();
      await released;
    };
    try {
      await failedBeforeMark(path, b);
      await atCommit;
      expect(svc!.state.workKinds()).toContain("backup");
      const root = svc!.state.session!.lib.root;
      const backups = join(root, "Backups");
      const seen: Array<{ temp: string; goneBeforeLook: boolean }> = [];
      let listed: readonly string[] = [];
      moveSeams.afterReaddir = async (dir, names) => {
        const temp = dir === backups ? names.find((n) => /\.zip\.tmp-[0-9a-f]+$/u.test(n)) : undefined;
        if (!temp) return;
        moveSeams.afterReaddir = undefined;
        listed = [...names];
        // The backup goes on to its end: it names its archive and removes the temporary name.
        release();
        await svc!.state.idle();
        seen.push({ temp, goneBeforeLook: !existsSync(join(backups, temp)) });
      };
      const c = join(tmp, "Moved", "C");
      const plan = await call({ method: "POST", url: "/libraries/move/plan", body: { dest: c } });
      expect(seen.map((s) => s.goneBeforeLook)).toEqual([true]);
      expect(plan.status, plan.body).toBe(200);
      // Its counts: the files its walk saw that are still there (in Backups/, what its listing held, less the temporary file).
      expect({ fileCount: plan.json.fileCount, totalBytes: plan.json.totalBytes }).toEqual(await plannedNow(root, listed));
      // The move itself, after its stop, copies the library with the backup made meanwhile.
      expect(lastLine(await move(c)).done).toBe(true);
      expect(svc!.state.session!.lib.root).toBe(c);
      expect((await readdir(join(c, "Backups"))).filter((n) => n.endsWith(".zip"))).toHaveLength(1);
    } finally {
      release();
    }
  });

  it("R612 I-A: this computer's record of that move missing: the plan and the move are refused in the words that never advise deleting the folder", async () => {
    await start();
    const { path, dest } = await libraryWithSources();
    await failedBeforeMark(path, dest);
    const list = join(tmp, "config", "pending-old-copies.json");
    const v = JSON.parse(await readFile(list, "utf8")) as { records: Array<{ id: string }> };
    const { pendingId } = JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8")).switch;
    await writeFile(list, JSON.stringify({ ...v, records: v.records.filter((r) => r.id !== pendingId) }));
    await refusedTwice(dest, [path, dest], refusalUnfinished);
    expect(STALE).toBe(MOVE_FOLDER_STALE_COPY_TEXT);
  });
});

/**
 * FR-947: "Check destination" met the write-ahead marker of a change being written at that instant (an import runs) and was
 * refused, although nothing was wrong. It now waits for one turn of the library's write queue, for at most two seconds, and
 * looks again before it refuses.
 */
describe("FR-947: the dialog's plan asked for while a change is being written", () => {
  const PENDING = { code: "CONFLICT", message: "Some changes are still being written. Try the move again in a moment." };
  /** A change of the project held once its write-ahead marker is written, until `end`. */
  async function changeBeingWritten(pid: string): Promise<{ end: () => void; done: Promise<unknown> }> {
    const { repo, lib } = svc!.state.session!;
    let end!: () => void;
    const gate = new Promise<void>((r) => (end = r));
    let wrote!: () => void;
    const written = new Promise<void>((r) => (wrote = r));
    const done = repo.mutate(pid, { action: "store", store: { identifiable: false, hasLocation: false } }, async (tx) => {
      await tx.writeFile(`${repo.getProject(pid).folder}/note.txt`, "synthetic");
      wrote();
      await gate;
    });
    await written;
    expect((await readdir(join(lib.root, ".tmp"))).filter((n) => /^txn-.*\.json$/u.test(n))).toHaveLength(1);
    return { end, done };
  }

  it("the change ends a moment later: the plan is given, not refused", async () => {
    await start();
    const { pid, dest } = await libraryWithSources();
    await svc!.state.idle();
    const change = await changeBeingWritten(pid);
    try {
      const asked = call({ method: "POST", url: "/libraries/move/plan", body: { dest } });
      setTimeout(change.end, 300);
      const plan = await asked;
      expect(plan.status, plan.body).toBe(200);
      expect(plan.json.perProject).toEqual([expect.objectContaining({ projectId: pid, decision: expect.objectContaining({ result: "allow" }) })]);
    } finally {
      change.end();
      await change.done;
    }
  });

  it("the change does not end: refused after about two seconds with the sentence it always had, while the change is still being written; then a marker nothing is writing is refused at once, before the destination is looked at", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    await svc!.state.idle();
    const change = await changeBeingWritten(pid);
    try {
      const timers = vi.spyOn(globalThis, "setTimeout");
      const from = performance.now();
      const plan = await call({ method: "POST", url: "/libraries/move/plan", body: { dest } });
      const limits = timers.mock.calls.map((c) => Number(c[1] ?? 0));
      timers.mockRestore();
      const took = performance.now() - from;
      expect([plan.status, plan.json.error]).toEqual([409, PENDING]);
      expect(took).toBeGreaterThan(1_900);
      // Two seconds at most: by the timers set, not by the time a busy machine took.
      expect(limits).toContain(2_000);
    } finally {
      change.end();
      await change.done;
    }
    // Interrupted earlier (nothing writes now): its turn comes at once.
    await writeFile(join(path, ".tmp", "txn-01JX0000000000000000000000.json"), "{}");
    await mkdir(dest, { recursive: true });
    await writeFile(join(dest, "notes.txt"), "someone else's file");
    const from = performance.now();
    const again = await call({ method: "POST", url: "/libraries/move/plan", body: { dest } });
    expect([again.status, again.json.error]).toEqual([409, PENDING]);
    expect(performance.now() - from).toBeLessThan(1_900);
  });
});

describe("FR-068 (R607 c): the stale folder, opened, says what it is and accuses nothing", () => {
  it("the folder of a move that stopped before its old copy was marked, the library changed since at its old place: read-only, the old place named, no warning, nothing written", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    await mkdir(join(path, "MOVED.json"));
    expect(lastLine(await move(dest)).error).toBeDefined();
    await rm(join(path, "MOVED.json"), { recursive: true });
    expect((await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [await pdf("c.pdf", "Lighthouse keeper diary")] } })).status).toBe(200);
    await svc!.state.idle();
    const before = await hashes(dest);
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
    expect([r.status, r.json.mode, r.json.readOnlyReason, r.json.staleMoveOf]).toEqual([200, "read-only", "move-incomplete", path]);
    expect(stateOf()).toMatchObject({ readOnlyReason: "move-incomplete", staleMoveOf: path });
    expect(kindsNow()).toEqual([]);
    await svc!.state.idle();
    expect(changedFiles(before, await hashes(dest))).toEqual([]);
  });
});

describe("R612 m-B: a stopped move's folder whose own mark is neither recorded nor seen shows no 'changed outside the app' warning", () => {
  async function stoppedCopy() {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    await mkdir(join(path, "MOVED.json"));
    expect(lastLine(await move(dest)).error).toBeDefined();
    await rm(join(path, "MOVED.json"), { recursive: true });
    expect((await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [await pdf("c.pdf", "Lighthouse keeper diary")] } })).status).toBe(200);
    await svc!.state.idle();
    return { path, pid, dest };
  }

  it("G6: the library then moved on to another folder: opened, the stopped folder is read-only, not said to be a copy of a library still at its old place, and shows no warning", async () => {
    const { dest } = await stoppedCopy();
    const c = join(tmp, "Moved", "C");
    expect(lastLine(await move(c)).done).toBe(true);
    await svc!.state.idle();
    const before = await hashes(dest);
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
    expect([r.status, r.json.mode, r.json.readOnlyReason, r.json.staleMoveOf]).toEqual([200, "read-only", "move-incomplete", undefined]);
    expect(kindsNow()).toEqual([]);
    await svc!.state.idle();
    expect(changedFiles(before, await hashes(dest))).toEqual([]);
  });

  it("G6b: the old place out of reach: the same, no audit-log warning (only the finishing's own note that the old copy cannot be reached, as before)", async () => {
    const { path, dest } = await stoppedCopy();
    await call({ method: "POST", url: "/libraries/close" });
    await rename(path, join(tmp, "Away"));
    const r = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
    expect([r.status, r.json.mode, r.json.readOnlyReason, r.json.staleMoveOf]).toEqual([200, "read-only", "move-incomplete", undefined]);
    expect(kindsNow()).toEqual(["move-not-finished-old-copy-unreachable"]);
  });
});

describe("FR-068 (R607 d): the move's answer after it stopped before the library was switched", () => {
  const stopped = () => ({ error: { code: "CONFLICT", message: moveStoppedBeforeSwitchText(), reason: MOVE_STOPPED_BEFORE_SWITCH_REASON } });

  it("a whole library: the move fails after its switch began and before any mark: its own sentence, kept as the last failed move; the library goes on where it was", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    await mkdir(join(path, "MOVED.json"));
    const lines = await move(dest);
    expect(lastLine(lines)).toEqual(stopped());
    expect(JSON.stringify(lines)).not.toContain(tmp);
    expect(moveStoppedBeforeSwitchText()).toBe(
      "The move stopped before the library was switched. Nothing of the library was deleted, and it stays where it was. The copy made at the new place is not used and can be deleted. To move the library, choose another, empty folder.",
    );
    expect(moveStoppedBeforeSwitchText("/Volumes/Drive/Lib")).toBe(
      "The move stopped before the library was switched. Nothing of the library was deleted, and it stays where it was. The copy made at /Volumes/Drive/Lib is not used and can be deleted. To move the library, choose another, empty folder.",
    );
    expect((await call({ url: "/libraries/move/status" })).json.failed).toEqual({ newRoot: dest, attempt: "a1", ...stopped() });
    expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
    expect(svc!.state.session!.lib.root).toBe(path);
    await svc!.state.idle();
    expect((await call({ url: `/projects/${pid}/sources` })).json.total).toBe(2);
  });

  it("a split that fails before its first mark: the same sentence", async () => {
    await start();
    const { path, dest } = await libraryWithSources();
    const k = await call({ method: "POST", url: "/projects", body: { name: "Kept", governanceYaml: OPEN_GOV, encryption: { enabled: false } } });
    const kept = k.json.project.id as string;
    const keptFolder = k.json.project.folder as string;
    const moving = (await readdir(join(path, "Projects"))).filter((n) => !n.startsWith(".") && `Projects/${n}` !== keptFolder);
    for (const n of moving) await mkdir(join(path, "Projects", n, "MOVED.json"));
    expect(lastLine(await move(dest, [kept]))).toEqual(stopped());
  });

  for (const [code, cause, words] of [
    ["ENOSPC", "disk-full", "the disk is full"],
    ["EACCES", "permission", "permission was refused"],
  ] as const) {
    it(`R612 m-A: the mark could not be written to the old folder (${code}): the sentence names that cause and does not send the researcher to another folder; the library goes on where it was`, async () => {
      await start();
      const { path, pid, dest } = await libraryWithSources();
      moveSeams.fail = { at: "mark-old", code };
      const expected = {
        error: {
          code: "CONFLICT",
          message: `The move stopped before the library was switched, because the library's old folder could not be written to (${words}). Nothing of the library was deleted, and it stays where it was. The copy made at the new place is not used and can be deleted. Free space or restore access at the library's folder before moving the library again.`,
          reason: `${MOVE_STOPPED_BEFORE_SWITCH_REASON}-${cause}`,
        },
      };
      const lines = await move(dest);
      expect(lastLine(lines)).toEqual(expected);
      expect(JSON.stringify(lines)).not.toContain(tmp);
      expect(moveStoppedBeforeSwitchText(undefined, cause)).toBe(expected.error.message);
      expect((await call({ url: "/libraries/move/status" })).json.failed).toEqual({ newRoot: dest, attempt: "a1", ...expected });
      expect(existsSync(join(path, "MOVED.json"))).toBe(false);
      expect(stateOf()).toMatchObject({ open: true, mode: "read-write" });
      expect(svc!.state.session!.lib.root).toBe(path);
      await svc!.state.idle();
      expect((await call({ url: `/projects/${pid}/sources` })).json.total).toBe(2);
    });
  }

  it("every other failure keeps its words: a folder that is not empty; a failure once the old copy is marked", async () => {
    await start();
    const { dest } = await libraryWithSources();
    await mkdir(dest, { recursive: true });
    await writeFile(join(dest, "notes.txt"), "mine");
    expect(lastLine(await move(dest)).error).toEqual({ code: "POLICY_DENIED", message: "The library cannot be moved there.", reason: "The destination folder is not empty; choose an empty folder" });
    await rm(join(dest, "notes.txt"));
    moveSeams.fail = { at: "journal", after: "mark-old" };
    expect(lastLine(await move(dest)).error).toEqual({ code: "UNAVAILABLE", message: moveNotFinishedText(), reason: MOVE_NOT_FINISHED_REASON });
  });
});

describe("FR-977: a note waiting in a project when a move fails late", () => {
  const id = "0123456789abcdef0123456789abcdef";
  /** A change of project "Study" whose audit entry is still owed: a readable note in its folder, as a relink leaves one. */
  async function waitingNote(path: string, pid: string, folder = "Study", noteId = id) {
    const dir = join(path, "Projects", folder, "attention");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${noteId}.json`), JSON.stringify({ formatVersion: 1, id: noteId, kind: "audit-unrecorded", occurredAt: "2026-11-08T10:00:00.000Z", actor: "local-user", device: "dev-A", action: "library.relink", details: { files: 1 }, state: "ready", reason: "ENOSPC" }));
    // A real, readable note.
    expect((await call({ url: `/projects/${pid}/attention` })).json.marks).toEqual([expect.objectContaining({ id: noteId, kind: "audit-unrecorded" })]);
  }
  /** How many audit entries under `root` record that note (or hold `text`). */
  const lateEntries = async (root: string, text = id) => {
    let n = 0;
    for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (!e.isFile() || !/\/audit\/[^/]+\.jsonl$/u.test(join(e.parentPath, e.name).split(sep).join("/"))) continue;
      for (const line of (await readFile(join(e.parentPath, e.name), "utf8")).split("\n")) if (line.includes(text)) n++;
    }
    return n;
  };
  const anchorMissingEntries = (root: string) => lateEntries(root, '"audit.anchor-missing"');
  const reconnectAt = async (path: string) => {
    const libraryId = (await call({ url: "/libraries" })).json.libraries[0].libraryId;
    return call({ method: "POST", url: "/libraries/reconnect", body: { path, libraryId } });
  };
  /** A library whose project "Study" has the waiting note, and whose move to `dest` was cut short late. */
  async function cutMoveWithNote() {
    await start();
    const f = await libraryWithSources();
    await waitingNote(f.path, f.pid);
    moveSeams.fail = { at: "mark-complete" };
    expect(lastLine(await move(f.dest)).error.reason).toBe(MOVE_NOT_FINISHED_REASON);
    return f;
  }
  /** Both sentences stand now, each once, with one late entry; after a close and an open neither, and nothing more is recorded. */
  async function bothSaidOnce(pid: string, dest: string) {
    expect(saidNow()).toEqual([["audit-recorded-late", pid, "Study"], ["move-finished-at-opening", "*", "library"]]);
    expect(await lateEntries(dest)).toBe(1);
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
    expect([kindsNow(), await lateEntries(dest)]).toEqual([[], 1]);
  }

  it("the next opening of the new place finishes the move and says that the waiting change was recorded late", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    await waitingNote(path, pid);
    moveSeams.fail = { at: "mark-complete" };
    expect(lastLine(await move(dest)).error.reason).toBe(MOVE_NOT_FINISHED_REASON);
    const opened = await call({ method: "POST", url: "/libraries/open", body: { path: dest } });
    // Before FR-977: read-only (move-incomplete) with the note "move-not-finished-files-differ", count 2, at every opening.
    expect([opened.status, opened.json.mode]).toEqual([200, "read-write"]);
    expect(kindsNow().sort()).toEqual(["audit-recorded-late", "move-finished-at-opening"]);
    await assertWholeAtNewPlace(path, pid, dest);
    expect((await call({ url: `/projects/${pid}/attention` })).json.marks).toEqual([]);
  });

  it("a move that does not fail leaves the note to the opening it makes at its own end, which says so, once", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    await waitingNote(path, pid);
    expect(lastLine(await move(dest)).done).toBe(true);
    // Before FR-977: nothing (the move's own opening had recorded the change late and told nobody).
    expect(kindsNow()).toEqual(["audit-recorded-late"]);
    await assertWholeAtNewPlace(path, pid, dest);
    expect(await lateEntries(dest)).toBe(1);
    expect((await call({ url: `/projects/${pid}/attention` })).json.marks).toEqual([]);
    // Once: the next opening says nothing of it and records nothing more.
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
    expect(kindsNow()).toEqual([]);
    expect(await lateEntries(dest)).toBe(1);
  });

  it("through Reconnect the move is finished too; the waiting change is recorded late, and that is said once, by the project's name, beside the finishing", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    await waitingNote(path, pid);
    moveSeams.fail = { at: "mark-complete" };
    expect(lastLine(await move(dest)).error.reason).toBe(MOVE_NOT_FINISHED_REASON);
    const libraryId = (await call({ url: "/libraries" })).json.libraries[0].libraryId;
    const r = await call({ method: "POST", url: "/libraries/reconnect", body: { path: dest, libraryId } });
    expect([r.status, r.json.mode, r.json.moveIncomplete]).toEqual([200, "read-write", undefined]);
    expect(saidNow()).toEqual([["audit-recorded-late", pid, "Study"], ["move-finished-at-opening", "*", "library"]]);
    await assertWholeAtNewPlace(path, pid, dest);
    expect(await lateEntries(dest)).toBe(1);
    expect((await call({ url: `/projects/${pid}/attention` })).json.marks).toEqual([]);
    expect(Object.keys(r.json)).not.toContain("recordedLate");
    // Once: the next opening says nothing of it and records nothing more; nor does a second Reconnect.
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
    expect([kindsNow(), await lateEntries(dest)]).toEqual([[], 1]);
    expect((await call({ method: "POST", url: "/libraries/reconnect", body: { path: dest, libraryId } })).status).toBe(200);
    expect([kindsNow(), await lateEntries(dest)]).toEqual([[], 1]);
  });

  // Not a promise, only where things stand: the owner has not been asked about this moment (FR-1105).
  it("Reconnect with no move behind it: a waiting change is recorded late, once, and nothing is said of it", async () => {
    await start();
    const { path, pid } = await libraryWithSources();
    await waitingNote(path, pid);
    const r = await reconnectAt(path);
    expect([r.status, r.json.mode]).toEqual([200, "read-write"]);
    expect(kindsNow()).toEqual([]);
    expect(await lateEntries(path)).toBe(1);
    expect((await call({ url: `/projects/${pid}/attention` })).json.marks).toEqual([]);
  });

  it("Reconnect of an ordinary library says nothing, and its answer has no new field", async () => {
    await start();
    const { path } = await libraryWithSources();
    const r = await reconnectAt(path);
    expect(r.status).toBe(200);
    expect(kindsNow()).toEqual([]);
    expect(Object.keys(r.json)).not.toContain("recordedLate");
  });

  it("said once: a note carried for a project is dropped when the session's own opening says the same of it", async () => {
    const { pid, dest } = await cutMoveWithNote();
    await svc!.state.finishUnfinishedMove(dest);
    const lib = await svc!.state.openLibrary(dest);
    svc!.state.recordedLate(lib.id, await realpath(dest), [{ projectId: pid, kind: "audit-recorded-late", detail: "" }]);
    await svc!.state.adopt(lib);
    await bothSaidOnce(pid, dest);
  });

  it("said once goes by the project and the kind: a project carried twice stands once, beside another the session's own opening recorded late and beside another warning of its own", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    const p = await call({ method: "POST", url: "/projects", body: { name: "Field", governanceYaml: OPEN_GOV, encryption: { enabled: false } } });
    expect(p.status, p.body).toBe(200);
    const fieldId = p.json.project.id as string;
    await waitingNote(path, pid);
    moveSeams.fail = { at: "mark-complete" };
    expect(lastLine(await move(dest)).error.reason).toBe(MOVE_NOT_FINISHED_REASON);
    const state = svc!.state;
    const lib = await state.openLibrary(dest);
    const field = { projectId: fieldId, kind: "audit-recorded-late", detail: "" };
    state.recordedLate(lib.id, await realpath(dest), [field]);
    state.recordedLate(lib.id, await realpath(dest), [field]);
    await rm(join(tmp, "config", "audit-anchors.json")); // the session's own opening finds this of "Field" too
    await state.adopt(lib);
    const said = saidNow();
    expect(said).toContainEqual(["anchor-missing", fieldId, "Field"]);
    expect(said.filter(([kind]) => kind !== "anchor-missing")).toEqual([
      ["audit-recorded-late", pid, "Study"],
      ["audit-recorded-late", fieldId, "Field"],
      ["move-finished-at-opening", "*", "library"],
    ]);
  });

  it("another copy of the library in another folder neither says it, nor uses it up, nor adds to it; the finished folder says both, also when it is opened through a link", async () => {
    const { pid, dest } = await cutMoveWithNote();
    const link = join(tmp, "link");
    await symlink(dirname(dest), link, "junction");
    const state = svc!.state;
    const adopt = state.adopt.bind(state);
    state.adopt = async (lib) => {
      state.adopt = adopt;
      await lib.close();
      throw new Error("the drive went away");
    };
    expect((await reconnectAt(join(link, "Lib"))).status).toBe(500);
    const copy = join(tmp, "hand-copy");
    await cp(dest, copy, { recursive: true });
    // No backup of the copy's own: its entries would run this computer's record of the logs, which both folders share, ahead.
    const backups = vi.spyOn(state, "runScheduledBackups").mockResolvedValue([]);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: copy } })).json.mode).toBe("read-write");
    expect(kindsNow()).toEqual([]);
    state.recordedLate(state.session!.lib.id, await realpath(copy), [{ projectId: "0190f0f0-0000-7000-8000-00000000dead", kind: "audit-recorded-late", detail: "" }]);
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    backups.mockRestore();
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: join(link, "Lib") } })).json.mode).toBe("read-write");
    await bothSaidOnce(pid, dest);
  });

  it("a Reconnect that is given the library.json file and fails after its own opening: what it recorded late is said by the next", async () => {
    const { pid, dest } = await cutMoveWithNote();
    const state = svc!.state;
    await state.finishUnfinishedMove(dest);
    const adopt = state.adopt.bind(state);
    state.adopt = async (lib) => {
      state.adopt = adopt;
      await lib.close();
      throw new Error("the drive went away");
    };
    expect((await reconnectAt(join(dest, "library.json"))).status).toBe(500);
    expect(await lateEntries(dest)).toBe(1);
    expect((await reconnectAt(dest)).status).toBe(200);
    await bothSaidOnce(pid, dest);
  });

  it("the finishing is still said when library.json cannot be read just after it", async () => {
    const { dest } = await cutMoveWithNote();
    const file = join(dest, "library.json");
    const log = (svc!.state as unknown as { opts: { log: { info: (...a: unknown[]) => void } } }).opts.log;
    const info = vi.spyOn(log, "info").mockImplementation((...a) => {
      if (a[1] === "an unfinished move was finished at the library's new place") renameSync(file, `${file}.away`);
    });
    const note = await svc!.state.finishUnfinishedMove(dest);
    info.mockRestore();
    expect(existsSync(`${file}.away`)).toBe(true);
    await rename(`${file}.away`, file);
    expect(note).toEqual({ kind: "move-finished-at-opening", detail: "" });
    const lib = await svc!.state.openLibrary(dest);
    svc!.state.noteOpening(lib, note!);
    await svc!.state.adopt(lib);
    expect(kindsNow().filter((k) => k === "move-finished-at-opening")).toHaveLength(1);
  });

  it("two projects with a waiting change each: both are said, by name, once", async () => {
    const fieldNote = "fedcba9876543210fedcba9876543210";
    await start();
    const { path, pid, dest } = await libraryWithSources();
    const p = await call({ method: "POST", url: "/projects", body: { name: "Field", governanceYaml: OPEN_GOV, encryption: { enabled: false } } });
    expect(p.status, p.body).toBe(200);
    const fieldId = p.json.project.id as string;
    await waitingNote(path, pid);
    await waitingNote(path, fieldId, "Field", fieldNote);
    moveSeams.fail = { at: "mark-complete" };
    expect(lastLine(await move(dest)).error.reason).toBe(MOVE_NOT_FINISHED_REASON);
    const r = await reconnectAt(dest);
    expect([r.status, r.json.mode]).toEqual([200, "read-write"]);
    expect(saidNow()).toEqual([["audit-recorded-late", fieldId, "Field"], ["audit-recorded-late", pid, "Study"], ["move-finished-at-opening", "*", "library"]]);
    expect([await lateEntries(dest), await lateEntries(dest, fieldNote)]).toEqual([1, 1]);
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
    expect([kindsNow(), await lateEntries(dest), await lateEntries(dest, fieldNote)]).toEqual([[], 1, 1]);
  });

  it("a Reconnect that fails after its own opening, then a second: the second says both, once", async () => {
    const { pid, dest } = await cutMoveWithNote();
    const state = svc!.state;
    const adopt = state.adopt.bind(state);
    state.adopt = async (lib) => {
      state.adopt = adopt;
      await lib.close();
      throw new Error("the drive went away");
    };
    expect((await reconnectAt(dest)).status).toBe(500);
    expect((await reconnectAt(dest)).status).toBe(200);
    await bothSaidOnce(pid, dest);
  });

  it("two Reconnects in flight: the one that overtakes says both, once", async () => {
    const { pid, dest } = await cutMoveWithNote();
    const state = svc!.state;
    const adopt = state.adopt.bind(state);
    const finish = state.finishUnfinishedMove.bind(state);
    let firstAnswered!: () => void;
    const answered = new Promise<void>((r) => (firstAnswered = r));
    let second: ReturnType<typeof reconnectAt> | undefined;
    state.adopt = async (lib, opts) => {
      state.adopt = adopt;
      state.finishUnfinishedMove = async (root) => {
        await answered;
        return finish(root);
      };
      second = reconnectAt(dest);
      await vi.waitFor(() => expect(opts!.stillWanted!()).toBe(false), { timeout: 10_000, interval: 5 });
      return adopt(lib, opts);
    };
    const first = await reconnectAt(dest);
    firstAnswered();
    expect([first.status, (await second!).status]).toEqual([409, 200]);
    await bothSaidOnce(pid, dest);
  });

  it("an open through a link that is dropped after its own opening, then Reconnect at the folder itself: both are said, once", async () => {
    const { pid, dest } = await cutMoveWithNote();
    const link = join(tmp, "link");
    await symlink(dirname(dest), link, "junction");
    const state = svc!.state;
    const adopt = state.adopt.bind(state);
    state.adopt = async (lib) => {
      state.adopt = adopt;
      // Something else for the dropped opening to find: it is not carried on (FR-1105 names the late record only).
      await rm(join(tmp, "config", "audit-anchors.json"));
      let asked = 0;
      return adopt(lib, { stillWanted: () => ++asked === 1 });
    };
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: join(link, "Lib") } })).status).toBe(500);
    expect(await lateEntries(dest)).toBe(1); // recorded by the opening that was dropped
    expect(await anchorMissingEntries(dest)).toBeGreaterThan(0);
    expect((await reconnectAt(dest)).status).toBe(200);
    await bothSaidOnce(pid, dest);
  });

  it("a read-only opening between does not use it up", async () => {
    const { pid, dest } = await cutMoveWithNote();
    await svc!.state.finishUnfinishedMove(dest);
    const other = deviceDeps(join(tmp, "config-b"));
    await acquireLock(dest, other);
    const r = await reconnectAt(dest);
    expect([r.status, r.json.mode]).toEqual([200, "read-only"]);
    expect(kindsNow()).toEqual([]);
    await releaseLock(dest, other);
    expect((await reconnectAt(dest)).json.mode).toBe("read-write");
    await bothSaidOnce(pid, dest);
  });
});

describe("FR-1111: after a split, the library that stayed says nothing of altered logs", () => {
  for (const cut of [false, true]) {
    it(cut ? "a split cut after its marks: opened before the move is finished, and after it" : "an uninterrupted split", async () => {
      await start();
      const { path, dest } = await libraryWithSources();
      const kept = (await call({ method: "POST", url: "/projects", body: { name: "Kept", governanceYaml: OPEN_GOV, encryption: { enabled: false } } })).json.project.id as string;
      const stayed = async () => {
        expect((await call({ method: "POST", url: "/libraries/open", body: { path } })).json.mode).toBe("read-write");
        await svc!.state.idle();
        expect(kindsNow()).toEqual([]);
        expect((await call({ url: `/projects/${kept}/audit/verify` })).json).toMatchObject({ ok: true, anchored: true, alteredAt: [] });
        expect((await call({ url: "/libraries/audit/verify" })).json).toMatchObject({ ok: true, alteredAt: [] });
      };
      if (cut) moveSeams.crashAfter = "register";
      const last = lastLine(await move(dest, [kept]));
      if (cut) {
        expect(last.error.reason).toBe(MOVE_NOT_FINISHED_SPLIT_REASON);
        await stayed();
        expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
      } else expect(last.done).toBe(true);
      await stayed();
    });
  }

  it("a record file that cannot be read stops the split with the service's general words, without a path; the library stays open for changes", async () => {
    await start();
    const { dest } = await libraryWithSources();
    const kept = (await call({ method: "POST", url: "/projects", body: { name: "Kept", governanceYaml: OPEN_GOV, encryption: { enabled: false } } })).json.project.id as string;
    await svc!.state.idle();
    const file = join(tmp, "config", "audit-anchors.json");
    await rename(file, `${file}.aside`);
    await mkdir(file);
    const lines = await move(dest, [kept]);
    expect(lastLine(lines).error.message).toBe("Something went wrong. Nothing was changed by this request unless it says otherwise.");
    expect(JSON.stringify(lines)).not.toContain(tmp);
    expect([stateOf().open, stateOf().mode]).toEqual([true, "read-write"]);
    expect(existsSync(dest)).toBe(false);
    await rm(file, { recursive: true });
    await rename(`${file}.aside`, file);
    expect(lastLine(await move(dest, [kept])).done).toBe(true);
  });
});

describe("FR-1138: two splits one after the other, through the service", () => {
  it("the project the first split took is not of the old library any more: not listed, not found, not checked, and not taken along by a whole move", async () => {
    await start();
    const { path, pid } = await libraryWithSources();
    const make = async (name: string) => (await call({ method: "POST", url: "/projects", body: { name, governanceYaml: OPEN_GOV, encryption: { enabled: false } } })).json.project.id as string;
    const second = await make("Second");
    const stays = await make("Stays");
    await svc!.state.idle();
    const openAt = async (p: string) => {
      const r = await call({ method: "POST", url: "/libraries/open", body: { path: p } });
      expect([r.status, r.json.mode]).toEqual([200, "read-write"]);
      await svc!.state.idle();
    };
    const names = async () => ((await call({ url: "/projects" })).json.projects as Array<{ name: string }>).map((p) => p.name).sort();
    const place = (n: string) => join(tmp, "Moved", n);
    expect(lastLine(await move(place("N1"), [second, stays])).done).toBe(true);
    await openAt(path);
    expect(await names()).toEqual(["Second", "Stays"]);
    expect(lastLine(await move(place("N2"), [stays])).done).toBe(true);
    await openAt(path);
    expect(await names()).toEqual(["Stays"]);
    expect(kindsNow()).toEqual([]);
    expect((await call({ url: `/projects/${pid}/sources?text=harbour` })).status).toBe(404);
    expect(Object.keys((await call({ url: "/libraries/integrity?sample=full" })).json.projectWarnings)).toEqual([stays]);
    expect(lastLine(await move(place("N3"))).done).toBe(true);
    await svc!.state.idle();
    expect([svc!.state.session!.lib.root, await names()]).toEqual([place("N3"), ["Stays"]]);
    await openAt(place("N1"));
    expect(await names()).toEqual(["Study"]);
    expect((await call({ url: `/projects/${pid}/sources` })).json.total).toBe(2);
  });
});

describe("FR-1112: the old copy of a moved library, opened on the same computer", () => {
  it("no warning about its logs, and the check answers that they are intact", async () => {
    await start();
    const { path, pid, dest } = await libraryWithSources();
    expect(lastLine(await move(dest)).done).toBe(true);
    const opened = await call({ method: "POST", url: "/libraries/open", body: { path } });
    expect([opened.json.mode, opened.json.readOnlyReason]).toEqual(["read-only", "moved"]);
    await svc!.state.idle();
    expect(kindsNow()).toEqual([]);
    expect((await call({ url: `/projects/${pid}/audit/verify` })).json).toMatchObject({ ok: true, anchored: true, alteredAt: [] });
  });
});

describe("FR-1113: a library that still had something to tidy when its move failed late", () => {
  const record = (root: string) => join(root, "Backups", "backups-moved-away.json");
  const removals = async (root: string) => {
    const dir = join(root, "Projects", "Study", "audit");
    let n = 0;
    for (const name of await readdir(dir)) for (const line of (await readFile(join(dir, name), "utf8")).split("\n")) if (line.includes('"backup.prune"')) n++;
    return n;
  };
  const states = [
    {
      what: "a removal of old backups whose audit entry still waits",
      recorded: 1,
      make: async (_path: string, pid: string) => {
        const repo = svc!.state.session!.repo;
        for (let i = 0; i < 2; i++) await backupProject(repo, pid);
        seams.failAuditAppendFor = pid;
        await expect(pruneBackups(repo, pid, 1)).rejects.toMatchObject({ name: "PruneNotRecordedError" });
        seams.failAuditAppendFor = undefined;
      },
    },
    {
      what: "a cut-off record of moved-away backups",
      recorded: 0,
      make: async (path: string) => {
        await mkdir(dirname(record(path)), { recursive: true });
        await writeFile(record(path), "{ torn");
      },
    },
  ];
  for (const { what, recorded, make } of states) {
    for (const how of ["open", "reconnect"] as const) {
      it(`${what}: ${how === "open" ? "opening the new place" : "Reconnect"} finishes the move, says only that, and the library takes changes; the next opening says nothing`, async () => {
        await start();
        const { path, pid, dest } = await libraryWithSources();
        await svc!.state.idle();
        await make(path, pid);
        moveSeams.fail = { at: "mark-complete" };
        expect(lastLine(await move(dest)).error.reason).toBe(MOVE_NOT_FINISHED_REASON);
        const openNew = () => call({ method: "POST", url: "/libraries/open", body: { path: dest } });
        const libraryId = (await call({ url: "/libraries" })).json.libraries[0].libraryId;
        const r = how === "open" ? await openNew() : await call({ method: "POST", url: "/libraries/reconnect", body: { path: dest, libraryId } });
        // Before FR-1113: read-only (move-incomplete) with the note "move-not-finished-files-differ", at every opening.
        expect([r.status, r.json.mode]).toEqual([200, "read-write"]);
        expect(kindsNow()).toEqual(["move-finished-at-opening"]);
        await assertWholeAtNewPlace(path, pid, dest);
        expect([await removals(dest), existsSync(record(dest))]).toEqual([recorded, false]);
        expect((await call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [await pdf("c.pdf", "Late paper")] } })).status).toBe(200);
        await svc!.state.idle();
        expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
        expect((await openNew()).json.mode).toBe("read-write");
        expect([kindsNow(), await removals(dest)]).toEqual([[], recorded]);
      });
    }
  }
});

describe("FR-1132: a whole move, then a split, then a destruction in the part that stayed, through the routes", () => {
  const RETAIN = OPEN_GOV.replace("containsIdentifiable: false", "containsIdentifiable: false\n  pseudonymizeFileNames: false").replace("processing:", "retention:\n  rawDataDestroyAfter: 2020-01-01\ncaptureMethods: [manual_upload]\nprocessing:");
  it("the answer, the certificate and the state name the old copy of the whole move; its path is in no file of the library", async () => {
    await start();
    const { path, dest } = await libraryWithSources();
    const k = await call({ method: "POST", url: "/projects", body: { name: "Kept", governanceYaml: RETAIN, encryption: { enabled: false } } });
    expect(k.status, k.body).toBe(200);
    const kept = k.json.project.id as string;
    const file = join(tmp, "in", "interview.mp3");
    await writeFile(file, "RAW interview audio bytes");
    await svc!.state.session!.repo.createSource(
      kept,
      { projectIds: [kept], type: "interview", title: { variants: [{ lang: "en", kind: "original", value: "Interview" }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] } as any,
      [{ path: file, role: "original", handling: "copy" }],
      { provenance: { captureMethod: "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "consented", basis: "test" }, identifiable: true } } as any,
    );
    await svc!.state.idle();
    expect(lastLine(await move(dest)).done).toBe(true);
    await svc!.state.idle();
    expect(lastLine(await move(join(tmp, "Moved", "Split"), [kept])).done).toBe(true);
    await svc!.state.idle();
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
    await svc!.state.idle();
    const due = (await call({ url: `/projects/${kept}/retention` })).json.due as Array<{ assetIds: string[] }>;
    const d = await call({ method: "POST", url: `/projects/${kept}/retention/destroy`, body: { assetIds: due.flatMap((x) => x.assetIds), confirm: true } });
    expect(d.status, d.body).toBe(200);
    await svc!.state.idle();
    expect(d.json.certificate.oldCopies).toMatchObject({ status: "pending", notDestroyed: [{}] });
    expect((await call({ url: `/projects/${kept}/retention/certificates` })).json.certificates[0].certificate.oldCopies.status).toBe("pending");
    const entry = (stateOf() as any).destructionOldCopiesPending[kept];
    expect(entry.oldCopies).toMatchObject([{ place: path, canDelete: false }]);
    expect(entry.message).toContain("by hand");
    for (const e of await readdir(join(dest, "Projects", "Kept"), { recursive: true, withFileTypes: true })) if (e.isFile()) expect(await readFile(join(e.parentPath, e.name), "utf8"), e.name).not.toContain(tmp);
  });
});
