import { MAX_ADDRESS_LENGTH, timeZoneName } from "@ao/core";
import {
  LibraryClosedError, ProjectLockedError, SchedulesNewerError, SchedulesUnreadableError,
  checkCaptureAllowed, listSchedules, pauseSchedule, plainReason, profileCandidates, removeSchedule, resumeSchedule,
  scheduledOptions, setSchedule, type ProfileSchedule, type ScheduleInput,
} from "@ao/library";
import {
  PROFILE_CHECK_EVERY, SCHEDULED_CHECK_TEXT, type CheckHold, type ScheduledCheckResponse, type ScheduledCheckSetRequest,
  type ScheduledChecksResponse, type ScheduledCheckView,
} from "@ao/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { ApiError, badRequest } from "../errors.js";
import type { Session } from "../state.js";
import { bodyAs, optStr, paramsOf, str, type Ctx } from "./util.js";

function setInput(req: FastifyRequest): ScheduleInput {
  const b = bodyAs<ScheduledCheckSetRequest>(req);
  const url = str(b, "url", MAX_ADDRESS_LENGTH);
  const every = PROFILE_CHECK_EVERY.find((e) => e === b.every);
  if (!every) throw badRequest(SCHEDULED_CHECK_TEXT.saveFailed);
  const legalBasis = optStr(b, "legalBasis");
  const title = optStr(b, "title");
  try {
    const options = scheduledOptions(b.options === undefined ? {} : b.options);
    return { url, every, options, ...(legalBasis !== undefined ? { legalBasis } : {}), ...(title !== undefined ? { title } : {}) };
  } catch (err) {
    if (err instanceof TypeError) throw badRequest(SCHEDULED_CHECK_TEXT.saveFailed);
    throw err;
  }
}

export function registerScheduledChecks(app: FastifyInstance, { state }: Ctx): void {
  const base = "/projects/:id/scheduled-checks";
  const holder = state.profileChecks;

  /** Guard both ends of an async request, including its error reply. A lock followed by an unlock still ends the request. */
  async function project<T>(req: FastifyRequest, work: (s: Session, id: string, guard: () => void) => Promise<T>): Promise<T> {
    if (req.caller !== "ui") throw new ApiError(403, "FORBIDDEN", "Only the desktop app can do this.");
    const s = state.requireSession();
    const id = paramsOf(req).id!;
    const locks = s.repo.lockAsksOf(id);
    const guard = () => {
      if (state.session !== s || s.closing.signal.aborted) throw new LibraryClosedError();
      if (!s.repo.isUnlocked(id) || s.repo.lockPending(id) || s.repo.lockAsksOf(id) !== locks) throw new ProjectLockedError(id);
    };
    guard();
    try {
      return await work(s, id, guard);
    } catch (err) {
      if (err instanceof SchedulesNewerError) throw new ApiError(409, "SCHEDULES_NEWER", SCHEDULED_CHECK_TEXT.newer);
      if (err instanceof SchedulesUnreadableError) throw new ApiError(500, "INTERNAL", SCHEDULED_CHECK_TEXT.unreadable);
      throw err;
    } finally {
      guard();
    }
  }

  function view(sch: ProfileSchedule, id: string, held: CheckHold | undefined): ScheduledCheckView {
    const nextDueAt = holder.nextDueAt(sch, id);
    const outcome = sch.lastOutcome;
    return {
      id: sch.id, url: sch.url, platform: sch.platform, every: sch.every, paused: sch.paused, running: holder.running(id, sch.id),
      ...(sch.title !== undefined ? { title: sch.title } : {}),
      ...(sch.options.since !== undefined ? { since: sch.options.since } : {}),
      ...(sch.lastAttempt ? { lastAttemptAt: sch.lastAttempt.at } : {}),
      ...(outcome ? { lastOutcome: outcome.kind === "failed" ? { ...outcome, reason: plainReason(outcome.code) } : outcome } : {}),
      ...(nextDueAt ? { nextDueAt } : {}), ...(held && !sch.paused ? { held } : {}),
    };
  }

  app.get(base, (req) => project(req, async (s, id, guard): Promise<ScheduledChecksResponse> => {
    const schedules = await listSchedules(s.repo, id);
    guard();
    const [candidates, held] = await Promise.all([profileCandidates(s.repo, id), schedules.length ? holder.holdOf(s, id) : undefined]);
    guard();
    const timeZone = timeZoneName(s.repo.getProject(id).timeZone ?? "");
    return { checks: schedules.map((sch) => view(sch, id, held)), candidates, ...(timeZone ? { timeZone } : {}) };
  }));

  async function changed(sch: ProfileSchedule, s: Session, id: string, guard: () => void): Promise<ScheduledCheckResponse> {
    guard();
    holder.itemsChanged();
    state.publishState();
    const held = await holder.holdOf(s, id);
    guard();
    return { check: view(sch, id, held) };
  }

  app.post(base, (req) => project(req, async (s, id, guard) => {
    state.requireWritable();
    const input = setInput(req);
    await checkCaptureAllowed(s.repo, id, [input.url]);
    guard();
    return changed(await setSchedule(s.repo, id, input), s, id, guard);
  }));
  for (const [verb, change] of [["pause", pauseSchedule], ["resume", resumeSchedule]] as const) {
    app.post(`${base}/:sid/${verb}`, (req) => project(req, async (s, id, guard) => {
      state.requireWritable();
      return changed(await change(s.repo, id, paramsOf(req).sid!), s, id, guard);
    }));
  }
  app.post(`${base}/:sid/remove`, (req) => project(req, async (s, id, guard) => {
    state.requireWritable();
    await removeSchedule(s.repo, id, paramsOf(req).sid!);
    guard();
    holder.itemsChanged();
    state.publishState();
    return { removed: true };
  }));
  // Even on a read-only library, the holder answers a held attempt with CHECK_HELD and its reason.
  app.post(`${base}/:sid/check-now`, (req) => project(req, (s, id) => holder.checkNow(state, s, id, paramsOf(req).sid!)));
}
