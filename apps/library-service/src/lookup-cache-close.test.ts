/**
 * FR-971 (R1152; R247 c): a lookup cache write already in progress ends before the library's lock is released (its
 * close, a switch to another library, the service's stop) or its folder is copied for a move. Requests in the air are
 * cut at once and never waited for. From the manual diagnostic of R1142: the real final rename is held, and the wait is
 * seen by the step that waits (`cacheWritesSettled`), never by time passing.
 */
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LookupCancelledError, deviceDeps } from "@ao/library";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "../../../packages/library/node_modules/undici/index.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createService, type LibraryService } from "./server.js";

type Rename = typeof import("node:fs/promises").rename;
const tap = vi.hoisted(() => ({ rename: undefined as Rename | undefined }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, rename: (...args: Parameters<Rename>) => (tap.rename ?? fs.rename)(...args) };
});

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const HOST = "https://api.openalex.org";
let tmp: string;
let svc: LibraryService;
let agent: MockAgent;
let previous: Dispatcher;
/** What the move does before it copies (its test seam). */
let beforeCopy: () => Promise<void>;
let release: () => void;

function signal(): { ready: Promise<void>; send: () => void } {
  let send!: () => void;
  const ready = new Promise<void>((r) => (send = r));
  return { ready, send };
}

const post = (url: string, body: unknown) =>
  svc.app.inject({ method: "POST", url, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, payload: JSON.stringify(body) });

async function start(waits: { suspendTimeoutMs?: number; inFlightWaitMs?: number } = {}): Promise<void> {
  svc = await createService({
    token: TOKEN,
    deps: { ...deviceDeps(join(tmp, "config")), settleMs: 0 },
    worker: null,
    logLevel: "silent",
    beforeExecuteMove: () => beforeCopy(),
    ...waits,
  });
  expect((await post("/libraries", { path: join(tmp, "Lib"), name: "Lib" })).statusCode).toBe(200);
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-lookup-close-"));
  previous = getGlobalDispatcher();
  agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  beforeCopy = async () => {};
  release = () => {};
});
afterEach(async () => {
  release();
  await svc.close();
  tap.rename = undefined;
  vi.restoreAllMocks();
  setGlobalDispatcher(previous);
  await agent.close();
  await rm(tmp, { recursive: true, force: true });
});

const lookupsOf = (root: string) => join(root, ".cache", "lookups");
const cached = async (root: string) => (existsSync(lookupsOf(root)) ? await readdir(lookupsOf(root)) : []);
const reply = (id: string, delay = 1) => agent.get(HOST).intercept({ path: `/works/${id}`, method: "GET" }).reply(200, { id }).delay(delay);
const ask = (id: string) => svc.state.requireSession().http.getJson(`${HOST}/works/${id}`, { cacheKey: id, sensitive: false });

/**
 * A lookup of the open library whose cache file is held at its final rename. `waiting` settles when the service waits
 * for the writes in progress; `lock` holds whether the lock was there just before and just after the rename.
 */
async function heldWrite() {
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const { http, lib } = svc.state.requireSession();
  const lockFile = join(lib.root, ".lock");
  const reached = signal();
  const gate = signal();
  const waiting = signal();
  const lock: boolean[] = [];
  let target = "";
  release = gate.send;
  tap.rename = async (from, to) => {
    if (target || dirname(String(to)) !== lookupsOf(lib.root)) return fs.rename(from, to);
    target = String(to);
    reached.send();
    await gate.ready;
    lock.push(existsSync(lockFile));
    await fs.rename(from, to);
    lock.push(existsSync(lockFile));
  };
  const settled = http.cacheWritesSettled.bind(http);
  vi.spyOn(http, "cacheWritesSettled").mockImplementation(() => {
    const p = settled();
    waiting.send();
    return p;
  });
  reply("W1");
  const lookup = ask("W1");
  await reached.ready;
  expect(existsSync(lockFile)).toBe(true);
  return { root: lib.root, lockFile, waiting: waiting.ready, release: gate.send, lock, lookup, target };
}

const closings = {
  "a close": () => svc.state.closeLibrary(),
  "a switch to another library": async () => {
    expect((await post("/libraries", { path: join(tmp, "Other"), name: "Other" })).statusCode).toBe(200);
  },
  "the service's stop": () => svc.close(),
};

it.each(Object.keys(closings) as Array<keyof typeof closings>)("%s keeps the lock until the cache write in progress has ended", async (how) => {
  await start();
  const held = await heldWrite();
  const closing = closings[how]();
  expect(await Promise.race([closing.then(() => "closed"), held.waiting.then(() => "waiting")])).toBe("waiting");
  // Every step already due has run: the lock is still held, by the wait alone.
  await new Promise((r) => setImmediate(r));
  expect(existsSync(held.lockFile)).toBe(true);
  held.release();
  await closing;
  expect(held.lock).toEqual([true, true]);
  expect(existsSync(held.lockFile)).toBe(false);
  expect(await held.lookup).toEqual({ id: "W1" });
  expect(await cached(held.root)).toHaveLength(1); // whole, with no temporary file beside it
  expect(JSON.parse(JSON.parse(await readFile(held.target, "utf8")).body)).toEqual({ id: "W1" });
  if (how === "a switch to another library") expect(await cached(join(tmp, "Other"))).toEqual([]);
});

it("a close cuts a request in the air at once, while Find is still stopping and a cache write is held", async () => {
  await start();
  const held = await heldWrite();
  reply("W2", 600_000);
  const inAir = ask("W2").catch((err: unknown) => err);
  await vi.waitFor(() => expect(agent.pendingInterceptors()).toHaveLength(0));
  const find = svc.state.requireSession().find!;
  const stopAll = find.stopAll.bind(find);
  const stopping = signal();
  let findStopped = false;
  vi.spyOn(find, "stopAll").mockImplementation(async () => {
    await stopAll();
    await stopping.ready;
    findStopped = true;
  });
  const closing = svc.state.closeLibrary();
  try {
    expect(await Promise.race([inAir, new Promise((r) => setTimeout(() => r("still in the air"), 5_000))])).toBeInstanceOf(LookupCancelledError);
    expect(findStopped).toBe(false);
  } finally {
    stopping.send();
    held.release();
    await closing;
  }
  expect(await cached(held.root)).toHaveLength(1);
});

it("a move copies nothing until the cache write in progress has ended; an answer that comes meanwhile is not written", async () => {
  await start();
  const held = await heldWrite();
  const dest = join(tmp, "Moved");
  const order: string[] = [];
  let atCopy: string[] = [];
  beforeCopy = async () => {
    order.push("copy");
    atCopy = await cached(held.root);
  };
  void held.lookup.then(() => order.push("written"));
  const moving = post("/libraries/move", { dest });
  expect(await Promise.race([moving.then(() => "moved"), held.waiting.then(() => "waiting")])).toBe("waiting");
  expect(existsSync(dest)).toBe(false);
  // Its write had not begun when the move stopped them: the answer serves, and nothing of it reaches the disk.
  reply("W2");
  expect(await ask("W2")).toEqual({ id: "W2" });
  held.release();
  expect((await moving).body).toContain('"done":true');
  expect(order).toEqual(["written", "copy"]);
  expect(held.lock).toEqual([true, true]);
  expect(atCopy).toHaveLength(1);
  expect(await cached(held.root)).toEqual(atCopy);
  expect(svc.state.requireSession().lib.root).toBe(dest);
});

it("a move whose cache write in progress does not end in time is refused; the library stays open and caches again", async () => {
  await start({ suspendTimeoutMs: 100 });
  const held = await heldWrite();
  let copied = false;
  beforeCopy = async () => void (copied = true);
  const { lib, http } = svc.state.requireSession();
  const refused = await post("/libraries/move", { dest: join(tmp, "Moved") });
  expect(refused.statusCode).toBe(409);
  expect(refused.json().error.message).toBe("Some background work could not be paused in time, so the library was not moved; try again in a moment.");
  expect(copied).toBe(false);
  expect(existsSync(join(tmp, "Moved"))).toBe(false);
  expect(svc.state.requireSession().lib).toBe(lib);
  expect(svc.state.requireSession().http).toBe(http);
  expect(existsSync(held.lockFile)).toBe(true);
  held.release();
  await held.lookup;
  reply("W2");
  expect(await ask("W2")).toEqual({ id: "W2" });
  expect(await cached(held.root)).toHaveLength(2);
  // The write ended: the same move now goes ahead.
  expect((await post("/libraries/move", { dest: join(tmp, "Moved") })).body).toContain('"done":true');
});

it("the service stops while a move waits for the cache write: the lock is kept until it has ended, and the refused move starts nothing again", async () => {
  // The stop waits hardly at all for the move's request, so the library is closing when the move is refused.
  await start({ suspendTimeoutMs: 1_000, inFlightWaitMs: 1 });
  const held = await heldWrite();
  const activated = vi.spyOn(svc.state, "activate");
  const moving = post("/libraries/move", { dest: join(tmp, "Moved") });
  expect(await Promise.race([moving.then(() => "moved"), held.waiting.then(() => "waiting")])).toBe("waiting");
  const closing = svc.close();
  await vi.waitFor(() => expect(svc.state.session).toBeUndefined(), { interval: 1 });
  expect((await moving).statusCode).toBe(409);
  expect(activated).not.toHaveBeenCalled();
  expect(existsSync(held.lockFile)).toBe(true);
  held.release();
  await closing;
  expect(held.lock).toEqual([true, true]);
  expect(existsSync(held.lockFile)).toBe(false);
});
