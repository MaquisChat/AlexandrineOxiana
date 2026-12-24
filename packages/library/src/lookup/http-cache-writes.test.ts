/**
 * FR-971 (R1152; R247 c): the lookup client's disk cache writes when a library closes or moves. Those begun can be
 * waited for; none begins once the client was told to stop writing, or was stopped; a request is never waited for.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockAgent } from "undici";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HttpClient, LookupCancelledError } from "./http.js";

type Step = "mkdir" | "rename";
const tap = vi.hoisted(() => ({ before: undefined as ((step: string, path: string) => Promise<void>) | undefined }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    mkdir: async (...a: Parameters<typeof fs.mkdir>) => {
      await tap.before?.("mkdir", String(a[0]));
      return fs.mkdir(...a);
    },
    rename: async (...a: Parameters<typeof fs.rename>) => {
      await tap.before?.("rename", String(a[1]));
      return fs.rename(...a);
    },
  };
});

const HOST = "https://api.openalex.org";
let tmp: string;
let lookups: string;
let agent: MockAgent;
let http: HttpClient;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-http-cache-"));
  await mkdir(join(tmp, "Lib"));
  lookups = join(tmp, "Lib", ".cache", "lookups");
  agent = new MockAgent();
  agent.disableNetConnect();
  http = new HttpClient({ libraryRoot: join(tmp, "Lib"), dispatcher: agent, rateLimits: { "api.openalex.org": 1000 } });
});
afterEach(async () => {
  tap.before = undefined;
  await agent.close();
  await rm(tmp, { recursive: true, force: true });
});

const reply = (path: string, delay = 1) => agent.get(HOST).intercept({ path, method: "GET" }).reply(200, { path }).delay(delay);
const ask = (path: string, sensitive = false) => http.getJson(HOST + path, { cacheKey: path, sensitive });

/** Holds the first `step` on a path under the cache; `reached` settles when it is there. */
function hold(step: Step): { reached: Promise<void>; release: () => void } {
  let arrived!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((r) => (arrived = r));
  const gate = new Promise<void>((r) => (release = r));
  tap.before = async (s, path) => {
    if (s !== step || !path.startsWith(join(tmp, "Lib", ".cache"))) return;
    arrived();
    await gate;
  };
  return { reached, release };
}

/** Whether `p` has settled once every step already due has run. */
async function settled(p: Promise<unknown>): Promise<boolean> {
  let done = false;
  void p.then(() => (done = true));
  await new Promise((r) => setImmediate(r));
  return done;
}

it("a write begun is waited for and finishes, though the client was told to stop writing; a request in the air is not waited for", async () => {
  reply("/works/W1");
  reply("/works/W2", 600_000);
  const held = hold("rename");
  const first = ask("/works/W1");
  await held.reached;
  const inAir = ask("/works/W2").catch((err: unknown) => err);
  await vi.waitFor(() => expect(agent.pendingInterceptors()).toHaveLength(0));
  http.setDiskCache(false);
  const waiting = http.cacheWritesSettled();
  expect(await settled(waiting)).toBe(false);
  held.release();
  await waiting;
  expect((await readdir(lookups)).filter((n) => n.endsWith(".json"))).toHaveLength(1);
  expect(await readdir(lookups)).toHaveLength(1); // no temporary file
  expect(await first).toEqual({ path: "/works/W1" });
  http.stop();
  expect(await inAir).toBeInstanceOf(LookupCancelledError);
});

it("every write begun is waited for, not only the first to end", async () => {
  const paths = ["/works/W1", "/works/W2"];
  for (const p of paths) reply(p);
  const gates: Array<() => void> = [];
  tap.before = (step) => (step === "rename" ? new Promise<void>((r) => gates.push(r)) : Promise.resolve());
  const asked = paths.map((p) => ask(p));
  await vi.waitFor(() => expect(gates).toHaveLength(2));
  http.setDiskCache(false);
  const waiting = http.cacheWritesSettled();
  gates[0]!();
  await Promise.race(asked); // the first write has ended
  expect(await settled(waiting)).toBe(false);
  gates[1]!();
  await waiting;
  expect((await readdir(lookups)).filter((n) => n.endsWith(".json"))).toHaveLength(2);
  await Promise.all(asked);
});

it("a write still making the cache's folder is waited for, and goes no further", async () => {
  reply("/works/W1");
  const held = hold("mkdir");
  const first = ask("/works/W1");
  await held.reached;
  http.setDiskCache(false);
  const waiting = http.cacheWritesSettled();
  expect(await settled(waiting)).toBe(false);
  held.release();
  await waiting;
  expect(await readdir(lookups)).toEqual([]);
  expect(await first).toEqual({ path: "/works/W1" });
});

it("a write that had not begun when the client was stopped never begins, though the disk cache is turned on again", async () => {
  reply("/works/W1");
  const body = await http.getText(HOST + "/works/W1", {
    cacheKey: "late",
    sensitive: false,
    // The answer has been read: the client is stopped just before its write would begin.
    validate: () => {
      http.stop();
      http.setDiskCache(true);
    },
  });
  expect(JSON.parse(body!)).toEqual({ path: "/works/W1" });
  await http.cacheWritesSettled();
  expect(existsSync(join(tmp, "Lib", ".cache"))).toBe(false);
});

it("a write that has ended, done or failed, is no longer kept", async () => {
  const kept = (http as unknown as { cacheWrites: Set<Promise<void>> }).cacheWrites;
  reply("/works/W1");
  reply("/works/W2");
  const held = hold("rename");
  const first = ask("/works/W1");
  await held.reached;
  expect(kept.size).toBe(1);
  held.release();
  await first;
  expect(kept.size).toBe(0);
  tap.before = async (s) => {
    if (s === "rename") throw Object.assign(new Error("full"), { code: "ENOSPC" });
  };
  await ask("/works/W2");
  expect(kept.size).toBe(0);
});

it("a write that fails is waited for too, and the next one works", async () => {
  reply("/works/W1");
  reply("/works/W2");
  tap.before = async (s) => {
    if (s === "rename") throw Object.assign(new Error("full"), { code: "ENOSPC" });
  };
  expect(await ask("/works/W1")).toEqual({ path: "/works/W1" });
  await http.cacheWritesSettled();
  tap.before = undefined;
  expect(await ask("/works/W2")).toEqual({ path: "/works/W2" });
  expect(await readdir(lookups)).toHaveLength(1);
});

it("a sensitive lookup begins no disk write", async () => {
  reply("/works/W1");
  const touched: string[] = [];
  tap.before = async (_s, path) => void touched.push(path);
  expect(await ask("/works/W1", true)).toEqual({ path: "/works/W1" });
  await http.cacheWritesSettled();
  expect(touched).toEqual([]);
  expect(existsSync(join(tmp, "Lib", ".cache"))).toBe(false);
});
