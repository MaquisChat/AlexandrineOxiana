/**
 * FR-896 (a probe: tests only, nothing is repaired here). The worker client uses the index through whichever connection
 * the index handle has at that moment, outside the index sink: its row writes (worker-client.ts: `claim`, `appendFirst`,
 * `transition`, `cancelPendingJob`) are not counted in the handle's ledger and not held at the swap's gate, and
 * `resumePending` keeps the connection it began with. Each test places such a use in a rebuild pass with the rebuild's
 * own seams and asserts what should hold afterwards: the row says what the job journal says; the resumption runs its job.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Project } from "@ao/core";
import { KeyRing } from "../crypto/keys.js";
import { OPEN_GOV, addSource, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { createBulkImport, type ImportSourceAdapter, type ScanItem } from "../import/bulk/index.js";
import { appendJobRecords, readJobJournal, type JobStatus } from "../job-journal.js";
import { openLibrary } from "../library.js";
import { HttpClient } from "../lookup/index.js";
import { projectDataKey } from "../repo/repo.js";
import { openTestRepo } from "../repo/testing.js";
import { cancelPendingJob, WorkerClient, WorkerUnavailableError, type WorkerJob } from "../worker-client.js";
import { stubWorker, type StubWorker } from "../worker-testing.js";
import { getMeta, IndexHandle } from "./db.js";
import { isIndexStale, rebuildIndex, rebuildIndexIfNeeded } from "./rebuild.js";
import { createIndexSink } from "./sink.js";
import { ownTempPlace, type OwnTempPlace } from "../working-copies-testing.js";

/** A step run once a file has been read and before its reader goes on (unset: reads as they are). */
const afterRead = vi.hoisted(() => ({ step: undefined as undefined | ((path: string) => Promise<void>) }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = (async (path: unknown, o?: unknown) => {
    const data = await (real.readFile as (p: unknown, o?: unknown) => Promise<unknown>)(path, o);
    if (afterRead.step) await afterRead.step(String(path));
    return data;
  }) as typeof real.readFile;
  return { ...real, default: { ...real, readFile }, readFile };
});

let kit: Kit;
let handle: IndexHandle;
let project: Project;
/** In the library's work folder: a job reads only inside the library and writes only there. */
let files: string;
const closers: Array<() => Promise<void> | void> = [];

/** The test's own temporary place: its helper jobs' working copies lie there (decision 38 b). */
let temp: OwnTempPlace;

beforeEach(async () => {
  kit = await makeKit("ao-rebuild-jobs-");
  temp = ownTempPlace(kit.tmp);
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
  project = await makeProject(kit);
  await addSource(kit, project, { title: "Originalone" });
  files = join(kit.lib.root, ".tmp", "test-files");
  await mkdir(files, { recursive: true });
  await writeFile(join(files, "a.png"), "png");
});

afterEach(async () => {
  afterRead.step = undefined;
  vi.restoreAllMocks();
  for (const c of closers.splice(0)) await c();
  handle.close();
  temp.restore();
  await kit.close();
});

/** The stand-in worker's answer to a viewing proxy: its output written, the job done. */
const proxied = async (job: { body: { output: string } }) => {
  await mkdir(dirname(job.body.output), { recursive: true });
  await writeFile(job.body.output, "jpeg");
  return { status: "done", result: { output: job.body.output, meta: {} } };
};
const HELD = 1_000_000;
/** A worker whose jobs end by themselves, or (`held`) only once `finish` lets them. */
const worker = (held = false) => stubWorker(proxied, { closers, ...(held ? { pollsUntilDone: HELD } : {}) });
const finish = (w: StubWorker) => {
  for (const j of w.jobs.values()) j.polls = HELD;
};
/** A worker that cannot be reached: a job sent to it stays pending. */
async function unreachable(): Promise<StubWorker> {
  const w = await worker();
  await closers.pop()!();
  return w;
}
/** As the service makes it (`workerClientFor`): the client is given the index handle, not a connection. */
const client = (w: StubWorker) => new WorkerClient({ repo: kit.repo, worker: w, index: handle, pollMs: 5 });
const job = (name: string, extra: Partial<WorkerJob> = {}): WorkerJob => ({
  type: "image.proxy", input: join(files, "a.png"), output: join(files, "out", `${name}.jpg`), params: {}, ...extra,
});

/** A job left pending: its first record written while its worker could not be reached (as after a restart). */
async function pending(): Promise<string> {
  const id = randomUUID();
  await expect(client(await unreachable()).submit(project.id, job("pending", { id }))).rejects.toBeInstanceOf(WorkerUnavailableError);
  return id;
}

/** The job's state in its project's journal: the record, and what the app reads to show a job. */
const inJournal = async (id: string, p: Project = project) =>
  (await readJobJournal(kit.lib.root, kit.repo.getProject(p.id).folder, p.id, projectDataKey(kit.repo, p.id))).records.get(id)?.status;
/** The job's state in the index's `jobs` table (undefined: no row). */
const inIndex = (id: string) => (handle.db.prepare("SELECT status FROM jobs WHERE id = ?").get(id) as { status: string } | undefined)?.status;

function latch() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  return { held, release };
}

/** Resolves once a write asks the handle for its live connection while the index is closed: it then waits at the swap's gate. */
function waitsAtGate(): Promise<void> {
  const waiting = latch();
  const live = handle.withLiveDb.bind(handle);
  vi.spyOn(handle, "withLiveDb").mockImplementation((step) => {
    if (!handle.isOpen) waiting.release();
    return live(step);
  });
  return waiting.held;
}

type Moment = "walk" | "beforeRename" | "afterClose";

/**
 * One forced rebuild, as the service makes one, with `write` begun at `moment` of its first pass. "walk": begun once
 * the walk has read the job journals (its first progress call), ended before the swap; "beforeRename": between the walk
 * and the swap; "afterClose": while the index is closed for the swap (the pass goes on once the write has ended, or
 * waits at the swap's gate, which no write of the client does as the code stands).
 * Returns what the index says of itself afterwards (for the message of a failed assertion; never asserted).
 */
async function rebuildWith(moment: Moment, write: () => Promise<unknown>): Promise<string> {
  let passes = 0;
  let begun: Promise<unknown> | undefined;
  const once = () => {
    if (!begun) {
      expect(handle.isOpen).toBe(moment !== "afterClose"); // the placement
      begun = write();
    }
    return begun;
  };
  const atGate = moment === "afterClose" ? waitsAtGate() : undefined;
  await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
    force: true,
    onProgress: (done) => {
      if (moment === "walk" && done === 0) once().catch(() => {}); // awaited (and thrown) at beforeRename
    },
    rebuild: {
      beforeRename: async () => {
        passes++;
        if (moment !== "afterClose") await once();
      },
      afterClose: async () => {
        if (atGate) await Promise.race([once(), atGate]);
      },
    },
  });
  await begun;
  return `${passes} pass(es); mark: ${getMeta(handle.db, "needsRebuild") ?? "none"}; counts as stale: ${await isIndexStale(kit.lib.root, handle.db, kit.ring)}`;
}

interface Write {
  /** Makes the write, to its end, and gives the job's id. */
  write: () => Promise<string>;
  /** What the job journal says of the job afterwards. */
  status: JobStatus;
}

/** One case for each place the client writes a row, by what leads to it. */
const writes: Array<[string, () => Promise<Write>]> = [
  // `transition`: queued, running, done.
  ["a job run from start to end", async () => {
    const c = client(await worker());
    return { status: "done", write: async () => (await c.submit(project.id, job("whole"))).id };
  }],
  // `transition` as a change of state: the walk has read the job as running.
  ["the end of a job that was running", async () => {
    const w = await worker(true);
    const id = randomUUID();
    const polled = latch();
    const ended = client(w).submit(project.id, job("running", { id, onProgress: polled.release }));
    ended.catch(() => {}); // awaited (and thrown) in `write`
    await Promise.race([polled.held, ended]);
    return { status: "done", write: async () => {
      finish(w);
      await ended;
      return id;
    } };
  }],
  // `claim` (then `transition`).
  ["a pending job run again", async () => {
    const id = await pending();
    const c = client(await worker());
    return { status: "done", write: async () => {
      expect((await c.resumePending()).map((r) => r.error)).toEqual([undefined]);
      return id;
    } };
  }],
  // `cancelPendingJob`.
  ["a pending job cancelled", async () => {
    const id = await pending();
    return { status: "cancelled", write: async () => {
      expect(await cancelPendingJob(kit.repo, project.id, id, handle)).toBe(true);
      return id;
    } };
  }],
  // `appendFirst`.
  ["the first record of a job under an id its caller chose", async () => {
    const c = client(await unreachable());
    const id = randomUUID();
    return { status: "queued", write: async () => {
      await expect(c.submit(project.id, job("chosen", { id }))).rejects.toBeInstanceOf(WorkerUnavailableError);
      return id;
    } };
  }],
];

const moments = [
  ["between the walk and the swap", "beforeRename"],
  ["while the index is closed for the swap", "afterClose"],
] as const;

describe.each(moments)("FR-896: a job row written %s", (_when, moment) => {
  it.each(writes)("%s: the row says what the journal says after the swap", async (_what, arrange) => {
    const { write, status } = await arrange();
    let id = "";
    let then = "";
    const said = await rebuildWith(moment, async () => {
      id = await write();
      then = handle.isOpen ? `row as the write ended: ${inIndex(id) ?? "none"}` : "index closed as the write ended";
    });
    expect(await inJournal(id)).toBe(status);
    expect(inIndex(id), `${then}; ${said}`).toBe(status);
  });
});

describe("FR-896: a job row written while the pass walks the folders", () => {
  it("a job run from start to end: the row says what the journal says after the swap", async () => {
    const c = client(await worker());
    let id = "";
    let then = "";
    const said = await rebuildWith("walk", async () => {
      id = (await c.submit(project.id, job("walked"))).id;
      then = `row as the write ended: ${inIndex(id) ?? "none"}`;
    });
    expect(await inJournal(id)).toBe("done");
    expect(inIndex(id), `${then}; ${said}`).toBe("done");
  });
});

describe("FR-896: what holds as the code stands", () => {
  it.each(writes)("%s while the index is closed for the swap: nothing fails, and the journal has it", async (_what, arrange) => {
    const { write, status } = await arrange();
    let id = "";
    await rebuildWith("afterClose", async () => { id = await write(); });
    expect(await inJournal(id)).toBe(status);
  });

  // The reload of an unlocked encrypted project that follows every swap reads its job journal again.
  it.each(moments)("a job of an unlocked encrypted project run %s: the row says what the journal says after the swap", async (_when, moment) => {
    const sealed = await makeProject(kit, undefined, true);
    const c = client(await worker());
    let id = "";
    const said = await rebuildWith(moment, async () => { id = (await c.submit(sealed.id, job("sealed"))).id; });
    expect(await inJournal(id, sealed)).toBe("done");
    expect(inIndex(id), said).toBe("done");
  });

  it("after a pass during which a job ran, the next resumption of pending jobs leaves its row as the journal has it", async () => {
    const c = client(await worker());
    let id = "";
    await rebuildWith("beforeRename", async () => { id = (await c.submit(project.id, job("later"))).id; });
    expect(await c.resumePending()).toEqual([]);
    expect(inIndex(id)).toBe("done");
  });

  it("a resumption of pending jobs begun while the index is closed for the swap runs the pending job, a locked project listed too", async () => {
    await kit.repo.lockProject((await makeProject(kit, undefined, true)).id);
    const id = await pending();
    const c = client(await worker());
    await rebuildWith("afterClose", async () => { expect((await c.resumePending()).map((r) => r.error)).toEqual([undefined]); });
    expect(await inJournal(id)).toBe("done");
  });
});

describe("FR-896: the connection a resumption of pending jobs begins with", () => {
  it("a swap that closes it does not stop the resumption: the pending job still runs", async () => {
    const sealed = await makeProject(kit, undefined, true);
    await kit.repo.lockProject(sealed.id);
    // The locked project is reached after one whose journal is read from the folder: the swap can come between.
    expect(kit.repo.listProjects().map((p) => p.id)).toEqual([project.id, sealed.id]);
    const id = await pending();
    const c = client(await worker());
    const list = kit.repo.listProjects.bind(kit.repo);
    let listing: (() => void) | undefined;
    let openAtListing: boolean | undefined;
    vi.spyOn(kit.repo, "listProjects").mockImplementation(() => {
      if (listing) {
        openAtListing ??= handle.isOpen;
        listing();
      }
      return list();
    });
    let resumed: Promise<string> | undefined;
    await rebuildWith("beforeRename", async () => {
      // The pass is held here until the resumption lists the projects: it has taken its connection by then.
      const listed = new Promise<void>((resolve) => { listing = resolve; });
      resumed = c.resumePending().then(() => "resumed", (err: unknown) => `failed: ${err instanceof Error ? err.message : String(err)}`);
      await Promise.race([listed, resumed]);
    });
    expect(openAtListing).toBe(true);
    expect(await resumed).toBe("resumed");
    expect(await inJournal(id)).toBe("done");
  });
});

describe("FR-896: the refresh after the swap", () => {
  it("a job run while the index is closed for a swap that then fails: the reopened index's row says what the journal says", async () => {
    const c = client(await worker());
    let id = "";
    await expect(rebuildIndex(handle, kit.ring, kit.lib, undefined, {
      afterClose: async () => {
        id = (await c.submit(project.id, job("failed"))).id;
        throw new Error("simulated rename failure");
      },
    })).rejects.toThrow("simulated rename failure");
    expect(await inJournal(id)).toBe("done");
    expect(inIndex(id)).toBe("done");
  });

  // Rules out counting the client's row writes as index writes: each job step during a pass would then cost a pass.
  it("a job run between the walk and the swap costs no further pass", async () => {
    const c = client(await worker());
    let passes = 0;
    let id = "";
    await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: {
        beforeRename: async () => {
          passes++;
          if (passes === 1) id = (await c.submit(project.id, job("counted"))).id;
        },
      },
    });
    expect(await inJournal(id)).toBe("done");
    expect(passes).toBe(1);
    expect(getMeta(handle.db, "needsRebuild")).toBeUndefined();
    expect(await isIndexStale(kit.lib.root, handle.db, kit.ring)).toBe(false);
  });

  // A smoke test: the job races the refresh with no seam between them, so it does not pin their order.
  it("a job run as the pass refreshes its rows after the swap: the row ends as the journal", async () => {
    const c = client(await worker());
    let running: Promise<{ id: string }> | undefined;
    await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, {
      force: true,
      rebuild: { afterSwap: () => { running ??= c.submit(project.id, job("after")); } },
    });
    const { id } = await running!;
    expect(await inJournal(id)).toBe("done");
    expect(inIndex(id)).toBe("done");
  });

  it("a plain project whose job journal cannot be read: the pass still ends, its journal reported once", async () => {
    const { id } = await client(await worker()).submit(project.id, job("kept"));
    const other = await makeProject(kit);
    const rel = kit.repo.getProject(other.id).folder;
    await mkdir(join(kit.lib.root, rel, "jobs", "journal.jsonl"), { recursive: true });
    const result = await rebuildIndexIfNeeded(handle, kit.ring, kit.lib, { force: true });
    expect(result?.errors.filter((e) => e.folder === `${rel}/jobs/journal.jsonl`)).toHaveLength(1);
    expect(await inJournal(id)).toBe("done");
    expect(inIndex(id)).toBe("done");
  });
});

describe("FR-896: each plain project's rows, rebuilt in its journal's turn", () => {
  it("a swap that fails once the index is reopened: the row of a job run while it was closed says what the journal says", async () => {
    const c = client(await worker());
    let id = "";
    await expect(rebuildIndex(handle, kit.ring, kit.lib, undefined, {
      afterClose: async () => { id = (await c.submit(project.id, job("reopened"))).id; },
      afterSwap: () => { throw new Error("simulated failure after the reopen"); },
    })).rejects.toThrow("simulated failure after the reopen");
    expect(handle.isOpen).toBe(true);
    expect(await inJournal(id)).toBe("done");
    expect(inIndex(id)).toBe("done");
  });

  it("every plain project's row: an encrypted project and an unreadable journal listed before them end nothing", async () => {
    const locked = await makeProject(kit, undefined, true, "Alocked");
    const sealed = await makeProject(kit, undefined, true, "Bsealed");
    const broken = await makeProject(kit, undefined, false, "Cbroken");
    const first = await makeProject(kit, undefined, false, "Dplain");
    const second = await makeProject(kit, undefined, false, "Eplain");
    const folders = [locked, sealed, broken, first, second].map((p) => kit.repo.getProject(p.id).folder);
    expect([...folders].sort()).toEqual(folders); // the order the refresh lists them in
    await kit.repo.lockProject(locked.id);
    await mkdir(join(kit.lib.root, folders[2]!, "jobs", "journal.jsonl"), { recursive: true });
    const c = client(await worker());
    const ran: Array<[Project, string]> = [];
    await rebuildIndex(handle, kit.ring, kit.lib, undefined, {
      afterClose: async () => {
        for (const p of [sealed, first, second]) ran.push([p, (await c.submit(p.id, job(`each-${ran.length}`))).id]);
      },
    });
    expect(ran).toHaveLength(3);
    for (const [p, id] of ran) {
      expect(await inJournal(id, p)).toBe("done");
      expect(inIndex(id)).toBe("done");
    }
  });

  it("a job step that comes while the refresh reads its journal waits for the refresh's turn: the row ends as the journal", async () => {
    const c = client(await worker());
    const journal = join(kit.lib.root, kit.repo.getProject(project.id).folder, "jobs", "journal.jsonl");
    await c.submit(project.id, job("first")); // the journal exists
    let armed = false;
    let during: Promise<{ id: string }> | undefined;
    afterRead.step = async (path) => {
      if (!armed || path !== journal) return;
      armed = false;
      during = c.submit(project.id, job("during"));
      // Held in the turn, the step cannot end; read outside it, the step ends and the refresh then writes an older read.
      await Promise.race([during.catch(() => undefined), new Promise((r) => setTimeout(r, 1000))]);
    };
    await rebuildIndex(handle, kit.ring, kit.lib, undefined, { afterSwap: () => { armed = true; } });
    afterRead.step = undefined;
    expect(during).toBeDefined();
    const { id } = await during!;
    expect(await inJournal(id)).toBe("done");
    expect(inIndex(id)).toBe("done");
  });

  // FR-973 announces the load of the unlocked encrypted projects around the end of the swap, and an import into one
  // waits for that load. The plain projects' rows are refreshed once the announcement has ended.
  it("an import into an unlocked encrypted project does not wait for the plain projects' journals: it ends while the refresh still reads one", async () => {
    const gov = "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: required\ncaptureMethods: [manual_upload, refman_import, zotero_import]\nprocessing:\n  metadata_lookup: []\n";
    const sealed = await makeProject(kit, gov, true);
    const rel = kit.repo.getProject(project.id).folder;
    const now = new Date().toISOString();
    await appendJobRecords(kit.lib.root, rel, null, [{ v: 1, id: "job-plain", projectId: project.id, kind: "image.proxy", status: "done", createdAt: now, updatedAt: now }]);
    const journal = join(kit.lib.root, rel, "jobs", "journal.jsonl");
    const agent = new MockAgent();
    agent.disableNetConnect();
    closers.push(() => agent.close());
    const bulk = createBulkImport({ repo: kit.repo, http: new HttpClient({ libraryRoot: kit.lib.root, dispatcher: agent, sleep: async () => {}, maxRetries: 0 }), index: handle });
    const references: ImportSourceAdapter = {
      kind: "csl-json",
      location: "synthetic",
      async *scan(): AsyncGenerator<ScanItem> {
        for (const n of [1, 2]) {
          yield { key: `item-${n}`, files: [], referenceMetadata: { type: "article-journal", title: { variants: [{ lang: "en", kind: "original", value: `Synthetic record ${n}` }] }, identifiers: { doi: `10.5555/fr896.${n}` } } };
        }
      },
    };
    const reading = latch();
    const read = latch();
    let armed = false;
    let held = false;
    afterRead.step = async (path) => {
      if (!armed || path !== journal) return;
      armed = false;
      held = true;
      reading.release();
      await read.held;
    };
    const rebuilt = rebuildIndex(handle, kit.ring, kit.lib, undefined, { afterSwap: () => { armed = true; } });
    rebuilt.catch(() => {}); // awaited (and thrown) below
    await Promise.race([reading.held, rebuilt]);
    expect(held).toBe(true); // the refresh has read the plain project's journal and is held there
    const imported = bulk.startBatch(sealed.id, references, { duplicates: "skip" }).then((batch) => batch.done);
    imported.catch(() => {}); // awaited (and thrown) below
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<string>((resolve) => { timer = setTimeout(() => resolve("the import still waits after 10 s"), 10_000); });
    const ended = await Promise.race([imported, waited]).catch((err: unknown) => err);
    clearTimeout(timer);
    read.release();
    await rebuilt;
    await imported;
    expect(ended).toMatchObject({ state: "finished", counts: { needsReview: 2, failed: 0 } });
  });

  it("a pass made dirty by a counted write: the row of a job run while the index was closed says what the journal says", async () => {
    const c = client(await worker());
    let id = "";
    const result = await rebuildIndex(handle, kit.ring, kit.lib, undefined, {
      afterClose: async () => {
        handle.beginWrite();
        handle.endWrite();
        id = (await c.submit(project.id, job("dirty"))).id;
      },
    });
    expect(result.dirty).toBe(true);
    expect(await inJournal(id)).toBe("done");
    expect(inIndex(id)).toBe("done");
  });

  it("a plain project whose record is damaged while the library is open: the row of a job run while the index was closed says what the journal says", async () => {
    const c = client(await worker());
    await writeFile(join(kit.lib.root, kit.repo.getProject(project.id).folder, "project.json"), "not a project record\n");
    let id = "";
    await rebuildIndex(handle, kit.ring, kit.lib, undefined, {
      afterClose: async () => { id = (await c.submit(project.id, job("held"))).id; },
    });
    expect(await inJournal(id)).toBe("done");
    expect(inIndex(id)).toBe("done");
  });

  it("a folder the opening left out and repaired while open (FR-803): no job row of it after a rebuild", async () => {
    const left = await makeProject(kit, OPEN_GOV, false, "Damaged");
    const rel = kit.repo.getProject(left.id).folder;
    const now = new Date().toISOString();
    await appendJobRecords(kit.lib.root, rel, null, [{ v: 1, id: "job-left-out", projectId: left.id, kind: "image.proxy", status: "done", createdAt: now, updatedAt: now }]);
    const record = join(kit.lib.root, rel, "project.json");
    const intact = await readFile(record);
    await writeFile(record, "not a project record\n");
    await kit.lib.close();
    const lib = await openLibrary(kit.lib.root, {
      clock: () => new Date(), deviceId: "dev-B", hostname: "host-B", pid: process.pid, isPidAlive: () => true,
      appConfigDir: join(kit.tmp, "config"), settleMs: 0, setInterval: () => ({}), clearInterval: () => {},
    });
    onTestFinished(() => lib.close());
    const ring = new KeyRing();
    onTestFinished(() => ring.clear());
    kit.repo = await openTestRepo(lib, ring, { tz: "UTC", scryptN: 2 ** 10 });
    await writeFile(record, intact);
    await rebuildIndex(handle, ring, lib);
    expect(handle.db.prepare("SELECT id FROM jobs WHERE project_id = ?").all(left.id)).toEqual([]);
  });
});
