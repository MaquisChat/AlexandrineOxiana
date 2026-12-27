import { readFile, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { readSavedComments } from "../capture/saved-comments.js";
import { backupProject, restoreBackup } from "../export/backup.js";
import { DEID_GOV, makeKit, makeProject, PASS, PSEUDO_GOV, scratchFile, type Kit } from "../export/test-kit.js";
import { sourceTest } from "../fs/source-stop.js";
import { freshComments, type SourceInputFile } from "../repo/sources.js";
import { destroyRaw } from "../retention.js";
import { createIndexSink, INDEX_FILE, IndexHandle, indexUnlockedProject, rebuildIndex, search } from "./index.js";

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

async function post(encrypted = false, originals: [string, boolean][] = [[first, true]], body = "Oldword") {
  const p = await makeProject(kit, encrypted ? PSEUDO_GOV : DEID_GOV + "residency:\n  allowed: [device, removable, network]\n", encrypted);
  const files = await Promise.all(originals.map(async ([capturedAt, fresh], i) => ({
    path: await scratchFile(kit, i + ".json", JSON.stringify([
      { text: i ? "Newword" : body, author: "Nevername", author_id: "Neverid", id: "Neverkey", commentsSearchable: true },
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

it("reads linked replies on encrypted Instagram picture posts and searches only the newest marked thread", async () => {
  const p = await makeProject(kit, PSEUDO_GOV, true);
  // Simulate eligibility here. The gallery-dl path for Instagram picture posts does not set this marker.
  async function thread(capturedAt: string, text: string, marked: boolean): Promise<SourceInputFile> {
    const rows = [
      { id: "Rootkey", parent: "root", text: "River view" },
      { id: "Replykey", parent: "Rootkey", text, author: "Replyname", author_id: "Replyaccount",
        author_thumbnail: "https://example.invalid/Replyportrait.png" },
    ];
    return {
      path: await scratchFile(kit, "thread.json", JSON.stringify(rows)),
      role: "original", handling: "copy", kind: "platform-comments", metadata: { capturedAt },
      ...(marked ? { [freshComments]: true } : {}),
    };
  }
  async function picture(platformPostId: string, capturedAt: string, ...threads: SourceInputFile[]) {
    const url = `https://www.instagram.com/p/${platformPostId}/`;
    return kit.repo.createSource(p.id, {
      projectIds: [p.id], type: "social-post", title: { variants: [{ lang: "und", kind: "original", value: "Photo" }] },
      creators: [], identifiers: { platform: "instagram", platformPostId, url }, caseAttributes: {},
      availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
    }, [{ path: await scratchFile(kit, "picture.png", tinyPng()), role: "original", handling: "copy" }, ...threads], {
      provenance: { captureMethod: "downloader", capturedAt, originalUrl: url, tool: { name: "gallery-dl", version: "1" },
        fileHashes: {}, legal: { status: "consented", basis: "test" }, identifiable: true },
    });
  }
  const current = await picture("C0FAKEPOST1", second, await thread(second, "Newwillow", true), await thread(first, "Oldwillow", true));
  const legacy = await picture("C0FAKEPOST2", first, await thread(first, "Pastwillow", false));
  expect(kit.repo.indexErrors).toEqual([]);
  for (const [sf, text] of [[current, "Newwillow"], [legacy, "Pastwillow"]] as const) {
    expect(sf.assets[0]).toMatchObject({ role: "original", kind: "image", encrypted: true });
    for (const asset of sf.assets.slice(1)) {
      expect(asset).toMatchObject({ role: "original", kind: "platform-comments", encrypted: true });
      expect(asset.commentsSearchable).toBe(sf === current ? true : undefined);
    }
    expect(await readSavedComments(kit.repo, p.id, sf.source.id)).toMatchObject({ comments: [
      { id: "Rootkey", text: "River view" }, { id: "Replykey", parentId: "Rootkey", text },
    ] });
  }
  for (const term of ["River", "Newwillow"]) {
    expect(hits(term), term).toMatchObject([{ id: current.source.id, matchedIn: "comment" }]);
  }
  for (const term of ["Oldwillow", "Pastwillow", "Rootkey", "Replykey", "Replyname", "Replyaccount", "Replyportrait"]) {
    expect(hits(term), term).toEqual([]);
  }
  await kit.repo.lockProject(p.id);
  expect(hits("River")).toEqual([]);
  expect(hits("Newwillow")).toEqual([]);
  for (const sf of [current, legacy]) {
    expect(await readSavedComments(kit.repo, p.id, sf.source.id)).toEqual({ unreadable: true });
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

it("indexes past the display clip and marks a single comment beyond 2 MiB partial", async () => {
  const a = await post(false, undefined, "hello ".repeat(2000) + "pinesuffix");
  const b = await post(false, undefined, "budgets ".repeat(262144) + "maplesuffix");
  const shown = await readSavedComments(kit.repo, a.p.id, a.sf.source.id);
  expect(shown).toHaveProperty("comments.0.text.length", 10_000);
  expect.soft(hits("pinesuffix")).toMatchObject([{ id: a.sf.source.id, matchedIn: "comment" }]);
  expect.soft(hits("budgets")).toMatchObject([{ id: b.sf.source.id, commentsPartial: true }]);
  expect(hits("maplesuffix")).toEqual([]);
});

it.each(["rebuild", "sink"])("a stale %s leaves the next unlock's results alone", async (reader) => {
  const { sf, p, path } = await post(true);
  let reloaded = false;
  sourceTest.before = async (op, file) => {
    if (file !== path || op !== "open") return;
    delete sourceTest.before;
    await kit.repo.lockProject(p.id);
    await kit.repo.unlockProject(p.id, PASS);
    reloaded = hits("Oldword").length === 1;
  };
  if (reader === "rebuild") expect((await rebuildIndex(handle, kit.ring, kit.lib)).errors).toEqual([]);
  else await sink.indexSource(sf);
  expect(reloaded).toBe(true);
  expect(kit.repo.isUnlocked(p.id)).toBe(true);
  expect(hits("Oldword")).toHaveLength(1);
});

it("a running edit cannot repopulate TEMP once a lock has been requested", async () => {
  const { p, sf, path } = await post(true);
  let lock: Promise<void> | undefined;
  const old = sink.indexSource;
  let notify!: () => void;
  const onceIndexed = new Promise<void>((resolve) => { notify = resolve; });
  let proceed!: () => void;
  const held = new Promise<void>((resolve) => { proceed = resolve; });
  sink.indexSource = async (...args) => {
    await old(...args);
    notify();
    await held;
  };
  sourceTest.before = async (op, file) => {
    if (op === "open" && file === path) lock = kit.repo.lockProject(p.id);
  };
  const edit = kit.repo.updateSource(p.id, sf.source.id, { publisher: "edited" });
  await onceIndexed;
  const visible = hits("Oldword").length;
  const unlocked = kit.repo.isUnlocked(p.id);
  proceed();
  await edit;
  await lock;
  expect(unlocked).toBe(false);
  expect(hits("Oldword")).toEqual([]);
  expect(visible).toBe(0);
});

it("an unlock reload cannot use a key still admitted to a running change", async () => {
  const { p } = await post(true);
  kit.ring.markLocking(p.encryption.keyId!, () => true);
  sink.purgeProject!(p.id);
  const result = await indexUnlockedProject(handle.db, kit.lib.root, kit.ring, p.id, async () => {});
  expect(hits("Oldword")).toEqual([]);
  expect(result).toEqual({ indexed: 0, errors: [] });
});

it("keeps search permission separate from display across a cold start", async () => {
  const fresh = await post(false);
  const legacy = await post(false, [[first, false]]);
  const encrypted = await post(true);
  await kit.repo.lockProject(encrypted.p.id);
  handle.close();
  handle = new IndexHandle(kit.lib.root);
  sink = createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring });
  await kit.reopen({ index: sink });
  expect(await readSavedComments(kit.repo, legacy.p.id, legacy.sf.source.id)).toHaveProperty("comments.0.text", "Oldword");
  expect(hits("Oldword")).toMatchObject([{ id: fresh.sf.source.id }]);
  await kit.repo.unlockProject(encrypted.p.id, PASS);
  expect(hits("Oldword")).toHaveLength(2);
  expect(await readSavedComments(kit.repo, encrypted.p.id, encrypted.sf.source.id)).toHaveProperty("comments.0.text", "Oldword");
});

it.each(["before", "metadata", "open"])("stops comment reads when a running edit is locked at %s", async (when) => {
  const { p, sf, path } = await post(true);
  const record = join(kit.lib.root, sf.source.folder, "source.json.enc");
  let lock: Promise<void> | undefined;
  const events: string[] = [];
  const old = sink.indexSource;
  sink.indexSource = async (...args) => {
    sourceTest.before = async (op, file) => {
      if (file !== record && file !== path) return;
      if (lock) events.push(op);
      if (op === when && !lock) lock = kit.repo.lockProject(p.id);
    };
    if (when === "before") lock = kit.repo.lockProject(p.id);
    await old(...args);
  };
  await kit.repo.updateSource(p.id, sf.source.id, { publisher: "edited" });
  await lock;
  expect(lock).toBeDefined();
  expect(hits("Oldword")).toEqual([]);
  expect(kit.repo.indexErrors).toEqual([]);
  expect(events).toEqual([]);
});

it.each(["rebuild", "unlock"])("keeps an edit published while %s reads an encrypted comment", async (loader) => {
  const { p, sf, path } = await post(true);
  let updated = false;
  sourceTest.before = async (op, file) => {
    if (file !== path || op !== "open") return;
    delete sourceTest.before;
    await kit.repo.updateSource(p.id, sf.source.id, { publisher: "edited" });
    updated = hits("Oldword").length === 1;
  };
  if (loader === "rebuild") {
    const result = await rebuildIndex(handle, kit.ring, kit.lib);
    expect(result.errors).toEqual([]);
  } else {
    await kit.repo.lockProject(p.id);
    await kit.repo.unlockProject(p.id, PASS);
  }
  expect(kit.repo.indexErrors).toEqual([]);
  expect(updated).toBe(true);
  expect(hits("Oldword")).toHaveLength(1);
});
