import { readFile, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { backupProject, restoreBackup } from "../export/backup.js";
import { DEID_GOV, makeKit, makeProject, PASS, PSEUDO_GOV, scratchFile, type Kit } from "../export/test-kit.js";
import { sourceTest } from "../fs/source-stop.js";
import { freshComments } from "../repo/sources.js";
import { destroyRaw } from "../retention.js";
import { createIndexSink, INDEX_FILE, IndexHandle, rebuildIndex, search } from "./index.js";

let kit: Kit;
let handle: IndexHandle;
let sink: ReturnType<typeof createIndexSink>;
beforeEach(async () => {
  kit = await makeKit("ao-comments-index-");
  handle = new IndexHandle(kit.lib.root);
  sink = createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring });
  await kit.reopen({ index: sink });
});
afterEach(async () => {
  delete sourceTest.before;
  handle.close();
  await kit.close();
});

const first = "2026-10-02T00:00:00Z";
const second = "2026-10-02T00:00:00.001Z";
const hits = (text: string) => search(handle.db, { text }).items;

async function post(encrypted = false, originals: [string, boolean][] = [[first, true]]) {
  const p = await makeProject(kit, encrypted ? PSEUDO_GOV : DEID_GOV + "residency:\n  allowed: [device, removable, network]\n", encrypted);
  const files = await Promise.all(originals.map(async ([capturedAt, fresh], i) => ({
    path: await scratchFile(kit, i + ".json", JSON.stringify([
      { text: i ? "Newword" : "Oldword", author: "Nevername", author_id: "Neverid", id: "Neverkey", commentsSearchable: true },
      { text: "Replyword" }, { text: 34, author: "Neverauthor" },
    ])),
    role: "original" as const, handling: "copy" as const, kind: "platform-comments",
    metadata: { capturedAt, commentsSearchable: true }, commentsSearchable: true,
    ...(fresh ? { [freshComments]: true as const } : {}),
  })));
  const sf = await kit.repo.createSource(p.id, {
    projectIds: [p.id], type: "video", title: { variants: [{ lang: "en", kind: "original", value: "Recording" }] },
    creators: [], identifiers: { platform: "youtube" }, caseAttributes: {}, availability: { status: "available" },
    collectionIds: [], tagIds: [], participantIds: [],
  }, files, { provenance: {
    captureMethod: "downloader", capturedAt: first, tool: { name: "yt-dlp", version: "1" }, fileHashes: {},
    legal: { status: "consented", basis: "test" }, identifiable: true,
  } });
  expect(kit.repo.indexErrors).toEqual([]);
  return { p, sf, path: join(kit.lib.root, sf.assets.at(-1)!.path) };
}

it.each([false, true])("searches only freshly authorized text through edits and rebuild (encrypted %s)", async (encrypted) => {
  const { p, sf } = await post(encrypted);
  const legacy = await post(encrypted, [[first, false]]);
  expect(legacy.sf.assets[0]!.commentsSearchable).toBeUndefined();
  const check = () => {
    expect(hits("Oldword Replyword")).toMatchObject([{ id: sf.source.id, matchedIn: "comment" }]);
    for (const word of ["Nevername", "Neverid", "Neverkey", "Neverauthor", "commentsSearchable"]) expect(hits(word)).toEqual([]);
  };
  check();
  await kit.repo.updateSource(legacy.p.id, legacy.sf.source.id, { publisher: "Edited" });
  await kit.repo.updateSource(p.id, sf.source.id, { publisher: "Edited" });
  check();
  expect((await rebuildIndex(handle, kit.ring, kit.lib)).errors).toEqual([]);
  check();
  if (encrypted) {
    await kit.repo.lockProject(p.id);
    await kit.repo.lockProject(legacy.p.id);
    expect(hits("Oldword")).toEqual([]);
    await kit.repo.unlockProject(legacy.p.id, PASS);
    expect(hits("Oldword")).toEqual([]);
    await kit.repo.unlockProject(p.id, PASS);
    check();
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    const bytes = await readFile(join(kit.lib.root, INDEX_FILE + suffix));
    for (const word of ["Nevername", "Neverid", "Neverkey", ...(encrypted ? ["Oldword", "Replyword"] : [])]) {
      expect(bytes.includes(word)).toBe(false);
    }
  }
});

it("reads only the newest, clears on corruption or a link, never falls back", async () => {
  const { sf, path } = await post(false, [[first, true], [second, true]]);
  expect(hits("Newword")).toHaveLength(1);
  expect(hits("Oldword")).toEqual([]);
  const data = await readFile(path, "utf8");
  await writeFile(path, data.replace("Newword", "Badword"));
  await sink.indexSource(sf);
  expect(hits("Newword")).toEqual([]);
  expect(hits("Badword")).toEqual([]);
  expect(hits("Oldword")).toEqual([]);
  await writeFile(path, data);
  await rename(path, path + ".original");
  await symlink(path + ".original", path);
  await sink.indexSource(sf);
  expect(hits("Newword")).toEqual([]);
});

it("a newer unmarked original or a tie disqualifies the entire thread", async () => {
  await post(false, [[first, true], [second, false]]);
  await post(false, [[first, true], [first, true]]);
  expect(hits("Replyword")).toEqual([]);
  const { sf } = await post();
  expect(hits("Replyword")).toMatchObject([{ id: sf.source.id }]);
});

it("clears the destroyed comments even with a supplied extracted text replacement", async () => {
  const { p, sf } = await post();
  expect(hits("Replyword")).toHaveLength(1);
  await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
  expect(hits("Replyword")).toEqual([]);
  expect(kit.repo.indexErrors).toEqual([]);
});

it("discards a changed source record during the read", async () => {
  const { sf, path } = await post();
  expect(hits("Oldword")).toHaveLength(1);
  const record = join(kit.lib.root, sf.source.folder, "source.json");
  sourceTest.before = async (_, file) => {
    if (file === path) await writeFile(record, JSON.stringify({ ...sf, assets: [] }));
  };
  await sink.indexSource(sf);
  expect(hits("Oldword")).toEqual([]);
});

it("restoring a legacy project keeps comments out, even beside a freshly captured project", async () => {
  const legacy = await post(false, [[first, false]]);
  const backup = await backupProject(kit.repo, legacy.p.id);
  const copy = await restoreBackup(kit.repo, backup.path);
  expect(kit.repo.listSourceIds(copy.projectId)).toHaveLength(1);
  expect(hits("Oldword")).toEqual([]);
  const { sf } = await post();
  expect((await rebuildIndex(handle, kit.ring, kit.lib)).errors).toEqual([]);
  expect(hits("Oldword")).toMatchObject([{ id: sf.source.id }]);
});

it("rejects an index update naming another project's folder", async () => {
  const { sf } = await post();
  const other = await makeProject(kit, DEID_GOV);
  expect(hits("Oldword")).toHaveLength(1);
  await sink.indexSource({ ...sf, source: { ...sf.source, projectIds: [other.id] } });
  expect(hits("Oldword")).toEqual([]);
});

it("a lock while reading the file prevents a late index write", async () => {
  const { sf, p, path } = await post(true);
  expect(hits("Oldword")).toHaveLength(1);
  let locked = false;
  sourceTest.before = async (_, file) => {
    if (file === path) {
      await kit.repo.lockProject(p.id);
      locked = true;
    }
  };
  await sink.indexSource(sf);
  expect(locked).toBe(true);
  expect(hits("Oldword")).toEqual([]);
});
