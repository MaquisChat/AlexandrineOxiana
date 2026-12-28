import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp, { appendFile, chmod, cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { newId, sealEvent, type AuditEvent, type Provenance, type SourceDraft } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "./crypto/keys.js";
import type { Deps } from "./deps.js";
import { IndexHandle } from "./index/db.js";
import { createLibrary, isClosed, movedAwayKey, openLibrary, projectMovedAway, type Library } from "./library.js";
import { classifyLocation, defaultLocationEnv, parseMacMount, parseProcMounts, parseWindowsDrives, type LocationEnv } from "./location.js";
import {
  InvalidConfirmTokenError,
  MoveNotAllowedError,
  MoveVerificationError,
  SimulatedMoveCrash,
  acceptMovePlan,
  completeMove,
  deleteOldCopy,
  executeMove,
  finishMoveAt,
  listPendingOldCopies,
  oldCopyMarkedFor,
  listUnfinishedMoves,
  moveSeams,
  planMove,
} from "./move.js";
import { acquireLock, releaseLock } from "./lock.js";
import { approvedFolders, rememberApprovedFolders } from "./import/approved-folders.js";
import { addWatchedFolder, listWatchedFolders, removeWatchedFolder, setWatchFolder } from "./import/watch.js";
import { getWatchChoices, reserveWatchDownload, setWatchChoices } from "./import/watch-choices.js";
import { ZOTERO_SYNC_FILE, ZOTERO_SYNC_HISTORY_FILE, pauseLink, putZoteroSyncRun, readZoteroSyncHistory, readZoteroSyncSettings, setZoteroSyncUnfinished, writeZoteroSyncSettings, zoteroHistoryBackoff, type ZoteroSyncRun } from "./import/zotero-sync-settings.js";
import "./consent-docs.js"; // its hook of an opening (R117 I5) is registered only when the module is loaded
import { backupProject, backupSeams, listBackups, pruneBackups, restoreBackup } from "./export/backup.js";
import { exportBibliography } from "./export/bibliography.js";
import { writeRefmanExport } from "./export/refman-export.js";
import { OldCopiesUnreadableError, addPendingOldCopy, logsMovedFrom, markPendingComplete } from "./old-copies.js";
import { reconnect } from "./reconnect.js";
import { forgetLibrary, listLibraries } from "./registry.js";
import { attentionSeams, newAttentionId, readHeld, readOutbox, writeAttention, writeOutbox, type UnrecordedAudit } from "./repo/attention.js";
import { unlessAsMoved } from "./repo/audit-store.js";
import { AUDIT_SEGMENT_SIZE, projectWarnings, writeQueueTurn, type Repo } from "./repo/index.js";
import { openRepoForMove } from "./repo/repo.js";
import { SimulatedCrash, openTestRepo, seams } from "./repo/testing.js";

const FAST = 2 ** 10;
const NOW = "2026-11-09T14:30:00.000Z";

/** Non-identifying, unencrypted, may live in a cloud-synced folder. */
const CLOUD_OK_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
residency:
  allowed: [device, removable, cloud_folder]
`;
const HIPAA_GOV = `profiles: [hipaa]
`;
/** Encryption at rest required: an unencrypted project is refused (recorded in the library's own audit log). */
const NEEDS_ENCRYPTION = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: required
`;

let tmp: string;
let now: Date;
let ring: KeyRing;
let pdf: string;
let env: LocationEnv;
let open: Library[];

function mkDeps(): Deps {
  return {
    clock: () => now,
    deviceId: "dev-A",
    hostname: "host-A",
    pid: process.pid,
    isPidAlive: () => true,
    appConfigDir: join(tmp, "config"),
    settleMs: 0,
    setInterval: () => ({}),
    clearInterval: () => {},
  };
}

function draft(title: string): SourceDraft {
  return {
    projectIds: [],
    type: "article-journal",
    title: { variants: [{ lang: "en", kind: "original", value: title }] },
    creators: [{ family: "Smith", given: "Jane", role: "author" }],
    issued: "2025",
    identifiers: {},
    caseAttributes: {},
    availability: { status: "available" },
    collectionIds: [],
    tagIds: [],
    participantIds: [],
  };
}
function provenance(): Provenance {
  return {
    captureMethod: "manual_upload",
    capturedAt: NOW,
    tool: { name: "ao", version: "0.0.0" },
    fileHashes: {},
    legal: { status: "public" },
    identifiable: false,
  };
}

async function walkFiles(dir: string, base = ""): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walkFiles(join(dir, e.name), rel)));
    else out.push(rel);
  }
  return out.sort();
}
const sha = async (p: string) => createHash("sha256").update(await readFile(p)).digest("hex");
async function hashes(root: string, skip: (rel: string) => boolean = () => false): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const rel of await walkFiles(root)) if (!skip(rel)) out[rel] = await sha(join(root, rel));
  return out;
}
const notLock = (rel: string) => rel === ".lock";

async function auditOf(root: string, folder: string): Promise<AuditEvent[]> {
  const dir = join(root, folder, "audit");
  const out: AuditEvent[] = [];
  for (const f of (await readdir(dir)).sort()) {
    for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) out.push(JSON.parse(line) as AuditEvent);
  }
  return out;
}

interface Fixture {
  lib: Library;
  repo: Repo;
  a: { id: string; folder: string };
  b: { id: string; folder: string };
}

/** A library with two projects (A: cloud-ok with 3 sources, B: `govB`), plus an Exports file kept 0600. */
async function fixture(govB = CLOUD_OK_GOV, encryptB = false): Promise<Fixture> {
  const lib = await createLibrary(join(tmp, "Src"), "Lib", mkDeps());
  open.push(lib);
  const repo = await openTestRepo(lib, ring, { clock: () => now, tz: "UTC", actor: "tester", scryptN: FAST });
  const pa = (await repo.createProject({ name: "A", governanceYaml: CLOUD_OK_GOV, encryption: { enabled: false } })).project;
  const pb = (
    await repo.createProject({
      name: "B",
      governanceYaml: govB,
      encryption: encryptB ? { enabled: true, passphrase: "correct horse battery" } : { enabled: false },
    })
  ).project;
  for (const t of ["One", "Two", "Three"]) {
    await repo.createSource(pa.id, draft(t), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
  }
  if (!encryptB) await repo.createSource(pb.id, draft("Bee"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
  await writeFile(join(lib.root, "Exports", "private.txt"), "owner only", { mode: 0o600 });
  await chmod(join(lib.root, "Exports", "private.txt"), 0o600);
  return { lib, repo, a: { id: pa.id, folder: pa.folder }, b: { id: pb.id, folder: pb.folder } };
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-move-"));
  now = new Date(NOW);
  ring = new KeyRing();
  open = [];
  env = { homeDir: join(tmp, "home"), platform: "linux", mounts: [{ path: "/", removable: false, network: false }] };
  pdf = join(tmp, "input.pdf");
  await writeFile(pdf, "%PDF-1.7\nhello research\n%%EOF\n");
});
afterEach(async () => {
  seams.failUndo = undefined;
  seams.failAuditAppendFor = undefined;
  seams.crashAt = undefined;
  moveSeams.crashAfter = undefined;
  moveSeams.unreadableDir = undefined;
  moveSeams.fail = undefined;
  moveSeams.crashInDelete = undefined;
  backupSeams.crashAt = undefined;
  attentionSeams.crashAt = undefined;
  for (const l of open) await l.close();
  ring.clear();
  await rm(tmp, { recursive: true, force: true });
});

describe("classifyLocation", () => {
  const mac = (home = "/Users/ana"): LocationEnv => ({ homeDir: home, platform: "darwin", mounts: [] });
  const win = (mounts: LocationEnv["mounts"] = []): LocationEnv => ({ homeDir: "C:\\Users\\ana", platform: "win32", mounts });

  it("recognises iCloud Drive on macOS", () => {
    expect(classifyLocation("/Users/ana/Library/Mobile Documents/com~apple~CloudDocs/Research", mac())).toEqual({
      kind: "cloud_folder",
      cloudFolderId: "icloud",
      certain: true,
    });
  });
  it("recognises OneDrive, Dropbox and Google Drive under ~/Library/CloudStorage", () => {
    expect(classifyLocation("/Users/ana/Library/CloudStorage/OneDrive-Contoso/Lib", mac())).toEqual({ kind: "cloud_folder", cloudFolderId: "onedrive:Contoso", certain: true });
    expect(classifyLocation("/Users/ana/Library/CloudStorage/Dropbox-Personal/Lib", mac())).toEqual({ kind: "cloud_folder", cloudFolderId: "dropbox", certain: true });
    expect(classifyLocation("/Users/ana/Library/CloudStorage/GoogleDrive-ana@uni.edu/My Drive/Lib", mac())).toEqual({
      kind: "cloud_folder",
      cloudFolderId: "googledrive:ana@uni.edu",
      certain: true,
    });
  });
  it("recognises ~/Dropbox on any platform", () => {
    expect(classifyLocation("/Users/ana/Dropbox/Lib", mac())).toEqual({ kind: "cloud_folder", cloudFolderId: "dropbox", certain: true });
    expect(classifyLocation("/home/ana/Dropbox", { homeDir: "/home/ana", platform: "linux", mounts: [] })).toEqual({ kind: "cloud_folder", cloudFolderId: "dropbox", certain: true });
    expect(classifyLocation("C:\\Users\\ana\\Dropbox\\Lib", win())).toEqual({ kind: "cloud_folder", cloudFolderId: "dropbox", certain: true });
  });
  it("recognises Windows OneDrive folders (case-insensitively) and Google Drive's G:\\My Drive", () => {
    expect(classifyLocation("C:\\Users\\ana\\OneDrive - Contoso\\Lib", win())).toEqual({ kind: "cloud_folder", cloudFolderId: "onedrive:Contoso", certain: true });
    expect(classifyLocation("c:\\users\\ANA\\OneDrive\\Lib", win())).toEqual({ kind: "cloud_folder", cloudFolderId: "onedrive:Personal", certain: true });
    expect(classifyLocation("G:\\My Drive\\Lib", win())).toEqual({ kind: "cloud_folder", cloudFolderId: "googledrive", certain: true });
  });
  it("does not mistake a sibling folder for a cloud folder", () => {
    expect(classifyLocation("/Users/ana/DropboxOld/Lib", mac())).toMatchObject({ kind: "device" });
    expect(classifyLocation("/Users/bob/Dropbox/Lib", mac())).toMatchObject({ kind: "device" });
  });
  it("uses the longest matching mount: removable, network, else device", () => {
    const linux: LocationEnv = {
      homeDir: "/home/ana",
      platform: "linux",
      mounts: [
        { path: "/", removable: false, network: false },
        { path: "/media/ana/USB", removable: true, network: false },
        { path: "/mnt/nas", removable: false, network: true },
      ],
    };
    expect(classifyLocation("/media/ana/USB/Lib", linux)).toEqual({ kind: "removable", certain: true });
    expect(classifyLocation("/mnt/nas/share/Lib", linux)).toEqual({ kind: "network", certain: true });
    expect(classifyLocation("/home/ana/Lib", linux)).toEqual({ kind: "device", certain: true });
  });
  it("matches Windows drive letters from the mount list", () => {
    const w = win([
      { path: "E:\\", removable: true, network: false },
      { path: "Z:\\", removable: false, network: true },
    ]);
    expect(classifyLocation("e:\\Lib", w)).toEqual({ kind: "removable", certain: true });
    expect(classifyLocation("Z:\\lab\\Lib", w)).toEqual({ kind: "network", certain: true });
    // C: is not in this mount list: a guess.
    expect(classifyLocation("C:\\Research\\Lib", w)).toEqual({ kind: "device", certain: false });
  });
  it("treats any ~/Library/CloudStorage folder as a cloud folder", () => {
    expect(classifyLocation("/Users/ana/Library/CloudStorage/Box-Box/Lib", mac())).toEqual({ kind: "cloud_folder", cloudFolderId: "box-box", certain: true });
  });
  it("treats Windows UNC paths as network shares", () => {
    expect(classifyLocation("\\\\nas\\lab\\Lib", win())).toEqual({ kind: "network", certain: true });
  });
  it("recognises OneDrive folders named by environment variables", () => {
    const w: LocationEnv = { ...win(), vars: { OneDriveCommercial: "D:\\Sync\\OneDrive - Uni", OneDriveConsumer: "D:\\Home Sync" } };
    expect(classifyLocation("D:\\Sync\\OneDrive - Uni\\Lib", w)).toEqual({ kind: "cloud_folder", cloudFolderId: "onedrive:Uni", certain: true });
    expect(classifyLocation("d:\\home sync\\Lib", w)).toEqual({ kind: "cloud_folder", cloudFolderId: "onedrive:Personal", certain: true });
  });
  it("treats Linux /media, /run/media and /mnt/* as removable", () => {
    const linux: LocationEnv = { homeDir: "/home/ana", platform: "linux", mounts: [{ path: "/", removable: false, network: false }] };
    expect(classifyLocation("/media/ana/Stick/Lib", linux)).toEqual({ kind: "removable", certain: true });
    expect(classifyLocation("/run/media/ana/Stick/Lib", linux)).toEqual({ kind: "removable", certain: true });
    expect(classifyLocation("/mnt/disk/Lib", linux)).toEqual({ kind: "removable", certain: true });
  });
  it("is uncertain when the mount list is unknown or does not cover the path", () => {
    expect(classifyLocation("/home/ana/Lib", { homeDir: "/home/ana", platform: "linux", mounts: [] })).toEqual({ kind: "device", certain: false });
    expect(
      classifyLocation("/home/ana/Lib", { homeDir: "/home/ana", platform: "linux", mounts: [{ path: "/", removable: false, network: false }], mountsKnown: false }),
    ).toEqual({ kind: "device", certain: false });
  });
});

describe("mount list parsing (defaultLocationEnv)", () => {
  it("parses /proc/mounts", () => {
    const text = [
      "/dev/nvme0n1p2 / ext4 rw 0 0",
      "//nas/share /mnt/nas cifs rw 0 0",
      "server:/export /mnt/nfs nfs4 rw 0 0",
      "/dev/sdb1 /media/ana/My\\040USB vfat rw 0 0",
      "proc /proc proc rw 0 0",
    ].join("\n");
    expect(parseProcMounts(text, (dev) => dev === "/dev/sdb1")).toEqual([
      { path: "/", removable: false, network: false },
      { path: "/mnt/nas", removable: false, network: true },
      { path: "/mnt/nfs", removable: false, network: true },
      { path: "/media/ana/My USB", removable: true, network: false },
    ]);
  });
  it("parses macOS mount output", () => {
    const text = [
      "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
      "/dev/disk4s1 on /Volumes/USB STICK (msdos, local, nodev, nosuid, noowners)",
      "//ana@nas/share on /Volumes/share (smbfs, nodev, nosuid, mounted by ana)",
      "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)",
    ].join("\n");
    expect(parseMacMount(text)).toEqual([
      { path: "/", removable: false, network: false },
      { path: "/Volumes/USB STICK", removable: true, network: false },
      { path: "/Volumes/share", removable: false, network: true },
      { path: "/System/Volumes/Data", removable: false, network: false },
    ]);
  });
  it("parses Windows drive types (2 removable, 4 network)", () => {
    expect(parseWindowsDrives("DeviceID  DriveType\r\nC:        3\r\nE:        2\r\nZ:        4\r\n")).toEqual([
      { path: "C:\\", removable: false, network: false },
      { path: "E:\\", removable: true, network: false },
      { path: "Z:\\", removable: false, network: true },
    ]);
  });
  it("defaultLocationEnv never throws and reports this machine", async () => {
    const e = await defaultLocationEnv();
    expect(e.platform).toBe(process.platform);
    expect(typeof e.homeDir).toBe("string");
    expect(Array.isArray(e.mounts)).toBe(true);
  });
});

describe("planMove", () => {
  it("reports each project's decision and the size of the move", async () => {
    const { lib, a, b } = await fixture(HIPAA_GOV, true);
    const dest = join(env.homeDir, "Library/CloudStorage/OneDrive-Contoso/Lib");
    const plan = await planMove(lib, dest, { ...env, platform: "darwin" });
    expect(plan.destination).toEqual({ kind: "cloud_folder", cloudFolderId: "onedrive:Contoso", certain: true });
    const byId = Object.fromEntries(plan.perProject.map((p) => [p.projectId, p]));
    expect(byId[a.id]!.decision.result).toBe("allow");
    expect(byId[b.id]!.decision.result).toBe("deny");
    expect(byId[b.id]!.name).toBe("B");
    const files = (await walkFiles(lib.root)).filter((r) => r !== ".lock" && !r.startsWith(".tmp/"));
    expect(plan.fileCount).toBe(files.length);
    let bytes = 0;
    for (const r of files) bytes += (await stat(join(lib.root, r))).size;
    expect(plan.totalBytes).toBe(bytes);
  });

  it("refuses a read-only library", async () => {
    const { lib } = await fixture();
    const ro = await openLibrary(lib.root, mkDeps());
    expect(ro.mode).toBe("read-only");
    await expect(planMove(ro, join(tmp, "Dest"), env)).rejects.toMatchObject({ name: "MoveNotAllowedError", code: "read-only" });
  });

  it("refuses while a write-ahead marker is pending", async () => {
    const { lib } = await fixture();
    await writeFile(join(lib.root, ".tmp", "txn-01JX0000000000000000000000.json"), "{}");
    const err = await planMove(lib, join(tmp, "Dest"), env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MoveNotAllowedError);
    expect((err as MoveNotAllowedError).code).toBe("pending-writes");
    expect((err as Error).message).toMatch(/finish or resolve pending writes first/);
  });

  it("refuses while a project is recoveryPending in the open repo", async () => {
    const { lib, repo, a } = await fixture();
    const dir = join(lib.root, a.folder);
    const month = (await readdir(join(dir, "changes")))[0]!;
    await rm(join(dir, "changes", month));
    await mkdir(join(dir, "changes", month));
    seams.failUndo = "dir"; // the new source folder's undo step (its files have none of their own)
    await expect(repo.createSource(a.id, draft("X"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() })).rejects.toThrow();
    seams.failUndo = undefined;
    // Remove the marker so only the in-memory recoveryPending flag remains.
    for (const n of await readdir(join(lib.root, ".tmp"))) await rm(join(lib.root, ".tmp", n), { recursive: true });
    await expect(planMove(lib, join(tmp, "Dest"), env)).resolves.toBeDefined();
    await expect(planMove(lib, join(tmp, "Dest"), env, { sourceRepo: repo })).rejects.toMatchObject({ code: "pending-writes" });
  });

  // FR-947: the dialog's plan is taken while the library is in use, so the marker it meets is often that of a change being
  // written at that instant. The plan then looks again in a turn of the library's write queue, where none is being written.
  describe("FR-947: a change is being written as the dialog's plan is taken", () => {
    /** A change held once its write-ahead marker is written (its file is made), until `end`. */
    function heldChange(repo: Repo, p: { id: string; folder: string }, name: string): { written: Promise<void>; end: () => void; done: Promise<unknown> } {
      let wrote!: () => void;
      const written = new Promise<void>((r) => (wrote = r));
      let end!: () => void;
      const gate = new Promise<void>((r) => (end = r));
      const done = repo.mutate(p.id, { action: "store", store: { identifiable: false, hasLocation: false } }, async (tx) => {
        await tx.writeFile(`${p.folder}/${name}`, "synthetic");
        wrote();
        await gate;
      });
      return { written, end, done };
    }
    const markers = async (lib: Library) => (await readdir(join(lib.root, ".tmp"))).filter((n) => /^txn-.*\.json$/u.test(n));

    it("it waits for that change and looks again in its own turn of the write queue: the plan is given, also while the next change is being written by then", async () => {
      const { lib, repo, a } = await fixture();
      const one = heldChange(repo, a, "one.txt");
      await one.written;
      expect(await markers(lib)).toHaveLength(1);
      let two: ReturnType<typeof heldChange> | undefined;
      let turns = 0;
      const plan = planMove(lib, join(tmp, "Dest"), env, {
        sourceRepo: repo,
        inWriteTurn: async (look) => {
          turns++;
          const turn = writeQueueTurn(repo)(look);
          // An import's next change is queued behind it; the one being written ends.
          two = heldChange(repo, a, "two.txt");
          one.end();
          const found = await turn;
          await two.written;
          return found;
        },
      }).finally(() => {
        one.end();
        two?.end();
      });
      await expect(plan).resolves.toMatchObject({ destination: { kind: "device" }, fileCount: expect.any(Number) });
      expect(turns).toBe(1);
      await Promise.all([one.done, two!.done]);
    });

    it("no turn comes in time: refused as before when the change is still being written, given when it has ended by then", async () => {
      const { lib, repo, a } = await fixture();
      const one = heldChange(repo, a, "one.txt");
      await one.written;
      await expect(planMove(lib, join(tmp, "Dest"), env, { sourceRepo: repo, inWriteTurn: async () => undefined })).rejects.toMatchObject({ name: "MoveNotAllowedError", code: "pending-writes" });
      await expect(
        planMove(lib, join(tmp, "Dest"), env, {
          sourceRepo: repo,
          inWriteTurn: async () => {
            one.end();
            await one.done;
            return undefined;
          },
        }),
      ).resolves.toMatchObject({ fileCount: expect.any(Number) });
    });

    it("the marker of an interrupted change that the open repo knows refuses at once, without the wait", async () => {
      const { lib, repo, a } = await fixture();
      const dir = join(lib.root, a.folder);
      const month = (await readdir(join(dir, "changes")))[0]!;
      await rm(join(dir, "changes", month));
      await mkdir(join(dir, "changes", month));
      seams.failUndo = "dir";
      await expect(repo.createSource(a.id, draft("X"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() })).rejects.toThrow();
      seams.failUndo = undefined;
      expect(await markers(lib)).toHaveLength(1);
      let asked = 0;
      await expect(planMove(lib, join(tmp, "Dest"), env, { sourceRepo: repo, inWriteTurn: async (look) => (asked++, look()) })).rejects.toMatchObject({ code: "pending-writes" });
      expect(asked).toBe(0);
    });

    it("the change waited for fails and is not undone, and its marker is gone: refused, for the open repo knows it as interrupted", async () => {
      const { lib, repo, a } = await fixture();
      const dir = join(lib.root, a.folder);
      const month = (await readdir(join(dir, "changes")))[0]!;
      await rm(join(dir, "changes", month));
      await mkdir(join(dir, "changes", month));
      await writeFile(join(lib.root, ".tmp", "txn-01JX0000000000000000000000.json"), "{}");
      let asked = 0;
      const inWriteTurn = async (look: () => Promise<number>) => {
        asked++;
        seams.failUndo = "dir";
        await expect(repo.createSource(a.id, draft("X"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() })).rejects.toThrow();
        seams.failUndo = undefined;
        for (const n of await readdir(join(lib.root, ".tmp"))) await rm(join(lib.root, ".tmp", n), { recursive: true });
        const found = await look();
        expect(found).toBe(0);
        return found;
      };
      await expect(planMove(lib, join(tmp, "Dest"), env, { sourceRepo: repo, inWriteTurn })).rejects.toMatchObject({ code: "pending-writes" });
      expect(asked).toBe(1);
    });

    it("a marker that no change is writing is still refused, in the order of R513 M2: before the destination is looked at", async () => {
      const { lib, repo } = await fixture();
      await writeFile(join(lib.root, ".tmp", "txn-01JX0000000000000000000000.json"), "{}");
      const full = join(tmp, "Full");
      await mkdir(full);
      await writeFile(join(full, "notes.txt"), "someone else's file");
      let asked = 0;
      const inWriteTurn = async (look: () => Promise<number>) => (asked++, writeQueueTurn(repo)(look));
      for (const dest of [full, lib.root, join(tmp, "Dest")]) {
        await expect(planMove(lib, dest, env, { sourceRepo: repo, inWriteTurn })).rejects.toMatchObject({ code: "pending-writes" });
      }
      expect(asked).toBe(3);
    });
  });

  it("refuses a destination inside the source, or a source inside the destination", async () => {
    const { lib } = await fixture();
    await expect(planMove(lib, join(lib.root, "Exports", "Moved"), env)).rejects.toMatchObject({ code: "overlap" });
    await expect(planMove(lib, lib.root, env)).rejects.toMatchObject({ code: "overlap" });
    await expect(planMove(lib, tmp, env)).rejects.toMatchObject({ code: "overlap" });
  });

  it("refuses a non-empty destination unless it holds this library's move journal", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    await mkdir(dest);
    await writeFile(join(dest, "notes.txt"), "mine");
    await expect(planMove(lib, dest, env)).rejects.toMatchObject({ code: "destination-not-empty" });
    await rm(join(dest, "notes.txt"));
    await writeFile(join(dest, ".move-journal.json"), JSON.stringify({ libraryId: "someone-else", fromHint: "x", startedAt: NOW, filesDone: [] }));
    await expect(planMove(lib, dest, env)).rejects.toMatchObject({ code: "destination-not-empty" });
    await writeFile(join(dest, ".move-journal.json"), JSON.stringify({ libraryId: lib.id, fromHint: "x", startedAt: NOW, filesDone: [] }));
    await expect(planMove(lib, dest, env)).resolves.toBeDefined();
  });

  it("FR-047: a destination holding only the Finder's .DS_Store / .localized counts as empty; a link of that name does not", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    await mkdir(dest);
    await writeFile(join(dest, ".DS_Store"), "finder");
    await writeFile(join(dest, ".localized"), "");
    await expect(planMove(lib, dest, env)).resolves.toBeDefined();
    await rm(join(dest, ".DS_Store"));
    await symlink(join(dest, ".localized"), join(dest, ".DS_Store"));
    await expect(planMove(lib, dest, env)).rejects.toMatchObject({ code: "destination-not-empty" });
    await rm(join(dest, ".DS_Store"));
    await writeFile(join(dest, ".DS_Store"), "finder");
    await writeFile(join(dest, ".hidden"), "mine");
    await expect(planMove(lib, dest, env)).rejects.toMatchObject({ code: "destination-not-empty" });
  });

  it("aborts on a symbolic link inside the library, naming it", async () => {
    const { lib, a } = await fixture();
    await symlink(pdf, join(lib.root, a.folder, "link.pdf"));
    const err = await planMove(lib, join(tmp, "Dest"), env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MoveVerificationError);
    expect((err as MoveVerificationError).paths).toEqual([`${a.folder}/link.pdf`]);
    const err2 = await executeMove(lib, join(tmp, "Dest"), { deps: mkDeps(), env }).catch((e: unknown) => e);
    expect(err2).toBeInstanceOf(MoveVerificationError);
  });
});

describe("executeMove", () => {
  it("FR-047: moves into a folder that holds only the Finder's .DS_Store, and leaves that file", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Finder", "Lib");
    await mkdir(dest, { recursive: true });
    await writeFile(join(dest, ".DS_Store"), "finder");
    const res = await executeMove(lib, dest, { deps: mkDeps(), env });
    expect(res.verified).toBe(true);
    expect(await readFile(join(dest, ".DS_Store"), "utf8")).toBe("finder");
    const moved = await openLibrary(dest, mkDeps());
    expect(moved.mode).toBe("read-write");
    await moved.close();
  });

  it("copies, verifies and switches a library with two projects", async () => {
    const { lib, a, b } = await fixture();
    const before = await hashes(lib.root, notLock);
    const dest = join(tmp, "Moved", "Lib");
    const phases: string[] = [];
    const res = await executeMove(lib, dest, {
      deps: mkDeps(),
      env,
      onProgress: (p) => {
        if (phases.at(-1) !== p.phase) phases.push(p.phase);
      },
    });
    expect(res.verified).toBe(true);
    expect(res.newRoot).toBe(dest);
    expect(typeof res.confirmToken).toBe("string");
    expect(phases).toEqual(["plan", "copy", "verify", "switch"]);

    // Every copied file matches the source (library.json and the audit logs changed only by the switch).
    const after = await hashes(dest);
    for (const [rel, h] of Object.entries(before)) {
      if (rel === "library.json" || rel.includes("/audit/") || rel.startsWith(".tmp/")) continue;
      expect(after[rel], rel).toBe(h);
    }
    expect(Object.keys(after).filter((r) => !(r in before))).toEqual([]);
    expect(after[".move-journal.json"]).toBeUndefined();
    // Old copy untouched except for its MOVED.json marker; lock released; it now opens read-only.
    expect(await hashes(lib.root, (r) => r === "MOVED.json")).toEqual(before);
    const marker = JSON.parse(await readFile(join(lib.root, "MOVED.json"), "utf8"));
    // FR-068 (R607 a): the mark carries the move's id (the one the move's audit event records).
    expect(marker).toEqual({ libraryId: lib.id, movedAt: NOW, toHint: "host-A:Lib", moveId: (await auditOf(dest, a.folder)).at(-1)!.details!.moveId });
    expect(marker.moveId).toEqual(expect.any(String));
    await expect(stat(join(lib.root, ".lock"))).rejects.toThrow();
    const old = await openLibrary(lib.root, mkDeps());
    expect([old.mode, old.readOnlyReason]).toEqual(["read-only", "moved"]);
    // Modes preserved.
    expect((await stat(join(dest, "Exports", "private.txt"))).mode & 0o777).toBe(0o600);
    // Same library id, new location hint, registry points at the new root.
    const meta = JSON.parse(await readFile(join(dest, "library.json"), "utf8"));
    expect(meta.libraryId).toBe(lib.id);
    expect(meta.locationHistory.at(-1).hint).toBe("host-A:Lib");
    const reg = await listLibraries(mkDeps());
    expect(reg.find((e) => e.libraryId === lib.id)!.lastKnownPaths[0]).toBe(dest);
    // Audit: library.move in every moved project, through the destination, no absolute paths.
    for (const p of [a, b]) {
      const ev = (await auditOf(dest, p.folder)).at(-1)!;
      expect(ev.action).toBe("library.move");
      expect(ev.details).toMatchObject({
        fromHint: "host-A:Src",
        toHint: "host-A:Lib",
        destinationKind: "device",
        projectsMoved: [a.id, b.id].sort(),
        projectsExcluded: [],
        verified: true,
      });
      expect(JSON.stringify(ev)).not.toContain(tmp);
    }
    // The moved library opens read-write with a verified audit chain.
    const moved = await openLibrary(dest, mkDeps());
    open.push(moved);
    const r = await openTestRepo(moved, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    expect(r.integrityWarnings).toEqual([]);
  });

  it("checkpoints the index when its handle is passed and never copies -wal/-shm", async () => {
    const { lib } = await fixture();
    const index = new IndexHandle(lib.root);
    index.db.exec("CREATE TABLE IF NOT EXISTS t(x); INSERT INTO t VALUES (1)");
    expect((await readdir(lib.root)).some((n) => n.endsWith("-wal"))).toBe(true);
    const dest = join(tmp, "Dest");
    await executeMove(lib, dest, { deps: mkDeps(), env, index });
    index.close();
    const names = await readdir(dest);
    expect(names).toContain("library.sqlite");
    expect(names.filter((n) => n.endsWith("-wal") || n.endsWith("-shm"))).toEqual([]);
  });

  it("throws MoveVerificationError on a corrupted destination file and changes nothing", async () => {
    const { lib, a } = await fixture();
    const regBefore = await listLibraries(mkDeps());
    const before = await hashes(lib.root, notLock);
    const dest = join(tmp, "Dest");
    const victim = `${a.folder}/project.json`;
    let corrupted = false;
    const err = await executeMove(lib, dest, {
      deps: mkDeps(),
      env,
      onProgress: async (p) => {
        if (p.phase === "verify" && !corrupted) {
          corrupted = true;
          await writeFile(join(dest, victim), "tampered");
        }
      },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MoveVerificationError);
    expect((err as MoveVerificationError).paths).toEqual([victim]);
    expect(await listLibraries(mkDeps())).toEqual(regBefore);
    expect(await hashes(lib.root, notLock)).toEqual(before);
    expect(lib.mode).toBe("read-write");
    // Destination kept for inspection, with its journal.
    expect(await readdir(dest)).toContain(".move-journal.json");
  });

  it("resumes an interrupted move and copies only the remaining files", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    let doneAtStop = 0;
    const err = await executeMove(lib, dest, {
      deps: mkDeps(),
      env,
      onProgress: (p) => {
        if (p.phase === "copy" && p.filesDone >= p.fileCount / 2) {
          doneAtStop = p.filesDone;
          throw new Error("interrupted");
        }
      },
    }).catch((e: unknown) => e);
    expect((err as Error).message).toBe("interrupted");
    const journal = JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8"));
    expect(journal.libraryId).toBe(lib.id);
    expect(journal.filesDone).toHaveLength(doneAtStop);
    expect(JSON.stringify(journal)).not.toContain(tmp);

    let fileCount = 0;
    const res = await executeMove(lib, dest, { deps: mkDeps(), env, onProgress: (p) => void (fileCount = p.fileCount) });
    expect(res.verified).toBe(true);
    expect(res.filesCopied).toBe(fileCount - doneAtStop);
    expect(doneAtStop).toBeGreaterThan(0);
  });

  it("fails verification when a file appears in the source during the copy", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    let added = false;
    const err = await executeMove(lib, dest, {
      deps: mkDeps(),
      env,
      onProgress: async (p) => {
        if (p.phase === "copy" && !added) {
          added = true;
          await writeFile(join(lib.root, "Exports", "late.txt"), "written during the copy");
        }
      },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MoveVerificationError);
    expect((err as MoveVerificationError).paths).toEqual(["Exports/late.txt"]);
    expect(JSON.parse(await readFile(join(lib.root, "library.json"), "utf8")).libraryId).toBe(lib.id);
  });

  it("recopies a journaled file whose destination copy is corrupt", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    await executeMove(lib, dest, {
      deps: mkDeps(),
      env,
      onProgress: (p) => {
        if (p.phase === "copy" && p.filesDone === 3) throw new Error("stop");
      },
    }).catch(() => {});
    const journal = JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8")) as { filesDone: string[] };
    const victim = journal.filesDone[1]!;
    const full = await readFile(join(dest, victim));
    await writeFile(join(dest, victim), full.subarray(0, Math.floor(full.length / 2)));
    await writeFile(join(dest, `${victim}.tmp-0123abcd`), "stray temp from a crash");
    let fileCount = 0;
    const res = await executeMove(lib, dest, { deps: mkDeps(), env, onProgress: (p) => void (fileCount = p.fileCount) });
    expect(res.filesCopied).toBe(fileCount - 2);
    expect(await sha(join(dest, victim))).toBe(await sha(join(lib.root, victim)));
    expect(await walkFiles(dest)).not.toContain(`${victim}.tmp-0123abcd`);
  });

  it("denies a HIPAA project into OneDrive; excluding it splits the library", async () => {
    const { lib, a, b } = await fixture(HIPAA_GOV, true);
    const macEnv: LocationEnv = { ...env, platform: "darwin" };
    const dest = join(env.homeDir, "Library/CloudStorage/OneDrive-Contoso/Lib");
    await expect(executeMove(lib, dest, { deps: mkDeps(), env: macEnv })).rejects.toMatchObject({ code: "policy-denied" });
    await expect(stat(dest)).rejects.toThrow();

    const res = await executeMove(lib, dest, { deps: mkDeps(), env: macEnv, excludeProjectIds: [b.id] });
    expect(res.verified).toBe(true);
    const destFiles = await walkFiles(dest);
    expect(destFiles.some((r) => r.startsWith(`${b.folder}/`))).toBe(false);
    expect(destFiles.some((r) => r.startsWith(`${a.folder}/`))).toBe(true);
    // Library-level derived data may hold the excluded project's data: not copied.
    expect(destFiles).not.toContain("library.sqlite");
    expect(destFiles.some((r) => r.startsWith("Exports/"))).toBe(false);
    // The destination is the original library; the old folder is a new one.
    const destMeta = JSON.parse(await readFile(join(dest, "library.json"), "utf8"));
    expect(destMeta.libraryId).toBe(lib.id);
    const oldMeta = JSON.parse(await readFile(join(lib.root, "library.json"), "utf8"));
    expect(oldMeta.libraryId).not.toBe(lib.id);
    expect(oldMeta.name).toBe("Lib (remaining projects)");
    expect(await walkFiles(join(lib.root, b.folder))).not.toEqual([]);
    const reg = await listLibraries(mkDeps());
    expect(reg.find((e) => e.libraryId === lib.id)!.lastKnownPaths[0]).toBe(dest);
    expect(reg.find((e) => e.libraryId === oldMeta.libraryId)).toMatchObject({ name: "Lib (remaining projects)", lastKnownPaths: [lib.root] });
    const ev = (await auditOf(dest, a.folder)).at(-1)!;
    expect(ev.details).toMatchObject({ destinationKind: "cloud_folder", projectsMoved: [a.id], projectsExcluded: [b.id] });
  });
});

/**
 * R503 l (FR-733): the move's own plan, accepted (or refused) by its caller BEFORE the caller stops work that still
 * writes in the library (a running transcription): the same code as executeMove's first steps, writing nothing at the
 * destination; executeMove then takes its plan again.
 */
describe("acceptMovePlan (R503 l, FR-733)", () => {
  it("refuses as executeMove refuses at its plan, and writes nothing at the destination", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    await mkdir(dest);
    await writeFile(join(dest, "notes.txt"), "mine");
    await expect(acceptMovePlan(lib, dest, { deps: mkDeps(), env })).rejects.toMatchObject({ name: "MoveNotAllowedError", code: "destination-not-empty" });
    await expect(acceptMovePlan(lib, lib.root, { deps: mkDeps(), env })).rejects.toMatchObject({ code: "overlap" });
    await expect(acceptMovePlan(lib, join(tmp, "Fresh"), { deps: mkDeps(), env, excludeProjectIds: ["01ZZZZZZZZZZZZZZZZZZZZZZZZ"] })).rejects.toMatchObject({ code: "unknown-project" });
    expect(await walkFiles(dest)).toEqual(["notes.txt"]);
    await expect(stat(join(tmp, "Fresh"))).rejects.toThrow();
  });

  it("a project whose rules deny the destination: refused and audited in that project once, exactly as executeMove refuses it", async () => {
    const { lib, repo, b } = await fixture(HIPAA_GOV, true);
    const macEnv: LocationEnv = { ...env, platform: "darwin" };
    const dest = join(env.homeDir, "Library/CloudStorage/OneDrive-Contoso/Lib");
    const before = (await auditOf(lib.root, b.folder)).length;
    const err = await acceptMovePlan(lib, dest, { deps: mkDeps(), env: macEnv, sourceRepo: repo }).catch((e: unknown) => e);
    expect(err).toMatchObject({ name: "MoveNotAllowedError", code: "policy-denied" });
    const added = (await auditOf(lib.root, b.folder)).slice(before);
    expect(added.map((e) => e.action)).toEqual(["move"]);
    expect(added[0]!.decision?.result).toBe("deny");
    // executeMove's own refusal of the same move: the same error, audited the same way.
    const err2 = await executeMove(lib, dest, { deps: mkDeps(), env: macEnv, sourceRepo: repo }).catch((e: unknown) => e);
    expect((err2 as Error).message).toBe((err as Error).message);
    const added2 = (await auditOf(lib.root, b.folder)).slice(before + 1);
    expect(added2.map((e) => [e.action, e.decision?.result])).toEqual([["move", "deny"]]);
    await expect(stat(dest)).rejects.toThrow();
  });

  it("accepts a plan executeMove goes on with, and writes nothing: no destination folder, no journal, no audit entry", async () => {
    const { lib, a, b } = await fixture();
    const dest = join(tmp, "Dest");
    const auditA = (await auditOf(lib.root, a.folder)).length;
    const auditB = (await auditOf(lib.root, b.folder)).length;
    const src = await hashes(lib.root, notLock);
    await expect(acceptMovePlan(lib, dest, { deps: mkDeps(), env })).resolves.toBeUndefined();
    await expect(stat(dest)).rejects.toThrow();
    expect(await hashes(lib.root, notLock)).toEqual(src);
    expect((await auditOf(lib.root, a.folder)).length).toBe(auditA);
    expect((await auditOf(lib.root, b.folder)).length).toBe(auditB);
  });

  it("does not refuse what it cannot judge while work still writes: an in-progress change's marker is left to executeMove (taken after the stop)", async () => {
    const { lib } = await fixture();
    await writeFile(join(lib.root, ".tmp", "txn-01JX0000000000000000000000.json"), "{}");
    await expect(acceptMovePlan(lib, join(tmp, "Dest"), { deps: mkDeps(), env })).resolves.toBeUndefined();
    // executeMove still refuses it, as before.
    await expect(executeMove(lib, join(tmp, "Dest"), { deps: mkDeps(), env })).rejects.toMatchObject({ code: "pending-writes" });
  });

  // R513 M2: the old order of refusals — interrupted changes ("pending writes", nothing audited) before any project's rules.
  it("R513 M2 (the reviewer's probe): an interrupted change's marker AND a project whose rules forbid the place: nothing judged and nothing audited here; executeMove answers 'pending writes', unaudited, as before", async () => {
    const { lib, repo, a, b } = await fixture(HIPAA_GOV, true);
    const macEnv: LocationEnv = { ...env, platform: "darwin" };
    const dest = join(env.homeDir, "Library/CloudStorage/OneDrive-Contoso/Lib");
    await writeFile(join(lib.root, ".tmp", "txn-01JX0000000000000000000000.json"), "{}");
    const before = [(await auditOf(lib.root, a.folder)).length, (await auditOf(lib.root, b.folder)).length];
    await expect(acceptMovePlan(lib, dest, { deps: mkDeps(), env: macEnv, sourceRepo: repo })).resolves.toBeUndefined();
    expect([(await auditOf(lib.root, a.folder)).length, (await auditOf(lib.root, b.folder)).length]).toEqual(before);
    await expect(executeMove(lib, dest, { deps: mkDeps(), env: macEnv, sourceRepo: repo })).rejects.toMatchObject({ code: "pending-writes" });
    expect([(await auditOf(lib.root, a.folder)).length, (await auditOf(lib.root, b.folder)).length]).toEqual(before);
  });

  it("R513 M2: a project left refusing changes by an interrupted change (in the open repo) AND a project whose rules forbid the place: 'pending writes' at once, nothing audited", async () => {
    const { lib, repo, a, b } = await fixture(HIPAA_GOV, true);
    const dir = join(lib.root, a.folder);
    const month = (await readdir(join(dir, "changes")))[0]!;
    await rm(join(dir, "changes", month));
    await mkdir(join(dir, "changes", month));
    seams.failUndo = "dir";
    await expect(repo.createSource(a.id, draft("X"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() })).rejects.toThrow();
    seams.failUndo = undefined;
    for (const n of await readdir(join(lib.root, ".tmp"))) await rm(join(lib.root, ".tmp", n), { recursive: true });
    const macEnv: LocationEnv = { ...env, platform: "darwin" };
    const dest = join(env.homeDir, "Library/CloudStorage/OneDrive-Contoso/Lib");
    const before = (await auditOf(lib.root, b.folder)).length;
    await expect(acceptMovePlan(lib, dest, { deps: mkDeps(), env: macEnv, sourceRepo: repo })).rejects.toMatchObject({ name: "MoveNotAllowedError", code: "pending-writes" });
    expect((await auditOf(lib.root, b.folder)).length).toBe(before);
  });

  it("a switch already decided (a crash during it) is accepted without a plan, as executeMove finishes it", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "register";
    await expect(executeMove(lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    moveSeams.crashAfter = undefined;
    // planMove would call the destination not empty; the move itself finishes the switch.
    await expect(planMove(lib, dest, env)).rejects.toMatchObject({ code: "destination-not-empty" });
    await expect(acceptMovePlan(lib, dest, { deps: mkDeps(), env })).resolves.toBeUndefined();
  });
});

// FR-823 (1): the dialog's plan is taken while the library is in use, and the library's work removes and renames its own
// temporary files (a backup's, an atomic write's). An entry gone by the time the plan's walk looks at it is left out of
// the plan's counts. The move's own walks, after its stop, stay strict: nothing may change then.
describe("FR-823: an entry that goes while the library is walked", () => {
  afterEach(() => {
    moveSeams.beforeReaddir = undefined;
    moveSeams.afterReaddir = undefined;
  });

  const passing = (lib: Library) => join(lib.root, "Exports", "passing.txt");
  const batch = (lib: Library) => join(lib.root, "Exports", "batch");
  /** Beside the fixture's files: a file and a folder of two files that work in the library may remove meanwhile. */
  async function withPassing(lib: Library): Promise<void> {
    await writeFile(passing(lib), "a temporary file");
    await mkdir(batch(lib));
    for (const n of ["one.txt", "two.txt"]) await writeFile(join(batch(lib), n), `part ${n}`);
  }
  /** What planMove counts of the library as it is now (as the plan's own test counts it). */
  async function counted(root: string): Promise<{ fileCount: number; totalBytes: number }> {
    const files = (await walkFiles(root)).filter((r) => r !== ".lock" && !r.startsWith(".tmp/"));
    let totalBytes = 0;
    for (const r of files) totalBytes += (await stat(join(root, r))).size;
    return { fileCount: files.length, totalBytes };
  }
  /**
   * In the `walkNo`-th walk of the library's top (1: the first): the file goes after Exports/ is listed and before it is
   * looked at; or the folder goes after it is looked at and before it is listed itself.
   */
  function goes(lib: Library, what: "file" | "folder", walkNo = 1): void {
    let walks = 0;
    moveSeams.beforeReaddir = async (dir) => {
      if (dir === lib.root) walks++;
      if (what === "folder" && walks === walkNo && dir === batch(lib)) await rm(dir, { recursive: true });
    };
    moveSeams.afterReaddir = async (dir, names) => {
      if (what === "file" && walks === walkNo && dir === join(lib.root, "Exports") && names.includes("passing.txt")) await rm(passing(lib));
    };
  }

  it("the plan: a file gone between its folder's listing and its look is left out; the plan answers with the counts of what is there", async () => {
    const { lib } = await fixture();
    await withPassing(lib);
    goes(lib, "file");
    const plan = await planMove(lib, join(tmp, "Dest"), env);
    await expect(stat(passing(lib))).rejects.toMatchObject({ code: "ENOENT" });
    expect({ fileCount: plan.fileCount, totalBytes: plan.totalBytes }).toEqual(await counted(lib.root));
  });

  it("the plan: a folder below the top gone before its own listing is left out with its files; the plan answers with the counts of what is there", async () => {
    const { lib } = await fixture();
    await withPassing(lib);
    goes(lib, "folder");
    const plan = await planMove(lib, join(tmp, "Dest"), env);
    await expect(stat(batch(lib))).rejects.toMatchObject({ code: "ENOENT" });
    expect({ fileCount: plan.fileCount, totalBytes: plan.totalBytes }).toEqual(await counted(lib.root));
  });

  it("the plan: the library's own folder gone when the walk lists it still fails (ENOENT)", async () => {
    const { lib } = await fixture();
    const away = `${lib.root}-away`;
    moveSeams.beforeReaddir = async (dir) => {
      if (dir === lib.root) await rename(lib.root, away);
    };
    try {
      await expect(planMove(lib, join(tmp, "Dest"), env)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      moveSeams.beforeReaddir = undefined;
      await rename(away, lib.root);
    }
  });

  describe.each([1, 2, 3])("the move (strict): in its walk %i of the library (1 its plan, 2 its copy list, 3 its verification)", (walkNo) => {
    it.each(["file", "folder"] as const)("a %s that goes fails it (ENOENT) before the switch; the old library carries on", async (what) => {
      const { lib, repo, a } = await fixture();
      await withPassing(lib);
      const dest = join(tmp, "Moved", "Lib");
      goes(lib, what, walkNo);
      await expect(executeMove(lib, dest, { deps: mkDeps(), env, sourceRepo: repo })).rejects.toMatchObject({ code: "ENOENT" });
      moveSeams.beforeReaddir = undefined;
      moveSeams.afterReaddir = undefined;
      // Nothing switched: no mark, no record of an old copy, the registry still at the old place, the library open there.
      await expect(stat(join(lib.root, "MOVED.json"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await listPendingOldCopies(mkDeps())).toEqual([]);
      expect((await listLibraries(mkDeps())).find((e) => e.libraryId === lib.id)!.lastKnownPaths[0]).toBe(lib.root);
      expect([isClosed(lib), lib.mode]).toEqual([false, "read-write"]);
      // At the destination, what a failed move writes today: nothing before the copy; after it, the copy and its journal (copying).
      if (walkNo < 3) await expect(stat(dest)).rejects.toMatchObject({ code: "ENOENT" });
      else expect(JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8")).phase).toBe("copying");
      await repo.createSource(a.id, draft("After"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    });
  });

  /** In walk 1: the folder Exports/batch becomes a file of that name, before its own listing or under the look at its entries. */
  function turnsIntoFile(lib: Library, at: "listing" | "look"): void {
    const swap = async () => {
      await rm(batch(lib), { recursive: true });
      await writeFile(batch(lib), "now a file");
    };
    let walks = 0;
    moveSeams.beforeReaddir = async (dir) => {
      if (dir === lib.root) walks++;
      if (at === "listing" && walks === 1 && dir === batch(lib)) await swap();
    };
    moveSeams.afterReaddir = async (dir) => {
      if (at === "look" && walks === 1 && dir === batch(lib)) await swap();
    };
  }

  it.each(["listing", "look"] as const)("any other failure stays: a folder turned into a file at its %s (ENOTDIR) fails the plan, and the move before the switch", async (at) => {
    const { lib } = await fixture();
    await withPassing(lib);
    turnsIntoFile(lib, at);
    await expect(planMove(lib, join(tmp, "Dest"), env)).rejects.toMatchObject({ code: "ENOTDIR" });
    await rm(batch(lib));
    await withPassing(lib);
    turnsIntoFile(lib, at);
    const dest = join(tmp, "Moved", "Lib");
    await expect(executeMove(lib, dest, { deps: mkDeps(), env })).rejects.toMatchObject({ code: "ENOTDIR" });
    await expect(stat(join(lib.root, "MOVED.json"))).rejects.toMatchObject({ code: "ENOENT" });
    expect([isClosed(lib), lib.mode]).toEqual([false, "read-write"]);
  });

  it("acceptMovePlan as before: a file gone under its walk ends it with nothing judged (a failure that is not a refusal), so a project whose rules forbid the place is neither refused nor audited there; executeMove judges it", async () => {
    const { lib, repo, b } = await fixture(HIPAA_GOV, true);
    await withPassing(lib);
    const macEnv: LocationEnv = { ...env, platform: "darwin" };
    const dest = join(env.homeDir, "Library/CloudStorage/OneDrive-Contoso/Lib");
    const before = (await auditOf(lib.root, b.folder)).length;
    goes(lib, "file");
    await expect(acceptMovePlan(lib, dest, { deps: mkDeps(), env: macEnv, sourceRepo: repo })).resolves.toBeUndefined();
    expect((await auditOf(lib.root, b.folder)).length).toBe(before);
    await expect(executeMove(lib, dest, { deps: mkDeps(), env: macEnv, sourceRepo: repo })).rejects.toMatchObject({ code: "policy-denied" });
    await expect(stat(dest)).rejects.toThrow();
  });

  // After the review of the repair: "skip" leaves out only what is really gone (its folder, read again, lists it no more);
  // the library's own folder gone fails the plan whenever it goes; the walks of the new place stay strict.

  it.runIf(process.platform === "linux")(
    "the plan: a file whose name can never be looked at (on Linux, a name that is not valid UTF-8: listed, never found) still refuses the plan (ENOENT) as before FR-823: its folder, read again, still lists it",
    async () => {
      const { lib } = await fixture();
      const exportsDir = join(lib.root, "Exports");
      const named = Buffer.concat([Buffer.from(`${exportsDir}/`), Buffer.from([0x66, 0xff, 0x2e, 0x74, 0x78, 0x74])]);
      await writeFile(named, "bytes");
      try {
        // As the walk reads it: listed, under a name that finds nothing.
        expect(await readdir(exportsDir)).toContain("f\uFFFD.txt");
        await expect(stat(join(exportsDir, "f\uFFFD.txt"))).rejects.toMatchObject({ code: "ENOENT" });
        await expect(planMove(lib, join(tmp, "Dest"), env)).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        await rm(named);
      }
    },
  );

  it("the plan: a folder below the top turned into a link to nowhere before its own listing (ENOENT, yet still listed) still refuses the plan (ENOENT) as before FR-823", async () => {
    const { lib } = await fixture();
    await withPassing(lib);
    moveSeams.beforeReaddir = async (dir) => {
      if (dir !== batch(lib)) return;
      await rm(dir, { recursive: true });
      await symlink(join(tmp, "nowhere"), dir);
    };
    await expect(planMove(lib, join(tmp, "Dest"), env)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["after its own listing", "before one of its folders is listed"] as const)(
    "the plan: the library's own folder gone %s still fails (ENOENT) as before FR-823, not with the counts of what was seen",
    async (when) => {
      const { lib } = await fixture();
      const away = `${lib.root}-away`;
      let moved = false;
      const goAway = async () => {
        if (moved) return;
        moved = true;
        await rename(lib.root, away);
      };
      if (when === "after its own listing") {
        moveSeams.afterReaddir = async (dir) => {
          if (dir === lib.root) await goAway();
        };
      } else {
        moveSeams.beforeReaddir = async (dir) => {
          if (dir === join(lib.root, "Exports")) await goAway();
        };
      }
      try {
        await expect(planMove(lib, join(tmp, "Dest"), env)).rejects.toMatchObject({ code: "ENOENT" });
        expect(moved).toBe(true);
      } finally {
        moveSeams.beforeReaddir = undefined;
        moveSeams.afterReaddir = undefined;
        if (moved) await rename(away, lib.root);
      }
    },
  );

  it("the plan (the review's probe S): a folder gone before its own listing is taken out of the plan's folders: beside a file whose name differs from it only in letter case, the plan answers, with no name-collision", async () => {
    const { lib } = await fixture();
    const folder = join(lib.root, "Exports", "Batch");
    await mkdir(folder);
    await writeFile(join(folder, "one.txt"), "1");
    await writeFile(join(lib.root, "Exports", "batch"), "a file");
    await expect(planMove(lib, join(tmp, "Dest"), env)).rejects.toMatchObject({ code: "name-collision" });
    moveSeams.beforeReaddir = async (dir) => {
      if (dir === folder) await rm(dir, { recursive: true });
    };
    const plan = await planMove(lib, join(tmp, "Dest"), env);
    await expect(stat(folder)).rejects.toMatchObject({ code: "ENOENT" });
    expect({ fileCount: plan.fileCount, totalBytes: plan.totalBytes }).toEqual(await counted(lib.root));
  });

  it.each(["listing", "look"] as const)("any other failure stays (the review's probe E): a folder turned into a link to itself at its %s (ELOOP) fails the plan", async (at) => {
    const { lib } = await fixture();
    await withPassing(lib);
    const loop = async () => {
      await rm(batch(lib), { recursive: true });
      await symlink(batch(lib), batch(lib));
    };
    moveSeams.beforeReaddir = async (dir) => {
      if (at === "listing" && dir === batch(lib)) await loop();
    };
    moveSeams.afterReaddir = async (dir) => {
      if (at === "look" && dir === batch(lib)) await loop();
    };
    await expect(planMove(lib, join(tmp, "Dest"), env)).rejects.toMatchObject({ code: "ELOOP" });
  });

  /**
   * In the `walkNo`-th walk of the new place `dest` (counted from now): its file `rel` is removed between its folder's
   * listing and its look. Returns how many times it was removed.
   */
  function goesAtDest(dest: string, rel: string, walkNo: number): () => number {
    const file = join(dest, ...rel.split("/"));
    let walks = 0;
    let removed = 0;
    moveSeams.beforeReaddir = async (dir) => {
      if (dir === dest) walks++;
    };
    moveSeams.afterReaddir = async (dir, names) => {
      if (walks === walkNo && dir === dirname(file) && names.includes(basename(file))) {
        await rm(file);
        removed++;
      }
    };
    return () => removed;
  }
  /** What a move that failed before its switch leaves: nothing marked or recorded; the library open read-write at its place, taking changes; at the new place, the copy's journal (copying). */
  async function beforeTheSwitch({ lib, repo, a }: Fixture, dest: string): Promise<void> {
    moveSeams.beforeReaddir = undefined;
    moveSeams.afterReaddir = undefined;
    await expect(stat(join(lib.root, "MOVED.json"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await listPendingOldCopies(mkDeps())).toEqual([]);
    expect((await listLibraries(mkDeps())).find((e) => e.libraryId === lib.id)!.lastKnownPaths[0]).toBe(lib.root);
    expect([isClosed(lib), lib.mode]).toEqual([false, "read-write"]);
    expect(JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8")).phase).toBe("copying");
    await repo.createSource(a.id, draft("After"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
  }

  it("the move (strict) at the new place (the review's probe D): a copied file removed there between the verification walk's listing of its folder and its look, after its own check, fails the move (ENOENT) before the switch; nothing is marked; the old library carries on", async () => {
    const f = await fixture();
    const dest = join(tmp, "Moved", "Lib");
    // The new place's walks in a fresh move: 1 its leftovers, 2 the verification's.
    const removed = goesAtDest(dest, "Exports/private.txt", 2);
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env, sourceRepo: f.repo })).rejects.toMatchObject({ code: "ENOENT" });
    expect(removed()).toBe(1);
    await beforeTheSwitch(f, dest);
  });

  it.each([1, 2])(
    "the move (strict) at the new place, a stopped copy resumed: a file that copy wrote, removed there in the new place's walk %i (1 the look for links, 2 the leftovers) between its folder's listing and its look, fails the move (ENOENT) before the switch; the old library carries on",
    async (walkNo) => {
      const f = await fixture();
      const dest = join(tmp, "Moved", "Lib");
      const stopped = executeMove(f.lib, dest, {
        deps: mkDeps(),
        env,
        sourceRepo: f.repo,
        onProgress: (p) => {
          if (p.phase === "copy" && p.filesDone >= 3) throw new Error("stop");
        },
      });
      await expect(stopped).rejects.toThrow("stop");
      const written = (JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8")) as { filesDone: string[] }).filesDone[0]!;
      const removed = goesAtDest(dest, written, walkNo);
      await expect(executeMove(f.lib, dest, { deps: mkDeps(), env, sourceRepo: f.repo })).rejects.toMatchObject({ code: "ENOENT" });
      expect(removed()).toBe(1);
      await beforeTheSwitch(f, dest);
    },
  );

  // After the second look: the top's check follows a link; the re-read tolerates a folder gone itself, reads a folder
  // again only for a name its last re-read still listed (or before any), and a re-read that fails otherwise leaves the
  // entry's own failure, as before FR-823.

  /**
   * Runs `run` with each listing of a folder counted by its path (the walk's own and its readings again), through
   * `readdir`; `fails(dir, n)` may answer the `n`-th listing of `dir` (1: the first) with a failure instead.
   */
  async function withListings<T>(run: () => Promise<T>, fails: (dir: string, n: number) => Error | undefined = () => undefined): Promise<{ result: Promise<T>; listings: Map<string, number> }> {
    const listings = new Map<string, number>();
    const real = fsp.readdir as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(fsp, "readdir").mockImplementation((async (path: unknown, ...rest: unknown[]) => {
      const dir = String(path);
      const n = (listings.get(dir) ?? 0) + 1;
      listings.set(dir, n);
      const failure = fails(dir, n);
      if (failure) throw failure;
      return real(path, ...rest);
    }) as unknown as typeof fsp.readdir);
    syncBuiltinESMExports();
    try {
      const result = run();
      await result.catch(() => undefined);
      return { result, listings };
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
    }
  }

  it("the plan (the review's probe L2): a library opened through a link to its folder, the folder gone (its drive taken away) after the top's listing, still fails (ENOENT) as before FR-823, not with 0 files", async () => {
    const real = join(tmp, "Real");
    await mkdir(real);
    const link = join(tmp, "Linked");
    await symlink(real, link);
    const lib = await createLibrary(link, "Lib", mkDeps());
    open.push(lib);
    expect(lib.root).toBe(link);
    await writeFile(join(lib.root, "Exports", "a.txt"), "aaaa");
    expect((await planMove(lib, join(tmp, "Dest"), env)).fileCount).toBeGreaterThan(0);
    const away = `${real}-away`;
    let moved = false;
    moveSeams.afterReaddir = async (dir) => {
      if (dir !== lib.root || moved) return;
      moved = true;
      await rename(real, away);
    };
    try {
      await expect(planMove(lib, join(tmp, "Dest"), env)).rejects.toMatchObject({ code: "ENOENT" });
      expect(moved).toBe(true);
    } finally {
      moveSeams.afterReaddir = undefined;
      if (moved) await rename(away, real);
    }
  });

  it("the plan: a folder emptied and removed after its own listing (its files gone with it, the folder gone itself when read again) is left out; the plan answers with the counts of what is there", async () => {
    const { lib } = await fixture();
    await withPassing(lib);
    moveSeams.afterReaddir = async (dir) => {
      if (dir === batch(lib)) await rm(dir, { recursive: true });
    };
    const plan = await planMove(lib, join(tmp, "Dest"), env);
    await expect(stat(batch(lib))).rejects.toMatchObject({ code: "ENOENT" });
    expect({ fileCount: plan.fileCount, totalBytes: plan.totalBytes }).toEqual(await counted(lib.root));
  });

  it.each(["every other one", "every one"] as const)(
    "the plan: %s of 200 files gone from one folder after its listing: the folder is read again once, not once for each; the plan answers with the counts of what is there",
    async (which) => {
      const { lib } = await fixture();
      const many = join(lib.root, "Exports", "many");
      await mkdir(many);
      for (let i = 0; i < 200; i++) await writeFile(join(many, `f${String(i).padStart(3, "0")}.txt`), "x");
      moveSeams.afterReaddir = async (dir, names) => {
        if (dir !== many) return;
        for (const [i, name] of names.entries()) if (which === "every one" || i % 2 === 0) await rm(join(many, name));
      };
      const { result, listings } = await withListings(() => planMove(lib, join(tmp, "Dest"), env));
      const plan = await result;
      expect(listings.get(many)).toBe(2);
      expect({ fileCount: plan.fileCount, totalBytes: plan.totalBytes }).toEqual(await counted(lib.root));
    },
  );

  it.runIf(process.platform === "linux")(
    "the plan: a folder gone before its own listing beside a file whose name can never be looked at (Linux): that name, still listed when the folder above was read again, is read again at its own look and still refuses the plan (ENOENT)",
    async () => {
      const { lib } = await fixture();
      await withPassing(lib);
      const exportsDir = join(lib.root, "Exports");
      const named = Buffer.concat([Buffer.from(`${exportsDir}/`), Buffer.from([0x66, 0xff, 0x2e, 0x74, 0x78, 0x74])]);
      await writeFile(named, "bytes");
      try {
        // Exports/batch (listed before the name) goes before its own listing: Exports is read again, and still lists the name.
        goes(lib, "folder");
        const { result, listings } = await withListings(() => planMove(lib, join(tmp, "Dest"), env));
        await expect(result).rejects.toMatchObject({ code: "ENOENT", path: join(exportsDir, "f\uFFFD.txt") });
        expect(listings.get(exportsDir)).toBe(3);
      } finally {
        await rm(named);
      }
    },
  );

  it("the plan: a file gone whose folder, read again, fails otherwise (EIO) still fails with the file's own ENOENT, the answer before FR-823 (the service's 404), not with the reading's failure", async () => {
    const { lib } = await fixture();
    await withPassing(lib);
    goes(lib, "file");
    const exportsDir = join(lib.root, "Exports");
    const { result, listings } = await withListings(
      () => planMove(lib, join(tmp, "Dest"), env),
      (dir, n) => (dir === exportsDir && n === 2 ? Object.assign(new Error("i/o error (simulated)"), { code: "EIO" }) : undefined),
    );
    expect(listings.get(exportsDir)).toBe(2);
    await expect(result).rejects.toMatchObject({ code: "ENOENT", path: passing(lib) });
  });
});

describe("deleteOldCopy", () => {
  async function moved() {
    const f = await fixture();
    const dest = join(tmp, "Dest");
    const res = await executeMove(f.lib, dest, { deps: mkDeps(), env });
    return { ...f, dest, res };
  }

  it("deletes the old copy once, records it in the destination, and refuses the token again", async () => {
    const { lib, a, dest, res } = await moved();
    const out = await deleteOldCopy(lib.root, res.confirmToken);
    expect(out.kept).toEqual([]);
    expect(out.rootRemoved).toBe(true);
    await expect(stat(lib.root)).rejects.toThrow();
    const ev = (await auditOf(dest, a.folder)).at(-1)!;
    expect(ev.action).toBe("library.old-copy-deleted");
    expect(JSON.stringify(ev)).not.toContain(tmp);
    await expect(deleteOldCopy(lib.root, res.confirmToken)).rejects.toBeInstanceOf(InvalidConfirmTokenError);
  });

  it("refuses an unknown token, a different root, and an expired token", async () => {
    const { lib, res } = await moved();
    await expect(deleteOldCopy(lib.root, "nope")).rejects.toBeInstanceOf(InvalidConfirmTokenError);
    await expect(deleteOldCopy(join(tmp, "Other"), res.confirmToken)).rejects.toBeInstanceOf(InvalidConfirmTokenError);
    now = new Date(now.getTime() + 24 * 3600_000 + 1);
    await expect(deleteOldCopy(lib.root, res.confirmToken)).rejects.toMatchObject({ reason: "expired" });
    expect((await walkFiles(lib.root)).length).toBeGreaterThan(0);
  });

  it("refuses while the old copy is open on another device, without using up the token", async () => {
    const { lib, res } = await moved();
    const depsB = { ...mkDeps(), deviceId: "dev-B", hostname: "host-B", pid: process.pid + 1 };
    // The old copy only opens read-only now; a device holding its lock (e.g. an older app) still blocks deletion.
    expect((await acquireLock(lib.root, depsB)).acquired).toBe(true);
    await expect(deleteOldCopy(lib.root, res.confirmToken)).rejects.toMatchObject({ code: "old-copy-in-use" });
    await releaseLock(lib.root, depsB);
    await expect(deleteOldCopy(lib.root, res.confirmToken)).resolves.toMatchObject({ kept: [], rootRemoved: true });
  });

  it("never deletes outside the old root and keeps files changed since the move", async () => {
    const { lib, a, res } = await moved();
    const outside = join(tmp, "outside.txt");
    await writeFile(outside, "keep me");
    const files = await walkFiles(join(lib.root, a.folder, "Sources"));
    const linked = `${a.folder}/Sources/${files[0]!}`;
    await rm(join(lib.root, linked));
    await symlink(outside, join(lib.root, linked));
    const changed = `${a.folder}/project.json`;
    await writeFile(join(lib.root, changed), "edited after the move");
    const out = await deleteOldCopy(lib.root, res.confirmToken);
    expect(await readFile(outside, "utf8")).toBe("keep me");
    expect(out.kept.sort()).toEqual([changed, linked].sort());
    expect(out.rootRemoved).toBe(false);
    expect(await readFile(join(lib.root, changed), "utf8")).toBe("edited after the move");
    // Kept files keep the old copy's identity: it still opens, read-only.
    expect((await walkFiles(lib.root)).sort()).toEqual(["MOVED.json", changed, "library.json", linked].sort());
    expect((await openLibrary(lib.root, mkDeps())).readOnlyReason).toBe("moved");
  });

  it("split library: deletes only moved projects, keeps the remaining library usable", async () => {
    const f = await fixture(HIPAA_GOV, true);
    const dest = join(tmp, "Dest");
    const res = await executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    const keepB = await hashes(join(f.lib.root, f.b.folder));
    const out = await deleteOldCopy(f.lib.root, res.confirmToken);
    expect(out.rootRemoved).toBe(false);
    expect(await walkFiles(join(f.lib.root, f.a.folder))).toEqual([]);
    expect(await hashes(join(f.lib.root, f.b.folder))).toEqual(keepB);
    const rest = await openLibrary(f.lib.root, mkDeps());
    open.push(rest);
    expect(rest.mode).toBe("read-write");
    expect(rest.name).toBe("Lib (remaining projects)");
    const r = await openTestRepo(rest, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    expect(r.listProjects().map((p) => p.id)).toEqual([f.b.id]);
  });

  // FR-1208 (3): the Finder's own files, copied with the folder they lie in, are in the move's list; macOS rewrites them
  // whenever the folder is opened, and one of them kept would keep the whole old folder. As the finishing of a move
  // (FR-1143), the deletion takes such a file of the list that is a plain file now for what the move verified.
  /** A finished move of the whole library, with `names` laid into its root, project A and A's Sources before it. */
  async function movedWithFinderFiles(names: string[] = [".DS_Store"]) {
    const f = await fixture();
    const dirs = ["", f.a.folder, `${f.a.folder}/Sources`];
    for (const d of dirs) for (const n of names) await writeFile(join(f.lib.root, d, n), "one");
    const dest = join(tmp, "Dest");
    const res = await executeMove(f.lib, dest, { deps: mkDeps(), env });
    for (const d of dirs) for (const n of names) expect(await readFile(join(dest, d, n), "utf8")).toBe("one");
    return { ...f, dest, res, dirs };
  }
  /** How many files of the move's list lie at the old place now: those that are at the new place too (the mark and the lock are not). */
  const listedAtOld = async (m: { lib: Library; dest: string }) => {
    const there = new Set(await walkFiles(m.dest));
    return (await walkFiles(m.lib.root)).filter((rel) => there.has(rel)).length;
  };
  /** The old copy is gone whole, the entry says so and counts each of the `listed` files that lay there, and `names` at the new place are as they were moved. */
  async function assertAllGone(m: Awaited<ReturnType<typeof movedWithFinderFiles>>, listed: number, out: Awaited<ReturnType<typeof deleteOldCopy>>, names: string[]) {
    expect({ kept: out.kept, leftovers: out.leftovers, warnings: out.warnings, rootRemoved: out.rootRemoved }).toEqual({ kept: [], leftovers: [], warnings: [], rootRemoved: true });
    await expect(stat(m.lib.root)).rejects.toThrow();
    expect(listed).toBeGreaterThan(names.length);
    expect(out.filesDeleted).toBe(listed);
    expect((await auditOf(m.dest, m.a.folder)).at(-1)).toMatchObject({ action: "library.old-copy-deleted", details: { filesDeleted: listed, filesKept: 0, leftovers: 0, rootRemoved: true } });
    for (const d of m.dirs) for (const n of names) expect(await readFile(join(m.dest, d, n), "utf8")).toBe("one");
  }

  it("FR-1208 (3): a .DS_Store of the move rewritten at the old place, one emptied and one taken away: the old copy goes whole", async () => {
    const m = await movedWithFinderFiles();
    await writeFile(join(m.lib.root, ".DS_Store"), "two");
    await writeFile(join(m.lib.root, m.a.folder, ".DS_Store"), "");
    await rm(join(m.lib.root, m.a.folder, "Sources", ".DS_Store"));
    await assertAllGone(m, await listedAtOld(m), await deleteOldCopy(m.lib.root, m.res.confirmToken), [".DS_Store"]);
  });

  it("FR-1208 (3): the same with the companion ._.DS_Store and with .localized and its companion", async () => {
    const names = ["._.DS_Store", ".localized", "._.localized"];
    const m = await movedWithFinderFiles(names);
    await writeFile(join(m.lib.root, "._.DS_Store"), "two");
    await writeFile(join(m.lib.root, ".localized"), "");
    await rm(join(m.lib.root, "._.localized"));
    await writeFile(join(m.lib.root, m.a.folder, "._.DS_Store"), "");
    await rm(join(m.lib.root, m.a.folder, ".localized"));
    await writeFile(join(m.lib.root, m.a.folder, "._.localized"), "two");
    await rm(join(m.lib.root, m.a.folder, "Sources", "._.DS_Store"));
    await writeFile(join(m.lib.root, m.a.folder, "Sources", ".localized"), "two");
    await writeFile(join(m.lib.root, m.a.folder, "Sources", "._.localized"), "");
    await assertAllGone(m, await listedAtOld(m), await deleteOldCopy(m.lib.root, m.res.confirmToken), names);
  });

  it("FR-1208 (3): split library: a .DS_Store rewritten under a moved project goes with its folder; one in the project that stayed is untouched", async () => {
    const f = await fixture(HIPAA_GOV, true);
    // The library's root and the folder of all projects stay with the library that stayed; a split copies their Finder
    // files all the same, so they are in the move's list, and only the moved projects' folders keep the deletion off them.
    const stays = ["", dirname(f.a.folder), f.b.folder];
    for (const folder of [f.a.folder, ...stays]) await writeFile(join(f.lib.root, folder, ".DS_Store"), "one");
    const dest = join(tmp, "Dest");
    const res = await executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    for (const folder of ["", dirname(f.a.folder), f.a.folder]) expect(await readFile(join(dest, folder, ".DS_Store"), "utf8")).toBe("one");
    for (const folder of [f.a.folder, ...stays]) await writeFile(join(f.lib.root, folder, ".DS_Store"), "two");
    const keepB = await hashes(join(f.lib.root, f.b.folder));
    const out = await deleteOldCopy(f.lib.root, res.confirmToken);
    expect({ kept: out.kept, leftovers: out.leftovers, rootRemoved: out.rootRemoved }).toEqual({ kept: [], leftovers: [], rootRemoved: false });
    await expect(stat(join(f.lib.root, f.a.folder))).rejects.toThrow();
    expect(await hashes(join(f.lib.root, f.b.folder))).toEqual(keepB);
    for (const folder of stays) expect(await readFile(join(f.lib.root, folder, ".DS_Store"), "utf8")).toBe("two");
    expect(await readFile(join(dest, f.a.folder, ".DS_Store"), "utf8")).toBe("one");
    const rest = await openLibrary(f.lib.root, mkDeps());
    open.push(rest);
    expect(rest.mode).toBe("read-write");
  });

  it("FR-1208 (3): a .DS_Store rewritten and a project's file changed: only the project's file is kept, and the old copy stays a library", async () => {
    const m = await movedWithFinderFiles();
    for (const d of m.dirs) await writeFile(join(m.lib.root, d, ".DS_Store"), "two");
    const changed = `${m.a.folder}/project.json`;
    await writeFile(join(m.lib.root, changed), "edited after the move");
    const out = await deleteOldCopy(m.lib.root, m.res.confirmToken);
    expect(out.kept).toEqual([changed]);
    expect(out.rootRemoved).toBe(false);
    expect((await walkFiles(m.lib.root)).sort()).toEqual(["MOVED.json", changed, "library.json"].sort());
    expect(await readFile(join(m.lib.root, changed), "utf8")).toBe("edited after the move");
    expect((await auditOf(m.dest, m.a.folder)).at(-1)).toMatchObject({ action: "library.old-copy-deleted", details: { filesKept: 1, rootRemoved: false } });
    expect((await openLibrary(m.lib.root, mkDeps())).readOnlyReason).toBe("moved");
  });

  it("FR-1208 (3): a .DS_Store of the move that cannot be read stops the deletion with its own error, as any other file (green before too)", async () => {
    const m = await movedWithFinderFiles();
    const unreadable = join(m.lib.root, m.a.folder, ".DS_Store");
    await writeFile(unreadable, "two");
    const real = fs.createReadStream as (...args: unknown[]) => fs.ReadStream;
    const spy = vi.spyOn(fs, "createReadStream").mockImplementation(((path: unknown, ...rest: unknown[]) => {
      const stream = real(path, ...rest);
      if (String(path) === unreadable) stream.destroy(Object.assign(new Error("EACCES: permission denied, open"), { code: "EACCES" }));
      return stream;
    }) as unknown as typeof fs.createReadStream);
    syncBuiltinESMExports();
    try {
      await expect(deleteOldCopy(m.lib.root, m.res.confirmToken)).rejects.toMatchObject({ code: "EACCES" });
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
    }
    expect(await readFile(unreadable, "utf8")).toBe("two");
    expect((await openLibrary(m.lib.root, mkDeps())).readOnlyReason).toBe("moved");
  });

  it("FR-1208 (3): a link named .DS_Store to a file outside the old copy, and a folder of that name, are kept (green before too)", async () => {
    const m = await movedWithFinderFiles();
    const outside = join(tmp, "outside.txt");
    await writeFile(outside, "keep me");
    const linked = `${m.a.folder}/.DS_Store`;
    await rm(join(m.lib.root, linked));
    await symlink(outside, join(m.lib.root, linked));
    const folder = `${m.a.folder}/Sources/.DS_Store`;
    await rm(join(m.lib.root, folder));
    await mkdir(join(m.lib.root, folder));
    const out = await deleteOldCopy(m.lib.root, m.res.confirmToken);
    expect(out.kept.sort()).toEqual([linked, folder].sort());
    expect(out.rootRemoved).toBe(false);
    expect(await readFile(outside, "utf8")).toBe("keep me");
    expect((await fsp.lstat(join(m.lib.root, linked))).isSymbolicLink()).toBe(true);
    expect((await stat(join(m.lib.root, folder))).isDirectory()).toBe(true);
    expect((await walkFiles(m.lib.root)).sort()).toEqual(["MOVED.json", "library.json", linked].sort());
  });

  it("FR-1208 (3): a file whose name only ends in .DS_Store, and one named .ds_store, changed since the move, are kept (green before too)", async () => {
    const f = await fixture();
    const near = [`${f.a.folder}/x.DS_Store`, `${f.b.folder}/.ds_store`];
    for (const rel of near) await writeFile(join(f.lib.root, rel), "one");
    const dest = join(tmp, "Dest");
    const res = await executeMove(f.lib, dest, { deps: mkDeps(), env });
    for (const rel of near) expect(await readFile(join(dest, rel), "utf8")).toBe("one");
    for (const rel of near) await writeFile(join(f.lib.root, rel), "two");
    const out = await deleteOldCopy(f.lib.root, res.confirmToken);
    expect(out.kept.sort()).toEqual([...near].sort());
    expect(out.rootRemoved).toBe(false);
    for (const rel of near) expect(await readFile(join(f.lib.root, rel), "utf8")).toBe("two");
  });

  it("FR-1208 (3): a .DS_Store that came after the move is no part of it: left in place and said, as any such file (green before too)", async () => {
    const { lib, b, res } = await moved();
    const came = `${b.folder}/.DS_Store`;
    await writeFile(join(lib.root, came), "new");
    const out = await deleteOldCopy(lib.root, res.confirmToken);
    expect(out.kept).toEqual([]);
    expect(out.leftovers).toEqual([came]);
    expect(out.warnings).toEqual(["1 file(s) in the old copy were not part of the move and were left in place; the old copy stays read-only until you remove them"]);
    expect(out.rootRemoved).toBe(false);
    expect(await readFile(join(lib.root, came), "utf8")).toBe("new");
    expect((await walkFiles(lib.root)).sort()).toEqual(["MOVED.json", came, "library.json"].sort());
  });
});


describe("review fixes (R33)", () => {
  const DEVICE_ONLY_GOV = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: optional
residency:
  allowed: [device]
`;

  it("C1: with the source repo passed, library.move goes to the destination and the source audit is unchanged", async () => {
    const { lib, repo, a, b } = await fixture();
    const srcAudit = await hashes(join(lib.root, a.folder, "audit"));
    const dest = join(tmp, "Dest");
    await executeMove(lib, dest, { deps: mkDeps(), env, sourceRepo: repo });
    expect(await hashes(join(lib.root, a.folder, "audit"))).toEqual(srcAudit);
    for (const p of [a, b]) expect((await auditOf(dest, p.folder)).at(-1)!.action).toBe("library.move");
    const meta = JSON.parse(await readFile(join(dest, "library.json"), "utf8"));
    expect(meta.locationHistory.at(-1).hint).toBe("host-A:Dest");
    const moved = await openLibrary(dest, mkDeps());
    open.push(moved);
    expect(moved.mode).toBe("read-write");
    const r = await openTestRepo(moved, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    expect(r.integrityWarnings).toEqual([]);
  });

  it("C2: a destination reached through a symbolic link is classified by its real path too", async () => {
    const { lib, b } = await fixture(HIPAA_GOV, true);
    const home = await realpath(join(tmp));
    const macEnv: LocationEnv = { homeDir: join(home, "home"), platform: "darwin", mounts: [{ path: "/", removable: false, network: false }] };
    const cloud = join(macEnv.homeDir, "Library/CloudStorage/OneDrive-Contoso");
    await mkdir(cloud, { recursive: true });
    await symlink(cloud, join(tmp, "Innocent"));
    const plan = await planMove(lib, join(tmp, "Innocent", "Lib"), macEnv);
    expect(plan.destinations.map((d) => d.kind)).toEqual(["device", "cloud_folder"]);
    expect(plan.destination).toMatchObject({ kind: "cloud_folder", cloudFolderId: "onedrive:Contoso" });
    expect(plan.perProject.find((p) => p.projectId === b.id)!.decision.result).toBe("deny");
    await expect(executeMove(lib, join(tmp, "Innocent", "Lib"), { deps: mkDeps(), env: macEnv })).rejects.toMatchObject({ code: "policy-denied" });
  });

  it("I3: an uncertain destination is evaluated as every plausible kind", async () => {
    const { lib, a, b } = await fixture(DEVICE_ONLY_GOV);
    const unknownEnv: LocationEnv = { ...env, mounts: [], mountsKnown: false };
    const plan = await planMove(lib, join(tmp, "Dest"), unknownEnv);
    expect(plan.destination).toEqual({ kind: "device", certain: false });
    const db = plan.perProject.find((p) => p.projectId === b.id)!.decision;
    expect(db.result).toBe("deny");
    // Said as what it may be, in plain words, with no internal name (R473 M4).
    expect(db.result === "deny" && db.reason).toBe("The library's new place may be a removable drive; this project's rules do not allow its data there.");
    // A project allowing device and removable but not network is denied too.
    expect(plan.perProject.find((p) => p.projectId === a.id)!.decision.result).toBe("deny");
    const certain = await planMove(lib, join(tmp, "Dest"), env);
    expect(certain.perProject.every((p) => p.decision.result === "allow")).toBe(true);
  });

  it("I4: refuses a project folder without a readable project.json, naming it", async () => {
    const { lib } = await fixture();
    await mkdir(join(lib.root, "Projects", "Orphan", "Sources"), { recursive: true });
    await writeFile(join(lib.root, "Projects", "Orphan", "governance.yaml"), HIPAA_GOV);
    const err = await planMove(lib, join(tmp, "Dest"), env).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "unreadable-project" });
    expect((err as Error).message).toContain("Projects/Orphan");
    await writeFile(join(lib.root, "Projects", "Orphan", "project.json"), "{ torn");
    await expect(planMove(lib, join(tmp, "Dest"), env)).rejects.toMatchObject({ code: "unreadable-project" });
    // A plain folder under Projects is ordinary content.
    await rm(join(lib.root, "Projects", "Orphan"), { recursive: true });
    await mkdir(join(lib.root, "Projects", "notes"));
    await expect(planMove(lib, join(tmp, "Dest"), env)).resolves.toBeDefined();
  });

  it("I7: refuses names that collide under case folding or Unicode normalization", async () => {
    const { lib } = await fixture();
    await writeFile(join(lib.root, "Exports", "Note.txt"), "a");
    await writeFile(join(lib.root, "Exports", "note.txt"), "b");
    await writeFile(join(lib.root, "Exports", "café.txt"), "c");
    await writeFile(join(lib.root, "Exports", "café.txt"), "d");
    const err = await planMove(lib, join(tmp, "Dest"), env).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "name-collision" });
    expect((err as Error).message).toContain("Exports/Note.txt ↔ Exports/note.txt");
    expect((err as Error).message).toContain("Exports/café.txt ↔ Exports/café.txt");
  });

  it("I5: split move marks moved project folders, which the remaining library no longer loads; library.split is audited", async () => {
    const { lib, a, b } = await fixture(HIPAA_GOV, true);
    const dest = join(tmp, "Dest");
    await executeMove(lib, dest, { deps: mkDeps(), env, excludeProjectIds: [b.id] });
    expect(JSON.parse(await readFile(join(lib.root, a.folder, "MOVED.json"), "utf8"))).toMatchObject({ libraryId: lib.id, toHint: "host-A:Dest" });
    const ev = (await auditOf(lib.root, b.folder)).at(-1)!;
    expect(ev.action).toBe("library.split");
    expect(ev.details).toMatchObject({ projectsMoved: [a.id], projectsRemaining: [b.id] });
    expect(JSON.stringify(ev)).not.toContain(tmp);
    const rest = await openLibrary(lib.root, mkDeps());
    open.push(rest);
    expect(rest.mode).toBe("read-write");
    const r = await openTestRepo(rest, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    expect(r.listProjects().map((p) => p.id)).toEqual([b.id]);
  });

  it("I5: the old copy can be deleted after a restart from the persisted record, within 24 hours", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    await executeMove(lib, dest, { deps: mkDeps(), env });
    const pending = await listPendingOldCopies(mkDeps());
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ oldRoot: lib.root, newRoot: dest, libraryId: lib.id, expired: false });
    await expect(deleteOldCopy(lib.root, { confirm: true })).rejects.toBeInstanceOf(InvalidConfirmTokenError); // no deps
    now = new Date(now.getTime() + 24 * 3600_000 + 1);
    await expect(deleteOldCopy(lib.root, { confirm: true }, { deps: mkDeps() })).rejects.toThrow(/expired/);
    expect((await listPendingOldCopies(mkDeps()))[0]!.expired).toBe(true);
    now = new Date(NOW);
    const out = await deleteOldCopy(lib.root, { confirm: true }, { deps: mkDeps() });
    expect(out.rootRemoved).toBe(true);
    expect(await listPendingOldCopies(mkDeps())).toEqual([]);
    await expect(deleteOldCopy(lib.root, { confirm: true }, { deps: mkDeps() })).rejects.toBeInstanceOf(InvalidConfirmTokenError);
  });

  async function assertFinished(lib: Library, dest: string, folders: string[]) {
    expect(await readdir(dest)).not.toContain(".move-journal.json");
    for (const f of folders) expect((await auditOf(dest, f)).filter((e) => e.action === "library.move")).toHaveLength(1);
    const reg = await listLibraries(mkDeps());
    expect(reg.find((e) => e.libraryId === lib.id)!.lastKnownPaths[0]).toBe(dest);
    const d = await openLibrary(dest, mkDeps());
    expect(d.mode).toBe("read-write");
    await d.close();
    expect(await listPendingOldCopies(mkDeps())).toHaveLength(1);
  }

  for (const step of ["register", "mark-old", "close-source", "audit-move"] as const) {
    it(`I6: a crash after "${step}" is finished by completeMove`, async () => {
      const { lib, a, b } = await fixture();
      const dest = join(tmp, "Dest");
      moveSeams.crashAfter = step;
      await expect(executeMove(lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await lib.close(); // the process died; its lock goes with it
      const half = await openLibrary(dest, mkDeps());
      expect([half.mode, half.readOnlyReason]).toEqual(["read-only", "move-incomplete"]);
      const res = await completeMove(dest, mkDeps(), env);
      expect(res.verified).toBe(true);
      await assertFinished(lib, dest, [a.folder, b.folder]);
      const old = await openLibrary(lib.root, mkDeps());
      expect(old.readOnlyReason).toBe("moved");
    });
  }

  it("I6: a crash in a split switch is finished at its new place without duplicate audit events; the remaining library's own move there is refused (FR-760 (1))", async () => {
    const { lib, a, b } = await fixture(HIPAA_GOV, true);
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "audit-split";
    await expect(executeMove(lib, dest, { deps: mkDeps(), env, excludeProjectIds: [b.id] })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    // Simulate the interrupted step not having been recorded: drop it from the journal so it runs again.
    const jp = join(dest, ".move-journal.json");
    const j = JSON.parse(await readFile(jp, "utf8"));
    expect(j.phase).toBe("switching");
    expect(JSON.stringify(j)).not.toContain(tmp);
    j.switch.done = j.switch.done.filter((s: string) => s !== "audit-split");
    await writeFile(jp, JSON.stringify(j));
    const rest = await openLibrary(lib.root, mkDeps());
    // FR-760 (1), R641 B1: the remaining library is not the library this split moved; its move there is refused.
    await expect(executeMove(rest, dest, { deps: mkDeps(), env, excludeProjectIds: [b.id] })).rejects.toMatchObject({ code: "destination-not-empty" });
    await rest.close();
    await lib.close();
    const res = await completeMove(dest, mkDeps(), env);
    expect(res.verified).toBe(true);
    await assertFinished(lib, dest, [a.folder]);
    expect((await auditOf(lib.root, b.folder)).filter((e) => e.action === "library.split")).toHaveLength(1);
  });

  it("I6: completeMove refuses when no verified move is waiting", async () => {
    await mkdir(join(tmp, "Empty"));
    await expect(completeMove(join(tmp, "Empty"), mkDeps(), env)).rejects.toMatchObject({ code: "nothing-to-complete" });
  });
});

describe("review fixes round 2", () => {
  it("N1: after a crash right after the first switch step the source is not writable, and completion puts the destination first", async () => {
    for (const step of ["register", "mark-old"] as const) {
      const { lib } = await fixture();
      const dest = join(tmp, `Dest-${step}`);
      moveSeams.crashAfter = step;
      await expect(executeMove(lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await lib.close();
      const src = await openLibrary(lib.root, mkDeps());
      expect(src.mode).toBe("read-only");
      expect(["moved", "move-incomplete"]).toContain(src.readOnlyReason);
      await completeMove(dest, mkDeps(), env);
      const reg = await listLibraries(mkDeps());
      expect(reg.find((e) => e.libraryId === lib.id)!.lastKnownPaths[0]).toBe(dest);
      expect((await openLibrary(lib.root, mkDeps())).readOnlyReason).toBe("moved");
      await rm(lib.root, { recursive: true, force: true });
      await rm(join(tmp, "config"), { recursive: true, force: true });
    }
  });

  async function splitThenRest() {
    const f = await fixture(HIPAA_GOV, true);
    await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    const rest = await openLibrary(f.lib.root, mkDeps());
    open.push(rest);
    return { ...f, rest };
  }

  it("N2: a valid project marker is reported as moved away in the plan and the result", async () => {
    const { rest, a, b } = await splitThenRest();
    const plan = await planMove(rest, join(tmp, "Dest2"), env);
    expect(plan.projectsMovedAway).toEqual([a.folder]);
    expect(plan.perProject.map((p) => p.projectId)).toEqual([b.id]);
    const res = await executeMove(rest, join(tmp, "Dest2"), { deps: mkDeps(), env });
    expect(res.projectsMovedAway).toEqual([a.folder]);
    expect(await walkFiles(join(tmp, "Dest2", a.folder))).toEqual([]);
  });

  describe("FR-655 (WB2 M5): the mark of a moved project holds what its project.json was", () => {
    const later = new Date(Date.now() + 3600_000);
    const markOf = async (root: string, folder: string) => JSON.parse(await readFile(join(root, folder, "MOVED.json"), "utf8")) as Record<string, unknown>;
    const shaOf = async (root: string, folder: string) => createHash("sha256").update(await readFile(join(root, folder, "project.json"))).digest("hex");

    it("a copy that did not keep the times stays moved; another content is an ordinary project; no project.json: moved", async () => {
      const { rest, a, b } = await splitThenRest();
      expect(await markOf(rest.root, a.folder)).toEqual({ libraryId: expect.any(String), movedAt: NOW, toHint: "host-A:Dest", moveId: expect.any(String), projectId: a.id, projectSha256: await shaOf(rest.root, a.folder) });
      const pj = join(rest.root, a.folder, "project.json");
      const name = basename(a.folder);
      await utimes(pj, later, later);
      expect(await projectMovedAway(rest.root, name)).toBe(true);
      const plan = await planMove(rest, join(tmp, "Dest2"), env);
      expect(plan.projectsMovedAway).toEqual([a.folder]);
      expect(plan.perProject.map((p) => p.projectId)).toEqual([b.id]);
      const was = await readFile(pj, "utf8");
      await writeFile(pj, `${was}\n`);
      await utimes(pj, new Date(0), new Date(0)); // older than the mark: the content alone decides
      expect(await projectMovedAway(rest.root, name)).toBe(false);
      await rm(pj);
      expect(await projectMovedAway(rest.root, name)).toBe(true);
      // Something there that cannot be read: judged by the times, as ever.
      await mkdir(pj);
      await utimes(pj, new Date(0), new Date(0));
      expect(await projectMovedAway(rest.root, name)).toBe(true);
      await utimes(pj, later, later);
      expect(await projectMovedAway(rest.root, name)).toBe(false);
    });

    it("a mark without it (an older build's) keeps the rule of the times", async () => {
      const { rest, a } = await splitThenRest();
      const { projectSha256: _sha, ...older } = await markOf(rest.root, a.folder);
      await writeFile(join(rest.root, a.folder, "MOVED.json"), JSON.stringify(older));
      expect(await projectMovedAway(rest.root, basename(a.folder))).toBe(true);
      await utimes(join(rest.root, a.folder, "project.json"), later, later);
      expect(await projectMovedAway(rest.root, basename(a.folder))).toBe(false);
    });

    it("an encrypted project's mark holds it too", async () => {
      const f = await fixture(HIPAA_GOV, true);
      await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.a.id] });
      expect((await markOf(f.lib.root, f.b.folder)).projectSha256).toBe(await shaOf(f.lib.root, f.b.folder));
      await utimes(join(f.lib.root, f.b.folder, "project.json"), later, later);
      expect(await projectMovedAway(f.lib.root, basename(f.b.folder))).toBe(true);
    });
  });

  it("N2: a marker from another library, or one older than its project.json, does not hide the project", async () => {
    const { lib, a } = await fixture();
    const markerPath = join(lib.root, a.folder, "MOVED.json");
    await writeFile(markerPath, JSON.stringify({ libraryId: "someone-else", movedAt: NOW, toHint: "x:y" }));
    let plan = await planMove(lib, join(tmp, "Dest"), env);
    expect(plan.projectsMovedAway).toEqual([]);
    expect(plan.perProject.map((p) => p.projectId)).toContain(a.id);
    await writeFile(markerPath, JSON.stringify({ libraryId: lib.id, movedAt: NOW, toHint: "x:y" }));
    const later = new Date(Date.now() + 3600_000);
    await utimes(join(lib.root, a.folder, "project.json"), later, later);
    plan = await planMove(lib, join(tmp, "Dest"), env);
    expect(plan.projectsMovedAway).toEqual([]);
    expect(plan.perProject.map((p) => p.projectId)).toContain(a.id);
    await writeFile(markerPath, "{ torn");
    plan = await planMove(lib, join(tmp, "Dest"), env);
    expect(plan.perProject.map((p) => p.projectId)).toContain(a.id);
  });

  it("N2: deleteOldCopy keeps library.json and MOVED.json over unverified leftovers and lists them", async () => {
    const { lib } = await fixture();
    const res = await executeMove(lib, join(tmp, "Dest"), { deps: mkDeps(), env });
    await writeFile(join(lib.root, "Exports", "added-later.txt"), "not in the move");
    const out = await deleteOldCopy(lib.root, res.confirmToken);
    expect(out.leftovers).toEqual(["Exports/added-later.txt"]);
    expect(out.rootRemoved).toBe(false);
    expect(out.warnings.join(" ")).toMatch(/left/i);
    expect((await walkFiles(lib.root)).sort()).toEqual(["Exports/added-later.txt", "MOVED.json", "library.json"]);
    expect((await openLibrary(lib.root, mkDeps())).readOnlyReason).toBe("moved");
  });
});

describe("review fixes round 2: minors", () => {
  it("{ confirm: true } uses the most recent non-expired record for that folder", async () => {
    const { lib } = await fixture();
    const old = { ...mkDeps(), clock: () => new Date(Date.parse(NOW) - 25 * 3600_000) };
    const stale = await addPendingOldCopy(old, { oldRoot: lib.root, newRoot: join(tmp, "Gone"), libraryId: lib.id, split: false, movedFolders: [], movedProjectIds: [], moveId: "stale" }, { files: {}, dirs: [] });
    await markPendingComplete(old, stale.id);
    await executeMove(lib, join(tmp, "Dest"), { deps: mkDeps(), env });
    const out = await deleteOldCopy(lib.root, { confirm: true }, { deps: mkDeps() });
    expect(out.rootRemoved).toBe(true);
  });

  it("keeps the verified-hash folder owner-only", async () => {
    const { lib } = await fixture();
    await executeMove(lib, join(tmp, "Dest"), { deps: mkDeps(), env });
    expect((await stat(join(tmp, "config", "old-copies"))).mode & 0o777).toBe(0o700);
  });

  it("records whether the destination kind was certain", async () => {
    const { lib, a } = await fixture();
    await executeMove(lib, join(tmp, "Dest"), { deps: mkDeps(), env });
    expect((await auditOf(join(tmp, "Dest"), a.folder)).at(-1)!.details).toMatchObject({ destinationKind: "device", destinationCertain: true });
  });

  it("treats unknown FUSE file systems as uncertain", () => {
    const mounts = parseProcMounts("/dev/sda1 / ext4 rw 0 0\nremote: /home/ana/cloud fuse.rclone rw 0 0\n/dev/sdc1 /data fuseblk rw 0 0", () => false);
    expect(mounts).toEqual([
      { path: "/", removable: false, network: false },
      { path: "/home/ana/cloud", removable: false, network: false, uncertain: true },
      { path: "/data", removable: false, network: false },
    ]);
    const e: LocationEnv = { homeDir: "/home/ana", platform: "linux", mounts };
    expect(classifyLocation("/home/ana/cloud/Lib", e)).toEqual({ kind: "device", certain: false });
    expect(classifyLocation("/data/Lib", e)).toEqual({ kind: "device", certain: true });
    expect(parseMacMount("rclone@remote on /Volumes/cloud (macfuse, nodev, nosuid, synchronous, mounted by ana)")).toEqual([
      { path: "/Volumes/cloud", removable: false, network: false, uncertain: true },
    ]);
  });
});

describe("review fixes round 3", () => {
  it("a crash between mark-old and register is recoverable from the registry and the unfinished-move list (whole library)", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "mark-old";
    await expect(executeMove(lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await lib.close();
    const entry = (await listLibraries(mkDeps())).find((e) => e.libraryId === lib.id)!;
    expect(entry.lastKnownPaths[0]).toBe(lib.root);
    expect(entry.lastKnownPaths).toContain(dest);
    const src = await openLibrary(entry.lastKnownPaths[0]!, mkDeps());
    expect(src.readOnlyReason).toBe("moved");
    expect(src.movedTo).toEqual({ newRoot: dest, unfinished: true });
    const unfinished = await listUnfinishedMoves(mkDeps());
    expect(unfinished).toEqual([{ libraryId: lib.id, oldRoot: lib.root, newRoot: dest, moveId: expect.any(String), startedAt: NOW }]);
    await completeMove(src.movedTo!.newRoot, mkDeps(), env);
    expect((await listLibraries(mkDeps())).find((e) => e.libraryId === lib.id)!.lastKnownPaths[0]).toBe(dest);
    const d = await openLibrary(dest, mkDeps());
    expect(d.mode).toBe("read-write");
    await d.close();
    const again = await openLibrary(lib.root, mkDeps());
    expect(again.movedTo).toEqual({ newRoot: dest, unfinished: false });
    expect(await listUnfinishedMoves(mkDeps())).toEqual([]);
  });

  it("a crash between mark-old and register is recoverable (split)", async () => {
    const { lib, b } = await fixture(HIPAA_GOV, true);
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "mark-old";
    await expect(executeMove(lib, dest, { deps: mkDeps(), env, excludeProjectIds: [b.id] })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await lib.close();
    const entry = (await listLibraries(mkDeps())).find((e) => e.libraryId === lib.id)!;
    expect(entry.lastKnownPaths).toContain(dest);
    const [u] = await listUnfinishedMoves(mkDeps());
    expect(u).toMatchObject({ libraryId: lib.id, newRoot: dest });
    await completeMove(u!.newRoot, mkDeps(), env);
    expect((await listLibraries(mkDeps())).find((e) => e.libraryId === lib.id)!.lastKnownPaths[0]).toBe(dest);
    const d = await openLibrary(dest, mkDeps());
    expect(d.mode).toBe("read-write");
    await d.close();
  });

  it("deleteOldCopy fails closed when part of the old copy cannot be read", async () => {
    const { lib } = await fixture();
    const res = await executeMove(lib, join(tmp, "Dest"), { deps: mkDeps(), env });
    moveSeams.unreadableDir = "Exports";
    const out = await deleteOldCopy(lib.root, res.confirmToken);
    expect(out.warnings.join(" ")).toMatch(/could not be read/);
    expect(out.leftovers).toContain("Exports/");
    expect(out.rootRemoved).toBe(false);
    expect(await walkFiles(lib.root)).toEqual(expect.arrayContaining(["MOVED.json", "library.json"]));
  });

  it("moving a split remainder whole: its moved-away folders are not leftovers and stay untouched", async () => {
    const f = await fixture(HIPAA_GOV, true);
    await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    const rest = await openLibrary(f.lib.root, mkDeps());
    const keepA = await hashes(join(f.lib.root, f.a.folder));
    const res = await executeMove(rest, join(tmp, "Dest2"), { deps: mkDeps(), env });
    expect(res.projectsMovedAway).toEqual([f.a.folder]);
    const out = await deleteOldCopy(f.lib.root, res.confirmToken);
    expect(out.leftovers).toEqual([]);
    expect(out.movedAwayKept).toEqual([f.a.folder]);
    expect(await hashes(join(f.lib.root, f.a.folder))).toEqual(keepA);
    expect(await walkFiles(f.lib.root)).not.toContain("library.json");
  });
});

describe("Task 50: no refusal or audit failure is silent", () => {
  const macEnv = (): LocationEnv => ({ ...env, platform: "darwin" });
  const oneDrive = () => join(env.homeDir, "Library/CloudStorage/OneDrive-Contoso/Lib");
  const attentionOf = async (root: string, folder: string) => readdir(join(root, folder, "attention")).catch(() => [] as string[]);

  it("a refused move is audited as a deny in each refused project: who, what, the rule", async () => {
    const { lib, repo, a, b } = await fixture(HIPAA_GOV, true);
    const beforeA = (await auditOf(lib.root, a.folder)).length;
    await expect(executeMove(lib, oneDrive(), { deps: mkDeps(), env: macEnv(), sourceRepo: repo })).rejects.toMatchObject({ code: "policy-denied" });
    const ev = (await auditOf(lib.root, b.folder)).at(-1)!;
    expect(ev.action).toBe("move");
    expect(ev.actor).toBe("tester");
    expect(ev.decision).toMatchObject({ result: "deny" });
    expect(ev.decision!.reason).toMatch(/\S/);
    expect(ev.details).toMatchObject({ op: "library.move", destinationKind: "cloud_folder", cloudFolderId: "onedrive:Contoso" });
    expect(JSON.stringify(ev)).not.toContain(tmp);
    expect((await auditOf(lib.root, a.folder)).length).toBe(beforeA);
    expect(await attentionOf(lib.root, b.folder)).toEqual([]);
  });

  it("a refusal that cannot be audited now marks the project; the next open records it late", async () => {
    const { lib, repo, b } = await fixture(HIPAA_GOV, true);
    // No open repo was passed: nothing can append to the log now.
    await expect(executeMove(lib, oneDrive(), { deps: mkDeps(), env: macEnv() })).rejects.toMatchObject({ code: "policy-denied" });
    expect(await attentionOf(lib.root, b.folder)).toHaveLength(1);
    expect(await projectWarnings(repo, b.id)).toContain("audit-unrecorded");
    const raw = await readFile(join(lib.root, b.folder, "attention", (await attentionOf(lib.root, b.folder))[0]!), "utf8");
    expect(raw).not.toContain(tmp);
    await lib.close();
    const again = await openLibrary(lib.root, mkDeps());
    open.push(again);
    const r = await openTestRepo(again, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    const ev = (await auditOf(lib.root, b.folder)).at(-1)!;
    expect(ev).toMatchObject({ action: "move", decision: { result: "deny" }, details: { op: "library.move", recordedLate: { occurredAt: NOW } } });
    expect(r.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: b.id, kind: "audit-recorded-late" }));
    expect(await projectWarnings(r, b.id)).not.toContain("audit-unrecorded");
    expect(await attentionOf(lib.root, b.folder)).toEqual([]);
  });

  it("a library.move event that cannot be written leaves the move in place, marks the project, and is recorded on the next open", async () => {
    const { lib, a, b } = await fixture();
    const dest = join(tmp, "Dest");
    seams.failAuditAppendFor = a.id;
    const res = await executeMove(lib, dest, { deps: mkDeps(), env });
    expect(res.verified).toBe(true);
    expect(res.warnings.join(" ")).toMatch(/needing attention/);
    expect(await attentionOf(dest, a.folder)).toHaveLength(1);
    expect((await auditOf(dest, a.folder)).filter((e) => e.action === "library.move")).toHaveLength(0);
    expect((await auditOf(dest, b.folder)).filter((e) => e.action === "library.move")).toHaveLength(1);
    seams.failAuditAppendFor = undefined;
    const d = await openLibrary(dest, mkDeps());
    open.push(d);
    expect(d.mode).toBe("read-write");
    const before = await openTestRepo(d, ring, { clock: () => now, tz: "UTC", scryptN: FAST, noHeal: true });
    expect(await projectWarnings(before, a.id)).toContain("audit-unrecorded");
    const r = await openTestRepo(d, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    const moves = (await auditOf(dest, a.folder)).filter((e) => e.action === "library.move");
    expect(moves).toHaveLength(1);
    expect(moves[0]!.details).toMatchObject({ moveId: expect.any(String), recordedLate: { occurredAt: NOW, reason: "Error" } });
    expect(r.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: a.id, kind: "audit-recorded-late" }));
    expect(await projectWarnings(r, a.id)).toEqual([]);
  });

  it("P2 / R154 e: nothing is written under another device's lock; the mark waits on this device and is delivered once", async () => {
    const { lib, a, b } = await fixture();
    const dest = join(tmp, "Dest");
    const res = await executeMove(lib, dest, { deps: mkDeps(), env });
    const depsB: Deps = { ...mkDeps(), deviceId: "dev-B", hostname: "host-B", pid: process.pid + 1 };
    await acquireLock(dest, depsB);
    const out = await deleteOldCopy(lib.root, res.confirmToken);
    expect(out.rootRemoved).toBe(true);
    expect(out.warnings.join(" ")).toMatch(/kept on this computer/);
    // Nothing appeared in the library B holds.
    expect(await attentionOf(dest, a.folder)).toEqual([]);
    expect(await attentionOf(dest, b.folder)).toEqual([]);
    const outbox = await readdir(join(tmp, "config", "attention-outbox")).catch(() => [] as string[]);
    expect(outbox).toHaveLength(1);
    // Shown on this device while B holds the lock.
    const ro = await openLibrary(dest, mkDeps());
    expect(ro.readOnlyReason).toBe("locked-by-other-device");
    const roRepo = await openTestRepo(ro, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    expect(await projectWarnings(roRepo, a.id)).toEqual(["audit-waiting"]);
    await ro.close();
    // Delivered on this device's next writable open, once.
    await releaseLock(dest, depsB);
    for (let i = 0; i < 2; i++) {
      const d = await openLibrary(dest, mkDeps());
      const r = await openTestRepo(d, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
      for (const f of [a.folder, b.folder]) {
        const ev = (await auditOf(dest, f)).filter((e) => e.action === "library.old-copy-deleted");
        expect(ev).toHaveLength(1);
        expect(ev[0]!.details).toMatchObject({ recordedLate: { by: "dev-A" } });
      }
      expect(await projectWarnings(r, a.id)).toEqual([]);
      await d.close();
    }
    const left = await readdir(join(tmp, "config", "attention-outbox", (await readdir(join(tmp, "config", "attention-outbox")))[0]!));
    expect(left).toEqual([]);
  });

  it("P2b / N1: handed a read-only repo of a library another device holds, nothing is written there; the marks wait on this device", async () => {
    const { lib, a, b } = await fixture();
    const dest = join(tmp, "Dest");
    const res = await executeMove(lib, dest, { deps: mkDeps(), env });
    const depsB: Deps = { ...mkDeps(), deviceId: "dev-B", hostname: "host-B", pid: process.pid + 1 };
    await acquireLock(dest, depsB);
    const ro = await openLibrary(dest, mkDeps());
    open.push(ro);
    expect(ro.readOnlyReason).toBe("locked-by-other-device");
    const roRepo = await openTestRepo(ro, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    const out = await deleteOldCopy(lib.root, res.confirmToken, { destRepo: roRepo });
    expect(out.warnings.join(" ")).toMatch(/kept on this computer/);
    expect(out.warnings.join(" ")).not.toMatch(/marked as needing attention/);
    expect(await attentionOf(dest, a.folder)).toEqual([]);
    expect(await attentionOf(dest, b.folder)).toEqual([]);
    expect(await projectWarnings(roRepo, a.id)).toEqual(["audit-waiting"]);
  });

  it("a library.old-copy-deleted event that cannot be written marks the project in the new copy", async () => {
    const { lib, a, b } = await fixture();
    const dest = join(tmp, "Dest");
    const res = await executeMove(lib, dest, { deps: mkDeps(), env });
    seams.failAuditAppendFor = b.id;
    const out = await deleteOldCopy(lib.root, res.confirmToken);
    expect(out.rootRemoved).toBe(true);
    expect(out.warnings.join(" ")).toMatch(/needing attention/);
    expect(await attentionOf(dest, b.folder)).toHaveLength(1);
    expect(await attentionOf(dest, a.folder)).toEqual([]);
    seams.failAuditAppendFor = undefined;
    const d = await openLibrary(dest, mkDeps());
    open.push(d);
    await openTestRepo(d, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    expect((await auditOf(dest, b.folder)).filter((e) => e.action === "library.old-copy-deleted")).toHaveLength(1);
    expect(await attentionOf(dest, b.folder)).toEqual([]);
  });

  it("a crash after the failed append and before the mark leaves the move unfinished, which the next open reports and completeMove records", async () => {
    const { lib, a, b } = await fixture();
    const dest = join(tmp, "Dest");
    seams.failAuditAppendFor = a.id;
    seams.crashAt = "before-attention-mark";
    await expect(executeMove(lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedCrash);
    await lib.close();
    seams.failAuditAppendFor = undefined;
    const half = await openLibrary(dest, mkDeps());
    expect([half.mode, half.readOnlyReason]).toEqual(["read-only", "move-incomplete"]);
    await half.close();
    await completeMove(dest, mkDeps(), env);
    for (const f of [a.folder, b.folder]) expect((await auditOf(dest, f)).filter((e) => e.action === "library.move")).toHaveLength(1);
    expect(await attentionOf(dest, a.folder)).toEqual([]);
  });
});

describe("the list of old library copies cannot be read (Task 68, ruling 1)", () => {
  it("the move is stopped before anything is switched, says so in plain words, and writes nothing to the list", async () => {
    const { lib } = await fixture();
    const before = await hashes(lib.root, notLock);
    const cfgDir = join(tmp, "config");
    await mkdir(cfgDir, { recursive: true });
    // A folder where the list should be: it cannot be read (and could not be replaced).
    await mkdir(join(cfgDir, "pending-old-copies.json"));
    const regBefore = await listLibraries(mkDeps());
    const err = (await executeMove(lib, join(tmp, "Moved", "Lib"), { deps: mkDeps(), env }).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(OldCopiesUnreadableError);
    expect(err.message).toMatch(/stopped before anything was switched/);
    expect(err.message).toMatch(/still where it was/);
    expect(err.message).toMatch(/no old copy is listed for deletion/);
    expect(err.message).not.toContain(tmp);
    // Nothing switched: the library is where it was, unchanged; the registry and the list are as before.
    expect(await hashes(lib.root, notLock)).toEqual(before);
    expect(await listLibraries(mkDeps())).toEqual(regBefore);
    expect((await stat(join(cfgDir, "pending-old-copies.json"))).isDirectory()).toBe(true);
    expect(await readdir(join(cfgDir, "old-copies")).catch(() => [])).toEqual([]);
  });
});

describe("FR-755 (R578): finishMoveAt finishes only this computer's own unfinished move, at its own new place", () => {
  /** A whole-library move whose switch stopped after `step` (the process died there; its lock went with it). */
  async function stoppedAfter(step: "mark-old" | "register" | "close-source" | "audit-move") {
    const f = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = step;
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    return { ...f, dest };
  }
  const journalOf = async (dest: string) => JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8"));

  for (const step of ["mark-old", "register", "close-source", "audit-move"] as const) {
    it(`a switch stopped after "${step}" is finished: the new place opens read-write, the old copy is marked, no lock is left`, async () => {
      const { lib, a, b, dest } = await stoppedAfter(step);
      const res = await finishMoveAt(dest, mkDeps());
      expect(res?.verified).toBe(true);
      expect(await readdir(dest)).not.toContain(".move-journal.json");
      expect(await readdir(dest)).not.toContain(".lock");
      expect(await readdir(lib.root)).not.toContain(".lock");
      for (const fo of [a.folder, b.folder]) expect((await auditOf(dest, fo)).filter((e) => e.action === "library.move")).toHaveLength(1);
      expect((await listLibraries(mkDeps())).find((e) => e.libraryId === lib.id)!.lastKnownPaths[0]).toBe(dest);
      expect(await listUnfinishedMoves(mkDeps())).toEqual([]);
      const d = await openLibrary(dest, mkDeps());
      expect(d.mode).toBe("read-write");
      await d.close();
      expect((await openLibrary(lib.root, mkDeps())).readOnlyReason).toBe("moved");
    });
  }

  for (const by of ["real path", "link"] as const) {
    it(`R583 M1: a move to a place reached through a symbolic link is recognised by what the folder is: opened by its ${by}, it finishes`, async () => {
      const f = await fixture();
      await mkdir(join(tmp, "Real"));
      await symlink(join(tmp, "Real"), join(tmp, "Link"));
      const linked = join(tmp, "Link", "Lib");
      moveSeams.crashAfter = "close-source";
      await expect(executeMove(f.lib, linked, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      const opened = by === "link" ? linked : join(await realpath(join(tmp, "Real")), "Lib");
      expect((await finishMoveAt(opened, mkDeps()))?.verified).toBe(true);
      expect(await readdir(join(tmp, "Real", "Lib"))).not.toContain(".move-journal.json");
    });
  }

  it("R583 M2: after a failure at the journal's removal (the record already complete) the old copy says its move has not finished, and it cannot be deleted until the move is finished", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.fail = { at: "unlink" };
    await expect(executeMove(lib, dest, { deps: mkDeps(), env })).rejects.toMatchObject({ code: "ENOSPC" });
    await lib.close();
    expect((await openLibrary(lib.root, mkDeps())).movedTo).toEqual({ newRoot: dest, unfinished: true });
    const before = await hashes(lib.root);
    await expect(deleteOldCopy(lib.root, { confirm: true }, { deps: mkDeps() })).rejects.toMatchObject({
      code: "move-unfinished",
      message: "The move of this library has not finished, so its old copy cannot be deleted yet. Open the library at its new place first; the move is finished then.",
    });
    expect(await hashes(lib.root)).toEqual(before);
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect((await openLibrary(lib.root, mkDeps())).movedTo).toEqual({ newRoot: dest, unfinished: false });
    expect((await deleteOldCopy(lib.root, { confirm: true }, { deps: mkDeps() })).filesDeleted).toBeGreaterThan(0);
  });

  it("nothing to finish (no journal): undefined, nothing written", async () => {
    const { lib } = await fixture();
    await lib.close();
    const before = await hashes(lib.root);
    expect(await finishMoveAt(lib.root, mkDeps())).toBeUndefined();
    expect(await hashes(lib.root)).toEqual(before);
  });

  it("a copy made by hand of the new place, with its journal, is not finished (not the record's place); completeMove refuses it too", async () => {
    const { lib, dest } = await stoppedAfter("close-source");
    const copy = join(tmp, "Copy");
    await mkdir(copy);
    for (const rel of await walkFiles(dest)) {
      await mkdir(join(copy, rel, ".."), { recursive: true });
      await writeFile(join(copy, rel), await readFile(join(dest, rel)));
    }
    const [copyBefore, destBefore, oldBefore] = [await hashes(copy), await hashes(dest), await hashes(lib.root)];
    const regBefore = await listLibraries(mkDeps());
    expect(await finishMoveAt(copy, mkDeps())).toBeUndefined();
    await expect(completeMove(copy, mkDeps(), env)).rejects.toMatchObject({ code: "nothing-to-complete" });
    expect(await hashes(copy)).toEqual(copyBefore);
    expect(await hashes(dest)).toEqual(destBefore);
    expect(await hashes(lib.root)).toEqual(oldBefore);
    expect(await listLibraries(mkDeps())).toEqual(regBefore);
  });

  it("a move this computer has no record of (brought from another computer) is not finished", async () => {
    const { dest } = await stoppedAfter("close-source");
    const before = await hashes(dest);
    const other = { ...mkDeps(), appConfigDir: join(tmp, "other-config"), deviceId: "dev-B" };
    expect(await finishMoveAt(dest, other)).toBeUndefined();
    expect(await hashes(dest)).toEqual(before);
  });

  it("an old copy not yet marked (the switch stopped before it) is not finished: it is still the library", async () => {
    const { lib, dest } = await stoppedAfter("mark-old");
    const j = await journalOf(dest);
    j.switch.done = [];
    await writeFile(join(dest, ".move-journal.json"), JSON.stringify(j));
    await rm(join(lib.root, "MOVED.json"));
    const [destBefore, oldBefore] = [await hashes(dest), await hashes(lib.root)];
    expect(await finishMoveAt(dest, mkDeps())).toBeUndefined();
    expect(await hashes(dest)).toEqual(destBefore);
    expect(await hashes(lib.root)).toEqual(oldBefore);
  });

  it("an old copy marked but not yet recorded as marked: marked again only under its own lock; held by another computer, nothing is written", async () => {
    const { lib, dest } = await stoppedAfter("mark-old");
    const j = await journalOf(dest);
    j.switch.done = [];
    await writeFile(join(dest, ".move-journal.json"), JSON.stringify(j));
    const other = { ...mkDeps(), deviceId: "dev-B", hostname: "host-B", pid: 4242 };
    expect((await acquireLock(lib.root, other)).acquired).toBe(true);
    const [destBefore, oldBefore] = [await hashes(dest), await hashes(lib.root)];
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ code: "old-copy-in-use" });
    const destAfter = await hashes(dest);
    expect([...new Set([...Object.keys(destAfter), ...Object.keys(destBefore)])].filter((k) => destAfter[k] !== destBefore[k])).toEqual([]);
    expect(await hashes(lib.root)).toEqual(oldBefore);
    await releaseLock(lib.root, other);
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect(await readdir(lib.root)).not.toContain(".lock");
    expect((await openLibrary(dest, mkDeps())).mode).toBe("read-write");
  });

  it("the new place held by another computer: refused, nothing written", async () => {
    const { lib, dest } = await stoppedAfter("close-source");
    const other = { ...mkDeps(), deviceId: "dev-B", hostname: "host-B", pid: 4242 };
    expect((await acquireLock(dest, other)).acquired).toBe(true);
    const [destBefore, oldBefore] = [await hashes(dest), await hashes(lib.root)];
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ code: "in-use" });
    expect(await hashes(dest)).toEqual(destBefore);
    expect(await hashes(lib.root)).toEqual(oldBefore);
  });

  it("a step that fails while finishing (no room) leaves the journal as it was, or advanced only by the steps that completed", async () => {
    const { lib, dest } = await stoppedAfter("close-source");
    const [destBefore, oldBefore] = [await hashes(dest, notLock), await hashes(lib.root)];
    moveSeams.fail = { at: "mark-complete" };
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ code: "ENOSPC" });
    expect(await hashes(lib.root)).toEqual(oldBefore);
    // audit-move completed and is recorded (the journal, the moved projects' audit logs and the new place's entry in
    // library.json's location history, which every read-write opening there writes, advanced); nothing else changed.
    const j = await journalOf(dest);
    expect(j.switch.done).toEqual(["mark-old", "close-source", "register", "audit-move"]);
    const after = await hashes(dest, notLock);
    const changed = [...new Set([...Object.keys(after), ...Object.keys(destBefore)])].filter((k) => destBefore[k] !== after[k]);
    expect(changed.filter((k) => !(k === ".move-journal.json" || k === "library.json" || /\/audit\//u.test(k)))).toEqual([]);
    expect(await readdir(dest)).not.toContain(".lock");
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
  });
});

describe("FR-755 (R583): split moves, the check before finishing, and what cannot be finished", () => {
  /** A library with projects A and B (moved) and C (kept); `dest` is where A and B go. */
  async function splitFixture() {
    const f = await fixture();
    const c = (await f.repo.createProject({ name: "C", governanceYaml: CLOUD_OK_GOV, encryption: { enabled: false } })).project;
    await f.repo.createSource(c.id, draft("Sea"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    return { ...f, c: { id: c.id, folder: c.folder }, dest: join(tmp, "Dest") };
  }
  const moveSplit = (f: Awaited<ReturnType<typeof splitFixture>>) => executeMove(f.lib, f.dest, { deps: mkDeps(), env, excludeProjectIds: [f.c.id] });
  const marked = async (root: string, folder: string) => (await readdir(join(root, folder))).includes("MOVED.json");

  async function assertSplitFinished(f: Awaited<ReturnType<typeof splitFixture>>) {
    expect(await readdir(f.dest)).not.toContain(".move-journal.json");
    const d = await openLibrary(f.dest, mkDeps());
    expect([d.mode, d.id]).toEqual(["read-write", f.lib.id]);
    await d.close();
    const rest = await openLibrary(f.lib.root, mkDeps());
    expect(rest.mode).toBe("read-write");
    expect(rest.id).not.toBe(f.lib.id);
    await rest.close();
    expect(await marked(f.lib.root, f.a.folder)).toBe(true);
    expect(await marked(f.lib.root, f.b.folder)).toBe(true);
    expect(await marked(f.lib.root, f.c.folder)).toBe(false);
    expect(await readdir(f.lib.root)).not.toContain(".lock");
  }

  it("FR-655 (WB2 M5): finished at the next opening, every mark holds what was moved, also of a project changed in the old library since", async () => {
    const f = await splitFixture();
    moveSeams.fail = { at: "split-mark", afterFolders: 1 };
    await expect(moveSplit(f)).rejects.toMatchObject({ code: "ENOSPC" });
    await f.lib.close();
    const folders = [f.a.folder, f.b.folder];
    const moved = await Promise.all(folders.map(async (x) => createHash("sha256").update(await readFile(join(f.dest, x, "project.json"))).digest("hex")));
    // The project already marked is changed by hand meanwhile: the finishing must not hide that change.
    await writeFile(join(f.lib.root, f.a.folder, "project.json"), "{}");
    expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
    expect(await Promise.all(folders.map(async (x) => (JSON.parse(await readFile(join(f.lib.root, x, "MOVED.json"), "utf8")) as { projectSha256?: string }).projectSha256))).toEqual(moved);
    expect(await Promise.all(folders.map((x) => projectMovedAway(f.lib.root, basename(x))))).toEqual([false, true]);
  });

  for (const n of [1, 2]) {
    it(`I1: a split whose marking stopped after ${n === 1 ? "the first" : "the last"} moved project is recognised and finished at the new place; the kept project is untouched`, async () => {
      const f = await splitFixture();
      moveSeams.fail = { at: "split-mark", afterFolders: n };
      await expect(moveSplit(f)).rejects.toMatchObject({ code: "ENOSPC" });
      await f.lib.close();
      expect(await oldCopyMarkedFor(f.dest, f.lib.root, mkDeps())).toBe(true);
      const keptBefore = await hashes(join(f.lib.root, f.c.folder), (rel) => /^audit\//u.test(rel));
      expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
      await assertSplitFinished(f);
      expect(await hashes(join(f.lib.root, f.c.folder), (rel) => /^audit\//u.test(rel))).toEqual(keptBefore);
    });
  }

  it("I1: a split whose journal's write failed after the marking is finished at the new place", async () => {
    const f = await splitFixture();
    moveSeams.fail = { at: "journal", after: "mark-old" };
    await expect(moveSplit(f)).rejects.toMatchObject({ code: "ENOSPC" });
    await f.lib.close();
    expect(await oldCopyMarkedFor(f.dest, f.lib.root, mkDeps())).toBe(true);
    expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
    await assertSplitFinished(f);
  });

  it("I1: nothing marked yet: not marked, and not finished", async () => {
    const f = await splitFixture();
    moveSeams.fail = { at: "split-mark", afterFolders: 1 };
    await expect(moveSplit(f)).rejects.toMatchObject({ code: "ENOSPC" });
    await f.lib.close();
    await rm(join(f.lib.root, f.a.folder, "MOVED.json"));
    expect(await oldCopyMarkedFor(f.dest, f.lib.root, mkDeps())).toBe(false);
    expect(await finishMoveAt(f.dest, mkDeps())).toBeUndefined();
  });

  it("I1: a split marked part-way whose not-yet-marked project was changed in the library it came from is not finished; nothing is written", async () => {
    const f = await splitFixture();
    moveSeams.fail = { at: "split-mark", afterFolders: 1 };
    await expect(moveSplit(f)).rejects.toMatchObject({ code: "ENOSPC" });
    await f.lib.close();
    const late = (await readdir(join(f.lib.root, f.b.folder, "audit")))[0]!;
    await writeFile(join(f.lib.root, f.b.folder, "audit", late), (await readFile(join(f.lib.root, f.b.folder, "audit", late), "utf8")) + "{}\n");
    const [oldAt, destAt] = [await hashes(f.lib.root), await hashes(f.dest)];
    await expect(finishMoveAt(f.dest, mkDeps())).rejects.toMatchObject({ kind: "source-changed" });
    expect(await hashes(f.lib.root)).toEqual(oldAt);
    expect(await hashes(f.dest)).toEqual(destAt);
  });

  // FR-1188 (5, 6, 8): what a stopped split's finishing compares in the projects this move has not marked yet.
  const markPath = (f: Awaited<ReturnType<typeof splitFixture>>, folder: string) => join(f.lib.root, folder, "MOVED.json");
  /** A split of A and B stopped after A's mark; the old library stays open here unless `close`. */
  async function halfMarked(f: Awaited<ReturnType<typeof splitFixture>>, close = true) {
    moveSeams.fail = { at: "split-mark", afterFolders: 1 };
    await expect(moveSplit(f)).rejects.toMatchObject({ code: "ENOSPC" });
    if (close) await f.lib.close();
    return f;
  }
  /** The finishing refuses with the words for work done at the old place, and nothing is written on either side. */
  async function refusedAsChanged(f: Awaited<ReturnType<typeof splitFixture>>) {
    const was = [await hashes(f.lib.root), await hashes(f.dest)];
    await expect(finishMoveAt(f.dest, mkDeps())).rejects.toMatchObject({ kind: "source-changed", detail: { oldRoot: f.lib.root } });
    expect([await hashes(f.lib.root), await hashes(f.dest)]).toEqual(was);
  }
  /** A mark of this library left in `folder` by an earlier move; the project was worked in since, so it is living. */
  const earlierMark = (f: Awaited<ReturnType<typeof splitFixture>>, folder: string, over: Record<string, unknown> = {}) =>
    writeFile(markPath(f, folder), JSON.stringify({ libraryId: f.lib.id, movedAt: "2026-01-01T00:00:00.000Z", toHint: "host-A:Before", moveId: newId(), projectSha256: "0".repeat(64), ...over }));

  for (const [what, lay] of [
    ["a file at the project's top", (dir: string) => writeFile(join(dir, "by-hand.txt"), "mine")],
    ["a file in a new folder", async (dir: string) => void (await mkdir(join(dir, "Laid", "deep"), { recursive: true }), await writeFile(join(dir, "Laid", "deep", "by-hand.txt"), "mine"))],
    ["a link", (dir: string) => symlink("project.json", join(dir, "link.json"))],
    ["a file whose name only begins like the mark's", (dir: string) => writeFile(join(dir, "MOVED.json.txt"), "mine")],
  ] as const) {
    it(`FR-1188 (5): ${what}, laid by hand into the project not marked yet, does not stay behind silently: refused at the opening and at the move asked again; taken away, the split ends`, async () => {
      const f = await halfMarked(await splitFixture());
      const dir = join(f.lib.root, f.b.folder);
      const before = await readdir(dir);
      await lay(dir);
      await refusedAsChanged(f);
      const again = await openLibrary(f.lib.root, mkDeps());
      await expect(executeMove(again, f.dest, { deps: mkDeps(), env, excludeProjectIds: [f.c.id] })).rejects.toBeInstanceOf(MoveVerificationError);
      await again.close();
      expect(await marked(f.lib.root, f.b.folder)).toBe(false);
      for (const n of await readdir(dir)) if (!before.includes(n)) await rm(join(dir, n), { recursive: true });
      expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
      await assertSplitFinished(f);
    });
  }

  it("FR-1188 (5): the Finder's own files, an empty folder and what a cut-off writing of the mark left are no work: the split ends", async () => {
    const f = await halfMarked(await splitFixture());
    const dir = join(f.lib.root, f.b.folder);
    await writeFile(join(dir, ".DS_Store"), "finder");
    await writeFile(join(dir, "._.DS_Store"), "finder");
    await writeFile(join(dir, "Sources", ".DS_Store"), "finder");
    await mkdir(join(dir, "Empty"));
    await writeFile(join(dir, "MOVED.json.tmp-0123456789abcdef"), "{");
    expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
    await assertSplitFinished(f);
  });

  for (const [what, work] of [["", false], [", with work done there first", true]] as const) {
    it(`FR-1188 (6): another computer has split a project not marked yet out of the old library since${what}: the split ends, the later mark stays, also when the finishing is cut`, async () => {
      const f = await halfMarked(await splitFixture());
      const other: Deps = { ...mkDeps(), deviceId: "dev-B", hostname: "host-B", appConfigDir: join(tmp, "config-b") };
      now = new Date(now.getTime() + 60_000);
      const there = await openLibrary(f.lib.root, other);
      expect(there.mode).toBe("read-write");
      if (work) await writeFile(join(f.lib.root, f.b.folder, "by-hand.txt"), "mine");
      const second = join(tmp, "Dest2");
      expect((await executeMove(there, second, { deps: other, env, excludeProjectIds: [f.c.id] })).verified).toBe(true);
      const mark = await readFile(markPath(f, f.b.folder), "utf8");
      moveSeams.crashAfter = "mark-old";
      await expect(finishMoveAt(f.dest, mkDeps())).rejects.toBeInstanceOf(SimulatedMoveCrash);
      expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
      expect(await readFile(markPath(f, f.b.folder), "utf8")).toBe(mark);
      if (work) expect(await readFile(join(second, f.b.folder, "by-hand.txt"), "utf8")).toBe("mine");
      const at = await openLibrary(f.dest, mkDeps());
      expect(at.mode).toBe("read-write");
      await at.close();
    });
  }

  it("FR-1188 (6): a later mark in a project that is worked in again does not hide that work", async () => {
    const f = await halfMarked(await splitFixture());
    await writeFile(join(f.lib.root, f.b.folder, "by-hand.txt"), "mine");
    await earlierMark(f, f.b.folder, { movedAt: new Date(now.getTime() + 60_000).toISOString() });
    await refusedAsChanged(f);
  });

  it("FR-1188 (6): an earlier move's mark that still fits the project does not hide work laid there", async () => {
    const f = await halfMarked(await splitFixture());
    await writeFile(join(f.lib.root, f.b.folder, "by-hand.txt"), "mine");
    const projectSha256 = createHash("sha256").update(await readFile(join(f.lib.root, f.b.folder, "project.json"))).digest("hex");
    await earlierMark(f, f.b.folder, { projectSha256 });
    await refusedAsChanged(f);
  });

  it("FR-1188 (6): a move of the whole library that an older version marked, by a clock set back since, still ends (green before too)", async () => {
    const f = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.fail = { at: "journal", after: "mark-old" };
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toMatchObject({ code: "ENOSPC" });
    await f.lib.close();
    const { moveId: _, ...mark } = JSON.parse(await readFile(join(f.lib.root, "MOVED.json"), "utf8"));
    await writeFile(join(f.lib.root, "MOVED.json"), JSON.stringify({ ...mark, movedAt: new Date(Date.parse(mark.movedAt) - 2000).toISOString() }));
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
  });

  it("FR-1188 (5): the Finder's own file that was copied with the project, rewritten or taken away since, is no work: the split ends", async () => {
    const f = await splitFixture();
    const dir = join(f.lib.root, f.b.folder);
    for (const d of [dir, join(dir, "Sources")]) await writeFile(join(d, ".DS_Store"), "one");
    await halfMarked(f);
    await writeFile(join(dir, ".DS_Store"), "two");
    await rm(join(dir, "Sources", ".DS_Store"));
    expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
    await assertSplitFinished(f);
  });

  for (const code of ["EACCES", "EPERM"]) {
    it(`FR-1188 (5): a folder laid into the project not marked yet that may not be read (${code}) is work done there, not a new place that cannot be written to; taken away, the split ends`, async () => {
      const f = await halfMarked(await splitFixture());
      const laid = join(f.lib.root, f.b.folder, "Laid");
      await mkdir(laid);
      moveSeams.beforeReaddir = async (dir) => {
        if (dir === laid) throw Object.assign(new Error(`${code}: simulated`), { code });
      };
      try {
        await refusedAsChanged(f);
      } finally {
        moveSeams.beforeReaddir = undefined;
      }
      expect(await marked(f.lib.root, f.b.folder)).toBe(false);
      await rm(laid, { recursive: true });
      expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
      await assertSplitFinished(f);
    });
  }

  it("FR-1188 (5): a drive that fails while the project not marked yet is looked at is not called work done there (green before too)", async () => {
    const f = await halfMarked(await splitFixture());
    moveSeams.beforeReaddir = async () => {
      throw Object.assign(new Error("EIO: simulated"), { code: "EIO" });
    };
    try {
      await expect(finishMoveAt(f.dest, mkDeps())).rejects.toMatchObject({ code: "EIO" });
    } finally {
      moveSeams.beforeReaddir = undefined;
    }
  });

  it("FR-1188 (5): a file the synced folder delivers after the comparison, before the marks, is seen too: refused in the same words, no mark written", async () => {
    const f = await halfMarked(await splitFixture());
    const dir = join(f.lib.root, f.b.folder);
    const was = await hashes(f.lib.root);
    moveSeams.afterReaddir = async (d) => {
      if (d !== dir) return;
      moveSeams.afterReaddir = undefined; // the first look has listed the folder without it
      await writeFile(join(dir, "late.txt"), "mine");
    };
    try {
      await expect(finishMoveAt(f.dest, mkDeps())).rejects.toMatchObject({ kind: "source-changed", detail: { oldRoot: f.lib.root } });
    } finally {
      moveSeams.afterReaddir = undefined;
    }
    await refusedAsChanged(f);
    await rm(join(dir, "late.txt"));
    expect(await hashes(f.lib.root)).toEqual(was);
    expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
    await assertSplitFinished(f);
  });

  for (const [what, change] of [
    ["a file laid", (dir: string) => writeFile(join(dir, "by-hand.txt"), "mine")],
    ["a copied file changed", (dir: string) => appendFile(join(dir, "project.json"), "\n")],
  ] as const) {
    it(`FR-1188 (5): three projects moved, stopped after the first mark: ${what} in the last one is seen`, async () => {
      const f = await splitFixture();
      const d = (await f.repo.createProject({ name: "D", governanceYaml: CLOUD_OK_GOV, encryption: { enabled: false } })).project;
      await halfMarked(f);
      expect(await Promise.all([f.a, f.b, d].map((p) => marked(f.lib.root, p.folder)))).toEqual([true, false, false]);
      await change(join(f.lib.root, d.folder));
      await refusedAsChanged(f);
    });
  }

  it("FR-1188 (5): a file laid into the project that stays, or into the one marked already, does not stop the split", async () => {
    const f = await halfMarked(await splitFixture());
    for (const p of [f.a, f.c]) await writeFile(join(f.lib.root, p.folder, "by-hand.txt"), "mine");
    expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
    await assertSplitFinished(f);
  });

  for (const [which, over] of [
    ["with its move's id", {}],
    ["without an id, as older versions wrote it", { moveId: undefined }],
    ["without an id, to a folder of the same name", { moveId: undefined, toHint: "host-A:Dest" }],
  ] as const) {
    it(`FR-1188 (6): an earlier move's mark ${which} does not make a project count as marked: work done there is seen; without any, the split ends with its own mark`, async () => {
      const f = await splitFixture();
      await earlierMark(f, f.b.folder, over);
      await halfMarked(f);
      const own = join(f.lib.root, f.b.folder, "project.json");
      const was = await readFile(own);
      await writeFile(own, `${was.toString("utf8")}\n`);
      await refusedAsChanged(f);
      await writeFile(own, was);
      expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
      const ids = await Promise.all([f.a, f.b].map(async (p) => JSON.parse(await readFile(markPath(f, p.folder), "utf8")).moveId));
      expect(ids[1]).toBe(ids[0]);
      await assertSplitFinished(f);
    });

    it(`FR-1188 (6): an earlier move's mark ${which} in a project to be moved, the split stopped before its first own mark: the old library is still the library`, async () => {
      const f = await splitFixture();
      await earlierMark(f, f.b.folder, over);
      moveSeams.crashAfter = "switching-journal";
      await expect(moveSplit(f)).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      expect(await finishMoveAt(f.dest, mkDeps())).toBeUndefined();
      const old = await openLibrary(f.lib.root, mkDeps());
      expect(old.mode).toBe("read-write");
      await old.close();
    });

    it(`FR-1188 (6): the split's own mark, recorded as made, replaced by an earlier move's ${which}: it is no longer there, and the split is not finished`, async () => {
      const f = await splitFixture();
      moveSeams.crashAfter = "mark-old";
      await expect(moveSplit(f)).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      await earlierMark(f, f.b.folder, over);
      await expect(finishMoveAt(f.dest, mkDeps())).rejects.toMatchObject({ kind: "mark-missing" });
    });
  }

  for (const cut of ["half", "mark-old"] as const) {
    it(`FR-1188 (6): this split's own marks as older versions wrote them (no id) still count (green before too), cut at "${cut}": what was changed in the marked project does not stop it, and the old library is read-only`, async () => {
      const f = await splitFixture();
      if (cut === "half") await halfMarked(f);
      else {
        moveSeams.crashAfter = "mark-old";
        await expect(moveSplit(f)).rejects.toBeInstanceOf(SimulatedMoveCrash);
        await f.lib.close();
      }
      for (const p of cut === "half" ? [f.a] : [f.a, f.b]) {
        const { libraryId, movedAt, toHint } = JSON.parse(await readFile(markPath(f, p.folder), "utf8"));
        await writeFile(markPath(f, p.folder), JSON.stringify({ libraryId, movedAt, toHint }));
      }
      await writeFile(join(f.lib.root, f.a.folder, "by-hand.txt"), "mine");
      if (cut === "half") {
        const old = await openLibrary(f.lib.root, mkDeps());
        expect([old.mode, old.readOnlyReason]).toEqual(["read-only", "moved"]);
        await old.close();
      }
      expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
      await assertSplitFinished(f);
    });
  }

  it("FR-1188 (6): this split's own mark without an id and without a time that can be read still counts (green before too)", async () => {
    const f = await halfMarked(await splitFixture());
    await writeFile(markPath(f, f.a.folder), JSON.stringify({ libraryId: f.lib.id, movedAt: "?", toHint: "host-A:Dest" }));
    const old = await openLibrary(f.lib.root, mkDeps());
    expect([old.mode, old.readOnlyReason]).toEqual(["read-only", "moved"]);
    await old.close();
    expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
    await assertSplitFinished(f);
  });

  it("FR-1188 (8): the library still open for writing here after the split stopped: the move asked again compares too; what was saved since is not left behind", async () => {
    const f = await halfMarked(await splitFixture(), false);
    expect(f.lib.mode).toBe("read-write");
    await f.repo.createSource(f.b.id, draft("Late"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    const was = [await hashes(f.lib.root), await hashes(f.dest)];
    await expect(moveSplit(f)).rejects.toBeInstanceOf(MoveVerificationError);
    expect([await hashes(f.lib.root), await hashes(f.dest)]).toEqual(was);
    expect([f.lib.mode, isClosed(f.lib), await marked(f.lib.root, f.b.folder)]).toEqual(["read-write", false, false]);
    await f.lib.close();
    await expect(finishMoveAt(f.dest, mkDeps())).rejects.toMatchObject({ name: "MoveFinishRefusedError" });
  });

  // The library open since before the marks still takes work in a project already marked.
  for (const [where, fail] of [
    ["after the first mark", { at: "split-mark", afterFolders: 1 }],
    ["with every project marked, before the journal said so", { at: "journal", after: "mark-old" }],
    ["with every project marked and the journal saying so", { at: "journal", after: "register" }],
  ] as const) {
    it(`FR-1188 (8): the library still open for writing here, the split stopped ${where}: a source saved in a marked project is not left behind; with nothing saved the move asked again ends`, async () => {
      for (const save of [true, false]) {
        const f = await splitFixture();
        moveSeams.fail = { ...fail };
        await expect(moveSplit(f)).rejects.toMatchObject({ code: "ENOSPC" });
        expect([f.lib.mode, isClosed(f.lib), await marked(f.lib.root, f.a.folder)]).toEqual(["read-write", false, true]);
        if (save) {
          await f.repo.createSource(f.a.id, draft("LateInA"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
          const was = [await hashes(f.lib.root), await hashes(f.dest)];
          await expect(moveSplit(f)).rejects.toBeInstanceOf(MoveVerificationError);
          expect([await hashes(f.lib.root), await hashes(f.dest)]).toEqual(was);
          await f.lib.close();
          await rm(f.lib.root, { recursive: true });
          await rm(f.dest, { recursive: true });
        } else {
          expect((await moveSplit(f)).verified).toBe(true);
          await assertSplitFinished(f);
        }
      }
    });
  }

  it("FR-1188 (8): the library still open for writing here, a project taken by a second split that stopped too: a source saved in it since is not left behind", async () => {
    const f = await halfMarked(await splitFixture(), false);
    now = new Date(now.getTime() + 60_000);
    moveSeams.fail = { at: "split-mark", afterFolders: 1 };
    await expect(executeMove(f.lib, join(tmp, "Dest2"), { deps: mkDeps(), env, excludeProjectIds: [f.c.id] })).rejects.toMatchObject({ code: "ENOSPC" });
    expect([f.lib.mode, isClosed(f.lib), await marked(f.lib.root, f.b.folder)]).toEqual(["read-write", false, true]);
    await f.repo.createSource(f.b.id, draft("Late"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    const was = [await hashes(f.lib.root), await hashes(f.dest)];
    await expect(moveSplit(f)).rejects.toBeInstanceOf(MoveVerificationError);
    expect([await hashes(f.lib.root), await hashes(f.dest)]).toEqual(was);
    await f.lib.close();
  });

  it("FR-1188 (8): the same with nothing changed since: the move asked again ends", async () => {
    const f = await halfMarked(await splitFixture(), false);
    expect((await moveSplit(f)).verified).toBe(true);
    await assertSplitFinished(f);
  });

  async function stopped() {
    const f = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "close-source";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    return { ...f, dest };
  }
  const aPdf = async (root: string, folder: string) => (await walkFiles(join(root, folder))).find((r) => r.endsWith(".pdf"))!;

  it("M5: a file removed by hand at the new place: not finished, the count said, the old copy whole; nothing written", async () => {
    const { lib, a, dest } = await stopped();
    await rm(join(dest, a.folder, await aPdf(dest, a.folder)));
    const [oldAt, destAt] = [await hashes(lib.root), await hashes(dest)];
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1, oldRoot: lib.root, oldWhole: true } });
    expect(await hashes(lib.root)).toEqual(oldAt);
    expect(await hashes(dest)).toEqual(destAt);
  });

  it("M5: a file changed at the new place, and one at the old copy too: not finished, the old copy not called whole", async () => {
    const { lib, a, dest } = await stopped();
    const rel = await aPdf(dest, a.folder);
    await writeFile(join(dest, a.folder, rel), "changed");
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1, oldWhole: true } });
    await writeFile(join(lib.root, a.folder, rel), "changed too");
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1, oldWhole: false } });
  });

  // FR-1143: the Finder's own files, copied with the folder they lie in, are in the move's record; macOS rewrites them
  // whenever the folder is looked at, which may not hold the finishing back.
  /** A move of the whole library stopped after the copy, with `names` laid into project A and its Sources before it. */
  async function stoppedWithFinderFiles(names: string[] = [".DS_Store"]) {
    const f = await fixture();
    const dirs = [join(f.lib.root, f.a.folder), join(f.lib.root, f.a.folder, "Sources")];
    for (const d of dirs) for (const n of names) await writeFile(join(d, n), "one");
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "close-source";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    for (const n of names) expect(await readFile(join(dest, f.a.folder, "Sources", n), "utf8")).toBe("one");
    return { ...f, dest };
  }

  it("FR-1143: a .DS_Store copied with a project, rewritten at the new place, and one taken away there: the move finishes; neither is touched", async () => {
    const { lib, a, dest } = await stoppedWithFinderFiles();
    await writeFile(join(dest, a.folder, ".DS_Store"), "two");
    await rm(join(dest, a.folder, "Sources", ".DS_Store"));
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect(await readFile(join(dest, a.folder, ".DS_Store"), "utf8")).toBe("two");
    expect(await readdir(join(dest, a.folder, "Sources"))).not.toContain(".DS_Store");
    for (const d of [a.folder, join(a.folder, "Sources")]) expect(await readFile(join(lib.root, d, ".DS_Store"), "utf8")).toBe("one");
    const at = await openLibrary(dest, mkDeps());
    expect(at.mode).toBe("read-write");
    await at.close();
  });

  it("FR-1143: the same with the companion ._.DS_Store and with .localized (emptied, rewritten, taken away)", async () => {
    const { a, dest } = await stoppedWithFinderFiles(["._.DS_Store", ".localized", "._.localized"]);
    await writeFile(join(dest, a.folder, "._.DS_Store"), "two");
    await writeFile(join(dest, a.folder, ".localized"), "");
    await rm(join(dest, a.folder, "._.localized"));
    await rm(join(dest, a.folder, "Sources", "._.DS_Store"));
    await writeFile(join(dest, a.folder, "Sources", ".localized"), "two");
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
  });

  it("FR-1143: a split cut half way, a .DS_Store rewritten under a moved project at the new place: the split ends", async () => {
    const f = await splitFixture();
    for (const folder of [f.a.folder, f.b.folder]) await writeFile(join(f.lib.root, folder, ".DS_Store"), "one");
    await halfMarked(f);
    await writeFile(join(f.dest, f.a.folder, ".DS_Store"), "two");
    await rm(join(f.dest, f.b.folder, ".DS_Store"));
    expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
    await assertSplitFinished(f);
  });

  it("FR-1143: the count names what really differs: a .DS_Store rewritten and a PDF changed at the new place is 1 file, not finished; nothing written", async () => {
    const { lib, a, dest } = await stoppedWithFinderFiles();
    await writeFile(join(dest, a.folder, ".DS_Store"), "two");
    await writeFile(join(dest, a.folder, await aPdf(dest, a.folder)), "changed");
    const [oldAt, destAt] = [await hashes(lib.root), await hashes(dest)];
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1, oldRoot: lib.root, oldWhole: true } });
    expect(await hashes(lib.root)).toEqual(oldAt);
    expect(await hashes(dest)).toEqual(destAt);
  });

  it("FR-1143: a link or a folder named .DS_Store at the new place, and a file whose name only ends so, still differ (green before too)", async () => {
    const f = await fixture();
    await writeFile(join(f.lib.root, f.a.folder, ".DS_Store"), "one");
    await writeFile(join(f.lib.root, f.a.folder, "x.DS_Store"), "one");
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "close-source";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    const at = join(dest, f.a.folder, ".DS_Store");
    await rm(at);
    await symlink("project.json", at);
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1 } });
    await rm(at);
    await mkdir(at);
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1 } });
    await rm(at, { recursive: true });
    await writeFile(at, "one");
    await writeFile(join(dest, f.a.folder, "x.DS_Store"), "two");
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1 } });
    await writeFile(join(dest, f.a.folder, "x.DS_Store"), "one");
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
  });

  it("FR-1143: a .DS_Store whose folder has become a file is not merely absent: it counts with the folder's other files (green before too)", async () => {
    const f = await fixture();
    const held = dirname(await aPdf(f.lib.root, f.a.folder));
    expect(held.split("/").length).toBeGreaterThan(1);
    await writeFile(join(f.lib.root, f.a.folder, held, ".DS_Store"), "one");
    const inFolder = (await walkFiles(join(f.lib.root, f.a.folder, held))).length;
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "close-source";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    await rm(join(dest, f.a.folder, held), { recursive: true });
    await writeFile(join(dest, f.a.folder, held), "no folder");
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: inFolder } });
  });

  it("FR-1143: a .DS_Store rewritten at the old place alone leaves the old copy whole; a PDF changed there too does not", async () => {
    const { lib, a, dest } = await stoppedWithFinderFiles();
    const rel = await aPdf(dest, a.folder);
    await writeFile(join(dest, a.folder, rel), "changed");
    await writeFile(join(lib.root, a.folder, ".DS_Store"), "two");
    await rm(join(lib.root, a.folder, "Sources", ".DS_Store"));
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1, oldWhole: true } });
    await writeFile(join(lib.root, a.folder, rel), "changed too");
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1, oldWhole: false } });
  });

  it("FR-1143: a link, then a folder, named .DS_Store at the old place: the old copy is not called whole (green before too)", async () => {
    const { lib, a, dest } = await stoppedWithFinderFiles();
    await writeFile(join(dest, a.folder, await aPdf(dest, a.folder)), "changed");
    const at = join(lib.root, a.folder, ".DS_Store");
    await rm(at);
    await symlink("project.json", at);
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1, oldWhole: false } });
    await rm(at);
    await mkdir(at);
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1, oldWhole: false } });
    await rm(at, { recursive: true });
    await writeFile(at, "two");
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1, oldWhole: true } });
  });

  it("FR-1143: a file inside a folder named .DS_Store, and a file named .ds_store, are a person's files: changed, they differ (green before too)", async () => {
    const f = await fixture();
    await mkdir(join(f.lib.root, f.a.folder, ".DS_Store"));
    await writeFile(join(f.lib.root, f.a.folder, ".DS_Store", "note.txt"), "one");
    await writeFile(join(f.lib.root, f.a.folder, "Sources", ".ds_store"), "one");
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "close-source";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    await writeFile(join(dest, f.a.folder, ".DS_Store", "note.txt"), "two");
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1 } });
    await writeFile(join(dest, f.a.folder, ".DS_Store", "note.txt"), "one");
    await writeFile(join(dest, f.a.folder, "Sources", ".ds_store"), "two");
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1 } });
    await writeFile(join(dest, f.a.folder, "Sources", ".ds_store"), "one");
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
  });

  it("the old copy's day-long offer of deletion runs from the finishing of a move finished later", async () => {
    const { lib, dest } = await stopped();
    now = new Date(Date.parse(NOW) + 3 * 24 * 3600_000);
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    const [offer] = await listPendingOldCopies(mkDeps());
    expect([offer!.expired, offer!.expiresAt]).toEqual([false, new Date(now.getTime() + 24 * 3600_000).toISOString()]);
    expect((await deleteOldCopy(lib.root, { confirm: true }, { deps: mkDeps() })).filesDeleted).toBeGreaterThan(0);
  });

  it("M4: a damaged journal cannot be finished, and says so", async () => {
    const { dest } = await stopped();
    await writeFile(join(dest, ".move-journal.json"), "{ not json");
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "journal-damaged" });
  });

  it("M4: the old copy cannot be reached when its mark must be looked at: says so; with the mark recorded, the move still finishes without it", async () => {
    const { lib, dest } = await stopped();
    const jp = join(dest, ".move-journal.json");
    const recorded = await readFile(jp, "utf8");
    const j = JSON.parse(recorded);
    j.switch.done = [];
    await writeFile(jp, JSON.stringify(j));
    await rename(lib.root, join(tmp, "Unplugged"));
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "old-copy-unreachable", detail: { oldRoot: lib.root } });
    await writeFile(jp, recorded);
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
  });

  it("M4: a library of a newer format at the new place is refused as such", async () => {
    const { dest } = await stopped();
    const meta = JSON.parse(await readFile(join(dest, "library.json"), "utf8"));
    await writeFile(join(dest, "library.json"), JSON.stringify({ ...meta, formatVersion: 99 }));
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ code: "newer-format" });
  });

  // R590 N1: the old library of an unfinished split opens read-only until the new place has finished the move.
  for (const n of [1, 2]) {
    it(`R590 N1: the old library of a split whose marking stopped after ${n === 1 ? "the first" : "the last"} moved project opens read-only as moved, naming the new place, and nothing in it changes; once the new place has finished the move it opens for changes with the projects that stayed`, async () => {
      const f = await splitFixture();
      moveSeams.fail = { at: "split-mark", afterFolders: n };
      await expect(moveSplit(f)).rejects.toMatchObject({ code: "ENOSPC" });
      await f.lib.close();
      const before = await hashes(f.lib.root);
      const old = await openLibrary(f.lib.root, mkDeps());
      expect([old.mode, old.readOnlyReason, old.movedTo]).toEqual(["read-only", "moved", { newRoot: f.dest, unfinished: true }]);
      await old.close();
      expect(await hashes(f.lib.root)).toEqual(before);
      expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
      await assertSplitFinished(f);
    });
  }

  it("R590 N1: the old library of an unfinished split is matched by its real path: opened through a symbolic link, it is read-only too", async () => {
    const f = await splitFixture();
    moveSeams.fail = { at: "split-mark", afterFolders: 1 };
    await expect(moveSplit(f)).rejects.toMatchObject({ code: "ENOSPC" });
    await f.lib.close();
    await symlink(f.lib.root, join(tmp, "OldLink"));
    const old = await openLibrary(join(tmp, "OldLink"), mkDeps());
    expect([old.mode, old.readOnlyReason]).toEqual(["read-only", "moved"]);
    await old.close();
  });

  it("R590 N1: a split stopped before any project was marked: the old library is still the library and opens for changes", async () => {
    const f = await splitFixture();
    moveSeams.fail = { at: "split-mark", afterFolders: 1 };
    await expect(moveSplit(f)).rejects.toMatchObject({ code: "ENOSPC" });
    await f.lib.close();
    await rm(join(f.lib.root, f.a.folder, "MOVED.json"));
    const old = await openLibrary(f.lib.root, mkDeps());
    expect(old.mode).toBe("read-write");
    await old.close();
  });

  // R590 N2: each audit log at the new place begins with exactly what the move verified, and has no fault.
  const auditLogOf = async (root: string, folder: string) => join(root, folder, "audit", (await readdir(join(root, folder, "audit"))).filter((n) => n.endsWith(".jsonl")).sort()[0]!);
  for (const [how, cut] of [
    ["cut to nothing", () => ""],
    ["cut to its first line", (t: string) => `${t.split("\n")[0]}\n`],
  ] as const) {
    it(`R590 N2: an audit log at the new place ${how} by hand: not finished, counted among the files that differ; nothing written`, async () => {
      const { lib, a, dest } = await stopped();
      const log = await auditLogOf(dest, a.folder);
      const text = await readFile(log, "utf8");
      expect(text.split("\n").filter(Boolean).length).toBeGreaterThan(1);
      await writeFile(log, cut(text));
      const [oldAt, destAt] = [await hashes(lib.root), await hashes(dest)];
      await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1, oldRoot: lib.root, oldWhole: true } });
      expect(await hashes(lib.root)).toEqual(oldAt);
      expect(await hashes(dest)).toEqual(destAt);
    });
  }

  it("R590 N2: a line that is not the switch's own, appended by hand to an audit log at the new place: not finished, the log counted once", async () => {
    const { a, dest } = await stopped();
    const log = await auditLogOf(dest, a.folder);
    await writeFile(log, `${await readFile(log, "utf8")}${JSON.stringify({ action: "source.delete" })}\n`);
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1 } });
  });

  it("R590 N2: an audit log that begins with what was verified and goes on with the switch's own lines is finished over", async () => {
    const { a, dest } = await stopped();
    moveSeams.fail = { at: "mark-complete" };
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ code: "ENOSPC" });
    expect((await auditOf(dest, a.folder)).filter((e) => e.action === "library.move")).toHaveLength(1);
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
  });

  it("FR-966: an interrupted move of a project whose bibliography save has only its started entry is finished, and the entry goes with it", async () => {
    const f = await fixture();
    const core = f.repo["core"];
    const append = core.auditNow.bind(core);
    const failed = vi.spyOn(core, "auditNow").mockImplementation(async (st, input) => {
      if (input.action === "export.bibliography") throw new Error("the disk said no");
      return append(st, input);
    });
    expect((await exportBibliography(f.repo, f.a.id, { sourceIds: [] }, "apa", "text")).notes).toHaveLength(1);
    failed.mockRestore();
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "close-source";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect((await auditOf(dest, f.a.folder)).map((e) => e.action).filter((a) => a.startsWith("export."))).toEqual(["export.bibliography-started"]);
  });

  it("FR-966: an interrupted move of a project whose reference export has only its started entry is finished, and the entry goes with it", async () => {
    const f = await fixture();
    const core = f.repo["core"];
    const append = core.auditNow.bind(core);
    const failed = vi.spyOn(core, "auditNow").mockImplementation(async (st, input) => {
      if (input.action === "export.refman") throw new Error("the disk said no");
      return append(st, input);
    });
    expect((await writeRefmanExport(f.repo, f.a.id, [], "ris", join(tmp, "refs.ris"))).notes).toHaveLength(1);
    failed.mockRestore();
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "close-source";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect((await auditOf(dest, f.a.folder)).map((e) => e.action).filter((a) => a.startsWith("export."))).toEqual(["export.refman-started"]);
  });

  it("R590 N2: the switch's own line changed by hand after the verified beginning (the chain broken): the finishing's own opening reports it, and the move is not finished", async () => {
    const { a, dest } = await stopped();
    moveSeams.fail = { at: "mark-complete" };
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ code: "ENOSPC" });
    const log = await auditLogOf(dest, a.folder);
    const lines = (await readFile(log, "utf8")).split("\n").filter(Boolean);
    const last = JSON.parse(lines.pop()!);
    last.details = { ...last.details, fileCount: 999 };
    await writeFile(log, `${[...lines, JSON.stringify(last)].join("\n")}\n`);
    const destAt = await hashes(dest);
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1 } });
    expect(await hashes(dest)).toEqual(destAt);
  });

  // R590 N3: every mark the journal records as made must still be there.
  it("R590 N3: a moved project's mark the journal records, removed by hand: not finished, nothing written (C)", async () => {
    const f = await splitFixture();
    moveSeams.crashAfter = "register";
    await expect(moveSplit(f)).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    await rm(join(f.lib.root, f.a.folder, "MOVED.json"));
    const [oldAt, destAt] = [await hashes(f.lib.root), await hashes(f.dest)];
    await expect(finishMoveAt(f.dest, mkDeps())).rejects.toMatchObject({ kind: "mark-missing" });
    expect(await hashes(f.lib.root)).toEqual(oldAt);
    expect(await hashes(f.dest)).toEqual(destAt);
  });

  it("R590 N3: a whole library's top mark the journal records, removed by hand: not finished, nothing written (C2)", async () => {
    const { lib, dest } = await stopped();
    await rm(join(lib.root, "MOVED.json"));
    const [oldAt, destAt] = [await hashes(lib.root), await hashes(dest)];
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "mark-missing" });
    expect(await hashes(lib.root)).toEqual(oldAt);
    expect(await hashes(dest)).toEqual(destAt);
  });

  // R590 N4: where the new place cannot be read, whether the move finished cannot be told: the old copy is kept.
  it("R590 N4: the new place's drive not connected: the old copy cannot be deleted, and the refusal says why", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.fail = { at: "unlink" };
    await expect(executeMove(lib, dest, { deps: mkDeps(), env })).rejects.toMatchObject({ code: "ENOSPC" });
    await lib.close();
    await rename(dest, join(tmp, "Unplugged"));
    const before = await hashes(lib.root);
    await expect(deleteOldCopy(lib.root, { confirm: true }, { deps: mkDeps() })).rejects.toMatchObject({
      code: "move-unfinished",
      message: "The old copy cannot be deleted now: the library's new place cannot be reached, so the app cannot tell whether its move has finished. Connect the drive the new place is on and try again.",
    });
    expect(await hashes(lib.root)).toEqual(before);
  });

  // R596 b: the words say only what this computer knows; the deletion stays fail-closed.
  it("R596 b: the old copy of a FINISHED move whose new place cannot be read: not called unfinished, and still not deletable", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    await executeMove(lib, dest, { deps: mkDeps(), env });
    await rename(dest, join(tmp, "Unplugged"));
    expect((await openLibrary(lib.root, mkDeps())).movedTo).toEqual({ newRoot: dest, unfinished: false });
    await expect(deleteOldCopy(lib.root, { confirm: true }, { deps: mkDeps() })).rejects.toMatchObject({
      code: "move-unfinished",
      message: "The old copy cannot be deleted now: the library's new place cannot be reached, so the app cannot tell whether its move has finished. Connect the drive the new place is on and try again.",
    });
  });

  it("R596 b: the old copy of a move whose record is not complete, its new place unreadable: has not finished", async () => {
    const { lib, dest } = await stopped();
    await rename(dest, join(tmp, "Unplugged"));
    expect((await openLibrary(lib.root, mkDeps())).movedTo).toEqual({ newRoot: dest, unfinished: true });
  });

  // R590 N5: the old place's words, and how the old place is found.
  it("R590 N5: the old place of a move whose journal is damaged says so: it does not promise that opening the new place finishes the move", async () => {
    const { lib, dest } = await stopped();
    await writeFile(join(dest, ".move-journal.json"), "{ not json");
    expect((await openLibrary(lib.root, mkDeps())).movedTo).toEqual({ newRoot: dest, unfinished: true, journalDamaged: true });
  });

  it("R590 N5: the old place is matched by its real path: opened through a symbolic link, it names the new place", async () => {
    const { lib, dest } = await stopped();
    await symlink(lib.root, join(tmp, "OldLink"));
    expect((await openLibrary(join(tmp, "OldLink"), mkDeps())).movedTo).toEqual({ newRoot: dest, unfinished: true });
  });
});

describe("FR-755 (R599 M-1): on a computer whose audit anchors were lost, an interrupted finishing still finishes", () => {
  /** A whole-library switch stopped with mark-old done but not recorded; this computer's audit anchors then removed. */
  async function markedNotRecordedAnchorsLost() {
    const f = await fixture();
    // A refused project creation: the library's own audit log then holds an entry written by this computer.
    await expect(f.repo.createProject({ name: "Refused", governanceYaml: NEEDS_ENCRYPTION, encryption: { enabled: false } })).rejects.toThrow();
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "mark-old";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    const jp = join(dest, ".move-journal.json");
    const j = JSON.parse(await readFile(jp, "utf8"));
    j.switch.done = [];
    await writeFile(jp, JSON.stringify(j));
    await rm(join(tmp, "config", "audit-anchors.json"));
    return { ...f, dest };
  }

  for (const step of ["mark-old", "register", "close-source", "audit-move", "mark-complete"] as const) {
    it(`the finishing interrupted ${step === "mark-complete" ? "by a failure at mark-complete" : `after "${step}"`}: the next opening finishes it`, async () => {
      const { lib, a, b, dest } = await markedNotRecordedAnchorsLost();
      if (step === "mark-complete") {
        moveSeams.fail = { at: "mark-complete" };
        await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ code: "ENOSPC" });
      } else {
        moveSeams.crashAfter = step;
        await expect(finishMoveAt(dest, mkDeps())).rejects.toBeInstanceOf(SimulatedMoveCrash);
      }
      // The finishing's own writable opening recorded that this computer's anchor was missing.
      expect((await auditOf(dest, a.folder)).some((e) => e.action === "audit.anchor-missing")).toBe(true);
      expect((await auditOf(dest, ".")).some((e) => e.action === "audit.anchor-missing")).toBe(true);
      expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
      expect(await readdir(dest)).not.toContain(".move-journal.json");
      for (const fo of [a.folder, b.folder]) expect((await auditOf(dest, fo)).filter((e) => e.action === "library.move")).toHaveLength(1);
      expect((await openLibrary(lib.root, mkDeps())).readOnlyReason).toBe("moved");
    });
  }

  it("audit.anchor-mismatch after the verified beginning of a project's log is still refused", async () => {
    const { a, dest } = await markedNotRecordedAnchorsLost();
    const dir = join(dest, a.folder, "audit");
    const log = join(dir, (await readdir(dir)).filter((n) => n.endsWith(".jsonl")).sort()[0]!);
    await writeFile(log, `${await readFile(log, "utf8")}${JSON.stringify({ action: "audit.anchor-mismatch" })}\n`);
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1 } });
  });

  it("the library's own audit log takes the same rule: a line of another action after its verified beginning is refused", async () => {
    const { dest } = await markedNotRecordedAnchorsLost();
    const dir = join(dest, "audit");
    const log = join(dir, (await readdir(dir)).filter((n) => n.endsWith(".jsonl")).sort()[0]!);
    const text = await readFile(log, "utf8");
    const last = JSON.parse(text.split("\n").filter(Boolean).pop()!);
    await writeFile(log, `${text}${JSON.stringify({ ...last, seq: last.seq + 1, action: "store" })}\n`);
    const destAt = await hashes(dest);
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ kind: "files-differ", detail: { count: 1 } });
    expect(await hashes(dest)).toEqual(destAt);
  });
});

describe("FR-068 (R607 a): a move into a folder holding a stopped move's switch resumes only that very move, once its old copy is marked; otherwise it is refused and nothing is written", () => {
  // R612 I-A: the delete-words only where the folder is provably a stale copy; otherwise the words that never advise deleting it.
  const STALE = "That folder holds the copy of an earlier move that did not finish. Choose another, empty folder, or delete that folder first.";
  const UNFINISHED = "That folder holds a library whose move there has not finished. Choose another, empty folder. To finish that move, open the library at that folder.";
  const refusedWith = (message: string) => ({ name: "MoveNotAllowedError", code: "destination-not-empty", message });
  const journalOf = async (dest: string) => JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8"));
  const config = () => hashes(join(tmp, "config"));
  const sourcesOf = (r: Repo, pid: string) => r.listSourceIds(pid).length;

  /**
   * A move of `lib` that fails after its copy was verified and its journal entered the switching phase, but before the
   * old copy was marked: a folder stands where the mark must go (the top's, or each moved project's). The obstacle is
   * then removed; the old library is still open here, read-write.
   */
  async function failedBeforeMark(lib: Library, dest: string, exclude: string[] = [], movedFolders: string[] = []) {
    const at = movedFolders.length ? movedFolders.map((f) => join(lib.root, f, "MOVED.json")) : [join(lib.root, "MOVED.json")];
    for (const p of at) await mkdir(p);
    await expect(executeMove(lib, dest, { deps: mkDeps(), env, excludeProjectIds: exclude })).rejects.toThrow();
    for (const p of at) await rm(p, { recursive: true });
    const j = await journalOf(dest);
    expect([j.phase, j.switch.done, lib.mode]).toEqual(["switching", [], "read-write"]);
  }

  /** The move asked again from `lib` into `dest`, by the plan, the early plan and the move itself: each refused, nothing written anywhere. */
  async function refusedEverywhere(lib: Library, dest: string, places: string[], exclude: string[] = [], words: string = STALE) {
    const refused = refusedWith(words);
    const before = [await config(), ...(await Promise.all(places.map((p) => hashes(p))))];
    await expect(planMove(lib, dest, env)).rejects.toMatchObject(refused);
    await expect(acceptMovePlan(lib, dest, { deps: mkDeps(), env, excludeProjectIds: exclude })).rejects.toMatchObject(refused);
    await expect(executeMove(lib, dest, { deps: mkDeps(), env, excludeProjectIds: exclude })).rejects.toMatchObject(refused);
    expect([await config(), ...(await Promise.all(places.map((p) => hashes(p))))]).toEqual(before);
  }

  it("the FR-068 sequence: failed before the mark; the old library takes a change; the move asked again to that folder without a plan is refused, nothing is written, and the old library is still the library with its change", async () => {
    const { lib, repo, a } = await fixture();
    const dest = join(tmp, "Dest");
    await failedBeforeMark(lib, dest);
    await repo.createSource(a.id, draft("Four"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    await refusedEverywhere(lib, dest, [lib.root, dest]);
    expect(lib.mode).toBe("read-write");
    expect(sourcesOf(repo, a.id)).toBe(4);
    expect((await journalOf(dest)).switch.done).toEqual([]);
  });

  it("C-1: A→B fails before the mark; A→C succeeds and the library at C changes; the move from C to B is refused (plan and move), both folders unchanged; the opening of B does not finish B's switch over A's mark of the move to C", async () => {
    const { lib, a } = await fixture();
    const b = join(tmp, "B");
    const c = join(tmp, "C");
    await failedBeforeMark(lib, b);
    expect((await executeMove(lib, c, { deps: mkDeps(), env })).verified).toBe(true);
    // With nothing changed since, the opening of B must not take A's mark (of the move to C) for the mark of B's move.
    const [aAt, bAt, cAt, cfgAt] = [await hashes(lib.root), await hashes(b), await hashes(c), await config()];
    expect(await finishMoveAt(b, mkDeps())).toBeUndefined();
    expect([await hashes(lib.root), await hashes(b), await hashes(c), await config()]).toEqual([aAt, bAt, cAt, cfgAt]);
    const atC = await openLibrary(c, mkDeps());
    open.push(atC);
    const repoC = await openTestRepo(atC, ring, { clock: () => now, tz: "UTC", actor: "tester", scryptN: FAST });
    await repoC.createSource(a.id, draft("Four"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    await refusedEverywhere(atC, b, [c, b, lib.root]);
    expect(atC.mode).toBe("read-write");
    expect(sourcesOf(repoC, a.id)).toBe(4);
    expect((await listLibraries(mkDeps())).find((e) => e.libraryId === lib.id)!.lastKnownPaths[0]).toBe(c);
  });

  it("a mark naming another library at the old place does not count: refused", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    await failedBeforeMark(lib, dest);
    const { switch: sw } = await journalOf(dest);
    await writeFile(join(lib.root, "MOVED.json"), JSON.stringify({ libraryId: "01ANOTHERLIBRARY0000000000", movedAt: NOW, toHint: "host-A:Dest", moveId: sw.moveId }));
    await refusedEverywhere(lib, dest, [lib.root, dest]);
  });

  it("back and forth (A→B, then B→A, then A→C failing before its mark): a stale mark of an earlier move at A, with its id or without one, does not count: refused", async () => {
    const { lib } = await fixture();
    const there = join(tmp, "There");
    const first = await executeMove(lib, there, { deps: mkDeps(), env });
    const markOfFirst = await readFile(join(lib.root, "MOVED.json"), "utf8");
    expect((await deleteOldCopy(lib.root, first.confirmToken)).rootRemoved).toBe(true);
    const atThere = await openLibrary(there, mkDeps());
    open.push(atThere);
    await executeMove(atThere, lib.root, { deps: mkDeps(), env });
    const markOfSecond = await readFile(join(there, "MOVED.json"), "utf8");
    const back = await openLibrary(lib.root, mkDeps());
    open.push(back);
    expect(back.mode).toBe("read-write");
    const c = join(tmp, "C");
    await failedBeforeMark(back, c);
    const { moveId } = JSON.parse(markOfFirst) as { moveId?: string };
    expect(moveId).toBeDefined();
    expect(moveId).not.toBe((await journalOf(c)).switch.moveId);
    const { moveId: _drop, ...noId } = JSON.parse(markOfFirst) as Record<string, unknown>;
    // R612 I-A: a mark carrying another move's id: provably stale (STALE); a mark without an id: it may be this move's (UNFINISHED).
    for (const [stale, words] of [[markOfFirst, STALE], [markOfSecond, STALE], [JSON.stringify(noId), UNFINISHED]] as const) {
      await writeFile(join(lib.root, "MOVED.json"), stale);
      await refusedEverywhere(back, c, [lib.root, c], [], words);
    }
  });

  it("a split whose library holds a project marked by an EARLIER split: the later split fails before its first mark; run again it is refused", async () => {
    const f = await fixture();
    const c = (await f.repo.createProject({ name: "C", governanceYaml: CLOUD_OK_GOV, encryption: { enabled: false } })).project;
    // The earlier split: A goes; B and C stay, and the old folder becomes the remaining library, A's folder marked there.
    await executeMove(f.lib, join(tmp, "First"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id, c.id] });
    const rest = await openLibrary(f.lib.root, mkDeps());
    open.push(rest);
    expect([rest.mode, rest.id === f.lib.id]).toEqual(["read-write", false]);
    expect(JSON.parse(await readFile(join(f.lib.root, f.a.folder, "MOVED.json"), "utf8")).moveId).toEqual(expect.any(String));
    const repo = await openTestRepo(rest, ring, { clock: () => now, tz: "UTC", actor: "tester", scryptN: FAST });
    const dest = join(tmp, "Second");
    await failedBeforeMark(rest, dest, [c.id], [f.b.folder]);
    await repo.createSource(f.b.id, draft("Bee two"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    await refusedEverywhere(rest, dest, [f.lib.root, dest], [c.id]);
    expect(sourcesOf(repo, f.b.id)).toBe(2);
  });

  it("the old place cannot be reached: whether it is marked cannot be seen: refused", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    await failedBeforeMark(lib, dest);
    await rename(lib.root, join(tmp, "Away"));
    try {
      await refusedEverywhere(lib, dest, [dest], [], UNFINISHED);
    } finally {
      await rename(join(tmp, "Away"), lib.root);
    }
  });

  it("a copy of the library made by hand (the same id) moved to that folder: refused (it is not the move's old place)", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    await failedBeforeMark(lib, dest);
    const hand = join(tmp, "Hand");
    await cp(lib.root, hand, { recursive: true });
    await rm(join(hand, ".lock"));
    const copy = await openLibrary(hand, mkDeps());
    open.push(copy);
    expect([copy.mode, copy.id]).toEqual(["read-write", lib.id]);
    await refusedEverywhere(copy, dest, [hand, dest, lib.root]);
  });

  it("the process killed between the switching journal and the mark; the old library opened again and changed; the move asked again is refused, nothing written", async () => {
    const f = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "switching-journal";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    expect(moveSeams.crashAfter).toBeUndefined();
    await f.lib.close();
    expect((await journalOf(dest)).phase).toBe("switching");
    const lib = await openLibrary(f.lib.root, mkDeps());
    open.push(lib);
    expect(lib.mode).toBe("read-write");
    const repo = await openTestRepo(lib, ring, { clock: () => now, tz: "UTC", actor: "tester", scryptN: FAST });
    await repo.createSource(f.a.id, draft("Four"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    await refusedEverywhere(lib, dest, [lib.root, dest]);
    expect(sourcesOf(repo, f.a.id)).toBe(4);
  });

  it("a mark written by an older build (no move id) and not recorded in the journal: the move refuses to resume, and the opening of the new place still finishes the move as before", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.fail = { at: "journal", after: "mark-old" };
    await expect(executeMove(lib, dest, { deps: mkDeps(), env })).rejects.toMatchObject({ code: "ENOSPC" });
    expect((await journalOf(dest)).switch.done).toEqual([]);
    const mark = JSON.parse(await readFile(join(lib.root, "MOVED.json"), "utf8")) as Record<string, unknown>;
    expect(mark.moveId).toBe((await journalOf(dest)).switch.moveId);
    const { moveId: _drop, ...older } = mark;
    await writeFile(join(lib.root, "MOVED.json"), JSON.stringify(older, null, 2));
    await refusedEverywhere(lib, dest, [lib.root, dest], [], UNFINISHED);
    await lib.close();
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect((await openLibrary(lib.root, mkDeps())).readOnlyReason).toBe("moved");
  });

  it("R612 I-A: this move's mark seen at the old place, the move asked by a copy of the library made by hand: refused in the words that never advise deleting the folder (it is the library's new place)", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    const hand = join(tmp, "Hand");
    await cp(lib.root, hand, { recursive: true });
    await rm(join(hand, ".lock"));
    moveSeams.fail = { at: "journal", after: "mark-old" };
    await expect(executeMove(lib, dest, { deps: mkDeps(), env })).rejects.toMatchObject({ code: "ENOSPC" });
    expect((await journalOf(dest)).switch.done).toEqual([]);
    expect(JSON.parse(await readFile(join(lib.root, "MOVED.json"), "utf8")).moveId).toBe((await journalOf(dest)).switch.moveId);
    const copy = await openLibrary(hand, mkDeps());
    open.push(copy);
    expect([copy.mode, copy.id]).toEqual(["read-write", lib.id]);
    await refusedEverywhere(copy, dest, [hand, dest, lib.root], [], UNFINISHED);
  });

  it("R612 I-A: this move's mark recorded in the journal, the move asked by a copy of the library made by hand: refused in the words that never advise deleting the folder", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    const hand = join(tmp, "Hand");
    await cp(lib.root, hand, { recursive: true });
    await rm(join(hand, ".lock"));
    moveSeams.crashAfter = "mark-old";
    await expect(executeMove(lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    expect((await journalOf(dest)).switch.done).toEqual(["mark-old"]);
    const copy = await openLibrary(hand, mkDeps());
    open.push(copy);
    await refusedEverywhere(copy, dest, [hand, dest, lib.root], [], UNFINISHED);
  });

  it("R612 I-A: this computer's record of the move is missing: refused in the words that never advise deleting the folder", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    await failedBeforeMark(lib, dest);
    const list = join(tmp, "config", "pending-old-copies.json");
    const v = JSON.parse(await readFile(list, "utf8")) as { records: Array<{ id: string }> };
    const { pendingId } = (await journalOf(dest)).switch;
    await writeFile(list, JSON.stringify({ ...v, records: v.records.filter((r) => r.id !== pendingId) }));
    await refusedEverywhere(lib, dest, [lib.root, dest], [], UNFINISHED);
  });

  // What does not change: the mark of THIS move recorded in the journal, or seen at the old copy: the switch is resumed,
  // with no copy and no verification.
  for (const [what, arm, split] of [
    ["whole library, the mark recorded", () => void (moveSeams.crashAfter = "mark-old"), false],
    ["whole library, the mark seen but not recorded", () => void (moveSeams.fail = { at: "journal", after: "mark-old" }), false],
    ["split, the marks recorded", () => void (moveSeams.crashAfter = "register"), true],
    ["split, one mark seen but not recorded", () => void (moveSeams.fail = { at: "split-mark", afterFolders: 1 }), true],
  ] as const) {
    it(`unchanged: ${what}: run again, the switch is resumed, with no copy and no verification`, async () => {
      const f = await fixture();
      let exclude: string[] = [];
      if (split) exclude = [(await f.repo.createProject({ name: "C", governanceYaml: CLOUD_OK_GOV, encryption: { enabled: false } })).project.id];
      const dest = join(tmp, "Dest");
      arm();
      await expect(executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: exclude })).rejects.toThrow();
      const switched = (rel: string) => rel === ".move-journal.json" || /\/audit\//u.test(rel) || rel === "library.json" || rel === ".lock";
      const destAt = await hashes(dest, switched);
      const phases = new Set<string>();
      const res = await executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: exclude, onProgress: (p) => void phases.add(p.phase) });
      expect([res.verified, res.filesCopied, phases.has("copy"), phases.has("verify")]).toEqual([true, 0, false, false]);
      expect(await hashes(dest, switched)).toEqual(destAt);
      expect(await readdir(dest)).not.toContain(".move-journal.json");
    });
  }
});

describe("FR-760 (1), R641 B1: the library that stayed behind after a split, moved into that split's new place, is refused like any folder that holds something", () => {
  const NOT_EMPTY = { name: "MoveNotAllowedError", code: "destination-not-empty", message: "The destination folder is not empty; choose an empty folder" };

  for (const [what, crashAfter] of [
    ["the split stopped after its marks were recorded", "register"],
    ["the split stopped after its own audit", "audit-split"],
  ] as const) {
    it(`${what}: the plan (the dialog's check), the early plan and the move each refuse it in the ordinary words; nothing is written; the split is still finished by opening its new place`, async () => {
      const f = await fixture(HIPAA_GOV, true);
      const dest = join(tmp, "Dest");
      moveSeams.crashAfter = crashAfter;
      await expect(executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: [f.b.id] })).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      const rest = await openLibrary(f.lib.root, mkDeps());
      open.push(rest);
      expect(rest.id).not.toBe(f.lib.id); // the remaining library, its id the split's
      const before = [await hashes(join(tmp, "config")), await hashes(f.lib.root), await hashes(dest)];
      await expect(planMove(rest, dest, env)).rejects.toMatchObject(NOT_EMPTY);
      await expect(acceptMovePlan(rest, dest, { deps: mkDeps(), env })).rejects.toMatchObject(NOT_EMPTY);
      await expect(executeMove(rest, dest, { deps: mkDeps(), env })).rejects.toMatchObject(NOT_EMPTY);
      expect([await hashes(join(tmp, "config")), await hashes(f.lib.root), await hashes(dest)]).toEqual(before);
      expect(JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8")).phase).toBe("switching");
      await rest.close();
      expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
      expect(await readdir(dest)).not.toContain(".move-journal.json");
      expect((await auditOf(f.lib.root, f.b.folder)).filter((e) => e.action === "library.split")).toHaveLength(1);
    });
  }
});

describe("FR-760 (2), R641 B2: at the finishing's first step a mark without a move's id counts only where the folder's own record of the move agrees", () => {
  /** A move of `lib` into `dest` that fails before its old copy is marked (a folder stands where the mark goes, then removed). */
  async function failedBeforeMark(lib: Library, dest: string) {
    await mkdir(join(lib.root, "MOVED.json"));
    await expect(executeMove(lib, dest, { deps: mkDeps(), env })).rejects.toThrow();
    await rm(join(lib.root, "MOVED.json"), { recursive: true });
    expect(JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8")).switch.done).toEqual([]);
  }
  /** The top mark at `root` as an older build wrote it: without the move's id. */
  async function asOlderBuild(root: string) {
    const { moveId: _drop, ...older } = JSON.parse(await readFile(join(root, "MOVED.json"), "utf8")) as Record<string, unknown>;
    await writeFile(join(root, "MOVED.json"), JSON.stringify(older, null, 2));
  }

  it("across an upgrade: A→B failed before the mark, A→C finished with a mark without an id; opening B finishes nothing and writes nothing, at its first step", async () => {
    const { lib } = await fixture();
    const b = join(tmp, "B");
    const c = join(tmp, "C");
    await failedBeforeMark(lib, b);
    expect((await executeMove(lib, c, { deps: mkDeps(), env })).verified).toBe(true);
    await asOlderBuild(lib.root);
    const at = async () => [await hashes(lib.root), await hashes(b), await hashes(c), await hashes(join(tmp, "config"))];
    const before = await at();
    // Not refused by the later checks (the checksums, the audit logs): the step itself does not count that mark.
    expect(await finishMoveAt(b, mkDeps())).toBeUndefined();
    expect(await at()).toEqual(before);
    expect((await listLibraries(mkDeps())).find((e) => e.libraryId === lib.id)!.lastKnownPaths[0]).toBe(c);
  });

  it("unchanged: the move's own mark without an id (an older build's), its record agreeing, is still counted and the move finished", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.fail = { at: "journal", after: "mark-old" };
    await expect(executeMove(lib, dest, { deps: mkDeps(), env })).rejects.toMatchObject({ code: "ENOSPC" });
    await asOlderBuild(lib.root);
    await lib.close();
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
  });
});

describe("FR-068 (R607 b): a resumed copy never writes through a link", () => {
  it("the review's probe P2: the stopped copy's Exports replaced by a link to a folder outside holding a file; the move run again refuses before writing anything, naming it; the file outside is unchanged", async () => {
    const { lib } = await fixture();
    const dest = join(tmp, "Dest");
    await executeMove(lib, dest, {
      deps: mkDeps(),
      env,
      onProgress: (p) => {
        if (p.phase === "copy" && p.filesDone >= 3) throw new Error("stop");
      },
    }).catch(() => {});
    expect(JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8")).phase).toBe("copying");
    const outside = join(tmp, "Outside");
    await mkdir(outside);
    await writeFile(join(outside, "private.txt"), "PRECIOUS OUTSIDE FILE");
    await rm(join(dest, "Exports"), { recursive: true });
    await symlink(outside, join(dest, "Exports"));
    const notTheLink = (rel: string) => rel === "Exports";
    const [destAt, srcAt] = [await hashes(dest, notTheLink), await hashes(lib.root)];
    const err = await executeMove(lib, dest, { deps: mkDeps(), env }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MoveVerificationError);
    expect((err as MoveVerificationError).paths).toEqual(["Exports"]);
    expect((err as Error).message).toBe("Verification failed; nothing was switched or deleted: Exports");
    expect(await readFile(join(outside, "private.txt"), "utf8")).toBe("PRECIOUS OUTSIDE FILE");
    expect(await readdir(outside)).toEqual(["private.txt"]);
    expect([await hashes(dest, notTheLink), await hashes(lib.root)]).toEqual([destAt, srcAt]);
    expect(lib.mode).toBe("read-write");
  });
});

describe("FR-068 (R607 c): the stale folder of a move that stopped before its old copy was marked says what it is and accuses nothing", () => {
  async function staleCopy() {
    const f = await fixture();
    const dest = join(tmp, "Dest");
    await mkdir(join(f.lib.root, "MOVED.json"));
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toThrow();
    await rm(join(f.lib.root, "MOVED.json"), { recursive: true });
    // The living library goes on: its audit logs, and this computer's record of their heads, move on past the copy's.
    await f.repo.createSource(f.a.id, draft("Four"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    return { ...f, dest };
  }
  const openedAt = async (root: string) => {
    const lib = await openLibrary(root, mkDeps());
    open.push(lib);
    return { lib, repo: await openTestRepo(lib, ring, { clock: () => now, tz: "UTC", scryptN: FAST }) };
  };

  it("opened, it is read-only, names the old place where the library still is, and no audit log is compared with this computer's record of it; nothing is written", async () => {
    const { lib, dest } = await staleCopy();
    const before = await hashes(dest);
    const { lib: stale, repo } = await openedAt(dest);
    expect([stale.mode, stale.readOnlyReason, stale.staleMoveOf]).toEqual(["read-only", "move-incomplete", lib.root]);
    expect(repo.integrityWarnings.map((w) => w.kind)).toEqual([]);
    expect(await hashes(dest)).toEqual(before);
  });

  // R612 m-B: no anchor can be newer than this copy unless the library went on elsewhere: wherever this move's own mark is
  // neither recorded nor seen, no audit log is compared with this computer's record (no untrue "changed outside the app").
  it("the old place out of reach (G6b): not said to be the library (today's words), and no audit log compared with this computer's record; nothing written", async () => {
    const { lib, dest } = await staleCopy();
    await lib.close();
    await rename(lib.root, join(tmp, "Away"));
    const before = await hashes(dest);
    const { lib: opened, repo } = await openedAt(dest);
    expect([opened.readOnlyReason, opened.staleMoveOf]).toEqual(["move-incomplete", undefined]);
    expect(repo.integrityWarnings.map((w) => w.kind)).toEqual([]);
    expect(await hashes(dest)).toEqual(before);
  });

  it("the old place deleted: not said to be the library, and no audit log compared with this computer's record", async () => {
    const { lib, dest } = await staleCopy();
    await lib.close();
    await rm(lib.root, { recursive: true });
    const { lib: opened, repo } = await openedAt(dest);
    expect([opened.readOnlyReason, opened.staleMoveOf]).toEqual(["move-incomplete", undefined]);
    expect(repo.integrityWarnings.map((w) => w.kind)).toEqual([]);
  });

  it("the old place marked by a later move to another folder (G6: it is no longer the library): not said to be the library, and no audit log compared with this computer's record", async () => {
    const { lib, dest } = await staleCopy();
    await executeMove(lib, join(tmp, "C"), { deps: mkDeps(), env });
    const { lib: opened, repo } = await openedAt(dest);
    expect([opened.readOnlyReason, opened.staleMoveOf]).toEqual(["move-incomplete", undefined]);
    expect(repo.integrityWarnings.map((w) => w.kind)).toEqual([]);
  });

  it("this move's mark seen at the old place (not recorded): the logs are still compared: a log emptied by hand gives its warning", async () => {
    const f = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.fail = { at: "journal", after: "mark-old" };
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toMatchObject({ code: "ENOSPC" });
    expect((await readFile(join(f.lib.root, "MOVED.json"), "utf8")).length).toBeGreaterThan(0);
    const log = join(dest, f.a.folder, "audit", (await readdir(join(dest, f.a.folder, "audit"))).filter((n) => n.endsWith(".jsonl")).sort()[0]!);
    await writeFile(log, "");
    const { lib: opened, repo } = await openedAt(dest);
    expect([opened.readOnlyReason, opened.staleMoveOf]).toEqual(["move-incomplete", undefined]);
    expect(repo.integrityWarnings.map((w) => w.kind)).toContain("empty");
  });

  it("once the old copy is marked by the move, the new place is not a stale copy: a log emptied by hand there still gives its warning", async () => {
    const f = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "close-source";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    const log = join(dest, f.a.folder, "audit", (await readdir(join(dest, f.a.folder, "audit"))).filter((n) => n.endsWith(".jsonl")).sort()[0]!);
    await writeFile(log, "");
    const { lib: opened, repo } = await openedAt(dest);
    expect([opened.readOnlyReason, opened.staleMoveOf]).toEqual(["move-incomplete", undefined]);
    expect(repo.integrityWarnings.map((w) => w.kind)).toContain("empty");
  });
});

describe("FR-729: a split move takes the kept warnings of the moved projects with them, and only those", () => {
  const FILE = "recovery-warnings.json";
  const kept = (id: string, projectId: string, kind = "rolled-back-incomplete-write") => ({ id, kind, projectId, at: NOW });
  const read = async (root: string) => JSON.parse(await readFile(join(root, FILE), "utf8")) as { formatVersion: number; warnings: Array<{ id: string }> };
  const shown = async (root: string) => {
    const l = await openLibrary(root, mkDeps());
    open.push(l);
    const r = await openTestRepo(l, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    return r.integrityWarnings.filter((w) => w.keptId !== undefined).map((w) => w.keptId!).sort();
  };

  it("a warning naming a moved project goes with it; one naming a project that stayed, one naming no project, and one another build wrote stay with the old library; none is in both", async () => {
    const f = await fixture();
    const [wa, wb, wa2, wnone, wother] = [newId(), newId(), newId(), newId(), newId()];
    await writeFile(
      join(f.lib.root, FILE),
      JSON.stringify({
        formatVersion: 1,
        warnings: [
          kept(wa, f.a.id),
          kept(wb, f.b.id),
          kept(wa2, f.a.id, "interrupted-change-closed"),
          { id: wnone, kind: "rolled-back-incomplete-write", projectId: "*", at: NOW },
          // A kind this build does not know, naming the moved project: it cannot be told apart, so it stays.
          { id: wother, kind: "a-later-kind", projectId: f.a.id, at: NOW },
        ],
      }),
    );
    const dest = join(tmp, "Dest");
    await executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    expect((await read(dest)).warnings.map((w) => w.id).sort()).toEqual([wa, wa2].sort());
    expect((await read(f.lib.root)).warnings.map((w) => w.id).sort()).toEqual([wb, wnone, wother].sort());
    // Each library shows its own, and the moved ones only at the new place.
    expect(await shown(dest)).toEqual([wa, wa2].sort());
    expect(await shown(f.lib.root)).toEqual([wb]);
  });

  it("deleting the old copy leaves the remaining library's warnings in place", async () => {
    const f = await fixture();
    const [wa, wb] = [newId(), newId()];
    await writeFile(join(f.lib.root, FILE), JSON.stringify({ formatVersion: 1, warnings: [kept(wa, f.a.id), kept(wb, f.b.id)] }));
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    await deleteOldCopy(f.lib.root, res.confirmToken);
    expect((await read(f.lib.root)).warnings.map((w) => w.id)).toEqual([wb]);
  });

  it("no warning of a moved project: nothing is written at the new place and the old file is not touched", async () => {
    const f = await fixture();
    const text = JSON.stringify({ formatVersion: 1, warnings: [kept(newId(), f.b.id)] });
    await writeFile(join(f.lib.root, FILE), text);
    const dest = join(tmp, "Dest");
    await executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    expect(await stat(join(dest, FILE)).catch(() => null)).toBeNull();
    expect(await readFile(join(f.lib.root, FILE), "utf8")).toBe(text);
  });

  for (const [what, text] of [
    ["cannot be read", "{ torn"],
    ["is of a later format", JSON.stringify({ formatVersion: 2, warnings: [{ id: "x", projectId: "y" }] })],
  ] as const) {
    it(`a file that ${what} cannot be told apart: it stays with the old library only, untouched`, async () => {
      const f = await fixture();
      await writeFile(join(f.lib.root, FILE), text);
      const dest = join(tmp, "Dest");
      await executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
      expect(await stat(join(dest, FILE)).catch(() => null)).toBeNull();
      expect((await walkFiles(dest)).filter((r) => r.includes("recovery-warnings"))).toEqual([]);
      // With the old library only: as it is, or — a file that cannot be read — set aside in its work folder by the
      // remaining library's own opening (the split's audit step opens it), as every writable opening does.
      const there = (await walkFiles(f.lib.root)).filter((r) => r.includes("recovery-warnings"));
      expect(there).toHaveLength(1);
      expect(await readFile(join(f.lib.root, there[0]!), "utf8")).toBe(text);
    });
  }

  it("a whole move carries the file as it is", async () => {
    const f = await fixture();
    const text = JSON.stringify({ formatVersion: 1, warnings: [kept(newId(), f.a.id), kept(newId(), f.b.id)] });
    await writeFile(join(f.lib.root, FILE), text);
    const dest = join(tmp, "Dest");
    await executeMove(f.lib, dest, { deps: mkDeps(), env });
    expect(await readFile(join(dest, FILE), "utf8")).toBe(text);
  });
});

describe("FR-682: a split move takes the moved projects' backups with them", () => {
  const backupsOf = async (root: string) => (await walkFiles(join(root, "Backups"))).filter((n) => / - backup - modified /u.test(n)).sort();
  const manifestOf = async (root: string) =>
    JSON.parse(await readFile(join(root, "Backups", "backups-manifest.json"), "utf8")) as { backups: Array<{ file: string; projectId: string }> };
  const stateOf = async (root: string) => JSON.parse(await readFile(join(root, "Backups", "backups-state.json"), "utf8")) as Record<string, Record<string, unknown>>;
  /** Two backups of A and one of B, made an hour apart; a failure recorded for each project in the state file. */
  async function withBackups(f: Fixture, e: LocationEnv = env) {
    const made: Record<string, string[]> = { a: [], b: [] };
    for (const [k, id] of [["a", f.a.id], ["b", f.b.id], ["a", f.a.id]] as const) {
      now = new Date(now.getTime() + 3_600_000);
      const r = await backupProject(f.repo, id, { locationEnv: e });
      made[k]!.push(r.path.slice(r.path.lastIndexOf("/") + 1));
    }
    const statePath = join(f.lib.root, "Backups", "backups-state.json");
    const st = JSON.parse(await readFile(statePath, "utf8")) as Record<string, Record<string, unknown>>;
    st.failures = { [f.a.id]: { at: NOW, reason: "A's failure" }, [f.b.id]: { at: NOW, reason: "B's failure" } };
    await writeFile(statePath, JSON.stringify(st));
    return made;
  }

  it("the moved project's backups are copied and verified at the new place, listed there with their state; the other project's stay; deleting the old copy removes the moved ones only", async () => {
    const f = await fixture();
    const made = await withBackups(f);
    const before = await hashes(join(f.lib.root, "Backups"));
    const dest = join(tmp, "Dest");
    const res = await executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    // At the new place: A's backups, byte for byte, and a manifest and state that speak of A alone.
    expect(await backupsOf(dest)).toEqual([...made.a!].sort());
    for (const n of made.a!) expect(await sha(join(dest, "Backups", n))).toBe(before[n]);
    expect((await manifestOf(dest)).backups.map((b) => [b.file, b.projectId]).sort()).toEqual(made.a!.map((n) => [n, f.a.id]).sort());
    const st = await stateOf(dest);
    expect(Object.keys(st.owners!).sort()).toEqual([...made.a!].sort());
    expect(Object.keys(st.failures!)).toEqual([f.a.id]);
    // The old place is untouched by the move itself.
    expect(await hashes(join(f.lib.root, "Backups"))).toEqual(before);
    // The library at the new place knows them as its own.
    const moved = await openLibrary(dest, mkDeps());
    open.push(moved);
    const r = await openTestRepo(moved, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    expect((await listBackups(r, f.a.id)).map((b) => b.file).sort()).toEqual([...made.a!].sort());
    // "Delete the old copy" removes the moved project's backups, and only those.
    const out = await deleteOldCopy(f.lib.root, res.confirmToken, { destRepo: r });
    expect(out.kept).toEqual([]);
    expect(await backupsOf(f.lib.root)).toEqual(made.b);
    const deleted = (await auditOf(dest, f.a.folder)).filter((e) => e.action === "library.old-copy-deleted").at(-1)!;
    expect((deleted.details as { filesDeleted: number }).filesDeleted).toBeGreaterThanOrEqual(made.a!.length);
  });

  it("a moved backup changed at the old place after the move is kept there, not deleted", async () => {
    const f = await fixture();
    const made = await withBackups(f);
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    await writeFile(join(f.lib.root, "Backups", made.a![0]!), "changed after the move");
    const out = await deleteOldCopy(f.lib.root, res.confirmToken);
    expect(out.kept).toEqual([`Backups/${made.a![0]!}`]);
    expect(await backupsOf(f.lib.root)).toEqual([made.a![0]!, ...made.b!].sort());
  });

  it("a backup whose project cannot be told (no manifest entry, no owner) is not moved and not deleted", async () => {
    const f = await fixture();
    await withBackups(f);
    const stray = "Unknown - backup - modified 2026-11-09 1200.zip";
    await writeFile(join(f.lib.root, "Backups", stray), "whose?");
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    expect(await backupsOf(join(tmp, "Dest"))).not.toContain(stray);
    await deleteOldCopy(f.lib.root, res.confirmToken);
    expect(await backupsOf(f.lib.root)).toContain(stray);
  });

  /** R772 M1: notes of a destruction of each project in the old place's state, beside the failures `withBackups` records. */
  async function withNotes(f: Fixture) {
    const statePath = join(f.lib.root, "Backups", "backups-state.json");
    const st = JSON.parse(await readFile(statePath, "utf8")) as Record<string, Record<string, unknown>>;
    for (const id of [f.a.id, f.b.id]) {
      st.undestroyed = { ...st.undestroyed, [id]: { [`cert-${id}.json`]: ["some backup.zip"] } };
      st.destructionProblems = { ...st.destructionProblems, [id]: { [`cert-${id}.json`]: "A problem." } };
      st.retries = { ...st.retries, [`${id}:cert-${id}.json`]: { attempts: 1 } };
      st.oldCopiesUndestroyed = { ...st.oldCopiesUndestroyed, [id]: { [`cert-${id}.json`]: { copies: [{ id: "copy-1", movedAt: NOW }] } } };
    }
    await writeFile(statePath, JSON.stringify(st));
  }
  const KEYS = ["failures", "undestroyed", "destructionProblems", "oldCopiesUndestroyed"] as const;
  const ofProject = (st: Record<string, Record<string, unknown>>, id: string): Record<string, unknown> => ({
    ...Object.fromEntries(KEYS.map((k) => [k, st[k]?.[id]])),
    retries: Object.fromEntries(Object.entries(st.retries ?? {}).filter(([k]) => k.startsWith(`${id}:`))),
  });

  it("R772 M1 (a): with the remaining library open here, 'Delete the old copy' has it forget the moved backups and the moved project's notes; the staying project's entries are untouched", async () => {
    const f = await fixture();
    const made = await withBackups(f);
    await withNotes(f);
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    const rest = await openLibrary(f.lib.root, mkDeps());
    open.push(rest);
    const r = await openTestRepo(rest, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    const manifestBefore = await manifestOf(f.lib.root);
    const stateBefore = await stateOf(f.lib.root);
    expect(manifestBefore.backups.filter((b) => b.projectId === f.a.id)).toHaveLength(made.a!.length);
    expect(ofProject(stateBefore, f.a.id).failures).toBeDefined();
    const out = await deleteOldCopy(f.lib.root, res.confirmToken, { remainingRepo: r });
    expect(out.kept).toEqual([]);
    expect(await backupsOf(f.lib.root)).toEqual(made.b);
    // The moved backups and the moved project's notes are forgotten...
    const manifest = await manifestOf(f.lib.root);
    expect(manifest.backups.filter((b) => made.a!.includes(b.file))).toEqual([]);
    const st = await stateOf(f.lib.root);
    expect(ofProject(st, f.a.id)).toEqual({ failures: undefined, undestroyed: undefined, destructionProblems: undefined, oldCopiesUndestroyed: undefined, retries: {} });
    // ...and the staying project's are exactly as they were.
    expect(manifest.backups.filter((b) => b.projectId === f.b.id)).toEqual(manifestBefore.backups.filter((b) => b.projectId === f.b.id));
    expect(ofProject(st, f.b.id)).toEqual(ofProject(stateBefore, f.b.id));
    expect(st.owners).toEqual(stateBefore.owners); // owners are kept, as a prune keeps them
    expect((await listBackups(r, f.b.id)).map((b) => b.file)).toEqual(made.b);
  });

  it("R772 M1: without the remaining library open here (the service's usual case), or given another library, nothing of the old place's Backups bookkeeping is written", async () => {
    const f = await fixture();
    await withBackups(f);
    await withNotes(f);
    const dest = join(tmp, "Dest");
    const res = await executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    const moved = await openLibrary(dest, mkDeps());
    open.push(moved);
    const d = await openTestRepo(moved, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    const before = await hashes(join(f.lib.root, "Backups"));
    const bookkeeping = Object.fromEntries(["backups-manifest.json", "backups-state.json"].map((n) => [n, before[n]]));
    await deleteOldCopy(f.lib.root, res.confirmToken, { destRepo: d, remainingRepo: d });
    const after = await hashes(join(f.lib.root, "Backups"));
    expect(Object.fromEntries(["backups-manifest.json", "backups-state.json"].map((n) => [n, after[n]]))).toEqual(bookkeeping);
  });

  const UNMATCHED_ONE ="1 backup in the old library's Backups folder could not be matched to a project and was left where it is.";
  const unmatchedMany = (n: number) => `${n} backups in the old library's Backups folder could not be matched to a project and were left where they are.`;

  it("R772 M4: 'Delete the old copy' says that one backup it could not match to a project was left where it is, and never deletes it", async () => {
    const f = await fixture();
    await withBackups(f);
    const stray = "Unknown - backup - modified 2026-11-09 1200.zip";
    await writeFile(join(f.lib.root, "Backups", stray), "whose?");
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    const out = await deleteOldCopy(f.lib.root, res.confirmToken);
    expect(out.warnings.filter((w) => w.includes("could not be matched"))).toEqual([UNMATCHED_ONE]);
    expect(await readFile(join(f.lib.root, "Backups", stray), "utf8")).toBe("whose?");
  });

  it("R772 M4: with every backup matched, 'Delete the old copy' says nothing of it", async () => {
    const f = await fixture();
    await withBackups(f);
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    expect((await deleteOldCopy(f.lib.root, res.confirmToken)).warnings.filter((w) => w.includes("could not be matched"))).toEqual([]);
  });

  it("R772 M4: two such backups are said in the plural form, with the count in digits, and both stay", async () => {
    const f = await fixture();
    const made = await withBackups(f);
    const strays = ["Unknown - backup - modified 2026-11-09 1200.zip", "Other - backup - modified 2026-11-09 1300.zip.enc"];
    for (const s of strays) await writeFile(join(f.lib.root, "Backups", s), `whose? ${s}`);
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    const out = await deleteOldCopy(f.lib.root, res.confirmToken);
    expect(out.warnings.filter((w) => w.includes("could not be matched"))).toEqual([unmatchedMany(2)]);
    expect(await backupsOf(f.lib.root)).toEqual([...strays, ...made.b!].sort());
    for (const s of strays) expect(await readFile(join(f.lib.root, "Backups", s), "utf8")).toBe(`whose? ${s}`);
  });

  // FR-799 (part 1): the remaining library not open here at "Delete the old copy" (the service's usual case).
  const RECORD = "backups-moved-away.json";
  const recordAt = (root: string) => join(root, "Backups", RECORD);
  const openRemaining = async (root: string, deps: Deps = mkDeps()) => {
    const l = await openLibrary(root, deps);
    open.push(l);
    return { lib: l, repo: await openTestRepo(l, ring, { clock: () => now, tz: "UTC", scryptN: FAST }) };
  };
  const listedFiles = async (root: string) => (await manifestOf(root)).backups.map((b) => b.file).sort();

  it("FR-799: 'Delete the old copy' leaves a record of the moved backups' names alone; the remaining library's next writable opening forgets them and the moved project's notes, then removes the record", async () => {
    const f = await fixture();
    const made = await withBackups(f);
    await withNotes(f);
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    const manifestBefore = await manifestOf(f.lib.root);
    const stateBefore = await stateOf(f.lib.root);
    await deleteOldCopy(f.lib.root, res.confirmToken);
    expect(await backupsOf(f.lib.root)).toEqual(made.b);
    // The record: the moved backups' names, nothing else (no path); the books are not written from here.
    const record = await readFile(recordAt(f.lib.root), "utf8");
    expect(JSON.parse(record)).toEqual({ formatVersion: 1, forget: [...made.a!].sort() });
    expect(record).not.toContain(tmp);
    expect(record).not.toContain("/");
    expect(await manifestOf(f.lib.root)).toEqual(manifestBefore);
    // The next writable opening forgets them, through the library's own writer.
    const { repo: r } = await openRemaining(f.lib.root);
    expect(await listedFiles(f.lib.root)).toEqual(made.b);
    const st = await stateOf(f.lib.root);
    expect(ofProject(st, f.a.id)).toEqual({ failures: undefined, undestroyed: undefined, destructionProblems: undefined, oldCopiesUndestroyed: undefined, retries: {} });
    expect(ofProject(st, f.b.id)).toEqual(ofProject(stateBefore, f.b.id));
    expect(st.owners).toEqual(stateBefore.owners); // owners are kept, as a prune keeps them
    expect(await stat(recordAt(f.lib.root)).catch(() => null)).toBeNull();
    // A later backup, a prune and a restore work.
    now = new Date(now.getTime() + 3_600_000);
    const later = await backupProject(r, f.b.id, { locationEnv: env });
    const laterName = later.path.slice(later.path.lastIndexOf("/") + 1);
    expect((await listBackups(r, f.b.id)).map((b) => b.file)).toEqual([laterName, ...made.b!]);
    expect(await pruneBackups(r, f.b.id, 1)).toEqual(made.b);
    expect(await listedFiles(f.lib.root)).toEqual([laterName]);
    const restored = await restoreBackup(r, later.path);
    expect(r.listProjects().map((p) => p.id)).toContain(restored.projectId);
  });

  it("FR-799: a read-only opening leaves the record and the books as they are; the next writable opening forgets", async () => {
    const f = await fixture();
    const made = await withBackups(f);
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    await deleteOldCopy(f.lib.root, res.confirmToken);
    const before = await hashes(join(f.lib.root, "Backups"));
    const depsB = { ...mkDeps(), deviceId: "dev-B", hostname: "host-B", pid: process.pid + 1 };
    expect((await acquireLock(f.lib.root, depsB)).acquired).toBe(true);
    const ro = await openRemaining(f.lib.root);
    expect(ro.lib.mode).toBe("read-only");
    expect((await listBackups(ro.repo, f.b.id)).map((b) => b.file)).toEqual(made.b);
    expect(await hashes(join(f.lib.root, "Backups"))).toEqual(before);
    await ro.lib.close();
    await releaseLock(f.lib.root, depsB);
    await openRemaining(f.lib.root);
    expect(await listedFiles(f.lib.root)).toEqual(made.b);
    expect(await stat(recordAt(f.lib.root)).catch(() => null)).toBeNull();
  });

  it("FR-799: killed in 'Delete the old copy' after the record and before any removal, or after one: nothing that still exists is forgotten; once the deletion is done again, nothing gone stays listed", async () => {
    for (const after of [0, 1]) {
      const f = await fixture();
      const made = await withBackups(f);
      const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
      moveSeams.crashInDelete = { afterBackups: after };
      await expect(deleteOldCopy(f.lib.root, res.confirmToken)).rejects.toBeInstanceOf(SimulatedMoveCrash);
      const left = (await backupsOf(f.lib.root)).filter((n) => made.a!.includes(n));
      expect(left).toHaveLength(made.a!.length - after);
      const { lib: rest } = await openRemaining(f.lib.root);
      // What is still there is still listed; what is gone is not.
      expect(await listedFiles(f.lib.root)).toEqual([...left, ...made.b!].sort());
      expect(await stat(recordAt(f.lib.root)).catch(() => null)).toBeNull();
      await rest.close();
      await deleteOldCopy(f.lib.root, { confirm: true }, { deps: mkDeps() });
      expect(await backupsOf(f.lib.root)).toEqual(made.b);
      await openRemaining(f.lib.root);
      expect(await listedFiles(f.lib.root)).toEqual(made.b);
      for (const l of open.splice(0)) await l.close();
      await rm(join(tmp, "Src"), { recursive: true, force: true });
      await rm(join(tmp, "Dest"), { recursive: true, force: true });
      await rm(join(tmp, "config"), { recursive: true, force: true });
    }
  });

  it("FR-799 (R799 2): killed after one moved backup is removed, the moved project's notes stay while another of its recorded backups is still there, and go once the last is gone", async () => {
    const f = await fixture();
    const made = await withBackups(f);
    await withNotes(f);
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    const stateBefore = await stateOf(f.lib.root);
    moveSeams.crashInDelete = { afterBackups: 1 };
    await expect(deleteOldCopy(f.lib.root, res.confirmToken)).rejects.toBeInstanceOf(SimulatedMoveCrash);
    expect((await backupsOf(f.lib.root)).filter((n) => made.a!.includes(n))).toHaveLength(1);
    const { lib: rest } = await openRemaining(f.lib.root);
    expect(await stat(recordAt(f.lib.root)).catch(() => null)).toBeNull();
    expect(ofProject(await stateOf(f.lib.root), f.a.id)).toEqual(ofProject(stateBefore, f.a.id));
    await rest.close();
    await deleteOldCopy(f.lib.root, { confirm: true }, { deps: mkDeps() });
    await openRemaining(f.lib.root);
    const st = await stateOf(f.lib.root);
    expect(ofProject(st, f.a.id)).toEqual({ failures: undefined, undestroyed: undefined, destructionProblems: undefined, oldCopiesUndestroyed: undefined, retries: {} });
    expect(ofProject(st, f.b.id)).toEqual(ofProject(stateBefore, f.b.id));
  });

  it("FR-799 (R799 1): when the record cannot be written (its name taken by a folder; a write that fails), the moved backups are deleted all the same, as before the record, with the same result; the remaining library's list keeps their names", async () => {
    const results: Record<string, unknown> = {};
    for (const how of ["written", "folder", "fails"] as const) {
      const f = await fixture();
      const made = await withBackups(f);
      const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
      if (how === "folder") await mkdir(recordAt(f.lib.root));
      if (how === "fails") moveSeams.fail = { at: "moved-away-record" };
      const manifestBefore = await manifestOf(f.lib.root);
      const out = await deleteOldCopy(f.lib.root, res.confirmToken);
      results[how] = { filesDeleted: out.filesDeleted, kept: out.kept, warnings: out.warnings };
      expect(out.kept, how).toEqual([]);
      expect(await backupsOf(f.lib.root), how).toEqual(made.b);
      if (how === "fails") expect(moveSeams.fail, how).toBeUndefined();
      if (how !== "written") {
        // No record: the books keep the moved backups' names, as before this record existed.
        expect(await stat(recordAt(f.lib.root)).then((s) => s.isDirectory()).catch(() => null), how).toBe(how === "folder" ? true : null);
        expect(await manifestOf(f.lib.root), how).toEqual(manifestBefore);
      }
      for (const l of open.splice(0)) await l.close();
      await rm(join(tmp, "Src"), { recursive: true, force: true });
      await rm(join(tmp, "Dest"), { recursive: true, force: true });
      await rm(join(tmp, "config"), { recursive: true, force: true });
    }
    expect(results.folder).toEqual(results.written);
    expect(results.fails).toEqual(results.written);
  });

  it("FR-799: killed in the opening's pass after forgetting and before the record is removed: the next writable opening finishes it", async () => {
    const f = await fixture();
    const made = await withBackups(f);
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    await deleteOldCopy(f.lib.root, res.confirmToken);
    backupSeams.crashAt = "moved-away-before-record-removed";
    const first = await openRemaining(f.lib.root);
    expect(backupSeams.crashAt).toBeUndefined();
    expect(await listedFiles(f.lib.root)).toEqual(made.b);
    expect(await stat(recordAt(f.lib.root)).catch(() => null)).not.toBeNull();
    await first.lib.close();
    await openRemaining(f.lib.root);
    expect(await listedFiles(f.lib.root)).toEqual(made.b);
    expect(await stat(recordAt(f.lib.root)).catch(() => null)).toBeNull();
  });

  it("FR-799: a torn or foreign record is removed at the next writable opening and nothing is forgotten", async () => {
    for (const body of ["{ torn", JSON.stringify({ formatVersion: 2, forget: [] }), JSON.stringify({ formatVersion: 1, forget: ["../Projects/x - backup - modified 2026-11-09 1200.zip"] })]) {
      const f = await fixture();
      const made = await withBackups(f);
      const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
      await deleteOldCopy(f.lib.root, res.confirmToken);
      await writeFile(recordAt(f.lib.root), body);
      const manifestBefore = await manifestOf(f.lib.root);
      const stateBefore = await stateOf(f.lib.root);
      await openRemaining(f.lib.root);
      expect(await stat(recordAt(f.lib.root)).catch(() => null), body).toBeNull();
      expect(await manifestOf(f.lib.root), body).toEqual(manifestBefore);
      expect(await stateOf(f.lib.root), body).toEqual(stateBefore);
      expect((await listedFiles(f.lib.root)).filter((n) => made.a!.includes(n)), body).toEqual([...made.a!].sort());
      for (const l of open.splice(0)) await l.close();
      await rm(join(tmp, "Src"), { recursive: true, force: true });
      await rm(join(tmp, "Dest"), { recursive: true, force: true });
      await rm(join(tmp, "config"), { recursive: true, force: true });
    }
  });

  it("FR-799 (R799 3): a name with a control character in the record is skipped; the valid names beside it are acted on and the record is removed", async () => {
    const f = await fixture();
    const made = await withBackups(f);
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    await deleteOldCopy(f.lib.root, res.confirmToken);
    const odd = ["x\u0000 - backup - modified 2026-11-09 1200.zip", "y\u0007 - backup - modified 2026-11-09 1200.zip", "z\u007f - backup - modified 2026-11-09 1200.zip"];
    await writeFile(recordAt(f.lib.root), JSON.stringify({ formatVersion: 1, forget: [odd[0], ...made.a!, odd[1], odd[2]] }));
    await openRemaining(f.lib.root);
    expect(await listedFiles(f.lib.root)).toEqual(made.b);
    expect(await stat(recordAt(f.lib.root)).catch(() => null)).toBeNull();
  });

  it("FR-799 (R799 3): a record larger than 1 MB is invalid: nothing is forgotten, and it is removed", async () => {
    const f = await fixture();
    const made = await withBackups(f);
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    await deleteOldCopy(f.lib.root, res.confirmToken);
    const body = JSON.stringify({ formatVersion: 1, forget: [...made.a!].sort() });
    await writeFile(recordAt(f.lib.root), `${body}${" ".repeat(1024 * 1024 + 1 - body.length)}`);
    expect((await stat(recordAt(f.lib.root))).size).toBe(1024 * 1024 + 1);
    const manifestBefore = await manifestOf(f.lib.root);
    const stateBefore = await stateOf(f.lib.root);
    await openRemaining(f.lib.root);
    expect(await stat(recordAt(f.lib.root)).catch(() => null)).toBeNull();
    expect(await manifestOf(f.lib.root)).toEqual(manifestBefore);
    expect(await stateOf(f.lib.root)).toEqual(stateBefore);
    expect((await listedFiles(f.lib.root)).filter((n) => made.a!.includes(n))).toEqual([...made.a!].sort());
  });

  it("FR-799 (R799 3): a folder by the record's name is ignored and left: the opening succeeds and nothing is written", async () => {
    const f = await fixture();
    const made = await withBackups(f);
    const res = await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    await deleteOldCopy(f.lib.root, res.confirmToken);
    await rm(recordAt(f.lib.root));
    await mkdir(recordAt(f.lib.root));
    await writeFile(join(recordAt(f.lib.root), "inside.txt"), "not the app's");
    const before = await hashes(join(f.lib.root, "Backups"));
    const { repo: r } = await openRemaining(f.lib.root);
    expect((await listBackups(r, f.b.id)).map((b) => b.file)).toEqual(made.b);
    expect(await hashes(join(f.lib.root, "Backups"))).toEqual(before);
    expect((await stat(recordAt(f.lib.root))).isDirectory()).toBe(true);
    expect(await readFile(join(recordAt(f.lib.root), "inside.txt"), "utf8")).toBe("not the app's");
  });

  it("FR-799 (R779): a moved project's backups the move could not match (no manifest entry, no owner), listed by the remaining library's rebuilt list before the delete, are counted in the 'could not be matched' sentence", async () => {
    const f = await fixture();
    const made = await withBackups(f);
    // Neither the manifest nor the state's owners tell whose A's backups are.
    await writeFile(join(f.lib.root, "Backups", "backups-manifest.json"), "{ torn");
    const statePath = join(f.lib.root, "Backups", "backups-state.json");
    const st = JSON.parse(await readFile(statePath, "utf8")) as { owners: Record<string, string> };
    for (const n of made.a!) delete st.owners[n];
    await writeFile(statePath, JSON.stringify(st));
    const dest = join(tmp, "Dest");
    const res = await executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    expect((await backupsOf(dest)).filter((n) => made.a!.includes(n))).toEqual([]);
    // The remaining library opens and rebuilds its list from the backups themselves: they are A's now.
    const { lib: rest, repo: r } = await openRemaining(f.lib.root);
    expect((await listBackups(r, f.a.id)).map((b) => b.file).sort()).toEqual([...made.a!].sort());
    await rest.close();
    const out = await deleteOldCopy(f.lib.root, res.confirmToken);
    expect(out.warnings.filter((w) => w.includes("could not be matched"))).toEqual([unmatchedMany(made.a!.length)]);
    expect(await backupsOf(f.lib.root)).toEqual([...made.a!, ...made.b!].sort());
  });

  it("governance: a project whose rules refuse the new place is refused there with its backups; excluded, its backups stay and only the other's go", async () => {
    const f = await fixture(HIPAA_GOV, true);
    const made = await withBackups(f);
    const macEnv: LocationEnv = { ...env, platform: "darwin" };
    const dest = join(env.homeDir, "Library/CloudStorage/OneDrive-Contoso/Lib");
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env: macEnv })).rejects.toMatchObject({ code: "policy-denied" });
    await expect(stat(dest)).rejects.toThrow();
    await executeMove(f.lib, dest, { deps: mkDeps(), env: macEnv, excludeProjectIds: [f.b.id] });
    expect(await backupsOf(dest)).toEqual([...made.a!].sort());
    expect(await backupsOf(f.lib.root)).toEqual([...made.a!, ...made.b!].sort());
  });

  /** R772 I1: the split move of A with one of the old place's two Backups files torn; then "Delete the old copy". */
  async function tornSplit(torn: "backups-manifest.json" | "backups-state.json") {
    const f = await fixture();
    const made = await withBackups(f);
    await writeFile(join(f.lib.root, "Backups", torn), "{ torn");
    const dest = join(tmp, "Dest");
    const res = await executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });
    // A's backups, told through the file that can still be read, went with A.
    expect(await backupsOf(dest)).toEqual([...made.a!].sort());
    const atDest = await readdir(join(dest, "Backups"));
    const moved = await openLibrary(dest, mkDeps());
    open.push(moved);
    const r = await openTestRepo(moved, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
    expect((await listBackups(r, f.a.id)).map((b) => b.file).sort()).toEqual([...made.a!].sort());
    const out = await deleteOldCopy(f.lib.root, res.confirmToken, { destRepo: r });
    expect(out.kept).toEqual([]);
    expect(await backupsOf(f.lib.root)).toEqual(made.b);
    return { atDest };
  }

  it("R772 I1: a torn Backups manifest at the old place does not stop the split: A's backups go through the state's owners, no manifest is written at the new place (its library makes its own), and delete removes A's and keeps B's", async () => {
    const { atDest } = await tornSplit("backups-manifest.json");
    expect(atDest).not.toContain("backups-manifest.json");
    expect(atDest).toContain("backups-state.json");
  });

  it("R772 I1: a torn Backups state file at the old place does not stop the split: A's backups go through the manifest, no state is written at the new place, and delete removes A's and keeps B's", async () => {
    const { atDest } = await tornSplit("backups-state.json");
    expect(atDest).toContain("backups-manifest.json");
    expect(atDest).not.toContain("backups-state.json");
  });

  it("a whole move is unchanged: every backup and the manifest and state go as they are", async () => {
    const f = await fixture();
    await withBackups(f);
    const before = await hashes(join(f.lib.root, "Backups"));
    const dest = join(tmp, "Dest");
    await executeMove(f.lib, dest, { deps: mkDeps(), env });
    expect(await hashes(join(dest, "Backups"))).toEqual(before);
  });
});

describe("FR-977: a waiting note does not stop an interrupted move from being finished", () => {
  /** A well-formed waiting note (attention.ts parseRecord accepts it). */
  const waiting = (over: Partial<UnrecordedAudit> = {}): UnrecordedAudit => ({
    formatVersion: 1,
    id: newAttentionId(),
    kind: "audit-unrecorded",
    occurredAt: "2026-11-08T10:00:00.000Z",
    actor: "tester",
    device: "dev-A",
    action: "library.relink",
    details: { files: 1 },
    state: "ready",
    reason: "ENOSPC",
    ...over,
  });
  const notesAt = (root: string, folder: string) => readdir(join(root, folder, "attention")).catch(() => [] as string[]);
  const relinks = async (root: string, folder: string) => (await auditOf(root, folder)).filter((e) => e.action === "library.relink");
  /** An ordinary opening for writing, as the app makes after a move. */
  async function ordinaryOpening(root: string) {
    const lib = await openLibrary(root, mkDeps());
    open.push(lib);
    expect(lib.mode).toBe("read-write");
    return openTestRepo(lib, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
  }

  it("T1: stopped after the audit step with a relink note waiting: the next opening finishes the move, and the first ordinary opening delivers the note, once", async () => {
    const f = await fixture();
    const rec = waiting();
    await writeAttention(f.lib.root, f.a.folder, rec);
    // A real, readable note: without this line a malformed note could make the test pass for the wrong reason.
    expect(await projectWarnings(f.repo, f.a.id)).toContain("audit-unrecorded");
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "audit-move";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();

    // Before FR-977 the finishing refused here, at every opening: files differ, count 2 (the audit step's own opening
    // had recorded the note late, a line the finishing does not allow, and removed the note's file, which it expects).
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect(await readdir(dest)).not.toContain(".move-journal.json");

    // The move delivered nothing: the note is where it was copied, and no late line was written.
    expect(await notesAt(dest, f.a.folder)).toEqual([`${rec.id}.json`]);
    expect(await relinks(dest, f.a.folder)).toEqual([]);
    for (const fo of [f.a.folder, f.b.folder]) expect((await auditOf(dest, fo)).filter((e) => e.action === "library.move")).toHaveLength(1);

    // The first ordinary opening delivers it: one late entry, the warning, the note gone.
    const r = await ordinaryOpening(dest);
    const late = await relinks(dest, f.a.folder);
    expect(late).toHaveLength(1);
    expect(late[0]!.details).toMatchObject({ files: 1, attentionId: rec.id, recordedLate: { occurredAt: "2026-11-08T10:00:00.000Z", reason: "ENOSPC", by: "dev-A" } });
    expect(r.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: f.a.id, kind: "audit-recorded-late" }));
    expect(await notesAt(dest, f.a.folder)).toEqual([]);
    expect(await projectWarnings(r, f.a.id)).toEqual([]);
  });

  it("T2: a finishing that was itself cut short after it opened the new place: the next opening still finishes", async () => {
    const f = await fixture();
    const rec = waiting();
    await writeAttention(f.lib.root, f.a.folder, rec);
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "mark-old";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    moveSeams.fail = { at: "mark-complete" };
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ code: "ENOSPC" });
    // Before FR-977: refused, files differ, count 2 (the first finishing's own opening had delivered the note).
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect(await notesAt(dest, f.a.folder)).toEqual([`${rec.id}.json`]);
    expect(await relinks(dest, f.a.folder)).toEqual([]);
  });

  it("T3: a permissions note: the move changes nothing; the first ordinary opening restricts the file and records it, once", async () => {
    const f = await fixture();
    const sf = await f.repo.createSource(f.a.id, draft("Restored"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    const rel = sf.assets[0]!.path;
    await chmod(join(f.lib.root, rel), 0o644);
    const id = newAttentionId();
    await writeAttention(f.lib.root, f.a.folder, { formatVersion: 1, id, kind: "permissions-not-set", occurredAt: NOW, actor: "tester", device: "dev-A", sourceIds: [sf.source.id], action: "library.relink" });
    expect(await projectWarnings(f.repo, f.a.id)).toContain("permissions-not-set");
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "audit-move";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    // Before FR-977: refused, files differ, count 2.
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect((await stat(join(dest, rel))).mode & 0o777).toBe(0o644);
    expect(await notesAt(dest, f.a.folder)).toEqual([`${id}.json`]);
    const r = await ordinaryOpening(dest);
    expect((await stat(join(dest, rel))).mode & 0o777).toBe(0o600);
    expect((await auditOf(dest, f.a.folder)).filter((e) => e.action === "library.permissions-restricted")).toHaveLength(1);
    expect(await notesAt(dest, f.a.folder)).toEqual([]);
    expect(r.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: f.a.id, kind: "audit-recorded-late" }));
  });

  it("T4: an entry waiting in this computer's outbox for a moved project stays there through the move and is delivered by the first ordinary opening, once", async () => {
    const f = await fixture();
    const rec = waiting({ action: "library.reconnect", details: { hint: "host-A:Src" } });
    await writeOutbox(join(tmp, "config"), f.lib.id, f.a.id, rec);
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "audit-move";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    // Before FR-977: refused, files differ, count 1 (project A's audit log held the late line).
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect((await readOutbox(join(tmp, "config"), f.lib.id)).map((e) => e.record.id)).toEqual([rec.id]);
    await ordinaryOpening(dest);
    expect((await auditOf(dest, f.a.folder)).filter((e) => e.details?.attentionId === rec.id)).toHaveLength(1);
    expect(await readOutbox(join(tmp, "config"), f.lib.id)).toEqual([]);
  });

  it("T5: a move that is not interrupted leaves the note for the first ordinary opening too, where it is shown (R154 b)", async () => {
    const f = await fixture();
    const rec = waiting();
    await writeAttention(f.lib.root, f.a.folder, rec);
    const dest = join(tmp, "Dest");
    expect((await executeMove(f.lib, dest, { deps: mkDeps(), env })).verified).toBe(true);
    // Before FR-977 the move's own opening delivered the note here, and its warning was dropped: nobody was told.
    expect(await notesAt(dest, f.a.folder)).toEqual([`${rec.id}.json`]);
    expect(await relinks(dest, f.a.folder)).toEqual([]);
    const r = await ordinaryOpening(dest);
    expect(await relinks(dest, f.a.folder)).toHaveLength(1);
    expect(r.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: f.a.id, kind: "audit-recorded-late" }));
    expect(await notesAt(dest, f.a.folder)).toEqual([]);
  });

  it("T7: a reconnect at the new place while the move is unfinished keeps its entry on this computer; a finishing cut short after that is still finished at the next opening", async () => {
    const f = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "close-source";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    // What the reconnect route does after a finishing that could not finish: the folder opens read-only, and the
    // reconnect is kept on this computer, one entry for each project.
    const r = await reconnect(dest, f.lib.id, mkDeps(), { keyRing: ring });
    expect(r.library.readOnlyReason).toBe("move-incomplete");
    await r.library.close();
    expect((await readOutbox(join(tmp, "config"), f.lib.id)).map((e) => e.projectId).sort()).toEqual([f.a.id, f.b.id].sort());
    moveSeams.fail = { at: "mark-complete" };
    await expect(finishMoveAt(dest, mkDeps())).rejects.toMatchObject({ code: "ENOSPC" });
    // Before FR-977: refused, files differ, count 2 (the first finishing's own opening had written a late
    // library.reconnect line into each project's audit log).
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect(await readOutbox(join(tmp, "config"), f.lib.id)).toHaveLength(2);
    for (const fo of [f.a.folder, f.b.folder]) expect((await auditOf(dest, fo)).filter((e) => e.action === "library.reconnect")).toEqual([]);
  });

  // What FR-977 must leave as it was. The opening a move makes of its own new place differs from an ordinary one in the
  // waiting notes alone, and the other openings a move makes by itself are ordinary ones.

  it("the move's own entry, written through the opening the move makes of its new place, names who moved the library and carries the move's time", async () => {
    const f = await fixture();
    const dest = join(tmp, "Dest");
    expect((await executeMove(f.lib, dest, { deps: mkDeps(), env, actor: "mover", tz: "UTC" })).verified).toBe(true);
    for (const fo of [f.a.folder, f.b.folder]) {
      const moves = (await auditOf(dest, fo)).filter((e) => e.action === "library.move");
      expect(moves).toHaveLength(1);
      expect(moves[0]).toMatchObject({ actor: "mover", at: now.toISOString() });
    }
  });

  it("the same at a finishing: the move's entry names who opened the library there and carries the time of that opening", async () => {
    const f = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "close-source";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env, actor: "mover", tz: "UTC" })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    now = new Date(now.getTime() + 3_600_000);
    expect((await finishMoveAt(dest, mkDeps(), { actor: "finisher", tz: "UTC" }))?.verified).toBe(true);
    for (const fo of [f.a.folder, f.b.folder]) {
      const moves = (await auditOf(dest, fo)).filter((e) => e.action === "library.move");
      expect(moves).toHaveLength(1);
      expect(moves[0]).toMatchObject({ actor: "finisher", at: now.toISOString() });
    }
  });

  // Not a promise, only where things stand, in this test and the next: the entry is recorded late inside the move or the
  // deletion, in a repo whose warnings nobody reads, so nothing is said of it. Older than FR-977, which leaves both alone.
  it("a split: the opening the move makes of the library that stays behind is an ordinary one and records that library's waiting note late, as before; the moved project's note waits at the new place", async () => {
    const f = await fixture();
    const moved = waiting();
    const staying = waiting();
    await writeAttention(f.lib.root, f.a.folder, moved);
    await writeAttention(f.lib.root, f.b.folder, staying);
    const dest = join(tmp, "Dest");
    expect((await executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: [f.b.id] })).verified).toBe(true);
    const late = await relinks(f.lib.root, f.b.folder);
    expect(late).toHaveLength(1);
    expect(late[0]!.details).toMatchObject({ attentionId: staying.id, recordedLate: { occurredAt: "2026-11-08T10:00:00.000Z" } });
    expect(await notesAt(f.lib.root, f.b.folder)).toEqual([]);
    // The new place is the move's own: nothing was delivered there.
    expect(await notesAt(dest, f.a.folder)).toEqual([`${moved.id}.json`]);
    expect((await auditOf(dest, f.a.folder)).filter((e) => e.details?.attentionId === moved.id)).toEqual([]);
  });

  it("'Delete the old copy' while the new place is not open: its own opening of the new place is an ordinary one and records a note still waiting there late, as before", async () => {
    const f = await fixture();
    const rec = waiting();
    await writeAttention(f.lib.root, f.a.folder, rec);
    const dest = join(tmp, "Dest");
    const res = await executeMove(f.lib, dest, { deps: mkDeps(), env });
    expect(await notesAt(dest, f.a.folder)).toEqual([`${rec.id}.json`]);
    await deleteOldCopy(f.lib.root, res.confirmToken);
    const late = await relinks(dest, f.a.folder);
    expect(late).toHaveLength(1);
    expect(late[0]!.details).toMatchObject({ attentionId: rec.id, recordedLate: { occurredAt: "2026-11-08T10:00:00.000Z" } });
    expect(await notesAt(dest, f.a.folder)).toEqual([]);
    expect((await auditOf(dest, f.a.folder)).filter((e) => e.action === "library.old-copy-deleted")).toHaveLength(1);
  });
});

describe("FR-1113: the opening a move makes of its own new place tidies nothing", () => {
  const TORN = '{"torn":"cut o';
  const lastLog = async (dir: string) => join(dir, (await readdir(dir)).filter((n) => n.endsWith(".jsonl")).sort().at(-1)!);
  const removals = async (root: string, folder: string) => (await auditOf(root, folder)).filter((e) => e.action === "backup.prune");
  const append = async (path: string, text: string) => writeFile(path, (await readFile(path, "utf8")) + text);
  async function ordinaryOpening(root: string) {
    const lib = await openLibrary(root, mkDeps());
    open.push(lib);
    expect(lib.mode).toBe("read-write");
    return openTestRepo(lib, ring, { clock: () => now, tz: "UTC", scryptN: FAST });
  }
  /** Two backups of A, and the removal of the older one whose audit entry could not be written. */
  async function removalNotRecorded(f: Fixture) {
    for (let i = 0; i < 2; i++) {
      now = new Date(now.getTime() + 3_600_000);
      await backupProject(f.repo, f.a.id, { locationEnv: env });
    }
    seams.failAuditAppendFor = f.a.id;
    await expect(pruneBackups(f.repo, f.a.id, 1)).rejects.toMatchObject({ name: "PruneNotRecordedError" });
    seams.failAuditAppendFor = undefined;
  }
  /** The move stopped after its audit step; every copied file but library.json and the audit logs is as in the old copy. */
  async function cutAfterAudit(f: Fixture) {
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "audit-move";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env, sourceRepo: f.repo })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    moveSeams.crashAfter = undefined;
    await f.lib.close();
    return dest;
  }
  const own = (rel: string) => rel === ".lock" || rel.startsWith(".tmp/") || rel === ".move-journal.json" || rel === "MOVED.json" || rel === "library.json" || /(^|\/)audit\/[^/]+\.jsonl$/u.test(rel);
  async function expectAsCopied(f: Fixture, dest: string) {
    expect(await hashes(dest, own)).toEqual(await hashes(f.lib.root, own));
  }

  it("T1: a removal of old backups whose audit entry still waits: the move is finished at the next opening, and the first ordinary opening records the removal, once", async () => {
    const f = await fixture();
    await removalNotRecorded(f);
    const dest = await cutAfterAudit(f);
    await expectAsCopied(f, dest);
    expect(await removals(dest, f.a.folder)).toEqual([]);
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect(await removals(dest, f.a.folder)).toEqual([]);
    await ordinaryOpening(dest);
    const late = await removals(dest, f.a.folder);
    expect(late).toHaveLength(1);
    expect(late[0]!.details).toMatchObject({ recovered: true });
    await open.at(-1)!.close();
    await ordinaryOpening(dest);
    expect(await removals(dest, f.a.folder)).toHaveLength(1);
  });

  it("T2: a cut-off record of moved-away backups is copied, does not stop the finishing, and is removed at the first ordinary opening", async () => {
    const f = await fixture();
    const record = (root: string) => join(root, "Backups", "backups-moved-away.json");
    await writeFile(record(f.lib.root), "{ torn");
    const dest = await cutAfterAudit(f);
    expect(await readFile(record(dest), "utf8")).toBe("{ torn");
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect(await readFile(record(dest), "utf8")).toBe("{ torn");
    await ordinaryOpening(dest);
    expect(await stat(record(dest)).catch(() => null)).toBeNull();
  });

  /** A whole line of the sealed reasons that no entry of the log names. */
  const LONE_REASON = `${JSON.stringify({ seq: 99, hash: "x" })}\n`;

  it("T3: everything else an opening tidies stays as it was copied: the finishing succeeds, also when it is itself cut once, and the first ordinary opening tidies all of it", async () => {
    const f = await fixture(CLOUD_OK_GOV, true);
    const root = f.lib.root;
    // A consent form whose link to its consent was interrupted.
    const p = await f.repo.createParticipant(f.a.id, {});
    const c = await f.repo.createConsent(f.a.id, { participantId: p.id, scope: "audio", date: "2026-03-14" });
    await f.repo.createSource(f.a.id, { ...draft("Form"), participantIds: [p.id] }, [{ path: pdf, role: "original", handling: "copy" }], { provenance: { ...provenance(), externalKeys: { consentId: c.id } } });
    // A new recovery code saved and not yet put in place.
    seams.crashAt = "recovery-before-activate";
    await expect(f.repo.issueRecoveryCode(f.b.id, "correct horse battery")).rejects.toBeInstanceOf(SimulatedCrash);
    // The library's own audit log has an entry (a refused project), then cut-off lines everywhere but in the projects' audit logs.
    await expect(f.repo.createProject({ name: "No", governanceYaml: NEEDS_ENCRYPTION, encryption: { enabled: false } })).rejects.toThrow();
    await append(await lastLog(join(root, "audit")), TORN);
    await append(await lastLog(join(root, f.a.folder, "changes")), TORN);
    for (const [dir, name] of [["review", "pending.jsonl"], ["jobs", "journal.jsonl"]] as const) {
      await mkdir(join(root, f.a.folder, dir), { recursive: true });
      await writeFile(join(root, f.a.folder, dir, name), TORN);
    }
    await mkdir(join(root, "changes"), { recursive: true });
    await writeFile(join(root, "changes", "2026-11.jsonl"), TORN);
    await writeFile(join(root, "audit-reasons.jsonl"), `${LONE_REASON}${TORN}`);
    // Left-overs and a damaged record of earlier warnings.
    await mkdir(join(root, "Projects", ".creating-abc"));
    await writeFile(join(root, "Projects", ".creating-abc", "x.txt"), "left");
    await writeFile(join(root, "tags.json.tmp-0123456789abcdef"), "left");
    await writeFile(join(root, "recovery-warnings.json"), "{ torn");

    const dest = await cutAfterAudit(f);
    await expectAsCopied(f, dest);
    expect(await readFile(await lastLog(join(dest, "audit")), "utf8")).toBe(await readFile(await lastLog(join(root, "audit")), "utf8"));
    moveSeams.fail = { at: "mark-complete" };
    await expect(finishMoveAt(dest, mkDeps())).rejects.toThrow(/simulated/u);
    moveSeams.fail = undefined;
    await expectAsCopied(f, dest);
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);

    const r = await ordinaryOpening(dest);
    expect(r.integrityWarnings.map((w) => w.kind)).toEqual(expect.arrayContaining(["recovery-warnings-set-aside", "trimmed-incomplete-audit-line"]));
    expect((await r.getFieldwork(f.a.id)).consents[0]!.documentAssetId).toBeDefined();
    expect((await auditOf(dest, f.b.folder)).filter((e) => e.action === "key.recovery-activated")).toHaveLength(1);
    expect(await readdir(join(dest, "Projects"))).not.toContain(".creating-abc");
    expect(await readdir(dest)).not.toContain("tags.json.tmp-0123456789abcdef");
    expect(await readFile(join(dest, "audit-reasons.jsonl"), "utf8")).toBe(LONE_REASON); // only what was cut off goes (FR-1066)
    for (const file of [await lastLog(join(dest, "audit")), await lastLog(join(dest, f.a.folder, "changes")), join(dest, f.a.folder, "review", "pending.jsonl"), join(dest, f.a.folder, "jobs", "journal.jsonl"), join(dest, "changes", "2026-11.jsonl")]) {
      expect(await readFile(file, "utf8")).not.toContain("cut o");
    }
  });

  it("T4: a cut-off last line in a project's audit log: the move is finished, its own entry is recorded once, late, at the first ordinary opening", async () => {
    const f = await fixture();
    await append(await lastLog(join(f.lib.root, f.a.folder, "audit")), TORN);
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "audit-move";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    moveSeams.crashAfter = undefined;
    await f.lib.close();
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    await ordinaryOpening(dest);
    const log = await auditOf(dest, f.a.folder);
    expect(log.filter((e) => e.action === "audit.trimmed-incomplete-line")).toHaveLength(1);
    expect(log.filter((e) => e.action === "library.move")).toHaveLength(1);
  });

  it("T4: the same in a move that is not cut: its warning says why the entry could not be written, and never that the project refuses changes, which it does not", async () => {
    const f = await fixture();
    await append(await lastLog(join(f.lib.root, f.a.folder, "audit")), TORN);
    const dest = join(tmp, "Dest");
    const r = await executeMove(f.lib, dest, { deps: mkDeps(), env });
    expect(r.verified).toBe(true);
    expect(r.warnings).toEqual([expect.stringContaining(`(Refusing to append to ${await lastLog(join(dest, f.a.folder, "audit"))}: its last line is incomplete (interrupted write) and the file was left unchanged.`)]);
    expect(r.warnings.join()).not.toContain("refuses changes");
    const repo = await ordinaryOpening(dest);
    await repo.createSource(f.a.id, draft("Late paper"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    const log = await auditOf(dest, f.a.folder);
    for (const action of ["audit.trimmed-incomplete-line", "library.move"]) expect(log.filter((e) => e.action === action)).toHaveLength(1);
  });

  // The log is cut off and does not match this computer's record of its head as well: that is not written into the log then either.
  it.each([
    ["a cut-off line more, the record of the heads gone", false, true, "audit.anchor-missing", "anchor-missing"],
    ["the end of the last entry lost", true, false, "audit.anchor-mismatch", "truncated"],
    ["the end of the last entry lost, the record of the heads gone", true, true, "audit.anchor-missing", "anchor-missing"],
  ])("T4: a move that is not cut, %s: the same true warning, and the first ordinary opening records all of it, once", async (_name, endLost, headsGone, action, kind) => {
    const f = await fixture();
    const log = await lastLog(join(f.lib.root, f.a.folder, "audit"));
    if (endLost) await writeFile(log, (await readFile(log)).subarray(0, -10));
    else await append(log, TORN);
    if (headsGone) await rm(join(tmp, "config", "audit-anchors.json"));
    const dest = join(tmp, "Dest");
    const r = await executeMove(f.lib, dest, { deps: mkDeps(), env });
    expect(r.verified).toBe(true);
    expect(r.warnings).toEqual([expect.stringContaining("(Refusing to append to ")]);
    expect(r.warnings.join()).not.toContain("refuses changes");
    const repo = await ordinaryOpening(dest);
    expect(repo.integrityWarnings).toContainEqual(expect.objectContaining({ projectId: f.a.id, kind }));
    await repo.createSource(f.a.id, draft("Late paper"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    const events = await auditOf(dest, f.a.folder);
    for (const once of [action, "audit.trimmed-incomplete-line", "library.move"]) expect(events.filter((e) => e.action === once)).toHaveLength(1);
  });

  it("T4: a cut-off line in the change log only, the record of the heads gone: the whole audit log takes that finding in the move's own opening, before the move's entry", async () => {
    const f = await fixture();
    await append(await lastLog(join(f.lib.root, f.a.folder, "changes")), TORN);
    await rm(join(tmp, "config", "audit-anchors.json"));
    const dest = join(tmp, "Dest");
    expect((await executeMove(f.lib, dest, { deps: mkDeps(), env })).warnings).toEqual([]);
    await ordinaryOpening(dest);
    const actions = (await auditOf(dest, f.a.folder)).map((e) => e.action);
    expect(actions.slice(-3)).toEqual(["audit.anchor-missing", "library.move", "audit.trimmed-incomplete-line"]);
    for (const once of actions.slice(-3)) expect(actions.filter((x) => x === once)).toHaveLength(1);
  });

  // The next entry would go into a new file, where the cut-off line does not stand in its way: it would stay in the log for good.
  it.each([false, true])("T4: a cut-off line after a full file of the audit log (10,000 entries), the move cut: %s: the entry waits, and the first ordinary opening trims the line and records both", async (cut) => {
    const f = await fixture();
    const log = await lastLog(join(f.lib.root, f.a.folder, "audit"));
    let last = JSON.parse((await readFile(log, "utf8")).trim().split("\n").at(-1)!) as AuditEvent;
    let more = "";
    while (last.seq < AUDIT_SEGMENT_SIZE) {
      const { seq, hash, prevHash: _prevHash, ...rest } = last;
      last = sealEvent({ ...rest, action: "test.fill" }, { seq, hash });
      more += `${JSON.stringify(last)}\n`;
    }
    await append(log, more + TORN);
    let dest = join(tmp, "Dest");
    if (cut) {
      dest = await cutAfterAudit(f);
      expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    } else {
      const r = await executeMove(f.lib, dest, { deps: mkDeps(), env });
      expect(r.warnings).toEqual([expect.stringContaining(`(Refusing to append to ${join(dest, f.a.folder, "audit", "0001.jsonl")}: its last line is incomplete`)]);
    }
    expect(await readdir(join(dest, f.a.folder, "audit"))).toEqual(["0001.jsonl"]);
    await ordinaryOpening(dest);
    const events = await auditOf(dest, f.a.folder);
    for (const once of ["audit.trimmed-incomplete-line", "library.move"]) expect(events.filter((e) => e.action === once)).toHaveLength(1);
    await open.at(-1)!.close();
    expect((await ordinaryOpening(dest)).integrityWarnings).toEqual([]);
  });

  /** The move's own entry in A's log was cut off while it was written, and two finishings were cut after their audit step; the third finished. */
  async function threeNotesOfOneStep(f: Fixture) {
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "close-source";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    moveSeams.crashAfter = undefined;
    await f.lib.close();
    await append(await lastLog(join(dest, f.a.folder, "audit")), TORN);
    for (let i = 0; i < 2; i++) {
      moveSeams.fail = { at: "journal", after: "audit-move" };
      await expect(finishMoveAt(dest, mkDeps())).rejects.toThrow(/simulated/u);
    }
    moveSeams.fail = undefined;
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    expect(await readdir(join(dest, f.a.folder, "attention"))).toHaveLength(3);
    return dest;
  }
  const lateSaid = (r: Repo) => r.integrityWarnings.filter((w) => w.kind === "audit-recorded-late").map((w) => w.detail);
  const ONE_LATE = [expect.stringMatching(/^1 action\(s\) /u)];

  it("T6: the move's own entry cut off while it was written, and the finishing cut twice: finished at the third opening; the entry stands once and is counted once", async () => {
    const f = await fixture();
    const dest = await threeNotesOfOneStep(f);
    const r = await ordinaryOpening(dest);
    expect((await auditOf(dest, f.a.folder)).filter((e) => e.action === "library.move")).toHaveLength(1);
    expect(await readdir(join(dest, f.a.folder, "attention"))).toEqual([]);
    expect(lateSaid(r)).toEqual(ONE_LATE);
  });

  it("T6: the first ordinary opening cut in the middle, the entry written and its notes still there: the next one adds no entry, removes the notes and counts one", async () => {
    const f = await fixture();
    const dest = await threeNotesOfOneStep(f);
    attentionSeams.crashAt = "after-late-append";
    await expect(ordinaryOpening(dest)).rejects.toBeInstanceOf(SimulatedCrash);
    await open.at(-1)!.close();
    expect(await readdir(join(dest, f.a.folder, "attention"))).toHaveLength(3);
    const r = await ordinaryOpening(dest);
    expect((await auditOf(dest, f.a.folder)).filter((e) => e.action === "library.move")).toHaveLength(1);
    expect(await readdir(join(dest, f.a.folder, "attention"))).toEqual([]);
    expect(lateSaid(r)).toEqual(ONE_LATE);
  });

  it("T7: a split stopped after its audit step, with a cut-off change line in a project that moves: finished, and tidied by the first ordinary opening", async () => {
    const f = await fixture();
    await append(await lastLog(join(f.lib.root, f.a.folder, "changes")), TORN);
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "audit-move";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: [f.b.id] })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    moveSeams.crashAfter = undefined;
    await f.lib.close();
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    const log = async () => readFile(await lastLog(join(dest, f.a.folder, "changes")), "utf8");
    expect(await log()).toContain("cut o");
    await ordinaryOpening(dest);
    expect(await log()).not.toContain("cut o");
  });

  it("T5: a move that is not cut leaves the tidying to the first ordinary opening as well", async () => {
    const f = await fixture();
    await removalNotRecorded(f);
    const dest = join(tmp, "Dest");
    expect((await executeMove(f.lib, dest, { deps: mkDeps(), env, sourceRepo: f.repo })).verified).toBe(true);
    await expectAsCopied(f, dest);
    await ordinaryOpening(dest);
    expect(await removals(dest, f.a.folder)).toHaveLength(1);
  });
});

/** What this computer keeps of the audit logs outside every library (`audit-anchors.json`), and the logs themselves. */
const recordFile = () => join(tmp, "config", "audit-anchors.json");
const recordsNow = async () => (JSON.parse(await readFile(recordFile(), "utf8")) as { anchors: Record<string, { seq: number; hash: string; pictureComments?: unknown }> }).anchors;
const logFile = (root: string, folder: string) => join(root, ...folder.split("/"), "audit", "0001.jsonl");
const logLines = async (p: string) => (await readFile(p, "utf8")).split("\n").filter(Boolean);
const actionsOf = async (root: string, folder: string) => (await auditOf(root, folder)).map((e) => e.action);
const warningsOf = (r: Repo) => r.integrityWarnings.map((w) => [w.projectId, w.kind]);
const INTACT = { ok: true, anchored: true, alteredAt: [] };
async function addProject(r: Repo, name: string, governanceYaml = CLOUD_OK_GOV): Promise<{ id: string; folder: string }> {
  const p = (await r.createProject({ name, governanceYaml, encryption: { enabled: false } })).project;
  await r.createSource(p.id, draft(name), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
  return { id: p.id, folder: p.folder };
}
/** A refused project: an entry of this computer in the library's own audit log (its own name each time: a repeated refusal is recorded once a day). */
let refused = 0;
const ownEntry = (r: Repo) => expect(r.createProject({ name: `Refused ${++refused}`, governanceYaml: NEEDS_ENCRYPTION, encryption: { enabled: false } })).rejects.toThrow();
async function openAgain(root: string): Promise<{ lib: Library; repo: Repo }> {
  const lib = await openLibrary(root, mkDeps());
  open.push(lib);
  return { lib, repo: await openTestRepo(lib, new KeyRing(), { clock: () => now, tz: "UTC", scryptN: FAST }) };
}
/** The whole log made anew with its first entry changed: a chain that verifies. */
function madeAnew(lines: string[]): string[] {
  let prev: { seq: number; hash: string } | null = null;
  return lines.map((line, i) => {
    const { hash: _h, prevHash: _p, seq: _s, ...e } = JSON.parse(line) as AuditEvent;
    const sealed: AuditEvent = sealEvent(i === 0 ? { ...e, actor: "nobody" } : e, prev);
    prev = { seq: sealed.seq, hash: sealed.hash };
    return JSON.stringify(sealed);
  });
}
const SPOILS = ["cut", "made anew", "changed", "emptied", "deleted"] as const;
async function spoil(path: string, how: (typeof SPOILS)[number]): Promise<void> {
  if (how === "deleted") return rm(path);
  const l = await logLines(path);
  const to = how === "cut" ? l.slice(0, -1) : how === "made anew" ? madeAnew(l) : how === "emptied" ? [] : l.map((s, i) => (i === 0 ? s.replace('"dev-A"', '"dev-X"') : s));
  await writeFile(path, to.map((s) => `${s}\n`).join(""));
}

describe("FR-1111: after a split, the projects that stayed are not said to be altered", () => {
  /** The fixture with a third project C that stays, and an entry of this computer in the library's own log. */
  async function withKept() {
    const f = await fixture();
    const c = await addProject(f.repo, "C");
    await ownEntry(f.repo);
    const before = { c: await actionsOf(f.lib.root, c.folder), lib: await actionsOf(f.lib.root, ".") };
    return { ...f, c, before, dest: join(tmp, "Dest"), opts: { deps: mkDeps(), env, excludeProjectIds: [c.id] } };
  }
  type Kept = Awaited<ReturnType<typeof withKept>>;

  /** The library that stayed: C gained exactly `library.split`, its own log nothing; both checks good; nothing said. */
  async function assertStayedClean(f: Kept) {
    const rest = await openAgain(f.lib.root);
    expect([rest.lib.mode, rest.lib.id === f.lib.id]).toEqual(["read-write", false]);
    expect((await actionsOf(f.lib.root, f.c.folder)).slice(f.before.c.length)).toEqual(["library.split"]);
    expect((await actionsOf(f.lib.root, ".")).slice(f.before.lib.length)).toEqual([]);
    expect(warningsOf(rest.repo)).toEqual([]);
    expect(await rest.repo.verifyAudit(f.c.id)).toMatchObject(INTACT);
    expect(await rest.repo.verifyLibraryAudit()).toMatchObject(INTACT);
    return rest;
  }

  it("an uninterrupted split: the project that stayed gains exactly library.split, the library's own log nothing, and both checks are good", async () => {
    const f = await withKept();
    await executeMove(f.lib, f.dest, f.opts);
    const rest = await assertStayedClean(f);
    // Only what stayed has a record under the new id: nothing is carried over for a project that went.
    expect(Object.keys(await recordsNow()).filter((k) => k.startsWith(`${rest.lib.id}/`)).sort()).toEqual([`${rest.lib.id}/${f.c.id}`, `${rest.lib.id}/*`].sort());
    const moved = await openAgain(f.dest);
    expect(warningsOf(moved.repo)).toEqual([]);
    expect(await moved.repo.verifyAudit(f.a.id)).toMatchObject(INTACT);
  });

  for (const cut of ["mark-old", "register", "close-source", "audit-split", "audit-move"] as const) {
    for (const between of [false, true]) {
      it(`a split cut after "${cut}"${between ? ", the library that stayed opened in between" : ""}, then finished: the same, and no opening says anything`, async () => {
        const f = await withKept();
        moveSeams.crashAfter = cut;
        await expect(executeMove(f.lib, f.dest, f.opts)).rejects.toBeInstanceOf(SimulatedMoveCrash);
        await f.lib.close();
        if (between) {
          const rest = await openAgain(f.lib.root);
          expect(warningsOf(rest.repo)).toEqual([]);
          expect(await rest.repo.verifyAudit(f.c.id)).toMatchObject(INTACT);
          await rest.lib.close();
        }
        expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
        await assertStayedClean(f);
      });
    }
  }

  it("a split whose marking stopped after the first moved project, then finished: the same; half marked, its old library is still compared in full (green before FR-1111 too)", async () => {
    const f = await withKept();
    moveSeams.fail = { at: "split-mark", afterFolders: 1 };
    await expect(executeMove(f.lib, f.dest, f.opts)).rejects.toThrow();
    moveSeams.fail = undefined;
    await f.lib.close();
    const whole = await readFile(logFile(f.lib.root, f.c.folder));
    await spoil(logFile(f.lib.root, f.c.folder), "cut");
    const half = await openAgain(f.lib.root);
    expect([half.lib.mode, half.lib.readOnlyReason]).toEqual(["read-only", "moved"]);
    expect(warningsOf(half.repo)).toEqual([[f.c.id, "truncated"]]);
    await half.lib.close();
    await writeFile(logFile(f.lib.root, f.c.folder), whole);
    expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
    await assertStayedClean(f);
  });

  // Really altered: found as what it is (a mismatch with the record carried over), not as a missing record.
  for (const when of ["before the split", "while the split is cut"] as const) {
    for (const how of SPOILS) {
      it(`the log of a project that stays and the library's own log, really ${how} ${when}: both are recorded as a mismatch, and the checks are not good`, async () => {
        const f = await withKept();
        const alter = async () => {
          await spoil(logFile(f.lib.root, f.c.folder), how);
          await spoil(logFile(f.lib.root, "."), how);
        };
        if (when === "before the split") {
          await alter();
          await executeMove(f.lib, f.dest, f.opts);
        } else {
          moveSeams.crashAfter = "register";
          await expect(executeMove(f.lib, f.dest, f.opts)).rejects.toBeInstanceOf(SimulatedMoveCrash);
          await f.lib.close();
          await alter();
          expect((await finishMoveAt(f.dest, mkDeps()))?.verified).toBe(true);
        }
        // The library's own log holds one entry, so its cut leaves it empty.
        const kind = { cut: "truncated", "made anew": "head-mismatch", changed: "chain-broken", emptied: "empty", deleted: "empty" }[how];
        const rest = await openAgain(f.lib.root);
        for (const [folder, k, check] of [
          [f.c.folder, kind, await rest.repo.verifyAudit(f.c.id)],
          [".", how === "cut" ? "empty" : kind, await rest.repo.verifyLibraryAudit()],
        ] as const) {
          const said = (await auditOf(f.lib.root, folder)).filter((e) => e.action.startsWith("audit.anchor"));
          // A broken chain stays broken: it is recorded at the split's own opening and at this one (it was before FR-1111 too).
          expect(said.map((e) => [e.action, e.details?.kind]), folder).toEqual(Array(how === "changed" ? 2 : 1).fill(["audit.anchor-mismatch", k]));
          expect(check.ok, folder).toBe(false);
        }
      });
    }
  }

  it("a log cut short after the split is found at the next opening (green before FR-1111 too)", async () => {
    const f = await withKept();
    await executeMove(f.lib, f.dest, f.opts);
    await spoil(logFile(f.lib.root, f.c.folder), "cut");
    expect(warningsOf((await openAgain(f.lib.root)).repo)).toEqual([[f.c.id, "truncated"]]);
  });

  it("a damaged record file before the split: nothing is carried over, the split goes on, and the missing record is recorded, as before (R82; green before FR-1111 too)", async () => {
    const f = await withKept();
    await writeFile(recordFile(), "{ torn");
    expect((await executeMove(f.lib, f.dest, f.opts)).verified).toBe(true);
    expect((await actionsOf(f.lib.root, f.c.folder)).slice(f.before.c.length)).toEqual(["audit.anchor-missing", "library.split"]);
  });

  it("the approval of picture comments stays with the project that stays; a project without one, and one whose approval was taken back, get none", async () => {
    const off = `${CLOUD_OK_GOV}consent:\n  instagramPictureComments: false\n`;
    const on = off.replace("Comments: false", "Comments: true");
    const f = await fixture();
    const kept = await addProject(f.repo, "C", off);
    const never = await addProject(f.repo, "D", off);
    const takenBack = await addProject(f.repo, "E", off);
    const set = async (id: string, yaml: string, action: "enable" | "disable") =>
      f.repo.setGovernance(id, yaml, { baseSha256: (await f.repo.getGovernance(id)).sha256, ...(action === "enable" ? { pictureComments: { action, reason: "Study amendment", by: "Reviewer" } } : {}) });
    await set(kept.id, on, "enable");
    await set(takenBack.id, on, "enable");
    await set(takenBack.id, off, "disable");
    const ids = [kept.id, never.id, takenBack.id];
    const approved = (r: Repo) => Promise.all(ids.map((id) => r.hasPictureCommentApproval(id)));
    expect(await approved(f.repo)).toEqual([true, false, false]);
    await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env, excludeProjectIds: ids });
    const rest = await openAgain(f.lib.root);
    expect(await approved(rest.repo)).toEqual([true, false, false]);
    const records = await recordsNow();
    expect(ids.map((id) => records[`${rest.lib.id}/${id}`]?.pictureComments !== undefined)).toEqual([true, false, false]);
  });

  it("two splits one after the other: the project that stayed through both gains library.split twice and nothing else", async () => {
    const f = await fixture();
    const c = await addProject(f.repo, "C");
    const d = await addProject(f.repo, "D");
    await ownEntry(f.repo);
    const before = await actionsOf(f.lib.root, d.folder);
    await executeMove(f.lib, join(tmp, "N1"), { deps: mkDeps(), env, excludeProjectIds: [c.id, d.id] });
    const rest = await openAgain(f.lib.root);
    await executeMove(rest.lib, join(tmp, "N2"), { deps: mkDeps(), env, excludeProjectIds: [d.id] });
    // D alone is left: what the first split took stays away too (FR-1138), so nothing at all is said.
    const last = await openAgain(f.lib.root);
    expect(last.repo.listProjects().map((p) => p.id)).toEqual([d.id]);
    expect(warningsOf(last.repo)).toEqual([]);
    expect((await actionsOf(f.lib.root, d.folder)).slice(before.length)).toEqual(["library.split", "library.split"]);
    expect(await last.repo.verifyAudit(d.id)).toMatchObject(INTACT);
    expect(await last.repo.verifyLibraryAudit()).toMatchObject(INTACT);
  });

  /** Nothing switched, marked or listed; the library is still open under its own id. */
  async function assertNotSwitched(f: Kept) {
    expect((JSON.parse(await readFile(join(f.lib.root, "library.json"), "utf8")) as { libraryId: string }).libraryId).toBe(f.lib.id);
    for (const root of [f.lib.root, f.dest]) expect((await walkFiles(root)).filter((r) => r.endsWith("MOVED.json"))).toEqual([]);
    expect(await listUnfinishedMoves(mkDeps())).toEqual([]);
    expect(await listPendingOldCopies(mkDeps())).toEqual([]);
    expect(isClosed(f.lib)).toBe(false);
  }

  it("a record file that cannot be read stops the split before anything is copied; once it can be read, the split works", async () => {
    const f = await withKept();
    const aside = `${recordFile()}.aside`;
    await rename(recordFile(), aside);
    await mkdir(recordFile());
    await expect(executeMove(f.lib, f.dest, f.opts)).rejects.toThrow();
    expect(await stat(f.dest).catch(() => null)).toBeNull();
    await assertNotSwitched(f);
    await rm(recordFile(), { recursive: true });
    await rename(aside, recordFile());
    expect((await executeMove(f.lib, f.dest, f.opts)).verified).toBe(true);
    await assertStayedClean(f);
  });

  it("a whole move does not need the record file: one that cannot be read does not stop it (green before FR-1111 too)", async () => {
    const f = await withKept();
    await rm(recordFile());
    await mkdir(recordFile());
    expect((await executeMove(f.lib, f.dest, { deps: mkDeps(), env })).verified).toBe(true);
  });

  for (const how of ["read", "written"] as const) {
    it(`a record file that can no longer be ${how} once everything is copied stops the split before anything is switched; a second try works, and the old records are as they were`, async () => {
      const f = await withKept();
      const records = await recordsNow();
      const aside = `${recordFile()}.aside`;
      const real = fs.renameSync;
      let restore: () => Promise<void> = async () => {};
      const onProgress = async (p: { phase: string }) => {
        if (p.phase !== "switch") return;
        if (how === "read") {
          await rename(recordFile(), aside);
          await mkdir(recordFile());
          restore = async () => {
            await rm(recordFile(), { recursive: true });
            await rename(aside, recordFile());
          };
        } else {
          const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
            if (String(to) === recordFile()) throw Object.assign(new Error("no space left (simulated)"), { code: "ENOSPC" });
            real(from, to);
          });
          syncBuiltinESMExports();
          restore = async () => {
            spy.mockRestore();
            syncBuiltinESMExports();
          };
        }
      };
      try {
        await expect(executeMove(f.lib, f.dest, { ...f.opts, onProgress })).rejects.toThrow();
        await assertNotSwitched(f);
      } finally {
        await restore();
      }
      expect(await recordsNow()).toEqual(records);
      expect((await executeMove(f.lib, f.dest, f.opts)).verified).toBe(true);
      const after = await recordsNow();
      expect(after[`${f.lib.id}/${f.c.id}`]).toEqual(records[`${f.lib.id}/${f.c.id}`]);
      await assertStayedClean(f);
    });
  }
});

describe("FR-1138: a later split leaves the projects of the earlier ones where they went", () => {
  const src = () => join(tmp, "Src");
  const names = (r: Repo) => r.listProjects().map((p) => p.name).sort().join(",");
  const metaFile = () => join(src(), "library.json");
  const metaNow = async (root = src()) => JSON.parse(await readFile(join(root, "library.json"), "utf8")) as { libraryId: string; splitFrom?: string; movedAway?: string[] };
  const markOf = (folder: string, root = src()) => join(root, ...folder.split("/"), "MOVED.json");
  /** File times differ after it (a mark counts only while project.json is not newer). */
  const later = () => new Promise((r) => setTimeout(r, 25));
  const otherComputer = (): Deps => ({ ...mkDeps(), deviceId: "dev-B", hostname: "host-B", pid: 99, appConfigDir: join(tmp, "configB") });
  async function openAs(root: string, d: Deps): Promise<{ lib: Library; repo: Repo }> {
    const lib = await openLibrary(root, d);
    open.push(lib);
    return { lib, repo: await openTestRepo(lib, new KeyRing(), { clock: () => now, tz: "UTC", scryptN: FAST }) };
  }
  /** What the library at `root` lists now. */
  async function listed(root = src()): Promise<string> {
    const x = await openAs(root, mkDeps());
    const n = names(x.repo);
    await x.lib.close();
    return n;
  }
  /** Splits the projects named `which` off to `dest`; every other project stays. */
  const take = (cur: { lib: Library; repo: Repo }, dest: string, which: string[], d: Deps = mkDeps()) =>
    executeMove(cur.lib, join(tmp, dest), { deps: d, env, excludeProjectIds: cur.repo.listProjects().filter((p) => !which.includes(p.name)).map((p) => p.id) });

  /** The projects A, B, C, D; the first split takes A and B to N1. */
  async function one() {
    const f = await fixture();
    const c = await addProject(f.repo, "C");
    const d = await addProject(f.repo, "D");
    const first = await take(f, "N1", ["A", "B"]);
    return { ...f, c, d, first, id1: f.lib.id };
  }
  /** Then the second split takes C to N2. */
  async function two() {
    const f = await one();
    const rest = await openAgain(src());
    await take(rest, "N2", ["C"]);
    return { ...f, id2: rest.lib.id };
  }
  /** What library.json lists for one project: its folder's name and its id, each with the library id its mark names. */
  const keysOf = (markLibraryId: string, p: { id: string; folder: string }) =>
    [`folder\n${p.folder.slice("Projects/".length).toLowerCase()}`, `project\n${p.id}`].map((k) => createHash("sha256").update(`${markLibraryId}\n${k}`).digest("hex"));

  it("after two splits only what stayed is listed, indexed and planned; the earlier marks are as they were; library.json holds no name of a project in clear", async () => {
    const f = await one();
    const marks = await Promise.all([f.a, f.b].map((p) => readFile(markOf(p.folder), "utf8")));
    const rest = await openAgain(src());
    expect(names(rest.repo)).toBe("C,D");
    await take(rest, "N2", ["C"]);
    const last = await openAgain(src());
    expect(names(last.repo)).toBe("D");
    expect(last.repo.integrityWarnings).toEqual([]);
    const { listProjectEntries } = await import("./index/changes.js");
    expect((await listProjectEntries(src())).length).toBe(1);
    const plan = await planMove(last.lib, join(tmp, "N3"), env);
    expect([plan.perProject.map((p) => p.name), plan.projectsMovedAway]).toEqual([["D"], [f.a.folder, f.b.folder, f.c.folder]]);
    expect(await Promise.all([f.a, f.b].map((p) => readFile(markOf(p.folder), "utf8")))).toEqual(marks);
    for (const root of [src(), join(tmp, "N2")]) {
      const meta = await metaNow(root);
      for (const k of meta.movedAway ?? []) expect(k).toMatch(/^[0-9a-f]{64}$/u);
      for (const p of [f.a, f.b, f.c, f.d]) expect(JSON.stringify(meta)).not.toContain(p.id);
      expect(JSON.stringify(meta)).not.toContain("Projects/");
    }
  });

  it("two splits, then a whole move: only what stayed goes along", async () => {
    await two();
    const rest = await openAgain(src());
    await executeMove(rest.lib, join(tmp, "Whole"), { deps: mkDeps(), env });
    expect(await listed(join(tmp, "Whole"))).toBe("D");
    expect(await readdir(join(tmp, "Whole", "Projects"))).toEqual(["D"]);
  });

  it("three splits, one project each: every split takes its own project only, and none comes back", async () => {
    const f = await fixture();
    await addProject(f.repo, "C");
    await addProject(f.repo, "D");
    let cur: { lib: Library; repo: Repo } = f;
    const seen: string[] = [];
    for (const p of ["A", "B", "C"]) {
      await take(cur, `N-${p}`, [p]);
      cur = await openAgain(src());
      seen.push(names(cur.repo));
    }
    expect(seen).toEqual(["B,C,D", "C,D", "D"]);
    expect([await listed(join(tmp, "N-A")), await listed(join(tmp, "N-B")), await listed(join(tmp, "N-C"))]).toEqual(["A", "B", "C"]);
  });

  for (const cut of ["switching-journal", "half", "mark-old", "register", "close-source", "audit-split", "audit-move"] as const) {
    it(`the second split cut at "${cut}", the old place opened in between, then finished: what the first split took stays away${cut === "switching-journal" ? " (green before FR-1138 too: nothing was switched)" : ""}`, async () => {
      await one();
      const rest = await openAgain(src());
      await addProject(rest.repo, "C2");
      if (cut === "half") moveSeams.fail = { at: "split-mark", afterFolders: 1 };
      else moveSeams.crashAfter = cut;
      await expect(take(rest, "N2", ["C", "C2"])).rejects.toThrow();
      moveSeams.fail = undefined;
      await rest.lib.close();
      const between = await openAgain(src());
      // Half marked, the old place is read-only, with the project not marked yet still there.
      expect([between.lib.mode, names(between.repo)]).toEqual(cut === "switching-journal" ? ["read-write", "C,C2,D"] : cut === "half" ? ["read-only", "C2,D"] : ["read-write", "D"]);
      await between.lib.close();
      const done = await finishMoveAt(join(tmp, "N2"), mkDeps());
      expect(done?.verified).toBe(cut === "switching-journal" ? undefined : true);
      const after = await openAgain(src());
      expect([after.lib.mode, names(after.repo)]).toEqual(["read-write", cut === "switching-journal" ? "C,C2,D" : "D"]);
    });
  }

  it("moved whole, split back into the emptied old place, then split again: what went back stays away", async () => {
    const f = await fixture();
    await addProject(f.repo, "C");
    await addProject(f.repo, "D");
    const whole = await executeMove(f.lib, join(tmp, "Mid"), { deps: mkDeps(), env });
    await deleteOldCopy(src(), whole.confirmToken);
    await take(await openAgain(join(tmp, "Mid")), "Src", ["A", "B"]);
    await take(await openAgain(join(tmp, "Mid")), "N2", ["C"]);
    expect([await listed(join(tmp, "Mid")), await listed()]).toEqual(["D", "A,B"]);
  });

  it("the old copy of the first split deleted after the second: its folders go whole, and nothing is called damaged", async () => {
    const f = await two();
    const rest = await openAgain(src());
    await rest.lib.close();
    const out = await deleteOldCopy(src(), f.first.confirmToken);
    expect([out.kept, out.leftovers]).toEqual([[], []]);
    for (const p of [f.a, f.b]) expect(await walkFiles(join(src(), p.folder))).toEqual([]);
    const after = await openAgain(src());
    expect([names(after.repo), after.repo.integrityWarnings]).toEqual(["D", []]);
  });

  it("the whole folder copied by hand after two splits, file times kept: the copy lists what stayed only", async () => {
    await two();
    await cp(src(), join(tmp, "Copy"), { recursive: true, preserveTimestamps: true });
    expect(await listed(join(tmp, "Copy"))).toBe("D");
  });

  it("a moved folder renamed by hand is known by its project; one without its project.json by its name, whatever its capitals and the form of its accents", async () => {
    const f = await fixture();
    const e = await addProject(f.repo, "\u00c9t\u00e9");
    await addProject(f.repo, "C");
    await addProject(f.repo, "D");
    await take(f, "N1", ["A", "B", "\u00c9t\u00e9"]);
    await take(await openAgain(src()), "N2", ["C"]);
    await rename(join(src(), f.a.folder), join(src(), "Projects", "A by hand"));
    await rename(join(src(), e.folder), join(src(), "Projects", "e\u0301te\u0301"));
    for (const folder of [f.b.folder, "Projects/e\u0301te\u0301"]) await rm(join(src(), folder, "project.json"));
    const last = await openAgain(src());
    expect([names(last.repo), last.repo.integrityWarnings]).toEqual(["D", []]);
  });

  it("an earlier mark that cannot be read while the second split writes counts again once it can be read", async () => {
    const f = await one();
    const rest = await openAgain(src());
    const mark = await readFile(markOf(f.a.folder), "utf8");
    moveSeams.crashAfter = "switching-journal";
    await expect(take(rest, "N2", ["C"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await rest.lib.close();
    await rm(markOf(f.a.folder));
    await mkdir(markOf(f.a.folder));
    expect((await completeMove(join(tmp, "N2"), mkDeps(), env)).verified).toBe(true);
    await rm(markOf(f.a.folder), { recursive: true });
    await writeFile(markOf(f.a.folder), mark);
    expect(await listed()).toBe("D");
  });

  it("the first split's mark that cannot be read while a third split writes counts again once it can be read", async () => {
    const f = await fixture();
    for (const n of ["C", "D", "E"]) await addProject(f.repo, n);
    await take(f, "N1", ["A", "B"]);
    await take(await openAgain(src()), "N2", ["C"]);
    const rest = await openAgain(src());
    const mark = await readFile(markOf(f.a.folder), "utf8");
    moveSeams.crashAfter = "switching-journal";
    await expect(take(rest, "N3", ["E"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await rest.lib.close();
    await rm(markOf(f.a.folder));
    await mkdir(markOf(f.a.folder));
    expect((await completeMove(join(tmp, "N3"), mkDeps(), env)).verified).toBe(true);
    await rm(markOf(f.a.folder), { recursive: true });
    await writeFile(markOf(f.a.folder), mark);
    expect(await listed()).toBe("D");
  });

  it("a folder of the first split renamed by hand between a second split that stopped half marked and its finishing: its project stays away", async () => {
    const f = await one();
    const rest = await openAgain(src());
    await addProject(rest.repo, "C2");
    moveSeams.fail = { at: "split-mark", afterFolders: 1 };
    await expect(take(rest, "N2", ["C", "C2"])).rejects.toThrow();
    moveSeams.fail = undefined;
    await rest.lib.close();
    await rename(join(src(), f.a.folder), join(src(), "Projects", "Old A"));
    expect((await finishMoveAt(join(tmp, "N2"), mkDeps()))?.verified).toBe(true);
    const after = await openAgain(src());
    expect([after.lib.mode, names(after.repo)]).toEqual(["read-write", "D"]);
  });

  it("the old place's new id and the list of what went away reach library.json in one single write", async () => {
    await one();
    const rest = await openAgain(src());
    const written: Array<{ libraryId: string; movedAway?: string[] }> = [];
    const real = fsp.rename;
    const spy = vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
      if (String(to) === metaFile()) written.push(JSON.parse(await readFile(String(from), "utf8")) as (typeof written)[number]);
      await real(from, to);
    });
    syncBuiltinESMExports();
    try {
      await take(rest, "N2", ["C"]);
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
    }
    // Every version that was on the disk under the new id: a crash can leave any of them.
    expect(written.filter((m) => m.libraryId !== rest.lib.id).map((m) => m.movedAway?.length)).toEqual([6]);
  });

  it("a split whose marking was written but not recorded is marked again: this computer knows the old place by its new id again", async () => {
    const f = await fixture();
    await addProject(f.repo, "C");
    moveSeams.fail = { at: "journal", after: "mark-old" };
    await expect(take(f, "N1", ["A", "B"])).rejects.toThrow();
    moveSeams.fail = undefined;
    await f.lib.close();
    const id = (await metaNow()).libraryId;
    expect(id).not.toBe(f.lib.id);
    await forgetLibrary(id, mkDeps()); // as after a crash between the write of library.json and the registering
    // Stopped right after the marking: the later step that opens the old place would register it too.
    moveSeams.crashAfter = "mark-old";
    await expect(finishMoveAt(join(tmp, "N1"), mkDeps())).rejects.toBeInstanceOf(SimulatedMoveCrash);
    expect((await listLibraries(mkDeps())).find((e) => e.libraryId === id)?.lastKnownPaths).toEqual([src()]);
    expect((await finishMoveAt(join(tmp, "N1"), mkDeps()))?.verified).toBe(true);
  });

  it("the second split made by an older version of the app, which keeps the list it finds and adds nothing: the first split's projects stay away", async () => {
    const f = await one();
    const list = (await metaNow()).movedAway;
    expect([...(list ?? [])].sort()).toEqual([...keysOf(f.id1, f.a), ...keysOf(f.id1, f.b)].sort());
    await take(await openAgain(src()), "N2", ["C"]);
    await writeFile(metaFile(), JSON.stringify({ ...(await metaNow()), movedAway: list }));
    expect(await listed()).toBe("D");
  });

  it("the list is made new at each split: a project that lives here again is not in it any more, and stays visible", async () => {
    const f = await one();
    await later();
    const meta = join(src(), f.a.folder, "project.json");
    const before = await stat(meta);
    await writeFile(meta, `${await readFile(meta, "utf8")}\n`); // changed after the move: a living project again
    const rest = await openAgain(src());
    const id2 = rest.lib.id;
    expect(names(rest.repo)).toBe("A,C,D");
    await take(rest, "N2", ["C"]);
    expect([...((await metaNow()).movedAway ?? [])].sort()).toEqual([...keysOf(f.id1, f.b), ...keysOf(id2, f.c)].sort());
    await utimes(meta, before.atime, before.mtime); // as a tool that sets file times back leaves it
    expect(await listed()).toBe("A,D");
  });

  it("the first split's marking was written but not recorded; two more splits; then the first is finished: the old place keeps its newer id and its list", async () => {
    const f = await fixture();
    for (const n of ["C", "D", "E", "F"]) await addProject(f.repo, n);
    moveSeams.fail = { at: "journal", after: "mark-old" };
    await expect(take(f, "N1", ["A", "B"])).rejects.toThrow();
    moveSeams.fail = undefined;
    await f.lib.close();
    const rest = await openAgain(src());
    const id2 = rest.lib.id;
    expect([rest.lib.mode, names(rest.repo)]).toEqual(["read-write", "C,D,E,F"]);
    await take(rest, "N2", ["C"]);
    await take(await openAgain(src()), "N3", ["D"]);
    const before = await readFile(metaFile(), "utf8");
    expect((await finishMoveAt(join(tmp, "N1"), mkDeps()))?.verified).toBe(true);
    expect((await metaNow()).libraryId).toBe((JSON.parse(before) as { libraryId: string }).libraryId);
    expect(await readFile(metaFile(), "utf8")).toBe(before);
    // The outdated id went with C to N2: this computer still knows it there first, not at the old place.
    expect((await listLibraries(mkDeps())).find((e) => e.libraryId === id2)!.lastKnownPaths[0]).toBe(join(tmp, "N2"));
    expect([await listed(), await listed(join(tmp, "N1")), await listed(join(tmp, "N2"))]).toEqual(["E,F", "A,B", "C"]);
  });

  it("the second split stopped half marked; another computer splits on, twice; then the second is finished here: only what stayed is there", async () => {
    const f = await fixture();
    for (const n of ["C", "C2", "D", "E"]) await addProject(f.repo, n);
    await take(f, "N1", ["A", "B"]);
    const rest = await openAgain(src());
    moveSeams.fail = { at: "split-mark", afterFolders: 1 };
    await expect(take(rest, "N2", ["C", "C2"])).rejects.toThrow();
    moveSeams.fail = undefined;
    await rest.lib.close();
    const there = await openAs(src(), otherComputer());
    expect(names(there.repo)).toBe("C2,D,E");
    await take(there, "M1", ["C2"], otherComputer());
    await take(await openAs(src(), otherComputer()), "M2", ["E"], otherComputer());
    const before = (await metaNow()).libraryId;
    expect((await finishMoveAt(join(tmp, "N2"), mkDeps()))?.verified).toBe(true);
    expect((await metaNow()).libraryId).toBe(before);
    expect(await listed()).toBe("D");
  });

  /** A mark of an older version laid into another project: it does not say what its project.json was (FR-655). */
  async function copyOldMark(from: string, to: string): Promise<void> {
    const { projectSha256: _sha, ...mark } = JSON.parse(await readFile(markOf(from), "utf8")) as Record<string, string>;
    await writeFile(markOf(to), JSON.stringify(mark, null, 2));
  }

  /** Seven projects; the first split takes A and B to N1. */
  async function seven() {
    const f = await fixture();
    for (const n of ["C", "C2", "D", "E", "F"]) await addProject(f.repo, n);
    await take(f, "N1", ["A", "B"]);
    await later();
    return { ...f, id1: f.lib.id };
  }
  /** The second split takes C and C2 and stops when only C is marked. */
  async function secondHalfMarked() {
    const rest = await openAgain(src());
    moveSeams.fail = { at: "split-mark", afterFolders: 1 };
    await expect(take(rest, "N2", ["C", "C2"])).rejects.toThrow();
    moveSeams.fail = undefined;
    await rest.lib.close();
  }

  it("a living project hidden by a copy of the last split's mark comes back at the next split, and stays", async () => {
    await seven();
    await copyOldMark("Projects/A", "Projects/E");
    const seen = [await listed()];
    await take(await openAgain(src()), "N2", ["C"]);
    seen.push(await listed());
    await take(await openAgain(src()), "N3", ["D"]);
    seen.push(await listed());
    expect(seen).toEqual(["C,C2,D,F", "C2,D,E,F", "C2,E,F"]);
  });

  it("a copy of the last split's mark that says what its project.json was hides no other project (FR-655)", async () => {
    await seven();
    await cp(markOf("Projects/A"), markOf("Projects/E"));
    expect(await listed()).toBe("C,C2,D,E,F");
  });

  it("a project of the first split whose project.json cannot be read while the second is made stays away, also when its folder is renamed later; so does one listed after a living project with a copied mark", async () => {
    const f = await fixture();
    for (const n of ["AA", "C", "D"]) await addProject(f.repo, n);
    await take(f, "N1", ["A", "B"]);
    await later();
    await copyOldMark("Projects/A", "Projects/AA");
    const meta = join(src(), "Projects", "A", "project.json");
    await rename(meta, join(tmp, "aside.json"));
    await take(await openAgain(src()), "N2", ["C"]);
    await rename(join(tmp, "aside.json"), meta);
    await rename(join(src(), "Projects", "A"), join(src(), "Projects", "Old A"));
    expect(await listed()).toBe("AA,D");
  });

  it("a mark copied into a living project while the second split was stopped half marked does not hide it after the finishing", async () => {
    await seven();
    await secondHalfMarked();
    await copyOldMark("Projects/A", "Projects/E");
    expect((await finishMoveAt(join(tmp, "N2"), mkDeps()))?.verified).toBe(true);
    expect(await listed()).toBe("D,E,F");
    await take(await openAgain(src()), "N3", ["D"]);
    expect(await listed()).toBe("E,F");
  });

  it("the first split made by an older version (no list), its folder renamed while the second was stopped half marked: its project stays away", async () => {
    await seven();
    const { movedAway: _list, ...older } = await metaNow();
    await writeFile(metaFile(), JSON.stringify(older));
    await secondHalfMarked();
    await rename(join(src(), "Projects", "A"), join(src(), "Projects", "Old A"));
    expect((await finishMoveAt(join(tmp, "N2"), mkDeps()))?.verified).toBe(true);
    expect(await listed()).toBe("D,E,F");
  });

  it("a project worked in again between the plan of the second split and its marking is not in the list, and stays visible when its file times are set back", async () => {
    const f = await seven();
    const rest = await openAgain(src());
    const id2 = rest.lib.id;
    moveSeams.crashAfter = "switching-journal";
    await expect(take(rest, "N2", ["C"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await rest.lib.close();
    const meta = join(src(), f.a.folder, "project.json");
    const before = await stat(meta);
    await writeFile(meta, `${await readFile(meta, "utf8")}\n`);
    expect((await completeMove(join(tmp, "N2"), mkDeps(), env)).verified).toBe(true);
    const c = JSON.parse(await readFile(join(src(), "Projects", "C", "project.json"), "utf8")) as { project: { id: string } };
    expect([...((await metaNow()).movedAway ?? [])].sort()).toEqual([...keysOf(f.id1, f.b), ...keysOf(id2, { id: c.project.id, folder: "Projects/C" })].sort());
    await utimes(meta, before.atime, before.mtime);
    expect(await listed()).toBe("A,C2,D,E,F");
  });

  it("marks and a list an older version left (no project named, the second split not listed): what went away stays away through a further split", async () => {
    await seven();
    const list = (await metaNow()).movedAway;
    await take(await openAgain(src()), "N2", ["C"]);
    await writeFile(metaFile(), JSON.stringify({ ...(await metaNow()), movedAway: list }));
    for (const p of ["A", "B", "C"]) {
      const { libraryId, movedAt, toHint, moveId } = JSON.parse(await readFile(markOf(`Projects/${p}`), "utf8")) as Record<string, string>;
      await writeFile(markOf(`Projects/${p}`), JSON.stringify({ libraryId, movedAt, toHint, moveId }));
    }
    await take(await openAgain(src()), "N3", ["D"]);
    expect(await listed()).toBe("C2,E,F");
  });

  it("a mark that names the library's own id, copied into a living project, hides it until the split after the next, as before FR-1138", async () => {
    await seven();
    await secondHalfMarked();
    await copyOldMark("Projects/C", "Projects/E");
    expect((await finishMoveAt(join(tmp, "N2"), mkDeps()))?.verified).toBe(true);
    expect(await listed()).toBe("D,F");
    await take(await openAgain(src()), "N3", ["D"]);
    expect(await listed()).toBe("E,F");
  });

  // Guards: what the repair must leave as it was.

  it("a mark laid into a living project hides nothing when it is an earlier split's, another library's, torn or empty (green before FR-1138 too)", async () => {
    const f = await one();
    const mark = await readFile(markOf(f.a.folder), "utf8");
    const rest = await openAgain(src());
    const e = await addProject(rest.repo, "E");
    await take(rest, "N2", ["C"]);
    await later();
    for (const text of [mark, JSON.stringify({ ...JSON.parse(mark), libraryId: "01ANOTHERLIBRARY0000000000" }), "{", ""]) {
      await writeFile(markOf(e.folder), text);
      expect((await listed()).split(","), text).toContain("E");
    }
  });

  it("a project.json changed after the move brings its project back, after one split and after two", async () => {
    const f = await one();
    await later();
    const meta = join(src(), f.a.folder, "project.json");
    const t = await stat(meta);
    const was = await readFile(meta, "utf8");
    await writeFile(meta, `${was}\n`);
    expect(await listed()).toBe("A,C,D");
    await writeFile(meta, was);
    await utimes(meta, t.atime, t.mtime);
    await take(await openAgain(src()), "N2", ["C"]);
    expect(await listed()).toBe("D");
    await writeFile(meta, `${was}\n`);
    expect(await listed()).toBe("A,D");
  });

  it("a first split not finished at its new place while the second is made: it is still finished, by its own marks", async () => {
    const f = await fixture();
    await addProject(f.repo, "C");
    await addProject(f.repo, "D");
    moveSeams.crashAfter = "close-source";
    await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    await take(await openAgain(src()), "N2", ["C"]);
    expect((await finishMoveAt(join(tmp, "N1"), mkDeps()))?.verified).toBe(true);
    expect([await listed(), await listed(join(tmp, "N1"))]).toEqual(["D", "A,B"]);
  });

  it("a library split twice by an older version: what is visible there stays visible through a further split, and nothing else comes back", async () => {
    await two();
    const { movedAway: _list, ...older } = await metaNow();
    await writeFile(metaFile(), JSON.stringify(older));
    const rest = await openAgain(src());
    expect(names(rest.repo)).toBe("A,B,D");
    await addProject(rest.repo, "E");
    await take(rest, "N3", ["E"]);
    expect(await listed()).toBe("A,B,D");
  });

  it("a damaged list counts as empty, and the library opens (green before FR-1138 too)", async () => {
    await two();
    const meta = await metaNow();
    for (const movedAway of ["x", null, [1, 2], ["A", "Projects/A"], {}]) {
      await writeFile(metaFile(), JSON.stringify({ ...meta, movedAway }));
      const x = await openAgain(src());
      expect([x.lib.mode, names(x.repo)], JSON.stringify(movedAway)).toEqual(["read-write", "A,B,D"]);
      await x.lib.close();
    }
  });
});

describe("FR-1105 (4), FR-1150: after a split, what waits on this computer reaches the project where it is now", () => {
  const src = () => join(tmp, "Src");
  const at = (n: string) => join(tmp, n);
  const config = () => join(tmp, "config");
  const waiting = (over: Partial<UnrecordedAudit> = {}): UnrecordedAudit => ({
    formatVersion: 1,
    id: newAttentionId(),
    kind: "audit-unrecorded",
    occurredAt: "2026-11-08T10:00:00.000Z",
    actor: "tester",
    device: "dev-A",
    action: "library.relink",
    details: { files: 1 },
    state: "ready",
    reason: "ENOSPC",
    ...over,
  });
  const numberOf = async (root: string) => (JSON.parse(await readFile(join(root, "library.json"), "utf8")) as { libraryId: string }).libraryId;
  const moveIdOf = async (folder: string) => (JSON.parse(await readFile(join(src(), folder, "MOVED.json"), "utf8")) as { moveId: string }).moveId;
  /** The projects (sorted) this computer keeps an entry for under a library's number, each with the entry's id. */
  const kept = async (libraryId: string) => (await readOutbox(config(), libraryId)).map((e) => [e.projectId, e.record.id]).sort();
  /** FR-1200: the projects (sorted) this computer holds an entry for, each with the number the split gave (the number of the library that may take it). */
  const held = async () => (await readHeld(config())).map((e) => [e.given, e.projectId]).sort();
  const lateOf = async (root: string, folder: string, id: string) => (await auditOf(root, folder)).filter((e) => e.details?.attentionId === id);
  const splitsOf = async (root: string, folder: string) => (await auditOf(root, folder)).filter((e) => e.action === "library.split").map((e) => e.details?.moveId);
  /** What the library's own log at `root` says of projects it does not have. */
  const missingAt = async (root: string) => (await auditOf(root, ".").catch(() => [])).filter((e) => e.details?.projectMissing === true).map((e) => e.projectId);
  const saidLate = (r: Repo) => warningsOf(r).filter(([, k]) => k === "audit-recorded-late").map(([id]) => id);
  const take = (cur: { lib: Library; repo: Repo }, dest: string, which: string[]) =>
    executeMove(cur.lib, at(dest), { deps: mkDeps(), env, excludeProjectIds: cur.repo.listProjects().filter((p) => !which.includes(p.name)).map((p) => p.id) });
  /** A later split of the old place, which is opened for it. */
  const takeNext = async (dest: string, which: string[]) => take(await openAgain(src()), dest, which);
  const opened = async (root: string) => {
    const x = await openAgain(root);
    expect(x.lib.mode).toBe("read-write");
    return x;
  };
  /** An ordinary opening of the library at `root`, closed again. */
  const visit = async (root: string) => {
    const x = await opened(root);
    await x.lib.close();
    return x.repo;
  };

  /** Projects A and B, which go, and C, which stays, with an entry waiting for C. */
  async function withEntry() {
    const f = await fixture();
    const c = await addProject(f.repo, "C");
    const rec = waiting();
    await writeOutbox(config(), f.lib.id, c.id, rec);
    return { ...f, c, rec, id1: f.lib.id };
  }
  /** The entry is in C's log, once, and nowhere else; no further opening of either library adds anything. */
  async function assertOnce(f: Awaited<ReturnType<typeof withEntry>>) {
    await visit(at("N1"));
    await visit(src());
    const log = await auditOf(src(), f.c.folder);
    const own = await lateOf(src(), f.c.folder, f.rec.id);
    expect(own).toHaveLength(1);
    expect(own[0]!.details).toMatchObject({ files: 1, recordedLate: { occurredAt: "2026-11-08T10:00:00.000Z", reason: "ENOSPC", by: "dev-A" } });
    expect(await splitsOf(src(), f.c.folder)).toHaveLength(1);
    expect(await missingAt(at("N1"))).toEqual([]);
    expect([await kept(f.id1), await kept(await numberOf(src()))]).toEqual([[], []]);
    await visit(at("N1"));
    const again = await opened(src());
    expect(saidLate(again.repo)).toEqual([]);
    expect(await auditOf(src(), f.c.folder)).toEqual(log);
    expect(await again.repo.verifyAudit(f.c.id)).toMatchObject(INTACT);
  }

  it("an entry of a project that stays waits under the old place's new number after the split, is recorded there at the next opening, once, and that opening says so", async () => {
    const f = await withEntry();
    expect((await take(f, "N1", ["A", "B"])).verified).toBe(true);
    const rest = await numberOf(src());
    expect(rest).not.toBe(f.id1);
    expect([await kept(f.id1), await kept(rest)]).toEqual([[], [[f.c.id, f.rec.id]]]);
    expect(await lateOf(src(), f.c.folder, f.rec.id)).toEqual([]);
    // The new place first: it has nothing to say of a project that is not there.
    const n1 = await opened(at("N1"));
    expect(warningsOf(n1.repo)).toEqual([]);
    expect(await missingAt(at("N1"))).toEqual([]);
    expect(await kept(rest)).toHaveLength(1);
    const old = await opened(src());
    expect(warningsOf(old.repo)).toEqual([[f.c.id, "audit-recorded-late"]]);
    await old.lib.close();
    await n1.lib.close();
    await assertOnce(f);
  });

  for (const cut of ["mark-old", "register", "close-source", "audit-split", "audit-move"] as const) {
    for (const between of [false, true]) {
      it(`the split cut after "${cut}"${between ? ", the old place opened in between" : ""}, then finished: the entry is recorded in its project, once`, async () => {
        const f = await withEntry();
        moveSeams.crashAfter = cut;
        await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
        await f.lib.close();
        if (between) await visit(src());
        expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
        expect(await kept(f.id1)).toEqual([]);
        await assertOnce(f);
      });
    }
  }

  for (const between of [false, true]) {
    it(`stopped between keeping the entry at its new address and taking it from the old one${between ? ", the old place opened in between" : ""}: still once`, async () => {
      const f = await withEntry();
      attentionSeams.crashAt = "outbox-moved";
      await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedCrash);
      expect([await kept(f.id1), await kept(await numberOf(src()))]).toEqual([[[f.c.id, f.rec.id]], [[f.c.id, f.rec.id]]]);
      if (between) await visit(src());
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      expect(await kept(f.id1)).toEqual([]);
      await assertOnce(f);
    });
  }

  it("the old place cannot be reached while the split is finished: it is finished all the same, and the entry is recorded once the place is back, once", async () => {
    const f = await withEntry();
    moveSeams.crashAfter = "close-source";
    await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    const rest = await numberOf(src());
    await rename(src(), at("Away"));
    expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
    // The split's own entry waits with it. FR-1200: both are held, under no library's number, until the place answers.
    expect([await kept(f.id1), await kept(rest), await held()]).toEqual([[], [], [[rest, f.c.id], [rest, f.c.id]]]);
    await rename(at("Away"), src());
    await assertOnce(f);
    expect(await held()).toEqual([]);
  });

  it("an entry of a project that goes, and one of a project in neither library, stay under the library's number: the first is recorded in its project at the new place, the second as missing (green before)", async () => {
    const f = await withEntry();
    const moved = waiting({ action: "library.reconnect", details: { hint: "host-A:Src" } });
    const lost = waiting();
    const gone = newId();
    await writeOutbox(config(), f.id1, f.a.id, moved);
    await writeOutbox(config(), f.id1, gone, lost);
    await take(f, "N1", ["A", "B"]);
    expect((await kept(f.id1)).filter(([id]) => id !== f.c.id)).toEqual([[f.a.id, moved.id], [gone, lost.id]].sort());
    await visit(at("N1"));
    expect(await lateOf(at("N1"), f.a.folder, moved.id)).toHaveLength(1);
    expect((await missingAt(at("N1"))).filter((id) => id !== f.c.id)).toEqual([gone]);
    expect(await kept(f.id1)).toEqual([]);
  });

  it("the entry cannot be kept at its new address: the move is not finished and the entry stays where it was; with the obstacle gone it is finished, and nothing is recorded twice", async () => {
    const f = await withEntry();
    moveSeams.crashAfter = "audit-split";
    await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
    const obstacle = join(config(), "attention-outbox", await numberOf(src()));
    await writeFile(obstacle, "in the way");
    await expect(finishMoveAt(at("N1"), mkDeps())).rejects.toMatchObject({ code: expect.stringMatching(/^(EEXIST|ENOTDIR)$/) });
    expect(await readdir(at("N1"))).toContain(".move-journal.json");
    expect(await kept(f.id1)).toEqual([[f.c.id, f.rec.id]]);
    await rm(obstacle);
    expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
    await assertOnce(f);
  });

  /** The first split (A and B to N1) stopped with its entries not yet written; an entry waits for each project that stays. */
  async function firstCut(staying: string[]) {
    const f = await fixture();
    const stay: Record<string, { id: string; folder: string; rec: UnrecordedAudit }> = {};
    for (const n of staying) {
      const p = await addProject(f.repo, n);
      const rec = waiting();
      await writeOutbox(config(), f.lib.id, p.id, rec);
      stay[n] = { ...p, rec };
    }
    moveSeams.crashAfter = "close-source";
    await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    return { ...f, stay, id1: f.lib.id, id2: await numberOf(src()), first: await moveIdOf(f.a.folder) };
  }
  type Cut = Awaited<ReturnType<typeof firstCut>>;
  /** Project `n` at `root` holds the splits `moves` in its log, each once, and its waiting entry once; its check is good. */
  async function assertReached(f: Cut, root: string, n: string, moves: string[]) {
    const p = f.stay[n]!;
    const x = await opened(root);
    expect((await splitsOf(root, p.folder)).sort(), n).toEqual([...moves].sort());
    expect(await lateOf(root, p.folder, p.rec.id), n).toHaveLength(1);
    expect(await x.repo.verifyAudit(p.id), n).toMatchObject(INTACT);
    expect(await missingAt(root), root).toEqual([]);
    expect(await kept(x.lib.id), root).toEqual([]);
    await x.lib.close();
  }

  it("a first split finished after a second one: the project that stayed through both has both in its log, the one the second split took has the first's at its new place, each once", async () => {
    const f = await firstCut(["C", "D"]);
    await takeNext("N2", ["C"]);
    const done = await finishMoveAt(at("N1"), mkDeps());
    expect(done?.verified).toBe(true);
    // Only the project that is elsewhere still waits; the other's entry was written at once.
    expect(done!.warnings).toEqual([expect.stringContaining(f.stay.C!.id)]);
    const second = await moveIdOf(f.stay.C!.folder);
    // The new places first, twice: neither has anything to say of a project that is not there.
    for (let i = 0; i < 2; i++) {
      await visit(at("N1"));
      await assertReached(f, at("N2"), "C", [f.first]);
    }
    for (let i = 0; i < 2; i++) await assertReached(f, src(), "D", [f.first, second]);
    expect([await missingAt(at("N1")), await kept(f.id1), await kept(f.id2)]).toEqual([[], [], []]);
  });

  it("a first split finished after two later ones: each entry reaches its project where it is now, the one the third split took too", async () => {
    const f = await firstCut(["C", "D", "E"]);
    await takeNext("N2", ["C"]);
    const second = await moveIdOf(f.stay.C!.folder);
    await takeNext("N3", ["D"]);
    const third = await moveIdOf(f.stay.D!.folder);
    expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
    for (let i = 0; i < 2; i++) {
      await visit(at("N1"));
      await assertReached(f, at("N2"), "C", [f.first]);
      await assertReached(f, at("N3"), "D", [f.first, second]);
      await assertReached(f, src(), "E", [f.first, second, third]);
    }
    // Wherever it is recorded, the entry says what the first split did then: all three stayed.
    const three = ["C", "D", "E"].map((n) => f.stay[n]!.id).sort();
    for (const [root, n] of [[at("N2"), "C"], [at("N3"), "D"], [src(), "E"]] as const) {
      const own = (await auditOf(root, f.stay[n]!.folder)).filter((e) => e.action === "library.split" && e.details?.moveId === f.first);
      expect(own.map((e) => [...(e.details!.projectsRemaining as string[])].sort()), n).toEqual([three]);
    }
    expect([await missingAt(at("N1")), await kept(f.id1)]).toEqual([[], []]);
  });

  describe("FR-1200: the old place gives no answer while the split is finished", () => {
    const said = (id: string) =>
      `The library.split audit event could not be recorded for project ${id} (Not a library (no library.json): ${src()}); it is kept on this computer and recorded when the library is next opened here with write access`;
    /** Both splits made, the first one finished while the old folder is away. */
    async function finishedAway() {
      const f = await firstCut(["C", "D"]);
      await takeNext("N2", ["C"]);
      const second = await moveIdOf(f.stay.C!.folder);
      await rename(src(), at("Away"));
      const done = await finishMoveAt(at("N1"), mkDeps());
      expect(done?.verified).toBe(true);
      // The words are the ones said before entries were held.
      expect(done!.warnings).toEqual([said(f.stay.C!.id), said(f.stay.D!.id)]);
      expect([await kept(f.id1), await kept(f.id2)]).toEqual([[], []]);
      const [c, d] = [f.stay.C!.id, f.stay.D!.id];
      expect(await held()).toEqual([[f.id2, c], [f.id2, c], [f.id2, d], [f.id2, d]].sort());
      return { f, second };
    }
    /**
     * The project that stayed through both splits: its two entries stay held, its log has the second split only, and
     * no opening of the old place (which has a third number now) says anything of them or shows them as waiting.
     */
    async function staysHeld(f: Cut, second: string, besides: string[][] = []) {
      const d = f.stay.D!;
      const old = await opened(src());
      expect(old.lib.id).not.toBe(f.id2);
      expect(warningsOf(old.repo).filter(([id]) => id === d.id)).toEqual([]);
      expect(await projectWarnings(old.repo, d.id)).toEqual([]);
      expect(await old.repo.attentionMarks(d.id)).toEqual([]);
      expect(await old.repo.verifyAudit(d.id)).toMatchObject(INTACT);
      await old.lib.close();
      expect([await splitsOf(src(), d.folder), await lateOf(src(), d.folder, d.rec.id)]).toEqual([[second], []]);
      expect([await held(), await kept(old.lib.id), await missingAt(src())]).toEqual([[...besides, [f.id2, d.id], [f.id2, d.id]].sort(), [], []]);
      // The same with the old place held by another computer: nothing waits there for the project.
      const other = await openLibrary(src(), { ...mkDeps(), deviceId: "dev-B", hostname: "host-B", pid: 99, appConfigDir: at("configB") });
      open.push(other);
      const here = await openAgain(src());
      expect(here.lib.mode).toBe("read-only");
      expect([await projectWarnings(here.repo, d.id), await here.repo.attentionMarks(d.id)]).toEqual([[], []]);
      await here.lib.close();
      await other.close();
    }
    /** No opening changes any of these logs any more, and none writes the held entries off. */
    async function settled(f: Cut) {
      const logs = async () => [await auditOf(src(), f.stay.D!.folder), await auditOf(at("N2"), f.stay.C!.folder), ...(await Promise.all([src(), at("N2"), at("N1")].map((root) => auditOf(root, ".").catch(() => []))))];
      const before = await logs();
      for (const root of [at("N1"), at("N2"), src()]) expect(saidLate(await visit(root)), root).toEqual([]);
      expect(await logs()).toEqual(before);
      const d = f.stay.D!.id;
      expect([await held(), await missingAt(at("N1")), await missingAt(at("N2")), await missingAt(src())]).toEqual([[[f.id2, d], [f.id2, d]], [], [], []]);
    }

    it("split twice, the first split finished last: the entries of the project that stayed through both are not written off by the second split's library; they stay held, and the old place, back with its third number, says nothing new", async () => {
      const { f, second } = await finishedAway();
      const d = f.stay.D!.id;
      for (let i = 0; i < 2; i++) {
        await visit(at("N1"));
        await assertReached(f, at("N2"), "C", [f.first]);
        expect(await missingAt(at("N2"))).toEqual([]);
        expect(await held()).toEqual([[f.id2, d], [f.id2, d]]);
      }
      await rename(at("Away"), src());
      await staysHeld(f, second);
      await settled(f);
    });

    it("the same, the old place opened before the second split's library: it takes nothing and leaves the folder that split left behind as it is; the second split's library then takes what is its own", async () => {
      const { f, second } = await finishedAway();
      const [c, d] = [f.stay.C!.id, f.stay.D!.id];
      await rename(at("Away"), src());
      const left = await hashes(join(src(), f.stay.C!.folder));
      // C's entries are still there besides: the old place took none of them either.
      await staysHeld(f, second, [[f.id2, c], [f.id2, c]]);
      expect(await hashes(join(src(), f.stay.C!.folder))).toEqual(left);
      const n2 = await opened(at("N2"));
      expect(saidLate(n2.repo)).toEqual([c]);
      await n2.lib.close();
      await assertReached(f, at("N2"), "C", [f.first]);
      expect(await held()).toEqual([[f.id2, d], [f.id2, d]]);
      await staysHeld(f, second);
      await settled(f);
    });

    it("the digests kept with a held entry are among those the old place lists for what went away: a library can prove by them that it comes from the split", async () => {
      const { f } = await finishedAway();
      await rename(at("Away"), src());
      const listed = (JSON.parse(await readFile(join(src(), "library.json"), "utf8")) as { movedAway: string[] }).movedAway;
      const all = await readHeld(config());
      expect(all).toHaveLength(4);
      for (const e of all) {
        expect([e.given, e.from]).toEqual([f.id2, f.id1]);
        // One for each folder and each project the split took (A and B).
        expect(e.proofs).toHaveLength(4);
        expect(listed).toEqual(expect.arrayContaining(e.proofs));
      }
    });

    it("the old place open here all the while, its library.json unreadable as the split is finished: the project shows what waits for it at once, as before entries were held", async () => {
      const f = await withEntry();
      moveSeams.crashAfter = "close-source";
      await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      const rest = await numberOf(src());
      const old = await opened(src());
      expect(await projectWarnings(old.repo, f.c.id)).toEqual([]);
      await rename(join(src(), "library.json"), join(src(), "library.json.away"));
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      await rename(join(src(), "library.json.away"), join(src(), "library.json"));
      expect([await kept(f.id1), await kept(rest), await held()]).toEqual([[], [], [[rest, f.c.id], [rest, f.c.id]]]);
      expect(await projectWarnings(old.repo, f.c.id)).toEqual(["audit-waiting"]);
      const marks = await old.repo.attentionMarks(f.c.id);
      expect(marks.map((m) => [m.kind, m.action, m.canSetAside]).sort()).toEqual([["waiting", "library.relink", false], ["waiting", "library.split", false]]);
      await old.lib.close();
      await assertOnce(f);
      expect(await held()).toEqual([]);
    });

    /** One split, cut before its entries, the old folder away. */
    async function oneCutAway(cut: "close-source" | "audit-split" = "close-source") {
      const f = await withEntry();
      moveSeams.crashAfter = cut;
      await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      const rest = await numberOf(src());
      await rename(src(), at("Away"));
      return { f, rest };
    }

    it("stopped between holding the entry and taking it from the old number: in both, and after the finish and the place's return it is recorded once", async () => {
      const { f, rest } = await oneCutAway();
      attentionSeams.crashAt = "outbox-moved";
      await expect(finishMoveAt(at("N1"), mkDeps())).rejects.toBeInstanceOf(SimulatedCrash);
      expect(await kept(f.id1)).toEqual([[f.c.id, f.rec.id]]);
      expect((await readHeld(config())).map((e) => e.record.id)).toContain(f.rec.id);
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      expect([await kept(f.id1), await kept(rest), await held()]).toEqual([[], [], [[rest, f.c.id], [rest, f.c.id]]]);
      await rename(at("Away"), src());
      await assertOnce(f);
      expect(await held()).toEqual([]);
    });

    it("the opening stopped between taking a held entry and removing it from the holding place: in both, and the next opening records it once", async () => {
      const { f, rest } = await oneCutAway();
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      await rename(at("Away"), src());
      attentionSeams.crashAt = "outbox-moved";
      const lib = await openLibrary(src(), mkDeps());
      open.push(lib);
      await expect(openTestRepo(lib, new KeyRing(), { clock: () => now, tz: "UTC", scryptN: FAST })).rejects.toBeInstanceOf(SimulatedCrash);
      await lib.close();
      expect([await kept(rest), await held()]).toEqual([[[f.c.id, expect.any(String)]], [[rest, f.c.id], [rest, f.c.id]]]);
      await assertOnce(f);
      expect(await held()).toEqual([]);
    });

    it("the old place back and opened here while another computer has it: the project's entries show as waiting, as they did before entries were held (green before)", async () => {
      const { f } = await oneCutAway();
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      await rename(at("Away"), src());
      const other = await openLibrary(src(), { ...mkDeps(), deviceId: "dev-B", hostname: "host-B", pid: 99, appConfigDir: at("configB") });
      open.push(other);
      expect(other.mode).toBe("read-write");
      const here = await openAgain(src());
      expect(here.lib.mode).toBe("read-only");
      // This opening took them too: they wait under the library's number, where the next writable opening looks.
      expect([(await kept(here.lib.id)).map(([id]) => id), await held()]).toEqual([[f.c.id, f.c.id], []]);
      expect(await projectWarnings(here.repo, f.c.id)).toEqual(["audit-waiting"]);
      const marks = await here.repo.attentionMarks(f.c.id);
      expect(marks.map((m) => [m.kind, m.action, m.canSetAside]).sort()).toEqual([["waiting", "library.relink", false], ["waiting", "library.split", false]]);
      expect(marks.map((m) => m.id)).toContain(f.rec.id);
      expect(await lateOf(src(), f.c.folder, f.rec.id)).toEqual([]);
      await here.lib.close();
      await other.close();
      await assertOnce(f);
    });

    it("the entry cannot be held: the move is not finished and the entry stays where it was; with the obstacle gone it is finished, and nothing is recorded twice", async () => {
      // Cut after the split's own entry was written (the old place still there), as the test of the carried entry above.
      const { f, rest } = await oneCutAway("audit-split");
      await mkdir(join(config(), "attention-held"), { recursive: true });
      const obstacle = join(config(), "attention-held", rest);
      await writeFile(obstacle, "in the way");
      await expect(finishMoveAt(at("N1"), mkDeps())).rejects.toMatchObject({ code: expect.stringMatching(/^(EEXIST|ENOTDIR)$/) });
      expect(await readdir(at("N1"))).toContain(".move-journal.json");
      expect([await kept(f.id1), await kept(rest)]).toEqual([[[f.c.id, f.rec.id]], []]);
      await rm(obstacle);
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      expect([await kept(f.id1), await held()]).toEqual([[], [[rest, f.c.id]]]);
      await rename(at("Away"), src());
      await assertOnce(f);
    });

    it("the split's own entry cannot be held: the finish says, in the words it had, that it could not be kept, and goes on (as before, when it could not be kept under a number)", async () => {
      const { f, rest } = await oneCutAway();
      // Only the split's own entry meets the obstacle: nothing waits in the outbox.
      await rm(join(config(), "attention-outbox"), { recursive: true });
      await mkdir(join(config(), "attention-held"), { recursive: true });
      await writeFile(join(config(), "attention-held", rest), "in the way");
      const done = await finishMoveAt(at("N1"), mkDeps());
      expect(done?.verified).toBe(true);
      expect(done!.warnings).toHaveLength(1);
      expect(done!.warnings[0]).toMatch(new RegExp(`^The library\\.split audit event could not be recorded for project ${f.c.id} \\(.*\\); it could not be kept for later either \\(.*\\)$`));
      expect([await kept(rest), await held()]).toEqual([[], []]);
    });

    it("the opening a move makes of its own new place takes no held entry; the first ordinary opening does", async () => {
      const { f, rest } = await oneCutAway();
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      await rename(at("Away"), src());
      const lib = await openLibrary(src(), mkDeps());
      open.push(lib);
      expect(lib.mode).toBe("read-write");
      const log = await auditOf(src(), f.c.folder);
      const own = await openRepoForMove(lib, new KeyRing(), { clock: () => now, tz: "UTC" });
      expect(warningsOf(own)).toEqual([]);
      await lib.close();
      expect([await kept(rest), await held(), await auditOf(src(), f.c.folder)]).toEqual([[], [[rest, f.c.id], [rest, f.c.id]], log]);
      await assertOnce(f);
      expect(await held()).toEqual([]);
    });

    it("a library in the old folder with another number than the split gave, with or without proof that it comes from the split, and the split's own new place, take nothing; the entries stay held and no library writes them off", async () => {
      const { f, rest } = await oneCutAway();
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      await rename(at("Away"), src());
      const all = JSON.parse(await readFile(join(src(), "library.json"), "utf8")) as Record<string, unknown>;
      const { splitFrom: _s, movedAway: _m, ...bare } = all;
      const numbers: string[] = [];
      // Without proof; named as split from the number given; listing what the split took.
      for (const meta of [bare, { ...bare, splitFrom: rest }, { ...bare, movedAway: all.movedAway }]) {
        numbers.push(newId());
        await writeFile(join(src(), "library.json"), JSON.stringify({ ...meta, libraryId: numbers.at(-1) }));
        for (const root of [src(), at("N1"), src()]) {
          const x = await openAgain(root);
          if (root === src()) expect([saidLate(x.repo), await projectWarnings(x.repo, f.c.id).then((w) => w.filter((k) => k === "audit-waiting")), (await x.repo.attentionMarks(f.c.id)).filter((m) => m.kind === "waiting")]).toEqual([[], [], []]);
          await x.lib.close();
        }
      }
      expect([await held(), await Promise.all(numbers.map(kept)), await kept(rest), await kept(f.id1)]).toEqual([[[rest, f.c.id], [rest, f.c.id]], [[], [], []], [], []]);
      // The project's log has neither the waiting entry nor the split's (what the opening says of the changed number is its own matter).
      expect((await auditOf(src(), f.c.folder)).filter((e) => e.details?.attentionId !== undefined || e.action === "library.split")).toEqual([]);
      expect([await missingAt(src()), await missingAt(at("N1"))]).toEqual([[], []]);
    });
  });

  it("the old place open on another computer while the first split is finished: the entries wait under its present number and are recorded at the next opening here, once", async () => {
    const f = await firstCut(["C", "D"]);
    await takeNext("N2", ["C"]);
    const second = await moveIdOf(f.stay.C!.folder);
    const other = await openLibrary(src(), { ...mkDeps(), deviceId: "dev-B", hostname: "host-B", pid: 99, appConfigDir: at("configB") });
    open.push(other);
    expect(other.mode).toBe("read-write");
    expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
    expect((await kept(await numberOf(src()))).map(([id]) => id)).toEqual([f.stay.D!.id, f.stay.D!.id]);
    expect(await splitsOf(src(), f.stay.D!.folder)).toEqual([second]);
    await other.close();
    await visit(at("N2"));
    for (let i = 0; i < 2; i++) await assertReached(f, src(), "D", [f.first, second]);
    await assertReached(f, at("N2"), "C", [f.first]);
  });

  it("nothing is written into the folder a later split left behind, and deleting that split's old copy still removes it", async () => {
    const f = await firstCut(["C", "D"]);
    const later = await takeNext("N2", ["C"]);
    const before = await hashes(join(src(), f.stay.C!.folder));
    expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
    expect(await hashes(join(src(), f.stay.C!.folder))).toEqual(before);
    const out = await deleteOldCopy(src(), later.confirmToken);
    expect([out.kept, out.leftovers]).toEqual([[], []]);
    expect(await walkFiles(join(src(), f.stay.C!.folder))).toEqual([]);
  });

  it("a later split by another computer stopped half-way has marked a project with the present number: no note is written into its folder", async () => {
    const f = await firstCut(["C", "D"]);
    await takeNext("N2", ["C"]);
    const mark = JSON.parse(await readFile(join(src(), f.stay.C!.folder, "MOVED.json"), "utf8")) as Record<string, unknown>;
    const { projectSha256: _p, ...rest } = mark;
    await writeFile(join(src(), f.stay.D!.folder, "MOVED.json"), JSON.stringify({ ...rest, libraryId: await numberOf(src()), projectId: f.stay.D!.id, moveId: newId() }));
    expect(await projectMovedAway(src(), basename(f.stay.D!.folder))).toBe(true);
    const before = await hashes(join(src(), f.stay.D!.folder));
    expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
    expect(await hashes(join(src(), f.stay.D!.folder))).toEqual(before);
  });

  // What the old folder says of C (taken by the second split) and D (still there), changed before the first split is finished.
  const edit = async (file: string, change: (o: Record<string, unknown>) => Record<string, unknown>) =>
    writeFile(file, JSON.stringify(change(JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>)));
  const nameOf = (folder: string) => ({ folder: basename(folder) });
  const odd: Array<{ what: string; given: string[]; change: (f: Cut) => Promise<void> }> = [
    {
      what: "a project's folder is not there: its entries go by the number the first split gave",
      given: ["C", "D"],
      change: (f) => rm(join(src(), f.stay.D!.folder), { recursive: true }),
    },
    {
      what: "the present number is none that entries can be kept under: all go by the number the first split gave",
      given: ["C", "D"],
      change: () => edit(join(src(), "library.json"), (m) => ({ ...m, libraryId: "no number" })),
    },
    ...(["no number", "its own"] as const).map((named) => ({
      what: `a mark names ${named === "no number" ? "no number that entries can be kept under" : "the number that went with the first split"}: its project goes by the number the first split gave`,
      given: ["C"],
      change: async (f: Cut) => {
        const { folder } = f.stay.C!;
        const number = named === "no number" ? named : f.id1;
        await edit(join(src(), folder, "MOVED.json"), (m) => ({ ...m, libraryId: number }));
        await edit(join(src(), "library.json"), (m) => ({ ...m, movedAway: [...(m.movedAway as string[]), movedAwayKey(number, nameOf(folder))] }));
        expect(await projectMovedAway(src(), basename(folder))).toBe(true);
      },
    })),
    {
      what: "the list of what went away knows the first split's projects by their ids only: that is proof enough",
      given: ["C"],
      change: (f) =>
        edit(join(src(), "library.json"), (m) => ({
          ...m,
          splitFrom: newId(),
          movedAway: [movedAwayKey(f.id1, { project: f.a.id }), movedAwayKey(f.id2, nameOf(f.stay.C!.folder))],
        })),
    },
  ];
  for (const { what, given, change } of odd) {
    it(`a first split finished after a second one, ${what}`, async () => {
      const f = await firstCut(["C", "D"]);
      await takeNext("N2", ["C"]);
      const present = await numberOf(src());
      await change(f);
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      // Under the number the first split gave: that split's own entry and the waiting one, for each.
      expect((await kept(f.id2)).map(([id]) => id)).toEqual(given.flatMap((n) => [f.stay[n]!.id, f.stay[n]!.id]).sort());
      // The other project's entry was written at once; what waited for it is under the present number.
      const { id, folder, rec } = f.stay.D!;
      expect(await kept(present)).toEqual(given.includes("D") ? [] : [[id, rec.id]]);
      if (!given.includes("D")) expect(await splitsOf(src(), folder)).toContain(f.first);
      expect(await kept(f.id1)).toEqual([]);
    });
  }

  it("a library that does not come from this split stands in the old folder: nothing is written into its projects, and the entries go where they went before", async () => {
    const f = await firstCut(["C", "D"]);
    await takeNext("N2", ["C"]);
    const { splitFrom: _s, movedAway: _m, ...meta } = JSON.parse(await readFile(join(src(), "library.json"), "utf8")) as Record<string, unknown>;
    const other = newId();
    await writeFile(join(src(), "library.json"), JSON.stringify({ ...meta, libraryId: other }));
    const before = await hashes(join(src(), "Projects"));
    expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
    expect(await hashes(join(src(), "Projects"))).toEqual(before);
    expect(await kept(other)).toEqual([]);
    expect((await kept(f.id2)).map(([id]) => id)).toEqual([f.stay.C!.id, f.stay.C!.id, f.stay.D!.id, f.stay.D!.id].sort());
  });

  describe("FR-1153: the entry about a deleted old copy reaches each project in the library that holds it now", () => {
    type P = { id: string; folder: string };
    const entries = async (root: string, folder: string) => (await auditOf(root, folder)).filter((e) => e.action === "library.old-copy-deleted");
    const wholeMove = async (lib: Library, dest: string) => {
      const res = await executeMove(lib, at(dest), { deps: mkDeps(), env });
      expect(res.verified).toBe(true);
      return res;
    };
    /** A, B and C moved from Src to N1 as a whole; then A split off from N1 to N2, which keeps the library's number. */
    async function movedThenSplit() {
      const f = await fixture();
      const c = await addProject(f.repo, "C");
      const first = await wholeMove(f.lib, "N1");
      expect((await take(await opened(at("N1")), "N2", ["A"])).verified).toBe(true);
      const rest = await numberOf(at("N1"));
      expect([await numberOf(at("N2")), rest === f.lib.id]).toEqual([f.lib.id, false]);
      return { ...f, c, first, id1: f.lib.id, rest };
    }
    /** After an opening of each place (and a second one), each project's log holds the entry once where the project is; no place's own log names a missing project, nothing waits, each log verifies. */
    async function assertArrived(where: Array<[string, P]>, numbers: string[], said: Partial<{ scope: string; filesDeleted: number; rootRemoved: boolean }>) {
      const roots = [...new Set(where.map(([root]) => root))];
      for (let i = 0; i < 2; i++) for (const root of roots) await visit(root);
      for (const [root, p] of where) {
        const own = await entries(root, p.folder);
        expect(own, `${root} ${p.folder}`).toHaveLength(1);
        expect(own[0]!.details).toMatchObject(said);
      }
      for (const root of roots) {
        expect(await missingAt(root), root).toEqual([]);
        const x = await opened(root);
        for (const [r, p] of where) if (r === root) expect(await x.repo.verifyAudit(p.id), p.folder).toMatchObject(INTACT);
        await x.lib.close();
      }
      for (const n of numbers) expect(await kept(n), n).toEqual([]);
    }
    const warned = (warnings: string[], ps: P[]) => {
      expect(warnings).toHaveLength(ps.length);
      for (const p of ps) expect(warnings.filter((w) => w.includes(p.id)), p.folder).toHaveLength(1);
    };

    for (const how of ["its token", "{ confirm: true } and deps"] as const) {
      it(`a whole move, then a split of the new place, then the first old copy deleted with ${how}: the projects that stayed there have the entry at once, the one that went on at its next opening, each once`, async () => {
        const f = await movedThenSplit();
        const outdated = await hashes(join(at("N1"), f.a.folder));
        const out = how === "its token" ? await deleteOldCopy(src(), f.first.confirmToken) : await deleteOldCopy(src(), { confirm: true }, { deps: mkDeps() });
        expect([out.kept, out.leftovers, out.rootRemoved]).toEqual([[], [], true]);
        // Only the project that is elsewhere waits, under the library's number; the others' entries are written already.
        warned(out.warnings, [f.a]);
        expect([(await kept(f.id1)).map(([id]) => id), await kept(f.rest)]).toEqual([[f.a.id], []]);
        expect([(await entries(at("N1"), f.b.folder)).length, (await entries(at("N1"), f.c.folder)).length]).toEqual([1, 1]);
        // Nothing went into the outdated copy of the project that the split took.
        expect(await hashes(join(at("N1"), f.a.folder))).toEqual(outdated);
        await assertArrived([[at("N2"), f.a], [at("N1"), f.b], [at("N1"), f.c]], [f.id1, f.rest], { scope: "whole-library", filesDeleted: out.filesDeleted, rootRemoved: true });
      });
    }

    it("the new place, split since, is the library open here and is passed: the entries of the projects that stayed are written through it", async () => {
      const f = await movedThenSplit();
      const x = await opened(at("N1"));
      // Passed as the new place's repo alone, as a caller may that has no library that stayed.
      const out = await deleteOldCopy(src(), f.first.confirmToken, { destRepo: x.repo });
      warned(out.warnings, [f.a]);
      expect([(await entries(at("N1"), f.b.folder)).length, (await entries(at("N1"), f.c.folder)).length]).toEqual([1, 1]);
      expect([(await kept(f.id1)).map(([id]) => id), await kept(f.rest)]).toEqual([[f.a.id], []]);
      await x.lib.close();
      await assertArrived([[at("N2"), f.a], [at("N1"), f.b], [at("N1"), f.c]], [f.id1, f.rest], { filesDeleted: out.filesDeleted });
    });

    it("the place the split went to is the library open here and is passed: the new place of the move is opened for the projects that stayed in it, and the open library's own project waits as before", async () => {
      const f = await movedThenSplit();
      const x = await opened(at("N2"));
      const out = await deleteOldCopy(src(), f.first.confirmToken, { destRepo: x.repo, remainingRepo: x.repo });
      warned(out.warnings, [f.a]);
      expect([(await entries(at("N1"), f.b.folder)).length, (await entries(at("N1"), f.c.folder)).length, (await entries(at("N2"), f.a.folder)).length]).toEqual([1, 1, 0]);
      expect([(await kept(f.id1)).map(([id]) => id), await kept(f.rest)]).toEqual([[f.a.id], []]);
      await x.lib.close();
      await assertArrived([[at("N2"), f.a], [at("N1"), f.b], [at("N1"), f.c]], [f.id1, f.rest], { filesDeleted: out.filesDeleted });
    });

    it("two splits after the move: each project has the entry once where it is now, and no place's log names a missing project", async () => {
      const f = await movedThenSplit();
      expect((await take(await opened(at("N1")), "N3", ["B"])).verified).toBe(true);
      const last = await numberOf(at("N1"));
      expect([await numberOf(at("N3")), last === f.rest, last === f.id1]).toEqual([f.rest, false, false]);
      const outdated = await hashes(join(at("N1"), f.b.folder));
      const out = await deleteOldCopy(src(), f.first.confirmToken);
      // The one that stayed through both is written at once; the two that went wait under the numbers they went with.
      warned(out.warnings, [f.a, f.b]);
      expect((await entries(at("N1"), f.c.folder)).length).toBe(1);
      expect([await kept(f.id1), await kept(f.rest), await kept(last)].map((k) => k.map(([id]) => id))).toEqual([[f.a.id], [f.b.id], []]);
      expect(await hashes(join(at("N1"), f.b.folder))).toEqual(outdated);
      await assertArrived([[at("N2"), f.a], [at("N3"), f.b], [at("N1"), f.c]], [f.id1, f.rest, last], { filesDeleted: out.filesDeleted });
    });

    it("two splits after the move, and the new place is the library open here and is passed: it is not opened a second time, and goes on being written", async () => {
      const f = await movedThenSplit();
      expect((await take(await opened(at("N1")), "N3", ["B"])).verified).toBe(true);
      const last = await numberOf(at("N1"));
      const x = await opened(at("N1"));
      const lock = await readFile(join(at("N1"), ".lock"), "utf8");
      const out = await deleteOldCopy(src(), f.first.confirmToken, { destRepo: x.repo, remainingRepo: x.repo });
      warned(out.warnings, [f.a, f.b]);
      // The entry of the project elsewhere under a third number waits because the repo passed is not its library's.
      expect(out.warnings.find((w) => w.includes(f.b.id))).toContain("the repo passed is not open on this library");
      expect((await entries(at("N1"), f.c.folder)).length).toBe(1);
      expect([await kept(f.id1), await kept(f.rest), await kept(last)].map((k) => k.map(([id]) => id))).toEqual([[f.a.id], [f.b.id], []]);
      // The library open here still holds its lock and writes.
      expect([isClosed(x.lib), await readFile(join(at("N1"), ".lock"), "utf8")]).toEqual([false, lock]);
      await addProject(x.repo, "D");
      await x.lib.close();
      await assertArrived([[at("N2"), f.a], [at("N3"), f.b], [at("N1"), f.c]], [f.id1, f.rest, last], { filesDeleted: out.filesDeleted });
    });

    it("a split, then a split of its new place, then the first split's old copy deleted: the same, and the library that stayed at the old place is left as it is", async () => {
      const f = await fixture();
      const c = await addProject(f.repo, "C");
      const first = await take(f, "N1", ["A", "B"]);
      expect((await take(await opened(at("N1")), "N2", ["A"])).verified).toBe(true);
      const rest = await numberOf(at("N1"));
      const stayed = await hashes(join(src(), c.folder));
      const out = await deleteOldCopy(src(), first.confirmToken);
      expect([out.kept, out.leftovers, out.rootRemoved]).toEqual([[], [], false]);
      warned(out.warnings, [f.a]);
      expect((await entries(at("N1"), f.b.folder)).length).toBe(1);
      expect([(await kept(f.lib.id)).map(([id]) => id), await kept(rest), await kept(await numberOf(src()))]).toEqual([[f.a.id], [], []]);
      expect(await hashes(join(src(), c.folder))).toEqual(stayed);
      await assertArrived([[at("N2"), f.a], [at("N1"), f.b]], [f.lib.id, rest], { scope: "moved-projects-only", filesDeleted: out.filesDeleted, rootRemoved: false });
      expect(await entries(src(), c.folder)).toEqual([]);
    });

    it("the new place, split since, is open on another computer while the old copy is deleted: the entries of the projects that stayed wait under its present number and are recorded at the next opening here, once", async () => {
      const f = await movedThenSplit();
      const other = await openLibrary(at("N1"), { ...mkDeps(), deviceId: "dev-B", hostname: "host-B", pid: 99, appConfigDir: at("configB") });
      open.push(other);
      expect(other.mode).toBe("read-write");
      const out = await deleteOldCopy(src(), f.first.confirmToken);
      warned(out.warnings, [f.a, f.b, f.c]);
      expect([(await kept(f.id1)).map(([id]) => id), (await kept(f.rest)).map(([id]) => id)]).toEqual([[f.a.id], [f.b.id, f.c.id].sort()]);
      expect([(await entries(at("N1"), f.b.folder)).length, (await entries(at("N1"), f.c.folder)).length]).toEqual([0, 0]);
      await other.close();
      await assertArrived([[at("N2"), f.a], [at("N1"), f.b], [at("N1"), f.c]], [f.id1, f.rest], { filesDeleted: out.filesDeleted });
    });

    for (const passed of [false, true]) {
      it(`the new place, split since, cannot be written to here${passed ? ", and the library the split went to is open here and passed" : ""}: each warning names the cause it named before entries went by the place's present number (green before)`, async () => {
        const f = await movedThenSplit();
        const other = await openLibrary(at("N1"), { ...mkDeps(), deviceId: "dev-B", hostname: "host-B", pid: 99, appConfigDir: at("configB") });
        open.push(other);
        const x = passed ? await opened(at("N2")) : undefined;
        const out = await deleteOldCopy(src(), f.first.confirmToken, x ? { destRepo: x.repo, remainingRepo: x.repo } : {});
        await x?.lib.close();
        await other.close();
        warned(out.warnings, [f.a, f.b, f.c]);
        const cause = passed ? "the repo passed is not open on this library" : "the folder holds a different library";
        for (const p of [f.a, f.b, f.c]) {
          expect(out.warnings).toContain(`The library.old-copy-deleted audit event could not be recorded for project ${p.id} (${cause}); it is kept on this computer and recorded when the library is next opened here with write access`);
        }
        expect([(await kept(f.id1)).map(([id]) => id), (await kept(f.rest)).map(([id]) => id)]).toEqual([[f.a.id], [f.b.id, f.c.id].sort()]);
        await assertArrived([[at("N2"), f.a], [at("N1"), f.b], [at("N1"), f.c]], [f.id1, f.rest], { filesDeleted: out.filesDeleted });
      });
    }

    it("a deletion stopped after it removed a file, the new place split since: the entry of the stop goes where the entry of a deletion that ended goes", async () => {
      const f = await movedThenSplit();
      const busy = Object.assign(new Error("EBUSY: resource busy or locked, unlink"), { code: "EBUSY" });
      const real = fsp.unlink;
      let n = 0;
      const spy = vi.spyOn(fsp, "unlink").mockImplementation(async (file) => {
        if (String(file).startsWith(join(src(), "Projects")) && ++n === 2) throw busy;
        return real(file);
      });
      syncBuiltinESMExports();
      const answer = await deleteOldCopy(src(), { confirm: true }, { deps: mkDeps() })
        .catch((e: unknown) => e)
        .finally(() => {
          spy.mockRestore();
          syncBuiltinESMExports();
        });
      expect([answer === busy, n]).toEqual([true, 2]);
      // The projects that stayed at the new place have the entry of the stop; only the one elsewhere waits, under the library's number.
      expect([(await entries(at("N1"), f.b.folder)).length, (await entries(at("N1"), f.c.folder)).length]).toEqual([1, 1]);
      expect([(await kept(f.id1)).map(([id]) => id), await kept(f.rest)]).toEqual([[f.a.id], []]);
      // What went before the stop (files outside the projects too), the same count in each.
      const gone = (await entries(at("N1"), f.b.folder))[0]!.details!.filesDeleted as number;
      expect(gone).toBeGreaterThanOrEqual(1);
      await assertArrived([[at("N2"), f.a], [at("N1"), f.b], [at("N1"), f.c]], [f.id1, f.rest], { scope: "whole-library", filesDeleted: gone, rootRemoved: false });
    });

    it("a library that does not come from this one stands in the new place's folder: nothing is written into it, and all entries wait under the library's number (green before)", async () => {
      const f = await movedThenSplit();
      const { splitFrom: _s, movedAway: _m, ...meta } = JSON.parse(await readFile(join(at("N1"), "library.json"), "utf8")) as Record<string, unknown>;
      const foreign = newId();
      await writeFile(join(at("N1"), "library.json"), JSON.stringify({ ...meta, libraryId: foreign }));
      const before = await hashes(join(at("N1"), "Projects"));
      const out = await deleteOldCopy(src(), f.first.confirmToken);
      warned(out.warnings, [f.a, f.b, f.c]);
      expect(await hashes(join(at("N1"), "Projects"))).toEqual(before);
      expect([(await kept(f.id1)).map(([id]) => id), await kept(foreign), await kept(f.rest)]).toEqual([[f.a.id, f.b.id, f.c.id].sort(), [], []]);
    });

    it("a whole move and then another whole move, the first old copy deleted: all entries arrive at the last place at its next opening, once (green before)", async () => {
      const f = await fixture();
      const c = await addProject(f.repo, "C");
      const first = await wholeMove(f.lib, "N1");
      await wholeMove((await opened(at("N1"))).lib, "N2");
      const out = await deleteOldCopy(src(), first.confirmToken);
      warned(out.warnings, [f.a, f.b, c]);
      expect((await kept(f.lib.id)).map(([id]) => id)).toEqual([f.a.id, f.b.id, c.id].sort());
      await assertArrived([[at("N2"), f.a], [at("N2"), f.b], [at("N2"), c]], [f.lib.id], { scope: "whole-library", filesDeleted: out.filesDeleted });
    });

    it("the plain case, one move and its old copy deleted: one entry for each project, and no warning (green before)", async () => {
      const f = await fixture();
      const c = await addProject(f.repo, "C");
      const first = await wholeMove(f.lib, "N1");
      const out = await deleteOldCopy(src(), first.confirmToken);
      expect(out.warnings).toEqual([]);
      for (const p of [f.a, f.b, c]) expect((await entries(at("N1"), p.folder)).length, p.folder).toBe(1);
      await assertArrived([[at("N1"), f.a], [at("N1"), f.b], [at("N1"), c]], [f.lib.id], { scope: "whole-library", filesDeleted: out.filesDeleted, rootRemoved: true });
    });
  });

  describe("FR-1134: this computer's watched folders, their choices and the folders approved for imports reach the library that stays", () => {
    const FOLDERS = "watched-folders.json";
    const CHOICES = "watched-folder-choices.json";
    const APPROVED = "approved-import-folders.json";
    const stored = async <T>(file: string): Promise<Record<string, T>> => JSON.parse(await readFile(join(config(), file), "utf8").catch(() => "{}")) as Record<string, T>;
    type ByProject<T> = Record<string, Record<string, T>>;
    /** What the three files hold under a library's number: its projects' folders, its projects' choices, its approved folders. */
    const under = async (libraryId: string) => ({
      folders: (await stored<ByProject<string>>(FOLDERS))[libraryId] ?? {},
      choices: (await stored<ByProject<unknown>>(CHOICES))[libraryId] ?? {},
      approved: (await stored<string[]>(APPROVED))[libraryId] ?? [],
    });
    const bytes = async () => Promise.all([FOLDERS, CHOICES, APPROVED].map((n) => readFile(join(config(), n), "utf8").catch(() => null)));
    const inbox = async (n: string) => {
      await mkdir(at(n), { recursive: true });
      return realpath(at(n));
    };

    /**
     * A and B go, C stays (and further projects named in `more`). A has a watched folder; each project that stays has one,
     * paused, with a download agreed to and partly used; two folders are approved for imports.
     */
    async function withFolders(more: string[] = []) {
      const f = await fixture();
      const d = { repo: f.repo, lib: f.lib };
      const stay: Record<string, { id: string; folder: string; watch: string; dir: string }> = {};
      for (const n of ["C", ...more]) {
        const p = await addProject(f.repo, n);
        const dir = await inbox(`Inbox-${n}`);
        const watch = (await addWatchedFolder(d, p.id, dir)).id;
        await setWatchChoices(d, p.id, watch, { paused: true, notDownloaded: "download", confirmedBytes: 4096 });
        expect(await reserveWatchDownload(d, p.id, watch, 1, 1000, false)).toMatchObject({ reserved: true });
        stay[n] = { ...p, watch, dir };
      }
      const dirA = await inbox("Inbox-A");
      const watchA = (await addWatchedFolder(d, f.a.id, dirA)).id;
      const approved = [await inbox("Approved-1"), await inbox("Approved-2")];
      await rememberApprovedFolders(f.lib, approved);
      return { ...f, stay, c: stay.C!, dirA, watchA, approved, id1: f.lib.id, before: await under(f.lib.id) };
    }
    type Kit = Awaited<ReturnType<typeof withFolders>>;
    const RECORD = { paused: true, notDownloaded: "download", confirmedBytes: 4096, confirmation: 1, fetchedBytes: 1000 };

    /** The library at `root` shows project `n`'s folder, paused, with the count as it was; the number that went away holds nothing of it. */
    async function assertCarried(f: Kit, root: string, n = "C") {
      const p = f.stay[n]!;
      const x = await opened(root);
      const d = { repo: x.repo, lib: x.lib };
      expect(await listWatchedFolders(d, p.id), n).toMatchObject([{ id: p.watch, dir: p.dir }]);
      expect(await getWatchChoices(d, p.id, p.watch), n).toEqual({ paused: true, notDownloaded: "download", confirmedBytes: 4096 });
      const there = await under(x.lib.id);
      expect([there.folders[p.id], there.choices[p.id]], n).toEqual([{ [p.watch]: p.dir }, { [p.watch]: RECORD }]);
      const left = await under(f.id1);
      expect([left.folders[p.id], left.choices[p.id]], n).toEqual([undefined, undefined]);
      await x.lib.close();
      return x.lib.id;
    }
    /** The moved library keeps its own project's folder and the approvals, under the number it always had. */
    async function assertMovedKept(f: Kit) {
      const n1 = await opened(at("N1"));
      expect(n1.lib.id).toBe(f.id1);
      expect(await listWatchedFolders({ repo: n1.repo, lib: n1.lib }, f.a.id)).toMatchObject([{ id: f.watchA, dir: f.dirA }]);
      expect(await approvedFolders(n1.lib)).toEqual(f.approved);
      expect((await under(f.id1)).folders).toEqual({ [f.a.id]: { [f.watchA]: f.dirA } });
      await n1.lib.close();
    }

    it("a split: the old place, opened again, has the folder, its pause and its count, and the approved folders; the moved library keeps its own; nothing under the old number names a project that stayed", async () => {
      const f = await withFolders();
      const done = await take(f, "N1", ["A", "B"]);
      expect([done.verified, done.warnings]).toEqual([true, []]);
      const rest = await assertCarried(f, src());
      expect(rest).not.toBe(f.id1);
      expect((await under(rest)).approved).toEqual(f.approved);
      const old = await opened(src());
      expect(await approvedFolders(old.lib)).toEqual(f.approved);
      await old.lib.close();
      await assertMovedKept(f);
      expect((await under(f.id1)).choices).toEqual({});
      // No path of this computer went into either library or the move's records.
      for (const root of [src(), at("N1")]) {
        for (const rel of await walkFiles(root)) {
          const text = await readFile(join(root, rel), "latin1");
          for (const dir of [f.c.dir, f.dirA, ...f.approved]) expect(text.includes(dir), rel).toBe(false);
        }
      }
      // Later openings change nothing.
      const now = await bytes();
      await visit(at("N1"));
      await visit(src());
      expect(await bytes()).toEqual(now);
    });

    for (const cut of ["mark-old", "register", "close-source", "audit-split", "audit-move"] as const) {
      for (const between of [false, true]) {
        it(`the split cut after "${cut}"${between ? ", the old place opened in between" : ""}, then finished: the same end`, async () => {
          const f = await withFolders();
          moveSeams.crashAfter = cut;
          await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
          await f.lib.close();
          // Before the old place has its new number nothing may be carried there; after "audit-split" it has been.
          const rest = await numberOf(src());
          expect((await under(rest)).folders).toEqual(cut === "audit-move" ? { [f.c.id]: { [f.c.watch]: f.c.dir } } : {});
          if (between) await visit(src());
          expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
          expect(await assertCarried(f, src())).toBe(rest);
          expect((await under(rest)).approved).toEqual(f.approved);
          await assertMovedKept(f);
          const now = await bytes();
          expect(await finishMoveAt(at("N1"), mkDeps())).toBeUndefined();
          expect(await bytes()).toEqual(now);
        });
      }
    }

    it('cut after "switching-journal" (nothing was switched): the library keeps everything under its number, as before', async () => {
      const f = await withFolders();
      moveSeams.crashAfter = "switching-journal";
      await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      expect(await numberOf(src())).toBe(f.id1);
      const { approved: _a, ...kept1 } = await under(f.id1);
      expect(kept1).toEqual({ folders: f.before.folders, choices: f.before.choices });
      expect((await under(f.id1)).approved).toEqual(f.approved);
      const x = await opened(src());
      expect(await listWatchedFolders({ repo: x.repo, lib: x.lib }, f.c.id)).toMatchObject([{ id: f.c.watch, dir: f.c.dir }]);
      expect(await getWatchChoices({ repo: x.repo, lib: x.lib }, f.c.id, f.c.watch)).toMatchObject({ paused: true });
      expect(await approvedFolders(x.lib)).toEqual(f.approved);
    });

    it("cut, and the researcher sets the watch up anew at the old place before the split is finished: what she chose there stays, the old number's entry goes", async () => {
      const f = await withFolders();
      moveSeams.crashAfter = "close-source";
      await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      const old = await opened(src());
      const chosen = await inbox("Chosen-Since");
      await setWatchFolder({ repo: old.repo, lib: old.lib }, f.c.id, f.c.watch, chosen);
      await old.lib.close();
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      const there = await under(old.lib.id);
      expect([there.folders, there.choices]).toEqual([{ [f.c.id]: { [f.c.watch]: chosen } }, {}]);
      const left = await under(f.id1);
      expect([left.folders[f.c.id], left.choices]).toEqual([undefined, {}]);
    });

    it("a folder removed at the old place after the split is not brought back by a later finishing", async () => {
      const f = await withFolders();
      moveSeams.crashAfter = "audit-move";
      await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      const old = await opened(src());
      await removeWatchedFolder({ repo: old.repo, lib: old.lib }, f.c.id, f.c.watch);
      await old.lib.close();
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      expect((await under(old.lib.id)).folders).toEqual({ [f.c.id]: {} });
      expect((await under(f.id1)).folders[f.c.id]).toBeUndefined();
    });

    it("a folder approved for the moved library after the cut does not reach the library that stays, and one approved there does not reach the moved one", async () => {
      const f = await withFolders();
      moveSeams.crashAfter = "mark-old";
      await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      const rest = await numberOf(src());
      const later = await inbox("Approved-Later");
      const there = await inbox("Approved-There");
      await rememberApprovedFolders({ id: f.id1, appConfigDir: config() }, [later]);
      await rememberApprovedFolders({ id: rest, appConfigDir: config() }, [there]);
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      expect([(await under(rest)).approved, (await under(f.id1)).approved]).toEqual([[...f.approved, there], [...f.approved, later]]);
    });

    it("two splits, the first finished last: the project that stayed through both has its folder under the present number, the one the second split took under that library's number", async () => {
      const f = await withFolders(["D"]);
      moveSeams.crashAfter = "close-source";
      await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      const id2 = await numberOf(src());
      await takeNext("N2", ["C"]);
      const id3 = await numberOf(src());
      expect(new Set([f.id1, id2, id3]).size).toBe(3);
      // The second split had nothing of this computer's to carry yet: all of it still waits under the first number.
      expect([(await under(id2)).folders, (await under(id3)).folders]).toEqual([{}, {}]);
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      expect(await assertCarried(f, at("N2"), "C")).toBe(id2);
      expect(await assertCarried(f, src(), "D")).toBe(id3);
      expect([(await under(id2)).folders, (await under(id3)).folders]).toEqual([{ [f.c.id]: { [f.c.watch]: f.c.dir } }, { [f.stay.D!.id]: { [f.stay.D!.watch]: f.stay.D!.dir } }]);
      // Both halves of the second split, and the first's new place, keep what was approved for the undivided library.
      expect([(await under(id2)).approved, (await under(id3)).approved]).toEqual([f.approved, f.approved]);
      await assertMovedKept(f);
    });

    for (const file of [CHOICES, FOLDERS, APPROVED]) {
      it(`${file} cannot be read during the split: the split finishes, the new place opens for writing, and no folder is carried without its choices`, async () => {
        const f = await withFolders();
        // A folder in the file's place: every reading fails. What it held is put back afterwards.
        const kept = await readFile(join(config(), file), "utf8");
        await rm(join(config(), file));
        await mkdir(join(config(), file));
        const done = await take(f, "N1", ["A", "B"]);
        expect([done.verified, done.warnings]).toEqual([true, []]);
        expect(await readdir(at("N1"))).not.toContain(".move-journal.json");
        await rm(join(config(), file), { recursive: true });
        await writeFile(join(config(), file), kept);
        const n1 = await opened(at("N1"));
        await n1.lib.close();
        const rest = await numberOf(src());
        const there = await under(rest);
        if (file === APPROVED) {
          // The library that stays asks again; the watched folder and its pause are there.
          expect(there.approved).toEqual([]);
          await assertCarried(f, src());
        } else {
          // Not set up at the old place, as before this repair; never a folder without its pause.
          expect(there.folders).toEqual({});
          expect((await under(f.id1)).folders[f.c.id]).toEqual({ [f.c.watch]: f.c.dir });
          expect(there.approved).toEqual(f.approved);
          const old = await opened(src());
          expect((await listWatchedFolders({ repo: old.repo, lib: old.lib }, f.c.id)).map((w) => w.dir)).toEqual([undefined]);
        }
      });
    }

    it("a move of the whole library leaves the three files byte for byte", async () => {
      const f = await withFolders();
      const before = await bytes();
      expect(before.every((b) => b !== null)).toBe(true);
      expect((await executeMove(f.lib, at("N1"), { deps: mkDeps(), env })).verified).toBe(true);
      expect(await bytes()).toEqual(before);
      const n1 = await opened(at("N1"));
      expect(n1.lib.id).toBe(f.id1);
      expect(await listWatchedFolders({ repo: n1.repo, lib: n1.lib }, f.c.id)).toMatchObject([{ id: f.c.watch, dir: f.c.dir }]);
    });
  });

  describe("FR-1134: the Zotero sync of the projects that stayed goes on in their library", () => {
    const TAGS = { structure: "tags", duplicates: "skip" } as const;
    const bytes = async () => Promise.all([ZOTERO_SYNC_FILE, ZOTERO_SYNC_HISTORY_FILE].map((n) => readFile(join(config(), n), "utf8").catch(() => null)));
    const linksOf = async (libraryId: string) => (await readZoteroSyncSettings(config(), libraryId)).links;
    const runsOf = async (libraryId: string) => (await readZoteroSyncHistory(config(), libraryId)).map((r) => [r.id, r.projectId]);
    const run = (id: string, projectId: string, ref: string, extra: Partial<ZoteroSyncRun> = {}): ZoteroSyncRun => ({
      id,
      ref,
      projectId,
      trigger: "automatic",
      startedAt: "2026-11-08T09:00:00.000Z",
      finishedAt: "2026-11-08T09:01:00.000Z",
      outcome: "up-to-date",
      ...extra,
    });
    /** The link of a project that stayed, as it must arrive: paused after an undo, its full run done, its own options, a batch not finished. */
    const stayedLink = (projectId: string, ref: string) => ({ ref, projectId, paused: "undone", fullDone: true, options: TAGS, unfinished: "batch-0003/x" });
    const movedLink = (projectId: string) => ({ ref: "user:42", projectId, fullDone: false, options: { structure: "collections", duplicates: "merge" } as const });

    /**
     * A and B go, C stays (and further projects named in `more`). A is linked to the personal Zotero library; each project
     * that stays to a group of its own, paused after an undo, with a batch not finished; each has a run on record, and one
     * of C's carries a back-off that has run out.
     */
    async function withSync(more: string[] = []) {
      const f = await fixture();
      const stay: Record<string, { id: string; folder: string; ref: string }> = {};
      for (const [i, n] of ["C", ...more].entries()) stay[n] = { ...(await addProject(f.repo, n)), ref: `group:${9 + i}` };
      const id1 = f.lib.id;
      await writeZoteroSyncSettings(config(), id1, {
        automatic: true,
        everyMinutes: 240,
        links: [movedLink(f.a.id), ...Object.values(stay).map((p) => ({ ref: p.ref, projectId: p.id, fullDone: true, options: TAGS }))],
      });
      await putZoteroSyncRun(config(), id1, run("run-A", f.a.id, "user:42"));
      for (const [n, p] of Object.entries(stay)) {
        await pauseLink(config(), id1, p.ref, "undone");
        await setZoteroSyncUnfinished(config(), id1, p.ref, p.id, "batch-0003/x");
        await putZoteroSyncRun(config(), id1, run(`run-${n}`, p.id, p.ref, n === "C" ? { backoffUntil: "2026-11-08T12:00:00.000Z" } : {}));
      }
      return { ...f, stay, c: stay.C!, id1 };
    }
    type Kit = Awaited<ReturnType<typeof withSync>>;

    /** Project `n`'s link and run are under `rest`, whole; the number that went away has neither. */
    async function assertCarried(f: Kit, rest: string, n = "C") {
      const p = f.stay[n]!;
      expect((await linksOf(rest)).filter((l) => l.projectId === p.id), n).toEqual([stayedLink(p.id, p.ref)]);
      expect((await runsOf(rest)).filter(([, projectId]) => projectId === p.id), n).toEqual([[`run-${n}`, p.id]]);
      expect((await linksOf(f.id1)).filter((l) => l.projectId === p.id), n).toEqual([]);
      expect((await runsOf(f.id1)).filter(([, projectId]) => projectId === p.id), n).toEqual([]);
    }
    /** The moved library keeps its own project's link and run, and how often it syncs, under the number it always had. */
    async function assertMovedKept(f: Kit) {
      expect(await readZoteroSyncSettings(config(), f.id1)).toEqual({ automatic: true, everyMinutes: 240, links: [movedLink(f.a.id)] });
      expect(await runsOf(f.id1)).toEqual([["run-A", f.a.id]]);
    }

    it("a split: the link of the project that stayed, its pause, its unfinished batch, its run and the back-off are under the old place's new number; the moved library keeps its own", async () => {
      const f = await withSync();
      const done = await take(f, "N1", ["A", "B"]);
      expect([done.verified, done.warnings]).toEqual([true, []]);
      const rest = await numberOf(src());
      expect(rest).not.toBe(f.id1);
      await assertCarried(f, rest);
      expect(await readZoteroSyncSettings(config(), rest)).toEqual({ automatic: true, everyMinutes: 240, links: [stayedLink(f.c.id, f.c.ref)] });
      expect(zoteroHistoryBackoff(await readZoteroSyncHistory(config(), rest))).toBe(Date.parse("2026-11-08T12:00:00.000Z"));
      await assertMovedKept(f);
      // Later openings change nothing.
      const now = await bytes();
      await visit(at("N1"));
      await visit(src());
      expect(await bytes()).toEqual(now);
    });

    it("a back-off still running at the split holds both halves back, whichever project's run met it", async () => {
      const f = await withSync();
      const until = new Date(now.getTime() + 3 * 3_600_000).toISOString();
      await putZoteroSyncRun(config(), f.id1, run("run-A-held", f.a.id, "user:42", { outcome: "failed", reason: "backing-off", backoffUntil: until }));
      expect((await take(f, "N1", ["A", "B"])).verified).toBe(true);
      const rest = await numberOf(src());
      expect([zoteroHistoryBackoff(await readZoteroSyncHistory(config(), f.id1)), zoteroHistoryBackoff(await readZoteroSyncHistory(config(), rest))]).toEqual([Date.parse(until), Date.parse(until)]);
      // In the order they had (the newest first); the held run is listed in both, the moved project's other run only in its own.
      expect(await runsOf(rest)).toEqual([
        ["run-A-held", f.a.id],
        ["run-C", f.c.id],
      ]);
      expect(await runsOf(f.id1)).toEqual([
        ["run-A-held", f.a.id],
        ["run-A", f.a.id],
      ]);
    });

    for (const cut of ["mark-old", "close-source", "audit-split", "audit-move"] as const) {
      it(`the split cut after "${cut}", then finished: the same end`, async () => {
        const f = await withSync();
        moveSeams.crashAfter = cut;
        await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
        await f.lib.close();
        // Before the old place has its new number nothing may be carried there; after "audit-split" it has been.
        const rest = await numberOf(src());
        expect(await linksOf(rest)).toEqual(cut === "audit-move" ? [stayedLink(f.c.id, f.c.ref)] : []);
        expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
        await assertCarried(f, rest);
        await assertMovedKept(f);
        const now = await bytes();
        expect(await finishMoveAt(at("N1"), mkDeps())).toBeUndefined();
        expect(await bytes()).toEqual(now);
      });
    }

    it("cut, and the researcher links the Zotero library anew at the old place before the split is finished: what she set there stays, the old number's link goes", async () => {
      const f = await withSync();
      moveSeams.crashAfter = "close-source";
      await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      const rest = await numberOf(src());
      const since = { automatic: false, everyMinutes: 30 as const, links: [{ ref: f.c.ref, projectId: f.c.id, fullDone: false, options: { structure: "none" as const, duplicates: "keep-both" as const } }] };
      await writeZoteroSyncSettings(config(), rest, since);
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      expect(await readZoteroSyncSettings(config(), rest)).toEqual(since);
      await assertMovedKept(f);
    });

    it("two splits, the first finished last: each link ends under the number of the library that holds its project", async () => {
      const f = await withSync(["D"]);
      moveSeams.crashAfter = "close-source";
      await expect(take(f, "N1", ["A", "B"])).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      const id2 = await numberOf(src());
      await takeNext("N2", ["C"]);
      const id3 = await numberOf(src());
      expect(new Set([f.id1, id2, id3]).size).toBe(3);
      // The second split had nothing of this computer's to carry yet: all of it still waits under the first number.
      expect([await linksOf(id2), await linksOf(id3)]).toEqual([[], []]);
      expect((await finishMoveAt(at("N1"), mkDeps()))?.verified).toBe(true);
      await assertCarried(f, id2, "C");
      await assertCarried(f, id3, "D");
      expect([await linksOf(id2), await linksOf(id3)]).toEqual([[stayedLink(f.c.id, f.c.ref)], [stayedLink(f.stay.D!.id, f.stay.D!.ref)]]);
      await assertMovedKept(f);
    });

    for (const [file, how] of [
      [ZOTERO_SYNC_FILE, "cannot be read"],
      [ZOTERO_SYNC_HISTORY_FILE, "cannot be read"],
      [ZOTERO_SYNC_FILE, "was written by a newer version"],
      [ZOTERO_SYNC_HISTORY_FILE, "was written by a newer version"],
    ] as const) {
      it(`${file} ${how} during the split: the split finishes, the new place opens for writing, and the watched folder is carried all the same`, async () => {
        const f = await withSync();
        await mkdir(join(tmp, "Inbox-C"), { recursive: true });
        const dir = await realpath(join(tmp, "Inbox-C"));
        const watch = (await addWatchedFolder({ repo: f.repo, lib: f.lib }, f.c.id, dir)).id;
        const kept = await readFile(join(config(), file), "utf8");
        const newer = JSON.stringify({ v: 2, libraries: {} });
        // A folder in the file's place: every reading fails. What it held is put back afterwards.
        await rm(join(config(), file));
        if (how === "cannot be read") await mkdir(join(config(), file));
        else await writeFile(join(config(), file), newer);
        const done = await take(f, "N1", ["A", "B"]);
        expect([done.verified, done.warnings]).toEqual([true, []]);
        expect(await readdir(at("N1"))).not.toContain(".move-journal.json");
        if (how === "cannot be read") await rm(join(config(), file), { recursive: true });
        else expect(await readFile(join(config(), file), "utf8")).toBe(newer);
        expect((await readdir(config())).filter((n) => n.includes(".unreadable-"))).toEqual([]);
        await writeFile(join(config(), file), kept);
        const n1 = await opened(at("N1"));
        await n1.lib.close();
        const rest = await numberOf(src());
        if (file === ZOTERO_SYNC_HISTORY_FILE) {
          // No link goes where the back-off is not known: all as before this repair, to be linked again.
          expect(await linksOf(rest)).toEqual([]);
          expect((await linksOf(f.id1)).map((l) => l.projectId)).toEqual([f.a.id, f.c.id]);
        } else {
          // The runs went; the link was not touched.
          expect(await runsOf(rest)).toEqual([["run-C", f.c.id]]);
          expect((await linksOf(f.id1)).map((l) => l.projectId)).toEqual([f.a.id, f.c.id]);
        }
        const old = await opened(src());
        expect(await listWatchedFolders({ repo: old.repo, lib: old.lib }, f.c.id)).toMatchObject([{ id: watch, dir }]);
      });
    }

    it("the watched folders cannot be read during the split: the Zotero links are carried all the same", async () => {
      const f = await withSync();
      await mkdir(join(config(), "watched-folders.json"));
      expect((await take(f, "N1", ["A", "B"])).verified).toBe(true);
      await assertCarried(f, await numberOf(src()));
    });

    it("a move of the whole library leaves both files byte for byte", async () => {
      const f = await withSync();
      const before = await bytes();
      expect(before.every((b) => b !== null)).toBe(true);
      expect((await executeMove(f.lib, at("N1"), { deps: mkDeps(), env })).verified).toBe(true);
      expect(await bytes()).toEqual(before);
      expect((await linksOf(f.id1)).map((l) => l.projectId)).toEqual([f.a.id, f.c.id]);
    });
  });
});

describe("FR-1112: an old copy nobody touched is not said to be cut short", () => {
  const list = () => join(tmp, "config", "pending-old-copies.json");
  const hashList = async () => (await listPendingOldCopies(mkDeps()))[0]!.verifiedHashesFile;
  const markFile = () => join(tmp, "Src", "MOVED.json");
  /** Changes the one entry of the list of old copies, or the old copy's mark. */
  const editEntry = async (change: object) => {
    const j = JSON.parse(await readFile(list(), "utf8")) as { records: object[] };
    expect(j.records).toHaveLength(1);
    await writeFile(list(), JSON.stringify({ ...j, records: [{ ...j.records[0], ...change }] }));
  };
  const editMark = async (change: object) => writeFile(markFile(), JSON.stringify({ ...(JSON.parse(await readFile(markFile(), "utf8")) as object), ...change }));
  /** A whole move of the fixture; the new place's own writes afterwards take this computer's record further. */
  async function moved(ownEntries = 2) {
    const f = await fixture();
    for (let i = 0; i < ownEntries; i++) await ownEntry(f.repo);
    const dest = join(tmp, "Dest");
    await executeMove(f.lib, dest, { deps: mkDeps(), env });
    return { ...f, dest };
  }
  async function writeAtNewPlace(f: { dest: string; a: { id: string } }) {
    const n = await openAgain(f.dest);
    await n.repo.createSource(f.a.id, draft("Later"), [{ path: pdf, role: "original", handling: "copy" }], { provenance: provenance() });
    await ownEntry(n.repo);
    await n.lib.close();
  }
  async function assertOldCopyClean(f: Awaited<ReturnType<typeof moved>>) {
    const before = await hashes(f.lib.root);
    const old = await openAgain(f.lib.root);
    expect([old.lib.mode, old.lib.readOnlyReason]).toEqual(["read-only", "moved"]);
    expect(warningsOf(old.repo)).toEqual([]);
    for (const p of [f.a, f.b]) expect(await old.repo.verifyAudit(p.id)).toMatchObject(INTACT);
    expect(await old.repo.verifyLibraryAudit()).toMatchObject({ ok: true, alteredAt: [] });
    // Nothing is written into it.
    expect(await hashes(f.lib.root)).toEqual(before);
  }

  it("right after the move, and after the new place wrote more, into its own log too: no warning, and every check is good", async () => {
    const f = await moved();
    await assertOldCopyClean(f);
    await writeAtNewPlace(f);
    await assertOldCopyClean(f);
  });

  it("the library's own log did not exist at the move and the new place has written the first entry since: the same", async () => {
    const f = await moved(0);
    await writeAtNewPlace(f);
    await assertOldCopyClean(f);
  });

  it("a move cut after the new place wrote its entries, before and after it is finished: the same", async () => {
    const f = await fixture();
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "audit-move";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    await assertOldCopyClean({ ...f, dest });
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    await assertOldCopyClean({ ...f, dest });
  });

  for (const how of SPOILS) {
    it(`an old copy really altered (a project's log and the library's own ${how}): both are said, and the project beside it is not`, async () => {
      const f = await moved();
      await writeAtNewPlace(f);
      await spoil(logFile(f.lib.root, f.a.folder), how);
      await spoil(logFile(f.lib.root, "."), how);
      // A log made anew ends before this computer's record as an untouched one does: "truncated", as before.
      const kind = { cut: "truncated", "made anew": "truncated", changed: "chain-broken", emptied: "empty", deleted: "empty" }[how];
      const old = await openAgain(f.lib.root);
      expect(warningsOf(old.repo).sort()).toEqual([["*", kind], [f.a.id, kind]].sort());
      expect(await old.repo.verifyAudit(f.a.id)).toMatchObject({ ok: false, problem: { kind } });
      expect(await old.repo.verifyLibraryAudit()).toMatchObject({ ok: false, problem: { kind } });
      expect(await old.repo.verifyAudit(f.b.id)).toMatchObject(INTACT);
    });
  }

  // Everything below was so before FR-1112 too: only this computer's own checksums of its own move out of that folder
  // take the warning away; a failure to read them never does.
  const noProof: Array<[string, () => Promise<void>]> = [
    ["the list of old copies is missing", () => rm(list())],
    ["the list of old copies is damaged", () => writeFile(list(), "{ torn")],
    ["the list of old copies holds one unusable record beside this one", async () => {
      const j = JSON.parse(await readFile(list(), "utf8")) as { records: unknown[] };
      await writeFile(list(), JSON.stringify({ ...j, records: [...j.records, { id: 5 }] }));
    }],
    ["the list of old copies cannot be read", async () => {
      await rm(list());
      await mkdir(list());
    }],
    ["this copy's entry is gone from the list", () => writeFile(list(), JSON.stringify({ formatVersion: 1, records: [] }))],
    ["the checksums are missing", async () => rm(await hashList())],
    ["the checksums are damaged", async () => writeFile(await hashList(), "{ torn")],
    ["the checksums are an empty list", async () => writeFile(await hashList(), JSON.stringify({ files: {}, dirs: [] }))],
    ["this copy's entry is that of a deleted old copy", () => editEntry({ deleted: { at: NOW, remains: true } })],
    ["this copy's entry is that of a split", () => editEntry({ split: true })],
    ["this copy's entry is that of another library", () => editEntry({ libraryId: newId() })],
    ["MOVED.json is empty", () => writeFile(markFile(), "")],
    ["MOVED.json does not say which move wrote it", () => editMark({ moveId: undefined })],
    ["neither this copy's entry nor MOVED.json says which move it was", async () => {
      await editEntry({ moveId: undefined });
      await editMark({ moveId: undefined });
    }],
    ["MOVED.json is that of another move", () => editMark({ moveId: newId() })],
    ["MOVED.json names another library", () => editMark({ libraryId: newId() })],
  ];
  for (const [what, spoilIt] of noProof) {
    it(`${what}: the warning stays as before`, async () => {
      const f = await moved(0);
      await writeAtNewPlace(f);
      await spoilIt();
      const old = await openAgain(f.lib.root);
      expect(warningsOf(old.repo).sort()).toEqual([["*", "empty"], [f.a.id, "truncated"], [f.b.id, "truncated"]].sort());
      expect((await old.repo.verifyAudit(f.a.id)).ok).toBe(false);
    });
  }

  it("a MOVED.json put by hand into a living library whose log was cut hides nothing (green before FR-1112 too)", async () => {
    const f = await fixture();
    await f.lib.close();
    await spoil(logFile(f.lib.root, f.a.folder), "cut");
    for (const body of ["", JSON.stringify({ libraryId: f.lib.id, movedAt: NOW })]) {
      await writeFile(join(f.lib.root, "MOVED.json"), body);
      const old = await openAgain(f.lib.root);
      expect(warningsOf(old.repo)).toEqual([[f.a.id, "truncated"]]);
      await old.lib.close();
    }
  });

  // The library lives in the folder, and an entry of this computer's list still names the folder as moved out of: the
  // entry of a move that stopped before its mark, or of one the library came back from without a later entry here.
  const livingAgain: Array<[string, (f: Fixture) => Promise<void>]> = [
    ["a move that stopped before it marked the folder", async (f) => {
      moveSeams.crashAfter = "switching-journal";
      await expect(executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
    }],
    ["a move back whose own old copy the app deleted", async (f) => {
      await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env });
      await rm(f.lib.root, { recursive: true });
      const res = await executeMove((await openAgain(join(tmp, "Dest"))).lib, f.lib.root, { deps: mkDeps(), env });
      await deleteOldCopy(join(tmp, "Dest"), res.confirmToken);
    }],
    ["a move back made by another computer", async (f) => {
      await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env });
      await rm(f.lib.root, { recursive: true });
      const other = { ...mkDeps(), appConfigDir: join(tmp, "config-B"), deviceId: "dev-B", hostname: "host-B" };
      const there = await openLibrary(join(tmp, "Dest"), other);
      open.push(there);
      await executeMove(there, f.lib.root, { deps: other, env });
    }],
    ["the folder put back by hand", async (f) => {
      await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env });
      await rm(f.lib.root, { recursive: true });
      await rename(join(tmp, "Dest"), f.lib.root);
    }],
  ];
  for (const [what, come] of livingAgain) {
    it(`a library living in its folder after ${what}: its logs cut back to that move are said, whatever MOVED.json is put in by hand`, async () => {
      const f = await fixture();
      await ownEntry(f.repo);
      const logs = [logFile(f.lib.root, f.a.folder), logFile(f.lib.root, ".")];
      const then = await Promise.all(logs.map((p) => readFile(p)));
      await come(f);
      const living = await openAgain(f.lib.root);
      expect([living.lib.mode, warningsOf(living.repo)]).toEqual(["read-write", []]);
      await living.lib.close();
      await writeAtNewPlace({ dest: f.lib.root, a: f.a });
      for (const [i, p] of logs.entries()) await writeFile(p, then[i]!);
      for (const body of ["", "{}", JSON.stringify({ libraryId: f.lib.id, movedAt: NOW })]) {
        await writeFile(markFile(), body);
        const old = await openAgain(f.lib.root);
        expect(warningsOf(old.repo).sort(), body).toEqual([["*", "truncated"], [f.a.id, "truncated"]].sort());
        expect((await old.repo.verifyAudit(f.a.id)).ok, body).toBe(false);
        expect((await old.repo.verifyLibraryAudit()).ok, body).toBe(false);
        await old.lib.close();
      }
    });
  }

  it("a move that stopped before it marked the folder, and a MOVED.json with that move's own id put in by hand: the logs cut back to that move are said", async () => {
    const f = await fixture();
    await ownEntry(f.repo);
    const logs = [logFile(f.lib.root, f.a.folder), logFile(f.lib.root, ".")];
    const then = await Promise.all(logs.map((p) => readFile(p)));
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "switching-journal";
    await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    await writeAtNewPlace({ dest: f.lib.root, a: f.a });
    for (const [i, p] of logs.entries()) await writeFile(p, then[i]!);
    const { moveId } = (JSON.parse(await readFile(join(dest, ".move-journal.json"), "utf8")) as { switch: { moveId: string } }).switch;
    expect(moveId).toEqual(expect.any(String));
    await writeFile(markFile(), JSON.stringify({ libraryId: f.lib.id, movedAt: NOW, moveId }));
    const old = await openAgain(f.lib.root);
    expect(warningsOf(old.repo).sort()).toEqual([["*", "truncated"], [f.a.id, "truncated"]].sort());
    expect((await old.repo.verifyAudit(f.a.id)).ok).toBe(false);
    expect((await old.repo.verifyLibraryAudit()).ok).toBe(false);
  });

  // An unfinished move is known to have marked the folder by its own journal at the new place, and by nothing else.
  type JournalAsRead = { libraryId: string; phase: string; switch: { pendingId: string; done: string[] } };
  const noMarkKnown: Array<[string, (j: JournalAsRead) => string | undefined]> = [
    ["is gone", () => undefined],
    ["is damaged", () => "{ torn"],
    ["does not have the mark as done", (j) => JSON.stringify({ ...j, switch: { ...j.switch, done: j.switch.done.filter((d) => d !== "mark-old") } })],
    ["is that of another move", (j) => JSON.stringify({ ...j, switch: { ...j.switch, pendingId: newId() } })],
  ];
  for (const [what, change] of noMarkKnown) {
    it(`an unfinished move whose journal at the new place ${what}: the warning stays as before`, async () => {
      const f = await fixture();
      const dest = join(tmp, "Dest");
      moveSeams.crashAfter = "audit-move";
      await expect(executeMove(f.lib, dest, { deps: mkDeps(), env })).rejects.toBeInstanceOf(SimulatedMoveCrash);
      await f.lib.close();
      const jp = join(dest, ".move-journal.json");
      const body = change(JSON.parse(await readFile(jp, "utf8")) as JournalAsRead);
      if (body === undefined) await rm(jp);
      else await writeFile(jp, body);
      const old = await openAgain(f.lib.root);
      expect(warningsOf(old.repo).map(([id]) => id).sort()).toEqual([f.a.id, f.b.id].sort());
      expect((await old.repo.verifyAudit(f.a.id)).ok).toBe(false);
    });
  }

  for (const name of ["._0001.jsonl", "0001 (conflicted copy).jsonl"]) {
    it(`another program's file "${name}" lay beside the logs at the move: no warning, and every check is good`, async () => {
      const f = await fixture();
      await ownEntry(f.repo);
      for (const folder of [f.a.folder, "."]) await writeFile(join(dirname(logFile(f.lib.root, folder)), name), "x\n");
      const dest = join(tmp, "Dest");
      await executeMove(f.lib, dest, { deps: mkDeps(), env });
      await writeAtNewPlace({ dest, a: f.a });
      await assertOldCopyClean({ ...f, dest });
    });
  }

  it("one opening of the old copy reads the move's checksums once, not once for each project", async () => {
    const f = await moved();
    await writeAtNewPlace(f);
    const checksums = await hashList();
    const spy = vi.spyOn(fsp, "readFile");
    syncBuiltinESMExports();
    try {
      const old = await openAgain(f.lib.root);
      expect(warningsOf(old.repo)).toEqual([]);
      for (const p of [f.a, f.b]) expect(await old.repo.verifyAudit(p.id)).toMatchObject(INTACT);
      expect(spy.mock.calls.filter(([p]) => p === checksums)).toHaveLength(1);
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it("the old copy opened through a link to its folder: no warning, and every check is good", async () => {
    const f = await moved();
    await symlink(f.lib.root, join(tmp, "Link"));
    const old = await openAgain(join(tmp, "Link"));
    expect(warningsOf(old.repo)).toEqual([]);
    expect(await old.repo.verifyAudit(f.a.id)).toMatchObject(INTACT);
  });

  it("only a log that ends early or is empty can be as the move left it: every other finding stays", async () => {
    const asMoved = { logAsMoved: async () => true };
    const left = [];
    for (const kind of ["chain-broken", "head-mismatch", "truncated", "empty", "anchor-missing"] as const) if (await unlessAsMoved(asMoved, "audit", { kind })) left.push(kind);
    expect(left).toEqual(["chain-broken", "head-mismatch", "anchor-missing"]);
  });

  it("the move's checksums are kept by log folder, and only those of the logs: a project is not looked up in the list of every file", async () => {
    const f = await moved(1);
    const logs = await logsMovedFrom(mkDeps(), f.lib.root, f.lib.id);
    expect([...logs!.keys()].sort()).toEqual(["audit", `${f.a.folder}/audit`, `${f.b.folder}/audit`].sort());
    expect([...logs!.get("audit")!]).toEqual([["0001.jsonl", await sha(logFile(f.lib.root, "."))]]);
  });

  it("a library moved away and back again: the first move's checksums prove nothing for the folder any more", async () => {
    const f = await moved();
    const log = logFile(f.lib.root, f.a.folder);
    const [then, mark] = [await readFile(log), await readFile(join(f.lib.root, "MOVED.json"))];
    await rm(f.lib.root, { recursive: true });
    const n = await openAgain(f.dest);
    await executeMove(n.lib, f.lib.root, { deps: mkDeps(), env });
    // The living library's log rolled back to what it was at the first move, and that move's mark put in again.
    await writeFile(log, then);
    await writeFile(join(f.lib.root, "MOVED.json"), mark);
    expect(warningsOf((await openAgain(f.lib.root)).repo)).toContainEqual([f.a.id, "truncated"]);
  });

  // Where things stand, not a promise: the checksums are those of the files as the move found them. A log cut while the
  // library was open, just before the move, is therefore said at the new place, which records it, and not at the old copy.
  it("a log cut while the library was open and then moved at once: the new place records the mismatch", async () => {
    const f = await fixture();
    await spoil(logFile(f.lib.root, f.a.folder), "cut");
    const dest = join(tmp, "Dest");
    await executeMove(f.lib, dest, { deps: mkDeps(), env });
    expect((await auditOf(dest, f.a.folder)).filter((e) => e.action.startsWith("audit.anchor")).map((e) => [e.action, e.details?.kind])).toEqual([["audit.anchor-mismatch", "truncated"]]);
    expect((await (await openAgain(dest)).repo.verifyAudit(f.a.id)).ok).toBe(false);
    expect(warningsOf((await openAgain(f.lib.root)).repo)).toEqual([]);
  });

  for (const how of ["emptied", "deleted"] as const) {
    it(`a project's log ${how} while the library was open and then moved at once is still said at the old copy too: a project always has a log`, async () => {
      const f = await fixture();
      await spoil(logFile(f.lib.root, f.a.folder), how);
      await executeMove(f.lib, join(tmp, "Dest"), { deps: mkDeps(), env });
      expect(warningsOf((await openAgain(f.lib.root)).repo)).toEqual([[f.a.id, "empty"]]);
    });
  }
});

describe("FR-1142: a split loses no finished backup that was not listed yet, and no waiting entry about removed backups", () => {
  const UNFINISHED = "The backup was interrupted before it was finished; nothing of it was kept.";
  const dirOf = (root: string) => join(root, "Backups");
  /** Every backup of a project in the Backups folder at `root`, temporary files included. */
  const filesOf = async (root: string, name = "A") => (await readdir(dirOf(root)).catch(() => [] as string[])).filter((n) => n.startsWith(`${name} - backup - modified `)).sort();
  type State = { pending: Record<string, { kind: string; projectId: string; files?: string[] }>; failures: Record<string, { reason: string }> };
  const stateOf = async (root: string) => JSON.parse(await readFile(join(dirOf(root), "backups-state.json"), "utf8")) as State;
  /** The records not settled yet in the state file at `root` (none without the file). */
  const pendingOf = async (root: string) => ((await readdir(dirOf(root)).catch(() => [] as string[])).includes("backups-state.json") ? Object.values((await stateOf(root)).pending).map((p) => [p.kind, p.projectId]) : []);
  const removals = async (root: string, folder: string) => (await auditOf(root, folder)).filter((e) => e.action === "backup.prune");
  const later = () => void (now = new Date(now.getTime() + 3_600_000));
  /** Two listed backups of A, one of B, and a third of A that stopped at `point`. */
  async function cutBackup(f: Fixture, point: "after-zip" | "before-commit" | "at-commit" | "after-commit" | "before-manifest") {
    for (const id of [f.a.id, f.b.id, f.a.id]) {
      later();
      await backupProject(f.repo, id, { locationEnv: env });
    }
    later();
    backupSeams.crashAt = point;
    await expect(backupProject(f.repo, f.a.id, { locationEnv: env })).rejects.toBeInstanceOf(SimulatedCrash);
  }
  /** Two backups of a project, and the removal of the older one whose audit entry could not be written. */
  async function removalNotRecorded(f: Fixture, id: string) {
    for (let i = 0; i < 2; i++) {
      later();
      await backupProject(f.repo, id, { locationEnv: env });
    }
    seams.failAuditAppendFor = id;
    await expect(pruneBackups(f.repo, id, 1)).rejects.toMatchObject({ name: "PruneNotRecordedError" });
    seams.failAuditAppendFor = undefined;
  }
  const split = (f: Fixture, dest: string) => executeMove(f.lib, dest, { deps: mkDeps(), env, excludeProjectIds: [f.b.id] });

  it.each(["with", "without"])("a finished backup under its own name, while its record (%s its entry), the list and the log are older copies: it goes along, and is overwritten nowhere", async (how) => {
    const f = await fixture();
    for (const id of [f.a.id, f.b.id]) {
      later();
      await backupProject(f.repo, id, { locationEnv: env });
    }
    const older = [join(dirOf(f.lib.root), "backups-manifest.json"), join(f.lib.root, ...f.a.folder.split("/"), "audit", "0001.jsonl")];
    const state = join(dirOf(f.lib.root), "backups-state.json");
    const texts = new Map([[older[0]!, await readFile(older[0]!, "utf8")]]);
    later();
    backupSeams.beforeCommit = async () => {
      texts.set(state, await readFile(state, "utf8"));
      texts.set(older[1]!, await readFile(older[1]!, "utf8"));
    };
    const { path } = await backupProject(f.repo, f.a.id, { locationEnv: env, prune: false });
    backupSeams.beforeCommit = undefined;
    const was = await sha(path);
    if (how === "without") {
      const s = JSON.parse(texts.get(state)!) as { pending: Record<string, { entry?: unknown }> };
      for (const op of Object.values(s.pending)) delete op.entry;
      texts.set(state, JSON.stringify(s));
    }
    for (const [file, text] of texts) await writeFile(file, text);
    await f.lib.close();
    const again = await openAgain(f.lib.root);
    const dest = join(tmp, "Dest");
    await split({ ...f, lib: again.lib }, dest);
    expect(await sha(join(dirOf(dest), basename(path)))).toBe(was);
    if ((await filesOf(f.lib.root)).includes(basename(path))) expect(await sha(path)).toBe(was);
  });

  it.each(["after-commit", "before-manifest"] as const)("(a) a finished backup whose listing was cut short (%s) goes with its project, stays at the old place until 'Delete the old copy', and is listed at the new one", async (point) => {
    const f = await fixture();
    await cutBackup(f, point);
    const finished = (await filesOf(f.lib.root)).filter((n) => !n.includes(".tmp-"));
    expect(finished).toHaveLength(3);
    const before = Object.fromEntries(await Promise.all(finished.map(async (n) => [n, await sha(join(dirOf(f.lib.root), n))] as const)));
    const dest = join(tmp, "Dest");
    const res = await split(f, dest);
    // The split opened the old library: all three are still there, whole; and at every later opening.
    expect(await filesOf(f.lib.root)).toEqual(finished);
    // It is not listed there (its project is not there any more), and its record stays while the file does.
    expect(await pendingOf(f.lib.root)).toEqual([["create", f.a.id]]);
    const listedAtOld = (JSON.parse(await readFile(join(dirOf(f.lib.root), "backups-manifest.json"), "utf8")) as { backups: { projectId: string }[] }).backups;
    expect(listedAtOld.filter((b) => b.projectId === f.a.id)).toHaveLength(2);
    const old = await openAgain(f.lib.root);
    expect(await filesOf(f.lib.root)).toEqual(finished);
    for (const n of finished) expect([await sha(join(dirOf(f.lib.root), n)), await sha(join(dirOf(dest), n))]).toEqual([before[n], before[n]]);
    expect((await listBackups(old.repo, f.b.id))).toHaveLength(1);
    // The new place finishes its listing.
    const moved = await openAgain(dest);
    expect((await listBackups(moved.repo, f.a.id)).map((b) => b.file).sort()).toEqual(finished);
    expect(await pendingOf(dest)).toEqual([]);
    expect(await projectWarnings(moved.repo, f.a.id)).not.toContain("backup-failed");
    // "Delete the old copy" removes it there like the listed ones, and the next opening keeps no record of it.
    await old.lib.close();
    expect((await deleteOldCopy(f.lib.root, res.confirmToken, { destRepo: moved.repo })).kept).toEqual([]);
    expect(await filesOf(f.lib.root)).toEqual([]);
    expect(await filesOf(f.lib.root, "B")).toHaveLength(1);
    await openAgain(f.lib.root);
    expect(await pendingOf(f.lib.root)).toEqual([]);
    expect(await filesOf(dest)).toEqual(finished);
  });

  it.each(["after-zip", "before-commit"] as const)("(a) an unfinished backup (%s) is still cleared by the split's opening of the old library and is not carried; its project says so at the new place", async (point) => {
    const f = await fixture();
    await cutBackup(f, point);
    const dest = join(tmp, "Dest");
    await split(f, dest);
    expect(await filesOf(f.lib.root)).toHaveLength(2);
    expect(await pendingOf(f.lib.root)).toEqual([]);
    expect(await filesOf(dest)).toHaveLength(2);
    const moved = await openAgain(dest);
    expect(await listBackups(moved.repo, f.a.id)).toHaveLength(2);
    expect(await pendingOf(dest)).toEqual([]);
    expect((await stateOf(dest)).failures[f.a.id]?.reason).toBe(UNFINISHED);
  });

  it("(a) the moved project's folder is gone from the old place before the old library opens: a finished backup still there stays", async () => {
    const f = await fixture();
    await cutBackup(f, "before-manifest");
    const finished = await filesOf(f.lib.root);
    moveSeams.crashAfter = "mark-old";
    await expect(split(f, join(tmp, "Dest"))).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    await rm(join(f.lib.root, f.a.folder), { recursive: true });
    await openAgain(f.lib.root);
    expect(await filesOf(f.lib.root)).toEqual(finished);
  });

  it("(b) a removal of old backups whose entry still waits goes with its project: recorded once at the new place, by the first ordinary opening", async () => {
    const f = await fixture();
    await removalNotRecorded(f, f.a.id);
    const dest = join(tmp, "Dest");
    await split(f, dest);
    expect(await pendingOf(dest)).toEqual([["prune", f.a.id]]);
    expect(await pendingOf(f.lib.root)).toEqual([]);
    expect(await removals(dest, f.a.folder)).toEqual([]);
    for (let i = 0; i < 2; i++) {
      const { lib } = await openAgain(dest);
      const late = await removals(dest, f.a.folder);
      expect(late).toHaveLength(1);
      expect(late[0]!.details).toMatchObject({ recovered: true, keep: 1 });
      expect((late[0]!.details as { files: string[] }).files).toHaveLength(1);
      await lib.close();
    }
    expect(await pendingOf(dest)).toEqual([]);
    expect(await removals(f.lib.root, f.a.folder)).toEqual([]);
  });

  it("(b) one of the project that stays is recorded there, once, and does not go along (green before FR-1142 too)", async () => {
    const f = await fixture();
    await removalNotRecorded(f, f.b.id);
    const dest = join(tmp, "Dest");
    await split(f, dest);
    // Before any opening of the new place, which would sort it out.
    expect(await pendingOf(dest)).toEqual([]);
    await openAgain(f.lib.root);
    expect(await removals(f.lib.root, f.b.folder)).toHaveLength(1);
    expect(await pendingOf(f.lib.root)).toEqual([]);
    await openAgain(dest);
    expect(await pendingOf(dest)).toEqual([]);
  });

  /** Makes the last line of A's log at the old place that `like` matches unreadable. */
  async function damageLog(f: Fixture, like: string) {
    const log = join(f.lib.root, ...f.a.folder.split("/"), "audit", "0001.jsonl");
    const lines = (await readFile(log, "utf8")).split("\n");
    lines[lines.map((l) => l.includes(like)).lastIndexOf(true)] = "{ damaged";
    await writeFile(log, lines.join("\n"));
  }

  it("(a) a backup of which the log cannot tell whether it was finished goes along, and 'Delete the old copy' leaves nothing of it behind", async () => {
    const f = await fixture();
    await cutBackup(f, "after-commit");
    await damageLog(f, '"action":"backup.create"');
    const named = (await filesOf(f.lib.root)).filter((n) => !n.includes(".tmp-"));
    expect(named).toHaveLength(3);
    const dest = join(tmp, "Dest");
    const res = await split(f, dest);
    expect(await filesOf(f.lib.root)).toEqual(named);
    expect(await filesOf(dest)).toEqual(named);
    const moved = await openAgain(dest);
    expect(await filesOf(dest)).toEqual(named);
    const gone = await deleteOldCopy(f.lib.root, res.confirmToken, { destRepo: moved.repo });
    expect([gone.kept, gone.leftovers, gone.warnings]).toEqual([[], [], []]);
    await openAgain(f.lib.root);
    expect(await filesOf(f.lib.root)).toEqual([]);
    expect(await pendingOf(f.lib.root)).toEqual([]);
  });

  it.each([
    ["the listed name has another file, and the record says the archive's own", "record"],
    ["the listed name has another file, and the archive only its temporary name", "temp"],
    ["the record is lost, the archive has only its temporary name, and the list names it", "lost"],
    ["the record is lost, the archive has only its temporary name, and only the log names it", "lost, list older"],
  ] as const)("(a) %s: it goes along and is listed at the new place, and the old place keeps none of it", async (_say, how) => {
    const f = await fixture();
    await cutBackup(f, "after-commit");
    const dir = dirOf(f.lib.root);
    const [state, list] = [join(dir, "backups-state.json"), join(dir, "backups-manifest.json")];
    const s = JSON.parse(await readFile(state, "utf8")) as { pending: Record<string, { file: string; tmp: string; entry: { file: string } }> };
    const op = Object.values(s.pending)[0]!;
    const m = JSON.parse(await readFile(list, "utf8")) as { backups: unknown[] };
    if (how !== "lost, list older") m.backups.push({ ...op.entry });
    await writeFile(list, JSON.stringify(m));
    const [name, temp] = [join(dir, op.file), join(dir, op.tmp)];
    const bytes = await readFile(temp);
    const second = op.file.replace(".zip", " (2).zip");
    await rm(name, { force: true });
    if (how === "record") {
      await fsp.rename(temp, join(dir, second));
      op.file = op.entry.file = second;
    }
    if (how === "record" || how === "temp") await writeFile(name, "another file");
    if (how.startsWith("lost")) await rm(state);
    else await writeFile(state, JSON.stringify(s));
    const holding = async (root: string) => {
      const out: string[] = [];
      for (const n of await readdir(dirOf(root))) if ((await readFile(join(dirOf(root), n))).equals(bytes)) out.push(n);
      return out;
    };
    const dest = join(tmp, "Dest");
    const res = await split(f, dest);
    const moved = await openAgain(dest);
    const expected = how.startsWith("lost") ? basename(name) : second;
    expect((await listBackups(moved.repo, f.a.id)).map((b) => b.file)).toContain(expected);
    expect(await holding(dest)).toEqual([expected]);
    expect(await pendingOf(dest)).toEqual([]);
    expect(await projectWarnings(moved.repo, f.a.id)).toEqual([]);
    await deleteOldCopy(f.lib.root, res.confirmToken, { destRepo: moved.repo });
    expect(await holding(f.lib.root)).toEqual([]);
    if (how === "record") expect(await readFile(name, "utf8")).toBe("another file");
  });

  it.each(["a list that names it", "a log that names it"] as const)("(a) the record of a finished backup is older, its bytes have only their temporary name, and there is %s: it goes along, and is listed at the new place", async (what) => {
    const f = await fixture();
    await cutBackup(f, "after-commit");
    const state = join(dirOf(f.lib.root), "backups-state.json");
    const s = JSON.parse(await readFile(state, "utf8")) as { pending: Record<string, { file: string; tmp: string; commits: boolean; entry?: object }> };
    const op = Object.values(s.pending)[0]!;
    const list = join(dirOf(f.lib.root), "backups-manifest.json");
    if (what === "a list that names it") {
      const m = JSON.parse(await readFile(list, "utf8")) as { backups: object[] };
      m.backups.push(op.entry!);
      await writeFile(list, JSON.stringify(m));
      await damageLog(f, '"action":"backup.create"');
      op.commits = false;
    } else {
      delete op.entry; // from before the archive was complete
      delete (op as { commits?: boolean }).commits;
    }
    await writeFile(state, JSON.stringify(s));
    await rm(join(dirOf(f.lib.root), op.file));
    const bytes = await sha(join(dirOf(f.lib.root), op.tmp));
    const dest = join(tmp, "Dest");
    await split(f, dest);
    // Nothing of it is destroyed at the old place either.
    expect(await sha(join(dirOf(f.lib.root), op.tmp))).toBe(bytes);
    const moved = await openAgain(dest);
    expect((await listBackups(moved.repo, f.a.id)).map((b) => [b.file, b.sha256])).toContainEqual([op.file, bytes]);
    expect(await sha(join(dirOf(dest), op.file))).toBe(bytes);
    expect(await pendingOf(dest)).toEqual([]);
    expect(await projectWarnings(moved.repo, f.a.id)).not.toContain("backup-failed");
  });

  it("(a) the record of a finished backup is from before its archive was complete, and only the log names it: the file goes along under its name, and is listed at the new place", async () => {
    const f = await fixture();
    await cutBackup(f, "before-manifest");
    const state = join(dirOf(f.lib.root), "backups-state.json");
    const s = JSON.parse(await readFile(state, "utf8")) as { pending: Record<string, { file?: string; commits?: boolean; entry?: object }> };
    const op = Object.values(s.pending)[0]!;
    const file = op.file!;
    for (const k of ["file", "commits", "entry"] as const) delete op[k];
    await writeFile(state, JSON.stringify(s));
    const dest = join(tmp, "Dest");
    await split(f, dest);
    const moved = await openAgain(dest);
    expect((await listBackups(moved.repo, f.a.id)).map((b) => b.file)).toContain(file);
    expect(await pendingOf(dest)).toEqual([]);
  });

  it("(a) the archive of a finished backup not listed yet was changed: it goes along with its record, and the new place says that the backup is missing", async () => {
    const f = await fixture();
    await cutBackup(f, "before-manifest");
    const state = join(dirOf(f.lib.root), "backups-state.json");
    const op = Object.values((JSON.parse(await readFile(state, "utf8")) as { pending: Record<string, { file: string }> }).pending)[0]!;
    // One byte of the first file's time in the archive: it can still be read, and names its project.
    const archive = await readFile(join(dirOf(f.lib.root), op.file));
    archive[10]! ^= 2;
    await writeFile(join(dirOf(f.lib.root), op.file), archive);
    const dest = join(tmp, "Dest");
    await split(f, dest);
    expect(await filesOf(dest)).toContain(op.file);
    const moved = await openAgain(dest);
    expect(await listBackups(moved.repo, f.a.id)).toHaveLength(2);
    expect((await stateOf(dest)).failures[f.a.id]?.reason).toBe("The finished backup is missing from the Backups folder; it was not listed.");
  });

  it("(a) an unfinished backup with only its temporary file, of a project whose log cannot be read whole: nothing of it stays at the old place", async () => {
    const f = await fixture();
    await cutBackup(f, "after-zip");
    await damageLog(f, '"action"');
    await split(f, join(tmp, "Dest"));
    expect((await filesOf(f.lib.root)).filter((n) => n.includes(".tmp-"))).toEqual([]);
    expect(await pendingOf(f.lib.root)).toEqual([]);
  });

  it("(a) another file under the name of a backup not listed yet is not taken for it: it stays, and is said to match no project", async () => {
    const f = await fixture();
    const known = new Set<string>();
    await cutBackup(f, "before-manifest");
    const m = JSON.parse(await readFile(join(dirOf(f.lib.root), "backups-manifest.json"), "utf8")) as { backups: { file: string }[] };
    for (const b of m.backups) known.add(b.file);
    const [name] = (await filesOf(f.lib.root)).filter((n) => !known.has(n));
    await writeFile(join(dirOf(f.lib.root), name!), "another file");
    const dest = join(tmp, "Dest");
    const res = await split(f, dest);
    expect(await filesOf(dest)).not.toContain(name);
    const moved = await openAgain(dest);
    const gone = await deleteOldCopy(f.lib.root, res.confirmToken, { destRepo: moved.repo });
    expect(gone.warnings).toEqual(["1 backup in the old library's Backups folder could not be matched to a project and was left where it is."]);
    expect(await readFile(join(dirOf(f.lib.root), name!), "utf8")).toBe("another file");
  });

  it("(a) one that cannot be told, whose archive was changed and has no temporary name left, goes along by its record, and 'Delete the old copy' removes it", async () => {
    const f = await fixture();
    await cutBackup(f, "before-manifest");
    const m = JSON.parse(await readFile(join(dirOf(f.lib.root), "backups-manifest.json"), "utf8")) as { backups: { file: string }[] };
    const [name] = (await filesOf(f.lib.root)).filter((n) => !m.backups.some((b) => b.file === n));
    await appendFile(join(dirOf(f.lib.root), name!), "x");
    const digest = await sha(join(dirOf(f.lib.root), name!));
    await damageLog(f, '"action":"backup.create"');
    const dest = join(tmp, "Dest");
    const res = await split(f, dest);
    const moved = await openAgain(dest);
    expect(await sha(join(dirOf(dest), name!))).toBe(digest);
    expect(await pendingOf(dest)).toEqual([["create", f.a.id]]);
    const gone = await deleteOldCopy(f.lib.root, res.confirmToken, { destRepo: moved.repo });
    expect([gone.kept, gone.leftovers]).toEqual([[], []]);
    expect(await filesOf(f.lib.root)).toEqual([]);
  });

  it("(a) the end of the log is cut off and still there at the split: the finished backup goes along and stays, whole", async () => {
    const f = await fixture();
    await cutBackup(f, "before-manifest");
    const finished = await filesOf(f.lib.root);
    const log = join(f.lib.root, ...f.a.folder.split("/"), "audit", "0001.jsonl");
    const whole = await readFile(log, "utf8");
    expect(whole.trimEnd().split("\n").at(-1)).toContain('"action":"backup.create"');
    await writeFile(log, whole.slice(0, -20));
    const dest = join(tmp, "Dest");
    await split(f, dest);
    for (let i = 0; i < 2; i++) {
      await (await openAgain(f.lib.root)).lib.close();
      await (await openAgain(dest)).lib.close();
    }
    expect(await filesOf(f.lib.root)).toEqual(finished);
    expect(await filesOf(dest)).toEqual(finished);
  });

  it("(a) another project's backup under the name of one that cannot be told does not go along, and 'Delete the old copy' leaves it", async () => {
    const f = await fixture();
    await cutBackup(f, "before-manifest");
    const m = JSON.parse(await readFile(join(dirOf(f.lib.root), "backups-manifest.json"), "utf8")) as { backups: { file: string; projectId: string }[] };
    const [name] = (await filesOf(f.lib.root)).filter((n) => !m.backups.some((b) => b.file === n));
    await rm(join(dirOf(f.lib.root), name!));
    await rename(join(dirOf(f.lib.root), m.backups.find((b) => b.projectId === f.b.id)!.file), join(dirOf(f.lib.root), name!));
    const digest = await sha(join(dirOf(f.lib.root), name!));
    await damageLog(f, '"action":"backup.create"');
    const dest = join(tmp, "Dest");
    const res = await split(f, dest);
    expect(await filesOf(dest)).not.toContain(name);
    const moved = await openAgain(dest);
    await deleteOldCopy(f.lib.root, res.confirmToken, { destRepo: moved.repo });
    expect(await sha(join(dirOf(f.lib.root), name!))).toBe(digest);
  });

  it.each(["another file has its name", "nothing has its name"] as const)("(a) one that cannot be told, with its temporary name alone (%s), goes along too, and 'Delete the old copy' removes it", async (what) => {
    const f = await fixture();
    await cutBackup(f, "at-commit");
    const temp = (await filesOf(f.lib.root)).find((n) => n.includes(".tmp-"))!;
    const name = temp.replace(/\.tmp-.*$/u, "");
    const digest = await sha(join(dirOf(f.lib.root), temp));
    await rm(join(dirOf(f.lib.root), name));
    const taken = what === "another file has its name";
    if (taken) await writeFile(join(dirOf(f.lib.root), name), "another file");
    await damageLog(f, '"action"');
    const dest = join(tmp, "Dest");
    const res = await split(f, dest);
    // The split's opening of the old library leaves it there, whole, by the name it went along with.
    await (await openAgain(f.lib.root)).lib.close();
    expect(await sha(join(dirOf(f.lib.root), temp))).toBe(digest);
    const moved = await openAgain(dest);
    expect(await filesOf(dest)).toHaveLength(3);
    expect(await sha(join(dirOf(dest), name))).toBe(digest);
    expect(await pendingOf(dest)).toEqual([["create", f.a.id]]);
    const gone = await deleteOldCopy(f.lib.root, res.confirmToken, { destRepo: moved.repo });
    expect([gone.kept, gone.leftovers]).toEqual([[], []]);
    await openAgain(f.lib.root);
    expect(await filesOf(f.lib.root)).toEqual(taken ? [name] : []);
    if (taken) expect(await readFile(join(dirOf(f.lib.root), name), "utf8")).toBe("another file");
  });

  it("(b) a file the waiting entry names and that is still at the old place, of no known project, is not said to be removed", async () => {
    const f = await fixture();
    await removalNotRecorded(f, f.a.id);
    const still = "Gone - backup - modified 2020-01-01 0000.zip";
    await writeFile(join(dirOf(f.lib.root), still), "not a backup");
    const st = await stateOf(f.lib.root);
    const op = Object.values(st.pending)[0]!;
    const removed = [...op.files!];
    const kept = (await filesOf(f.lib.root))[0]!;
    op.files!.push(still, kept);
    await writeFile(join(dirOf(f.lib.root), "backups-state.json"), JSON.stringify(st));
    const dest = join(tmp, "Dest");
    await split(f, dest);
    // One that goes along stays in the record: the new place looks for itself whether it is there.
    expect(Object.values((await stateOf(dest)).pending).map((p) => p.files)).toEqual([[...removed, kept]]);
    await openAgain(dest);
    expect((await removals(dest, f.a.folder)).map((e) => (e.details as { files: string[] }).files)).toEqual([removed]);
  });

  it("(b) the old library is opened only after the moved project's folder is gone from it: the waiting entry does not wait there for ever", async () => {
    const f = await fixture();
    await removalNotRecorded(f, f.a.id);
    moveSeams.crashAfter = "mark-old";
    await expect(split(f, join(tmp, "Dest"))).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    await rm(join(f.lib.root, f.a.folder), { recursive: true });
    await openAgain(f.lib.root);
    expect(await pendingOf(f.lib.root)).toEqual([]);
  });

  it("(a, b) a split cut after its marking, the old library opened in between, then finished: the backup and the waiting entry are both at the new place, the entry once", async () => {
    const f = await fixture();
    await removalNotRecorded(f, f.a.id);
    later();
    // Making the next backup records this removal, so its record is put back under a new id, as one more that waits.
    const path = join(dirOf(f.lib.root), "backups-state.json");
    const [waiting] = Object.values((await stateOf(f.lib.root)).pending);
    backupSeams.crashAt = "before-manifest";
    await expect(backupProject(f.repo, f.a.id, { locationEnv: env })).rejects.toBeInstanceOf(SimulatedCrash);
    const st = await stateOf(f.lib.root);
    await writeFile(path, JSON.stringify({ ...st, pending: { ...st.pending, [newId()]: waiting } }));
    const already = (await removals(f.lib.root, f.a.folder)).length;
    const finished = await filesOf(f.lib.root);
    expect(finished).toHaveLength(2);
    const dest = join(tmp, "Dest");
    moveSeams.crashAfter = "mark-old";
    await expect(split(f, dest)).rejects.toBeInstanceOf(SimulatedMoveCrash);
    await f.lib.close();
    await (await openAgain(f.lib.root)).lib.close();
    expect(await filesOf(f.lib.root)).toEqual(finished);
    expect((await finishMoveAt(dest, mkDeps()))?.verified).toBe(true);
    const moved = await openAgain(dest);
    expect((await listBackups(moved.repo, f.a.id)).map((b) => b.file).sort()).toEqual(finished);
    expect(await removals(dest, f.a.folder)).toHaveLength(already + 1);
    expect(await removals(f.lib.root, f.a.folder)).toHaveLength(already);
    expect(await pendingOf(dest)).toEqual([]);
  });
});
