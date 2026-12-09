/** The IndexSink over the index, and loading an unlocked encrypted project into memory (R30). */
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import type { KeyRing } from "../crypto/keys.js";
import type { IndexSink, ProjectJson } from "../repo/state.js";
import { computeStamps, listProjectEntries, newestChangeId, projectKey, stampFor, type Stamps } from "./changes.js";
import {
  getMeta, indexLockedSource, indexProject, indexProjectEntities, indexSource, purgeProject, removeSource, setMeta, upsertReviewItem, type IndexDb, type IndexHandle,
} from "./db.js";
import { readExtractedText, readSource, textToIndex, withAnnotations } from "./load.js";
import { JOBS_FILE, refreshJobRows, upgradeLegacyJobs } from "../job-journal.js";
import { isLockedRefusal } from "../repo/errors.js";
import { maySourceFolder } from "../repo/io.js";

/**
 * (Re)loads an unlocked encrypted project's content into the in-memory TEMP schema: every source
 * (with extracted text from its derived assets) and its collections, tags and fieldwork records.
 * No-op when the project is not encrypted or its key is not in the ring.
 */
export async function indexUnlockedProject(
  db: IndexDb,
  root: string,
  keyRing: KeyRing,
  projectId: string,
  /** Test seam: runs after each source file is read (a lock may happen here). */
  hooks: { afterRead?: () => void | Promise<void> } = {},
): Promise<{ indexed: number; errors: Array<{ folder: string; message: string }> }> {
  const out = { indexed: 0, errors: [] as Array<{ folder: string; message: string }> };
  const entry = (await listProjectEntries(root)).find((e) => e.data?.project.id === projectId);
  if (!entry?.data) return out;
  const k = projectKey(entry.data, keyRing);
  if (!k) return out;
  // The project can be locked while we await file reads: check the key before every insert.
  const still = () => keyRing.has(k.keyId);
  purgeProject(db, projectId);
  indexProject(db, { ...entry.data.project, folder: entry.rel });
  if (still()) indexProjectEntities(db, entry.data, true);
  let names: string[] = [];
  try {
    names = await fsp.readdir(join(root, entry.rel, "Sources"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  for (const name of names.sort()) {
    if (!maySourceFolder(name)) continue; // the app's own staging folder (FR-792: the repo's rule)
    const folder = `${entry.rel}/Sources/${name}`;
    try {
      const sf = await readSource(join(root, folder), k);
      await hooks.afterRead?.();
      if (!sf) continue;
      // The project's rows were purged above: nothing is kept, whatever the answer.
      const text = textToIndex(await readExtractedText(root, sf, k));
      if (!still()) break; // locked meanwhile: insert nothing more
      indexSource(db, sf, text, { protected: true });
      out.indexed++;
    } catch (err) {
      if (isLockedRefusal(err)) break; // locked meanwhile (R404): see below
      out.errors.push({ folder, message: err instanceof Error ? err.message : String(err) });
    }
  }
  if (!still()) {
    // Locked during the load: nothing may stay in memory, and the answer is the one a locked project gets (nothing
    // loaded, no error): what was read before the lock is not reported as loaded, nor the lock as errors (R404).
    purgeProject(db, projectId);
    return { indexed: 0, errors: [] };
  }
  // Job rows (R31): legacy rows of this project are written into its journal now that its key is
  // here, and the rows are made to match the journal (rows hold no payload: persistent is fine, R30).
  try {
    out.errors.push(...(await upgradeLegacyJobs(db, root, keyRing)).errors);
    await refreshJobRows(() => db, root, entry.rel, projectId, k);
  } catch (err) {
    if (isLockedRefusal(err)) {
      purgeProject(db, projectId); // locked meanwhile: as above (the job rows are not touched, R386 a)
      return { indexed: 0, errors: [] };
    }
    out.errors.push({ folder: `${entry.rel}/${JOBS_FILE}`, message: err instanceof Error ? err.message : String(err) });
  }
  if (!still()) {
    purgeProject(db, projectId); // locked just after the last read (R435 e): as above
    return { indexed: 0, errors: [] };
  }
  return out;
}

/** Records the newest change id (`lastChangeId`) and per-project stamps for the whole library. */
export async function recordStamps(db: IndexDb, root: string, keyRing: KeyRing): Promise<void> {
  const stamps = await computeStamps(root, keyRing);
  writeStamps(db, stamps);
}

function writeStamps(db: IndexDb, stamps: Stamps): void {
  setMeta(db, "projectStamps", JSON.stringify(stamps));
  setMeta(db, "lastChangeId", newestChangeId(stamps) ?? "");
}

/**
 * Updates the stamp of one project (reads only that project's change log). FR-893: the stamp is computed first; the
 * read, merge and write of the recorded stamps are then one synchronous step taken at the swap's gate, in whichever
 * file is the index at that moment.
 */
async function recordProjectStamp(handle: IndexHandle, root: string, keyRing: KeyRing, rel: string, data: ProjectJson): Promise<void> {
  const one = await stampFor(root, rel, data, keyRing);
  const merged = await handle.gated(() => {
    const prev = getMeta(handle.db, "projectStamps");
    if (!prev) return false;
    const stamps = JSON.parse(prev) as Stamps;
    stamps[data.project.id] = one;
    writeStamps(handle.db, stamps);
    return true;
  });
  if (merged) return;
  // nothing recorded yet: do the full computation once
  const all = await computeStamps(root, keyRing);
  await handle.gated(() => writeStamps(handle.db, all));
}

async function readProjectJson(root: string, rel: string): Promise<ProjectJson | undefined> {
  const entries = await listProjectEntries(root);
  return entries.find((e) => e.rel === rel)?.data;
}

/**
 * An {@link IndexSink} over the index handle (always writes to the handle's current connection).
 * Pass `ctx` (library root and key ring) to also read extracted text, keep stamps fresh
 * incrementally (only the affected project), and index encrypted projects' content in memory only.
 * Without `ctx`, a source of an unknown project is treated as protected (kept in memory only).
 */
export function createIndexSink(
  handle: IndexHandle,
  ctx?: { root: string; keyRing: KeyRing },
  opts: {
    /**
     * While true, writes do not record change stamps (M6): set from the open until the staleness
     * check has run, so a write made before it cannot refresh a project's stamp and hide a change
     * made outside the app. The written rows are indexed as usual.
     */
    holdStamps?: () => boolean;
    /** The wait between tries of a busy checkpoint (`checkpointLog`); a test seam. Default: a timer. */
    sleep?: (ms: number) => Promise<void>;
  } = {},
): IndexSink {
  /**
   * FR-893: a sink write that writes the persistent file is counted on the handle from its first step to its end
   * (`beginWrite`, and `endWrite` in a `finally`, so a write that throws is never left counted as running), and each
   * of its database steps runs at the swap's gate (`IndexHandle.gated`). A rebuild pass that saw any such write begun
   * since its start, or still running when its file was put in place, leaves its file marked (rebuild.ts).
   */
  async function counted<T>(write: () => Promise<T>): Promise<T> {
    handle.beginWrite();
    try {
      return await write();
    } finally {
      handle.endWrite();
    }
  }
  /** Looks up where a project lives and whether it is encrypted (project.json read once per call). */
  async function info(projectId: string) {
    const row = (await handle.gated(() => handle.db.prepare("SELECT folder, encrypted FROM projects WHERE id = ?").get(projectId))) as
      | { folder: string; encrypted: number }
      | undefined;
    if (!ctx) return { prot: row ? row.encrypted === 1 : true, rel: row?.folder, data: undefined, k: undefined };
    let rel = row?.folder;
    let data: ProjectJson | undefined;
    if (rel) data = await readProjectJson(ctx.root, rel);
    if (!data) {
      const e = (await listProjectEntries(ctx.root)).find((x) => x.data?.project.id === projectId);
      rel = e?.rel;
      data = e?.data;
    }
    if (!data) return { prot: true, rel, data, k: undefined };
    return { prot: data.project.encryption.enabled, rel, data, k: projectKey(data, ctx.keyRing) };
  }
  async function stamp(i: { rel?: string | undefined; data?: ProjectJson | undefined }) {
    if (!ctx || opts.holdStamps?.()) return;
    if (i.rel && i.data) await recordProjectStamp(handle, ctx.root, ctx.keyRing, i.rel, i.data);
    else {
      const all = await computeStamps(ctx.root, ctx.keyRing);
      await handle.gated(() => writeStamps(handle.db, all));
    }
  }
  return {
    indexSource(sf, extractedText) {
      return counted(async () => {
        const i = await info(sf.source.projectIds[0] ?? "");
        // R863 2: no live text file clears the indexed text; only a live one that cannot be read now keeps it.
        const text = extractedText ?? (ctx ? textToIndex(await readExtractedText(ctx.root, sf, i.k)) : undefined);
        // A source passed without its annotations loaded (source.json lists only their count): they
        // are read from the folder, as written by the change that just committed.
        const full = ctx ? await withAnnotations(join(ctx.root, sf.source.folder), sf, i.k) : sf;
        await handle.gated(() => indexSource(handle.db, full, text, { protected: i.prot }));
        await stamp(i);
      });
    },
    removeSource(id) {
      return counted(async () => {
        const row = await handle.gated(() => {
          const r = handle.db.prepare("SELECT project_id FROM sources WHERE id = ?").get(id) as { project_id: string } | undefined;
          removeSource(handle.db, id);
          return r;
        });
        if (ctx) await stamp(await info(row?.project_id ?? ""));
      });
    },
    indexProject(p) {
      return counted(async () => {
        await handle.gated(() => indexProject(handle.db, p));
        if (ctx) await stamp(await info(p.id));
      });
    },
    indexLockedProject(p, sources) {
      return counted(async () => {
        await handle.gated(() => {
          indexProject(handle.db, p, true);
          for (const m of sources) {
            indexLockedSource(handle.db, { id: m.id, projectId: p.id, type: m.type, folder: m.folder, ...(m.issuedYear ? { issuedYear: m.issuedYear } : {}) });
          }
        });
        if (ctx) await stamp(await info(p.id));
      });
    },
    // Not counted and not gated (FR-893, ruling D-3): TEMP only, and called synchronously by a lock.
    purgeProject(projectId) {
      purgeProject(handle.db, projectId);
    },
    async checkpointLog() {
      // FR-833 round 28: the log is emptied and the file that held it zeroed (`IndexHandle.scrubLog`); busy, three tries
      // 200 ms apart, then owed and retried in the background by the handle. Never throws (R868 1 a).
      const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
      for (let i = 0; ; i++) {
        const r = handle.isOpen ? handle.scrubLog() : "busy";
        if (r !== "busy" || i + 1 >= 3) return;
        await sleep(200);
      }
    },
    indexReviewItem(row) {
      return counted(() => handle.gated(() => upsertReviewItem(handle.db, row)));
    },
    projectUnlocked(projectId) {
      return counted(async () => {
        if (!ctx) return;
        // The load runs many database steps on one connection between file reads. It starts at the swap's gate; a
        // swap that closes that connection meanwhile makes it start again, at the gate, on the connection then in
        // place (the load purges the project's in-memory rows first, so a second load leaves each row once).
        for (;;) {
          const db = await handle.gated(() => handle.db);
          const swappedSince = () => db !== handle.db || handle.swapping !== undefined;
          try {
            await indexUnlockedProject(db, ctx.root, ctx.keyRing, projectId);
          } catch (err) {
            if (!swappedSince()) throw err;
            continue;
          }
          if (!swappedSince()) break;
        }
        await stamp(await info(projectId));
      });
    },
  };
}
