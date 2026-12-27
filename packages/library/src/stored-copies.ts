/**
 * FR-837 (Ruling R896 1): a piece of work that has stored a file removes its own working copy of that file at once, as
 * soon as the store has gone through (Bulk Import's unpacked archive entries and Zotero Web downloads, a link capture's
 * downloaded files), so that no copy of a stored file waits in the work's folder for the rest of the work.
 *
 * Only a regular file whose REAL path lies inside the work's own folder is ever removed, and that folder must itself lie
 * under `<library>/.tmp/` or, for an import into an encrypted project (FR-826, decision 38 b), directly in a private
 * folder THIS process made (working-copies.ts; told by its path, never by its name alone): a folder batch's files and a
 * linked file are the person's own, outside both, and are never touched. When a destruction
 * is in progress in the project at that moment (`destroyingIn`; Ruling A), the copy is overwritten before it is removed
 * (`shredPath`; a failed overwrite still removes it); otherwise it is unlinked. Nothing here throws: a removal that fails
 * fails neither the import nor the capture (the work folder's own removal at the end of the work still follows).
 *
 * FR-848: a link capture also hands in its raw tool output (the info JSON, the raw comment lists, the downloads it stores
 * as nothing) as soon as their last read is done, before the source is stored, under the same rules.
 */
import * as fsp from "node:fs/promises";
import { dirname, join } from "node:path";
import { destroyingIn } from "./destroy-jobs.js";
import { within } from "./fs/inside-library.js";
import { NotTheCheckedFile, shredPath } from "./fs/shred.js";
import { privateFolders } from "./working-copies.js";

export interface StoredCopies {
  /** The library's root. */
  root: string;
  projectId: string;
  /** The work's own folder under `<root>/.tmp/`, or directly in this app's private folder. */
  work: string;
  /** The files just stored, or a capture's raw tool output once its last read is done (FR-848). */
  paths: Iterable<string>;
}

/** Removes the stored files that lie in the work's own folder (see the module comment). Never throws. */
export async function dropStoredCopies(c: StoredCopies): Promise<void> {
  try {
    const work = await fsp.realpath(c.work);
    // FR-826: a library that has no `.tmp` (yet) does not keep a work folder in the private place from being served.
    const tmp = await fsp.realpath(join(c.root, ".tmp")).catch(() => null);
    if (!(tmp !== null && within(tmp, work)) && !privateFolders().includes(dirname(work))) return;
    for (const p of c.paths) {
      const real = await fsp.realpath(p).catch(() => null);
      if (real === null || !within(work, real)) continue;
      // R906 3: a regular file only (never a folder, whose other files are not this store's).
      if (!(await fsp.lstat(real).catch(() => null))?.isFile()) continue;
      // FR-851: after a detected swap (NotTheCheckedFile) nothing is removed through that name; the work's own removal at its end meets a link as a link.
      const removal = destroyingIn(c.root, c.projectId)
        ? shredPath(real).catch((e: unknown) => (e instanceof NotTheCheckedFile ? undefined : fsp.rm(real, { force: true })))
        : fsp.rm(real, { force: true });
      await removal.catch(() => {});
    }
  } catch {
    // left to the work folder's own removal at the end of the work
  }
}
