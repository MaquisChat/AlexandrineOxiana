/**
 * Round 22 (R796, from the review of round 21's T5): a backup path never re-creates a library's folder that is gone.
 * After a library is opened and its folder is then renamed (or its disk removed), the background backup check, a list,
 * a backup made by hand, a prune and the reading of a failure must create nothing at the old place: on a Mac that would
 * leave an empty folder under the old name (holding only `Backups`), and renaming the library back would then fail.
 * Only making a backup creates `Backups`, and never its parents. Real files under a temporary root.
 */
import { access, readdir, rename, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { backupFailure, backupSeams, backupIfDue, backupProject, listBackups, pruneBackups, unresolvedBackupsOf } from "./backup.js";
import { OPEN_GOV, addSource, makeKit, makeProject, type Kit } from "./test-kit.js";

let kit: Kit;
let away: string | undefined;
beforeEach(async () => {
  kit = await makeKit("ao-backup-root-gone-");
  away = undefined;
});
afterEach(async () => {
  // The folder is put back where the library expects it, so the kit closes it as usual.
  if (away !== undefined) await rename(away, kit.lib.root).catch(() => {});
  await kit.close();
});

const there = (p: string) => access(p).then(() => true, () => false);

/** The library's folder renamed away while the library is open. */
async function renameRootAway(): Promise<void> {
  away = join(kit.tmp, "Renamed");
  await rename(kit.lib.root, away);
  expect(await there(kit.lib.root)).toBe(false);
}

describe("backups: a library folder that is gone is never re-created", () => {
  it("each path (the background check, a list, a backup, a prune, unresolved files, a failure's reading): nothing exists at the old place afterwards", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Field Study");
    await addSource(kit, p, { title: "A paper" });
    await renameRootAway();
    const paths: Array<[string, () => Promise<unknown>]> = [
      ["the background check (backupIfDue)", () => backupIfDue(kit.repo, p.id, kit.clock.now)],
      ["a list", () => listBackups(kit.repo, p.id)],
      ["a backup", () => backupProject(kit.repo, p.id)],
      ["a prune", () => pruneBackups(kit.repo, p.id, 1)],
      ["unresolved files", () => unresolvedBackupsOf(kit.repo, p.id)],
      ["a failure's reading", () => backupFailure(kit.repo, p.id)],
    ];
    for (const [what, run] of paths) {
      await run().catch(() => {});
      expect({ what, oldPlaceExists: await there(kit.lib.root) }).toEqual({ what, oldPlaceExists: false });
    }
  });

  it("a backup made while the folder is gone fails with the error it would have had (the folder is not there), and nothing is created", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Field Study");
    await renameRootAway();
    await expect(backupProject(kit.repo, p.id)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await there(kit.lib.root)).toBe(false);
  });

  it("R798 6: a failure's record written once the folder is gone (after the backup made Backups) creates nothing at the old place", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Field Study");
    backupSeams.failBackup = true;
    let renamed = 0;
    // Inside the write of the state file (the failure's record), before it makes Backups: the folder goes then.
    backupSeams.stateWrite = async () => {
      if (renamed++ === 0) await renameRootAway();
    };
    onTestFinished(() => {
      backupSeams.failBackup = undefined;
      backupSeams.stateWrite = undefined;
    });
    await expect(backupProject(kit.repo, p.id)).rejects.toThrow(/simulated backup failure/);
    expect(renamed).toBeGreaterThan(0);
    expect(await there(kit.lib.root)).toBe(false);
  });

  it("with the folder in place and no Backups folder yet, making a backup still creates it", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Field Study");
    await addSource(kit, p, { title: "A paper" });
    // A new library is made with an empty Backups folder; one that has lost it (removed by hand) gets it back.
    await rmdir(join(kit.lib.root, "Backups"));
    expect(await there(join(kit.lib.root, "Backups"))).toBe(false);
    const r = await backupProject(kit.repo, p.id);
    expect(await there(join(kit.lib.root, "Backups"))).toBe(true);
    expect(await readdir(join(kit.lib.root, "Backups"))).toContain(r.path.split(/[\\/]/).at(-1));
  });
});
