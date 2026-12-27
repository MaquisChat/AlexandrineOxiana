/**
 * Decision D (b), ruling R1044 (4): the saved comments of a video saved before the search could read comments become
 * searchable only by an explicit opt-in. `makeCommentsSearchable` is the engine behind it: a verified read, one
 * governed and audited change of the video's record (the mark `commentsSearchable`), and the index's own answer.
 * The comments file is never rewritten, and nothing is written when anything is doubtful.
 */
import { copyFile, link, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Asset, Project, SourceFile } from "@ao/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { backupProject, restoreBackup } from "../export/backup.js";
import { DEID_GOV, PASS, PSEUDO_GOV, auditEvents, makeKit, makeProject, scratchFile, walk, type Kit } from "../export/test-kit.js";
import { sourceTest, type SourceClock } from "../fs/source-stop.js";
import { commentsIndexed, createIndexSink, getMeta, INDEX_FILE, IndexHandle, rebuildIndex, removeSource, search, setMeta } from "../index/index.js";
import * as load from "../index/load.js";
import { giveUpLock } from "../library.js";
import { PolicyDeniedError, ProjectLockedError, ReadOnlyLibraryError } from "../repo/errors.js";
import * as io from "../repo/io.js";
import { freshComments, pauseBetweenSourceFilesForTests, type SourceInputFile } from "../repo/sources.js";
import { openTestRepo, seams, SimulatedCrash } from "../repo/testing.js";
import { destroyRaw } from "../retention.js";
import { earlierComments, makeCommentsSearchable, pagesWithoutText, recordReads } from "../index.js";
import { RECORD_SHARE_MS } from "./page-text-backfill.js";
import { COMMENTS_READ_MS } from "./comment-backfill.js";
import { pageTextIdle } from "./page-text.js";
import { readSavedComments } from "./saved-comments.js";

const PLAIN_GOV = DEID_GOV + "residency:\n  allowed: [device, removable, network]\n";
const OP = "asset.comments-searchable";
const first = "2026-10-02T00:00:00Z";
const second = "2026-10-02T00:00:00.001Z";
const ROWS = [
  { text: "Oldword", author: "Nevername", author_id: "Neverid", id: "Neverkey" },
  { text: "Replyword" }, { text: 34, author: "Neverauthor" },
];
const NEVER = ["Nevername", "Neverid", "Neverkey", "Neverauthor"];
const title = (value: string) => ({ variants: [{ lang: "en", kind: "original" as const, value }] });

let kit: Kit;
let handle: IndexHandle;
let sink: ReturnType<typeof createIndexSink>;

async function withIndex() {
  handle = new IndexHandle(kit.lib.root);
  sink = createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring });
  await kit.reopen({ index: sink });
}
beforeEach(async () => {
  kit = await makeKit("ao-comment-backfill-");
  await withIndex();
});
afterEach(async () => {
  pauseBetweenSourceFilesForTests(undefined);
  seams.crashAt = undefined;
  delete sourceTest.before;
  delete sourceTest.clock;
  delete sourceTest.waitClock;
  vi.restoreAllMocks();
  await pageTextIdle(kit.repo);
  handle.close();
  await kit.close();
});

const hits = (text: string, projectId?: string) => search(handle.db, { text, ...(projectId ? { projectId } : {}) }).items;
const project = (encrypted = false) => makeProject(kit, encrypted ? PSEUDO_GOV : PLAIN_GOV, encrypted);

async function thread(capturedAt = first, rows: unknown = ROWS, fresh = false): Promise<SourceInputFile> {
  return {
    path: await scratchFile(kit, "comments.json", JSON.stringify(rows)),
    role: "original", handling: "copy", kind: "platform-comments", metadata: { capturedAt },
    ...(fresh ? { [freshComments]: true as const } : {}),
  };
}

/** An Instagram reel as the video downloader saved it before comments were searchable: its comments entry has no mark. */
async function reel(p: Project, files?: SourceInputFile[], tool = "yt-dlp", captureMethod: "downloader" | "manual_upload" = "downloader") {
  const sf = await kit.repo.createSource(p.id, {
    projectIds: [p.id], type: "video", title: title("Reeltitleqz"),
    creators: [], identifiers: { platform: "instagram" }, caseAttributes: {}, availability: { status: "available" },
    collectionIds: [], tagIds: [], participantIds: [],
  }, files ?? [await thread()], { provenance: {
    captureMethod, capturedAt: first, tool: { name: tool, version: "1" }, fileHashes: {},
    legal: { status: "consented", basis: "test" }, identifiable: true,
  } });
  expect(kit.repo.indexErrors).toEqual([]);
  return sf;
}

const entryOf = (sf: SourceFile): Asset => sf.assets.filter((a) => a.kind === "platform-comments").at(-1)!;
const fileOf = (sf: SourceFile) => join(kit.lib.root, entryOf(sf).path);
const recordOf = (p: Project, sf: SourceFile) => join(kit.lib.root, sf.source.folder, p.encryption.enabled ? "source.json.enc" : "source.json");
const press = (p: Project, sf: SourceFile, stop?: AbortSignal) => makeCommentsSearchable(kit.repo, handle, p.id, sf.source.id, stop);
const stored = (p: Project, sf: SourceFile) => kit.repo.getSource(p.id, sf.source.id);
const marked = async (p: Project, sf: SourceFile) => entryOf(await stored(p, sf)).commentsSearchable === true;
const entries = async (p: Project) => (await auditEvents(kit, p)).filter((e) => e.details?.op === OP);
const changeLog = async (p: Project) => {
  const dir = join(kit.lib.root, p.folder, "changes");
  return Promise.all((await walk(dir)).sort().map((f) => readFile(join(dir, f), "utf8")));
};

/** What must hold whenever a call wrote nothing: the record as it was, no audit entry, no word in the search. */
async function untouched(p: Project, sf: SourceFile, audit = 0) {
  expect(await stored(p, sf)).toEqual(sf);
  expect(await entries(p)).toHaveLength(audit);
  expect(hits("Oldword", p.id)).toEqual([]);
}

/**
 * Runs `between` after the call's verified read and before its change: the record read that precedes the change (the
 * second read of the record in a call) answers with the record as it was, and `between` happens before it returns.
 * The third read (`nth` 3) is the one inside the change.
 */
function afterTheRead(p: Project, sf: SourceFile, between: () => Promise<unknown>, nth = 2) {
  const record = recordOf(p, sf);
  const read = io.readMaybe;
  let seen = 0;
  vi.spyOn(io, "readMaybe").mockImplementation(async (path, signal) => {
    if (path !== record || ++seen !== nth) return read(path, signal);
    const old = await read(path, signal);
    await between();
    return old;
  });
  return () => seen;
}

it.each([false, true])("1: one call makes the comment words of an earlier reel searchable, never names or ids; the file stays byte for byte (encrypted %s)", async (encrypted) => {
  const p = await project(encrypted);
  const sf = await reel(p);
  const id = sf.source.id;
  expect(entryOf(sf).commentsSearchable).toBeUndefined();
  expect(hits("Oldword")).toEqual([]);
  const bytes = await readFile(fileOf(sf));
  const listing = await walk(join(kit.lib.root, sf.source.folder));
  kit.clock.now = new Date(kit.clock.now.getTime() + 90_000);

  expect(await press(p, sf)).toBe("searchable");

  expect(hits("Oldword Replyword")).toMatchObject([{ id, matchedIn: "comment" }]);
  for (const word of [...NEVER, "commentsSearchable"]) expect(hits(word), word).toEqual([]);
  expect(await marked(p, sf)).toBe(true);
  expect((await readFile(fileOf(sf))).equals(bytes)).toBe(true);
  expect(await walk(join(kit.lib.root, sf.source.folder))).toEqual(listing);
  expect(kit.repo.indexErrors).toEqual([]);
  // Only the mark and the record's last change differ.
  const after = await stored(p, sf);
  expect(after.source.modifiedAt).not.toBe(sf.source.modifiedAt);
  expect(new Date(after.source.modifiedAt).getTime()).toBe(kit.clock.now.getTime());
  expect(after.source.modifiedBy).toBe("tester");
  expect({ ...after, source: { ...after.source, modifiedAt: sf.source.modifiedAt, modifiedBy: sf.source.modifiedBy },
    assets: after.assets.map(({ commentsSearchable: _m, ...a }) => a) }).toEqual(sf);

  // A second call changes nothing and writes no second audit entry.
  const log = await changeLog(p);
  const record = await readFile(recordOf(p, sf));
  // The index's reading of a marked record vouches for nothing: the stamp it holds for the project stays as it is.
  const stamps = JSON.stringify({ ...JSON.parse(getMeta(handle.db, "projectStamps")!), [p.id]: "kept as it was" });
  setMeta(handle.db, "projectStamps", stamps);
  expect(await press(p, sf)).toBe("searchable");
  expect(getMeta(handle.db, "projectStamps")).toBe(stamps);
  expect(await entries(p)).toHaveLength(1);
  expect(await changeLog(p)).toEqual(log);
  expect((await readFile(recordOf(p, sf))).equals(record)).toBe(true);
  expect(hits("Oldword")).toHaveLength(1);

  for (const suffix of ["", "-wal", "-shm"]) {
    const index = await readFile(join(kit.lib.root, INDEX_FILE + suffix));
    for (const word of [...NEVER, ...(encrypted ? ["Oldword", "Replyword"] : [])]) expect(index.includes(word), word + suffix).toBe(false);
  }
  if (encrypted) {
    for (const rel of await walk(kit.lib.root)) {
      const on = await readFile(join(kit.lib.root, rel)).catch(() => undefined);
      if (on) expect(on.includes("Oldword"), rel).toBe(false);
    }
  }
  expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
});

it.each([false, true])("2: the mark outlives a title edit, a rebuild, a lock and unlock, a restart and a later backup; an earlier backup has none (encrypted %s)", async (encrypted) => {
  const p = await project(encrypted);
  const sf = await reel(p);
  const id = sf.source.id;
  const earlier = encrypted ? undefined : await backupProject(kit.repo, p.id);
  expect(await press(p, sf)).toBe("searchable");
  const found = () => expect(hits("Oldword", p.id)).toMatchObject([{ id, matchedIn: "comment" }]);

  await kit.repo.updateSource(p.id, id, { title: title("Retitledqz") });
  expect(await marked(p, sf)).toBe(true);
  found();
  expect((await rebuildIndex(handle, kit.ring, kit.lib)).errors).toEqual([]);
  found();
  if (encrypted) {
    await kit.repo.lockProject(p.id);
    expect(hits("Oldword")).toEqual([]);
    expect(commentsIndexed(handle.db, id)).toBe(false);
    await kit.repo.unlockProject(p.id, PASS);
    found();
  }
  expect(commentsIndexed(handle.db, id)).toBe(true);
  handle.close();
  await withIndex();
  if (encrypted) {
    expect(hits("Oldword")).toEqual([]);
    await kit.repo.unlockProject(p.id, PASS);
  }
  expect(await marked(p, sf)).toBe(true);
  found();
  expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);

  if (!earlier) return;
  const later = await backupProject(kit.repo, p.id);
  const kept = await restoreBackup(kit.repo, later.path);
  const [keptId] = kit.repo.listSourceIds(kept.projectId);
  expect(entryOf(await kit.repo.getSource(kept.projectId, keptId!)).commentsSearchable).toBe(true);
  expect(hits("Oldword", kept.projectId)).toHaveLength(1);
  const before = await restoreBackup(kit.repo, earlier.path);
  const [beforeId] = kit.repo.listSourceIds(before.projectId);
  expect(entryOf(await kit.repo.getSource(before.projectId, beforeId!)).commentsSearchable).toBeUndefined();
  expect(hits("Oldword", before.projectId)).toEqual([]);
  expect((await rebuildIndex(handle, kit.ring, kit.lib)).errors).toEqual([]);
  expect(hits("Oldword", before.projectId)).toEqual([]);
  expect(hits("Oldword", kept.projectId)).toHaveLength(1);
});

it("3: what is no earlier video with saved comments is \"gone\": nothing written, no audit entry", async () => {
  const p = await project();
  const other = await project();
  const events = async () => (await auditEvents(kit, p)).length;

  // A picture post: its tool records the same capture method as the video downloader.
  const picture = await kit.repo.createSource(p.id, {
    projectIds: [p.id], type: "social-post", title: title("Photo"), creators: [],
    identifiers: { platform: "instagram", platformPostId: "C0FAKEPOST1", url: "https://www.instagram.com/p/C0FAKEPOST1/" },
    caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
  }, [{ path: await scratchFile(kit, "picture.png", tinyPng()), role: "original", handling: "copy" }, await thread()], {
    provenance: { captureMethod: "downloader", capturedAt: first, tool: { name: "gallery-dl", version: "1" },
      fileHashes: {}, legal: { status: "consented", basis: "test" }, identifiable: true },
  });
  expect(picture.source.provenance.captureMethod).toBe("downloader");
  expect(entryOf(picture)).toMatchObject({ kind: "platform-comments" });

  // The video downloader's name on a record that was not captured by a downloader.
  const uploaded = await reel(p, undefined, "yt-dlp", "manual_upload");
  const destroyed = await reel(p);
  await destroyRaw(kit.repo, p.id, [entryOf(destroyed).id], "tester");
  const linked = await reel(p, [{ ...(await thread()), handling: "link" }]);
  expect(entryOf(linked).linked).toBeDefined();
  const bare = await reel(p, [{ path: await scratchFile(kit, "picture.png", tinyPng()), role: "original", handling: "copy" }]);
  // A video that this project holds, but not as its first project: the index never takes its words.
  const elsewhere = await reel(p);
  const record = recordOf(p, elsewhere);
  await writeFile(record, JSON.stringify({ ...elsewhere, source: { ...elsewhere.source, projectIds: [other.id, p.id] } }, null, 2));

  for (const sf of [picture, uploaded, destroyed, linked, bare, elsewhere]) {
    const before = await stored(p, sf);
    const bytes = await readFile(recordOf(p, sf));
    const count = await events();
    expect(await press(p, sf), sf.source.id).toBe("gone");
    expect(await stored(p, sf)).toEqual(before);
    expect((await readFile(recordOf(p, sf))).equals(bytes)).toBe(true);
    expect(await events()).toBe(count);
  }
  expect(await entries(p)).toEqual([]);
  expect(hits("Oldword")).toEqual([]);
  // The comments of the picture post can still be read on its page.
  expect(await readSavedComments(kit.repo, p.id, picture.source.id)).toHaveProperty("comments.0.text", "Oldword");
  expect(await press(p, { ...bare, source: { ...bare.source, id: "01JNOSUCHSOURCE0000000000X" } })).toBe("gone");
});

it.each([false, true])("4: a damaged, shortened, missing, linked or doubly named file writes nothing; once it is put right the next call works (encrypted %s)", async (encrypted) => {
  const p = await project(encrypted);
  const sf = await reel(p);
  const path = fileOf(sf);
  const good = await readFile(path);
  const aside = join(kit.tmp, "aside");
  const wrong = async () => {
    expect(await press(p, sf)).toBe("not-searchable");
    await untouched(p, sf);
  };

  const flipped = Buffer.from(good);
  flipped[flipped.length - 20]! ^= 1;
  await writeFile(path, flipped);
  await wrong();
  await writeFile(path, good.subarray(0, good.length - 3));
  await wrong();
  await writeFile(path, good);
  await rename(path, aside);
  await wrong();
  await symlink(aside, path);
  await wrong();
  await rm(path);
  await rename(aside, path);
  await link(path, aside);
  await wrong();
  await rm(aside);

  expect(await press(p, sf)).toBe("searchable");
  expect(hits("Oldword", p.id)).toHaveLength(1);
  expect(await entries(p)).toHaveLength(1);
});

it("4: a file that is no list, one over the size limit, two of one capture time, and a read that stays silent write nothing", async () => {
  const p = await project();
  const noList = await reel(p, [await thread(first, { text: "Oldword" })]);
  const huge = await reel(p, [await thread(first, [{ text: "Oldword " + "x".repeat(8 * 1024 * 1024) }])]);
  const tied = await reel(p, [await thread(first), await thread(first)]);
  for (const sf of [noList, huge, tied]) {
    expect(await press(p, sf)).toBe("not-searchable");
    await untouched(p, sf);
  }

  const sf = await reel(p);
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const clock: SourceClock = {
    setTimeout: (fn, ms) => (ms === COMMENTS_READ_MS ? timers.push({ fn, ms }) : setTimeout(fn, ms)),
    clearTimeout: (h) => { if (typeof h !== "number") clearTimeout(h as NodeJS.Timeout); },
  };
  sourceTest.clock = clock;
  let begun!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => { begun = resolve; });
  const silent = new Promise<void>((resolve) => { release = resolve; });
  sourceTest.before = async (step, file) => {
    if (step === "open" && file === fileOf(sf)) { begun(); await silent; }
  };
  const job = press(p, sf);
  await started;
  try {
    expect(timers).toHaveLength(1);
    timers[0]!.fn();
    expect(await job).toBe("not-searchable");
  } finally { release(); }
  await untouched(p, sf);
  delete sourceTest.before;
  delete sourceTest.clock;
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(await press(p, sf)).toBe("searchable");
});

it.each(["same bytes", "other bytes"] as const)("5: the file is replaced between the read and the change (%s): nothing written", async (how) => {
  const p = await project();
  const sf = await reel(p);
  const path = fileOf(sf);
  const copy = join(kit.tmp, "copy.json");
  if (how === "same bytes") await copyFile(path, copy);
  else await writeFile(copy, JSON.stringify([{ text: "Swappedword" }]));
  const reads = afterTheRead(p, sf, () => rename(copy, path));
  expect(await press(p, sf)).toBe("not-searchable");
  expect(reads()).toBeGreaterThanOrEqual(2);
  vi.restoreAllMocks();
  await untouched(p, sf);
  expect(hits("Swappedword")).toEqual([]);
  // The same bytes under a new name are the file the record means: the next call reads them anew.
  expect(await press(p, sf)).toBe(how === "same bytes" ? "searchable" : "not-searchable");
});

it("5: the file is written again in place between the read and the change (same bytes, same inode): nothing written", async () => {
  const p = await project();
  const sf = await reel(p);
  const path = fileOf(sf);
  const bytes = await readFile(path);
  const reads = afterTheRead(p, sf, async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
    await writeFile(path, bytes);
  });
  expect(await press(p, sf)).toBe("not-searchable");
  expect(reads()).toBeGreaterThanOrEqual(2);
  vi.restoreAllMocks();
  await untouched(p, sf);
  expect(await press(p, sf)).toBe("searchable");
});

it.each([
  ["the entry has another id (same checksum, same path)", "gone"],
  ["the record asks the project's rules another store", "not-searchable"],
] as const)("5: inside the change %s: \"%s\", nothing written", async (what, answer) => {
  const p = await project();
  const sf = await reel(p);
  const old = entryOf(sf);
  const record = recordOf(p, sf);
  const on = await readFile(record);
  // The change's own read of the record answers with another record; the reads before it saw the one on disk.
  const other = JSON.parse(on.toString("utf8")) as SourceFile;
  if (answer === "gone") {
    const id = old.id.slice(0, -1) + (old.id.endsWith("a") ? "b" : "a");
    other.assets = other.assets.map((a) => (a.id === old.id ? { ...a, id } : a));
    const { [old.id]: hash, ...rest } = other.source.provenance.fileHashes;
    other.source.provenance.fileHashes = { ...rest, [id]: hash! };
  } else other.source.provenance.identifiable = false;
  const read = io.readMaybe;
  let seen = 0;
  vi.spyOn(io, "readMaybe").mockImplementation(async (path, signal) => {
    if (path !== record || ++seen !== 3) return read(path, signal);
    await read(path, signal);
    return Buffer.from(JSON.stringify(other));
  });
  const log = await changeLog(p);
  const indexed = vi.spyOn(sink, "indexSource");
  expect(await press(p, sf)).toBe(answer);
  expect(seen).toBe(3);
  expect(indexed).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  expect((await readFile(record)).equals(on)).toBe(true);
  await untouched(p, sf);
  expect(await changeLog(p)).toEqual(log);
  expect(await press(p, sf)).toBe("searchable");
});

it("5: the file is replaced while the record is being written: the mark is rolled back with it", async () => {
  const p = await project();
  const sf = await reel(p);
  const path = fileOf(sf);
  const copy = join(kit.tmp, "copy.json");
  await copyFile(path, copy);
  let swapped = 0;
  pauseBetweenSourceFilesForTests(async () => {
    swapped++;
    await rename(copy, path);
  });
  expect(await press(p, sf)).toBe("not-searchable");
  pauseBetweenSourceFilesForTests(undefined);
  expect(swapped).toBe(1);
  await untouched(p, sf);
  expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
  expect(await press(p, sf)).toBe("searchable");
});

it.each(["newer", "deleted", "destroyed"] as const)("6: between the read and the change the comments are %s: \"gone\"", async (what) => {
  const p = await project();
  const sf = await reel(p);
  const old = entryOf(sf);
  const reads = afterTheRead(p, sf, async () => {
    if (what === "newer") {
      await kit.repo.addOriginalAsset(p.id, sf.source.id, {
        fromPath: await scratchFile(kit, "later.json", JSON.stringify([{ text: "Laterword" }])),
        kind: "platform-comments", ext: "json", label: "comments later", metadata: { capturedAt: second },
      });
    } else if (what === "deleted") await kit.repo.deleteSource(p.id, sf.source.id);
    else await destroyRaw(kit.repo, p.id, [old.id], "tester");
  });
  expect(await press(p, sf)).toBe("gone");
  expect(reads()).toBeGreaterThanOrEqual(2);
  vi.restoreAllMocks();
  expect(await entries(p)).toEqual([]);
  expect(hits("Oldword")).toEqual([]);
  expect(hits("Laterword")).toEqual([]);
  if (what === "deleted") return;
  const now = await stored(p, sf);
  expect(now.assets.every((a) => a.commentsSearchable === undefined)).toBe(true);
  if (what === "newer") {
    // An original added after the capture has no recorded hash: the reader refuses it, so no call marks it, and the
    // older file is never marked in its place.
    expect(await press(p, sf)).toBe("gone");
    expect((await stored(p, sf)).assets.every((a) => a.commentsSearchable === undefined)).toBe(true);
    expect(await entries(p)).toEqual([]);
    expect(hits("Laterword")).toEqual([]);
    expect(hits("Oldword")).toEqual([]);
  }
});

it("7: a title edited between the read and the change is kept, and the mark is set", async () => {
  const p = await project();
  const sf = await reel(p);
  afterTheRead(p, sf, () => kit.repo.updateSource(p.id, sf.source.id, { title: title("Editedtitleqz"), publisher: "Editedpublisher" }));
  expect(await press(p, sf)).toBe("searchable");
  vi.restoreAllMocks();
  const now = await stored(p, sf);
  expect(now.source.title).toEqual(title("Editedtitleqz"));
  expect(now.source.publisher).toBe("Editedpublisher");
  expect(entryOf(now).commentsSearchable).toBe(true);
  expect(await entries(p)).toHaveLength(1);
  expect(hits("Oldword")).toHaveLength(1);
  expect(hits("Editedtitleqz")).toHaveLength(1);
});

it.each(["missing", "damaged", "unreadable for a moment"] as const)("8: while the video's highlights file is %s nothing is written, the record keeps them and their file stays", async (state) => {
  const p = await project();
  const sf = await reel(p, [
    { path: await scratchFile(kit, "paper.pdf", "%PDF-1.7\nhello\n%%EOF\n"), role: "original", handling: "copy" },
    await thread(),
  ]);
  const id = sf.source.id;
  await kit.repo.createAnnotation(p.id, id, {
    kind: "highlight", assetId: sf.assets[0]!.id, anchors: [{ page: 1, rects: [{ x: 72, y: 600, w: 200, h: 12 }] }], quote: "Highlightqz", colorName: "yellow",
  });
  const dir = join(kit.lib.root, sf.source.folder);
  const file = join(dir, "annotations.json");
  const good = await readFile(file);
  const record = recordOf(p, sf);
  const counted = async () => {
    const { annotationCount, annotationsSha256 } = JSON.parse(await readFile(record, "utf8")) as SourceFile;
    return { annotationCount, annotationsSha256 };
  };
  const before = await counted();
  expect(before.annotationCount).toBe(1);
  const whole = await walk(dir);
  const away = join(kit.tmp, "annotations-away.json");
  if (state === "missing") await rename(file, away);
  if (state === "damaged") await writeFile(file, "{ not json");
  if (state === "unreadable for a moment") {
    const read = io.readMaybe;
    vi.spyOn(io, "readMaybe").mockImplementation(async (path, signal) => {
      if (path === file) throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
      return read(path, signal);
    });
  }
  const listing = await walk(dir);
  const bytes = await readFile(record);

  expect(await press(p, sf)).toBe("not-searchable");

  expect(await walk(dir)).toEqual(listing);
  expect((await readFile(record)).equals(bytes)).toBe(true);
  expect(await counted()).toEqual(before);
  if (state === "damaged") expect(await readFile(file, "utf8")).toBe("{ not json");
  if (state === "unreadable for a moment") expect((await readFile(file)).equals(good)).toBe(true);
  expect(await entries(p)).toEqual([]);
  expect(hits("Oldword")).toEqual([]);

  // The file is there again: the call works, and the highlights are as they were.
  vi.restoreAllMocks();
  if (state === "missing") await rename(away, file);
  if (state === "damaged") await writeFile(file, good);
  expect(await press(p, sf)).toBe("searchable");
  expect((await readFile(file)).equals(good)).toBe(true);
  expect(await counted()).toEqual(before);
  expect((await kit.repo.getSource(p.id, id)).annotations.map((a) => a.quote)).toEqual(["Highlightqz"]);
  expect(await walk(dir)).toEqual(whole);
  expect(hits("Oldword")).toHaveLength(1);
});

it.each([false, true])("9: the index does not take the words: \"not-searchable\" with the mark set; the next call writes nothing, asks the index again and answers \"searchable\" (encrypted %s)", async (encrypted) => {
  const p = await project(encrypted);
  const sf = await reel(p);
  const real = load.readIndexTexts;
  const failing = vi.spyOn(load, "readIndexTexts").mockImplementationOnce((root, record, k, _location, replacement) => real(root, record, k, undefined, replacement));
  expect(await press(p, sf)).toBe("not-searchable");
  expect(failing).toHaveBeenCalledOnce();
  expect(await marked(p, sf)).toBe(true);
  expect(await entries(p)).toHaveLength(1);
  expect(hits("Oldword")).toEqual([]);
  expect(commentsIndexed(handle.db, sf.source.id)).toBe(false);

  const log = await changeLog(p);
  const record = await readFile(recordOf(p, sf));
  expect(await press(p, sf)).toBe("searchable");
  expect(await entries(p)).toHaveLength(1);
  expect(await changeLog(p)).toEqual(log);
  expect((await readFile(recordOf(p, sf))).equals(record)).toBe(true);
  expect(hits("Oldword")).toMatchObject([{ id: sf.source.id, matchedIn: "comment" }]);
  expect(kit.repo.indexErrors).toEqual([]);
});

it("9: a comments file whose rows hold no text is \"searchable\" at once", async () => {
  const p = await project();
  const sf = await reel(p, [await thread(first, [{ id: "Neverkey", author: "Nevername" }, { text: 34 }])]);
  expect(await press(p, sf)).toBe("searchable");
  expect(await marked(p, sf)).toBe(true);
  expect(await entries(p)).toHaveLength(1);
  expect(commentsIndexed(handle.db, sf.source.id)).toBe(false);
  expect(await press(p, sf)).toBe("searchable");
  expect(await entries(p)).toHaveLength(1);
});

async function nothingReadable(p: Project) {
  expect(handle.db.prepare("SELECT count(*) AS n FROM temp.t_comment_text").get()).toEqual({ n: 0 });
  expect(handle.db.prepare("SELECT count(*) AS n FROM temp.t_comment_chunks").get()).toEqual({ n: 0 });
  expect(handle.db.prepare("SELECT count(*) AS n FROM main.comment_text").get()).toEqual({ n: 0 });
  expect(hits("Oldword")).toEqual([]);
  for (const rel of await walk(kit.lib.root)) {
    const on = await readFile(join(kit.lib.root, rel)).catch(() => undefined);
    if (on) for (const word of ["Oldword", "Replyword", "Nevername"]) expect(on.includes(word), rel).toBe(false);
  }
  expect(kit.repo.isUnlocked(p.id)).toBe(false);
}

it("10: a lock during the read ends the call as locked; nothing is written and no comment word is left in memory", async () => {
  const p = await project(true);
  const sf = await reel(p);
  let begun!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => { begun = resolve; });
  const held = new Promise<void>((resolve) => { release = resolve; });
  sourceTest.before = async (_, file) => { if (file === fileOf(sf)) { begun(); await held; } };
  const job = press(p, sf).catch((e: unknown) => e);
  await started;
  try {
    await kit.repo.lockProject(p.id);
    expect(await job).toBeInstanceOf(ProjectLockedError);
    await nothingReadable(p);
    await expect(press(p, sf)).rejects.toBeInstanceOf(ProjectLockedError);
  } finally { release(); }
  delete sourceTest.before;
  await kit.repo.unlockProject(p.id, PASS);
  await untouched(p, sf);
  expect(await press(p, sf)).toBe("searchable");
});

it("10: a lock during the write ends the call as locked; the change is undone and no comment word is left in memory", async () => {
  const p = await project(true);
  const sf = await reel(p);
  let lock: Promise<void> | undefined;
  pauseBetweenSourceFilesForTests(async () => { lock ??= kit.repo.lockProject(p.id); });
  await expect(press(p, sf)).rejects.toBeInstanceOf(ProjectLockedError);
  pauseBetweenSourceFilesForTests(undefined);
  expect(lock).toBeDefined();
  await lock;
  await nothingReadable(p);
  await kit.repo.unlockProject(p.id, PASS);
  await untouched(p, sf);
  expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
  expect(await press(p, sf)).toBe("searchable");
  expect(await entries(p)).toHaveLength(1);
});

it.each(["unmarked", "marked"] as const)("10: a lock while the index reads the comments of a video that is %s ends the call as locked, not as a video the search cannot take", async (state) => {
  const p = await project(true);
  const sf = await reel(p);
  if (state === "marked") expect(await press(p, sf)).toBe("searchable");
  const real = load.readIndexTexts;
  let lock: Promise<void> | undefined;
  vi.spyOn(load, "readIndexTexts").mockImplementationOnce(async (...args) => {
    lock = kit.repo.lockProject(p.id);
    return real(...args);
  });
  const job = press(p, sf).catch((e: unknown) => e);
  expect(await job).toBeInstanceOf(ProjectLockedError);
  expect(lock).toBeDefined();
  await lock;
  vi.restoreAllMocks();
  await nothingReadable(p);
  await kit.repo.unlockProject(p.id, PASS);
  // The change had committed before the lock: the mark is set, once, and the words are found again.
  expect(await marked(p, sf)).toBe(true);
  expect(await press(p, sf)).toBe("searchable");
  expect(await entries(p)).toHaveLength(1);
  expect(hits("Oldword", p.id)).toHaveLength(1);
  expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
});

it("10: the caller's own stop ends the call before anything is written", async () => {
  const p = await project();
  const sf = await reel(p);
  const stop = new AbortController();
  const reason = new Error("stopped by the caller");
  sourceTest.before = async (_, file) => { if (file === fileOf(sf)) stop.abort(reason); };
  await expect(press(p, sf, stop.signal)).rejects.toBe(reason);
  delete sourceTest.before;
  await untouched(p, sf);
});

for (const encrypted of [false, true]) {
  for (const [point, committed] of [["before-changes", false], ["before-audit", false], ["before-marker-delete", true]] as const) {
    it(`11: a crash at ${point} leaves ${committed ? "all" : "nothing"} of the change (encrypted ${encrypted})`, async () => {
      const p = await project(encrypted);
      const sf = await reel(p);
      seams.crashAt = point;
      await expect(press(p, sf)).rejects.toBeInstanceOf(SimulatedCrash);
      seams.crashAt = undefined;
      handle.close();
      await withIndex();
      if (!kit.repo.isUnlocked(p.id)) await kit.repo.unlockProject(p.id, PASS);
      expect(await marked(p, sf)).toBe(committed);
      expect(await entries(p)).toHaveLength(committed ? 1 : 0);
      if (!committed) expect(await stored(p, sf)).toEqual(sf);
      expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
      expect(await press(p, sf)).toBe("searchable");
      expect(await entries(p)).toHaveLength(1);
      expect(hits("Oldword", p.id)).toHaveLength(1);
      expect((await kit.repo.verifyAudit(p.id)).ok).toBe(true);
    });
  }
}

it("12: the project's rules refuse the store: one denied audit entry, no mark, the refusal thrown", async () => {
  const p = await project();
  const sf = await reel(p);
  await writeFile(join(kit.lib.root, p.folder, "governance.yaml"), PLAIN_GOV.replace("atRest: optional", "atRest: required"));
  await expect(press(p, sf)).rejects.toBeInstanceOf(PolicyDeniedError);
  expect(await stored(p, sf)).toEqual(sf);
  expect((await entries(p)).map((e) => [e.action, e.decision?.result, e.entity])).toEqual([["store", "deny", { type: "asset", id: entryOf(sf).id }]]);
  expect(hits("Oldword")).toEqual([]);
});

it("12: a read-only library is refused and nothing is written", async () => {
  const p = await project();
  const sf = await reel(p);
  const ro = await openTestRepo({ ...kit.lib, mode: "read-only", readOnlyReason: "locked-by-other-device" }, kit.ring, { clock: () => kit.clock.now, tz: "UTC", actor: "tester", scryptN: 2 ** 10 });
  await expect(makeCommentsSearchable(ro, handle, p.id, sf.source.id)).rejects.toBeInstanceOf(ReadOnlyLibraryError);
  await untouched(p, sf);
});

it.each(["opened read-only", "that lost its lock"] as const)("12: a library %s refuses a video that is marked already: the index is not written", async (how) => {
  const p = await project();
  const sf = await reel(p);
  expect(await press(p, sf)).toBe("searchable");
  const record = await readFile(recordOf(p, sf));
  let repo = kit.repo;
  if (how === "opened read-only") {
    repo = await openTestRepo({ ...kit.lib, mode: "read-only", readOnlyReason: "locked-by-other-device" }, kit.ring, { clock: () => kit.clock.now, tz: "UTC", actor: "tester", scryptN: 2 ** 10, index: sink });
  } else {
    giveUpLock(kit.lib);
    await expect(kit.repo.updateSource(p.id, sf.source.id, { title: title("Refusedqz") })).rejects.toBeInstanceOf(ReadOnlyLibraryError);
  }
  const indexed = vi.spyOn(sink, "indexSource");
  const steps = vi.spyOn(handle, "withLiveDb");
  await expect(makeCommentsSearchable(repo, handle, p.id, sf.source.id)).rejects.toBeInstanceOf(ReadOnlyLibraryError);
  expect(indexed).not.toHaveBeenCalled();
  expect(steps).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  expect((await readFile(recordOf(p, sf))).equals(record)).toBe(true);
  expect(await entries(p)).toHaveLength(1);
});

it.each([false, true])("13: the audit entry names the operation and the file's entry, and holds no title, name or comment word (encrypted %s)", async (encrypted) => {
  const p = await project(encrypted);
  const sf = await reel(p);
  expect(await press(p, sf)).toBe("searchable");
  const [entry] = await entries(p);
  expect(entry).toMatchObject({
    action: "store", actor: "tester", entity: { type: "asset", id: entryOf(sf).id }, details: { op: OP, changes: 1 },
  });
  expect(["allow", "allow_with_conditions"]).toContain(entry!.decision?.result);
  const text = JSON.stringify(entry);
  for (const word of ["Reeltitleqz", "Oldword", "Replyword", ...NEVER, "comments.json", sf.source.folder]) expect(text.includes(word), word).toBe(false);
});

/** Every file of the project's folder with its size, its times and its inode. */
async function stamps(p: Project) {
  const out: Record<string, string> = {};
  for (const rel of (await walk(kit.lib.root)).sort()) {
    if (!rel.startsWith(p.folder + "/")) continue;
    const s = await stat(join(kit.lib.root, rel), { bigint: true });
    out[rel] = `${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.ino}`;
  }
  return out;
}
const list = (p: Project, indexSettled = true, stop?: AbortSignal) => earlierComments(kit.repo, handle, p.id, indexSettled, stop);
const dropWords = (id: string) => handle.withLiveDb((db) => removeSource(db, id));

it("13: the list tells the earlier videos a press can help from those it cannot, in the order of their folders, and names nothing else", async () => {
  const p = await project();
  const named = async (name: string, files?: SourceInputFile[], tool?: string) => {
    const sf = await kit.repo.createSource(p.id, {
      projectIds: [p.id], type: "video", title: title(name), creators: [], identifiers: { platform: "instagram" },
      caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
    }, files ?? [await thread()], { provenance: {
      captureMethod: "downloader", capturedAt: first, tool: { name: tool ?? "yt-dlp", version: "1" }, fileHashes: {},
      legal: { status: "consented", basis: "test" }, identifiable: true,
    } });
    return sf;
  };
  // Made out of folder order on purpose.
  const late = await named("Zz earlier");
  const early = await named("Aa earlier");
  const fresh = await named("Bb fresh", [await thread(first, ROWS, true)]);
  expect(entryOf(fresh).commentsSearchable).toBe(true);
  expect(commentsIndexed(handle.db, fresh.source.id)).toBe(true);
  const empty = await named("Cc empty", [await thread(first, [])]);
  expect(entryOf(empty).bytes).toBe(2);
  const picture = await named("Dd picture", [{ path: await scratchFile(kit, "picture.png", tinyPng()), role: "original", handling: "copy" }, await thread()], "gallery-dl");
  const destroyed = await named("Ee destroyed");
  await destroyRaw(kit.repo, p.id, [entryOf(destroyed).id], "tester");
  const huge = await named("Ff huge", [await thread(first, [{ text: "Oldword " + "x".repeat(8 * 1024 * 1024) }])]);
  const hugeFresh = await named("Fg huge fresh", [await thread(first, [{ text: "Oldword " + "x".repeat(8 * 1024 * 1024) }], true)]);
  const tied = await named("Gg tied", [await thread(first), await thread(first)]);
  const tiedPicture = await named("Gh tied picture", [await thread(first), await thread(first)], "gallery-dl");
  const lost = await named("Hh lost", [await thread(first, ROWS, true)]);
  await dropWords(lost.source.id);
  expect(commentsIndexed(handle.db, lost.source.id)).toBe(false);
  const wordless = await named("Ii wordless", [await thread(first, [{ id: "Neverkey", author: "Nevername" }, { text: 34 }], true)]);
  expect(entryOf(wordless).commentsSearchable).toBe(true);
  expect(commentsIndexed(handle.db, wordless.source.id)).toBe(false);
  const uploaded = await reel(p, undefined, "yt-dlp", "manual_upload");
  const all = [late, early, fresh, empty, picture, destroyed, huge, hugeFresh, tied, tiedPicture, lost, wordless, uploaded];
  expect(all.map((sf) => sf.source.folder)).not.toEqual(all.map((sf) => sf.source.folder).sort());

  // Only a marked file whose words the index lacks is opened.
  const opened: string[] = [];
  sourceTest.before = async (step, file) => { if (step === "open") opened.push(file); };
  expect(await list(p)).toEqual({
    pending: [early.source.id, lost.source.id, late.source.id],
    beyondHelp: [huge.source.id, hugeFresh.source.id, tied.source.id],
  });
  expect(opened.sort()).toEqual([fileOf(lost), fileOf(wordless)].sort());

  // While the index is not settled its missing words say nothing.
  opened.length = 0;
  expect(await list(p, false)).toEqual({
    pending: [early.source.id, late.source.id],
    beyondHelp: [huge.source.id, hugeFresh.source.id, tied.source.id],
  });
  expect(opened).toEqual([]);
  delete sourceTest.before;

  // A press on each pending video, and the list has none left; the ones beyond help stay.
  for (const sf of [early, lost, late]) expect(await press(p, sf)).toBe("searchable");
  expect(await list(p)).toEqual({ pending: [], beyondHelp: [huge.source.id, hugeFresh.source.id, tied.source.id] });
  expect(await list(await project())).toEqual({ pending: [], beyondHelp: [] });
});

it("13: a damaged or missing file of an earlier video stays in the list, and a video another project holds first is not in it", async () => {
  const p = await project();
  const other = await project();
  const damaged = await reel(p);
  await writeFile(fileOf(damaged), "not the saved bytes");
  const missing = await reel(p);
  await rm(fileOf(missing));
  const elsewhere = await reel(p);
  await writeFile(recordOf(p, elsewhere), JSON.stringify({ ...elsewhere, source: { ...elsewhere.source, projectIds: [other.id, p.id] } }, null, 2));
  const broken = await reel(p);
  await writeFile(recordOf(p, broken), "{");
  const want = [damaged, missing].sort((a, b) => a.source.folder.localeCompare(b.source.folder)).map((sf) => sf.source.id);
  expect(await list(p)).toEqual({ pending: want, beyondHelp: [] });
});

it.each([false, true])("14: listing writes nothing: no audit entry, no stamp of any file moves, and a read-only library lists too (encrypted %s)", async (encrypted) => {
  const p = await project(encrypted);
  const earlier = await reel(p);
  const lost = await reel(p, [await thread(first, ROWS, true)]);
  await dropWords(lost.source.id);
  await reel(p, [await thread(first), await thread(first)]);
  const before = await stamps(p);
  const audit = (await auditEvents(kit, p)).length;
  const want = [earlier, lost].sort((a, b) => a.source.folder.localeCompare(b.source.folder)).map((sf) => sf.source.id);

  const got = await list(p);
  expect(got.pending).toEqual(want);
  expect(got.beyondHelp).toHaveLength(1);
  expect(await stamps(p)).toEqual(before);
  expect((await auditEvents(kit, p)).length).toBe(audit);
  expect(hits("Oldword", p.id)).toEqual([]);
  expect(kit.repo.indexErrors).toEqual([]);

  giveUpLock(kit.lib);
  expect((await list(p)).pending).toEqual(want);
  expect(await stamps(p)).toEqual(before);
});

it("15: a lock during the walk ends the list as locked; no partial list is returned", async () => {
  const p = await project(true);
  const a = await reel(p);
  await reel(p);
  const read = kit.repo.getSourceRecordWithAssets.bind(kit.repo);
  let reads = 0;
  vi.spyOn(kit.repo, "getSourceRecordWithAssets").mockImplementation(async (projectId, id) => {
    const sf = await read(projectId, id);
    if (++reads === 1) await kit.repo.lockProject(p.id);
    return sf;
  });
  await expect(list(p)).rejects.toBeInstanceOf(ProjectLockedError);
  expect(reads).toBe(1);
  await expect(list(p)).rejects.toBeInstanceOf(ProjectLockedError);
  vi.restoreAllMocks();
  await kit.repo.unlockProject(p.id, PASS);
  expect((await list(p)).pending).toContain(a.source.id);

  // The caller's own stop ends it too.
  const stop = new AbortController();
  stop.abort(new Error("stopped"));
  await expect(list(p, true, stop.signal)).rejects.toThrow("stopped");
});

/** A page saved by the browser extension before pages were searchable: the saved pages' count lists it. */
async function olderPage(p: Project) {
  return kit.repo.createSource(p.id, {
    projectIds: [p.id], type: "webpage", title: title("Pagetitleqz"), creators: [], identifiers: { url: "https://example.invalid/older" },
    caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
  }, [{ path: await scratchFile(kit, "page.html", "<html><body><p>Pagewordqz</p></body></html>"), role: "original", handling: "copy", kind: "html-snapshot", ext: "html", mime: "text/html" }], {
    provenance: { captureMethod: "browser_capture", capturedAt: first, tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: true },
  });
}
const WITH_PAGES = PLAIN_GOV.replace("downloader]", "downloader, browser_capture]");

it.each([false, true])("16: the two counts asked for together read each record once, and give what each gives alone (encrypted %s)", async (encrypted) => {
  const p = await makeProject(kit, encrypted ? PSEUDO_GOV.replace("downloader]", "downloader, browser_capture]") : WITH_PAGES, encrypted);
  const page = await olderPage(p);
  const earlier = await reel(p);
  await reel(p, [await thread(first, ROWS, true)]);
  const tied = await reel(p, [await thread(first), await thread(first)]);
  const pagesAlone = await pagesWithoutText(kit.repo, p.id);
  const commentsAlone = await list(p);
  expect(pagesAlone).toEqual([page.source.id]);
  expect(commentsAlone).toEqual({ pending: [earlier.source.id], beyondHelp: [tied.source.id] });

  const read = vi.spyOn(kit.repo, "getSourceRecordWithAssets");
  expect(await pagesWithoutText(kit.repo, p.id)).toEqual(pagesAlone);
  expect(await list(p)).toEqual(commentsAlone);
  expect(read).toHaveBeenCalledTimes(8);
  read.mockClear();

  const records = recordReads();
  const [pages, comments] = await Promise.all([
    pagesWithoutText(kit.repo, p.id, undefined, records),
    earlierComments(kit.repo, handle, p.id, true, undefined, records),
  ]);
  expect(pages).toEqual(pagesAlone);
  expect(comments).toEqual(commentsAlone);
  expect(read).toHaveBeenCalledTimes(4);
  expect(read.mock.calls.map((c) => c[1]).sort()).toEqual(kit.repo.listSourceIds(p.id).sort());
  // One that comes when the first has ended reads nothing more.
  expect(await earlierComments(kit.repo, handle, p.id, true, undefined, records)).toEqual(commentsAlone);
  expect(read).toHaveBeenCalledTimes(4);
});

it("16: a lock during the shared walk gives neither count", async () => {
  const p = await makeProject(kit, PSEUDO_GOV.replace("downloader]", "downloader, browser_capture]"), true);
  await olderPage(p);
  await reel(p);
  const read = kit.repo.getSourceRecordWithAssets.bind(kit.repo);
  let reads = 0;
  vi.spyOn(kit.repo, "getSourceRecordWithAssets").mockImplementation(async (projectId, id) => {
    const sf = await read(projectId, id);
    if (++reads === 1) await kit.repo.lockProject(p.id);
    return sf;
  });
  const records = recordReads();
  const both = await Promise.allSettled([
    pagesWithoutText(kit.repo, p.id, undefined, records),
    earlierComments(kit.repo, handle, p.id, true, undefined, records),
  ]);
  for (const one of both) expect(one).toMatchObject({ status: "rejected", reason: expect.any(ProjectLockedError) });
  expect(reads).toBe(1);
});

it("13: the index is asked anew for every marked video whether it is settled: a rebuild that begins during the walk makes its missing words say nothing", async () => {
  const p = await project();
  const lost = [await reel(p, [await thread(first, ROWS, true)]), await reel(p, [await thread(first, ROWS, true)])];
  for (const sf of lost) await dropWords(sf.source.id);
  const order = kit.repo.listSourceIds(p.id);
  const opened: string[] = [];
  let settled = true;
  // The rebuild begins when the first video's file has been opened.
  sourceTest.before = async (step, file) => {
    if (step !== "open") return;
    opened.push(file);
    settled = false;
  };
  expect(await earlierComments(kit.repo, handle, p.id, () => settled)).toEqual({ pending: [order[0]], beyondHelp: [] });
  expect(opened).toEqual([fileOf(lost.find((sf) => sf.source.id === order[0])!)]);

  // It begins while the index answers: "no words" is not taken, and no file is opened.
  opened.length = 0;
  settled = true;
  const ask = handle.withLiveDb.bind(handle);
  vi.spyOn(handle, "withLiveDb").mockImplementation(async (fn) => {
    const answer = await ask(fn);
    settled = false;
    return answer;
  });
  expect(await earlierComments(kit.repo, handle, p.id, () => settled)).toEqual({ pending: [], beyondHelp: [] });
  expect(opened).toEqual([]);
  vi.restoreAllMocks();
  delete sourceTest.before;
  expect((await list(p)).pending).toHaveLength(2);
});

it("13: an index that cannot be asked makes no marked video pending and opens no comments file", async () => {
  const p = await project();
  const earlier = await reel(p);
  const lost = await reel(p, [await thread(first, ROWS, true)]);
  await dropWords(lost.source.id);
  const opened: string[] = [];
  sourceTest.before = async (step, file) => { if (step === "open") opened.push(file); };
  const asked = vi.spyOn(handle, "withLiveDb").mockRejectedValue(new Error("index closed"));
  expect(await list(p)).toEqual({ pending: [earlier.source.id], beyondHelp: [] });
  expect(asked).toHaveBeenCalledTimes(1);
  expect(opened).toEqual([]);
});

it("16: a count takes a record another count read only for a short time: one that comes later reads it anew, as it is then", async () => {
  const p = await makeProject(kit, WITH_PAGES, false);
  const page = await olderPage(p);
  const earlier = await reel(p);
  let now = 1_000;
  sourceTest.waitClock = { now: () => now, setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) };
  const read = vi.spyOn(kit.repo, "getSourceRecordWithAssets");
  const records = recordReads();
  expect(await earlierComments(kit.repo, handle, p.id, true, undefined, records)).toEqual({ pending: [earlier.source.id], beyondHelp: [] });
  expect(read).toHaveBeenCalledTimes(2);
  // Within the time the saved pages' count takes what was read.
  now += RECORD_SHARE_MS;
  expect(await pagesWithoutText(kit.repo, p.id, undefined, records)).toEqual([page.source.id]);
  expect(read).toHaveBeenCalledTimes(2);

  // Something other than the two jobs changes a record; a count that comes after the time sees it.
  await writeFile(recordOf(p, page), "{");
  now += 1;
  expect(await pagesWithoutText(kit.repo, p.id, undefined, records)).toEqual([]);
  expect(await pagesWithoutText(kit.repo, p.id)).toEqual([]);
  expect(read.mock.calls.length).toBeGreaterThan(2);
});
