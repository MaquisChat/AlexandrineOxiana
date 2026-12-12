import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join, posix } from "node:path";
import { SourceFile, type Asset } from "@ao/core";
import { CHUNK_SIZE, HEADER_LEN, TAG_LEN } from "../crypto/format.js";
import { abandonable } from "../fs/source-stop.js";
import { isClosed } from "../library.js";
import { absPath, decryptBytes } from "../repo/io.js";
import { pageFolders, projectDataKey, projectEncrypted, repoLibrary, type Repo } from "../repo/repo.js";
import { runPageTextJob } from "./page-text.js";

export const COMMENTS_MAX_SHOWN = 2_000;
export const COMMENT_MAX_CHARS = 10_000;

export interface SavedComment {
  id: string;
  parentId?: string;
  author?: string;
  /** Private to the service, for numbering commenters within one post only. */
  authorId?: string;
  byUploader?: true;
  text: string;
  at?: string;
}

function identifier(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value;
  if (Number.isSafeInteger(value)) return String(value);
}

function clipped(text: string): string {
  const prefix = text.slice(0, COMMENT_MAX_CHARS);
  return /[\uD800-\uDBFF]$/.test(prefix) ? prefix.slice(0, -1) : prefix;
}

export function parseSavedComments(raw: unknown): SavedComment[] {
  if (!Array.isArray(raw)) return [];
  const rows: SavedComment[] = [];
  // Reserve every real id before assigning synthetic ids. A duplicate makes the target ambiguous.
  const targets = new Map<string, SavedComment | null>();
  for (const item of raw) {
    if (!item || typeof item.text !== "string") continue;
    const id = identifier(item.id);
    const row: SavedComment = { id: id ?? "", text: clipped(item.text) };
    if (id) targets.set(id, targets.has(id) ? null : row);
    const parent = identifier(item.parent);
    if (parent && parent !== "root") row.parentId = parent;
    if (typeof item.author === "string" && item.author.trim()) row.author = item.author;
    const authorId = identifier(item.author_id);
    if (authorId) row.authorId = authorId;
    if (item.author_is_uploader === true) row.byUploader = true;
    if (typeof item.timestamp === "number" && Math.abs(item.timestamp) <= 8.64e12) {
      row.at = new Date(item.timestamp * 1000).toISOString();
    }
    rows.push(row);
  }

  let next = 0;
  for (const row of rows) {
    if (!targets.get(row.id)) {
      do { row.id = "#" + next++; } while (targets.has(row.id));
    }
    if (row.parentId && !targets.get(row.parentId)) delete row.parentId;
  }
  // Each walk stops at a completed path or severs the edge closing a cycle. No recursion.
  const visited = new Set<SavedComment>();
  for (const start of rows) {
    if (visited.has(start)) continue;
    const path = new Set<SavedComment>();
    let row: SavedComment | null | undefined = start;
    while (row && !visited.has(row)) {
      visited.add(row);
      path.add(row);
      const parent: SavedComment | null | undefined = row.parentId ? targets.get(row.parentId) : undefined;
      if (parent && path.has(parent)) delete row.parentId;
      row = parent;
    }
  }
  return rows;
}

// Bound each file before allocation. Dense JSON can cost far more than its byte size in objects.
const MAX_BYTES = 8 * 1024 * 1024;
function decode(bytes: Buffer, limit: number): unknown {
  const json = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  let quoted = false, depth = 0, tokens = 0;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted) {
      if (c === "[" || c === "{") {
        if (++depth > 64) throw Error();
        tokens++;
      } else if (c === "]" || c === "}") depth--;
      else if (c === ",") tokens++;
      if (tokens > limit) throw Error();
    }
  }
  return JSON.parse(json);
}

function unchanged(a: BigIntStats, b: BigIntStats) {
  return b.isFile() && b.nlink === 1n && a.dev === b.dev && a.ino === b.ino &&
    a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs && a.size === b.size;
}

function storedSize(bytes: number, encrypted: boolean) {
  return bytes + (encrypted ? HEADER_LEN + TAG_LEN * Math.max(1, Math.ceil(bytes / CHUNK_SIZE)) : 0);
}

async function verifyLocalParents(root: string, rel: string, signal: AbortSignal) {
  signal.throwIfAborted();
  let dir = root;
  if (!(await lstat(dir)).isDirectory()) throw Error();
  for (const part of posix.dirname(rel).split("/")) {
    signal.throwIfAborted();
    dir = join(dir, part);
    if (!(await lstat(dir)).isDirectory()) throw Error();
  }
  signal.throwIfAborted();
}

async function readLocal(repo: Repo, projectId: string, rel: string, signal: AbortSignal, asset?: Asset) {
  const root = repoLibrary(repo).root;
  const path = absPath(root, rel);
  const encrypted = projectEncrypted(repo, projectId);
  return abandonable(signal, asset ? "open" : "metadata", path, async () => {
    await verifyLocalParents(root, rel, signal);
    const seen = await lstat(path, { bigint: true });
    if (!seen.isFile() || seen.nlink !== 1n || seen.size > storedSize(MAX_BYTES, encrypted) ||
        (asset && seen.size !== BigInt(storedSize(asset.bytes, encrypted)))) throw Error();
    signal.throwIfAborted();
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let bytes: Buffer;
    try {
      if (!unchanged(seen, await file.stat({ bigint: true }))) throw Error();
      bytes = Buffer.alloc(Number(seen.size));
      for (let offset = 0; offset < bytes.length;) {
        signal.throwIfAborted();
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) throw Error();
        offset += bytesRead;
      }
    } finally {
      await file.close();
    }
    signal.throwIfAborted();
    if (encrypted) {
      const key = projectDataKey(repo, projectId);
      if (!key) throw Error();
      bytes = await decryptBytes((id) => id === key.keyId ? key.key : undefined, bytes);
    }
    signal.throwIfAborted();
    if (bytes.length > MAX_BYTES || (asset && (asset.bytes !== bytes.length ||
        createHash("sha256").update(bytes).digest("hex") !== asset.sha256))) throw Error();
    return { seen, path, data: decode(bytes, asset ? 500_000 : 20_000) };
  });
}

function newest(assets: Asset[]) {
  let best: Asset | undefined, latest = "", tied = false;
  for (const asset of assets) {
    if (asset.status === "destroyed" || asset.role !== "original" || asset.kind !== "platform-comments") continue;
    const at = asset.metadata?.capturedAt;
    if (!at || at.length > 30 || !Number.isFinite(Date.parse(at))) throw Error();
    // Schema-validated UTC. Normalize fractions without rounding sub-millisecond captures together.
    const instant = new Date(at).toISOString().slice(0, 19) + "." + (at.split(".")[1]?.slice(0, -1) ?? "").replace(/0+$/, "");
    if (instant > latest) {
      latest = instant;
      best = asset;
      tied = false;
    } else if (instant === latest) tied = true;
  }
  if (tied) throw Error();
  return best;
}

// A later disclosure check retains only the stamps, paths and original lifetime, never decrypted data.
function recheckOriginal(
  signal: AbortSignal, root: string, recordPath: string, record: BigIntStats, rel: string, file: BigIntStats,
) {
  const path = absPath(root, rel);
  return async function stillCurrent(): Promise<boolean> {
    try {
      signal.throwIfAborted();
      const same = await abandonable(signal, "stat", recordPath, async () => {
        // The original's parents include the record's folder. A moved directory linked
        // back into the library would leave both file stamps unchanged.
        await verifyLocalParents(root, rel, signal);
        return unchanged(file, await lstat(path, { bigint: true })) && unchanged(record, await lstat(recordPath, { bigint: true }));
      });
      return same && !signal.aborted;
    } catch {
      return false;
    }
  };
}

type Result = {
  assetId: string;
  capturedAt: string;
  comments: SavedComment[];
  identifiable: boolean;
  stillCurrent: () => Promise<boolean>;
} | { unreadable: true } | undefined;

/** Local originals only. Share the saved-page job lifetime so library close and move cut reads short. */
export async function readSavedComments(repo: Repo, projectId: string, sourceId: string, stop?: AbortSignal): Promise<Result> {
  try {
    const lock = repo.lockStopOf(projectId);
    const lifetime = stop ? AbortSignal.any([stop, lock]) : lock;
    const answer = await runPageTextJob(repo, lifetime, async (signal) => {
      const folders = pageFolders(repo, projectId, sourceId);
      if (!folders) return;
      const { project, folder } = folders;
      if (posix.dirname(folder) !== project + "/Sources") throw Error();
      const encrypted = projectEncrypted(repo, projectId);
      const record = await readLocal(repo, projectId, folder + (encrypted ? "/source.json.enc" : "/source.json"), signal);
      signal.throwIfAborted();
      const { source, assets } = SourceFile.parse(record.data);
      if (source.id !== sourceId || source.folder !== folder || !source.projectIds.includes(projectId)) throw Error();
      const asset = newest(assets);
      if (!asset) return;
      if (asset.linked || asset.encrypted !== encrypted || asset.sourceId !== sourceId ||
          posix.dirname(asset.path) !== folder + "/original" || source.provenance.fileHashes[asset.id] !== asset.sha256 ||
          assets.some((a) => a !== asset && (a.id === asset.id || a.path === asset.path))) throw Error();
      const file = await readLocal(repo, projectId, asset.path, signal, asset);
      signal.throwIfAborted();
      if (!Array.isArray(file.data)) throw Error();
      const comments = parseSavedComments(file.data);
      // A changed record could now name a different newest original. Refuse stale results.
      const stillCurrent = recheckOriginal(signal, repoLibrary(repo).root, record.path, record.seen, asset.path, file.seen);
      if (!(await stillCurrent())) throw Error();
      if (pageFolders(repo, projectId, sourceId)?.folder !== folder) return;
      return { assetId: asset.id, capturedAt: asset.metadata!.capturedAt!, comments, identifiable: source.provenance.identifiable, stillCurrent };
    });
    lifetime.throwIfAborted();
    if (isClosed(repoLibrary(repo)) || !repo.isUnlocked(projectId)) throw Error();
    return answer;
  } catch {
    return { unreadable: true };
  }
}
