/**
 * Decision 38 (b), task 1 (FR-825 (3), FR-826 (5) and (6)): the unencrypted working copy of a helper job of an ENCRYPTED
 * project lies in a private folder of this computer (working-copies.ts), never under the library's folder, which may be a
 * synced folder, a network place or a drive that is pulled out.
 *
 * The helper is an in-process stand-in that holds its job and writes its outputs in the clear, as the real one does. While
 * a job runs, every file under the library's folder is read, again and again: none may hold a byte of the file in the
 * clear (the check copy of a viewing copy, which task 4 moves, is left out).
 *
 * Every test has a temporary place of its own (TMPDIR), so that tests running side by side do not meet in one.
 */
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newId, type Asset, type Project, type SourceFile } from "@ao/core";
import { createLinkCapture } from "./capture/link-capture.js";
import { stripSnapshot } from "./capture/snapshot.js";
import { FAKE_TOOLS_DIR, startToolWorker } from "./capture/testing.js";
import { PASS, addSource, auditEvents, makeKit, makeProject, plainOf, scratchFile, type Kit } from "./export/test-kit.js";
import { OcrQueue } from "./import/ocr.js";
import { ProxyQueue } from "./import/proxies.js";
import { IndexHandle } from "./index/db.js";
import { createIndexSink } from "./index/sink.js";
import { readJobJournal } from "./job-journal.js";
import type { LocationEnv, MountInfo } from "./location.js";
import { editPendingProxies, projectDataKey } from "./repo/repo.js";
import { destroyRaw } from "./retention.js";
import { transcriptionJob } from "./transcription-jobs.js";
import { JobInterruptedError, WorkerClient, WorkerJobError, publishSeams, type JobResult } from "./worker-client.js";
import { privateFolder, workingCopySeams } from "./working-copies.js";

/** Test seam: awaited before and after each atomic copy (the input's decryption, each output's sealing). */
const copySeam: { before?: (src: string, dest: string) => Promise<void>; after?: (src: string, dest: string) => Promise<void> } = {};
vi.mock("./fs/atomic.js", async (orig) => {
  const real = await orig<typeof import("./fs/atomic.js")>();
  return {
    ...real,
    copyFileAtomic: async (...a: Parameters<typeof real.copyFileAtomic>) => {
      await copySeam.before?.(a[0], a[1]);
      try {
        return await real.copyFileAtomic(...a);
      } finally {
        await copySeam.after?.(a[0], a[1]);
      }
    },
  };
});

const fsHooks = vi.hoisted(() => ({
  /** Called before each `mkdtemp` of `node:fs/promises` with its prefix (it may throw, as a full disk does). */
  mkdtemp: undefined as undefined | ((prefix: string) => void),
}));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  const mkdtemp = (async (prefix: string, ...rest: unknown[]) => {
    fsHooks.mkdtemp?.(prefix);
    return (real.mkdtemp as (...a: unknown[]) => Promise<string>)(prefix, ...rest);
  }) as typeof real.mkdtemp;
  return { ...real, default: { ...real, mkdtemp }, mkdtemp };
});

const TOKEN = "stub-token-0123456789";
const IN_MARK = "FR825P-input-bytes-Rk7Tn2";
const OUT_MARK = "FR825P-output-words-Qx4Lb9";
const YT = "https://www.youtube.com/watch?v=aoTest00001&si=trackme&utm_source=share";
const FOLDER = /^ao-copies-\d+-[0-9a-z]+-[0-9A-Za-z]{6}$/;

const GOV = (residency = "") => `identifiability:
  containsIdentifiable: false
  pseudonymizeFileNames: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
captureMethods: [manual_upload, downloader]
sharing:
  locationMetadata: keep
${residency}`;

let kit: Kit;
/** This test's own temporary place, spelled by its real path. */
let temp: string;
const saved = { TMPDIR: process.env.TMPDIR, PATH: process.env.PATH };
const closers: Array<() => Promise<unknown> | unknown> = [];

beforeEach(async () => {
  kit = await makeKit("ao-fr825-private-");
  temp = join(realpathSync(kit.tmp), "T");
  await mkdir(temp);
  process.env.TMPDIR = temp;
  expect(tmpdir()).toBe(temp);
});
afterEach(async () => {
  copySeam.before = undefined;
  copySeam.after = undefined;
  publishSeams.afterFile = undefined;
  fsHooks.mkdtemp = undefined;
  workingCopySeams.locationEnv = undefined;
  for (const c of closers.splice(0)) await c();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await kit.close();
});

// ---------- the stand-in helper ----------

interface HeldJob {
  id: string;
  body: { type: string; input: string; output: string; params: Record<string, unknown> };
  polls: number;
  cancelled: boolean;
  released: boolean;
  texts?: unknown;
  meta?: Record<string, unknown>;
  error?: { code: string; message: string; detail?: string };
}

/** Holds each job ("running") until released, or until it is asked to cancel. */
async function heldWorker(onPost: (job: HeldJob) => Promise<void>, onCancel?: () => Promise<void>) {
  const jobs: HeldJob[] = [];
  /** FR-863: the jobs whose end this stand-in has answered. */
  const ended = new Set<string>();
  let lastId = 0;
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
      const job: HeldJob = { id: `h${++lastId}`, body: JSON.parse(Buffer.concat(chunks).toString("utf8")), polls: 0, cancelled: false, released: false };
      await onPost(job).catch(() => {});
      jobs.push(job);
      return send(202, { id: job.id });
    }
    const m = /^\/jobs\/([^/]+)(\/cancel)?$/.exec(req.url ?? "");
    const job = jobs.find((j) => j.id === m?.[1]);
    if (!job) return send(404, { error: { code: "NOT_FOUND", message: "no" } });
    if (m![2]) {
      // FR-863: a cancel after the job's end was answered is the engine's acknowledgement of that answer, not a cancel of the work.
      if (ended.has(job.id)) {
        return send(202, { id: job.id, status: "cancelled" });
      }
      await onCancel?.();
      job.cancelled = true;
      return send(202, { id: job.id, status: "running" });
    }
    job.polls++;
    if (job.cancelled) return send(200, { id: job.id, status: "cancelled", progress: 0.5 });
    if (!job.released) return send(200, { id: job.id, status: "running", progress: 0.5 });
    if (job.error) return send(200, { id: job.id, status: "failed", progress: 0.5, error: job.error });
    return send(200, { id: job.id, status: "done", progress: 1, result: { output: job.body.output, meta: job.meta ?? {}, ...(job.texts !== undefined ? { texts: job.texts } : {}) } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  return { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: TOKEN, jobs };
}

/** The helper's outputs, in the clear, into the place it was given (as the real tools write them). */
async function writeOutputs(job: HeldJob): Promise<void> {
  if (job.body.type === "audio.transcribe") {
    await mkdir(job.body.output, { recursive: true });
    await writeFile(join(job.body.output, "transcript.vtt"), `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n`);
    await writeFile(join(job.body.output, "segments.json"), JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]));
    return;
  }
  await mkdir(dirname(job.body.output), { recursive: true });
  await writeFile(job.body.output, `${job.body.type} ${OUT_MARK}`);
  if (job.body.type === "pdf.ocr") await writeFile(`${job.body.output}.txt`, `${OUT_MARK} the recognised words of the scan`);
}

function client(worker: { baseUrl: string; token: string }) {
  const c = new WorkerClient({ repo: kit.repo, worker, pollMs: 5 });
  closers.push(() => c.close());
  return c;
}

// ---------- looking at the disk ----------

async function walkFiles(dir: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walkFiles(join(dir, e.name), rel)));
    else out.push(rel);
  }
  return out;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** The files under `root` that hold one of `marks` in the clear (ids left out of the names). */
async function plainFiles(root: string, marks: Array<string | Buffer> = [IN_MARK, OUT_MARK]): Promise<string[]> {
  const found: string[] = [];
  for (const rel of await walkFiles(root)) {
    const raw = await readFile(join(root, rel)).catch(() => null);
    if (raw && marks.some((m) => raw.includes(m))) found.push(rel.replace(UUID, "<id>"));
  }
  return found.sort();
}
const plainInLibrary = (marks?: Array<string | Buffer>) => plainFiles(kit.lib.root, marks);
/** The same under the temporary place, its private folders shown as "<folder>". */
const plainInPrivate = async () => (await plainFiles(temp)).map((f) => f.replace(/^ao-copies-[^/]+\//, "<folder>/"));
const privateFolders = async () => (await readdir(temp)).filter((n) => n.startsWith("ao-copies-")).sort();
/** Entries of the library's work folder that belong to helper jobs. */
const libraryWork = async () => (await readdir(join(kit.lib.root, ".tmp")).catch(() => [] as string[])).filter((n) => n.startsWith("worker-")).sort();
/** What lies in the private folders, without the empty files that only keep a place. */
async function leftInPrivate(): Promise<string[]> {
  return (await walkFiles(temp)).filter((rel) => lstatSync(join(temp, rel)).size > 0);
}

/** Looks through the whole library again and again until `stop`: every unencrypted file it met. */
function watchLibrary(marks?: Array<string | Buffer>) {
  const met = new Set<string>();
  let on = true;
  const done = (async () => {
    while (on) {
      for (const f of await plainInLibrary(marks)) met.add(f);
      await new Promise((r) => setTimeout(r, 2));
    }
  })();
  return async () => {
    on = false;
    await done;
    return [...met].sort();
  };
}

async function until(fn: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

// ---------- projects, sources and jobs ----------

async function source(p: Project, name: string): Promise<{ sf: SourceFile; original: Asset }> {
  const sf = await addSource(kit, p, { type: "interview", title: "Interview", files: [{ path: await scratchFile(kit, name, `RAW ${name} ${IN_MARK}`), role: "original", handling: "copy" }] });
  return { sf, original: sf.assets[0]! };
}

function track<T>(p: Promise<T>) {
  const t = { done: false, run: undefined as unknown as Promise<T | Error> };
  t.run = p.then(
    (v) => v,
    (e: unknown) => e as Error,
  ).finally(() => (t.done = true));
  return t;
}

/** Started as the app starts one: `results` gets what its finish step was handed. `signal` stops it. */
async function transcribe(c: WorkerClient, p: Project, sf: SourceFile, o: { signal?: AbortSignal } = {}) {
  const id = randomUUID();
  const job = await transcriptionJob(kit.repo, p.id, sf.source.id, { model: "tiny" }, { id });
  const results: JobResult[] = [];
  const finish = async (r: JobResult) => {
    results.push(r);
    await job.finish?.(r);
  };
  const t = track(c.submit(p.id, { ...job, finish, ...(o.signal ? { signal: o.signal } : {}) }));
  return { id, results, t };
}
const transcripts = async (p: Project, sf: SourceFile) => (await kit.repo.getSource(p.id, sf.source.id)).assets.filter((a) => a.kind === "transcript");

const journalText = async (p: Project) => {
  const parsed = await readJobJournal(kit.lib.root, kit.repo.getProject(p.id).folder, p.id, projectDataKey(kit.repo, p.id));
  return JSON.stringify([...parsed.records.values()]);
};

// ---------- the walk ----------

describe("decision 38 (b): while a helper job of an encrypted project runs, no file under the library's folder holds a byte of it in the clear", () => {
  it("1. a transcription whose helper writes its texts as files: neither the recording nor the words are met in the library; the helper reads and writes in the private folder; at the end only the sealed transcript is there", async () => {
    const p = await makeProject(kit, GOV(), true);
    const { sf } = await source(p, "interview.mp3");
    let read = "";
    const worker = await heldWorker(async (job) => {
      read = await readFile(job.body.input, "utf8");
      await writeOutputs(job);
    });
    const c = client(worker);
    const looked = watchLibrary();
    const published: string[][] = [];
    publishSeams.afterFile = async () => void published.push(await plainInLibrary());
    const { id, t } = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 1);
    expect(await plainInLibrary()).toEqual([]);
    const { input, output } = worker.jobs[0]!.body;
    const [folder, ...more] = await privateFolders();
    expect(more).toEqual([]);
    expect(folder).toMatch(FOLDER);
    expect(input).toBe(join(temp, folder!, `worker-${id}`, "in", basename(input)));
    expect(output).toBe(join(temp, folder!, `worker-${id}`, "out"));
    expect(read).toContain(IN_MARK);
    worker.jobs[0]!.released = true;
    expect(await t.run).not.toBeInstanceOf(Error);
    expect(published).toEqual([[], []]);
    expect(await looked()).toEqual([]);
    expect(await leftInPrivate()).toEqual([]);
    expect(await libraryWork()).toEqual([]);
    const after = await transcripts(p, sf);
    expect(after).toHaveLength(2);
    for (const a of after) expect((await plainOf(kit, p, a.path)).toString("utf8")).toContain(OUT_MARK);
  });

  it("2. a transcription whose helper hands its texts over: the same", async () => {
    const p = await makeProject(kit, GOV(), true);
    const { sf } = await source(p, "interview.mp3");
    const worker = await heldWorker(async (job) => {
      if (job.body.params.returnText !== true) return writeOutputs(job);
      job.texts = { "segments.json": JSON.stringify([{ start: 0, end: 1, text: OUT_MARK }]), "transcript.vtt": `WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n${OUT_MARK}\n` };
    });
    const looked = watchLibrary();
    const { t } = await transcribe(client(worker), p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 1);
    expect(await plainInLibrary()).toEqual([]);
    expect(await readFile(worker.jobs[0]!.body.input, "utf8")).toContain(IN_MARK);
    worker.jobs[0]!.released = true;
    expect(await t.run).not.toBeInstanceOf(Error);
    expect(await looked()).toEqual([]);
    expect(await leftInPrivate()).toEqual([]);
    expect(await transcripts(p, sf)).toHaveLength(2);
  });

  it("3. a text recognition from its queue: neither the scan nor its words are met in the library", async () => {
    const p = await makeProject(kit, GOV(), true);
    const { sf } = await source(p, "scan.pdf");
    const worker = await heldWorker(writeOutputs);
    const q = new OcrQueue({ repo: kit.repo, worker: client(worker), attempts: 1 });
    closers.push(() => q.dispose());
    const looked = watchLibrary();
    expect(await q.enqueue(p.id, sf.source.id)).toBe(1);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 1);
    expect(await plainInLibrary()).toEqual([]);
    expect(worker.jobs[0]!.body.type).toBe("pdf.ocr");
    expect(worker.jobs[0]!.body.input.startsWith(join(temp, "ao-copies-"))).toBe(true);
    expect(worker.jobs[0]!.body.output.startsWith(join(temp, "ao-copies-"))).toBe(true);
    worker.jobs[0]!.released = true;
    await q.idle();
    expect(await looked()).toEqual([]);
    expect(await leftInPrivate()).toEqual([]);
    expect(await libraryWork()).toEqual([]);
    const text = (await kit.repo.getSource(p.id, sf.source.id)).assets.find((a) => a.kind === "ocr-text")!;
    expect((await plainOf(kit, p, text.path)).toString("utf8")).toContain(OUT_MARK);
  });

  it("4. a viewing copy from its queue: neither the picture nor the viewing copy is met in the library (but for the check copy of task 4)", async () => {
    const p = await makeProject(kit, GOV(), true);
    const { sf, original } = await source(p, "photo.jpg");
    const worker = await heldWorker(writeOutputs);
    const q = new ProxyQueue({ repo: kit.repo, worker: client(worker), attempts: 1 });
    closers.push(() => q.dispose());
    await editPendingProxies(kit.repo, p.id, sf.source.id, () => [{ id: newId(), type: "image.proxy", assetId: original.id, location: "keep", queuedAt: "2026-11-10T09:30:00.000Z" }]);
    const looked = watchLibrary();
    q.enqueue(p.id, sf.source.id);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 1);
    expect(await plainInLibrary()).toEqual([]);
    expect(worker.jobs[0]!.body.type).toBe("image.proxy");
    expect(worker.jobs[0]!.body.input.startsWith(join(temp, "ao-copies-"))).toBe(true);
    worker.jobs[0]!.released = true;
    expect((await q.idle()).map((r) => r.ok)).toEqual([true]);
    expect(await looked()).toEqual([]);
    expect(await leftInPrivate()).toEqual([]);
    expect(await libraryWork()).toEqual([]);
    expect((await kit.repo.getSource(p.id, sf.source.id)).assets.filter((a) => a.kind === "proxy")).toHaveLength(1);
  });

  it("5. a link capture with its own transcription: no downloaded file is met in the library in the clear, nor its transcript; the stored snapshot names no place of this computer", async () => {
    process.env.PATH = `${FAKE_TOOLS_DIR}${delimiter}${saved.PATH ?? ""}`;
    const handle = new IndexHandle(kit.lib.root);
    closers.push(() => handle.close());
    await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
    const p = await makeProject(kit, GOV(), true);
    const worker = await startToolWorker();
    closers.push(() => worker.close());
    // What the downloader and the transcription wrote, taken as the first file of each is sealed (all of it is in the clear then).
    const plain = new Map<string, Buffer>();
    const met = new Set<string>();
    const look = async () => {
      for (const f of await plainInLibrary([...plain.values(), "Welcome to the market."])) met.add(f);
    };
    copySeam.before = async (src) => {
      if (basename(dirname(src)) === "out") for (const rel of await walkFiles(dirname(src))) plain.set(rel, await readFile(join(dirname(src), rel)));
      await look();
    };
    copySeam.after = look;
    const capture = createLinkCapture({ repo: kit.repo, worker: client(worker), index: handle });
    const out = await capture.captureUrl(p.id, YT, { transcribe: true, transcribeModel: "tiny" });
    expect(out).toMatchObject({ status: "created" });
    expect([...plain.keys()].sort()).toEqual(["aoTest00001.en-orig.vtt", "aoTest00001.en.vtt", "aoTest00001.info.json", "aoTest00001.jpg", "aoTest00001.mp4", "segments.json", "transcript.vtt"]);
    await look();
    expect([...met].sort()).toEqual([]);
    expect(worker.submitted.map((j) => j.type)).toEqual(["capture.download", "audio.transcribe"]);
    for (const j of worker.submitted) expect(j.output.startsWith(join(temp, "ao-copies-"))).toBe(true);
    expect(await leftInPrivate()).toEqual([]);
    expect(await libraryWork()).toEqual([]);
    const sf = await kit.repo.getSource(p.id, kit.repo.listSourceIds(p.id)[0]!);
    expect(sf.assets.filter((a) => a.kind === "transcript")).toHaveLength(2);
    for (const a of sf.assets) expect((await plainOf(kit, p, a.path)).toString("utf8")).not.toContain("ao-copies-");
  });
});

// ---------- which projects ----------

describe("decision 38 (b): whose working copies lie in the private folder", () => {
  it("6. a project that is not encrypted works where it did, name for name: the helper gets the file itself, the output is in the library's work folder, and no private folder is made", async () => {
    const p = await makeProject(kit, GOV());
    const { sf, original } = await source(p, "interview.mp3");
    const worker = await heldWorker(writeOutputs);
    const { id, results, t } = await transcribe(client(worker), p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 1);
    const place = join(kit.lib.root, ".tmp", `worker-${id}`);
    expect(worker.jobs[0]!.body).toMatchObject({ input: join(kit.lib.root, ...original.path.split("/")), output: join(place, "out") });
    expect(await libraryWork()).toEqual([`worker-${id}`]);
    worker.jobs[0]!.released = true;
    expect(await t.run).not.toBeInstanceOf(Error);
    expect(results.map((r) => ({ output: r.output, files: [...r.files].sort() }))).toEqual([{ output: join(place, "transcript"), files: ["segments.json", "transcript.vtt"].map((n) => join(place, "transcript", n)) }]);
    expect(await libraryWork()).toEqual([]);
    expect(await privateFolders()).toEqual([]);
    expect(await transcripts(p, sf)).toHaveLength(2);
  });

  const mount = (path: string, over: Partial<MountInfo> = {}): MountInfo => ({ path, removable: false, network: false, ...over });
  /** This computer, with the test's folder (the library in it) on the given kind of place. */
  const places = (over: Partial<MountInfo>): LocationEnv => ({ homeDir: "/home/person", platform: "linux", mounts: [mount("/"), mount(realpathSync(kit.tmp), over)], mountsKnown: true });
  const ONLY = (...kinds: string[]) => GOV(`residency:\n  allowed: [${kinds.join(", ")}]\n`);

  for (const [n, where, over] of [
    ["7", "on a drive", { removable: true }],
    ["8", "in a place the app cannot tell", { uncertain: true }],
  ] as const) {
    it(`${n}. an encrypted project whose rules leave out this computer, its library ${where}: as before, in the library's folder, name for name, until the owner has answered (design paper, section 6)`, async () => {
      workingCopySeams.locationEnv = places(over);
      const p = await makeProject(kit, ONLY("removable", "network"), true);
      const { sf } = await source(p, "interview.mp3");
      const worker = await heldWorker(writeOutputs);
      const { id, results, t } = await transcribe(client(worker), p, sf);
      await until(() => (worker.jobs[0]?.polls ?? 0) > 1);
      const place = join(kit.lib.root, ".tmp", `worker-${id}`);
      const { input, output } = worker.jobs[0]!.body;
      expect([dirname(input), output]).toEqual([join(place, "in"), join(place, "out")]);
      expect(await plainInLibrary()).toEqual([`.tmp/worker-<id>/in/${basename(input)}`, ".tmp/worker-<id>/out/segments.json", ".tmp/worker-<id>/out/transcript.vtt"]);
      expect(await libraryWork()).toEqual([`worker-${id}`]);
      worker.jobs[0]!.released = true;
      expect(await t.run).not.toBeInstanceOf(Error);
      expect(results.map((r) => r.output)).toEqual([join(place, "transcript")]);
      expect(await privateFolders()).toEqual([]);
      expect(await libraryWork()).toEqual([]);
      expect(await plainInLibrary()).toEqual([]);
      expect(await transcripts(p, sf)).toHaveLength(2);
    });
  }

  it("8b. the same, its recording destroyed while the job runs: nothing but the job's own folder is met in the library's work folder, as before", async () => {
    workingCopySeams.locationEnv = places({ removable: true });
    const p = await makeProject(kit, ONLY("removable").replace("containsIdentifiable: false", "containsIdentifiable: true").concat("retention:\n  rawDataDestroyAfter: 2026-12-01\n"), true);
    const sf = await addSource(kit, p, { type: "interview", title: "Interview", identifiable: true, files: [{ path: await scratchFile(kit, "interview.mp3", `RAW ${IN_MARK}`), role: "original", handling: "copy" }] });
    const met: string[][] = [];
    const worker = await heldWorker(writeOutputs, async () => void met.push(await libraryWork()));
    const { id, t } = await transcribe(client(worker), p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 1);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true });
    expect(await t.run).toBeInstanceOf(Error);
    expect(met).toHaveLength(1); // as the helper was asked to stop
    expect(met[0]).toContain(`worker-${id}`);
    expect(met[0]!.filter((n) => !n.startsWith(`worker-${id}`))).toEqual([]);
    expect(await libraryWork()).toEqual([]);
    expect(await privateFolders()).toEqual([]);
    expect(await plainInLibrary()).toEqual([]);
  });

  it("9. an encrypted project on a drive whose rules allow this computer, and one whose rules leave it out in a network place: in the private folder", async () => {
    const worker = await heldWorker(writeOutputs);
    const c = client(worker);
    for (const [kinds, over] of [
      [["device", "removable"], { removable: true }],
      [["removable", "network"], { network: true }],
    ] as const) {
      workingCopySeams.locationEnv = places(over);
      const p = await makeProject(kit, ONLY(...kinds), true);
      const { sf } = await source(p, "interview.mp3");
      const looked = watchLibrary();
      const before = worker.jobs.length;
      const { t } = await transcribe(c, p, sf);
      await until(() => (worker.jobs[before]?.polls ?? 0) > 1);
      expect(worker.jobs[before]!.body.input.startsWith(join(temp, "ao-copies-"))).toBe(true);
      worker.jobs[before]!.released = true;
      expect(await t.run).not.toBeInstanceOf(Error);
      expect(await looked()).toEqual([]);
      expect(await transcripts(p, sf)).toHaveLength(2);
    }
  });
});

// ---------- no safe folder ----------

describe("decision 38 (b): when no safe private folder can be made, the job fails; nothing falls back to the library's folder", () => {
  for (const [n, what, place] of [
    ["10", "the temporary place lies in the library", () => join(kit.lib.root, "Inbox")],
    ["11", "the temporary place is not there", () => join(temp, "not-there")],
  ] as const) {
    it(`${n}. ${what}: the job fails with the words any failed job has, the helper is never asked, and nothing of the file is met in the clear`, async () => {
      const p = await makeProject(kit, GOV(), true);
      const { sf } = await source(p, "interview.mp3");
      const worker = await heldWorker(writeOutputs);
      const looked = watchLibrary();
      if (n === "10") await mkdir(place());
      process.env.TMPDIR = place();
      const { t } = await transcribe(client(worker), p, sf);
      await until(() => t.done || worker.jobs.length > 0);
      expect(worker.jobs).toEqual([]);
      const err = (await t.run) as WorkerJobError;
      expect(err).toBeInstanceOf(WorkerJobError);
      expect({ code: err.code, message: err.message }).toEqual({ code: "FAILED", message: "the job failed" });
      expect(await looked()).toEqual([]);
      expect(await libraryWork()).toEqual([]);
      if (n === "10") expect(await readdir(place())).toEqual([]);
      expect(await privateFolders()).toEqual([]);
      expect(await transcripts(p, sf)).toEqual([]);
    });
  }

  it("12. a full disk is told as one: the error keeps its code and names no place", async () => {
    const p = await makeProject(kit, GOV(), true);
    const { sf } = await source(p, "interview.mp3");
    const worker = await heldWorker(writeOutputs);
    fsHooks.mkdtemp = (prefix) => {
      if (!prefix.includes("ao-copies-")) return;
      throw Object.assign(new Error(`ENOSPC: no space left on device, mkdtemp '${prefix}XXXXXX'`), { code: "ENOSPC", errno: -28, syscall: "mkdtemp", path: `${prefix}XXXXXX` });
    };
    const { t } = await transcribe(client(worker), p, sf);
    await until(() => t.done || worker.jobs.length > 0);
    expect(worker.jobs).toEqual([]);
    const err = (await t.run) as NodeJS.ErrnoException;
    expect(err.code).toBe("ENOSPC");
    expect(said(err)).not.toContain(temp);
    expect(said(err)).not.toContain("ao-copies-");
    expect(await plainInLibrary()).toEqual([]);
  });
});

/** Everything an error says: its words, its stack, its fields, and those of what caused it. */
function said(err: unknown): string {
  const out: string[] = [];
  for (let e: unknown = err; e instanceof Error; e = e.cause) out.push(e.message, e.stack ?? "", JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => k !== "cause"))));
  return out.join("\n");
}

// ---------- how a job ends ----------

describe("decision 38 (b): a job's copy goes with the job", () => {
  it("13. a job that fails and one that is stopped leave nothing in either place; neither the error, nor the job's record, nor the audit log names the private folder, though the helper's words do", async () => {
    const p = await makeProject(kit, GOV(), true);
    const { sf } = await source(p, "interview.mp3");
    const worker = await heldWorker(writeOutputs);
    const c = client(worker);
    const failed = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 1);
    expect(await plainInPrivate()).toEqual([expect.stringMatching(/^<folder>\/worker-<id>\/in\/[^/]+$/), "<folder>/worker-<id>/out/segments.json", "<folder>/worker-<id>/out/transcript.vtt"]);
    const records = [await journalText(p)];
    const { input, output } = worker.jobs[0]!.body;
    worker.jobs[0]!.error = { code: "TOOL_FAILED", message: `the tool could not read ${input}`, detail: `ffmpeg: ${input}: Invalid data\n${output}/segments.json: not written` };
    worker.jobs[0]!.released = true;
    const err = (await failed.t.run) as WorkerJobError;
    expect(err).toBeInstanceOf(WorkerJobError);
    expect(err.code).toBe("TOOL_FAILED");
    expect(err.message).toBe("the tool could not read <path>");
    expect(await leftInPrivate()).toEqual([]);
    expect(await libraryWork()).toEqual([]);
    records.push(await journalText(p));

    const stop = new AbortController();
    const stopped = await transcribe(c, p, sf, { signal: stop.signal });
    await until(() => (worker.jobs[1]?.polls ?? 0) > 1);
    expect(await plainInPrivate()).toHaveLength(3);
    stop.abort();
    expect(await stopped.t.run).toMatchObject({ code: "CANCELLED" });
    expect(worker.jobs[1]!.cancelled).toBe(true);
    expect(await leftInPrivate()).toEqual([]);
    expect(await libraryWork()).toEqual([]);
    records.push(await journalText(p));

    for (const text of [said(err), ...records, JSON.stringify(await auditEvents(kit, p))]) {
      expect(text).not.toContain("ao-copies-");
      expect(text).not.toContain(temp);
    }
    expect(records.at(-1)).toContain(failed.id);
    expect(await plainInLibrary()).toEqual([]);
  });

  it("13b. nor does what the helper says of its result: a file it wrote is named where the library keeps it, any other place in the job's folder is left out", async () => {
    const p = await makeProject(kit, GOV(), true);
    const { sf } = await source(p, "interview.mp3");
    const worker = await heldWorker(writeOutputs);
    const { results, t } = await transcribe(client(worker), p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 1);
    const { input, output } = worker.jobs[0]!.body;
    worker.jobs[0]!.meta = { model: "tiny", wrote: join(output, "segments.json"), note: `read ${input} twice`, more: [{ from: input }] };
    worker.jobs[0]!.released = true;
    expect(await t.run).not.toBeInstanceOf(Error);
    const segments = results[0]!.files.find((f) => f.endsWith("segments.json"));
    expect(segments?.startsWith(join(kit.lib.root, ".tmp"))).toBe(true);
    expect(results[0]!.meta).toEqual({ model: "tiny", wrote: segments, note: "read <path>", more: [{ from: "<path>" }] });
    for (const text of [await journalText(p), JSON.stringify(await auditEvents(kit, p))]) expect(text).not.toContain("ao-copies-");
  });

  it("14. a job the library's close ends takes its copy with it, also when its last step comes after the close", async () => {
    const p = await makeProject(kit, GOV(), true);
    const { sf } = await source(p, "interview.mp3");
    const worker = await heldWorker(writeOutputs);
    const c = client(worker);
    // Held as its input has been unsealed: no close waits for a job there.
    let copied!: () => void;
    const isCopied = new Promise<void>((r) => (copied = r));
    let go!: () => void;
    const goes = new Promise<void>((r) => (go = r));
    closers.unshift(go);
    copySeam.after = async (_src, dest) => {
      if (basename(dirname(dest)) !== "in") return;
      copied();
      await goes;
    };
    const stop = new AbortController();
    const { t } = await transcribe(c, p, sf, { signal: stop.signal });
    await isCopied;
    expect(await plainInPrivate()).toEqual([expect.stringMatching(/^<folder>\/worker-<id>\/in\/[^/]+$/)]);
    stop.abort(new JobInterruptedError());
    await c.close();
    await kit.lib.close();
    expect(t.done).toBe(false);
    go();
    expect(await t.run).toBeInstanceOf(Error);
    expect(worker.jobs).toEqual([]);
    expect(await leftInPrivate()).toEqual([]);
    expect(await libraryWork()).toEqual([]);
  });

  it("15. a lock and an unlock of another project, and what the unlock clears, take neither of the job's two folders: it goes on and its transcript is stored; what no job uses goes", async () => {
    const other = await makeProject(kit, GOV(), true);
    const p = await makeProject(kit, GOV(), true);
    const { sf } = await source(p, "interview.mp3");
    const worker = await heldWorker(writeOutputs);
    const c = client(worker);
    const { id, t } = await transcribe(c, p, sf);
    await until(() => (worker.jobs[0]?.polls ?? 0) > 1);
    const { input, output } = worker.jobs[0]!.body;
    const [folder] = await privateFolders();
    expect(folder).toMatch(FOLDER);
    // Left by a job whose removal the system refused.
    const left = join(temp, folder!, `worker-${randomUUID()}`);
    await mkdir(left);
    await writeFile(join(left, "part"), IN_MARK);

    await kit.repo.lockProject(other.id);
    await kit.repo.unlockProject(other.id, PASS);
    await c.resumePending(other.id);
    await c.resumePending();
    expect(existsSync(left)).toBe(false);
    expect(await readFile(input, "utf8")).toContain(IN_MARK);
    expect(await readFile(join(output, "transcript.vtt"), "utf8")).toContain(OUT_MARK);
    expect(await libraryWork()).toEqual([`worker-sealed-${id}`]);
    expect(await readdir(join(kit.lib.root, ".tmp", `worker-sealed-${id}`))).toEqual([]);
    expect(await privateFolders()).toEqual([folder]);

    worker.jobs[0]!.released = true;
    expect(await t.run).not.toBeInstanceOf(Error);
    expect(await transcripts(p, sf)).toHaveLength(2);
    expect(await leftInPrivate()).toEqual([]);
    expect(await libraryWork()).toEqual([]);
  });

  // `/var/tmp`: a place the stored details' own list of temporary places does not name (as `/tmp` it does).
  it.runIf(process.platform === "linux")("16. the stored details of a capture name no place in the private folder, wherever the person's temporary place really is", async () => {
    const far = await mkdtemp("/var/tmp/ao-fr825-private-");
    closers.push(() => rm(far, { recursive: true, force: true }));
    await symlink(far, join(temp, "spelled-otherwise"));
    process.env.TMPDIR = join(temp, "spelled-otherwise");
    const folder = await privateFolder(kit.lib.root);
    expect(folder.startsWith(`${far}/ao-copies-`)).toBe(true);
    expect(stripSnapshot({ title: "Market day", note: join(folder, "worker-1", "out", "a.mp4"), list: [`${folder}/worker-1/x`, "kept"] })).toEqual({ title: "Market day", list: ["kept"] });
  });
});
