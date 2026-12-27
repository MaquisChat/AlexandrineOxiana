import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join, posix } from "node:path";
import { SourceFile, type Asset, type Source } from "@ao/core";
import { CHUNK_SIZE, HEADER_LEN, TAG_LEN } from "../crypto/format.js";
import { abandonable } from "../fs/source-stop.js";
import { absPath, decryptBytes } from "../repo/io.js";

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
/** The largest comments file any reader takes. */
export const COMMENTS_MAX_BYTES = MAX_BYTES;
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

async function verifyLocalParents(root: string, rel: string, check: () => void) {
  check();
  let dir = root;
  if (!(await lstat(dir)).isDirectory()) throw Error();
  for (const part of posix.dirname(rel).split("/")) {
    check();
    dir = join(dir, part);
    if (!(await lstat(dir)).isDirectory()) throw Error();
  }
  check();
}

interface CommentLocation {
  root: string;
  project: string;
  projectId: string;
  folder: string;
  sourceId: string;
  key: { keyId: string; key: Uint8Array } | null;
  signal: AbortSignal;
  canRead?: () => boolean;
}

async function readLocal({ root, key, signal }: CommentLocation, rel: string, check: () => void, asset?: Asset) {
  const path = absPath(root, rel);
  const encrypted = key !== null;
  check();
  return abandonable(signal, asset ? "open" : "metadata", path, async () => {
    await verifyLocalParents(root, rel, check);
    check();
    const seen = await lstat(path, { bigint: true });
    if (!seen.isFile() || seen.nlink !== 1n || seen.size > storedSize(MAX_BYTES, encrypted) ||
        (asset && seen.size !== BigInt(storedSize(asset.bytes, encrypted)))) throw Error();
    check();
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let bytes: Buffer;
    try {
      check();
      if (!unchanged(seen, await file.stat({ bigint: true }))) throw Error();
      bytes = Buffer.alloc(Number(seen.size));
      for (let offset = 0; offset < bytes.length;) {
        check();
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) throw Error();
        offset += bytesRead;
      }
    } finally {
      await file.close();
    }
    check();
    if (key) {
      bytes = await decryptBytes((id) => id === key.keyId ? key.key : undefined, bytes);
    }
    check();
    if (bytes.length > MAX_BYTES || (asset && (asset.bytes !== bytes.length ||
        createHash("sha256").update(bytes).digest("hex") !== asset.sha256))) throw Error();
    return { seen, path, data: decode(bytes, asset ? 500_000 : 20_000) };
  });
}

/** The one comments original a reader takes. Throws when two share a capture time or a time cannot be read. */
export function newestComments(assets: Asset[]) {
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

/** The newest comments original is a stored file of this source's own folder, named once and matching its recorded hash. */
function storedComments(source: Source, assets: Asset[], asset: Asset, encrypted: boolean): boolean {
  return !asset.linked && asset.encrypted === encrypted && asset.sourceId === source.id &&
    posix.dirname(asset.path) === source.folder + "/original" && source.provenance.fileHashes[asset.id] === asset.sha256 &&
    !assets.some((a) => a !== asset && (a.id === asset.id || a.path === asset.path));
}

/**
 * The comments original an explicit opt-in may mark for search: the newest one, under the conditions the index reader
 * sets for a marked one, from the video downloader. A picture post's tool records the same capture method, so the tool's
 * name decides. Undefined when there is none. Throws when the newest cannot be told (`newestComments`).
 */
export function markableComments({ source, assets }: Pick<SourceFile, "source" | "assets">, projectId: string, encrypted: boolean): Asset | undefined {
  const asset = newestComments(assets);
  if (!asset || !storedComments(source, assets, asset, encrypted) || !videoDownloaderOwn(source, projectId)) return;
  return asset;
}

/** The source is this project's own (its first project) and was captured by the video downloader. */
export function videoDownloaderOwn(source: Source, projectId: string): boolean {
  return source.projectIds[0] === projectId && source.provenance.captureMethod === "downloader" && source.provenance.tool?.name === "yt-dlp";
}

// A later disclosure check retains only the stamps, paths and original lifetime, never decrypted data.
function recheckOriginal(
  signal: AbortSignal, check: () => void, root: string, recordPath: string, record: BigIntStats, rel: string, file: BigIntStats,
) {
  const path = absPath(root, rel);
  return async function stillCurrent(): Promise<boolean> {
    try {
      check();
      const same = await abandonable(signal, "stat", recordPath, async () => {
        // The original's parents include the record's folder. A moved directory linked
        // back into the library would leave both file stamps unchanged.
        await verifyLocalParents(root, rel, check);
        check();
        if (!unchanged(file, await lstat(path, { bigint: true }))) return false;
        check();
        return unchanged(record, await lstat(recordPath, { bigint: true }));
      });
      return same && !signal.aborted;
    } catch {
      return false;
    }
  };
}

/** Verified local comments. Display can include legacy captures. Search needs explicit eligibility. */
async function readOriginal<T>(location: CommentLocation, parse: (rows: unknown[]) => T, indexInput?: SourceFile) {
  const { folder, project, projectId, sourceId, signal, canRead } = location;
  const check = () => {
    signal.throwIfAborted();
    if (canRead && !canRead()) throw Error();
  };
  if (posix.dirname(folder) !== project + "/Sources") throw Error();
  const encrypted = location.key !== null;
  const record = await readLocal(location, folder + (encrypted ? "/source.json.enc" : "/source.json"), check);
  check();
  const { source, assets } = SourceFile.parse(record.data);
  if (source.id !== sourceId || source.folder !== folder || !source.projectIds.includes(projectId)) throw Error();
  const asset = newestComments(assets);
  if (!asset) return;
  if (!storedComments(source, assets, asset, encrypted)) throw Error();
  // Search requires both the index input and the current record to approve the same
  // newest original. Selecting before checking the marker prevents an older fallback.
  if (indexInput) {
    const expected = newestComments(indexInput.assets);
    if (!asset.commentsSearchable || !expected?.commentsSearchable ||
        expected.id !== asset.id || expected.sha256 !== asset.sha256 || expected.path !== asset.path ||
        indexInput.source.folder !== folder || indexInput.source.projectIds[0] !== projectId ||
        source.projectIds[0] !== projectId || source.provenance.captureMethod !== "downloader") return;
  }
  const file = await readLocal(location, asset.path, check, asset);
  check();
  if (!Array.isArray(file.data)) throw Error();
  const comments = parse(file.data);
  // A changed record could now name a different newest original. Refuse stale results.
  const stillCurrent = recheckOriginal(signal, check, location.root, record.path, record.seen, asset.path, file.seen);
  if (!(await stillCurrent())) throw Error();
  return {
    shown: { assetId: asset.id, capturedAt: asset.metadata!.capturedAt!, comments, identifiable: source.provenance.identifiable, stillCurrent },
    asset, seen: file.seen,
  };
}

export async function readCommentOriginal(location: CommentLocation) {
  return (await readOriginal(location, parseSavedComments))?.shown;
}

function textOf(rows: unknown[]): string {
  const texts: string[] = [];
  for (const row of rows) {
    if (row && typeof row === "object" && "text" in row && typeof row.text === "string") texts.push(row.text);
  }
  return texts.join("\n");
}

/** Only the text fields. The index applies its byte budget across the thread, independently of display clipping. */
export async function readCommentText(location: CommentLocation, indexInput: SourceFile) {
  return (await readOriginal(location, textOf, indexInput))?.shown.comments;
}

/**
 * For the change that marks an earlier original: the same verified read as the display, whatever the marker says.
 * Gives the record's entry, the file's stamps from this very read, and whether the index would get any text of it.
 */
export async function readCommentsToMark(location: CommentLocation) {
  const original = await readOriginal(location, textOf);
  return original && { asset: original.asset, seen: original.seen, hasText: original.shown.comments.length > 0 };
}
