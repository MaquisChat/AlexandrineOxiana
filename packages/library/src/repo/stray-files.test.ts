/**
 * R778 M5: a thing directly in `Projects/` that is not a folder is not a project — the Finder's custom-icon file
 * `Icon\r`, a note someone dropped there, the Finder's `.DS_Store`, a symbolic link to a file. It is skipped, silently,
 * and the library opens, lists its projects and takes a governed change. The same files directly in the library's own
 * folder change nothing either. Real files under a temporary root.
 */
import { readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import { OPEN_GOV, addSource, makeKit, makeProject, scratchFile, type Kit } from "../export/test-kit.js";
import { IndexHandle } from "../index/db.js";
import { rebuildIndex } from "../index/rebuild.js";
import { openLibrary } from "../library.js";
import { checkIntegrity } from "../reconnect.js";
import { openTestRepo } from "./testing.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-stray-files-");
});
afterEach(async () => {
  await kit.close();
});

/** The Finder's custom-icon file is named "Icon" followed by a carriage return. */
const ICON = "Icon\r";

/** The library opened again from its folder, by another handle. */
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
  return { lib, repo };
}

describe("R778 M5: stray files directly in Projects/ and in the library's folder", () => {
  it("Icon\\r, notes.txt, .DS_Store and a symbolic link to a file directly in Projects/ (and the three files in the library's folder): the library opens, lists its projects, and a governed change works", async () => {
    const p = await makeProject(kit, OPEN_GOV, false, "Plain");
    const q = await makeProject(kit, OPEN_GOV, true, "Sealed");
    const sf = await addSource(kit, p, { title: "Before the strays" });
    const projects = join(kit.lib.root, "Projects");
    for (const dir of [projects, kit.lib.root]) {
      await writeFile(join(dir, ICON), "");
      await writeFile(join(dir, "notes.txt"), "a note dropped here\n");
      await writeFile(join(dir, ".DS_Store"), "the Finder's own file\n");
    }
    await symlink(join(projects, "notes.txt"), join(projects, "a-link-to-a-note"));

    const { lib, repo } = await openAgain();
    expect(lib.mode).toBe("read-write");
    expect(repo.listProjects().map((x) => x.id).sort()).toEqual([p.id, q.id].sort());
    expect((await repo.getSource(p.id, sf.source.id)).source.id).toBe(sf.source.id);
    expect(repo.integrityWarnings).toEqual([]);
    // A governed change: a new source with a file, recorded and readable.
    const file = await scratchFile(kit, "after.pdf", "%PDF-1.4 after the strays");
    kit.repo = repo;
    const added = await addSource(kit, repo.getProject(p.id), { title: "After the strays", files: [{ path: file, role: "original", handling: "copy" }] });
    expect(await readFile(join(lib.root, added.assets[0]!.path), "utf8")).toBe("%PDF-1.4 after the strays");
    // "Rebuild library from folder" and "Check library" walk Projects/ by the same rule: no error row for a stray.
    const handle = new IndexHandle(lib.root);
    onTestFinished(() => handle.close());
    expect(await rebuildIndex(handle, kit.ring, lib)).toMatchObject({ errors: [] });
    expect((await checkIntegrity(lib, "full")).errors).toEqual([]);
    // The strays are left as they were.
    expect(await readFile(join(projects, "notes.txt"), "utf8")).toBe("a note dropped here\n");
    expect(await readFile(join(kit.lib.root, ICON), "utf8")).toBe("");
  });
});
