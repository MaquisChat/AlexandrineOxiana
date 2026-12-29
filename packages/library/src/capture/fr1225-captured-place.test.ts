/**
 * FR-1225 (6), tests only: a link capture stores a downloaded recording, film or picture without a look at the file's own
 * place. The capture asks the store with what the post's details say (`placeAllowed`); the downloaded file itself is
 * never read. So in a project that hides places and is not encrypted, the file a drop into the app would refuse
 * (`import/attach.test.ts`, "FR-1225") is stored by a saved link, readable, with its position or its whole route.
 *
 * Two parts, kept apart:
 *  - "as it is today": what a run shows now. These are NOT the wanted behaviour; they pin the fault so that it is seen.
 *  - "what should hold" (`it.fails`): the one statement every repair gives, whichever way the open question is decided
 *    (refuse the post, or keep it without the located file): no original that is stored unencrypted may hold a place.
 * The files are synthetic (`extract/place-testing.ts`), the worker is a stand-in; the reader is the real one, not a stub.
 */
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type { AuditEvent, Project } from "@ao/core";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPEN_GOV, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { shutdownExif } from "../extract/exif.js";
import { extractMetadata } from "../extract/index.js";
import { ROUTE_POINT, asJpeg, placeFilm, placePhoto, type PlaceBlock } from "../extract/place-testing.js";
import { LOCATED_MEDIA, mayHaveLocation } from "../import/resolve.js";
import { projectPolicy, wouldRefuse } from "../repo/repo.js";
import type { JobResult, WorkerClient } from "../worker-client.js";
import { createLinkCapture } from "./link-capture.js";

const YT = "https://www.youtube.com/watch?v=aoTest00001";
const ID = "aoTest00001";

/** `OPEN_GOV` names no rule for places, so it hides them (the default is coarsen); each project here says its rule itself. */
const gov = (mode: "coarsen" | "strip" | "keep", atRest = "optional") =>
  `${OPEN_GOV.replace("atRest: optional", `atRest: "${atRest}"`)}sharing:\n  locationMetadata: ${mode}\n`;

interface Download {
  name: string;
  /** The file as the stand-in worker writes it, and the type a drop of the same file would be given. */
  file: string;
  mime: string;
  bytes: () => Buffer;
  /** A film without any place that comes with it (a preview picture alone would be a post saved in part). */
  beside?: { file: string; mime: string; bytes: () => Buffer };
}

/** 51 degrees 25 minutes 29.4 seconds north, 13 degrees 24 minutes 7.4 seconds east: a whole position, as a phone writes it. */
const PHOTO_PLACE: PlaceBlock = { lat: [[51, 1], [25, 1], [294, 10]], latRef: "N", lon: [[13, 1], [24, 1], [74, 10]], lonRef: "E" };
const ROUTE = { track: [ROUTE_POINT, ROUTE_POINT] };
const DOWNLOADS: Download[] = [
  { name: "a recording with a recorded route", file: `${ID}.m4a`, mime: "audio/mp4", bytes: () => placeFilm("m4a", ROUTE) },
  { name: "a film with a recorded route", file: `${ID}.mov`, mime: "video/quicktime", bytes: () => placeFilm("mov", ROUTE) },
  { name: "a recording with a position of its own", file: `${ID}.m4a`, mime: "audio/mp4", bytes: () => placeFilm("m4a", { keys: "+40.6892-074.0445/" }) },
  { name: "a preview picture with a position", file: `${ID}.jpg`, mime: "image/jpeg", bytes: () => asJpeg(placePhoto(PHOTO_PLACE)), beside: { file: `${ID}.mov`, mime: "video/quicktime", bytes: () => placeFilm("mov", {}) } },
];

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-capture-place-");
});
afterEach(async () => {
  await kit.close();
});
afterAll(async () => {
  await shutdownExif();
});

/** A stand-in worker: the download writes the post's details (no place in them) and one file, both plain. */
function fakeWorker(d: Download): WorkerClient {
  return {
    async submit(_projectId: string, job: { type: string; output: string }): Promise<JobResult> {
      await mkdir(job.output, { recursive: true });
      const info = join(job.output, `${ID}.info.json`);
      const media = join(job.output, d.file);
      await writeFile(info, JSON.stringify({ id: ID, title: "A walk", uploader: "Ama Test" }));
      await writeFile(media, d.bytes());
      const files = [media];
      if (d.beside) {
        files.unshift(join(job.output, d.beside.file));
        await writeFile(files[0]!, d.beside.bytes());
      }
      return { id: "job-1", type: job.type, output: job.output, files: [info, ...files], meta: { infoJson: [info], files, tool: "yt-dlp", toolVersion: "1" }, encrypted: false } as unknown as JobResult;
    },
  } as unknown as WorkerClient;
}

async function auditEvents(p: Project): Promise<AuditEvent[]> {
  const dir = join(kit.lib.root, p.folder, "audit");
  const out: AuditEvent[] = [];
  for (const f of (await readdir(dir)).sort()) {
    for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line) as AuditEvent);
  }
  return out;
}

/** The decisions the audit holds of a store that was allowed. A capture must add to them: a store leaves its entry. */
async function allowedStores(p: Project): Promise<number> {
  return (await auditEvents(p)).filter((e) => e.action === "store" && e.decision?.result === "allow").length;
}

/**
 * The project's rule as it is stored, and whether a store that names a place would be refused there. Asked before each
 * capture, so that a test cannot run in another kind of project than its title says.
 */
async function ruleOf(p: Project) {
  const policy = await projectPolicy(kit.repo, p.id);
  return {
    atRest: policy?.encryption.atRest,
    places: policy?.sharing.locationMetadata,
    refusesPlace: await wouldRefuse(kit.repo, p.id, [{ action: "store", store: { identifiable: false, hasLocation: true } }]),
  };
}

/**
 * The capture stored a new source. (Its answer is "needs-review", not "created": the stand-in's sparse details leave
 * fields to look at. Either is a store.)
 */
function expectStored(out: { status: string; sourceId?: string | undefined }): void {
  expect(["created", "needs-review"]).toContain(out.status);
  expect(out.sourceId).toBeTypeOf("string");
}

/** The capture of the one link. */
async function capture(p: Project, d: Download) {
  const [out] = await createLinkCapture({ repo: kit.repo, worker: fakeWorker(d) }).captureUrls(p.id, [YT], { transcribe: false });
  return { out: out! };
}

/** What a drop of a file with this ending would be given as its type. */
const TYPE_BY_ENDING: Record<string, string> = { ".m4a": "audio/mp4", ".mov": "video/quicktime", ".jpg": "image/jpeg" };

/**
 * Every original of the project that lies unencrypted and is a picture, film or recording that may hold a place:
 * [type, place]. The type is taken from the file's ending, not from the type the store recorded (that only where the
 * ending is unknown): a store of the same readable bytes under another recorded type must not count as mended.
 */
async function readablePlaces(p: Project): Promise<Array<[string, boolean]>> {
  const found: Array<[string, boolean]> = [];
  for (const id of kit.repo.listSourceIds(p.id)) {
    for (const a of (await kit.repo.getSource(p.id, id)).assets) {
      const mime = TYPE_BY_ENDING[extname(a.path).toLowerCase()] ?? a.mime;
      if (a.role !== "original" || a.encrypted || !LOCATED_MEDIA.test(mime)) continue;
      const read = await extractMetadata(join(kit.lib.root, a.path), mime);
      if (mayHaveLocation(mime, read)) found.push([mime, !!(read.media?.gps || read.media?.locationText)]);
    }
  }
  return found;
}

describe("FR-1225 (6): the control, without which the rest proves nothing", () => {
  it.each(DOWNLOADS)("the reader finds the place in $name, under the type a drop would give it", async (d) => {
    const path = join(kit.tmp, d.file);
    await writeFile(path, d.bytes());
    const read = await extractMetadata(path, d.mime);
    // Found, not only assumed because the file could not be read.
    expect({ found: !!(read.media?.gps || read.media?.locationText), media: read.media }).toMatchObject({ found: true });
    expect(mayHaveLocation(d.mime, read)).toBe(true);
    if (d.beside) {
      const other = join(kit.tmp, d.beside.file);
      await writeFile(other, d.beside.bytes());
      expect(mayHaveLocation(d.beside.mime, await extractMetadata(other, d.beside.mime))).toBe(false);
    }
  });
});

for (const mode of ["coarsen", "strip"] as const) {
  describe(`FR-1225 (6), as it is today, not as it should be: locationMetadata ${mode} in a project that is not encrypted`, () => {
    it.each(DOWNLOADS)("the saved link stores $name readable, with the place in it, and the audit knows of no place", async (d) => {
      const p = await makeProject(kit, gov(mode), false);
      expect(await ruleOf(p)).toEqual({ atRest: "optional", places: mode, refusesPlace: true });
      const before = await allowedStores(p);
      const { out } = await capture(p, d);
      expectStored(out);
      const sf = await kit.repo.getSource(p.id, out.sourceId!);
      const stored = sf.assets.filter((a) => a.role === "original" && LOCATED_MEDIA.test(a.mime));
      const kept = stored.find((a) => a.mime === d.mime)!;
      expect(stored.map((a) => [a.mime, a.encrypted === true]).sort()).toEqual([[d.mime, false], ...(d.beside ? [[d.beside.mime, false]] : [])].sort());
      // The stored bytes are the downloaded ones, and the place is still in them.
      expect((await readFile(join(kit.lib.root, kept.path))).equals(d.bytes())).toBe(true);
      expect(await readablePlaces(p)).toEqual([[d.mime, true]]);
      // The store was audited; no refusal, and no store under a location condition.
      expect(await allowedStores(p)).toBeGreaterThan(before);
      const decisions = (await auditEvents(p)).filter((e) => e.decision);
      expect(decisions.filter((e) => e.decision!.result === "deny")).toEqual([]);
      expect(decisions.filter((e) => JSON.stringify(e.decision!.conditions ?? []).includes("location"))).toEqual([]);
    });

    // `it.fails`: this states what should hold; when the fault is mended this turns red, and becomes a plain `it`.
    // It says nothing of how the capture then ends (refused, or stored without the file): that is not decided.
    it.fails.each(DOWNLOADS)("what should hold: after the saved link no readable original holds a place ($name)", async (d) => {
      const p = await makeProject(kit, gov(mode), false);
      expect(await ruleOf(p)).toEqual({ atRest: "optional", places: mode, refusesPlace: true });
      await capture(p, d);
      expect(await readablePlaces(p)).toEqual([]);
    });
  });
}

describe('FR-1225 (6), as it is today, not as it should be: encryption atRest "off" (the rule\'s own refusal for a drop)', () => {
  it("the saved link stores a recording with a recorded route readable, and nothing is refused", async () => {
    const p = await makeProject(kit, gov("strip", "off"), false);
    expect(await ruleOf(p)).toEqual({ atRest: "off", places: "strip", refusesPlace: true });
    const before = await allowedStores(p);
    const { out } = await capture(p, DOWNLOADS[0]!);
    expectStored(out);
    expect(await readablePlaces(p)).toEqual([["audio/mp4", true]]);
    expect(await allowedStores(p)).toBeGreaterThan(before);
    expect((await auditEvents(p)).filter((e) => e.decision?.result === "deny")).toEqual([]);
  });

  // `it.fails`: this states what should hold; when the fault is mended this turns red, and becomes a plain `it`.
  it.fails("what should hold: after the saved link no readable original holds a place", async () => {
    const p = await makeProject(kit, gov("strip", "off"), false);
    expect(await ruleOf(p)).toEqual({ atRest: "off", places: "strip", refusesPlace: true });
    await capture(p, DOWNLOADS[0]!);
    expect(await readablePlaces(p)).toEqual([]);
  });
});

describe("FR-1225 (6): what must stay, today and after any repair", () => {
  it.each(DOWNLOADS)("locationMetadata keep: the saved link stores $name, and nothing is refused", async (d) => {
    const p = await makeProject(kit, gov("keep"), false);
    // A project that keeps places: there a store that names one is not refused (in the others it is, see above).
    expect(await ruleOf(p)).toEqual({ atRest: "optional", places: "keep", refusesPlace: false });
    const before = await allowedStores(p);
    const { out } = await capture(p, d);
    expectStored(out);
    const sf = await kit.repo.getSource(p.id, out.sourceId!);
    const stored = sf.assets.filter((a) => a.role === "original" && LOCATED_MEDIA.test(a.mime));
    expect(stored.map((a) => [a.mime, a.encrypted === true]).sort()).toEqual([[d.mime, false], ...(d.beside ? [[d.beside.mime, false]] : [])].sort());
    // The file is stored as it was downloaded: the same bytes, readable, its place in it.
    expect((await readFile(join(kit.lib.root, stored.find((a) => a.mime === d.mime)!.path))).equals(d.bytes())).toBe(true);
    expect(await readablePlaces(p)).toEqual([[d.mime, true]]);
    expect(await allowedStores(p)).toBeGreaterThan(before);
    expect((await auditEvents(p)).filter((e) => e.decision?.result === "deny")).toEqual([]);
  });
});
