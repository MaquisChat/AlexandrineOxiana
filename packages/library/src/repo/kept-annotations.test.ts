/**
 * FR-1005: a source's highlights and notes lie in their own file (annotations.json, annotations.json.enc in an encrypted
 * project); source.json keeps only their count and hash. That file can be away for a while (a synced folder brings
 * source.json first), damaged, or unreadable for a moment. A change that did not itself remove highlights never makes
 * the record forget them, and never deletes, empties or overwrites their file; once the file is there again they are
 * shown, and found, again. What removes highlights on purpose works as before.
 */
import { createHash } from "node:crypto";
import fsp, { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId, type Annotation, type Asset, type Change, type Provenance, type SourceDraft, type SourceFile } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { IndexHandle, createIndexSink, isIndexStale, rebuildIndex, rebuildIndexIfNeeded, search } from "../index/index.js";
import { backupProject, restoreBackup } from "../export/backup.js";
import { annotationHash } from "../import/bulk/merge.js";
import { createLibrary, openLibrary, type Library } from "../library.js";
import type { ImportOps } from "./import-ops.js";
import type { Repo } from "./index.js";
import { decryptBytes, encryptBytes, openLine } from "./io.js";
import { destroyProjectAssets, editPendingOcr, editPendingOcrMany, editPendingProxies, importChange, projectDataKey, relinkLinkedAsset } from "./repo.js";
import { pauseBetweenSourceFilesForTests } from "./sources.js";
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
let now: string;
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
  openTestRepo(lib, ring, { clock: () => new Date(now), tz: "UTC", actor: "tester", scryptN: 2 ** 10, index: createIndexSink(handle, { root: lib.root, keyRing: ring }) });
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
  now = NOW;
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
  pauseBetweenSourceFilesForTests(undefined);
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
async function restart(f: Fx, encrypted: boolean, root = lib.root): Promise<void> {
  handle.close();
  await lib.close();
  ring.clear();
  ring = new KeyRing();
  lib = await openLibrary(root, mkDeps());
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
/** FR-1180: the lines the change log gained since `before`, and of those the ones that say what a highlight was. */
async function gained(f: Fx, before: Change[]): Promise<{ lines: Change[]; ann: Change[] }> {
  const had = new Set(before.map((c) => c.id));
  const lines = (await changeLog(f)).filter((c) => !had.has(c.id));
  return { lines, ann: lines.filter((c) => c.entity.type === "annotation") };
}
/** Of those, the ones for one field of one highlight: what it was and what it is. */
const stepsOf = (ann: Change[], id: string, field: string) => ann.filter((c) => c.entity.id === id && c.field === field).map((c) => [c.prev, c.value]);
/** How many change-log lines the project's last audit entry says its change wrote. */
async function auditedChanges(f: Fx): Promise<unknown> {
  const dir = join(lib.root, repo.getProject(f.pid).folder, "audit");
  const lines = (await Promise.all((await readdir(dir)).sort().map((n) => readFile(join(dir, n), "utf8")))).flatMap((t) => t.split("\n")).filter((l) => l.trim());
  return (JSON.parse(lines.at(-1)!) as { details?: { changes?: unknown } }).details?.changes;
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
    await restart(f, encrypted);
    await writeFile(f.file, bytes);
    expect(await shown(f)).toEqual(["quokka", "wombat"]);
    await retitle(f, "Renamed again");
    expect(await readFile(f.file)).toEqual(bytes);
  });

  it("the older highlights' file is missing: a new one is refused and nothing changes; once they can be read it is added to them", async () => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    const [before, bytes] = [await counted(f), await readFile(f.file)];
    await rm(f.file);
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

  describe("a new list begun while the damaged file of the older highlights is set aside", () => {
    const BAD = "[{ not json";
    /** The set-aside files, those a readable file has taken the place of since included. */
    const kept = async (f: Fx) => (await readdir(f.dir)).filter((n) => n.startsWith("annotations.unreadable-")).sort();
    const keptText = async (f: Fx) => Promise.all((await kept(f)).map((n) => readFile(join(f.dir, n), "utf8")));
    const live = async (f: Fx) => (await readdir(f.dir)).includes(f.file.slice(f.dir.length + 1));
    const refused = { name: "AnnotationsUnreadableError" };
    /** What an import writes: `more` beside what it read. */
    const bring = (f: Fx, ...more: Annotation[]) => change(f, async (ops) => {
      const cur = await ops.readSource(f.sid);
      await ops.writeSource(cur, { ...cur, annotations: [...cur.annotations, ...more] });
    });
    /** One as an import stores it, with the hash of its content; `edit`: what a person changed since. */
    const fromZotero = (f: Fx, quote: string, key: string, edit: Partial<Annotation> = {}): Annotation => {
      const a = imported(f, quote, key);
      return { ...a, externalHash: annotationHash(a), ...edit };
    };
    const all = async (f: Fx) => (await repo.getSource(f.pid, f.sid)).annotations;

    it.each([["set aside by an earlier edit", true], ["not set aside yet", false]] as const)("%s: a new highlight works and the damaged file stays kept; the warning stays, also after a restart and a move", async (_state, before) => {
      const f = await fixture(encrypted, ["quokka", "wombat"]);
      const was = await counted(f);
      await writeFile(f.file, BAD);
      if (before) {
        await retitle(f, "Renamed");
        await restart(f, encrypted);
      }
      const a = await mark(f, "numbat");
      expect(await kept(f)).toEqual([`annotations.unreadable-2026-11-13T10-00-00-000Z.json${encrypted ? ".enc" : ""}`]);
      expect(await keptText(f)).toEqual([BAD]);
      expect(await shown(f)).toEqual(["numbat"]);
      expect(warnings()).toBe(1);
      expect(await counted(f)).toEqual(was); // what is not here is still counted
      expect([found("numbat"), found("quokka")]).toEqual([1, 0]);
      const root = join(tmp, "Moved");
      const from = lib.root;
      handle.close();
      await lib.close();
      await rename(from, root);
      f.dir = f.dir.replace(from, root);
      f.file = f.file.replace(from, root);
      await restart(f, encrypted, root);
      expect(await shown(f)).toEqual(["numbat"]);
      expect(warnings()).toBe(1);
      // The new list is an ordinary one: added to, changed, deleted from.
      await mark(f, "bilby");
      await repo.updateAnnotation(f.pid, f.sid, a.id, { body: "seen at dusk" });
      await retitle(f, "Renamed again");
      expect((await all(f)).map((x) => [x.quote, x.body])).toEqual([["numbat", "seen at dusk"], ["bilby", undefined]]);
      await repo.deleteAnnotation(f.pid, f.sid, a.id);
      expect(await shown(f)).toEqual(["bilby"]);
      expect(await keptText(f)).toEqual([BAD]);
    });

    it("an import that brings some works too, and does not bring the same one twice", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      await writeFile(f.file, BAD);
      await bring(f, fromZotero(f, "numbat", "zotero:NUMBAT01"));
      await bring(f, fromZotero(f, "bilby", "zotero:BILBY001"));
      expect(await shown(f)).toEqual(["numbat", "bilby"]);
      expect(await keptText(f)).toEqual([BAD]);
    });

    it.each([...EDITS, ...OTHER_WRITERS])("a good copy arrives: both lists are shown at once, and after %s they are one file, all found; a later one is refused while that file is missing", async (_what, edit) => {
      const f = await fixture(encrypted, ["quokka", "wombat"]);
      const bytes = await readFile(f.file);
      await writeFile(f.file, BAD);
      await mark(f, "numbat");
      await writeFile(f.file, bytes);
      expect(await shown(f)).toEqual(["quokka", "wombat", "numbat"]);
      expect(await inFile(f)).toEqual(["quokka", "wombat"]); // a read writes nothing
      await edit(f);
      expect(await inFile(f)).toEqual(["quokka", "wombat", "numbat"]);
      expect(await counted(f)).toMatchObject({ annotationCount: 3 });
      expect(await shown(f)).toEqual(["quokka", "wombat", "numbat"]);
      expect(["quokka", "wombat", "numbat"].map(found)).toEqual([1, 1, 1]);
      expect(await keptText(f)).toEqual([BAD]);
      // This file is away, not set aside: the one set aside was an older one.
      const one = fromZotero(f, "bilby", "zotero:BILBY001");
      await away(f);
      await expect(bring(f, one)).rejects.toMatchObject(refused);
      await restart(f, encrypted);
      await expect(bring(f, one)).rejects.toMatchObject(refused);
      await back(f);
      expect(await shown(f)).toEqual(["quokka", "wombat", "numbat"]);
    });

    it("the good copy is back without a new list, one edit is made, and it goes missing: refused; damaged once more: set aside beside the first", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      const bytes = await readFile(f.file);
      await writeFile(f.file, BAD);
      await retitle(f, "Renamed");
      await writeFile(f.file, bytes);
      await retitle(f, "Renamed again");
      await away(f);
      await expect(mark(f, "numbat")).rejects.toMatchObject(refused);
      now = "2026-11-14T10:00:00.000Z";
      await writeFile(f.file, "[{ nor this");
      await mark(f, "numbat");
      expect(await shown(f)).toEqual(["numbat"]);
      expect((await keptText(f)).sort()).toEqual([BAD, "[{ nor this"].sort());
    });

    it("a synced folder brings the set-aside file's first name back: the next edit still works, and both are kept", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      const bytes = await readFile(f.file);
      await writeFile(f.file, BAD);
      await retitle(f, "Renamed");
      const [first] = await kept(f);
      await writeFile(f.file, bytes);
      await retitle(f, "Renamed again");
      await writeFile(join(f.dir, first!), BAD);
      await retitle(f, "Once more");
      expect(await keptText(f)).toEqual([BAD, BAD]);
      await away(f);
      await expect(mark(f, "numbat")).rejects.toMatchObject(refused);
    });

    it("a good copy that arrives in the middle of a change that could not read it: both are kept", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      const bytes = await readFile(f.file);
      await writeFile(f.file, BAD);
      const a = await mark(f, "numbat");
      await mark(f, "bilby");
      await change(f, async (ops) => {
        const cur = await ops.readSource(f.sid);
        await writeFile(f.file, bytes);
        await ops.writeSource(cur, { ...cur, annotations: cur.annotations.filter((x) => x.id !== a.id) });
      });
      expect(await inFile(f)).toEqual(["quokka", "bilby"]);
      expect(["quokka", "numbat", "bilby"].map(found)).toEqual([1, 0, 1]);
    });

    it("a good copy that arrives in the middle of a change: an imported highlight deleted from the new list, by that change or before it, does not come back; one with a person's note does", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      const keys = ["zotero:BEFORE01", "zotero:DURING01", "zotero:NOTED001"];
      await bring(f, ...keys.map((k) => fromZotero(f, k, k, k === keys[2] ? { body: "mine", modifiedAt: NOW, modifiedBy: "tester" } : {})));
      const bytes = await readFile(f.file);
      await writeFile(f.file, BAD);
      const twins = keys.map((k) => fromZotero(f, k, k));
      await bring(f, ...twins, imported(f, "numbat", "zotero:NUMBAT01"));
      await repo.deleteAnnotation(f.pid, f.sid, twins[0]!.id);
      await repo.deleteAnnotation(f.pid, f.sid, twins[2]!.id);
      await change(f, async (ops) => {
        const cur = await ops.readSource(f.sid);
        await writeFile(f.file, bytes);
        await ops.writeSource(cur, { ...cur, annotations: cur.annotations.filter((x) => x.id !== twins[1]!.id), deletedAnnotationKeys: [...(cur.deletedAnnotationKeys ?? []), keys[1]!] });
      });
      expect(await inFile(f)).toEqual(["quokka", keys[2], "numbat"]);
      expect(["quokka", "BEFORE01", "DURING01", "NOTED001", "numbat"].map(found)).toEqual([1, 0, 0, 1, 1]);
    });

    it.each([["and no change follows", "none"], ["and a change follows", "after"], ["in the middle of a change", "during"]] as const)("every one of the new list was deleted, then the good copy arrives %s: the imported one nobody changed stays deleted, the others are there", async (_when, when) => {
      const f = await fixture(encrypted, ["quokka"]);
      await bring(f, fromZotero(f, "wombat", "zotero:WOMBAT01"), fromZotero(f, "bilby", "zotero:BILBY001", { body: "mine", modifiedAt: NOW, modifiedBy: "tester" }));
      const bytes = await readFile(f.file);
      await writeFile(f.file, BAD);
      const twins = [fromZotero(f, "wombat", "zotero:WOMBAT01"), fromZotero(f, "bilby", "zotero:BILBY001")];
      await bring(f, ...twins);
      for (const t of twins) await repo.deleteAnnotation(f.pid, f.sid, t.id);
      if (when === "during") {
        await change(f, async (ops) => {
          const cur = await ops.readSource(f.sid);
          await writeFile(f.file, bytes);
          await ops.writeSource(cur, { ...cur, source: { ...cur.source, publisher: "Somebody" } });
        });
      } else await writeFile(f.file, bytes);
      expect(await shown(f)).toEqual(["quokka", "bilby"]);
      if (when === "after") await retitle(f, "Renamed");
      expect(await shown(f)).toEqual(["quokka", "bilby"]);
      if (when === "none") return;
      expect(await inFile(f)).toEqual(["quokka", "bilby"]);
      expect(["quokka", "wombat", "bilby"].map(found)).toEqual([1, 0, 1]);
    });

    it("the only one the good copy holds was deleted from the new list, in the middle of whose change it arrives: nothing is left to show or to count", async () => {
      const f = await fixture(encrypted, []);
      await bring(f, fromZotero(f, "wombat", "zotero:WOMBAT01"));
      const bytes = await readFile(f.file);
      await writeFile(f.file, BAD);
      const twin = fromZotero(f, "wombat", "zotero:WOMBAT01");
      await bring(f, twin);
      await repo.deleteAnnotation(f.pid, f.sid, twin.id);
      await change(f, async (ops) => {
        const cur = await ops.readSource(f.sid);
        await writeFile(f.file, bytes);
        await ops.writeSource(cur, { ...cur, source: { ...cur.source, publisher: "Somebody" } });
      });
      expect(await shown(f)).toEqual([]);
      expect(await counted(f)).toEqual({ annotationCount: undefined, annotationsSha256: undefined });
      expect(found("wombat")).toBe(0);
    });

    describe.each([["with a new list", true], ["without a new list", false]] as const)("a record that has lost its count, as earlier versions left it, %s, beside the set-aside file", (_list, begun) => {
      const NEW = begun ? ["numbat"] : [];
      /** The good copy's bytes, still to arrive; `old`: the index too is one an earlier version made. */
      const lost = async (f: Fx, old = false): Promise<Buffer> => {
        const bytes = await readFile(f.file);
        await writeFile(f.file, BAD);
        await retitle(f, "Renamed");
        if (begun) await mark(f, "numbat");
        const { annotationCount: _c, annotationsSha256: _s, ...rec } = JSON.parse(await plain(f, recordFile(f))) as SourceFile;
        await store(f, recordFile(f), JSON.stringify(rec));
        await rebuildIndex(handle, ring, lib);
        if (old) handle.db.prepare("UPDATE main.sources SET annotations_partial = 0").run();
        await restart(f, encrypted);
        return bytes;
      };

      it.each([["", false], [", the index made by an earlier version", true]] as const)("the good copy is shown and found before any change, without a warning%s", async (_what, old) => {
        const f = await fixture(encrypted, ["quokka", "wombat"]);
        const bytes = await lost(f, old);
        expect(await shown(f)).toEqual(NEW);
        expect(await rebuildIndexIfNeeded(handle, ring, lib)).toBeUndefined();
        await writeFile(f.file, bytes);
        expect(await shown(f)).toEqual(["quokka", "wombat", ...NEW]);
        expect(warnings()).toBe(0);
        await restart(f, encrypted);
        await rebuildIndexIfNeeded(handle, ring, lib);
        expect(["quokka", "wombat", "numbat"].map(found)).toEqual([1, 1, begun ? 1 : 0]);
        expect(await inFile(f)).toEqual(["quokka", "wombat"]); // nothing was written
        await retitle(f, "Renamed again");
        expect(await shown(f)).toEqual(["quokka", "wombat", ...NEW]);
        expect(await counted(f)).toMatchObject({ annotationCount: 2 + NEW.length });
      });

      it("indexed anew after the index's one look through the folders: the good copy that arrives without a change is found at the next start", async () => {
        const f = await fixture(encrypted, ["quokka", "wombat"]);
        const bytes = await lost(f);
        await rebuildIndexIfNeeded(handle, ring, lib);
        const sf = await repo.getSource(f.pid, f.sid);
        await createIndexSink(handle, { root: lib.root, keyRing: ring }).indexSource(sf);
        await restart(f, encrypted);
        await writeFile(f.file, bytes);
        await restart(f, encrypted);
        await rebuildIndexIfNeeded(handle, ring, lib);
        expect(["quokka", "wombat"].map(found)).toEqual([1, 1]);
      });

      it("one of the good copy deleted here, before any other change, stays deleted", async () => {
        const f = await fixture(encrypted, ["quokka", "wombat"]);
        await writeFile(f.file, await lost(f));
        await repo.deleteAnnotation(f.pid, f.sid, (await all(f))[0]!.id);
        expect(await shown(f)).toEqual(["wombat", ...NEW]);
        expect(await inFile(f)).toEqual(["wombat", ...NEW]);
      });

      it("the good copy arrives in the middle of a change: all are kept, counted and found", async () => {
        const f = await fixture(encrypted, ["quokka"]);
        const bytes = await lost(f);
        await change(f, async (ops) => {
          const cur = await ops.readSource(f.sid);
          await writeFile(f.file, bytes);
          await ops.writeSource(cur, { ...cur, source: { ...cur.source, publisher: "Somebody" } });
        });
        expect(await shown(f)).toEqual(["quokka", ...NEW]);
        expect(await counted(f)).toMatchObject({ annotationCount: 1 + NEW.length });
        expect(found("quokka")).toBe(1);
      });

      it("a damaged copy arrives: the warning says so, and what the record holds is shown", async () => {
        const f = await fixture(encrypted, ["quokka"]);
        await lost(f);
        await writeFile(f.file, "[{ nor this");
        expect(await shown(f)).toEqual(NEW);
        expect(warnings()).toBe(1);
      });

      if (begun) it("the only one of the new list deleted, of whose words an earlier version's index knows: they are no longer found", async () => {
        const f = await fixture(encrypted, ["quokka"]);
        await lost(f, true);
        await repo.deleteAnnotation(f.pid, f.sid, (await all(f))[0]!.id);
        expect(await shown(f)).toEqual([]);
        expect(found("numbat")).toBe(0);
      });
    });

    it("a second damaged copy arrives after the new list was begun: it is set aside too, and the list stays", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      await writeFile(f.file, BAD);
      await mark(f, "numbat");
      now = "2026-11-14T10:00:00.000Z";
      await writeFile(f.file, "[{ nor this");
      expect(await shown(f)).toEqual(["numbat"]);
      await retitle(f, "Renamed");
      expect(await shown(f)).toEqual(["numbat"]);
      expect(await live(f)).toBe(false);
      expect(await keptText(f)).toEqual([BAD, "[{ nor this"]);
    });

    it("the only one of the new list is deleted: it is no longer found, the older ones stay counted, and another can be made; the good copy is joined to it", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      const [was, bytes] = [await counted(f), await readFile(f.file)];
      await writeFile(f.file, BAD);
      const a = await mark(f, "numbat");
      await repo.deleteAnnotation(f.pid, f.sid, a.id);
      expect(await shown(f)).toEqual([]);
      expect(found("numbat")).toBe(0);
      expect(await counted(f)).toEqual(was);
      await mark(f, "bilby");
      await writeFile(f.file, bytes);
      expect(await shown(f)).toEqual(["quokka", "bilby"]);
    });

    it("the same imported highlight in both lists is there once: one deleted here stays deleted, a person's version wins over an import's on either side, and of two persons' versions the newer one stays", async () => {
      const f = await fixture(encrypted, []);
      const older = { modifiedAt: "2026-11-01T10:00:00.000Z", modifiedBy: "tester" };
      const newer = { modifiedAt: "2026-11-12T10:00:00.000Z", modifiedBy: "tester" };
      const both = (key: string, inOld: Partial<Annotation>, inNew: Partial<Annotation>) => [
        fromZotero(f, `${key} old`, `zotero:${key}`, inOld), { ...fromZotero(f, `${key} new`, `zotero:${key}`, inNew) },
      ] as const;
      const pairs = [
        both("GONE0001", {}, {}),
        both("OLDNOTE1", { body: "mine, before", ...older }, {}),
        both("NEWNOTE1", {}, { body: "mine, after", ...older }),
        both("TWONOTE1", { body: "first", ...older }, { body: "second", ...newer }),
        both("TWONOTE2", { body: "second", ...newer }, { body: "first", ...older }),
        both("NOBODY01", {}, { createdAt: "2026-11-13T11:00:00.000Z" }),
      ];
      await bring(f, ...pairs.map((p) => p[0]));
      const bytes = await readFile(f.file);
      await writeFile(f.file, BAD);
      await bring(f, ...pairs.map((p) => p[1]));
      await repo.deleteAnnotation(f.pid, f.sid, pairs[0]![1].id);
      await writeFile(f.file, bytes);
      const want = [["OLDNOTE1 old", "mine, before"], ["NEWNOTE1 new", "mine, after"], ["TWONOTE1 new", "second"], ["TWONOTE2 old", "second"], ["NOBODY01 new", undefined]];
      expect((await all(f)).map((a) => [a.quote, a.body])).toEqual(want);
      await retitle(f, "Renamed");
      expect((await all(f)).map((a) => [a.quote, a.body])).toEqual(want);
      expect(await inFile(f)).toEqual(want.map((w) => w[0]));
    });

    describe("FR-1180: the change log says what each highlight was before the two lists were joined", () => {
      /** Both lists hold the same imported highlights, each in its own version; the good copy of the file is back. */
      const twoLists = async () => {
        const f = await fixture(encrypted, []);
        const older = { modifiedAt: "2026-11-01T10:00:00.000Z", modifiedBy: "tester" };
        const newer = { modifiedAt: "2026-11-12T10:00:00.000Z", modifiedBy: "tester" };
        const both = (key: string, inOld: Partial<Annotation>, inNew: Partial<Annotation>) => [
          fromZotero(f, `${key} old`, `zotero:${key}`, inOld), fromZotero(f, `${key} new`, `zotero:${key}`, inNew),
        ] as const;
        const pairs = [
          both("GONE0001", {}, {}),
          both("OLDNOTE1", { body: "mine, before", ...older }, {}),
          both("NEWNOTE1", {}, { body: "mine, after", ...older }),
          both("TWONOTE1", { body: "first", ...older }, { body: "second", ...newer }),
          both("TWONOTE2", { body: "second", ...newer }, { body: "first", ...older }),
          both("NOBODY01", {}, { createdAt: "2026-11-13T11:00:00.000Z" }),
        ];
        await bring(f, ...pairs.map((p) => p[0]));
        const bytes = await readFile(f.file);
        await writeFile(f.file, BAD);
        await bring(f, ...pairs.map((p) => p[1]));
        await repo.deleteAnnotation(f.pid, f.sid, pairs[0]![1].id);
        await writeFile(f.file, bytes);
        return { f, pairs };
      };
      /** The lines the join of `twoLists` must write: under the id the file has, what went and what stands. */
      const expectJoined = (ann: Change[], pairs: Awaited<ReturnType<typeof twoLists>>["pairs"]) => {
        const [, oldNote, newNote, two1, two2, nobody] = pairs.map((p) => ({ old: p[0].id, fresh: p[1].id }));
        expect(ann.map((c) => c.op).filter((op) => op !== "update")).toEqual([]);
        expect([...new Set(ann.map((c) => c.entity.id))].sort()).toEqual([oldNote!, newNote!, two1!, two2!, nobody!].map((x) => x.old).sort());
        // The file's stands: the new list's version went.
        expect(stepsOf(ann, oldNote!.old, "/quote")).toEqual([["OLDNOTE1 new", "OLDNOTE1 old"]]);
        expect(stepsOf(ann, oldNote!.old, "/body")).toEqual([[undefined, "mine, before"]]);
        expect(stepsOf(ann, oldNote!.old, "/id")).toEqual([[oldNote!.fresh, oldNote!.old]]);
        expect(stepsOf(ann, two2!.old, "/body")).toEqual([["first", "second"]]);
        expect(stepsOf(ann, two2!.old, "/quote")).toEqual([["TWONOTE2 new", "TWONOTE2 old"]]);
        // The new list's stands, under the id the file has for it: the file's version went, and the new list's id.
        expect(stepsOf(ann, newNote!.old, "/quote")).toEqual([["NEWNOTE1 old", "NEWNOTE1 new"]]);
        expect(stepsOf(ann, newNote!.old, "/body")).toEqual([[undefined, "mine, after"]]);
        expect(stepsOf(ann, newNote!.old, "/id")).toEqual([[newNote!.fresh, newNote!.old]]);
        expect(stepsOf(ann, two1!.old, "/body")).toEqual([["first", "second"]]);
        expect(stepsOf(ann, two1!.old, "/quote")).toEqual([["TWONOTE1 old", "TWONOTE1 new"]]);
        expect(stepsOf(ann, nobody!.old, "/quote")).toEqual([["NOBODY01 old", "NOBODY01 new"]]);
      };

      it("reading writes nothing; the edit that stores the join writes a line for each version that went, counted in its audit entry, and the next edit writes none", async () => {
        const { f, pairs } = await twoLists();
        const [was, before] = [await files(f), await changeLog(f)];
        await all(f);
        await repo.getSource(f.pid, f.sid);
        expect(await files(f)).toEqual(was);
        expect((await gained(f, before)).lines).toEqual([]);
        await retitle(f, "Renamed");
        const { lines, ann } = await gained(f, before);
        expectJoined(ann, pairs);
        expect(lines.length).toBeGreaterThan(ann.length); // the title's own line
        expect(await auditedChanges(f)).toBe(lines.length);
        const then = await changeLog(f);
        await retitle(f, "Renamed again");
        expect((await gained(f, then)).ann).toEqual([]);
      });

      it("a change that fails after its write leaves the change log as it was; the next good write writes the lines, once", async () => {
        const { f, pairs } = await twoLists();
        const [was, before] = [await files(f), await changeLog(f)];
        await expect(change(f, async (ops) => {
          const cur = await ops.readSource(f.sid);
          await ops.writeSource(cur, { ...cur, source: { ...cur.source, publisher: "Somebody" } });
          throw new Error("stopped here");
        })).rejects.toThrow("stopped here");
        expect(await files(f)).toEqual(was);
        expect((await gained(f, before)).lines).toEqual([]);
        await change(f, async (ops) => {
          const cur = await ops.readSource(f.sid);
          await ops.writeSource(cur, { ...cur, source: { ...cur.source, publisher: "Somebody" } });
        });
        expectJoined((await gained(f, before)).ann, pairs);
        const then = await changeLog(f);
        await retitle(f, "Renamed");
        expect((await gained(f, then)).ann).toEqual([]);
      });

      it("a person's own change of a joined highlight is the write that stores the join: first what the file's version was, then the person's own step", async () => {
        const { f, pairs } = await twoLists();
        const before = await changeLog(f);
        const two1 = pairs[3]![0].id;
        expect((await all(f)).find((a) => a.id === two1)?.body).toBe("second");
        await repo.updateAnnotation(f.pid, f.sid, two1, { body: "third" });
        const { lines, ann } = await gained(f, before);
        expect(ann.map((c) => c.op).filter((op) => op !== "update")).toEqual([]);
        expect(stepsOf(ann, two1, "/body")).toEqual([["first", "second"], ["second", "third"]]);
        expect(stepsOf(ann, two1, "/quote")).toEqual([["TWONOTE1 old", "TWONOTE1 new"]]);
        // The person's own lines come last; before them, the join's lines as for any other storing write.
        const own = ann.filter((c) => c.entity.id === two1 && (c.prev === "second" || c.prev === "2026-11-12T10:00:00.000Z"));
        expect(own.map((c) => c.field).sort()).toEqual(["/body", "/modifiedAt"]);
        expect(ann.slice(-2)).toEqual(own);
        expectJoined(ann.slice(0, -2), pairs);
        expect(await auditedChanges(f)).toBe(lines.length);
        const then = await changeLog(f);
        await retitle(f, "Renamed");
        expect((await gained(f, then)).ann).toEqual([]);
      });

      it("the deletion of a joined, imported highlight is the write that stores the join: what the file's version was, then one line for the deletion, with the wording that stood", async () => {
        const { f, pairs } = await twoLists();
        const before = await changeLog(f);
        const note = { old: pairs[2]![0].id, fresh: pairs[2]![1].id };
        await repo.deleteAnnotation(f.pid, f.sid, note.old);
        expect((await all(f)).map((a) => a.quote)).toEqual(["OLDNOTE1 old", "TWONOTE1 new", "TWONOTE2 old", "NOBODY01 new"]);
        const { lines, ann } = await gained(f, before);
        const gone = ann.filter((c) => c.op !== "update");
        expect(gone.map((c) => [c.op, c.entity.id])).toEqual([["delete", note.old]]);
        expect(ann.at(-1)).toBe(gone[0]);
        expect(gone[0]!.prev).toMatchObject({ id: note.old, quote: "NEWNOTE1 new", body: "mine, after" });
        // Before it, the join's lines as for any other storing write: the file's version of that one among them.
        expectJoined(ann.slice(0, -1), pairs);
        expect(await auditedChanges(f)).toBe(lines.length);
        const then = await changeLog(f);
        await retitle(f, "Renamed");
        expect((await gained(f, then)).ann).toEqual([]);
      });
    });

    it("a change that fails half way leaves the damaged file under its own name, and so does a crash there; the next highlight works", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      await writeFile(f.file, BAD);
      const was = await files(f);
      const crashed = join(tmp, "Crashed");
      pauseBetweenSourceFilesForTests(async () => {
        await cp(lib.root, crashed, { recursive: true });
        throw new Error("stopped here");
      });
      await expect(mark(f, "numbat")).rejects.toThrow("stopped here");
      pauseBetweenSourceFilesForTests(undefined);
      expect(await files(f)).toEqual(was);
      // The library as a crash at that moment leaves it, opened again.
      const from = lib.root;
      const g = { ...f, dir: f.dir.replace(from, crashed), file: f.file.replace(from, crashed) };
      expect(await kept(g)).toHaveLength(1);
      await rm(join(crashed, ".lock"), { force: true });
      await restart(g, encrypted, crashed);
      expect(await files(g)).toEqual(was);
      now = "2026-11-14T10:00:00.000Z";
      await mark(g, "numbat");
      expect(await shown(g)).toEqual(["numbat"]);
      expect(await keptText(g)).toEqual([BAD]);
    });

    it("a backup restored: the new list, the set-aside file and the count of the older ones are all there, and a new highlight works", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      const was = await counted(f);
      await writeFile(f.file, BAD);
      await mark(f, "numbat");
      const saved = await backupProject(repo, f.pid, {});
      const { projectId } = await restoreBackup(repo, saved.path);
      if (encrypted) await repo.unlockProject(projectId, PASS);
      const sid = repo.listSourceIds(projectId)[0]!;
      const sf = await repo.getSource(projectId, sid);
      const dir = join(lib.root, sf.source.folder);
      const g: Fx = { pid: projectId, sid, assetId: sf.assets[0]!.id, dir, file: join(dir, f.file.slice(f.dir.length + 1)) };
      expect(await keptText(g)).toEqual([BAD]);
      expect(await shown(g)).toEqual(["numbat"]);
      expect(await counted(g)).toEqual(was);
      await mark(g, "bilby");
      expect(await shown(g)).toEqual(["numbat", "bilby"]);
    });

    it.each([
      ["cut off", BAD],
      ["no list of highlights", '{"a":1}'],
      ["a list of something else", "[null]"],
      ["a list of objects that are no highlights", '[{"id":"x","kind":"highlight"}]'],
    ])("a backup whose highlights file is damaged (%s) is restored: the file comes back as it is, set aside, and its highlights stay counted and are said to be unread (FR-1164)", async (_what, bad) => {
      const f = await fixture(encrypted, ["quokka", "wombat"]);
      const was = await counted(f);
      // Sealed as it should be, with damaged content: opened, it cannot be read either.
      await store(f, f.file, bad);
      const bytes = await readFile(f.file);
      const saved = await backupProject(repo, f.pid, {});
      const { projectId } = await restoreBackup(repo, saved.path);
      if (encrypted) await repo.unlockProject(projectId, PASS);
      const sid = repo.listSourceIds(projectId)[0]!;
      const sf = await repo.getSource(projectId, sid);
      const dir = join(lib.root, sf.source.folder);
      const g: Fx = { pid: projectId, sid, assetId: sf.assets[0]!.id, dir, file: join(dir, f.file.slice(f.dir.length + 1)) };
      expect((await readdir(dir)).filter((n) => n.startsWith("annotations."))).toEqual([`annotations.unreadable-2026-11-13T10-00-00-000Z.json${encrypted ? ".enc" : ""}`]);
      expect(await readFile(join(dir, `annotations.unreadable-2026-11-13T10-00-00-000Z.json${encrypted ? ".enc" : ""}`))).toEqual(bytes);
      expect(await counted(g)).toEqual(was);
      expect(sf.annotations).toEqual([]);
      expect(repo.integrityWarnings.filter((w) => w.kind === "annotations-unreadable" && w.projectId === projectId)).toHaveLength(1);
      // The original is as it was, and in the copy a new list may be begun.
      expect(await readFile(f.file)).toEqual(bytes);
      await mark(g, "numbat");
      expect(await shown(g)).toEqual(["numbat"]);
      expect(await counted(g)).toEqual(was);
    });

    it("a damaged file beside one set aside earlier, whose record has lost its count: the copy says that it could not be read, as the original does (FR-1164)", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      await store(f, f.file, BAD);
      await retitle(f, "Renamed");
      const { annotationCount: _c, annotationsSha256: _s, ...rec } = JSON.parse(await plain(f, recordFile(f))) as SourceFile;
      await store(f, recordFile(f), JSON.stringify(rec));
      await store(f, f.file, "[{ damaged again");
      const bytes = await readFile(f.file);
      const said = (pid: string) => repo.integrityWarnings.filter((w) => w.kind === "annotations-unreadable" && w.projectId === pid).length;
      await restart(f, encrypted); // no warning from before
      await repo.getSource(f.pid, f.sid);
      expect(said(f.pid)).toBe(1);
      const { projectId } = await restoreBackup(repo, (await backupProject(repo, f.pid, {})).path);
      if (encrypted) await repo.unlockProject(projectId, PASS);
      const sid = repo.listSourceIds(projectId)[0]!;
      const sf = await repo.getSource(projectId, sid);
      expect(said(projectId)).toBe(1);
      const dir = join(lib.root, sf.source.folder);
      const held = async () => (await Promise.all((await readdir(dir)).filter((n) => n.startsWith("annotations.")).map((n) => readFile(join(dir, n))))).filter((b) => b.equals(bytes)).length;
      expect(await held()).toBe(1);
      // The next change of the copy sets it aside, as it would in the original; nothing is lost.
      now = "2026-11-14T10:00:00.000Z";
      await repo.updateSource(projectId, sid, { title: text("Changed") });
      expect((await readdir(dir)).filter((n) => /^annotations\.json/.test(n))).toEqual([]);
      expect(await held()).toBe(1);
    });

    it("a disk that does not give the highlights file is no damage: the restore fails, and nothing of it stays (FR-1164)", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      const saved = await backupProject(repo, f.pid, {});
      const before = { projects: await readdir(join(lib.root, "Projects")), tmp: await readdir(join(lib.root, ".tmp")) };
      const real = fsp.readFile;
      let refused = 0;
      fsp.readFile = (async (path: string, ...rest: unknown[]) => {
        if (/annotations\.json(\.enc)?$/.test(String(path)) && !String(path).startsWith(f.dir)) {
          refused++;
          throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
        }
        return (real as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
      }) as typeof fsp.readFile;
      syncBuiltinESMExports();
      try {
        await expect(restoreBackup(repo, saved.path)).rejects.toThrow();
      } finally {
        fsp.readFile = real;
        syncBuiltinESMExports();
      }
      expect(refused).toBe(1);
      expect(repo.listProjects().map((p) => p.id)).toEqual([f.pid]);
      expect({ projects: await readdir(join(lib.root, "Projects")), tmp: await readdir(join(lib.root, ".tmp")) }).toEqual(before);
      expect(await shown(f)).toEqual(["quokka"]);
    });

    it("a damaged file beside one set aside earlier at the same moment: both come back (FR-1164)", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      await writeFile(f.file, BAD);
      await mark(f, "numbat");
      await writeFile(f.file, "[{ damaged again");
      const { projectId } = await restoreBackup(repo, (await backupProject(repo, f.pid, {})).path);
      if (encrypted) await repo.unlockProject(projectId, PASS);
      const sf = await repo.getSource(projectId, repo.listSourceIds(projectId)[0]!);
      const dir = join(lib.root, sf.source.folder);
      const names = (await readdir(dir)).filter((n) => n.startsWith("annotations."));
      expect(names.every((n) => n.startsWith("annotations.unreadable-"))).toBe(true);
      expect((await Promise.all(names.map((n) => readFile(join(dir, n), "utf8")))).sort()).toEqual([BAD, "[{ damaged again"].sort());
      expect(sf.annotations.map((a) => a.quote)).toEqual(["numbat"]);
    });

    // This pins behaviour that is known to be wrong, so that it is on record and cannot change unseen. The record of a
    // source keeps the checksum of its highlights file; a file changed outside the app no longer matches it, and the
    // library says so on every read. A restore never compares the two: it writes the file anew and records the new
    // checksum, so the copy looks as if the app had written those highlights. When the repair comes (owner questions
    // C1 and C7 of the open decisions) the expectations marked "to turn round" below are to be turned round.
    it("FR-1190 (5), a record of what is wrong today: a backup whose highlights were changed outside the app is restored with a fresh checksum, and the copy does not say so", async () => {
      const sha = (text: string) => createHash("sha256").update(text).digest("hex");
      const changedOutside = (pid: string) => repo.integrityWarnings.filter((w) => w.kind === "annotations-hash-mismatch" && w.projectId === pid).length;
      const f = await fixture(encrypted, ["quokka", "wombat"]);
      const was = await counted(f);
      // A hand (or a sync tool) changes a highlight; the file stays a valid list.
      const original = await plain(f, f.file);
      expect(was.annotationsSha256).toBe(sha(original));
      const changed = original.replace("quokka", "numbat");
      expect(changed).not.toBe(original);
      await store(f, f.file, changed);
      const bytes = await readFile(f.file);
      // Right, and to stay: the original shows them as they are now, says that they were changed, and keeps its record.
      expect(await shown(f)).toEqual(["numbat", "wombat"]);
      expect(changedOutside(f.pid)).toBe(1);
      expect(await counted(f)).toEqual(was);
      expect(was.annotationsSha256).not.toBe(sha(changed));

      const saved = await backupProject(repo, f.pid, {});
      const { projectId } = await restoreBackup(repo, saved.path);
      if (encrypted) await repo.unlockProject(projectId, PASS);
      const sid = repo.listSourceIds(projectId)[0]!;
      const sf = await repo.getSource(projectId, sid);
      const dir = join(lib.root, sf.source.folder);
      const g: Fx = { pid: projectId, sid, assetId: sf.assets[0]!.id, dir, file: join(dir, f.file.slice(f.dir.length + 1)) };
      // The changed highlights are taken over (true also after a repair that warns; not after one that refuses).
      expect(await shown(g)).toEqual(["numbat", "wombat"]);
      // They are the copy's own: each has a new id and belongs to the copy's source (right, and to stay).
      const ids = (await repo.getSource(f.pid, f.sid)).annotations.map((x) => x.id);
      expect(ids).toHaveLength(2);
      expect(sf.annotations.map((x) => x.id).filter((id) => ids.includes(id))).toEqual([]);
      expect(sf.annotations.map((x) => x.sourceId)).toEqual([sid, sid]);
      // To turn round: the copy's record holds the checksum of the file as the restore wrote it, never compared with
      // the one the backup's record held ...
      expect(await counted(g)).toEqual({ annotationCount: 2, annotationsSha256: sha(await plain(g, g.file)) });
      // ... and so no read of the copy says that these highlights were changed outside the app.
      await repo.getSource(projectId, sid);
      expect(changedOutside(projectId)).toBe(0);
      // The original is untouched, and still says it once.
      expect(await counted(f)).toEqual(was);
      expect(await readFile(f.file)).toEqual(bytes);
      expect(changedOutside(f.pid)).toBe(1);
    });

    it("an index made while the new list stood alone is made again when the good copy is back, and not before", async () => {
      const f = await fixture(encrypted, ["quokka"]);
      const bytes = await readFile(f.file);
      await writeFile(f.file, BAD);
      await mark(f, "numbat");
      expect(await isIndexStale(lib.root, handle.db, ring)).toBe(false);
      await rebuildIndex(handle, ring, lib);
      if (encrypted) await restart(f, true);
      expect([found("quokka"), found("numbat")]).toEqual([0, 1]);
      expect(await rebuildIndexIfNeeded(handle, ring, lib)).toBeUndefined();
      await writeFile(f.file, bytes);
      await restart(f, encrypted);
      await rebuildIndexIfNeeded(handle, ring, lib);
      expect([found("quokka"), found("numbat")]).toEqual([1, 1]);
    });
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
    // FR-1180: no version of a stored one was replaced, so no line says one was.
    expect(log.filter((c) => c.entity.type === "annotation" && c.op === "update")).toEqual([]);
  });

  it("FR-1180: an edit of a source whose highlights lie in their file as usual writes no line about them", async () => {
    const f = await fixture(encrypted, ["quokka", "wombat"]);
    const before = await changeLog(f);
    await retitle(f, "Renamed");
    await change(f, async (ops) => {
      const cur = await ops.readSource(f.sid);
      await ops.writeSource(cur, { ...cur, source: { ...cur.source, publisher: "Somebody" } });
    });
    const { lines, ann } = await gained(f, before);
    expect(ann).toEqual([]);
    expect(lines.length).toBeGreaterThan(0);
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

    it.each([["holds what the file holds", false], ["lacks one the file holds", true]] as const)("FR-1180: the record %s, and a note is made here: the change log has that change once, and nothing for the others", async (_what, more) => {
      const f = await fixture(encrypted, ["quokka", "wombat"]);
      const earlier = await readFile(recordFile(f));
      const [a] = await holdInside(f);
      if (more) {
        const inside = await readFile(recordFile(f));
        await writeFile(recordFile(f), earlier);
        await mark(f, "numbat"); // made on the other computer
        await writeFile(recordFile(f), inside);
      }
      const before = await changeLog(f);
      await repo.updateAnnotation(f.pid, f.sid, a!.id, { body: "made here" });
      expect(await shown(f)).toEqual(more ? ["quokka", "wombat", "numbat"] : ["quokka", "wombat"]);
      const { lines, ann } = await gained(f, before);
      expect(ann.map((c) => [c.entity.id, c.op, c.field]).sort()).toEqual([[a!.id, "update", "/body"], [a!.id, "update", "/modifiedAt"], [a!.id, "update", "/modifiedBy"]]);
      expect(stepsOf(ann, a!.id, "/body")).toEqual([[undefined, "made here"]]);
      expect(await auditedChanges(f)).toBe(lines.length);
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

    it("FR-1180: both computers imported the same highlight on their own: the edit that leaves the file's as it is writes what the record's was, once", async () => {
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
      const theirs = { ...imported(f, "wombat", "zotero:WOMBAT01"), body: "from the other computer" };
      await put(theirs);
      await writeFile(recordFile(f), inside);
      const before = await changeLog(f);
      await retitle(f, "Renamed");
      const { lines, ann } = await gained(f, before);
      expect(ann.map((c) => [c.entity.id, c.op, c.field, c.prev, c.value]).sort()).toEqual([
        [theirs.id, "update", "/body", undefined, "from the other computer"],
        [theirs.id, "update", "/id", mine.id, theirs.id],
      ]);
      expect(await auditedChanges(f)).toBe(lines.length);
      const then = await changeLog(f);
      await retitle(f, "Renamed again");
      expect((await gained(f, then)).ann).toEqual([]);
    });

    describe.each([["the same id", true], ["another id", false]] as const)("the file has a person's note on an imported highlight, under %s", (_ids, same) => {
      /** The record holds the highlight as imported; the file holds it with a note made on the other computer. */
      const setup = async () => {
        const f = await fixture(encrypted, []);
        const put = (a: Annotation) => change(f, async (ops) => {
          const cur = await ops.readSource(f.sid);
          await ops.writeSource(cur, { ...cur, annotations: [a] });
        });
        const raw = imported(f, "wombat", "zotero:WOMBAT01");
        const mine: Annotation = { ...raw, externalHash: annotationHash(raw) };
        await put(mine);
        await holdInside(f);
        const other = { ...mine, id: same ? mine.id : newId(), body: "from the other computer", modifiedAt: "2026-11-12T10:00:00.000Z", modifiedBy: "someone" };
        await store(f, f.file, JSON.stringify([other]));
        return { f, put, mine, other };
      };
      const now1 = async (f: Fx) => (await repo.getSource(f.pid, f.sid)).annotations.map((x) => [x.id, x.quote, x.body]);

      it("an import's change does not take its place", async () => {
        const { f, put, mine, other } = await setup();
        const next = { ...mine, quote: "wombat, changed in Zotero" };
        await put({ ...next, externalHash: annotationHash(next) });
        expect(await now1(f)).toEqual([[other.id, "wombat", "from the other computer"]]);
      });

      it("a person's own change here does, also one that takes a note back to what was imported", async () => {
        const { f, mine } = await setup();
        await repo.updateAnnotation(f.pid, f.sid, mine.id, { body: "made here" });
        expect(await now1(f)).toEqual([[mine.id, "wombat", "made here"]]);
        const second = await setup();
        const had = { ...second.mine, body: "made here", modifiedAt: "2026-11-10T10:00:00.000Z", modifiedBy: "tester" };
        const rec = JSON.parse(await plain(second.f, recordFile(second.f))) as SourceFile;
        await store(second.f, recordFile(second.f), JSON.stringify({ ...rec, annotations: [had] }));
        await repo.updateAnnotation(second.f.pid, second.f.sid, had.id, { body: null });
        expect(await now1(second.f)).toEqual([[had.id, "wombat", undefined]]);
      });

      it("FR-1180: an import's change that does not take its place: the change log says what the record held, under the id that stands", async () => {
        const { f, put, mine, other } = await setup();
        const before = await changeLog(f);
        const next = { ...mine, quote: "wombat, changed in Zotero" };
        await put({ ...next, externalHash: annotationHash(next) });
        const { lines, ann } = await gained(f, before);
        expect(ann.map((c) => c.op).filter((op) => op !== "update")).toEqual([]);
        expect([...new Set(ann.map((c) => c.entity.id))]).toEqual([other.id]);
        expect(stepsOf(ann, other.id, "/body")).toEqual([[undefined, "from the other computer"]]);
        expect(stepsOf(ann, other.id, "/modifiedBy")).toEqual([[undefined, "someone"]]);
        expect(stepsOf(ann, other.id, "/id")).toEqual(same ? [] : [[mine.id, other.id]]);
        expect(stepsOf(ann, other.id, "/quote")).toEqual([]); // the import's wording was never stored
        expect(await auditedChanges(f)).toBe(lines.length);
      });

      it("FR-1180: a person's own change here: the file's wording that went is in the change log, and the person's own change is there once", async () => {
        const { f, mine, other } = await setup();
        const before = await changeLog(f);
        await repo.updateAnnotation(f.pid, f.sid, mine.id, { body: "made here" });
        const { lines, ann } = await gained(f, before);
        expect(ann.map((c) => c.op).filter((op) => op !== "update")).toEqual([]);
        expect([...new Set(ann.map((c) => c.entity.id))]).toEqual([mine.id]);
        // First the join's line (the file's version went), then the person's own (from what the record held).
        expect(stepsOf(ann, mine.id, "/body")).toEqual([["from the other computer", "made here"], [undefined, "made here"]]);
        expect(stepsOf(ann, mine.id, "/modifiedBy")).toEqual([["someone", "tester"], [undefined, "tester"]]);
        expect(stepsOf(ann, mine.id, "/id")).toEqual(same ? [] : [[other.id, mine.id]]);
        expect(await auditedChanges(f)).toBe(lines.length);
      });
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
