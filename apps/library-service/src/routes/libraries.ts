/**
 * Libraries (spec 4.5): list, create, open, close, locate (NDJSON), reconnect, move (plan, NDJSON
 * progress, delete the old copy), integrity, relink, rebuild the index; and the event stream.
 * Paths the researcher chose come back as given (R96: their own chosen path); everything else is
 * library-relative.
 */
import { basename, dirname } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  checkIntegrity,
  createLibrary,
  defaultLocationEnv,
  defaultSearchRoots,
  deleteOldCopy,
  executeMove,
  findLibrary,
  freeRoomFor,
  inCloudSyncedFolder,
  listLibraries,
  settleDamagedRegistry,
  suggestedLibraryFolder,
  planMove,
  reconnect,
  relinkMissing,
  LibraryClosedError,
  MoveNotAllowedError,
  ReadOnlyLibraryError,
  acceptMovePlan,
  isClosed,
  oldCopyMarkedFor,
  staleMoveCopyAt,
  scrubPaths,
  type IntegritySample,
  type Library,
} from "@ao/library";
import type { LibraryFolderRoomRequest, LibraryFolderRoomResponse, LibrarySuggestedFolderResponse } from "@ao/shared";
import { MOVE_NOT_FINISHED_REASON, MOVE_NOT_FINISHED_SPLIT_REASON, moveNotFinishedSplitText, moveNotFinishedText, moveStoppedBeforeSwitchReason, moveStoppedBeforeSwitchText, type OldFolderNotWritable } from "@ao/shared";
import { ApiError, badRequest, errorBody, errorLogFields, toApiError } from "../errors.js";
import { isDesktopShell, sameSecret } from "../auth.js";
import { sseFrame } from "../events.js";
import { actor, bibliographiesFor } from "../state.js";
import { cheapLocationEnv } from "./watched-folders.js";
import { ndjsonWriter, sseWriter } from "../streams.js";
import { bodyAs, bodyOf, optStr, queryOf, str, strArray, type Ctx } from "./util.js";
import { isLocalAbsolutePath } from "./local-path.js";

function libraryView(ctx: Ctx): Record<string, unknown> | undefined {
  const s = ctx.state.session;
  if (!s) return undefined;
  return {
    libraryId: s.lib.id,
    name: s.lib.name,
    mode: s.lib.mode,
    ...(s.lib.readOnlyReason ? { readOnlyReason: s.lib.readOnlyReason } : {}),
    // FR-755 (R578 (2)): the old copy of a move that has not finished: where to open the library to finish it.
    ...(s.lib.movedTo?.unfinished ? { moveUnfinishedTo: s.lib.movedTo.newRoot } : {}),
    // R590 N5: and where the move's journal at the new place is damaged, that the app cannot finish it.
    ...(s.lib.movedTo?.unfinished && s.lib.movedTo.journalDamaged ? { moveCannotFinish: true } : {}),
    // FR-068 (R607 c): the copy of a move that stopped before its old copy was marked: where the library still is.
    ...(s.lib.staleMoveOf ? { staleMoveOf: s.lib.staleMoveOf } : {}),
    // Only the holding device's name (R118): never its id, process or a user name.
    ...(s.lib.lockedBy ? { lockedBy: s.lib.lockedBy } : {}),
    // Being rebuilt, failed, or not writable (read-only): absent when the index is ready (D8).
    ...(s.indexStatus ? { index: s.indexStatus } : {}),
  };
}

/** Starts a streamed response (NDJSON or SSE) with the headers the hooks set (CORS). */
function startStream(reply: FastifyReply, contentType: string): void {
  reply.hijack();
  const headers: Record<string, string> = { "content-type": contentType, "cache-control": "no-store", "x-content-type-options": "nosniff" };
  for (const [k, v] of Object.entries(reply.getHeaders())) if (typeof v === "string") headers[k] = v;
  reply.raw.writeHead(200, headers);
}

/** An NDJSON stream whose writes wait for the client to drain (R99). */
function ndjson(reply: FastifyReply): (value: unknown) => Promise<void> {
  startStream(reply, "application/x-ndjson");
  return ndjsonWriter(reply.raw);
}

const ndjsonError = (ctx: Ctx, err: unknown) => errorBody(toApiError(err), ctx.state.roots);

/**
 * R612 m-A: a write refused for want of space or permission, by its code or one it wraps, grouped as the move's other
 * failures are (state.ts, notFinishedKind): ENOSPC, EDQUOT a full disk; EACCES, EPERM refused permission; EROFS a disk
 * that can only be read. Undefined for any other cause.
 */
function oldFolderNotWritable(err: unknown): OldFolderNotWritable | undefined {
  for (let e: unknown = err, depth = 0; e && typeof e === "object" && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (code === "ENOSPC" || code === "EDQUOT") return "disk-full";
    if (code === "EACCES" || code === "EPERM") return "permission";
    if (code === "EROFS") return "read-only-disk";
  }
  return undefined;
}

function absPath(o: Record<string, unknown>, key: string): string {
  const p = str(o, key, 4096);
  if (!isLocalAbsolutePath(p)) throw badRequest(`"${key}" must be an absolute path.`);
  return p;
}

/** A rebuild the researcher asked for, stopped because the library was closed or moved meanwhile (M4). */
const stoppedByClose = () =>
  new ApiError(409, "CONFLICT", "The rebuild stopped because the library was closed or moved. Open the library and choose \"Rebuild library from folder\" again if it is still needed.");

/** The integrity check, ended because the library was closed or moved while it confirmed its findings (R491 C b). */
const checkStoppedByClose = () =>
  new ApiError(409, "CONFLICT", "The check was stopped because the library was closed or moved. Open the library again and run the check again.");

export function registerLibraries(app: FastifyInstance, ctx: Ctx): void {
  const { state } = ctx;

  app.get("/libraries", async () => {
    // At start the last open library is being reopened (D5): the first answers wait once for that
    // attempt, at most 30 s (a network drive that does not answer); later ones answer at once and,
    // while it still runs, name it as `reopening` (I1).
    await state.waitForStartup();
    // A damaged list is set aside now, with its notice, so the chooser does not just look empty (R181 a).
    await settleDamagedRegistry(state.deps).catch((err: unknown) => state.opts.log.warn(errorLogFields(err), "the list of libraries could not be set aside"));
    const known = await listLibraries(state.deps).catch(() => []);
    // This computer's own notices, for the chooser too (Task 68 fix round 1, M1).
    await state.refreshNotices();
    return {
      libraries: known.map((e) => ({ libraryId: e.libraryId, name: e.name, lastKnownPaths: e.lastKnownPaths })),
      notices: state.notices,
      ...(state.session
        ? { current: libraryView(ctx) }
        : state.libraryBeingReopened()
          ? { current: state.libraryBeingReopened() }
          : state.reopening
          ? { reopening: state.reopening }
          : state.notFound
            ? { notFound: state.notFound }
            : {}),
    };
  });

  app.post("/libraries", async (req) => {
    const b = bodyOf(req);
    const path = absPath(b, "path");
    const name = str(b, "name", 200);
    state.roots.add(path);
    // FR-798 (R801): a later open, create or reconnect supersedes this one while it is in hand.
    return state.openSuperseding(async ({ stillWanted, check }) => {
      await state.closeLibrary();
      if (state.shuttingDown) throw new ApiError(503, "UNAVAILABLE", "The library service is shutting down.");
      await check();
      const lib = await createLibrary(path, name, state.deps, { stillWanted });
      await check(lib);
      await state.adopt(lib, { newLibrary: true, stillWanted });
      return libraryView(ctx);
    });
  });

  // R447: for "Choose a library", shown before any library is open. The folder to offer for a new library (nothing is
  // created; only whether the few candidate folders in the home folder exist and are empty is read), and the free room on
  // the disk under a folder the researcher has typed or picked (the path in the body; only the room is read).
  app.get("/libraries/suggested-folder", async (): Promise<LibrarySuggestedFolderResponse> => {
    const folder = await suggestedLibraryFolder(cheapLocationEnv()).catch(() => undefined);
    return folder ? { folder } : {};
  });

  app.post("/libraries/folder-room", async (req): Promise<LibraryFolderRoomResponse> => {
    const path = absPath(bodyAs<LibraryFolderRoomRequest>(req), "path");
    // FR-707: and whether the folder is kept in step by a cloud service, told as the Move library screen tells it.
    const [freeBytes, cloudSynced] = await Promise.all([freeRoomFor(path), inCloudSyncedFolder(path, cheapLocationEnv())]);
    return { ...(freeBytes === undefined ? {} : { freeBytes }), ...(cloudSynced ? { cloudSynced: true as const } : {}) };
  });

  app.post("/libraries/open", async (req) => {
    const path = absPath(bodyOf(req), "path");
    state.roots.add(path);
    // FR-798 (R801): a later open, create or reconnect supersedes this one while it is in hand.
    return state.openSuperseding(async ({ stillWanted, check }) => {
      await state.closeLibrary();
      await check();
      const lib = await state.openLibrary(path, stillWanted);
      await check(lib);
      await state.adopt(lib, { stillWanted });
      return libraryView(ctx);
    });
  });

  app.post("/libraries/close", async () => {
    await state.closeLibrary();
    // Closed by the researcher: the next start shows the chooser (D5).
    await state.forgetOpenLibrary();
    return { closed: true };
  });

  // Searches the usual places (or `roots`) for the library, streaming each folder found as NDJSON.
  app.post("/libraries/locate", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = bodyOf(req);
    const libraryId = str(b, "libraryId", 64);
    const given = b.roots === undefined ? undefined : strArray(b, "roots", { max: 50 }).map((r) => (isLocalAbsolutePath(r) ? r : (() => { throw badRequest('"roots" must be absolute paths.'); })()));
    let roots = given;
    if (!roots) {
      const known = (await listLibraries(state.deps).catch(() => [])).find((e) => e.libraryId === libraryId);
      roots = [...new Set([...(known?.lastKnownPaths ?? []).map((p) => dirname(p)), ...(await defaultSearchRoots(await defaultLocationEnv()))])];
    }
    const ac = new AbortController();
    const write = ndjson(reply);
    reply.raw.on("close", () => ac.abort());
    try {
      for await (const f of findLibrary(libraryId, roots, { signal: ac.signal })) await write({ found: f });
      await write({ done: true });
    } catch (err) {
      if (!ac.signal.aborted) await write(ndjsonError(ctx, err));
    }
    reply.raw.end();
  });

  app.post("/libraries/reconnect", async (req) => {
    const b = bodyOf(req);
    const path = absPath(b, "path");
    const libraryId = str(b, "libraryId", 64);
    state.roots.add(path);
    // FR-798 (R801): a later open, create or reconnect supersedes this one while it is in hand.
    const r = await state.openSuperseding(async ({ stillWanted, check, signal }) => {
      await state.closeLibrary();
      if (state.shuttingDown) throw new ApiError(503, "UNAVAILABLE", "The library service is shutting down.");
      await check();
      // FR-755 (R578): this computer's own unfinished move into this folder is finished first.
      const note = await state.finishUnfinishedMove(path);
      const folder = await state.realFolder(basename(path) === "library.json" ? dirname(path) : path);
      const r = await reconnect(path, libraryId, state.deps, { tz: state.tz, onLockLost: () => state.publishState(), signal, onRecordedLate: (late) => state.recordedLate(libraryId, folder, late) });
      await check(r.library);
      if (note) state.noteOpening(r.library, note);
      await state.adopt(r.library, { stillWanted });
      return r;
    });
    return {
      ...libraryView(ctx),
      integrity: r.integrity,
      rebuilt: r.rebuilt,
      ...(r.rebuildSkipped ? { rebuildSkipped: r.rebuildSkipped } : {}),
      ...(r.moveIncomplete ? { moveIncomplete: true } : {}),
      warnings: r.warnings.map((w) => scrubPaths(w, state.roots)),
    };
  });

  app.post("/libraries/move/plan", async (req) => {
    const s = state.requireSession();
    const dest = absPath(bodyOf(req), "dest");
    const plan = await planMove(s.lib, dest, await defaultLocationEnv(), { sourceRepo: s.repo, tz: state.tz, actor: actor(), inWriteTurn: (look) => state.lookInWriteTurn(s, look) });
    return {
      destination: plan.destination,
      perProject: plan.perProject.map((p) => ({ projectId: p.projectId, name: p.name, folder: p.folder, decision: p.decision })),
      projectsMovedAway: plan.projectsMovedAway,
      totalBytes: plan.totalBytes,
      fileCount: plan.fileCount,
    };
  });

  // Copies, verifies and switches to `dest`, streaming progress as NDJSON; the service then works on
  // the new copy. Nothing writes to the library meanwhile (R99 I5): imports are paused (the move is
  // refused if one cannot be), watches, queues and the backup scheduler stopped; afterwards they
  // start on the library now open, and the paused imports resume there.
  //
  // A move is marked as ASKED FOR at the earliest point of its request (R399 b): this route's own
  // onRequest hook, which runs right after the global one (host, origin and token checks: nothing
  // that has not passed them may change what move/status says) and before the body is read or
  // anything waits. Fastify has no earlier per-route point. The mark ends when the handler ends
  // (the move ran or was refused); a request refused before its handler (its body unreadable, the
  // global 409) ends it when its answer is sent or the connection closes.
  const asked = new Map<FastifyRequest, { handling: boolean }>();
  const endAsked = (req: FastifyRequest) => {
    if (asked.delete(req)) state.movesAsked--;
  };
  /** The destination and the screen's attempt id of a move request, when its body carries both. */
  const askedFor = (req: FastifyRequest): { dest: string; attempt: string } | undefined => {
    const b = req.body as Record<string, unknown> | null | undefined;
    if (!b || typeof b !== "object" || typeof b.dest !== "string" || typeof b.attempt !== "string") return undefined;
    if (!b.attempt || b.attempt.length > 64) return undefined;
    return { dest: b.dest, attempt: b.attempt };
  };
  /** A move refused after it was marked keeps its reason under its attempt, as executeMove's failures are (R399 c). */
  const recordRefusal = (req: FastifyRequest, error: { code: string; message: string; reason?: string }) => {
    const a = askedFor(req);
    if (a) state.recordMoveFailure({ newRoot: a.dest, attempt: a.attempt, error });
  };
  app.post(
    "/libraries/move",
    {
      onRequest: async (req: FastifyRequest, reply: FastifyReply) => {
        const mark = { handling: false };
        asked.set(req, mark);
        state.movesAsked++;
        reply.raw.once("close", () => {
          if (!mark.handling) endAsked(req);
        });
      },
      // A refusal answered before the handler ran (the global 409 while another move runs, a body
      // that could not be read): recorded before its answer goes out, so the mark never ends first.
      onSend: async (req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
        if (asked.get(req)?.handling === false && reply.statusCode >= 400 && typeof payload === "string") {
          try {
            const body = JSON.parse(payload) as { error?: { code: string; message: string; reason?: string } };
            if (body.error) recordRefusal(req, body.error);
          } catch {
            // not an error body: nothing to keep
          }
        }
        return payload;
      },
    },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const mark = asked.get(req);
      if (mark) mark.handling = true;
      let finished = false;
      try {
        await runMove(req, reply, () => (finished = true));
      } catch (err) {
        // Refused or failed before the move finished: its reason is kept before the mark ends.
        if (!finished) recordRefusal(req, errorBody(toApiError(err), state.roots).error);
        throw err;
      } finally {
        endAsked(req);
      }
    },
  );
  // A rolled-back move can still be reporting its failure when a new move starts.
  // Only the request that set the current flags may clear them and resume work.
  let moveOwner: FastifyRequest | undefined;
  const runMove = async (req: FastifyRequest, reply: FastifyReply, onFinished: () => void) => {
    if (state.moving) throw new ApiError(409, "CONFLICT", "A move of this library is already running.");
    const s = state.requireWritable();
    const b = bodyOf(req);
    const dest = absPath(b, "dest");
    const excludeProjectIds = strArray(b, "excludeProjectIds", { optional: true, max: 10_000, itemMax: 64 });
    // The screen's own id for this request: a failure is kept under it, so that a screen that lost
    // its connection can tell its own move's failure from an earlier one (R379).
    const attempt = optStr(b, "attempt", 64) ?? null;
    // From here every change is refused (503 MOVE_IN_PROGRESS, R102 N2); background work waits once the plan is
    // accepted and the move starts stopping work for itself (planningMove, R513 M1).
    // An earlier failure is kept until this move has its own outcome (R399 c).
    moveOwner = req;
    state.moving = true;
    state.planningMove = true;
    try {
      // R106 I1. The move's own client can disconnect, leaving a connected export as the only counted request.
      // FR-969. Browser saves remain changes even after their own clients disconnect.
      const bibliographies = bibliographiesFor(s);
      for (let waited = 0; state.inFlightMutating() > 1 || bibliographies.connected > 0 || s.browserSaves.pending > 0; waited += 25) {
        if (waited >= 60_000) throw new ApiError(409, "CONFLICT", "Some changes are still being made. Try the move again in a moment.");
        await new Promise((r) => setTimeout(r, 25));
      }
      const moveOpts = { deps: state.deps, excludeProjectIds, sourceRepo: s.repo, tz: state.tz, actor: actor() };
      // R503 l (FR-733): the move accepts its own plan BEFORE anything is stopped for it, a running transcription
      // included: a move refused at its plan (a destination that is not empty, a project whose rules forbid the place…)
      // leaves every piece of work as it was, and is answered as executeMove's refusals are (a line of the stream, kept as
      // the last failed move). executeMove takes its plan again after the stop below, so what the work changed meanwhile
      // (a transcription that finished and stored its transcript) is what is copied. Planning twice walks the library once
      // more: one to two seconds for 50,000 files on a local disk, more on a network disk — accepted (R513 M3), since a
      // move of that size takes minutes and the second plan is what keeps the copy list true after the stop.
      try {
        await ctx.beforeMovePlan?.();
        await acceptMovePlan(s.lib, dest, { ...moveOpts, env: await defaultLocationEnv() });
      } catch (err) {
        state.moving = false;
        state.roots.add(dest);
        const write = ndjson(reply);
        const body = ndjsonError(ctx, err);
        state.recordMoveFailure({ newRoot: dest, attempt, error: body.error });
        await write(body);
        reply.raw.end();
        return;
      }
      // FR-962. Stop new bibliography turns at acceptance, before yielding. Quiesce drains
      // a turn already running. A rollback can reopen only the original, still-live session.
      bibliographies.acceptedMoves++;
      bibliographies.writes.abort();
      const resumeBibliographies = () => {
        if (--bibliographies.acceptedMoves === 0 && state.session === s && !isClosed(s.lib)) {
          bibliographies.writes = new AbortController();
        }
      };
      try {
        await ctx.afterMovePlan?.();
      } catch (err) {
        resumeBibliographies();
        throw err;
      }
      // R513 M1: accepted — from here no background work starts until the move ends (nothing was skipped before).
      state.planningMove = false;
      let paused: Awaited<ReturnType<typeof state.quiesce>>;
      try {
        paused = await state.quiesce(s); // 409 before the stream starts when work cannot pause
      } catch (err) {
        // Refused before anything was copied: a transcription the move stopped (FR-385) runs again
        // now, in the library still open, rather than at its next open.
        resumeBibliographies();
        state.moving = false;
        state.resumeStoppedTranscriptions(s);
        throw err;
      }
      state.roots.add(dest);
      // Lines are dropped once the client is gone: the move itself always runs to its end (R102 N1).
      const write = ndjson(reply);
      const oldRoot = s.lib.root;
      let moved: Awaited<ReturnType<typeof executeMove>>;
      try {
        await ctx.beforeExecuteMove?.();
        moved = await executeMove(s.lib, dest, {
          ...moveOpts,
          env: await defaultLocationEnv(),
          ...(s.index ? { index: s.index } : {}),
          onProgress: (p) => write({ progress: p }),
        });
      } catch (err) {
        // FR-755 (R573, R578): failed once the old copy was marked as moved or closed (a later step of the switch: the
        // journal's write at the destination, the record's marking, the journal's removal). The old library cannot carry
        // on: it is closed in the service, as by "Close library", and opening the library at its new place finishes the
        // move. What the move paused waits there, as after a move whose new place could not be opened.
        // Marked: from the journal's record of the steps done, or what the old copy shows — its top's mark, or for a split
        // any moved project's mark (R583 I1).
        if (state.session === s && (isClosed(s.lib) || (await oldCopyMarkedFor(dest, oldRoot, state.deps)))) {
          state.resumeWhenOpened(dest, paused, oldRoot);
          await state.closeLibrary();
          state.moving = false;
          state.opts.log.warn(errorLogFields(err), "the move did not finish after the old copy was closed");
          const split = (excludeProjectIds?.length ?? 0) > 0;
          const body = errorBody(
            split ? new ApiError(503, "UNAVAILABLE", moveNotFinishedSplitText(), MOVE_NOT_FINISHED_SPLIT_REASON) : new ApiError(503, "UNAVAILABLE", moveNotFinishedText(), MOVE_NOT_FINISHED_REASON),
            state.roots,
          );
          state.recordMoveFailure({ newRoot: dest, attempt, error: body.error });
          await write(body);
          reply.raw.end();
          return;
        }
        // Not moved: the old library carries on as before.
        resumeBibliographies();
        state.moving = false;
        if (state.session === s) {
          state.activate(s);
          // R796: with the library's folder gone, what the move paused waits for the reopen at this place instead.
          if (!state.keepForReopenIfGone(s, paused)) {
            state.resumeBatches(paused);
            state.restartStoppedWork();
          }
        }
        // FR-068 (R607 d): stopped after its switch began and before any mark of it (the switching journal at the new
        // place, this computer's record of it, the old place unmarked and still this library): the library was not
        // switched, and the copy there is not used; a move into that folder is refused from now on. Said in its own
        // sentence (no path: it is recorded), in place of the failure's own words.
        // R612 m-A: in that state the step that failed is the mark's write into the old folder (nothing else is written
        // between the switching journal and the mark); for want of space or permission there, the sentence names that
        // cause, since another folder would only meet the same failure.
        const stopped = await staleMoveCopyAt(state.deps, dest, s.lib.id).catch(() => undefined);
        const cause = stopped ? oldFolderNotWritable(err) : undefined;
        const body = stopped
          ? errorBody(new ApiError(409, "CONFLICT", moveStoppedBeforeSwitchText(undefined, cause), moveStoppedBeforeSwitchReason(cause)), state.roots)
          : ndjsonError(ctx, err);
        state.recordMoveFailure({ newRoot: dest, attempt, error: body.error });
        await write(body);
        reply.raw.end();
        return;
      }
      const r = moved;
      const warnings = r.warnings.map((w) => scrubPaths(w, state.roots));
      const pending = state.recordMove({ oldRoot, newRoot: r.newRoot, confirmToken: r.confirmToken, warnings });
      state.forgetMoveFailure();
      onFinished();
      // The library now lives at the destination (the move closed the old copy): open it there, retrying once.
      // If it still cannot be opened, what was paused resumes once it is (R106).
      state.resumeWhenOpened(r.newRoot, paused, oldRoot);
      let lib: Library | undefined;
      for (let attempt = 0; attempt < 2 && !lib; attempt++) {
        try {
          lib = await state.openLibrary(r.newRoot);
        } catch (err) {
          state.opts.log.warn({ ...errorLogFields(err), attempt }, "the moved library could not be opened");
        }
      }
      await state.closeLibrary();
      state.moving = false;
      if (lib) {
        try {
          // Adopting it resumes the paused imports and the stopped work (resumeWhenOpened, in activate).
          await state.adopt(lib);
        } catch (err) {
          // FR-1144: the answer has begun, so it must be ended here. A failed adoption has closed the library itself.
          state.opts.log.warn(errorLogFields(err), "the moved library could not be opened");
          lib = undefined;
        }
      }
      if (!lib) {
        // Nothing is lost: the move finished and verified; the imports paused for it wait in the new
        // copy, resumable once it is opened there. The old copy is kept until its deletion is confirmed.
        await write(
          errorBody(new ApiError(503, "LIBRARY_OFFLINE", "The library was moved and verified, but it could not be opened at its new place. Open it there to continue; paused imports can be resumed then, and the old copy is kept until you confirm its deletion."), state.roots),
        );
        reply.raw.end();
        return;
      }
      await write({
        done: true,
        result: { newRoot: r.newRoot, confirmToken: r.confirmToken, expiresAt: pending.expiresAt, fileCount: r.fileCount, totalBytes: r.totalBytes, filesCopied: r.filesCopied, projectsMovedAway: r.projectsMovedAway, warnings },
      });
      reply.raw.end();
    } finally {
      if (moveOwner === req) {
        moveOwner = undefined;
        state.moving = false;
        state.planningMove = false;
        state.transcriptionList.afterMove(); // what was kicked during the move starts now (R692 M9)
      }
    }
  };

  // What is true of the moves, for a screen whose connection to its move was lost (R379): whether
  // one is running now (or was asked for and has not yet ended or been refused, R399 b); the last finished move's token (single use, 15 minutes); the last move that
  // stopped with an error (15 minutes, or until the next move starts).
  app.get("/libraries/move/status", async () => {
    const m = state.pendingMove();
    const f = state.failedMove();
    return { pending: m ?? null, running: state.moving || state.movesAsked > 0, failed: f ? { newRoot: f.newRoot, attempt: f.attempt, error: f.error } : null };
  });

  app.post("/libraries/move/delete-old", async (req) => {
    const token = str(bodyOf(req), "token", 256);
    const m = state.pendingMove();
    if (!m || !sameSecret(m.confirmToken, token)) throw new ApiError(400, "VALIDATION", "That confirmation is not valid (it is single use and expires after 15 minutes).");
    let r: Awaited<ReturnType<typeof deleteOldCopy>>;
    try {
      // The open library is passed as both: the move's own library is told the old copy went (destRepo); the library that
      // stayed after a split, when it is the one open, forgets the moved backups through its own writer (R772 M1).
      r = await deleteOldCopy(m.oldRoot, token, { deps: state.deps, ...(state.session ? { destRepo: state.session.repo, remainingRepo: state.session.repo } : {}), tz: state.tz, actor: actor() });
    } catch (err) {
      if (err instanceof MoveNotAllowedError && err.code === "old-copy-taken") state.keepMove(m);
      throw err;
    } finally {
      // A mark may have appeared (Task 50): the banner follows.
      state.publishState();
    }
    state.forgetMove();
    return { ...r, warnings: r.warnings.map((w) => scrubPaths(w, state.roots)) };
  });

  app.get("/libraries/integrity", async (req, reply) => {
    const s = state.requireSession();
    const q = queryOf(req).sample;
    let sample: IntegritySample = 0.05;
    if (q === "full") sample = "full";
    else if (q !== undefined) {
      const n = Number(q);
      if (!(n > 0 && n <= 1)) throw badRequest('"sample" must be a fraction above 0 and at most 1, or "full".');
      sample = n;
    }
    const check = async (more: { signal?: AbortSignal; onProgress?: (checked: number, total: number) => void } = {}) => {
      // A finding is read again in the write queue's turn: a change in progress is not reported (FR-420).
      let report: Awaited<ReturnType<typeof checkIntegrity>>;
      try {
        report = await checkIntegrity(s.lib, sample, { keyRing: s.ring, confirm: state.writeQueueTurn(s), ...more });
      } catch (err) {
        // Ended by a close or a move (its session is gone or replaced): said as such; a library that really is open
        // read-only keeps its own answer (R491 C b).
        // FR-749: a closed library's write queue refuses the turn with LibraryClosedError (R546 1).
        if ((err instanceof ReadOnlyLibraryError || err instanceof LibraryClosedError) && state.session !== s) throw checkStoppedByClose();
        throw err;
      }
      const projectWarnings = await state.projectWarnings(s);
      return {
        report: { ...report, errors: report.errors.map((e) => ({ path: e.path, message: scrubPaths(e.message, state.roots) })) },
        integrityWarnings: state.integrityWarnings(s),
        projectWarnings,
      };
    };
    // R641 D3: asked for NDJSON (the missing-files screen), the check says how far it is — `{progress:{checked,total}}`
    // at the start, at most every 250 ms and at the end — then `{result}` (the plain answer) or `{error}`. A client
    // that goes away aborts it (it only reads, so nothing is left behind). No time limit (R601). Every other caller
    // gets the plain answer, unchanged.
    if (!String(req.headers.accept ?? "").includes("application/x-ndjson")) return check();
    const ac = new AbortController();
    const write = ndjson(reply);
    reply.raw.on("close", () => ac.abort());
    let last = 0;
    const onProgress = (checked: number, total: number) => {
      const now = Date.now();
      if (checked !== 0 && checked !== total && now - last < 250) return;
      last = now;
      void write({ progress: { checked, total } }).catch(() => {});
    };
    try {
      await write({ result: await check({ signal: ac.signal, onProgress }) });
    } catch (err) {
      if (!ac.signal.aborted) await write(ndjsonError(ctx, err)).catch(() => {});
    }
    reply.raw.end();
  });

  // ---- interrupted changes recovery could not settle (R27): listed, and resolved by the researcher's choice ----
  app.get("/libraries/pending-writes", async () => {
    const s = state.requireSession();
    const names = new Map(s.repo.listProjects().map((p) => [p.id, p.name]));
    const list = await s.repo.pendingWrites();
    /** The source's title, where it can be read (a locked project's titles cannot: then none). */
    const titleOf = async (projectId: string, sourceId: string | undefined): Promise<string | undefined> => {
      if (!sourceId) return undefined;
      const sf = await s.repo.getSource(projectId, sourceId).catch(() => null);
      return sf?.source.title.variants[0]?.value;
    };
    const lostOf = async (p: (typeof list)[number]) =>
      Promise.all(
        (p.lost ?? []).map(async (l) => {
          const source = await titleOf(p.projectId, l.sourceId);
          return { path: l.path, now: l.now, ...(source !== undefined ? { source } : {}) };
        }),
      );
    return {
      pendingWrites: await Promise.all(list.map(async (p) => ({
        txn: p.txn,
        projectId: p.projectId,
        project: p.projectId === "*" ? "library" : (names.get(p.projectId) ?? "a project"),
        status: p.status,
        canKeep: p.canKeep,
        canRollBack: p.canRollBack,
        steps: p.steps,
        ...(p.detail ? { detail: scrubPaths(p.detail, state.roots) } : {}),
        // FR-736: what keeps its undo from completing, with the library-relative path (R503 d: shown in this list only).
        ...(p.rollback ? { rollback: p.rollback, causes: (p.causes ?? []).map((c) => ({ kind: c.kind, path: c.path, ...(c.somethingThere ? { somethingThere: true } : {}), ...(c.copyUnread ? { copyUnread: true } : {}) })) } : {}),
        // R509: it can be closed as it is; what that leaves lost, where, and what is there now.
        canClose: p.canClose,
        ...(p.canClose ? { lost: await lostOf(p) } : {}),
      }))),
    };
  });

  // R509 (FR-736): an interrupted change whose undo can never complete, closed as it is by the researcher's choice. The
  // app's own token only (the extension's reaches none of these routes); named with the project the screen showed.
  app.post("/libraries/pending-writes/:txn/close", async (req) => {
    const s = state.requireWritable();
    const txn = (req.params as { txn?: string }).txn ?? "";
    const projectId = str(bodyOf(req), "projectId", 64);
    let r: Awaited<ReturnType<typeof s.repo.closePendingWrite>>;
    try {
      r = await s.repo.closePendingWrite(txn, projectId);
    } catch (err) {
      // R528 I2: a refused attempt changed the warnings too (they follow the latest attempt): the banner says what the list says.
      state.publishState();
      throw err;
    }
    // The index was built with the change half there: rebuilt in the background, as after a roll-back.
    state.startIndexRebuild(s, true);
    state.publishState();
    return r;
  });

  app.post("/libraries/pending-writes/:txn/resolve", async (req) => {
    const s = state.requireWritable();
    const txn = (req.params as { txn?: string }).txn ?? "";
    const choice = str(bodyOf(req), "choice", 16);
    if (choice !== "roll-back" && choice !== "keep") throw badRequest('"choice" must be "roll-back" or "keep".');
    let r: Awaited<ReturnType<typeof s.repo.resolvePendingWrite>>;
    try {
      r = await s.repo.resolvePendingWrite(txn, choice);
    } catch (err) {
      // R528 I2: a refused attempt changed the warnings too (they follow the latest attempt): the banner says what the list says.
      state.publishState();
      throw err;
    }
    // The index was built with the change half there (or, kept, without it): rebuild it in the background.
    state.startIndexRebuild(s, true);
    state.publishState();
    return r;
  });

  // FR-729: a warning recovery raised, kept with the library until the researcher dismisses it; dismissed for good. Not
  // in a read-only library (it writes nothing there).
  app.post("/libraries/recovery-warnings/:id/dismiss", async (req) => {
    const s = state.requireWritable();
    const id = (req.params as { id?: string }).id ?? "";
    await s.repo.dismissRecoveryWarning(id);
    state.publishState();
    return { dismissed: true };
  });

  app.post("/libraries/relink", async (req) => {
    const s = state.requireWritable();
    const searchDir = absPath(bodyOf(req), "searchDir");
    try {
      const r = await relinkMissing(s.lib, searchDir, s.repo, { keyRing: s.ring });
      return { ...r, warnings: r.warnings.map((w) => scrubPaths(w, state.roots)) };
    } finally {
      // A mark may have appeared (Task 50): the banner follows.
      state.publishState();
    }
  });

  // "Rebuild library from folder" (spec 4.3): the index made again from the files, whatever its state.
  app.post("/libraries/rebuild-index", async () => {
    const s = state.requireWritable();
    // One already running (e.g. the open's): wait for it, then rebuild as asked (M3).
    for (let i = 0; s.indexRebuild && i < 3; i++) await s.indexRebuild.done;
    if (state.session !== s) throw stoppedByClose();
    try {
      const r = await state.rebuildIndex(s, true);
      return { indexed: r?.indexed ?? 0, lockedProjects: r?.lockedProjects.length ?? 0, errors: r?.errors.length ?? 0 };
    } catch (err) {
      // Stopped between sources because the library closed or moved (M4): said in plain words.
      if (err instanceof Error && err.name === "AbortError") throw stoppedByClose();
      throw err;
    }
  });

  // FR-783 (R735 10): "Stop waiting" for a file whose folder has not answered: only when `id` is the wait of the change in
  // progress is that change asked to end (as a lock asks it); an id that is no longer that wait stops nothing. Open to
  // any window of the session; not a change, so no audit line; nothing of it is logged.
  app.post("/libraries/source-wait/stop", async (req) => {
    const s = state.requireSession();
    const id = str(bodyOf(req), "id", 64);
    return { stopped: s.repo.stopSourceWait(id) };
  });

  // Server-sent events; read with fetch streaming and the Authorization header (never a query token).
  app.get("/events", async (req: FastifyRequest, reply: FastifyReply) => {
    const shell = isDesktopShell(req);
    const s = state.session;
    // FR-786 (R758 7): while the library's own folder does not answer, the stream opens at once with the warnings last
    // read (reading them would wait on that folder).
    if (s && !state.libraryFolderSilent()) await state.projectWarnings(s).catch(() => {});
    startStream(reply, "text/event-stream");
    // A client that falls too far behind is dropped (R99); it reconnects and gets a fresh state.
    const send = sseWriter(reply.raw);
    send(sseFrame({ type: "library.state", data: state.libraryState() }));
    const off = state.events.subscribe((e) => {
      if (!shell && e.type === "capture.progress" && e.data.kind === "page") return;
      send(sseFrame(e));
    });
    const beat = setInterval(() => send(": keep-alive\n\n"), 25_000);
    beat.unref?.();
    // The response closes when the client goes away (the request's own "close" fires once it is read).
    reply.raw.on("close", () => {
      off();
      clearInterval(beat);
    });
  });
}
