/**
 * FR-838 (points 1 and 3): a pending job whose input file was destroyed is ended quietly at the next resume.
 *
 * (1) An OCR or viewing-copy record left pending after a destruction of its input (the note that ends it was never
 * written) is ended as cancelled at the rerun: nothing is sent to the worker, no failure is recorded or reported. Both
 * kinds of record: one linked to an asset (whose status is destroyed) and one that names only a path (whose asset is
 * destroyed). A record whose input still exists runs as before.
 * (3) A transcription the rerun ends because its recording was destroyed leaves no `queued` row in the index's jobs.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, SourceFile } from "@ao/core";
import { addSource, makeKit, makeProject, scratchFile, type Kit } from "./export/test-kit.js";
import { IndexHandle } from "./index/index.js";
import { readJobJournal } from "./job-journal.js";
import { projectDataKey } from "./repo/repo.js";
import { destroyRaw } from "./retention.js";
import { transcriptionJob, transcriptionRerun } from "./transcription-jobs.js";
import { WorkerClient, WorkerUnavailableError, type WorkerJob } from "./worker-client.js";
import { stubWorker, type StubJob } from "./worker-testing.js";

const GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
sharing:
  locationMetadata: keep
`;
const DAY = new Date("2026-12-02T10:15:00.000Z");

let kit: Kit;
let handle: IndexHandle;
const closers: Array<() => Promise<void> | void> = [];

beforeEach(async () => {
  kit = await makeKit("ao-fr838-");
  handle = new IndexHandle(kit.lib.root);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of closers.splice(0)) await c();
  handle.close();
  await kit.close();
});

/** A worker that writes each job's output and finishes; the jobs it was sent are in `seen`. */
async function okWorker(seen: StubJob[]) {
  return stubWorker(
    async (job) => {
      seen.push(job);
      await mkdir(dirname(job.body.output), { recursive: true });
      await writeFile(job.body.output, "out");
      return { status: "done", result: { output: job.body.output, meta: {} } };
    },
    { closers },
  );
}
/** A worker that, like the real one, fails a job whose input does not exist, else writes its output. */
async function strictWorker(seen: StubJob[]) {
  return stubWorker(
    async (job) => {
      seen.push(job);
      if (!existsSync(job.body.input)) return { status: "failed", error: { code: "INPUT_NOT_FOUND", message: "the input file does not exist" } };
      await mkdir(dirname(job.body.output), { recursive: true });
      await writeFile(job.body.output, "out");
      return { status: "done", result: { output: job.body.output, meta: {} } };
    },
    { closers },
  );
}
/** A worker address that refuses connections. */
async function downWorker() {
  const w = await stubWorker(() => ({ status: "done" }), { closers });
  await closers.pop()!();
  return w;
}
function client(worker: { baseUrl: string; token: string }) {
  const c = new WorkerClient({ repo: kit.repo, worker, index: handle, pollMs: 5 });
  closers.push(() => c.close());
  return c;
}

const tmpOut = (prefix: string, name: string) => join(kit.lib.root, ".tmp", `${prefix}${randomUUID()}`, name);
const abs = (rel: string) => join(kit.lib.root, ...rel.split("/"));

async function journalOf(p: Project) {
  const parsed = await readJobJournal(kit.lib.root, kit.repo.getProject(p.id).folder, p.id, projectDataKey(kit.repo, p.id));
  return [...parsed.records.values()].map((r) => ({ id: r.id, status: r.status, error: r.error }));
}
const rowOf = (id: string) => handle.db.prepare("SELECT status FROM jobs WHERE id = ?").get(id) as { status: string } | undefined;

/** Leaves `job` pending in the journal (the worker could not be reached). */
async function leavePending(p: Project, job: WorkerJob & { id?: string }): Promise<string> {
  await expect(client(await downWorker()).submit(p.id, job)).rejects.toBeInstanceOf(WorkerUnavailableError);
  const [rec] = await journalOf(p);
  expect(rec).toMatchObject({ status: "queued" });
  return rec!.id;
}

async function copiedScan(p: Project): Promise<SourceFile> {
  return addSource(kit, p, {
    type: "interview",
    title: "Scan",
    identifiable: true,
    files: [{ path: await scratchFile(kit, "scan.pdf", "RAW scan bytes"), role: "original", handling: "copy" }],
  });
}
async function linkedPhoto(p: Project): Promise<SourceFile> {
  return addSource(kit, p, {
    type: "interview",
    title: "Photo",
    identifiable: true,
    files: [{ path: await scratchFile(kit, "photo.jpg", "RAW photo bytes"), role: "original", handling: "link" }],
  });
}

/** The repo reads the asset as destroyed (a linked file's record cannot be destroyed through the app's own doors). */
function readAsDestroyed(sourceId: string, assetId: string): void {
  const real = kit.repo.getSource.bind(kit.repo);
  vi.spyOn(kit.repo, "getSource").mockImplementation(async (pid: string, sid: string) => {
    const sf = await real(pid, sid);
    if (sid !== sourceId) return sf;
    return { ...sf, assets: sf.assets.map((a) => (a.id === assetId ? { ...a, status: "destroyed" as const, destroyedAt: DAY.toISOString() } : a)) };
  });
}

describe("FR-838 (1): a pending OCR or viewing-copy record whose input was destroyed ends quietly at the rerun", () => {
  it("a record naming only a path, whose asset was destroyed: ends cancelled, nothing sent, no failure recorded or reported", async () => {
    const p = await makeProject(kit, GOV);
    const sf = await copiedScan(p);
    const original = sf.assets[0]!;
    const id = await leavePending(p, { type: "pdf.ocr", input: abs(original.path), output: tmpOut("worker-ocr-", "ocr.pdf"), params: {}, entity: { type: "asset", id: original.id } });
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    const seen: StubJob[] = [];
    const told: unknown[] = [];
    const out = await client(await okWorker(seen)).resumePending(p.id, { prepare: () => ({ onEnd: (o) => void told.push(o) }) });
    expect(seen).toEqual([]);
    expect(out).toEqual([]);
    expect(told.filter((o) => (o as { error?: unknown }).error !== undefined)).toEqual([]);
    expect(await journalOf(p)).toEqual([{ id, status: "cancelled", error: "CANCELLED" }]);
    expect(rowOf(id)?.status).toBe("cancelled");
  });

  it("a record linked to an asset whose status is destroyed: ends cancelled, nothing sent, no failure recorded or reported", async () => {
    const p = await makeProject(kit, GOV);
    const sf = await linkedPhoto(p);
    const asset = sf.assets[0]!;
    expect(asset.linked).toBeDefined();
    const id = await leavePending(p, {
      type: "image.proxy",
      input: asset.linked!.absolutePath,
      inputAsset: { sourceId: sf.source.id, assetId: asset.id },
      output: tmpOut("worker-proxy-", "proxy.jpg"),
      params: {},
    });
    readAsDestroyed(sf.source.id, asset.id);
    const seen: StubJob[] = [];
    const out = await client(await okWorker(seen)).resumePending(p.id);
    expect(seen).toEqual([]);
    expect(out).toEqual([]);
    expect(await journalOf(p)).toEqual([{ id, status: "cancelled", error: "CANCELLED" }]);
    expect(rowOf(id)?.status).toBe("cancelled");
  });

  it("a record whose input still exists (by path, or linked) runs as before", async () => {
    const p = await makeProject(kit, GOV);
    const scan = (await copiedScan(p)).assets[0]!;
    const photo = await linkedPhoto(p);
    const asset = photo.assets[0]!;
    await leavePending(p, { type: "pdf.ocr", input: abs(scan.path), output: tmpOut("worker-ocr-", "ocr.pdf"), params: {} });
    await expect(
      client(await downWorker()).submit(p.id, { type: "image.proxy", input: asset.linked!.absolutePath, inputAsset: { sourceId: photo.source.id, assetId: asset.id }, output: tmpOut("worker-proxy-", "proxy.jpg"), params: {} }),
    ).rejects.toBeInstanceOf(WorkerUnavailableError);
    const seen: StubJob[] = [];
    const out = await client(await okWorker(seen)).resumePending(p.id);
    expect(seen.map((j) => j.body.input).sort()).toEqual([abs(scan.path), asset.linked!.absolutePath].sort());
    expect(out.map((o) => o.error)).toEqual([undefined, undefined]);
    expect((await journalOf(p)).map((r) => r.status)).toEqual(["done", "done"]);
  });
});

describe("FR-838 (1): a pending record whose input is missing but not destroyed is settled as before", () => {
  /** The rerun fails the record once as a missing input; asked again, nothing more happens. */
  async function failsOnceAsMissing(p: Project, id: string): Promise<void> {
    const out = await client(await strictWorker([])).resumePending(p.id);
    expect(out.map((o) => (o.error as { code?: string } | undefined)?.code)).toEqual(["INPUT_NOT_FOUND"]);
    expect(await journalOf(p)).toEqual([{ id, status: "failed", error: "INPUT_NOT_FOUND" }]);
    expect(await client(await strictWorker([])).resumePending(p.id)).toEqual([]);
  }

  it("a record naming only a path, whose file was removed outside the app while its asset is live: fails once as a missing input", async () => {
    const p = await makeProject(kit, GOV);
    const original = (await copiedScan(p)).assets[0]!;
    const id = await leavePending(p, { type: "pdf.ocr", input: abs(original.path), output: tmpOut("worker-ocr-", "ocr.pdf"), params: {} });
    await rm(abs(original.path), { force: true });
    await failsOnceAsMissing(p, id);
  });

  it("a record naming only a path that matches no asset, whose file is gone: fails once as a missing input", async () => {
    const p = await makeProject(kit, GOV);
    await copiedScan(p);
    const stray = join(kit.lib.root, "stray", "scan.pdf");
    await mkdir(dirname(stray), { recursive: true });
    await writeFile(stray, "stray bytes");
    const id = await leavePending(p, { type: "pdf.ocr", input: stray, output: tmpOut("worker-ocr-", "ocr.pdf"), params: {} });
    await rm(stray, { force: true });
    await failsOnceAsMissing(p, id);
  });

  it("a record naming only a path whose file is gone, when reading the sources fails: settled as before (fails once as a missing input)", async () => {
    const p = await makeProject(kit, GOV);
    const original = (await copiedScan(p)).assets[0]!;
    const id = await leavePending(p, { type: "pdf.ocr", input: abs(original.path), output: tmpOut("worker-ocr-", "ocr.pdf"), params: {} });
    await rm(abs(original.path), { force: true });
    const read = vi.spyOn(kit.repo, "getSource").mockRejectedValueOnce(new Error("the source could not be read"));
    await failsOnceAsMissing(p, id);
    expect(read).toHaveBeenCalled();
  });

  it("a record naming only a path whose file is gone, at which a LINKED asset (destroyed) lies: not taken for a destroyed copy, fails once as a missing input", async () => {
    const p = await makeProject(kit, GOV);
    const inside = join(kit.lib.root, "linked", "photo.jpg");
    await mkdir(dirname(inside), { recursive: true });
    await writeFile(inside, "RAW photo bytes");
    const sf = await addSource(kit, p, { type: "interview", title: "Photo", identifiable: true, files: [{ path: inside, role: "original", handling: "link" }] });
    const asset = sf.assets[0]!;
    expect(asset.linked).toBeDefined();
    const id = await leavePending(p, { type: "image.proxy", input: inside, output: tmpOut("worker-proxy-", "proxy.jpg"), params: {} });
    await rm(inside, { force: true });
    readAsDestroyed(sf.source.id, asset.id);
    await failsOnceAsMissing(p, id);
  });

  it("a transcription naming no recording, whose stored path is a destroyed copy, is rerun on the source's other recording and not cancelled", async () => {
    const p = await makeProject(kit, GOV);
    const sf = await addSource(kit, p, {
      type: "interview",
      title: "Interview",
      identifiable: true,
      files: [
        { path: await scratchFile(kit, "first.mp3", "RAW first audio"), role: "original", handling: "copy" },
        { path: await scratchFile(kit, "second.mp3", "RAW second audio"), role: "original", handling: "copy" },
      ],
    });
    const [first, second] = sf.assets;
    const id = randomUUID();
    const { entity: _named, ...job } = await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id });
    expect(job.input).toBe(abs(first!.path));
    await leavePending(p, job);
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [first!.id], "tester");
    expect(existsSync(abs(first!.path))).toBe(false);
    const seen: StubJob[] = [];
    const w = await stubWorker(
      async (j) => {
        seen.push(j);
        await mkdir(j.body.output, { recursive: true });
        await writeFile(join(j.body.output, "segments.json"), JSON.stringify([{ start: 0, end: 1, text: "Hi.", lang: "en", flags: [] }]));
        await writeFile(join(j.body.output, "transcript.vtt"), "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHi.\n");
        return { status: "done", result: { output: j.body.output, meta: { model: "small", detectedLanguages: ["en"], flaggedCount: 0 } } };
      },
      { closers },
    );
    const out = await client(w).resumePending(p.id, { prepare: (rec) => transcriptionRerun(kit.repo, rec, undefined, handle) });
    expect(seen.map((j) => j.body.input)).toEqual([abs(second!.path)]);
    expect(out.map((o) => o.error)).toEqual([undefined]);
    expect(await journalOf(p)).toEqual([{ id, status: "done", error: undefined }]);
  });
});

describe("FR-838 (3): the rerun's cancel of a transcription whose recording was destroyed reaches the index", () => {
  it("the jobs row is no longer queued after the rerun", async () => {
    const p = await makeProject(kit, GOV);
    const sf = await addSource(kit, p, {
      type: "interview",
      title: "Interview",
      identifiable: true,
      files: [{ path: await scratchFile(kit, "interview.mp3", "RAW interview audio"), role: "original", handling: "copy" }],
    });
    const original = sf.assets[0]!;
    const id = randomUUID();
    await leavePending(p, await transcriptionJob(kit.repo, p.id, sf.source.id, {}, { id }));
    expect(rowOf(id)?.status).toBe("queued");
    kit.clock.now = DAY;
    await destroyRaw(kit.repo, p.id, [original.id], "tester");
    const seen: StubJob[] = [];
    await client(await okWorker(seen)).resumePending(p.id, { prepare: (rec) => transcriptionRerun(kit.repo, rec, undefined, handle) });
    expect(seen).toEqual([]);
    expect(await journalOf(p)).toEqual([{ id, status: "cancelled", error: "CANCELLED" }]);
    expect(rowOf(id)?.status).toBe("cancelled");
  });
});
