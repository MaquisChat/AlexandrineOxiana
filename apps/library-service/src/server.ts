/**
 * The local library service (spec 8.2, 2.1; Task 30): an HTTP/JSON API on 127.0.0.1 over
 * `@ao/library`, used by the desktop UI (UI token) and the browser extension (its own token).
 * Security rules (R96) live in the `onRequest` hook below and in auth.ts; errors are always
 * `{ error: { code, message, reason? } }` with absolute paths scrubbed (errors.ts).
 *
 * Request bodies are JSON, at most 1 MB, except: `POST /capture/browser` (32 MB: a full-page
 * screenshot and the page's HTML), `POST /projects/:id/sources/:sid/transcripts` (10 MB: a
 * whole edited transcript) and `POST /find/browser/file/:ticket` (Task F20a, R348: a PDF's bytes,
 * `application/pdf`, streamed to a file — that type is parsed by that route only).
 */
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { appConfigDir, clearWorkingCopies, deviceDeps, deviceNoticesIdle, onCopiesLeft, pageWorkRoot, sweepPageWork, type Deps, type LocationEnv, type openLibrary, type rebuildIndexIfNeeded, type watchLibraryFolder } from "@ao/library";
import { Pairing, SHELL_ORIGINS, bearerOf, hostAllowed, isExtensionOrigin, queryCarriesToken, sameSecret, type PairingOptions } from "./auth.js";
import { LIBRARY_HEADER } from "@ao/shared";
import { ApiError, errorBody, errorLogFields, toApiError } from "./errors.js";
import { refuseOtherLibrary } from "./routes/util.js";
import { FolderGrants } from "./folder-grants.js";
import { ServiceState, defaultWorkerProvider, type FolderGoneSeams, type WorkerProvider } from "./state.js";
import { registerAnnotations } from "./routes/annotations.js";
import { registerAppearance } from "./routes/appearance.js";
import { registerAudit } from "./routes/audit.js";
import { registerLibraryAudit } from "./routes/library-audit.js";
import { PAGE_CAPTURE_ROUTE, PAGE_STOP_ROUTE, registerPageCapture } from "./routes/page-capture.js";
import { registerCapture } from "./routes/capture.js";
import { registerScheduledChecks } from "./routes/scheduled-checks.js";
import { registerDownloads } from "./routes/downloads.js";
import { readBackgroundSettings, registerTranscriptionList } from "./routes/transcription-list.js";
import { registerCitations } from "./routes/citations.js";
import { isDocumentPreflight, registerDocuments } from "./routes/documents.js";
import { registerFieldwork } from "./routes/fieldwork.js";
import { registerGovernance } from "./routes/governance.js";
import { registerImport } from "./routes/import.js";
import { registerJobs } from "./routes/jobs.js";
import { registerLibraries } from "./routes/libraries.js";
import { isMediaRoute, mediaRequestRefusal, registerMedia } from "./media.js";
import { registerProjects } from "./routes/projects.js";
import { registerReview } from "./routes/review.js";
import { registerSources } from "./routes/sources.js";
import { registerTools } from "./routes/tools.js";
import { registerWatchedFolders } from "./routes/watched-folders.js";
import { registerFind } from "./routes/find.js";
import { registerZoteroSync } from "./routes/zotero-sync.js";
import { registerSearchSettings } from "./routes/search-settings.js";
import { registerYourLibrary } from "./routes/your-library.js";
import { emptyBrowserInbox, registerFindBrowser } from "./routes/find-browser.js";

export type { ServiceWorker, WorkerProvider } from "./state.js";

/** Default JSON body limit (R96). */
export const BODY_LIMIT = 1024 * 1024;
/** How long the orderly stop waits for the requests in flight, and for a pairing's taking back (R508 M2). */
export const IN_FLIGHT_WAIT_MS = 60_000;

export interface ServiceOptions {
  /** The UI token (main.ts reads it from standard input, R98; see startup-token.ts). */
  token: string;
  deps?: Deps;
  /** Where log lines go (JSON, one per line); default stderr. */
  logStream?: NodeJS.WritableStream;
  logLevel?: string;
  /** The media worker; null: none (worker routes answer 503). Default: the real one. */
  worker?: WorkerProvider | null;
  /** Start the worker when a library opens (default true when a provider is given). */
  autoStartWorker?: boolean;
  now?: () => Date;
  backupCheckMs?: number;
  /** How often the automatic "Look up again" pass runs while a library is open (decision 31 c; default ten minutes). */
  lookUpAgainCheckMs?: number;
  pairing?: PairingOptions;
  /** How long an import may take to reach a safe point when paused (test seam). */
  suspendTimeoutMs?: number;
  /** Opens a library (test seam). */
  openLibrary?: typeof openLibrary;
  /** How long a close waits for registered work before abandoning what can be (test seam; Task 62). */
  closeGraceMs?: number;
  /** How long the orderly stop waits for the requests in flight, and for a pairing's taking back (test seam; default IN_FLIGHT_WAIT_MS). */
  inFlightWaitMs?: number;
  /** The standalone process stops accepting helper work after the request drain or its deadline. */
  afterRequestDrain?: () => void;
  /** Rebuilds the index when needed (test seam). */
  rebuildIndexIfNeeded?: typeof rebuildIndexIfNeeded;
  /** Test seam (only when NODE_ENV is exactly "test", R47): the first quiet time before the service rebuilds a marked index again (FR-898). */
  indexQuietMs?: number;
  /** Test seam (a fake clock) for GET /libraries' wait at start. */
  startupTimer?: (fire: () => void, ms: number) => () => void;
  /** Runs right before a move starts copying (test seam). */
  beforeExecuteMove?: () => Promise<void>;
  /** Runs right before a move takes its early plan, once changes in flight have finished (test seam; R513 M1). */
  beforeMovePlan?: () => Promise<void>;
  /** Runs once a move's plan is accepted, before anything is stopped for it (test seam; R503 l, FR-733). */
  afterMovePlan?: () => Promise<void>;
  /** Test seam: how long a watched folder's new file must stay unchanged (default the library's). */
  watchStabilityMs?: number;
  /** Largest picture the content route serves (default PICTURE_MAX_BYTES; test seam). */
  pictureMaxBytes?: number;
  /** Test seam: runs on the media route after the first slice is read, right before the response starts. */
  mediaBeforeSend?: () => Promise<void>;
  /** Largest PDF the document route serves (default READER_PDF_MAX_BYTES; test seam). */
  readerPdfMaxBytes?: number;
  /** Test seam: runs on the document route after the file is opened, right before its first read. */
  documentBeforeRead?: () => Promise<void>;
  /** The grants read from standard input after the token (main.ts; R207). Default: a new, empty store. */
  folderGrants?: FolderGrants;
  /** Test seam (honoured only under NODE_ENV=test or VITEST, R47): where the cloud drives are, for the watched-folder routes. */
  watchLocationEnv?: LocationEnv;
  /** Test seam (NODE_ENV=test or VITEST only, R47): the watched-folder routes' time limit for a folder's file calls. */
  watchFsTimeoutMs?: number;
  /** Test seam (NODE_ENV=test or VITEST only, R47): how long the browser's PDF may send no byte (default FIND_BROWSER_STALL_MS; Task F20a). */
  browserStallMs?: number;
  /** Test seam (NODE_ENV=test or VITEST only, R47): how long after the ticket's check the browser's PDF must have ended (default FIND_BROWSER_TAKE_MS; R353 a). */
  browserTakeMs?: number;
  /** Test seam (only when NODE_ENV is exactly "test", R47): the download runs' sleep (the gap between downloads and every wait). */
  downloadSleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Test seam (only when NODE_ENV is exactly "test", R47): the download runs' reading of the free space (main.ts: AO_TEST_FREE_BYTES). */
  downloadFreeBytes?: (dir: string) => Promise<number | null>;
  /**
   * Test seam (only when NODE_ENV is exactly "test", R47): keeping the Mac awake's platform, `spawn` and pid. Under
   * NODE_ENV=test without it, no `caffeinate` is ever started (the platform is taken as not a Mac).
   */
  keepAwake?: { platform?: NodeJS.Platform; spawn?: typeof import("node:child_process").spawn; pid?: number };
  /** Test seam (only when NODE_ENV is exactly "test", R47): the transcription list's retry timer; returns its cancel. */
  transcriptionListTimer?: (fire: () => void, ms: number) => () => void;
  /** Test seam (only when NODE_ENV is exactly "test", R47): starts the probe of a library's own folder (FR-786). */
  watchLibraryFolder?: typeof watchLibraryFolder;
  /** Test seams (only when NODE_ENV is exactly "test", R47): the library's folder gone (FR-795, R796). */
  folderGone?: FolderGoneSeams;
}

export interface LibraryService {
  app: FastifyInstance;
  state: ServiceState;
  pairing: Pairing;
  /** Folders handed over by the shell's folder chooser, not yet used (R207; folder-grants.ts). */
  folderGrants: FolderGrants;
  /** Listens on 127.0.0.1 (only); returns the port. */
  listen(port?: number): Promise<number>;
  /** Graceful shutdown: batches cancelled, library closed (lock released), worker and watchers stopped. */
  close(): Promise<void>;
}

declare module "fastify" {
  interface FastifyRequest {
    /** Who is calling: the desktop UI, or a paired browser extension. */
    caller?: "ui" | "extension";
    /** The paired extension calling (its pairing id), for its per-caller limits (R116). */
    extensionId?: string;
  }
}

/**
 * What the extension token may reach (R96, R111). Task F20a (R348 f): the list of works waiting for a PDF from the
 * browser and the PDF itself — both with the paired Origin (neither is a no-Origin route; the list is a POST so that
 * Chrome sends it).
 */
/** During a move (FR-329, R466 M4): a change to this app's own settings, secrets, pairings or remembered choices. */
const MOVE_DEVICE_TEXT = "While the library is being moved, this app changes nothing, not even its own settings or its list of paired browsers. Try again when the move has finished.";
/** During a move: the optional tools on this computer (installed, updated, removed, or an install stopped). */
const MOVE_TOOLS_TEXT = "While the library is being moved, this app installs, updates and removes no tools, and stops none being installed. Try again when the move has finished.";
/**
 * Requests that are not GETs but write nothing (no file, no setting, nothing in a library): not changes (R466 M4).
 * FR-783 (R752 M3): stops only ask a change already running to end. A move waits for such a change,
 * so "Stop waiting", "Stop attaching" and stopping a page capture are answered during a move too.
 */
const WRITES_NOTHING = new Set([
  "POST /settings/your-library/derive",
  "POST /settings/your-library/test",
  "POST /settings/search-sources/:group/:id/test",
  "POST /libraries/source-wait/stop",
  "POST /projects/:id/attach/stop",
  `POST ${PAGE_STOP_ROUTE}`,
]);

const EXTENSION_ROUTES = new Set(["POST /capture/browser", "POST /capture/browser/links", "GET /projects", "POST /find/browser/waiting", "POST /find/browser/file/:ticket"]);
/** The browser's file route as a preflight asks for it (R353 c). */
const BROWSER_FILE_PREFLIGHT = /^\/find\/browser\/file\/[^/]+$/u;
/** Does this preflight ask to send the library's name (FR-1198)? Its `Access-Control-Request-Headers` are names separated by commas, in any case. */
function asksForLibraryHeader(req: FastifyRequest): boolean {
  return String(req.headers["access-control-request-headers"] ?? "")
    .split(",")
    .some((name) => name.trim().toLowerCase() === LIBRARY_HEADER);
}
/**
 * Extension routes reached without an Origin header (R111): Chrome sends none on a GET to a host the
 * extension has permission for. Only this read; every POST needs the paired origin.
 */
const EXTENSION_NO_ORIGIN_ROUTES = new Set(["GET /projects"]);
/** Reached without a token: the pairing code is the credential (rate-limited, 5 attempts). */
const OPEN_ROUTES = new Set(["POST /extension/pair/confirm"]);

/** Log redaction (R96): credentials never reach the log, whatever object carries them. */
const REDACT = ["authorization", "secret", "passphrase", "recoveryCode", "apiKey", "token", "code", "cookie", "ticket", "link"].flatMap((k) => [k, `*.${k}`, `*.*.${k}`, `req.headers.${k}`]);

/** Keeping awake's test seam: honoured only when NODE_ENV is exactly "test", where nothing is started without it. */
function keepAwakeSeam(opts: ServiceOptions): { keepAwake?: NonNullable<ServiceOptions["keepAwake"]> } {
  if (process.env.NODE_ENV !== "test") return {};
  return { keepAwake: opts.keepAwake ?? { platform: "linux" } };
}

/** The download runs' test seams, honoured only when NODE_ENV is exactly "test" (R47, R687 D). */
function downloadSeams(opts: ServiceOptions): { downloads?: { sleep?: ServiceOptions["downloadSleep"]; freeBytes?: ServiceOptions["downloadFreeBytes"] } } {
  const testing = process.env.NODE_ENV === "test";
  if (!testing || (!opts.downloadSleep && !opts.downloadFreeBytes)) return {};
  return { downloads: { ...(opts.downloadSleep ? { sleep: opts.downloadSleep } : {}), ...(opts.downloadFreeBytes ? { freeBytes: opts.downloadFreeBytes } : {}) } };
}

export async function createService(opts: ServiceOptions): Promise<LibraryService> {
  const deps = opts.deps ?? deviceDeps(appConfigDir());
  // A notice raised while this device's identity was read (Task 68) is written before the first state.
  await deviceNoticesIdle();
  // Task F20a (R348 f iv): what a browser's PDF left in its inbox (a crash, a kill) goes at the start.
  await emptyBrowserInbox(deps.appConfigDir);
  // An unsafe or inaccessible work folder must not prevent the desktop app opening.
  try {
    await sweepPageWork(pageWorkRoot(deps.appConfigDir));
  } catch {
    // makeWorkFolder checks the directory again before use.
  }
  const app = Fastify({
    bodyLimit: BODY_LIMIT,
    // Never echo request bodies or query strings into the log.
    logger: {
      level: opts.logLevel ?? "info",
      ...(opts.logStream ? { stream: opts.logStream } : {}),
      redact: { paths: REDACT, censor: "[redacted]" },
      serializers: {
        // A media ticket is a credential carried in the path (R135): never logged.
        req: (req: { method?: string; url?: string }) => ({ method: req.method, url: logUrl(req.url ?? "") }),
        res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
      },
    },
    // A proxy is never in front of this service: the socket address is the client.
    trustProxy: false,
    // An address Fastify cannot route (bad percent-encoding, an overlong part): our error shape, and
    // never the address itself echoed back (it may carry a media ticket, R135).
    frameworkErrors: (_err, _req, reply) => {
      void (reply as FastifyReply).status(400).send(errorBody(new ApiError(400, "VALIDATION", "That address is not valid."), []));
    },
    // Open event streams must not keep a shutdown waiting.
    forceCloseConnections: true,
  });
  // Decision 38 (b): the working copies a crash left in the private folder of this computer go at the start too,
  // whichever library they came from. Not waited for (an interrupted import can leave very many files); every opening of
  // a library for writing waits for it (the library's repo.ts, `sweep`).
  onCopiesLeft((leftovers) => app.log.warn({ leftovers }, "working copies in the private folder could not be removed; the next clearing tries again"));
  void clearWorkingCopies();
  const workerProvider = opts.worker === undefined ? defaultWorkerProvider() : opts.worker;
  const state = new ServiceState({
    deps,
    worker: workerProvider,
    autoStartWorker: opts.autoStartWorker ?? opts.worker === undefined,
    now: opts.now ?? (() => new Date()),
    backupCheckMs: opts.backupCheckMs ?? 60 * 60_000,
    ...(opts.lookUpAgainCheckMs !== undefined ? { lookUpAgainCheckMs: opts.lookUpAgainCheckMs } : {}),
    ...(opts.watchStabilityMs !== undefined ? { watchStabilityMs: opts.watchStabilityMs } : {}),
    ...(opts.suspendTimeoutMs !== undefined ? { suspendTimeoutMs: opts.suspendTimeoutMs } : {}),
    ...(opts.openLibrary ? { openLibrary: opts.openLibrary } : {}),
    ...(opts.closeGraceMs !== undefined ? { closeGraceMs: opts.closeGraceMs } : {}),
    ...(opts.rebuildIndexIfNeeded ? { rebuildIndexIfNeeded: opts.rebuildIndexIfNeeded } : {}),
    ...(opts.startupTimer ? { startupTimer: opts.startupTimer } : {}),
    ...downloadSeams(opts),
    ...keepAwakeSeam(opts),
    ...(process.env.NODE_ENV === "test" && opts.transcriptionListTimer ? { transcriptionListTimer: opts.transcriptionListTimer } : {}),
    ...(process.env.NODE_ENV === "test" && opts.watchLibraryFolder ? { watchLibraryFolder: opts.watchLibraryFolder } : {}),
    ...(process.env.NODE_ENV === "test" && opts.folderGone ? { folderGone: opts.folderGone } : {}),
    ...(process.env.NODE_ENV === "test" && opts.indexQuietMs !== undefined ? { indexQuietMs: opts.indexQuietMs } : {}),
    // The logger itself (R775): every call of it is one the log-fields guard reads.
    log: app.log,
  });
  const pairing = new Pairing(deps.appConfigDir, opts.pairing);
  const folderGrants = opts.folderGrants ?? new FolderGrants();
  await pairing.load();
  // Keeping the Mac awake follows the researcher's setting from the start (default on).
  state.setKeepAwakeSetting((await readBackgroundSettings(deps.appConfigDir)).keepAwake);
  let port: number | undefined;
  /** Set when shutdown starts: new requests are refused before the library is closed (R98). */
  let closingNow = false;
  /** Requests being answered (event streams excepted): shutdown waits for them (R101 M7). */
  let inFlight = 0;
  /** Of those, the ones that may change something (not GET/HEAD/OPTIONS): a move waits for them (R106 I1). */
  let inFlightMutating = 0;
  state.inFlightMutating = () => inFlightMutating;
  let idleWaiters: Array<() => void> = [];
  const requestEnded = () => {
    inFlight--;
    if (inFlight === 0) for (const w of idleWaiters.splice(0)) w();
  };

  const fail = (reply: FastifyReply, e: ApiError) => reply.status(e.status).send(errorBody(e, state.roots));
  /**
   * No pairing could be read since start, and the file still cannot be read: looked at again on each
   * such request, so it heals by itself (M5). Pairings already read keep being checked as usual.
   */
  const pairingsUnreadable = async () => pairing.notLoaded && (await pairing.checkFile());
  const PAIRINGS_UNREADABLE = new ApiError(503, "UNAVAILABLE", "This computer's list of paired browsers cannot be read right now. Your browser stays paired; try again in a moment, or open the desktop app's “Browser extension” page.");

  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.routeOptions.url === PAGE_CAPTURE_ROUTE || req.routeOptions.url === PAGE_STOP_ROUTE) reply.header("Cache-Control", "no-store");
    if (closingNow) return fail(reply, new ApiError(503, "UNAVAILABLE", "The library service is shutting down."));
    // The media route itself, by its own configuration (R140 3): no path test decides who skips the token.
    const isMedia = isMediaRoute(req);
    // Event streams and media streams may stay open for hours: shutdown does not wait for them
    // (media streams end when their tickets are revoked, at the start of shutdown).
    if ((req.url.split("?")[0] ?? "") !== "/events" && !isMedia) {
      inFlight++;
      reply.raw.once("close", requestEnded);
    }
    // 1. DNS rebinding: only our own host names, on our port.
    if (!hostAllowed(req.headers.host, port)) return fail(reply, new ApiError(403, "FORBIDDEN", "This host name is not allowed."));
    // Media addresses (R135): the ticket in the path is the credential; their own Origin and
    // fetch-metadata rules (media.ts); no token is looked at.
    if (isMedia) {
      const refused = mediaRequestRefusal(req);
      if (refused) return fail(reply, refused);
      const o = req.headers.origin;
      if (o !== undefined) reply.header("Access-Control-Allow-Origin", o).header("Vary", "Origin");
      return;
    }
    // 2. Origin: the desktop shell, or a paired extension (an unpaired one only to confirm pairing).
    const origin = req.headers.origin;
    const route = `${req.method} ${req.routeOptions.url ?? ""}`;
    // A preflight has no route of its own: it is judged by the route it asks for.
    const path = req.url.split("?")[0] ?? "";
    const preflightOpen = req.method === "OPTIONS" && OPEN_ROUTES.has(`POST ${path}`);
    if (origin !== undefined) {
      const allowed = () => SHELL_ORIGINS.has(origin) || pairing.isPairedOrigin(origin) || ((OPEN_ROUTES.has(route) || preflightOpen) && isExtensionOrigin(origin));
      let ok = allowed();
      // The pairings file cannot be read (Task 68 fix round 1, M5): an extension is told so, never
      // refused as unpaired, so that it keeps its token; nothing is let through. When the check finds
      // the file readable again, the origin is judged again on what was just read (round 2, Rm1).
      if (!ok && isExtensionOrigin(origin) && pairing.notLoaded) {
        if (await pairingsUnreadable()) return fail(reply, PAIRINGS_UNREADABLE);
        ok = allowed();
      }
      if (!ok) return fail(reply, new ApiError(403, "FORBIDDEN", "Requests from this origin are not allowed."));
      reply.header("Access-Control-Allow-Origin", origin).header("Vary", "Origin");
      if (req.method === "OPTIONS") {
        return reply
          .status(204)
          .header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE")
          // `range` only for the shell's preflight of the document route (Task R5 review I1); `x-ao-page` only for a paired
          // extension's preflight of the browser's file route (R353 c: the tab's address; Chrome does not ask, another
          // browser may).
          // The library's name (FR-1198) only for the shell, on any of its paths, and only when the preflight asks for it:
          // every other preflight is answered exactly as before.
          .header(
            "Access-Control-Allow-Headers",
            (SHELL_ORIGINS.has(origin) && isDocumentPreflight(req) ? "authorization, content-type, range" : pairing.isPairedOrigin(origin) && BROWSER_FILE_PREFLIGHT.test(path) ? "authorization, content-type, x-ao-page" : "authorization, content-type") +
              (SHELL_ORIGINS.has(origin) && asksForLibraryHeader(req) ? `, ${LIBRARY_HEADER}` : ""),
          )
          .header("Access-Control-Max-Age", "600")
          .send();
      }
    }
    // 3. Credentials only in the Authorization header.
    if (queryCarriesToken(req.url)) return fail(reply, new ApiError(401, "UNAUTHORIZED", "Credentials are accepted only in the Authorization header."));
    if (OPEN_ROUTES.has(route)) {
      if (!origin || !isExtensionOrigin(origin)) return fail(reply, new ApiError(403, "FORBIDDEN", "Pairing is confirmed from the browser extension."));
      return;
    }
    const token = bearerOf(req.headers.authorization);
    if (!token) return fail(reply, new ApiError(401, "UNAUTHORIZED", "A valid token is needed."));
    if (sameSecret(token, opts.token)) {
      req.caller = "ui";
      return;
    }
    // While no pairing could be read (the file unreadable since start), EVERY request with a token
    // other than the desktop app's gets the same 503, never 401 (an extension forgets its token on a
    // 401): nothing is let through, and nothing tells a known token from an unknown one (M5).
    if (await pairingsUnreadable()) return fail(reply, PAIRINGS_UNREADABLE);
    const ext = pairing.extensionFor(token);
    if (!ext) return fail(reply, new ApiError(401, "UNAUTHORIZED", "A valid token is needed."));
    // 4. The extension token: its own routes only, from its own origin.
    if (!EXTENSION_ROUTES.has(route)) return fail(reply, new ApiError(403, "FORBIDDEN", "The browser extension cannot use this."));
    // From its own origin; with none at all only where Chrome omits it (R111). A different one: 403.
    const originOk = origin === ext.origin || (origin === undefined && EXTENSION_NO_ORIGIN_ROUTES.has(route));
    if (!originOk) return fail(reply, new ApiError(403, "FORBIDDEN", origin === undefined ? "Requests from the browser extension must carry its origin." : "This token belongs to another extension."));
    req.caller = "extension";
    req.extensionId = ext.id;
    // R171: the pairing keeps the port its browser reaches the service on (the app's pairing screen
    // compares it with the port now). Not awaited: the request never waits for it, and its answer
    // (a capture refused for a locked project included) is exactly what it would be without it. A
    // failed write is logged, never a reason to refuse.
    if (port !== undefined && ext.port !== port) {
      pairing.noteReachedOnCurrentPort(ext.id).catch(() => {
        app.log.warn("A paired browser's new port could not be saved; the browser works, but the app may keep saying its port changed.");
      });
    }
  });

  // During a library move nothing may change anything (R102 N2): every non-read request waits it out.
  // A change is counted as in flight only once its body has been read (R108), so a slow upload
  // never holds up a move: it is refused here if a move started meanwhile.
  app.addHook("preHandler", async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
    const route = `${req.method} ${req.routeOptions.url ?? ""}`;
    // Asked with a body, but they write nothing anywhere: answered as at any other time (R466 M4).
    if (WRITES_NOTHING.has(route)) return;
    if (state.moving) {
      if (route === "POST /libraries/move") return fail(reply, new ApiError(409, "CONFLICT", "A move of this library is already running."));
      // A change on this computer outside the library is refused too (R102 N2), in words that do not
      // suggest the change belongs to the library being moved (FR-329, R466 M4).
      const url = req.routeOptions.url ?? "";
      const message = /^\/tools\//.test(url) ? MOVE_TOOLS_TEXT : /^\/(settings|secrets|extension)\//.test(url) || route === "PUT /find/screen" ? MOVE_DEVICE_TEXT : "The library is being moved. Try again when the move has finished.";
      return fail(reply, new ApiError(503, "MOVE_IN_PROGRESS", message));
    }
    // Page capture tracks both permission checks and the save in the work registry.
    // An accepted move can cancel a stalled browser check without waiting for its POST.
    if (route === `POST ${PAGE_CAPTURE_ROUTE}`) return;
    inFlightMutating++;
    reply.raw.once("close", () => inFlightMutating--);
  });

  // FR-1198: a request may name the library it was made for (the header LIBRARY_HEADER). When another library is open
  // it is refused here, before its handler runs, so nothing of the open library is read or written for it. After the
  // hook above: a move refuses first. Not async, and nothing is waited for: the handler starts in the same step as the
  // comparison. `state.session` and not `requireSession()`: a lock of an encrypted project is answered while the
  // library's folder is gone (routes/projects.ts), which `requireSession()` would refuse. With no library open the
  // handler gives its own answer, as without the header. The header's value is never logged or put into an answer.
  app.addHook("preHandler", (req: FastifyRequest, _reply: FastifyReply, done: (err?: Error) => void) => {
    const named = req.headers[LIBRARY_HEADER];
    const s = state.session;
    if (named === undefined || !s) return done();
    try {
      refuseOtherLibrary(s, { libraryId: named });
    } catch (err) {
      return done(err as Error);
    }
    done();
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    const e = toApiError(err);
    // A file response that failed before its first byte: its content headers (already copied to the
    // raw response when a stream was handed over) must not describe the error body (R140 5).
    if (!reply.raw.headersSent) {
      for (const h of ["content-type", "content-length", "content-range", "content-disposition", "content-security-policy", "accept-ranges"]) {
        reply.removeHeader(h);
        reply.raw.removeHeader(h);
      }
    }
    if (e.status >= 500) req.log.error(errorLogFields(err), "request failed");
    // FR-701 (i): a change whose own undo failed in this request raised a warning: the main screen is told at once.
    try {
      state.publishIfWarningsChanged();
    } catch {
      // never in the way of the answer
    }
    void fail(reply, e);
  });
  app.setNotFoundHandler((_req, reply) => fail(reply, new ApiError(404, "NOT_FOUND", "There is no such route.")));

  const ctx = { state, pairing, token: opts.token, folderGrants, ...(opts.watchLocationEnv ? { watchLocationEnv: opts.watchLocationEnv } : {}), ...(opts.watchFsTimeoutMs !== undefined ? { watchFsTimeoutMs: opts.watchFsTimeoutMs } : {}), ...(opts.beforeExecuteMove ? { beforeExecuteMove: opts.beforeExecuteMove } : {}), ...(opts.beforeMovePlan ? { beforeMovePlan: opts.beforeMovePlan } : {}), ...(opts.afterMovePlan ? { afterMovePlan: opts.afterMovePlan } : {}), ...(opts.pictureMaxBytes !== undefined ? { pictureMaxBytes: opts.pictureMaxBytes } : {}), ...(opts.mediaBeforeSend ? { mediaBeforeSend: opts.mediaBeforeSend } : {}), ...(opts.readerPdfMaxBytes !== undefined ? { readerPdfMaxBytes: opts.readerPdfMaxBytes } : {}), ...(opts.documentBeforeRead ? { documentBeforeRead: opts.documentBeforeRead } : {}), ...(opts.browserStallMs !== undefined ? { browserStallMs: opts.browserStallMs } : {}), ...(opts.browserTakeMs !== undefined ? { browserTakeMs: opts.browserTakeMs } : {}) };
  registerLibraries(app, ctx);
  registerProjects(app, ctx);
  registerSources(app, ctx);
  registerAnnotations(app, ctx);
  registerCapture(app, ctx);
  registerScheduledChecks(app, ctx);
  registerDownloads(app, ctx);
  registerTranscriptionList(app, ctx);
  registerImport(app, ctx);
  registerReview(app, ctx);
  registerGovernance(app, ctx);
  registerAudit(app, ctx);
  registerLibraryAudit(app, ctx);
  registerFieldwork(app, ctx);
  registerCitations(app, ctx);
  registerAppearance(app, ctx);
  registerJobs(app, ctx);
  const { browserBusy } = registerTools(app, ctx);
  registerPageCapture(app, ctx, browserBusy);
  registerMedia(app, ctx);
  registerDocuments(app, ctx);
  registerWatchedFolders(app, ctx);
  registerFind(app, ctx);
  registerZoteroSync(app, ctx);
  registerSearchSettings(app, ctx);
  registerYourLibrary(app, ctx);
  registerFindBrowser(app, ctx);

  let closing: Promise<void> | undefined;
  const inFlightWaitMs = opts.inFlightWaitMs ?? IN_FLIGHT_WAIT_MS;
  return {
    app,
    state,
    pairing,
    folderGrants,
    async listen(p = 0) {
      await app.listen({ host: "127.0.0.1", port: p });
      const addr = app.server.address();
      port = typeof addr === "object" && addr ? addr.port : p;
      pairing.setPort(port);
      return port;
    },
    close() {
      closingNow = true;
      state.shuttingDown = true;
      // Every media ticket ends as the service stops (R135 2), and with them their streams.
      state.media.revokeAll();
      // So do the folder choices not yet used (R207): their paths are forgotten.
      folderGrants.clear();
      closing ??= (async () => {
        // FR-749 (R546 3): first, the library session begins to close: an attach waiting on a lookup is cancelled at
        // once (it no longer holds the stop for a minute) and the lookup client sends nothing more; a change in its store
        // turn is still waited for below, as every request in flight.
        const open = state.session;
        if (open) await state.beginClosing(open);
        // Requests are refused from here on; those already in progress finish (a library being
        // opened is then refused and released); then running work is paused and the library closed.
        if (inFlight > 0) await new Promise<void>((r) => {
          idleWaiters.push(r);
          setTimeout(r, inFlightWaitMs).unref?.();
        });
        opts.afterRequestDrain?.();
        await state.shutdown();
        // A browser's port being recorded (R171) finishes its atomic write before the service exits. A pairing being taken
        // back (FR-718) is waited for no longer than a request in flight (R508 M2): a save that never lands must not hold
        // the stop for ever; the pairing stays unusable meanwhile, as it is in memory.
        await pairing.idle(inFlightWaitMs);
        // A device-level notice being written (Task 68) is not lost at shutdown.
        await deviceNoticesIdle();
        await app.close();
      })();
      return closing;
    },
  };
}

export type RouteContext = { state: ServiceState; pairing: Pairing; token: string; folderGrants: FolderGrants; watchLocationEnv?: LocationEnv; watchFsTimeoutMs?: number; beforeExecuteMove?: () => Promise<void>; beforeMovePlan?: () => Promise<void>; afterMovePlan?: () => Promise<void>; pictureMaxBytes?: number; mediaBeforeSend?: () => Promise<void>; readerPdfMaxBytes?: number; documentBeforeRead?: () => Promise<void>; browserStallMs?: number; browserTakeMs?: number };

/** A path with its percent-encoding undone (as far as it decodes), so a spelling cannot hide anything. */
function decodedPath(path: string): string {
  let cur = path;
  for (let i = 0; i < 4; i++) {
    let next: string;
    try {
      next = decodeURIComponent(cur);
    } catch {
      return cur;
    }
    if (next === cur) return cur;
    cur = next;
  }
  return cur;
}

/** Whether a request path is (any spelling of) a media address: `/media/…`, decoded, any case, repeated slashes. */
export function isMediaPath(url: string): boolean {
  const path = url.split("?")[0] ?? "";
  return path.startsWith("/media/") || /^\/+media\//i.test(decodedPath(path));
}

/**
 * Whether a request path is (any spelling of) the browser's file address (Task F20a, R348 f): `/find/browser/file/…`,
 * decoded, any case, repeated or backward slashes — its ticket is a credential carried in the path.
 */
function isBrowserFilePath(path: string): boolean {
  const file = /^[/\\]+find[/\\]+browser[/\\]+file(?:[/\\]|$)/iu;
  return file.test(path) || file.test(decodedPath(path));
}

/**
 * The path of a request as logged (R135): no query string; any spelling of a media address
 * becomes `/media/[redacted]`, and of the browser's file address `/find/browser/file/[redacted]`
 * (Task F20a: its ticket, 32 hex, is shorter than the run below); and anywhere else, a run of 40 or
 * more ticket characters (no id of ours is that long) is replaced too, so a ticket sent to another
 * route is not logged either. R353 b: and, in the path as decoded, every run of exactly 32 hexadecimal
 * digits (either case) that is not part of a longer run of ticket characters — so every segment that is
 * exactly 32 hex, wherever it stands (no route of ours has such a segment that is not a ticket), and such a
 * run beside other characters in its segment (`<ticket>;x`) — is written `[redacted]`.
 */
const HEX32 = /(?<![A-Za-z0-9_-])[0-9A-Fa-f]{32}(?![A-Za-z0-9_-])/gu;

export function logUrl(url: string): string {
  const path = url.split("?")[0] ?? "";
  if (isMediaPath(path)) return "/media/[redacted]";
  if (isBrowserFilePath(path)) return "/find/browser/file/[redacted]";
  // A misplaced address in either id must not be logged, including on a rejected request.
  const decoded = decodedPath(path);
  if (/\/page-capture(?:\/|$)/iu.test(path) || /\/page-capture(?:\/|$)/iu.test(decoded)) return PAGE_CAPTURE_ROUTE;
  // An encoded separator could split a ticket into halves shorter than 40: then every run of 16 or
  // more ticket characters is replaced (review M4).
  const run = /%2f|%5c/i.test(path) ? /[A-Za-z0-9_-]{16,}/g : /[A-Za-z0-9_-]{40,}/g;
  return decoded.replace(HEX32, "[redacted]").replace(run, "[redacted]");
}
