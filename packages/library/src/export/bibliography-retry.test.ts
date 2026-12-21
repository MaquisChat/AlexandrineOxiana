import { mkdir, readFile, readdir, rename, symlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { IN_LIBRARY_TEXT } from "@ao/shared";
import { expect, it, vi } from "vitest";
import * as atomic from "../fs/atomic.js";
import { InvalidInputError } from "../repo/errors.js";
import { exportBibliography } from "./bibliography.js";
import { auditEvents, makeKit, makeProject, OPEN_GOV } from "./test-kit.js";

// Some volumes accept longer names. Fail only the oversized temporary open and
// let the real atomic writer publish anything that fits.
function limitTempNames(dir: string, onOverflow?: () => Promise<void>) {
  const publish = atomic.writeFileAtomic;
  const attempts: string[] = [];
  vi.spyOn(atomic, "writeFileAtomic").mockImplementation(async (file, ...args) => {
    if (dirname(file) === dir) {
      attempts.push(file);
      const path = atomic.tempPathFor(file);
      if (Buffer.byteLength(basename(path)) > 255) {
        await onOverflow?.();
        throw Object.assign(new Error("Name too long"), { code: "ENAMETOOLONG", syscall: "open", path });
      }
    }
    return publish(file, ...args);
  });
  return attempts;
}

it("FR-963: the shortened RTF name keeps the whole emoji at (9) and drops it at (10)", async () => {
  const kit = await makeKit("ao-bib-grapheme-");
  try {
    const prefix = "Café" + "星".repeat(60);
    const name = prefix + "👩‍🎓words-and-scenes";
    const project = await makeProject(kit, OPEN_GOV, false, name.normalize("NFD"));
    const dir = join(kit.lib.root, "Exports");
    limitTempNames(dir);
    const save = () => exportBibliography(kit.repo, project.id, { sourceIds: [] }, "apa", "rtf");
    for (let i = 1; i <= 8; i++) await save();

    const ninth = await save();
    const tenth = await save();
    expect(ninth.path).toBe(join(dir, `${prefix}👩‍🎓… - modified 2026-11-10 0930 (9).rtf`));
    expect(tenth.path).toBe(join(dir, `${prefix}… - modified 2026-11-10 0930 (10).rtf`));
    expect(Buffer.byteLength(basename(atomic.tempPathFor(ninth.path!)))).toBe(255);
    expect(await readFile(ninth.path!, "utf8")).toBe(ninth.content);
    expect(await readFile(tenth.path!, "utf8")).toBe(tenth.content);
    expect(await readdir(dir)).toHaveLength(10);
    expect((await auditEvents(kit, project)).filter((e) => e.action === "export.bibliography")).toHaveLength(10);
  } finally {
    vi.restoreAllMocks();
    await kit.close();
  }
});

it("FR-963: a failed temporary open cannot redirect the retry into the project", async () => {
  const kit = await makeKit("ao-bib-redirect-");
  try {
    const project = await makeProject(kit, OPEN_GOV, false, "星".repeat(64));
    const inside = join(kit.lib.root, project.folder);
    const outside = join(kit.tmp, "outside");
    const alias = join(kit.tmp, "alias");
    await mkdir(outside);
    await symlink(outside, alias, "junction");
    const before = await readdir(inside);
    const events = await auditEvents(kit, project);
    const attempts = limitTempNames(alias, async () => {
      await rename(alias, join(kit.tmp, "original"));
      await symlink(inside, alias, "junction");
    });

    const result = await exportBibliography(kit.repo, project.id, { sourceIds: [] }, "apa", "text", alias)
      .catch((error: unknown) => error);
    expect.soft(result).toBeInstanceOf(InvalidInputError);
    expect.soft(result).toMatchObject({ message: IN_LIBRARY_TEXT.exportFile });
    expect.soft(attempts).toHaveLength(1);
    expect.soft(await readdir(inside)).toEqual(before);
    expect.soft(await readdir(outside)).toEqual([]);
    expect(await auditEvents(kit, project)).toEqual(events);
  } finally {
    vi.restoreAllMocks();
    await kit.close();
  }
});
