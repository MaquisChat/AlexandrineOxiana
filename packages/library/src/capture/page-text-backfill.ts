/** One previously saved page. Only the local managed original is input, never the page's address. */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import type { Asset, Source } from "@ao/core";
import { CHUNK_SIZE, HEADER_LEN, TAG_LEN } from "../crypto/format.js";
import { abandonable, waitClock } from "../fs/source-stop.js";
import { isLockedRefusal, NotFoundError } from "../repo/errors.js";
import { absPath, decryptBytes, deepEqual } from "../repo/io.js";
import { pageFolders, projectDataKey, projectEncrypted, repoClock, repoLibrary, storePageText, type Repo } from "../repo/repo.js";
import { BROWSER_CAPTURE_LIMITS, movedInsideOf, pageDeclared, pageTextInput } from "./browser-capture.js";
import { olderPageParent, socialIdentity } from "./page-parent.js";
import { pageTextOf, runPageTextJob, socialPostTextOf } from "./page-text.js";

export type BackfillOne = "added" | "no-text" | "unreadable" | "gone";

function stopFor(repo: Repo, projectId: string, stop?: AbortSignal): AbortSignal {
  const lock = repo.lockStopOf(projectId);
  return stop ? AbortSignal.any([lock, stop]) : lock;
}

/**
 * The records one walk of a project has read, by source id: a second question asked of the same project while the
 * walk is under way (the earlier comments' count beside the saved pages') reads no record again.
 */
export type RecordReads = Map<string, { read: Promise<{ source: Source; assets: Asset[] }>; at: number }>;
export const recordReads = (): RecordReads => new Map();

/** How long after its read began a record is still taken by another count; one asked for later reads it anew. */
export const RECORD_SHARE_MS = 5_000;

/** Package-internal. A source's record, read once for all who share `records` and ask within RECORD_SHARE_MS. */
export function recordOnce(repo: Repo, projectId: string, id: string, records?: RecordReads): Promise<{ source: Source; assets: Asset[] }> {
  if (!records) return repo.getSourceRecordWithAssets(projectId, id);
  const now = waitClock().now();
  const had = records.get(id);
  if (had && now - had.at <= RECORD_SHARE_MS) return had.read;
  const read = repo.getSourceRecordWithAssets(projectId, id);
  // One of several readers may have gone when it fails: each of the others still gets the failure.
  read.catch(() => {});
  records.set(id, { read, at: now });
  return read;
}

/** Start with the repository's own folder map. Never take a path from a source record on trust. */
async function candidate(repo: Repo, projectId: string, id: string, signal: AbortSignal, records?: RecordReads) {
  const folders = pageFolders(repo, projectId, id);
  if (!folders) return "gone";
  const { folder, project } = folders;
  const root = repoLibrary(repo).root;
  const encrypted = projectEncrypted(repo, projectId);
  const record = absPath(root, folder + (encrypted ? "/source.json.enc" : "/source.json"));
  return abandonable(signal, "metadata", record, async () => {
    signal.throwIfAborted();
    if (posix.dirname(folder) !== project + "/Sources") return "unreadable";
    let dir = root;
    for (const part of folder.split("/")) {
      dir = join(dir, part);
      if (!(await lstat(dir)).isDirectory()) return "unreadable";
    }
    const info = await lstat(record);
    if (!info.isFile() || info.nlink !== 1) return "unreadable";
    signal.throwIfAborted();
    const sf = await recordOnce(repo, projectId, id, records);
    signal.throwIfAborted();
    const parent = olderPageParent(sf);
    if (!parent) return "gone";
    if (sf.source.id !== id || !sf.source.projectIds.includes(projectId) || sf.source.folder !== folder ||
        parent.sourceId !== id || parent.encrypted !== encrypted || posix.dirname(parent.path) !== folder + "/original" ||
        sf.source.provenance.fileHashes[parent.id] !== parent.sha256) return "unreadable";
    return { folder, parent, social: socialIdentity(sf), method: sf.source.provenance.captureMethod, moved: movedInsideOf(sf.source.provenance) };
  }).catch((err: unknown) => {
    signal.throwIfAborted();
    if (isLockedRefusal(err)) throw err;
    return err instanceof NotFoundError ? "gone" as const : "unreadable" as const;
  });
}

/** `records`: shared with another count of the same project made at the same time (`RecordReads`); a press passes none. */
export function pagesWithoutText(repo: Repo, projectId: string, stop?: AbortSignal, records?: RecordReads): Promise<string[]> {
  return runPageTextJob(repo, stopFor(repo, projectId, stop), async (signal) => {
    const pages: Array<{ id: string; folder: string }> = [];
    for (const id of repo.listSourceIds(projectId)) {
      const found = await candidate(repo, projectId, id, signal, records);
      signal.throwIfAborted();
      if (typeof found !== "string") pages.push({ id, folder: found.folder });
    }
    return pages.sort((a, b) => a.folder.localeCompare(b.folder)).map((p) => p.id);
  });
}

/** Bound the read even if the file grows, verify the open handle and authenticate the plain bytes. */
async function readPage(repo: Repo, projectId: string, parent: Asset, signal: AbortSignal) {
  const path = absPath(repoLibrary(repo).root, parent.path);
  return abandonable(signal, "open", path, async () => {
    signal.throwIfAborted();
    if (parent.bytes > BROWSER_CAPTURE_LIMITS.htmlChars * 3) return;
    const size = parent.bytes + (parent.encrypted ? HEADER_LEN + TAG_LEN * Math.max(1, Math.ceil(parent.bytes / CHUNK_SIZE)) : 0);
    if (!(await lstat(dirname(path))).isDirectory()) return;
    const seen = await lstat(path, { bigint: true });
    if (!seen.isFile() || seen.nlink !== 1n || seen.size !== BigInt(size)) return;
    signal.throwIfAborted();
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const actual = await file.stat({ bigint: true });
      if (!actual.isFile() || actual.nlink !== 1n || seen.dev !== actual.dev || seen.ino !== actual.ino || seen.ctimeNs !== actual.ctimeNs) return;
      let bytes: Buffer = Buffer.alloc(size);
      for (let offset = 0; offset < size;) {
        signal.throwIfAborted();
        const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
        if (!bytesRead) return;
        offset += bytesRead;
      }
      signal.throwIfAborted();
      if (parent.encrypted) {
        const key = projectDataKey(repo, projectId);
        if (!key) return;
        bytes = await decryptBytes((id) => id === key.keyId ? key.key : undefined, bytes);
      }
      signal.throwIfAborted();
      if (bytes.length !== parent.bytes || createHash("sha256").update(bytes).digest("hex") !== parent.sha256) return;
      return { html: new TextDecoder("utf-8", { fatal: true }).decode(bytes), seen };
    } finally {
      await file.close();
    }
  }).catch((err: unknown) => {
    signal.throwIfAborted();
    if (isLockedRefusal(err)) throw err;
    return undefined;
  });
}

export function addPageText(repo: Repo, projectId: string, sourceId: string, stop?: AbortSignal): Promise<BackfillOne> {
  return runPageTextJob(repo, stopFor(repo, projectId, stop), (signal) => deriveSavedPage(repo, projectId, sourceId, signal));
}

/** Background post captures bind the job to the original returned by createSource, before any later edits. */
export async function deriveSavedPage(
  repo: Repo, projectId: string, sourceId: string, signal: AbortSignal,
  captured?: { parent: Asset; social: NonNullable<ReturnType<typeof socialIdentity>> },
): Promise<BackfillOne> {
  const found = await candidate(repo, projectId, sourceId, signal);
  signal.throwIfAborted();
  if (typeof found === "string") return found;
  if (captured && (!deepEqual(captured.parent, found.parent) || !deepEqual(captured.social, found.social))) return "gone";
  const page = await readPage(repo, projectId, found.parent, signal);
  signal.throwIfAborted();
  if (!page) return "unreadable";
  const made = found.social
    ? await socialPostTextOf(page.html, found.social.postId, signal)
    : await pageTextOf(page.html, signal);
  signal.throwIfAborted();
  if (!made) return "no-text";
  const at = repoClock(repo)().toISOString();
  const evidence = found.social ? [] : pageDeclared(page.html, at, found.method, found.moved).evidence;
  try {
    return await storePageText(repo, projectId, sourceId, { ...found, seen: page.seen, input: pageTextInput(found.parent, made, at, captured ? "capture" : "researcher"), evidence, signal });
  } catch (err) {
    signal.throwIfAborted();
    if (err instanceof NotFoundError) return "gone";
    throw err;
  }
}
