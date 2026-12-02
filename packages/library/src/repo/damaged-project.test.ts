/**
 * FR-803 (R796): a project whose record file (`project.json`) is damaged no longer stops the whole library from opening.
 * Torn (cut short), not JSON, JSON of the wrong shape, empty, or missing while the folder keeps the other marks of a
 * project: the library opens, the other projects load, list, take changes, are indexed, backed up and checked as if that
 * folder were not there, and the damaged one is said once through the library's integrity warnings
 * (`project-record-damaged`, its folder as `file`). Nothing in that folder is ever written, moved or deleted by the app:
 * not by the opening (no roll-back of an interrupted change there), the index rebuild, "Check library", a backup, a new
 * project, a restore, or a move (which refuses, as it did). Real files under a temporary root.
 */
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import { backupIfDue, backupProject, restoreBackup } from "../export/backup.js";
import { OPEN_GOV, addSource, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import { IndexHandle } from "../index/db.js";
import { rebuildIndex } from "../index/rebuild.js";
import { search } from "../index/search.js";
import { openLibrary } from "../library.js";
import { deleteOldCopy, executeMove, planMove } from "../move.js";
import { destroyRaw } from "../retention.js";
import { checkIntegrity } from "../reconnect.js";
import type { Tx } from "./mutate.js";
import { SimulatedCrash, openTestRepo, seams } from "./testing.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-damaged-project-");
});
afterEach(async () => {
  seams.crashAt = undefined;
  seams.failUndo = undefined;
  await kit.close();
});

const STORE = { action: "store" as const, store: { identifiable: false, hasLocation: false } };

/** The library opened again from its folder (by another handle), read-write. */
async function openAgain() {
  await kit.lib.close();
  const lib = await openLibrary(kit.lib.root, {
    clock: () => new Date(),
    deviceId: "dev-B",
    hostname: "host-B",
    pid: process.pid,
    isPidAlive: () => true,
    appConfigDir: join(kit.tmp, "config"),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
  });
  onTestFinished(() => lib.close());
  const ring = new KeyRing();
  onTestFinished(() => ring.clear());
  const repo = await openTestRepo(lib, ring, { tz: "UTC", scryptN: 2 ** 10 });
  kit.repo = repo;
  return { lib, repo, ring };
}

/** Every file and folder under `dir`, by its path there: a file by the sha256 of its bytes, a folder as "dir". */
async function hashes(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string) => {
    for (const e of await readdir(join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        out[r] = "dir";
        await walk(r);
      } else out[r] = createHash("sha256").update(await readFile(join(dir, r))).digest("hex");
    }
  };
  await walk("");
  return out;
}

type Damage = "torn" | "not JSON" | "the wrong shape" | "empty" | "missing" | "a folder";
const DAMAGES: Damage[] = ["torn", "not JSON", "the wrong shape", "empty", "missing", "a folder"];

async function damage(folder: string, how: Damage): Promise<void> {
  const file = join(folder, "project.json");
  const raw = await readFile(file);
  if (how === "torn") await writeFile(file, raw.subarray(0, Math.floor(raw.length / 2)));
  else if (how === "not JSON") await writeFile(file, "this is not a project record\n");
  else if (how === "the wrong shape") await writeFile(file, JSON.stringify({ formatVersion: 1, project: { id: 7, name: ["not", "a", "name"] } }));
  else if (how === "empty") await writeFile(file, "");
  else if (how === "a folder") {
    // R798 3: a project.json that is a folder (EISDIR) is damaged too.
    await rm(file);
    await mkdir(file);
  } else await rm(file);
}

const DAMAGED_WARNING = { projectId: "*", kind: "project-record-damaged", file: "Projects/Damaged" };
const UNREADABLE_WARNING = { projectId: "*", kind: "project-record-unreadable", file: "Projects/Damaged" };
/** Root reads every file whatever its permissions: the tests of a record that cannot be opened run as another user (`pnpm test:nonroot`). */
const asRoot = process.getuid?.() === 0;

describe("FR-803: a project whose project.json is damaged", () => {
  it.each(DAMAGES)("%s: the library opens, the other project loads, takes a change, is indexed and checked; the damaged one is said once and its folder is unchanged", async (how) => {
    const good = await makeProject(kit, OPEN_GOV, false, "Good");
    const bad = await makeProject(kit, OPEN_GOV, false, "Damaged");
    const before = await addSource(kit, good, { title: "Before the damage" });
    await addSource(kit, bad, { title: "In the damaged project" });
    const folder = join(kit.lib.root, "Projects", "Damaged");
    await damage(folder, how);
    const kept = await hashes(folder);

    const { lib, repo, ring } = await openAgain();
    expect(lib.mode).toBe("read-write");
    expect(repo.listProjects().map((p) => p.id)).toEqual([good.id]);
    expect(() => repo.getProject(bad.id)).toThrow();
    expect((await repo.getSource(good.id, before.source.id)).source.id).toBe(before.source.id);
    // Said once, by its folder; the detail never names the folder (it is the researcher's own text).
    const said = repo.integrityWarnings.filter((w) => w.kind === "project-record-damaged");
    expect(said).toEqual([expect.objectContaining(DAMAGED_WARNING)]);
    expect(said[0]!.detail).not.toContain("Damaged");
    expect(repo.integrityWarnings.filter((w) => w.kind !== "project-record-damaged")).toEqual([]);
    // A governed change in the other project.
    const file = await scratchFile(kit, "after.pdf", "%PDF-1.4 after the damage");
    const added = await addSource(kit, repo.getProject(good.id), { title: "After the damage", files: [{ path: file, role: "original", handling: "copy" }] });
    expect(await readFile(join(lib.root, added.assets[0]!.path), "utf8")).toBe("%PDF-1.4 after the damage");
    // "Rebuild library from folder" and "Check library": as if the folder were not there (no error row for it).
    const handle = new IndexHandle(lib.root);
    onTestFinished(() => handle.close());
    expect(await rebuildIndex(handle, ring, lib)).toMatchObject({ indexed: 2, errors: [] });
    expect((await checkIntegrity(lib, "full", { keyRing: ring })).errors).toEqual([]);
    expect(await hashes(folder)).toEqual(kept);
  });

  it.skipIf(asRoot)("R798 3: a project.json that cannot be opened (EACCES): the library opens without that project, says it by a warning of its own kind, and nothing in its folder changes", async () => {
    const good = await makeProject(kit, OPEN_GOV, false, "Good");
    const bad = await makeProject(kit, OPEN_GOV, false, "Damaged");
    await addSource(kit, bad, { title: "In the unreadable project" });
    const folder = join(kit.lib.root, "Projects", "Damaged");
    const record = join(folder, "project.json");
    const kept = await hashes(folder);
    await chmod(record, 0o000);
    onTestFinished(() => chmod(record, 0o644).catch(() => {}));
    await expect(readFile(record)).rejects.toMatchObject({ code: "EACCES" });

    const { lib, repo, ring } = await openAgain();
    expect(lib.mode).toBe("read-write");
    expect(repo.listProjects().map((p) => p.id)).toEqual([good.id]);
    const said = repo.integrityWarnings.filter((w) => w.kind === "project-record-unreadable");
    expect(said).toEqual([expect.objectContaining(UNREADABLE_WARNING)]);
    expect(said[0]!.detail).not.toContain("Damaged");
    expect(repo.integrityWarnings.filter((w) => w.kind !== "project-record-unreadable")).toEqual([]);
    await addSource(kit, repo.getProject(good.id), { title: "After" });
    const handle = new IndexHandle(lib.root);
    onTestFinished(() => handle.close());
    expect(await rebuildIndex(handle, ring, lib)).toMatchObject({ indexed: 1, errors: [] });
    expect((await checkIntegrity(lib, "full", { keyRing: ring })).errors).toEqual([]);
    const fresh = await repo.createProject({ name: "Damaged", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    expect(fresh.project.folder).not.toBe("Projects/Damaged");
    await chmod(record, 0o644);
    expect(await hashes(folder)).toEqual(kept);
  });

  it("an encrypted project whose project.json is torn: the same", async () => {
    const good = await makeProject(kit, OPEN_GOV, false, "Good");
    await makeProject(kit, OPEN_GOV, true, "Damaged");
    const folder = join(kit.lib.root, "Projects", "Damaged");
    await damage(folder, "torn");
    const kept = await hashes(folder);
    const { lib, repo, ring } = await openAgain();
    expect(repo.listProjects().map((p) => p.id)).toEqual([good.id]);
    expect(repo.integrityWarnings).toEqual([expect.objectContaining(DAMAGED_WARNING)]);
    const handle = new IndexHandle(lib.root);
    onTestFinished(() => handle.close());
    expect(await rebuildIndex(handle, ring, lib)).toMatchObject({ errors: [] });
    expect((await checkIntegrity(lib, "full", { keyRing: ring })).errors).toEqual([]);
    expect(await hashes(folder)).toEqual(kept);
  });

  it("a folder in Projects/ with no project.json and no other mark of a project (a note, an empty folder) is still not a project and is not said", async () => {
    const good = await makeProject(kit, OPEN_GOV, false, "Good");
    await writeFile(join(kit.lib.root, "Projects", "a note.txt"), "x");
    await mkdir(join(kit.lib.root, "Projects", "Empty"));
    await mkdir(join(kit.lib.root, "Projects", "Notes"));
    await writeFile(join(kit.lib.root, "Projects", "Notes", "todo.txt"), "x");
    const { repo } = await openAgain();
    expect(repo.listProjects().map((p) => p.id)).toEqual([good.id]);
    expect(repo.integrityWarnings).toEqual([]);
  });

  it("an interrupted change in the damaged project is not rolled back at the opening: nothing in its folder changes; the other project takes changes", async () => {
    const good = await makeProject(kit, OPEN_GOV, false, "Good");
    const bad = await makeProject(kit, OPEN_GOV, false, "Damaged");
    seams.crashAt = "before-audit";
    await expect(
      kit.repo.mutate(bad.id, STORE, async (tx: Tx) => {
        await tx.writeFile("Projects/Damaged/half-made.txt", "a change that did not finish\n");
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    seams.crashAt = undefined;
    const folder = join(kit.lib.root, "Projects", "Damaged");
    // Of the wrong shape with its id kept: the marker still matches the folder, so recovery would act on it (a torn
    // record already makes the marker unreadable as one of that project, and nothing is done with it).
    const record = JSON.parse(await readFile(join(folder, "project.json"), "utf8")) as { project: Record<string, unknown> };
    record.project.name = 42;
    await writeFile(join(folder, "project.json"), JSON.stringify(record));
    const kept = await hashes(folder);
    expect(Object.keys(kept)).toContain("half-made.txt");
    const { repo } = await openAgain();
    expect(await hashes(folder)).toEqual(kept);
    expect(repo.listProjects().map((p) => p.id)).toEqual([good.id]);
    expect(repo.integrityWarnings).toContainEqual(expect.objectContaining(DAMAGED_WARNING));
    await addSource(kit, repo.getProject(good.id), { title: "After the damage" });
    expect(await hashes(folder)).toEqual(kept);
  });

  it("R798 6: a choice recorded for an interrupted change in the damaged project (not yet carried out) is not completed at the opening: nothing in its folder changes", async () => {
    await makeProject(kit, OPEN_GOV, false, "Good");
    const bad = await makeProject(kit, OPEN_GOV, false, "Damaged");
    seams.crashAt = "before-audit";
    await expect(
      kit.repo.mutate(bad.id, STORE, async (tx: Tx) => {
        await tx.writeFile("Projects/Damaged/half-made.txt", "a change that did not finish\n");
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    seams.crashAt = undefined;
    // Its roll-back at the opening fails part-way: the change waits for the researcher's choice.
    seams.failUndo = "created";
    onTestFinished(() => {
      seams.failUndo = undefined;
    });
    const first = await openAgain();
    seams.failUndo = undefined;
    const [pw] = await first.repo.pendingWrites();
    expect(pw).toMatchObject({ projectId: bad.id, canRollBack: true });
    // "Roll it back" is chosen and recorded, and the app stops before carrying it out.
    seams.crashAt = "before-changes";
    await expect(first.repo.resolvePendingWrite(pw!.txn, "roll-back")).rejects.toBeInstanceOf(SimulatedCrash);
    seams.crashAt = undefined;
    const folder = join(kit.lib.root, "Projects", "Damaged");
    const record = JSON.parse(await readFile(join(folder, "project.json"), "utf8")) as { project: Record<string, unknown> };
    record.project.name = 42; // of the wrong shape with its id kept: the marker still matches the folder
    await writeFile(join(folder, "project.json"), JSON.stringify(record));
    const kept = await hashes(folder);
    const markers = await readdir(join(kit.lib.root, ".tmp"));
    await first.lib.close();
    const { repo } = await openAgain();
    expect(await hashes(folder)).toEqual(kept);
    expect(await readdir(join(kit.lib.root, ".tmp"))).toEqual(expect.arrayContaining(markers.filter((n) => n.startsWith("txn-"))));
    expect(repo.integrityWarnings).toContainEqual(expect.objectContaining(DAMAGED_WARNING));
  });

  it("R798 5: an interrupted change in a damaged folder is not offered (the list of interrupted changes) nor counted by a read-only opening; once the record is repaired, it is, and the next opening rolls it back", async () => {
    const good = await makeProject(kit, OPEN_GOV, false, "Good");
    const bad = await makeProject(kit, OPEN_GOV, false, "Damaged");
    seams.crashAt = "before-audit";
    await expect(
      kit.repo.mutate(bad.id, STORE, async (tx: Tx) => {
        await tx.writeFile("Projects/Damaged/half-made.txt", "a change that did not finish\n");
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    seams.crashAt = undefined;
    const folder = join(kit.lib.root, "Projects", "Damaged");
    const goodCopy = await readFile(join(folder, "project.json"));
    const record = JSON.parse(goodCopy.toString("utf8")) as { project: Record<string, unknown> };
    record.project.name = 42; // of the wrong shape with its id kept: the marker still names this folder's project
    await writeFile(join(folder, "project.json"), JSON.stringify(record));
    const { lib, repo } = await openAgain();
    expect(repo.listProjects().map((p) => p.id)).toEqual([good.id]);
    expect(await repo.pendingWrites()).toEqual([]);
    /** A read-only opening beside the writable one (another device holds the lock). */
    const readOnly = async () => {
      const ro = await openLibrary(lib.root, {
        clock: () => new Date(),
        deviceId: "dev-C",
        hostname: "host-C",
        pid: 99,
        isPidAlive: () => true,
        appConfigDir: join(kit.tmp, "config-C"),
        settleMs: 0,
        setInterval: () => ({}),
        clearInterval: () => {},
      });
      onTestFinished(() => ro.close());
      expect(ro.mode).toBe("read-only");
      return { ro, repo: await openTestRepo(ro, new KeyRing(), { tz: "UTC", scryptN: 2 ** 10 }) };
    };
    const first = await readOnly();
    expect(first.repo.integrityWarnings.filter((w) => w.kind === "incomplete-write-pending")).toEqual([]);
    expect(await first.repo.pendingWrites()).toEqual([]);
    await first.ro.close();
    // Repaired: counted and listed as any other, and the next writable opening rolls it back.
    await writeFile(join(folder, "project.json"), goodCopy);
    const second = await readOnly();
    expect(second.repo.integrityWarnings.filter((w) => w.kind === "incomplete-write-pending").map((w) => w.detail)).toEqual([
      "1 interrupted change(s) will be finished or rolled back when the library is opened read-write",
    ]);
    expect((await second.repo.pendingWrites()).map((p) => p.projectId)).toEqual([bad.id]);
    await second.ro.close();
    await lib.close();
    const again = await openAgain();
    expect(again.repo.listProjects().map((p) => p.id).sort()).toEqual([good.id, bad.id].sort());
    expect(again.repo.integrityWarnings.map((w) => w.kind)).toContain("rolled-back-incomplete-write");
    expect(Object.keys(await hashes(folder))).not.toContain("half-made.txt");
    expect(await again.repo.pendingWrites()).toEqual([]);
  });

  it("a backup (made by hand and by the daily check), a new project of the same name and a restore of the damaged project's backup leave its folder exactly as it was", async () => {
    const good = await makeProject(kit, OPEN_GOV, false, "Good");
    const bad = await makeProject(kit, OPEN_GOV, false, "Damaged");
    await addSource(kit, good, { title: "A paper" });
    await addSource(kit, bad, { title: "Kept by the backup" });
    const saved = await backupProject(kit.repo, bad.id);
    const folder = join(kit.lib.root, "Projects", "Damaged");
    await damage(folder, "not JSON");
    const kept = await hashes(folder);
    const { repo } = await openAgain();

    await backupProject(repo, good.id);
    await backupIfDue(repo, good.id, new Date(Date.now() + 2 * 86_400_000));
    expect(await hashes(folder)).toEqual(kept);

    const fresh = await repo.createProject({ name: "Damaged", governanceYaml: OPEN_GOV, encryption: { enabled: false } });
    expect(fresh.project.folder).not.toBe("Projects/Damaged");
    expect(await hashes(folder)).toEqual(kept);

    // Restore brings the project back as a project of its own, in a folder of its own, beside the damaged one.
    const restored = await restoreBackup(repo, saved.path);
    expect(restored.folder).not.toBe("Projects/Damaged");
    expect(repo.listProjects().map((p) => p.id)).toContain(restored.projectId);
    const [sid] = repo.listSourceIds(restored.projectId);
    expect((await repo.getSource(restored.projectId, sid!)).source.title.variants[0]!.value).toBe("Kept by the backup");
    expect(await hashes(folder)).toEqual(kept);
  });

  it("a record damaged AFTER the opening (a loaded project): \"Check library\" says it and the rebuild reports it, as before, and keeps that project found by search", async () => {
    const good = await makeProject(kit, OPEN_GOV, false, "Good");
    const held = await makeProject(kit, OPEN_GOV, false, "Damaged");
    await addSource(kit, good, { title: "Elsewhere" });
    await addSource(kit, held, { title: "Ledgers of the harbour" });
    // Torn while the library is open: the opening saw a healthy record, so it said nothing.
    await damage(join(kit.lib.root, "Projects", "Damaged"), "torn");
    expect(kit.repo.listProjects().map((p) => p.id).sort()).toEqual([good.id, held.id].sort());
    expect(kit.repo.integrityWarnings.filter((w) => w.kind === "project-record-damaged")).toEqual([]);

    const check = await checkIntegrity(kit.lib, "full", { keyRing: kit.ring });
    expect(check.errors).toEqual([{ path: "Projects/Damaged/project.json", message: expect.stringMatching(/^project\.json: /) }]);
    const handle = new IndexHandle(kit.lib.root);
    onTestFinished(() => handle.close());
    const rebuilt = await rebuildIndex(handle, kit.ring, kit.lib);
    expect(rebuilt.errors).toEqual([{ folder: "Projects/Damaged", message: expect.stringMatching(/^project\.json: /) }]);
    // The repository still holds the project: its rows are not dropped from the index.
    expect(search(handle.db, { text: "harbour" }).items.map((s) => s.id)).toHaveLength(1);
    expect(search(handle.db, { projectId: held.id }).total).toBe(1);
    expect(search(handle.db, { projectId: good.id }).total).toBe(1);
  });

  it("a folder the opening said and that is repaired while the library is open stays left out by the rebuild and the check until the library is opened again", async () => {
    const good = await makeProject(kit, OPEN_GOV, false, "Good");
    const bad = await makeProject(kit, OPEN_GOV, false, "Damaged");
    await addSource(kit, good, { title: "Elsewhere" });
    await addSource(kit, bad, { title: "Ledgers of the harbour" });
    const folder = join(kit.lib.root, "Projects", "Damaged");
    const goodCopy = await readFile(join(folder, "project.json"));
    await damage(folder, "not JSON");
    const { lib, repo, ring } = await openAgain();
    expect(repo.integrityWarnings).toEqual([expect.objectContaining(DAMAGED_WARNING)]);
    // Repaired while open: the list does not show it, and neither do the index nor the check.
    await writeFile(join(folder, "project.json"), goodCopy);
    expect(repo.listProjects().map((p) => p.id)).toEqual([good.id]);
    const handle = new IndexHandle(lib.root);
    onTestFinished(() => handle.close());
    expect(await rebuildIndex(handle, ring, lib)).toMatchObject({ indexed: 1, errors: [] });
    expect(search(handle.db, { projectId: bad.id }).total).toBe(0);
    expect(search(handle.db, { text: "harbour" }).total).toBe(0);
    expect((await checkIntegrity(lib, "full", { keyRing: ring })).errors).toEqual([]);
    handle.close();
    // Opened again: it is back, and indexed.
    await lib.close();
    const again = await openAgain();
    expect(again.repo.listProjects().map((p) => p.id).sort()).toEqual([good.id, bad.id].sort());
    expect(again.repo.integrityWarnings).toEqual([]);
    const h2 = new IndexHandle(again.lib.root);
    onTestFinished(() => h2.close());
    expect(await rebuildIndex(h2, again.ring, again.lib)).toMatchObject({ indexed: 2, errors: [] });
    expect(search(h2.db, { projectId: bad.id }).total).toBe(1);
  });

  it("R798 8: what the app itself leaves in Projects/ (an interrupted creation, a destruction under the retention rule, a split move and the deletion of its old copy) is never called damaged", async () => {
    const leaving = await makeProject(kit, OPEN_GOV, false, "Leaving");
    const staying = await makeProject(kit, OPEN_GOV, false, "Staying");
    const destroyed = await makeProject(kit, OPEN_GOV, false, "Destroyed");
    await addSource(kit, leaving, { title: "Goes with the split" });
    const raw = await addSource(kit, destroyed, {
      title: "Raw interview",
      files: [{ path: await scratchFile(kit, "raw.pdf", "%PDF-1.4 raw"), role: "original", handling: "copy" }],
    });
    // A destruction under the retention rule: the file goes, a certificate stays in the project's retention/ folder.
    await destroyRaw(kit.repo, destroyed.id, [raw.assets[0]!.id], "tester");
    expect(await readdir(join(kit.lib.root, destroyed.folder, "retention"))).not.toEqual([]);
    // What a crash in the middle of creating a project leaves: its staging folder, with no record yet.
    const staging = join(kit.lib.root, "Projects", ".creating-00000000-0000-4000-8000-000000000000");
    await mkdir(join(staging, "Sources"), { recursive: true });
    await mkdir(join(staging, "audit"));
    await writeFile(join(staging, "governance.yaml"), OPEN_GOV);
    const saidOf = (r: { integrityWarnings: ReadonlyArray<{ kind: string }> }) =>
      r.integrityWarnings.filter((w) => w.kind === "project-record-damaged" || w.kind === "project-record-unreadable");
    const opened = await openAgain();
    expect(saidOf(opened.repo)).toEqual([]);
    expect(opened.repo.listProjects()).toHaveLength(3);

    // A split move: "Leaving" goes to a new library; the old folder stays as the library of the other two.
    const deps = {
      clock: () => new Date(),
      deviceId: "dev-A",
      hostname: "host-A",
      pid: process.pid,
      isPidAlive: () => true,
      appConfigDir: join(kit.tmp, "config"),
      settleMs: 0,
      setInterval: () => ({}),
      clearInterval: () => {},
    };
    const env = { homeDir: join(kit.tmp, "home"), platform: "linux" as const, mounts: [{ path: "/", removable: false, network: false }] };
    const res = await executeMove(opened.lib, join(kit.tmp, "Split"), { deps, env, excludeProjectIds: [staying.id, destroyed.id], sourceRepo: opened.repo });
    expect(Object.keys(await hashes(join(kit.lib.root, leaving.folder)))).toContain("MOVED.json");
    await opened.lib.close();
    const first = await openAgain();
    expect(first.repo.listProjects().map((p) => p.id).sort()).toEqual([staying.id, destroyed.id].sort());
    expect(saidOf(first.repo)).toEqual([]);
    // Its old copy deleted (the remaining library closed): the moved folder goes.
    await first.lib.close();
    await deleteOldCopy(kit.lib.root, res.confirmToken, { deps });
    expect(await readdir(join(kit.lib.root, "Projects"))).not.toContain(leaving.folder.slice("Projects/".length));
    const second = await openAgain();
    expect(saidOf(second.repo)).toEqual([]);
    expect(second.repo.listProjects().map((p) => p.id).sort()).toEqual([staying.id, destroyed.id].sort());
    const handle = new IndexHandle(second.lib.root);
    onTestFinished(() => handle.close());
    expect((await rebuildIndex(handle, second.ring, second.lib)).errors).toEqual([]);
    expect((await checkIntegrity(second.lib, "full", { keyRing: second.ring })).errors).toEqual([]);
  });

  it("Move library refuses before it copies anything, as it did, naming the folder; the folder is unchanged", async () => {
    await makeProject(kit, OPEN_GOV, false, "Good");
    await makeProject(kit, OPEN_GOV, false, "Damaged");
    const folder = join(kit.lib.root, "Projects", "Damaged");
    await damage(folder, "empty");
    const kept = await hashes(folder);
    const { lib } = await openAgain();
    const env = { homeDir: join(kit.tmp, "home"), platform: "linux" as const, mounts: [{ path: "/", removable: false, network: false }] };
    await expect(planMove(lib, join(kit.tmp, "Dest"), env)).rejects.toMatchObject({ code: "unreadable-project" });
    expect(await hashes(folder)).toEqual(kept);
  });
});

describe("FR-803, second look S1: the old copy left by a whole move", () => {
  const deps = () => ({
    clock: () => new Date(),
    deviceId: "dev-A",
    hostname: "host-A",
    pid: process.pid,
    isPidAlive: () => true,
    appConfigDir: join(kit.tmp, "config"),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
  });
  const saidOf = (r: { integrityWarnings: ReadonlyArray<{ kind: string; file?: string }> }) =>
    r.integrityWarnings.filter((w) => w.kind === "project-record-damaged" || w.kind === "project-record-unreadable");

  /** The library at `root` opened by another handle, with its repository. */
  async function openAt(root: string) {
    const lib = await openLibrary(root, { ...deps(), deviceId: "dev-B", hostname: "host-B" });
    onTestFinished(() => lib.close());
    const ring = new KeyRing();
    onTestFinished(() => ring.clear());
    const repo = await openTestRepo(lib, ring, { tz: "UTC", scryptN: 2 ** 10 });
    return { lib, repo };
  }

  it("a file added in the old copy's Sources after the move, then \"Delete the old copy\": the old copy opens read-only as moved and calls nothing damaged; the leftover is untouched", async () => {
    const field = await makeProject(kit, OPEN_GOV, false, "Field");
    await addSource(kit, field, { title: "Moves with the library" });
    const env = { homeDir: join(kit.tmp, "home"), platform: "linux" as const, mounts: [{ path: "/", removable: false, network: false }] };
    const res = await executeMove(kit.lib, join(kit.tmp, "Moved"), { deps: deps(), env, sourceRepo: kit.repo });
    await kit.lib.close();
    const note = join(kit.lib.root, "Projects", "Field", "Sources", "my-note.txt");
    await writeFile(note, "a note written after the move\n");
    await deleteOldCopy(kit.lib.root, res.confirmToken, { deps: deps() });
    // What "Delete the old copy" kept: the note, the top MOVED.json; the project's record went.
    await expect(readFile(join(kit.lib.root, "Projects", "Field", "project.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await readFile(join(kit.lib.root, "MOVED.json"));
    const { lib, repo } = await openAt(kit.lib.root);
    expect(lib.mode).toBe("read-only");
    expect(lib.readOnlyReason).toBe("moved");
    expect(saidOf(repo)).toEqual([]);
    expect(await readFile(note, "utf8")).toBe("a note written after the move\n");
  });

  it("a deletion of the old copy cut short (the top MOVED.json, a project folder with Sources/ and no project.json): nothing is called damaged", async () => {
    await makeProject(kit, OPEN_GOV, false, "Field");
    await kit.lib.close();
    const folder = join(kit.lib.root, "Projects", "Field");
    await rm(join(folder, "project.json"));
    await rm(join(folder, "governance.yaml"), { force: true });
    await rm(join(folder, "audit"), { recursive: true, force: true });
    await mkdir(join(folder, "Sources"), { recursive: true });
    await writeFile(join(kit.lib.root, "MOVED.json"), JSON.stringify({ libraryId: kit.lib.id, movedAt: new Date().toISOString() }));
    const kept = await hashes(folder);
    const { lib, repo } = await openAt(kit.lib.root);
    expect(lib.mode).toBe("read-only");
    expect(lib.readOnlyReason).toBe("moved");
    expect(saidOf(repo)).toEqual([]);
    expect(await hashes(folder)).toEqual(kept);
  });

  it("guard: in such an old copy a project.json that is present and torn is still said as damaged", async () => {
    await makeProject(kit, OPEN_GOV, false, "Good");
    await makeProject(kit, OPEN_GOV, false, "Damaged");
    await kit.lib.close();
    await damage(join(kit.lib.root, "Projects", "Damaged"), "torn");
    await writeFile(join(kit.lib.root, "MOVED.json"), JSON.stringify({ libraryId: kit.lib.id, movedAt: new Date().toISOString() }));
    const { lib, repo } = await openAt(kit.lib.root);
    expect(lib.readOnlyReason).toBe("moved");
    expect(saidOf(repo)).toEqual([expect.objectContaining(DAMAGED_WARNING)]);
  });
});
