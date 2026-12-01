/**
 * FR-781 (R711; R30, R50): once an encrypted project is locked, nothing of its imports stays in the service's memory —
 * neither the dry runs remembered for it (`lastScans`: each kept under the source's location and the approved folders
 * and files, paths that can carry titles and people's names) nor a batch of it left paused (its run, holding the
 * source's location, the files' paths and the batch's secret, waited in memory until resumed). Both go at the lock, by
 * the project's lock stop (FR-769, `Repo.lockStopOf`); another project's are untouched; a project that is not encrypted
 * has nothing to lock and keeps both. After the unlock: a scan must be asked again (a start without one goes by the
 * existing rule, R436 b: no check of the room, the per-file check protects), and the paused batch is still paused and
 * resumes from its record.
 *
 * What is remembered is read through the engine's test seam `rememberedScanKeysOf` (R47: honoured only when NODE_ENV is
 * "test"); a run kept in memory is read through the service's own registry of running batches (`session.batches`).
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { bulkSpaceSeams, deviceDeps, folderAdapter, rememberedScanKeysOf, type BatchHandle, type Deps, type ImportSourceAdapter } from "@ao/library";
import { buildPdf } from "../../../tests/fixtures/generate.mjs";
import { findBatch, type BatchRecord } from "../../../packages/library/src/import/bulk/batch.js";
import { createService, type LibraryService } from "./server.js";

const TOKEN = "ui-token-0123456789abcdefghijklmnopqrstuvwxyz";
const auth = { authorization: `Bearer ${TOKEN}` };
const PASS = "correct horse battery staple";
// No lookups: nothing here is asked of the network.
const GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
captureMethods: [manual_upload]
processing:
  metadata_lookup: []
`;

let tmp: string;
let deps: Deps;
let svc: LibraryService;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-lock-import-memory-"));
  deps = { ...deviceDeps(join(tmp, "config")), settleMs: 0 };
  svc = await createService({ token: TOKEN, deps, logStream: new Writable({ write: (_c, _e, cb) => cb() }), worker: null });
});
afterEach(async () => {
  delete bulkSpaceSeams.freeSpace;
  delete bulkSpaceSeams.minMargin;
  delete bulkSpaceSeams.fileMargin;
  await svc?.close();
  await rm(tmp, { recursive: true, force: true });
});

async function call(r: { method?: "GET" | "POST"; url: string; body?: unknown }) {
  const res = await svc.app.inject({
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

async function library(): Promise<void> {
  expect((await call({ method: "POST", url: "/libraries", body: { path: join(tmp, "Lib"), name: "Lib" } })).status).toBe(200);
}

async function project(name: string, encrypted: boolean): Promise<string> {
  const p = await call({ method: "POST", url: "/projects", body: { name, governanceYaml: GOV, ...(encrypted ? { encryption: { enabled: true, passphrase: PASS } } : {}) } });
  expect(p.status, p.body).toBe(200);
  return p.json.project.id as string;
}

const lock = async (pid: string) => expect((await call({ method: "POST", url: `/projects/${pid}/lock` })).status).toBe(200);
const unlock = async (pid: string) => expect((await call({ method: "POST", url: `/projects/${pid}/unlock`, body: { secret: PASS } })).status).toBe(200);

/**
 * A folder of `n` papers whose name and files carry a person's name, and, outside it, a folder and a file approved for
 * the import (as the wizard sends them): what a remembered scan is kept under.
 */
async function papers(name: string, n: number, padBytes = 0): Promise<{ dir: string; approveOutside: { folders: string[]; files: string[] } }> {
  const dir = join(tmp, `${name} interviews`);
  await mkdir(dir, { recursive: true });
  for (let i = 0; i < n; i++) {
    const pdf = await buildPdf({ title: `${name} interview ${i}`, author: "A. Author", lines: [`interview ${i}`] });
    await writeFile(join(dir, `${name}-interview-${i}.pdf`), i === 0 && padBytes ? Buffer.concat([pdf, Buffer.alloc(padBytes, 7)]) : pdf);
  }
  const outside = join(tmp, `${name} consent forms`);
  await mkdir(outside, { recursive: true });
  const file = join(tmp, `${name} field notes.pdf`);
  await writeFile(file, await buildPdf({ title: `${name} field notes` }));
  return { dir, approveOutside: { folders: [outside], files: [file] } };
}

async function dryRun(pid: string, src: { dir: string; approveOutside: { folders: string[]; files: string[] } }) {
  return call({ method: "POST", url: `/projects/${pid}/import/dry-run`, body: { adapter: { kind: "folder", path: src.dir }, approveOutside: src.approveOutside } });
}

async function listed(pid: string, batchId: string): Promise<string | undefined> {
  const r = await call({ url: `/projects/${pid}/imports` });
  expect(r.status, r.body).toBe(200);
  return (r.json.batches as Array<{ batchId: string; state: string }>).find((b) => b.batchId === batchId)?.state;
}

async function sourceCount(pid: string): Promise<number> {
  const r = await call({ url: `/projects/${pid}/sources?limit=500` });
  expect(r.status, r.body).toBe(200);
  return (r.json.items as unknown[]).length;
}

function nextEvent(pred: (e: { type: string; data: any }) => boolean): Promise<{ type: string; data: any }> {
  return new Promise((resolve) => {
    const off = svc.state.events.subscribe((e) => {
      if (pred(e as { type: string; data: any })) {
        off();
        resolve(e as { type: string; data: any });
      }
    });
  });
}
/** The batch's last word: its first `import.progress` event that is not "running" (the service has let it go by then). */
const batchEnd = (batchId: string) => nextEvent((e) => e.type === "import.progress" && e.data.batchId === batchId && e.data.state !== "running");

/**
 * Starts a folder batch of `pid` already paused (as the wizard's Pause does, before its first item is done), followed by
 * the service as the start route follows it, and waits until its run rests at its pause: its paused record saved, and
 * the run's own continuation (no I/O) run up to the point where it waits to be resumed.
 */
async function pausedBatch(pid: string, src: { dir: string; approveOutside: { folders: string[]; files: string[] } }): Promise<BatchHandle> {
  const s = svc.state.session!;
  const repo = s.repo as unknown as { mutate: (...a: unknown[]) => Promise<unknown> };
  const h = await s.bulk!.startBatch(pid, folderAdapter(src.dir), { approveOutside: src.approveOutside });
  h.pause();
  // The paused record's save is the run's next save of its record (its first was made before the start returned).
  const own = Object.hasOwn(repo, "mutate");
  const orig = repo.mutate;
  let saved!: () => void;
  const pausedSaved = new Promise<void>((r) => (saved = r));
  repo.mutate = function (this: unknown, ...a: unknown[]) {
    const p = orig.apply(this, a);
    if ((a[3] as { op?: string } | undefined)?.op === "import.batch.save" && a[0] === pid) void p.then(() => saved(), () => saved());
    return p;
  };
  const restore = () => {
    if (own) repo.mutate = orig;
    else delete (repo as { mutate?: unknown }).mutate;
  };
  onTestFinished(restore);
  svc.state.followBatch(s, pid, h);
  await pausedSaved;
  restore();
  await new Promise<void>((r) => setImmediate(r));
  expect(await listed(pid, h.batchId)).toBe("paused");
  expect(s.batches.has(h.batchId)).toBe(true);
  return h;
}

/**
 * R716 M1, M2: a folder's adapter whose scan, once it has yielded every item (the folder fully read), waits at a gate
 * before it ends: the dry run's next step is to remember the scan. Released when the test ends.
 */
function heldAtScanEnd(dir: string): { adapter: ImportSourceAdapter; ended: Promise<void>; release: () => void } {
  const inner = folderAdapter(dir);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let end!: () => void;
  const ended = new Promise<void>((r) => (end = r));
  onTestFinished(() => release());
  return {
    adapter: {
      ...inner,
      async *scan(signal, ctx) {
        yield* inner.scan(signal, ctx);
        end();
        await gate;
      },
    },
    ended,
    release,
  };
}

describe("FR-781: at an encrypted project's lock, the import's remembered dry runs of it are dropped", () => {
  it("the scans of the locked project go, with its location and approved paths; another project's stay", async () => {
    await library();
    const a = await project("Sealed A", true);
    const b = await project("Sealed B", true);
    const srcA = await papers("Maria Lopez", 2);
    const srcB = await papers("Jon Bakker", 2);
    expect((await dryRun(a, srcA)).status).toBe(200);
    expect((await dryRun(b, srcB)).status).toBe(200);
    const keysA = rememberedScanKeysOf(a);
    const keysB = rememberedScanKeysOf(b);
    // What is kept is identifying: the folder and the approved paths, in plain words.
    expect(keysA).toHaveLength(1);
    expect(keysA[0]).toContain(srcA.dir);
    expect(keysA[0]).toContain(srcA.approveOutside.folders[0]);
    expect(keysA[0]).toContain(srcA.approveOutside.files[0]);
    expect(keysB).toHaveLength(1);

    await lock(a);
    expect(rememberedScanKeysOf(a)).toEqual([]);
    expect(rememberedScanKeysOf(b)).toEqual(keysB);
    // Nothing comes back with the unlock.
    await unlock(a);
    expect(rememberedScanKeysOf(a)).toEqual([]);
  });

  // R716 M1: renamed (it was "a dry run whose scan ended just before the lock remembers nothing of it, …"): its scan is
  // remembered before the lock, so what it shows is the lock's purge of a scan in flight; the late store is the next test.
  it("a dry run locked while it asks for the free room (its scan already remembered) is refused as locked and keeps nothing", async () => {
    await library();
    const a = await project("Sealed A", true);
    const srcA = await papers("Maria Lopez", 2);
    // The free room is asked after the scan is remembered: held there, the lock lands.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let asked!: () => void;
    const atGate = new Promise<void>((r) => (asked = r));
    bulkSpaceSeams.freeSpace = async () => {
      asked();
      await gate;
      return 100e9;
    };
    onTestFinished(() => release());
    const pending = dryRun(a, srcA);
    await atGate;
    await lock(a);
    release();
    const r = await pending;
    expect(r.status, r.body).toBe(423);
    expect(r.json.error.reason).toBe("The project is locked. Unlock it, then try again.");
    expect(rememberedScanKeysOf(a)).toEqual([]);
  });

  it("R716 M1: a dry run whose scan ends, then is held until after the lock, BEFORE it is remembered: nothing of it is remembered, and it is refused as locked", async () => {
    await library();
    const a = await project("Sealed A", true);
    const srcA = await papers("Maria Lopez", 2);
    const held = heldAtScanEnd(srcA.dir);
    const pending = svc.state.session!.bulk!.dryRun(a, held.adapter, { approveOutside: srcA.approveOutside }).then(
      () => undefined,
      (e: unknown) => e,
    );
    await held.ended;
    await lock(a);
    held.release();
    expect(await pending).toMatchObject({ name: "BatchRefusedError", kind: "locked", reason: "The project is locked. Unlock it, then try again." });
    expect(rememberedScanKeysOf(a)).toEqual([]);
  });

  /** Project A's 1.5 MB of papers, on a disk with 2 MB free and a margin of 1 MB: the scan says they do not fit (each file does). */
  async function tightScan(): Promise<{ a: string; srcA: Awaited<ReturnType<typeof papers>>; first: { status: number; json: any; body: string } }> {
    await library();
    const a = await project("Sealed A", true);
    const srcA = await papers("Maria Lopez", 2, 1_500_000);
    bulkSpaceSeams.freeSpace = async () => 2e6;
    bulkSpaceSeams.minMargin = 1e6;
    bulkSpaceSeams.fileMargin = 0;
    const first = await dryRun(a, srcA);
    expect(first.status, first.body).toBe(200);
    expect(first.json.spaceWarning).toMatch(/^This import needs about /u);
    return { a, srcA, first };
  }
  const startOf = (pid: string, src: Awaited<ReturnType<typeof papers>>) =>
    call({ method: "POST", url: `/projects/${pid}/import`, body: { adapter: { kind: "folder", path: src.dir }, options: { approveOutside: src.approveOutside } } });

  it("after the unlock, a Start from the wizard's earlier preview is not checked against the forgotten scan: it goes by the rule for none (R436 b)", async () => {
    const { a, srcA } = await tightScan();
    await lock(a);
    await unlock(a);
    const start = await startOf(a, srcA);
    expect(start.status, start.body).toBe(200);
    const batchId = start.json.batchId as string;
    expect((await batchEnd(batchId)).data.state).toBe("finished");
    expect(await sourceCount(a)).toBe(2);
  });

  it("after the unlock, the preview asked again says the same and is remembered again; the next Start goes by it", async () => {
    const { a, srcA, first } = await tightScan();
    await lock(a);
    await unlock(a);
    const again = await dryRun(a, srcA);
    expect(again.status, again.body).toBe(200);
    expect(again.json).toEqual(first.json);
    expect(rememberedScanKeysOf(a)).toHaveLength(1);
    const refused = await startOf(a, srcA);
    expect(refused.status, refused.body).toBe(400);
    expect(refused.json.error.message).toBe(first.json.spaceWarning);
  });
});

describe("FR-781: at an encrypted project's lock, a paused batch of it is let go", () => {
  it(
    "the paused run ends at the lock, left paused on disk; another project's paused run is untouched; after the unlock it resumes from its record",
    async () => {
      await library();
      const a = await project("Sealed A", true);
      const b = await project("Sealed B", true);
      const srcA = await papers("Maria Lopez", 3);
      const srcB = await papers("Jon Bakker", 3);
      const hA = await pausedBatch(a, srcA);
      const hB = await pausedBatch(b, srcB);
      const s = svc.state.session!;

      const endA = batchEnd(hA.batchId);
      await lock(a);
      const r = await hA.done;
      expect(r.state).toBe("paused");
      expect((await endA).data.state).toBe("paused");
      // Nothing of the locked project's batch is kept by the service.
      expect(s.batches.has(hA.batchId)).toBe(false);
      // The other project's paused run is still held, paused, and resumes in place.
      expect(s.batches.get(hB.batchId)?.handle).toBe(hB);
      expect(await listed(b, hB.batchId)).toBe("paused");
      const endB = batchEnd(hB.batchId);
      expect((await call({ method: "POST", url: `/imports/${hB.batchId}/resume` })).status).toBe(200);
      expect((await endB).data.state).toBe("finished");
      expect(await sourceCount(b)).toBe(3);

      // After the unlock: still paused (as a suspend leaves it), resumed from its record, finished, each item once.
      await unlock(a);
      expect(await listed(a, hA.batchId)).toBe("paused");
      const resumedEnd = batchEnd(hA.batchId);
      expect((await call({ method: "POST", url: `/imports/${hA.batchId}/resume` })).status).toBe(200);
      expect((await resumedEnd).data.state).toBe("finished");
      expect(await sourceCount(a)).toBe(3);
      const report = (await call({ url: `/imports/${hA.batchId}/report` })).json;
      expect(report.state).toBe("finished");
      expect(report.counts.failed).toBe(0);
    },
    30_000,
  );
});

describe("FR-781: a project that is not encrypted has nothing to lock", () => {
  it("its remembered scans and its paused run stay; the run resumes in place", async () => {
    await library();
    const c = await project("Open C", false);
    const srcC = await papers("Ana Silva", 3);
    expect((await dryRun(c, srcC)).status).toBe(200);
    const keysC = rememberedScanKeysOf(c);
    expect(keysC).toHaveLength(1);
    const h = await pausedBatch(c, srcC);

    const lr = await call({ method: "POST", url: `/projects/${c}/lock` });
    expect(lr.status).toBe(200);
    expect(lr.json).toEqual({ unlocked: false });
    expect(rememberedScanKeysOf(c)).toEqual(keysC);
    expect(svc.state.session!.batches.get(h.batchId)?.handle).toBe(h);
    expect(await listed(c, h.batchId)).toBe("paused");
    const end = batchEnd(h.batchId);
    expect((await call({ method: "POST", url: `/imports/${h.batchId}/resume` })).status).toBe(200);
    expect((await end).data.state).toBe("finished");
    expect(await sourceCount(c)).toBe(3);
  });
});

/**
 * R715 (FR-781): a close of the library is at least a lock of every project in it. At a close (the researcher's Close,
 * an open of another library, a move, the service's end — all through `closeLibrary`), every dry run remembered for a
 * project of that library goes, encrypted or not; a paused batch is let go as every batch is at a close (suspended,
 * left paused on disk). After the library is opened again, the scan must be asked again, as after an unlock.
 */
describe("R715: at a close of the library, its projects' remembered dry runs are dropped", () => {
  const tight = () => {
    bulkSpaceSeams.freeSpace = async () => 2e6;
    bulkSpaceSeams.minMargin = 1e6;
    bulkSpaceSeams.fileMargin = 0;
  };
  const startOf = (pid: string, src: Awaited<ReturnType<typeof papers>>) =>
    call({ method: "POST", url: `/projects/${pid}/import`, body: { adapter: { kind: "folder", path: src.dir }, options: { approveOutside: src.approveOutside } } });

  it("Close: nothing of the library's projects is remembered; a paused batch stays paused; reopened, a Start goes by the rule for none", async () => {
    await library();
    const a = await project("Sealed A", true);
    const c = await project("Open C", false);
    const srcA = await papers("Maria Lopez", 2, 1_500_000);
    const srcC = await papers("Ana Silva", 2, 1_500_000);
    const srcP = await papers("Jon Bakker", 3);
    tight();
    for (const [pid, src] of [[a, srcA], [c, srcC]] as const) {
      const r = await dryRun(pid, src);
      expect(r.status, r.body).toBe(200);
      expect(r.json.spaceWarning).toMatch(/^This import needs about /u);
      expect(rememberedScanKeysOf(pid)).toHaveLength(1);
    }
    const h = await pausedBatch(c, srcP);

    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    expect(rememberedScanKeysOf(a)).toEqual([]);
    expect(rememberedScanKeysOf(c)).toEqual([]);
    expect((await h.done).state).toBe("paused");

    expect((await call({ method: "POST", url: "/libraries/open", body: { path: join(tmp, "Lib") } })).status).toBe(200);
    expect(rememberedScanKeysOf(a)).toEqual([]);
    expect(rememberedScanKeysOf(c)).toEqual([]);
    await unlock(a);
    for (const [pid, src] of [[a, srcA], [c, srcC]] as const) {
      const start = await startOf(pid, src);
      expect(start.status, start.body).toBe(200);
      expect((await batchEnd(start.json.batchId as string)).data.state).toBe("finished");
    }
    expect(await sourceCount(a)).toBe(2);
    expect(await listed(c, h.batchId)).toBe("paused");
    const end = batchEnd(h.batchId);
    expect((await call({ method: "POST", url: `/imports/${h.batchId}/resume` })).status).toBe(200);
    expect((await end).data.state).toBe("finished");
    expect(await sourceCount(c)).toBe(2 + 3);
  });

  it("R716 M2: a dry run that finishes after the library's close (held after its scan, before the remembering) remembers nothing", async () => {
    await library();
    const c = await project("Open C", false);
    const srcC = await papers("Ana Silva", 2);
    const held = heldAtScanEnd(srcC.dir);
    const pending = svc.state.session!.bulk!.dryRun(c, held.adapter, { approveOutside: srcC.approveOutside }).then(
      (summary) => ({ summary }),
      (e: unknown) => ({ e }),
    );
    await held.ended;
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    held.release();
    // Its summary is still answered (nothing of it is written); only the remembering is left out.
    expect(await pending).toMatchObject({ summary: { items: 2, byType: { pdf: 2 }, unreadable: [], outsideFiles: [] } });
    expect(rememberedScanKeysOf(c)).toEqual([]);
  });

  it("a move goes through the same close: nothing of the moved library's projects is remembered; at its new place a Start goes by the rule for none", async () => {
    await library();
    const c = await project("Open C", false);
    const srcC = await papers("Ana Silva", 2, 1_500_000);
    tight();
    const first = await dryRun(c, srcC);
    expect(first.status, first.body).toBe(200);
    expect(first.json.spaceWarning).toMatch(/^This import needs about /u);
    expect(rememberedScanKeysOf(c)).toHaveLength(1);

    const moved = await call({ method: "POST", url: "/libraries/move", body: { dest: join(tmp, "Moved") } });
    expect(moved.body).toContain('"done":true');
    expect(svc.state.session!.lib.root).toBe(join(tmp, "Moved"));
    expect(rememberedScanKeysOf(c)).toEqual([]);
    const start = await startOf(c, srcC);
    expect(start.status, start.body).toBe(200);
    expect((await batchEnd(start.json.batchId as string)).data.state).toBe("finished");
    // Asked again, the scan is remembered again.
    const again = await dryRun(c, { ...srcC, dir: srcC.dir });
    expect(again.status, again.body).toBe(200);
    expect(rememberedScanKeysOf(c)).toHaveLength(1);
  });
});

/**
 * R716 (I1): "Cancel import" on a batch the screen shows as "Paused." that has no run in memory (its run was let go at
 * the project's lock, or at a close of the library) is answered as a cancel of a running batch is answered, and leaves
 * the batch's record exactly as that cancel leaves it — a governed, audited change from the saved record.
 */
describe("R716: a paused batch with no run in memory is cancelled from its record", () => {
  const repoOf = () => svc.state.session!.repo as unknown as Parameters<typeof findBatch>[0];
  /** No approvals outside the folder: the record then holds nothing keyed by the batch's own secret. */
  const plainSrc = (src: Awaited<ReturnType<typeof papers>>) => ({ ...src, approveOutside: { folders: [], files: [] } });
  const cancel = (batchId: string) => call({ method: "POST", url: `/imports/${batchId}/cancel` });
  const resume = (batchId: string) => call({ method: "POST", url: `/imports/${batchId}/resume` });
  const record = async (pid: string, batchId: string): Promise<BatchRecord> => (await findBatch(repoOf(), pid, batchId))!;
  /** A record with only its ids and times left out (the created sources are ids: their number is kept). */
  const comparable = (r: BatchRecord) => {
    const { id: _id, projectId: _p, startedAt: _s, finishedAt, secret: _secret, createdSourceIds, ...rest } = r;
    return { ...rest, finished: typeof finishedAt === "string", created: createdSourceIds.length };
  };
  /** The report with only its ids and times left out. */
  const reportOf = async (batchId: string) => {
    const r = await call({ url: `/imports/${batchId}/report` });
    expect(r.status, r.body).toBe(200);
    const { batchId: _b, startedAt: _s, finishedAt, pendingReview, ...rest } = r.json;
    return { ...rest, finished: typeof finishedAt === "string", pendingReview: (pendingReview as Array<{ reasons: unknown }>).map((p) => p.reasons) };
  };
  const auditOf = async (pid: string) => (await svc.state.session!.repo.readAudit(pid, { limit: 1000 })).events;

  /** Holds the project's next save of a batch record until released (the save a cancel or a resume makes first). */
  function holdSave(pid: string): { reached: Promise<void>; release: () => void } {
    const repo = svc.state.session!.repo as unknown as { mutate: (...a: unknown[]) => Promise<unknown> };
    const own = Object.hasOwn(repo, "mutate");
    const orig = repo.mutate;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reach!: () => void;
    const reached = new Promise<void>((r) => (reach = r));
    const restore = () => {
      if (own) repo.mutate = orig;
      else delete (repo as { mutate?: unknown }).mutate;
    };
    onTestFinished(() => {
      release();
      restore();
    });
    repo.mutate = function (this: unknown, ...a: unknown[]) {
      if ((a[3] as { op?: string } | undefined)?.op !== "import.batch.save" || a[0] !== pid) return orig.apply(this, a);
      restore();
      reach();
      return gate.then(() => orig.apply(this, a));
    };
    return { reached, release };
  }

  it(
    "encrypted project: paused after an item, locked and unlocked, Cancel answers as for a running batch; the record is the one a running batch's cancel leaves; audited",
    async () => {
      await library();
      const a = await project("Sealed A", true);
      const b = await project("Sealed B", true);
      const src = plainSrc(await papers("Maria Lopez", 3));
      // B: the same folder, paused, cancelled with its run in memory (the running batch's own cancel).
      const hB = await pausedBatch(b, src);
      const endB = batchEnd(hB.batchId);
      const cancelB = await cancel(hB.batchId);
      expect(cancelB.status, cancelB.body).toBe(200);
      expect(cancelB.json).toEqual({ batchId: hB.batchId, action: "cancel" });
      const eventB = await endB;
      expect(eventB.data.state).toBe("cancelled");

      // A: paused, its run let go at the lock, then unlocked.
      const hA = await pausedBatch(a, src);
      await lock(a);
      expect((await hA.done).state).toBe("paused");
      await unlock(a);
      expect(svc.state.session!.batches.has(hA.batchId)).toBe(false);
      expect(await listed(a, hA.batchId)).toBe("paused");
      const auditBefore = (await auditOf(a)).length;
      // Pause keeps today's answer (the screen offers no Pause for a paused batch), and writes nothing.
      const pause = await call({ method: "POST", url: `/imports/${hA.batchId}/pause` });
      expect(pause.status).toBe(409);
      expect(pause.json.error).toEqual({ code: "CONFLICT", message: "This import is not running.", reason: "paused" });
      expect((await auditOf(a)).length).toBe(auditBefore);

      const cancelA = await cancel(hA.batchId);
      expect(cancelA.status, cancelA.body).toBe(200);
      expect(cancelA.json).toEqual({ batchId: hA.batchId, action: "cancel" });
      expect(await listed(a, hA.batchId)).toBe("cancelled");

      const recA = await record(a, hA.batchId);
      const recB = await record(b, hB.batchId);
      expect(recA.state).toBe("cancelled");
      expect(comparable(recA)).toEqual(comparable(recB));
      expect(recA.counts.created + recA.counts.needsReview).toBe(1);
      expect(await reportOf(hA.batchId)).toEqual(await reportOf(hB.batchId));
      expect(await sourceCount(a)).toBe(await sourceCount(b));
      // Audited: the batch's end, as a run's end records it.
      const events = await auditOf(a);
      expect(events.length).toBeGreaterThan(auditBefore);
      expect(events.find((e) => e.action === "import.batch")?.details).toMatchObject({ batchId: hA.batchId, state: "cancelled" });
      // Still resumable, as a cancelled run's batch is.
      expect(await listed(b, hB.batchId)).toBe("cancelled");
    },
    60_000,
  );

  it(
    "Cancel's answer and event are those of a running batch's cancel",
    async () => {
      await library();
      const a = await project("Sealed A", true);
      const b = await project("Sealed B", true);
      const src = plainSrc(await papers("Maria Lopez", 3));
      const hB = await pausedBatch(b, src);
      const endB = batchEnd(hB.batchId);
      expect((await cancel(hB.batchId)).status).toBe(200);
      const eventB = await endB;
      const hA = await pausedBatch(a, src);
      await lock(a);
      await hA.done;
      await unlock(a);
      const endA = batchEnd(hA.batchId);
      const r = await cancel(hA.batchId);
      expect(r.status, r.body).toBe(200);
      expect(r.json).toEqual({ batchId: hA.batchId, action: "cancel" });
      const eventA = await endA;
      expect({ ...eventA.data, batchId: "", projectId: "" }).toEqual({ ...eventB.data, batchId: "", projectId: "" });
    },
    60_000,
  );

  it(
    "after a close and reopen of the library (the older gap): the same answer, the same record, audited",
    async () => {
      await library();
      const c = await project("Open C", false);
      const d = await project("Open D", false);
      const src = plainSrc(await papers("Ana Silva", 3));
      const hD = await pausedBatch(d, src);
      const endD = batchEnd(hD.batchId);
      expect((await cancel(hD.batchId)).status).toBe(200);
      expect((await endD).data.state).toBe("cancelled");
      const hC = await pausedBatch(c, src);
      expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
      expect((await hC.done).state).toBe("paused");
      expect((await call({ method: "POST", url: "/libraries/open", body: { path: join(tmp, "Lib") } })).status).toBe(200);
      expect(await listed(c, hC.batchId)).toBe("paused");
      const auditBefore = (await auditOf(c)).length;
      const endC = batchEnd(hC.batchId);
      const r = await cancel(hC.batchId);
      expect(r.status, r.body).toBe(200);
      expect(r.json).toEqual({ batchId: hC.batchId, action: "cancel" });
      expect((await endC).data.state).toBe("cancelled");
      expect(await listed(c, hC.batchId)).toBe("cancelled");
      expect(comparable(await record(c, hC.batchId))).toEqual(comparable(await record(d, hD.batchId)));
      expect(await reportOf(hC.batchId)).toEqual(await reportOf(hD.batchId));
      const events = await auditOf(c);
      expect(events.length).toBeGreaterThan(auditBefore);
      expect(events.find((e) => e.action === "import.batch")?.details).toMatchObject({ batchId: hC.batchId, state: "cancelled" });
    },
    60_000,
  );

  it(
    "a locked project's paused batch: the cancel is refused as every request about a locked project's batch is, and nothing is written",
    async () => {
      await library();
      const a = await project("Sealed A", true);
      const hA = await pausedBatch(a, plainSrc(await papers("Maria Lopez", 3)));
      await lock(a);
      expect((await hA.done).state).toBe("paused");
      const r = await cancel(hA.batchId);
      expect(r.status, r.body).toBe(404);
      expect(r.json.error).toEqual({ code: "NOT_FOUND", message: "That import was not found." });
      await unlock(a);
      expect(await listed(a, hA.batchId)).toBe("paused");
      expect((await record(a, hA.batchId)).state).toBe("paused");
    },
    60_000,
  );

  it(
    "a cancel and a resume at once: the one that comes first wins, the other is refused; nothing is imported after a cancel that won",
    async () => {
      await library();
      const a = await project("Sealed A", true);
      const b = await project("Sealed B", true);
      const src = plainSrc(await papers("Maria Lopez", 3));

      // The cancel first: held at its save, the resume comes.
      const hA = await pausedBatch(a, src);
      await lock(a);
      await hA.done;
      await unlock(a);
      const heldA = holdSave(a);
      const cancelling = cancel(hA.batchId);
      await heldA.reached;
      const lost = await resume(hA.batchId);
      expect(lost.status, lost.body).toBe(409);
      expect(lost.json.error).toEqual({ code: "CONFLICT", message: "This import is already running." });
      heldA.release();
      const won = await cancelling;
      expect(won.status, won.body).toBe(200);
      expect(won.json).toEqual({ batchId: hA.batchId, action: "cancel" });
      expect(await listed(a, hA.batchId)).toBe("cancelled");
      expect(svc.state.session!.batches.has(hA.batchId)).toBe(false);
      expect(await sourceCount(a)).toBe(1);

      // The resume first: held at its save, the cancel comes.
      const hB = await pausedBatch(b, src);
      await lock(b);
      await hB.done;
      await unlock(b);
      const heldB = holdSave(b);
      const resuming = resume(hB.batchId);
      await heldB.reached;
      const lostB = await cancel(hB.batchId);
      expect(lostB.status, lostB.body).toBe(409);
      expect(lostB.json.error).toEqual({ code: "CONFLICT", message: "This import is already running." });
      const endB = batchEnd(hB.batchId);
      heldB.release();
      expect((await resuming).status).toBe(200);
      expect((await endB).data.state).toBe("finished");
      expect(await sourceCount(b)).toBe(3);
    },
    60_000,
  );
});
