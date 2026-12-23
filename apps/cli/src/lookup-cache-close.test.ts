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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "../../../packages/library/node_modules/undici/index.js";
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

describe("ao zotero sync", () => {
  let z: FakeZotero;
  let secrets: { restore(): void };
  let libraryId: string;
  beforeEach(async () => {
    z = new FakeZotero({ key: "Zk3yRecognisableAbCdEf12" });
    // A PDF of its own, without a title in Zotero: the title it holds is looked up.
    z.addItem("user:42", { itemType: "attachment", title: "", filename: "alpha.pdf", contentType: "application/pdf" }, { file: { bytes: await pdf() } });
    secrets = useMemorySecrets();
    await setSecret("zotero-api-key", z.key);
    setGlobalDispatcher(z.agent);
    const s = await openSession({ write: true });
    const projectId = s.repo.listProjects()[0]!.id;
    await writeZoteroSyncSettings(join(tmp, "config"), s.lib.id, { automatic: false, everyMinutes: 60, links: [{ ref: "user:42", projectId, fullDone: false, options: { structure: "collections", duplicates: "merge" } }] });
    libraryId = s.lib.id;
    await s.close();
  });
  afterEach(async () => {
    secrets.restore();
    await z.agent.close();
  });
  const lastRun = async () => (await readZoteroSyncHistory(join(tmp, "config"), libraryId))[0];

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
});

it("a lookup client first asked for once the library is closing sends nothing", async () => {
  const s = await openSession({ write: true });
  const closing = s.close();
  const http = s.needHttp();
  await expect(http.getText("https://api.openalex.org/works/W1", { cacheKey: "late", sensitive: false })).rejects.toBeInstanceOf(LookupCancelledError);
  await closing;
  expect(existsSync(join(root, ".cache", "lookups"))).toBe(false);
});
