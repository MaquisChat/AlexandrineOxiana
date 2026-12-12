import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SourceFile } from "@ao/core";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { getMeta, indexLockedSource, indexSource, openIndex, purgeProject, removeSource, setMeta, type IndexDb } from "./db.js";
import { search } from "./search.js";

let dir: string;
let db: IndexDb;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ao-comment-index-"));
  db = openIndex(dir);
});
afterEach(async () => {
  if (db.open) db.close();
  await rm(dir, { recursive: true, force: true });
});

function video(id: string, title = "Harbour", note = "", project = "p"): SourceFile {
  return {
    source: {
      id, projectIds: [project], type: "video", folder: "f",
      title: { variants: [{ lang: "en", kind: "original", value: title }] },
      creators: [], identifiers: {}, collectionIds: [], tagIds: [], provenance: { fileHashes: {} },
    },
    assets: [], annotations: note ? [{ body: note }] : [], verification: {}, fieldEvidence: [],
  } as unknown as SourceFile;
}

async function indexBytes(): Promise<Buffer> {
  return Buffer.concat(await Promise.all((await readdir(dir)).map((f) => readFile(join(dir, f)))));
}

it("ranks the record, then annotations, then comments, even when a term occurs in all three", () => {
  const comments = { commentText: "Kettle pangolin 家庭料理" };
  indexSource(db, video("c", "Kettle"), undefined, comments);
  indexSource(db, video("b", "Kettle", "pangolin"), undefined, comments);
  indexSource(db, video("a", "Kettle pangolin"), undefined, comments);
  indexSource(db, video("d", "Kettle", "lantern"), undefined, { commentText: "家庭料理" });
  const text = "kett pangolin";
  expect(search(db, { text }).items.map((r) => [r.id, r.matchedIn])).toEqual([
    ["a", undefined], ["b", "annotation"], ["c", "comment"],
  ]);
  expect(search(db, { text, offset: 2, limit: 1 })).toMatchObject({ total: 3, items: [{ id: "c", matchedIn: "comment" }] });
  expect(search(db, { text, offset: 3 })).toEqual({ total: 3, items: [] });
  expect(search(db, { text: "kett 家庭料理 lantern" }).items).toMatchObject([{ id: "d", matchedIn: "comment" }]);
  expect(search(db, { text: "家庭料理" }).total).toBe(4);
});

it("counts both stores' comment chunks against the per-term bound inside the project", () => {
  indexSource(db, video("a"), undefined, { commentText: "pangolin" });
  indexSource(db, video("b", "Harbour", "", "q"), undefined, { protected: true, commentText: "pangolin" });
  const q = { text: "harbour pangolin", maxTermMatches: 1 };
  expect(search(db, { ...q, projectId: "q" }).items).toMatchObject([{ id: "b", matchedIn: "comment" }]);
  indexSource(db, video("a", "other"), undefined, { commentText: "pangolin" });
  expect(() => search(db, q)).toThrow(/too many sources/);
});

it("indexes the first 2 MiB in UTF-8 chunks up to 64 KiB, changing just the edited chunk", () => {
  const sf = video("a");
  const head = "pangolin ".padEnd(65530) + "家庭料理";
  const commentText = head.padEnd(2 * 1024 * 1024 - 16) + " lantern  omitted";
  indexSource(db, sf, undefined, { commentText });
  expect(search(db, { text: "家庭料理 lantern" }).items).toMatchObject([{ id: "a", commentsPartial: true }]);
  expect(search(db, { text: "omitted" }).total).toBe(0);
  expect(db.prepare("SELECT MAX(length(CAST(comments AS BLOB))) AS n FROM comment_text").get()).toEqual({ n: 65536 });
  db.exec(`CREATE TABLE edits(seq INTEGER);
    CREATE TRIGGER count_edits AFTER INSERT ON comment_chunks BEGIN INSERT INTO edits VALUES (new.seq); END;`);
  indexSource(db, sf, undefined, { commentText: commentText.replace("pangolin", "mandolin") });
  expect(db.prepare("SELECT * FROM edits").all()).toEqual([{ seq: 0 }]);
  expect(search(db, { text: "pangolin" }).total).toBe(0);
  indexSource(db, sf, undefined, { commentText: "replacement" });
  expect(search(db, { text: "replacement" }).items[0]).not.toHaveProperty("commentsPartial");
  expect(search(db, { text: "lantern" }).total).toBe(0);
});

it("clears stale comments when omitted, refreshed or removed and erases deleted words on disk", async () => {
  const sf = video("a");
  for (const word of ["vexmorquilant", "zorblaxian", "quimbletrout"]) {
    indexSource(db, sf, undefined, { commentText: word });
    expect(search(db, { text: word }).total).toBe(1);
    expect((await indexBytes()).includes(word)).toBe(true);
    if (word === "zorblaxian") {
      expect(search(db, { text: "vexmorquilant" }).total).toBe(0);
      indexSource(db, sf);
      expect(search(db, { text: word }).total).toBe(0);
    }
    if (word === "quimbletrout") removeSource(db, sf.source.id);
  }
  expect(db.prepare("SELECT * FROM comment_chunks").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM comment_text").all()).toEqual([]);
  db.close();
  const bytes = await indexBytes();
  for (const word of ["vexmorquilant", "zorblaxian", "quimbletrout"]) expect(bytes.includes(word)).toBe(false);
});

it("keeps encrypted comments in memory only and drops them on lock or manifest-only indexing", async () => {
  const sf = video("a");
  const commentText = "quimbletrout";
  for (const method of ["purge", "manifest", "locked"]) {
    indexSource(db, sf, undefined, { protected: true, commentText });
    expect(search(db, { text: commentText }).items).toMatchObject([{ id: "a", matchedIn: "comment" }]);
    expect(db.prepare("SELECT * FROM main.comment_chunks").all()).toEqual([]);
    expect((await indexBytes()).includes(commentText)).toBe(false);
    if (method === "purge") purgeProject(db, "p");
    if (method === "manifest") indexLockedSource(db, { id: "a", projectId: "p", type: "video", folder: "f" });
    if (method === "locked") indexSource(db, sf, undefined, { protected: true, withTemp: false, commentText });
    expect(search(db, {}).items[0]?.locked).toBe(true);
    expect(search(db, { text: commentText }).total).toBe(0);
    expect(db.prepare("SELECT * FROM temp.t_comment_text").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM temp.t_comment_chunks").all()).toEqual([]);
  }
});

it.each([undefined, "destroyed-text", "annotations"])("upgrades v4 without opting in old comments or changing the rebuild mark %s", async (mark) => {
  db.close();
  const oldRoot = await mkdtemp(join(dir, "old-"));
  const old = new Database(join(oldRoot, "library.sqlite"));
  for (const n of [1, 2, 3, 4]) old.exec(await readFile(new URL(`./migrations/000${n}.sql`, import.meta.url), "utf8"));
  setMeta(old, "schemaVersion", "4");
  if (mark) setMeta(old, "needsRebuild", mark);
  old.exec(`INSERT INTO sources (id, fts_rowid, project_id, type, title, folder) VALUES ('a', 1, 'p', 'video', 'Saved', 'f');
    INSERT INTO assets VALUES ('asset', 'a', 'raw', 'platform-comments', 'comments.json', 'sha', 1, 'application/json', 0)`);
  old.close();
  db = openIndex(oldRoot);
  expect(getMeta(db, "schemaVersion")).toBe("5");
  expect(getMeta(db, "needsRebuild")).toBe(mark);
  expect(search(db, {}).items).toMatchObject([{ id: "a", title: "Saved" }]);
  expect(db.prepare("SELECT * FROM comment_text").all()).toEqual([]);
});

it("atomically drops private content when a plain source reuses its id", async () => {
  indexSource(db, video("a", "SecretTitle", "SecretNote", "private"), "SecretBody", {
    protected: true, commentText: "SecretReply",
  });
  const replace = () => indexSource(db, video("a", "Ordinary", "", "public"), undefined, { commentText: "NewReply" });
  db.exec("CREATE TRIGGER fail_write BEFORE INSERT ON comment_chunks BEGIN SELECT RAISE(ABORT, 'write failed'); END");
  expect(replace).toThrow("write failed");
  expect(search(db, { text: "SecretReply", projectId: "private" }).items).toMatchObject([{ title: "SecretTitle" }]);
  db.exec("DROP TRIGGER fail_write");
  replace();
  expect(search(db, { text: "Secret", projectId: "public" }).items).toEqual([]);
  expect(search(db, { text: "NewReply", projectId: "public" }).items).toMatchObject([{ title: "Ordinary", matchedIn: "comment" }]);
  for (const table of ["sources", "source_text", "annotation_text", "annotation_chunks", "comment_text", "comment_chunks"]) {
    expect(db.prepare(`SELECT * FROM temp.t_${table}`).all()).toEqual([]);
  }
  expect((await indexBytes()).includes("Secret")).toBe(false);
  purgeProject(db, "private");
  expect(search(db, { text: "NewReply" }).total).toBe(1);
});

it("does not turn a UTF-8 word suffix at the overlap into a searchable prefix", () => {
  const commentText = " ".repeat(64508) + "birdhouse " + " ".repeat(1012) + "家庭料理";
  indexSource(db, video("a"), undefined, { commentText });
  expect(search(db, { text: "birdhouse 家庭料理" }).total).toBe(1);
  expect(search(db, { text: "house" }).total).toBe(0);
});

it("keeps a long token bounded without indexing its continuations as new words", () => {
  const commentText = "é".repeat(32256) + "house" + "a".repeat(2097152 - 64512 - 5 - 8) + " lantern";
  expect(Buffer.byteLength(commentText)).toBe(2097152);
  indexSource(db, video("a"), undefined, { commentText });
  expect(search(db, { text: "lantern" }).items[0]).not.toHaveProperty("commentsPartial");
  expect(db.prepare("SELECT COUNT(*) AS n FROM comment_text").get()).toEqual({ n: 33 });
  expect(search(db, { text: "house" }).total).toBe(0);
  expect(search(db, { text: "aaa" }).total).toBe(0);
});

it("finds a Latin prefix next to CJK without joining separate bigram runs", () => {
  const commentText = " ".repeat(65530) + "家庭café料理";
  indexSource(db, video("a"), undefined, { protected: true, commentText });
  expect(search(db, { text: "家庭café" }).items).toMatchObject([{ matchedIn: "comment" }]);
  expect(search(db, { text: "家庭料理" }).total).toBe(0);
  expect(search(db, { text: "庭 cafe 料理" }).total).toBe(1);
});
