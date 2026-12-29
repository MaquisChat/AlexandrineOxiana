/**
 * FR-971 (R1152; R247 c), the command line: whichever way a command ends, its library's lock is released only once the
 * lookup cache writes begun have ended; none begins afterwards, and a request in the air is cut, never waited for.
 * Ctrl+C keeps its outcome: a running import is recorded as cancelled, and can be resumed.
 *
 * In this process, Ctrl+C is the call its handler makes (`close` of the open session; the handler itself then exits
 * the process); once it is the real signal, to a spawned `ao`.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HttpClient, IndexHandle, KeyRing, LookupCancelledError, createBulkImport, createIndexSink, deviceDeps, openLibrary, openRepo, readZoteroSyncHistory, writeZoteroSyncSettings } from "@ao/library";
import { ZOTERO_SYNC_REASON_TEXT } from "@ao/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dispatcher, MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "../../../packages/library/node_modules/undici/index.js";
import { setSecret } from "../../../packages/library/src/secrets.js";
import { useMemorySecrets } from "../../../packages/library/src/secrets-testing.js";
import { FakeZotero } from "../../../packages/library/tests/zotero/fake-zotero.js";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { run } from "./index.js";
import { openSession, openSessions } from "./session.js";

type Rename = typeof import("node:fs/promises").rename;
const tap = vi.hoisted(() => ({ rename: undefined as Rename | undefined }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, rename: (...args: Parameters<Rename>) => (tap.rename ?? fs.rename)(...args) };
});

const ENTRY = fileURLToPath(new URL("./index.ts", import.meta.url));
const PRELOAD = pathToFileURL(fileURLToPath(new URL("../tests/held-cache-write.mjs", import.meta.url))).href;
const ZOTERO_HELD = pathToFileURL(fileURLToPath(new URL("../tests/zotero-held.mts", import.meta.url))).href;
const LOOKUP_HOSTS = ["https://api.crossref.org", "https://api.openalex.org"];

let tmp: string;
let root: string;
let lockFile: string;
let lookups: string;
let agent: MockAgent;
let previous: Dispatcher;
let release: () => void;
/** Every lookup asked, as its caller got it (settled or not). */
let asked: Array<Promise<unknown>>;

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `ao` in this process, capturing both streams. */
async function ao(...args: string[]): Promise<Result> {
  const r: Result = { code: -1, stdout: "", stderr: "" };
  const out = vi.spyOn(process.stdout, "write").mockImplementation((c) => ((r.stdout += String(c)), true));
  const err = vi.spyOn(process.stderr, "write").mockImplementation((c) => ((r.stderr += String(c)), true));
  const listeners = { SIGINT: process.listeners("SIGINT"), SIGTERM: process.listeners("SIGTERM") };
  try {
    r.code = await run(["node", "ao", ...args]);
    return r;
  } finally {
    out.mockRestore();
    err.mockRestore();
    for (const sig of ["SIGINT", "SIGTERM"] as const) for (const l of process.listeners(sig)) if (!listeners[sig].includes(l)) process.removeListener(sig, l);
    process.exitCode = undefined;
  }
}

function signal(): { ready: Promise<void>; send: () => void } {
  let send!: () => void;
  const ready = new Promise<void>((r) => (send = r));
  return { ready, send };
}

/** Answers every lookup after `delay`; `sent` settles at the first request. */
function answers(on: MockAgent, delay: number): { sent: Promise<void> } {
  const first = signal();
  for (const host of LOOKUP_HOSTS) {
    on.get(host)
      .intercept({ path: () => true, method: "GET" })
      .reply(() => {
        first.send();
        return { statusCode: 200, data: JSON.stringify({ results: [] }) };
      })
      .delay(delay)
      .persist();
  }
  return { sent: first.ready };
}

/** Holds the first lookup cache file at its final rename; `lock`: whether the lock was there just before and just after. */
async function holdWrite(): Promise<{ reached: Promise<void>; lock: boolean[] }> {
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const reached = signal();
  const gate = signal();
  const lock: boolean[] = [];
  let held = false;
  release = gate.send;
  tap.rename = async (from, to) => {
    if (held || dirname(String(to)) !== lookups) return fs.rename(from, to);
    held = true;
    reached.send();
    await gate.ready;
    lock.push(existsSync(lockFile));
    await fs.rename(from, to);
    lock.push(existsSync(lockFile));
  };
  return { reached: reached.ready, lock };
}

/** Settles when a close waits for the writes in progress. */
function writesWaitedFor(): Promise<void> {
  const waiting = signal();
  const settled = HttpClient.prototype.cacheWritesSettled;
  vi.spyOn(HttpClient.prototype, "cacheWritesSettled").mockImplementation(function (this: HttpClient) {
    const p = settled.call(this);
    waiting.send();
    return p;
  });
  return waiting.ready;
}

const within = <T,>(p: Promise<T>, ms = 20_000): Promise<T | "still waiting"> => Promise.race([p, new Promise<"still waiting">((r) => setTimeout(() => r("still waiting"), ms).unref())]);
const cached = async () => (existsSync(lookups) ? await readdir(lookups) : []);
const ctrlC = () => {
  expect(openSessions()).toHaveLength(1);
  return openSessions()[0]!.close();
};

const pdf = () => buildPdf({ title: "Harbour ledgers of the northern coast", author: "Ana Souza", lines: ["Harbour ledgers."] });
async function pdfFolder(): Promise<string> {
  const dir = join(tmp, "Papers");
  await mkdir(dir);
  await writeFile(join(dir, "alpha.pdf"), await pdf());
  return dir;
}
async function bibFile(): Promise<string> {
  const file = join(tmp, "refs.bib");
  // Without a title: only such a reference is looked up.
  await writeFile(file, "@article{a, author={Souza, Ana}, doi={10.1234/harbour}}\n");
  return file;
}

/** The import's one batch as recorded on disk; resumed, it must finish and bring the item in once. */
async function expectCancelledAndResumable(): Promise<void> {
  tap.rename = undefined;
  const lib = await openLibrary(root, deviceDeps(join(tmp, "config")));
  const ring = new KeyRing();
  const index = new IndexHandle(root);
  try {
    const repo = await openRepo(lib, ring, { actor: "tester", index: createIndexSink(index, { root, keyRing: ring }) });
    const p = repo.listProjects()[0]!;
    const http = new HttpClient({ libraryRoot: root });
    const bulk = createBulkImport({ repo, http, index });
    const batches = await bulk.listBatches(p.id);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({ state: "cancelled" });
    const again = new MockAgent();
    again.disableNetConnect();
    answers(again, 1);
    setGlobalDispatcher(again);
    const r = await (await bulk.resumeBatch(p.id, batches[0]!.batchId)).done;
    expect(r).toMatchObject({ state: "finished", counts: { failed: 0 } });
    expect(repo.listSourceIds(p.id)).toHaveLength(1);
    setGlobalDispatcher(agent);
    await again.close();
  } finally {
    index.close();
    await lib.close();
    ring.clear();
  }
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-cli-cache-"));
  root = join(tmp, "Lib");
  lockFile = join(root, ".lock");
  lookups = join(root, ".cache", "lookups");
  vi.stubEnv("AO_CONFIG_DIR", join(tmp, "config"));
  vi.stubEnv("AO_LIBRARY", root);
  previous = getGlobalDispatcher();
  agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  release = () => {};
  expect((await ao("library", "create", root, "--name", "Lib")).code).toBe(0);
  expect((await ao("project", "create", "Study", "--not-identifiable", "--capture", "manual_upload,zotero_import")).code).toBe(0);
  asked = [];
  const getJson = HttpClient.prototype.getJson;
  vi.spyOn(HttpClient.prototype, "getJson").mockImplementation(function (this: HttpClient, ...a: Parameters<HttpClient["getJson"]>) {
    const p = getJson.apply(this, a);
    asked.push(p.catch((err: unknown) => err));
    return p as Promise<never>;
  });
});
afterEach(async () => {
  release();
  for (const s of openSessions()) await s.close();
  tap.rename = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  setGlobalDispatcher(previous);
  await agent.close();
  await rm(tmp, { recursive: true, force: true });
});

describe("ao import", () => {
  it("Ctrl+C keeps the lock until the cache write in progress has ended; the batch is cancelled and can be resumed", async () => {
    answers(agent, 1);
    const held = await holdWrite();
    const waiting = writesWaitedFor();
    const folder = await pdfFolder();
    const command = ao("import", folder, "--project", "Study");
    await held.reached;
    const closing = ctrlC();
    expect(await Promise.race([closing.then(() => "closed"), waiting.then(() => "waiting")])).toBe("waiting");
    await new Promise((r) => setImmediate(r)); // every step already due has run
    expect(existsSync(lockFile)).toBe(true);
    release();
    await closing;
    expect(held.lock).toEqual([true, true]);
    expect(existsSync(lockFile)).toBe(false);
    const files = await cached();
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^[0-9a-f]{64}\.json$/u);
    await command;
    expect(await cached()).toEqual(files);
    await expectCancelledAndResumable();
  });

  it.each([
    ["a file", pdfFolder],
    ["a reference without a file", bibFile],
  ])("Ctrl+C cuts a lookup in the air (%s), waits for no answer and writes nothing later; the batch is cancelled and can be resumed", async (_what, make) => {
    const { sent } = answers(agent, 600_000);
    const source = await make();
    const command = ao("import", source, "--project", "Study");
    await sent;
    expect(await within(ctrlC())).toBeUndefined();
    expect(existsSync(lockFile)).toBe(false);
    expect(asked).toHaveLength(1);
    expect(await within(asked[0]!, 2000)).toBeInstanceOf(LookupCancelledError);
    await command;
    expect(await cached()).toEqual([]);
    await expectCancelledAndResumable();
  });

  it("an ordinary finish: the import finishes, its answers are cached under the lock, and the lock is released", async () => {
    answers(agent, 1);
    const held = await holdWrite();
    release();
    const r = await ao("import", await pdfFolder(), "--project", "Study");
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain("Import finished: 1 item(s).");
    expect(held.lock).toEqual([true, true]);
    expect((await cached()).every((n) => n.endsWith(".json"))).toBe(true);
    expect(existsSync(lockFile)).toBe(false);
  });

  it("Ctrl+C to the program itself: it exits 130 only once the write in progress has ended under the lock", async () => {
    const child = spawn(process.execPath, ["--import", "tsx", "--import", PRELOAD, ENTRY, "--json", "import", await pdfFolder(), "--project", "Study"], { env: process.env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    let stdout = "";
    let stderr = "";
    const cancelled = signal();
    const heldNow = signal();
    const messages: unknown[] = [];
    child.stdout!.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
      if (stdout.includes("\n")) cancelled.send();
    });
    child.stderr!.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    child.on("message", (m) => {
      messages.push(m);
      if (m === "held") heldNow.send();
    });
    const ended = new Promise<number | null>((r) => child.on("close", (code) => r(code)));
    try {
      await Promise.race([heldNow.ready, ended]);
      expect(messages, stderr).toEqual(["held"]);
      child.kill("SIGINT");
      await Promise.race([cancelled.ready, ended]);
      expect(JSON.parse(stdout.slice(0, stdout.indexOf("\n")))).toMatchObject({ state: "cancelled" }); // said before the library is released
      expect(await within(ended, 1000)).toBe("still waiting");
      expect(existsSync(lockFile)).toBe(true);
      child.send("release");
      expect(await ended).toBe(130);
      expect(messages).toEqual(["held", { before: true, after: true }]);
      expect(stderr.trim()).toBe("Stopping... closing the library safely.");
      expect(existsSync(lockFile)).toBe(false);
      expect((await cached()).map((n) => n.endsWith(".json"))).toEqual([true]);
    } finally {
      child.kill("SIGKILL");
    }
  });
});

/**
 * FR-978: takes the first request `pred` picks and never answers it: a server that took the request and went quiet.
 * Only the caller's stop ends it, at once, as undici ends a request already written to a socket (and as its own mock
 * ends one). `release` ends it with an ordinary network error, so that a failing test can still finish.
 */
class Quiet extends Dispatcher {
  private pred: ((origin: string, path: string) => boolean) | undefined;
  private arrived!: () => void;
  private cutWith!: (reason: unknown) => void;
  private letGo: (() => void) | undefined;
  /** Settles once the picked request is with the server, unanswered. */
  atGate!: Promise<void>;
  /** Settles with the stop's reason when the caller cuts the held request. */
  cut!: Promise<unknown>;
  constructor(private readonly inner: Dispatcher) {
    super();
  }
  arm(pred: (origin: string, path: string) => boolean): void {
    this.pred = pred;
    this.atGate = new Promise<void>((r) => (this.arrived = r));
    this.cut = new Promise<unknown>((r) => (this.cutWith = r));
  }
  release(): void {
    this.letGo?.();
  }
  override dispatch(opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler): boolean {
    if (!this.pred || !this.pred(String(opts.origin), String(opts.path))) return this.inner.dispatch(opts, handler);
    this.pred = undefined; // the first one only
    let over = false;
    const controller = {
      paused: false,
      rawHeaders: null,
      rawTrailers: null,
      pause() {},
      resume() {},
      abort: (reason: unknown) => {
        if (over) return;
        over = true;
        this.cutWith(reason);
        handler.onResponseError?.(controller as never, reason as Error);
      },
    };
    this.letGo = () => {
      if (over) return;
      over = true;
      handler.onResponseError?.(controller as never, new Error("the held request was let go"));
    };
    handler.onRequestStart?.(controller as never, null);
    this.arrived();
    return true;
  }
  override close(): Promise<void> {
    return this.inner.close();
  }
  override destroy(): Promise<void> {
    return this.inner.destroy();
  }
}

const ZOTERO_API = "https://api.zotero.org";
const STORAGE = "https://zoterofilestorage.s3."; // whichever name of the bucket the stand-in sends to
/** A page of the library's listing, the file host, and the question what the key may read. */
const isListing = (origin: string, path: string) => origin.startsWith(ZOTERO_API) && /^\/users\/42\/items(\/top)?\?/u.test(path) && path.includes("format=json");
const isStorage = (origin: string) => origin.startsWith(STORAGE);
const isKeyCheck = (origin: string, path: string) => origin.startsWith(ZOTERO_API) && path.startsWith("/keys/");

describe("ao zotero sync", () => {
  let z: FakeZotero;
  let secrets: { restore(): void };
  let libraryId: string;
  let projectId: string;
  beforeEach(async () => {
    z = new FakeZotero({ key: "Zk3yRecognisableAbCdEf12" });
    // A PDF of its own, without a title in Zotero: the title it holds is looked up.
    z.addItem("user:42", { itemType: "attachment", title: "", filename: "alpha.pdf", contentType: "application/pdf" }, { file: { bytes: await pdf() } });
    secrets = useMemorySecrets();
    await setSecret("zotero-api-key", z.key);
    setGlobalDispatcher(z.agent);
    const s = await openSession({ write: true });
    projectId = s.repo.listProjects()[0]!.id;
    await writeZoteroSyncSettings(join(tmp, "config"), s.lib.id, { automatic: false, everyMinutes: 60, links: [{ ref: "user:42", projectId, fullDone: false, options: { structure: "collections", duplicates: "merge" } }] });
    libraryId = s.lib.id;
    await s.close();
  });
  afterEach(async () => {
    secrets.restore();
    await z.agent.close();
  });
  const lastRun = async () => (await readZoteroSyncHistory(join(tmp, "config"), libraryId))[0];
  /** The project's import batches and the number of its sources, as they are on disk once the command has ended. */
  const onDisk = async () => {
    const s = await openSession({ write: true });
    try {
      const batches = await createBulkImport({ repo: s.repo, http: s.needHttp(), index: s.index! }).listBatches(projectId);
      return { batches: batches.map((b) => ({ batchId: b.batchId, state: b.state })), sources: s.repo.listSourceIds(projectId).length };
    } finally {
      await s.close();
    }
  };
  /** `ao zotero sync`, with the first request `pred` picks taken by a Zotero that never answers it (FR-978). */
  const syncHeldAt = (pred: (origin: string, path: string) => boolean): { quiet: Quiet; command: Promise<Result> } => {
    const quiet = new Quiet(z.agent);
    quiet.arm(pred);
    setGlobalDispatcher(quiet);
    return { quiet, command: ao("zotero", "sync") };
  };
  /**
   * FR-978: Ctrl+C cuts the held request at once: before the event loop has gone round, so that a stop put off by
   * seconds fails here (no clock is read, so a busy machine does not matter). Then the close ends.
   */
  const ctrlCCutsAtOnce = async (quiet: Quiet): Promise<void> => {
    let cut = false;
    void quiet.cut.then(() => (cut = true));
    const closing = ctrlC();
    await new Promise((r) => setImmediate(r));
    const cutAtOnce = cut;
    expect(await within(closing)).toBeUndefined();
    expect(cutAtOnce).toBe(true);
  };
  /**
   * FR-978: Ctrl+C while the held request to Zotero is in the air. The close does not wait for Zotero: the request is
   * cut by the stop, the lock is released, the run is recorded as stopped by the person in the usual words, nothing more
   * is asked of Zotero, and the project holds the run's one batch, cancelled, and no source. Returns that batch.
   */
  const stopsAtOnce = async (quiet: Quiet, command: Promise<Result>): Promise<string> => {
    const served = z.requests.length;
    await ctrlCCutsAtOnce(quiet);
    expect(((await within(quiet.cut, 1000)) as Error).name).toBe("AbortError"); // cut by the stop, not answered
    expect(existsSync(lockFile)).toBe(false);
    expect((await command).stdout).toContain(ZOTERO_SYNC_REASON_TEXT["stopped-by-you"]);
    expect(z.requests.length).toBe(served);
    const stopped = await lastRun();
    expect(stopped).toMatchObject({ outcome: "stopped", reason: "stopped-by-you" });
    const batchId = stopped?.batchId;
    expect(batchId).toBeTypeOf("string");
    expect(await onDisk()).toEqual({ batches: [{ batchId, state: "cancelled" }], sources: 0 });
    return batchId!;
  };
  /** FR-978: the next sync continues that batch and finishes it; the item is in the project, once. */
  const nextSyncFinishes = async (batchId: string): Promise<void> => {
    const again = await ao("zotero", "sync");
    expect(again.code, again.stderr + again.stdout).toBe(0);
    expect(await lastRun()).toMatchObject({ outcome: "finished", batchId });
    expect(await onDisk()).toEqual({ batches: [{ batchId, state: "finished" }], sources: 1 });
  };

  it("Ctrl+C keeps the lock until the cache write in progress has ended; the run is recorded as stopped", async () => {
    answers(z.agent, 1);
    const held = await holdWrite();
    const command = ao("zotero", "sync");
    await held.reached;
    const closing = ctrlC();
    await new Promise((r) => setImmediate(r));
    expect(existsSync(lockFile)).toBe(true);
    release();
    await closing;
    expect(held.lock).toEqual([true, true]);
    expect(existsSync(lockFile)).toBe(false);
    await command;
    expect(await lastRun()).toMatchObject({ outcome: "stopped", reason: "stopped-by-you" });
  });

  it("Ctrl+C cuts a lookup in the air, waits for no answer and writes nothing later; the run is recorded as stopped", async () => {
    const { sent } = answers(z.agent, 600_000);
    const command = ao("zotero", "sync");
    await sent;
    expect(await within(ctrlC())).toBeUndefined();
    expect(existsSync(lockFile)).toBe(false);
    expect(await within(asked[0]!, 2000)).toBeInstanceOf(LookupCancelledError);
    await command;
    expect(await cached()).toEqual([]);
    expect(await lastRun()).toMatchObject({ outcome: "stopped", reason: "stopped-by-you" });
  });

  it("an ordinary finish: the run finishes, its answers are cached, and the lock is released", async () => {
    answers(z.agent, 1);
    const r = await ao("zotero", "sync");
    expect(r.code, r.stderr + r.stdout).toBe(0);
    expect((await cached()).length).toBeGreaterThan(0);
    expect(existsSync(lockFile)).toBe(false);
    expect(await lastRun()).toMatchObject({ outcome: "finished" });
  });

  it("FR-978: Ctrl+C cuts a Zotero page request in the air; the run is recorded as stopped and the next sync continues its batch", async () => {
    answers(z.agent, 1);
    const { quiet, command } = syncHeldAt(isListing);
    try {
      await quiet.atGate; // the batch has started; the first page of its listing is with Zotero, unanswered
      const batchId = await stopsAtOnce(quiet, command);
      await nextSyncFinishes(batchId);
    } finally {
      quiet.release();
      await command.catch(() => undefined);
    }
  });

  it("FR-978: Ctrl+C cuts a file download in the air; nothing of the item is kept and the next sync brings it in once", async () => {
    answers(z.agent, 1);
    const { quiet, command } = syncHeldAt(isStorage);
    try {
      await quiet.atGate; // the listing is read; the item's file is asked of Zotero's storage, unanswered
      // The batch's work folder, where the file would land: there now, gone once the batch is cancelled.
      const work = (await readdir(join(root, ".tmp"))).filter((n) => n.startsWith("batch-"));
      expect(work).toHaveLength(1);
      const batchId = await stopsAtOnce(quiet, command);
      expect(work).toEqual([`batch-${batchId}`]);
      expect(existsSync(join(root, ".tmp", `batch-${batchId}`))).toBe(false);
      await nextSyncFinishes(batchId);
    } finally {
      quiet.release();
      await command.catch(() => undefined);
    }
  });

  it("FR-978: Ctrl+C before the batch exists ends at the key check, as before", async () => {
    const { quiet, command } = syncHeldAt(isKeyCheck);
    try {
      await quiet.atGate; // the run has started and asks what the key may read; there is no batch yet
      await ctrlCCutsAtOnce(quiet);
      await command;
      const stopped = await lastRun();
      expect(stopped).toMatchObject({ outcome: "stopped", reason: "stopped-by-you" });
      expect(stopped).not.toHaveProperty("batchId");
      expect(await onDisk()).toEqual({ batches: [], sources: 0 });
    } finally {
      quiet.release();
      await command.catch(() => undefined);
    }
  });

  it("FR-1109 (8): Ctrl+C to the program itself cuts a Zotero page request in the air, exits 130 with the lock released; the next sync finishes the same batch and the item is in once", async () => {
    // A spawned `ao zotero sync` with its own stand-in Zotero (tests/zotero-held.mts: one article, no host reached).
    const children: Array<ReturnType<typeof spawn>> = [];
    const start = (hold: boolean) => {
      const child = spawn(process.execPath, ["--import", "tsx", "--import", ZOTERO_HELD, ENTRY, "zotero", "sync"], {
        env: hold ? { ...process.env, AO_TEST_ZOTERO_HOLD: "listing" } : process.env,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      });
      children.push(child);
      const io = { stdout: "", stderr: "" };
      const heldNow = signal();
      const cutNow = signal();
      const messages: unknown[] = [];
      child.stdout!.on("data", (d: Buffer) => (io.stdout += d.toString("utf8")));
      child.stderr!.on("data", (d: Buffer) => (io.stderr += d.toString("utf8")));
      child.on("message", (m) => {
        messages.push(m);
        if (m === "held") heldNow.send();
        else cutNow.send();
      });
      const ended = new Promise<number | null>((r) => child.on("close", (code) => r(code)));
      return { child, io, messages, held: heldNow.ready, cut: cutNow.ready, ended };
    };
    try {
      const first = start(true);
      await within(Promise.race([first.held, first.ended]), 60_000); // the batch has started; the first page of its listing is with Zotero, unanswered
      expect(first.messages, first.io.stderr + first.io.stdout).toEqual(["held"]);
      expect(existsSync(lockFile)).toBe(true);
      first.child.kill("SIGINT");
      // The stand-in never answers the held request: the program can end only because the stop cut it.
      expect(await within(first.ended, 30_000), first.io.stderr + first.io.stdout).toBe(130);
      await within(first.cut, 5000); // the channel's messages are not waited for by the child's end
      expect(first.messages).toEqual(["held", { cut: "AbortError" }]);
      expect(first.io.stderr.trim()).toBe("Stopping... closing the library safely.");
      expect(existsSync(lockFile)).toBe(false);
      const stopped = await lastRun();
      expect(stopped).toMatchObject({ outcome: "stopped", reason: "stopped-by-you" });
      const batchId = stopped?.batchId;
      expect(batchId).toEqual(expect.any(String));
      expect(await onDisk()).toEqual({ batches: [{ batchId, state: "cancelled" }], sources: 0 });

      // Nothing comes in twice: the next sync finishes the same batch, and the article is in once.
      const second = start(false);
      expect(await within(second.ended, 60_000), second.io.stderr + second.io.stdout).toBe(0);
      expect(second.messages).toEqual([]);
      expect(await lastRun()).toMatchObject({ outcome: "finished", batchId });
      expect(await onDisk()).toEqual({ batches: [{ batchId, state: "finished" }], sources: 1 });
    } finally {
      for (const child of children) child.kill("SIGKILL");
    }
  });
});

it("a lookup client first asked for once the library is closing sends nothing", async () => {
  const s = await openSession({ write: true });
  const closing = s.close();
  const http = s.needHttp();
  await expect(http.getText("https://api.openalex.org/works/W1", { cacheKey: "late", sensitive: false })).rejects.toBeInstanceOf(LookupCancelledError);
  await closing;
  expect(existsSync(join(root, ".cache", "lookups"))).toBe(false);
});
