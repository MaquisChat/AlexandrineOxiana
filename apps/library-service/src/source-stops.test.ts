/**
 * FR-780 (R715): at the service's level, a lock and a close do not wait on a source that stopped answering. What the
 * library's tasks proved below it (T1 the engine, T2 the drop and the consent form, T4 the watched folders) is proved
 * here through the routes:
 * - a lock of an encrypted project while a dropped file's copy is held wipes the key once the stall clock fires, before
 *   the read is released, and the drop answers "locked"; a lock of a project that is NOT encrypted arms nothing (R717);
 * - the service's close while a drop's hash, a watch's import or a consent form's hash is held returns before the read
 *   is released, and a new service finds the library clean (no marker, no warning);
 * - a consent form from a folder with an outstanding read answers 503 with the folder sentence.
 * And ruling 6 of the plan: `process.exit` does not end a process whose read is stuck in a file thread, so the service
 * ends itself by SIGKILL when an abandoned read is outstanding (`end-process.ts`).
 *
 * Reads are held by the seam `sourceTest.before` and the stall limit runs on a manual clock (`sourceTest.clock`); every
 * hold is let go in `onTestFinished` and at the start of `afterEach`, before the service is closed (R706).
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { FOLDER_NOT_ANSWERING_TEXT, LIBRARY_CLOSED_TEXT, attachClosedSentence } from "@ao/shared";
import { KeyRing, deviceDeps, openLibrary, openRepo, type Deps } from "@ao/library";
import { Dispatcher, MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "../../../packages/library/node_modules/undici/index.js";
import { sourceReadsOutstandingUnder, sourceTest, type SourceClock, type SourceStep } from "../../../packages/library/src/fs/source-stop.js";
import { batchDirs, readJournal } from "../../../packages/library/src/import/bulk/batch.js";
import { asJpeg, placePhoto } from "../../../packages/library/src/extract/place-testing.js";
import { projectDataKey } from "../../../packages/library/src/repo/repo.js";
import { pendingMarkers } from "../../../packages/library/src/repo/txn.js";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { forceExitMsFromEnv } from "./end-process.js";
import { FolderGrants } from "./folder-grants.js";
import { createService, type LibraryService } from "./server.js";

/**
 * The real file-system calls of this process (the service's and the library's own modules; a dependency that opens a
 * file itself is not seen), recorded while `fsCalls.on`; every call passes through unchanged (bulk-abandon.test.ts's).
 */
const fsCalls = vi.hoisted(() => ({ on: false, made: [] as string[] }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const out: Record<string, unknown> = { ...real };
  for (const name of ["access", "lstat", "open", "opendir", "readFile", "readdir", "realpath", "stat"] as const) {
    const fn = real[name] as (...a: unknown[]) => unknown;
    out[name] = (...a: unknown[]) => {
      if (fsCalls.on) fsCalls.made.push(`${name} ${String(a[0])}`);
      return fn(...a);
    };
  }
  return { ...out, default: out };
});
/** The recorded calls on `dir` or under it. */
const callsUnder = (dir: string) =>
  fsCalls.made.filter((c) => {
    const at = c.slice(c.indexOf(" ") + 1);
    return at === dir || at.startsWith(`${dir}${sep}`);
  });

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
`;
/** A project with participants and consent records (fieldwork-governance.test.ts's, without retention). */
const FIELD_GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
captureMethods: [manual_upload]
`;
const PASS = "correct horse battery";
const LOCKED = "The project is locked. Unlock it, then try again.";
/** Ruling 5's sentence: a batch stopped because a folder it imports from has a read outstanding. */
const FOLDER_SENTENCE = "The import stopped because a folder it imports from did not answer; wait until that folder can be reached, then resume the batch to continue.";

let tmp: string;
let deps: Deps;
let svc: LibraryService | undefined;
let agent: MockAgent;
let previous: Dispatcher;
let grants: FolderGrants;
let clock: ReturnType<typeof manualClock>;
/** Every read the seam saw (step and path). */
let seen: Array<[SourceStep, string]>;
/** Holds let go before `afterEach` closes anything (R706). */
const letGoBeforeClose: Array<() => void> = [];
/** step + "\0" + path → the gate a read of that file at that step waits on. */
const holds = new Map<string, { reach: () => void; gate: Promise<void> }>();
/** Other services a test started, closed after the holds are let go. */
const others: LibraryService[] = [];

/** A clock whose armed timers run only on `fire()`. */
function manualClock(): SourceClock & { fire(): void; armed(): number } {
  const timers = new Map<number, () => void>();
  let n = 0;
  return {
    setTimeout(fn) {
      timers.set(++n, fn);
      return n;
    },
    clearTimeout(h) {
      timers.delete(h as number);
    },
    fire() {
      const fns = [...timers.values()];
      timers.clear();
      for (const f of fns) f();
    },
    armed: () => timers.size,
  };
}

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "ao-source-stops-")));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  agent = new MockAgent();
  agent.disableNetConnect();
  previous = getGlobalDispatcher();
  setGlobalDispatcher(agent);
  grants = new FolderGrants();
  clock = manualClock();
  seen = [];
  holds.clear();
  sourceTest.clock = clock;
  sourceTest.before = async (step, path) => {
    seen.push([step, path]);
    const h = holds.get(`${step}\0${path}`);
    if (!h) return;
    h.reach();
    await h.gate;
  };
  svc = await createService({ token: TOKEN, deps, worker: null, logLevel: "silent", folderGrants: grants, watchStabilityMs: 50 });
});
afterEach(async () => {
  for (const r of letGoBeforeClose.splice(0)) r();
  await sourceReadsOutstandingUnder(tmp);
  await svc?.close();
  svc = undefined;
  for (const o of others.splice(0)) await o.close();
  sourceTest.before = undefined;
  sourceTest.clock = undefined;
  setGlobalDispatcher(previous);
  await agent.close();
  await rm(tmp, { recursive: true, force: true });
});

type Inject = { method?: "GET" | "POST" | "PATCH"; url: string; body?: unknown };
async function call(r: Inject, on: LibraryService = svc!) {
  const res = await on.app.inject({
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

async function newLibrary(): Promise<string> {
  const path = join(tmp, "Lib");
  const r = await call({ method: "POST", url: "/libraries", body: { path, name: "Lib" } });
  expect(r.status, r.body).toBe(200);
  return path;
}

async function newProject(opts: { name: string; encrypted?: boolean; gov?: string }): Promise<{ pid: string; folder: string }> {
  const r = await call({
    method: "POST",
    url: "/projects",
    body: { name: opts.name, governanceYaml: opts.gov ?? GOV, encryption: opts.encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } },
  });
  expect(r.status, r.body).toBe(200);
  return { pid: r.json.project.id as string, folder: r.json.project.folder as string };
}

async function pdf(name: string, title: string, folder = "Desktop"): Promise<string> {
  const p = join(tmp, folder, name);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, await buildPdf({ title, author: "Ana Souza", lines: [`${title}.`] }));
  return p;
}

/** Holds the read of `path` at `step`: `reached` once it waits there; `release` lets it go (also at the test's end). */
function holdAt(step: SourceStep, path: string): { reached: Promise<void>; release: () => void; released: () => boolean } {
  let release!: () => void;
  let wasReleased = false;
  const gate = new Promise<void>((r) => (release = () => ((wasReleased = true), r())));
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  holds.set(`${step}\0${path}`, { reach, gate });
  onTestFinished(() => release());
  letGoBeforeClose.push(() => release());
  return { reached, release: () => release(), released: () => wasReleased };
}

/** Rejects (a failure bound only) if `p` does not settle within `ms`. */
async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(`${what} did not happen within ${ms} ms`)), ms)))]);
  } finally {
    clearTimeout(t);
  }
}

/** Polls `ok` (a failure bound only). */
async function until(ok: () => boolean | Promise<boolean>, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > deadline) throw new Error(`${what} did not happen within ${ms} ms`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const turns = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const settledFlag = (p: Promise<unknown>) => {
  const s = { settled: false };
  p.then(
    () => (s.settled = true),
    () => (s.settled = true),
  );
  return s;
};

/** Every file under `root` with its bytes' digest: equal snapshots mean nothing was written in between. */
async function snapshot(root: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(root, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(`${rel}/`, ...(await snapshot(root, rel)));
    else out.push(`${rel} ${createHash("sha256").update(await readFile(join(root, rel))).digest("hex")}`);
  }
  return out.sort();
}
const stored = (lines: string[]) => lines.filter((l) => l.includes("source.json") || l.includes("/original/") || /\.tmp-/.test(l));

/** A NEW service opens the library: there was no marker to roll back, and it reports no warning. */
async function cleanForANewService(path: string): Promise<LibraryService> {
  expect(existsSync(join(path, ".lock"))).toBe(false);
  expect(await pendingMarkers(path)).toBe(0);
  const next = await createService({ token: TOKEN, deps: { ...deviceDeps(join(tmp, "config-next")), settleMs: 0 }, worker: null, logLevel: "silent" });
  others.push(next);
  const r = await call({ method: "POST", url: "/libraries/open", body: { path } }, next);
  expect(r.status, r.body).toBe(200);
  expect(next.state.session!.repo.integrityWarnings).toEqual([]);
  return next;
}

/** A folder of three PDFs (alpha, beta, gamma in name order); returns the folder and the files. */
async function pdfFolder(name = "Papers"): Promise<{ dir: string; files: string[] }> {
  const dir = join(tmp, name);
  const titles = ["Harbour ledgers of the northern coast", "Salt works and their keepers", "Nets, boats and the tide-line"];
  const files: string[] = [];
  for (const [i, t] of titles.entries()) files.push(await pdf(`${String(i).padStart(3, "0")}-${["alpha", "beta", "gamma"][i]}.pdf`, t, name));
  return { dir, files };
}

/** The keys of the journal lines of a project's (only) batch. */
async function journalKeys(on: LibraryService, pid: string): Promise<string[]> {
  const repo = on.state.session!.repo;
  const [d] = await batchDirs(repo, pid);
  return d ? (await readJournal(repo, pid, `imports/${d.name}`)).map((l) => l.key) : [];
}

/** A batch as the service lists it. */
async function batchOf(on: LibraryService, pid: string, batchId: string): Promise<{ state: string; counts: Record<string, number> } | undefined> {
  const r = await call({ url: `/projects/${pid}/imports` }, on);
  expect(r.status, r.body).toBe(200);
  return (r.json.batches as Array<{ batchId: string; state: string; counts: Record<string, number> }>).find((b) => b.batchId === batchId);
}

/** Starts a folder batch through the route and returns its id and its running handle. */
async function startImport(pid: string, dir: string, on: LibraryService = svc!) {
  const r = await call({ method: "POST", url: `/projects/${pid}/import`, body: { adapter: { kind: "folder", path: dir } } }, on);
  expect(r.status, r.body).toBe(200);
  const batchId = r.json.batchId as string;
  return { batchId, handle: on.state.session!.batches.get(batchId)!.handle };
}

describe("a lock while a dropped file's copy is held (FR-780, R715 3)", () => {
  it("POST /projects/:id/lock while a dropped file's copy is held: the key is wiped once the clock fires, before release; the attach answers failed 'The project is locked. Unlock it, then try again.'", async () => {
    const path = await newLibrary();
    const { pid, folder } = await newProject({ name: "Sealed", encrypted: true });
    const file = await pdf("ledger.pdf", "Harbour ledger of 1932");
    const hold = holdAt("copy", file);
    const repo = svc!.state.session!.repo;
    const attaching = call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [file] } });
    const s = settledFlag(attaching);
    await within(hold.reached, 30_000, "the copy to reach the seam");
    expect(clock.armed()).toBe(0); // no limit before a stop
    const key = projectDataKey(repo, pid)!.key;
    const lock = await call({ method: "POST", url: `/projects/${pid}/lock` });
    expect(lock.status, lock.body).toBe(200);
    expect(lock.json).toEqual({ unlocked: false });
    // The lock asked the running change to end: its copy is given up once its source has given nothing for the limit.
    expect(clock.armed()).toBe(1);
    await turns();
    expect(s.settled).toBe(false);
    expect(key.some((x) => x !== 0)).toBe(true); // the change in its turn still holds the key
    clock.fire();
    const att = await within(attaching, 20_000, "the attach to answer");
    expect(att.status, att.body).toBe(200);
    expect(att.json.items).toEqual([{ path: file, outcome: "failed", reason: LOCKED }]);
    await within(until(() => key.every((x) => x === 0), 10_000, "the key's wipe"), 15_000, "the key's wipe");
    expect(hold.released()).toBe(false);
    expect(repo.listSourceIds(pid)).toEqual([]);
    expect(await pendingMarkers(path)).toBe(0);
    expect(stored(await snapshot(join(path, folder)))).toEqual([]);
  }, 60_000);

  it("R717 (ruling 11): a lock asked of a project that is NOT encrypted while its drop's copy is held arms nothing: the copy goes on until released, then the file comes in", async () => {
    await newLibrary();
    const { pid } = await newProject({ name: "Open" });
    const file = await pdf("ledger.pdf", "Harbour ledger of 1932");
    const hold = holdAt("copy", file);
    const attaching = call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [file] } });
    const s = settledFlag(attaching);
    await within(hold.reached, 30_000, "the copy to reach the seam");
    const lock = await call({ method: "POST", url: `/projects/${pid}/lock` });
    expect(lock.status, lock.body).toBe(200);
    await turns();
    expect(clock.armed()).toBe(0);
    clock.fire();
    await turns();
    expect(s.settled).toBe(false);
    hold.release();
    const att = await within(attaching, 30_000, "the attach to answer");
    expect(att.status, att.body).toBe(200);
    expect(att.json.items).toHaveLength(1);
    expect(["created", "needs-review"]).toContain(att.json.items[0].outcome);
    expect(att.json.items[0].reason).not.toBe(LOCKED);
    expect(svc!.state.session!.repo.listSourceIds(pid)).toHaveLength(1);
  }, 60_000);
});

describe("the service's close while source reads are held (FR-780, R715; R247 d)", () => {
  it("the service's close while a drop's hash and a watch's import are held returns before release; a new service opening the library finds no marker and no warning", async () => {
    const path = await newLibrary();
    const dropped = await newProject({ name: "Dropped" });
    const watched = await newProject({ name: "Watched" });
    // The drop: its hash held.
    const file = await pdf("ledger.pdf", "Harbour ledger of 1932");
    const dropHold = holdAt("hash", file);
    const attaching = call({ method: "POST", url: `/projects/${dropped.pid}/attach`, body: { paths: [file] } });
    await within(dropHold.reached, 30_000, "the drop's hash to reach the seam");
    // The watch: another project's watched folder, whose import of a new file is held at its hash.
    const inbox = join(tmp, "drive", "Inbox");
    await mkdir(inbox, { recursive: true });
    const grantId = randomBytes(16).toString("hex");
    grants.add(grantId, inbox);
    const added = await call({ method: "POST", url: `/projects/${watched.pid}/watched-folders`, body: { grantId } });
    expect(added.status, added.body).toBe(201);
    const watchedFile = join(inbox, "notes.pdf");
    const watchHold = holdAt("hash", watchedFile);
    await writeFile(watchedFile, await buildPdf({ title: "Notes from the tide-line", author: "Ana Souza", lines: ["Notes."] }));
    await within(watchHold.reached, 30_000, "the watch's import to reach its hash");
    const before = await snapshot(path);

    await within(svc!.close(), 20_000, "the service's close");
    svc = undefined;
    expect(dropHold.released()).toBe(false);
    expect(watchHold.released()).toBe(false);
    expect(clock.armed()).toBe(0); // reads before a change: let go at once, no stall limit
    const att = await attaching;
    expect(att.status, att.body).toBe(200);
    expect(att.json.items).toEqual([{ path: file, outcome: "cancelled", reason: attachClosedSentence("ledger.pdf") }]);
    expect(stored(await snapshot(path))).toEqual(stored(before));
    expect(stored(before)).toEqual([]);
    const next = await cleanForANewService(path);
    expect(next.state.session!.repo.listSourceIds(dropped.pid)).toEqual([]);
    expect(next.state.session!.repo.listSourceIds(watched.pid)).toEqual([]);
  }, 90_000);

  it("R728 Minor 3: the service's close while a drop's COPY is held: the closing arms the stall limit at once; the close returns once the clock fires, before release; no source, no marker", async () => {
    const path = await newLibrary();
    const { pid, folder } = await newProject({ name: "Dropped" });
    const file = await pdf("ledger.pdf", "Harbour ledger of 1932");
    const hold = holdAt("copy", file);
    const attaching = call({ method: "POST", url: `/projects/${pid}/attach`, body: { paths: [file] } });
    await within(hold.reached, 30_000, "the copy to reach the seam");
    expect(clock.armed()).toBe(0);
    const closing = svc!.close();
    const s = settledFlag(closing);
    // The session's closing (beginClosing) reaches the copy at once, not the library's own close a minute later.
    await until(() => clock.armed() === 1, 5_000, "the closing to arm the copy's stall limit");
    await turns();
    expect(s.settled).toBe(false); // a copy under way is waited for until its source has given nothing for the limit
    clock.fire();
    await within(closing, 20_000, "the service's close");
    svc = undefined;
    expect(hold.released()).toBe(false);
    const att = await attaching;
    expect(att.status, att.body).toBe(200);
    expect(att.json.items).toEqual([{ path: file, outcome: "cancelled", reason: attachClosedSentence("ledger.pdf") }]);
    expect(stored(await snapshot(join(path, folder)))).toEqual([]);
    const next = await cleanForANewService(path);
    expect(next.state.session!.repo.listSourceIds(pid)).toEqual([]);
  }, 60_000);

  it("the service's close with a Bulk Import held in a hash: the batch is cancelled after the injected suspendTimeoutMs and the close returns before release", async () => {
    // A service whose suspend of a running batch waits a short limit (injected) instead of SUSPEND_TIMEOUT_MS.
    await svc!.close();
    const SUSPEND_MS = 1_000;
    svc = await createService({ token: TOKEN, deps, worker: null, logLevel: "silent", folderGrants: grants, watchStabilityMs: 50, suspendTimeoutMs: SUSPEND_MS });
    const path = await newLibrary();
    const { pid, folder } = await newProject({ name: "Imported" });
    const { dir, files } = await pdfFolder();
    const hold = holdAt("hash", files[0]!);
    const { batchId, handle } = await startImport(pid, dir);
    await within(hold.reached, 30_000, "the batch's hash to reach the seam");
    let ended: { state: string } | undefined;
    void handle.done.then((r) => (ended = r));

    const t0 = Date.now();
    await within(svc!.close(), 20_000, "the service's close");
    const ms = Date.now() - t0;
    svc = undefined;
    // The suspend was waited for, up to its limit: a read before the change is not let go by a suspend.
    expect(ms).toBeGreaterThanOrEqual(SUSPEND_MS - 20);
    // Then the cancel let go of the read under way at once: the run had ended, cancelled, when the close returned, and
    // the held read has still not answered.
    expect(ended?.state).toBe("cancelled");
    expect(hold.released()).toBe(false);
    expect(clock.armed()).toBe(0);
    expect(stored(await snapshot(join(path, folder)))).toEqual([]);

    const next = await cleanForANewService(path);
    const b = await batchOf(next, pid, batchId);
    expect(b?.state).toBe("cancelled");
    expect(b?.counts).toMatchObject({ created: 0, needsReview: 0, failed: 0 });
    expect(await journalKeys(next, pid)).not.toContain("000-alpha.pdf");
    expect(next.state.session!.repo.listSourceIds(pid)).toEqual([]);

    // Once the read has answered, a resume imports each file once.
    hold.release();
    await within(sourceReadsOutstandingUnder(dir) ?? Promise.resolve(), 20_000, "the held read to settle");
    const resumed = await call({ method: "POST", url: `/imports/${batchId}/resume` }, next);
    expect(resumed.status, resumed.body).toBe(200);
    const r = await within(next.state.session!.batches.get(batchId)!.handle.done, 60_000, "the resumed batch");
    expect(r.state).toBe("finished");
    expect(r.counts.failed).toBe(0);
    expect(r.counts.created + r.counts.needsReview).toBe(3);
    expect(next.state.session!.repo.listSourceIds(pid)).toHaveLength(3);
    const keys = await journalKeys(next, pid);
    expect(keys.filter((k) => k === "000-alpha.pdf")).toHaveLength(1);
    expect([...new Set(keys)].sort()).toEqual(["000-alpha.pdf", "001-beta.pdf", "002-gamma.pdf"]);
    expect(keys).toHaveLength(new Set(keys).size); // nothing imported twice
  }, 90_000);

  it("ruling 13: the service's close while a consent document's hash is held returns before the read is released; nothing stored; the request answers with the closed-library answer", async () => {
    const path = await newLibrary();
    const { pid } = await newProject({ name: "Field", gov: FIELD_GOV });
    const participant = (await call({ method: "POST", url: `/projects/${pid}/participants`, body: {} })).json;
    const consent = (await call({ method: "POST", url: `/projects/${pid}/consents`, body: { participantId: participant.id, scope: "audio", date: "2026-03-14" } })).json;
    expect(consent.id).toBeTruthy();
    const form = await pdf("consent-form.pdf", "Signed consent form");
    const hold = holdAt("hash", form);
    const taking = call({ method: "POST", url: `/projects/${pid}/consents/${consent.id}/document`, body: { path: form } });
    await within(hold.reached, 30_000, "the consent form's hash to reach the seam");
    const before = await snapshot(path);

    await within(svc!.close(), 20_000, "the service's close");
    svc = undefined;
    expect(hold.released()).toBe(false);
    const r = await taking;
    expect(r.status, r.body).toBe(409);
    expect(r.json.error).toMatchObject({ code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT });
    expect(stored(await snapshot(path))).toEqual(stored(before));
    expect(stored(before)).toEqual([]);
    const next = await cleanForANewService(path);
    const repo = next.state.session!.repo;
    expect(repo.listSourceIds(pid)).toEqual([]);
    expect((await repo.getFieldwork(pid)).consents.find((c) => c.id === consent.id)?.documentAssetId).toBeUndefined();
  }, 60_000);

  it("FR-1136: the service's close while the details of a picture added as a protocol document are read returns before the read is released; nothing of it or of the next one is stored", async () => {
    const path = await newLibrary();
    const { pid, folder } = await newProject({ name: "Field" });
    const pictures = [join(tmp, "Desktop", "approval-1.jpg"), join(tmp, "Desktop", "approval-2.jpg")];
    await mkdir(join(tmp, "Desktop"), { recursive: true });
    for (const p of pictures) await writeFile(p, asJpeg(placePhoto()));
    const hold = holdAt("metadata", pictures[0]!);
    const adding = call({ method: "POST", url: `/projects/${pid}/protocol/documents`, body: { paths: pictures } });
    await within(hold.reached, 30_000, "the picture's details to reach the seam");

    await within(svc!.close(), 20_000, "the service's close");
    svc = undefined;
    expect(hold.released()).toBe(false);
    const r = await within(adding, 20_000, "the request to answer");
    expect(r.body).toContain(LIBRARY_CLOSED_TEXT);
    expect(seen.filter(([, p]) => p === pictures[1])).toEqual([]);
    expect(existsSync(join(path, folder, "protocol"))).toBe(false);
    const next = await cleanForANewService(path);
    expect((await call({ method: "GET", url: `/projects/${pid}/protocol/documents` }, next)).json.documents).toEqual([]);
  }, 60_000);
});

describe("a consent form from a folder with an outstanding read (FR-780, R715)", () => {
  it("POST consent document from a folder with an outstanding read: 503 'The folder did not answer. Try again when it is reachable.'", async () => {
    await newLibrary();
    // An encrypted project's drop from ~/Share, held at its hash and given up by the project's lock: that read stays
    // outstanding until it is released.
    const sealed = await newProject({ name: "Sealed", encrypted: true });
    const held = await pdf("held.pdf", "A paper that stops answering", "Share");
    const hold = holdAt("hash", held);
    const attaching = call({ method: "POST", url: `/projects/${sealed.pid}/attach`, body: { paths: [held] } });
    await within(hold.reached, 30_000, "the drop's hash to reach the seam");
    expect((await call({ method: "POST", url: `/projects/${sealed.pid}/lock` })).status).toBe(200);
    expect((await within(attaching, 20_000, "the drop to answer")).json.items).toEqual([{ path: held, outcome: "failed", reason: LOCKED }]);
    expect(hold.released()).toBe(false);
    // A consent form from the same folder, into another project: refused at once, nothing read.
    const { pid } = await newProject({ name: "Field", gov: FIELD_GOV });
    const participant = (await call({ method: "POST", url: `/projects/${pid}/participants`, body: {} })).json;
    const consent = (await call({ method: "POST", url: `/projects/${pid}/consents`, body: { participantId: participant.id, scope: "audio", date: "2026-03-14" } })).json;
    const form = await pdf("consent-form.pdf", "Signed consent form", "Share");
    const r = await within(call({ method: "POST", url: `/projects/${pid}/consents/${consent.id}/document`, body: { path: form } }), 20_000, "the consent form's answer");
    expect(r.status, r.body).toBe(503);
    expect(r.json.error).toEqual({ code: "UNAVAILABLE", message: "The folder did not answer. Try again when it is reachable." });
    expect(FOLDER_NOT_ANSWERING_TEXT).toBe("The folder did not answer. Try again when it is reachable.");
    expect(seen.filter(([, p]) => p === form)).toEqual([]);
    const repo = svc!.state.session!.repo;
    expect(repo.listSourceIds(pid)).toEqual([]);
    expect((await repo.getFieldwork(pid)).consents.find((c) => c.id === consent.id)?.documentAssetId).toBeUndefined();
    // Once the read has answered, the folder is read again.
    hold.release();
    await within(sourceReadsOutstandingUnder(join(tmp, "Share")) ?? Promise.resolve(), 20_000, "the held read to settle");
    const again = await call({ method: "POST", url: `/projects/${pid}/consents/${consent.id}/document`, body: { path: form } });
    expect(again.status, again.body).toBe(200);
  }, 60_000);
});

/**
 * T3 refuses a Bulk Import of a folder with a read outstanding (R724 I2, R727); T5 answers SourceFolderNotAnsweringError
 * with 503. Together, through the routes: nothing is read under the folder (counted on the real file-system calls).
 */
describe("the bulk import's routes with a folder whose read is outstanding (FR-780, R724, R727)", () => {
  it("a new import of the folder, its dry run and a resume of its batch: 503 with the folder sentence for the first two, the batch stopped with ruling 5's sentence for the resume; nothing read under the folder, no batch made, no journal written", async () => {
    await newLibrary();
    const p = await newProject({ name: "First" });
    const q = await newProject({ name: "Second" });
    const { dir, files } = await pdfFolder();
    // A batch of the folder, cancelled while alpha's hash is held: that read stays outstanding until it is released.
    const hold = holdAt("hash", files[0]!);
    const { batchId, handle } = await startImport(p.pid, dir);
    await within(hold.reached, 30_000, "the batch's hash to reach the seam");
    expect((await call({ method: "POST", url: `/imports/${batchId}/cancel` })).status).toBe(200);
    expect((await within(handle.done, 20_000, "the cancel")).state).toBe("cancelled");
    expect(sourceReadsOutstandingUnder(dir)).toBeDefined();
    const journalBefore = await journalKeys(svc!, p.pid);
    const seenBefore = seen.length;
    const answer = { code: "UNAVAILABLE", message: "The folder did not answer. Try again when it is reachable." };

    const recorded = async <T>(f: () => Promise<T>): Promise<T> => {
      fsCalls.made = [];
      fsCalls.on = true;
      try {
        return await f();
      } finally {
        fsCalls.on = false;
      }
    };
    // (a) a new import of the folder, into another project
    const started = await recorded(() => call({ method: "POST", url: `/projects/${q.pid}/import`, body: { adapter: { kind: "folder", path: dir } } }));
    expect(started.status, started.body).toBe(503);
    expect(started.json.error).toEqual(answer);
    expect(callsUnder(dir)).toEqual([]);
    expect((await call({ url: `/projects/${q.pid}/imports` })).json.batches).toEqual([]);
    expect(await batchDirs(svc!.state.session!.repo, q.pid)).toEqual([]);
    // (b) its preview (the dry run)
    const preview = await recorded(() => call({ method: "POST", url: `/projects/${q.pid}/import/dry-run`, body: { adapter: { kind: "folder", path: dir } } }));
    expect(preview.status, preview.body).toBe(503);
    expect(preview.json.error).toEqual(answer);
    expect(callsUnder(dir)).toEqual([]);
    // (c) a resume of the batch: the route starts it (200), and the run stops at once, resumable, with ruling 5's sentence
    const stopped = await recorded(async () => {
      const r = await call({ method: "POST", url: `/imports/${batchId}/resume` });
      expect(r.status, r.body).toBe(200);
      expect(r.json).toEqual({ batchId, action: "resume" });
      return within(svc!.state.session!.batches.get(batchId)!.handle.done, 20_000, "the resumed batch to stop");
    });
    expect(callsUnder(dir)).toEqual([]);
    expect(stopped.state).toBe("failed");
    expect(stopped.counts.failed).toBe(0);
    expect((await batchOf(svc!, p.pid, batchId))?.state).toBe("failed");
    const report = await call({ url: `/imports/${batchId}/report` });
    expect(report.status, report.body).toBe(200);
    expect(report.json.notes).toContain(FOLDER_SENTENCE);

    expect(seen.slice(seenBefore).filter(([, at]) => at.startsWith(`${dir}${sep}`))).toEqual([]); // nor a read at the seam
    expect(await journalKeys(svc!, p.pid)).toEqual(journalBefore);
    expect(hold.released()).toBe(false);
    expect(svc!.state.session!.repo.listSourceIds(p.pid)).toEqual([]);
    expect(svc!.state.session!.repo.listSourceIds(q.pid)).toEqual([]);

    // Once the read has answered, the same preview reads the folder: the instrument sees those calls.
    hold.release();
    await within(sourceReadsOutstandingUnder(dir) ?? Promise.resolve(), 20_000, "the held read to settle");
    const later = await recorded(() => call({ method: "POST", url: `/projects/${q.pid}/import/dry-run`, body: { adapter: { kind: "folder", path: dir } } }));
    expect(later.status, later.body).toBe(200);
    expect(callsUnder(dir).length).toBeGreaterThan(0);
  }, 90_000);
});

/**
 * Ruling 6 (R715) and R728: how the service ends while a read is stuck in a file thread. Each child reads a FIFO whose
 * other end the test holds open and never writes to, so its read waits in a file thread; POSIX only. The limits are
 * the test's own (a hang fails fast); every child, and every process a child reported, is killed and the FIFO's end
 * closed in a `finally`.
 */
describe.skipIf(process.platform === "win32")("ending the process with a read stuck in a file thread (ruling 6, R728)", () => {
  const SERVICE_DIR = fileURLToPath(new URL("../", import.meta.url));
  const LIMIT_MS = 5_000;
  const url = (rel: string) => JSON.stringify(pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href);
  const STOP = url("../../../packages/library/src/fs/source-stop.ts");
  const END = url("./end-process.ts");
  const EXTRACT = url("../../../packages/library/src/extract/index.ts");
  const STATE = url("./state.ts");

  type Ended = { ended: boolean; exit?: { code: number | null; signal: NodeJS.Signals | null }; out: string };

  /**
   * Runs `node <argv>` (the FIFO's path in STUCK_FIFO) until it prints `marker`, calls `then`, and measures whether it
   * ends within LIMIT_MS (its output fully collected); `afterEnd` checks the result while the FIFO is still held.
   * `extraPids` are killed at the end too.
   */
  async function withStuckChild(argv: string[], opts: { env?: NodeJS.ProcessEnv; input?: string; marker?: string; then?: (c: ReturnType<typeof spawn>) => void; afterEnd?: (r: Ended) => Promise<void>; extraPids?: number[] } = {}): Promise<Ended> {
    const fifo = join(tmp, "stuck.fifo");
    execFileSync("mkfifo", [fifo]);
    // The test's end is opened first, read-write (it never blocks): the child's open then completes at once, and as
    // nothing is ever written its read waits in a file thread until this end is closed.
    const writer = await open(fifo, "r+");
    let child: ReturnType<typeof spawn> | undefined;
    let limit: NodeJS.Timeout | undefined;
    try {
      // `opts.env`, when given, is the child's whole environment (serviceEnv: without the runner's AO_ variables).
      const c = spawn(process.execPath, argv, { cwd: SERVICE_DIR, stdio: ["pipe", "pipe", "pipe"], env: { ...(opts.env ?? process.env), NODE_ENV: "test", STUCK_FIFO: fifo } });
      child = c;
      c.stdin!.on("error", () => {});
      if (opts.input !== undefined) c.stdin!.write(opts.input);
      let out = "";
      let err = "";
      let gone = false;
      c.stdout!.on("data", (d: Buffer) => (out += d.toString()));
      c.stderr!.on("data", (d: Buffer) => (err += d.toString()));
      // "close": the process has ended AND its output is all read.
      const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => c.once("close", (code, signal) => ((gone = true), r({ code, signal }))));
      const marker = opts.marker ?? "ending";
      await until(() => out.includes(marker) || gone, 60_000, `the child to print ${marker}`);
      if (!out.includes(marker)) throw new Error(`the child ended before ${marker}: ${err}`);
      opts.then?.(c);
      const t = await Promise.race([closed, new Promise<"limit">((r) => (limit = setTimeout(() => r("limit"), LIMIT_MS)))]);
      const r: Ended = t === "limit" ? { ended: false, out } : { ended: true, exit: t, out };
      // Checked while the FIFO's end is still held (closing it would end a stuck reader by itself).
      await opts.afterEnd?.(r);
      return r;
    } finally {
      clearTimeout(limit);
      if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      for (const pid of opts.extraPids ?? []) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
      await writer.close();
    }
  }
  const evalArgs = (code: string) => ["--import", "tsx", "--input-type=module", "-e", code];
  const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));
  const SERVICE_TOKEN = "stdin-token-0123456789abcdefghijklmnopqrstuvwxyz";
  /** The runner's environment without any AO_ variable (main.test.ts's `baseEnv`), plus the service's own. */
  function serviceEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) if (!k.toUpperCase().startsWith("AO_")) env[k] = v;
    return { ...env, NODE_ENV: "test", AO_SECRETS: "memory", AO_SERVICE_PORT: "0", AO_CONFIG_DIR: join(tmp, "config-main"), AO_NO_WORKER: "1", ...extra };
  }
  /** Runs `fn` with `name` set in this runner's environment, as a developer's shell might have it; restored after. */
  async function withRunnerEnv<T>(name: string, value: string, fn: () => Promise<T>): Promise<T> {
    const before = process.env[name];
    process.env[name] = value;
    try {
      return await fn();
    } finally {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    }
  }

  /** A process that is running (a zombie, ended but not yet reaped by its new parent, counts as ended). */
  function running(pid: number): boolean {
    try {
      const stat = execFileSync("ps", ["-o", "stat=", "-p", String(pid)]).toString().trim();
      return stat !== "" && !stat.startsWith("Z");
    } catch {
      return false; // ps exits 1 when there is no such process
    }
  }

  // Recorded where it was measured (Linux, Node 22): `process.exit` alone does not end such a process. Another platform
  // may differ; the requirement is the test after it, which holds everywhere.
  it.runIf(process.platform === "linux")("probe (Linux, recorded): process.exit(1) with a read of a FIFO that never answers does not end the process; libuv joins its threads at exit", async () => {
    const r = await withStuckChild([
      "--input-type=module",
      "-e",
      `import { open } from "node:fs/promises";
      const fh = await open(process.env.STUCK_FIFO, "r");
      void fh.read(Buffer.alloc(16), 0, 16, null);
      setTimeout(() => { process.stdout.write("ending\\n"); process.exit(1); }, 100);`,
    ]);
    expect(r.ended).toBe(false);
  }, 90_000);

  it("the service's end (endService) with an abandoned read stuck in a file thread ends the process, by SIGKILL, after its last line is out", async () => {
    const r = await withStuckChild(
      evalArgs(`import { open } from "node:fs/promises";
      const { noteAbandonedRead } = await import(${STOP});
      const { endService } = await import(${END});
      const fh = await open(process.env.STUCK_FIFO, "r");
      noteAbandonedRead(process.env.STUCK_FIFO, fh.read(Buffer.alloc(16), 0, 16, null));
      setTimeout(() => { process.stdout.write("ending\\n"); process.stdout.write("the last line\\n"); endService(0); }, 100);`),
    );
    expect(r.ended).toBe(true);
    expect(r.exit).toEqual({ code: null, signal: "SIGKILL" });
    expect(r.out).toContain("the last line\n");
  }, 90_000);

  it("R728 I1: with an abandoned exiftool read outstanding, after endService no exiftool process of the service is left", async () => {
    const pids: number[] = [];
    try {
      await withStuckChild(
        evalArgs(`import { execFileSync } from "node:child_process";
        const { noteAbandonedRead } = await import(${STOP});
        const { extractMetadata } = await import(${EXTRACT});
        const { endService } = await import(${END});
        const fifo = process.env.STUCK_FIFO;
        noteAbandonedRead(fifo, extractMetadata(fifo, "image/jpeg"));
        let pids = "";
        for (let i = 0; i < 400 && !pids; i++) {
          await new Promise((r) => setTimeout(r, 50));
          try { pids = execFileSync("pgrep", ["-P", String(process.pid)]).toString().trim(); } catch {}
        }
        process.stdout.write("pids:" + pids.split(/\\s+/).join(",") + "\\n");
        setTimeout(() => { process.stdout.write("ending\\n"); endService(0); }, 500);`),
        {
          extraPids: pids,
          afterEnd: async (r) => {
            const m = /pids:([\d,]*)\n/.exec(r.out);
            for (const p of (m?.[1] ?? "").split(",").filter(Boolean)) pids.push(Number(p));
            expect(pids.length, r.out).toBeGreaterThan(0); // exiftool was started for the read
            expect(r.ended).toBe(true);
            expect(r.exit?.signal).toBe("SIGKILL");
            // While the FIFO is still held open (so a stuck exiftool would still be stuck): none is left.
            await until(() => pids.every((p) => !running(p)), 5_000, "every exiftool child of the service to be gone").catch(() => undefined);
            expect(pids.filter(running)).toEqual([]);
          },
        },
      );
    } finally {
      for (const p of pids) {
        try {
          process.kill(p, "SIGKILL");
        } catch {
          // gone
        }
      }
    }
  }, 120_000);

  it("R728 I2: the service's log, written asynchronously by pino, is all out before the SIGKILL: 5,000 lines and then the last line", async () => {
    const r = await withStuckChild(
      evalArgs(`import { open } from "node:fs/promises";
      const { default: Fastify } = await import("fastify");
      const { noteAbandonedRead } = await import(${STOP});
      const { endService } = await import(${END});
      const app = Fastify({ logger: true });
      const fh = await open(process.env.STUCK_FIFO, "r");
      noteAbandonedRead(process.env.STUCK_FIFO, fh.read(Buffer.alloc(16), 0, 16, null));
      setTimeout(() => {
        process.stdout.write("ending\\n");
        for (let i = 0; i < 5000; i++) app.log.info("log line " + i);
        app.log.info("THE LAST LOG LINE");
        endService(0, { log: app.log });
      }, 100);`),
    );
    expect(r.ended).toBe(true);
    expect(r.exit?.signal).toBe("SIGKILL");
    const msgs = r.out
      .split("\n")
      .filter((l) => l.startsWith("{"))
      .map((l) => (JSON.parse(l) as { msg: string }).msg);
    expect(msgs.filter((m) => /^log line \d+$/.test(m))).toHaveLength(5000);
    expect(msgs.at(-1)).toBe("THE LAST LOG LINE");
  }, 120_000);

  it("the service's end with no abandoned read outstanding exits as before, with its code", async () => {
    const child = spawn(process.execPath, evalArgs(`const { endService } = await import(${END}); process.stdout.write("bye\\n"); endService(3);`), {
      cwd: SERVICE_DIR,
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      let out = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      const exit = await within(new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.once("close", (c, s) => r({ code: c, signal: s }))), 60_000, "the child to end");
      expect(exit).toEqual({ code: 3, signal: null });
      expect(out).toBe("bye\n");
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }, 90_000);

  it("R728 Minor 2: the real service (main.ts), asked to stop while an abandoned read is stuck in a file thread, ends after its clean close", async () => {
    // A module loaded before main.ts registers a read of the FIFO as abandoned, as a drop let go at a lock would.
    const preload = join(tmp, "stuck-read.mjs");
    await writeFile(
      preload,
      `import { open } from "node:fs/promises";
const { noteAbandonedRead } = await import(${STOP});
const fh = await open(process.env.STUCK_FIFO, "r");
noteAbandonedRead(process.env.STUCK_FIFO, fh.read(Buffer.alloc(16), 0, 16, null));
`,
    );
    // R728 second look, Minor 3: an AO_ variable in the runner's environment does not reach main.ts (a token there
    // would make the service refuse to start).
    const r = await withRunnerEnv("AO_SERVICE_TOKEN", "runner-token-0123456789abcdefghijklmnopqrstuvwxyz", () =>
      withStuckChild(["--import", "tsx", "--import", pathToFileURL(preload).href, MAIN], {
        env: serviceEnv(),
        input: `${SERVICE_TOKEN}\n`,
        marker: "AO_SERVICE_READY",
        then: (c) => c.kill("SIGTERM"),
      }),
    );
    expect(r.ended).toBe(true);
    expect(r.exit?.signal).toBe("SIGKILL");
  }, 120_000);

  it("R728 second look, Minor 2: the real service (main.ts) whose close never finishes ends at the forced exit (the injected AO_TEST_FORCE_EXIT_MS), its exit listeners run: its exiftool child gone, the log's last line out", async () => {
    // Loaded before main.ts: the service's close never finishes (its shutdown never settles), an exiftool child of the
    // library reads the FIFO, and a read of the FIFO is stuck in a file thread WITHOUT being counted as abandoned (so
    // only the forced exit's rule, always the listeners and then the kill, ends the process: `process.exit` would hang).
    const preload = join(tmp, "close-never-ends.mjs");
    await writeFile(
      preload,
      `import { execFileSync } from "node:child_process";
import { open } from "node:fs/promises";
const { ServiceState } = await import(${STATE});
ServiceState.prototype.shutdown = () => new Promise(() => {});
const { extractMetadata } = await import(${EXTRACT});
const fifo = process.env.STUCK_FIFO;
void extractMetadata(fifo, "image/jpeg").catch(() => {});
const fh = await open(fifo, "r");
void fh.read(Buffer.alloc(16), 0, 16, null);
let pids = "";
for (let i = 0; i < 400 && !pids; i++) {
  await new Promise((r) => setTimeout(r, 50));
  try { pids = execFileSync("pgrep", ["-P", String(process.pid)]).toString().trim(); } catch {}
}
process.stdout.write("pids:" + pids.split(/\\s+/).join(",") + "\\n");
`,
    );
    const pids: number[] = [];
    try {
      await withStuckChild(["--import", "tsx", "--import", pathToFileURL(preload).href, MAIN], {
        env: serviceEnv({ AO_TEST_FORCE_EXIT_MS: "1000" }),
        input: `${SERVICE_TOKEN}\n`,
        marker: "AO_SERVICE_READY",
        then: (c) => c.kill("SIGTERM"),
        extraPids: pids,
        afterEnd: async (r) => {
          const m = /pids:([\d,]*)\n/.exec(r.out);
          for (const p of (m?.[1] ?? "").split(",").filter(Boolean)) pids.push(Number(p));
          expect(pids.length, r.out).toBeGreaterThan(0); // exiftool was started for the read
          expect(r.ended, r.out).toBe(true); // within the test's limit (5 s after the stop), not the shell's 95 s
          expect(r.exit?.signal).toBe("SIGKILL");
          // While the FIFO is still held open (so a stuck exiftool would still be stuck): none is left.
          await until(() => pids.every((p) => !running(p)), 5_000, "every exiftool child of the service to be gone").catch(() => undefined);
          expect(pids.filter(running)).toEqual([]);
          // The log's last line, the stop's, arrived (pino's exit listener flushed it).
          const msgs = r.out
            .split("\n")
            .filter((l) => l.startsWith("{"))
            .map((l) => (JSON.parse(l) as { msg: string }).msg);
          expect(msgs.at(-1)).toBe("shutting down");
        },
      });
    } finally {
      for (const p of pids) {
        try {
          process.kill(p, "SIGKILL");
        } catch {
          // gone
        }
      }
    }
  }, 120_000);

  it.each([
    ["after a clean close", "endService(0)"],
    ["at the forced exit", "endService(1, { forced: true })"],
  ])("R728 second look, Minor 1: %s, an exit listener that throws does not keep a later one from running, and the process still ends", async (_when, end) => {
    const r = await withStuckChild(
      evalArgs(`import { open } from "node:fs/promises";
      import { writeSync } from "node:fs";
      const { noteAbandonedRead } = await import(${STOP});
      const { endService } = await import(${END});
      const fh = await open(process.env.STUCK_FIFO, "r");
      noteAbandonedRead(process.env.STUCK_FIFO, fh.read(Buffer.alloc(16), 0, 16, null));
      process.on("exit", () => writeSync(1, "the later listener ran\\n"));
      process.prependListener("exit", () => { throw new Error("a log flush that fails"); });
      setTimeout(() => { process.stdout.write("ending\\n"); ${end}; }, 100);`),
    );
    expect(r.ended).toBe(true);
    expect(r.exit).toEqual({ code: null, signal: "SIGKILL" });
    expect(r.out).toContain("the later listener ran\n");
  }, 90_000);

  it("AO_TEST_FORCE_EXIT_MS shortens the forced exit only when NODE_ENV is exactly test, and only in its exact form", () => {
    expect(forceExitMsFromEnv({ NODE_ENV: "test", AO_TEST_FORCE_EXIT_MS: "1000" }, 90_000)).toBe(1000);
    expect(forceExitMsFromEnv({ NODE_ENV: "test" }, 90_000)).toBe(90_000);
    for (const NODE_ENV of [undefined, "production", "development", "Test"]) {
      expect(forceExitMsFromEnv({ ...(NODE_ENV === undefined ? {} : { NODE_ENV }), AO_TEST_FORCE_EXIT_MS: "1000" }, 90_000), String(NODE_ENV)).toBe(90_000);
    }
    for (const bad of ["", "0", "01", "12.5", "-1", "1e3", "soon", "1000000"]) {
      expect(() => forceExitMsFromEnv({ NODE_ENV: "test", AO_TEST_FORCE_EXIT_MS: bad }, 90_000), bad).toThrow(/AO_TEST_FORCE_EXIT_MS/);
    }
  });
});
