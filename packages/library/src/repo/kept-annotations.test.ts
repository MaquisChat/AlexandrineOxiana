/**
 * FR-1005: a source's highlights and notes lie in their own file (annotations.json, annotations.json.enc in an encrypted
 * project); source.json keeps only their count and hash. That file can be away for a while (a synced folder brings
 * source.json first), damaged, or unreadable for a moment. A change that did not itself remove highlights never makes
 * the record forget them, and never deletes, empties or overwrites their file; once the file is there again they are
 * shown, and found, again. What removes highlights on purpose works as before.
 */
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId, type Annotation, type Asset, type Change, type Provenance, type SourceDraft, type SourceFile } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { IndexHandle, createIndexSink, isIndexStale, rebuildIndex, rebuildIndexIfNeeded, search } from "../index/index.js";
import { createLibrary, openLibrary, type Library } from "../library.js";
import type { ImportOps } from "./import-ops.js";
import type { Repo } from "./index.js";
import { decryptBytes, encryptBytes, openLine } from "./io.js";
import { destroyProjectAssets, editPendingOcr, editPendingOcrMany, editPendingProxies, importChange, projectDataKey, relinkLinkedAsset } from "./repo.js";
import { openTestRepo } from "./testing.js";

/** The library's reads of its files pass here: counted, and refused while `fail` says so (a file that cannot be read just now). */
const io = vi.hoisted(() => ({ reads: [] as string[], fail: undefined as undefined | ((path: string) => boolean) }));
vi.mock("./io.js", async (orig) => {
  const m = await orig<typeof import("./io.js")>();
  return {
    ...m,
    readMaybe: async (path: string, signal?: AbortSignal) => {
      io.reads.push(path);
      if (io.fail?.(path)) throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
      return m.readMaybe(path, signal);
    },
  };
});

const OPEN_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
`;
const NOW = "2026-11-13T10:00:00.000Z";
const PASS = "correct horse battery staple";
const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };

let tmp: string;
let lib: Library;
let ring: KeyRing;
let handle: IndexHandle;
let repo: Repo;
let pdf: string;
let aside: string;

const mkDeps = (): Deps => ({
  clock: () => new Date(NOW),
  deviceId: "dev-A",
  hostname: "host-A",
  pid: process.pid,
  isPidAlive: () => true,
  appConfigDir: join(tmp, "config"),
  settleMs: 0,
  setInterval: () => ({}),
  clearInterval: () => {},
});
const repoFor = (): Promise<Repo> =>
  openTestRepo(lib, ring, { clock: () => new Date(NOW), tz: "UTC", actor: "tester", scryptN: 2 ** 10, index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
const text = (value: string) => ({ variants: [{ lang: "en", kind: "original" as const, value }] });
const draft = (title: string): SourceDraft => ({
  projectIds: [],
  type: "article-journal",
  title: text(title),
  creators: [],
  identifiers: {},
  caseAttributes: {},
  availability: { status: "available" },
  collectionIds: [],
  tagIds: [],
  participantIds: [],
});
const provenance = (): Provenance => ({ captureMethod: "manual_upload", capturedAt: NOW, tool: { name: "ao", version: "0" }, fileHashes: {}, legal: { status: "public" }, identifiable: false });

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-kept-annotations-"));
  aside = join(tmp, "not-arrived-yet");
  pdf = join(tmp, "in.pdf");
  await writeFile(pdf, "%PDF-1.7\nhello\n%%EOF\n");
  ring = new KeyRing();
  lib = await createLibrary(join(tmp, "Lib"), "Lib", mkDeps());
  handle = new IndexHandle(lib.root);
  repo = await repoFor();
});
afterEach(async () => {
  io.fail = undefined;
  handle.close();
  await lib.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

interface Fx {
  pid: string;
  sid: string;
  assetId: string;
  /** The source's folder and, in it, the file of its highlights. */
  dir: string;
  file: string;
}

/** A project with one source, which has a highlight with each of `words`. */
async function fixture(encrypted: boolean, words: string[] = []): Promise<Fx> {
  const { project } = await repo.createProject({ name: "P", governanceYaml: OPEN_GOV, encryption: encrypted ? { enabled: true, passphrase: PASS } : { enabled: false } });
  const sf = await repo.createSource(project.id, draft("Annotated"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
  const dir = join(lib.root, sf.source.folder);
  const f = { pid: project.id, sid: sf.source.id, assetId: sf.assets[0]!.id, dir, file: join(dir, encrypted ? "annotations.json.enc" : "annotations.json") };
  for (const w of words) await mark(f, w);
  return f;
}

const mark = (f: Fx, quote: string) =>
  repo.createAnnotation(f.pid, f.sid, { kind: "highlight", assetId: f.assetId, anchors: [{ page: 1, rects: [{ x: 72, y: 600, w: 200, h: 12 }] }], quote, colorName: "yellow" });
const imported = (f: Fx, quote: string, key: string): Annotation => ({ id: newId(), sourceId: f.sid, kind: "highlight", anchors: [], quote, externalKey: key, author: "zotero-user", createdAt: NOW });
const retitle = (f: Fx, title: string) => repo.updateSource(f.pid, f.sid, { title: text(title) });
const change = <T>(f: Fx, fn: (ops: ImportOps) => Promise<T>) => importChange(repo, f.pid, STORE, fn, { op: "test.change" });

/** A library file's text, opened when the project is encrypted. */
async function plain(f: Fx, path: string): Promise<string> {
  const k = projectDataKey(repo, f.pid);
  const raw = await readFile(path);
  return (k ? await decryptBytes((id) => (id === k.keyId ? k.key : undefined), raw) : raw).toString("utf8");
}
/** Writes a library file's text, sealed when the project is encrypted. */
async function store(f: Fx, path: string, value: string): Promise<void> {
  const k = projectDataKey(repo, f.pid);
  await writeFile(path, k ? await encryptBytes(k.key, k.keyId, Buffer.from(value)) : value);
}
const recordFile = (f: Fx) => join(f.dir, f.file.endsWith(".enc") ? "source.json.enc" : "source.json");
/** What source.json says of the highlights. */
async function counted(f: Fx): Promise<Pick<SourceFile, "annotationCount" | "annotationsSha256">> {
  const { annotationCount, annotationsSha256 } = JSON.parse(await plain(f, recordFile(f))) as SourceFile;
  return { annotationCount, annotationsSha256 };
}
/** The highlights the reader shows, and those the file holds. */
const shown = async (f: Fx) => (await repo.getSource(f.pid, f.sid)).annotations.map((a) => a.quote);
const inFile = async (f: Fx) => (JSON.parse(await plain(f, f.file)) as Annotation[]).map((a) => a.quote);

/** The file is not there (it has not arrived yet), and there again. */
const away = (f: Fx) => rename(f.file, aside);
const back = (f: Fx) => rename(aside, f.file);
const warnings = () => repo.integrityWarnings.filter((w) => w.kind === "annotations-unreadable").length;
const found = (word: string) => search(handle.db, { text: word }).total;

/** The library closed and opened again (an encrypted project unlocked again). */
async function restart(f: Fx, encrypted: boolean): Promise<void> {
  handle.close();
  await lib.close();
  ring.clear();
  ring = new KeyRing();
  lib = await openLibrary(join(tmp, "Lib"), mkDeps());
  handle = new IndexHandle(lib.root);
  repo = await repoFor();
  if (encrypted) await repo.unlockProject(f.pid, PASS);
}

/** Every file of the source's folder with its bytes. */
async function files(f: Fx): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(f.dir, { withFileTypes: true })) if (e.isFile()) out[e.name] = (await readFile(join(f.dir, e.name))).toString("base64");
  return out;
}

/** Every change the project's change log holds. */
async function changeLog(f: Fx): Promise<Change[]> {
  const dir = join(lib.root, repo.getProject(f.pid).folder, "changes");
  const k = projectDataKey(repo, f.pid);
  const lines = (await Promise.all((await readdir(dir)).map((n) => readFile(join(dir, n), "utf8")))).flatMap((t) => t.split("\n")).filter(Boolean);
  return lines.map((l) => JSON.parse(k ? openLine(k.key, f.pid, l) : l) as Change);
}

const EDITS: Array<[string, (f: Fx) => Promise<unknown>]> = [
  ["a new title", (f) => retitle(f, "Renamed")],
  ["a tag", async (f) => repo.setMembership(f.pid, f.sid, { tagIds: [(await repo.createTag(f.pid, "field")).id] })],
  ["a collection", async (f) => repo.setMembership(f.pid, f.sid, { collectionIds: [(await repo.createCollection(f.pid, "Reading")).id] })],
  ["an added file", (f) => repo.addOriginalAsset(f.pid, f.sid, { fromPath: pdf, kind: "document", ext: "pdf", label: "second copy" })],
  ["an import's write", (f) => change(f, async (ops) => {
    const cur = await ops.readSource(f.sid);
    await ops.writeSource(cur, { ...cur, source: { ...cur.source, publisher: "Somebody" } });
  })],
];

/** Changes the record of the source's only file by hand (a state that would take long to make). */
async function assetAs(f: Fx, more: Partial<Asset>): Promise<void> {
  const rec = JSON.parse(await plain(f, recordFile(f))) as SourceFile;
  await store(f, recordFile(f), JSON.stringify({ ...rec, assets: rec.assets.map((a) => ({ ...a, ...more })) }));
}
/** Every other change that writes a source's record, those that change nothing the search shows among them. */
const OTHER_WRITERS: Array<[string, (f: Fx) => Promise<unknown>]> = [
  ["an added derived file", (f) => repo.addDerivedAsset(f.pid, f.sid, {
    fromPath: pdf, kind: "ocr-text", tool: "test", ext: "txt",
    derivation: { parents: [f.assetId], operation: "ocr-text", provider: "test", ranAt: "local", params: {}, at: NOW, triggeredBy: "tester" },
  })],
  ["a linked file found again", async (f) => {
    await assetAs(f, { path: "gone.pdf", linked: { absolutePath: join(tmp, "gone.pdf"), libraryRelativePath: "gone.pdf" } });
    await mkdir(join(lib.root, "Relinked"));
    await copyFile(pdf, join(lib.root, "Relinked", "linked.pdf"));
    await relinkLinkedAsset(repo, f.pid, f.sid, f.assetId, "Relinked/linked.pdf");
  }],
  ["a destruction", (f) => destroyProjectAssets(repo, f.pid, {
    plan: [{ sourceId: f.sid, assetIds: [f.assetId] }], includeDerived: false, strayCopies: [], certificateStem: () => "destruction-test", certificate: () => ({}), backups: { toRemove: [], unreadable: [] },
  })],
  ["a destroyed file's line hidden", async (f) => {
    await assetAs(f, { status: "destroyed" });
    await repo.hideAssetRow(f.pid, f.sid, f.assetId);
  }],
  ["hidden lines listed again", async (f) => {
    await assetAs(f, { status: "destroyed", hiddenFromListAt: NOW });
    await repo.showAssetRows(f.pid, f.sid);
  }],
  ["a pending text recognition", (f) => editPendingOcr(repo, f.pid, f.sid, () => [{ id: newId(), assetId: f.assetId, queuedAt: NOW }])],
  ["pending text recognitions of several sources", (f) => editPendingOcrMany(repo, f.pid, [f.sid], () => [{ id: newId(), assetId: f.assetId, queuedAt: NOW }])],
  ["a pending viewing copy", (f) => editPendingProxies(repo, f.pid, f.sid, () => [{ id: newId(), assetId: f.assetId, type: "image.proxy", location: "keep", queuedAt: NOW }])],
];

describe.each([["a plain project", false], ["an encrypted project", true]] as const)("FR-1005, %s", (_name, encrypted) => {
  it.each(EDITS)("the highlights' file is away: %s keeps their count and hash; once it is back they are shown, and the next edit leaves the file alone", async (_what, edit) => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    const [before, bytes] = [await counted(f), await readFile(f.file)];
    expect(before).toEqual({ annotationCount: 2, annotationsSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    await away(f);
    await edit(f);
    expect(await counted(f)).toEqual(before);
    expect(await shown(f)).toEqual([]);
    expect(warnings()).toBe(1);
    await back(f);
    expect(await shown(f)).toEqual(["quokka", "wombat"]);
    await retitle(f, "Renamed again");
    expect(await readFile(f.file)).toEqual(bytes);
    expect(await shown(f)).toEqual(["quokka", "wombat"]);
    expect(await counted(f)).toEqual(before);
  });

  it("the file arrives after one edit of its source: the next edit does not delete it", async () => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    await away(f);
    await retitle(f, "Edited before it arrived");
    await back(f);
    await retitle(f, "Edited after it arrived");
    expect(await readdir(f.dir)).toContain(f.file.slice(f.dir.length + 1));
    expect(await inFile(f)).toEqual(["quokka", "wombat"]);
  });

  it("still so after several edits and a restart, each with its warning", async () => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    const before = await counted(f);
    await away(f);
    for (const t of ["One", "Two", "Three"]) await retitle(f, t);
    await restart(f, encrypted);
    expect(await shown(f)).toEqual([]);
    expect(warnings()).toBe(1);
    await retitle(f, "Four");
    await restart(f, encrypted);
    await retitle(f, "Five");
    expect(warnings()).toBe(1);
    expect(await counted(f)).toEqual(before);
    await back(f);
    expect(await shown(f)).toEqual(["quokka", "wombat"]);
    await restart(f, encrypted);
    await retitle(f, "Six");
    expect(await shown(f)).toEqual(["quokka", "wombat"]);
    expect(warnings()).toBe(0);
  });

  it("the file could not be read when the change read the source, and is there when it writes: it stays, and so do the count and the hash", async () => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    const [before, bytes] = [await counted(f), await readFile(f.file)];
    await change(f, async (ops) => {
      await away(f);
      const cur = await ops.readSource(f.sid);
      await back(f);
      await ops.writeSource(cur, { ...cur, source: { ...cur.source, publisher: "Somebody" } });
    });
    expect(await readFile(f.file)).toEqual(bytes);
    expect(await counted(f)).toEqual(before);
    expect(await shown(f)).toEqual(["quokka", "wombat"]);
  });

  it("a damaged file is set aside under its own name; the count and the hash stay, and a good copy that arrives later is used", async () => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    const [before, bytes] = [await counted(f), await readFile(f.file)];
    await writeFile(f.file, "[{ not json");
    await retitle(f, "Renamed");
    const kept = (await readdir(f.dir)).filter((n) => n.startsWith("annotations."));
    expect(kept).toEqual([`annotations.unreadable-2026-11-13T10-00-00-000Z.json${encrypted ? ".enc" : ""}`]);
    expect(await readFile(join(f.dir, kept[0]!), "utf8")).toBe("[{ not json");
    expect(await counted(f)).toEqual(before);
    expect(await shown(f)).toEqual([]);
    expect(warnings()).toBe(1);
    // A new one would take the place of the good copy that may still arrive: refused, also after a restart.
    await restart(f, encrypted);
    await expect(mark(f, "numbat")).rejects.toMatchObject({ name: "AnnotationsUnreadableError" });
    await writeFile(f.file, bytes);
    expect(await shown(f)).toEqual(["quokka", "wombat"]);
    await retitle(f, "Renamed again");
    expect(await readFile(f.file)).toEqual(bytes);
  });

  it.each([["missing", true], ["damaged", false]] as const)("the older highlights' file is %s: a new one is refused and nothing changes; once they can be read it is added to them", async (_state, missing) => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    const [before, bytes] = [await counted(f), await readFile(f.file)];
    if (missing) await away(f);
    else await writeFile(f.file, "[{ not json");
    const was = await files(f);
    await expect(mark(f, "numbat")).rejects.toMatchObject({ name: "AnnotationsUnreadableError" });
    // The same for an import that brings some.
    await expect(change(f, async (ops) => {
      const cur = await ops.readSource(f.sid);
      await ops.writeSource(cur, { ...cur, annotations: [...cur.annotations, imported(f, "numbat", "zotero:NUMBAT01")] });
    })).rejects.toMatchObject({ name: "AnnotationsUnreadableError" });
    expect(await files(f)).toEqual(was);
    expect(await counted(f)).toEqual(before);
    await writeFile(f.file, bytes);
    await mark(f, "numbat");
    expect(await shown(f)).toEqual(["quokka", "wombat", "numbat"]);
    expect(await counted(f)).toMatchObject({ annotationCount: 3 });
  });

  it("a highlight added by a change that could not read the older ones, whose file is there when it writes, is added to them; the words of all are found", async () => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    await change(f, async (ops) => {
      await away(f);
      const cur = await ops.readSource(f.sid);
      await back(f);
      await ops.writeSource(cur, { ...cur, annotations: [...cur.annotations, imported(f, "numbat", "zotero:NUMBAT01")] });
    });
    expect(await inFile(f)).toEqual(["quokka", "wombat", "numbat"]);
    expect(await shown(f)).toEqual(["quokka", "wombat", "numbat"]);
    expect(["quokka", "wombat", "numbat"].map(found)).toEqual([1, 1, 1]);
  });

  it("the file cannot be read for one moment inside the change: it is read again there, the changed note is kept and no warning is raised", async () => {
    const f = await fixture(encrypted, ["quokka"]);
    const a = await mark(f, "wombat");
    let n = 0;
    io.fail = (p) => p === f.file && ++n === 2; // the first read is before the change, the second inside it
    await repo.updateAnnotation(f.pid, f.sid, a.id, { body: "seen at dusk" });
    expect(n).toBeGreaterThan(2);
    expect((await repo.getSource(f.pid, f.sid)).annotations.map((x) => [x.quote, x.body])).toEqual([["quokka", undefined], ["wombat", "seen at dusk"]]);
    expect(warnings()).toBe(0);
  });

  it("a caller that does not say it read the highlights never removes them", async () => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    const [before, bytes] = [await counted(f), await readFile(f.file)];
    await change(f, async (ops) => {
      const { source, assets, fieldEvidence, verification } = await ops.readSource(f.sid);
      await ops.writeSource(null, { formatVersion: 1, source: { ...source, publisher: "Somebody" }, assets, annotations: [], fieldEvidence, verification });
    });
    expect(await readFile(f.file)).toEqual(bytes);
    expect(await counted(f)).toEqual(before);
  });

  it("removing the last highlight on purpose: the count, the hash and the file go, its words are no longer found, and nothing is warned of", async () => {
    const f = await fixture(encrypted, []);
    const a = await mark(f, "quokka");
    expect(found("quokka")).toBe(1);
    await repo.deleteAnnotation(f.pid, f.sid, a.id);
    expect(await counted(f)).toEqual({ annotationCount: undefined, annotationsSha256: undefined });
    expect((await readdir(f.dir)).filter((n) => n.startsWith("annotations."))).toEqual([]);
    expect(found("quokka")).toBe(0);
    await retitle(f, "Renamed");
    expect(await shown(f)).toEqual([]);
    expect(warnings()).toBe(0);
  });

  it("the file arrived before its record (synced the other way round): an edit leaves it alone, and a new highlight is added to what it holds, none twice", async () => {
    const f = await fixture(encrypted, []);
    const earlier = await readFile(recordFile(f)); // the record from before any highlight
    await mark(f, "quokka");
    await change(f, async (ops) => {
      const cur = await ops.readSource(f.sid);
      await ops.writeSource(cur, { ...cur, annotations: [...cur.annotations, imported(f, "wombat", "zotero:WOMBAT01")] });
    });
    const bytes = await readFile(f.file);
    await writeFile(recordFile(f), earlier);
    await retitle(f, "Renamed");
    expect(await readFile(f.file)).toEqual(bytes);
    // An import sees none in the record: the one the file already holds under its key is not stored twice.
    const [again, fresh] = [imported(f, "wombat", "zotero:WOMBAT01"), imported(f, "numbat", "zotero:NUMBAT01")];
    await change(f, async (ops) => {
      const cur = await ops.readSource(f.sid);
      await ops.writeSource(cur, { ...cur, annotations: [...cur.annotations, again, fresh] });
    });
    expect(await inFile(f)).toEqual(["quokka", "wombat", "numbat"]);
    expect(await shown(f)).toEqual(["quokka", "wombat", "numbat"]);
    expect(["quokka", "wombat", "numbat"].map(found)).toEqual([1, 1, 1]);
    // The change log names what was stored, and only that.
    const log = await changeLog(f);
    expect(log.some((c) => c.entity.id === fresh.id)).toBe(true);
    expect(log.some((c) => c.entity.id === again.id)).toBe(false);
  });

  describe("a record from before, with its highlights inside, beside a highlights' file that came first from another computer", () => {
    /** The record as an earlier version wrote it, holding what the file holds now. */
    const holdInside = async (f: Fx): Promise<Annotation[]> => {
      const { annotationCount: _c, annotationsSha256: _s, ...rec } = JSON.parse(await plain(f, recordFile(f))) as SourceFile;
      const annotations = JSON.parse(await plain(f, f.file)) as Annotation[];
      await store(f, recordFile(f), JSON.stringify({ ...rec, annotations }));
      return annotations;
    };

    it("one deleted here stays deleted, and so does the last one: its file goes", async () => {
      const f = await fixture(encrypted, ["quokka", "wombat"]);
      const [a, b] = await holdInside(f);
      await repo.deleteAnnotation(f.pid, f.sid, a!.id);
      expect(await shown(f)).toEqual(["wombat"]);
      expect(await inFile(f)).toEqual(["wombat"]);
      await repo.deleteAnnotation(f.pid, f.sid, b!.id);
      expect(await readdir(f.dir)).not.toContain(f.file.slice(f.dir.length + 1));
      await mark(f, "numbat");
      expect(await shown(f)).toEqual(["numbat"]);
    });

    it("the only one deleted here: its file goes, and a new one stands alone", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      const [a] = await holdInside(f);
      await repo.deleteAnnotation(f.pid, f.sid, a!.id);
      expect(await readdir(f.dir)).not.toContain(f.file.slice(f.dir.length + 1));
      expect(await counted(f)).toEqual({ annotationCount: undefined, annotationsSha256: undefined });
      await mark(f, "numbat");
      expect(await shown(f)).toEqual(["numbat"]);
    });

    it("one deleted here leaves those that only the file holds", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      const earlier = await readFile(recordFile(f));
      const [a] = await holdInside(f);
      const inside = await readFile(recordFile(f));
      await writeFile(recordFile(f), earlier);
      await mark(f, "wombat"); // made on the other computer
      await writeFile(recordFile(f), inside);
      await repo.deleteAnnotation(f.pid, f.sid, a!.id);
      expect(await shown(f)).toEqual(["wombat"]);
    });

    it("an edit of the source leaves the file as it is, with its newer note; a note changed here is kept as changed here", async () => {
      const f = await fixture(encrypted, ["quokka", "wombat"]);
      const earlier = await readFile(recordFile(f));
      const [a, b] = await holdInside(f);
      const inside = await readFile(recordFile(f));
      await writeFile(recordFile(f), earlier);
      await repo.updateAnnotation(f.pid, f.sid, a!.id, { body: "newer note" });
      const bytes = await readFile(f.file);
      await writeFile(recordFile(f), inside);
      await retitle(f, "Renamed");
      expect(await readFile(f.file)).toEqual(bytes);
      await writeFile(recordFile(f), inside);
      await repo.updateAnnotation(f.pid, f.sid, b!.id, { body: "made here" });
      expect((await repo.getSource(f.pid, f.sid)).annotations.map((x) => x.body)).toEqual(["newer note", "made here"]);
    });

    it.each([...EDITS, ...OTHER_WRITERS])("the file holds one more: after %s all that are shown are found, also after a restart", async (_what, edit) => {
      const f = await fixture(encrypted, ["quokka"]);
      const earlier = await readFile(recordFile(f));
      await holdInside(f);
      const inside = await readFile(recordFile(f));
      await writeFile(recordFile(f), earlier);
      await mark(f, "wombat"); // made on the other computer
      await writeFile(recordFile(f), inside);
      await rebuildIndex(handle, ring, lib);
      if (encrypted) await restart(f, true);
      expect([found("quokka"), found("wombat")]).toEqual([1, 0]);
      await edit(f);
      expect(await shown(f)).toEqual(["quokka", "wombat"]);
      expect([found("quokka"), found("wombat")]).toEqual([1, 1]);
      await restart(f, encrypted);
      await rebuildIndexIfNeeded(handle, ring, lib);
      expect([found("quokka"), found("wombat")]).toEqual([1, 1]);
    });

    it("both computers imported the same highlight on their own: an edit leaves the file's as it is; a note made here is stored, and the highlight is there once", async () => {
      const f = await fixture(encrypted, []);
      const put = (a: Annotation) => change(f, async (ops) => {
        const cur = await ops.readSource(f.sid);
        await ops.writeSource(cur, { ...cur, annotations: [a] });
      });
      const mine = imported(f, "wombat", "zotero:WOMBAT01");
      await put(mine);
      const earlier = await readFile(recordFile(f));
      await holdInside(f);
      const inside = await readFile(recordFile(f));
      await writeFile(recordFile(f), earlier);
      await put({ ...imported(f, "wombat", "zotero:WOMBAT01"), body: "from the other computer" });
      const bytes = await readFile(f.file);
      await writeFile(recordFile(f), inside);
      await retitle(f, "Renamed");
      expect(await readFile(f.file)).toEqual(bytes);
      await writeFile(recordFile(f), inside);
      await repo.updateAnnotation(f.pid, f.sid, mine.id, { body: "made here" });
      expect((await repo.getSource(f.pid, f.sid)).annotations.map((x) => [x.id, x.body])).toEqual([[mine.id, "made here"]]);
    });

    it("one replaced here by another under its key: the new one is stored", async () => {
      const f = await fixture(encrypted, []);
      const put = (a: Annotation) => change(f, async (ops) => {
        const cur = await ops.readSource(f.sid);
        await ops.writeSource(cur, { ...cur, annotations: [a] });
      });
      await put(imported(f, "wombat", "zotero:WOMBAT01"));
      await holdInside(f);
      await put(imported(f, "wombat, read again", "zotero:WOMBAT01"));
      expect(await shown(f)).toEqual(["wombat, read again"]);
    });
  });

  it("the file arrived before its record, which says that an imported highlight was deleted: a new one does not bring it back", async () => {
    const f = await fixture(encrypted, []);
    await change(f, async (ops) => {
      const cur = await ops.readSource(f.sid);
      await ops.writeSource(cur, { ...cur, annotations: [imported(f, "wombat", "zotero:WOMBAT01")] });
    });
    const bytes = await readFile(f.file);
    await repo.deleteAnnotation(f.pid, f.sid, (await repo.getSource(f.pid, f.sid)).annotations[0]!.id);
    await writeFile(f.file, bytes); // the deletion has reached the record only
    await mark(f, "numbat");
    expect(await shown(f)).toEqual(["numbat"]);
  });

  it("a record with a count but no hash: removing the last highlight on purpose works", async () => {
    const f = await fixture(encrypted, []);
    const a = await mark(f, "quokka");
    const { annotationsSha256: _s, ...rec } = JSON.parse(await plain(f, recordFile(f))) as SourceFile;
    await store(f, recordFile(f), JSON.stringify(rec));
    await repo.deleteAnnotation(f.pid, f.sid, a.id);
    expect(await shown(f)).toEqual([]);
    expect(await counted(f)).toEqual({ annotationCount: undefined, annotationsSha256: undefined });
    expect(await readdir(f.dir)).not.toContain(f.file.slice(f.dir.length + 1));
  });

  it("a caller that does not say it read the highlights and changes one: the change is stored, the others stay", async () => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    await change(f, async (ops) => {
      const cur = await ops.readSource(f.sid);
      const { annotationsSha256: _s, ...rest } = cur;
      await ops.writeSource(cur, { ...rest, annotations: [{ ...cur.annotations[1]!, body: "seen at dusk" }] });
    });
    expect((await repo.getSource(f.pid, f.sid)).annotations.map((x) => [x.quote, x.body])).toEqual([["quokka", undefined], ["wombat", "seen at dusk"]]);
  });

  it("the same for an imported one, handed over as the one it is: stored, not refused", async () => {
    const f = await fixture(encrypted, ["quokka"]);
    const wombat = imported(f, "wombat", "zotero:WOMBAT01");
    await change(f, async (ops) => {
      const cur = await ops.readSource(f.sid);
      await ops.writeSource(cur, { ...cur, annotations: [...cur.annotations, wombat] });
    });
    await change(f, async (ops) => {
      const cur = await ops.readSource(f.sid);
      const { annotationsSha256: _s, ...rest } = cur;
      await ops.writeSource(cur, { ...rest, annotations: [{ ...wombat, body: "seen at dusk" }] });
    });
    expect((await repo.getSource(f.pid, f.sid)).annotations.map((x) => [x.quote, x.body])).toEqual([["quokka", undefined], ["wombat", "seen at dusk"]]);
  });

  it("one the record counts stays when a highlight is added by a change that could not read it, also if its key was once noted as deleted", async () => {
    const f = await fixture(encrypted, []);
    await change(f, async (ops) => {
      const cur = await ops.readSource(f.sid);
      await ops.writeSource(cur, { ...cur, annotations: [imported(f, "wombat", "zotero:WOMBAT01")], deletedAnnotationKeys: ["zotero:WOMBAT01"] });
    });
    await change(f, async (ops) => {
      await away(f);
      const cur = await ops.readSource(f.sid);
      await back(f);
      await ops.writeSource(cur, { ...cur, annotations: [imported(f, "numbat", "zotero:NUMBAT01")] });
    });
    expect(await shown(f)).toEqual(["wombat", "numbat"]);
  });

  it("an import that could not see an imported highlight the file holds is refused, not told that its newer version was stored", async () => {
    const f = await fixture(encrypted, []);
    await change(f, async (ops) => {
      const cur = await ops.readSource(f.sid);
      await ops.writeSource(cur, { ...cur, annotations: [imported(f, "wombat", "zotero:WOMBAT01")] });
    });
    const was = await files(f);
    await expect(change(f, async (ops) => {
      await away(f);
      const cur = await ops.readSource(f.sid);
      await back(f);
      await ops.writeSource(cur, { ...cur, annotations: [imported(f, "wombat, changed in Zotero", "zotero:WOMBAT01")] });
    })).rejects.toMatchObject({ name: "AnnotationsUnreadableError" });
    expect(await files(f)).toEqual(was);
  });

  it("an edit while the file is away keeps the highlights' words in the search index; they are still found once it is back", async () => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    expect([found("quokka"), found("Renamed")]).toEqual([1, 0]);
    await away(f);
    await retitle(f, "Renamed");
    expect([found("quokka"), found("wombat"), found("Renamed")]).toEqual([1, 1, 1]);
    await back(f);
    await retitle(f, "Renamed again");
    expect([found("quokka"), found("wombat"), found("Renamed")]).toEqual([1, 1, 1]);
    expect(repo.indexErrors).toEqual([]);
  });

  it("an index made while the file was away does not know the words; it is made again when the file is back, and not before", async () => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    await away(f);
    await rebuildIndex(handle, ring, lib);
    expect(found("quokka")).toBe(0);
    // Nothing says "only part is searchable": that sentence is about the size of the text.
    expect(search(handle.db, { text: "Annotated" }).items[0]).not.toHaveProperty("annotationsPartial");
    await retitle(f, "Renamed");
    // As the app does at every opening: nothing to do while the file is still away.
    expect(await rebuildIndexIfNeeded(handle, ring, lib)).toBeUndefined();
    await restart(f, encrypted);
    expect(await rebuildIndexIfNeeded(handle, ring, lib)).toBeUndefined();
    expect(found("quokka")).toBe(0);
    await back(f);
    await restart(f, encrypted); // an encrypted project's words are read again at every unlocking
    await rebuildIndexIfNeeded(handle, ring, lib);
    expect([found("quokka"), found("wombat")]).toEqual([1, 1]);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);
  });

  it.each([["missing", true], ["damaged", false]] as const)("an index made while the file was %s, and no edit after it: the words are found once the file is back", async (_state, missing) => {
    const f = await fixture(encrypted, ["quokka"]);
    const bytes = await readFile(f.file);
    if (missing) await rm(f.file);
    else await writeFile(f.file, "[{ not json");
    await rebuildIndex(handle, ring, lib);
    expect(found("quokka")).toBe(0);
    await writeFile(f.file, bytes);
    await restart(f, encrypted);
    await rebuildIndexIfNeeded(handle, ring, lib);
    expect(found("quokka")).toBe(1);
  });

  it("an edit while the file is away, whose words the index holds: the index is not made again when the same file is back", async () => {
    const f = await fixture(encrypted, ["quokka"]);
    await away(f);
    await retitle(f, "Renamed");
    await back(f);
    expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);
  });

  it("the index holds older words than the record counts: they stay found while the newer file is away, and its words are found once it is there", async () => {
    const f = await fixture(encrypted, ["quokka"]);
    const [record, file] = [await readFile(recordFile(f)), await readFile(f.file)];
    await mark(f, "numbat");
    const [newerRecord, newerFile] = [await readFile(recordFile(f)), await readFile(f.file)];
    await writeFile(recordFile(f), record);
    await writeFile(f.file, file);
    await rebuildIndex(handle, ring, lib); // of the other computer's change only the change log is here
    await writeFile(recordFile(f), newerRecord);
    await rm(f.file);
    await retitle(f, "Renamed");
    expect([found("quokka"), found("numbat")]).toEqual([1, 0]);
    await writeFile(f.file, newerFile);
    await restart(f, encrypted);
    await rebuildIndexIfNeeded(handle, ring, lib);
    expect([found("quokka"), found("numbat")]).toEqual([1, 1]);
  });

  it("highlights too long to be searchable whole: an edit while their file is away still says that only part is", async () => {
    const f = await fixture(encrypted, []);
    await change(f, async (ops) => {
      const cur = await ops.readSource(f.sid);
      await ops.writeSource(cur, { ...cur, annotations: Array.from({ length: 30 }, (_, i) => imported(f, `quokka ${"wide open plains ".repeat(12_000)}`, `zotero:LONG${i}`)) });
    });
    const partial = () => search(handle.db, { text: "quokka" }).items[0]?.annotationsPartial;
    expect(partial()).toBe(true);
    await away(f);
    await retitle(f, "Renamed");
    expect(partial()).toBe(true);
  });

  it("a highlight made on another computer, whose record came here after the index was made and before its file: once the file is there, its words are found", async () => {
    const f = await fixture(encrypted, []);
    const earlier = await readFile(recordFile(f));
    await mark(f, "quokka");
    const record = await readFile(recordFile(f));
    await away(f);
    await writeFile(recordFile(f), earlier); // of the other computer's change only the change log is here
    await rebuildIndex(handle, ring, lib);
    await writeFile(recordFile(f), record); // now the record too
    await retitle(f, "Renamed");
    await back(f);
    await restart(f, encrypted);
    await rebuildIndexIfNeeded(handle, ring, lib);
    expect(await shown(f)).toEqual(["quokka"]);
    expect(found("quokka")).toBe(1);
  });

  it("an edit of a source's fields reads its two files no more often than before", async () => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    io.reads = [];
    await retitle(f, "Renamed");
    const times = (path: string) => io.reads.filter((p) => p === path).length;
    expect({ record: times(recordFile(f)), highlights: times(f.file) }).toEqual({ record: 3, highlights: 3 });
  });
});
