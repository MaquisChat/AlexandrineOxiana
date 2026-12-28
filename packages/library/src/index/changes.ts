/** Reading project folders and change logs for index staleness. */
import type * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import { projectMovedAway } from "../library.js";
import { openLine } from "../repo/io.js";
import { readProjectRecord, type ProjectJson } from "../repo/state.js";
import type { KeyRing } from "../crypto/keys.js";
import { KeyNotAvailableError } from "../crypto/format.js";

/**
 * What the index recorded about a project's change state. FR-916: `lines` is the count of complete lines in all of the
 * project's change-log files, so that a line whose id is not the newest, or that is filed under an older month, changes
 * the stamp too. Stamps recorded before `lines` was added no longer match: every library with a plain project (or a
 * project unlocked at the check) rebuilds its index once, at its first open after the update.
 * FR-1108 (4): `mtimeMs` in the changes kind is the time of `manifest.json`, kept for an encrypted project whose key was
 * in the ring and for no other project (a plain project's stamp is `mode`, `id`, `lines` and nothing more), so that the
 * stamp can stand for the same project when it is locked (`stampStands`). A stamp of an unlocked encrypted project
 * recorded before that has none: one rebuild at the first opening with the project locked, as there was at every one.
 */
export type Stamp = { mode: "changes"; id: string; lines: number; mtimeMs?: number } | { mode: "manifest"; mtimeMs: number };
export type Stamps = Record<string, Stamp>;

/** FR-897: a governed change's own reading of its project's stamp, from the files. */
export interface ChangeStamps {
  /** Read just before the change appended its change-log lines. */
  before: Stamp;
  /** Read after the change committed and its index hooks ran. */
  after: Stamp;
  /** The ids of the change's own change-log lines. */
  own: ReadonlySet<string>;
}

export interface ProjectEntry {
  /** Library-relative folder, `Projects/<name>`. */
  rel: string;
  data?: ProjectJson;
  error?: string;
}

/** Lists `Projects/*` folders (skipping staging folders) and parses each project.json. */
export async function listProjectEntries(root: string): Promise<ProjectEntry[]> {
  let names: string[] = [];
  try {
    names = await fsp.readdir(join(root, "Projects"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const out: ProjectEntry[] = [];
  for (const name of names.sort()) {
    if (name.startsWith(".")) continue;
    const rel = `Projects/${name}`;
    if (await projectMovedAway(root, name)) continue; // moved to another library
    // FR-803 (R796): the repo's rule of what is a project (R778 M5: an entry that is not a folder is not one).
    let rec: Awaited<ReturnType<typeof readProjectRecord>>;
    try {
      rec = await readProjectRecord(root, name);
    } catch (err) {
      out.push({ rel, error: (err as Error).message });
      continue;
    }
    if (rec.kind === "none") continue;
    // FR-803: a project whose record is damaged is an entry in error (the index rebuild and "Check library" leave out the
    // folders the opening said, R798 1); it still counts as a folder whose project cannot be identified.
    if (rec.kind === "damaged" || rec.kind === "unreadable") out.push({ rel, error: rec.message });
    else out.push({ rel, data: rec.data });
  }
  return out;
}

/** The unlocked key of an encrypted project, or undefined (unencrypted: `null`). */
export function projectKey(data: ProjectJson, keyRing: KeyRing): { key: Uint8Array; keyId: string } | undefined | null {
  if (!data.project.encryption.enabled) return null;
  const keyId = data.project.encryption.keyId;
  const key = keyId ? keyRing.get(keyId) : undefined;
  return keyId && key ? { key, keyId } : undefined;
}

/** Test seam: library-relative project folders whose change logs were read (see index tests). */
export const changeLogReads: string[] = [];

/**
 * Per change-log file: what was read last time (inode, size up to the last complete line, that
 * line itself) and the newest id in it. Change logs are append-only, so when a file has only grown
 * and still holds the same last line at the same place (the line carries its change's unique id),
 * only the new bytes are read; anything else (shorter, replaced, cut back and appended again) reads
 * the file in full. Keyed by path and the project key id (sealed lines need the key).
 */
const scanned = new Map<string, { ino: number; size: number; best: string; lastLine: Buffer }>();

function newestIn(text: string, projectId: string, key: Uint8Array | null): string {
  let best = "";
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      let json = line;
      const o = JSON.parse(line) as { id?: unknown; ct?: unknown };
      if (typeof o.ct === "string") {
        if (!key) continue;
        json = openLine(key, projectId, line);
      }
      const id = (JSON.parse(json) as { id?: unknown }).id;
      if (typeof id === "string" && id > best) best = id;
    } catch (err) {
      if (err instanceof KeyNotAvailableError) throw err; // a wiped key: locked, not an unreadable line (R386 a)
      // torn or unreadable line: ignore
    }
  }
  return best;
}

/** The last complete line of `data` up to `end` (a line boundary), newline included. */
function lastLineOf(data: Buffer, end: number): Buffer {
  if (end === 0) return Buffer.alloc(0);
  const start = data.lastIndexOf(0x0a, end - 2) + 1;
  return Buffer.from(data.subarray(start, end));
}

/**
 * FR-916: the stat of a change-log entry when it is a regular file, else undefined. Only a regular file is a change log
 * (as in `incomplete-lines.ts`): a folder named like a month file would make every read throw (and the library's open
 * fail at every start), a symbolic link is never followed (its target is outside the project, or a FIFO or a device
 * such as `/dev/zero` whose read would never end), and a FIFO or a device in the folder itself is skipped alike.
 */
function changeLogFile(path: string): Promise<fs.Stats | undefined>;
function changeLogFile(path: string, opts: { bigint: true }): Promise<fs.BigIntStats | undefined>;
async function changeLogFile(path: string, opts?: { bigint: true }): Promise<fs.Stats | fs.BigIntStats | undefined> {
  const st = await (opts ? fsp.lstat(path, opts) : fsp.lstat(path)).catch(() => null);
  return st?.isFile() ? st : undefined;
}

/** Newest change id in a project's change logs (sealed lines are opened with `key` when given). */
export async function newestProjectChangeId(
  root: string,
  rel: string,
  projectId: string,
  key: Uint8Array | null,
  keyId?: string,
): Promise<string> {
  changeLogReads.push(rel);
  const dir = join(root, rel, "changes");
  let files: string[] = [];
  try {
    files = (await fsp.readdir(dir)).filter((f) => f.endsWith(".jsonl")).sort().reverse();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  for (const f of files) {
    const path = join(dir, f);
    const cacheKey = `${path}\u0000${key ? `key:${keyId ?? "?"}` : "-"}`;
    const st = await changeLogFile(path);
    if (!st) continue;
    const prev = scanned.get(cacheKey);
    let best: string | undefined;
    try {
      if (prev && prev.ino === st.ino && st.size >= prev.size) {
        const from = prev.size - prev.lastLine.length;
        const fh = await fsp.open(path, "r");
        try {
          const buf = Buffer.alloc(st.size - from);
          await fh.read(buf, 0, buf.length, from);
          if (buf.subarray(0, prev.lastLine.length).equals(prev.lastLine)) {
            const rest = buf.subarray(prev.lastLine.length);
            const end = rest.lastIndexOf(0x0a) + 1;
            const more = newestIn(rest.subarray(0, end).toString("utf8"), projectId, key);
            best = more > prev.best ? more : prev.best;
            const size = prev.size + end;
            scanned.set(cacheKey, { ino: st.ino, size, best, lastLine: end > 0 ? lastLineOf(buf, size - from) : prev.lastLine });
          }
        } finally {
          await fh.close();
        }
      }
      if (best === undefined) {
        const data = await fsp.readFile(path);
        const end = data.lastIndexOf(0x0a) + 1;
        best = newestIn(data.subarray(0, end).toString("utf8"), projectId, key);
        scanned.set(cacheKey, { ino: st.ino, size: end, best, lastLine: lastLineOf(data, end) });
      }
    } catch (err) {
      if (err instanceof KeyNotAvailableError) throw err; // a wiped key: locked, not an unreadable file (R386 a)
      // FR-916: a regular file that cannot be read (EACCES, or removed meanwhile) holds no id and counts no line
      // (`changeLogLines`), and never makes the stamp throw; its cache entry goes, so that once it can be read it is read
      // in full and its lines count again. Safe: the app appends only to a file it can read and write (an append first
      // reads the last byte of a file that is not empty), so no line of its own is left out while the index counts as
      // current; an outside line in such a file changes the stamp once the file can be read, and the index reads behind.
      scanned.delete(cacheKey);
      continue;
    }
    if (best) return best;
  }
  return "";
}

/** A change-log file as it was when its lines were counted: its inode, its whole size, and both its times to the nanosecond. */
type Seen = Pick<fs.BigIntStats, "ino" | "size" | "mtimeNs" | "ctimeNs">;

const unchanged = (a: Seen, b: Seen) => a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

/**
 * FR-916: per change-log file, its complete lines as counted last time: the inode, the size up to the last complete line
 * and that line (to read only the new bytes), and the file as it was before it was read (`seen`).
 */
const lineCounts = new Map<string, { ino: bigint; size: number; lines: number; lastLine: Buffer; seen: Seen }>();

function newlines(buf: Buffer): number {
  let n = 0;
  for (let i = buf.indexOf(0x0a); i !== -1; i = buf.indexOf(0x0a, i + 1)) n++;
  return n;
}

/**
 * FR-916: the number of complete lines in all of a project's change-log files (no key needed: a sealed line is one line).
 * A file whose inode, whole size (a torn last line included) and modification and change times are all as they were when
 * it was counted is not opened: its count stands. Any other file is read as `newestProjectChangeId` reads one: only the
 * new bytes when the file only grew with the same last line at the same place, else the whole file. An entry that is not
 * a regular file is skipped (`changeLogFile`), and a file that cannot be read counts nothing.
 */
export async function changeLogLines(root: string, rel: string): Promise<number> {
  const dir = join(root, rel, "changes");
  let files: string[] = [];
  try {
    files = (await fsp.readdir(dir)).filter((f) => f.endsWith(".jsonl"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  let total = 0;
  for (const f of files) {
    const path = join(dir, f);
    const st = await changeLogFile(path, { bigint: true });
    if (!st) {
      lineCounts.delete(path);
      continue;
    }
    const prev = lineCounts.get(path);
    if (prev && unchanged(prev.seen, st)) {
      total += prev.lines;
      continue;
    }
    // Taken before the read: a write during the read changes the file from this, so it is read again next time.
    const seen: Seen = { ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs };
    const stSize = Number(st.size);
    let lines: number | undefined;
    try {
      if (prev && prev.ino === st.ino && stSize >= prev.size) {
        const from = prev.size - prev.lastLine.length;
        const fh = await fsp.open(path, "r");
        try {
          const buf = Buffer.alloc(stSize - from);
          await fh.read(buf, 0, buf.length, from);
          if (buf.subarray(0, prev.lastLine.length).equals(prev.lastLine)) {
            const rest = buf.subarray(prev.lastLine.length);
            const end = rest.lastIndexOf(0x0a) + 1;
            lines = prev.lines + newlines(rest.subarray(0, end));
            const size = prev.size + end;
            lineCounts.set(path, { ino: st.ino, size, lines, lastLine: end > 0 ? lastLineOf(buf, size - from) : prev.lastLine, seen });
          }
        } finally {
          await fh.close();
        }
      }
      if (lines === undefined) {
        const data = await fsp.readFile(path);
        const end = data.lastIndexOf(0x0a) + 1;
        lines = newlines(data.subarray(0, end));
        lineCounts.set(path, { ino: st.ino, size: end, lines, lastLine: lastLineOf(data, end), seen });
      }
    } catch {
      lineCounts.delete(path); // cannot be read: counts nothing until it can (why this is safe: `newestProjectChangeId`)
      continue;
    }
    total += lines;
  }
  return total;
}

/**
 * Per-project stamps: the newest change id and the count of change-log lines where the change log is readable
 * (unencrypted, or the key is in the ring), else the manifest's mtime (locked projects: their logs are sealed). An
 * encrypted project whose key is in the ring has the manifest's mtime beside the two (FR-1108 (4)).
 */
export async function computeStamps(root: string, keyRing: KeyRing): Promise<Stamps> {
  const stamps: Stamps = {};
  for (const e of await listProjectEntries(root)) {
    if (!e.data) continue;
    stamps[e.data.project.id] = await stampFor(root, e.rel, e.data, keyRing);
  }
  return stamps;
}

/** The time of a project's `manifest.json`, -1 when there is none. */
export async function manifestTime(root: string, rel: string): Promise<number> {
  const st = await fsp.stat(join(root, rel, "manifest.json")).catch(() => null);
  return st ? st.mtimeMs : -1;
}

/**
 * The stamp of one project (reads only that project's change log, or manifest mtime when locked; both for an encrypted
 * project whose key is in the ring, the manifest's time first).
 */
export async function stampFor(root: string, rel: string, data: ProjectJson, keyRing: KeyRing): Promise<Stamp> {
  const k = projectKey(data, keyRing);
  if (k === undefined) return { mode: "manifest", mtimeMs: await manifestTime(root, rel) };
  // FR-1108 (4): read before the log, so a manifest rewritten between the readings shows as a difference later.
  const mtimeMs = k ? await manifestTime(root, rel) : undefined;
  // FR-916: counted before the id is read, so a line appended between the two reads shows as a difference later.
  const lines = await changeLogLines(root, rel);
  const id = await newestProjectChangeId(root, rel, data.project.id, k ? k.key : null, k ? k.keyId : undefined);
  // A plain project's stamp stays `mode`, `id`, `lines`: another key in it would rebuild every library once.
  return mtimeMs === undefined ? { mode: "changes", id, lines } : { mode: "changes", id, lines, mtimeMs };
}

/**
 * FR-1108 (4): whether the stamp the index kept of a project (`recorded`) stands for the stamp read now (`current`). As
 * ever when the two are the same. Also when the kept one is of the encrypted project unlocked and the one read now of
 * the same project locked, and the manifest's time is the same: all the index keeps on disk of an encrypted project is
 * what its manifest holds, locked or not (ADR 0007, R30), and every change of that rewrites `manifest.json`. So a session
 * in which the project was unlocked does not make the next opening rebuild the whole library. What this leaves unseen: a
 * line the locked project's log gained outside the app while the manifest kept its time; the index keeps nothing such a
 * line could change, and the next unlock reads the project whole.
 * Not the other way round: a stamp kept of the locked project never stands for the project unlocked at the check (a key
 * carried over a reopen). The rebuild there loads the project's content anew, the net under an unlock whose load failed.
 * A change that moves a stamp does not ask here: it moves only the very stamp it read (`moveStamp` in sink.ts).
 * The ground holds only while the rows on disk are the manifest's. A rebuild with the project locked writes them from
 * it and a governed change keeps them so; an unlock only passes a kept stamp's word on (`inherits` in sink.ts); a rebuild
 * with the key walks the source folders, and marks the project when its rows came out otherwise (`ROWS_APART` in
 * rebuild.ts), which the staleness check reads before it asks here.
 */
export function stampStands(recorded: Stamp | undefined, current: Stamp | undefined): boolean {
  if (JSON.stringify(recorded) === JSON.stringify(current)) return true;
  if (recorded?.mode !== "changes" || current?.mode !== "manifest") return false;
  // No manifest file (-1) is no time to stand on.
  return typeof recorded.mtimeMs === "number" && recorded.mtimeMs >= 0 && recorded.mtimeMs === current.mtimeMs;
}

/** The newest change id across readable projects. */
export function newestChangeId(stamps: Stamps): string | undefined {
  let best: string | undefined;
  for (const s of Object.values(stamps)) if (s.mode === "changes" && s.id && (!best || s.id > best)) best = s.id;
  return best;
}
