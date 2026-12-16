/** Reading project folders and change logs for index staleness. */
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import { projectMovedAway } from "../library.js";
import { openLine } from "../repo/io.js";
import { readProjectRecord, type ProjectJson } from "../repo/state.js";
import type { KeyRing } from "../crypto/keys.js";
import { KeyNotAvailableError } from "../crypto/format.js";

/** What the index recorded about a project's change state. */
export type Stamp = { mode: "changes"; id: string } | { mode: "manifest"; mtimeMs: number };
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
    const st = await fsp.stat(path).catch(() => null);
    if (!st) continue;
    const prev = scanned.get(cacheKey);
    let best: string | undefined;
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
    if (best) return best;
  }
  return "";
}

/**
 * Per-project stamps: the newest change id where the change log is readable (unencrypted, or the
 * key is in the ring), else the manifest's mtime (locked projects: their logs are sealed).
 */
export async function computeStamps(root: string, keyRing: KeyRing): Promise<Stamps> {
  const stamps: Stamps = {};
  for (const e of await listProjectEntries(root)) {
    if (!e.data) continue;
    stamps[e.data.project.id] = await stampFor(root, e.rel, e.data, keyRing);
  }
  return stamps;
}

/** The stamp of one project (reads only that project's change log, or manifest mtime when locked). */
export async function stampFor(root: string, rel: string, data: ProjectJson, keyRing: KeyRing): Promise<Stamp> {
  const k = projectKey(data, keyRing);
  if (k === undefined) {
    const st = await fsp.stat(join(root, rel, "manifest.json")).catch(() => null);
    return { mode: "manifest", mtimeMs: st ? st.mtimeMs : -1 };
  }
  return { mode: "changes", id: await newestProjectChangeId(root, rel, data.project.id, k ? k.key : null, k ? k.keyId : undefined) };
}

/** The newest change id across readable projects. */
export function newestChangeId(stamps: Stamps): string | undefined {
  let best: string | undefined;
  for (const s of Object.values(stamps)) if (s.mode === "changes" && s.id && (!best || s.id > best)) best = s.id;
  return best;
}
