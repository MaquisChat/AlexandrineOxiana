/**
 * Scheduled profile checks (Phase 2, stage 1, Task 2): which captured profiles the app checks again by itself, kept in
 * the project as `<Project>/schedules.json` (0600: it holds addresses and handles, R19) or, in an encrypted project,
 * sealed whole with the project key as `schedules.json.enc` (as the pseudonym map, pseudonyms.ts), in the form
 * `{ formatVersion: 1, schedules: ProfileSchedule[] }`. A missing file is no schedule; a newer `formatVersion` is
 * refused for reading and for every change (`SchedulesNewerError`), and the file is left as it is.
 *
 * Every change is one governed, audited change through `runMutation` (R26; the model is automation.ts): `schedule.set`
 * asks the store decision a profile capture asks (so a set without a legal basis the rules need is refused and
 * audited; with comments, the store is asked as identifiable and a legal basis is needed at once, as a capture with
 * comments needs one), the five others ask a store of nothing identifying: allowed in every project whose rules can be
 * read, whatever they say (an expired protocol, a platform not approved, a method switched off), so that an outcome can
 * be recorded, and a schedule paused or removed, in a project whose captures are refused (Ruling R827 (5)); refused,
 * like every change, where the rules cannot be read. An audit entry names the
 * schedule (its entity), the platform and the interval (a set) or the outcome's kind (an outcome), and nothing else:
 * never an address, a handle, a title, a legal basis or a reason text (R177).
 *
 * Nothing is cached: every read reads the file again, and a locked encrypted project's schedules cannot be read
 * (ProjectLockedError; R30, R50).
 */
import { isDeepStrictEqual } from "node:util";
import { classifyUrl, effectivePolicy, newId, nonBlank, parseGovernance, type GovernanceConfig } from "@ao/core";
import {
  CAPTURE_BROWSERS,
  CAPTURE_CONTENT_TYPES,
  DOWNLOAD_QUALITIES,
  PROFILE_CHECK_EVERY,
  SPEECH_MODELS,
  type ProfileCheckEvery,
  type ProfileFieldsChanged,
  type ScheduledCaptureOptions,
  type ScheduledCheckOutcome,
} from "@ao/shared";
import { plainReason } from "../capture/errors.js";
import { InvalidInputError, NotFoundError } from "./errors.js";
import { decryptBytes, readMaybe } from "./io.js";
import { runMutation, type MutateRequest, type Tx } from "./mutate.js";
import type { ProjectState, RepoCore } from "./state.js";

export interface ProfileSchedule {
  id: string;
  url: string;
  platform: "youtube" | "instagram" | "tiktok";
  title?: string;
  every: ProfileCheckEvery;
  options: ScheduledCaptureOptions;
  legalBasis?: string;
  setAt: string;
  resumedAt?: string;
  paused: boolean;
  lastAttempt?: { at: string; trigger: "scheduled" | "now"; runId?: string };
  lastOutcome?: ScheduledCheckOutcome;
}

export interface ScheduleInput {
  url: string;
  every: ProfileCheckEvery;
  options: ScheduledCaptureOptions;
  legalBasis?: string;
  title?: string;
}

/** The project's schedules were saved by a newer version of the app: they are neither read nor changed here. */
export class SchedulesNewerError extends Error {
  override name = "SchedulesNewerError";
  constructor() {
    super("The scheduled checks of this project were saved by a newer version of the app");
  }
}

const FORMAT_VERSION = 1;
const PLATFORMS: ReadonlySet<string> = new Set(["youtube", "instagram", "tiktok"]);
/** The legal-basis category of a profile's data, as a profile capture reads the rules' default (R41). */
const LEGAL_CATEGORY = "social-media";
/**
 * The five changes that store nothing identifying: allowed in every project whose rules can be read, whatever they say
 * (an expired protocol, a platform not approved, a method switched off; R827 (5)); refused, like every change, where the
 * rules cannot be read (no fallback policy is passed: fail closed).
 */
const PLAIN_STORE: MutateRequest = { action: "store", store: { identifiable: false, hasLocation: false } };

interface SchedulesFile {
  formatVersion: 1;
  schedules: ProfileSchedule[];
}

const relOf = (core: RepoCore, st: ProjectState) => `${st.rel}/${core.encrypted(st) ? "schedules.json.enc" : "schedules.json"}`;

/** A file that is not a schedules file: a fixed text, never the parser's (which can quote the file's content). */
export class SchedulesUnreadableError extends Error {
  override name = "SchedulesUnreadableError";
  constructor() {
    super("The scheduled checks of this project could not be read");
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function readBody(text: string): ProfileSchedule[] {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new SchedulesUnreadableError();
  }
  if (!isObj(body)) throw new SchedulesUnreadableError();
  const v = body.formatVersion;
  if (typeof v === "number" && Number.isInteger(v) && v > FORMAT_VERSION) throw new SchedulesNewerError();
  if (v !== FORMAT_VERSION || !Array.isArray(body.schedules)) throw new SchedulesUnreadableError();
  const ids = new Set<string>();
  const urls = new Set<string>();
  for (const s of body.schedules as unknown[]) {
    if (!isObj(s) || typeof s.id !== "string" || typeof s.url !== "string" || !PLATFORMS.has(s.platform as string)) throw new SchedulesUnreadableError();
    if (!(PROFILE_CHECK_EVERY as readonly unknown[]).includes(s.every) || typeof s.paused !== "boolean" || !isObj(s.options)) throw new SchedulesUnreadableError();
    if (ids.has(s.id) || urls.has(s.url)) throw new SchedulesUnreadableError();
    ids.add(s.id);
    urls.add(s.url);
    if (!isInstant(s.setAt) || (s.resumedAt !== undefined && !isInstant(s.resumedAt))) throw new SchedulesUnreadableError();
    if ((s.title !== undefined && typeof s.title !== "string") || (s.legalBasis !== undefined && typeof s.legalBasis !== "string")) throw new SchedulesUnreadableError();
    // The options, the last attempt and the last outcome: exactly what the changes below can write, nothing more.
    if (!writtenAs(s.options, scheduledOptions)) throw new SchedulesUnreadableError();
    if (s.lastAttempt !== undefined && !writtenAs(s.lastAttempt, attemptOf)) throw new SchedulesUnreadableError();
    if (s.lastOutcome !== undefined && !writtenAs(s.lastOutcome, outcomeOf)) throw new SchedulesUnreadableError();
  }
  return body.schedules as ProfileSchedule[];
}

/** An instant in the one form this file keeps (`Date.toISOString()`: UTC with milliseconds). */
const isInstant = (v: unknown): boolean => typeof v === "string" && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString() === v;

/** Whether `v` is what `check` would write for it: accepted, with no key or value of its own beside. */
function writtenAs(v: unknown, check: (v: unknown) => unknown): boolean {
  try {
    return isDeepStrictEqual(check(v), v);
  } catch {
    return false;
  }
}

/** A last attempt as stored: its instant, its trigger, and the run id when there is one. */
function attemptOf(a: unknown): ProfileSchedule["lastAttempt"] {
  if (!isObj(a)) throw new TypeError("an attempt must be an object");
  return { at: moment(a.at, "at"), trigger: trigger(a.trigger), ...(a.runId !== undefined ? { runId: text(a.runId, "runId") } : {}) };
}

/**
 * The schedules file's text with every schedule paused and no resume instant, everything else as it was (a restored
 * copy's schedules, which would otherwise check the same profiles as the original's). Null for a file the read refuses
 * (one that cannot be read, or a newer one): such a file is kept as it is.
 */
export function pausedSchedulesText(text: string): string | null {
  let list: ProfileSchedule[];
  try {
    list = readBody(text);
  } catch {
    return null;
  }
  const schedules = list.map((s) => {
    const next: ProfileSchedule = { ...s, paused: true };
    delete next.resumedAt;
    return next;
  });
  const body: SchedulesFile = { formatVersion: FORMAT_VERSION, schedules };
  return JSON.stringify(body);
}

/** Reads the list (as `loadPseudonyms` reads): a locked encrypted project is refused before anything is read. */
async function readList(core: RepoCore, st: ProjectState): Promise<ProfileSchedule[]> {
  core.assertUnlocked(st);
  const raw = await readMaybe(core.abs(relOf(core, st))).catch(() => { throw new SchedulesUnreadableError(); });
  if (!raw) return [];
  if (!core.encrypted(st)) return readBody(raw.toString("utf8"));
  const { key, keyId } = core.key(st);
  let plain: Buffer;
  try {
    plain = await decryptBytes((id) => (id === keyId ? key : undefined), raw);
  } catch {
    throw new SchedulesUnreadableError();
  }
  return readBody(plain.toString("utf8"));
}

/** Writes the whole list, inside the change: sealed in an encrypted project, 0600 in either. */
async function writeList(core: RepoCore, tx: Tx, schedules: ProfileSchedule[]): Promise<void> {
  const body: SchedulesFile = { formatVersion: FORMAT_VERSION, schedules };
  await tx.writeFile(relOf(core, tx.state), JSON.stringify(body), { encrypt: core.encrypted(tx.state), mode: 0o600 });
}

/** The project's rules as a profile capture reads them (`projectPolicy`); null when they cannot be read. */
async function policyOf(core: RepoCore, st: ProjectState): Promise<GovernanceConfig | null> {
  try {
    const raw = await readMaybe(core.abs(`${st.rel}/governance.yaml`));
    return raw ? effectivePolicy(parseGovernance(raw.toString("utf8"))).policy : null;
  } catch {
    return null;
  }
}

// ---- checking what is given ----

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function oneOf<T>(v: unknown, list: readonly T[], what: string): T {
  if (!(list as readonly unknown[]).includes(v)) throw new TypeError(`${what} is not one of the choices`);
  return v as T;
}

function flag(v: unknown, what: string): true | undefined {
  if (v === undefined || v === false) return undefined;
  if (v === true) return true;
  throw new TypeError(`${what} must be true or false`);
}

/**
 * The options a check repeats, as given, keeping only the declared ones. `until` and `maxItems` are refused: a check
 * always reads the whole profile, and they are never stored.
 */
export function scheduledOptions(o: unknown): ScheduledCaptureOptions {
  if (!isObj(o)) throw new TypeError("options must be an object");
  if (o.until !== undefined || o.maxItems !== undefined) throw new TypeError("A scheduled check reads the whole profile: until and maxItems are never kept");
  const out: ScheduledCaptureOptions = {};
  if (o.since !== undefined) {
    if (typeof o.since !== "string" || !DAY.test(o.since)) throw new TypeError("since is a date written YYYY-MM-DD");
    out.since = o.since;
  }
  if (o.contentTypes !== undefined) {
    if (!Array.isArray(o.contentTypes)) throw new TypeError("contentTypes must be a list");
    out.contentTypes = o.contentTypes.map((t) => oneOf(t, CAPTURE_CONTENT_TYPES, "contentTypes"));
  }
  if (flag(o.metadataOnly, "metadataOnly")) out.metadataOnly = true;
  if (flag(o.includeComments, "includeComments")) out.includeComments = true;
  if (o.quality !== undefined) out.quality = oneOf(o.quality, DOWNLOAD_QUALITIES, "quality");
  if (o.cookiesFromBrowser !== undefined) out.cookiesFromBrowser = oneOf(o.cookiesFromBrowser, CAPTURE_BROWSERS, "cookiesFromBrowser");
  if (o.transcribe !== undefined) {
    if (typeof o.transcribe !== "boolean" && o.transcribe !== "project-default") throw new TypeError('transcribe must be true, false or "project-default"');
    out.transcribe = o.transcribe;
  }
  if (o.transcribeModel !== undefined) out.transcribeModel = oneOf(o.transcribeModel, SPEECH_MODELS, "transcribeModel");
  return out;
}

function optionalText(v: unknown, what: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new TypeError(`${what} must be text`);
  return nonBlank(v)?.trim();
}

/** A moment as ISO UTC with milliseconds (the form every time of the library is compared in). */
function moment(v: unknown, what: string): string {
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) throw new TypeError(`${what} must be a date and time`);
  return new Date(v).toISOString();
}

function text(v: unknown, what: string): string {
  if (typeof v !== "string" || !v.trim()) throw new TypeError(`${what} must be text`);
  return v;
}

function count(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new TypeError(`${what} must be a whole number of 0 or more`);
  return v;
}

const trigger = (v: unknown): "scheduled" | "now" => oneOf(v, ["scheduled", "now"] as const, "trigger");

/** The outcome as given, with only its kind's declared fields. */
function outcomeOf(o: unknown): ScheduledCheckOutcome {
  if (!isObj(o)) throw new TypeError("an outcome must be an object");
  const at = moment(o.at, "at");
  switch (o.kind) {
    case "completed": {
      let profile: ProfileFieldsChanged | undefined;
      if (o.profile !== undefined) {
        if (!isObj(o.profile)) throw new TypeError("profile must be an object");
        profile = {};
        if (flag(o.profile.name, "profile.name")) profile.name = true;
        if (flag(o.profile.bio, "profile.bio")) profile.bio = true;
        if (flag(o.profile.links, "profile.links")) profile.links = true;
      }
      return {
        kind: "completed",
        at,
        runId: text(o.runId, "runId"),
        created: count(o.created, "created"),
        removed: count(o.removed, "removed"),
        back: count(o.back, "back"),
        edited: count(o.edited, "edited"),
        notSaved: count(o.notSaved, "notSaved"),
        ...(profile ? { profile } : {}),
      };
    }
    case "refused":
      return { kind: "refused", at, reason: text(o.reason, "reason") };
    case "failed":
      return { kind: "failed", at, code: text(o.code, "code") };
    case "paused":
    case "stopped":
      return { kind: o.kind, at, runId: text(o.runId, "runId") };
    default:
      throw new TypeError("an outcome's kind is not one of the choices");
  }
}

// ---- reading and changing ----

/** The project's schedules: a fresh copy read from the file each time (nothing is kept in memory). */
export async function listSchedules(core: RepoCore, projectId: string): Promise<ProfileSchedule[]> {
  return readList(core, core.state(projectId));
}

/**
 * Sets a profile's check: a new schedule, or, for a profile already scheduled (one schedule per canonical address),
 * its `every`, `options`, `legalBasis` and `title` replaced, `setAt` set and a pause cleared (`paused: false`, no
 * `resumedAt`), its last attempt and outcome kept. With comments and no legal basis (neither given nor the rules'
 * default), refused at once with the reason a capture gives (`LEGAL_BASIS_REQUIRED`): no change, no audit entry.
 */
export async function setSchedule(core: RepoCore, projectId: string, input: ScheduleInput): Promise<ProfileSchedule> {
  if (!isObj(input)) throw new TypeError("a schedule must be an object");
  const c = classifyUrl(typeof input.url === "string" ? input.url : "");
  if (!PLATFORMS.has(c.platform) || (c.kind !== "profile" && c.kind !== "playlist")) throw new InvalidInputError(plainReason("UNSUPPORTED_URL"));
  const url = c.canonicalUrl;
  const platform = c.platform as ProfileSchedule["platform"];
  const every = oneOf(input.every, PROFILE_CHECK_EVERY, "every");
  const options = scheduledOptions(input.options);
  const legalBasis = optionalText(input.legalBasis, "legalBasis");
  const title = optionalText(input.title, "title");

  // The store decision a profile capture asks (profile-capture.ts): the rules' identifiability, and the legal basis
  // given, else the rules' own default for social-media data.
  const policy = await policyOf(core, core.state(projectId));
  const basis = legalBasis ?? nonBlank(policy?.consent.defaultLegalBasis?.[LEGAL_CATEGORY]);
  // Comments are third-party personal data: a capture with comments always needs a legal basis and asks the store as
  // identifiable (profile-capture.ts). A schedule every check of which would be refused is refused at once.
  const comments = options.includeComments === true;
  if (comments && !basis) throw new InvalidInputError(plainReason("LEGAL_BASIS_REQUIRED"));
  const identifiable = comments || (policy?.identifiability.containsIdentifiable ?? true);
  const req: MutateRequest = { action: "store", store: { identifiable, hasLocation: false, ...(basis ? { legalBasis: basis } : {}) } };

  return runMutation(
    core,
    projectId,
    req,
    async (tx) => {
      const list = await readList(core, tx.state);
      const i = list.findIndex((s) => s.url === url);
      const before = i >= 0 ? list[i]! : null;
      const next: ProfileSchedule = before
        ? { ...structuredClone(before), every, options, setAt: tx.at, paused: false }
        : { id: newId(), url, platform, every, options, setAt: tx.at, paused: false };
      // A set is the researcher's deliberate act (R116): it clears a pause, and with it the resume instant.
      delete next.resumedAt;
      if (title !== undefined) next.title = title;
      else delete next.title;
      if (legalBasis !== undefined) next.legalBasis = legalBasis;
      else delete next.legalBasis;
      if (i >= 0) list[i] = next;
      else list.push(next);
      tx.entity("schedule", next.id);
      await writeList(core, tx, list);
      tx.record("schedule", next.id, before, next);
      return structuredClone(next);
    },
    { op: "schedule.set", auditDetails: { platform, every } },
  );
}

/** One change of one schedule (`apply` answers the schedule after the change, or null to remove it). */
function changeOne<T>(
  core: RepoCore,
  projectId: string,
  id: string,
  op: string,
  apply: (s: ProfileSchedule, tx: Tx) => ProfileSchedule | null,
  done: (after: ProfileSchedule | null) => T,
  auditDetails?: Record<string, unknown>,
): Promise<T> {
  return runMutation(
    core,
    projectId,
    PLAIN_STORE,
    async (tx) => {
      const list = await readList(core, tx.state);
      const i = list.findIndex((s) => s.id === id);
      if (i < 0) throw new NotFoundError("Scheduled check", String(id));
      const before = list[i]!;
      const after = apply(structuredClone(before), tx);
      if (after) list[i] = after;
      else list.splice(i, 1);
      await writeList(core, tx, list);
      tx.record("schedule", id, before, after);
      return done(after ? structuredClone(after) : null);
    },
    { op, entity: { type: "schedule", id: String(id) }, ...(auditDetails ? { auditDetails } : {}) },
  );
}

const theSchedule = (s: ProfileSchedule | null): ProfileSchedule => s!;

export function pauseSchedule(core: RepoCore, projectId: string, id: string): Promise<ProfileSchedule> {
  return changeOne(core, projectId, id, "schedule.pause", (s) => ({ ...s, paused: true }), theSchedule);
}

export function resumeSchedule(core: RepoCore, projectId: string, id: string): Promise<ProfileSchedule> {
  return changeOne(core, projectId, id, "schedule.resume", (s, tx) => ({ ...s, paused: false, resumedAt: tx.at }), theSchedule);
}

export function removeSchedule(core: RepoCore, projectId: string, id: string): Promise<void> {
  return changeOne(core, projectId, id, "schedule.remove", () => null, () => undefined);
}

/** A check started (its run id): the due time counts from this attempt, even if the app quits during the run. */
export async function recordScheduleAttempt(core: RepoCore, projectId: string, id: string, a: { trigger: "scheduled" | "now"; runId: string }): Promise<ProfileSchedule> {
  if (!isObj(a)) throw new TypeError("an attempt must be an object");
  const how = trigger(a.trigger);
  const runId = text(a.runId, "runId");
  return changeOne(core, projectId, id, "schedule.attempt", (s, tx) => ({ ...s, lastAttempt: { at: tx.at, trigger: how, runId } }), theSchedule);
}

/**
 * Whether the schedule's last attempt has a run but no outcome: none at all, or only an older attempt's (as the list
 * shows a check that is unfinished).
 */
export function awaitsOutcome(s: ProfileSchedule): boolean {
  const { lastAttempt: a, lastOutcome: o } = s;
  if (a?.runId === undefined) return false;
  if (o && "runId" in o && o.runId === a.runId) return false;
  return !o || Date.parse(a.at) > Date.parse(o.at);
}

/**
 * How a check ended. With `attempt`, the attempt is recorded in the same change (`lastAttempt = { at: o.at, trigger }`):
 * a check refused at the door is an attempt and its outcome at once. The audit entry names the outcome's kind only.
 * With `onlyForRun` (FR-939, an outcome recovered from the run's journal): only while that run is the last attempt's and
 * has no outcome yet, asked inside the change; otherwise NotFoundError and nothing is written or audited.
 */
export async function recordScheduleOutcome(
  core: RepoCore,
  projectId: string,
  id: string,
  o: ScheduledCheckOutcome,
  attempt?: { trigger: "scheduled" | "now" },
  onlyForRun?: string,
): Promise<ProfileSchedule> {
  const outcome = outcomeOf(o);
  if (attempt !== undefined && !isObj(attempt)) throw new TypeError("an attempt must be an object");
  const how = attempt === undefined ? undefined : trigger(attempt.trigger);
  return changeOne(
    core,
    projectId,
    id,
    "schedule.outcome",
    (s) => {
      if (onlyForRun !== undefined && !(s.lastAttempt?.runId === onlyForRun && awaitsOutcome(s))) throw new NotFoundError("Scheduled check's attempt", String(id));
      return { ...s, ...(how ? { lastAttempt: { at: outcome.at, trigger: how } } : {}), lastOutcome: outcome };
    },
    theSchedule,
    { outcome: outcome.kind },
  );
}
