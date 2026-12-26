/**
 * FR-A16 (R379, WB2 I2): a destruction under the retention rule is true about the old copies of the
 * library that "Move library" leaves behind and this computer still lists. Such a copy that still
 * holds the destroyed files is named in the certificate as NOT destroyed (by the date of the move,
 * never by its path), and the project carries `destruction-old-copies-pending` until it is gone —
 * built as the pending backups' mechanism is (R147).
 */
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AuditEvent, Project, SourceFile } from "@ao/core";
import { DESTRUCTION_OLD_COPIES_PENDING_WARNING } from "@ao/shared";
import { buildHeader, CHUNK_SIZE } from "./crypto/format.js";
import type { Deps } from "./deps.js";
import { backupProject, listBackups, restoreBackup } from "./export/backup.js";
import { addSource, makeKit, makeProject, PASS, scratchFile, type Kit } from "./export/test-kit.js";
import { createLibrary, openLibrary, type Library } from "./library.js";
import type { LocationEnv } from "./location.js";
import { deleteOldCopy, executeMove, moveSeams } from "./move.js";
import { addPendingOldCopy, listPendingOldCopies, markPendingComplete, markPendingDeleted, type PendingOldCopy } from "./old-copies.js";
import { projectWarnings, type Repo } from "./repo/index.js";
import { openTestRepo } from "./repo/testing.js";
import {
  DESTRUCTION_NOTICE,
  destroyRaw,
  isVolumeRoot,
  OLD_PLACE_LOOK_MS,
  oldCopiesAwaitingDeletion,
  oldCopiesBehindWarning,
  oldCopyLookSeams,
  oldPlaceLook,
  readDestruction,
  resumeDestruction,
  type OldPlaceLook,
} from "./retention.js";

const WARNING = "destruction-old-copies-pending";
const MOVED_AT = "2026-11-10T09:30:00.000Z";
const DUE = new Date("2026-12-02T10:00:00.000Z");

const GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;

let kit: Kit;
let opened: Library[];
beforeEach(async () => {
  kit = await makeKit("ao-oldcopies-");
  opened = [];
});
afterEach(async () => {
  for (const l of opened) await l.close().catch(() => {});
  await kit.close();
});

/** This computer's deps; `computer: "B"` is another computer (its own device id and configuration folder). */
function deps(computer: "A" | "B" = "A"): Deps {
  return {
    clock: () => kit.clock.now,
    deviceId: `dev-${computer}`,
    hostname: `host-${computer}`,
    pid: process.pid,
    isPidAlive: () => true,
    appConfigDir: computer === "A" ? kit.lib.appConfigDir : join(kit.tmp, "config-B"),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
  };
}
const env = (): LocationEnv => ({ homeDir: join(kit.tmp, "home"), platform: "linux", mounts: [{ path: "/", removable: false, network: false }] });

async function rawSource(p: Project, content = "RAW interview audio bytes"): Promise<SourceFile> {
  const f = await scratchFile(kit, "interview.mp3", content);
  return addSource(kit, p, { type: "interview", title: "Interview one", identifiable: true, files: [{ path: f, role: "original", handling: "copy" }] });
}

async function openAt(root: string, computer: "A" | "B" = "A"): Promise<Repo> {
  const lib = await openLibrary(root, deps(computer));
  opened.push(lib);
  return openTestRepo(lib, kit.ring, { clock: () => kit.clock.now, tz: "UTC", actor: "tester", scryptN: 2 ** 10 });
}

/** A project with one raw original; the library is then moved (the old copy stays listed), and opened at its new place. */
async function movedLibrary(opts: { split?: boolean } = {}) {
  const p = await makeProject(kit, GOV, false, "Interviews");
  const sf = await rawSource(p);
  const other = opts.split ? await makeProject(kit, GOV, false, "Stays") : undefined;
  const dest = join(kit.tmp, "Moved");
  const res = await executeMove(kit.lib, dest, { deps: deps(), env: env(), sourceRepo: kit.repo, ...(other ? { excludeProjectIds: [other.id] } : {}) });
  const repo = await openAt(dest);
  return { p, sf, dest, res, repo, asset: sf.assets[0]! };
}

async function events(repo: Repo, root: string, p: Project): Promise<AuditEvent[]> {
  const dir = join(root, repo.getProject(p.id).folder, "audit");
  const { readdir } = await import("node:fs/promises");
  const out: AuditEvent[] = [];
  for (const f of (await readdir(dir)).sort()) for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line) as AuditEvent);
  return out;
}

describe("FR-A16: old copies of the library left by a move, at a destruction", () => {
  it("names a listed old copy that still holds the files as not destroyed, without any path, and raises the warning; the old copy is not touched", async () => {
    const { p, dest, repo, asset } = await movedLibrary();
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toEqual({
      status: "pending",
      notDestroyed: [{ movedAt: MOVED_AT, moveId: expect.any(String) }],
      note: expect.stringContaining("2026-11-10"),
    });
    expect(r.original.notice).toBe(DESTRUCTION_NOTICE);
    const text = await readFile(r.certificatePath, "utf8");
    expect(text).not.toContain(kit.lib.root);
    expect(text).not.toContain(dest);
    expect(text).not.toContain(kit.tmp);
    // The machine-readable record (the destruction's audit event) names it the same way, without a path.
    const ev = (await events(repo, dest, p)).find((e) => e.details?.op === "retention.destroy")!;
    expect(ev.details).toMatchObject({ oldCopiesNotDestroyed: [{ movedAt: MOVED_AT }] });
    expect(JSON.stringify(ev)).not.toContain(kit.tmp);
    // The warning, with its note.
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    expect(DESTRUCTION_OLD_COPIES_PENDING_WARNING).toBe(WARNING);
    // The sentence that fits is R409 d's (see the "R409 (d)" tests).
    expect(await oldCopiesAwaitingDeletion(repo, p.id)).toEqual([{ certificateFile: expect.stringMatching(/retention\/destruction-/u), oldCopies: [{ movedAt: MOVED_AT }] }]);
    // The destruction did not reach into the old copy (it is the researcher's to delete).
    expect(await readFile(join(kit.lib.root, ...asset.path.split("/")), "utf8")).toBe("RAW interview audio bytes");
    expect(existsSync(join(dest, ...asset.path.split("/")))).toBe(false);
  });

  it("the old copy deleted through the app: the warning ends, the certificate is amended and the audit log records it", async () => {
    kit.clock.now = DUE;
    const { p, dest, res, repo, asset } = await movedLibrary();
    kit.clock.now = new Date(DUE.getTime() + 3600_000);
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending" });
    const written = await readFile(r.certificatePath);
    await deleteOldCopy(kit.lib.root, res.confirmToken, { deps: deps(), destRepo: repo });
    expect(existsSync(join(kit.lib.root, ...asset.path.split("/")))).toBe(false);
    expect(await projectWarnings(repo, p.id)).not.toContain(WARNING);
    expect(await oldCopiesAwaitingDeletion(repo, p.id)).toEqual([]);
    const rec = await readDestruction(repo, p.id, r.certificatePath);
    expect((await readFile(r.certificatePath)).equals(written)).toBe(true);
    expect(rec.amendments).toHaveLength(1);
    expect(rec.amendments[0]!.content).toMatchObject({ oldCopies: { removed: [{ movedAt: DUE.toISOString() }], status: "deleted" } });
    expect(rec.certificate!.oldCopies).toMatchObject({ status: "deleted", removed: [{ movedAt: DUE.toISOString() }] });
    expect(rec.problem).toBeUndefined();
    const evs = await events(repo, dest, p);
    expect(evs.find((e) => e.details?.op === "retention.backups" && Array.isArray(e.details?.oldCopiesRemoved))).toBeDefined();
    expect(evs.find((e) => e.action === "retention.old-copies")).toMatchObject({ details: { status: "deleted" } });
    expect(JSON.stringify(evs)).not.toContain(kit.tmp);
  });

  it("an old copy whose offer expired (older than 24 hours) still counts; removed by hand, the next pass records it as no longer holding the data", async () => {
    const { p, repo, asset } = await movedLibrary();
    kit.clock.now = DUE; // three weeks after the move
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending", notDestroyed: [{ movedAt: MOVED_AT }] });
    // A pass while it is still there changes nothing.
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    expect((await readDestruction(repo, p.id, r.certificatePath)).amendments).toHaveLength(0);
    // The researcher deletes the old copy by hand.
    await rm(kit.lib.root, { recursive: true, force: true });
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).not.toContain(WARNING);
    const rec = await readDestruction(repo, p.id, r.certificatePath);
    expect(rec.certificate!.oldCopies).toMatchObject({ status: "no-longer-present", noLongerHolding: [{ movedAt: MOVED_AT }] });
  });

  it("an old copy that is not reachable (its disk unplugged) counts as still holding the files", async () => {
    const { p, repo, asset } = await movedLibrary();
    const listFile = join(kit.lib.appConfigDir, "pending-old-copies.json");
    const list = JSON.parse(await readFile(listFile, "utf8")) as { records: Array<{ oldRoot: string }> };
    list.records[0]!.oldRoot = join(kit.tmp, "Volumes", "Unplugged", "Lib");
    await writeFile(listFile, JSON.stringify(list));
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending" });
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
  });

  it("an old copy that no longer holds the project's files does not count", async () => {
    const { p, repo, asset } = await movedLibrary();
    await rm(join(kit.lib.root, ...repo.getProject(p.id).folder.split("/")), { recursive: true, force: true });
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    // An old copy is known to this computer, and none holds the data (R428 2).
    expect(r.original.oldCopies).toEqual({ status: "none", notDestroyed: [], note: "Old copies of the library left by a move: none known to this computer holds the destroyed data." }); // the line every certificate has (R409 b)
    expect(await projectWarnings(repo, p.id)).not.toContain(WARNING);
  });

  it("an old copy of another library does not count", async () => {
    const p = await makeProject(kit, GOV, false, "Interviews");
    const sf = await rawSource(p);
    // A folder that holds the same paths, listed for another library.
    const copy = join(kit.tmp, "OtherCopy");
    await mkdir(join(copy, ...sf.assets[0]!.path.split("/").slice(0, -1)), { recursive: true });
    await writeFile(join(copy, ...sf.assets[0]!.path.split("/")), "same bytes");
    const rec = await addPendingOldCopy(deps(), { oldRoot: copy, newRoot: join(kit.tmp, "Elsewhere"), libraryId: "another-library", split: false, movedFolders: [], movedProjectIds: ["another-project"], moveId: "m1" }, { files: {}, dirs: [] });
    await markPendingComplete(deps(), rec.id);
    kit.clock.now = DUE;
    const r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    expect(r.original.oldCopies).toEqual({ status: "none", notDestroyed: [], note: "Old copies of the library left by a move: none known to this computer." }); // the line every certificate has (R409 b)
    expect(await projectWarnings(kit.repo, p.id)).not.toContain(WARNING);
  });

  it("a list of old copies that cannot be read: the certificate says they could not be checked and the warning is raised; once readable, a pass checks", async () => {
    const p = await makeProject(kit, GOV, false, "Interviews");
    const sf = await rawSource(p);
    const listFile = join(kit.lib.appConfigDir, "pending-old-copies.json");
    await mkdir(listFile, { recursive: true }); // reading it fails (not "missing")
    kit.clock.now = DUE;
    const r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    expect(r.original.oldCopies).toEqual({ status: "unknown-pending", notDestroyed: [], note: expect.stringContaining("could not be checked") });
    expect(r.original.notice).toBe(DESTRUCTION_NOTICE);
    expect(await projectWarnings(kit.repo, p.id)).toContain(WARNING);
    expect(await oldCopiesAwaitingDeletion(kit.repo, p.id)).toEqual([{ certificateFile: expect.any(String), oldCopies: [], unchecked: true }]);
    // Still unreadable: the pass keeps the warning.
    await resumeDestruction(kit.repo, p.id);
    expect(await projectWarnings(kit.repo, p.id)).toContain(WARNING);
    // Readable again (and no old copy holds the files): checked, recorded, and the warning ends.
    await rm(listFile, { recursive: true });
    await resumeDestruction(kit.repo, p.id);
    expect(await projectWarnings(kit.repo, p.id)).not.toContain(WARNING);
    const rec = await readDestruction(kit.repo, p.id, r.certificatePath);
    expect(rec.certificate!.oldCopies).toMatchObject({ status: "none", checkedAt: DUE.toISOString() });
  });

  it("a split move: the moved project's folder left in the old root counts for that project", async () => {
    const { p, dest, repo, asset } = await movedLibrary({ split: true });
    expect(existsSync(join(kit.lib.root, ...asset.path.split("/")))).toBe(true);
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending", notDestroyed: [{ movedAt: MOVED_AT }] });
    expect(await readFile(r.certificatePath, "utf8")).not.toContain(dest);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
  });

  it("a copy restored from a backup made after the destruction inherits the warning, and settles it as the original does (R175)", async () => {
    const { p, repo, asset } = await movedLibrary();
    kit.clock.now = DUE;
    await destroyRaw(repo, p.id, [asset.id], "tester");
    const made = await backupProject(repo, p.id);
    const restored = await restoreBackup(repo, made.path);
    expect(restored.warnings).toContain(WARNING);
    expect(await projectWarnings(repo, restored.projectId)).toContain(WARNING);
    expect(await oldCopiesAwaitingDeletion(repo, restored.projectId)).toEqual([{ certificateFile: expect.stringContaining(`${restored.folder}/retention/`), oldCopies: [{ movedAt: MOVED_AT }] }]);
    // The old copy deleted by hand: each project's own pass records it, and both warnings end.
    await rm(kit.lib.root, { recursive: true, force: true });
    await resumeDestruction(repo, restored.projectId);
    expect(await projectWarnings(repo, restored.projectId)).not.toContain(WARNING);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).not.toContain(WARNING);
  });

  it("a library never moved: the certificate, its audit event and the warnings are as before", async () => {
    const p = await makeProject(kit, GOV, false, "Interviews");
    const sf = await rawSource(p);
    kit.clock.now = DUE;
    const r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    expect(Object.keys(r.original)).toEqual(["formatVersion", "kind", "projectId", "at", "actor", "rule", "method", "includeDerived", "assets", "trashedCopies", "backups", "oldCopies", "notice"]); // plus the one line of R409 b
    expect(r.original.oldCopies).toEqual({ status: "none", notDestroyed: [], note: "Old copies of the library left by a move: none known to this computer." });
    const ev = (await events(kit.repo, kit.lib.root, p)).find((e) => e.details?.op === "retention.destroy")!;
    expect(Object.keys(ev.details!).filter((k) => k.startsWith("oldCopies"))).toEqual([]);
    expect(await projectWarnings(kit.repo, p.id)).not.toContain(WARNING);
    expect(await oldCopiesAwaitingDeletion(kit.repo, p.id)).toEqual([]);
  });
});

describe("R409 (a): a copy leaves the warning only when its place was looked at and holds none of the destroyed data", () => {
  const listFile = () => join(kit.lib.appConfigDir, "pending-old-copies.json");
  const closeAll = async () => {
    for (const l of opened.splice(0)) await l.close();
  };

  it("P1: the library opened on another computer, whose list has no record of the old copy: the warning stays and nothing is recorded; back on the first computer, the place emptied, the amendment is written", async () => {
    const { p, dest, repo, asset } = await movedLibrary();
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    await closeAll();
    const onB = await openAt(dest, "B");
    await resumeDestruction(onB, p.id);
    expect(await projectWarnings(onB, p.id)).toContain(WARNING);
    expect((await readDestruction(onB, p.id, r.certificatePath)).amendments).toHaveLength(0);
    expect((await readDestruction(onB, p.id, r.certificatePath)).certificate!.oldCopies).toMatchObject({ status: "pending" });
    await closeAll();
    // On the computer that moved it, once the old copy is really gone.
    await rm(kit.lib.root, { recursive: true, force: true });
    const onA = await openAt(dest);
    await resumeDestruction(onA, p.id);
    expect(await projectWarnings(onA, p.id)).not.toContain(WARNING);
    expect((await readDestruction(onA, p.id, r.certificatePath)).certificate!.oldCopies).toMatchObject({ status: "no-longer-present" });
  });

  it("P3: a list damaged after the destruction is 'cannot tell': the warning stays and nothing is recorded; the list readable again and the place emptied, the amendment is written", async () => {
    const { p, repo, asset } = await movedLibrary();
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    const good = await readFile(listFile(), "utf8");
    await writeFile(listFile(), "{ damaged");
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    expect((await readDestruction(repo, p.id, r.certificatePath)).amendments).toHaveLength(0);
    // A list whose record of this copy has no usable place is damaged too.
    const bad = JSON.parse(good) as { records: Array<Record<string, unknown>> };
    delete bad.records[0]!.oldRoot;
    await writeFile(listFile(), JSON.stringify(bad));
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    expect((await readDestruction(repo, p.id, r.certificatePath)).amendments).toHaveLength(0);
    await writeFile(listFile(), good);
    await rm(kit.lib.root, { recursive: true, force: true });
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).not.toContain(WARNING);
    expect((await readDestruction(repo, p.id, r.certificatePath)).certificate!.oldCopies).toMatchObject({ status: "no-longer-present" });
  });

  it("P4: the app's deletion keeps a destroyed file: the record stays, marked deleted with remains, the warning stays at later passes; once the file is gone, the amendment is written and the record dropped", async () => {
    kit.clock.now = DUE;
    const { p, res, repo, asset } = await movedLibrary();
    kit.clock.now = new Date(DUE.getTime() + 3600_000);
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    const keptFile = join(kit.lib.root, ...asset.path.split("/"));
    await writeFile(keptFile, "RAW interview audio bytes, changed since the move");
    const out = await deleteOldCopy(kit.lib.root, res.confirmToken, { deps: deps(), destRepo: repo });
    expect(out.kept).toEqual([asset.path]);
    expect(existsSync(keptFile)).toBe(true);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    const list = JSON.parse(await readFile(listFile(), "utf8")) as { records: Array<{ deleted?: { at: string; remains: boolean } }> };
    expect(list.records).toHaveLength(1);
    expect(list.records[0]!.deleted).toEqual({ at: kit.clock.now.toISOString(), remains: true });
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    expect((await readDestruction(repo, p.id, r.certificatePath)).amendments).toHaveLength(0);
    // The researcher removes what was left by hand.
    await rm(kit.lib.root, { recursive: true, force: true });
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).not.toContain(WARNING);
    const rec = await readDestruction(repo, p.id, r.certificatePath);
    expect(rec.certificate!.oldCopies).toMatchObject({ status: "no-longer-present" });
    expect((JSON.parse(await readFile(listFile(), "utf8")) as { records: unknown[] }).records).toEqual([]);
  });
});

describe("R409 (b): the certificate always says where it stands on old copies", () => {
  const NONE = "Old copies of the library left by a move: none known to this computer.";
  const listFile = () => join(kit.lib.appConfigDir, "pending-old-copies.json");

  it("P2: a damaged list at the destruction: 'could not be checked' in the certificate, and the warning is raised", async () => {
    const { p, repo, asset } = await movedLibrary();
    await writeFile(listFile(), "{ damaged");
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toEqual({ status: "unknown-pending", notDestroyed: [], note: expect.stringContaining("could not be checked") });
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    expect(await oldCopiesAwaitingDeletion(repo, p.id)).toEqual([{ certificateFile: expect.any(String), oldCopies: [], unchecked: true }]);
  });

  it("a record without a usable place at the destruction: 'could not be checked', and the warning is raised", async () => {
    const { p, repo, asset } = await movedLibrary();
    const list = JSON.parse(await readFile(listFile(), "utf8")) as { records: Array<Record<string, unknown>> };
    list.records[0]!.oldRoot = 42;
    await writeFile(listFile(), JSON.stringify(list));
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "unknown-pending", note: expect.stringContaining("could not be checked") });
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
  });

  it("a readable list with no record of this library: the line says none is known to this computer (text and record); no warning", async () => {
    const p = await makeProject(kit, GOV, false, "Interviews");
    const sf = await rawSource(p);
    kit.clock.now = DUE;
    const r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    expect(r.original.oldCopies).toEqual({ status: "none", notDestroyed: [], note: NONE });
    expect(await readFile(r.certificatePath, "utf8")).toContain(NONE);
    expect((await readDestruction(kit.repo, p.id, r.certificatePath)).certificate!.oldCopies).toMatchObject({ status: "none", note: NONE });
    expect(await projectWarnings(kit.repo, p.id)).not.toContain(WARNING);
  });
});

describe("R409 (c): the old place's Backups and trash are looked at", () => {
  it("P5: a split move leaves the moved project's backup in the old root's Backups until 'Delete the old copy': the certificate names the old copy; a backup that delete keeps there (changed since) holds the warning until it is gone", async () => {
    kit.clock.now = DUE;
    const p = await makeProject(kit, GOV, false, "Interviews");
    const sf = await rawSource(p);
    const other = await makeProject(kit, GOV, false, "Stays");
    const made = await backupProject(kit.repo, p.id);
    const dest = join(kit.tmp, "Moved");
    const res = await executeMove(kit.lib, dest, { deps: deps(), env: env(), sourceRepo: kit.repo, excludeProjectIds: [other.id] });
    const repo = await openAt(dest);
    expect(existsSync(made.path)).toBe(true); // still in the old root's Backups
    // FR-682: the backup went with its project; the old root's copy is changed by hand, so "Delete the old copy" keeps it.
    expect(existsSync(join(dest, "Backups", basename(made.path)))).toBe(true);
    await writeFile(made.path, "changed at the old place after the move");
    kit.clock.now = new Date(DUE.getTime() + 3600_000);
    const r = await destroyRaw(repo, p.id, [sf.assets[0]!.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending", notDestroyed: [{ movedAt: DUE.toISOString() }] });
    await deleteOldCopy(kit.lib.root, res.confirmToken, { deps: deps(), destRepo: repo });
    expect(existsSync(join(kit.lib.root, ...sf.assets[0]!.path.split("/")))).toBe(false);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    // FR-682: the backup that went with the project held the destroyed file and was removed at the new place; nothing is
    // recorded of the old copy yet.
    expect(existsSync(join(dest, "Backups", basename(made.path)))).toBe(false);
    // R772 M2: exactly one amendment, the new place's removal of the moved backup, and nothing of the old copy in it.
    const amendments = (await readDestruction(repo, p.id, r.certificatePath)).amendments;
    expect(amendments).toHaveLength(1);
    const only = amendments[0]!.content as { backups?: { removed?: Array<{ file: string }> }; oldCopies?: unknown };
    expect(only.backups?.removed?.map((x) => x.file)).toEqual([`Backups/${basename(made.path)}`]);
    expect(only.oldCopies).toBeUndefined();
    await rm(made.path);
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).not.toContain(WARNING);
    expect((await readDestruction(repo, p.id, r.certificatePath)).certificate!.oldCopies).toMatchObject({ status: "no-longer-present" });
  });

  it("P5b (R772 M3): a split move, then a destruction at the new place: 'Delete the old copy' removes the verified old backup with the project's folder, the certificate says the old copy was deleted (two amendments) and the warning ends", async () => {
    kit.clock.now = DUE;
    const p = await makeProject(kit, GOV, false, "Interviews");
    const sf = await rawSource(p);
    const other = await makeProject(kit, GOV, false, "Stays");
    const made = await backupProject(kit.repo, p.id);
    const kept = await backupProject(kit.repo, other.id);
    const dest = join(kit.tmp, "Moved");
    const res = await executeMove(kit.lib, dest, { deps: deps(), env: env(), sourceRepo: kit.repo, excludeProjectIds: [other.id] });
    const repo = await openAt(dest);
    expect(existsSync(join(dest, "Backups", basename(made.path)))).toBe(true);
    kit.clock.now = new Date(DUE.getTime() + 3600_000);
    const r = await destroyRaw(repo, p.id, [sf.assets[0]!.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending", notDestroyed: [{ movedAt: DUE.toISOString() }] });
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    const out = await deleteOldCopy(kit.lib.root, res.confirmToken, { deps: deps(), destRepo: repo });
    expect(out.kept).toEqual([]);
    expect(existsSync(made.path)).toBe(false); // the verified old backup went with the old copy of the project
    expect(existsSync(kept.path)).toBe(true); // the staying project's backup is not touched
    expect(await projectWarnings(repo, p.id)).not.toContain(WARNING);
    const rec = await readDestruction(repo, p.id, r.certificatePath);
    expect(rec.certificate!.oldCopies).toMatchObject({ status: "deleted" });
    expect(rec.amendments).toHaveLength(2);
    expect((rec.amendments[0]!.content as { backups?: { removed?: Array<{ file: string }> } }).backups?.removed?.map((x) => x.file)).toEqual([`Backups/${basename(made.path)}`]);
    expect(rec.amendments[1]!.content).toMatchObject({ oldCopies: { removed: [{ movedAt: DUE.toISOString() }], status: "deleted" } });
  });

  it("an old copy whose project folder was removed by hand but whose Backups still hold the project's backup counts", async () => {
    const p = await makeProject(kit, GOV, false, "Interviews");
    const sf = await rawSource(p);
    await backupProject(kit.repo, p.id);
    const dest = join(kit.tmp, "Moved");
    await executeMove(kit.lib, dest, { deps: deps(), env: env(), sourceRepo: kit.repo });
    const repo = await openAt(dest);
    await rm(join(kit.lib.root, ...repo.getProject(p.id).folder.split("/")), { recursive: true, force: true });
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [sf.assets[0]!.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending" });
  });

  describe("FR-1163: a backup under its temporary name in the old copy", () => {
    const HOLDS = "still holds the destroyed data and was not destroyed";
    const MAY = "may still hold";
    /** The old copy with nothing left of its project but one backup, which has only its temporary name; `other`: it is another project's, `"sealed"`: an encrypted one's; `early`: made before the file existed; `absent`: made while the file lay under another name. */
    async function stray(o: { encrypted?: boolean; other?: boolean | "sealed"; early?: boolean; absent?: boolean } = {}) {
      const p = await makeProject(kit, GOV, o.encrypted === true, "Interviews");
      if (o.early) await backupProject(kit.repo, p.id);
      const asset = (await rawSource(p)).assets[0]!;
      const original = join(kit.lib.root, ...asset.path.split("/"));
      if (o.absent) {
        await rename(original, `${original}.other`);
        await kit.reopen();
      }
      const other = await makeProject(kit, GOV, o.other === "sealed", "Others");
      if (o.other) await rawSource(other);
      if (!o.early) await backupProject(kit.repo, o.other ? other.id : p.id);
      const entry = (await listBackups(kit.repo, o.other ? other.id : p.id))[0]!;
      const made = { path: join(kit.lib.root, "Backups", entry.file) };
      if (o.absent) await rename(`${original}.other`, original);
      const dest = join(kit.tmp, "Moved");
      await executeMove(kit.lib, dest, { deps: deps(), env: env(), sourceRepo: kit.repo });
      const repo = await openAt(dest);
      await rm(join(kit.lib.root, "Projects"), { recursive: true, force: true });
      const dir = join(kit.lib.root, "Backups");
      for (const f of ["backups-manifest.json", "backups-state.json"]) await rm(join(dir, f), { force: true });
      const tmp = `${basename(made.path)}.tmp-0a1b2c3d4e5f`;
      await rename(join(dir, basename(made.path)), join(dir, tmp));
      const record = (more: Record<string, unknown> = {}) =>
        writeFile(join(dir, "backups-state.json"), JSON.stringify({ formatVersion: 1, owners: {}, failures: {}, pending: { b1: { kind: "create", projectId: entry.projectId, at: MOVED_AT, tmp, file: basename(made.path), ...more } } }));
      kit.clock.now = DUE;
      return { p, other, repo, asset, dir, file: join(dir, tmp), entry, record, said: async () => (await destroyRaw(repo, p.id, [asset.id], "tester")).original.oldCopies as { status: string; note: string } };
    }

    it("a whole archive on no record tells its project and its files itself: the copy is named, and stays named until the file is gone; the file is not touched", async () => {
      const x = await stray();
      const bytes = await readFile(x.file);
      const r = await destroyRaw(x.repo, x.p.id, [x.asset.id], "tester");
      expect(r.original.oldCopies).toMatchObject({ status: "pending", note: expect.stringContaining(HOLDS) });
      await resumeDestruction(x.repo, x.p.id);
      expect(await projectWarnings(x.repo, x.p.id)).toContain(WARNING);
      expect(await readFile(x.file)).toEqual(bytes);
      await rm(x.file);
      kit.clock.now = new Date(DUE.getTime() + 2 * 3600_000);
      await resumeDestruction(x.repo, x.p.id);
      expect(await projectWarnings(x.repo, x.p.id)).not.toContain(WARNING);
    });

    it("sealed, its record names its project and its files: the copy is named", async () => {
      const x = await stray({ encrypted: true });
      await x.record({ entry: x.entry });
      expect(await x.said()).toMatchObject({ status: "pending", note: expect.stringContaining(HOLDS) });
    });

    it.each([
      ["sealed, on no record", true, undefined],
      ["cut off, on no record", false, 40],
      ["cut off, its record names only its project", false, 40],
    ] as const)("%s: it cannot be told what it holds, and the copy is named as one that may", async (what, encrypted, cut) => {
      const x = await stray({ encrypted });
      if (cut) await writeFile(x.file, (await readFile(x.file)).subarray(0, cut));
      if (what.includes("names only")) await x.record();
      expect(await x.said()).toMatchObject({ status: "pending", note: expect.stringContaining(MAY) });
    });

    it("whole, its record names only its project: the archive tells its files itself, and the copy is named for certain", async () => {
      const x = await stray();
      await x.record();
      expect(await x.said()).toMatchObject({ status: "pending", note: expect.stringContaining(HOLDS) });
    });

    it("whole, its record names only its project, and it was made before the destroyed file existed: the copy is not named", async () => {
      const x = await stray({ early: true });
      await x.record();
      expect(await x.said()).toMatchObject({ status: "none" });
    });

    it.each([["whole", false], ["sealed", true]] as const)("%s, its record contradicts itself about the project: the record is not believed, and the copy is named", async (_what, encrypted) => {
      const x = await stray({ encrypted });
      await x.record({ projectId: x.other.id, entry: x.entry });
      expect(await x.said()).toMatchObject({ status: "pending", note: expect.stringContaining(encrypted ? MAY : HOLDS) });
    });

    it("cut off, beside the record of another project's temporary file: that record says nothing of it, and the copy is named as one that may", async () => {
      const x = await stray();
      await writeFile(x.file, (await readFile(x.file)).subarray(0, 40));
      const name = "Others - backup - modified 2026-11-10 0930.zip";
      await x.record({ projectId: x.other.id, tmp: `${name}.tmp-ffffffffffff`, file: name });
      expect(await x.said()).toMatchObject({ status: "pending", note: expect.stringContaining(MAY) });
    });

    it.each([["its own word", false], ["its record", true]] as const)("made while the file lay under another name, by %s: the copy is named (FR-1069)", async (_what, recorded) => {
      const x = await stray({ absent: true });
      expect(x.entry).toMatchObject({ assets: [], absent: [x.asset.id] });
      if (recorded) {
        await writeFile(x.file, (await readFile(x.file)).subarray(0, 40));
        await x.record({ entry: x.entry });
      }
      expect(await x.said()).toMatchObject({ status: "pending", note: expect.stringContaining(HOLDS) });
    });

    it("the place of a deleted old copy that holds only such a file is not empty", async () => {
      const x = await stray();
      const rec = (await listPendingOldCopies(deps()))[0]!;
      const split = (id: string) => ({ ...rec, split: true, movedFolders: [], movedProjectIds: [id] }) as PendingOldCopy;
      expect(await oldPlaceLook(rec)).toBe("holds");
      expect(await oldPlaceLook(split(x.p.id))).toBe("holds");
      expect(await oldPlaceLook(split(x.other.id))).toBe("none");
      await writeFile(x.file, (await readFile(x.file)).subarray(0, 40));
      expect(await oldPlaceLook(rec)).toBe("holds");
      expect(await oldPlaceLook(split(x.p.id))).toBe("cannot-tell");
      await rm(x.file);
      expect(await oldPlaceLook(rec)).toBe("none");
    });

    it("another project's, by its own word: the copy is not named", async () => {
      const x = await stray({ other: true });
      expect(await x.said()).toMatchObject({ status: "none" });
    });

    it("another project's, cut off, with its record: the copy is not named", async () => {
      const x = await stray({ other: true });
      await writeFile(x.file, (await readFile(x.file)).subarray(0, 40));
      await x.record();
      expect(await x.said()).toMatchObject({ status: "none" });
    });

    it("another project's, sealed, its record names only its project: the copy is not named", async () => {
      const x = await stray({ other: "sealed" });
      expect(basename(x.file)).toMatch(/[.]zip[.]enc[.]tmp-/u);
      await x.record();
      expect(await x.said()).toMatchObject({ status: "none" });
    });
  });

  it("FR-1069: the same when the original lay under another name as that backup was made", async () => {
    const p = await makeProject(kit, GOV, false, "Interviews");
    const asset = (await rawSource(p)).assets[0]!;
    const file = join(kit.lib.root, ...asset.path.split("/"));
    await rename(file, `${file}.other`);
    await kit.reopen();
    await backupProject(kit.repo, p.id);
    expect((await listBackups(kit.repo, p.id))[0]).toMatchObject({ assets: [], absent: [asset.id] });
    await rename(`${file}.other`, file);
    const dest = join(kit.tmp, "Moved");
    await executeMove(kit.lib, dest, { deps: deps(), env: env(), sourceRepo: kit.repo });
    const repo = await openAt(dest);
    await rm(join(kit.lib.root, ...repo.getProject(p.id).folder.split("/")), { recursive: true, force: true });
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending" });
  });

  it("an old copy whose project folder was removed by hand but whose trash still holds a destroyed file counts", async () => {
    const { p, repo, asset } = await movedLibrary();
    await rm(join(kit.lib.root, ...repo.getProject(p.id).folder.split("/")), { recursive: true, force: true });
    const trash = join(kit.lib.root, ".tmp", "trash-0b3c1f2e-1111-4222-8333-944455556666-1");
    await mkdir(trash, { recursive: true });
    await writeFile(join(trash, asset.path.split("/").at(-1)!), "RAW interview audio bytes");
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending" });
  });
});

describe("R409 (d): the researcher's screen is told the place and what can be done", () => {
  /** Every file under `dir`, read as text. */
  async function allText(dir: string): Promise<string> {
    const { readdir } = await import("node:fs/promises");
    let out = "";
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      out += e.isDirectory() ? await allText(p) : await readFile(p, "latin1");
    }
    return out;
  }

  it("each old copy behind the warning, by the date of its move, with its place from this computer's list and whether its offer is open; the place is in no file of the library", async () => {
    kit.clock.now = DUE;
    const { p, dest, repo, asset } = await movedLibrary();
    kit.clock.now = new Date(DUE.getTime() + 3600_000);
    await destroyRaw(repo, p.id, [asset.id], "tester");
    await resumeDestruction(repo, p.id);
    expect(await oldCopiesBehindWarning(repo, p.id)).toEqual({
      destructions: [{ certificateFile: expect.any(String), oldCopies: [{ movedAt: DUE.toISOString() }] }],
      unchecked: false,
      oldCopies: [{ movedOn: "2026-12-02", place: kit.lib.root, offerOpen: true }],
    });
    // A day later the offer has expired: the folder is to be deleted by hand.
    kit.clock.now = new Date(DUE.getTime() + 26 * 3600_000);
    expect((await oldCopiesBehindWarning(repo, p.id)).oldCopies).toEqual([{ movedOn: "2026-12-02", place: kit.lib.root, offerOpen: false }]);
    expect(await allText(dest)).not.toContain(kit.lib.root);
  });

  it("on a computer with no record of the old copy: no place, the date only", async () => {
    const { p, dest, repo, asset } = await movedLibrary();
    kit.clock.now = DUE;
    await destroyRaw(repo, p.id, [asset.id], "tester");
    for (const l of opened.splice(0)) await l.close();
    const onB = await openAt(dest, "B");
    expect(await oldCopiesBehindWarning(onB, p.id)).toMatchObject({ unchecked: false, oldCopies: [{ movedOn: "2026-11-10", offerOpen: false }] });
    expect((await oldCopiesBehindWarning(onB, p.id)).oldCopies[0]).not.toHaveProperty("place");
  });
});

describe("R409 (e): the minor points", () => {
  const listFile = () => join(kit.lib.appConfigDir, "pending-old-copies.json");
  async function editList(fn: (r: Record<string, unknown>) => void): Promise<void> {
    const list = JSON.parse(await readFile(listFile(), "utf8")) as { records: Array<Record<string, unknown>> };
    fn(list.records[0]!);
    await writeFile(listFile(), JSON.stringify(list));
  }

  it("M1 (P6): a record of this library with no date, or a bad one, never makes a destruction throw: it is named as an old copy of unknown date", async () => {
    const { p, repo, asset } = await movedLibrary();
    await editList((r) => {
      delete r.createdAt;
    });
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending", note: expect.stringContaining("An old copy (date unknown)") });
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    expect((await oldCopiesBehindWarning(repo, p.id)).oldCopies).toEqual([{ place: kit.lib.root, offerOpen: false }]);
  });

  it("M1: a bad date in a record", async () => {
    const { p, repo, asset } = await movedLibrary();
    await editList((r) => {
      r.createdAt = "not a date";
    });
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending", note: expect.stringContaining("(date unknown)") });
  });

  it("M2: the library's own folder is never its own old copy (a stale record naming the current root)", async () => {
    const p = await makeProject(kit, GOV, false, "Interviews");
    const sf = await rawSource(p);
    const rec = await addPendingOldCopy(deps(), { oldRoot: kit.lib.root, newRoot: join(kit.tmp, "Elsewhere"), libraryId: kit.lib.id, split: false, movedFolders: [], movedProjectIds: [p.id], moveId: "m1" }, { files: {}, dirs: [] });
    await markPendingComplete(deps(), rec.id);
    kit.clock.now = DUE;
    const r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "none" });
    expect(await projectWarnings(kit.repo, p.id)).not.toContain(WARNING);
  });

  it("M2: a pass on a log that does not hold together records nothing, also when the old copy is gone", async () => {
    const { p, dest, repo, asset } = await movedLibrary();
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    await rm(kit.lib.root, { recursive: true, force: true });
    // An earlier line of the project's audit log changed outside the app.
    const dir = join(dest, repo.getProject(p.id).folder, "audit");
    const { readdir } = await import("node:fs/promises");
    const seg = join(dir, (await readdir(dir)).sort().at(-1)!);
    const lines = (await readFile(seg, "utf8")).split("\n");
    const i = lines.findIndex((l) => l.includes('"op":"retention.destroy"'));
    const e = JSON.parse(lines[i]!) as { details: Record<string, unknown> };
    e.details = { ...e.details, changedOutside: true };
    lines[i] = JSON.stringify(e);
    await writeFile(seg, lines.join("\n"));
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    expect((await readDestruction(repo, p.id, r.certificatePath)).amendments).toHaveLength(0);
    expect((await events(repo, dest, p)).filter((x) => x.action === "retention.old-copies")).toEqual([]);
  });

  it("M3: an unfinished move's record whose old root is the current root: its destination is looked at too", async () => {
    const p = await makeProject(kit, GOV, false, "Interviews");
    const sf = await rawSource(p);
    const asset = sf.assets[0]!;
    const destination = join(kit.tmp, "HalfMoved");
    await mkdir(join(destination, ...asset.path.split("/").slice(0, -1)), { recursive: true });
    await writeFile(join(destination, ...asset.path.split("/")), "RAW interview audio bytes");
    await addPendingOldCopy(deps(), { oldRoot: kit.lib.root, newRoot: destination, libraryId: kit.lib.id, split: false, movedFolders: [], movedProjectIds: [p.id], moveId: "m1" }, { files: {}, dirs: [] });
    kit.clock.now = DUE;
    const r = await destroyRaw(kit.repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending" });
    expect(await projectWarnings(kit.repo, p.id)).toContain(WARNING);
    // FR-1152: the library that is open is not the folder to delete.
    expect((await oldCopiesBehindWarning(kit.repo, p.id)).oldCopies.map((c) => c.place)).toEqual([undefined]);
    // Its destination unreachable (its disk unplugged): still named, and the pass records nothing.
    await rm(destination, { recursive: true, force: true });
    await editList((x) => {
      x.newRoot = join(kit.tmp, "Volumes", "Gone", "HalfMoved");
    });
    await resumeDestruction(kit.repo, p.id);
    expect(await projectWarnings(kit.repo, p.id)).toContain(WARNING);
    expect((await readDestruction(kit.repo, p.id, r.certificatePath)).amendments).toHaveLength(0);
  });

  it("M4: a look at an old place that never answers is bounded to two seconds: the destruction names the copy, the pass records nothing and does not wait longer", async () => {
    const { p, repo, asset } = await movedLibrary();
    oldCopyLookSeams.hang = () => new Promise<never>(() => {});
    try {
      kit.clock.now = DUE;
      let t = Date.now();
      const r = await destroyRaw(repo, p.id, [asset.id], "tester");
      expect(r.original.oldCopies).toMatchObject({ status: "pending" });
      // The old copy is gone, but the look does not answer: cannot tell.
      await rm(kit.lib.root, { recursive: true, force: true });
      t = Date.now();
      await resumeDestruction(repo, p.id);
      expect(Date.now() - t).toBeLessThan(2 * 2000 + 4000); // one look per copy (and one for the record's tidy-up), each at most two seconds
      expect(await projectWarnings(repo, p.id)).toContain(WARNING);
      expect((await readDestruction(repo, p.id, r.certificatePath)).amendments).toHaveLength(0);
    } finally {
      oldCopyLookSeams.hang = undefined;
    }
  }, 60_000);
});

describe("R429: old copies of a moved library and a destruction's certificate (round 3)", () => {
  const listFile = () => join(kit.lib.appConfigDir, "pending-old-copies.json");
  const NONE = "Old copies of the library left by a move: none known to this computer.";
  const NONE_HOLDS = "Old copies of the library left by a move: none known to this computer holds the destroyed data.";

  it("(a) R428 2: old copies known to this computer, none holding the data: the line says none known holds it; no copy known: 'none known'", async () => {
    const p = await makeProject(kit, GOV, false, "Interviews");
    const asset = (await rawSource(p)).assets[0]!;
    const second = (await addSource(kit, p, { type: "interview", title: "Interview two", identifiable: true, files: [{ path: await scratchFile(kit, "two.mp3", "second raw"), role: "original", handling: "copy" }] })).assets[0]!;
    const dest = join(kit.tmp, "Moved");
    await executeMove(kit.lib, dest, { deps: deps(), env: env(), sourceRepo: kit.repo });
    const repo = await openAt(dest);
    await rm(join(kit.lib.root, ...repo.getProject(p.id).folder.split("/")), { recursive: true, force: true });
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toEqual({ status: "none", notDestroyed: [], note: NONE_HOLDS });
    expect(await readFile(r.certificatePath, "utf8")).toContain(NONE_HOLDS);
    expect(await projectWarnings(repo, p.id)).not.toContain(WARNING);
    // This computer's list emptied: no old copy known, the first sentence.
    await writeFile(listFile(), JSON.stringify({ records: [] }));
    const r2 = await destroyRaw(repo, p.id, [second.id], "tester");
    expect(r2.original.oldCopies).toEqual({ status: "none", notDestroyed: [], note: NONE });
  });

  it("(b) N2: a copy that could not be looked at is said to be one that may still hold the data; one looked at that holds it 'still holds'; the warning is raised for both", async () => {
    const { p, repo, asset } = await movedLibrary();
    const list = JSON.parse(await readFile(listFile(), "utf8")) as { records: Array<Record<string, unknown>> };
    // A second old copy, left by a later move, on a disk that is unplugged now.
    list.records.push({ ...list.records[0]!, id: "second-copy", moveId: "second-move", createdAt: "2026-11-20T09:30:00.000Z", oldRoot: join(kit.tmp, "Volumes", "Unplugged", "Lib") });
    await writeFile(listFile(), JSON.stringify(list));
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending", notDestroyed: [{ movedAt: MOVED_AT }, { movedAt: "2026-11-20T09:30:00.000Z" }] });
    expect((r.original.oldCopies as { note: string }).note).toBe(
      "An old copy of this library, left by the move of 2026-11-10, still holds the destroyed data and was not destroyed. " +
        "An old copy of this library, left by the move of 2026-11-20, may still hold the destroyed data (it could not be looked at) and was not destroyed. " +
        "Deleting them completes the destruction.",
    );
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
  });

  it("(b) N2: only copies that could not be looked at: 'may still hold'", async () => {
    const { p, repo, asset } = await movedLibrary();
    const list = JSON.parse(await readFile(listFile(), "utf8")) as { records: Array<Record<string, unknown>> };
    list.records[0]!.oldRoot = join(kit.tmp, "Volumes", "Unplugged", "Lib");
    await writeFile(listFile(), JSON.stringify(list));
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect((r.original.oldCopies as { note: string }).note).toBe(
      "An old copy of this library, left by the move of 2026-11-10, may still hold the destroyed data (it could not be looked at) and was not destroyed. Deleting it completes the destruction.",
    );
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
  });

  it("(c) N4: an absent old root that is a volume's root is 'cannot tell' (the review's case: /Volumes/Ext with /Volumes there)", () => {
    const e: LocationEnv = { homeDir: "/Users/r", platform: "darwin", mounts: [{ path: "/", removable: false, network: false }, { path: "/Volumes/Data", removable: true, network: false }] };
    expect(isVolumeRoot("/Volumes/Ext", e)).toBe(true); // directly under /Volumes
    expect(isVolumeRoot("/Ext", e)).toBe(true); // its parent is the file system's root
    expect(isVolumeRoot("/mnt/disks/Data", { ...e, mounts: [...e.mounts, { path: "/mnt/disks/Data", removable: true, network: false }] })).toBe(true); // a mount point this computer knows
    expect(isVolumeRoot("/Volumes/Ext/Library", e)).toBe(false);
    expect(isVolumeRoot("/Users/r/Documents/Library", e)).toBe(false);
  });

  it("(c) N4: an old copy at a mount point that is not there (its disk unplugged, its parent there): named at the destruction and the warning stays through a pass; an ordinary folder deleted is still 'gone'", async () => {
    const { p, repo, asset } = await movedLibrary();
    // The old copy's place is a disk's mount point; the disk is unplugged (the folder gone, its parent there).
    const mountPoint = join(kit.tmp, "media", "Ext");
    const list = JSON.parse(await readFile(listFile(), "utf8")) as { records: Array<Record<string, unknown>> };
    list.records[0]!.oldRoot = mountPoint;
    await writeFile(listFile(), JSON.stringify(list));
    await mkdir(join(kit.tmp, "media"), { recursive: true });
    oldCopyLookSeams.locationEnv = { ...env(), mounts: [...env().mounts, { path: mountPoint, removable: true, network: false }] };
    try {
      kit.clock.now = DUE;
      const r = await destroyRaw(repo, p.id, [asset.id], "tester");
      expect(r.original.oldCopies).toMatchObject({ status: "pending", note: expect.stringContaining("could not be looked at") });
      await resumeDestruction(repo, p.id);
      expect(await projectWarnings(repo, p.id)).toContain(WARNING);
      expect((await readDestruction(repo, p.id, r.certificatePath)).amendments).toHaveLength(0);
      // Not a mount point: an ordinary folder that was deleted (its parent there) is gone.
      oldCopyLookSeams.locationEnv = env();
      await resumeDestruction(repo, p.id);
      expect(await projectWarnings(repo, p.id)).not.toContain(WARNING);
      expect((await readDestruction(repo, p.id, r.certificatePath)).certificate!.oldCopies).toMatchObject({ status: "no-longer-present" });
    } finally {
      oldCopyLookSeams.locationEnv = undefined;
    }
  });

  it("(d) N6: a backup in the old place with no manifest or owner entry, named otherwise and not sealed with this project's key, is 'cannot tell', never 'not this project's'", async () => {
    const { p, repo, asset } = await movedLibrary();
    await rm(join(kit.lib.root, ...repo.getProject(p.id).folder.split("/")), { recursive: true, force: true });
    await mkdir(join(kit.lib.root, "Backups"), { recursive: true });
    await writeFile(join(kit.lib.root, "Backups", "Renamed - backup - modified 2026-11-01 0900.zip"), "a backup that cannot be told");
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending", notDestroyed: [{ movedAt: MOVED_AT }], note: expect.stringContaining("may still hold") });
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    expect((await readDestruction(repo, p.id, r.certificatePath)).amendments).toHaveLength(0);
  });

  it("(d) N6: a sealed backup in the old place with no manifest or owner entry is told by its key id, as the current library does: sealed with this project's key, it holds the data", async () => {
    const p = await makeProject(kit, GOV, true, "Interviews");
    const asset = (await rawSource(p)).assets[0]!;
    const dest = join(kit.tmp, "Moved");
    await executeMove(kit.lib, dest, { deps: deps(), env: env(), sourceRepo: kit.repo });
    const repo = await openAt(dest);
    const keyId = repo.getProject(p.id).encryption.keyId!;
    await rm(join(kit.lib.root, ...repo.getProject(p.id).folder.split("/")), { recursive: true, force: true });
    await mkdir(join(kit.lib.root, "Backups"), { recursive: true });
    const sealed = Buffer.concat([buildHeader(keyId, Buffer.alloc(12, 7), CHUNK_SIZE), Buffer.from("sealed bytes")]);
    await writeFile(join(kit.lib.root, "Backups", "Renamed - backup - modified 2026-11-01 0900.zip.enc"), sealed);
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "pending", note: expect.stringContaining("still holds the destroyed data and was not destroyed") });
  });

  it("(e) N3: a place whose look is still running is not looked at again: later looks answer 'cannot tell' at once and start no call; once the first call returns (late), a new look runs", async () => {
    const place = join(kit.tmp, "Share", "Lib");
    const rec = { oldRoot: place } as PendingOldCopy;
    let calls = 0;
    let answer: (v: OldPlaceLook) => void = () => {};
    oldCopyLookSeams.hang = () => {
      calls += 1;
      return calls === 1 ? new Promise<OldPlaceLook>((done) => (answer = done)) : Promise.resolve("none");
    };
    try {
      // The first look gives up after the bound; its call goes on.
      expect(await oldPlaceLook(rec)).toBe("cannot-tell");
      expect(calls).toBe(1);
      // While that call runs, a second and a third look answer at once and start nothing.
      const t = Date.now();
      expect(await oldPlaceLook(rec)).toBe("cannot-tell");
      expect(await oldPlaceLook(rec)).toBe("cannot-tell");
      expect(Date.now() - t).toBeLessThan(OLD_PLACE_LOOK_MS);
      expect(calls).toBe(1);
      // Another place is looked at as usual.
      expect(await oldPlaceLook({ oldRoot: join(kit.tmp, "Elsewhere") } as PendingOldCopy)).toBe("none");
      expect(calls).toBe(2);
      // The first call returns at last: the place is free, and a new look runs.
      answer("holds");
      await new Promise((r) => setImmediate(r));
      expect(await oldPlaceLook(rec)).toBe("none");
      expect(calls).toBe(3);
    } finally {
      oldCopyLookSeams.hang = undefined;
    }
  }, 30_000);

  it("(f) N5: a destruction that could not be checked beside one that names a copy: the known place is still given to the screen while the list can be read", async () => {
    const p = await makeProject(kit, GOV, false, "Interviews");
    const asset = (await rawSource(p)).assets[0]!;
    const second = (await addSource(kit, p, { type: "interview", title: "Interview two", identifiable: true, files: [{ path: await scratchFile(kit, "two.mp3", "second raw"), role: "original", handling: "copy" }] })).assets[0]!;
    const dest = join(kit.tmp, "Moved");
    await executeMove(kit.lib, dest, { deps: deps(), env: env(), sourceRepo: kit.repo });
    const repo = await openAt(dest);
    const good = await readFile(listFile(), "utf8");
    await writeFile(listFile(), "{ damaged");
    kit.clock.now = DUE;
    await destroyRaw(repo, p.id, [asset.id], "tester"); // could not be checked
    await writeFile(listFile(), good);
    await destroyRaw(repo, p.id, [second.id], "tester"); // names the old copy
    const behind = await oldCopiesBehindWarning(repo, p.id);
    expect(behind.unchecked).toBe(true);
    expect(behind.oldCopies).toEqual([{ movedOn: "2026-11-10", place: kit.lib.root, offerOpen: false }]);
    // The list unreadable now: no place.
    await writeFile(listFile(), "{ damaged");
    expect((await oldCopiesBehindWarning(repo, p.id)).oldCopies[0]).not.toHaveProperty("place");
  });

  const records = async () => (JSON.parse(await readFile(listFile(), "utf8")) as { records: Array<{ id: string; deleted?: { at: string; remains: boolean } }> }).records;

  it("(g) N1, Q1: the app's deletion of an old copy with no destination library open keeps the record (a destruction names it); the next pass records the deletion and drops it", async () => {
    kit.clock.now = DUE;
    const { p, res, repo, asset } = await movedLibrary();
    kit.clock.now = new Date(DUE.getTime() + 3600_000);
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    await deleteOldCopy(kit.lib.root, res.confirmToken, { deps: deps() }); // the service has another library open
    expect(existsSync(kit.lib.root)).toBe(false);
    expect(await records()).toEqual([expect.objectContaining({ deleted: { at: kit.clock.now.toISOString(), remains: false } })]);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).not.toContain(WARNING);
    expect((await readDestruction(repo, p.id, r.certificatePath)).certificate!.oldCopies).toMatchObject({ status: "deleted", removed: [{ movedAt: DUE.toISOString() }] });
    expect(await records()).toEqual([]);
  });

  it("(g) N1: the app's deletion of an old copy while the project is locked keeps the record; once unlocked, the next pass records the deletion and drops it", async () => {
    kit.clock.now = DUE;
    const p = await makeProject(kit, GOV, true, "Interviews");
    const asset = (await rawSource(p)).assets[0]!;
    const dest = join(kit.tmp, "Moved");
    const res = await executeMove(kit.lib, dest, { deps: deps(), env: env(), sourceRepo: kit.repo });
    const repo = await openAt(dest);
    if (!repo.isUnlocked(p.id)) await repo.unlockProject(p.id, PASS);
    kit.clock.now = new Date(DUE.getTime() + 3600_000);
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    repo.lockProject(p.id);
    await deleteOldCopy(kit.lib.root, res.confirmToken, { deps: deps(), destRepo: repo });
    expect(existsSync(kit.lib.root)).toBe(false);
    expect(await records()).toEqual([expect.objectContaining({ deleted: { at: kit.clock.now.toISOString(), remains: false } })]);
    await repo.unlockProject(p.id, PASS);
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).not.toContain(WARNING);
    expect((await readDestruction(repo, p.id, r.certificatePath)).certificate!.oldCopies).toMatchObject({ status: "deleted" });
    expect(await records()).toEqual([]);
  });

  it("(g) N1: a record the app deleted is not offered again by listPendingOldCopies", async () => {
    await movedLibrary();
    expect((await listPendingOldCopies(deps())).map((x) => x.id)).toEqual([(await records())[0]!.id]);
    await markPendingDeleted(deps(), (await records())[0]!.id, true);
    expect(await listPendingOldCopies(deps())).toEqual([]);
  });

  it("a destruction that could not check the list: once readable, a pass that finds an old copy holding the data records it (and does not throw)", async () => {
    const { p, repo, asset } = await movedLibrary();
    const good = await readFile(listFile(), "utf8");
    await writeFile(listFile(), "{ damaged");
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(r.original.oldCopies).toMatchObject({ status: "unknown-pending" });
    await writeFile(listFile(), good);
    await resumeDestruction(repo, p.id);
    expect(await projectWarnings(repo, p.id)).toContain(WARNING);
    const rec = await readDestruction(repo, p.id, r.certificatePath);
    expect(rec.amendments).toHaveLength(1);
    expect(rec.amendments[0]!.content).toMatchObject({ oldCopies: { found: [{ movedAt: MOVED_AT }], outstanding: [{ movedAt: MOVED_AT }], status: "pending" } });
    expect(await oldCopiesAwaitingDeletion(repo, p.id)).toEqual([{ certificateFile: expect.any(String), oldCopies: [{ movedAt: MOVED_AT }] }]);
  });
});

describe("FR-1152: after a split, the place given is the moved project's own folder, never the library that stayed", () => {
  const listFile = () => join(kit.lib.appConfigDir, "pending-old-copies.json");
  const editList = async (fn: (r: PendingOldCopy) => void): Promise<void> => {
    const list = JSON.parse(await readFile(listFile(), "utf8")) as { records: PendingOldCopy[] };
    list.records.forEach(fn);
    await writeFile(listFile(), JSON.stringify(list));
  };
  const at = (root: string, rel: string) => join(root, ...rel.split("/"));
  const placesFor = async (repo: Repo, id: string) => (await oldCopiesBehindWarning(repo, id)).oldCopies.map((c) => c.place);
  const split = (lib: Library, repo: Repo, to: string, stay: Project[]) => executeMove(lib, to, { deps: deps(), env: env(), sourceRepo: repo, excludeProjectIds: stay.map((x) => x.id) });

  /** A library with "Goes" and "Goes too" split out of it (to N) and "Stays" left in it; `encrypted`: "Goes" is. */
  async function afterSplit(encrypted = false, backup = false) {
    const goes = await makeProject(kit, GOV, encrypted, "Goes");
    const too = await makeProject(kit, GOV, false, "Goes too");
    const stays = await makeProject(kit, GOV, false, "Stays");
    const [a, b, c] = [(await rawSource(goes)).assets[0]!, (await rawSource(too)).assets[0]!, (await rawSource(stays)).assets[0]!];
    if (backup) await backupProject(kit.repo, goes.id);
    const old = kit.lib.root;
    const N = join(kit.tmp, "N");
    await split(kit.lib, kit.repo, N, [stays]);
    const repo = await openAt(N);
    if (encrypted && !repo.isUnlocked(goes.id)) await repo.unlockProject(goes.id, PASS);
    kit.clock.now = DUE;
    return { goes, too, stays, a, b, c, old, N, repo };
  }
  /** The same, the raw data of "Goes" destroyed at the new place; `backup`: one of "Goes", made before the split, is in the old place still. */
  async function destroyedAfterSplit(backup = false) {
    const s = await afterSplit(false, backup);
    const d = await destroyRaw(s.repo, s.goes.id, [s.a.id], "tester");
    expect(await placesFor(s.repo, s.goes.id)).toHaveLength(1);
    return { ...s, d };
  }

  it("two moved projects: each is given its own folder in the old place; the library that stayed is in use there", async () => {
    const s = await afterSplit();
    await destroyRaw(s.repo, s.goes.id, [s.a.id], "tester");
    await destroyRaw(s.repo, s.too.id, [s.b.id], "tester");
    expect(existsSync(at(s.old, s.c.path))).toBe(true);
    expect(await placesFor(s.repo, s.goes.id)).toEqual([at(s.old, s.goes.folder)]);
    expect(await placesFor(s.repo, s.too.id)).toEqual([at(s.old, s.too.folder)]);
    // Followed: the warning ends, and the library that stayed is whole.
    await rm((await placesFor(s.repo, s.goes.id))[0]!, { recursive: true });
    await resumeDestruction(s.repo, s.goes.id);
    expect(await projectWarnings(s.repo, s.goes.id)).not.toContain(WARNING);
    expect((await openAt(s.old)).listProjects().map((p) => p.id)).toEqual([s.stays.id]);
    expect(existsSync(at(s.old, s.c.path))).toBe(true);
  });

  it("a folder that has another name than the project had is found by the project's id", async () => {
    const s = await destroyedAfterSplit();
    await rename(at(s.old, s.goes.folder), join(s.old, "Projects", "Another name"));
    expect(await placesFor(s.repo, s.goes.id)).toEqual([join(s.old, "Projects", "Another name")]);
  });

  it("an encrypted project, unlocked and locked", async () => {
    const s = await afterSplit(true);
    await destroyRaw(s.repo, s.goes.id, [s.a.id], "tester");
    expect(await placesFor(s.repo, s.goes.id)).toEqual([at(s.old, s.goes.folder)]);
    s.repo.lockProject(s.goes.id);
    expect(await placesFor(s.repo, s.goes.id)).toEqual([at(s.old, s.goes.folder)]);
    // Locked, and the old place unplugged: by the project's own folder name.
    const off = join(kit.tmp, "Volumes", "Off", "Lib");
    await editList((r) => void (r.oldRoot = off));
    expect(await placesFor(s.repo, s.goes.id)).toEqual([at(off, s.goes.folder)]);
  });

  it("a copy restored from a backup: its certificate names the project the move took; locked, that cannot be read, and no place is given", async () => {
    const goes = await makeProject(kit, GOV, true, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    const a = (await rawSource(goes)).assets[0]!;
    const old = kit.lib.root;
    await split(kit.lib, kit.repo, join(kit.tmp, "N"), [stays]);
    const repo = await openAt(join(kit.tmp, "N"));
    if (!repo.isUnlocked(goes.id)) await repo.unlockProject(goes.id, PASS);
    kit.clock.now = DUE;
    await destroyRaw(repo, goes.id, [a.id], "tester");
    const copy = await restoreBackup(repo, (await backupProject(repo, goes.id)).path);
    if (!repo.isUnlocked(copy.projectId)) await repo.unlockProject(copy.projectId, PASS);
    expect(await placesFor(repo, copy.projectId)).toEqual([at(old, goes.folder)]);
    repo.lockProject(copy.projectId);
    expect(await placesFor(repo, copy.projectId)).toEqual([undefined]);
  });

  it("a project made in the new library after the split is never given the moved project's folder, unlocked or locked", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    await rawSource(goes);
    await split(kit.lib, kit.repo, join(kit.tmp, "N"), [stays]);
    const repo = await openAt(join(kit.tmp, "N"));
    const there: Kit = { ...kit, repo, lib: opened.at(-1)! };
    const fresh = await makeProject(there, GOV, true, "Fresh");
    const path = await scratchFile(kit, "fresh.mp3", "FRESH bytes");
    const sf = await addSource(there, fresh, { type: "interview", title: "Interview", identifiable: true, files: [{ path, role: "original", handling: "copy" }] });
    kit.clock.now = DUE;
    // The old place cannot be looked at when its raw data is destroyed, so its certificate names the old copy.
    oldCopyLookSeams.hang = async () => "cannot-tell";
    try {
      await destroyRaw(repo, fresh.id, [sf.assets[0]!.id], "tester");
    } finally {
      delete oldCopyLookSeams.hang;
    }
    expect(await placesFor(repo, fresh.id)).toEqual([undefined]);
    repo.lockProject(fresh.id);
    expect(await placesFor(repo, fresh.id)).toEqual([undefined]);
    // Nor while the old place is unplugged and the moved project's folder had the same name.
    await editList((r) => void Object.assign(r, { oldRoot: join(kit.tmp, "Volumes", "Off", "Lib"), movedFolders: [fresh.folder] }));
    expect(await placesFor(repo, fresh.id)).toEqual([undefined]);
  });

  it("a copy restored from a backup, whose certificate carries the first project's id", async () => {
    const s = await destroyedAfterSplit();
    const copy = await restoreBackup(s.repo, (await backupProject(s.repo, s.goes.id)).path);
    expect(copy.projectId).not.toBe(s.goes.id);
    expect(await placesFor(s.repo, copy.projectId)).toEqual([at(s.old, s.goes.folder)]);
  });

  it("split off twice: the project's folder in each old place", async () => {
    const s = await afterSplit();
    const M = join(kit.tmp, "M");
    await split(opened.at(-1)!, s.repo, M, [s.too]);
    const repo = await openAt(M);
    await destroyRaw(repo, s.goes.id, [s.a.id], "tester");
    expect((await placesFor(repo, s.goes.id)).sort()).toEqual([at(s.old, s.goes.folder), at(s.N, s.goes.folder)].sort());
  });

  it("the old place unplugged: the folder's name is taken from the destroyed files' paths; one the move did not take is not given", async () => {
    const s = await destroyedAfterSplit();
    const off = join(kit.tmp, "Volumes", "Off", "Lib");
    await editList((r) => void (r.oldRoot = off));
    expect(await placesFor(s.repo, s.goes.id)).toEqual([at(off, s.goes.folder)]);
    // The move took no folder of that name: it may be another project's there now.
    await editList((r) => void (r.movedFolders = [s.too.folder]));
    expect(await placesFor(s.repo, s.goes.id)).toEqual([undefined]);
  });

  it("the old place unplugged, and this computer's list shows that the folder came into use again: nothing there is given", async () => {
    const s = await destroyedAfterSplit();
    const off = join(kit.tmp, "Volumes", "Off", "Lib");
    const [r] = (JSON.parse(await readFile(listFile(), "utf8")) as { records: PendingOldCopy[] }).records as [PendingOldCopy];
    const first = { ...r, oldRoot: off };
    const later = (x: object) => writeFile(listFile(), JSON.stringify({ formatVersion: 1, records: [first, { ...first, id: "later", libraryId: "another-library", split: false, oldRoot: join(kit.tmp, "Q"), newRoot: join(kit.tmp, "R"), ...x }] }));
    const given = at(off, s.goes.folder);
    await later({});
    expect(await placesFor(s.repo, s.goes.id)).toEqual([given]);
    // Another library was moved into the folder, also when its path is written another way; or the library there was split once more.
    for (const x of [{ newRoot: off }, { newRoot: join(kit.tmp, "volumes", "OFF", "lib") }, { oldRoot: off, split: true }]) {
      await later(x);
      expect(await placesFor(s.repo, s.goes.id), JSON.stringify(x)).toEqual([undefined]);
    }
    // A record that names no new place shows nothing, and breaks nothing.
    await later({ newRoot: 5 });
    expect(await placesFor(s.repo, s.goes.id)).toEqual([given]);
  });

  it("an old place that never answers holds the answer up two seconds at most, and the next one not at all", async () => {
    const s = await destroyedAfterSplit();
    let answer: () => void = () => {};
    let reads = 0;
    oldCopyLookSeams.hangRead = () => {
      reads++;
      return new Promise<void>((done) => (answer = done));
    };
    try {
      let t = Date.now();
      expect(await placesFor(s.repo, s.goes.id)).toEqual([at(s.old, s.goes.folder)]);
      expect(Date.now() - t).toBeLessThan(OLD_PLACE_LOOK_MS + 1500);
      t = Date.now();
      expect(await placesFor(s.repo, s.goes.id)).toEqual([at(s.old, s.goes.folder)]);
      expect(Date.now() - t).toBeLessThan(OLD_PLACE_LOOK_MS - 500);
      expect(reads).toBe(1);
    } finally {
      delete oldCopyLookSeams.hangRead;
      answer();
    }
  }, 20_000);

  it("two old places that never answer hold it up once, not one after the other", async () => {
    const s = await afterSplit();
    const M = join(kit.tmp, "M");
    await split(opened.at(-1)!, s.repo, M, [s.too]);
    const repo = await openAt(M);
    await destroyRaw(repo, s.goes.id, [s.a.id], "tester");
    const answers: Array<() => void> = [];
    oldCopyLookSeams.hangRead = () => new Promise<void>((done) => void answers.push(done));
    try {
      const t = Date.now();
      expect((await placesFor(repo, s.goes.id)).sort()).toEqual([at(s.old, s.goes.folder), at(s.N, s.goes.folder)].sort());
      expect(Date.now() - t).toBeLessThan(2 * OLD_PLACE_LOOK_MS - 300);
      expect(answers).toHaveLength(2);
    } finally {
      delete oldCopyLookSeams.hangRead;
      for (const done of answers) done();
    }
  }, 20_000);

  it("an old place that never answers does not keep another one from being read", async () => {
    const s = await afterSplit();
    const M = join(kit.tmp, "M");
    await split(opened.at(-1)!, s.repo, M, [s.too]);
    const repo = await openAt(M);
    await destroyRaw(repo, s.goes.id, [s.a.id], "tester");
    // Renamed there, so that only a reading of the place finds it.
    await rename(at(s.N, s.goes.folder), join(s.N, "Projects", "Another name"));
    let answer: () => void = () => {};
    oldCopyLookSeams.hangRead = (root) => (root === s.old ? new Promise<void>((done) => (answer = done)) : Promise.resolve());
    try {
      for (const time of ["first", "second"]) expect((await placesFor(repo, s.goes.id)).sort(), time).toEqual([at(s.old, s.goes.folder), join(s.N, "Projects", "Another name")].sort());
    } finally {
      delete oldCopyLookSeams.hangRead;
      answer();
    }
  }, 20_000);

  it("while a look at the old place that was given up on still runs, no reading is started there", async () => {
    const s = await afterSplit();
    let reads = 0;
    let answer: (l: OldPlaceLook) => void = () => {};
    oldCopyLookSeams.hang = () => new Promise<OldPlaceLook>((done) => (answer = done));
    oldCopyLookSeams.hangRead = async () => void reads++;
    try {
      await destroyRaw(s.repo, s.goes.id, [s.a.id], "tester");
      expect(await placesFor(s.repo, s.goes.id)).toEqual([at(s.old, s.goes.folder)]);
      expect(reads).toBe(0);
      answer("holds");
      await new Promise((done) => setTimeout(done, 20));
      expect(await placesFor(s.repo, s.goes.id)).toEqual([at(s.old, s.goes.folder)]);
      expect(reads).toBe(1);
    } finally {
      delete oldCopyLookSeams.hang;
      delete oldCopyLookSeams.hangRead;
      answer("holds");
    }
  }, 20_000);

  it("a folder that is a symbolic link, or is reached through one, is not given", async () => {
    const s = await destroyedAfterSplit();
    const projects = join(s.old, "Projects");
    const elsewhere = join(kit.tmp, "Elsewhere");
    await rename(projects, elsewhere);
    await symlink(elsewhere, projects);
    expect(await placesFor(s.repo, s.goes.id)).toEqual([undefined]);
    await rm(projects);
    await rename(elsewhere, projects);
    expect(await placesFor(s.repo, s.goes.id)).toEqual([at(s.old, s.goes.folder)]);
    // The project's own folder is the link, to the very copy the move left (its mark and its id are in it).
    await rename(at(s.old, s.goes.folder), elsewhere);
    await symlink(elsewhere, at(s.old, s.goes.folder));
    expect(await placesFor(s.repo, s.goes.id)).toEqual([undefined]);
  });

  it("another project's folder under the old name is not given", async () => {
    const s = await destroyedAfterSplit();
    await rm(at(s.old, s.goes.folder), { recursive: true });
    await rename(at(s.old, s.stays.folder), at(s.old, s.goes.folder));
    expect(await placesFor(s.repo, s.goes.id)).toEqual([undefined]);
    // Its project.json damaged: whose it is cannot be read, but it carries no mark of a move, so it is not named.
    await writeFile(join(at(s.old, s.goes.folder), "project.json"), "{ damaged");
    expect(await placesFor(s.repo, s.goes.id)).toEqual([undefined]);
    // Nor is the other moved project's.
    await rm(at(s.old, s.goes.folder), { recursive: true });
    await rename(at(s.old, s.too.folder), at(s.old, s.goes.folder));
    expect(await placesFor(s.repo, s.goes.id)).toEqual([undefined]);
  });

  it("the project's id cannot be read there: the marked folder is found by the name in the destroyed files' paths", async () => {
    const s = await destroyedAfterSplit();
    await rm(join(at(s.old, s.goes.folder), "project.json"));
    expect(await placesFor(s.repo, s.goes.id)).toEqual([at(s.old, s.goes.folder)]);
  });

  it("a marked folder whose id cannot be read and that the move did not take is not given, even when the certificate names it", async () => {
    const s = await destroyedAfterSplit();
    await rename(at(s.old, s.goes.folder), join(s.old, "Projects", "Not taken"));
    await rm(join(s.old, "Projects", "Not taken", "project.json"));
    const cert = JSON.parse(await readFile(s.d.certificatePath, "utf8")) as { assets: object[] };
    await writeFile(s.d.certificatePath, JSON.stringify({ ...cert, assets: [{ ...cert.assets[0], path: "Projects/Not taken/x" }] }));
    expect(await placesFor(s.repo, s.goes.id)).toEqual([undefined]);
  });

  it("a whole move's folder is given only while its mark names this library", async () => {
    const { p, asset, repo } = await movedLibrary();
    kit.clock.now = DUE;
    await destroyRaw(repo, p.id, [asset.id], "tester");
    expect(await placesFor(repo, p.id)).toEqual([kit.lib.root]);
    const mark = join(kit.lib.root, "MOVED.json");
    await writeFile(mark, JSON.stringify({ ...(JSON.parse(await readFile(mark, "utf8")) as object), libraryId: "another-library" }));
    expect(await placesFor(repo, p.id)).toEqual([undefined]);
  });

  it("deleted by hand while a backup in the old place still holds the data: the folder that is gone is not named again", async () => {
    const s = await destroyedAfterSplit(true);
    const [place] = await placesFor(s.repo, s.goes.id);
    expect(place).toBe(at(s.old, s.goes.folder));
    await rm(place!, { recursive: true });
    await resumeDestruction(s.repo, s.goes.id);
    expect(await projectWarnings(s.repo, s.goes.id)).toContain(WARNING);
    expect(await placesFor(s.repo, s.goes.id)).toEqual([undefined]);
  });

  it("the project in use again in the library that stayed, under the same id, is not given", async () => {
    const s = await destroyedAfterSplit(true);
    await rm(at(s.old, s.goes.folder), { recursive: true });
    for (const folder of ["Projects/Goes back", s.goes.folder]) {
      await cp(at(s.N, s.goes.folder), at(s.old, folder), { recursive: true });
      const x = await openAt(s.old);
      expect(x.listProjects().map((p) => p.folder)).toContain(folder);
      expect(await placesFor(s.repo, s.goes.id), folder).toEqual([undefined]);
      await opened.pop()!.close();
      await rm(at(s.old, folder), { recursive: true });
    }
  });

  it("an older whole move out of the same folder, cut before the old copy was marked: the library that stayed is not given for it", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    const a = (await rawSource(goes)).assets[0]!;
    const old = kit.lib.root;
    const X = join(kit.tmp, "X");
    moveSeams.crashAfter = "switching-journal";
    try {
      await expect(executeMove(kit.lib, X, { deps: deps(), env: env(), sourceRepo: kit.repo })).rejects.toThrow();
    } finally {
      moveSeams.crashAfter = undefined;
    }
    await rm(X, { recursive: true });
    await kit.lib.close();
    const again = await openAt(old);
    await split(opened.at(-1)!, again, join(kit.tmp, "C"), [stays]);
    const repo = await openAt(join(kit.tmp, "C"));
    kit.clock.now = DUE;
    await destroyRaw(repo, goes.id, [a.id], "tester");
    const places = await placesFor(repo, goes.id);
    expect(places).toHaveLength(2);
    expect(places.filter((x) => x !== undefined)).toEqual([at(old, goes.folder)]);
  });

  it("moved away and back, then split: the old copy of a whole move is given, the folder that is a library again is not", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    const a = (await rawSource(goes)).assets[0]!;
    const old = kit.lib.root;
    const [P, C] = [join(kit.tmp, "P"), join(kit.tmp, "C")];
    await executeMove(kit.lib, P, { deps: deps(), env: env(), sourceRepo: kit.repo });
    const there = await openAt(P);
    await rm(old, { recursive: true });
    await executeMove(opened.at(-1)!, old, { deps: deps(), env: env(), sourceRepo: there });
    const back = await openAt(old);
    await split(opened.at(-1)!, back, C, [stays]);
    const repo = await openAt(C);
    kit.clock.now = DUE;
    await destroyRaw(repo, goes.id, [a.id], "tester");
    const places = await placesFor(repo, goes.id);
    expect(places).toHaveLength(3);
    expect(places.filter((x) => x !== undefined).sort()).toEqual([at(old, goes.folder), P].sort());

    // The same while no place answers: this computer's list shows that the folder came into use again. Each place is asked once.
    const given = async () => (await placesFor(repo, goes.id)).filter((x) => x !== undefined).sort();
    const answers: Array<() => void> = [];
    oldCopyLookSeams.hangRead = () => new Promise<void>((done) => void answers.push(done));
    try {
      const t = Date.now();
      expect(await given()).toEqual([at(old, goes.folder), P].sort());
      expect(Date.now() - t).toBeLessThan(2 * OLD_PLACE_LOOK_MS - 300);
      expect(answers).toHaveLength(2);
    } finally {
      delete oldCopyLookSeams.hangRead;
      for (const done of answers) done();
    }
    // And while its drive is not connected, whichever later record shows it.
    const off = join(kit.tmp, "Volumes", "Off", "Lib");
    await editList((r) => void Object.assign(r, { oldRoot: r.oldRoot === old ? off : r.oldRoot, newRoot: r.newRoot === old ? off : r.newRoot }));
    const [away, home, splitOff] = (JSON.parse(await readFile(listFile(), "utf8")) as { records: PendingOldCopy[] }).records as [PendingOldCopy, PendingOldCopy, PendingOldCopy];
    const records = (...list: PendingOldCopy[]) => writeFile(listFile(), JSON.stringify({ formatVersion: 1, records: list }));
    expect(await given()).toEqual([at(off, goes.folder), P].sort());
    await records(away, home);
    expect(await given()).toEqual([P]);
    // The library that stayed, which has its own id, moved on from there.
    await records(away, { ...splitOff, id: "later", libraryId: "the-library-that-stayed", split: false });
    expect(await given()).toEqual([]);
    // Only an earlier record names it, or none: the old folder, as before.
    await records({ ...home, id: "earlier" }, away);
    expect(await given()).toEqual([off]);
    await records(away);
    expect(await given()).toEqual([off]);
  }, 20_000);

  it("two destructions that name different old copies: each copy's folder is told from the certificates that name it", async () => {
    const p = await makeProject(kit, GOV, false, "Goes");
    const [a, b] = [(await rawSource(p, "RAW one")).assets[0]!, (await rawSource(p, "RAW two")).assets[0]!];
    const [one, two] = [join(kit.tmp, "One"), join(kit.tmp, "Two")];
    for (const [root, x, moveId] of [[one, a, "m1"], [two, b, "m2"]] as const) {
      await mkdir(join(at(root, x.path), ".."), { recursive: true });
      await writeFile(at(root, x.path), "RAW");
      await addPendingOldCopy(deps(), { oldRoot: root, newRoot: kit.lib.root, libraryId: kit.lib.id, split: true, movedFolders: [p.folder, "Projects/Other"], movedProjectIds: [p.id], moveId }, { files: {}, dirs: [] });
    }
    kit.clock.now = DUE;
    const say = async (file: string, path: string) => {
      const cert = JSON.parse(await readFile(file, "utf8")) as { assets: object[] };
      await writeFile(file, JSON.stringify({ ...cert, assets: [{ ...cert.assets[0], path }] }));
    };
    const first = await destroyRaw(kit.repo, p.id, [a.id], "tester");
    const second = await destroyRaw(kit.repo, p.id, [b.id], "tester");
    expect((await oldCopiesAwaitingDeletion(kit.repo, p.id)).map((d) => d.oldCopies.length)).toEqual([1, 1]);
    await say(first.certificatePath, "Projects/Not taken/x");
    await say(second.certificatePath, "Projects/Other/x");
    await rm(one, { recursive: true });
    await rm(two, { recursive: true });
    expect(await placesFor(kit.repo, p.id)).toEqual([undefined, join(two, "Projects", "Other")]);
  });

  it("a certificate that names a path out of the library, or a project that stayed, leads to neither", async () => {
    const s = await destroyedAfterSplit();
    const cert = JSON.parse(await readFile(s.d.certificatePath, "utf8")) as { projectId: string; assets: Array<{ path: string }> };
    const say = (projectId: string, path: string) => writeFile(s.d.certificatePath, JSON.stringify({ ...cert, projectId, assets: [{ ...cert.assets[0], path }] }));
    // Even with a damaged list that says the move took such a folder.
    await editList((r) => r.movedFolders.push("Projects/..", "Projects/.", "Projects/", "Projects/../.."));
    // Connected, and unplugged (then the list and the certificate are all there is).
    for (const oldRoot of [join(kit.tmp, "Volumes", "Off", "Lib"), s.old]) {
      await editList((r) => void (r.oldRoot = oldRoot));
      for (const path of ["Projects/../Projects/x", "Projects/./x/y", "Projects//x", "../Projects/x"]) {
        await say("no-such-project", path);
        expect(await placesFor(s.repo, s.goes.id), path).toEqual([undefined]);
      }
    }
    await say(s.stays.id, s.c.path);
    expect(await placesFor(s.repo, s.goes.id)).toEqual([undefined]);
    // Even one that carries a move's mark, in a list that says the move took its folder: the move did not take its id.
    await cp(join(at(s.old, s.goes.folder), "MOVED.json"), join(at(s.old, s.stays.folder), "MOVED.json"));
    await editList((r) => r.movedFolders.push(s.stays.folder));
    expect(await placesFor(s.repo, s.goes.id)).toEqual([undefined]);
    // A restored copy in which data was destroyed again has an id the move never knew: by the folder's name.
    await say("the-restored-copy", s.a.path);
    expect(await placesFor(s.repo, s.goes.id)).toEqual([at(s.old, s.goes.folder)]);
  });

  it("a split that has not finished: the project in the library that is open is not given as its own old copy", async () => {
    const p = await makeProject(kit, GOV, false, "Goes");
    const asset = (await rawSource(p)).assets[0]!;
    const newRoot = join(kit.tmp, "Copy");
    await mkdir(join(at(newRoot, asset.path), ".."), { recursive: true });
    await writeFile(at(newRoot, asset.path), "RAW interview audio bytes");
    await addPendingOldCopy(deps(), { oldRoot: kit.lib.root, newRoot, libraryId: kit.lib.id, split: true, movedFolders: [p.folder], movedProjectIds: [p.id], moveId: "m1" }, { files: {}, dirs: [] });
    kit.clock.now = DUE;
    await destroyRaw(kit.repo, p.id, [asset.id], "tester");
    expect(await placesFor(kit.repo, p.id)).toEqual([undefined]);
    // The same library reached through a link: nor then, and not while the place gives no answer.
    const link = join(kit.tmp, "Link");
    await symlink(kit.lib.root, link);
    let answer: () => void = () => {};
    for (const oldRoot of [link, kit.lib.root]) {
      // By its own path, not even for a move that has finished.
      await editList((r) => void Object.assign(r, { oldRoot, complete: oldRoot === kit.lib.root }));
      expect(await placesFor(kit.repo, p.id), oldRoot).toEqual([undefined]);
      oldCopyLookSeams.hangRead = () => new Promise<void>((done) => (answer = done));
      try {
        expect(await placesFor(kit.repo, p.id), oldRoot).toEqual([undefined]);
      } finally {
        delete oldCopyLookSeams.hangRead;
        answer();
        await new Promise((done) => setTimeout(done, 50));
      }
    }
  }, 20_000);
});

/** FR-1132: a library moved whole once (its old copy: `X`), then split: "Goes" went away (to N), "Stays" and "Stays too" stayed at B under a new library id. */
async function movedThenSplit(o: { destroyBefore?: boolean; deletedBefore?: boolean; encrypted?: boolean } = {}) {
  const goes = await makeProject(kit, GOV, false, "Goes");
  const stays = await makeProject(kit, GOV, o.encrypted === true, "Stays");
  const too = await makeProject(kit, GOV, false, "Stays too");
  const [g, s, t] = [(await rawSource(goes)).assets[0]!, (await rawSource(stays)).assets[0]!, (await rawSource(too)).assets[0]!];
  const [X, B, N] = [kit.lib.root, join(kit.tmp, "B"), join(kit.tmp, "N")];
  await moveTo(kit.lib, kit.repo, B);
  const whole = (await listedCopies())[0]!.id;
  const unlocked = async (r: Repo) => (r.isUnlocked(stays.id) ? undefined : await r.unlockProject(stays.id, PASS), r);
  let repo = await unlocked(await openAt(B));
  let before: Awaited<ReturnType<typeof destroyRaw>> | undefined;
  if (o.destroyBefore) {
    kit.clock.now = DUE;
    before = await destroyRaw(repo, stays.id, [s.id], "tester");
  }
  if (o.deletedBefore) await markPendingDeleted(deps(), whole, true);
  await moveTo(opened.at(-1)!, repo, N, [stays, too]);
  repo = await unlocked(await openAt(B));
  kit.clock.now = DUE;
  return { goes, stays, too, g, s, t, X, B, N, repo, lib: opened.at(-1)!, whole, before };
}
const moveTo = (lib: Library, repo: Repo, to: string, stay?: Project[]) => executeMove(lib, to, { deps: deps(), env: env(), sourceRepo: repo, ...(stay ? { excludeProjectIds: stay.map((x) => x.id) } : {}) });
const copiesList = () => join(kit.lib.appConfigDir, "pending-old-copies.json");
const listedCopies = async () => (JSON.parse(await readFile(copiesList(), "utf8")) as { records: PendingOldCopy[] }).records;
/** The drive of the listed old copy `id` is not connected. */
const unplug = async (id: string): Promise<void> => {
  const records = await listedCopies();
  records.find((r) => r.id === id)!.oldRoot = join(kit.tmp, "Volumes", "Off", "Lib");
  await writeFile(copiesList(), JSON.stringify({ formatVersion: 1, records }));
};
const inPlace = (root: string, rel: string) => join(root, ...rel.split("/"));
const saidOf = (r: { original: Record<string, unknown> }) => r.original.oldCopies as { status: string; notDestroyed: unknown[]; note: string };
const warned = async (repo: Repo, id: string) => (await projectWarnings(repo, id)).includes(WARNING);
const placesNow = async (repo: Repo, id: string) => (await oldCopiesBehindWarning(repo, id)).oldCopies.map((c) => c.place);

describe("FR-1132: after a split, the old copies made before it are found by the project", () => {
  it("the project that stayed: the old copy is named and warned of with its place; the warning ends when it is gone", async () => {
    const x = await movedThenSplit();
    const r = await destroyRaw(x.repo, x.stays.id, [x.s.id], "tester");
    expect(existsSync(inPlace(x.X, x.s.path))).toBe(true);
    expect(saidOf(r)).toMatchObject({ status: "pending", notDestroyed: [{ movedAt: MOVED_AT }] });
    expect(JSON.stringify(r.original)).not.toContain(kit.tmp);
    const e = (await events(x.repo, x.B, x.stays)).find((v) => v.details?.op === "retention.destroy")!;
    expect(e.details!.oldCopiesNotDestroyed).toMatchObject([{ id: x.whole }]);
    expect(await warned(x.repo, x.stays.id)).toBe(true);
    expect(await placesNow(x.repo, x.stays.id)).toEqual([x.X]);
    await rm(x.X, { recursive: true });
    await resumeDestruction(x.repo, x.stays.id);
    expect(await warned(x.repo, x.stays.id)).toBe(false);
  });

  it("an encrypted project: named; locked, the warning stays; unlocked, it ends", async () => {
    const x = await movedThenSplit({ encrypted: true });
    const r = await destroyRaw(x.repo, x.stays.id, [x.s.id], "tester");
    expect(saidOf(r).status).toBe("pending");
    x.repo.lockProject(x.stays.id);
    await rm(x.X, { recursive: true });
    await resumeDestruction(x.repo, x.stays.id);
    expect(await warned(x.repo, x.stays.id)).toBe(true);
    await x.repo.unlockProject(x.stays.id, PASS);
    await resumeDestruction(x.repo, x.stays.id);
    expect(await warned(x.repo, x.stays.id)).toBe(false);
  });

  it("a split cut after its first step, then a destruction in the part that stayed", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    await rawSource(goes);
    const s = (await rawSource(stays)).assets[0]!;
    const B = join(kit.tmp, "B");
    await moveTo(kit.lib, kit.repo, B);
    const repo = await openAt(B);
    moveSeams.crashAfter = "mark-old";
    try {
      await expect(moveTo(opened.at(-1)!, repo, join(kit.tmp, "N"), [stays])).rejects.toThrow();
    } finally {
      moveSeams.crashAfter = undefined;
    }
    for (const l of opened.splice(0)) await l.close().catch(() => {});
    const part = await openAt(B);
    expect(opened.at(-1)!.mode).toBe("read-write");
    kit.clock.now = DUE;
    expect(saidOf(await destroyRaw(part, stays.id, [s.id], "tester")).notDestroyed).toHaveLength(1);
  });

  it("two splits: the project that stayed twice", async () => {
    const x = await movedThenSplit();
    await moveTo(x.lib, x.repo, join(kit.tmp, "N2"), [x.stays]);
    const repo = await openAt(x.B);
    expect(saidOf(await destroyRaw(repo, x.stays.id, [x.s.id], "tester")).notDestroyed).toHaveLength(1);
    expect(await placesNow(repo, x.stays.id)).toEqual([x.X]);
  });

  it("two splits: the project that went away in the second: both copies are named, the split's by the project's own folder", async () => {
    const x = await movedThenSplit();
    await moveTo(x.lib, x.repo, join(kit.tmp, "N2"), [x.stays]);
    const repo = await openAt(join(kit.tmp, "N2"));
    expect(saidOf(await destroyRaw(repo, x.too.id, [x.t.id], "tester")).notDestroyed).toHaveLength(2);
    expect((await placesNow(repo, x.too.id)).sort()).toEqual([x.X, inPlace(x.B, x.too.folder)].sort());
  });

  it("the part that stayed is moved whole: both copies are named, and the warning ends only after the second is gone", async () => {
    const x = await movedThenSplit();
    const C = join(kit.tmp, "C");
    await moveTo(x.lib, x.repo, C);
    const repo = await openAt(C);
    expect(saidOf(await destroyRaw(repo, x.stays.id, [x.s.id], "tester")).notDestroyed).toHaveLength(2);
    await rm(x.B, { recursive: true });
    await resumeDestruction(repo, x.stays.id);
    expect(await placesNow(repo, x.stays.id)).toEqual([x.X]);
    await rm(x.X, { recursive: true });
    await resumeDestruction(repo, x.stays.id);
    expect(await warned(repo, x.stays.id)).toBe(false);
  });

  it("destroyed before the split: the place is still given after it, and the warning ends when the copy is gone", async () => {
    const x = await movedThenSplit({ destroyBefore: true });
    expect(saidOf(x.before!).status).toBe("pending");
    await resumeDestruction(x.repo, x.stays.id);
    expect(await placesNow(x.repo, x.stays.id)).toEqual([x.X]);
    await rm(x.X, { recursive: true });
    await resumeDestruction(x.repo, x.stays.id);
    expect(await warned(x.repo, x.stays.id)).toBe(false);
  });

  it("the list damaged at the destruction: a pass that can read it again finds the copy", async () => {
    const x = await movedThenSplit();
    const good = await readFile(copiesList(), "utf8");
    await writeFile(copiesList(), "{ damaged");
    const r = await destroyRaw(x.repo, x.stays.id, [x.s.id], "tester");
    expect(saidOf(r).status).toBe("unknown-pending");
    await writeFile(copiesList(), good);
    await resumeDestruction(x.repo, x.stays.id);
    expect((await readDestruction(x.repo, x.stays.id, r.certificatePath)).certificate!.oldCopies).toMatchObject({ status: "pending", outstanding: [{ movedAt: MOVED_AT }] });
    expect(await placesNow(x.repo, x.stays.id)).toEqual([x.X]);
  });

  it("the split made on another computer: the one that lists the old copy names it", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    await rawSource(goes);
    const s = (await rawSource(stays)).assets[0]!;
    const B = join(kit.tmp, "B");
    await moveTo(kit.lib, kit.repo, B);
    const other = await openAt(B, "B");
    await executeMove(opened.at(-1)!, join(kit.tmp, "N"), { deps: deps("B"), env: env(), sourceRepo: other, excludeProjectIds: [stays.id] });
    const repo = await openAt(B);
    kit.clock.now = DUE;
    expect(saidOf(await destroyRaw(repo, stays.id, [s.id], "tester")).status).toBe("pending");
  });

  it("only a backup in the old copy's Backups holds the data", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    await rawSource(goes);
    const s = (await rawSource(stays)).assets[0]!;
    await backupProject(kit.repo, stays.id);
    const B = join(kit.tmp, "B");
    await moveTo(kit.lib, kit.repo, B);
    const first = await openAt(B);
    await moveTo(opened.at(-1)!, first, join(kit.tmp, "N"), [stays]);
    await rm(join(kit.lib.root, "Projects"), { recursive: true });
    const repo = await openAt(B);
    kit.clock.now = DUE;
    expect(saidOf(await destroyRaw(repo, stays.id, [s.id], "tester")).status).toBe("pending");
  });

  it("a copy restored in the part that stayed inherits the warning with the place, and it ends when the old copy is gone", async () => {
    const x = await movedThenSplit();
    await destroyRaw(x.repo, x.stays.id, [x.s.id], "tester");
    const copy = await restoreBackup(x.repo, (await backupProject(x.repo, x.stays.id)).path);
    expect(await placesNow(x.repo, copy.projectId)).toEqual([x.X]);
    await rm(x.X, { recursive: true });
    await resumeDestruction(x.repo, copy.projectId);
    expect(await warned(x.repo, copy.projectId)).toBe(false);
  });

  it("an old copy named only because a backup there could not be told, which never took the project: it still settles after the split", async () => {
    const left = await makeProject(kit, GOV, false, "Left behind");
    const goes = await makeProject(kit, GOV, false, "Goes");
    for (const p of [left, goes]) await rawSource(p);
    const B = join(kit.tmp, "B");
    await moveTo(kit.lib, kit.repo, B, [left]);
    const repo = await openAt(B);
    const there: Kit = { ...kit, repo, lib: opened.at(-1)! };
    const made = await makeProject(there, GOV, false, "Made later");
    const file = await scratchFile(kit, "later.mp3", "made after the move");
    const a = (await addSource(there, made, { type: "interview", title: "Later", identifiable: true, files: [{ path: file, role: "original", handling: "copy" }] })).assets[0]!;
    const odd = join(kit.lib.root, "Backups", "Renamed - backup - modified 2026-11-10 0930.zip");
    await writeFile(odd, "not to be told");
    kit.clock.now = DUE;
    expect(saidOf(await destroyRaw(repo, made.id, [a.id], "tester")).notDestroyed).toHaveLength(1);
    await moveTo(there.lib, repo, join(kit.tmp, "N"), [made]);
    const stay = await openAt(B);
    await rm(odd);
    await resumeDestruction(stay, made.id);
    expect(await warned(stay, made.id)).toBe(false);
  });

  it("a later old copy of the part that went away is none of a project that stayed, also while its drive is not connected", async () => {
    const x = await movedThenSplit();
    const n = await openAt(x.N);
    await moveTo(opened.at(-1)!, n, join(kit.tmp, "N3"));
    await unplug((await listedCopies()).at(-1)!.id);
    const r = await destroyRaw(x.repo, x.stays.id, [x.s.id], "tester");
    expect(saidOf(r).notDestroyed).toHaveLength(1);
    expect(saidOf(r).note).not.toContain("may still hold");
  });

  it("never a library in use as the place: a project that went away in one split and stayed at its place in the next", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const too = await makeProject(kit, GOV, false, "Goes too");
    const stays = await makeProject(kit, GOV, false, "Stays");
    const g = (await rawSource(goes)).assets[0]!;
    for (const p of [too, stays]) await rawSource(p);
    const N = join(kit.tmp, "N");
    await moveTo(kit.lib, kit.repo, N, [stays]);
    const first = await openAt(N);
    await moveTo(opened.at(-1)!, first, join(kit.tmp, "M"), [goes]);
    const repo = await openAt(N);
    kit.clock.now = DUE;
    expect(saidOf(await destroyRaw(repo, goes.id, [g.id], "tester")).notDestroyed).toHaveLength(1);
    expect(await placesNow(repo, goes.id)).toEqual([inPlace(kit.lib.root, goes.folder)]);
  });

  it("a copy restored in the part that stayed, of the project that went away: its warning stays while the folder in this very library holds the file, and names that folder only", async () => {
    const x = await movedThenSplit();
    const n = await openAt(x.N);
    await destroyRaw(n, x.goes.id, [x.g.id], "tester");
    const copy = await restoreBackup(x.repo, (await backupProject(n, x.goes.id)).path);
    const folder = inPlace(x.B, x.goes.folder);
    expect((await placesNow(x.repo, copy.projectId)).sort()).toEqual([x.X, folder].sort());
    await rm(x.X, { recursive: true });
    await resumeDestruction(x.repo, copy.projectId);
    expect(existsSync(inPlace(x.B, x.g.path))).toBe(true);
    expect(await placesNow(x.repo, copy.projectId)).toEqual([folder]);
    await rm(folder, { recursive: true });
    await resumeDestruction(x.repo, copy.projectId);
    expect(await warned(x.repo, copy.projectId)).toBe(false);
  });

  it("an old copy the app deleted, its remains removed by hand: the part that went away does not drop the record the part that stayed still needs", async () => {
    const x = await movedThenSplit({ deletedBefore: true });
    const n = await openAt(x.N);
    await destroyRaw(x.repo, x.stays.id, [x.s.id], "tester");
    await destroyRaw(n, x.goes.id, [x.g.id], "tester");
    expect(await warned(x.repo, x.stays.id)).toBe(true);
    await rm(x.X, { recursive: true });
    await resumeDestruction(n, x.goes.id);
    // Seen empty: a new destruction does not name it, though its drive is not connected now.
    const good = await readFile(copiesList(), "utf8");
    await unplug(x.whole);
    expect(saidOf(await destroyRaw(x.repo, x.too.id, [x.t.id], "tester"))).toEqual({ status: "none", notDestroyed: [], note: "Old copies of the library left by a move: none known to this computer." });
    // The destruction that names it already still settles.
    await writeFile(copiesList(), good);
    await resumeDestruction(x.repo, x.stays.id);
    expect(await warned(x.repo, x.stays.id)).toBe(false);
  });

  it("an old copy the app deleted and that was seen empty is not named for the project that went away either, its drive not connected (a guard: so before FR-1132)", async () => {
    const x = await movedThenSplit({ deletedBefore: true });
    const n = await openAt(x.N);
    await rm(x.X, { recursive: true });
    await resumeDestruction(n, x.goes.id);
    if ((await listedCopies()).some((r) => r.id === x.whole)) await unplug(x.whole);
    const r = await destroyRaw(n, x.goes.id, [x.g.id], "tester");
    expect(saidOf(r).notDestroyed).toHaveLength(1); // the folder it was split out of
    expect(saidOf(r).note).not.toContain("may still hold");
  });

  it("a folder marked as moved away is not a project of the library: the record of a deleted copy that held it stays, also after a second split", async () => {
    const x = await movedThenSplit();
    await moveTo(x.lib, x.repo, join(kit.tmp, "N2"), [x.stays]);
    const repo = await openAt(x.B);
    const add = async (ids: string[]) => {
      const r = await addPendingOldCopy(deps(), { oldRoot: join(kit.tmp, "Gone"), newRoot: x.B, libraryId: opened.at(-1)!.id, split: false, movedFolders: [], movedProjectIds: ids, moveId: "m1" }, { files: {}, dirs: [] });
      await markPendingComplete(deps(), r.id);
      await markPendingDeleted(deps(), r.id, true);
      return r.id;
    };
    const [first, second, own] = [await add([x.stays.id, x.goes.id]), await add([x.stays.id, x.too.id]), await add([x.stays.id])];
    await resumeDestruction(repo, x.stays.id);
    const left = await listedCopies();
    expect(left.map((r) => r.id)).toEqual(expect.arrayContaining([first, second]));
    expect(left.map((r) => r.id)).not.toContain(own);
    expect(left.filter((r) => [first, second].includes(r.id)).map((r) => r.deleted)).toMatchObject([{ emptied: true }, { emptied: true }]);
  });

  it("never the library in use itself: the part that went away was moved back into the folder it was split out of", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    const g = (await rawSource(goes)).assets[0]!;
    await rawSource(stays);
    const [A, N] = [kit.lib.root, join(kit.tmp, "N")];
    await moveTo(kit.lib, kit.repo, N, [stays]);
    const stayed = await openAt(A);
    await moveTo(opened.at(-1)!, stayed, join(kit.tmp, "C"));
    await rm(A, { recursive: true });
    const away = await openAt(N);
    await moveTo(opened.at(-1)!, away, A);
    await rm(N, { recursive: true });
    const repo = await openAt(A);
    kit.clock.now = DUE;
    expect(saidOf(await destroyRaw(repo, goes.id, [g.id], "tester"))).toMatchObject({ status: "none", notDestroyed: [] });
    expect(await warned(repo, goes.id)).toBe(false);
  });

  it("a restored copy in a library that was moved away and back: the folder a split left here counts once, not for the earlier whole move too", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    const g = (await rawSource(goes)).assets[0]!;
    await rawSource(stays);
    const [A, B, N] = [kit.lib.root, join(kit.tmp, "B"), join(kit.tmp, "N")];
    await moveTo(kit.lib, kit.repo, B);
    await rm(A, { recursive: true });
    const there = await openAt(B);
    await moveTo(opened.at(-1)!, there, A);
    await rm(B, { recursive: true });
    const back = await openAt(A);
    await moveTo(opened.at(-1)!, back, N, [stays]);
    const n = await openAt(N);
    kit.clock.now = DUE;
    await destroyRaw(n, goes.id, [g.id], "tester");
    const repo = await openAt(A);
    const copy = await restoreBackup(repo, (await backupProject(n, goes.id)).path);
    await resumeDestruction(repo, copy.projectId);
    expect(await placesNow(repo, copy.projectId)).toEqual([inPlace(A, goes.folder)]);
  });

  it("the list damaged at the destruction: a pass of a copy restored since finds the old copy by the project the destruction was made in", async () => {
    const x = await movedThenSplit();
    const good = await readFile(copiesList(), "utf8");
    await writeFile(copiesList(), "{ damaged");
    await destroyRaw(x.repo, x.stays.id, [x.s.id], "tester");
    const copy = await restoreBackup(x.repo, (await backupProject(x.repo, x.stays.id)).path);
    await writeFile(copiesList(), good);
    await resumeDestruction(x.repo, copy.projectId);
    expect(await placesNow(x.repo, copy.projectId)).toEqual([x.X]);
  });

  it("the list damaged at the destruction: an old copy the app deleted and that was seen empty is not named once the list can be read, its drive not connected", async () => {
    const x = await movedThenSplit({ deletedBefore: true });
    const n = await openAt(x.N);
    await rm(x.X, { recursive: true });
    await resumeDestruction(n, x.goes.id);
    expect((await listedCopies()).find((r) => r.id === x.whole)!.deleted).toMatchObject({ emptied: true });
    await unplug(x.whole);
    const good = await readFile(copiesList(), "utf8");
    await writeFile(copiesList(), "{ damaged");
    const r = await destroyRaw(x.repo, x.stays.id, [x.s.id], "tester");
    expect(saidOf(r).status).toBe("unknown-pending");
    await writeFile(copiesList(), good);
    await resumeDestruction(x.repo, x.stays.id);
    expect(await warned(x.repo, x.stays.id)).toBe(false);
  });

  it("a file in the trash of the library a split left in place is said as holding at the destruction itself (R409 c)", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    const g = (await rawSource(goes)).assets[0]!;
    await rawSource(stays);
    const [A, N] = [kit.lib.root, join(kit.tmp, "N")];
    await moveTo(kit.lib, kit.repo, N, [stays]);
    await rm(inPlace(A, goes.folder), { recursive: true });
    await mkdir(join(A, ".tmp", "trash-01"), { recursive: true });
    await writeFile(join(A, ".tmp", "trash-01", basename(g.path)), "RAW");
    const repo = await openAt(N);
    kit.clock.now = DUE;
    expect(saidOf(await destroyRaw(repo, goes.id, [g.id], "tester")).note).toContain("still holds the destroyed data and was not destroyed");
  });

  it("so is a backup there told by its name only", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    const g = (await rawSource(goes)).assets[0]!;
    await rawSource(stays);
    const [A, N] = [kit.lib.root, join(kit.tmp, "N")];
    await moveTo(kit.lib, kit.repo, N, [stays]);
    await rm(inPlace(A, goes.folder), { recursive: true });
    await mkdir(join(A, "Backups"), { recursive: true });
    await writeFile(join(A, "Backups", "Goes - backup - modified 2026-11-10 0930.zip"), "a backup of that name");
    const repo = await openAt(N);
    kit.clock.now = DUE;
    expect(saidOf(await destroyRaw(repo, goes.id, [g.id], "tester")).note).toContain("still holds the destroyed data and was not destroyed");
  });

  it("a copy restored in a third library, whose own Backups hold one that cannot be told: the warning ends when the folder the split left is gone", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    const g = (await rawSource(goes)).assets[0]!;
    await rawSource(stays);
    const [A, N] = [kit.lib.root, join(kit.tmp, "N")];
    await moveTo(kit.lib, kit.repo, N, [stays]);
    const repo = await openAt(N);
    kit.clock.now = DUE;
    await destroyRaw(repo, goes.id, [g.id], "tester");
    const backup = await backupProject(repo, goes.id);
    const third = join(kit.tmp, "Third");
    await (await createLibrary(third, "Third", deps())).close();
    const there = await openAt(third);
    const copy = await restoreBackup(there, backup.path);
    expect(await warned(there, copy.projectId)).toBe(true);
    await mkdir(join(third, "Backups"), { recursive: true });
    await writeFile(join(third, "Backups", "Renamed - backup - modified 2026-11-10 0930.zip"), "not to be told");
    await rm(inPlace(A, goes.folder), { recursive: true });
    await resumeDestruction(there, copy.projectId);
    expect(await warned(there, copy.projectId)).toBe(false);
  });
});

describe("FR-1132: a destruction made after a split, before the app looked by project, is looked at once more", () => {
  /** A destruction as the app made it then: the certificate says that no old copy is known. `clean`: of raw data added after the whole move, which the old copy never held. */
  async function missedOne(o: { clean?: boolean } = {}) {
    const x = await movedThenSplit();
    const s = o.clean ? await later(x) : x.s;
    const good = await readFile(copiesList(), "utf8");
    await rm(copiesList());
    const r = await destroyRaw(x.repo, x.stays.id, [s.id], "tester");
    expect(saidOf(r).status).toBe("none");
    await writeFile(copiesList(), good);
    return { ...x, r, good };
  }
  const later = async (x: { repo: Repo; lib: Library; stays: Project }) => {
    const path = await scratchFile(kit, "later.mp3", "made after the move");
    return (await addSource({ ...kit, repo: x.repo, lib: x.lib }, x.stays, { type: "interview", title: "Later", identifiable: true, files: [{ path, role: "original", handling: "copy" }] })).assets[0]!;
  };
  const amendmentsOf = async (x: { repo: Repo; stays: Project }, r: { certificatePath: string }) => (await readDestruction(x.repo, x.stays.id, r.certificatePath)).amendments.length;

  it("the copy is found once, with one amendment beside the certificate, which is not changed; the warning ends when the copy is gone", async () => {
    const x = await missedOne();
    const certificate = await readFile(x.r.certificatePath, "utf8");
    await resumeDestruction(x.repo, x.stays.id);
    await resumeDestruction(x.repo, x.stays.id);
    expect(await warned(x.repo, x.stays.id)).toBe(true);
    expect(await placesNow(x.repo, x.stays.id)).toEqual([x.X]);
    const rec = await readDestruction(x.repo, x.stays.id, x.r.certificatePath);
    expect(rec.amendments).toHaveLength(1);
    expect(rec.problem).toBeUndefined();
    expect(rec.certificate!.oldCopies).toMatchObject({ status: "pending", outstanding: [{ movedAt: MOVED_AT }] });
    expect(await readFile(x.r.certificatePath, "utf8")).toBe(certificate);
    await rm(x.X, { recursive: true });
    await resumeDestruction(x.repo, x.stays.id);
    expect(await warned(x.repo, x.stays.id)).toBe(false);
    expect(await amendmentsOf(x, x.r)).toBe(2);
    await resumeDestruction(x.repo, x.stays.id);
    expect(await amendmentsOf(x, x.r)).toBe(2);
  });

  it("while its drive is not connected nothing is recorded; connected again, the copy is found", async () => {
    const x = await missedOne();
    await unplug(x.whole);
    await resumeDestruction(x.repo, x.stays.id);
    expect(await amendmentsOf(x, x.r)).toBe(0);
    expect(await warned(x.repo, x.stays.id)).toBe(false);
    await writeFile(copiesList(), x.good);
    await resumeDestruction(x.repo, x.stays.id);
    expect(await amendmentsOf(x, x.r)).toBe(1);
    expect(await warned(x.repo, x.stays.id)).toBe(true);
  });

  it("a backup there that cannot be told does not hide what the copy holds of another destruction in the same pass", async () => {
    const x = await movedThenSplit();
    const b = await later(x);
    await writeFile(join(x.X, "Backups", "Renamed - backup - modified 2026-11-10 0930.zip"), "not to be told");
    const good = await readFile(copiesList(), "utf8");
    await rm(copiesList());
    const never = await destroyRaw(x.repo, x.stays.id, [b.id], "tester");
    kit.clock.now = new Date(DUE.getTime() + 60_000);
    const held = await destroyRaw(x.repo, x.stays.id, [x.s.id], "tester");
    await writeFile(copiesList(), good);
    await resumeDestruction(x.repo, x.stays.id);
    expect([await amendmentsOf(x, never), await amendmentsOf(x, held)]).toEqual([0, 1]);
  });

  // Guards, but for the last lines of the second: nothing was looked at again before, so they were green then too.
  it("a copy that never held the data: nothing recorded, no warning, also not once its drive is not connected", async () => {
    const x = await missedOne({ clean: true });
    await resumeDestruction(x.repo, x.stays.id);
    await unplug(x.whole);
    await resumeDestruction(x.repo, x.stays.id);
    expect(await amendmentsOf(x, x.r)).toBe(0);
    expect(await warned(x.repo, x.stays.id)).toBe(false);
  });

  it("two old copies whose drives give no answer in time, two destructions: each is asked once in a pass, and nothing is recorded", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    await rawSource(goes);
    const [a, b] = [(await rawSource(stays)).assets[0]!, (await rawSource(stays, "a second recording")).assets[0]!];
    const [B, C] = [join(kit.tmp, "B"), join(kit.tmp, "C")];
    await moveTo(kit.lib, kit.repo, B);
    const first = await openAt(B);
    await moveTo(opened.at(-1)!, first, C);
    const second = await openAt(C);
    await moveTo(opened.at(-1)!, second, join(kit.tmp, "N"), [stays]);
    const repo = await openAt(C);
    const good = await readFile(copiesList(), "utf8");
    await rm(copiesList());
    kit.clock.now = DUE;
    await destroyRaw(repo, stays.id, [a.id], "tester");
    kit.clock.now = new Date(DUE.getTime() + 60_000);
    await destroyRaw(repo, stays.id, [b.id], "tester");
    await writeFile(copiesList(), good);
    const asked: string[] = [];
    // Each answers a little after the limit, so that it could be asked again for the second destruction.
    oldCopyLookSeams.hang = (root) => {
      asked.push(root);
      return new Promise<OldPlaceLook>((done) => setTimeout(() => done("holds"), OLD_PLACE_LOOK_MS + 200));
    };
    try {
      await resumeDestruction(repo, stays.id);
    } finally {
      delete oldCopyLookSeams.hang;
    }
    expect(asked).toEqual([kit.lib.root, B]);
    expect(await warned(repo, stays.id)).toBe(false);
    await new Promise((done) => setTimeout(done, 400));
    await resumeDestruction(repo, stays.id);
    expect((await oldCopiesAwaitingDeletion(repo, stays.id)).map((d) => d.oldCopies.length)).toEqual([2, 2]);
  }, 30_000);

  it("a copy left by a move made after the destruction is not looked at", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    await rawSource(goes);
    const s = (await rawSource(stays)).assets[0]!;
    kit.clock.now = DUE;
    const r = await destroyRaw(kit.repo, stays.id, [s.id], "tester");
    kit.clock.now = new Date(DUE.getTime() + 60_000);
    const B = join(kit.tmp, "B");
    await moveTo(kit.lib, kit.repo, B);
    const first = await openAt(B);
    await moveTo(opened.at(-1)!, first, join(kit.tmp, "N"), [stays]);
    const repo = await openAt(B);
    let looks = 0;
    oldCopyLookSeams.hang = async () => (looks++, "holds");
    try {
      await resumeDestruction(repo, stays.id);
    } finally {
      delete oldCopyLookSeams.hang;
    }
    expect(looks).toBe(0);
    expect(await amendmentsOf({ repo, stays }, { certificatePath: join(B, stays.folder, "retention", basename(r.certificatePath)) })).toBe(0);
  });

  it("the copy gone before the pass: nothing recorded", async () => {
    const x = await missedOne();
    await rm(x.X, { recursive: true });
    await resumeDestruction(x.repo, x.stays.id);
    expect(await amendmentsOf(x, x.r)).toBe(0);
    expect(await warned(x.repo, x.stays.id)).toBe(false);
  });

  /** The roots of the old places a pass looks at. */
  const askedIn = async (repo: Repo, id: string) => {
    const asked: string[] = [];
    oldCopyLookSeams.hang = async (root) => (asked.push(root), "none");
    try {
      await resumeDestruction(repo, id);
    } finally {
      delete oldCopyLookSeams.hang;
    }
    return asked;
  };

  it("only the copies the destruction may have missed are looked at: not one of the open library's own, nor one whose move did not take the project", async () => {
    const x = await movedThenSplit();
    const C = join(kit.tmp, "C");
    await moveTo(x.lib, x.repo, C);
    const repo = await openAt(C);
    const a = await later({ repo, lib: opened.at(-1)!, stays: x.stays });
    await destroyRaw(repo, x.stays.id, [a.id], "tester");
    expect(await askedIn(repo, x.stays.id)).toEqual([x.X]);
  });

  it("a copy the app deleted and that was seen empty is not looked at", async () => {
    const x = await movedThenSplit({ deletedBefore: true });
    const n = await openAt(x.N);
    await rm(x.X, { recursive: true });
    await resumeDestruction(n, x.goes.id);
    expect((await listedCopies()).find((r) => r.id === x.whole)!.deleted).toMatchObject({ emptied: true });
    await destroyRaw(x.repo, x.stays.id, [x.s.id], "tester");
    expect(await askedIn(x.repo, x.stays.id)).toEqual([]);
  });

  /** A file named like `path`, in the trash of the library folder `root`. */
  const trashed = async (root: string, path: string) => {
    const dir = join(root, ".tmp", "trash-01");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, basename(path)), "a file of that name");
  };

  it("a file of the same name in the trash of the library a split left in place says nothing against a right certificate", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const too = await makeProject(kit, GOV, false, "Goes too");
    const stays = await makeProject(kit, GOV, false, "Stays");
    const g = (await rawSource(goes)).assets[0]!;
    for (const p of [too, stays]) await rawSource(p);
    const N = join(kit.tmp, "N");
    await moveTo(kit.lib, kit.repo, N, [stays]);
    const first = await openAt(N);
    await moveTo(opened.at(-1)!, first, join(kit.tmp, "M"), [goes]);
    const repo = await openAt(N);
    await rm(inPlace(kit.lib.root, goes.folder), { recursive: true });
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, goes.id, [g.id], "tester");
    expect(saidOf(r).status).toBe("none");
    await trashed(kit.lib.root, g.path);
    await resumeDestruction(repo, goes.id);
    expect(await amendmentsOf({ repo, stays: goes }, r)).toBe(0);
    expect(await warned(repo, goes.id)).toBe(false);
  });

  it("nor does one in the trash of a library that is in use where a whole move left its old copy", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    await rawSource(goes);
    const s = (await rawSource(stays)).assets[0]!;
    const [A, B] = [kit.lib.root, join(kit.tmp, "B")];
    await moveTo(kit.lib, kit.repo, B);
    await rm(A, { recursive: true });
    const whole = await openAt(B);
    await moveTo(opened.at(-1)!, whole, A, [stays]);
    const repo = await openAt(B);
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, stays.id, [s.id], "tester");
    expect(saidOf(r).status).toBe("none");
    await trashed(A, s.path);
    await resumeDestruction(repo, stays.id);
    expect(await amendmentsOf({ repo, stays }, r)).toBe(0);
    expect(await warned(repo, stays.id)).toBe(false);
  });

  it("in the trash of an old copy left by a whole move it is found", async () => {
    const x = await missedOne();
    await rm(join(x.X, "Projects"), { recursive: true });
    await trashed(x.X, x.s.path);
    await resumeDestruction(x.repo, x.stays.id);
    expect(await amendmentsOf(x, x.r)).toBe(1);
    expect(await warned(x.repo, x.stays.id)).toBe(true);
  });

  it("also in one whose library.json and mark are gone: no library is in use there", async () => {
    const x = await missedOne();
    await rm(join(x.X, "Projects"), { recursive: true });
    await rm(join(x.X, "library.json"));
    await rm(join(x.X, "MOVED.json"), { force: true });
    await trashed(x.X, x.s.path);
    await resumeDestruction(x.repo, x.stays.id);
    expect(await amendmentsOf(x, x.r)).toBe(1);
  });

  it("a backup told by its name only, in the library in use a split left in place, says nothing against a right certificate", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const too = await makeProject(kit, GOV, false, "Goes too");
    const stays = await makeProject(kit, GOV, false, "Stays");
    const g = (await rawSource(goes)).assets[0]!;
    for (const p of [too, stays]) await rawSource(p);
    const [A, N] = [kit.lib.root, join(kit.tmp, "N")];
    await moveTo(kit.lib, kit.repo, N, [stays]);
    const first = await openAt(N);
    await moveTo(opened.at(-1)!, first, join(kit.tmp, "M"), [goes]);
    const repo = await openAt(N);
    await rm(inPlace(A, goes.folder), { recursive: true });
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, goes.id, [g.id], "tester");
    expect(saidOf(r).status).toBe("none");
    // A is in use: a new project of the same name there is backed up, and the backup's entries are lost.
    const inUse = await openAt(A);
    const other = await makeProject({ ...kit, repo: inUse, lib: opened.at(-1)! }, GOV, false, "Goes");
    const backup = await backupProject(inUse, other.id);
    for (const f of ["backups-manifest.json", "backups-state.json"]) await rm(join(A, "Backups", f), { force: true });
    expect(existsSync(backup.path)).toBe(true);
    await resumeDestruction(repo, goes.id);
    expect(await amendmentsOf({ repo, stays: goes }, r)).toBe(0);
    expect(await warned(repo, goes.id)).toBe(false);
  });

  it("nor does one in a library that is in use where a whole move left its old copy", async () => {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, false, "Stays");
    await rawSource(goes);
    const s = (await rawSource(stays)).assets[0]!;
    const [A, B] = [kit.lib.root, join(kit.tmp, "B")];
    await moveTo(kit.lib, kit.repo, B);
    await rm(A, { recursive: true });
    const whole = await openAt(B);
    await moveTo(opened.at(-1)!, whole, A, [stays]);
    const repo = await openAt(B);
    kit.clock.now = DUE;
    const r = await destroyRaw(repo, stays.id, [s.id], "tester");
    expect(saidOf(r).status).toBe("none");
    await mkdir(join(A, "Backups"), { recursive: true });
    await writeFile(join(A, "Backups", "Stays - backup - modified 2026-11-10 0930.zip"), "a backup of that name");
    await resumeDestruction(repo, stays.id);
    expect(await amendmentsOf({ repo, stays }, r)).toBe(0);
    expect(await warned(repo, stays.id)).toBe(false);
  });

  it("a backup in an old copy left by a whole move: told by its name only it is no proof, told by its entry it is found", async () => {
    const x = await missedOne();
    await rm(join(x.X, "Projects"), { recursive: true });
    const file = "Stays - backup - modified 2026-11-10 0930.zip";
    await mkdir(join(x.X, "Backups"), { recursive: true });
    await writeFile(join(x.X, "Backups", file), "a backup of that name");
    await resumeDestruction(x.repo, x.stays.id);
    expect(await amendmentsOf(x, x.r)).toBe(0);
    expect(await warned(x.repo, x.stays.id)).toBe(false);
    await writeFile(join(x.X, "Backups", "backups-manifest.json"), JSON.stringify({ backups: [{ file, projectId: x.stays.id, assets: [x.s.id] }] }));
    await resumeDestruction(x.repo, x.stays.id);
    expect(await amendmentsOf(x, x.r)).toBe(1);
    expect(await warned(x.repo, x.stays.id)).toBe(true);
  });

  /**
   * "Stays" backed up in the first library `X`, which is then moved whole and split; raw data added after that (`X` never
   * held it), or with `held` the first recording (the backup holds it), is due. Of `X` only the backup is left, told by
   * its manifest entry, by its owner in the state file only, or by the key it is sealed with only.
   */
  async function backupLeft(told: "entry" | "owner" | "key", o: { held?: boolean } = {}) {
    const goes = await makeProject(kit, GOV, false, "Goes");
    const stays = await makeProject(kit, GOV, told === "key", "Stays");
    await rawSource(goes);
    const first = (await rawSource(stays)).assets[0]!;
    const file = basename((await backupProject(kit.repo, stays.id)).path);
    const [X, B] = [kit.lib.root, join(kit.tmp, "B")];
    const unlocked = async (r: Repo) => (r.isUnlocked(stays.id) ? undefined : await r.unlockProject(stays.id, PASS), r);
    await moveTo(kit.lib, kit.repo, B);
    const whole = await unlocked(await openAt(B));
    await moveTo(opened.at(-1)!, whole, join(kit.tmp, "N"), [stays]);
    const repo = await unlocked(await openAt(B));
    const s = o.held ? first : await later({ repo, lib: opened.at(-1)!, stays });
    const [manifest, state] = ["backups-manifest.json", "backups-state.json"].map((f) => join(X, "Backups", f)) as [string, string];
    await rm(join(X, "Projects"), { recursive: true });
    expect(existsSync(join(X, "Backups", file))).toBe(true);
    expect(file.endsWith(".enc")).toBe(told === "key");
    if (told === "entry") {
      const entry = (JSON.parse(await readFile(manifest, "utf8")) as { backups: Array<{ file: string; projectId: string; assets: string[] }> }).backups.find((b) => b.file === file)!;
      expect(entry.projectId).toBe(stays.id);
      expect(entry.assets).toContain(first.id);
      expect(entry.assets).not.toContain(s.id);
    } else {
      await rm(manifest);
      await rm(state, { force: true });
      // Under an earlier name of the project, so that its name does not tell of it as well.
      const renamed = file.replace(/^Stays/u, "Earlier");
      expect(renamed).not.toBe(file);
      await rename(join(X, "Backups", file), join(X, "Backups", renamed));
      if (told === "owner") await writeFile(state, JSON.stringify({ owners: { [renamed]: stays.id } }));
    }
    kit.clock.now = DUE;
    return { stays, repo, s };
  }

  for (const [name, told, held] of [
    ["whose entry lists its assets, none of them destroyed,", "entry", false],
    ["known only by its owner in the state file", "owner", false],
    ["known only by the key it is sealed with", "key", false],
    ["known only by the key it is sealed with, also when it does hold the data (what it holds cannot be told)", "key", true],
  ] as const)
    it(`a backup in the old copy ${name} says nothing against a certificate already made`, async () => {
      const x = await backupLeft(told, { held });
      const good = await readFile(copiesList(), "utf8");
      await rm(copiesList());
      const r = await destroyRaw(x.repo, x.stays.id, [x.s.id], "tester");
      expect(saidOf(r).status).toBe("none");
      const before = await amendmentsOf(x, r); // the backups of the library in use may have amended it
      await writeFile(copiesList(), good);
      await resumeDestruction(x.repo, x.stays.id);
      expect(await amendmentsOf(x, r)).toBe(before);
      expect(await warned(x.repo, x.stays.id)).toBe(false);
    });

  for (const told of ["owner", "key"] as const)
    it(`the destruction itself still names an old copy with a backup known only by its ${told}`, async () => {
      const x = await backupLeft(told);
      const r = await destroyRaw(x.repo, x.stays.id, [x.s.id], "tester");
      expect(saidOf(r)).toMatchObject({ status: "pending", notDestroyed: [{ movedAt: MOVED_AT }] });
      expect(saidOf(r).note).toContain("still holds the destroyed data and was not destroyed");
      expect(await warned(x.repo, x.stays.id)).toBe(true);
    });
});
