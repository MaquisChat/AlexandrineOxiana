/**
 * FR-892 (Ruling R984), the check with the real queues: can a real queue item (text recognition, a viewing copy, a
 * transcript edit) be cut by a destruction while its project's lock stop is ALREADY aborted, and what then lies under
 * the set-aside name?
 *
 * A folder set aside while the project's lock is pending or the project is locked is armed with no lock listener
 * (`watchAside`, destroy-jobs.ts: an aborted current stop arms nothing); it keeps its set-aside name until the
 * destruction's own first try has overwritten it. That was shown only with a hand-made job (fr828-lock-aside.test.ts).
 * These tests drive the three real queues with the real `destroyRaw` in an ENCRYPTED project (only an encrypted project
 * has a lock stop that aborts).
 *
 * How the window is reached here: `destroyRaw` on a locked project is refused by the plan's own reads and by the
 * change, so only a lock that lands after the plan's last read of the project lets the destruction go on to
 * `endJobsOn`. The product has no seam there. The lock is asked from inside the plan's REAL last await: the read of
 * the app's list of old copies (`holdingOldCopies`, retention.ts; a module mock of old-copies.js, of this file only,
 * runs the test's hook and then the real read). No turn is added that the product does not have: a lock asked while
 * that read is under way lands exactly there. `endJobsOn` is wrapped only to look, in the same turn, at what the cut
 * left (it awaits nothing of the test's). What these tests show is "reached by a lock asked during the plan's read of
 * the list of old copies", nothing wider; the list is empty here (a list that names old copies was not tried).
 *
 * The lines marked "AS BUILT (FR-892)" state what the code does today and what a repair ("the folder is taken at once")
 * would change knowingly. Every other expectation is the lock's promise and must hold with or without such a repair:
 * no file by any name among the work folders holds unencrypted words once the lock has answered.
 *
 * Helpers copied from fr834-review-fix.test.ts (the stand-in worker, `client`, `queued`, `GOV`, `gate`, `until`,
 * `linksTo`), fr837-working-copies.test.ts (the edit) and fr828-lock-aside.test.ts (the synchronous scan, the collected
 * unhandled rejections). Synthetic data only.
 */
import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { link, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newId, type Project, type SourceFile } from "@ao/core";
import { addSource, makeKit, makeProject, scratchFile, PASS, type Kit } from "./export/test-kit.js";
import { isSetAsideName, queueSeams } from "./destroy-jobs.js";
import { OcrQueue } from "./import/ocr.js";
import { ProxyQueue } from "./import/proxies.js";
import { entryCount, heldCount, overwritesSettled } from "./lock-overwrites.js";
import { ProjectLockedError } from "./repo/errors.js";
import { editPendingProxies, writeQueueTurn } from "./repo/repo.js";
import { destroyRaw, retentionSeams } from "./retention.js";
import { activeTemp, heldTemp } from "./tmp-registry.js";
import { addTranscriptVersion } from "./transcript-segments.js";
import { DestructionInProgressError, LOCK_CANCEL_BOUND_MS, WorkerClient } from "./worker-client.js";
import { ownTempPlace, type OwnTempPlace } from "./working-copies-testing.js";

const hooks = vi.hoisted(() => ({
  /**
   * Runs once, inside the plan's real last await (its read of the list of old copies, after its last read of the
   * project), before the real read.
   */
  inLastRead: undefined as undefined | (() => Promise<void> | void),
  /** How often that hook ran, and how often the wrapper had run by then (0: the cut had not begun). */
  reads: 0,
  wrappedAtRead: -1,
  /** Runs in the same turn in which the real `endJobsOn` has cut its jobs and set their folders aside (no await between). */
  atCut: undefined as undefined | (() => void),
  /** How often the wrapper ran. */
  wrapped: 0,
  /** Calls of each queue's store. */
  stores: { ocr: 0, proxy: 0 },
}));

// Of this file only: the real module with `endJobsOn` wrapped (the module's own state, sets and functions are the real ones).
vi.mock("./destroy-jobs.js", async (orig) => {
  const real = await orig<typeof import("./destroy-jobs.js")>();
  return {
    ...real,
    endJobsOn: async (d: Parameters<typeof real.endJobsOn>[0], ms: number) => {
      hooks.wrapped++;
      // The real one runs synchronously as far as its first await: every job is cut and its folder set aside by then.
      const ending = real.endJobsOn(d, ms);
      hooks.atCut?.();
      return ending;
    },
  };
});
vi.mock("./old-copies.js", async (orig) => {
  const real = await orig<typeof import("./old-copies.js")>();
  return {
    ...real,
    oldCopiesOfLibrary: async (...args: Parameters<typeof real.oldCopiesOfLibrary>) => {
      const hook = hooks.inLastRead;
      // The plan's read is the one that names the project (retention.ts, `holdingOldCopies`).
      if (hook && args[2]?.projectId !== undefined) {
        hooks.inLastRead = undefined;
        hooks.reads++;
        hooks.wrappedAtRead = hooks.wrapped;
        await hook();
      }
      return real.oldCopiesOfLibrary(...args);
    },
  };
});
vi.mock("./repo/repo.js", async (orig) => {
  const real = await orig<typeof import("./repo/repo.js")>();
  return {
    ...real,
    addOcrAsset: (...args: Parameters<typeof real.addOcrAsset>) => {
      hooks.stores.ocr++;
      return real.addOcrAsset(...args);
    },
    addProxyAsset: (...args: Parameters<typeof real.addProxyAsset>) => {
      hooks.stores.proxy++;
      return real.addProxyAsset(...args);
    },
  };
});

const TOKEN = "stub-token-0123456789";
const POLL_MS = 10;
const B = LOCK_CANCEL_BOUND_MS;
const IN_MARK = "FR892-input-bytes-Hq7Tn3";
const OUT_MARK = "FR892-output-words-Pd5Kx9";
const EDIT_MARK = "FR892-edited-words-Vm2Rz6";
const MARKS = [IN_MARK, OUT_MARK, EDIT_MARK];
const VTT = `WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nThe edited words ${EDIT_MARK}\n`;

let kit: Kit;
/** The test's own temporary place, with the app's private folder in it, where an encrypted project's copies lie. */
let temp: OwnTempPlace;
const closers: Array<() => Promise<void> | void> = [];
const releases: Array<() => void> = [];
/** The encrypted projects a test made: locked after each test, so that every owner left ends. */
const toLock: string[] = [];
const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => void unhandled.push(e);
/** What the runs showed, said once per test in the log (the report quotes it). */
const say = (line: string) => console.info(`[fr892] ${line}`);

beforeEach(async () => {
  kit = await makeKit("ao-fr892-");
  temp = ownTempPlace(kit.tmp);
  hooks.stores.ocr = 0;
  hooks.stores.proxy = 0;
  hooks.wrapped = 0;
  hooks.reads = 0;
  hooks.wrappedAtRead = -1;
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
  process.on("uncaughtException", onUnhandled);
});
afterEach(async () => {
  for (const r of releases.splice(0)) r();
  hooks.inLastRead = undefined;
  hooks.atCut = undefined;
  retentionSeams.betweenPlanAndChange = undefined;
  queueSeams.beforeStore = undefined;
  vi.restoreAllMocks();
  for (const c of closers.splice(0)) await c();
  for (const id of toLock.splice(0)) await kit.repo.lockProject(id).catch(() => {});
  process.off("unhandledRejection", onUnhandled);
  process.off("uncaughtException", onUnhandled);
  temp.restore();
  await kit.close();
});

const GOV = (encrypted: boolean) => `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: ${encrypted ? "required" : "optional"}
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
sharing:
  locationMetadata: keep
`;
const DAY = new Date("2026-12-02T10:15:00.000Z");

// ---------- the stand-in worker (fr834-review-fix.test.ts) ----------

interface HeldJob {
  id: string;
  body: { type: string; input: string; output: string; params: Record<string, unknown> };
  polls: number;
  cancelAsks: number;
  cancelled: boolean;
  released: boolean;
}

/** "ok" ends a job "cancelled" at once when asked; "never" never answers the cancel, nor any poll after it. */
async function heldWorker(onPost: (job: HeldJob) => Promise<void>, cancelMode: "ok" | "never" = "ok") {
  const jobs: HeldJob[] = [];
  const ended = new Set<string>();
  let lastId = 0;
  const hanging: ServerResponse[] = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const send = (status: number, body: unknown) => {
      const end = body as { id?: string; status?: string };
      if (status === 200 && end.id !== undefined && (end.status === "done" || end.status === "failed")) ended.add(end.id);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: { code: "UNAUTHORIZED", message: "no" } });
    if (req.method === "POST" && req.url === "/jobs") {
      const job: HeldJob = { id: `h${++lastId}`, body: JSON.parse(Buffer.concat(chunks).toString("utf8")), polls: 0, cancelAsks: 0, cancelled: false, released: false };
      await onPost(job).catch(() => {});
      jobs.push(job);
      return send(202, { id: job.id });
    }
    const m = /^\/jobs\/([^/]+)(\/cancel)?$/.exec(req.url ?? "");
    const job = jobs.find((j) => j.id === m?.[1]);
    if (!job) return send(404, { error: { code: "NOT_FOUND", message: "no" } });
    if (m![2]) {
      if (ended.has(job.id)) return send(202, { id: job.id, status: "cancelled" });
      job.cancelAsks++;
      job.cancelled = true;
      if (cancelMode === "never") return void hanging.push(res);
      return send(202, { id: job.id, status: "running" });
    }
    job.polls++;
    if (job.cancelled && cancelMode === "never") return void hanging.push(res);
    if (job.cancelled) return send(200, { id: job.id, status: "cancelled", progress: 0.5 });
    if (!job.released) return send(200, { id: job.id, status: "running", progress: 0.5 });
    return send(200, { id: job.id, status: "done", progress: 1, result: { output: job.body.output, meta: {} } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(
    () =>
      new Promise<void>((r) => {
        for (const h of hanging.splice(0)) h.destroy();
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  return { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: TOKEN, jobs };
}

/** What the stand-in writes, in the clear, where the job tells it to: the viewing copy, or the scan and its recognised text. */
async function writeFileOutput(job: HeldJob): Promise<void> {
  await mkdir(join(job.body.output, ".."), { recursive: true });
  await writeFile(job.body.output, `${job.body.type} ${OUT_MARK}`);
  if (job.body.type === "pdf.ocr") await writeFile(`${job.body.output}.txt`, `${OUT_MARK} the recognised words of the scan`);
}

// ---------- helpers ----------

async function until(fn: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  releases.push(open);
  return { open, opened };
}

async function walkFiles(dir: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walkFiles(join(dir, e.name), rel)));
    else out.push(rel);
  }
  return out;
}

const tmpDir = () => join(kit.lib.root, ".tmp");
/** The two places a work folder lies in: the library's `.tmp`, and (an encrypted project's helper jobs) the private folder. */
const places = () => [tmpDir(), temp.copies()];
const namesIn = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** Every regular file under `dir` (read synchronously, by name), relative. */
function filesSync(dir: string, base = ""): string[] {
  const out: string[] = [];
  for (const n of namesIn(dir)) {
    const p = join(dir, n);
    const rel = base ? `${base}/${n}` : n;
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (st?.isDirectory()) out.push(...filesSync(p, rel));
    else if (st?.isFile()) out.push(rel);
  }
  return out;
}

/** The lock's promise, looked at synchronously: every regular file, by any name, in `.tmp` or the private folder that holds a mark in the clear. */
function plainSync(): string[] {
  const found: string[] = [];
  for (const place of places()) {
    for (const rel of filesSync(place)) {
      let raw: Buffer;
      try {
        raw = readFileSync(join(place, rel));
      } catch {
        continue;
      }
      if (MARKS.some((m) => raw.includes(m))) found.push(join(place, rel));
    }
  }
  return found.sort();
}

type Linked = { name: string; link: string; size: number; bytes: Buffer };
/** Hard links (outside the library) to each file now in `dir`: an overwrite in place shows through them, an unlink does not. */
async function linksTo(dir: string): Promise<Linked[]> {
  const out: Linked[] = [];
  const into = join(kit.tmp, "links", randomUUID());
  await mkdir(into, { recursive: true });
  for (const rel of await walkFiles(dir)) {
    const l = join(into, rel.split("/").join("__"));
    await link(join(dir, rel), l);
    const bytes = await readFile(l);
    out.push({ name: rel, link: l, size: bytes.length, bytes });
  }
  return out;
}
const intactSync = (links: Linked[]) => links.map((l) => readFileSync(l.link).equals(l.bytes));
/** Whether each linked file now holds only zeros, at its full length (overwritten in place). */
const overwrittenSync = (links: Linked[]) =>
  links.map((l) => {
    const b = readFileSync(l.link);
    return b.length === l.size && l.size > 0 && b.every((x) => x === 0);
  });

/** What is there by name for one queue folder, read synchronously. */
interface Look {
  /** The folder's own name is held (set aside by a destruction, or its place held). */
  held: boolean;
  /** What lies at the folder's own path: the empty file a cut puts there, the folder itself, or nothing. */
  place: "empty-file" | "folder" | "nothing" | "other";
  /** The names the folder was set aside under. */
  aside: string[];
  /** The regular files under those names. */
  asideFiles: string[];
  /** Whether the hard links still read the bytes they had. */
  intact: boolean[];
  /** Files that hold unencrypted words, by any name. */
  plain: string[];
}
function look(qdir: string, links: Linked[]): Look {
  const st = lstatSync(join(tmpDir(), qdir), { throwIfNoEntry: false });
  const aside = namesIn(tmpDir()).filter((n) => n.startsWith(`${qdir}-`)).sort();
  return {
    held: heldTemp.has(qdir),
    place: !st ? "nothing" : st.isDirectory() ? "folder" : st.isFile() && st.size === 0 ? "empty-file" : "other",
    aside,
    asideFiles: aside.flatMap((n) => filesSync(join(tmpDir(), n))).sort(),
    intact: intactSync(links),
    plain: plainSync(),
  };
}

/** Nothing is left of the item: no name, nothing held or in use, the lock's registry empty, the linked files zeroed. */
async function endedClean(p: Project, qdir: string, asideNames: string[], links: Linked[]): Promise<void> {
  await until(() => look(qdir, links).aside.length === 0 && !heldTemp.has(qdir) && !activeTemp.has(qdir) && namesIn(tmpDir()).every((n) => !n.startsWith(qdir)), 20_000);
  expect(overwrittenSync(links)).toEqual(links.map(() => true));
  for (const n of asideNames) {
    expect(activeTemp.has(n)).toBe(false);
    expect(heldTemp.has(n)).toBe(false);
  }
  expect(await overwritesSettled(p.id, Date.now() + 5_000)).toEqual({ pending: 0 });
  await until(() => entryCount() === 0 && heldCount() === 0, 10_000);
  expect(plainSync()).toEqual([]);
}

async function encryptedProject(): Promise<Project> {
  const p = await makeProject(kit, GOV(true), true);
  toLock.push(p.id);
  expect(kit.repo.lockStopOf(p.id).aborted).toBe(false);
  return p;
}

function client(worker: { baseUrl: string; token: string }) {
  const c = new WorkerClient({ repo: kit.repo, worker, pollMs: POLL_MS });
  c.setReoffer(() => {});
  closers.push(() => c.close());
  return c;
}

type QueueKind = "ocr" | "proxy";
type Kind = QueueKind | "edit";
const PREFIX: Record<Kind, string> = { ocr: "worker-ocr-", proxy: "worker-proxy-", edit: "worker-edit-" };
const queueDirs = () => namesIn(tmpDir()).filter((n) => Object.values(PREFIX).some((x) => n.startsWith(x))).sort();

/** A source with one original, its queue entry, and its own queue running on `c` (fr834-review-fix.test.ts). */
async function queued(kind: QueueKind, p: Project, c: WorkerClient) {
  const name = kind === "ocr" ? "scan.pdf" : "photo.jpg";
  const sf = await addSource(kit, p, {
    type: "interview",
    title: "Queued",
    identifiable: true,
    files: [{ path: await scratchFile(kit, name, `RAW ${name} bytes ${IN_MARK}`), role: "original", handling: "copy" }],
  });
  const original = sf.assets[0]!;
  const results: Array<{ ok: boolean; code?: string }> = [];
  let idle: Promise<unknown>;
  if (kind === "ocr") {
    const q = new OcrQueue({ repo: kit.repo, worker: c, attempts: 1 });
    closers.push(() => q.dispose());
    q.onResult((r) => void results.push(r));
    await q.enqueue(p.id, sf.source.id);
    idle = q.idle();
  } else {
    await editPendingProxies(kit.repo, p.id, sf.source.id, () => [{ id: newId(), type: "image.proxy", assetId: original.id, location: "keep", queuedAt: "2026-11-10T09:30:00.000Z" }]);
    const q = new ProxyQueue({ repo: kit.repo, worker: c, attempts: 1 });
    closers.push(() => q.dispose());
    q.onResult((r) => void results.push(r));
    q.enqueue(p.id, sf.source.id);
    idle = q.idle();
  }
  return { sf, original, result: idle.then(() => results) };
}

async function recording(p: Project): Promise<SourceFile> {
  const audio = await scratchFile(kit, "interview.mp3", `RAW interview audio bytes ${IN_MARK}`);
  return addSource(kit, p, { type: "interview", title: "Interview", identifiable: true, files: [{ path: audio, role: "original", handling: "copy" }] });
}

/** A real item of `kind`, running; `ended()` once it has settled, `outcome` what it answered (the edit: what it threw). */
interface Item {
  originalId: string;
  outcome: Promise<unknown>;
  ended: () => boolean;
  /** How often its store was called. */
  stores: () => number;
  /** The stand-in worker's jobs (none for the edit). */
  jobs: HeldJob[];
  /** Called in the turn in which the item has settled (set by a test). */
  onEnd?: () => void;
}
async function startItem(kind: Kind, p: Project, cancelMode: "ok" | "never" = "ok", beforeEdit?: () => void): Promise<Item> {
  let ended = false;
  let item: Item;
  const mark = <T>(run: Promise<T>) =>
    run.finally(() => {
      ended = true;
      item.onEnd?.();
    });
  if (kind === "edit") {
    const sf = await recording(p);
    const store = vi.spyOn(kit.repo, "addDerivedAsset");
    // The recording is stored; the edit itself starts after this (a test holds the write queue from here).
    beforeEdit?.();
    const outcome = mark(
      addTranscriptVersion(kit.repo, p.id, sf.source.id, { text: VTT, format: "vtt" }).then(
        (v) => v as unknown,
        (e: unknown) => e,
      ),
    );
    item = { originalId: sf.assets[0]!.id, outcome, ended: () => ended, stores: () => store.mock.calls.length, jobs: [] };
    return item;
  }
  const worker = await heldWorker(writeFileOutput, cancelMode);
  const c = client(worker);
  const q = await queued(kind, p, c);
  item = { originalId: q.original.id, outcome: mark(q.result), ended: () => ended, stores: () => hooks.stores[kind], jobs: worker.jobs };
  return item;
}

/** The item's answer when a destruction cut it: the queues stay pending; the edit is refused (the class, no words). */
function expectCut(kind: Kind, outcome: unknown): void {
  if (kind === "edit") expect(outcome).toBeInstanceOf(DestructionInProgressError);
  else expect(outcome).toEqual([expect.objectContaining({ ok: false, code: "PENDING" })]);
}

// ---------- L: the project already locked when the item is cut ----------

describe("FR-892: a real queue item cut while its project is ALREADY LOCKED (the lock landed in the plan's last await)", () => {
  for (const kind of ["ocr", "proxy", "edit"] as const) {
    it(`L (${kind}). the item, held before its store, is cut and its folder set aside with no lock listener: nothing unencrypted lies under any name; the sealed files keep the set-aside name while the item still runs, and are overwritten once it has ended`, async () => {
      const p = await encryptedProject();
      const atStore = gate();
      const go = gate();
      queueSeams.beforeStore = async (k) => {
        if (k !== kind) return;
        atStore.open();
        await go.opened;
      };
      const item = await startItem(kind, p);
      if (kind !== "edit") {
        await until(() => (item.jobs[0]?.polls ?? 0) > 0);
        // The scan sees unencrypted words where they are: the worker job's own folder (its decrypted input), while it runs.
        expect(plainSync().length).toBeGreaterThan(0);
        item.jobs[0]!.released = true;
      }
      await atStore.opened;
      const [qdir, ...more] = queueDirs();
      expect(qdir?.startsWith(PREFIX[kind])).toBe(true);
      expect(more).toEqual([]);
      // What the queue's own folder holds is sealed; the worker job's own folder is gone (its job has ended).
      const links = await linksTo(join(tmpDir(), qdir!));
      expect(links.length).toBeGreaterThan(0);
      expect(links.every((l) => l.size > 0 && MARKS.every((m) => !l.bytes.includes(m)))).toBe(true);
      expect(plainSync()).toEqual([]);

      let stopAtCut: boolean | undefined;
      let unlockedAtCut: boolean | undefined;
      let atCut: Look | undefined;
      hooks.inLastRead = async () => {
        await kit.repo.lockProject(p.id);
        stopAtCut = kit.repo.lockStopOf(p.id).aborted;
        unlockedAtCut = kit.repo.isUnlocked(p.id);
      };
      let cutAt = 0;
      let failedAt = 0;
      hooks.atCut = () => {
        if (atCut) return;
        cutAt = performance.now();
        atCut = look(qdir!, links);
      };
      // The edit only (its end is a few turns of this process, no reading in between): what is at the folder's own
      // place, read in the turn in which the item has ended.
      let atEnd: Look | undefined;
      if (kind === "edit") item.onEnd = () => void (atEnd = look(qdir!, links));
      kit.clock.now = DAY;
      const destroying = destroyRaw(kit.repo, p.id, [item.originalId], "tester").then(
        (v) => v as unknown,
        (e: unknown) => ((failedAt = performance.now()), e),
      );
      await until(() => atCut !== undefined);
      expect(hooks.wrapped).toBe(1);
      // The lock was asked inside the plan's real read of the list of old copies, before the cut began.
      expect({ reads: hooks.reads, wrappedAtRead: hooks.wrappedAtRead }).toEqual({ reads: 1, wrappedAtRead: 0 });
      // 1. the window was reached: the lock had answered and the project's stop was aborted when the cut began.
      expect(stopAtCut).toBe(true);
      expect(unlockedAtCut).toBe(false);
      // 3. the lock's promise: no file by any name holds unencrypted words. (Looked at before 2 and 4, so that a repair
      // that takes the folder at once fails below, at what it changes knowingly, with this one seen to hold.)
      expect(atCut!.plain).toEqual([]);
      // 2. the item was cut by the destruction: its name held, the empty file at its place.
      expect(atCut!.held).toBe(true);
      expect(atCut!.place).toBe("empty-file");
      // 4. AS BUILT (FR-892), first half: the folder is still under one set-aside name.
      expect(atCut!.aside).toHaveLength(1);
      expect(isSetAsideName(atCut!.aside[0]!)).toBe(true);
      // 4. AS BUILT (FR-892): no lock listener was armed, so the lock that has answered did not take the folder: it is
      // still there under its set-aside name, with the item's sealed files (the hard links read the bytes they had).
      expect(atCut!.asideFiles).toHaveLength(links.length);
      expect(atCut!.intact).toEqual(links.map(() => true));

      // The destruction fails (its change refuses a locked project) one bound after the cut, the item still held: the
      // cut item was waited for, one bound, before anything else (measured; a timer may fire a little early).
      expect(await destroying).toBeInstanceOf(ProjectLockedError);
      expect(failedAt - cutAt).toBeGreaterThanOrEqual(B - 100);
      expect(item.ended()).toBe(false);
      const later = look(qdir!, links);
      expect(later.plain).toEqual([]);
      // AS BUILT (FR-892): the failed destruction overwrites nothing under an item still running: the sealed files keep
      // the set-aside name for as long as the item runs, not for one bound.
      expect(later.aside).toEqual(atCut!.aside);
      expect(later.intact).toEqual(links.map(() => true));
      say(`L ${kind}: reached; under the set-aside name at the cut and after the failed destruction: ${later.asideFiles.length} sealed file(s), none unencrypted`);

      go.open();
      expectCut(kind, await item.outcome);
      expect(item.stores()).toBe(0);
      if (kind === "edit") {
        // The item that was cut leaves its folder's place alone at its end (FR-837): the empty file that holds the
        // place is still there, the name still held and the sealed files not yet overwritten; they are the
        // destruction's to overwrite and remove.
        expect(atEnd?.place).toBe("empty-file");
        expect(atEnd?.held).toBe(true);
        expect(atEnd?.aside).toEqual(atCut!.aside);
      }
      await endedClean(p, qdir!, atCut!.aside, links);
      expect(unhandled).toEqual([]);
    });
  }
});

// ---------- P: the lock pending when the item is cut ----------

describe("FR-892: a real queue item cut while its project's LOCK IS PENDING (asked in the plan's last await, behind a change in progress)", () => {
  for (const kind of ["ocr", "edit"] as const) {
    it(`P (${kind}). the item, waiting for its store's turn of the write queue, is cut and its folder set aside with no lock listener: when the lock has answered, nothing unencrypted lies under any name`, async () => {
      const p = await encryptedProject();
      // Another change holds the write queue: the item's store waits behind it, and so will the lock.
      const turn = gate();
      let held: Promise<void> | undefined;
      const holdTurn = () => void (held = writeQueueTurn(kit.repo)(() => turn.opened));
      let item: Item;
      if (kind === "edit") {
        item = await startItem(kind, p, "ok", holdTurn);
      } else {
        item = await startItem(kind, p);
        await until(() => (item.jobs[0]?.polls ?? 0) > 0);
        holdTurn();
        item.jobs[0]!.released = true;
      }
      await until(() => item.stores() === 1);
      const [qdir] = queueDirs();
      expect(qdir?.startsWith(PREFIX[kind])).toBe(true);
      const links = await linksTo(join(tmpDir(), qdir!));
      expect(links.length).toBeGreaterThan(0);
      expect(links.every((l) => l.size > 0 && MARKS.every((m) => !l.bytes.includes(m)))).toBe(true);

      let locking: Promise<void> | undefined;
      let pendingAtCut: boolean | undefined;
      let stopAtCut: boolean | undefined;
      let atCut: Look | undefined;
      hooks.inLastRead = () => {
        locking = kit.repo.lockProject(p.id);
        locking.catch(() => {});
        pendingAtCut = kit.repo.lockPending(p.id);
        stopAtCut = kit.repo.lockStopOf(p.id).aborted;
      };
      hooks.atCut = () => void (atCut ??= look(qdir!, links));
      kit.clock.now = DAY;
      const destroying = destroyRaw(kit.repo, p.id, [item.originalId], "tester").then(
        (v) => v as unknown,
        (e: unknown) => e,
      );
      await until(() => atCut !== undefined);
      expect(hooks.wrapped).toBe(1);
      // The lock was asked inside the plan's real read of the list of old copies, before the cut began.
      expect({ reads: hooks.reads, wrappedAtRead: hooks.wrappedAtRead }).toEqual({ reads: 1, wrappedAtRead: 0 });
      // 1. the window was reached: the lock was pending and the project's stop aborted when the cut began.
      expect(pendingAtCut).toBe(true);
      expect(stopAtCut).toBe(true);
      // 2. the item was cut and its folder set aside by the destruction.
      expect(atCut!.held).toBe(true);
      expect(atCut!.place).toBe("empty-file");
      expect(atCut!.aside).toHaveLength(1);
      expect(isSetAsideName(atCut!.aside[0]!)).toBe(true);
      expect(atCut!.plain).toEqual([]);
      expect(atCut!.intact).toEqual(links.map(() => true));
      expect(item.ended()).toBe(false);

      // The change in progress ends; the lock answers. Looked at in the same turn (no await after `locking`).
      turn.open();
      await locking;
      const answered = look(qdir!, links);
      const itemEnded = item.ended();
      // 3. the lock's promise: no file by any name holds unencrypted words.
      expect(answered.plain).toEqual([]);
      // 4. AS BUILT (FR-892): no lock listener was armed, so the lock's answer itself took nothing: the sealed files are
      // still under the set-aside name then, unless the item's own end (and the overwrite after it) came first.
      // (The second branch, "the item's end came first", never ran in any round so far: every run printed "item ended
      // = false, set-aside name still there = true".)
      const stillAside = answered.aside.length === 1;
      if (stillAside) {
        expect(answered.aside).toEqual(atCut!.aside);
        expect(answered.intact).toEqual(links.map(() => true));
      } else {
        expect(answered.aside).toEqual([]);
        expect(itemEnded).toBe(true);
      }
      say(`P ${kind}: reached; when the lock had answered: item ended = ${itemEnded}, set-aside name still there = ${stillAside}, sealed file(s) under it = ${answered.asideFiles.length}, unencrypted = ${answered.plain.length}`);

      await held;
      // The store, already waiting for its turn when the item was cut, finds the project locked: nothing is stored.
      expectCut(kind, await item.outcome);
      expect(item.stores()).toBe(1);
      expect(await destroying).toBeInstanceOf(ProjectLockedError);
      await endedClean(p, qdir!, atCut!.aside, links);
      expect(unhandled).toEqual([]);
    });
  }
});

// ---------- W: the item still inside its worker job ----------

describe("FR-892: a text recognition item still inside its worker job (the cancel never confirmed) when the lock lands in the plan's last await", () => {
  it("W (ocr). the worker job's own folder (the unencrypted copies) is gone by name when lockProject returns; nothing unencrypted lies under any name at the cut; everything ends within the bounds with nothing left", async () => {
    const p = await encryptedProject();
    const item = await startItem("ocr", p, "never");
    await until(() => (item.jobs[0]?.polls ?? 0) > 0);
    const [qdir] = queueDirs();
    expect(qdir?.startsWith(PREFIX.ocr)).toBe(true);
    // The worker job's own folder, in the private folder, with the decrypted input and what the worker wrote, in the clear.
    const jobDirs = namesIn(temp.copies()).filter((n) => n.startsWith("worker-") && lstatSync(join(temp.copies(), n)).isDirectory());
    expect(jobDirs).toHaveLength(1);
    expect(plainSync().length).toBeGreaterThan(0);
    expect(plainSync().every((f) => f.startsWith(join(temp.copies(), jobDirs[0]!)))).toBe(true);

    let lockedAt = 0;
    let jobFolderAtLock: boolean | undefined;
    let plainAtLock: string[] | undefined;
    let stopAtCut: boolean | undefined;
    let endedAtCut: boolean | undefined;
    let atCut: Look | undefined;
    hooks.inLastRead = async () => {
      const locking = kit.repo.lockProject(p.id);
      // In the same turn as the lock's ask: the client's own lock listener has taken the job's folder.
      jobFolderAtLock = lstatSync(join(temp.copies(), jobDirs[0]!), { throwIfNoEntry: false })?.isDirectory() === true;
      plainAtLock = plainSync();
      await locking;
      lockedAt = Date.now();
      stopAtCut = kit.repo.lockStopOf(p.id).aborted;
    };
    hooks.atCut = () => {
      if (atCut) return;
      endedAtCut = item.ended();
      atCut = look(qdir!, []);
    };
    kit.clock.now = DAY;
    const destroying = destroyRaw(kit.repo, p.id, [item.originalId], "tester").then(
      (v) => v as unknown,
      (e: unknown) => e,
    );
    await until(() => atCut !== undefined);
    expect(hooks.wrapped).toBe(1);
    expect({ reads: hooks.reads, wrappedAtRead: hooks.wrappedAtRead }).toEqual({ reads: 1, wrappedAtRead: 0 });
    expect(stopAtCut).toBe(true);
    expect(jobFolderAtLock).toBe(false);
    expect(plainAtLock).toEqual([]);
    // The lock's promise at the cut.
    expect(atCut!.plain).toEqual([]);
    // Which of the two happened is the run's to say (not forced): the item still inside its worker job when the cut
    // began (cut, its folder set aside: empty, or sealed files only), or already ended by the lock (never cut, its
    // folder removed by itself).
    // (The first branch, "already ended", never ran in any round so far: every run printed "the item had ended before
    // the cut = false".)
    if (endedAtCut) {
      expect(atCut!.held).toBe(false);
      expect(atCut!.aside).toEqual([]);
      expect(atCut!.place).toBe("nothing");
    } else {
      // AS BUILT (FR-892): set aside with no lock listener; what is under the name is no unencrypted file (checked above).
      expect(atCut!.held).toBe(true);
      expect(atCut!.place).toBe("empty-file");
      expect(atCut!.aside).toHaveLength(1);
      expect(isSetAsideName(atCut!.aside[0]!)).toBe(true);
    }
    say(`W ocr: the item had ended before the cut = ${endedAtCut}; set aside = ${atCut!.aside.length === 1}; file(s) under the set-aside name = ${atCut!.asideFiles.length}; unencrypted = ${atCut!.plain.length}`);

    expect(await item.outcome).toEqual([expect.objectContaining({ ok: false, code: "PENDING" })]);
    expect(item.stores()).toBe(0);
    expect(await destroying).toBeInstanceOf(ProjectLockedError);
    await endedClean(p, qdir!, atCut!.aside, []);
    // Within the bounds: the lock's cancel (one bound), the destruction's wait (one bound), the lock's overwrite (one bound).
    expect(Date.now() - lockedAt).toBeLessThan(3 * B + 2_000);
    expect(namesIn(temp.copies()).filter((n) => lstatSync(join(temp.copies(), n), { throwIfNoEntry: false })?.isDirectory())).toEqual([]);
    expect(unhandled).toEqual([]);
  }, 30_000);
});
