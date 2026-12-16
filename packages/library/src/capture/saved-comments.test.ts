import { readFileSync } from "node:fs";
import { link, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addSource, makeKit, makeProject, PASS, PSEUDO_GOV, scratchFile, type Kit } from "../export/test-kit.js";
import { sourceTest } from "../fs/source-stop.js";
import { parseSavedComments, readSavedComments } from "../index.js";

it("keeps saved text, author fields, uploader and epoch seconds, skipping non-text and missing parents", () => {
  expect(parseSavedComments([
    { id: "a", parent: "root", text: "<img>", author: "name", author_id: "private", timestamp: 0 },
    { id: "b", parent: "a", text: "reply", author_is_uploader: true, timestamp: 1e26 },
    { id: "c", parent: "d", text: "", author_is_uploader: "true" },
    { id: "d", text: 2 }, null,
  ])).toEqual([
    { id: "a", text: "<img>", author: "name", authorId: "private", at: "1970-01-01T00:00:00.000Z" },
    { id: "b", parentId: "a", text: "reply", byUploader: true },
    { id: "c", text: "" },
  ]);
});

it("retains all rows, even missing or duplicate ids, without ambiguous or cyclic links", () => {
  const rows = parseSavedComments([
    { id: "a", parent: "b" }, { id: "b", parent: "a" }, { id: "x" }, { id: "x" },
    { parent: "x" }, { id: "s", parent: "s" }, {},
  ].map((r) => ({ ...r, text: "ok" })));
  expect(new Set(rows.map((r) => r.id)).size).toBe(7);
  expect(rows[4]!.parentId).toBeUndefined();
  expect(rows[5]!.parentId).toBeUndefined();
  expect(rows[0]!.parentId && rows[1]!.parentId).toBeFalsy();
});

it("bounds text at a Unicode boundary and handles a deep forward chain beyond the display limit", () => {
  const rows = parseSavedComments(Array.from({ length: 20_000 }, (_, i) => ({
    id: String(i), parent: String(i + 1), text: i ? "a" : "x".repeat(9999) + "🎵more",
  })));
  expect(rows).toHaveLength(20_000);
  expect(rows[0]!.text).toMatch(/^x{9999}(🎵)?$/u);
  expect(rows[0]!.parentId).toBe("1");
  expect(rows.at(-1)!.parentId).toBeUndefined();
});

// The worker's exact output for one invented picture-post comment and its reply (owned by the worker's
// tests). Both ids lie beyond JavaScript's safe integers: as numbers, each reads as 17900000000000004.
const THREAD_FILE = fileURLToPath(new URL("../../../../services/media-worker/tests/fixtures/instaloader-comments/thread.rows.json", import.meta.url));
const threadText = () => readFileSync(THREAD_FILE, "utf8");
const COMMENT = { author: "invented_commenter_one", authorId: "50000000001", text: "Invented comment for a test — café 🙂", at: "2025-12-11T05:48:20.000Z" };
const REPLY = { author: "invented_commenter_two", authorId: "50000000002", text: "Invented reply for a test", at: "2025-12-11T05:50:00.000Z" };

it("reads the worker's flattened picture-post thread", () => {
  expect(parseSavedComments(JSON.parse(threadText()))).toEqual([
    { id: "17900000000000003", ...COMMENT },
    { id: "17900000000000005", parentId: "17900000000000003", ...REPLY },
  ]);
});

it("leaves the reply unlinked when its parent row is missing", () => {
  const withoutParent = JSON.parse(threadText()).slice(1);
  // The row that is left still names the missing parent.
  expect(withoutParent.map((row: { parent: unknown }) => row.parent)).toEqual(["17900000000000003"]);
  expect(parseSavedComments(withoutParent)).toEqual([{ id: "17900000000000005", ...REPLY }]);
});

it("leaves the reply unlinked when two rows share the parent's id", () => {
  const rows = parseSavedComments([
    ...JSON.parse(threadText()),
    { id: "17900000000000003", parent: "root", text: "Invented second comment under the same id" },
  ]);
  expect(rows).toEqual([
    { id: expect.any(String), ...COMMENT },
    { id: "17900000000000005", ...REPLY },
    { id: expect.any(String), text: "Invented second comment under the same id" },
  ]);
  // Neither sharer keeps the shared id, and the three rows stay apart.
  const ids = rows.map((row) => row.id);
  expect(ids.filter((id) => id === "17900000000000003")).toEqual([]);
  expect(new Set(ids).size).toBe(3);
});

it("keeps the reply unlinked when a third row shares the parent's id", () => {
  const sharer = (text: string) => ({ id: "17900000000000003", parent: "root", text });
  const rows = parseSavedComments([
    ...JSON.parse(threadText()),
    sharer("Invented second comment under the same id"),
    sharer("Invented third comment under the same id"),
  ]);
  expect(rows).toEqual([
    { id: expect.any(String), ...COMMENT },
    { id: "17900000000000005", ...REPLY },
    { id: expect.any(String), text: "Invented second comment under the same id" },
    { id: expect.any(String), text: "Invented third comment under the same id" },
  ]);
  const ids = rows.map((row) => row.id);
  expect(ids.filter((id) => id === "17900000000000003")).toEqual([]);
  expect(new Set(ids).size).toBe(4);
});

it("loses the link, without an error, when the same ids are JSON numbers, which is why the worker writes ids as strings", () => {
  const text = threadText();
  const numbers = text.replaceAll('"17900000000000003"', "17900000000000003").replaceAll('"17900000000000005"', "17900000000000005");
  // Three ids lost their two quotes: the comment's, the reply's, and the reply's parent.
  expect(text.length - numbers.length).toBe(6);
  const raw = JSON.parse(numbers);
  // The two different ids are now one number, so nothing tells the comment from its reply.
  expect([raw[0].id, raw[1].id, raw[1].parent]).toEqual([17900000000000004, 17900000000000004, 17900000000000004]);
  const rows = parseSavedComments(raw);
  expect(rows).toEqual([{ id: expect.any(String), ...COMMENT }, { id: expect.any(String), ...REPLY }]);
  const ids = rows.map((row) => row.id);
  expect(ids.filter((id) => id === "17900000000000003" || id === "17900000000000005")).toEqual([]);
  expect(new Set(ids).size).toBe(2);
});

it("never takes a number beyond the safe range as an id, so a reply is not linked to a comment whose different id reads as the same number", () => {
  const rows = parseSavedComments(JSON.parse(
    '[{"id": 17900000000000003, "parent": "root", "text": "Invented comment"},' +
    ' {"id": "invented-reply", "parent": 17900000000000005, "text": "Invented reply to another comment"}]',
  ));
  expect(rows).toEqual([
    { id: expect.any(String), text: "Invented comment" },
    { id: "invented-reply", text: "Invented reply to another comment" },
  ]);
  expect(rows[0]!.id).not.toBe("17900000000000004");
});

const at = "2026-07-01T12:00:00Z";
const data = '[{"text":"private"}]';
const damaged = { unreadable: true };
describe("local saved comments", () => {
  let kit: Kit;
  beforeEach(async () => { kit = await makeKit("ao-comments-"); });
  afterEach(async () => { delete sourceTest.before; await kit.close(); });

  async function setup(encrypted = false, dates = [at], contents = data) {
    const p = await makeProject(kit, encrypted ? PSEUDO_GOV : undefined, encrypted);
    const sf = await addSource(kit, p, {
      title: "Post", type: "social-post", identifiable: encrypted,
      files: await Promise.all(dates.map(async (capturedAt, i) => ({
        path: await scratchFile(kit, i + ".json", i ? contents + " " : contents),
        role: "original" as const, handling: "copy" as const, kind: "platform-comments", metadata: { capturedAt },
      }))),
    });
    const read = (stop?: AbortSignal) => readSavedComments(kit.repo, p.id, sf.source.id, stop);
    return { p, sf, read, path: join(kit.lib.root, sf.assets[0]?.path ?? "") };
  }

  it.each([false, true])("chooses the newest instant and leaves hash damage untouched (encrypted %s)", async (encrypted) => {
    const newer = "2026-07-01T12:00:00.001Z";
    const { read, sf, path } = await setup(encrypted, [newer, at]);
    const bytes = await readFile(path);
    if (encrypted) expect(bytes.includes("private")).toBe(false);
    expect(await read()).toMatchObject({ assetId: sf.assets[0]!.id, capturedAt: newer, comments: [{ text: "private" }] });
    bytes[bytes.length - 5] = bytes[bytes.length - 5]! ^ 1;
    await writeFile(path, bytes);
    expect(await read()).toEqual(damaged);
    expect(await readFile(path)).toEqual(bytes);
  });

  it("distinguishes absent, deleted, tied and invalid files", async () => {
    expect(await (await setup(false, [])).read()).toBeUndefined();
    const { read, p, sf } = await setup(false, [at, at]);
    expect(await read()).toEqual(damaged);
    await kit.repo.deleteSource(p.id, sf.source.id);
    expect(await read()).toBeUndefined();
    expect(await (await setup(false, [at], "{}")).read()).toEqual(damaged);
    expect(await (await setup(false, [at], " ".repeat(8 * 1024 * 1024) + "[]")).read()).toEqual(damaged);
  });

  it.each(["hard", "symbolic"])("rejects a %s link even with matching bytes", async (kind) => {
    const { read, path } = await setup();
    const other = join(kit.tmp, "other");
    await rename(path, other);
    await (kind === "hard" ? link : symlink)(other, path);
    expect(await read()).toEqual(damaged);
  });

  it.each(["initial", "later"])("rejects a symlink to the moved original directory at the %s check", async (when) => {
    const { read, path } = await setup();
    const dir = dirname(path), outside = join(kit.tmp, "outside");
    let swapped = false;
    async function swap() {
      await rename(dir, outside);
      await symlink(outside, dir, "dir");
      swapped = true;
    }
    if (when === "initial") {
      sourceTest.before = async (step) => { if (step === "stat" && !swapped) await swap(); };
      const result = await read();
      expect(swapped).toBe(true);
      expect(result).toEqual(damaged);
    } else {
      const result = await read();
      if (!result || "unreadable" in result) throw Error("expected readable comments");
      await swap();
      expect(await result.stillCurrent()).toBe(false);
    }
  });

  it.each(["lock", "close", "stop"])("drops an outstanding read on %s", async (action) => {
    const { read, p, path } = await setup(true);
    const stop = new AbortController();
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((resolve) => { enter = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    sourceTest.before = async (_, file) => { if (file === path) { enter(); await wait; } };
    const job = read(stop.signal);
    try {
      await Promise.race([entered, job.then(() => { throw Error("missed read"); })]);
      if (action === "close") await kit.lib.close();
      if (action === "stop") stop.abort();
      if (action === "lock") {
        await kit.repo.lockProject(p.id);
        expect(await read()).toEqual(damaged);
        await kit.repo.unlockProject(p.id, PASS);
      }
      expect(await job).toEqual(damaged);
    } finally { release(); }
  });
});
