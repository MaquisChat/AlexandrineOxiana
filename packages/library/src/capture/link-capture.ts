/**
 * Link capture with the downloader (spec 5.1, 5.2, 5.8, 6.1): paste a YouTube, Instagram or TikTok
 * link, get a governed, provenance-rich, verified (and optionally transcribed) source.
 *
 *   1. classify the link (profiles and playlists go to `captureProfile`);
 *   2. policy: one `capture` decision (method `downloader`, the platform, the researcher's tz and
 *      now), plus a `store` pre-check, both before anything is downloaded; a deny is audited and
 *      thrown as PolicyDeniedError. The worker client does not evaluate `capture.download` again,
 *      and only the stored result is audited as allowed (by `createSource`), so a capture leaves
 *      exactly one audited capture decision;
 *   3. using the browser session needs the project's one-time acknowledgement
 *      (AcknowledgementRequiredError until `repo.acknowledge(projectId, "cookies")`);
 *   4. duplicates by (platform, post id): `duplicate`, or with `refreshIfExists` a new dated
 *      platform-metadata snapshot (`refreshed`); a post that was saved in part is downloaded again and
 *      completed in its own source (`savedInPart`, FR-1072);
 *   5. `capture.download` (yt-dlp; gallery-dl for Instagram posts and highlights and TikTok photo
 *      posts) into `<Library>/.tmp/capture-<id>/`, removed afterwards;
 *   6. draft + evidence from the platform JSON, `verifyDraft` against the snapshot, `createSource`
 *      with media, thumbnail and the stripped snapshot as originals; a source that needs review is
 *      queued in `review/pending.jsonl` in the same change;
 *   7. platform captions → derived `platform-captions`; transcription (when asked, or when the
 *      project's automation says so) → derived `transcript` (.vtt and segments.json).
 *
 * Immediately before anything is stored, the `capture` decision is evaluated again without
 * auditing an allow (R42): governance edited, or a protocol that expired, during the download
 * stops the capture with `POLICY_CHANGED` (one deny audited) and nothing is saved.
 *
 * Profile, channel and playlist links go to `captureProfile` (profile-capture.ts), which shares
 * the per-platform queue and the per-item path (`captureItem`).
 *
 * Reasons in outcomes are fixed plain-language sentences (errors.ts): never cookies, tokens, URLs
 * or file paths. Captures against one platform never run in parallel, across every queue of the
 * library (the lanes are shared per library, R116).
 */
import { randomUUID } from "node:crypto";
import * as fsp from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { applyVerification, eventStamp, verifyDraft, type Asset, type Provenance, type SourceFile } from "@ao/core";
import { captureBasis } from "@ao/core/blank";
import type { IndexDb } from "../index/db.js";
import { findSourceBy, getMeta } from "../index/db.js";
import { closingSignal, isClosed } from "../library.js";
import { activeTemp } from "../tmp-registry.js";
import { dropStoredCopies } from "../stored-copies.js";
import { decryptBytes, encryptBytes, kindFor, makeInside } from "../repo/io.js";
import { addLocatedDetails, addMissingFiles, authorizeProcessing, createSourcePreAuthorized, projectDataKey, projectPolicy, projectStampNow, repoClock, repoLibrary, wouldRefuse, type Repo } from "../repo/repo.js";
import { LibraryClosedError, PolicyDeniedError, ProjectLockedError, isLockedRefusal } from "../repo/errors.js";
import { originalsOfPost, type PostFiles } from "../repo/assets.js";
import { freshComments, pageLabel, type SourceInputFile } from "../repo/sources.js";
import { DEFAULT_SPEECH_MODEL } from "@ao/shared";
import { WorkerJobError, WorkerToolError, WorkerUnavailableError, type JobResult, type WorkerClient } from "../worker-client.js";
import { parseSavedComments } from "./comment-original.js";
import { AcknowledgementRequiredError, CaptureCancelledError, incompleteReason, noteHeldSecret, plainReason, toolMissingReason, transcriptToolMissingNote } from "./errors.js";
import { storeTranscript } from "../transcript-store.js";
import { addressHeldSecret, classifyUrl, isCollectionLink, leadsToOnePost, type ClassifiedUrl, type Platform } from "./platforms.js";
import { createProfileCapture, type ProfileCaptureOptions, type ProfileCaptureReport, type ProfileListing, type RunHooks } from "./profile-capture.js";
import { buildDraft, hasPlace, placeInPost, storyNumber, stripSnapshot, verificationSnapshot, withoutPlace, type CaptureTool } from "./snapshot.js";

export type BrowserName = "chrome" | "firefox" | "safari" | "edge" | "brave";

/**
 * The quality asked of the video downloader: the best, up to 1080p, up to 720p (these three need
 * the video tools to join picture and sound), the sound alone ("audio", also through the video
 * tools), or the platform's ready-made single file ("ready", lower quality, no video tools needed).
 */
export type DownloadQuality = "best" | "1080p" | "720p" | "audio" | "ready";

export interface CaptureOptions {
  /** Use the researcher's signed-in browser session (needs the project's acknowledgement). */
  cookiesFromBrowser?: BrowserName;
  /** `project-default`: the project's automation setting (off unless enabled). */
  transcribe: boolean | "project-default";
  /** faster-whisper model (the worker's default when omitted). */
  transcribeModel?: string;
  /** Recorded on the stored recording as asset metadata `requestedQuality`. */
  quality?: DownloadQuality;
  /** For a post already in the project: add a new dated platform-metadata snapshot. */
  refreshIfExists?: boolean;
  /** Legal basis for this capture; default: the project's `consent.defaultLegalBasis['social-media']`. */
  legalBasis?: string;
}

export type CaptureStatus = "created" | "duplicate" | "refreshed" | "incomplete" | "failed" | "needs-review";

export interface CaptureOutcome {
  url: string;
  status: CaptureStatus;
  sourceId?: string;
  reason?: string;
  errorCode?: string;
  /** The optional tool that was missing (Task 48a catalogue id), with `TOOL_NOT_INSTALLED` or a transcript note. */
  tool?: string;
  /** The platform's own words for why it refused (from the worker, no link): shown beside `reason`. */
  platformReason?: string;
  /**
   * FR-665: the fetch failed, and the address as given held a user name, a password or a secret parameter that the
   * stored address does not keep; `reason` is followed by HELD_SECRET_NOTE. Never the removed text.
   */
  heldSecret?: true;
}

export interface LinkCaptureDeps {
  repo: Repo;
  worker: WorkerClient;
  /** The library index (an IndexHandle or `{ db }`), for duplicate lookups; without it the project's sources are read. */
  index?: { readonly db: IndexDb };
  /** Replaces the built-in profile capture for profile and playlist links handed to `captureUrl`. */
  captureProfile?: (projectId: string, url: string, opts: CaptureOptions) => Promise<CaptureOutcome>;
  /** Waits between rate-limited attempts of a profile run (default: a real timer). */
  sleep?: (ms: number) => Promise<void>;
}

/** How one post of a profile run is captured (the run already holds the audited capture decision). */
export interface ItemContext {
  /** The store decision's inputs the run already checked. */
  identifiable: boolean;
  legalBasis?: string;
  importBatchId: string;
  collectionIds: string[];
  /** Also download the post's comments (stored as a separate `platform-comments` original). */
  includeComments: boolean;
  metadataOnly: boolean;
  /** FR-1072: the project knew the post before the run. Only its source is completed: without one (deleted meanwhile) nothing is downloaded or created. */
  knownPost?: boolean;
  /** The run was ended from outside (Task 63 I3): a download that comes back then is discarded. */
  cancelled?: () => boolean;
  /** Aborted when the run is ended: the worker job in flight is asked to stop (N5). */
  signal?: AbortSignal;
}

/** How a queue or a run is ended from outside (Task 63 I3): asked between links and before every store. */
export interface CaptureControl {
  /** Stopped between links (a library move, R106): the rest is for the caller to run again. */
  shouldStop?: () => boolean;
  /** Ended for good (a lock, a close): a download that comes back is discarded, nothing more is stored. */
  cancelled?: () => boolean;
  /**
   * Aborted when the capture is ended: the worker job in flight is asked to stop (the worker client
   * sends the worker's cancel), so an ended capture frees the worker promptly (N5).
   */
  signal?: AbortSignal;
}

/** The shared machinery of link and profile capture (package-internal). */
export interface CaptureCore {
  repo: Repo;
  worker: WorkerClient;
  sleep: (ms: number) => Promise<void>;
  inLane<T>(p: Platform, fn: () => Promise<T>): Promise<T>;
  acknowledged(projectId: string): boolean;
  findExisting(projectId: string, platform: Platform, postId: string): Promise<string | undefined>;
  /** FR-1072: how the rest of a stored post is asked for; undefined when it was not saved in part (`savedInPart`). */
  savedInPart(projectId: string, sourceId: string, c: ClassifiedUrl, opts: CaptureOptions, metadataOnly: boolean): Promise<RestOfPost | undefined>;
  /** Re-evaluates `capture` (no allow audited); false after an audited deny. */
  stillAllowed(projectId: string, platform: Platform): Promise<boolean>;
  readJson(path: string, encrypted: boolean, projectId: string): Promise<unknown>;
  writeJson(work: string, name: string, data: unknown, projectId: string, encrypted: boolean): Promise<string>;
  makeWork(): Promise<{ work: string; done: () => Promise<void> }>;
  /** A post's details as the project's rule for places lets them be stored (FR-1034). */
  placeAllowed(projectId: string, details: Record<string, unknown>, store: { identifiable: boolean; legalBasis?: string | undefined }): Promise<{ details: Record<string, unknown>; hasLocation: boolean }>;
  /** One post's full platform metadata (metadata-only download), stripped; undefined when it cannot be read (`refused` is told why). */
  fetchMetadata(projectId: string, c: ClassifiedUrl, opts: CaptureOptions, signal?: AbortSignal, refused?: (code: string) => void): Promise<Record<string, unknown> | undefined>;
  captureItem(projectId: string, url: string, c: ClassifiedUrl, opts: CaptureOptions, item: ItemContext): Promise<CaptureOutcome>;
}

/** The address and the options that bring what is missing of a post beside what its source holds (`savedInPart`). */
export interface RestOfPost {
  c: ClassifiedUrl;
  opts: CaptureOptions;
}

export interface TranscribeSourceResult {
  sourceId: string;
  /** Library-relative folder of the source. */
  folder: string;
  /** Library-relative paths of the stored transcript files. */
  files: string[];
  flaggedSegments: number;
}

/** The source has no video or audio original to transcribe. */
export class NoMediaError extends Error {
  override name = "NoMediaError";
  constructor(readonly sourceId: string) {
    super("This source has no video or audio file to transcribe.");
  }
}

export interface LinkCapture {
  /** Transcribes a video or audio source already in the project and stores the transcript with it. */
  transcribeSource(projectId: string, sourceId: string, opts?: { model?: string; language?: string }): Promise<TranscribeSourceResult>;
  captureUrl(projectId: string, url: string, opts: CaptureOptions): Promise<CaptureOutcome>;
  /** A whole profile, channel or playlist (profile-capture.ts). */
  captureProfile(
    projectId: string,
    profileUrl: string,
    opts: ProfileCaptureOptions,
    onProgress?: (done: number, total: number, outcome: CaptureOutcome) => void,
    /**
     * Ended from outside: CaptureCancelledError at the next check, nothing more stored. `hooks` let a
     * download run journal each video, pause, stop and wait (profile-capture.ts `RunHooks`); `listStop`, the run's own
     * Stop, ends a listing at once and the run stopped (Ruling R837 (4)).
     */
    control?: Pick<CaptureControl, "cancelled" | "signal"> & { hooks?: RunHooks; listStop?: AbortSignal },
  ): Promise<ProfileCaptureReport>;
  /** One listing of a profile, channel or playlist (metadata only, no waits): what a capture would take. */
  listProfile(projectId: string, url: string, opts: ProfileCaptureOptions, signal?: AbortSignal): Promise<ProfileListing>;
  /** One link at a time, in order; `onProgress(done, total, outcome)` after each. */
  captureUrls(
    projectId: string,
    urls: string[],
    opts: CaptureOptions,
    onProgress?: (done: number, total: number, outcome: CaptureOutcome) => void,
    /**
     * `shouldStop` and `cancelled` are asked before each link; when true the queue stops there (the
     * outcomes so far are returned). `cancelled` is also asked when a download comes back and before
     * anything is stored: the link is then CANCELLED and nothing of it is stored.
     */
    control?: CaptureControl,
  ): Promise<CaptureOutcome[]>;
}

const VIDEO_EXT = new Set(["mp4", "webm", "mkv", "mov", "m4v", "flv", "avi", "3gp"]);
const AUDIO_EXT = new Set(["m4a", "mp3", "opus", "ogg", "oga", "wav", "flac", "aac"]);
const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "webp", "gif", "heic", "avif"]);
const CAPTION_EXT = new Set(["vtt", "srt", "ttml", "ass", "lrc", "srv1", "srv2", "srv3", "json3"]);

const extOf = (p: string) => extname(p).slice(1).toLowerCase();
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function toolFor(c: ClassifiedUrl): CaptureTool {
  if (c.platform === "instagram" && (c.kind === "post" || c.kind === "story-highlight")) return "gallery-dl";
  if (c.platform === "tiktok" && c.kind === "carousel") return "gallery-dl";
  // Instagram's share links, by what they say they lead to: a reel goes where reels go, a post or a highlight to the
  // picture tool, which alone reads a shared highlight (FR-1031).
  if (c.platform === "instagram" && c.kind === "unknown" && /^\/(share\/(?!(reels?|tv)\/)|s\/)/.test(new URL(c.canonicalUrl).pathname)) return "gallery-dl";
  return "yt-dlp";
}

/** The address of its own that a TikTok picture post has, which only the picture tool reads; undefined for anything else (FR-1027). */
function picturePost(address: unknown): ClassifiedUrl | undefined {
  const c = classifyUrl(String(address).replace("/video/", "/photo/").replace("/@/", "/@_/"));
  return c.platform === "tiktok" && c.kind === "carousel" ? c : undefined;
}

/** One Instagram story, by an address of a kind that `toolFor` gives to the picture tool; undefined for anything else (FR-1026). */
function pictureStory(c: ClassifiedUrl): ClassifiedUrl | undefined {
  return storyNumber(c) ? { ...c, kind: "story-highlight" } : undefined;
}

/**
 * FR-1120: of a TikTok picture post an earlier version stored only the song, without a mark. The sound alone does not tell
 * (it may have been asked for): the post's own address does, or the details, which say that the platform offered no
 * picture, to a capture that did not ask for the sound alone.
 */
function songOfPictures(sf: SourceFile, c: ClassifiedUrl): boolean {
  const { identifiers, provenance } = sf.source;
  const media = originalsOfPost(sf).filter((a) => ["audio", "video", "image"].includes(a.kind));
  if (identifiers.platform !== "tiktok" || provenance.captureMethod !== "downloader") return false;
  if (!media.length || media.some((a) => a.kind !== "audio" || a.metadata?.requestedQuality === "audio")) return false;
  const said = provenance.platformSnapshot;
  return c.kind === "carousel" || (isRecord(said) && (said.vcodec === "none" || said.resolution === "audio only"));
}

/** Of a post with several parts the video tool writes details of every part and of the post itself: the post's are the ones to read (FR-1030). */
function detailsOfPost(details: Array<Record<string, unknown> | undefined>, c: ClassifiedUrl): Record<string, unknown> | undefined {
  return details.find((d) => d && d.id === c.postId) ?? details.find((d) => d?._type === "playlist") ?? details[0];
}

/** The name the platform gives a caption track (`<id>.<track>.vtt`). */
function captionTrack(file: string): string {
  const parts = basename(file).split(".");
  return parts.length >= 3 ? parts[parts.length - 2]! : "";
}

/**
 * The language in a caption track's name: with its script and region, else its first part alone. `en-orig` is YouTube's
 * automatic caption in the language that is spoken, `en-eEY6OEpapPo` an author's second English track (FR-1025).
 */
function captionLang(track: string): string {
  return /^[A-Za-z]{2,3}(-[A-Za-z]{4})?(-([A-Za-z]{2}|\d{3}))?$/.test(track.replace(/-orig$/, "")) ? track.replace(/-orig$/, "") : (/^[A-Za-z]{2,3}(?=-)/.exec(track)?.[0] ?? "und");
}

/** The `consent.defaultLegalBasis` category link capture uses. */
const LEGAL_CATEGORY = "social-media";
const REVIEW_NOTE = "Some details could not be confirmed, so the source is in the review queue.";
const COMMENTS_UNSUPPORTED_NOTE = "Comments cannot be saved for this kind of post, so none were saved.";

/**
 * FR-840 (CM6): said of an Instagram video whose count is larger than the comments that came; the count may include
 * replies, which are never fetched. `sent`: the rows of Instagram's one answer; `saved`: those of them the app can read;
 * `reported`: Instagram's own count (`comment_count`, which the worker keeps). Nothing is said without a count, when no
 * fewer came than Instagram counts, or when none was saved. comment-completeness.ts answers another question (whether a
 * thread is whole) and stays "uncertain" here; this only says that something Instagram counts was not saved.
 */
function partlySavedNote(sent: number, saved: number, reported: unknown): string | undefined {
  if (typeof reported !== "number" || reported <= sent || saved === 0) return undefined;
  return `${saved.toLocaleString("en-US")} of ${reported.toLocaleString("en-US")} comments were saved: Instagram sends only the first part of a post's comments.`;
}

function failed(url: string, code: string, reason = plainReason(code)): CaptureOutcome {
  return { url, status: "failed", errorCode: code, reason };
}

/** A worker failure as an outcome; a missing tool is named, with how to get it (R126); the platform's own reason is kept. */
function workerFailed(url: string, err: WorkerJobError): CaptureOutcome {
  const why = err.platformReason ? { platformReason: err.platformReason } : {};
  if (err instanceof WorkerToolError && err.code === "TOOL_NOT_INSTALLED") return { ...failed(url, err.code, toolMissingReason(err.tool)), tool: err.tool, ...why };
  return { ...failed(url, err.code), ...why };
}

/** One set of per-platform lanes per open library (repo), whichever queue or capture uses it (R116). */
const libraryLanes = new WeakMap<Repo, Map<Platform, Promise<unknown>>>();
function lanesFor(repo: Repo): Map<Platform, Promise<unknown>> {
  let lanes = libraryLanes.get(repo);
  if (!lanes) libraryLanes.set(repo, (lanes = new Map()));
  return lanes;
}

export function createLinkCapture(deps: LinkCaptureDeps): LinkCapture {
  const { repo, worker } = deps;
  // FR-969: work before and between stores is outside the repository's write queue.
  // Look up the calling session here, not when this downloader was constructed.
  function checkOpen() {
    const lib = repoLibrary(repo);
    if (isClosed(lib) || closingSignal(lib)?.aborted) throw new LibraryClosedError();
  }
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  /** Per-platform queue, shared by every capture of this library: captures against one platform never overlap (R116). */
  const lanes = lanesFor(repo);
  const inLane = <T>(p: Platform, fn: () => Promise<T>): Promise<T> => {
    const prev = lanes.get(p) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    lanes.set(p, next.catch(() => {}));
    return next;
  };

  const acknowledged = (projectId: string) => !!repo.getProject(projectId).captureAcknowledgements?.cookies;

  async function findExisting(projectId: string, platform: Platform, postId: string): Promise<string | undefined> {
    const ids = new Set(repo.listSourceIds(projectId));
    if (deps.index) {
      try {
        const db = deps.index.db;
        const hit = findSourceBy(db, { platform, postId }).find((r) => r.projectId === projectId && ids.has(r.id));
        if (hit) return hit.id;
        // A miss is final only when the index is current for this project: its recorded change stamp
        // is the project's stamp now, and every source has its content (not only manifest rows) indexed.
        if (await indexCurrent(db, projectId, ids)) return undefined;
      } catch {
        // index unusable: fall back to the files
      }
    }
    // No index: read the project's sources (an encrypted project is unlocked here, since the policy
    // check above already required its key).
    for (const id of ids) {
      try {
        const sf = await repo.getSource(projectId, id);
        if (sf.source.identifiers.platform === platform && sf.source.identifiers.platformPostId === postId) return id;
      } catch (err) {
        // FR-700: a lock is "locked", never "not a match": the post would be taken as new and downloaded again (R404).
        if (isLockedRefusal(err)) throw new ProjectLockedError(projectId);
        // unreadable source: not a match
      }
    }
    return undefined;
  }

  async function indexCurrent(db: IndexDb, projectId: string, ids: Set<string>): Promise<boolean> {
    const recorded = getMeta(db, "projectStamps");
    if (!recorded) return false;
    const stamp = (JSON.parse(recorded) as Record<string, unknown>)[projectId];
    if (JSON.stringify(stamp) !== JSON.stringify(await projectStampNow(repo, projectId))) return false;
    const indexed = new Set(
      (db.prepare("SELECT id FROM v_sources WHERE project_id = ? AND locked = 0").all(projectId) as Array<{ id: string }>).map((r) => r.id),
    );
    for (const id of ids) if (!indexed.has(id)) return false;
    return true;
  }

  /**
   * A JSON file the worker wrote in the work folder; undefined when it is not there or is not JSON. FR-700: a lock (before
   * or during the read) is the project's locked error, never "nothing" (which would say "nothing was saved"); any other
   * failure is thrown as it is.
   */
  async function readAny(path: string, encrypted: boolean, projectId: string): Promise<unknown> {
    let raw: Buffer;
    try {
      raw = await fsp.readFile(path);
      if (encrypted) {
        const k = projectDataKey(repo, projectId)!;
        raw = await decryptBytes((id) => (id === k.keyId ? k.key : undefined), raw);
      }
    } catch (err) {
      if (isLockedRefusal(err)) throw new ProjectLockedError(projectId);
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw err;
    }
    try {
      return JSON.parse(raw.toString("utf8")) as unknown;
    } catch {
      return undefined; // not JSON
    }
  }

  async function readJson(path: string, encrypted: boolean, projectId: string): Promise<Record<string, unknown> | undefined> {
    const v = await readAny(path, encrypted, projectId);
    return isRecord(v) ? v : undefined;
  }

  async function stillAllowed(projectId: string, platform: Platform): Promise<boolean> {
    try {
      await authorizeProcessing(repo, projectId, { action: "capture", capture: { method: "downloader", platform } }, { op: "capture.recheck" });
      return true;
    } catch (err) {
      if (err instanceof PolicyDeniedError) return false;
      throw err;
    }
  }

  /** A private work folder `<Library>/.tmp/capture-<id>/` (0700), swept if the process dies. */
  async function makeWork(): Promise<{ work: string; done: () => Promise<void> }> {
    const root = repoLibrary(repo).root;
    const name = `capture-${randomUUID()}`;
    const work = join(root, ".tmp", name);
    checkOpen();
    activeTemp.add(name);
    try {
      await makeInside(root, join(root, ".tmp"));
      checkOpen();
      await fsp.mkdir(work, { mode: 0o700 });
      if (process.platform !== "win32") await fsp.chmod(work, 0o700);
    } catch (err) {
      activeTemp.delete(name);
      throw err;
    }
    return {
      work,
      done: async () => {
        await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
        activeTemp.delete(name);
      },
    };
  }

  /** Writes the stripped snapshot next to the downloads (encrypted like them) for storing as an original. */
  async function writeSnapshot(work: string, name: string, data: unknown, projectId: string, encrypted: boolean): Promise<string> {
    const path = join(work, name);
    const json = JSON.stringify(data, null, 2);
    let bytes: Buffer | string = json;
    if (encrypted) {
      const k = projectDataKey(repo, projectId)!;
      bytes = await encryptBytes(k.key, k.keyId, json);
    }
    checkOpen();
    await fsp.writeFile(path, bytes, { mode: 0o600 });
    return path;
  }

  async function download(projectId: string, c: ClassifiedUrl, opts: CaptureOptions, work: string, metadataOnly: boolean, comments = false, signal?: AbortSignal): Promise<JobResult> {
    const tool = toolFor(c);
    checkOpen();
    return worker.submit(projectId, {
      type: "capture.download",
      input: c.canonicalUrl,
      output: work,
      ...(signal ? { signal } : {}),
      params: {
        tool,
        ...(opts.cookiesFromBrowser ? { cookiesFromBrowser: opts.cookiesFromBrowser } : {}),
        ...(opts.quality && tool === "yt-dlp" ? { quality: opts.quality } : {}),
        ...(metadataOnly ? { metadataOnly: true } : {}),
        ...(comments ? { includeComments: true } : {}),
      },
    });
  }

  /**
   * FR-1034: a post's details as they may be stored now. The place of a post is treated as a photo's is, by the same
   * decision: it is kept (and the store says so, `hasLocation`) where the project would take a photo with a place, sealed
   * in an encrypted project or with the rule "keep". Elsewhere it is taken out, and the post is stored all the same.
   */
  async function placeAllowed(projectId: string, details: Record<string, unknown>, store: { identifiable: boolean; legalBasis?: string | undefined }): Promise<{ details: Record<string, unknown>; hasLocation: boolean }> {
    if (!hasPlace(details)) return { details, hasLocation: false };
    const refused = await wouldRefuse(repo, projectId, [
      { action: "store", store: { identifiable: store.identifiable, hasLocation: true, ...(store.legalBasis ? { legalBasis: store.legalBasis } : {}) } },
    ]);
    return refused ? { details: withoutPlace(details), hasLocation: false } : { details, hasLocation: true };
  }

  /**
   * FR-1072: whether a stored post was saved in part, and how the rest is asked for: of the tool that brought what is there,
   * in the quality it was asked for then, so that the same files come and are known. Undefined for a whole post, for a
   * capture that wants the details only, and when every file that was saved was destroyed: that is final.
   */
  async function savedInPart(projectId: string, sourceId: string, c: ClassifiedUrl, opts: CaptureOptions, metadataOnly: boolean): Promise<RestOfPost | undefined> {
    if (metadataOnly) return undefined;
    let sf: SourceFile;
    try {
      sf = await repo.getSource(projectId, sourceId);
    } catch (err) {
      if (isLockedRefusal(err)) throw new ProjectLockedError(projectId);
      return undefined; // unreadable: nothing can be added to it
    }
    const songOnly = songOfPictures(sf, c);
    if (sf.source.availability.status !== "incomplete" && !(songOnly && opts.quality !== "audio")) return undefined;
    const originals = originalsOfPost(sf);
    const media = originals.filter((a) => a.kind !== "platform-metadata" && a.kind !== "thumbnail");
    if (media.length && media.every((a) => a.status === "destroyed")) return undefined;
    const { provenance } = sf.source;
    const given = classifyUrl(provenance.originalUrl ?? "");
    const pictureTool = songOnly || provenance.tool?.name === "gallery-dl";
    if (pictureTool && toolFor(c) !== "gallery-dl") {
      const own = [picturePost(c.canonicalUrl), pictureStory(c), given].find((x) => x && leadsToOnePost(x) && toolFor(x) === "gallery-dl");
      return own && { c: own, opts };
    }
    if (pictureTool) return { c, opts };
    const recording = originals.find((a) => a.kind === "video" || a.kind === "audio");
    const { quality: _asked, ...rest } = opts;
    const before = recording?.metadata?.requestedQuality as DownloadQuality | undefined;
    return {
      // Instagram's /p/ and /reel/ lead to one post, by two tools that bring its videos in different files.
      c: c.platform === "instagram" && toolFor(c) !== "yt-dlp" && leadsToOnePost(given) && toolFor(given) === "yt-dlp" ? given : c,
      opts: recording ? { ...rest, ...(before ? { quality: before } : {}) } : opts,
    };
  }

  /** `info` is already stripped, its place kept or taken out by the project's rule (`hasLocation`: it holds one). */
  async function refresh(projectId: string, sourceId: string, info: Record<string, unknown>, hasLocation: boolean, work: string, encrypted: boolean): Promise<void> {
    const at = repoClock(repo)(); // the repository's clock, one reading for the stored instant and the label (FR-807)
    const stamp = eventStamp(at); // in UTC, saying so (FR-807, decision 37 c)
    const path = await writeSnapshot(work, "refresh.platform-metadata.json", info, projectId, encrypted);
    const file = {
      fromPath: path,
      kind: "platform-metadata",
      ext: "json",
      label: `platform-metadata ${stamp}`,
      ...(encrypted ? { fromEncrypted: true } : {}),
      metadata: { capturedAt: at.toISOString() },
    };
    await (hasLocation ? addLocatedDetails(repo, projectId, sourceId, file) : repo.addOriginalAsset(projectId, sourceId, file));
  }

  /**
   * FR-1072: stores what came of a post that its source has in part. The files go in first, in one change; the mark goes
   * after them and only when the post is whole, so whatever cuts this short leaves a source that is asked for again. (A
   * source without the mark, FR-1120, gets it before its first pictures.) `failed`: nothing was stored.
   */
  async function addRest(
    projectId: string,
    sourceId: string,
    p: { files: PostFiles["files"]; details: Record<string, unknown>; at: string; work: string; encrypted: boolean; incomplete: string | undefined; keepDetails: boolean; cancelled: () => boolean },
  ): Promise<{ sf: SourceFile; added: Asset[]; incomplete: string | undefined } | { failed: string }> {
    try {
      const before = (await repo.getSource(projectId, sourceId)).source;
      // The place by the project's rule as it is now: the download can have taken long.
      const { details, hasLocation } = await placeAllowed(projectId, p.details, { identifiable: before.provenance.identifiable, legalBasis: before.provenance.legal.basis });
      const fromPath = await writeSnapshot(p.work, "rest.platform-metadata.json", details, projectId, p.encrypted);
      const mark = (code: string) => ({ status: "incomplete" as const, reason: incompleteReason(code), firstNoticedAt: p.at });
      if (p.cancelled()) return { failed: "CANCELLED" };
      if (p.incomplete && before.availability.status === "available" && p.files.some((f) => f.kind === "image" || f.kind === "video")) {
        await repo.updateSource(projectId, sourceId, { availability: mark(p.incomplete) });
        if (p.cancelled()) return { failed: "CANCELLED" };
      }
      const { added, unsure } = await addMissingFiles(repo, projectId, sourceId, {
        files: p.files,
        details: { fromPath, kind: "platform-metadata", ext: "json", label: `platform-metadata ${eventStamp(p.at)}`, ...(p.encrypted ? { fromEncrypted: true } : {}), metadata: { capturedAt: p.at } },
        hasLocation,
        whole: !p.incomplete,
        keepDetails: p.keepDetails,
      });
      await dropStoredCopies({ root: repoLibrary(repo).root, projectId, work: p.work, paths: [fromPath] });
      const incomplete = p.incomplete ?? (unsure ? "MEDIA_MISSING" : undefined);
      const sf = await repo.getSource(projectId, sourceId);
      if (incomplete || sf.source.availability.status !== "incomplete") return { sf, added, incomplete };
      return { sf: await repo.updateSource(projectId, sourceId, { availability: { status: "available" } }), added, incomplete };
    } catch (err) {
      // Deleted while it downloaded: it is not brought back.
      if (!repo.listSourceIds(projectId).includes(sourceId)) return { failed: "CAPTURE_FAILED" };
      throw err;
    }
  }

  /**
   * Runs the transcription of one media original and stores the transcript (.vtt and segments.json)
   * as derived assets. Throws what the worker client throws (PolicyDeniedError, WorkerJobError ...).
   */
  async function runTranscription(
    projectId: string,
    sf: SourceFile,
    media: Asset,
    params: { model?: string | undefined; language?: string | undefined },
    work: string,
    triggeredBy: string,
  ): Promise<{ files: string[]; flaggedSegments: number }> {
    const lib = repoLibrary(repo);
    const root = lib.root;
    const signal = closingSignal(lib);
    checkOpen();
    const r = await worker.submit(projectId, {
      type: "audio.transcribe",
      ...(signal ? { signal } : {}),
      input: media.linked ? media.linked.absolutePath : join(root, ...media.path.split("/")),
      inputEncrypted: media.encrypted,
      // A file linked in place is recorded as its asset, never by its path (R379, R400 a).
      ...(media.linked ? { inputAsset: { sourceId: sf.source.id, assetId: media.id } } : {}),
      output: join(work, "transcript"),
      // The shared default (R158) when none is named, never the worker's own.
      params: { model: params.model ?? DEFAULT_SPEECH_MODEL, ...(params.language && params.language !== "auto" ? { language: params.language } : {}) },
      entity: { type: "asset", id: media.id },
    });
    checkOpen();
    const stored = await storeTranscript(repo, projectId, sf.source.id, media, r, params, triggeredBy);
    // FR-837 (Ruling B): the transcript's files, once stored, leave the work folder at once.
    await dropStoredCopies({ root, projectId, work, paths: r.files });
    return stored;
  }

  async function transcribe(projectId: string, sf: SourceFile, media: Asset, opts: CaptureOptions, work: string): Promise<{ note: string; tool?: string } | undefined> {
    try {
      await runTranscription(projectId, sf, media, { model: opts.transcribeModel }, work, "capture");
    } catch (err) {
      if (err instanceof PolicyDeniedError) return { note: "The source was saved, but this project does not allow transcription." };
      if (err instanceof WorkerUnavailableError) return { note: "The source was saved, but the transcript could not be made because the media helper is not running." };
      // The speech model is missing (R126): named, with how to get it.
      if (err instanceof WorkerToolError && err.code === "TOOL_NOT_INSTALLED") return { note: transcriptToolMissingNote(err.tool), tool: err.tool };
      if (err instanceof WorkerJobError) return { note: "The source was saved, but the transcript could not be made." };
      return { note: "The source was saved, but the transcript could not be stored." };
    }
    return undefined;
  }

  /** The transcript of a source already in the project (spec 5.2): work folder private (0700) and removed afterwards. */
  async function transcribeSource(
    projectId: string,
    sourceId: string,
    opts: { model?: string; language?: string } = {},
  ): Promise<TranscribeSourceResult> {
    const sf = await repo.getSource(projectId, sourceId);
    const media = sf.assets.find((a) => a.role === "original" && (a.kind === "video" || a.kind === "audio"));
    if (!media) throw new NoMediaError(sourceId);
    const { work, done } = await makeWork();
    try {
      const r = await runTranscription(projectId, sf, media, opts, work, "cli");
      return { sourceId, folder: sf.source.folder, ...r };
    } finally {
      await done();
    }
  }

  async function captureOne(
    projectId: string,
    url: string,
    c: ClassifiedUrl,
    opts: CaptureOptions,
    item?: ItemContext,
    control?: CaptureControl,
    decided: Pick<ItemContext, "identifiable" | "legalBasis"> | undefined = item,
    /** The tool for `c` is settled: the rest of a post saved in part is asked for by this very address. */
    settled = false,
  ): Promise<CaptureOutcome> {
    const platform = c.platform;
    /** Ended from outside (a lock, a close): checked when the download comes back and before each store. */
    const cancelled = () => !!(control?.cancelled?.() || item?.cancelled?.());
    const cookies = !!opts.cookiesFromBrowser;
    let identifiable: boolean;
    let legalBasis: string | undefined;
    if (decided) {
      // A profile run, or the second tool for one link: its one audited capture decision and the store checks are already made.
      ({ identifiable, legalBasis } = decided);
    } else {
      // 2. Policy before anything is downloaded. The capture decision is audited here, once, whatever
      //    happens next (a deny is thrown); storing the result does not evaluate `capture` again.
      await authorizeProcessing(
        repo,
        projectId,
        { action: "capture", capture: { method: "downloader", platform } },
        { op: "capture.link", auditAllow: { details: { platform, cookies } } },
      );
      const policy = await projectPolicy(repo, projectId);
      identifiable = policy?.identifiability.containsIdentifiable ?? true;
      legalBasis = captureBasis(opts.legalBasis) ?? captureBasis(policy?.consent.defaultLegalBasis?.[LEGAL_CATEGORY]);
      try {
        await authorizeProcessing(
          repo,
          projectId,
          { action: "store", store: { identifiable, hasLocation: false, ...(legalBasis ? { legalBasis } : {}) } },
          { op: "capture.link" },
        );
      } catch (err) {
        if (err instanceof PolicyDeniedError && identifiable && policy?.consent.requireLegalBasis && !legalBasis) {
          return failed(url, "LEGAL_BASIS_REQUIRED");
        }
        throw err;
      }
    }

    // 4. Known post id: duplicates are found before downloading.
    let existing = c.postId ? await findExisting(projectId, platform, c.postId) : undefined;
    /** FR-1072: the post is there, saved in part: it is downloaded again, and what is missing is added to its source. */
    let rest = existing ? await savedInPart(projectId, existing, c, opts, item?.metadataOnly === true) : undefined;
    if (existing && !rest && !opts.refreshIfExists) return { url, status: "duplicate", sourceId: existing };
    if (!existing && item?.knownPost) return failed(url, "CAPTURE_FAILED");

    /**
     * The same link once more, by another address: what it leads to is a picture post of TikTok (by the post's own address,
     * FR-1027) or a picture story, so the picture tool is asked; or the rest of a post is asked of the tool that brought the first part.
     */
    const by = (post: ClassifiedUrl, o = opts) => captureOne(projectId, url, post, o, item, control, { identifiable, ...(legalBasis ? { legalBasis } : {}) }, true);
    const withPictureTool = (post: ClassifiedUrl) => by(post);
    if (rest) {
      if (rest.c !== c && !settled) return by(rest.c, rest.opts);
      opts = rest.opts;
    }

    const root = repoLibrary(repo).root;
    const { work, done } = await makeWork();
    try {
      // 5. Download. The raw tool output (info JSON with request headers) stays in this folder until its stripped form is made (FR-848).
      let result: JobResult;
      try {
        result = await download(projectId, c, opts, work, (!!existing && !rest) || !!item?.metadataOnly, !existing && !!item?.includeComments, control?.signal ?? item?.signal);
      } catch (err) {
        if (err instanceof WorkerJobError) {
          // A short link to a picture post: the video tool names the post's address, and stops.
          const post = picturePost(/Unsupported URL: (\S+)/.exec(err.detail ?? "")?.[1]);
          return post && toolFor(c) === "yt-dlp" ? await withPictureTool(post) : workerFailed(url, err);
        }
        if (err instanceof WorkerUnavailableError) return failed(url, "WORKER_UNAVAILABLE");
        throw err;
      }
      // Ended while it downloaded: the result is discarded (the work folder goes in `done`).
      if (cancelled()) return failed(url, "CANCELLED");
      const meta = result.meta;
      const files = (Array.isArray(meta.files) ? meta.files : []).filter((f): f is string => typeof f === "string");
      const infoFiles = (Array.isArray(meta.infoJson) ? meta.infoJson : []).filter((f): f is string => typeof f === "string").sort();
      const partialCode = meta.partial === true ? (typeof meta.errorCode === "string" ? meta.errorCode : "EXTRACTOR_ERROR") : undefined;
      const toolName = typeof meta.tool === "string" ? meta.tool : toolFor(c);
      const toolVersion = typeof meta.toolVersion === "string" && meta.toolVersion ? meta.toolVersion : "unknown";
      const tool = (toolName === "gallery-dl" ? "gallery-dl" : "yt-dlp") as CaptureTool;
      const details = await Promise.all(infoFiles.map((f) => readJson(f, result.encrypted, projectId)));
      if (tool === "gallery-dl") {
        // The pictures of a post as the post shows them, each with its details beside it; kept are those of the first (FR-1036).
        const places = new Map(details.map((d, i) => [infoFiles[i]!, placeInPost(d)]));
        const placeOf = (file: string) => places.get(`${file}.json`) ?? Number.MAX_SAFE_INTEGER;
        files.sort((a, b) => placeOf(a) - placeOf(b));
        details.sort((a, b) => placeInPost(a) - placeInPost(b));
      }
      const raw = detailsOfPost(details, c);
      // A short link of TikTok's that leads to a whole profile, or to a sound: no post (FR-1026).
      if (tool === "yt-dlp" && platform === "tiktok" && raw?._type === "playlist") return failed(url, "UNSUPPORTED_URL");
      // FR-848: the raw info has been read for the last time (into memory); every info file leaves the work folder now,
      // read or not, and whether it could be read or not.
      await dropStoredCopies({ root, projectId, work, paths: infoFiles });
      // Only the stripped form ever leaves the work folder, without the place where the project's rule asks for that.
      const { details: stored, hasLocation } = await placeAllowed(projectId, stripSnapshot(raw ?? {}, { localPrefixes: [root] }), { identifiable, legalBasis });
      const snap = verificationSnapshot(stored, c, tool);

      const known = existing !== undefined;
      // The post's own id is known only now: a short link names none, and a private reel's long link or a paid film's (its
      // trailer comes) names another than the one that is stored; a highlight comes back under its number in
      // letters, and an earlier version stored a story under its letters. The duplicate check again, for all of them (FR-1030).
      const returned = typeof snap.id === "string" || typeof snap.id === "number" ? String(snap.id) : undefined;
      for (const id of new Set([c.postId, returned, typeof raw?.id === "string" ? raw.id : undefined])) if (!existing && id) existing = await findExisting(projectId, platform, id);
      // Known only now: a post saved in part whose rest the other tool brings, or this download already has.
      if (existing && !rest && !known && (rest = await savedInPart(projectId, existing, c, opts, item?.metadataOnly === true)) && (rest.c !== c || rest.opts.quality !== opts.quality) && !settled) {
        await dropStoredCopies({ root, projectId, work, paths: files });
        return await by(rest.c, rest.opts);
      }
      if (existing && !rest) {
        if (!opts.refreshIfExists) return { url, status: "duplicate", sourceId: existing };
        if (!raw) return failed(url, partialCode ?? "NOTHING_SAVED");
        if (!(await stillAllowed(projectId, platform))) return failed(url, "POLICY_CHANGED");
        if (cancelled()) return failed(url, "CANCELLED");
        await refresh(projectId, existing, stored, hasLocation, work, result.encrypted);
        return { url, status: "refreshed", sourceId: existing };
      }
      // Behind a `/video/` address, of a picture post TikTok gives the video tool only the music. Nothing of it is kept, also
      // when the picture tool fails: a source without the pictures would stand in the way of the whole post later.
      const kinds = files.map(extOf);
      if (tool === "yt-dlp" && opts.quality !== "audio" && kinds.some((x) => AUDIO_EXT.has(x)) && !kinds.some((x) => VIDEO_EXT.has(x))) {
        const post = picturePost(raw?.webpage_url) ?? picturePost(c.canonicalUrl);
        if (post) {
          await dropStoredCopies({ root, projectId, work, paths: files });
          return await withPictureTool(post);
        }
      }
      if (!raw && files.length === 0) {
        // A story that is a picture gives the video tool nothing, and no error.
        const story = tool === "yt-dlp" && !partialCode ? pictureStory(c) : undefined;
        return story ? await withPictureTool(story) : failed(url, partialCode ?? "NOTHING_SAVED");
      }

      // Without the post's details nothing of a stored source is changed, as in a refresh.
      if (existing && !raw) return failed(url, partialCode ?? "NOTHING_SAVED");

      // 6. Draft, evidence, verification.
      const at = repoClock(repo)().toISOString();
      const { draft, evidence } = buildDraft(snap, stored, c, tool, at);
      const report = verifyDraft(draft, evidence, { platformSnapshot: snap });

      const media: string[] = [];
      const thumbs: string[] = [];
      const captions: string[] = [];
      /** FR-848: the downloads the capture stores as nothing (removed before the store, call B below). */
      const others: string[] = [];
      for (const f of files) {
        const ext = extOf(f);
        if (CAPTION_EXT.has(ext)) captions.push(f);
        else if (VIDEO_EXT.has(ext) || AUDIO_EXT.has(ext)) media.push(f);
        else if (IMAGE_EXT.has(ext)) (tool === "yt-dlp" ? thumbs : media).push(f);
        else others.push(f);
      }
      const enc = result.encrypted ? { encrypted: true } : {};
      // The quality asked for is recorded with the recording itself (only when it was asked of the downloader).
      const asked = opts.quality && toolFor(c) === "yt-dlp" ? opts.quality : undefined;
      /** That, and beside it the height the saved video really has: from the details of the same name. */
      const qualityOf = (path: string) => {
        const height = VIDEO_EXT.has(extOf(path)) ? details.find((d) => d && basename(path, extname(path)) === d.id)?.height : undefined;
        const facts = { ...(asked ? { requestedQuality: asked } : {}), ...(Number.isInteger(height) && Number(height) > 0 ? { savedHeight: Number(height) } : {}) };
        return (VIDEO_EXT.has(extOf(path)) || AUDIO_EXT.has(extOf(path))) && Object.keys(facts).length ? { metadata: facts } : {};
      };
      const inputs: SourceInputFile[] = [
        ...media.map((path) => ({ path, role: "original" as const, handling: "copy" as const, ...qualityOf(path), ...enc })),
        ...thumbs.map((path) => ({ path, role: "original" as const, handling: "copy" as const, kind: "thumbnail", ...enc })),
      ];
      if (raw) {
        const path = await writeSnapshot(work, "snapshot.platform-metadata.json", stored, projectId, result.encrypted);
        inputs.push({ path, role: "original", handling: "copy", kind: "platform-metadata", metadata: { capturedAt: at }, ...enc });
      }
      // Comments (third-party personal data): stripped like the snapshot, a separate original.
      const commentFiles = (Array.isArray(meta.comments) ? meta.comments : []).filter((f): f is string => typeof f === "string").sort();
      /** Asked for in this run and fetched by the video downloader. */
      const videoComments = item?.includeComments === true && toolFor(c) === "yt-dlp" && toolName === "yt-dlp";
      let partlySaved: string | undefined;
      for (const [i, f] of commentFiles.entries()) {
        const list = await readAny(f, result.encrypted, projectId);
        if (!Array.isArray(list)) continue;
        const rows = stripSnapshot(list, { localPrefixes: [root] });
        // FR-840: one info file and one list only (a post of several parts repeats its count in each part).
        if (videoComments && platform === "instagram" && infoFiles.length === 1 && commentFiles.length === 1) {
          partlySaved = partlySavedNote(list.length, parseSavedComments(rows).length, raw?.comment_count);
        }
        const path = await writeSnapshot(work, `comments-${i}.platform-comments.json`, rows, projectId, result.encrypted);
        inputs.push({
          path, role: "original", handling: "copy", kind: "platform-comments", metadata: { capturedAt: at }, ...enc,
          ...(videoComments ? { [freshComments]: true } : {}),
        });
      }
      // FR-1166: subtitles that arrive with nothing else have no file to name as their origin. They are then the raw files of
      // this source: its provenance names them as it names any other, and they are on the list of raw data that is due.
      if (!inputs.length) {
        for (const path of captions.splice(0).sort()) {
          inputs.push({ path, role: "original", handling: "copy", kind: "platform-captions", metadata: { capturedAt: at }, [pageLabel]: `platform-captions - ${captionTrack(path) || "und"}`, ...enc });
        }
      }
      // FR-848: the raw comment lists (their stripped forms are written) and the downloaded files nothing stores leave
      // before the source exists. A path that is also an input or a caption is never handed in.
      const keep = new Set([...inputs.map((f) => resolve(f.path)), ...captions.map((f) => resolve(f))]);
      await dropStoredCopies({ root, projectId, work, paths: [...commentFiles, ...others].filter((f) => !keep.has(resolve(f))) });
      // Asked for the browser's sign-in, and nothing in the tool's lines shows that it was not used (FR-1032).
      const signedIn = cookies && meta.signInNotUsed !== true;
      const provenance: Provenance = {
        captureMethod: "downloader",
        capturedAt: at,
        originalUrl: classifyUrl(url).canonicalUrl,
        tool: { name: toolName, version: toolVersion },
        fileHashes: {},
        ...(item ? { importBatchId: item.importBatchId } : {}),
        platformSnapshot: snap,
        identification: { method: "platform-json", confidence: applyVerification(1, report) },
        // Public only when the platform itself says so and no signed-in session was used.
        legal: { status: !signedIn && raw?.availability === "public" ? "public" : "unknown", ...(legalBasis ? { basis: legalBasis } : {}) },
        identifiable,
        access: signedIn ? "signed-in-session" : "public",
      };
      const needsReview = report.overall === "needs-review";
      // Something was saved but the tool stopped with an error, or no media file came back: an
      // incomplete source, labeled with why.
      let incomplete = partialCode ?? (media.length === 0 && !item?.metadataOnly ? "NO_MEDIA" : undefined);
      if (item) draft.collectionIds = [...item.collectionIds];
      // Immediately before storing: the rules may have changed during the download (R42).
      if (!(await stillAllowed(projectId, platform))) return failed(url, "POLICY_CHANGED");
      if (cancelled()) return failed(url, "CANCELLED");
      /** What this capture added to a source that was there (FR-1072); undefined for a new one. */
      let added: Asset[] | undefined;
      let sf: SourceFile;
      if (existing) {
        const filesOfPost = inputs.filter((f) => media.includes(f.path) || thumbs.includes(f.path)).map((f) => ({ ...f, kind: f.kind ?? kindFor(extOf(f.path)) }));
        /** A post's song, and the only recording (or its preview) of a post that came whole; the pictures of a highlight are exchanged, so there it tells nothing. */
        const one = (path: string, kind: string) =>
          (tool === "gallery-dl" && AUDIO_EXT.has(extOf(path))) || (!incomplete && c.kind !== "story-highlight" && kind !== "image" && filesOfPost.filter((f) => f.kind === kind).length === 1);
        const got = await addRest(projectId, existing, {
          files: filesOfPost.map(({ path, kind, metadata }) => ({ path, kind, ext: extOf(path), one: one(path, kind), ...(metadata ? { metadata } : {}), ...enc })),
          details: stored,
          at,
          work,
          encrypted: result.encrypted,
          incomplete,
          keepDetails: opts.refreshIfExists === true,
          cancelled,
        });
        if ("failed" in got) return failed(url, got.failed);
        ({ sf, added, incomplete } = got);
      } else sf = await createSourcePreAuthorized(repo, projectId, draft, inputs, {
        provenance,
        ...(hasLocation ? { hasLocation: true } : {}),
        fieldEvidence: evidence,
        verification: report.fields,
        ...(incomplete ? { availability: { status: "incomplete", reason: incompleteReason(incomplete), firstNoticedAt: at } } : {}),
        ...(needsReview
          ? {
              reviewItem: {
                fields: Object.fromEntries(
                  Object.entries(report.fields).filter(([, v]) => v.status === "conflict" || v.status === "unverified").map(([k, v]) => [k, v.status]),
                ),
                reasons: report.reasons,
                cause: { kind: "capture-conflict" as const },
              },
            }
          : {}),
      });
      // FR-837 (R896 1c): the files just stored leave the work folder at once (what is not stored yet stays until it is).
      await dropStoredCopies({ root, projectId, work, paths: inputs.map((f) => f.path) });

      // 7. Captions and transcript. The source exists now: a failure here is reported, never as "nothing saved".
      const notes: string[] = [];
      if (!existing && item?.includeComments && meta.commentsUnsupported === true) notes.push(COMMENTS_UNSUPPORTED_NOTE);
      if (!existing && partlySaved) notes.push(partlySaved);
      const there = sf.assets.filter((a) => a.role === "original" && a.status !== "destroyed");
      const isRecording = (a: Asset) => a.kind === "video" || a.kind === "audio";
      const firstMedia = there.find(isRecording);
      // The subtitles' origin, which a destruction of the post's files follows (FR-839): when nothing else was saved with
      // them, the platform's data file. The little preview picture is not where they come from.
      const parent = firstMedia ?? there.find((a) => a.kind !== "platform-metadata" && a.kind !== "thumbnail") ?? there.find((a) => a.kind === "platform-metadata") ?? there[0];
      let captionsFailed = false;
      for (const f of captions) {
        checkOpen();
        const track = captionTrack(f);
        // The source of a post saved in part may have this track already (also destroyed since).
        if (existing && sf.assets.some((a) => a.kind === "platform-captions" && (a.derivation ? a.derivation.params.track === track : a.path.includes(` - platform-captions - ${track || "und"}.`)))) continue;
        const about = details.find((d) => d && basename(f).startsWith(`${String(d.id)}.`));
        const forms = (key: string) => (isRecord(about?.[key]) ? about[key][track] : undefined);
        const [given, spoken] = [forms("subtitles"), forms("automatic_captions")];
        const named = Array.isArray(given) && isRecord(given[0]) && typeof given[0].name === "string" ? given[0].name : undefined;
        try {
          await repo.addDerivedAsset(projectId, sf.source.id, {
            fromPath: f,
            kind: "platform-captions",
            lang: captionLang(track),
            tool: "platform",
            ext: extOf(f),
            ...(result.encrypted ? { fromEncrypted: true } : {}),
            derivation: {
              parents: parent ? [parent.id] : [],
              operation: "platform-captions",
              provider: "platform",
              ranAt: platform,
              // The stored details list no captions: what the author called this one, or that a machine made it.
              params: { tool: toolName, track, ...(named ? { name: named } : {}), ...(!given && spoken ? { automatic: true } : {}) },
              at,
              triggeredBy: "capture",
            },
          });
          // FR-837 (Ruling B): a caption, once stored, leaves the work folder at once.
          await dropStoredCopies({ root, projectId, work, paths: [f] });
        } catch {
          captionsFailed = true;
        }
      }
      if (captionsFailed) notes.push("The source was saved, but some captions could not be stored.");
      let missingTool: string | undefined;
      const wantTranscript = opts.transcribe === "project-default" ? repo.getProject(projectId).automation?.transcribeNewMedia === true : opts.transcribe;
      // Ended after the source was stored (before the end): no transcript is made for it now.
      const recording = added ? added.find(isRecording) : firstMedia;
      if (wantTranscript && recording && !cancelled()) {
        const t = await transcribe(projectId, sf, recording, opts, work);
        if (t) notes.push(t.note);
        if (t?.tool) missingTool = t.tool;
      }

      const base = { url, sourceId: sf.source.id, ...(missingTool ? { tool: missingTool } : {}) };
      if (incomplete) return { ...base, status: "incomplete", errorCode: incomplete, reason: [incompleteReason(incomplete), ...notes].join(" ") };
      if (existing) return { ...base, status: "refreshed", ...(notes.length ? { reason: notes.join(" ") } : {}) };
      if (needsReview) return { ...base, status: "needs-review", reason: [REVIEW_NOTE, ...notes].join(" ") };
      return { ...base, status: "created", ...(notes.length ? { reason: notes.join(" ") } : {}) };
    } finally {
      await done();
    }
  }

  async function fetchMetadata(projectId: string, c: ClassifiedUrl, opts: CaptureOptions, signal?: AbortSignal, refused?: (code: string) => void): Promise<Record<string, unknown> | undefined> {
    const { work, done } = await makeWork();
    try {
      let r: JobResult;
      try {
        r = await download(projectId, c, opts, work, true, false, signal);
      } catch (err) {
        if (err instanceof WorkerJobError || err instanceof WorkerUnavailableError) {
          refused?.(err instanceof WorkerJobError ? err.code : "WORKER_UNAVAILABLE");
          return undefined;
        }
        throw err;
      }
      const infos = (Array.isArray(r.meta.infoJson) ? r.meta.infoJson : []).filter((f): f is string => typeof f === "string").sort();
      const details = await Promise.all((toolFor(c) === "gallery-dl" ? infos : infos.slice(0, 1)).map((f) => readJson(f, r.encrypted, projectId)));
      const raw = details.sort((a, b) => placeInPost(a) - placeInPost(b))[0]; // the first picture's, as when it was captured
      return raw ? stripSnapshot(raw, { localPrefixes: [repoLibrary(repo).root] }) : undefined;
    } finally {
      await done();
    }
  }

  const core: CaptureCore = {
    repo,
    worker,
    sleep,
    inLane,
    acknowledged,
    findExisting,
    savedInPart,
    stillAllowed,
    readJson: readAny,
    writeJson: writeSnapshot,
    makeWork,
    placeAllowed,
    fetchMetadata,
    captureItem: captureOne,
  };
  const profiles = createProfileCapture(core);

  /** FR-665: a link's outcome, said with what its address held (`noteHeldSecret`). */
  async function captureUrl(projectId: string, url: string, opts: CaptureOptions, control?: CaptureControl): Promise<CaptureOutcome> {
    return noteHeldSecret(await captureLink(projectId, url, opts, control), addressHeldSecret(url));
  }

  async function captureLink(projectId: string, url: string, opts: CaptureOptions, control?: CaptureControl): Promise<CaptureOutcome> {
    // The browser session needs the one-time acknowledgement, whatever the link is.
    if (opts.cookiesFromBrowser && !acknowledged(projectId)) throw new AcknowledgementRequiredError(projectId);
    const c = classifyUrl(url);
    if (isCollectionLink(c)) {
      if (deps.captureProfile) return deps.captureProfile(projectId, url, opts);
      try {
        return profiles.outcomeOf(url, await profiles.captureProfile(projectId, url, opts, undefined, control));
      } catch (err) {
        if (err instanceof CaptureCancelledError) return failed(url, "CANCELLED");
        throw err;
      }
    }
    if (!leadsToOnePost(c)) return failed(url, "UNSUPPORTED_URL");
    return inLane(c.platform, () => captureOne(projectId, url, c, opts, undefined, control));
  }

  async function captureUrls(
    projectId: string,
    urls: string[],
    opts: CaptureOptions,
    onProgress?: (done: number, total: number, outcome: CaptureOutcome) => void,
    control: CaptureControl = {},
  ): Promise<CaptureOutcome[]> {
    // Ask once, before the queue starts.
    if (opts.cookiesFromBrowser && !acknowledged(projectId)) throw new AcknowledgementRequiredError(projectId);
    const out: CaptureOutcome[] = [];
    for (const url of urls) {
      // Stopped between links (a library move, R106): the rest is for the caller to run again.
      if (control.shouldStop?.() || control.cancelled?.()) break;
      let o: CaptureOutcome;
      try {
        o = await captureUrl(projectId, url, opts, control);
      } catch (err) {
        if (err instanceof AcknowledgementRequiredError) throw err;
        if (err instanceof PolicyDeniedError) o = failed(url, "POLICY_DENIED", err.reason);
        else if (err instanceof ProjectLockedError) o = failed(url, "PROJECT_LOCKED", "The project is locked. Unlock it, then try again.");
        else o = failed(url, "CAPTURE_FAILED");
      }
      out.push(o);
      try {
        onProgress?.(out.length, urls.length, o);
      } catch {
        // a progress callback must not stop the queue
      }
    }
    return out;
  }

  return {
    captureUrl: (projectId, url, opts) => {
      const closing = closingSignal(repoLibrary(repo));
      if (!closing) return captureUrl(projectId, url, opts);
      const signal = AbortSignal.any([closing, repo.lockStopOf(projectId)]);
      return captureUrl(projectId, url, opts, { signal, cancelled: () => signal.aborted });
    },
    captureUrls,
    captureProfile: profiles.captureProfile,
    listProfile: profiles.listProfile,
    transcribeSource,
  };
}
