/**
 * Capture (spec 5.1, 5.5): links queued for the downloader (per-item outcomes as `capture.progress`
 * events), whole profiles (a download run since whole channels, R668, R669: downloads.ts), transcription of a source, the capture tools' versions and update, and
 * browser capture from the paired extension (its pairing too, and its link lists: R111; R116: both
 * capture methods authorised, links deduplicated, single posts and videos only, one running and one
 * waiting list per extension).
 *
 * The `capture` decision is evaluated before anything is queued, so a capture the project's rules
 * deny answers 403 POLICY_DENIED with the reason at once (the deny is audited).
 *
 * A capture's state can be read again (Task 63, R146; shapes in @ao/shared api/capture.ts):
 * `GET /projects/:id/captures` lists the project's running and recent queues, and
 * `GET /projects/:id/captures/:queueId` returns one with its items. The desktop app only (UI token,
 * shell origin): a paired extension's token does not reach them (R116 keeps its scope to its own
 * capture routes and the project list). A locked project is refused (423). An address still waiting
 * or being captured in a running queue of the same project is not queued again: 409 CONFLICT with
 * reason CAPTURE_RUNNING. Refused rather than joined: the new request's options (browser session,
 * legal basis, refresh, transcription) could differ from the running queue's, and joining would
 * silently drop them; the screen shows the running queue, so nothing is lost by saying so.
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
// The address classifier and the acknowledgement: one definition, shared with the interface (R146).
import { COOKIES_ACKNOWLEDGEMENT, MAX_ADDRESS_LENGTH, classifyUrl, isCollectionLink, isPostLink, isWebAddress } from "@ao/core";
import {
  captureBrowserPage,
  checkCaptureAllowed,
  plainReason,
  createLinkCapture,
  LibraryClosedError,
  whileOpen,
  type BrowserName,
  type CaptureOutcome,
  type CaptureStatus,
  type ProfileCaptureReport,
  type CaptureOptions,
  type ProfileContentType,
  type RunOptions,
} from "@ao/library";
// Request and answer shapes: one declaration with the interface (@ao/shared, Task 47).
import {
  CAPTURE_BROWSERS,
  CAPTURE_CONTENT_TYPES,
  CAPTURE_LINKS_MAX,
  CAPTURE_RUNNING,
  CAPTURE_STOPPING,
  DOWNLOAD_QUALITIES,
  PAIRING_CODE_ID,
  QUALITIES_NEEDING_VIDEO_TOOLS,
  SPEECH_MODELS,
  VIDEO_TOOLS_NEEDED_TEXT,
  type DownloadQuality,
  type BrowserCaptureProgressEvent,
  type CaptureBrowser,
  type CaptureCutByLockAcknowledged,
  type CaptureContentType,
  type CaptureItemOutcome,
  type CaptureItemStatus,
  type CaptureProfileReport,
  type CaptureLinksRequest,
  type CaptureProfileRequest,
  type CaptureQueueDetail,
  type CaptureQueueListResponse,
  type CaptureQueueProgressEvent,
  type CaptureRequestOptions,
  type CaptureStartedBy,
  type CaptureStartedResponse,
  type DownloadRunSummary,
  type CaptureToolsUpdateResponse,
  type CaptureToolVersionsResponse,
  type PairedBrowsers,
  type PairingCodeIssued,
  type PairingCodeStatus,
  type PairingConfirmRequest,
  type PairingConfirmResponse,
  type PairingRemovedResponse,
  type ProfileCaptureRequestOptions,
} from "@ao/shared";
import { SHELL_ORIGINS } from "../auth.js";
import { ApiError, badRequest, notFound } from "../errors.js";
import type { RunEnd } from "../downloads.js";
import type { ServiceState, Session } from "../state.js";
import { registerTranscription } from "./transcription.js";
import { bodyAs, bodyOf, optBool, optObj, optStr, paramsOf, projectParam, str, strArray, type BodyOf, type Ctx, type Same } from "./util.js";

/** Browser capture carries a full-page screenshot and the page's HTML (R96: raised only here). */
export const BROWSER_CAPTURE_BODY_LIMIT = 32 * 1024 * 1024;

// The library's browsers and profile parts are exactly the shared lists (a change to either fails here).
true satisfies Same<BrowserName, CaptureBrowser>;
true satisfies Same<ProfileContentType, CaptureContentType>;
// A link's outcome and a profile run's report go out as the library makes them: its statuses are the
// shared list, and they carry exactly the fields the shared types declare (no undeclared field on the wire).
true satisfies Same<CaptureStatus, CaptureItemStatus>;
true satisfies Same<keyof CaptureOutcome, keyof CaptureItemOutcome>;
true satisfies Same<keyof ProfileCaptureReport, keyof CaptureProfileReport>;
// The qualities a capture may ask for are exactly the shared list's (whole channels, R668).
true satisfies Same<DownloadQuality, NonNullable<CaptureOptions["quality"]>>;
const QUALITIES: readonly string[] = DOWNLOAD_QUALITIES;
const BROWSERS: readonly BrowserName[] = CAPTURE_BROWSERS;
// The speech models the app accepts (R158, one definition in @ao/shared).
const MODELS: readonly string[] = SPEECH_MODELS;
const TYPES: readonly ProfileContentType[] = CAPTURE_CONTENT_TYPES;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The options of a capture, read through their shared request type (an absent `options` is `{}`). */
function captureOptions(o: BodyOf<CaptureRequestOptions> | undefined): CaptureOptions {
  const opts = o ?? ({} as BodyOf<CaptureRequestOptions>);
  const browser = optStr(opts, "cookiesFromBrowser", 16);
  if (browser !== undefined && !BROWSERS.includes(browser as BrowserName)) throw badRequest(`"${browser}" is not a supported browser.`);
  const model = optStr(opts, "transcribeModel", 16);
  if (model !== undefined && !MODELS.includes(model)) throw badRequest(`"${model}" is not a transcription model.`);
  const transcribe = opts.transcribe === undefined ? "project-default" : optBool(opts, "transcribe")!;
  const refresh = optBool(opts, "refreshIfExists");
  const legalBasis = optStr(opts, "legalBasis", 2000);
  const quality = optStr(opts, "quality", 32);
  if (quality !== undefined && !QUALITIES.includes(quality)) throw badRequest(`"${quality}" is not a quality.`);
  return {
    transcribe,
    ...(quality ? { quality: quality as DownloadQuality } : {}),
    ...(browser ? { cookiesFromBrowser: browser as BrowserName } : {}),
    ...(model ? { transcribeModel: model } : {}),
    ...(refresh ? { refreshIfExists: true } : {}),
    ...(legalBasis ? { legalBasis } : {}),
  };
}

/**
 * A profile run's options from its request (capture-profile and the estimate). Its transcription follows the
 * request when it says, else the project's switch (R669 item 3): each new video then goes on the transcription list.
 */
export function profileRunOptions(s: Session, projectId: string, o: BodyOf<ProfileCaptureRequestOptions>): RunOptions {
  const { transcribe: asked, ...base } = captureOptions(o);
  const since = optStr(o, "since", 10);
  const until = optStr(o, "until", 10);
  if ((since && !DAY.test(since)) || (until && !DAY.test(until))) throw badRequest("since and until are dates written YYYY-MM-DD.");
  const maxItems = o.maxItems === undefined ? undefined : Number(o.maxItems);
  if (maxItems !== undefined && (!Number.isInteger(maxItems) || maxItems < 1)) throw badRequest('"maxItems" must be a whole number of 1 or more.');
  const contentTypes = o.contentTypes === undefined ? undefined : strArray(o, "contentTypes", { max: 5 });
  if (contentTypes?.some((t) => !TYPES.includes(t as ProfileContentType))) throw badRequest(`"contentTypes" are: ${TYPES.join(", ")}.`);
  const transcribe = asked === "project-default" ? s.repo.getProject(projectId).automation?.transcribeNewMedia === true : asked;
  return {
    ...base,
    transcribe,
    ...(since ? { since } : {}),
    ...(until ? { until } : {}),
    ...(maxItems ? { maxItems } : {}),
    ...(contentTypes ? { contentTypes: contentTypes as ProfileContentType[] } : {}),
    ...(optBool(o, "metadataOnly") ? { metadataOnly: true } : {}),
    ...(optBool(o, "includeComments") ? { includeComments: true } : {}),
  };
}

/** Using the browser session needs the project's one-time acknowledgement (POST /projects/:id/acknowledge). */
export function requireAcknowledged(s: Session, projectId: string, opts: Pick<CaptureOptions, "cookiesFromBrowser">): void {
  if (opts.cookiesFromBrowser && !s.repo.getProject(projectId).captureAcknowledgements?.cookies) {
    throw new ApiError(409, "ACKNOWLEDGEMENT_REQUIRED", COOKIES_ACKNOWLEDGEMENT, "cookies");
  }
}

/** Links queued at once (R111: also the extension's link lists; @ao/shared CAPTURE_LINKS_MAX). */
export const MAX_QUEUED_LINKS = CAPTURE_LINKS_MAX;

/** A list of web addresses (http or https only, at most 2048 characters each). */
function urlList<O extends object>(b: O, key: keyof O & string, max: number): string[] {
  const urls = strArray(b, key, { max, itemMax: MAX_ADDRESS_LENGTH });
  for (const u of urls) if (!isWebAddress(u)) throw badRequest(`"${key}" must be web addresses.`);
  return urls;
}

/**
 * The extension's link lists hold single posts and videos only (R116): a whole profile or channel is
 * captured deliberately from the desktop app. 400 with a plain message otherwise.
 */
function postLinksOnly(urls: string[]): void {
  for (const u of urls) {
    const c = classifyUrl(u);
    if (isCollectionLink(c)) throw badRequest("A link list can hold single posts and videos only. Whole profiles, channels and playlists are captured from the desktop app (Capture profile).");
    if (!isPostLink(c)) throw badRequest("A link list can hold single posts and videos from YouTube, Instagram or TikTok only.");
  }
}

/** Links queues one extension may have at once (R116): one running and one waiting. */
export const LINK_QUEUES_PER_EXTENSION = 2;

const LINKS_RUNNING =
  "At least one of these links is already waiting or being captured in this project, in a capture that is still running, so nothing new was queued. Wait until that capture has finished, or leave the link out.";
/** While an ended capture still finishes: what ended it, in plain words (N6). */
const stopping = (why: "lock" | "close"): string =>
  `A capture of this project that was stopped when ${why === "lock" ? "the project was locked" : "the library was closed or moved"} is still finishing its current download, so nothing new was queued. Try again in a moment.`;
const PROFILE_RUNNING = "This profile, channel or playlist is already being captured in this project, so nothing new was started. Wait until that capture has finished.";

/** A locked project's queues are not shown (423), as its sources are not. */
export function requireUnlocked(s: Session, projectId: string): void {
  if (!s.repo.isUnlocked(projectId)) throw new ApiError(423, "PROJECT_LOCKED", "This project is locked. Its passphrase is needed.");
}

/**
 * THE door of a profile run (stage 1, T3): the steps of the `capture-profile` route, moved here unchanged, so that the
 * route and the scheduled checks (profile-checks.ts, the only caller that marks a run as started by a schedule) start a run exactly
 * the same way: nothing about the project's captures before the lock and the rules; the address must be a profile,
 * channel or playlist; the project's `capture` decision (403 with the rules' reason, audited); the browser sign-in's
 * acknowledgement; the media helper; Video tools for a quality that needs them; then, with nothing awaited in between,
 * the lock again, an ended capture still finishing, the same address already being captured; then the runner's start
 * (one run per address, the project's turn, one capture per platform's lane).
 */
export async function startProfileRun(
  state: ServiceState,
  s: Session,
  projectId: string,
  url: string,
  opts: RunOptions,
  how?: { startedBy?: CaptureStartedBy; beforeStart?: () => void; onEnd?: (end: RunEnd) => void },
): Promise<DownloadRunSummary> {
  requireUnlocked(s, projectId); // nothing about its captures before the lock and the rules (I1)
  // A link the runs refuse (a single post, another site) is refused here, before any capture queue or run exists (R687 C).
  const c = classifyUrl(url);
  if (c.platform === "other" || (c.kind !== "profile" && c.kind !== "playlist")) throw badRequest(plainReason("UNSUPPORTED_URL"));
  await checkCaptureAllowed(s.repo, projectId, [url]);
  requireAcknowledged(s, projectId, opts);
  await state.workerClient();
  // A quality that needs Video tools is not started without them: a low-quality file is never saved silently.
  if (opts.quality && QUALITIES_NEEDING_VIDEO_TOOLS.includes(opts.quality) && (await state.downloads.videoToolsInstalled()) === false) {
    throw new ApiError(409, "TOOL_NOT_INSTALLED", VIDEO_TOOLS_NEEDED_TEXT, "ffmpeg");
  }
  // Checked and recorded with nothing awaited in between (as for links).
  requireUnlocked(s, projectId);
  const ending = state.captureStopping(projectId);
  if (ending) throw new ApiError(409, "CONFLICT", stopping(ending), CAPTURE_STOPPING);
  if (state.captureQueues.runningConflict(projectId, [url])) throw new ApiError(409, "CONFLICT", PROFILE_RUNNING, CAPTURE_RUNNING);
  how?.beforeStart?.();
  return state.downloads.start(s, projectId, url, opts, how);
}

export function registerCapture(app: FastifyInstance, ctx: Ctx): void {
  const { state, pairing } = ctx;

  /** Queues `urls` for the downloader after the project's capture decision (403 POLICY_DENIED with the reason). */
  async function queueLinks(
    s: Session,
    projectId: string,
    urls: string[],
    opts: CaptureOptions,
    extra: { methods?: Parameters<typeof checkCaptureAllowed>[3]; after?: Promise<unknown>; onQueued?: (queueId: string, done: Promise<void>) => void; startedBy?: CaptureStartedBy } = {},
  ): Promise<CaptureStartedResponse> {
    // Nothing about the project's captures is said before the lock and the rules have been checked (I1).
    requireUnlocked(s, projectId);
    await checkCaptureAllowed(s.repo, projectId, urls, extra.methods); // 403 with the reason when denied
    requireAcknowledged(s, projectId, opts);
    await state.workerClient(); // 503 when the media helper cannot run
    // FR-1198: a queue belongs to the library it was accepted in. Another library opened during the two waits above
    // (it may hold a copy of this project, under the same id) takes none of these links: nothing is queued. Ids are
    // compared, not sessions: the library moved, or opened again at its place, is the same library.
    if (state.session && state.session.lib.id !== s.lib.id) throw new LibraryClosedError();
    // Checked and recorded with nothing awaited in between, so parallel requests cannot both pass.
    requireUnlocked(s, projectId);
    // An ended capture's download still occupies the worker: its addresses are forgotten, so the
    // whole project waits until it has returned (I3).
    const ending = state.captureStopping(projectId);
    if (ending) throw new ApiError(409, "CONFLICT", stopping(ending), CAPTURE_STOPPING);
    if (state.captureQueues.runningConflict(projectId, urls)) throw new ApiError(409, "CONFLICT", LINKS_RUNNING, CAPTURE_RUNNING);
    const queueId = randomUUID();
    // In the work registry: a library move stops it between links and it continues afterwards (R106).
    // The legal basis is checked per link as it is stored, as for every capture.
    const done = state.startCaptureQueue(queueId, projectId, urls, opts, { ...(extra.after ? { after: extra.after } : {}), startedBy: extra.startedBy ?? "desktop", libraryId: s.lib.id });
    extra.onQueued?.(queueId, done);
    return { queueId };
  }

  /**
   * Each paired extension's links queues (R116): a slot is taken synchronously before anything async,
   * so parallel requests cannot all pass the limit; it stays taken while its queue is unfinished,
   * and only while the library it was taken in stays open (41a I3: closing the library, or shutting
   * the service down, releases it even when the queue never got to finish).
   */
  type Slot = { lib: object; queueId?: string; done?: Promise<void> };
  const linkSlots = new Map<string, Slot[]>();
  function activeSlots(callerId: string, lib: object): Slot[] {
    const live = (linkSlots.get(callerId) ?? []).filter((x) => {
      if (x.queueId === undefined) return x.lib === lib;
      // A queue carried on by a move runs on the moved library: its slot follows it (41a N4).
      const q = state.captureQueue(x.queueId);
      return q?.finished === false && (q.lib ?? x.lib) === lib;
    });
    linkSlots.set(callerId, live);
    return live;
  }

  app.post("/projects/:id/capture", async (req): Promise<CaptureStartedResponse> => {
    const s = state.requireWritable();
    const projectId = projectParam(ctx, req);
    const b = bodyAs<CaptureLinksRequest>(req);
    const urls = urlList(b, "urls", MAX_QUEUED_LINKS);
    const opts = captureOptions(optObj(b, "options") as BodyOf<CaptureRequestOptions> | undefined);
    return queueLinks(s, projectId, urls, opts);
  });

  // A whole profile, channel or playlist is a download run (whole channels, R668, R669): journaled, one
  // video at a time, held by the service's DownloadRunner (downloads.ts). Its id is the queue's: the
  // Capture screen's queue and `capture.progress` events follow it as before. While another run of the
  // project is held it waits its turn; it is not refused (R669).
  app.post("/projects/:id/capture-profile", async (req): Promise<CaptureStartedResponse> => {
    const s = state.requireWritable();
    const projectId = projectParam(ctx, req);
    const b = bodyAs<CaptureProfileRequest>(req);
    const url = urlList({ u: [str(b, "url", MAX_ADDRESS_LENGTH)] }, "u", 1)[0]!;
    const opts = profileRunOptions(s, projectId, (optObj(b, "options") ?? {}) as BodyOf<ProfileCaptureRequestOptions>);
    // The one door (startProfileRun): the route keeps only the writable library and the body's reading.
    const run = await startProfileRun(state, s, projectId, url, opts);
    return { queueId: run.runId };
  });

  // ---- a capture's state, read again (Task 63) ----
  app.get("/projects/:id/captures", async (req): Promise<CaptureQueueListResponse> => {
    const s = state.requireSession();
    const projectId = projectParam(ctx, req);
    requireUnlocked(s, projectId);
    // The links a lock cut, as a count only, told once the project is unlocked again (R464 b).
    const cut = state.capturesCutByLock(projectId);
    return { queues: state.captureQueues.list(projectId), ...(cut ? { cutByLock: cut } : {}) };
  });

  // The desktop app's "Got it" for that count (not one of the extension's routes: server.ts).
  app.post("/projects/:id/captures/cut-by-lock/acknowledge", async (req): Promise<CaptureCutByLockAcknowledged> => {
    const s = state.requireSession();
    const projectId = projectParam(ctx, req);
    requireUnlocked(s, projectId);
    state.acknowledgeCapturesCutByLock(projectId);
    return { acknowledged: true };
  });

  app.get("/projects/:id/captures/:qid", async (req): Promise<CaptureQueueDetail> => {
    const s = state.requireSession();
    const projectId = projectParam(ctx, req);
    requireUnlocked(s, projectId);
    const q = state.captureQueues.detail(projectId, paramsOf(req).qid ?? "");
    if (!q) throw notFound("That capture");
    return q;
  });

  // Transcription of a source runs as a job (Task 62): its routes are in transcription.ts.
  registerTranscription(app, ctx);

  app.get("/tools/versions", async (): Promise<CaptureToolVersionsResponse> => {
    const w = await state.ensureWorker();
    return { versions: await w.versions() };
  });

  app.post("/tools/update", async (): Promise<CaptureToolsUpdateResponse> => {
    const w = await state.ensureWorker();
    return w.updateTools();
  });

  // ---- the browser extension ----
  app.post("/extension/pair", async (req): Promise<PairingCodeIssued> => {
    if (req.caller !== "ui") throw new ApiError(403, "FORBIDDEN", "Pairing is started from the desktop app.");
    return pairing.newCode();
  });

  app.post("/extension/pair/confirm", async (req): Promise<PairingConfirmResponse> => {
    if (pairing.rateLimited(req.headers.origin ?? "")) throw new ApiError(429, "RATE_LIMITED", "Too many attempts. Wait a minute, then try again.");
    const code = bodyAs<PairingConfirmRequest>(req).code;
    const token = await pairing.confirm(typeof code === "string" ? code : "", req.headers.origin ?? "");
    if (!token) throw new ApiError(401, "UNAUTHORIZED", "That code is not valid. Ask the desktop app for a new one.");
    return { token };
  });

  // What became of a code (Task 46c): never the code itself; the UI token from the desktop app's own
  // page only. The extension token never reaches here (not one of its routes, server.ts), and a paired
  // extension's origin, which the service otherwise lets through, is refused too.
  const codeStatus = (req: FastifyRequest): PairingCodeStatus => {
    const origin = req.headers.origin;
    if (req.caller !== "ui" || origin === undefined || !SHELL_ORIGINS.has(origin)) throw new ApiError(403, "FORBIDDEN", "A pairing code's status is shown in the desktop app only.");
    const codeId = paramsOf(req).codeId;
    if (codeId !== undefined && !PAIRING_CODE_ID.test(codeId)) throw badRequest("That is not a pairing code's id.");
    return pairing.status(codeId);
  };
  app.get("/extension/pair/status", async (req) => codeStatus(req));
  app.get("/extension/pair/status/:codeId", async (req) => codeStatus(req));

  // With the service's port now, so the app can tell which browsers still hold an older one (R171).
  app.get("/extension/pairings", async (): Promise<PairedBrowsers> => {
    // Whether the pairings file can be read now (Task 68): when it cannot, the desktop app says so and
    // offers its reset; the list is what the service holds.
    const unreadable = await pairing.checkFile();
    const port = pairing.port;
    return { extensions: pairing.list(), ...(port !== undefined ? { port } : {}), ...(unreadable ? { unreadable: true as const } : {}) };
  });
  app.delete("/extension/pairings/:pid", async (req): Promise<PairingRemovedResponse> => {
    if (!(await pairing.unpair(paramsOf(req).pid ?? ""))) throw notFound("That pairing");
    // R353 d: the LAST extension unpaired — a work waiting in the browser returns as by "Cancel" (its ticket ends at
    // once, inside the call; the entry's write follows, not awaited). A window's wait is never touched. If the entry
    // cannot be written now (its project locked, the library closing) it comes back by the existing ways; the removal
    // answers as before, and the failure is a warning that names nothing of the work.
    if (pairing.list().length === 0) {
      state.session?.find?.endBrowserWait().catch(() => {
        req.log.warn("A work waiting in the browser could not be put back now; it comes back when its project is next unlocked or the library next opened.");
      });
    }
    return { removed: true };
  });

  // The extension's "profile as I scroll" list (R111): the same decision, queue and capture.progress
  // events as /projects/:id/capture, reached with the extension token only (the desktop app uses that
  // route). No browser-session (cookies) option from here; a legal basis may be given.
  app.post("/capture/browser/links", async (req): Promise<CaptureStartedResponse> => {
    if (req.caller !== "extension") throw new ApiError(403, "FORBIDDEN", "This is the browser extension's route; the desktop app queues links with /projects/:id/capture.");
    const s = state.requireWritable();
    const b = bodyOf(req);
    const projectId = str(b, "projectId", 64);
    if (!s.repo.listProjects().some((p) => p.id === projectId)) throw notFound("That project");
    // The same link listed again is queued once (R116).
    const urls = [...new Set(urlList(b, "urls", MAX_QUEUED_LINKS))];
    if (!urls.length) throw badRequest('"urls" must list at least one web address.');
    postLinksOnly(urls);
    const legalBasis = optStr(b, "legalBasis", 2000);
    // One running and one waiting links queue per paired extension; more is 429 (R116).
    const callerId = req.extensionId ?? "";
    const live = activeSlots(callerId, s.lib);
    if (live.length >= LINK_QUEUES_PER_EXTENSION) throw new ApiError(429, "RATE_LIMITED", "Links from this browser are already being captured. Wait until they have finished, then send more.");
    const slot: Slot = { lib: s.lib };
    live.push(slot);
    // A second list waits for the first; downloads from any queue share one lane per platform.
    const after = live.find((x) => x !== slot)?.done;
    try {
      return await queueLinks(s, projectId, urls, { transcribe: "project-default", ...(legalBasis ? { legalBasis } : {}) }, {
        // A link list is both browser capture and the downloader: the project must allow both (R116).
        methods: ["browser_capture", "downloader"],
        startedBy: "extension",
        ...(after ? { after } : {}),
        onQueued: (queueId, done) => {
          slot.queueId = queueId;
          slot.done = done;
        },
      });
    } catch (err) {
      linkSlots.set(callerId, (linkSlots.get(callerId) ?? []).filter((x) => x !== slot));
      throw err;
    }
  });

  app.post("/capture/browser", { bodyLimit: BROWSER_CAPTURE_BODY_LIMIT }, async (req) => {
    const s = state.requireWritable();
    const b = bodyOf(req);
    const projectId = str(b, "projectId", 64);
    if (!s.repo.listProjects().some((p) => p.id === projectId)) throw notFound("That project");
    const url = str(b, "url", 2048);
    const alsoDownload = optBool(b, "alsoDownload") ?? false;
    const movedInside = optBool(b, "movedInside") ?? false;
    const lock = s.repo.lockStopOf(projectId);
    const { signal } = s.browserSaves.stop;
    // Count the optional downloader's permission check too. A lost connection
    // ends neither this work nor its place in the move's pre-plan wait.
    s.browserSaves.pending++;
    try {
      const r = await whileOpen(s.lib, signal, async () => {
        let linkCapture;
        if (alsoDownload) {
          // A refusal can arrive after a lock (even if unlocked again) or close too.
          const checkSession = () => {
            lock.throwIfAborted();
            signal.throwIfAborted();
          };
          let worker;
          try {
            await checkCaptureAllowed(s.repo, projectId, [url]);
            checkSession();
            worker = await state.workerClient();
          } finally {
            checkSession();
          }
          linkCapture = createLinkCapture({ repo: s.repo, worker, index: s.index });
        }
        const extracted = optObj(b, "extracted");
        return captureBrowserPage(
          s.repo,
          projectId,
          {
            url,
            ...(extracted ? { extracted } : {}),
            ...(typeof b.screenshotPng === "string" ? { screenshotPng: b.screenshotPng } : {}),
            ...(typeof b.html === "string" ? { html: b.html } : {}),
            ...(movedInside ? { movedInside } : {}),
            ...(typeof b.legalBasis === "string" ? { legalBasis: b.legalBasis } : {}),
          },
          linkCapture ? { linkCapture } : {},
        ).catch((err: unknown) => {
          lock.throwIfAborted();
          // A store turn already under way can commit before close releases the library (R546).
          if (err instanceof LibraryClosedError) {
            throw new ApiError(409, "LIBRARY_CLOSED", "The app could not confirm whether the page was saved. Check the library before trying again.");
          }
          throw err;
        });
      });
      // A save already completed still answers its caller, but a replacement
      // session must never hear the original library's result.
      lock.throwIfAborted();
      if (state.session === s) {
        state.events.publish("capture.progress", { kind: "browser", projectId, sourceId: r.sourceId, status: r.status, finished: true } satisfies BrowserCaptureProgressEvent);
      }
      return r;
    } finally {
      s.browserSaves.pending--;
    }
  });
}
