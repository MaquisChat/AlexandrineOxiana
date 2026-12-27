/**
 * Download runs (whole channels, R668, R669): a channel, playlist or profile downloaded one video at
 * a time, every video written to the project's job journal (lists/run-journal.ts), so a run survives
 * a sleep, a lock, a quit and a restart and a screen line always says where it is.
 *
 * - `start` writes the run (state `queued`) and waits its TURN (`ctl.turn`, R669): one run of a
 *   project downloads at a time; a Stop while it waits ends it `stopped` with nothing asked of the
 *   platform. When the turn comes, the profile capture (profile-capture.ts) does the work, steered
 *   through its `RunHooks`: the list is journaled before any download; before each video the
 *   researcher's Pause or Stop is honoured, the gap (`DOWNLOAD_GAP_MS`) is waited, and the disk is
 *   checked against the 10 GB floor (and the disk where the tool works, FR-1193); each final outcome
 *   is journaled; each slow-down or lost-connection wait is journaled as `waiting` and woken at once by a Pause or Stop.
 * - `resume` (the researcher's press of "Resume downloads", or a continuation by itself) takes the
 *   videos not done again, in their order, with the project's rules asked again (an audited decision
 *   of its own, R668).
 * - A run cut from outside (a lock, a close, a move: `ctl.cancelled`) writes nothing more. A move or a
 *   close asked between videos (`ctl.halt`, `haltSignal`) wakes the turn, the gap and every wait at once
 *   and ends the run before anything more is asked of the platform. A run whose journal says queued,
 *   downloading or waiting but which nothing holds is shown `interrupted`.
 * - `finished` is written only when every video of the run is done or failed (R678): a segment that
 *   completed with videos still to do (its listing did not come back whole) ends `failed` with
 *   LIST_INCOMPLETE, and Resume downloads takes them.
 *
 * Every wait (the turn, the gap, a slow-down or lost-connection wait) goes through the injected
 * `sleep` or the caller's promise, so tests never wait on a real timer.
 */
import { tmpdir } from "node:os";
import {
  BYTES_PER_SECOND,
  DEFAULT_QUALITY,
  DISK_FLOOR_BYTES,
  DOWNLOAD_QUALITIES,
  downloadProblemText,
  type CaptureEstimate,
  type DownloadProblemsResponse,
  type DownloadRunState,
  type DownloadRunSummary,
} from "@ao/shared";
import type { IndexDb } from "../index/db.js";
import {
  createRun,
  discardRun,
  readRun,
  readRunItems,
  readRuns,
  recordRunItem,
  setRunItems,
  setRunState,
  setRunTitle,
  type RunView,
} from "../lists/run-journal.js";
import { addToTranscriptionList } from "../lists/transcription-list.js";
import { InvalidInputError, NotFoundError, PolicyDeniedError, ReadOnlyLibraryError } from "../repo/errors.js";
import { downloadsInPrivateFolder, repoLibrary, type Repo } from "../repo/repo.js";
import { transcriptVersions } from "../source-actions.js";
import type { WorkerClient } from "../worker-client.js";
import { diskName, freeBytes } from "./disk.js";
import { CaptureCancelledError, plainReason } from "./errors.js";
import { estimateCapture } from "./estimate.js";
import { createLinkCapture, type CaptureOutcome, type DownloadQuality } from "./link-capture.js";
import { addressHeldSecret, classifyUrl, type ClassifiedUrl } from "./platforms.js";
import type { ProfileCaptureOptions, ProfileCaptureReport, ProfileEntry, RunHooks } from "./profile-capture.js";

/** The wait between two downloads (plan's decision), on top of the downloader's own sleeps. */
export const DOWNLOAD_GAP_MS = 10_000;

/**
 * FR-1193: what stays free on the disk where the download tool works, when that is this computer's own and not the
 * library's: the figure by which the media helper tells a full disk there (`LITTLE_SPACE` in
 * services/media-worker/ao_worker/download.py). Not the library's floor: only one video lies there at a time.
 */
const WORK_DISK_FLOOR_BYTES = 200 * 1024 * 1024;

export interface RunOptions extends Omit<ProfileCaptureOptions, "transcribe" | "transcribeModel" | "quality" | "onlyIds" | "undatedIds" | "undatedRoom" | "resume"> {
  quality?: DownloadQuality;
  /** Each new video goes on the project's transcription list (the capture itself never transcribes). */
  transcribe: boolean;
  transcribeModel?: string;
}

export interface RunControl {
  /** The researcher's Pause or Stop. */
  requested(): "pause" | "stop" | undefined;
  /** Aborted when Pause or Stop is asked: wakes the gap and a wait at once. */
  requestedSignal: AbortSignal;
  /**
   * Aborted when Stop is asked, also after a Pause (Ruling R837 (4)): a Stop during the listing ends it at once. Absent:
   * the Stop is read from `requestedSignal` (a Stop that follows a Pause is then not seen during the listing).
   */
  stopSignal?: AbortSignal;
  /** A lock, a close or a move: nothing more is written. */
  cancelled(): boolean;
  /** Aborted with cancelled: the download in flight is asked to stop. */
  signal: AbortSignal;
  /** A move or close asks to stop between videos (beforeItem throws CaptureCancelledError). */
  halt(): boolean;
  /** Aborted when halt() turns true: wakes the turn, the gap and a wait at once (R680). */
  haltSignal: AbortSignal;
  /** After every journal write. */
  onChange(run: DownloadRunSummary): void;
  onItem?(done: number, total: number, out: CaptureOutcome): void;
  onReport?(report: ProfileCaptureReport): void;
  onQueuedForTranscription?(sourceId: string): void;
  /** (coordinator, R669) Resolves when this run may download; absent = at once. */
  turn?(): Promise<void>;
}

export interface DownloadRunsDeps {
  repo: Repo;
  worker: WorkerClient;
  index?: { readonly db: IndexDb };
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  freeBytes?: (dir: string) => Promise<number | null>;
}

export interface DownloadRuns {
  estimate(projectId: string, url: string, opts: RunOptions, signal?: AbortSignal): Promise<CaptureEstimate>;
  start(projectId: string, runId: string, url: string, opts: RunOptions, ctl: RunControl): Promise<DownloadRunSummary>;
  resume(projectId: string, runId: string, how: "researcher" | "continue", ctl: RunControl): Promise<DownloadRunSummary>;
  list(projectId: string, held: (runId: string) => boolean): Promise<DownloadRunSummary[]>;
  get(projectId: string, runId: string, held: (runId: string) => boolean): Promise<DownloadRunSummary | undefined>;
  problems(projectId: string, runId: string): Promise<DownloadProblemsResponse>;
  /** `askedWhileHeld`: the Stop of a run a move halted, asked while the run was held: it stays the run's own end (FR-939). */
  stopNotRunning(projectId: string, runId: string, askedWhileHeld?: boolean): Promise<DownloadRunSummary | undefined>;
  discard(projectId: string, runId: string): Promise<boolean>;
}

const TITLE_MAX = 300;

/** A real timer, woken early by the signal. */
function timerSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** The link's own key, the run's title until the list is read: the handle, the playlist id, the last path part. */
function linkKey(c: ClassifiedUrl, url: string): string {
  if (c.handle) return c.handle;
  try {
    const u = new URL(c.canonicalUrl);
    return u.searchParams.get("list") ?? u.pathname.split("/").filter(Boolean).at(-1) ?? url;
  } catch {
    return url;
  }
}

/** The options as written to the journal (a Resume reads them back); never `onlyIds` or `resume`. */
function storedOptions(opts: RunOptions): Record<string, unknown> {
  const { onlyIds: _o, resume: _r, ...rest } = opts as RunOptions & { onlyIds?: unknown; resume?: unknown };
  return JSON.parse(JSON.stringify(rest)) as Record<string, unknown>;
}

function runOptionsOf(stored: Record<string, unknown>): RunOptions {
  return { ...(stored as Partial<RunOptions>), transcribe: stored.transcribe === true } as RunOptions;
}

/** What the profile capture is asked: never to transcribe (the transcription list does that, one at a time). */
function profileOptions(opts: RunOptions): ProfileCaptureOptions {
  const { transcribe: _t, transcribeModel: _m, quality, onlyIds: _o, resume: _r, ...rest } = opts as RunOptions & { onlyIds?: unknown; resume?: unknown };
  return { ...rest, transcribe: false, ...(quality ? { quality } : {}) };
}

function qualityOf(v: unknown): DownloadQuality | undefined {
  return typeof v === "string" && (DOWNLOAD_QUALITIES as readonly string[]).includes(v) ? (v as DownloadQuality) : undefined;
}

/** The title of one listed video: as listed, else the caption's first line. */
function itemTitle(e: ProfileEntry): string | undefined {
  const t = (e.title ?? e.caption?.split("\n").find((l) => l.trim()))?.trim();
  return t ? t.slice(0, TITLE_MAX) : undefined;
}

/** The run as the screens and the service see it; a live run nothing holds is shown interrupted. */
function summarize(v: RunView, held: (runId: string) => boolean): DownloadRunSummary {
  const r = v.record.run;
  const live = r.state === "queued" || r.state === "downloading" || r.state === "waiting";
  const state: DownloadRunState = live && !held(v.runId) ? "interrupted" : r.state;
  const quality = qualityOf(r.options.quality);
  return {
    runId: v.runId,
    projectId: v.record.projectId,
    url: r.url,
    title: r.title,
    platform: r.platform,
    ...(quality ? { quality } : {}),
    transcribe: r.options.transcribe === true,
    state,
    total: r.total,
    done: r.done,
    failed: r.failed,
    notCompleted: Math.max(0, r.total - r.done),
    ...(state === "waiting" && r.wait ? { wait: { ms: r.wait.ms, why: r.wait.why } } : {}),
    ...(r.tool ? { tool: r.tool } : {}),
    ...(r.reason ? { reason: r.reason } : {}),
    startedAt: v.record.createdAt,
    updatedAt: v.record.updatedAt,
  };
}

export function createDownloadRuns(deps: DownloadRunsDeps): DownloadRuns {
  const { repo } = deps;
  const sleep = deps.sleep ?? timerSleep;
  const readFree = deps.freeBytes ?? freeBytes;
  // Every wait of a run goes through hooks.wait (below), so the capture's own sleep is never used by a run.
  const capture = createLinkCapture({ repo, worker: deps.worker, ...(deps.index ? { index: deps.index } : {}), sleep: (ms) => sleep(ms) });

  /** The turn (R669), raced with a Stop and a cancel; a Pause asked meanwhile is ignored (the service refuses it). */
  async function awaitTurn(ctl: RunControl): Promise<"go" | "stop"> {
    const stopAsked = () => ctl.requested() === "stop";
    const cut = () => ctl.cancelled() || ctl.signal.aborted || ctl.halt();
    if (ctl.turn && !cut() && !stopAsked()) {
      const turn = ctl.turn();
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          ctl.requestedSignal.removeEventListener("abort", onAsk);
          ctl.signal.removeEventListener("abort", finish);
          ctl.haltSignal.removeEventListener("abort", finish);
        };
        function finish() {
          cleanup();
          resolve();
        }
        function onAsk() {
          if (stopAsked()) finish();
        }
        ctl.requestedSignal.addEventListener("abort", onAsk);
        ctl.signal.addEventListener("abort", finish);
        ctl.haltSignal.addEventListener("abort", finish);
        turn.then(finish, (err: unknown) => {
          cleanup();
          reject(err);
        });
      });
    }
    if (cut()) throw new CaptureCancelledError();
    return stopAsked() ? "stop" : "go";
  }

  /** One segment of a run: the turn, then the capture steered through its hooks, then the run's end. */
  async function segment(projectId: string, runId: string, ctl: RunControl, resume?: "researcher" | "continue"): Promise<DownloadRunSummary> {
    const guard = () => {
      if (ctl.cancelled()) throw new CaptureCancelledError();
    };
    /** One journal write (none once cut from outside), then onChange. */
    const write = async (fn: () => Promise<RunView | undefined>): Promise<RunView | undefined> => {
      guard();
      const v = await fn();
      if (v) ctl.onChange(summarize(v, () => true));
      return v;
    };

    if ((await awaitTurn(ctl)) === "stop") {
      // Stopped while it waited its turn: nothing was asked of the platform.
      return summarize((await write(() => setRunState(repo, projectId, runId, "stopped", { reason: plainReason("RUN_STOPPED") })))!, () => true);
    }
    const started = (await write(() => setRunState(repo, projectId, runId, "downloading")))!;
    const run = started.record.run;
    const opts = runOptionsOf(run.options);
    /** A run that never read its list is resumed as a start (its decision is still the resume's). */
    const readList = resume === undefined || run.total === 0;
    // A failed video goes back to work only when it is taken (beforeItem → running clears its error):
    // a Resume that the rules refuse, or whose listing ends early, leaves every failure as it was (I1).
    let onlyIds: string[] | undefined;
    /** Those of them whose date no run could read yet: asked for it again before anything is downloaded (FR-1006). */
    let undatedIds: string[] = [];
    /** How many of these the person's maximum still has room for: what the list left free, less those saved since. */
    let undatedRoom: number | undefined;
    /** The video in hand when the last segment was cut: stored by this run if it now comes as a duplicate (I2). */
    const wasRunning = new Set<string>();
    if (!readList) {
      const items = await readRunItems(repo, projectId, runId);
      const toDo = items.filter((i) => i.status !== "done");
      onlyIds = toDo.map((i) => i.item.postId);
      undatedIds = toDo.filter((i) => i.item.undated).map((i) => i.item.postId);
      if (run.free !== undefined) undatedRoom = Math.max(0, run.free - items.filter((i) => i.item.undated && i.status === "done").length);
      for (const i of items) if (i.status === "running") wasRunning.add(i.item.postId);
    }

    const root = repoLibrary(repo).root;
    const wake = AbortSignal.any([ctl.requestedSignal, ctl.signal, ctl.haltSignal]);
    /** After any wait or gap: a cut or a move ends the segment before anything more is asked of the platform. */
    const awake = () => {
      guard();
      if (ctl.halt()) throw new CaptureCancelledError();
    };
    const quality = opts.quality ?? DEFAULT_QUALITY;
    /** Keeping only the details needs almost no space: such a run never pauses on the disk floor. */
    const watchDisk = opts.metadataOnly !== true;
    const bytesPerSecond = BYTES_PER_SECOND[quality].high;
    /**
     * Too little room for this many bytes more: on the library's disk, or on the one with the private folder of this
     * computer when the download tool works there (FR-1074, FR-1193). Where it works is asked each time, as the worker
     * client asks for each job: the rules can change during a run. No answer (a lock, a close) leaves the second disk
     * out: the run is ended by what ended the project. A disk whose free space cannot be told never counts as full.
     */
    const tooLittleRoom = async (bytes: number): Promise<boolean> => {
      const free = await readFree(root);
      if (free !== null && free - bytes < DISK_FLOOR_BYTES) return true;
      if (!(await downloadsInPrivateFolder(repo, projectId).catch(() => false))) return false;
      const work = await readFree(tmpdir());
      return work !== null && work - bytes < WORK_DISK_FLOOR_BYTES;
    };
    let title = run.title;
    let first = true;
    /** The last video needed no download (a duplicate, or told as failed for want of a date): no gap after it. */
    let lastNoDownload = false;
    /** The video asked "go" and not yet told: put back when the segment ends without it. */
    let inHand: string | undefined;
    /** A failure left too little room: the next video pauses on the disk (Review Focus 2). */
    let diskPause = false;
    /** Transcription was refused (the rules, a read-only library): not asked again in this segment. */
    let transcribeRefused = false;
    /** The videos told an outcome in this segment. */
    const told = new Set<string>();

    const hooks: RunHooks = {
      onListed: async (fresh, meta) => {
        if (readList) {
          await write(() =>
            setRunItems(repo, projectId, runId, fresh.map((e) => ({ postId: e.id, url: e.url, ...(itemTitle(e) ? { title: itemTitle(e)! } : {}), ...(e.durationSec !== undefined ? { durationSec: e.durationSec } : {}), ...(e.unread ? { undated: true as const } : {}) })), meta.free),
          );
        }
        // Their own dates, read now, lie outside the run's, or the maximum has no room for them: not this run's to take.
        for (const id of meta.outside ?? []) {
          await write(() => recordRunItem(repo, projectId, runId, id, { status: "cancelled" }));
          told.add(id);
        }
        const named = meta.title.trim().slice(0, TITLE_MAX);
        if (named && named !== title) {
          await write(() => setRunTitle(repo, projectId, runId, named));
          title = named;
        }
        await write(() => setRunState(repo, projectId, runId, "downloading"));
      },
      pauseAsked: () => ctl.requested() === "pause",
      beforeItem: async (e) => {
        if (ctl.halt()) throw new CaptureCancelledError();
        const asked = ctl.requested();
        if (asked) return asked;
        if (diskPause) return "pause-disk";
        if (!first && !lastNoDownload) {
          await sleep(DOWNLOAD_GAP_MS, wake);
          awake();
          const meanwhile = ctl.requested();
          if (meanwhile) return meanwhile;
        }
        if (watchDisk && (await tooLittleRoom((e.durationSec ?? 0) * bytesPerSecond))) return "pause-disk";
        await write(() => recordRunItem(repo, projectId, runId, e.id, { status: "running" }));
        inHand = e.id;
        first = false;
        return "go";
      },
      afterItem: async (e, out) => {
        inHand = undefined;
        told.add(e.id);
        lastNoDownload = out.status === "duplicate" || e.unread !== undefined;
        if (out.status === "failed") {
          if (watchDisk && (await tooLittleRoom(0))) {
            // Not this video's fault: it stays to do, and the run pauses on the disk.
            diskPause = true;
            await write(() => recordRunItem(repo, projectId, runId, e.id, { status: "queued" }));
          } else {
            await write(() =>
              recordRunItem(repo, projectId, runId, e.id, { status: "failed", errorCode: out.errorCode ?? "CAPTURE_FAILED", ...(out.platformReason ? { platformReason: out.platformReason } : {}) }),
            );
          }
          return;
        }
        // A video this run stored goes on the transcription list BEFORE its own outcome is written, so a
        // cut between the two never leaves it off the list (the add skips a source already pending). A
        // duplicate is this run's own only when it was the video in hand when the last segment was cut.
        const sourceId = out.sourceId;
        let offer = opts.transcribe && sourceId !== undefined && !transcribeRefused && (out.status !== "duplicate" || wasRunning.has(e.id));
        // The video in hand at the last cut may have reached the list then, and been transcribed since
        // (R682 S1): a source that already has a transcript is not offered again (a pending one the add skips). Nor is
        // one that this run completed (FR-1072).
        if (offer && out.status !== "created") offer = transcriptVersions(await repo.getSource(projectId, sourceId!)).length === 0;
        let queued: string | undefined;
        if (offer) {
          guard();
          try {
            const { added } = await addToTranscriptionList(repo, projectId, [{ sourceId: sourceId!, ...(opts.transcribeModel ? { model: opts.transcribeModel } : {}) }]);
            if (added > 0) queued = sourceId;
          } catch (err) {
            // Only a refusal is a refusal (R682 S2): the rules (audited) or a read-only library. The
            // downloads go on without it, and the following videos are not offered to the list either.
            // Any other error ends the segment before the done write: the video stays running, and the
            // next Resume, seeing it as a duplicate that was running, offers it again.
            if (!(err instanceof PolicyDeniedError || err instanceof ReadOnlyLibraryError)) throw err;
            transcribeRefused = true;
          }
        }
        await write(() => recordRunItem(repo, projectId, runId, e.id, { status: "done", ...(out.sourceId ? { sourceId: out.sourceId } : {}) }));
        if (queued !== undefined) ctl.onQueuedForTranscription?.(queued);
      },
      leftOut: async (e, asked) => {
        inHand = undefined;
        told.add(e.id);
        lastNoDownload = !asked;
        await write(() => recordRunItem(repo, projectId, runId, e.id, { status: "cancelled" }));
      },
      wait: async (ms, why) => {
        await write(() => setRunState(repo, projectId, runId, "waiting", { wait: { ms, why } }));
        await sleep(ms, wake);
        awake();
        const asked = ctl.requested();
        if (asked) return asked;
        await write(() => setRunState(repo, projectId, runId, "downloading"));
        return "go";
      },
    };

    /** The video in hand goes back to be done again when the segment ends without it. */
    const putBackInHand = async () => {
      if (inHand === undefined) return;
      const back = inHand;
      inHand = undefined;
      await write(() => recordRunItem(repo, projectId, runId, back, { status: "queued" }));
    };
    // A Stop asked while the list is read ends the listing at once, as a cut does at the worker (the same cancel), and
    // the run ends stopped with nothing stored (Ruling R837 (4)). A Pause leaves the list request as it was and takes effect
    // before the next question about a date (`pauseAsked`, FR-1006). The videos are not given the Stop (one during a video
    // lets it finish, as before).
    const listStop = new AbortController();
    const stopSource = ctl.stopSignal ?? ctl.requestedSignal;
    const onStop = () => {
      if (ctl.requested() === "stop") listStop.abort();
    };
    onStop();
    stopSource.addEventListener("abort", onStop);
    let report: ProfileCaptureReport;
    try {
      report = await capture.captureProfile(
        projectId,
        run.url,
        { ...profileOptions(opts), ...(onlyIds ? { onlyIds, undatedIds, ...(undatedRoom !== undefined ? { undatedRoom } : {}) } : {}), ...(resume ? { resume } : {}) },
        (done, total, out) => ctl.onItem?.(done, total, out),
        { cancelled: () => ctl.cancelled(), signal: ctl.signal, hooks, listStop: listStop.signal },
      );
    } catch (err) {
      // Refused by the project's rules (Minor 3): the run ends failed with the rule's own reason, so
      // its line says why and still offers Resume downloads; the refusal itself goes on to the caller.
      if (err instanceof PolicyDeniedError && !ctl.cancelled()) {
        try {
          await putBackInHand();
          await write(() => setRunState(repo, projectId, runId, "failed", { errorCode: "POLICY_DENIED", reason: err.reason }));
        } catch {
          // The caller still gets the refusal itself (R682 S4), not the error of writing it down.
        }
      }
      throw err;
    } finally {
      stopSource.removeEventListener("abort", onStop);
    }

    // The segment's end.
    await putBackInHand();
    let state: Exclude<DownloadRunState, "interrupted">;
    let extra: Parameters<typeof setRunState>[4] = {};
    if (report.status === "completed") {
      const items = await readRunItems(repo, projectId, runId);
      // Every video is done or failed, and every one this Resume was to look for was told (a failure the
      // listing did not reach is kept, but the run is not finished: R678).
      const allTold = onlyIds === undefined || onlyIds.every((id) => told.has(id));
      // FR-1035: an Instagram list that an error cut is not plainly finished: what lay past the cut was never seen.
      if (allTold && report.errorCode !== "LIST_INCOMPLETE" && items.every((i) => i.status === "done" || i.status === "failed")) {
        state = "finished";
        // FR-939: numbers only, for a scheduled check whose outcome is lost with a quit or a lock right after this. Not
        // for a run a researcher resumed, nor where an earlier part did some of the videos: this part's counts are not
        // the whole run's.
        if (run.byItself && run.done + run.failed === 0) {
          extra = {
            counts: { created: report.created, removed: report.newlyUnavailable, back: report.reappeared, edited: report.edited, notSaved: report.failed + report.incomplete },
          };
        }
      } else if (diskPause) {
        state = "paused-disk";
        extra = { reason: plainReason("DISK_NEARLY_FULL") };
      } else {
        // R678: the listing did not come back whole; the videos past the cut are still to do.
        state = "failed";
        extra = { errorCode: "LIST_INCOMPLETE", reason: plainReason("LIST_INCOMPLETE") };
      }
    } else {
      state = report.status;
      extra = {
        ...(report.tool ? { tool: report.tool } : {}),
        ...(report.errorCode ? { errorCode: report.errorCode } : {}),
        ...(report.reason ? { reason: report.reason } : {}),
      };
    }
    guard();
    const end = await setRunState(repo, projectId, runId, state, extra);
    ctl.onReport?.(report);
    const summary = summarize(end, () => true);
    ctl.onChange(summary);
    return summary;
  }

  return {
    async estimate(projectId, url, opts, signal) {
      const listing = await capture.listProfile(projectId, url, profileOptions(opts), signal);
      if (listing.status !== "listed") return estimateCapture(listing, opts, { freeBytes: null, diskName: null }); // throws
      const root = repoLibrary(repo).root;
      const [free, name] = await Promise.all([readFree(root), diskName(root)]);
      return estimateCapture(listing, opts, { freeBytes: free, diskName: name });
    },

    async start(projectId, runId, url, opts, ctl) {
      const c = classifyUrl(url);
      if (c.platform === "other" || (c.kind !== "profile" && c.kind !== "playlist")) throw new InvalidInputError(plainReason("UNSUPPORTED_URL"));
      if (ctl.cancelled()) throw new CaptureCancelledError();
      // The address as the link capture stores and fetches it (FR-639): no user name, password or secret
      // parameter reaches the journal, the run's summary or the worker. FR-665: only THAT one was removed is kept
      // (a boolean with the run's options), so that a failed fetch, now or on Resume, can say why.
      const held = addressHeldSecret(url) ? { heldSecret: true } : {};
      const created = await createRun(repo, projectId, runId, { url: c.canonicalUrl, title: linkKey(c, c.canonicalUrl), platform: c.platform, options: { ...storedOptions(opts), ...held }, startedBy: "desktop", byItself: true });
      ctl.onChange(summarize(created, () => true));
      return segment(projectId, runId, ctl);
    },

    async resume(projectId, runId, how, ctl) {
      const v = await readRun(repo, projectId, runId);
      if (!v) throw new NotFoundError("Download run", runId);
      if (v.record.run.state === "finished" && v.record.run.failed === 0) throw new InvalidInputError(plainReason("RUN_FINISHED"));
      if (ctl.cancelled()) throw new CaptureCancelledError();
      ctl.onChange(summarize(await setRunState(repo, projectId, runId, "queued", { byResearcher: how === "researcher" }), () => true));
      return segment(projectId, runId, ctl, how);
    },

    async list(projectId, held) {
      return (await readRuns(repo, projectId)).map((v) => summarize(v, held));
    },

    async get(projectId, runId, held) {
      const v = await readRun(repo, projectId, runId);
      return v ? summarize(v, held) : undefined;
    },

    async problems(projectId, runId) {
      const v = await readRun(repo, projectId, runId);
      if (!v) throw new NotFoundError("Download run", runId);
      const platform = v.record.run.platform;
      const items = await readRunItems(repo, projectId, runId);
      return {
        platform,
        problems: items
          .filter((i) => i.status === "failed")
          .map((i) => ({
            ...(i.item.title ? { title: i.item.title } : {}),
            url: i.item.url,
            reason: downloadProblemText(i.item.errorCode, platform),
            ...(i.item.platformReason ? { platformReason: i.item.platformReason } : {}),
          })),
      };
    },

    async stopNotRunning(projectId, runId, askedWhileHeld = false) {
      const v = await readRun(repo, projectId, runId);
      if (!v) return undefined;
      const state = v.record.run.state;
      // A finished or stopped run stays as it is.
      if (state === "finished" || state === "stopped") return summarize(v, () => false);
      return summarize(await setRunState(repo, projectId, runId, "stopped", { reason: plainReason("RUN_STOPPED"), byResearcher: !askedWhileHeld }), () => false);
    },

    discard(projectId, runId) {
      return discardRun(repo, projectId, runId);
    },
  };
}
