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
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { FOLDER_NOT_ANSWERING_TEXT, LIBRARY_CLOSED_TEXT, attachClosedSentence } from "@ao/shared";
import { KeyRing, deviceDeps, openLibrary, openRepo, type Deps } from "@ao/library";
import { Dispatcher, MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "../../../packages/library/node_modules/undici/index.js";
import { sourceReadsOutstandingUnder, sourceTest, type SourceClock, type SourceStep } from "../../../packages/library/src/fs/source-stop.js";
import { projectDataKey } from "../../../packages/library/src/repo/repo.js";
import { pendingMarkers } from "../../../packages/library/src/repo/txn.js";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { FolderGrants } from "./folder-grants.js";
import { createService, type LibraryService } from "./server.js";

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

  it.todo("the service's close with a Bulk Import held in a hash: the batch is cancelled after the injected suspendTimeoutMs and the close returns before release (owed: needs T3)");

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
 * Ruling 6: a child whose read of a FIFO never answers calls `process.exit(1)`. libuv joins its file threads as the
 * process exits, so `process.exit` waits for the stuck read; the service therefore ends itself by SIGKILL when an
 * abandoned read is outstanding. Both are measured here with a real stuck read; POSIX only. The limit is the test's own
 * (a hang fails fast); the child is always killed and the FIFO's writer closed.
 */
describe.skipIf(process.platform === "win32")("ending the process with a read stuck in a file thread (ruling 6)", () => {
  const SERVICE_SRC = fileURLToPath(new URL("./", import.meta.url));
  const LIMIT_MS = 5_000;

  async function withStuckChild(code: string, args: string[] = []): Promise<{ ended: boolean; exit?: { code: number | null; signal: NodeJS.Signals | null }; out: string }> {
    const fifo = join(tmp, "stuck.fifo");
    execFileSync("mkfifo", [fifo]);
    // The test's end is opened first, read-write (it never blocks): the child's open then completes at once, and as
    // nothing is ever written its read waits in a file thread until this end is closed.
    const writer = await open(fifo, "r+");
    let child: ReturnType<typeof spawn> | undefined;
    let limit: NodeJS.Timeout | undefined;
    try {
      const c = spawn(process.execPath, [...args, "--input-type=module", "-e", code, fifo], { cwd: join(SERVICE_SRC, ".."), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_ENV: "test" } });
      child = c;
      let out = "";
      let err = "";
      let exited = false;
      c.stdout!.on("data", (d: Buffer) => (out += d.toString()));
      c.stderr!.on("data", (d: Buffer) => (err += d.toString()));
      const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => c.once("exit", (code, signal) => ((exited = true), r({ code, signal }))));
      // The child says when its read is under way and it is about to end (or it ended early: a failure, with its error).
      await until(() => out.includes("ending") || exited, 60_000, "the child to start ending");
      if (!out.includes("ending")) throw new Error(`the child ended before its read was under way: ${err}`);
      const t = await Promise.race([exit, new Promise<"limit">((r) => (limit = setTimeout(() => r("limit"), LIMIT_MS)))]);
      return t === "limit" ? { ended: false, out } : { ended: true, exit: t, out };
    } finally {
      clearTimeout(limit);
      if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await writer.close();
    }
  }

  it("probe: process.exit(1) with a read of a FIFO that never answers does not end the process (Linux; libuv joins its threads at exit)", async () => {
    const r = await withStuckChild(`
      import { open } from "node:fs/promises";
      const fh = await open(process.argv[1], "r");
      void fh.read(Buffer.alloc(16), 0, 16, null);
      setTimeout(() => { process.stdout.write("ending\\n"); process.exit(1); }, 100);
    `);
    // Recorded on this machine: the child does not end. If a platform ends it, the SIGKILL below is merely not needed.
    expect(r.ended).toBe(false);
  }, 90_000);

  it("the service's end (endService) with an abandoned read outstanding ends the process, by SIGKILL, after its last line is out", async () => {
    const stop = pathToFileURL(fileURLToPath(new URL("../../../packages/library/src/fs/source-stop.ts", import.meta.url))).href;
    const end = pathToFileURL(fileURLToPath(new URL("./end-process.ts", import.meta.url))).href;
    const r = await withStuckChild(
      `
      import { open } from "node:fs/promises";
      const { noteAbandonedRead } = await import(${JSON.stringify(stop)});
      const { endService } = await import(${JSON.stringify(end)});
      const fh = await open(process.argv[1], "r");
      noteAbandonedRead(process.argv[1], fh.read(Buffer.alloc(16), 0, 16, null));
      setTimeout(() => { process.stdout.write("ending\\n"); process.stdout.write("the last line\\n"); endService(0); }, 100);
    `,
      ["--import", "tsx"],
    );
    expect(r.ended).toBe(true);
    expect(r.exit).toEqual({ code: null, signal: "SIGKILL" });
    expect(r.out).toContain("the last line\n");
  }, 90_000);

  it("the service's end with no abandoned read outstanding exits as before, with its code", async () => {
    const end = pathToFileURL(fileURLToPath(new URL("./end-process.ts", import.meta.url))).href;
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `const { endService } = await import(${JSON.stringify(end)}); process.stdout.write("bye\\n"); endService(3);`], {
      cwd: join(SERVICE_SRC, ".."),
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      let out = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      const exit = await within(new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.once("exit", (c, s) => r({ code: c, signal: s }))), 60_000, "the child to end");
      expect(exit).toEqual({ code: 3, signal: null });
      expect(out).toBe("bye\n");
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }, 90_000);
});
