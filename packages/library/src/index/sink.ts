/** The IndexSink over the index, and loading an unlocked encrypted project into memory (R30). */
import { AsyncLocalStorage } from "node:async_hooks";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import type { KeyRing } from "../crypto/keys.js";
import type { IndexSink, ProjectJson } from "../repo/state.js";
import { computeStamps, listProjectEntries, newestChangeId, projectKey, stampFor, stampStands, type ChangeStamps, type Stamp, type Stamps } from "./changes.js";
import {
  getMeta, indexLockedSource, indexProject, indexProjectEntities, indexSource, droppedWithSharer, forgetDroppedWithSharer, purgeProject, removeSource, setMeta, upsertReviewItem, type IndexDb, type IndexHandle,
} from "./db.js";
import { readIndexTexts, readSource, withAnnotations } from "./load.js";
import { JOBS_FILE, refreshJobRows, upgradeLegacyJobs, type Hold } from "../job-journal.js";
import { isLockedRefusal } from "../repo/errors.js";
import { maySourceFolder } from "../repo/io.js";

// An unlock (including the reload after a rebuild) can overlap a committed edit.
// Start watching before reading source.json, when we do not yet know its source id.
// Each set lives for just one file load and records only overlapping publications.
const loading = new WeakMap<IndexDb, Set<Set<string>>>();

function published(db: IndexDb, id: string) {
  for (const changed of loading.get(db) ?? []) changed.add(id);
}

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
  /** Asked before the project's jobs of an older version go into its journal (FR-1188); refused, they stay in the index. */
  hold: Hold,
  /**
   * `afterRead`, a test seam: runs after each source file is read (a lock may happen here).
   * `forSharer` (FR-1042): the reload puts back what the lock of another project of the same key dropped. Its note stays
   * until this reload has ended with the key still in place; cut short by a lock, the rows are owed to the next unlock.
   */
  hooks: { afterRead?: () => void | Promise<void>; forSharer?: boolean } = {},
): Promise<{ indexed: number; errors: Array<{ folder: string; message: string }> }> {
  const out = { indexed: 0, errors: [] as Array<{ folder: string; message: string }> };
  const entry = (await listProjectEntries(root)).find((e) => e.data?.project.id === projectId);
  if (!entry?.data) return out;
  const k = projectKey(entry.data, keyRing);
  if (!k || !keyRing.isPubliclyUnlocked(k.keyId)) return out;
  // The project can be locked while we await file reads: check the key before every insert.
  const still = () => keyRing.isPubliclyUnlocked(k.keyId) && keyRing.get(k.keyId) === k.key;
  const note = hooks.forSharer ? "keep" : "own";
  const interrupted = () => {
    // A later unlock owns its own TEMP rows. Only purge if the project is still locked.
    if (!keyRing.isPubliclyUnlocked(k.keyId)) purgeProject(db, projectId, note);
    return { indexed: 0, errors: [] };
  };
  purgeProject(db, projectId, note);
  indexProject(db, { ...entry.data.project, folder: entry.rel });
  if (still()) indexProjectEntities(db, entry.data);
  let names: string[] = [];
  try {
    names = await fsp.readdir(join(root, entry.rel, "Sources"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  for (const name of names.sort()) {
    if (!still()) break;
    if (!maySourceFolder(name)) continue; // the app's own staging folder (FR-792: the repo's rule)
    const folder = `${entry.rel}/Sources/${name}`;
    const active = loading.get(db) ?? new Set<Set<string>>();
    loading.set(db, active);
    const changed = new Set<string>();
    active.add(changed);
    try {
      const sf = await readSource(join(root, folder), k);
      await hooks.afterRead?.();
      if (!still()) break;
      if (!sf || changed.has(sf.source.id)) continue;
      // The project's rows were purged above: nothing is kept, whatever the answer.
      const texts = await readIndexTexts(root, sf, k, { project: entry.rel, projectId, folder, canRead: still });
      if (!still()) break; // locked meanwhile: insert nothing more
      if (changed.has(sf.source.id)) continue;
      indexSource(db, sf, texts.extracted, { protected: true, commentText: texts.comments });
      published(db, sf.source.id);
      out.indexed++;
    } catch (err) {
      if (isLockedRefusal(err)) break; // locked meanwhile (R404): see below
      out.errors.push({ folder, message: err instanceof Error ? err.message : String(err) });
    } finally {
      active.delete(changed);
      if (!active.size) loading.delete(db);
    }
  }
  // Report nothing read before an intervening lock, including errors (R404).
  if (!still()) return interrupted();
  // Job rows (R31): legacy rows of this project are written into its journal now that its key is
  // here, and the rows are made to match the journal (rows hold no payload: persistent is fine, R30).
  try {
    out.errors.push(...(await upgradeLegacyJobs(db, root, keyRing, hold)).errors);
    if (!still()) return interrupted();
    await refreshJobRows(() => db, root, entry.rel, projectId, k);
  } catch (err) {
    if (isLockedRefusal(err)) return interrupted();
    out.errors.push({ folder: `${entry.rel}/${JOBS_FILE}`, message: err instanceof Error ? err.message : String(err) });
  }
  if (!still()) return interrupted();
  if (hooks.forSharer) forgetDroppedWithSharer(db, projectId);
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
 * FR-913: whether the index may record the stamp of `projectId`. An index with no stamps recorded vouches for no project
 * (it stays stale until a rebuild records every project) unless its library had no project folder when the sink began
 * (`beganEmpty`) and it holds no row of another project: a new library's index then holds all there is, and it records
 * this project's stamp alone. A row of another project in an index with no stamps (one written before every project
 * folder was removed by hand, say) is one no recorded stamp accounts for: only a rebuild may vouch for it.
 */
function mayStamp(db: IndexDb, projectId: string, beganEmpty: boolean): boolean {
  return !!getMeta(db, "projectStamps") || (beganEmpty && !holdsAnotherProject(db, projectId));
}

/**
 * FR-913: whether the index holds a row of a project other than `projectId`. Every row of a project in the index is in
 * one of these tables or comes with a row in one of them: `projects` (every project the sink or a rebuild indexes; its
 * collections, tags and fieldwork records are not in the file, FR-1108 (2)), `sources` (every source, a locked or encrypted one as its manifest row, with
 * its text, assets, hashes and memberships), and the two kinds of row written for a project alone, `review_items` (the
 * sink's `indexReviewItem`) and `jobs` (the worker and the job journal; a job with no project belongs to none).
 */
function holdsAnotherProject(db: IndexDb, projectId: string): boolean {
  return db.prepare(
    `SELECT 1 FROM main.projects WHERE id <> @id
     UNION ALL SELECT 1 FROM main.sources WHERE project_id <> @id
     UNION ALL SELECT 1 FROM main.review_items WHERE project_id <> @id
     UNION ALL SELECT 1 FROM main.jobs WHERE project_id <> @id
     LIMIT 1`,
  ).get({ id: projectId }) !== undefined;
}

/**
 * Updates the stamp of one project (reads only that project's change log, and nothing when it may not be kept).
 * `unlock`: the write is an unlock's (`projectUnlocked`), which may only pass on what the kept stamp said of the
 * project's manifest (`inherits`).
 */
async function recordProjectStamp(handle: IndexHandle, root: string, keyRing: KeyRing, rel: string, data: ProjectJson, beganEmpty: boolean, unlock: boolean): Promise<void> {
  const id = data.project.id;
  if (!(await handle.withLiveDb((db) => mayStamp(db, id, beganEmpty)))) return;
  const stamp = await stampFor(root, rel, data, keyRing);
  await handle.withLiveDb((db) => {
    if (!mayStamp(db, id, beganEmpty)) return; // asked again: the index may have changed while the files were read
    const prev = getMeta(db, "projectStamps");
    const kept = prev ? (JSON.parse(prev) as Stamps) : {};
    // Either kind: an unlock whose load a lock cut short reads the manifest kind here, and has written rows all the same.
    if (unlock && stamp.mtimeMs !== undefined && !inherits(db, id, kept[id], stamp.mtimeMs)) return;
    writeStamps(db, { ...kept, [id]: stamp });
  });
}

/**
 * FR-1108 (4): whether an unlock may record a stamp that holds the manifest's time `mtimeMs`. Such a stamp stands for the
 * project when it is locked again (`stampStands`), so it says that the rows the index keeps on disk are the manifest's.
 * An unlock cannot say that by itself: it writes a row for each source folder it could read, removes none of a source
 * that is gone and adds none for a record it could not read. It may only pass the claim on: when the kept stamp stood for
 * the manifest as it is now (a rebuild's, or one moved by the project's own changes since), or when nothing is kept of
 * the project at all, neither a stamp nor a row (a project that is new to the index). Otherwise it records nothing: the
 * kept stamp stays, no later change moves it, and the next opening rebuilds.
 */
function inherits(db: IndexDb, projectId: string, kept: Stamp | undefined, mtimeMs: number): boolean {
  if (kept) return stampStands(kept, { mode: "manifest", mtimeMs });
  return db.prepare("SELECT 1 FROM main.sources WHERE project_id = ? LIMIT 1").get(projectId) === undefined;
}

/** FR-913: no folder in `Projects/` that could be a project (dot names and plain files are not, R778 M5). */
function noProjectFolder(root: string): boolean {
  try {
    return fs.readdirSync(join(root, "Projects"), { withFileTypes: true }).every((d) => d.name.startsWith(".") || d.isFile());
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/**
 * The very same stamp. Stricter on purpose than the staleness check (`stampStands` in changes.ts, FR-1108 (4)): a change
 * moves only the stamp it read itself.
 */
const sameStamp = (a: Stamp | undefined, b: Stamp | undefined) => JSON.stringify(a) === JSON.stringify(b);

/** FR-897, FR-916: `after` when the change vouches for it (every line the project's change logs gained is its own). */
function vouched(s: ChangeStamps): Stamp | undefined {
  const { before, after } = s;
  if (after.mode !== "changes" || before.mode !== "changes") return sameStamp(after, before) ? after : undefined;
  // `own.size` is the count of the change's lines: `appendChanges` writes one line per change, and change ids are unique.
  if (after.lines !== before.lines + s.own.size) return undefined;
  return after.id === before.id || s.own.has(after.id) ? after : undefined;
}

/** Moves one project's recorded stamp from what the change read before it to what it read after, and never otherwise. */
async function moveStamp(handle: IndexHandle, projectId: string, seen: ChangeStamps | undefined): Promise<void> {
  const after = seen && vouched(seen);
  if (!seen || !after) return;
  await handle.withLiveDb((db) => {
    const prev = getMeta(db, "projectStamps");
    if (!prev) return; // never stamped: the index stays stale until a rebuild records every project
    const stamps = JSON.parse(prev) as Stamps;
    if (!sameStamp(stamps[projectId], seen.before)) return;
    stamps[projectId] = after;
    writeStamps(db, stamps);
  });
}

/** The methods a governed change's view passes on (all but `forChange`). */
const VIEWED = ["indexSource", "removeSource", "indexProject", "indexLockedProject", "purgeProject", "projectUnlocked", "sharerUnlocked", "checkpointLog", "indexReviewItem"] as const satisfies readonly Exclude<keyof IndexSink, "forChange">[];
/** Fails the typecheck when an `IndexSink` method other than `forChange` is missing from VIEWED (a hook would find it undefined). */
type IsTrue<T extends true> = T;
type ViewedCoversSink = IsTrue<[Exclude<keyof IndexSink, "forChange" | (typeof VIEWED)[number]>] extends [never] ? true : false>;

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
  /** Looks up where a project lives and whether it is encrypted (project.json read once per call). */
  async function info(projectId: string) {
    const row = await handle.withLiveDb((db) => db.prepare("SELECT folder, encrypted FROM projects WHERE id = ?").get(projectId)) as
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
  /** FR-913: whether the library had no project folder when this sink began (read now, before any write can make one). */
  const beganEmpty = ctx ? noProjectFolder(ctx.root) : false;
  /** FR-897: set while a governed change's index hooks run through its view (`forChange`). */
  const inChange = new AsyncLocalStorage<{ projectId: string }>();
  async function stamp(i: { rel?: string | undefined; data?: ProjectJson | undefined }, unlock = false) {
    if (!ctx || opts.holdStamps?.()) return;
    // FR-897: inside a governed change the stamp moves once, at its end (`finish`), for no other project either.
    if (inChange.getStore()) return;
    // FR-897: a write the sink cannot place in a project vouches for no project's stamp.
    if (!i.rel || !i.data) return;
    await recordProjectStamp(handle, ctx.root, ctx.keyRing, i.rel, i.data, beganEmpty, unlock);
  }
  async function counted(work: () => Promise<void>) {
    handle.beginWrite();
    try {
      await work();
    } finally {
      handle.endWrite();
    }
  }
  return {
    indexSource(sf, extractedText) {
      handle.writing(sf.source.id);
      return counted(async () => {
        const i = await info(sf.source.projectIds[0] ?? "");
        // A source passed without its annotations loaded (source.json lists only their count): they
        // are read from the folder, as written by the change that just committed. So are those beside a set-aside file where
        // none are counted (FR-1005).
        const full = ctx && (!sf.annotations.length || !sf.annotationCount) ? await withAnnotations(join(ctx.root, sf.source.folder), sf, i.k) : sf;
        // A destruction supplies its own R863 replacement, but still needs the live comments rechecked.
        // A running change retains its key to finish saving (R386 b). That grant
        // does not extend to additional private reads for search.
        const location = ctx && i.rel && i.data ? {
          project: i.rel, projectId: i.data.project.id, folder: sf.source.folder,
          canRead: () => !i.prot || (!!i.k && ctx.keyRing.isPubliclyUnlocked(i.k.keyId) && ctx.keyRing.get(i.k.keyId) === i.k.key),
        } : undefined;
        const texts = ctx ? await readIndexTexts(ctx.root, sf, i.k, location, extractedText) : { extracted: extractedText };
        await handle.withLiveDb((db) => {
          // Recheck at publication. The running write may still have the key after a lock (R386 b).
          let withTemp = true;
          if (ctx && i.prot) {
            const keyId = i.data?.project.encryption.keyId;
            withTemp = !!keyId && ctx.keyRing.isPubliclyUnlocked(keyId);
            // Even a manifest-only update would delete the newer unlock's TEMP row.
            if (withTemp && (!i.k || ctx.keyRing.get(i.k.keyId) !== i.k.key)) return;
          }
          indexSource(db, full, texts.extracted, { protected: i.prot, withTemp, commentText: texts.comments });
          published(db, sf.source.id);
          handle.wrote(sf.source.id);
        });
        await stamp(i);
      });
    },
    removeSource(id) {
      return counted(async () => {
        const row = await handle.withLiveDb((db) => {
          const source = db.prepare("SELECT project_id FROM sources WHERE id = ?").get(id) as { project_id: string } | undefined;
          removeSource(db, id);
          published(db, id);
          return source;
        });
        if (ctx) await stamp(await info(row?.project_id ?? ""));
      });
    },
    indexProject(p) {
      return counted(async () => {
        await handle.withLiveDb((db) => indexProject(db, p));
        if (ctx) await stamp(await info(p.id));
      });
    },
    indexLockedProject(p, sources) {
      return counted(async () => {
        await handle.withLiveDb((db) => {
          indexProject(db, p, true);
          for (const m of sources) {
            indexLockedSource(db, { id: m.id, projectId: p.id, type: m.type, folder: m.folder, ...(m.issuedYear ? { issuedYear: m.issuedYear } : {}) });
            published(db, m.id);
          }
        });
        if (ctx) await stamp(await info(p.id));
      });
    },
    purgeProject(projectId, withSharer) {
      purgeProject(handle.db, projectId, withSharer === true ? "sharer" : "own");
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
      return counted(async () => {
        await handle.withLiveDb((db) => upsertReviewItem(db, row));
      });
    },
    projectUnlocked(projectId, hold) {
      return counted(async () => {
        if (!ctx) return;
        await handle.loadOnLiveDb((db) => indexUnlockedProject(db, ctx.root, ctx.keyRing, projectId, hold));
        await stamp(await info(projectId), true);
      });
    },
    sharerUnlocked(projectId, hold) {
      return counted(async () => {
        if (!ctx) return;
        // Only what a sharer's lock dropped is loaded again: rows that were not here before stay away (FR-1042). The
        // note is read here and removed by the load itself, at its end: a load a lock cuts short leaves it in place.
        if (!(await handle.withLiveDb((db) => droppedWithSharer(db, projectId)))) return;
        await handle.loadOnLiveDb((db) => indexUnlockedProject(db, ctx.root, ctx.keyRing, projectId, hold, { forSharer: true }));
        await stamp(await info(projectId), true);
      });
    },
    forChange(projectId, seen) {
      // Called as a method: the view calls the methods of the sink it was asked of (`this`: a wrapper's or a test's
      // own), as they are at the call, with this sink's stamps held for the calls' whole run.
      const self = this as unknown as Record<string, unknown>;
      const view: Record<string, unknown> = {};
      for (const m of VIEWED) {
        const f = self[m];
        if (typeof f === "function") view[m] = (...a: unknown[]) => inChange.run({ projectId }, () => (f as (...x: unknown[]) => unknown).apply(self, a));
      }
      // R868 1: the log is emptied after the change's last index write, the stamp's included, so the checkpoint a hook
      // asks for waits for `finish`.
      const checkpoint = self.checkpointLog;
      let deferred = false;
      if (typeof checkpoint === "function") view.checkpointLog = () => { deferred = true; };
      return Object.assign(view as unknown as IndexSink, {
        async finish(ok: boolean) {
          try {
            // M6: held stamps stay held, and a held stamp counts as no write for a running rebuild pass.
            if (ok && ctx && !opts.holdStamps?.()) {
              await counted(async () => {
                await moveStamp(handle, projectId, await seen());
              });
            }
          } finally {
            if (deferred) {
              deferred = false;
              await (checkpoint as () => unknown).call(self);
            }
          }
        },
      });
    },
  };
}
