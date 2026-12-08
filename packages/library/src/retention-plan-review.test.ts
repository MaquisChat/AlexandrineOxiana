/**
 * FR-832, the tests the adversarial review asked for (Ruling R864 1, 3, 5 and 7): a plan of several sources whose last
 * source is made stale (the stale attempt changes no byte of the library); the "due" refusal comes before the plan's
 * check; the old copies of the library are read again on a retry; a locked encrypted project, and a lock that lands
 * between two attempts, stop the destruction with nothing changed.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyChain, type Asset, type AuditEvent, type Project, type SourceFile } from "@ao/core";
import type { Deps } from "./deps.js";
import { addSource, auditEvents, makeKit, makeProject, plainOf, scratchFile, walk, type Kit } from "./export/test-kit.js";
import { openLibrary, type Library } from "./library.js";
import type { LocationEnv } from "./location.js";
import { executeMove } from "./move.js";
import { InvalidInputError, ProjectLockedError } from "./repo/errors.js";
import { projectWarnings, type Repo } from "./repo/index.js";
import { openTestRepo, seams } from "./repo/testing.js";
import { DESTROY_PLAN_RETRIES, OLD_COPIES_NONE_HOLDS, destroyRaw, retentionSeams } from "./retention.js";

let kit: Kit;
let opened: Library[];
beforeEach(async () => {
  kit = await makeKit("ao-retention-review-");
  opened = [];
});
afterEach(async () => {
  retentionSeams.betweenPlanAndChange = undefined;
  seams.failUndo = undefined;
  for (const l of opened) await l.close().catch(() => {});
  await kit.close();
});

const GOV = (encrypted: boolean) => `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: ${encrypted ? "required" : "optional"}
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;
const DUE = new Date("2026-12-02T10:15:00.000Z");

const abs = (rel: string) => join(kit.lib.root, ...rel.split("/"));

async function rawSource(p: Project, n: number): Promise<SourceFile> {
  const f = await scratchFile(kit, `interview-${n}.mp3`, `RAW interview audio bytes ${n}`);
  return addSource(kit, p, { type: "interview", title: `Interview ${n}`, identifiable: true, files: [{ path: f, role: "original", handling: "copy" }] });
}

/** A derived file of `parent`, stored through the engine's own path for derived files (as the OCR queue does). */
async function deriveFrom(repo: Repo, p: Project, sourceId: string, parent: string, body: string): Promise<Asset> {
  const f = await scratchFile(kit, "d.txt", body);
  const [a] = await repo.addDerivedAssets(p.id, sourceId, [
    {
      fromPath: f,
      kind: "ocr-text",
      tool: "test",
      ext: "txt",
      derivation: { parents: [parent], operation: "ocr", provider: "test", ranAt: "local", params: {}, at: kit.clock.now.toISOString(), triggeredBy: "tester" },
    },
  ]);
  return a!;
}

/**
 * Every file and folder under the library root (the audit log, `.tmp` and the place of the txn marker included), with
 * each file's sha256, and (FR-832's test gap, design FR837R892 G1) the inode and the modification time in nanoseconds
 * of every file and folder: a file rewritten with the same bytes has a new inode, and a marker made and removed in
 * `.tmp` changes `.tmp`'s own time. Nothing is left out for the library lock's heartbeat: the kit's heartbeat never
 * runs (its `setInterval` does nothing), so no entry's time moves of itself.
 */
async function libraryState(): Promise<string[]> {
  const out: string[] = [];
  for (const rel of (await walk(kit.lib.root)).sort()) {
    const b = await readFile(abs(rel)).catch((e: NodeJS.ErrnoException) => (e.code === "EISDIR" ? null : Promise.reject(e)));
    const st = await lstat(abs(rel), { bigint: true });
    const id = `ino ${st.ino} mtimeNs ${st.mtimeNs}`;
    out.push(b === null ? `${rel}/ ${id}` : `${rel} ${createHash("sha256").update(b).digest("hex")} ${id}`);
  }
  return out;
}

const destroyEvents = (events: AuditEvent[]) => events.filter((e) => e.action === "delete" && (e.details as { op?: string }).op === "retention.destroy");
const statusOf = async (repo: Repo, p: Project, sid: string, id: string) => (await repo.getSource(p.id, sid)).assets.find((a) => a.id === id)?.status;

describe("FR-832 (R864 1): a plan of several sources", () => {
  it("three sources, the third made stale: the stale attempt changes no byte of the library; the next destroys all three and the late file, and the certificate names them", async () => {
    const p = await makeProject(kit, GOV(false));
    const made = [await rawSource(p, 1), await rawSource(p, 2), await rawSource(p, 3)];
    // In the order the plan takes them: the late file goes to the last source of the plan.
    const order = kit.repo.listSourceIds(p.id);
    const sources = [...made].sort((x, y) => order.indexOf(x.source.id) - order.indexOf(y.source.id));
    const last = sources[2]!;
    const originals = sources.map((s) => s.assets[0]!);
    let late: Asset | undefined;
    let afterStore: string[] | undefined;
    let atNext: string[] | undefined;
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      attempts.push(attempt);
      if (attempt === 0) {
        late = await deriveFrom(kit.repo, p, last.source.id, last.assets[0]!.id, "late words of the third source");
        afterStore = await libraryState();
      } else if (attempt === 1) atNext = await libraryState();
    };
    kit.clock.now = DUE;
    // Had the stale attempt moved a file, its roll-back could not put it back, and the hashes below would differ.
    seams.failUndo = "trashed";
    const r = await destroyRaw(kit.repo, p.id, originals.map((a) => a.id), "tester", { includeDerived: true });
    seams.failUndo = undefined;
    expect(kit.repo.integrityWarnings.map((w) => w.kind)).not.toContain("rolled-back-incomplete-write");
    expect(attempts).toEqual([0, 1]);
    // Nothing of the stale attempt reached the disk: every file and folder as it was once the late file was stored, its
    // bytes, its inode and its time (no file rewritten with the same bytes, no marker made and removed in `.tmp`).
    expect(afterStore!.length).toBeGreaterThan(10);
    expect(atNext).toEqual(afterStore);
    for (const [i, a] of [...originals, late!].entries()) {
      const sid = i < 3 ? sources[i]!.source.id : last.source.id;
      expect(await statusOf(kit.repo, p, sid, a.id), a.kind).toBe("destroyed");
      expect(existsSync(abs(a.path))).toBe(false);
    }
    const want = [...originals.map((a) => a.id), late!.id].sort();
    expect((r.original.assets as Array<{ assetId: string }>).map((a) => a.assetId).sort()).toEqual(want);
    const written = JSON.parse((await plainOf(kit, p, r.certificatePath.slice(kit.lib.root.length + 1))).toString("utf8")) as { assets: Array<{ assetId: string; sourceId: string }> };
    expect(written.assets.map((a) => a.assetId).sort()).toEqual(want);
    expect(written.assets.find((a) => a.assetId === late!.id)!.sourceId).toBe(last.source.id);
    const events = await auditEvents(kit, p);
    expect(destroyEvents(events)).toHaveLength(1);
    expect((destroyEvents(events)[0]!.details as { destroyedAssets: string[] }).destroyedAssets.sort()).toEqual(want);
    expect(verifyChain(events).ok).toBe(true);
  });
});

describe("FR-832 (R864 3): on the due path the not-due refusal comes before the plan's check", () => {
  it("files not due and a late derived file stored in the seam: the not-due refusal at the first attempt, not the stale error", async () => {
    const p = await makeProject(kit, GOV(false));
    const sf = await rawSource(p, 1);
    const original = sf.assets[0]!;
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      attempts.push(attempt);
      await deriveFrom(kit.repo, p, sf.source.id, original.id, `late words ${attempt}`);
    };
    kit.clock.now = new Date("2026-11-20T10:15:00.000Z");
    const err = await destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true, onlyDue: kit.clock.now }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InvalidInputError);
    expect((err as Error).message).toMatch(/not due for destruction/u);
    expect(attempts).toEqual([0]);
    expect(await statusOf(kit.repo, p, sf.source.id, original.id)).toBeUndefined();
    expect(destroyEvents(await auditEvents(kit, p))).toEqual([]);
    expect(DESTROY_PLAN_RETRIES).toBe(3);
  });
});

describe("FR-832 (R864 5, R863 2a): the old copies of the library are read again on a retry", () => {
  function deps(): Deps {
    return {
      clock: () => kit.clock.now,
      deviceId: "dev-A",
      hostname: "host-A",
      pid: process.pid,
      isPidAlive: () => true,
      appConfigDir: kit.lib.appConfigDir,
      settleMs: 0,
      setInterval: () => ({}),
      clearInterval: () => {},
    };
  }
  const env = (): LocationEnv => ({ homeDir: join(kit.tmp, "home"), platform: "linux", mounts: [{ path: "/", removable: false, network: false }] });

  /** A project with one raw original; the library is then moved (the old copy at the old place stays listed) and opened at its new place. */
  async function movedLibrary() {
    const p = await makeProject(kit, GOV(false), false, "Interviews");
    const sf = await rawSource(p, 1);
    const dest = join(kit.tmp, "Moved");
    await executeMove(kit.lib, dest, { deps: deps(), env: env(), sourceRepo: kit.repo });
    const lib = await openLibrary(dest, deps());
    opened.push(lib);
    const repo = await openTestRepo(lib, kit.ring, { clock: () => kit.clock.now, tz: "UTC", actor: "tester", scryptN: 2 ** 10 });
    return { p, sf, repo, asset: sf.assets[0]! };
  }

  it("an old copy that holds the planned files, removed between the stale attempt and the next, is not named by the destruction that succeeds", async () => {
    const { p, sf, repo, asset } = await movedLibrary();
    kit.clock.now = DUE;
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      attempts.push(attempt);
      if (attempt !== 0) return;
      // The first plan found the old copy holding the file; it is then deleted by hand, and a late file makes the plan stale.
      expect(existsSync(join(kit.lib.root, ...asset.path.split("/")))).toBe(true);
      await rm(kit.lib.root, { recursive: true, force: true });
      await deriveFrom(repo, p, sf.source.id, asset.id, "late words");
    };
    const r = await destroyRaw(repo, p.id, [asset.id], "tester", { includeDerived: true });
    expect(attempts).toEqual([0, 1]);
    // As a destruction without that old copy (one is still listed on this computer, and none holds the data, R428 2).
    expect(r.original.oldCopies).toEqual({ status: "none", notDestroyed: [], note: OLD_COPIES_NONE_HOLDS });
    expect(r.status).toBe("none");
    expect(await projectWarnings(repo, p.id)).not.toContain("destruction-old-copies-pending");
    const dir = join(kit.tmp, "Moved", repo.getProject(p.id).folder, "audit");
    const { readdir } = await import("node:fs/promises");
    const events: AuditEvent[] = [];
    for (const f of (await readdir(dir)).sort()) for (const line of (await readFile(join(dir, f), "utf8")).split("\n")) if (line.trim()) events.push(JSON.parse(line) as AuditEvent);
    const ev = destroyEvents(events);
    expect(ev).toHaveLength(1);
    expect(Object.keys(ev[0]!.details as object)).not.toContain("oldCopiesNotDestroyed");
    expect(Object.keys(ev[0]!.details as object)).not.toContain("oldCopiesUnchecked");
  });
});

describe("FR-832 (R864 7): a locked encrypted project", () => {
  it("a destruction in a locked encrypted project stops with ProjectLockedError and changes no byte of the library (P5)", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p, 1);
    await deriveFrom(kit.repo, p, sf.source.id, sf.assets[0]!.id, "derived words");
    await kit.repo.lockProject(p.id);
    const before = await libraryState();
    const calls: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => void calls.push(attempt);
    kit.clock.now = DUE;
    await expect(destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "tester", { includeDerived: true })).rejects.toBeInstanceOf(ProjectLockedError);
    expect(await libraryState()).toEqual(before);
    // It stops while planning: the plan cannot read the sealed source files.
    expect(calls).toEqual([]);
  });

  it("a lock that lands between two attempts gives ProjectLockedError and destroys nothing (P4)", async () => {
    const p = await makeProject(kit, GOV(true), true);
    const sf = await rawSource(p, 1);
    const original = sf.assets[0]!;
    let late: Asset | undefined;
    let afterStore: string[] | undefined;
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      attempts.push(attempt);
      if (attempt === 0) {
        late = await deriveFrom(kit.repo, p, sf.source.id, original.id, "late words");
        afterStore = await libraryState();
      } else {
        await kit.repo.lockProject(p.id);
      }
    };
    kit.clock.now = DUE;
    await expect(destroyRaw(kit.repo, p.id, [original.id], "tester", { includeDerived: true })).rejects.toBeInstanceOf(ProjectLockedError);
    expect(attempts).toEqual([0, 1]);
    expect(await libraryState()).toEqual(afterStore);
    await kit.repo.unlockProject(p.id, "correct horse battery staple");
    for (const a of [original, late!]) {
      expect(await statusOf(kit.repo, p, sf.source.id, a.id)).toBeUndefined();
      expect(existsSync(abs(a.path))).toBe(true);
    }
    expect(destroyEvents(await auditEvents(kit, p))).toEqual([]);
  });
});
