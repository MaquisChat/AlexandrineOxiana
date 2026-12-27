/**
 * Task Z7: the two device files of the Zotero sync — settings (`zotero-sync.json`) and history
 * (`zotero-sync-history.json`). Strict reads, set-aside of damaged content, 0600, atomic, nothing of a library's
 * content, the newest 200 runs per library, and the pauses with what clears each.
 */
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { deviceNoticesIdle, dismissDeviceNotice, readDeviceNotices } from "../device-notices.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ZOTERO_SYNC_FILE,
  ZOTERO_SYNC_HISTORY_FILE,
  ZoteroSyncFileNewerError,
  ZoteroSyncFileUnreadableError,
  carryZoteroSync,
  markZoteroSyncFullDone,
  pauseAllZoteroSyncLinks,
  pauseLink,
  putZoteroSyncRun,
  readZoteroSyncHistory,
  readZoteroSyncSettings,
  runningZoteroSyncRuns,
  setZoteroSyncUnfinished,
  updateZoteroSyncSettings,
  writeZoteroSyncSettings,
  zoteroHistoryBackoff,
  type ZoteroSyncLink,
  type ZoteroSyncRun,
  type ZoteroSyncSettings,
} from "./zotero-sync-settings.js";

const asRoot = process.getuid?.() === 0;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ao-zsync-settings-"));
});
afterEach(async () => {
  runningZoteroSyncRuns.clear();
  await rm(dir, { recursive: true, force: true });
});

const LIB = "lib-1";
const link = (ref: string, projectId = "p1", extra: Partial<ZoteroSyncLink> = {}): ZoteroSyncLink => ({
  ref,
  projectId,
  fullDone: false,
  options: { structure: "collections", duplicates: "merge" },
  ...extra,
});
const settings = (links: ZoteroSyncLink[], extra: Partial<ZoteroSyncSettings> = {}): ZoteroSyncSettings => ({ automatic: true, everyMinutes: 60, links, ...extra });
const runRec = (n: number, extra: Partial<ZoteroSyncRun> = {}): ZoteroSyncRun => ({
  id: `run-${String(n).padStart(4, "0")}`,
  ref: "user:42",
  projectId: "p1",
  trigger: "automatic",
  startedAt: new Date(Date.UTC(2027, 2, 12, 14, 32) + n * 60_000).toISOString(),
  finishedAt: new Date(Date.UTC(2027, 2, 12, 14, 33) + n * 60_000).toISOString(),
  outcome: "up-to-date",
  ...extra,
});

describe("settings file", () => {
  it("defaults: automatic off, every hour, nothing linked", async () => {
    expect(await readZoteroSyncSettings(dir, LIB)).toEqual({ automatic: false, everyMinutes: 60, links: [] });
  });

  it("writes one library's settings, keeps another's, 0600 and atomically, and reads them back", async () => {
    await writeZoteroSyncSettings(dir, "other", settings([link("user:7", "q")]));
    const s = settings([link("user:42"), link("group:9", "p2", { options: { structure: "tags", duplicates: "skip" } })], { everyMinutes: 240 });
    await writeZoteroSyncSettings(dir, LIB, s);
    expect(await readZoteroSyncSettings(dir, LIB)).toEqual(s);
    expect((await readZoteroSyncSettings(dir, "other")).links[0]!.ref).toBe("user:7");
    expect((await stat(join(dir, ZOTERO_SYNC_FILE))).mode & 0o777).toBe(0o600);
    // No temporary file is left beside it.
    expect((await readdir(dir)).filter((n) => n.startsWith(ZOTERO_SYNC_FILE))).toEqual([ZOTERO_SYNC_FILE]);
    expect(JSON.parse(await readFile(join(dir, ZOTERO_SYNC_FILE), "utf8"))).toEqual({ v: 1, libraries: { other: expect.any(Object), [LIB]: s } });
  });

  it("refuses a 15-minute interval, more than 20 links, two links with one ref and a bad ref, writing nothing", async () => {
    await expect(writeZoteroSyncSettings(dir, LIB, settings([], { everyMinutes: 15 as 30 }))).rejects.toThrow(/everyMinutes/);
    const many = Array.from({ length: 21 }, (_, i) => link(`group:${i + 1}`));
    await expect(writeZoteroSyncSettings(dir, LIB, settings(many))).rejects.toThrow(/at most 20/);
    await expect(writeZoteroSyncSettings(dir, LIB, settings([link("user:1"), link("user:1", "p2")]))).rejects.toThrow(/one project only/);
    await expect(writeZoteroSyncSettings(dir, LIB, settings([link("users/1")]))).rejects.toThrow(/links/);
    await expect(writeZoteroSyncSettings(dir, LIB, settings([{ ...link("user:1"), title: "x" } as ZoteroSyncLink]))).rejects.toThrow(/links/);
    expect(await readdir(dir)).toEqual([]);
  });

  it("a damaged settings file is set aside and sync stays off", async () => {
    await writeZoteroSyncSettings(dir, LIB, settings([link("user:42")]));
    await writeFile(join(dir, ZOTERO_SYNC_FILE), '{"v":1,"libraries":{"lib-1":{"automatic":true,"everyMinutes":60,"links":[{"ref":"user:42"'); // cut short
    const told: Array<[string, string]> = [];
    const s = await readZoteroSyncSettings(dir, LIB, { onSetAside: (f, k) => told.push([f, k]) });
    // Automatic sync is off, for every library, until the researcher sets it up again.
    expect(s).toEqual({ automatic: false, everyMinutes: 60, links: [] });
    expect(await readZoteroSyncSettings(dir, "other")).toEqual({ automatic: false, everyMinutes: 60, links: [] });
    expect(told).toHaveLength(1);
    expect(told[0]![0]).toBe(ZOTERO_SYNC_FILE);
    const names = await readdir(dir);
    expect(names).toContain(told[0]![1]);
    expect(told[0]![1]).toMatch(/^zotero-sync\.json\.unreadable-\d{8}-\d{6}$/);
    expect(names).not.toContain(ZOTERO_SYNC_FILE); // kept aside, never deleted; the next write starts afresh
    await writeZoteroSyncSettings(dir, LIB, settings([link("user:42")]));
    expect((await readZoteroSyncSettings(dir, LIB)).automatic).toBe(true);
  });

  it("R242: a damaged settings file raises the device notice, once; a damaged history file raises none", async () => {
    await writeFile(join(dir, ZOTERO_SYNC_FILE), "not json");
    await readZoteroSyncSettings(dir, LIB);
    await writeFile(join(dir, ZOTERO_SYNC_FILE), "[]");
    await writeZoteroSyncSettings(dir, LIB, settings([link("user:42")]));
    await deviceNoticesIdle();
    expect(await readDeviceNotices(dir)).toEqual([{ kind: "zotero-sync-settings-set-aside", at: expect.any(String) }]);
    await dismissDeviceNotice(dir, "zotero-sync-settings-set-aside");
    await writeFile(join(dir, ZOTERO_SYNC_HISTORY_FILE), "not json");
    expect(await readZoteroSyncHistory(dir, LIB)).toEqual([]);
    await deviceNoticesIdle();
    expect(await readDeviceNotices(dir)).toEqual([]);
  });

  it("R242: a settings file that merely cannot be read raises no notice", async () => {
    await writeZoteroSyncSettings(dir, LIB, settings([link("user:42")]));
    await rm(join(dir, ZOTERO_SYNC_FILE));
    await mkdir(join(dir, ZOTERO_SYNC_FILE)); // a folder in its place: not readable, not damaged content
    await expect(readZoteroSyncSettings(dir, LIB)).rejects.toBeInstanceOf(ZoteroSyncFileUnreadableError);
    await deviceNoticesIdle();
    expect(await readDeviceNotices(dir)).toEqual([]);
  });

  it("content of the wrong shape (an unknown field, a bad pause) is damaged too", async () => {
    for (const bad of [
      { v: 1, libraries: { [LIB]: { ...settings([link("user:42")]), title: "My library" } } },
      { v: 1, libraries: { [LIB]: settings([{ ...link("user:42"), paused: "sleeping" } as unknown as ZoteroSyncLink]) } },
      // (`{ v: 2 }` is a newer version's file since R244 M7: left as it is, see below.)
      [],
    ]) {
      await writeFile(join(dir, ZOTERO_SYNC_FILE), JSON.stringify(bad));
      expect(await readZoteroSyncSettings(dir, LIB)).toEqual({ automatic: false, everyMinutes: 60, links: [] });
      expect(await readdir(dir)).not.toContain(ZOTERO_SYNC_FILE);
    }
  });

  it.skipIf(asRoot)("a file there but unreadable is refused and not set aside", async () => {
    await writeZoteroSyncSettings(dir, LIB, settings([link("user:42")]));
    await chmod(join(dir, ZOTERO_SYNC_FILE), 0o000);
    await expect(readZoteroSyncSettings(dir, LIB)).rejects.toBeInstanceOf(ZoteroSyncFileUnreadableError);
    await expect(writeZoteroSyncSettings(dir, LIB, settings([]))).rejects.toBeInstanceOf(ZoteroSyncFileUnreadableError);
    expect(await readdir(dir)).toEqual([ZOTERO_SYNC_FILE]);
    await chmod(join(dir, ZOTERO_SYNC_FILE), 0o600);
  });
});

describe("pauses, and what clears each", () => {
  it("key-refused pauses every link of the library; a settings write without `paused` clears it", async () => {
    await writeZoteroSyncSettings(dir, "other", settings([link("user:7", "q")]));
    await writeZoteroSyncSettings(dir, LIB, settings([link("user:42"), link("group:9", "p2")]));
    await pauseAllZoteroSyncLinks(dir, LIB);
    expect((await readZoteroSyncSettings(dir, LIB)).links.map((l) => l.paused)).toEqual(["key-refused", "key-refused"]);
    expect((await readZoteroSyncSettings(dir, "other")).links[0]!.paused).toBeUndefined();
    // Cleared only by writing the settings again with the link un-paused (Z8, after the key check).
    const s = await readZoteroSyncSettings(dir, LIB);
    await writeZoteroSyncSettings(dir, LIB, { ...s, links: s.links.map(({ paused: _p, ...l }) => l) });
    expect((await readZoteroSyncSettings(dir, LIB)).links.map((l) => l.paused)).toEqual([undefined, undefined]);
  });

  it("library-gone and undone pause only their link; fullDone is kept by a pause", async () => {
    await writeZoteroSyncSettings(dir, LIB, settings([link("user:42", "p1", { fullDone: true }), link("group:9", "p2")]));
    expect(await pauseLink(dir, LIB, "group:9", "library-gone")).toBe(1);
    // R250 d: how many links it paused; none for a Zotero library that is not linked (nothing written).
    expect(await pauseLink(dir, LIB, "group:77", "undone")).toBe(0);
    expect(await pauseLink(dir, "other-library", "group:9", "undone")).toBe(0);
    let s = await readZoteroSyncSettings(dir, LIB);
    expect(s.links.map((l) => l.paused)).toEqual([undefined, "library-gone"]);
    await pauseLink(dir, LIB, "user:42", "undone");
    s = await readZoteroSyncSettings(dir, LIB);
    expect(s.links[0]).toEqual({ ...link("user:42", "p1", { fullDone: true }), paused: "undone" });
    await writeZoteroSyncSettings(dir, LIB, { ...s, links: [link("user:42", "p1", { fullDone: true }), s.links[1]!] });
    s = await readZoteroSyncSettings(dir, LIB);
    expect(s.links.map((l) => l.paused)).toEqual([undefined, "library-gone"]);
  });

  it("markZoteroSyncFullDone sets it only for the link of that ref and project", async () => {
    await writeZoteroSyncSettings(dir, LIB, settings([link("user:42"), link("group:9", "p2")]));
    await markZoteroSyncFullDone(dir, LIB, "user:42", "other-project");
    expect((await readZoteroSyncSettings(dir, LIB)).links.map((l) => l.fullDone)).toEqual([false, false]);
    await markZoteroSyncFullDone(dir, LIB, "user:42", "p1");
    expect((await readZoteroSyncSettings(dir, LIB)).links.map((l) => l.fullDone)).toEqual([true, false]);
  });

  it("a pause of a library with no settings writes nothing of its own", async () => {
    await pauseLink(dir, LIB, "user:42", "undone");
    expect(await readZoteroSyncSettings(dir, LIB)).toEqual({ automatic: false, everyMinutes: 60, links: [] });
  });
});

describe("history file", () => {
  it("history keeps the newest 200", async () => {
    for (let n = 1; n <= 205; n++) await putZoteroSyncRun(dir, LIB, runRec(n));
    const h = await readZoteroSyncHistory(dir, LIB);
    expect(h).toHaveLength(200);
    expect(h[0]!.id).toBe("run-0205"); // newest first
    expect(h.at(-1)!.id).toBe("run-0006");
    expect((await stat(join(dir, ZOTERO_SYNC_HISTORY_FILE))).mode & 0o777).toBe(0o600);
  });

  it("a record is replaced in place by its id; libraries are kept apart", async () => {
    await putZoteroSyncRun(dir, LIB, runRec(1));
    await putZoteroSyncRun(dir, LIB, runRec(2, { finishedAt: undefined, outcome: "stopped", reason: "app-closed" }));
    await putZoteroSyncRun(dir, LIB, runRec(3));
    await putZoteroSyncRun(dir, LIB, runRec(2, { outcome: "finished", batchId: "b2", counts: { new: 1, changed: 0, unchanged: 0, waiting: 0, conflicts: 0, goneMarked: 0, failed: 0, back: 0, clearedKept: 0 } }));
    await putZoteroSyncRun(dir, "other", runRec(9));
    expect((await readZoteroSyncHistory(dir, LIB)).map((r) => [r.id, r.outcome])).toEqual([
      ["run-0003", "up-to-date"],
      ["run-0002", "finished"],
      ["run-0001", "up-to-date"],
    ]);
    expect((await readZoteroSyncHistory(dir, "other")).map((r) => r.id)).toEqual(["run-0009"]);
  });

  it("a started record without an end becomes stopped/app-closed when next read (unless it runs in this process)", async () => {
    const started = runRec(1, { finishedAt: undefined, outcome: "finished" });
    await putZoteroSyncRun(dir, LIB, started);
    runningZoteroSyncRuns.add(started.id);
    expect((await readZoteroSyncHistory(dir, LIB))[0]).toEqual(started);
    runningZoteroSyncRuns.delete(started.id);
    const [r] = await readZoteroSyncHistory(dir, LIB);
    expect(r).toMatchObject({ id: started.id, outcome: "stopped", reason: "app-closed" });
    expect(r!.finishedAt).toBeUndefined();
    // And the next write makes it so on disk.
    await putZoteroSyncRun(dir, LIB, runRec(2));
    const onDisk = JSON.parse(await readFile(join(dir, ZOTERO_SYNC_HISTORY_FILE), "utf8")) as { libraries: Record<string, ZoteroSyncRun[]> };
    expect(onDisk.libraries[LIB]!.find((x) => x.id === started.id)).toMatchObject({ outcome: "stopped", reason: "app-closed" });
  });

  it("a damaged history file is set aside and history starts empty", async () => {
    await putZoteroSyncRun(dir, LIB, runRec(1));
    await writeFile(join(dir, ZOTERO_SYNC_HISTORY_FILE), JSON.stringify({ v: 1, libraries: { [LIB]: [{ ...runRec(1), title: "Informal markets" }] } }));
    const told: string[] = [];
    expect(await readZoteroSyncHistory(dir, LIB, { onSetAside: (f) => told.push(f) })).toEqual([]);
    expect(told).toEqual([ZOTERO_SYNC_HISTORY_FILE]);
    await putZoteroSyncRun(dir, LIB, runRec(2));
    expect((await readZoteroSyncHistory(dir, LIB)).map((r) => r.id)).toEqual(["run-0002"]);
    // A damaged file met by a write is set aside first too.
    await writeFile(join(dir, ZOTERO_SYNC_HISTORY_FILE), "not json");
    await putZoteroSyncRun(dir, LIB, runRec(3));
    expect((await readZoteroSyncHistory(dir, LIB)).map((r) => r.id)).toEqual(["run-0003"]);
    expect((await readdir(dir)).filter((n) => n.startsWith(`${ZOTERO_SYNC_HISTORY_FILE}.unreadable-`))).toHaveLength(2);
  });

  it("refuses a record that could carry content: a path in a refused host, more than 5 hosts, a title field", async () => {
    await expect(putZoteroSyncRun(dir, LIB, runRec(1, { refusedHosts: ["evil.example/zoterofilestorage/abc?sig=1"] }))).rejects.toThrow(TypeError);
    await expect(putZoteroSyncRun(dir, LIB, runRec(1, { refusedHosts: ["a.x", "b.x", "c.x", "d.x", "e.x", "f.x"] }))).rejects.toThrow(TypeError);
    await expect(putZoteroSyncRun(dir, LIB, { ...runRec(1), title: "x" } as ZoteroSyncRun)).rejects.toThrow(TypeError);
    expect(await readdir(dir)).toEqual([]);
  });
});

describe("fix round 1 (R244)", () => {
  it("M7: a settings file from a newer version is left exactly as it is: not read, not set aside, writes refused, a notice", async () => {
    const newer = JSON.stringify({ v: 2, libraries: { [LIB]: { automatic: true, everyMinutes: 60, links: [], somethingNew: 1 } } });
    await writeFile(join(dir, ZOTERO_SYNC_FILE), newer);
    const told: string[] = [];
    expect(await readZoteroSyncSettings(dir, LIB, { onSetAside: (f) => told.push(f) })).toEqual({ automatic: false, everyMinutes: 60, links: [] });
    await expect(writeZoteroSyncSettings(dir, LIB, settings([link("user:42")]))).rejects.toThrow(
      "These sync settings were written by a newer version of the app. Update the app to change them.",
    );
    await expect(pauseLink(dir, LIB, "user:42", "undone")).rejects.toBeInstanceOf(ZoteroSyncFileNewerError);
    expect(await readFile(join(dir, ZOTERO_SYNC_FILE), "utf8")).toBe(newer);
    expect(told).toEqual([]);
    expect((await readdir(dir)).filter((n) => n.includes(".unreadable-"))).toEqual([]);
    await deviceNoticesIdle();
    expect((await readDeviceNotices(dir)).map((n) => n.kind)).toEqual(["zotero-sync-settings-newer"]);
  });

  it("R246 M-b: the newer-version notice, once dismissed, is not raised again by later reads or refused writes of the same file", async () => {
    await writeFile(join(dir, ZOTERO_SYNC_FILE), JSON.stringify({ v: 2, libraries: {} }));
    await readZoteroSyncSettings(dir, LIB);
    await deviceNoticesIdle();
    await dismissDeviceNotice(dir, "zotero-sync-settings-newer");
    const before = await readFile(join(dir, "notices.json"), "utf8");
    await readZoteroSyncSettings(dir, LIB);
    await expect(writeZoteroSyncSettings(dir, LIB, settings([]))).rejects.toBeInstanceOf(ZoteroSyncFileNewerError);
    await deviceNoticesIdle();
    expect(await readDeviceNotices(dir)).toEqual([]);
    expect(await readFile(join(dir, "notices.json"), "utf8")).toBe(before); // not rewritten either
  });

  it("M7: a history file from a newer version is left as it is: read as empty, writes refused, no notice", async () => {
    const newer = JSON.stringify({ v: 3, libraries: {} });
    await writeFile(join(dir, ZOTERO_SYNC_HISTORY_FILE), newer);
    expect(await readZoteroSyncHistory(dir, LIB)).toEqual([]);
    await expect(putZoteroSyncRun(dir, LIB, runRec(1))).rejects.toBeInstanceOf(ZoteroSyncFileNewerError);
    expect(await readFile(join(dir, ZOTERO_SYNC_HISTORY_FILE), "utf8")).toBe(newer);
    await deviceNoticesIdle();
    expect(await readDeviceNotices(dir)).toEqual([]);
  });

  it("M7: only a file truly damaged is set aside (v 1 of the wrong shape, v 0, v not a number)", async () => {
    for (const bad of [{ v: 1, libraries: [] }, { v: 0, libraries: {} }, { v: "2", libraries: {} }]) {
      await writeFile(join(dir, ZOTERO_SYNC_FILE), JSON.stringify(bad));
      await readZoteroSyncSettings(dir, LIB);
      expect(await readdir(dir)).not.toContain(ZOTERO_SYNC_FILE);
    }
  });

  it("M6: a settings update and the runner's changes made at once lose nothing", async () => {
    await writeZoteroSyncSettings(dir, LIB, settings([link("user:42")]));
    await Promise.all([
      updateZoteroSyncSettings(dir, LIB, (cur) => ({ ...cur, everyMinutes: 240, links: [...cur.links, link("group:9", "p2")] })),
      pauseLink(dir, LIB, "user:42", "library-gone"),
      markZoteroSyncFullDone(dir, LIB, "user:42", "p1"),
      updateZoteroSyncSettings(dir, LIB, (cur) => ({ ...cur, automatic: false })),
    ]);
    const s = await readZoteroSyncSettings(dir, LIB);
    expect(s.everyMinutes).toBe(240);
    expect(s.automatic).toBe(false);
    expect(s.links.map((l) => [l.ref, l.paused, l.fullDone])).toEqual([
      ["user:42", "library-gone", true],
      ["group:9", undefined, false],
    ]);
  });

  it("M6: history writes made at once are all kept", async () => {
    await Promise.all(Array.from({ length: 25 }, (_, i) => putZoteroSyncRun(dir, LIB, runRec(i + 1))));
    expect(await readZoteroSyncHistory(dir, LIB)).toHaveLength(25);
  });

  it("M9: the runner's hint of its unfinished batch is kept by a settings write, and cannot be set by one", async () => {
    await writeZoteroSyncSettings(dir, LIB, settings([link("user:42")]));
    await setZoteroSyncUnfinished(dir, LIB, "user:42", "p1", "batch-0003/b-3");
    expect((await readZoteroSyncSettings(dir, LIB)).links[0]!.unfinished).toBe("batch-0003/b-3");
    await writeZoteroSyncSettings(dir, LIB, settings([link("user:42", "p1", { unfinished: "batch-0009/forged" })], { everyMinutes: 30 }));
    expect((await readZoteroSyncSettings(dir, LIB)).links[0]!.unfinished).toBe("batch-0003/b-3");
    // A link given to another project starts without one.
    await writeZoteroSyncSettings(dir, LIB, settings([link("user:42", "p2")]));
    expect((await readZoteroSyncSettings(dir, LIB)).links[0]!.unfinished).toBeUndefined();
    await setZoteroSyncUnfinished(dir, LIB, "user:42", "p2", "unknown");
    expect((await readZoteroSyncSettings(dir, LIB)).links[0]!.unfinished).toBe("unknown");
    await setZoteroSyncUnfinished(dir, LIB, "user:42", "p2", undefined);
    expect((await readZoteroSyncSettings(dir, LIB)).links[0]!.unfinished).toBeUndefined();
  });
});

describe("Z10 (R269 c): the module itself says it refused a file as newer", () => {
  it("a newer settings file: the read says so through onNewer (every read, also after the notice), and nothing else is newer", async () => {
    const told: string[] = [];
    const o = { onNewer: (f: string) => void told.push(f) };
    // No file, a file of this version, v 1.5, damaged content: not newer.
    await readZoteroSyncSettings(dir, LIB, o);
    await writeZoteroSyncSettings(dir, LIB, settings([link("user:42")]));
    await readZoteroSyncSettings(dir, LIB, o);
    await writeFile(join(dir, ZOTERO_SYNC_FILE), JSON.stringify({ v: 1.5, libraries: {} }));
    await readZoteroSyncSettings(dir, LIB, o);
    await writeFile(join(dir, ZOTERO_SYNC_FILE), "{ not json");
    await readZoteroSyncSettings(dir, LIB, o);
    expect(told).toEqual([]);
    // A newer version's file: said on every read (the device notice is raised once), and the file is left as it is.
    const newer = JSON.stringify({ v: 2, libraries: {} });
    await writeFile(join(dir, ZOTERO_SYNC_FILE), newer);
    expect(await readZoteroSyncSettings(dir, LIB, o)).toEqual({ automatic: false, everyMinutes: 60, links: [] });
    expect(await readZoteroSyncSettings(dir, LIB, o)).toEqual({ automatic: false, everyMinutes: 60, links: [] });
    expect(told).toEqual([ZOTERO_SYNC_FILE, ZOTERO_SYNC_FILE]);
    // A refused write says so too.
    await expect(writeZoteroSyncSettings(dir, LIB, settings([]), o)).rejects.toBeInstanceOf(ZoteroSyncFileNewerError);
    expect(told).toEqual([ZOTERO_SYNC_FILE, ZOTERO_SYNC_FILE, ZOTERO_SYNC_FILE]);
    expect(await readFile(join(dir, ZOTERO_SYNC_FILE), "utf8")).toBe(newer);
    // The history file of a newer version: its own name.
    await writeFile(join(dir, ZOTERO_SYNC_HISTORY_FILE), JSON.stringify({ v: 4, libraries: {} }));
    const toldH: string[] = [];
    expect(await readZoteroSyncHistory(dir, LIB, { onNewer: (f) => void toldH.push(f) })).toEqual([]);
    expect(toldH).toEqual([ZOTERO_SYNC_HISTORY_FILE]);
    await deviceNoticesIdle();
  });
});

describe("R295 a: zoteroHistoryBackoff", () => {
  const rec = (backoffUntil?: string): Pick<ZoteroSyncRun, "backoffUntil"> => (backoffUntil === undefined ? {} : { backoffUntil });
  const T1 = "2027-03-12T15:10:00.000Z";
  const T2 = "2027-03-13T09:05:00.000Z";
  it("no record, or none with a back-off: nothing", () => {
    expect(zoteroHistoryBackoff([])).toBeUndefined();
    expect(zoteroHistoryBackoff([rec(), rec()] as ZoteroSyncRun[])).toBeUndefined();
  });
  it("several: the latest wins, whatever their order", () => {
    expect(zoteroHistoryBackoff([rec(T1), rec(), rec(T2)] as ZoteroSyncRun[])).toBe(Date.parse(T2));
    expect(zoteroHistoryBackoff([rec(T2), rec(T1)] as ZoteroSyncRun[])).toBe(Date.parse(T2));
  });
  it("an unreadable date is ignored", () => {
    expect(zoteroHistoryBackoff([rec("not a date"), rec(T1)] as ZoteroSyncRun[])).toBe(Date.parse(T1));
    expect(zoteroHistoryBackoff([rec("not a date")] as ZoteroSyncRun[])).toBeUndefined();
  });
});

describe("FR-1134: after a split, the links and the runs of the projects that stayed go to the number their library has now", () => {
  const L = "lib-moved";
  const R = "lib-stays";
  /** After every record of runRec that the tests use, so a back-off "still running" must be named as such. */
  const NOW = new Date(Date.UTC(2027, 2, 14));
  const later = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
  const raw = (name: string) => readFile(join(dir, name), "utf8").catch(() => null);
  const both = async () => [await raw(ZOTERO_SYNC_FILE), await raw(ZOTERO_SYNC_HISTORY_FILE)];
  const names = async () => (await readdir(dir)).sort();
  const rawRuns = async (libraryId: string) => ((JSON.parse((await raw(ZOTERO_SYNC_HISTORY_FILE)) ?? '{"libraries":{}}') as { libraries: Record<string, ZoteroSyncRun[]> }).libraries[libraryId] ?? []).map((r) => r.id);
  const ids = async (libraryId: string) => (await readZoteroSyncHistory(dir, libraryId)).map((r) => r.id);
  const TAGS = { structure: "tags", duplicates: "skip" } as const;

  it("a link of a named project goes whole, with its pause, fullDone, options and unfinished batch; the other stays; automatic and the interval arrive; a second call changes no byte", async () => {
    await writeZoteroSyncSettings(dir, "other", settings([link("user:7", "q")]));
    await writeZoteroSyncSettings(dir, L, settings([link("user:42", "p1"), link("group:9", "p2", { fullDone: true, options: TAGS })], { everyMinutes: 240 }));
    await pauseLink(dir, L, "group:9", "undone");
    await setZoteroSyncUnfinished(dir, L, "group:9", "p2", "batch-0003/x");
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect(await readZoteroSyncSettings(dir, R)).toEqual({
      automatic: true,
      everyMinutes: 240,
      links: [{ ref: "group:9", projectId: "p2", paused: "undone", fullDone: true, options: TAGS, unfinished: "batch-0003/x" }],
    });
    expect(await readZoteroSyncSettings(dir, L)).toEqual(settings([link("user:42", "p1")], { everyMinutes: 240 }));
    expect(await readZoteroSyncSettings(dir, "other")).toEqual(settings([link("user:7", "q")]));
    if (process.platform !== "win32") expect((await stat(join(dir, ZOTERO_SYNC_FILE))).mode & 0o777).toBe(0o600);
    // No history was stored: none is made.
    expect(await names()).toEqual([ZOTERO_SYNC_FILE]);
    const now = await both();
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect(await both()).toEqual(now);
  });

  it("the history: only the named project's records go, in their order, behind the records already there; an id is kept once; a back-off arrives; they are carried as stored", async () => {
    await putZoteroSyncRun(dir, "other", runRec(77, { projectId: "q" }));
    // Under L, newest first: 6 (p2) 5 (p1) 4 (p2) 3 (p1) 2 (p2, never ended) 1 (p1).
    const { finishedAt: _f, ...open2 } = runRec(2, { projectId: "p2", outcome: "finished" });
    runningZoteroSyncRuns.add(open2.id);
    for (let n = 1; n <= 6; n++) await putZoteroSyncRun(dir, L, n === 2 ? open2 : runRec(n, { projectId: n % 2 ? "p1" : "p2", ...(n === 4 ? { backoffUntil: "2027-03-12T20:00:00.000Z" } : {}) }));
    // R has a record of its own and, from an earlier attempt, run 6 already.
    await putZoteroSyncRun(dir, R, runRec(6, { projectId: "p2" }));
    await putZoteroSyncRun(dir, R, runRec(9001, { projectId: "p2" }));
    // As after a restart: no run is going on in this process, so a reading would show run 2 as closed by the app.
    runningZoteroSyncRuns.clear();
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect(await rawRuns(R)).toEqual(["run-9001", "run-0006", "run-0004", "run-0002"]);
    expect(await rawRuns(L)).toEqual(["run-0005", "run-0003", "run-0001"]);
    expect(await rawRuns("other")).toEqual(["run-0077"]);
    expect(zoteroHistoryBackoff(await readZoteroSyncHistory(dir, R))).toBe(Date.parse("2027-03-12T20:00:00.000Z"));
    expect(zoteroHistoryBackoff(await readZoteroSyncHistory(dir, L))).toBeUndefined();
    // The run that never ended is in the file as it was written, not as a reading shows it.
    const stored = (JSON.parse((await raw(ZOTERO_SYNC_HISTORY_FILE))!) as { libraries: Record<string, ZoteroSyncRun[]> }).libraries[R]!.find((r) => r.id === "run-0002");
    expect(stored).toEqual(open2);
    // No settings were stored: none are made.
    expect(await names()).toEqual([ZOTERO_SYNC_HISTORY_FILE]);
    const now = await both();
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect(await both()).toEqual(now);
  });

  it("the history stays at 200: the records already there first, then as many carried ones as fit", async () => {
    const lib = (start: number, n: number): ZoteroSyncRun[] => Array.from({ length: n }, (_, i) => runRec(start + i, { projectId: "p2" }));
    await writeFile(join(dir, ZOTERO_SYNC_HISTORY_FILE), JSON.stringify({ v: 1, libraries: { [L]: lib(1000, 100), [R]: lib(3000, 150) } }));
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    const there = await ids(R);
    expect(there).toHaveLength(200);
    expect(there).toEqual([...lib(3000, 150), ...lib(1000, 50)].map((r) => r.id));
    expect(await ids(L)).toEqual([]);
    expect(await names()).toEqual([ZOTERO_SYNC_HISTORY_FILE]);
  });

  it("the history is full where the projects stayed: a back-off still running arrives all the same, the oldest other records give way, and a second call changes no byte", async () => {
    const own = Array.from({ length: 200 }, (_, i) => runRec(3000 + i, { projectId: "p9" }));
    const b1 = runRec(1, { projectId: "p2", backoffUntil: "2027-03-13T11:00:00.000Z" }); // named, ran out
    const b2 = runRec(2, { projectId: "p2", backoffUntil: later(2) }); // named, running
    const b3 = runRec(3, { projectId: "p1", backoffUntil: later(5) }); // not named, running
    await writeFile(join(dir, ZOTERO_SYNC_HISTORY_FILE), JSON.stringify({ v: 1, libraries: { [L]: [b3, b2, b1], [R]: own } }));
    await writeZoteroSyncSettings(dir, L, settings([link("user:42", "p2")]));
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect(await rawRuns(R)).toEqual([...own.slice(0, 198).map((r) => r.id), "run-0003", "run-0002"]);
    expect(await rawRuns(L)).toEqual(["run-0003", "run-0002"]);
    const until = Date.parse(later(5));
    expect([zoteroHistoryBackoff(await readZoteroSyncHistory(dir, L)), zoteroHistoryBackoff(await readZoteroSyncHistory(dir, R))]).toEqual([until, until]);
    expect((await readZoteroSyncSettings(dir, R)).links).toEqual([link("user:42", "p2")]);
    const now = await both();
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect(await both()).toEqual(now);
    // Only a record of a project that is not named holds a back-off, and the history there is full: it is still copied.
    await writeFile(join(dir, ZOTERO_SYNC_HISTORY_FILE), JSON.stringify({ v: 1, libraries: { [L]: [b3], [R]: own } }));
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect(await rawRuns(R)).toEqual([...own.slice(0, 199).map((r) => r.id), "run-0003"]);
    expect(await rawRuns(L)).toEqual(["run-0003"]);
  });

  it("the history cannot be WRITTEN (another program holds its lock all along): the carry fails as a busy file does and the settings stay byte for byte", async () => {
    await writeZoteroSyncSettings(dir, L, settings([link("user:42", "p2")]));
    await putZoteroSyncRun(dir, L, runRec(1, { projectId: "p2", backoffUntil: later(2) }));
    const before = await both();
    // The look takes no lock and succeeds; the write waits its five seconds for a lock that stays taken.
    const lock = join(dir, `${ZOTERO_SYNC_HISTORY_FILE}.lock`);
    await writeFile(lock, JSON.stringify({ token: "c".repeat(32), at: new Date().toISOString() }), { mode: 0o600 });
    try {
      await expect(carryZoteroSync(dir, L, R, ["p2"], NOW)).rejects.toMatchObject({ name: "ZoteroSyncFileBusyError" });
      expect(await both()).toEqual(before);
      expect(JSON.parse(await readFile(lock, "utf8")).token).toBe("c".repeat(32));
    } finally {
      await rm(lock, { force: true });
    }
    // Once the lock is free the next call carries both.
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect(await ids(R)).toEqual(["run-0001"]);
    expect((await readZoteroSyncSettings(dir, R)).links).toEqual([link("user:42", "p2")]);
  }, 20_000);

  it("a back-off still running is known to both halves, whatever its project; one that ran out goes with its project only", async () => {
    await putZoteroSyncRun(dir, L, runRec(1, { projectId: "p1" }));
    await putZoteroSyncRun(dir, L, runRec(2, { projectId: "p1", backoffUntil: "2027-03-13T10:00:00.000Z" })); // not named, ran out
    await putZoteroSyncRun(dir, L, runRec(3, { projectId: "p2", backoffUntil: "2027-03-13T11:00:00.000Z" })); // named, ran out
    await putZoteroSyncRun(dir, L, runRec(4, { projectId: "p2", backoffUntil: later(2) })); // named, running
    await putZoteroSyncRun(dir, L, runRec(5, { projectId: "p1", backoffUntil: later(5) })); // not named, running
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect(await ids(R)).toEqual(["run-0005", "run-0004", "run-0003"]);
    expect(await ids(L)).toEqual(["run-0005", "run-0004", "run-0002", "run-0001"]);
    const until = Date.parse(later(5));
    expect([zoteroHistoryBackoff(await readZoteroSyncHistory(dir, L)), zoteroHistoryBackoff(await readZoteroSyncHistory(dir, R))]).toEqual([until, until]);
    const now = await both();
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect(await both()).toEqual(now);
    // Exactly at its end a back-off holds nothing any more.
    await putZoteroSyncRun(dir, "l3", runRec(8, { projectId: "p1", backoffUntil: NOW.toISOString() }));
    await putZoteroSyncRun(dir, "l3", runRec(9, { projectId: "p2" }));
    await carryZoteroSync(dir, "l3", "r3", ["p2"], NOW);
    expect([await ids("l3"), await ids("r3")]).toEqual([["run-0008"], ["run-0009"]]);
  });

  it("the library that stays has settings of its own: they stay, a Zotero library linked there keeps that link, and no more than 20 links are ever written", async () => {
    await writeZoteroSyncSettings(dir, R, settings([link("user:42", "p9", { fullDone: true })], { automatic: false, everyMinutes: 30 }));
    await writeZoteroSyncSettings(dir, L, settings([link("user:42", "p2"), link("group:9", "p2"), link("group:8", "p1")], { everyMinutes: 240 }));
    await pauseLink(dir, L, "user:42", "undone");
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect(await readZoteroSyncSettings(dir, R)).toEqual({ automatic: false, everyMinutes: 30, links: [link("user:42", "p9", { fullDone: true }), link("group:9", "p2")] });
    expect(await readZoteroSyncSettings(dir, L)).toEqual(settings([link("group:8", "p1")], { everyMinutes: 240 }));

    // 19 links there and two to come: one fits, the other stays where it was; 20 there: none goes, and nothing is written.
    const many = (n: number) => Array.from({ length: n }, (_, i) => link(`group:${100 + i}`, "q"));
    await writeZoteroSyncSettings(dir, "r19", settings(many(19)));
    await writeZoteroSyncSettings(dir, "l19", settings([link("group:21", "p2"), link("user:5", "p1"), link("group:22", "p2")]));
    await carryZoteroSync(dir, "l19", "r19", ["p2"], NOW);
    expect((await readZoteroSyncSettings(dir, "r19")).links).toEqual([...many(19), link("group:21", "p2")]);
    expect((await readZoteroSyncSettings(dir, "l19")).links).toEqual([link("user:5", "p1"), link("group:22", "p2")]);
    const now = await both();
    await carryZoteroSync(dir, "l19", "r19", ["p2"], NOW);
    expect(await both()).toEqual(now);
    // The file is one its own check takes: nothing was set aside, and the first library's settings are still read.
    expect(await names()).toEqual([ZOTERO_SYNC_FILE]);
    expect((await readZoteroSyncSettings(dir, R)).links).toHaveLength(2);
  });

  it("a carry cut between its two writes (the runs there, the link not yet) is finished by the next one", async () => {
    await writeZoteroSyncSettings(dir, L, settings([link("user:42", "p2", { fullDone: true })]));
    await pauseLink(dir, L, "user:42", "undone");
    await putZoteroSyncRun(dir, R, runRec(1, { projectId: "p2" }));
    await putZoteroSyncRun(dir, L, runRec(2, { projectId: "p1" }));
    const history = await raw(ZOTERO_SYNC_HISTORY_FILE);
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect(await raw(ZOTERO_SYNC_HISTORY_FILE)).toBe(history);
    expect((await readZoteroSyncSettings(dir, R)).links).toEqual([link("user:42", "p2", { fullDone: true, paused: "undone" })]);
    expect((await readZoteroSyncSettings(dir, L)).links).toEqual([]);
  });

  it("nothing stored, no project named, the same number twice or a number the files refuse: no file is made and none is changed", async () => {
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect(await names()).toEqual([]);
    await writeZoteroSyncSettings(dir, L, settings([link("user:42", "p2")]));
    await putZoteroSyncRun(dir, L, runRec(1, { projectId: "p2" }));
    const before = await both();
    const files = await names();
    await carryZoteroSync(dir, L, R, [], NOW);
    await carryZoteroSync(dir, L, L, ["p2"], NOW);
    await carryZoteroSync(dir, L, "not a number", ["p2"], NOW);
    await carryZoteroSync(dir, "not a number", R, ["p2"], NOW);
    await carryZoteroSync(dir, L, R, ["p-unknown"], NOW);
    await carryZoteroSync(dir, "lib-unknown", R, ["p2"], NOW);
    expect(await both()).toEqual(before);
    expect(await names()).toEqual(files);
  });

  it("the history cannot be read, or was written by a newer version: the settings stay byte for byte, so no link goes where a back-off is not known", async () => {
    await writeZoteroSyncSettings(dir, L, settings([link("user:42", "p2")]));
    const before = await raw(ZOTERO_SYNC_FILE);
    // A folder in the file's place: every reading fails.
    await mkdir(join(dir, ZOTERO_SYNC_HISTORY_FILE));
    await expect(carryZoteroSync(dir, L, R, ["p2"], NOW)).rejects.toBeInstanceOf(ZoteroSyncFileUnreadableError);
    expect(await raw(ZOTERO_SYNC_FILE)).toBe(before);
    await rm(join(dir, ZOTERO_SYNC_HISTORY_FILE), { recursive: true });
    const newer = JSON.stringify({ v: 2, libraries: { [L]: [{ future: true }] } });
    await writeFile(join(dir, ZOTERO_SYNC_HISTORY_FILE), newer);
    await expect(carryZoteroSync(dir, L, R, ["p2"], NOW)).rejects.toBeInstanceOf(ZoteroSyncFileNewerError);
    expect(await both()).toEqual([before, newer]);
    expect(await names()).toEqual([ZOTERO_SYNC_HISTORY_FILE, ZOTERO_SYNC_FILE].sort());
    // A history with damaged content is set aside, as on every reading, and starts empty: it holds no back-off, and the link goes.
    await writeFile(join(dir, ZOTERO_SYNC_HISTORY_FILE), "{ damaged");
    await carryZoteroSync(dir, L, R, ["p2"], NOW);
    expect((await readZoteroSyncSettings(dir, R)).links).toEqual([link("user:42", "p2")]);
    expect((await names()).filter((n) => n.includes(".unreadable-"))).toHaveLength(1);
  });

  it("settings written by a newer version are left byte for byte and are not set aside; the runs still go", async () => {
    const newer = JSON.stringify({ v: 2, libraries: { [L]: { future: true } } });
    await writeFile(join(dir, ZOTERO_SYNC_FILE), newer);
    await putZoteroSyncRun(dir, L, runRec(1, { projectId: "p2" }));
    const said: string[] = [];
    await carryZoteroSync(dir, L, R, ["p2"], NOW, { onNewer: (n) => said.push(n) });
    expect(await raw(ZOTERO_SYNC_FILE)).toBe(newer);
    expect((await names()).filter((n) => n.includes(".unreadable-"))).toEqual([]);
    expect(said).toEqual([ZOTERO_SYNC_FILE]);
    expect([await ids(L), await ids(R)]).toEqual([[], ["run-0001"]]);
  });
});
