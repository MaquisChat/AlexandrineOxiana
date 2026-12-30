/**
 * The library's approved import folders (R67): folders outside an import's own roots whose files
 * Bulk Import may attach without asking again ("remember this folder").
 *
 * They are absolute paths on this device, so they are kept with this device's app settings
 * (`<appConfigDir>/approved-import-folders.json`, keyed by library id), never inside the library:
 * the spec stores no absolute paths in the library (only linked files), and a path that is valid on
 * one computer means nothing on another (R69). Read-only for imports, except
 * `rememberApprovedFolders`, which Bulk Import calls for `approveOutside.rememberFolders` and audits
 * (without the paths). Only absolute paths are accepted; the store is read into a null-prototype
 * object (a library id such as `__proto__` is just a key). After a split the library that stays has a new id: the
 * move copies the list to it once, as stored, before the switch (`carryApprovedFolders`, FR-1134); both halves keep it.
 *
 * The file is saved whole, so a writer that saved what it had read earlier would put back every other library's
 * list as it was then and lose what another writer saved in between (FR-518). The three changes therefore take
 * turns within this process (`lock`, R70), and each compares the file's bytes with the bytes it read just before
 * it saves; on a difference (the command line writes this file too, in a process of its own) the change is made
 * again on the file as it is then, at most UPDATE_TRIES times, after which it is saved all the same. The save
 * compares once more itself, when its temporary file is written and synced, directly before the rename
 * (FR-1291 (1)): what another program saved while this one wrote is then not renamed over either. No lock is held
 * between processes, so a window stays open from that last comparison's read to the rename (wider where the rename
 * is not synchronous, on Windows), and two programs can both compare, both find the file unchanged and both rename:
 * between two programs that change the file within the same instant this narrows the loss much further, it does
 * not end it. Only something exclusive between processes would. A file found damaged at the first read is set
 * aside without any comparison.
 *
 * The registry's rule (Task 68 fix round 1, found by its wider search): reading approves nothing it
 * cannot read (an import then asks again) and never writes; a change refuses on a read error other
 * than "missing" (ApprovedFoldersUnreadableError) and writes nothing; damaged content (not JSON,
 * the wrong shape, an entry this app cannot use) is kept aside as
 * `approved-import-folders.json.corrupt-<stamp>` before a fresh store is written, and a device-level
 * notice says so.
 */
import { readFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { raiseDeviceNotice } from "../device-notices.js";
import { beforePlaceSync, writeSmallFileAtomic } from "../fs/atomic.js";
import type { Library } from "../library.js";

const FILE = "approved-import-folders.json";
const MAX_FOLDERS = 1000;

type Store = Record<string, string[]>;

/** The list of folders approved for imports could not be read: nothing was written. No path in the message. */
export class ApprovedFoldersUnreadableError extends Error {
  constructor() {
    super("This computer's list of folders approved for imports could not be read, so it was not changed. Check that the app's settings folder can be read and try again.");
    this.name = "ApprovedFoldersUnreadableError";
  }
}

/** The store, whether its content is damaged, and the bytes read (null: no file); throws on a read error other than "missing". */
async function readStoreStrict(appConfigDir: string): Promise<{ store: Store; damaged: boolean; raw: Buffer | null }> {
  const out: Store = Object.create(null) as Store;
  let bytes: Buffer;
  try {
    bytes = await fsp.readFile(join(appConfigDir, FILE));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { store: out, damaged: false, raw: null };
    throw new ApprovedFoldersUnreadableError();
  }
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    return { store: out, damaged: true, raw: bytes };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { store: out, damaged: true, raw: bytes };
  let damaged = false;
  for (const k of Object.keys(raw)) {
    const v = (raw as Record<string, unknown>)[k];
    if (!Array.isArray(v)) {
      damaged = true;
      continue;
    }
    out[k] = v.filter((x): x is string => typeof x === "string" && isAbsolute(x));
    if (out[k].length !== v.length) damaged = true;
  }
  return { store: out, damaged, raw: bytes };
}

/** For reading: anything it cannot read approves nothing (an import then asks again). */
async function readStore(appConfigDir: string): Promise<Store> {
  return (await readStoreStrict(appConfigDir).catch(() => ({ store: Object.create(null) as Store }))).store;
}

const own = (store: Store, id: string) => (Object.hasOwn(store, id) ? store[id]! : []);

/** The library's approved folders (real paths), on this device. */
export async function approvedFolders(lib: Pick<Library, "id" | "appConfigDir">): Promise<string[]> {
  return [...own(await readStore(lib.appConfigDir), lib.id)];
}

/** The turns of the three changes within this process. It does not hold between processes. */
let lock: Promise<unknown> = Promise.resolve();

/** Tries of one change before it is saved over a file that keeps changing under it (FR-518). */
const UPDATE_TRIES = 5;

/**
 * Whether the file is no longer what a writer read (other bytes, gone, or there now). A comparison that cannot
 * read the file says no: the save goes on as it would have without the comparison.
 */
async function changedSince(appConfigDir: string, raw: Buffer | null): Promise<boolean> {
  let now: Buffer | null;
  try {
    now = await fsp.readFile(join(appConfigDir, FILE));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") return false;
    now = null;
  }
  return raw === null || now === null ? raw !== now : !raw.equals(now);
}

/**
 * `changedSince` for the save itself (FR-1291 (1)): synchronous, so that nothing is awaited between it and the
 * rename. Changed: other bytes, or a file there now where none was read. Not changed, so the save goes on as it did
 * before this comparison: a file that cannot be read, and a file that is gone. Another program's save never makes
 * the file absent (it renames over it), so "gone" is a removal by hand or the instant of a set-aside
 * (`writeOverDamaged`), not a change to keep; counted as one, the next try would start from nothing and drop every
 * other library's list, which this save puts back.
 */
function changedInSave(appConfigDir: string, raw: Buffer | null): boolean {
  let now: Buffer;
  try {
    now = readFileSync(join(appConfigDir, FILE));
  } catch {
    return false;
  }
  return raw === null || !raw.equals(now);
}

/** The save found the file changed directly before its rename: nothing was placed. No words; it never leaves this file. */
class ChangedDuringSave extends Error {}

/**
 * Saves the store. With `raw` (the bytes read at this try; null: no file), the save compares the file with them
 * directly before its rename and throws ChangedDuringSave on a difference, with the file left as it lies.
 */
const save = (appConfigDir: string, store: Store, raw?: Buffer | null) =>
  writeSmallFileAtomic(join(appConfigDir, FILE), JSON.stringify(store, null, 2), {
    mode: 0o600,
    ...(raw === undefined
      ? {}
      : {
          [beforePlaceSync]: () => {
            if (changedInSave(appConfigDir, raw)) throw new ChangedDuringSave();
          },
        }),
  });

/** A file damaged at a writer's first read is kept aside first, with the notice, and only then the fresh store is written. The folder is there. */
async function writeOverDamaged(appConfigDir: string, store: Store): Promise<void> {
  // Kept aside (never deleted, never overwritten), and only then a fresh store; never silent.
  const now = new Date();
  const stamp = now.toISOString().replace(/\.\d+Z$/u, "").replace(/[-:]/gu, "").replace("T", "-");
  let name = `${FILE}.corrupt-${stamp}`;
  for (let n = 1; await fsp.lstat(join(appConfigDir, name)).then(() => true, () => false); n++) name = `${FILE}.corrupt-${stamp}-${n}`;
  try {
    await fsp.rename(join(appConfigDir, FILE), join(appConfigDir, name));
  } catch {
    throw new ApprovedFoldersUnreadableError();
  }
  await raiseDeviceNotice(appConfigDir, "approved-folders-list-set-aside", now);
  await save(appConfigDir, store);
}

/**
 * One change of the file, in the caller's turn of `lock` (FR-518). `change` makes the change on the store it is
 * given and answers with the writer's result, or with nothing when there is nothing to write (`nothing` is then
 * the writer's result and no byte is written). The file is read, the change made, and the file compared with the
 * bytes read just before the save; when another program saved in between, nothing is written and the change is made
 * again on the file as it is then. The save then compares once more, directly before its rename (`save` with the
 * bytes read; FR-1291 (1)), and a save refused there is the same: nothing written, the change made again. The last
 * try saves without either comparison, so this always ends. The folder is made before the comparison, so that
 * nothing of ours is awaited between the comparison and the save. What stays open between two programs is the time
 * from the in-save comparison's read to the rename (more on Windows): narrowed, not ended.
 *
 * Only the first read decides what a person is told. Unreadable then: refused, nothing written. Damaged then:
 * set aside with its notice and the fresh store written, with no comparison (`leaveDamaged`: left as it is, nothing
 * written). A file found damaged or unreadable at a later try is what it was before the comparison existed, a file
 * that went bad after the writer's good read: the last good try's store is saved over it, with no set-aside, no
 * notice and no refusal. No in-save comparison there, nor in the set-aside (FR-1291 (4), (5)).
 *
 * `keepRefusedAnswer` (for `rememberApprovedFolders` only): once a save has been refused by the in-save comparison,
 * the writer's result is fixed to that try's, whatever the later tries find, also when a later try finds nothing
 * left to write. The file is still written from the freshest read. That try's result is what the writer answered
 * at that moment before the in-save comparison existed (it saved over the other program's file), and Bulk Import
 * writes its audit line from it. Whether the answer should follow the last try is with the owner (G25 (4)); if the
 * owner chooses (a), this is taken out and the answer becomes that of the last try.
 */
async function update<T>(
  appConfigDir: string,
  nothing: T,
  leaveDamaged: boolean,
  change: (store: Store) => { result: T } | undefined,
  keepRefusedAnswer = false,
): Promise<T> {
  let last: { store: Store; result: T } | undefined;
  let kept: { result: T } | undefined;
  for (let tries = 1; ; tries++) {
    const read = await readStoreStrict(appConfigDir).catch((err: unknown) => {
      if (!last) throw err;
      return undefined;
    });
    if (last && (!read || read.damaged)) {
      await save(appConfigDir, last.store);
      return (kept ?? last).result;
    }
    const { store, damaged, raw } = read!;
    if (damaged && leaveDamaged) return nothing;
    const made = change(store);
    if (!made) return kept ? kept.result : nothing;
    // Once here for both ways on (FR-795 (7) counts the places that make a folder with all its parents).
    await fsp.mkdir(appConfigDir, { recursive: true });
    if (damaged) {
      await writeOverDamaged(appConfigDir, store);
      return made.result;
    }
    if (tries < UPDATE_TRIES && (await changedSince(appConfigDir, raw))) {
      last = { store, result: made.result };
      continue;
    }
    if (tries < UPDATE_TRIES) {
      try {
        await save(appConfigDir, store, raw);
      } catch (err) {
        if (!(err instanceof ChangedDuringSave)) throw err;
        if (keepRefusedAnswer) kept ??= { result: made.result };
        last = { store, result: made.result };
        continue;
      }
    } else {
      await save(appConfigDir, store);
    }
    return (kept ?? made).result;
  }
}

/** Adds absolute folders (stored as real paths) to the library's approved folders; returns how many were new. */
export function rememberApprovedFolders(lib: Pick<Library, "id" | "appConfigDir">, folders: string[]): Promise<number> {
  const next = lock.then(async () => {
    const reals: string[] = [];
    for (const f of folders) if (isAbsolute(f)) reals.push(await fsp.realpath(f).catch(() => resolve(f)));
    // Made on the file as it is at each try: a folder another program added in between is not counted again
    // (but the answer of a try whose save was refused is kept: `keepRefusedAnswer`, G25 (4)).
    return update(lib.appConfigDir, 0, false, (store) => {
      const list = [...own(store, lib.id)];
      let added = 0;
      for (const r of reals) {
        if (!list.includes(r) && list.length < MAX_FOLDERS) {
          list.push(r);
          added++;
        }
      }
      if (!added) return undefined;
      store[lib.id] = list;
      return { result: added };
    }, true);
  });
  lock = next.catch(() => {});
  return next;
}

/**
 * FR-1134: a split gives the library that stays a new id (`to`); the folders approved for the library as a whole
 * (`from`) are approved for that half too. The stored paths are copied as they are: none is resolved again (a link
 * changed since would approve another place) and nothing on a drive is asked. `from` keeps its list, so what is
 * approved for either half afterwards stays with that half. Nothing stored for `from`: nothing is written. Not part of
 * the package's interface: the move calls it once, before the old place has the new id. Resolves to the list it wrote
 * under `to`, or to nothing when it wrote nothing.
 */
export function carryApprovedFolders(appConfigDir: string, from: string, to: string): Promise<string[] | undefined> {
  const next = lock.then(async () => {
    if (from === to) return undefined;
    // Made on the file as it is at each try: the list copied is the one `from` has when the copy is saved.
    return update<string[] | undefined>(appConfigDir, undefined, false, (store) => {
      const list = [...own(store, to)];
      let added = 0;
      for (const f of own(store, from)) {
        if (!list.includes(f) && list.length < MAX_FOLDERS) {
          list.push(f);
          added++;
        }
      }
      if (!added) return undefined;
      store[to] = list;
      return { result: [...list] };
    });
  });
  lock = next.catch(() => {});
  return next;
}

/**
 * FR-1207 (6): the split was given up before anything named `to`, so no library will ever have that id: the copy
 * `carryApprovedFolders` wrote under it is taken back. Only that copy: the list under `to` must still be `carried`,
 * entry for entry and in order, or nothing is written. A file that reads as damaged by now is left as it is (setting
 * it aside, with its notice, is for a change somebody asked for); one that cannot be read refuses, as for every
 * change. Not part of the package's interface.
 */
export function dropCarriedApprovedFolders(appConfigDir: string, to: string, carried: readonly string[]): Promise<void> {
  const next = lock.then(() =>
    // Judged on the file as it is at each try: a list another program changed in between is no longer the copy.
    update<void>(appConfigDir, undefined, true, (store) => {
      if (!Object.hasOwn(store, to)) return undefined;
      const list = store[to]!;
      if (list.length !== carried.length || list.some((f, n) => f !== carried[n])) return undefined;
      delete store[to];
      return { result: undefined };
    }),
  );
  lock = next.catch(() => {});
  return next;
}
