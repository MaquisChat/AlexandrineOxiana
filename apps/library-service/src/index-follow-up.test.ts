/**
 * FR-898, FR-1098: an index rebuild that ends with its index still marked (changes came during every pass), or that a
 * move stopped although the library then stayed open, is made up for by the service itself once the work has stopped.
 *
 * Real libraries and the real rebuild throughout, through the seam `rebuildIndexIfNeeded`: a real change is made in the
 * passes a test names. The first tests let the (short) quiet time pass; the others keep it long and let it pass by hand
 * (`fire`), so nothing here depends on how fast the computer is.
 */
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { deviceDeps, getMeta, rebuildIndexIfNeeded, setMeta, type Deps, type FolderAnswer, type IndexHandle } from "@ao/library";
import { createService, type LibraryService, type ServiceOptions } from "./server.js";
import type { Session } from "./state.js";

const engine = vi.hoisted(() => ({ beforePage: undefined as (() => Promise<void>) | undefined }));
vi.mock("@ao/library", async (original) => {
  const real = await original<typeof import("@ao/library")>();
  return {
    ...real,
    addPageText: async (...a: Parameters<typeof real.addPageText>) => {
      await engine.beforePage?.();
      return real.addPageText(...a);
    },
  };
});

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
processing:
  metadata_lookup: []
captureMethods: [browser_capture, manual_upload]
residency: { allowed: [device, removable, network] }
`;
/** A quiet time that never passes by itself during a test (the tests let it pass: `fire`). */
const NEVER = 200_000;
/** What the library says of an index that could not be rebuilt, when the failure has no words of its own. */
const NOT_REBUILT = 'The library\'s search index could not be rebuilt. Your sources are safe in the library folder; try "Rebuild library from folder" again.';

let tmp: string;
let lib: string;
let deps: Deps;
let svc: LibraryService;
let pid: string;

type Real = typeof rebuildIndexIfNeeded;
/** Every rebuild the service made, in order. */
let runs: Array<{ handle: IndexHandle; force: boolean; ended: boolean }>;
/** What happens in pass `pass` (from 1) of run `run` (from 1), before the new index is put in place. */
let during: (run: number, pass: number, signal: AbortSignal) => Promise<void> | void;
/** Takes the place of a whole run, when set. */
let instead: ((run: number, ...a: Parameters<Real>) => ReturnType<Real>) | undefined;

const seam: Real = async (h, ring, library, opts = {}) => {
  const run = { handle: h, force: opts.force === true, ended: false };
  const n = runs.push(run);
  let pass = 0;
  try {
    if (instead) return await instead(n, h, ring, library, opts);
    return await rebuildIndexIfNeeded(h, ring, library, { ...opts, rebuild: { beforeRename: (signal) => during(n, ++pass, signal) } });
  } finally {
    run.ended = true;
  }
};

async function start(over: Partial<ServiceOptions> = {}): Promise<void> {
  svc = await createService({ token: TOKEN, deps, worker: null, logLevel: "silent", rebuildIndexIfNeeded: seam, indexQuietMs: NEVER, ...over });
}

async function call(method: "GET" | "POST", url: string, body?: Record<string, unknown>) {
  const res = await svc.app.inject({ method, url, headers: { authorization: `Bearer ${TOKEN}` }, ...(body ? { payload: body } : {}) });
  let json: any;
  try {
    json = res.json();
  } catch {
    json = undefined; // a move's stream
  }
  return { status: res.statusCode, json, body: res.body };
}

/** The service started, with a new library and a project. */
async function begin(over: Partial<ServiceOptions> = {}): Promise<void> {
  await start(over);
  lib = join(tmp, "Lib");
  expect((await call("POST", "/libraries", { path: lib, name: "Lib" })).status).toBe(200);
  const p = await call("POST", "/projects", { name: "Study", governanceYaml: GOV, encryption: { enabled: false } });
  expect(p.status, p.body).toBe(200);
  pid = p.json.project.id;
}

/** A real, governed change: a source with `title`. */
async function add(title: string, assets: Array<{ path: string }> = []): Promise<string> {
  const sf = await svc.state.session!.repo.createSource(
    pid,
    { projectIds: [pid], type: assets.length ? "webpage" : "article-journal", title: { variants: [{ lang: "en", kind: "original", value: title }] }, creators: [], identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [] },
    assets.map((a) => ({ path: a.path, role: "original" as const, handling: "copy" as const, kind: "html-snapshot" as const, ext: "html", mime: "text/html" })),
    { provenance: { captureMethod: assets.length ? "browser_capture" : "manual_upload", capturedAt: new Date().toISOString(), tool: { name: "ao", version: "0" }, fileHashes: {}, legal: { status: "public" }, identifiable: false } },
  );
  return sf.source.id;
}

const find = async (text: string) => (await call("GET", `/projects/${pid}/sources?text=${text}`)).json as { total: number; incomplete?: true; index?: unknown };
const session = () => svc.state.session!;
const mark = (s: Session = session()) => getMeta(s.index!.db, "needsRebuild");
/** The follow-up waiting in the session, if any. */
const waiting = (s: Session = session()) => s.indexFollowUp;
const soon = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 20_000, interval: 20 });

/** Every long timer set, so that a test can say how long the waiting one waits, and let that time pass. */
let timers: Map<unknown, { ms: number; fn: () => void }>;
const waits = (s: Session = session()) => {
  const f = waiting(s);
  return f && timers.get(f.timer)?.ms;
};
/** The quiet time passes now. */
function fire(s: Session = session()): void {
  const timer = waiting(s)!.timer;
  clearTimeout(timer);
  timers.get(timer)!.fn();
}
/** Nothing waits, and nothing more runs. */
async function nothingMore(s: Session, n: number): Promise<void> {
  await svc.state.idle();
  expect(waiting(s)).toBeUndefined();
  expect(runs).toHaveLength(n);
}

const rebuildNow = () => call("POST", "/libraries/rebuild-index");
const noIndex = async (path = lib) => {
  for (const f of ["library.sqlite", "library.sqlite-wal", "library.sqlite-shm"]) await rm(join(path, f), { force: true });
};
/** The library is closed, loses its index and is opened again: a rebuild begins. */
async function openWithoutIndex(): Promise<void> {
  expect((await call("POST", "/libraries/close")).status).toBe(200);
  await noIndex();
  runs = [];
  const opened = await call("POST", "/libraries/open", { path: lib });
  expect(opened.status, opened.body).toBe(200);
}
/** A run that ends normally with the mark left, as after three disturbed passes; `dirty` as a disturbed pass says. */
function endsMarked(dirty: boolean): typeof instead {
  return async (_n, h) => {
    setMeta(h.db, "needsRebuild", "stale");
    return Object.defineProperty({ indexed: 0, lockedProjects: [], errors: [], dirty }, "dirty", { enumerable: false });
  };
}
function gate() {
  let open!: () => void;
  const passed = new Promise<void>((r) => (open = r));
  return { passed, open };
}
/** Waits until the pass is stopped (as a pass held by its work would be). */
const untilStopped = (signal: AbortSignal) => new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true }));

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-follow-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  runs = [];
  during = () => {};
  instead = undefined;
  engine.beforePage = undefined;
  timers = new Map();
  const real = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
    const t = (real as (...a: unknown[]) => NodeJS.Timeout)(fn, ms, ...rest);
    if ((ms ?? 0) >= 5_000) timers.set(t, { ms: ms!, fn });
    return t;
  }) as typeof setTimeout);
});
afterEach(async () => {
  await svc.close();
  vi.restoreAllMocks();
  await rm(tmp, { recursive: true, force: true });
});

describe("the index is rebuilt by itself once the work has stopped", () => {
  it("\"Rebuild library from folder\" disturbed in all three passes: rebuilt again with no further act, and everything is found", async () => {
    await begin({ indexQuietMs: 2_000 });
    during = async (run, pass) => {
      if (run === 1) await add(`Harbour${pass}`);
    };
    const answer = await rebuildNow();
    expect(answer.status, answer.body).toBe(200);
    // The answer did not wait for the second rebuild; until that one the search says that it is incomplete.
    expect(runs).toHaveLength(1);
    expect(mark()).toBe("stale");
    expect((await find("Harbour3")).incomplete).toBe(true);
    await soon(() => expect(mark()).toBeUndefined());
    await svc.state.idle();
    expect(runs).toMatchObject([{ force: true }, { force: true }]);
    for (const n of [1, 2, 3]) {
      const found = await find(`Harbour${n}`);
      expect(found.total).toBe(1);
      expect(found).not.toHaveProperty("incomplete");
      expect(found).not.toHaveProperty("index");
    }
    await nothingMore(session(), 2);
  });

  it("the same after an opening whose index was missing", async () => {
    await begin({ indexQuietMs: 2_000 });
    await add("Marsh0");
    during = async (run, pass) => {
      if (run === 1) await add(`Marsh${pass}`);
    };
    await openWithoutIndex();
    await soon(() => expect(runs[0]?.ended).toBe(true));
    await soon(() => expect(mark()).toBeUndefined());
    await svc.state.idle();
    for (const n of [0, 1, 2, 3]) expect(await find(`Marsh${n}`)).toMatchObject({ total: 1 });
    expect(await find("Marsh3")).not.toHaveProperty("incomplete");
    expect(svc.state.libraryState().index).toBeUndefined();
    await nothingMore(session(), 2);
  });

  it("FR-1098: \"Make saved pages searchable\" writes in every pass and finishes: its last page is found soon after", async () => {
    await begin({ indexQuietMs: 2_000 });
    for (const n of [1, 2, 3]) {
      const path = join(tmp, `page${n}.html`);
      await writeFile(path, `<html><head><title>Page ${n}</title></head><body><p>An older page about harbours, with bodyword${n} in its text.</p></body></html>`);
      await add(`Page ${n}`, [{ path }]);
    }
    let pages = 0;
    const gates = [gate(), gate(), gate()];
    engine.beforePage = () => gates[pages++]!.passed;
    const said: Array<{ done: number; finished: boolean; added?: number }> = [];
    svc.state.events.subscribe((e) => {
      if (e.type === "job.progress" && e.data.kind === "page-text") said.push(e.data as never);
    });
    during = async (run, pass) => {
      if (run > 1) return;
      if (pass === 1) expect((await call("POST", `/projects/${pid}/page-text`)).json).toMatchObject({ total: 3 });
      gates[pass - 1]!.open();
      await soon(() => expect(said.some((p) => p.done === pass)).toBe(true));
    };
    expect((await rebuildNow()).status).toBe(200);
    await soon(() => expect(said.at(-1)).toMatchObject({ finished: true, added: 3 }));
    expect(mark()).toBe("stale");
    await soon(() => expect(mark()).toBeUndefined());
    await svc.state.idle();
    for (const n of [1, 2, 3]) expect(await find(`bodyword${n}`)).toMatchObject({ total: 1 });
    expect(await find("bodyword3")).not.toHaveProperty("incomplete");
  }, 120_000);
});

describe("when the follow-up starts", () => {
  /** A rebuild that ended with the mark left, its follow-up waiting. */
  async function marked(over: Partial<ServiceOptions> = {}): Promise<Session> {
    await begin(over);
    instead = endsMarked(true);
    expect((await rebuildNow()).status).toBe(200);
    expect(runs).toHaveLength(1);
    expect(waiting()).toBeDefined();
    return session();
  }

  it("waits while changes go on being written, and starts once none has begun for the quiet time", async () => {
    const s = await marked();
    instead = undefined;
    for (const n of [1, 2, 3]) {
      await add(`Tide${n}`);
      fire();
      expect(waits()).toBe(NEVER); // the same time again
      expect(s.indexRebuild).toBeUndefined();
    }
    // A write that has begun and not ended counts too, however long it takes.
    s.index!.beginWrite();
    fire();
    fire();
    expect(runs).toHaveLength(1);
    s.index!.endWrite();
    fire();
    expect(runs).toHaveLength(2);
    await svc.state.idle();
    expect(mark()).toBeUndefined();
    await nothingMore(s, 2);
  });

  it("waits while another rebuild runs, and leaves the rest to that one", async () => {
    const s = await marked();
    instead = undefined;
    const held = gate();
    during = () => held.passed;
    const asked = rebuildNow();
    await soon(() => expect(s.indexRebuild).toBeDefined());
    fire();
    expect(waits()).toBe(NEVER);
    held.open();
    expect((await asked).status).toBe(200);
    await nothingMore(s, 2);
  });

  it("a mark that went meanwhile: nothing is rebuilt", async () => {
    const s = await marked();
    s.index!.db.prepare("DELETE FROM meta WHERE key = 'needsRebuild'").run();
    fire();
    await nothingMore(s, 1);
  });

  it("disturbed again and again: each wait is twice the last, 15 minutes at most; a person's rebuild begins anew", async () => {
    const s = await marked({ indexQuietMs: 100_000 });
    const seen = [waits()];
    for (let i = 0; i < 5; i++) {
      fire();
      await svc.state.idle();
      seen.push(waits());
    }
    expect(seen).toEqual([100_000, 200_000, 400_000, 800_000, 900_000, 900_000]);
    expect((await rebuildNow()).status).toBe(200);
    expect(waits()).toBe(100_000);
    instead = undefined;
    fire();
    await svc.state.idle();
    expect(mark()).toBeUndefined();
    await nothingMore(s, 8);
  });

  it("disturbed by real changes in every pass of the follow-up too: a further one leaves the index clean", async () => {
    await begin();
    during = async (run, pass) => {
      if (run <= 2) await add(`Reef${run}x${pass}`);
    };
    expect((await rebuildNow()).status).toBe(200);
    expect(waits()).toBe(NEVER);
    fire();
    await svc.state.idle();
    expect(runs).toHaveLength(2);
    expect(mark()).toBe("stale");
    expect(waits()).toBe(2 * NEVER);
    fire();
    await svc.state.idle();
    expect(mark()).toBeUndefined();
    expect(await find("Reef2x3")).toMatchObject({ total: 1 });
    await nothingMore(session(), 3);
  });

  it("a follow-up whose passes counted no write, but during which one began, was disturbed too", async () => {
    await marked();
    const quiet = endsMarked(false)!;
    instead = async (...a) => {
      await add("Between");
      return quiet(...a);
    };
    fire();
    await svc.state.idle();
    expect(runs).toHaveLength(2);
    expect(waits()).toBe(2 * NEVER);
  });

  it("the usual quiet time is 30 seconds", async () => {
    await start({ indexQuietMs: undefined } as never);
    lib = join(tmp, "Lib");
    await call("POST", "/libraries", { path: lib, name: "Lib" });
    instead = endsMarked(true);
    expect((await rebuildNow()).status).toBe(200);
    expect(waits()).toBe(30_000);
  });

  it("the waiting is no work: idle() resolves, nothing is registered, and it does not keep the service up", async () => {
    const s = await marked();
    await svc.state.idle();
    expect(svc.state.workKinds()).toEqual([]);
    expect(await svc.state.drainWork(1_000)).toBe(true);
    expect((waiting(s)!.timer as NodeJS.Timeout).hasRef()).toBe(false);
  });
});

describe("it never loops", () => {
  it.each(["a person's rebuild", "an opening"])("a mark nothing explains, after %s: exactly one automatic run, then none", async (by) => {
    await begin();
    instead = endsMarked(false);
    if (by === "an opening") {
      await openWithoutIndex();
      await svc.state.idle();
    } else expect((await rebuildNow()).status).toBe(200);
    expect(runs).toHaveLength(1);
    fire();
    await svc.state.idle();
    expect(mark()).toBe("stale");
    await nothingMore(session(), 2);
  });

  it("a rebuild that leaves the index clean is followed by nothing", async () => {
    await begin();
    expect((await rebuildNow()).status).toBe(200);
    expect(mark()).toBeUndefined();
    await nothingMore(session(), 1);
  });

  /** A library whose rebuild by hand was disturbed in all three passes, a follow-up waiting; every later run fails before it replaced the index, but those of `through`. */
  async function failing(through: number[] = []): Promise<{ s: Session; failures: unknown[] }> {
    await begin();
    during = async (run, pass) => {
      if (run === 1) await add(`Cove${pass}`);
      else if (!through.includes(run)) throw new Error("disk trouble");
    };
    expect((await rebuildNow()).status).toBe(200);
    const s = session();
    expect(svc.state.findIndexReady(s)).toBe(true);
    const failures: unknown[] = [];
    svc.state.events.subscribe((e) => {
      if (e.type === "job.progress" && e.data.ok === false) failures.push(e.data);
    });
    return { s, failures };
  }
  /** Nothing was said, and the library goes on as it was: found, and incomplete until a rebuild completes. */
  async function asItWas(s: Session, failures: unknown[]): Promise<void> {
    expect(failures).toEqual([]);
    expect(svc.state.libraryState().index).toBeUndefined();
    expect(svc.state.findIndexState(s)).toBe("ready");
    expect(await find("Cove2")).toMatchObject({ total: 1, incomplete: true });
    expect(mark()).toBe("stale");
  }

  it("a follow-up that fails before it changed anything: nothing is said, the library goes on as it was, and it is tried again twice, then no more (FR-1202)", async () => {
    const { s, failures } = await failing();
    fire();
    await svc.state.idle();
    await asItWas(s, failures);
    expect(runs).toHaveLength(2);
    expect(waits()).toBe(2 * NEVER);
    fire();
    await svc.state.idle();
    await asItWas(s, failures);
    expect(runs).toHaveLength(3);
    expect(waits()).toBe(4 * NEVER);
    fire();
    await svc.state.idle();
    await asItWas(s, failures);
    await nothingMore(s, 4);
  });

  it("a follow-up that failed quietly and whose next try goes through: the index is whole, nothing was said, none follows (FR-1202)", async () => {
    const { s, failures } = await failing([3]);
    fire();
    await svc.state.idle();
    await asItWas(s, failures);
    fire();
    await svc.state.idle();
    expect(failures).toEqual([]);
    expect(mark()).toBeUndefined();
    expect(svc.state.libraryState().index).toBeUndefined();
    const found = await find("Cove2");
    expect(found.total).toBe(1);
    expect(found).not.toHaveProperty("incomplete");
    await nothingMore(s, 3);
  });

  it("two quiet failures are tried again in one chain of follow-ups, however many disturbed ones lie between; a person's rebuild begins anew (FR-1202)", async () => {
    await begin();
    const fails: typeof instead = async (_n, _h, _r, _l, opts) => {
      opts?.onStart?.();
      throw new Error("disk trouble");
    };
    instead = endsMarked(true);
    expect((await rebuildNow()).status).toBe(200);
    const s = session();
    const next = async (how: typeof instead) => {
      instead = how;
      fire();
      await svc.state.idle();
    };
    await next(fails);
    expect(waits()).toBe(2 * NEVER);
    await next(endsMarked(true));
    expect(waits()).toBe(4 * NEVER);
    await next(fails);
    expect(waits()).toBe(900_000);
    await next(fails);
    expect(svc.state.libraryState().index).toBeUndefined();
    await nothingMore(s, 5);
    instead = endsMarked(true);
    expect((await rebuildNow()).status).toBe(200);
    expect(waits()).toBe(NEVER);
    await next(fails);
    expect(runs).toHaveLength(7);
    expect(waits()).toBe(2 * NEVER);
  });

  it("a close while a failed follow-up waits for its next try: no rebuild afterwards (FR-1202)", async () => {
    const { s } = await failing();
    fire();
    await svc.state.idle();
    expect(waits()).toBe(2 * NEVER);
    const { timer } = waiting(s)!;
    expect((await call("POST", "/libraries/close")).status).toBe(200);
    await soon(() => expect(waiting(s)).toBeUndefined());
    // Even a timer that had come due already does nothing.
    timers.get(timer)!.fn();
    expect(waiting(s)).toBeUndefined();
    await svc.state.idle();
    expect(runs.filter((r) => r.handle === s.index)).toHaveLength(2);
  });

  it("a failed follow-up's wait that began again because a change was written keeps its count (FR-1202)", async () => {
    const { s, failures } = await failing();
    fire();
    await svc.state.idle();
    expect(waits()).toBe(2 * NEVER);
    await add("Later");
    fire();
    expect(waits()).toBe(2 * NEVER);
    expect(s.indexRebuild).toBeUndefined();
    expect(runs).toHaveLength(2);
    fire();
    await svc.state.idle();
    expect(runs).toHaveLength(3);
    expect(waits()).toBe(4 * NEVER);
    fire();
    await svc.state.idle();
    expect(failures).toEqual([]);
    await nothingMore(s, 4);
  });

  it("a next try that fails once it had replaced the index is said as every failed rebuild, and not tried again (FR-1202)", async () => {
    await begin();
    during = async (run, pass) => {
      if (run === 1) await add(`Cove${pass}`);
      else if (run === 2) throw new Error("disk trouble");
      else if (pass === 1) await add(`Late${run}`);
      else throw new Error("disk trouble");
    };
    expect((await rebuildNow()).status).toBe(200);
    const s = session();
    const failures: unknown[] = [];
    svc.state.events.subscribe((e) => {
      if (e.type === "job.progress" && e.data.ok === false) failures.push(e.data);
    });
    fire();
    await svc.state.idle();
    await asItWas(s, failures);
    expect(waits()).toBe(2 * NEVER);
    fire();
    await svc.state.idle();
    expect(failures).toHaveLength(1);
    expect(svc.state.libraryState().index).toMatchObject({ state: "failed", message: NOT_REBUILT });
    expect(svc.state.findIndexState(s)).toBe("needs-rebuild");
    await nothingMore(s, 3);
  });

  it("a person's rebuild that goes through while a failed follow-up waits for its next try: the index is whole and the wait is gone (FR-1202)", async () => {
    const { s, failures } = await failing([3]);
    fire();
    await svc.state.idle();
    expect(waits()).toBe(2 * NEVER);
    const { timer } = waiting(s)!;
    expect((await rebuildNow()).status).toBe(200);
    expect(failures).toEqual([]);
    expect(mark()).toBeUndefined();
    expect(svc.state.libraryState().index).toBeUndefined();
    expect(await find("Cove2")).toMatchObject({ total: 1 });
    expect((await find("Cove2")).incomplete).toBeUndefined();
    expect(waiting(s)).toBeUndefined();
    // Even a timer that had come due already does nothing.
    timers.get(timer)!.fn();
    await nothingMore(s, 3);
  });

  it("a person's rebuild that fails while a failed follow-up waits for its next try: said, the wait is gone, and nothing is tried again (FR-1202)", async () => {
    const { s, failures } = await failing();
    fire();
    await svc.state.idle();
    expect(waits()).toBe(2 * NEVER);
    const { timer } = waiting(s)!;
    expect((await rebuildNow()).status).toBe(500);
    expect(failures).toHaveLength(1);
    expect(svc.state.libraryState().index).toMatchObject({ state: "failed", message: NOT_REBUILT });
    expect(waiting(s)).toBeUndefined();
    timers.get(timer)!.fn();
    await nothingMore(s, 3);
  });

  it("the next try comes due while a person's rebuild runs: it waits again, and that rebuild's failure ends the chain (FR-1202)", async () => {
    const g = gate();
    await begin();
    let entered = false;
    during = async (run, pass) => {
      if (run === 1) await add(`Cove${pass}`);
      else if (run === 2) throw new Error("disk trouble");
      else {
        entered = true;
        await g.passed;
        throw new Error("disk trouble");
      }
    };
    expect((await rebuildNow()).status).toBe(200);
    const s = session();
    fire();
    await svc.state.idle();
    expect(waits()).toBe(2 * NEVER);
    const asked = rebuildNow();
    await soon(() => expect(entered).toBe(true));
    fire();
    expect(waits()).toBe(2 * NEVER);
    expect(runs).toHaveLength(3);
    g.open();
    expect((await asked).status).toBe(500);
    expect(svc.state.libraryState().index).toMatchObject({ state: "failed", message: NOT_REBUILT });
    await nothingMore(s, 3);
  });

  it("a mark that went while a failed follow-up waited for its next try: nothing is rebuilt (FR-1202)", async () => {
    const { s, failures } = await failing();
    fire();
    await svc.state.idle();
    expect(waits()).toBe(2 * NEVER);
    s.index!.db.prepare("DELETE FROM meta WHERE key = 'needsRebuild'").run();
    fire();
    expect(failures).toEqual([]);
    await nothingMore(s, 2);
  });

  it("another library opened while a failed follow-up waits for its next try: no rebuild of the old one afterwards (FR-1202)", async () => {
    const { s } = await failing();
    fire();
    await svc.state.idle();
    expect(waits()).toBe(2 * NEVER);
    const { timer } = waiting(s)!;
    expect((await call("POST", "/libraries", { path: join(tmp, "Other"), name: "Other" })).status).toBe(200);
    expect(session()).not.toBe(s);
    await soon(() => expect(waiting(s)).toBeUndefined());
    timers.get(timer)!.fn();
    expect(waiting(s)).toBeUndefined();
    await svc.state.idle();
    expect(runs.filter((r) => r.handle === s.index)).toHaveLength(2);
  });

  it("a follow-up that fails once it had replaced the index is said as every failed rebuild", async () => {
    await begin();
    during = async (run, pass) => {
      if (run === 1 || pass === 1) await add(`Cove${run}x${pass}`);
      else throw new Error("disk trouble");
    };
    expect((await rebuildNow()).status).toBe(200);
    fire();
    await svc.state.idle();
    expect(svc.state.libraryState().index).toMatchObject({ state: "failed" });
    expect(svc.state.findIndexState(session())).toBe("needs-rebuild");
    await nothingMore(session(), 2);
  });

  it.each([false, true])("a rebuild that fails is said as before and not tried again by itself (during a wait: %s)", async (duringWait) => {
    await begin();
    if (duringWait) {
      instead = endsMarked(true);
      await rebuildNow();
    }
    instead = async (_n, _h, _r, _l, opts) => {
      opts?.onStart?.();
      throw new Error("disk trouble");
    };
    expect((await rebuildNow()).status).toBe(500);
    expect(svc.state.libraryState().index).toMatchObject({ state: "failed", message: NOT_REBUILT });
    await nothingMore(session(), duringWait ? 2 : 1);
  });
});

describe("nothing of it outlives the library", () => {
  let gone: (() => void) | undefined;
  const watching: Partial<ServiceOptions> = {
    watchLibraryFolder: (_root, _onChange, opts) => {
      gone = () => opts?.onAnswer?.({ kind: "gone", code: "ENOENT" } as FolderAnswer);
      return { silent: () => false, stop: () => {} };
    },
  };
  const ends: Record<string, () => Promise<unknown>> = {
    "a close": () => call("POST", "/libraries/close"),
    "a switch to another library": async () => {
      expect((await call("POST", "/libraries", { path: join(tmp, "Other"), name: "Other" })).status).toBe(200);
    },
    "a shutdown": () => svc.close(),
    "the library's folder gone": async () => {
      gone!();
      gone!();
      await svc.state.idle();
      expect(svc.state.session!.lib.mode).toBe("read-only");
    },
  };

  it.each(Object.keys(ends))("%s during the wait: no rebuild afterwards", async (why) => {
    await begin(watching);
    instead = endsMarked(true);
    expect((await rebuildNow()).status).toBe(200);
    const s = session();
    const { timer } = waiting(s)!;
    await ends[why]!();
    await soon(() => expect(waiting(s)).toBeUndefined());
    // Even a timer that had come due already does nothing.
    timers.get(timer)!.fn();
    expect(waiting(s)).toBeUndefined();
    expect(runs.filter((r) => r.handle === s.index)).toHaveLength(1);
  });

  it.each(Object.keys(ends))("%s during a rebuild, which it stops: none is waited for", async (why) => {
    await begin(watching);
    let entered = false;
    during = (_run, _pass, signal) => {
      entered = true;
      return untilStopped(signal);
    };
    await openWithoutIndex();
    await soon(() => expect(entered).toBe(true));
    const s = session();
    await ends[why]!();
    await soon(() => expect(s.indexRebuild).toBeUndefined());
    expect(waiting(s)).toBeUndefined();
    expect(runs.filter((r) => r.handle === s.index)).toHaveLength(1);
  });

  it("the service began to stop and still waits for requests, the library open: the wait ends without a rebuild", async () => {
    await begin();
    instead = endsMarked(true);
    await rebuildNow();
    const s = session();
    await svc.state.beginClosing(s);
    expect(session()).toBe(s);
    fire(s);
    await nothingMore(s, 1);
  });

  it("a library that became read-only: the wait ends without a rebuild", async () => {
    await begin();
    instead = endsMarked(true);
    await rebuildNow();
    const s = session();
    const lib = s.lib;
    s.lib = new Proxy(lib, { get: (t, k) => (k === "mode" ? "read-only" : Reflect.get(t, k, t)) });
    fire(s);
    s.lib = lib;
    await nothingMore(s, 1);
  });
});

describe("a move", () => {
  /** An opening whose rebuild is under way, held in its first pass until it is stopped. */
  async function rebuilding(over: Partial<ServiceOptions> = {}): Promise<Session> {
    await begin(over);
    await add("Ledger");
    let entered = false;
    during = (run, _pass, signal) => {
      if (run > 1) return;
      entered = true;
      return untilStopped(signal);
    };
    await openWithoutIndex();
    await soon(() => expect(entered).toBe(true));
    expect(svc.state.libraryState().index).toMatchObject({ state: "rebuilding" });
    return session();
  }
  const move = (dest = join(tmp, "Moved")) => call("POST", "/libraries/move", { dest });

  /** The library stayed open, its rebuild stopped: it is made up for by itself. */
  async function madeUpFor(s: Session): Promise<void> {
    expect(session()).toBe(s);
    expect(s.lib.mode).toBe("read-write");
    await svc.state.idle();
    expect(runs).toHaveLength(1);
    expect(waits()).toBe(NEVER);
    fire();
    await svc.state.idle();
    expect(mark()).toBeUndefined();
    expect(svc.state.libraryState().index).toBeUndefined();
    expect(svc.state.findIndexReady(s)).toBe(true);
    expect(await find("Ledger")).toMatchObject({ total: 1 });
    await nothingMore(s, 2);
  }

  it("refused because work could not be paused, after it had stopped a rebuild: the rebuild is made up for", async () => {
    const s = await rebuilding({ suspendTimeoutMs: 100 });
    const stuck = gate();
    void svc.state.startWork("held by the test", () => stuck.passed);
    const refused = await move();
    stuck.open();
    expect(refused.status).toBe(409);
    await madeUpFor(s);
  });

  it("...and when making up for it fails, an opening without an index says failed", async () => {
    const s = await rebuilding({ suspendTimeoutMs: 100 });
    const stuck = gate();
    void svc.state.startWork("held by the test", () => stuck.passed);
    const refused = await move();
    stuck.open();
    expect(refused.status).toBe(409);
    expect(session()).toBe(s);
    await svc.state.idle();
    // The move stopped the opening's rebuild, the only one so far; the library still says that it is being rebuilt.
    expect(runs).toHaveLength(1);
    expect(runs[0]!.ended).toBe(true);
    expect(svc.state.libraryState().index).toMatchObject({ state: "rebuilding", partial: true });
    expect(mark()).toBe("missing");
    expect(waits()).toBe(NEVER);
    const live = s.index!.db;
    const failed: number[] = [];
    during = (run) => {
      if (run === 1) return;
      failed.push(run);
      throw new Error("disk trouble");
    };
    const said: unknown[] = [];
    svc.state.events.subscribe((e) => {
      if (e.type === "job.progress" && e.data.kind === "index" && e.data.ok === false) said.push(e.data);
    });
    fire();
    await svc.state.idle();
    // The follow-up it was, and it failed before it had replaced the index.
    expect(failed).toEqual([2]);
    expect(s.index!.db).toBe(live);
    expect(svc.state.libraryState().index).toEqual({ state: "failed", message: NOT_REBUILT, partial: true });
    expect(said).toEqual([{ kind: "index", ok: false, error: NOT_REBUILT }]);
    expect(svc.state.findIndexState(s)).toBe("needs-rebuild");
    expect(mark()).toBe("missing");
    await nothingMore(s, 2);
  });

  it("failed before anything was switched, after it had stopped a rebuild: the rebuild is made up for", async () => {
    // The quiet time passes by itself here.
    const s = await rebuilding({ indexQuietMs: 2_000, beforeExecuteMove: () => Promise.reject(new Error("the destination went away")) });
    expect((await move()).body).toContain('"error"');
    expect(session()).toBe(s);
    await soon(() => expect(svc.state.libraryState().index).toBeUndefined());
    await svc.state.idle();
    expect(mark()).toBeUndefined();
    expect(svc.state.findIndexReady(s)).toBe(true);
    expect(await find("Ledger")).toMatchObject({ total: 1 });
    await nothingMore(s, 2);
  });

  it("stopped the rebuild between two passes, when the mark was away for a moment: made up for all the same", async () => {
    await begin({
      beforeExecuteMove: () => {
        // The copy lasts longer than the quiet time: it waits again, and still knows that a move stopped the rebuild.
        fire();
        expect(waits()).toBe(NEVER);
        return Promise.reject(new Error("the destination went away"));
      },
    });
    await add("Ledger");
    let entered = false;
    instead = async (n, h, ring, l, opts) => {
      const r = await rebuildIndexIfNeeded(h, ring, l, opts);
      if (n > 1) return r;
      expect(getMeta(h.db, "needsRebuild")).toBeUndefined();
      entered = true;
      await untilStopped(opts!.signal!);
      return r;
    };
    await openWithoutIndex();
    await soon(() => expect(entered).toBe(true));
    await move();
    await madeUpFor(session());
  });

  it("stopped a follow-up after a second disturbed rebuild: the next one waits as long as that one had", async () => {
    await begin({ beforeExecuteMove: () => Promise.reject(new Error("the destination went away")) });
    let entered = false;
    instead = async (n, ...a) => {
      if (n < 3) return endsMarked(true)!(n, ...a);
      a[3]?.onStart?.();
      entered = true;
      await untilStopped(a[3]!.signal!);
      return undefined;
    };
    expect((await rebuildNow()).status).toBe(200);
    fire();
    await svc.state.idle();
    expect(waits()).toBe(2 * NEVER);
    fire();
    await soon(() => expect(entered).toBe(true));
    expect((await move()).body).toContain('"error"');
    expect(runs).toHaveLength(3);
    expect(waits()).toBe(2 * NEVER);
    instead = undefined;
    fire();
    await svc.state.idle();
    expect(mark()).toBeUndefined();
    expect(svc.state.libraryState().index).toBeUndefined();
    await nothingMore(session(), 4);
  });

  /** A follow-up failed quietly; its next try (run 3) shows its banner and a move that then fails stops it. `then`: the runs after it. */
  async function retryStopped(then: NonNullable<typeof instead>): Promise<Session> {
    await begin({ beforeExecuteMove: () => Promise.reject(new Error("the destination went away")) });
    let entered = false;
    instead = async (n, ...a) => {
      if (n === 1) return endsMarked(true)!(n, ...a);
      if (n > 3) return then(n, ...a);
      a[3]?.onStart?.();
      if (n === 2) throw new Error("disk trouble");
      entered = true;
      await untilStopped(a[3]!.signal!);
      return undefined;
    };
    expect((await rebuildNow()).status).toBe(200);
    fire();
    await svc.state.idle();
    expect(svc.state.libraryState().index).toBeUndefined();
    expect(waits()).toBe(2 * NEVER);
    fire();
    await soon(() => expect(entered).toBe(true));
    expect((await move()).body).toContain('"error"');
    await svc.state.idle();
    expect(runs).toHaveLength(3);
    // As after any stopped run: the library still says that it is being rebuilt, and the wait is as long as it was.
    expect(svc.state.libraryState().index).toMatchObject({ state: "rebuilding" });
    expect(waits()).toBe(2 * NEVER);
    return session();
  }
  const fails: NonNullable<typeof instead> = async (_n, _h, _r, _l, opts) => {
    opts?.onStart?.();
    throw new Error("disk trouble");
  };

  it("stopped the next try of a follow-up that had failed quietly: when making up for it fails, that is said and not tried again (FR-1202)", async () => {
    const s = await retryStopped(fails);
    const said: unknown[] = [];
    svc.state.events.subscribe((e) => {
      if (e.type === "job.progress" && e.data.kind === "index" && e.data.ok === false) said.push(e.data);
    });
    fire();
    await svc.state.idle();
    expect(svc.state.libraryState().index).toMatchObject({ state: "failed", message: NOT_REBUILT });
    expect(said).toEqual([{ kind: "index", ok: false, error: NOT_REBUILT }]);
    await nothingMore(s, 4);
  });

  it("...and when the run that makes up for it ends disturbed, the count of quiet failures is still the chain's (FR-1202)", async () => {
    const s = await retryStopped((n, ...a) => (n === 4 ? endsMarked(true)!(n, ...a) : fails(n, ...a)));
    fire();
    await svc.state.idle();
    expect(runs).toHaveLength(4);
    expect(svc.state.libraryState().index).toBeUndefined();
    expect(waits()).toBe(4 * NEVER);
    // The second quiet failure of the chain: one more try.
    fire();
    await svc.state.idle();
    expect(svc.state.libraryState().index).toBeUndefined();
    expect(waits()).toBe(900_000);
    fire();
    await svc.state.idle();
    expect(svc.state.libraryState().index).toBeUndefined();
    await nothingMore(s, 6);
  });

  it("asked for the rebuild's end when it had just completed: the index counts as ready, and nothing follows", async () => {
    await begin({ beforeExecuteMove: () => Promise.reject(new Error("the destination went away")) });
    await add("Ledger");
    let entered = false;
    instead = async (_n, h, ring, l, opts) => {
      const r = await rebuildIndexIfNeeded(h, ring, l, opts);
      entered = true;
      await untilStopped(opts!.signal!).catch(() => {});
      return r;
    };
    await openWithoutIndex();
    await soon(() => expect(entered).toBe(true));
    await move();
    expect(svc.state.libraryState().index).toBeUndefined();
    expect(svc.state.findIndexReady(session())).toBe(true);
    await nothingMore(session(), 1);
  });

  it("a follow-up that fails while the index is complete as it is (a destroyed text's mark) stays silent, as at the opening", async () => {
    await begin({ beforeExecuteMove: () => Promise.reject(new Error("the destination went away")) });
    let entered = false;
    instead = async (n, h, _r, _l, opts) => {
      if (n === 1) setMeta(h.db, "needsRebuild", "destroyed-text");
      opts?.onStart?.();
      if (n > 1) throw new Error("disk trouble");
      entered = true;
      await untilStopped(opts!.signal!);
      return undefined;
    };
    await openWithoutIndex();
    await soon(() => expect(entered).toBe(true));
    await move();
    fire();
    await svc.state.idle();
    expect(svc.state.libraryState().index).toBeUndefined();
    await nothingMore(session(), 2);
  });

  it("nothing starts while a move holds the library; after it nothing runs for the library's old place", async () => {
    const reached = gate();
    const go = gate();
    onTestFinished(go.open);
    const s = await rebuilding({
      beforeExecuteMove: async () => {
        reached.open();
        await go.passed;
      },
    });
    const dest = join(tmp, "Moved");
    const moving = move(dest);
    await reached.passed;
    const { timer } = waiting(s)!;
    fire(s);
    fire(s);
    expect(waits(s)).toBe(NEVER);
    expect(s.indexRebuild).toBeUndefined();
    go.open();
    const moved = await moving;
    expect(moved.body).toContain('"done":true');
    await svc.state.idle();
    expect(existsSync(join(dest, "library.json"))).toBe(true);
    expect(session()).not.toBe(s);
    expect(waiting(s)).toBeUndefined();
    timers.get(timer)!.fn();
    expect(runs.filter((r) => r.handle === s.index)).toHaveLength(1);
    // At its new place the library's own opening rebuilt the index.
    expect(await find("Ledger")).toMatchObject({ total: 1 });
    expect(await find("Ledger")).not.toHaveProperty("incomplete");
  });
});
