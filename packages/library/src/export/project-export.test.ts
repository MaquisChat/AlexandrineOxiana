import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, realpath, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ExifTool } from "exiftool-vendored";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LOCATION_NEEDS_ENCRYPTION, newId, type Annotation, type Project, type SourceDraft, type SourceFile } from "@ao/core";
import { GOVERNANCE_NEEDS_ENCRYPTION_REASON } from "@ao/shared";
import { buildCameraTiff } from "../../../../tests/fixtures/generate.mjs";
import { setExifReaderForTests } from "../extract/exif.js";
import { HALF_PLACE, NOTHING, ROUTE_POINT, ROUTE_POINT_ZERO, placeFilm, placePhoto } from "../extract/place-testing.js";
import { shutdownExtractors } from "../extract/index.js";
import type { ScanItem } from "../import/bulk/scan.js";
import { ProxyQueue } from "../import/proxies.js";
import { gpsOf, locationTags, proxyStub } from "../import/proxy-testing.js";
import { bibtexAdapter } from "../import/refman.js";
import { WorkerClient } from "../worker-client.js";
import { stubWorker } from "../worker-testing.js";
import { ExportDestinationError, exportProjectOpenFormats } from "./project-export.js";
import { DEID_GOV, OPEN_GOV, PSEUDO_GOV, addSource, auditEvents, makeKit, makeProject, scratchFile, walk, type Kit } from "./test-kit.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-openexp-");
});
afterEach(async () => {
  await kit.close();
});
afterAll(async () => {
  await shutdownExtractors();
});

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const outDir = async () => {
  const d = join(kit.tmp, "out");
  await mkdir(d, { recursive: true });
  return d;
};

async function readBib(path: string): Promise<ScanItem[]> {
  const out: ScanItem[] = [];
  for await (const i of bibtexAdapter(path).scan(new AbortController().signal)) out.push(i);
  return out;
}

describe("exportProjectOpenFormats", () => {
  it("FR-638: a project whose name begins with a dot gets an export folder the Finder shows", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, ".Hidden Study");
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    expect(r.path).toBe(join(kit.tmp, "out", "_.Hidden Study - export - modified 2026-11-10 0930"));
  });

  it("writes sources.csl.json, sources.bib (round-trips through bibtexAdapter), one Markdown and source.json per source, and the decrypted originals", async () => {
    const p = await makeProject(kit, PSEUDO_GOV, true, "Open Formats");
    const pdf = await scratchFile(kit, "paper.pdf", "%PDF-1.4 original bytes");
    const a = await addSource(kit, p, {
      title: "Feeding the City",
      creators: [{ family: "Okafor", given: "Ngozi", role: "author" }],
      issued: "2020",
      container: "Urban Studies",
      citationKey: "okafor2020feeding",
      files: [{ path: pdf, role: "original", handling: "copy" }],
    });
    await addSource(kit, p, { title: "Second", type: "book", creators: [{ family: "Berg", given: "Jan", role: "author" }], issued: "2001", citationKey: "berg2001" });
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    expect(r.path).toBe(join(kit.tmp, "out", "Open Formats - export - modified 2026-11-10 0930"));
    const names = await walk(r.path);
    expect(names).toContain("sources.csl.json");
    expect(names).toContain("sources.bib");
    expect(names.filter((n) => n.endsWith("/source.json"))).toHaveLength(2);
    expect(names.filter((n) => n.endsWith(".md"))).toHaveLength(2);
    expect(names.some((n) => n.endsWith(".enc"))).toBe(false);

    const csl = JSON.parse(await readFile(join(r.path, "sources.csl.json"), "utf8")) as Array<Record<string, unknown>>;
    expect(csl.map((x) => x.id).sort()).toEqual(["berg2001", "okafor2020feeding"]);
    const back = await readBib(join(r.path, "sources.bib"));
    expect(back).toHaveLength(2);
    const okafor = back.find((i) => i.referenceMetadata?.citationKey === "okafor2020feeding")!;
    expect(okafor.referenceMetadata!.title!.variants[0]!.value).toBe("Feeding the City");
    expect(okafor.referenceMetadata!.creators).toEqual([{ family: "Okafor", given: "Ngozi", role: "author" }]);

    const folder = names.find((n) => n.endsWith("/source.json") && n.includes("Feeding"))!.replace(/\/source\.json$/, "");
    const sj = JSON.parse(await readFile(join(r.path, folder, "source.json"), "utf8")) as SourceFile;
    expect(sj.source.id).toBe(a.source.id);
    const orig = names.find((n) => n.startsWith(`${folder}/files/`) && n.endsWith(".pdf"))!;
    expect(await readFile(join(r.path, orig), "utf8")).toBe("%PDF-1.4 original bytes");
    if (process.platform !== "win32") expect((await stat(join(r.path, orig))).mode & 0o777).toBe(0o600);
    const ev = (await auditEvents(kit, p)).filter((e) => e.action === "export.project");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.details).toMatchObject({ exported: 2, withheld: 0 });
    expect(JSON.stringify(ev[0])).not.toContain(kit.tmp);
  });

  it("refuses a destination inside the library", async () => {
    const p = await makeProject(kit);
    await expect(exportProjectOpenFormats(kit.repo, p.id, join(kit.lib.root, "Exports"))).rejects.toBeInstanceOf(ExportDestinationError);
    await expect(exportProjectOpenFormats(kit.repo, p.id, kit.lib.root)).rejects.toBeInstanceOf(ExportDestinationError);
    expect(await readdir(join(kit.lib.root, "Exports"))).toEqual([]);
  });

  it("deidentified-only: identifiable sources are not exported (no metadata, no files) and a note says so", async () => {
    const p = await makeProject(kit, DEID_GOV);
    const pdf = await scratchFile(kit, "rosa.pdf", "%PDF-1.4 Rosa transcript");
    await addSource(kit, p, { title: "Paper", citationKey: "paper" });
    await addSource(kit, p, { title: "Interview with Rosa", identifiable: true, citationKey: "rosa", files: [{ path: pdf, role: "original", handling: "copy" }] });
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    const all = await walk(r.path);
    expect(all.filter((n) => n.endsWith("/source.json"))).toHaveLength(1);
    for (const n of all) {
      const pth = join(r.path, n);
      if ((await stat(pth)).isFile()) expect((await readFile(pth, "utf8")).includes("Rosa"), n).toBe(false);
    }
    expect(r.withheld).toBe(1);
    expect(r.notes).toContain("1 source withheld by project policy");
  });

  it("Markdown escapes user text and renders annotations and notes", async () => {
    const p = await makeProject(kit);
    const pdf = await scratchFile(kit, "x.pdf", "%PDF-1.4");
    const draft: SourceDraft = {
      projectIds: [p.id],
      type: "article-journal",
      title: { variants: [{ lang: "en", kind: "original", value: "Evil <script>alert(1)</script> *bold* [link](javascript:x) # heading" }] },
      creators: [{ family: "Smith", given: "Jane", role: "author" }],
      identifiers: {},
      caseAttributes: {},
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    };
    const at = kit.clock.now.toISOString();
    await kit.repo.createSource(p.id, draft, [{ path: pdf, role: "original", handling: "copy" }], {
      provenance: { captureMethod: "manual_upload", capturedAt: at, tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false },
      annotations: (sourceId, assets, actor): Annotation[] => [
        {
          id: newId(),
          sourceId,
          kind: "highlight",
          quote: "a quoted <b>line</b>\n# not a heading",
          body: "my *comment*",
          anchors: [{ kind: "pdf", id: newId(), assetId: assets[0]!.id, page: 3, rects: [{ x: 0, y: 0, w: 1, h: 1 }] }],
          author: actor,
          createdAt: at,
        },
        { id: newId(), sourceId, kind: "note", body: "A standalone note with `code` and <img src=x onerror=alert(1)>", anchors: [], author: actor, createdAt: at },
      ],
    });
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    const md = (await walk(r.path)).find((n) => n.endsWith(".md"))!;
    const text = await readFile(join(r.path, md), "utf8");
    expect(text).not.toContain("<script>");
    expect(text).not.toContain("<img");
    expect(text).not.toContain("<b>");
    expect(text).toContain("&lt;script&gt;");
    expect(text).toContain("\\*bold\\*");
    expect(text).toContain("\\[link\\]");
    expect(text).not.toMatch(/^# not a heading/mu);
    expect(text).toContain("## Annotations");
    expect(text).toContain("## Notes");
    expect(text).toContain("page 3");
    expect(text).toContain("my \\*comment\\*");
    expect(text).toContain("A standalone note with \\`code\\`");
  });

  it("an annotation with no author (an imported one Zotero gave none for, D22) is signed with its time alone", async () => {
    const p = await makeProject(kit);
    const pdf = await scratchFile(kit, "y.pdf", "%PDF-1.4");
    const draft: SourceDraft = {
      projectIds: [p.id],
      type: "article-journal",
      title: { variants: [{ lang: "en", kind: "original", value: "Authorless" }] },
      creators: [],
      identifiers: {},
      caseAttributes: {},
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    };
    const at = "2027-03-12T10:00:00.000Z";
    await kit.repo.createSource(p.id, draft, [{ path: pdf, role: "original", handling: "copy" }], {
      provenance: { captureMethod: "manual_upload", capturedAt: at, tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false },
      annotations: (sourceId, assets): Annotation[] => [
        { id: newId(), sourceId, kind: "highlight", quote: "nobody's line", anchors: [{ kind: "pdf", id: newId(), assetId: assets[0]!.id, page: 1, rects: [{ x: 0, y: 0, w: 1, h: 1 }] }], createdAt: at },
        { id: newId(), sourceId, kind: "note", body: "nobody's note", anchors: [], createdAt: at },
      ],
    });
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    const md = (await walk(r.path)).find((n) => n.endsWith(".md"))!;
    const text = await readFile(join(r.path, md), "utf8");
    expect(text.match(/^\*2027-03-12T10:00:00\.000Z\*$/gmu)).toHaveLength(2);
    expect(text).not.toContain("undefined");
  });

  it("pseudonymised file names: no participant's handle in any exported file or folder name", async () => {
    const p = await makeProject(kit, PSEUDO_GOV, true, "Names");
    const mp4 = await scratchFile(kit, "@maria.cocina reel.mp4", "video bytes");
    const draft: SourceDraft = {
      projectIds: [p.id],
      type: "social-post",
      title: { variants: [{ lang: "es", kind: "original", value: "Cocinando con @maria.cocina" }] },
      creators: [{ literal: "@maria.cocina", handle: "@maria.cocina", role: "uploader" }],
      issued: "2026-03-14",
      identifiers: { platform: "instagram" },
      caseAttributes: {},
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    };
    await kit.repo.createSource(p.id, draft, [{ path: mp4, role: "original", handling: "copy", mime: "audio/mp4" }], {
      provenance: {
        captureMethod: "downloader",
        capturedAt: kit.clock.now.toISOString(),
        tool: { name: "t", version: "1" },
        fileHashes: {},
        legal: { status: "consented", basis: "consent" },
        identifiable: true,
      },
    });
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    const names = await walk(r.path);
    expect(names.some((n) => n.includes("P-001"))).toBe(true);
    for (const n of names) expect(n.toLowerCase()).not.toContain("maria");
  });
});

describe("exportProjectOpenFormats: located media (R83)", () => {
  let et: ExifTool;
  const closers: Array<() => Promise<void> | void> = [];
  beforeAll(() => {
    et = new ExifTool({ maxProcs: 1 });
  });
  afterAll(async () => {
    await et.end();
  });
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });
  const gov = (mode: string) => `identifiability:
  containsIdentifiable: false
encryption:
  atRest: required
sharing:
  locationMetadata: ${mode}
consent:
  requireLegalBasis: false
captureMethods: [manual_upload]
`;

  async function locatedSource(p: Project): Promise<SourceFile> {
    const tif = join(kit.tmp, "IMG_0001.tif");
    await buildCameraTiff(tif);
    const draft: SourceDraft = {
      projectIds: [p.id],
      type: "field-photo",
      title: { variants: [{ lang: "en", kind: "original", value: "Harbour photo" }] },
      creators: [],
      issued: "2024-07-14",
      identifiers: {},
      caseAttributes: {},
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    };
    return kit.repo.createSource(p.id, draft, [{ path: tif, role: "original", handling: "copy", mime: "image/tiff" }], {
      provenance: { captureMethod: "manual_upload", capturedAt: kit.clock.now.toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false },
      hasLocation: true,
      pendingProxies: (assets) => [{ id: newId(), type: "image.proxy", assetId: assets[0]!.id, location: "coarsen", queuedAt: kit.clock.now.toISOString() }],
    });
  }

  it("coarsen: the export holds the verified proxy (coarse GPS), never the original's exact GPS", async () => {
    const p = await makeProject(kit, gov("coarsen"), true, "Harbour");
    const sf = await locatedSource(p);
    const w = await stubWorker(proxyStub(et), { closers, pollsUntilDone: 1 });
    const q = new ProxyQueue({ repo: kit.repo, worker: new WorkerClient({ repo: kit.repo, worker: w, pollMs: 5 }) });
    const results = await q.resumePending(p.id);
    expect(results).toEqual([expect.objectContaining({ ok: true })]);
    expect((await kit.repo.getSource(p.id, sf.source.id)).assets.some((a) => a.kind === "proxy")).toBe(true);

    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    const files = (await walk(r.path)).filter((n) => n.includes("/files/"));
    const media = files.filter((n) => /\.(jpe?g|tiff?)$/iu.test(n));
    expect(media).toHaveLength(1);
    const exported = join(r.path, media[0]!);
    expect(await gpsOf(et, exported)).toEqual({ lat: 40.7, lon: -74 });
    // No exported file carries the exact coordinates.
    for (const n of files) {
      const g = await gpsOf(et, join(r.path, n)).catch(() => undefined);
      if (g) expect(g).not.toEqual({ lat: 40.6892, lon: -74.0445 });
    }
  });

  it("strip without a proxy yet: the photo is left out, with a note", async () => {
    const p = await makeProject(kit, gov("strip"), true, "Harbour2");
    await locatedSource(p);
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    const files = (await walk(r.path)).filter((n) => n.includes("/files/"));
    expect(files.filter((n) => /\.tiff?$/iu.test(n))).toEqual([]);
    expect(r.notes.some((n) => /left out/u.test(n) && /location/u.test(n))).toBe(true);
    for (const n of await walk(r.path)) {
      const pth = join(r.path, n);
      if ((await stat(pth)).isFile() && /\.(jpe?g|tiff?)$/iu.test(n)) expect(await locationTags(et, pth)).toEqual([]);
    }
  });

  describe("FR-797: the note tells files with a location from files whose details could not be read", () => {
    afterEach(() => setExifReaderForTests(undefined));
    // The re-read on export is answered from the file's own marker: a location, a failed read, or nothing.
    const reader = async (path: string) => {
      const body = await readFile(path, "utf8").catch(() => "");
      if (body.includes("UNREAD")) return { Error: "File format error" };
      if (body.includes("LOCATED")) return { GPSLatitude: 51.5, GPSLongitude: -0.12 };
      return { ImageWidth: 4 };
    };
    async function photo(p: Project, n: number, marker: "LOCATED" | "UNREAD" | "PLAIN"): Promise<void> {
      const png = await scratchFile(kit, `IMG_${n}.png`, `png ${marker} ${n}`);
      const draft: SourceDraft = {
        projectIds: [p.id],
        type: "field-photo",
        title: { variants: [{ lang: "en", kind: "original", value: `Photo ${n}` }] },
        creators: [],
        identifiers: {},
        caseAttributes: {},
        availability: { status: "available" },
        collectionIds: [],
        tagIds: [],
        participantIds: [],
      };
      await kit.repo.createSource(p.id, draft, [{ path: png, role: "original", handling: "copy", mime: "image/png" }], {
        provenance: { captureMethod: "manual_upload", capturedAt: kit.clock.now.toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false },
        ...(marker === "PLAIN" ? {} : { hasLocation: true }),
      });
    }
    const LOCATED_ONE = "1 file with a location was left out: this project hides locations and no viewing copy without the location exists yet.";
    const LOCATED_TWO = "2 files with a location were left out: this project hides locations and no viewing copy without the location exists yet.";
    // R799 4: no promise of a viewing copy (the app may never read such a file), in the house's words.
    const UNREAD_ONE = "1 file whose details could not be read was left out: the app treats it as if it contained location data, and this project hides locations.";
    const UNREAD_TWO = "2 files whose details could not be read were left out: the app treats them as if they contained location data, and this project hides locations.";
    const locationNotes = (notes: string[]) => notes.filter((n) => /left out/u.test(n) && /location/u.test(n));

    it.each([
      { name: "only located", markers: ["LOCATED", "LOCATED", "PLAIN"] as const, want: [LOCATED_TWO] },
      { name: "only unread", markers: ["UNREAD", "PLAIN"] as const, want: [UNREAD_ONE] },
      { name: "both", markers: ["LOCATED", "UNREAD", "UNREAD"] as const, want: [LOCATED_ONE, UNREAD_TWO] },
      { name: "none", markers: ["PLAIN"] as const, want: [] },
    ])("$name", async ({ markers, want }) => {
      const p = await makeProject(kit, gov("strip"), true, "Photos");
      let n = 0;
      for (const m of markers) await photo(p, ++n, m);
      setExifReaderForTests(reader);
      const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
      expect(locationNotes(r.notes)).toEqual(want);
      // The files left out are the same as before: only the plain photos are exported.
      const pngs = (await walk(r.path)).filter((f) => f.includes("/files/") && f.endsWith(".png"));
      expect(pngs).toHaveLength(markers.filter((m) => m === "PLAIN").length);
      expect(r.omittedFiles).toBe(markers.filter((m) => m !== "PLAIN").length);
      const finished = (await auditEvents(kit, p)).filter((e) => e.action === "export.project");
      expect(finished.map((e) => e.details?.omittedFiles)).toEqual([r.omittedFiles]);
    });
  });

  describe("FR-1106: a photo whose place is there but cannot be read, with no viewing copy", () => {
    async function halfPlaced(p: Project, latRef: "N" | "S"): Promise<SourceFile> {
      const tif = join(kit.tmp, `half-${latRef}.tif`);
      await writeFile(tif, placePhoto({ ...HALF_PLACE, latRef }));
      // As stored before the repair: nothing marks it as a file with a place.
      return addSource(kit, p, { title: "Harbour photo", files: [{ path: tif, role: "original", handling: "copy", mime: "image/tiff" }] });
    }
    const photosIn = async (path: string) => (await walk(path)).filter((n) => n.includes("/files/") && /\.tiff?$/iu.test(n));
    const filmsIn = async (path: string) => (await walk(path)).filter((n) => n.endsWith(".mov"));
    /** A film with a recorded route, stored like the photos above: nothing marks it as a file with a place. */
    async function routeFilm(p: Project, name: string, place: Parameters<typeof placeFilm>[1]): Promise<SourceFile> {
      const path = join(kit.tmp, `${name}.mov`);
      await writeFile(path, placeFilm("mov", place));
      return addSource(kit, p, { title: "Harbour drive", files: [{ path, role: "original", handling: "copy", mime: "video/quicktime" }] });
    }
    /** The good route point as the film holds it, and as the app would write it into a record (51.424838, 13.402057). */
    const ROUTE = /5125\.4903|01324\.1234|51\.4248|13\.4020/u;
    /**
     * The names of the export's files that hold the route. Where the place of a film is unread the extraction gives no coordinates, so
     * there only the film itself could carry the route; the film whose route ends in a good point and the keep test carry this check.
     * Each case that expects no file first shows that its own made file holds the route, so the look could find it.
     */
    async function holdingRoute(root: string): Promise<string[]> {
      const out: string[] = [];
      for (const n of await walk(root)) if ((await stat(join(root, n))).isFile() && ROUTE.test(await readFile(join(root, n), "latin1"))) out.push(n);
      return out;
    }
    const recordingsIn = async (path: string) => (await walk(path)).filter((n) => n.endsWith(".m4a"));
    /** A recording with a recorded route (FR-1225), stored like the film: nothing marks it as a file with a place. */
    async function routeRecording(p: Project, name: string, place: Parameters<typeof placeFilm>[1], bytes: "m4a" | "mov" = "m4a"): Promise<SourceFile> {
      const path = join(kit.tmp, `${name}.m4a`);
      await writeFile(path, placeFilm(bytes, place));
      return addSource(kit, p, { title: "Harbour walk", files: [{ path, role: "original", handling: "copy", mime: "audio/mp4" }] });
    }
    const UNREAD_NOTE = "1 file whose details could not be read was left out: the app treats it as if it contained location data, and this project hides locations.";
    const LOCATED_NOTE = "1 file with a location was left out: this project hides locations and no viewing copy without the location exists yet.";

    for (const mode of ["coarsen", "strip"] as const)
      for (const latRef of ["N", "S"] as const)
        it(`${mode}, ${latRef}: the original is left out and counted with the files whose details could not be read`, async () => {
          const p = await makeProject(kit, gov(mode), true, "Half");
          await halfPlaced(p, latRef);
          const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
          expect(await photosIn(r.path)).toEqual([]);
          expect(r.omittedFiles).toBe(1);
          expect(r.notes).toEqual(["1 file whose details could not be read was left out: the app treats it as if it contained location data, and this project hides locations."]);
        });

    for (const mode of ["coarsen", "strip"] as const) {
      for (const [ext, mime] of [["mov", "video/quicktime"], ["m4a", "audio/mp4"]] as const)
        it.each([["broken", { keys: "+40.6892-nan.0000/" }], ["0/0 first, a good one second", { keys: "+00.0000+000.0000/", userData: "+40.6892-074.0445/" }]])(
          `${mode}, ${ext} with a position that is %s: left out and counted the same`,
          async (_name, place) => {
            const p = await makeProject(kit, gov(mode), true, "Half film");
            const path = join(kit.tmp, `half.${ext}`);
            await writeFile(path, placeFilm(ext, place));
            await addSource(kit, p, { title: "Harbour film", files: [{ path, role: "original", handling: "copy", mime }] });
            const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
            expect((await walk(r.path)).filter((n) => n.endsWith(`.${ext}`))).toEqual([]);
            expect(r.omittedFiles).toBe(1);
            expect(r.notes).toEqual(["1 file whose details could not be read was left out: the app treats it as if it contained location data, and this project hides locations."]);
          },
        );

      // FR-1136 (1): the tool gives the last point of a route; an empty one there must not make the film count as a film without a place.
      it.each<[string, string, Parameters<typeof placeFilm>[1], string]>([
        ["ends in an empty point", "route-end", { track: [ROUTE_POINT, ROUTE_POINT_ZERO] }, UNREAD_NOTE],
        ["ends in an empty point, the film's own position 0/0", "route-end-own", { keys: "+00.0000+000.0000/", track: [ROUTE_POINT, ROUTE_POINT_ZERO] }, UNREAD_NOTE],
        ["is longer and ends in an empty point", "route-long", { track: [ROUTE_POINT, ROUTE_POINT, ROUTE_POINT_ZERO] }, UNREAD_NOTE],
        ["begins with an empty point and ends in a good one", "route-start", { track: [ROUTE_POINT_ZERO, ROUTE_POINT] }, LOCATED_NOTE],
      ])(`${mode}, a film whose recorded route %s: left out, and no file of the export holds the route`, async (_name, file, place, note) => {
        const p = await makeProject(kit, gov(mode), true, "Route");
        expect(ROUTE.test(placeFilm("mov", place).toString("latin1"))).toBe(true); // the made film does hold what the look below seeks
        await routeFilm(p, file, place);
        const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
        expect(await filmsIn(r.path)).toEqual([]);
        expect(r.omittedFiles).toBe(1);
        expect(r.notes).toEqual([note]);
        expect(await holdingRoute(r.path)).toEqual([]);
        const finished = (await auditEvents(kit, p)).filter((e) => e.action === "export.project");
        expect(finished.map((e) => e.details?.omittedFiles)).toEqual([1]);
      });

      it(`${mode}, a film whose recorded route has no position fix at any point: copied out, as before`, async () => {
        const p = await makeProject(kit, gov(mode), true, "Route without a fix");
        const sf = await routeFilm(p, "route-nofix", { track: [ROUTE_POINT_ZERO, ROUTE_POINT_ZERO] });
        const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
        const out = await filmsIn(r.path);
        expect(out).toHaveLength(1);
        expect(out[0]).toContain("/files/");
        expect(sha(await readFile(join(r.path, out[0]!)))).toBe(sf.assets[0]!.sha256);
        expect(r).toMatchObject({ omittedFiles: 0, notes: [] });
      });

      // FR-1225: a recording's route is looked at as a film's is.
      it.each<[string, string, Parameters<typeof placeFilm>[1], string]>([
        ["is of two good points", "sound-route", { track: [ROUTE_POINT, ROUTE_POINT] }, LOCATED_NOTE],
        ["ends in an empty point", "sound-route-end", { track: [ROUTE_POINT, ROUTE_POINT_ZERO] }, UNREAD_NOTE],
      ])(`${mode}, a recording whose recorded route %s: left out, and no file of the export holds the route`, async (_name, file, place, note) => {
        const p = await makeProject(kit, gov(mode), true, "Sound route");
        expect(ROUTE.test(placeFilm("m4a", place).toString("latin1"))).toBe(true); // the made recording does hold what the look below seeks
        await routeRecording(p, file, place);
        const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
        expect(await recordingsIn(r.path)).toEqual([]);
        expect(r.omittedFiles).toBe(1);
        expect(r.notes).toEqual([note]);
        expect(await holdingRoute(r.path)).toEqual([]);
        const finished = (await auditEvents(kit, p)).filter((e) => e.action === "export.project");
        expect(finished.map((e) => e.details?.omittedFiles)).toEqual([1]);
      });

      it(`${mode}, a recording whose recorded route has no position fix at any point: copied out, as before`, async () => {
        const p = await makeProject(kit, gov(mode), true, "Sound route without a fix");
        const sf = await routeRecording(p, "sound-route-nofix", { track: [ROUTE_POINT_ZERO, ROUTE_POINT_ZERO] });
        const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
        const out = await recordingsIn(r.path);
        expect(out).toHaveLength(1);
        expect(out[0]).toContain("/files/");
        expect(sha(await readFile(join(r.path, out[0]!)))).toBe(sf.assets[0]!.sha256);
        expect(r).toMatchObject({ omittedFiles: 0, notes: [] });
      });

      // The note for a located recording is not new with FR-1225: one with a position of its own gets it already.
      it(`${mode}, a recording with a good position of its own: left out with the note for a located file`, async () => {
        const p = await makeProject(kit, gov(mode), true, "Sound position");
        await routeRecording(p, "sound-position", { keys: "+40.6892-074.0445/" });
        const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
        expect(await recordingsIn(r.path)).toEqual([]);
        expect(r.omittedFiles).toBe(1);
        expect(r.notes).toEqual([LOCATED_NOTE]);
      });

      it(`${mode}: a photo whose XMP holds degrees and minutes beside the word undef is left out and counted the same`, async () => {
        const p = await makeProject(kit, gov(mode), true, "Half XMP");
        const tif = join(kit.tmp, "half-xmp.tif");
        await writeFile(tif, placePhoto({ xmp: { lat: "51 25.4903 undef", lon: "0 40.4137 undef" } }));
        await addSource(kit, p, { title: "Harbour photo", files: [{ path: tif, role: "original", handling: "copy", mime: "image/tiff" }] });
        const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
        expect(await photosIn(r.path)).toEqual([]);
        expect(r.omittedFiles).toBe(1);
        expect(r.notes).toEqual(["1 file whose details could not be read was left out: the app treats it as if it contained location data, and this project hides locations."]);
      });

      it(`${mode}: a photo of a camera without a position fix (all parts 0/0) is copied out, as before`, async () => {
        const p = await makeProject(kit, gov(mode), true, "No fix");
        const tif = join(kit.tmp, "nofix.tif");
        await writeFile(tif, placePhoto({ lat: NOTHING, latRef: "", lon: NOTHING, lonRef: "" }));
        await addSource(kit, p, { title: "Harbour photo", files: [{ path: tif, role: "original", handling: "copy", mime: "image/tiff" }] });
        const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
        expect(await photosIn(r.path)).toHaveLength(1);
        expect(r).toMatchObject({ omittedFiles: 0, notes: [] });
      });
    }

    it("keep: the original is copied out as it is", async () => {
      const p = await makeProject(kit, gov("keep"), true, "Half");
      const sf = await halfPlaced(p, "N");
      const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
      const out = await photosIn(r.path);
      expect(out).toHaveLength(1);
      expect(sha(await readFile(join(r.path, out[0]!)))).toBe(sf.assets[0]!.sha256);
      expect(r).toMatchObject({ omittedFiles: 0, notes: [] });
    });

    it("keep: a film whose recorded route ends in an empty point is copied out as it is", async () => {
      const p = await makeProject(kit, gov("keep"), true, "Route");
      const sf = await routeFilm(p, "route-keep", { track: [ROUTE_POINT, ROUTE_POINT_ZERO] });
      const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
      const out = await filmsIn(r.path);
      expect(out).toHaveLength(1);
      expect(sha(await readFile(join(r.path, out[0]!)))).toBe(sf.assets[0]!.sha256);
      expect(r).toMatchObject({ omittedFiles: 0, notes: [] });
      // The look for the route in the cases above does find it where it is: here, by right, in the film alone.
      expect(await holdingRoute(r.path)).toEqual(out);
    });

    it("strip, a film's bytes stored as a recording, with a recorded route: left out, and no file of the export holds the route", async () => {
      const p = await makeProject(kit, gov("strip"), true, "Film as sound");
      expect(ROUTE.test(placeFilm("mov", { track: [ROUTE_POINT, ROUTE_POINT] }).toString("latin1"))).toBe(true); // the stored bytes do hold what the look below seeks
      await routeRecording(p, "film-as-sound", { track: [ROUTE_POINT, ROUTE_POINT] }, "mov");
      const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
      expect(await recordingsIn(r.path)).toEqual([]);
      expect(r.omittedFiles).toBe(1);
      expect(r.notes).toEqual([LOCATED_NOTE]);
      expect(await holdingRoute(r.path)).toEqual([]);
    });

    it("keep: a recording with a recorded route is copied out as it is", async () => {
      const p = await makeProject(kit, gov("keep"), true, "Sound route");
      const sf = await routeRecording(p, "sound-route-keep", { track: [ROUTE_POINT, ROUTE_POINT] });
      const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
      const out = await recordingsIn(r.path);
      expect(out).toHaveLength(1);
      expect(sha(await readFile(join(r.path, out[0]!)))).toBe(sf.assets[0]!.sha256);
      expect(r).toMatchObject({ omittedFiles: 0, notes: [] });
      expect(await holdingRoute(r.path)).toEqual(out);
    });
  });

  describe("FR-1034: the place of a post", () => {
    const PLACE = /Riverside Test Hall|900000000000077|riverside-test-hall|location_/u;
    const rules = (mode: string) => gov(mode).replace("[manual_upload]", "[manual_upload, downloader]");
    /** A post's details as the platform gives them, with its place. */
    const details = (n: number) => ({
      post_shortcode: `CfAkEcArO0${n}`, description: "Three views of the river market", tags: ["rivers"], likes: 42,
      location_id: "900000000000077", location_name: "Riverside Test Hall", location_slug: "riverside-test-hall",
      location_url: "https://www.instagram.com/explore/locations/900000000000077/riverside-test-hall/",
      coauthors: [{ username: "fake_second_author" }], tagged_users: [{ username: "fake_tagged_person" }],
    });
    const unplaced = (n: number) => Object.fromEntries(Object.entries(details(n)).filter(([k]) => !k.startsWith("location_")));
    /** A captured post: its details file (as `text`, else the details above) and a later one, and the copy in the record. */
    async function post(p: Project, n: number, o: { text?: string; hasLocation?: boolean } = {}): Promise<SourceFile> {
      const first = await scratchFile(kit, `first-${n}.json`, o.text ?? JSON.stringify(details(n), null, 2));
      const draft: SourceDraft = {
        projectIds: [p.id], type: "social-post", title: { variants: [{ lang: "en", kind: "original", value: `Post ${n}` }] }, creators: [],
        identifiers: { platform: "instagram", platformPostId: `CfAkEcArO0${n}` }, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
      };
      const sf = await kit.repo.createSource(p.id, draft, [{ path: first, role: "original", handling: "copy", kind: "platform-metadata", ext: "json", mime: "application/json" }], {
        provenance: { captureMethod: "downloader", capturedAt: kit.clock.now.toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false, platformSnapshot: details(n) },
        ...(o.hasLocation ? { hasLocation: true } : {}),
      });
      await kit.repo.addOriginalAsset(p.id, sf.source.id, { fromPath: await scratchFile(kit, `later-${n}.json`, JSON.stringify({ ...details(n), likes: 43 })), kind: "platform-metadata", ext: "json", label: "platform-metadata later" });
      return kit.repo.getSource(p.id, sf.source.id);
    }
    const contents = async (root: string) => {
      const out = new Map<string, string>();
      for (const n of await walk(root)) if ((await stat(join(root, n))).isFile()) out.set(n, await readFile(join(root, n), "utf8"));
      return out;
    };

    it.each([
      { mode: "coarsen", encrypted: true },
      { mode: "strip", encrypted: true },
      // Stored by an older build, in a project without encryption.
      { mode: "coarsen", encrypted: false },
    ])("$mode, encrypted $encrypted: no file of the export holds it; everything else of the details is there, and nothing is said", async ({ mode, encrypted }) => {
      const p = await makeProject(kit, encrypted ? rules(mode) : rules(mode).replace("required", "optional"), encrypted, "Places");
      await post(p, 1, { hasLocation: encrypted });
      const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
      expect(r).toMatchObject({ exported: 1, omittedFiles: 0, notes: [] });
      const all = await contents(r.path);
      expect([...all].filter(([, text]) => PLACE.test(text)).map(([n]) => n)).toEqual([]);
      const files = [...all].filter(([n]) => n.includes("/files/")).map(([, text]) => JSON.parse(text) as Record<string, unknown>);
      expect(files.sort((a, b) => (a.likes as number) - (b.likes as number))).toEqual([unplaced(1), { ...unplaced(1), likes: 43 }]);
      const record = JSON.parse([...all].find(([n]) => n.endsWith("/source.json"))![1]) as SourceFile;
      expect(record.source.provenance.platformSnapshot).toEqual(unplaced(1));
      // The library's own record is as it was.
      expect((await kit.repo.getSource(p.id, kit.repo.listSourceIds(p.id)[0]!)).source.provenance.platformSnapshot).toEqual(details(1));
    });

    it("keep: the details go out as they are stored, byte for byte", async () => {
      const p = await makeProject(kit, rules("keep"), true, "Places");
      const sf = await post(p, 1);
      const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
      const names = (await walk(r.path)).filter((n) => n.includes("/files/"));
      const hashes = await Promise.all(names.map(async (n) => sha(await readFile(join(r.path, n)))));
      expect(hashes.sort()).toEqual(sf.assets.map((a) => a.sha256).sort());
      const record = JSON.parse(await readFile(join(r.path, (await walk(r.path)).find((n) => n.endsWith("/source.json"))!), "utf8")) as SourceFile;
      expect(record.source.provenance.platformSnapshot).toEqual(details(1));
    });

    it("details without a place go out byte for byte; a details file that cannot be read as such is left out, as a photo whose details cannot be read", async () => {
      const p = await makeProject(kit, rules("coarsen"), true, "Places");
      const plain = JSON.stringify(unplaced(1));
      await post(p, 1, { text: plain });
      await post(p, 2, { text: '{"location_name": "Riverside Test Hall", "cut' });
      const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
      const all = await contents(r.path);
      expect([...all].filter(([, text]) => PLACE.test(text)).map(([n]) => n)).toEqual([]);
      expect([...all.values()].filter((text) => text === plain)).toHaveLength(1);
      expect([...all.keys()].filter((n) => n.includes("/files/"))).toHaveLength(3);
      expect(r.omittedFiles).toBe(1);
      expect(r.notes).toEqual(["1 file whose details could not be read was left out: the app treats it as if it contained location data, and this project hides locations."]);
    });
  });

  describe("FR-1073: a project that hides places and is not encrypted", () => {
    const rules = (mode: string, atRest: string) => gov(mode).replace("required", atRest).replace("[manual_upload]", "[manual_upload, downloader]");
    const setRules = (p: Project, yaml: string) => writeFile(join(kit.lib.root, p.folder, "governance.yaml"), yaml);
    const PLACE = ["Riverside Test Hall", "900000000000077", "riverside-test-hall"];
    const draft = (p: Project, title: string): SourceDraft => ({
      projectIds: [p.id], type: "social-post", title: { variants: [{ lang: "en", kind: "original", value: title }] }, creators: [],
      identifiers: {}, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
    });
    const provenance = (platformSnapshot?: Record<string, unknown>) => ({
      captureMethod: "manual_upload" as const, capturedAt: kit.clock.now.toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" as const }, identifiable: false,
      ...(platformSnapshot ? { platformSnapshot } : {}),
    });
    async function picture(located: boolean): Promise<string> {
      const tif = join(kit.tmp, located ? "located.tif" : "plain.tif");
      await buildCameraTiff(tif);
      if (!located) await et.write(tif, { "GPS:all": null, "XMP:GPSLatitude": null, "XMP:GPSLongitude": null } as never, { writeArgs: ["-overwrite_original"] });
      expect((await locationTags(et, tif)).length > 0).toBe(located);
      return tif;
    }
    const store = (p: Project, title: string, path: string, hasLocation: boolean) =>
      kit.repo.createSource(p.id, draft(p, title), [{ path, role: "original", handling: "copy", mime: "image/tiff" }], { provenance: provenance(), ...(hasLocation ? { hasLocation } : {}) });
    const filesOf = async (root: string) => {
      const out: string[] = [];
      for (const n of await walk(root)) if ((await stat(join(root, n))).isFile()) out.push(n);
      return out;
    };
    const pictures = (names: string[]) => names.filter((n) => /\.tiff?$/iu.test(n));

    it.each([["strip", "optional"], ["coarsen", "optional"], ["strip", "off"]])("%s, encryption %s: a picture without a place is exported byte for byte; one with a place is left out with the note, and no file gives it", async (mode, atRest) => {
      const p = await makeProject(kit, rules("keep", atRest), false, "Shore");
      const plain = await store(p, "Plain", await picture(false), false);
      await setRules(p, rules(mode, atRest));
      const first = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
      expect(first).toMatchObject({ exported: 1, omittedFiles: 0, notes: [] });
      const [only, ...others] = pictures(await filesOf(first.path));
      expect(others).toEqual([]);
      expect(sha(await readFile(join(first.path, only!)))).toBe(plain.assets[0]!.sha256);

      // Stored while the project kept places; the rules hide them since.
      await setRules(p, rules("keep", atRest));
      await store(p, "Harbour", await picture(true), true);
      await setRules(p, rules(mode, atRest));
      const second = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
      expect(second).toMatchObject({ exported: 2, omittedFiles: 1 });
      expect(second.notes).toEqual(["1 file with a location was left out: this project hides locations and no viewing copy without the location exists yet."]);
      const names = await filesOf(second.path);
      const left = pictures(names);
      expect(left).toHaveLength(1);
      expect(sha(await readFile(join(second.path, left[0]!)))).toBe(plain.assets[0]!.sha256);
      for (const n of left) expect(await locationTags(et, join(second.path, n))).toEqual([]);
      for (const n of names) {
        const text = (await readFile(join(second.path, n))).toString("latin1");
        for (const place of ["40.6892", "74.0445"]) expect(text.includes(place), n).toBe(false);
      }
    });

    it("a post of a picture and details that name its place: the picture is there, and no byte of any exported file gives the place", async () => {
      const p = await makeProject(kit, rules("strip", "optional"), false, "Posts");
      const details = { description: "Three views of the river market", likes: 42, location_id: PLACE[1], location_name: PLACE[0], location_slug: PLACE[2], location_url: `https://www.instagram.com/explore/locations/${PLACE[1]}/${PLACE[2]}/` };
      const json = await scratchFile(kit, "details.json", JSON.stringify(details, null, 2));
      // Stored by an older build, which did not ask for the place of the details.
      await kit.repo.createSource(
        p.id,
        draft(p, "Post 1"),
        [
          { path: await picture(false), role: "original", handling: "copy", mime: "image/tiff" },
          { path: json, role: "original", handling: "copy", kind: "platform-metadata", ext: "json", mime: "application/json" },
        ],
        { provenance: provenance(details) },
      );
      const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
      expect(r).toMatchObject({ exported: 1, omittedFiles: 0, notes: [] });
      const names = await filesOf(r.path);
      expect(pictures(names)).toHaveLength(1);
      expect(names.filter((n) => n.includes("/files/") && n.endsWith(".json"))).toHaveLength(1);
      for (const n of names) {
        const raw = await readFile(join(r.path, n));
        for (const place of PLACE) expect(raw.includes(place), `${n}: ${place}`).toBe(false);
      }
    });

    it("storing a file with a place there is refused as before, in the log too", async () => {
      const p = await makeProject(kit, rules("strip", "optional"), false);
      await expect(store(p, "Harbour", await picture(true), true)).rejects.toThrow(LOCATION_NEEDS_ENCRYPTION);
      expect(kit.repo.listSourceIds(p.id)).toEqual([]);
      const denied = (await auditEvents(kit, p)).filter((e) => e.decision?.result === "deny");
      expect(denied.map((e) => [e.action, e.decision?.reason])).toEqual([["store", LOCATION_NEEDS_ENCRYPTION]]);
    });

    it("rules that ask for encryption: nothing is stored without it, as before", async () => {
      const p = await makeProject(kit, rules("keep", "optional"), false);
      await setRules(p, rules("keep", "required"));
      await expect(store(p, "Plain", await picture(false), false)).rejects.toThrow(GOVERNANCE_NEEDS_ENCRYPTION_REASON);
      expect(kit.repo.listSourceIds(p.id)).toEqual([]);
    });
  });

  it("keep: the original itself is exported (byte-identical)", async () => {
    const p = await makeProject(kit, gov("keep"), true, "Harbour3");
    const sf = await locatedSource(p);
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    const tif = (await walk(r.path)).find((n) => n.includes("/files/") && n.endsWith(".tif"))!;
    expect(sha(await readFile(join(r.path, tif)))).toBe(sf.assets[0]!.sha256);
  });
});

describe("R92: open export", () => {
  it("R91-3: derived text (transcripts, OCR) goes to files/derived/, decrypted, and is listed in the Markdown", async () => {
    const p = await makeProject(kit, PSEUDO_GOV, true, "Derived");
    const pdf = await scratchFile(kit, "scan.pdf", "%PDF-1.4 scan");
    const sf = await addSource(kit, p, { title: "Scanned", files: [{ path: pdf, role: "original", handling: "copy" }] });
    const txt = await scratchFile(kit, "ocr.txt", "recognised text body");
    await kit.repo.addDerivedAsset(p.id, sf.source.id, {
      fromPath: txt,
      kind: "ocr-text",
      tool: "tesseract-5",
      ext: "txt",
      lang: "en",
      derivation: { parents: [sf.assets[0]!.id], operation: "ocr", provider: "tesseract", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" },
    });
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    const names = await walk(r.path);
    const derivedFile = names.find((n) => n.includes("/files/derived/") && n.endsWith(".txt"))!;
    expect(derivedFile).toBeDefined();
    expect(await readFile(join(r.path, derivedFile), "utf8")).toBe("recognised text body");
    const md = await readFile(join(r.path, names.find((n) => n.endsWith(".md"))!), "utf8");
    expect(md).toContain("## Derived text");
    expect(md).toContain("ocr");
  });

  it("I1 (P1): a destination under a symbolic link into the library is refused, and nothing is created there", async () => {
    const p = await makeProject(kit);
    await addSource(kit, p, { title: "x" });
    const link = join(kit.tmp, "sneaky");
    await symlink(join(kit.lib.root, "Exports"), link);
    await expect(exportProjectOpenFormats(kit.repo, p.id, join(link, "deeper", "new"))).rejects.toBeInstanceOf(ExportDestinationError);
    expect(await readdir(join(kit.lib.root, "Exports"))).toEqual([]);
  });

  it("I1: the export is written to <folder>.partial and renamed at the end; stale .partial folders are removed", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Part");
    await addSource(kit, p, { title: "x" });
    const out = await outDir();
    const stale = join(out, "Part - export - modified 2026-11-01 0900.partial");
    await mkdir(join(stale, "Sources"), { recursive: true });
    await writeFile(join(stale, "Sources", "secret.txt"), "decrypted leftovers");
    const old = new Date(Date.now() - 2 * 3600_000);
    await utimes(stale, old, old);
    // Not swept (R94): too recent (another export may be writing it), or another project's.
    const young = join(out, "Part - export - modified 2026-11-10 0900.partial");
    await mkdir(young);
    const other = join(out, "Other - export - modified 2026-11-01 0900.partial");
    await mkdir(other);
    await utimes(other, old, old);
    const r = await exportProjectOpenFormats(kit.repo, p.id, out);
    expect(r.path.endsWith(".partial")).toBe(false);
    expect((await readdir(out)).sort()).toEqual(
      ["Other - export - modified 2026-11-01 0900.partial", "Part - export - modified 2026-11-10 0900.partial", "Part - export - modified 2026-11-10 0930"].sort(),
    );
  });

  it("R94 after FR-638: a crashed export an earlier build left for a project whose name begins with a dot (no prefix) is still swept", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, ".Hidden");
    await addSource(kit, p, { title: "x" });
    const out = await outDir();
    const old = new Date(Date.now() - 2 * 3600_000);
    // Left by an earlier build (the stem without the "_." prefix) and by this one: both stale, both swept.
    const earlier = join(out, ".Hidden - export - modified 2026-11-01 0900.partial");
    await mkdir(join(earlier, "Sources"), { recursive: true });
    await writeFile(join(earlier, "Sources", "secret.txt"), "decrypted leftovers");
    await utimes(earlier, old, old);
    const now = join(out, "_.Hidden - export - modified 2026-11-01 0900.partial");
    await mkdir(join(now, "Sources"), { recursive: true });
    await writeFile(join(now, "Sources", "secret.txt"), "decrypted leftovers");
    await utimes(now, old, old);
    // Not swept: another project's fresh one, and this project's too recent one.
    const other = join(out, ".Other - export - modified 2026-11-10 0900.partial");
    await mkdir(other);
    const young = join(out, ".Hidden - export - modified 2026-11-10 0900.partial");
    await mkdir(young);
    const r = await exportProjectOpenFormats(kit.repo, p.id, out);
    expect((await readdir(out)).sort()).toEqual(
      [".Hidden - export - modified 2026-11-10 0900.partial", ".Other - export - modified 2026-11-10 0900.partial", "_.Hidden - export - modified 2026-11-10 0930"].sort(),
    );
    expect(r.path).toBe(join(out, "_.Hidden - export - modified 2026-11-10 0930"));
  });

  it("R94 (P12): two exports of the project to the same folder at once both succeed", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Twice");
    for (let i = 0; i < 3; i++) await addSource(kit, p, { title: `s${i}`, files: [{ path: await scratchFile(kit, `f${i}.pdf`, "%PDF-1.4 x"), role: "original", handling: "copy" }] });
    const out = await outDir();
    const [a, b] = await Promise.all([exportProjectOpenFormats(kit.repo, p.id, out), exportProjectOpenFormats(kit.repo, p.id, out)]);
    expect(a.path).not.toBe(b.path);
    for (const r of [a, b]) expect((await walk(r.path)).filter((n) => n.endsWith("/source.json"))).toHaveLength(3);
    expect((await readdir(out)).some((n) => n.endsWith(".partial"))).toBe(false);
  });

  it("R94: a failed export's error names no absolute path", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Err");
    await addSource(kit, p, { title: "x" });
    const out = await outDir();
    const blocker = join(out, "file-not-folder");
    await writeFile(blocker, "x");
    const err = (await exportProjectOpenFormats(kit.repo, p.id, join(blocker, "inside")).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).not.toContain(kit.tmp);
    expect(err.message).not.toContain(kit.lib.root);
  });

  it("R94: under coarsen/strip, derived JSON (e.g. a profile snapshot) is left out; derived text stays", async () => {
    const gov = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: required
sharing:
  locationMetadata: strip
consent:
  requireLegalBasis: false
captureMethods: [manual_upload]
`;
    const p = await makeProject(kit, gov, true, "Snap");
    const sf = await addSource(kit, p, { title: "x", files: [{ path: await scratchFile(kit, "a.pdf", "%PDF-1.4"), role: "original", handling: "copy" }] });
    const der = (kind: string, ext: string, body: string) =>
      scratchFile(kit, `d.${ext}`, body).then((f) =>
        kit.repo.addDerivedAsset(p.id, sf.source.id, {
          fromPath: f, kind, tool: "t", ext,
          derivation: { parents: [sf.assets[0]!.id], operation: kind, provider: "t", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" },
        }),
      );
    await der("profile-snapshot", "json", '{"gps":{"lat":40.6892}}');
    await der("ocr-text", "txt", "words");
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    const derived = (await walk(r.path)).filter((n) => n.includes("/files/derived/"));
    expect(derived.some((n) => n.endsWith(".txt"))).toBe(true);
    expect(derived.some((n) => n.endsWith(".json"))).toBe(false);
  });

  it("Markdown escapes case-attribute keys and title-variant labels too", async () => {
    const p = await makeProject(kit);
    const draft: SourceDraft = {
      projectIds: [p.id],
      type: "report",
      title: { variants: [{ lang: "en", kind: "original", value: "T" }, { lang: "x<b>", kind: "translated", value: "V" }] },
      creators: [],
      identifiers: {},
      caseAttributes: { "*region*<i>": "north" },
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    };
    await kit.repo.createSource(p.id, draft, [], {
      provenance: { captureMethod: "manual_upload", capturedAt: kit.clock.now.toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false },
    }).catch(async () => {
      // An invalid language tag is refused by the model: keep the case attribute only.
      draft.title.variants.pop();
      return kit.repo.createSource(p.id, draft, [], {
        provenance: { captureMethod: "manual_upload", capturedAt: kit.clock.now.toISOString(), tool: { name: "t", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: false },
      });
    });
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    const md = await readFile(join(r.path, (await walk(r.path)).find((n) => n.endsWith(".md"))!), "utf8");
    expect(md).not.toContain("<i>");
    expect(md).not.toContain("<b>");
    expect(md).toContain("\\*region\\*&lt;i&gt;");
  });
});

describe("R379 (FR-A14, I4): no absolute path leaves the computer in an open-format export", () => {
  /** Every string value in a JSON document. */
  const stringsOf = (v: unknown): string[] =>
    typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(stringsOf) : v && typeof v === "object" ? Object.values(v).flatMap(stringsOf) : [];

  it("the reviewer's probe: a file linked from outside — source.json holds no absolutePath, no path from / or .., nothing of the folder's name", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const pdf = await scratchFile(kit, "interview-notes.pdf", "%PDF-1.4 linked in place");
    const sf = await addSource(kit, p, { title: "Linked notes", files: [{ path: pdf, role: "original", handling: "link" }] });
    expect(sf.assets.find((a) => a.role === "original")?.linked?.absolutePath).toBe(pdf);
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    const jsonPath = (await walk(r.path)).find((n) => n.endsWith("/source.json"))!;
    const text = await readFile(join(r.path, jsonPath), "utf8");
    const tmpName = kit.tmp.slice(kit.tmp.lastIndexOf("/") + 1);
    expect(text).not.toContain("absolutePath");
    expect(text).not.toContain("libraryRelativePath");
    expect(text).not.toContain(tmpName);
    for (const s of stringsOf(JSON.parse(text))) {
      expect(s.startsWith("/"), s).toBe(false);
      expect(s.startsWith(".."), s).toBe(false);
    }
    // The file itself is in the export, and the record says the asset was linked in place.
    const exported = (JSON.parse(text) as SourceFile).assets.find((a) => a.role === "original")!;
    expect(exported.linked).toBeUndefined();
    expect(exported).toMatchObject({ path: "files/interview-notes.pdf", linkedInPlace: true });
    expect(await readFile(join(r.path, dirname(jsonPath), "files", "interview-notes.pdf"), "utf8")).toBe("%PDF-1.4 linked in place");
    // The library's own record is untouched.
    expect((await kit.repo.getSource(p.id, sf.source.id)).assets.find((a) => a.role === "original")?.linked?.absolutePath).toBe(pdf);
  });

  it("a whole export of a project with a linked file: no exported text file holds the temporary folder's absolute path", async () => {
    const p = await makeProject(kit, OPEN_GOV);
    const pdf = await scratchFile(kit, "linked.pdf", "%PDF-1.4 linked");
    await addSource(kit, p, { title: "Linked", citationKey: "linked2026", files: [{ path: pdf, role: "original", handling: "link" }] });
    await addSource(kit, p, { title: "Copied", files: [{ path: await scratchFile(kit, "copied.pdf", "%PDF-1.4 copied"), role: "original", handling: "copy" }] });
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    const real = await realpath(kit.tmp);
    let checked = 0;
    for (const n of await walk(r.path)) {
      if (!/\.(?:json|md|bib|txt)$/u.test(n)) continue;
      const text = await readFile(join(r.path, n), "utf8");
      expect(text, n).not.toContain(kit.tmp);
      expect(text, n).not.toContain(real);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(5);
  });
});

it("the numbers a page showed go into the export with the page's own record, and nowhere else (FR-1085)", async () => {
  const platformSnapshot = { pageCounts: { likes: { value: 987654, on: "2026-11-10" } } };
  for (const gov of [OPEN_GOV, PSEUDO_GOV]) {
    const p = await makeProject(kit, gov, gov === PSEUDO_GOV);
    const draft: SourceDraft = {
      projectIds: [p.id], type: "social-post", title: { variants: [{ lang: "en", kind: "original", value: "Herons" }] }, creators: [{ literal: "@maria.cocina", handle: "@maria.cocina", role: "uploader" }],
      identifiers: { platform: "tiktok" }, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
    };
    await kit.repo.createSource(p.id, draft, [], {
      provenance: { captureMethod: "manual_upload", capturedAt: kit.clock.now.toISOString(), tool: { name: "t", version: "1" }, platformSnapshot, fileHashes: {}, legal: { status: "consented", basis: "consent" }, identifiable: gov === PSEUDO_GOV },
    });
    const r = await exportProjectOpenFormats(kit.repo, p.id, await outDir());
    const holding: string[] = [];
    for (const n of await walk(r.path)) if ((await stat(join(r.path, n))).isFile() && (await readFile(join(r.path, n), "utf8")).includes("987654")) holding.push(n);
    expect(holding).toHaveLength(1);
    expect(holding[0]).toMatch(/\/source\.json$/);
    expect(JSON.parse(await readFile(join(r.path, holding[0]!), "utf8")).source.provenance.platformSnapshot).toEqual(platformSnapshot);
  }
});
