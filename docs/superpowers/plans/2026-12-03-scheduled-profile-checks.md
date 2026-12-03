# Scheduled Profile Checks (Phase 2, stage 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A captured YouTube channel, Instagram or TikTok profile can be checked again by itself every day or every week while the app is open, through the same door as "Capture profile", with its schedule kept (and sealed) inside the project, a list on the Capture screen and a notice on every screen when a check was refused or failed.

**Architecture:** A clock-injected timing core (`due-core.ts`, one re-armed timer, two clocks, held versus attempted) is built beside the Zotero scheduler, which is not touched. Schedules are a per-project file written only by governed, audited `runMutation` changes (sealed `.enc` in an encrypted project). A service holder (`profile-checks.ts`) feeds the core with the open library's schedules and starts a due check through `startProfileRun`, the body of the manual `capture-profile` route moved into one exported function.

**Tech Stack:** pnpm 10, Node 22, TypeScript strict, ESM, Vitest (fake timers incl. `Date` and `performance`), Fastify, React 19, MSW stand-ins, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-03-capture-more-design.md` (approved, R826), facts in `docs/superpowers/specs/2026-12-03-capture-more-recon.md`. Code is read on `.claude/worktrees/kg-join`.

## Global Constraints

- Only "every day" and "every week": `daily` = 86,400,000 ms, `weekly` = 604,800,000 ms. No other interval.
- Checks run only while the app is open (decision 3 a); nothing runs after a quit; nothing resumes by itself (R668).
- A scheduled check always reads the whole profile: `until` and `maxItems` are never stored in a schedule; `since` is kept (design point 1).
- A check uses the legal basis confirmed when the schedule was set, and may use the browser's sign-in as a capture by hand does (decision 2 a); the project's one-time sign-in acknowledgement is still required.
- Due time counts from the last attempt (ran, failed, refused or stopped); a held check is not an attempt and writes nothing (R274 a; design point 3, 4).
- One scheduled check at a time in the library, meaning one UNATTENDED start at a time (a "Check now" in another project is the person's own act and may run beside it, Ruling R837); never queued behind another run of its project (held instead). A run halted by a library move has not ended: the guard stands until its continuation ends or is dropped.
- First check after the library opens, or after a project is unlocked: no sooner than 2 minutes (`CHECK_FIRST_RUN_MS = 120_000`, the Zotero scheduler's own wait; Ruling R827). Tick 60 s (`CHECK_TICK_MS = 60_000`). Steady floor between two attempts of one schedule by this process: 1 hour (`CHECK_STEADY_FLOOR_MS = 3_600_000`). Unanswered sign-in: 15 minutes (`SIGN_IN_WAIT_MS = 900_000`). None of these is an environment variable; the service options take the tick for tests only (R274 f, R289).
- Every schedule change and every recorded outcome is one governed, audited change through `runMutation` (R26). An audit entry names the schedule id, platform, interval and outcome kind only: never an address, handle, title, legal basis or reason text (as annotations, R177).
- Nothing about a locked project's schedules is in memory, on screen or in logs (R30, R50): the list answers 423, the core and the holder forget the project at the lock, the notice is not shown.
- Theme tokens for colours; profile titles, addresses and engine reasons through `UserText`; no `innerHTML`.
- Every sentence a person reads is copied word for word from "New sentences" below; dates in the project's time zone when it has a valid one, else the computer's, never with the word "UTC".
- No new dependency. Commits end with the trailers of the session that makes them; no model name in any file or commit; push the working branch after each task.

## Review Focus

1. **A refused check that captures anyway.** A rule that refuses (protocol expired, platform outside scope, method off, legal basis missing) must leave no run, no batch, no snapshot, and record `refused` with the engine's reason. Pinned in Task 3: `a check the rules refuse starts no run and records the engine's reason`.
2. **A schedule that silently never runs.** A schedules file that cannot be read, a newer format, a run of the project left interrupted, a missing acknowledgement: each must show on the list or the notice, never nothing. Pinned in Task 3 (`an acknowledgement withdrawn is recorded as refused, not held`) and Task 4 (`the list says why a check waits`).
3. **A check that runs twice after a sleep or a restart.** Pinned in Task 1 (`a 3-day sleep gives one check, not three`) and Task 3 (`a quit during a check does not start it again after the restart`).
4. **A locked project's schedule leaking.** Pinned in Task 2 (`an encrypted project's schedules file holds no address in the clear`) and Task 3 (`a lock forgets the project's schedules in the core and the holder`).
5. **A catch-up that starts a large download the moment the app opens.** Pinned in Task 1 (`nothing starts in the first 2 minutes after opening, also with every check overdue`) and Task 3 (`three overdue checks after opening run one after another, never two at once`).

## What reuses what

- `runMutation`, `Tx.writeFile(..., { encrypt: true, mode: 0o600 })`, `Tx.record`, `Tx.entity`, `readMaybe`, `decryptBytes`, `core.key(st)` (`packages/library/src/repo/mutate.ts`, `io.ts`). **Model to copy:** `packages/library/src/repo/automation.ts` (`setProjectAutomation`, op `project.automation`, its test `automation.test.ts`) for the governed, audited change; `pseudonyms.ts` (`loadPseudonyms` / `savePseudonyms`) for a project file sealed with the project key.
- Crash points `seams.crashAt` (`repo/seams.ts`) and the `before-changes` / `before-audit` / `before-marker-delete` loop of `transcript-store.test.ts`.
- `makeKit`, `makeProject`, `auditEvents`, `kit.reopen()` (`packages/library/src/export/test-kit.ts`).
- The `capture-profile` route body (`apps/library-service/src/routes/capture.ts:253-282`), `profileRunOptions`, `requireAcknowledged`, `requireUnlocked`, `checkCaptureAllowed` (`packages/library/src/source-actions.ts:22`).
- `DownloadRunner.start`, `.list`, `.request`, `stopProject` (`apps/library-service/src/downloads.ts`); `RunControl.onReport` and `ProfileCaptureReport` (`packages/library/src/capture/profile-capture.ts:168`); `readRuns` (`lists/run-journal.ts:262`).
- The Zotero scheduler's patterns (not its code): one re-armed timer, `Mark {wall, mono}`, `after(m, need)`, the future pin, `idle()`, its fake-timer harness (`zotero-sync-scheduler.ts`, `.test.ts:28-112`), the holder's `startScheduler` / `stopScheduler` placement in `state.ts:1379, 1576, 1582, 1602, 1613, 1799`.
- `ServiceState.lockEncryptedNow` (lock steps, `state.ts:~2890`) and `afterUnlock` (`state.ts:2837`).
- `projectWarnings` (`packages/library/src/repo/repo.ts:1345`) and `StatusBanner`'s `WARNINGS` map with the `backup-failed` sentence as model.
- `readAssetText` (`source-actions.ts:122`); profile snapshots are derived assets of kind `profile-snapshot` (`profile-capture.ts:1096-1113`).
- `plainReason` texts (`capture/errors.ts`), `CaptureQueue`'s `startedBy` line, `WorkLines` ("Resume downloads"), `UserText`, `FieldError`, `Hint`, the capture stand-in `packages/ui/src/test/captureService.ts`.
- e2e: `libraryWithProject`, `app.restart`, `plantCaptureConflict`'s planting (`e2e/fixtures.ts:756`), the fake channel of `e2e/whole-channel.spec.ts`.

---

### Task 1: The timing core

**Process:** lighter (R825): it decides when, never what; it writes nothing and touches no key, lock or policy decision.

**Files:**
- Create: `apps/library-service/src/due-core.ts`
- Test: `apps/library-service/src/due-core.test.ts`

**Interfaces:**
- Produces:
```ts
export const CHECK_TICK_MS = 60_000, CHECK_FIRST_RUN_MS = 120_000, CHECK_STEADY_FLOOR_MS = 3_600_000;
export interface DueItem { key: string; group: string; everyMs: number; countFrom: string; lastAttemptAt?: string; paused: boolean }
export type DueObstacle = { kind: "busy" } | { kind: "held"; why: string };
export type DueRunEnd = { attempted: true; endedByLock?: true } | { attempted: false };
export interface DueCoreOptions<I extends DueItem> {
  now(): Date; monotonic?(): number; tickMs?: number; firstRunMs: number; steadyFloorMs: number;
  items(): Promise<readonly I[] | undefined>;
  obstacle(item: I): Promise<DueObstacle | undefined>;
  run(item: I): Promise<DueRunEnd>;
  debug?(note: string): void;
}
export class DueCore<I extends DueItem> {
  constructor(o: DueCoreOptions<I>);
  start(): void; stop(): Promise<void>; idle(): Promise<void>;
  activate(group: string): void;   // a group became usable (unlock): its first run no sooner than firstRunMs from now
  forget(group: string): void;     // a lock: every mark and cached item of the group goes
  noteAttempt(item: I): void;      // an attempt made outside a pass ("Check now") counts for the own count
  dueAt(item: I): number;          // wall ms; Infinity when paused or never
  memory(): { groups: string[]; keys: string[] };
}
```

Which Zotero rules the core reproduces, each with its test: R274 a (held: nothing started, nothing recorded, tried at the next tick), R274 b (never more often than the interval by its own count; a failed attempt waits the interval), R274 c (a "not before" due time), R276 b (a base dated in the future counts from when first seen), R276 c (a steady floor; here 1 hour), R276 e (unreadable items logged once), R711 / R276 a's second half (a run ended by a lock ends the pass; the rest wait for the next tick). Not reproduced: R276 a's first half (a Stop holding every link): a stopped check is an attempt of its own schedule only; R276 d is the schedules file's `SchedulesNewerError` (Task 2). Due time = the latest of: activation of the core and of the item's group + `firstRunMs`; own last start + `everyMs`, and + `steadyFloorMs` on the steady clock; `max(lastAttemptAt, countFrom)` + `everyMs` (pinned if in the future). Each "since" is the longer of the wall and the steady clock. A pass reads `items()` afresh, takes due items oldest due first, asks `obstacle` then `run`, awaits the end, one at a time.

- [ ] **Step 1: Write the failing tests** (fake timers on `setTimeout`, `Date`, `performance`, as `zotero-sync-scheduler.test.ts:94`; a sleep is `vi.setSystemTime(now + ms)` with no timer fired)

```ts
it("nothing starts in the first 2 minutes after opening, also with every check overdue", …)
  // three items, lastAttemptAt 30 days ago; after 1 min 59 s: starts == []; at 2 min: exactly one start
it("checks run one at a time, oldest due first; the next after the first has ended", …)
it("a 3-day sleep gives one check, not three (one timer, re-armed)", …)
  // weekly item; daily item; sleep 3 days: daily starts once, weekly not (due later)
it("after three weeks closed, one catch-up, then the next a full week after it", …)
it("held: nothing run, nothing counted; tried again at the next tick; runs once the hold goes", …)
  // obstacle {kind:"held",why:"read-only"} for 10 ticks: run never called; then run once
it("run answered attempted:false (held at the door) does not count: due again at the next tick", …)
it("a failed or refused attempt waits the full interval", …)
it("never more often than the interval by its own count, even if items() still shows the old lastAttemptAt", …)
it("a lastAttemptAt in the future counts from when first seen, for one interval", …)
it("a wall clock leaping a week every 5 minutes gives one check per hour, not one per tick", …)
it("a run ended by a lock ends the pass; the other group's due item runs at the next tick", …)
it("activate(group) after an unlock: its overdue item waits 2 minutes; another group's does not", …)
it("forget(group) leaves no key or group of it in memory()", …)
it("items() undefined or throwing: nothing runs; one debug note until a pass succeeds", …)
it("stop leaves no timer; a pass in flight starts nothing more; paused items never run", …)
```

- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/library-service exec vitest run src/due-core.test.ts` → FAIL, module not found.
- [ ] **Step 3: Implement `DueCore` in `due-core.ts`** (one `setTimeout` re-armed in `finally`, `unref`; marks as in the Zotero scheduler; debug notes fixed text without keys).
- [ ] **Step 4: Run to verify they pass** — same command → PASS; `pnpm -r typecheck` clean.
- [ ] **Step 5: Commit** `feat(service): a timing core for things that fall due (stage 1, T1)`; push.

---

### Task 2: Schedules inside the project

**Process:** FULL (R825): a new governed, audited record that must be sealed in an encrypted project and touches the audit log.

**Files:**
- Modify: `packages/core/src/changelog.ts:3-12` (add `| "schedule"`)
- Create: `packages/shared/src/api/scheduled-checks.ts`; export from `packages/shared/src/index.ts`
- Create: `packages/library/src/repo/schedules.ts`
- Modify: `packages/library/src/repo/repo.ts` (wrappers taking `Repo`, as `setProjectAutomation` at `:1780`), `packages/library/src/index.ts` (exports)
- Test: `packages/library/src/repo/schedules.test.ts`

**Interfaces:**
- Produces (shared):
```ts
export const PROFILE_CHECK_EVERY = ["daily", "weekly"] as const;
export type ProfileCheckEvery = (typeof PROFILE_CHECK_EVERY)[number];
export const PROFILE_CHECK_INTERVAL_MS: Record<ProfileCheckEvery, number>; // daily 86_400_000, weekly 604_800_000
export interface ScheduledCaptureOptions { since?: string; contentTypes?: CaptureContentType[]; metadataOnly?: true; includeComments?: true;
  quality?: DownloadQuality; cookiesFromBrowser?: CaptureBrowser; transcribe?: boolean | "project-default"; transcribeModel?: string }
export interface ProfileFieldsChanged { name?: true; bio?: true; links?: true }
export type ScheduledCheckOutcome =
  | { kind: "completed"; at: string; runId: string; created: number; removed: number; back: number; edited: number; notSaved: number; profile?: ProfileFieldsChanged }
  | { kind: "refused"; at: string; reason: string }
  | { kind: "failed"; at: string; code: string }
  | { kind: "paused"; at: string; runId: string }
  | { kind: "stopped"; at: string; runId: string };
```
- Produces (library, each also as a `Repo` wrapper of the same name):
```ts
export interface ProfileSchedule { id: string; url: string; platform: "youtube" | "instagram" | "tiktok"; title?: string;
  every: ProfileCheckEvery; options: ScheduledCaptureOptions; legalBasis?: string; setAt: string; resumedAt?: string; paused: boolean;
  lastAttempt?: { at: string; trigger: "scheduled" | "now"; runId?: string }; lastOutcome?: ScheduledCheckOutcome }
export interface ScheduleInput { url: string; every: ProfileCheckEvery; options: ScheduledCaptureOptions; legalBasis?: string; title?: string }
export class SchedulesNewerError extends Error {}
listSchedules(core, projectId): Promise<ProfileSchedule[]>
setSchedule(core, projectId, input: ScheduleInput): Promise<ProfileSchedule>
pauseSchedule / resumeSchedule(core, projectId, id): Promise<ProfileSchedule>
removeSchedule(core, projectId, id): Promise<void>
recordScheduleAttempt(core, projectId, id, a: { trigger: "scheduled" | "now"; runId: string }): Promise<ProfileSchedule>
recordScheduleOutcome(core, projectId, id, o: ScheduledCheckOutcome, attempt?: { trigger: "scheduled" | "now" }): Promise<ProfileSchedule>
```

Decisions: the file is `<Project>/schedules.json` (0600, it holds handles, R19) or `<Project>/schedules.json.enc` (encrypted project, whole file sealed), `{ formatVersion: 1, schedules: ProfileSchedule[] }`; a higher `formatVersion` throws `SchedulesNewerError` on read and refuses every write; a missing file is `[]`. `id` is `newId()`; `url` is `classifyUrl(url).canonicalUrl` and must classify as a profile or playlist of YouTube, Instagram or TikTok (`InvalidInputError` with `plainReason("UNSUPPORTED_URL")` otherwise); one schedule per canonical address: `setSchedule` on a scheduled address replaces `every`, `options`, `legalBasis`, `title`, sets `setAt`, keeps `lastAttempt` / `lastOutcome`, and CLEARS a pause (`paused: false`, no resume instant: setting a schedule is the deliberate act, Ruling R829). The read is strict (R829): an entry without a readable `setAt`, with an unreadable instant or outcome, with an option key the set cannot write, or sharing its id or its address with another entry makes the whole file "could not be read". With `includeComments` a legal basis (given, or the rules' default) is required at the set, and the store is asked as identifiable, as a capture does (R829). A restore brings the copy's schedules back paused (R829). `options` refuses `until` and `maxItems` (TypeError: never stored). Governance: `setSchedule` asks `store { identifiable: <policy containsIdentifiable, default true>, hasLocation: false, legalBasis: input.legalBasis ?? the policy's social-media default }` (so a set without a needed legal basis is refused and audited, as a capture's store check); the five others ask `store { identifiable: false, hasLocation: false }` (allowed in every project whose rules can be read, whatever they say, so an outcome can be recorded where captures are refused; where the rules cannot be read every change is refused, these too: fail closed, Ruling R829). Ops `schedule.set`, `.pause`, `.resume`, `.remove`, `.attempt`, `.outcome`; entity `{ type: "schedule", id }`; `auditDetails` `{ platform, every }` for set and `{ outcome: o.kind }` for an outcome, nothing else. `recordScheduleOutcome` with `attempt` also sets `lastAttempt = { at: o.at, trigger }` (a refusal at the door is an attempt and its outcome in one change). A change for an id that is not there: `NotFoundError("Scheduled check", id)`.

- [ ] **Step 1: Write the failing tests**

```ts
it("setSchedule is governed and audited: one allow event with op schedule.set and details {platform, every} only", …)
  // JSON.stringify(event) contains neither the address, the handle, the title nor the legal basis
it("each of pause, resume, remove, attempt and outcome is one audited change with its op", …)
it("kept across a reopen; a second set of the same profile (another spelling) replaces it and keeps lastAttempt", …)
it("refuses until and maxItems, a post link, an unsupported site; nothing written, no event", …)
it("a set without a legal basis where the rules need one and give no default is refused and audited (PolicyDeniedError)", …)
it("an encrypted project's schedules file holds no address in the clear; locked: listSchedules throws ProjectLockedError", …)
  // raw bytes of schedules.json.enc contain neither "instagram.com" nor the handle; project.json does not either
it("a schedules file of formatVersion 2: listSchedules throws SchedulesNewerError; every write refused; the file byte-identical", …)
for (const point of ["before-changes", "before-audit", "before-marker-delete"] as CrashPoint[])
  it(`a crash at ${point} during setSchedule leaves the old list or the new one once reopened, never half`, …)
it("read-only library: every write throws ReadOnlyLibraryError", …)
it("recordScheduleOutcome with attempt sets lastAttempt and lastOutcome in one change", …)
it("in a project whose protocol has expired (a capture is refused): an outcome is still recorded, and pause and remove still work", …)
  // Ruling R827 (5): otherwise a refused check could not say so, and a failing schedule could not be stopped.
  // If the engine refuses these stores, do NOT weaken the engine: report it as NEEDS A RULING.
```

- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/library exec vitest run src/repo/schedules.test.ts` → FAIL.
- [ ] **Step 3: Implement** the shared types, `"schedule"` in `EntityType`, `schedules.ts` (read as `loadPseudonyms` reads; write inside `runMutation` as `setProjectAutomation`, `tx.record("schedule", id, before, after)`, `tx.onCommit` nothing cached), the wrappers and exports.
- [ ] **Step 4: Run to verify they pass**; also `pnpm --filter @ao/library exec vitest run src/repo/automation.test.ts src/repo/txn-completion.test.ts` and `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat(library): profile schedules inside the project, governed and sealed (stage 1, T2)`; push.

---

### Task 3: The scheduled run

**Process:** FULL (R825): the unattended place where a refused capture must stay refused, and where a locked project must leave nothing behind.

**Files:**
- Modify: `apps/library-service/src/routes/capture.ts:253-282` (move the body into `startProfileRun`; the route calls it)
- Modify: `apps/library-service/src/downloads.ts` (`start` gains `how`; the end told from `launch`'s `finally`)
- Modify: `packages/shared/src/api/capture.ts:57` (`CaptureStartedBy` gains `"schedule"`)
- Create: `apps/library-service/src/profile-checks.ts`
- Modify: `apps/library-service/src/state.ts` (field `profileChecks`; start beside `zoteroSync.startScheduler` at `:1379`, `:1582`, `:1602`, `:1613`; stop beside `stopScheduler` at `:1576`, `:1799`; `lockEncryptedNow` calls `profileChecks.forgetProject(id)`; `afterUnlock` calls `profileChecks.projectOpened(id)`; option `profileCheckTickMs?: number`, tests only, as `zoteroTickMs` at `:288`)
- Test: `apps/library-service/src/profile-checks.test.ts` (holder with stand-ins), `apps/library-service/src/profile-checks-service.test.ts` (the real service, as `downloads-routes.test.ts`)

**Interfaces:**
- Consumes: Task 1 `DueCore`; Task 2 `listSchedules`, `recordScheduleAttempt`, `recordScheduleOutcome`, `PROFILE_CHECK_INTERVAL_MS`.
- Produces:
```ts
// routes/capture.ts — the one door; the route and the holder both call it
export async function startProfileRun(state: ServiceState, s: Session, projectId: string, url: string, opts: RunOptions,
  how?: { startedBy?: CaptureStartedBy; onEnd?: (end: RunEnd) => void }): Promise<DownloadRunSummary>;
// downloads.ts
export interface RunEnd { runId: string; state: DownloadRunState | undefined; report?: ProfileCaptureReport; cut: boolean; errorCode?: string }
DownloadRunner.start(s, projectId, url, opts, how?: { startedBy?: CaptureStartedBy; onEnd?: (end: RunEnd) => void })
// profile-checks.ts
export const SIGN_IN_WAIT_MS = 900_000;
export type CheckHold = "read-only" | "run-waiting" | "busy" | "rules-unreadable";
export function scheduledRunOptions(s: Session, projectId: string, sch: ProfileSchedule): RunOptions; // since kept; transcribe "project-default" → the project's switch
export class ProfileChecks {
  startScheduler(state: ServiceState, s: Session): void; stopScheduler(): Promise<void>;
  forgetProject(projectId: string): void; projectOpened(projectId: string): void;
  holdOf(s: Session, projectId: string): Promise<CheckHold | undefined>;
  nextDueAt(sch: ProfileSchedule, projectId: string): string | undefined;   // ISO "not before"; undefined when paused or held. The project is REQUIRED (Ruling R834): a schedule carries no project id, and the wait after an unlock and the lock check need it
  running(projectId: string, scheduleId: string): boolean;
  checkNow(state: ServiceState, s: Session, projectId: string, scheduleId: string): Promise<{ runId: string }>;
}
```

Decisions (design points 1–5, 7a):
- **Held** (nothing written, `run` answers `{ attempted: false }`): library not read-write (read-only, or its folder gone: `s.lib.mode` offline), `startsHeld`, shutting down, the project locked, any run of the project held by the runner (`busy`), any run of the project whose summary state is `interrupted`, `paused`, `paused-rate-limited`, `paused-disk` or `paused-tool` (`run-waiting`), the project's rules cannot be read (`rules-unreadable`, Ruling R829: asked BEFORE the door, with the read a capture uses, so that no refused decision is written to the audit log at every tick), and the door's own 423, `CAPTURE_STOPPING`, `CAPTURE_RUNNING`, `RUN_ALREADY_RUNNING`.
- **Refused** (outcome `refused`, `reason` = the engine's text, with `attempt`): `PolicyDeniedError` at the door's `checkCaptureAllowed`; `ACKNOWLEDGEMENT_REQUIRED`; a run ending `failed` with `LEGAL_BASIS_REQUIRED`, `POLICY_CHANGED` (the engine's code; `POLICY_CHANGED_RUN` is only the key of its reason text: corrected by Ruling R837) or `POLICY_DENIED`, the last also when the run's own start or a store is refused after the door (`reason` = `plainReason(code)` or the report's `reason`).
- **Failed** (outcome `failed`, `code`): `WorkerUnavailableError` / 503, `TOOL_NOT_INSTALLED`, a run ending `failed` with any other code, the sign-in wait (`SIGN_IN_NOT_ANSWERED`).
- **Started**: `recordScheduleAttempt` right after `startProfileRun` answered (so the attempt counts even if the app quits mid-run); at the end `onEnd` → `finished` = `completed` with counts from the report (`created`, `newlyUnavailable` → `removed`, `reappeared` → `back`, `edited`, `failed + incomplete` → `notSaved`); `paused*` = `paused`; `stopped` = `stopped`; `cut: true` (lock, close) = nothing written.
- **Sign-in wait (7a):** with `cookiesFromBrowser`, if the run's journal has not left `queued` within `SIGN_IN_WAIT_MS`, the holder asks `downloads.request(..., "stop")` and records `failed` / `SIGN_IN_NOT_ANSWERED`. The worker's listing must honour the run's stop; if the test shows it does not, the defect is reported, not worked around (as R289 d).
- **Check now:** the same steps outside a pass with trigger `"now"` and `core.noteAttempt`; a hold answers 409 `CHECK_HELD` with the hold's sentence; nothing written.
- **Memory:** the holder caches nothing but the last `items()` read inside the core; `forgetProject` calls `core.forget` and drops every entry of the project, also a sign-in timer's closure (no URL kept). Debug notes are fixed text.

**What Task 3 must do because the core does not (from Task 1's review, `docs/review/final-review/task-P2S1-t1-review.md`; each needs its test):**
- `run`, `items()` and `obstacle` always settle: `run` at the run's real end (`onEnd` from `launch`'s `finally`, the sign-in wait included); `items()` and `obstacle` quickly, never waiting on a lock that a closing library holds. A `run` that never settles stops every later check until a restart.
- `obstacle` answers `busy` while ANY scheduled run is still going, in any project, whichever core started it (a stop and start of the scheduler does not wait for a run; without this a second check could start beside the first).
- A locked project is left out of `items()` before or with `forgetProject`; `dueAt` / `nextDueAt` and `noteAttempt` are never called for a locked project or after its lock.
- A NEW core for each opened library (`startScheduler` makes one, `stopScheduler` drops it): the core keeps its marks across `stop()` and `start()`.
- The attempt is recorded right after the start (the core's own count lives only in this process).
- A schedules file with an entry whose dates cannot be read is refused as a whole by Task 2's strict read (R829): the list says S35 and NO item of that project is given to the core (the core would run an undated item two minutes after opening).
- A project whose rules cannot be read is HELD (`rules-unreadable`, S42): the door is not asked, nothing is recorded, the audit log gains no entry. Test: `held while the project's rules cannot be read; the door is not asked and the audit log gains nothing`.
- Recording an attempt or an outcome can be refused (`PolicyDeniedError`: the rules became unreadable during the run): it is swallowed with one fixed debug note, the core's own count of the attempt stands, and the next tick holds the project.
- The legal basis of a run is the schedule's stored one; where none is stored the capture takes the rules' default itself, as by hand (the schedule stores only a basis that was given).
- `activate(projectId)` at every unlock; the two-minute wait after an unlock exists only through that call.
- Recording an outcome for a schedule removed while its run was going answers `NotFoundError`: it is swallowed and nothing else is written.

- [ ] **Step 1: Write the failing tests**

```ts
// profile-checks.test.ts (stand-ins for state, runner and repo; fake timers)
it("a due check goes through startProfileRun with startedBy schedule and the schedule's options, until and maxItems absent, since kept", …)
it("a check the rules refuse starts no run and records the engine's reason", …)
  // checkCaptureAllowed throws PolicyDeniedError("Protocol expired on 2026-12-01"): downloads.start never called;
  // recordScheduleOutcome called once with {kind:"refused", reason:"Protocol expired on 2026-12-01"} and attempt
it("an acknowledgement withdrawn is recorded as refused, not held", …)
it("held while another run of the project is held, while one is interrupted or paused-rate-limited, while read-only, while the folder is gone; nothing recorded", …)
it("the attempt is recorded once the run has started; its end records completed with the report's counts", …)
it("a run cut by a lock records nothing more", …)
it("a sign-in prompt nobody answers: after 15 minutes the run is stopped and failed SIGN_IN_NOT_ANSWERED is recorded", …)
it("a run that is listing or downloading after 15 minutes is NOT stopped by the sign-in wait", …)
  // Ruling R827 (6): a long channel listing is work, not an unanswered prompt. If the journal cannot tell the two apart,
  // report it as NEEDS A RULING and build no stop.
it("a lock forgets the project's schedules in the core and the holder", …)  // core.memory() and holder internals hold no key or URL of it
it("checkNow while held answers 409 CHECK_HELD and writes nothing", …)
// profile-checks-service.test.ts (real service, stand-in worker as downloads-routes.test.ts, profileCheckTickMs 1000)
it("three overdue checks after opening run one after another, never two at once, the first no sooner than 2 minutes", …)
it("a quit during a check does not start it again after the restart (the run shows interrupted; the check is held run-waiting)", …)
it("an encrypted project locked: no pass reads it; unlocked: its overdue check runs 2 minutes later", …)
it("the manual capture-profile route answers as before (its existing tests unchanged and passing)", …)
```

- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/library-service exec vitest run src/profile-checks.test.ts src/profile-checks-service.test.ts` → FAIL.
- [ ] **Step 3: Implement** `startProfileRun` (the route's exact steps, moved; the route keeps `requireWritable` and the body parsing), `RunEnd` from `launch`, `ProfileChecks`, the `state.ts` wiring.
- [ ] **Step 4: Run** the two files, then `src/capture-routes.test.ts src/downloads-routes.test.ts src/zotero-sync-scheduler.test.ts src/lock-during-zotero.test.ts` → PASS; `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat(service): scheduled profile checks through the Capture profile door (stage 1, T3)`; push.

---

### Task 4: The list and the form

**Process:** lighter (R825): routes over Task 2 and 3's governed functions, and a screen.

**Files:**
- Modify: `packages/shared/src/api/scheduled-checks.ts` (requests, responses, `SCHEDULED_CHECK_TEXT`)
- Create: `apps/library-service/src/routes/scheduled-checks.ts`; register in `server.ts`; test `apps/library-service/src/scheduled-checks-routes.test.ts`
- Create: `packages/library/src/capture/profile-candidates.ts` + `.test.ts`
- Create: `packages/ui/src/api/scheduledChecks.ts`, `packages/ui/src/components/ScheduledChecks.tsx`, `ScheduledChecks.css`, `ScheduledChecks.test.tsx`
- Modify: `packages/ui/src/screens/Capture.tsx` (the "Check again" select in the profile form near `:1340`; `<ScheduledChecks>` after `<CaptureQueue>` at `:1396`), `packages/ui/src/components/CaptureQueue.tsx:100` (the `schedule` line), `packages/ui/src/test/captureService.ts` (stand-ins), `screens/Capture.test.tsx`

**Interfaces:**
- Produces:
```ts
export interface ScheduledCheckView { id: string; url: string; platform: "youtube" | "instagram" | "tiktok"; title?: string; every: ProfileCheckEvery;
  paused: boolean; since?: string; lastAttemptAt?: string; lastOutcome?: ScheduledCheckOutcome; running: boolean; nextDueAt?: string; held?: CheckHold }
export interface ProfileCandidateView { url: string; platform: "youtube" | "instagram" | "tiktok"; title: string; lastCapturedAt: string; options: ScheduledCaptureOptions }
export interface ScheduledChecksResponse { timeZone?: string; checks: ScheduledCheckView[]; candidates: ProfileCandidateView[] }
export interface ScheduledCheckSetRequest { url: string; every: ProfileCheckEvery; options?: ScheduledCaptureOptions; legalBasis?: string; title?: string }
export interface ScheduledCheckResponse { check: ScheduledCheckView }
// library
export async function profileCandidates(repo: Repo, projectId: string): Promise<ProfileCandidateView[]>; // newest run per canonical address, from readRuns; until/maxItems dropped
```
Routes (desktop app only, not extension routes; 423 before anything for a locked project):
`GET /projects/:id/scheduled-checks` → `ScheduledChecksResponse`; `POST /projects/:id/scheduled-checks` (`ScheduledCheckSetRequest`; first `checkCaptureAllowed`, then `setSchedule`) → `ScheduledCheckResponse`; `POST /projects/:id/scheduled-checks/:sid/pause|resume|check-now|remove`. `SchedulesNewerError` → 409 `SCHEDULES_NEWER`; unreadable → 500 with S35. `timeZone` is the project's when `timeZoneName` accepts it.

The UI formats a date with `Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone })` ("7 Dec"), adding the year when it is not the current year ("7 Dec 2027"); `timeZone` from the response, else none (the computer's). It does not use `eventZone` (see Open points). "Check again" defaults to "Never"; with "Every day" or "Every week", after `capture-profile` answers, the screen posts the schedule with the same options minus `until` / `maxItems`, the same legal basis and the estimate's title.

- [ ] **Step 1: Write the failing tests**

```ts
// routes
it("GET lists the checks with nextDueAt and held; 423 for a locked project before anything", …)
it("POST sets a schedule after the capture decision; a refused one answers 403 with the engine's reason and writes nothing", …)
it("pause, resume, remove and check-now answer as declared; check-now while held answers 409 with the hold's sentence (S24–S26)", …)
it("a newer schedules file answers 409 SCHEDULES_NEWER on every route", …)
it("an extension token reaches none of these routes", …)
// profile-candidates
it("the newest run per address, its title and options, until and maxItems left out; a discarded run is not offered", …)
// UI (MSW stand-ins)
it("the list shows profile, how often, last check and next check as in the design's sketch", …)
it("the list says why a check waits (S24, S25, S26) and shows S23 for a paused one", …)
it("Check again: every week after Capture profile posts the schedule without until and maxItems; S4 shown with a Posts from date", …)
it("Add a profile offers the candidates, needs the legal basis where the rules do, and says S14 after adding", …)
it("titles, addresses and reasons render through UserText; no innerHTML", …)
it("dates are in the project's time zone: 2026-12-06T23:30Z in Pacific/Auckland reads 7 Dec", …)
```

- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/library-service exec vitest run src/scheduled-checks-routes.test.ts`; `pnpm --filter @ao/library exec vitest run src/capture/profile-candidates.test.ts`; `pnpm --filter @ao/ui exec vitest run src/components/ScheduledChecks.test.tsx src/screens/Capture.test.tsx` → FAIL.
- [ ] **Step 3: Implement** shared types and `SCHEDULED_CHECK_TEXT` (S1–S35, S37 and S42 below, word for word; S36 and S38–S41 come in Task 5), the routes, `profileCandidates`, the UI client, `ScheduledChecks`, the form changes, the stand-ins.
- [ ] **Step 4: Run** the same commands → PASS; `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat: the Scheduled checks list and Check again on the Capture screen (stage 1, T4)`; push.

---

### Task 5: The notice and the change line

**Process:** lighter (R825): reads and words; the one memory point (the cached warning at a lock) is tested.

**Files:**
- Create: `packages/library/src/capture/profile-change.ts` + `.test.ts`
- Modify: `apps/library-service/src/profile-checks.ts` (a completed outcome carries `profile`), `packages/library/src/repo/repo.ts:1345` (`projectWarnings`), `apps/library-service/src/state.ts` (the lock drops the kind from `cachedProjectWarnings` before the state is published), `packages/shared/src/api/scheduled-checks.ts` (`SCHEDULED_CHECK_FAILED_WARNING`, `checkChangeLine`), `packages/ui/src/components/StatusBanner.tsx` (`WARNINGS`), `packages/ui/src/components/ScheduledChecks.tsx`
- Test: the files above, `StatusBanner.test.tsx`, `apps/library-service/src/profile-checks-service.test.ts`

**Interfaces:**
- Consumes: Task 2 `ScheduledCheckOutcome`, `ProfileFieldsChanged`, `listSchedules`.
- Produces:
```ts
export async function profileFieldsChanged(repo: Repo, projectId: string, profileSourceId: string): Promise<ProfileFieldsChanged>;
  // the two newest profile-snapshot assets by metadata.capturedAt; displayName → name, bio, links (as sets); followers, following, posts, verified, avatar ignored; fewer than two → {}
export const SCHEDULED_CHECK_FAILED_WARNING = "scheduled-check-failed";
export function checkChangeLine(o: Extract<ScheduledCheckOutcome, { kind: "completed" }>, platform: "youtube" | "instagram" | "tiktok"): string; // S38–S41
```
`projectWarnings` adds the kind when the project is unlocked (or not encrypted), its schedules can be read, and at least one schedule is not paused and has `lastOutcome.kind` `refused` or `failed`; it never throws for it (an unreadable file adds nothing here; the list says S35).

- [ ] **Step 1: Write the failing tests**

```ts
it("profileFieldsChanged: a changed bio and a link added → {bio:true, links:true}; follower counts alone → {}", …)
it("links in another order are not a change; a first snapshot alone → {}", …)
it("checkChangeLine: 3 new, 1 removed, bio changed on YouTube → \"3 new videos, 1 removed, bio changed\"; nothing → \"nothing new\"", …)
it("projectWarnings has scheduled-check-failed after a refused check; not after a later completed one, a pause or a removal", …)
it("an encrypted project locked: its state frame carries no scheduled-check-failed", …)
it("the banner says S36 with the project's name, on every screen", …)
```

- [ ] **Step 2: Run to verify they fail** (the three packages' commands as in Task 4) → FAIL.
- [ ] **Step 3: Implement** as declared.
- [ ] **Step 4: Run** → PASS; `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat: the notice for a refused or failed check, and what changed (stage 1, T5)`; push.

---

### Task 6: A browser scenario and the owner's checks

> **Added by Ruling R846 (the second look at Task 3):** in `apps/library-service/src/profile-checks-service.test.ts`, rename the test "a continuation that does not go on (the run stopped by the person meanwhile)" to say what it tests (the run reads `stopped` when its continuation starts and is told as it reads), and add one test for the branch it named: a Stop asked while the halted run is still held (`old.asked` set, `downloads.ts` about :459-466): the holder is told once, `stopped`, and the guard is freed.

**Process:** routine (R825): a test and a list.

**Files:**
- Create: `e2e/scheduled-checks.spec.ts`
- Modify: `e2e/fixtures.ts` (`plantSchedule(app, { library, projectId, url, every, lastAttemptAt })`: the library's own `setSchedule` and `recordScheduleOutcome` through `openRepo(..., { clock })` dated in the past, while the service is stopped, as `plantCaptureConflict`)
- Modify: `docs/owner-checklist.md` (a "Scheduled checks (stage 1)" part)

- [ ] **Step 1: Write the scenario** (Chromium only, as R289 b; `test.setTimeout(8 * 60_000)`; every sentence imported from `@ao/shared`, never retyped):
  1. capture the fake channel with "Check again: Every week" → the list shows "Every week", "Not checked yet" and a next date 7 days on;
  2. stopped; `plantSchedule` moves `lastAttemptAt` 8 days back; restarted → within 2 minutes plus one tick the queue shows S28 and the list's last check says "1 new video" (the fake channel gains one item);
  3. a project rule set to `expires` yesterday; "Check now" → the list says S16 with "Protocol expired on …" and the banner S36 on the Library screen;
  4. "Pause" → the banner goes; "Remove" → S11.
- [ ] **Step 2: Run** `pnpm e2e -- --project=chromium e2e/scheduled-checks.spec.ts` → PASS (a product defect: the failing test stays and is reported, R289 d).
- [ ] **Step 3: Write the owner's checks:** a weekly check over a real Mac sleep (lid closed overnight) runs once on waking; a check that uses the browser's sign-in while nobody is at the Mac (does the Mac ask; is S19 recorded after 15 minutes); a real Instagram profile over two weeks (slow-downs, the list's lines); quit during a check → "Resume downloads", the list says S20.
- [ ] **Step 4: Commit** `test(e2e): a weekly check falls due; owner's Mac checks (stage 1, T6)`; push.

---

## New sentences

Every sentence, label and button this stage adds. `{p}` project name; `{date}` as Task 4 formats it; `{n}` a number; `{reason}` the engine's or `plainReason`'s own text (shown through `UserText`).

**Capture profile form**
- S1 label: "Check again"
- S2 choices: "Never" · "Every day" · "Every week"
- S3 hint: "With every day or every week, the app captures this profile again by itself while it is open, and saves what is new as this capture does. A check always reads the whole profile: a “Posts until” date and a maximum number of items are not kept for it."
- S4 note (a "Posts from" date with a check chosen): "Checks keep the “Posts from” date, so posts removed from the platform are not noticed for this profile."
- S5 after the start, schedule set: "The capture has started. This profile is checked again every week; the next check is on {date}." (and "every day")
- S6 after the start, schedule not set: "The capture has started, but its scheduled check could not be set: {reason} Set it under “Scheduled checks” below."

**Scheduled checks list**
- S7 heading: "Scheduled checks"
- S8 intro: "These profiles are captured again by themselves while the app is open. A check that was due while the app was closed runs once, a few minutes after the library is opened."
- S9 empty: "No profile is checked by itself yet. Choose “Check again” when you capture a profile, or add one you captured earlier."
- S10 columns: "Profile" · "How often" · "Last check" · "Next check"; values "Every day" · "Every week"
- S11 after Remove: "The scheduled check of this profile is removed. Nothing it captured is removed."
- S12 buttons: "Check now" · "Pause" · "Resume" · "Remove" · "Add a profile" · "Add" · "Cancel"
- S13 after Check now: "The check has started. Its progress is shown in the capture queue."
- S14 after Add or a change: "This profile is checked again every week; the next check is on {date}." (and "every day")
- S15 last check, none: "Not checked yet"
- S16 refused: "{date} — could not run: {reason}"
- S17 failed: "{date} — failed: {reason}"
- S18 completed: "{date} — {change line}"
- S19 failed, sign-in: "{date} — failed: the browser's sign-in could not be read, because the computer asked for permission and nobody answered within 15 minutes."
- S20 attempt without outcome, or paused run: "{date} — did not finish. Press “Resume downloads” to go on, or stop that download."
- S21 stopped: "{date} — stopped by you"
- S22 checking: "Checking now"
- S23 paused: "Paused" (next check "—")
- S24 next check held, run waiting: "Waiting: a download of this project did not finish. Press “Resume downloads”, or stop it, and checks go on."
- S25 next check held, busy: "Waiting for another download of this project to finish."
- S26 next check held, read-only: "Waiting: the library cannot be changed right now."
- S27 next check due: "Due now"
- S42 next check held, the project's rules cannot be read (added 3 December, Ruling R829): "Waiting: this project's rules cannot be read. Repair them on the Governance screen, and checks go on."
- S28 queue line: "Started by a scheduled check."

**Add a profile**
- S29 label: "Profile"; option "{Platform} · {title}"
- S30 label: "How often"
- S31 hint: "The check repeats the options of this profile's last capture, with the legal basis you confirm here."
- S32 legal basis hint (rules need one): "This project's rules need a legal basis for social-media data that can identify people. Confirm it here; each check records it with what it saves."
- S33 no candidates: "There is no profile captured earlier in this project to add. Capture a profile above and choose “Check again”."

**Errors**
- S34 newer: "The scheduled checks of this project were saved by a newer version of the app, so they do not run here. Update the app to change them."
- S35 unreadable: "The scheduled checks of this project could not be read, so none of them runs. Nothing else in the project is affected."
- S36 the notice: "The last scheduled check of a profile in {p} could not run or failed. The reason is under “Scheduled checks” on the Capture screen; the check is tried again at its next time."
- S37 a change not saved: "This could not be saved."

**Change line pieces** (joined with ", "; "post" on Instagram and TikTok, "video" on YouTube)
- S38 "{n} new post" / "{n} new posts" · "{n} new video" / "{n} new videos"
- S39 "{n} removed" · "{n} back on the platform" · "{n} caption edited" / "{n} captions edited" · "{n} not saved"
- S40 "name changed" · "bio changed" · "links changed"
- S41 nothing: "nothing new"

## Open points

**Rulings by the coordinator on the plan writer's points (Ruling R827)**
1. *A check held for weeks.* Not in the notice in this stage: a download that did not finish is already announced on the Library and Capture screens ("Resume downloads"), and the list says S24. THE OWNER AGREED (answer (a), Ruling R828).
2. *"Add a profile" offers only profiles of the download runs this version keeps.* Accepted; S33 tells the person what to do.
3. *The first check after opening or unlocking waits 2 minutes*, as the Zotero scheduler's (one behaviour for both; "a few minutes" in S8), not 5.
4. *The first check counts from when the schedule was set.* Accepted (a capture by hand is not a check; "Check now" is there). THE OWNER AGREED (answer (a), Ruling R828).
5. *An outcome, a pause and a removal must be possible in a project where captures are refused* (test added to Task 2). NARROWED by Ruling R829: wherever the rules can be READ; where they cannot, nothing in the project can be changed, these included, and the checks of that project are held (S42).
6. *The sign-in wait stops only a run that has made no progress* (test added to Task 3). RESULT (Ruling R834): the run's journal cannot tell an unanswered permission prompt from a long listing (a run is `downloading` before its listing, and the listing is one worker job), so NO stop is built in stage 1; `SIGN_IN_WAIT_MS` and sentence S19 are not used; the design's point 7a is not met and is listed as FR-822. A test pins that a run listing or downloading after 15 minutes is not stopped.
7. *"Check now" while another download of the project runs is refused with S25*, not queued. Accepted.
8. *Dates in the list* follow the convention of R824 (e): the project's day when it has a zone, else the computer's, never the word "UTC". The list formats them in the UI as Task 4 says; batch D2 does not touch them.
9. *The run journal says "desktop" for a scheduled run*, so after a restart the downloads list does not say that a run was started by a check (S28 shows only while the app has been running). Left as it is: listed as FR-817, not built (the journal's format is not changed for a line of text).
10. *The 1-hour steady floor* (R276 c's 5 minutes for Zotero) is accepted, for the reason given.
11. *The new sentences (S1–S41) go to the owner before Tasks 4 and 5 are built.* The owner reads them on the checks page (its first section, groups `sent-1` to `sent-5`; Ruling R828); a change they ask for is made in "New sentences" here and in `docs/review/stage1-new-sentences.md` before Task 4 starts. Tasks 1, 2 and 3 add no sentence a person reads, apart from texts that exist already, and may be built first.

**Found against the code or the rulings (the plan writer's notes, kept)**
- `CaptureRunData.startedBy` is `"desktop"` only (`packages/library/src/job-journal.ts:133`); see ruling 9.
- The recon's "a gone folder also reads held; no test names it" (Zotero): Task 3 names it for checks; the Zotero gap stays.
- R274 f / R289 a: no environment switch is added; the tick is a service option for unit tests only, and the scenario waits on the product's own tick.

**Rulings by the coordinator on Task 3's adversarial review (Ruling R837)**

- A refusal by the rules after the door, and rules changed during a run (code `POLICY_CHANGED`), are recorded as `refused` with the engine's reason.
- `RunEnd` is told once per run: when it truly ends, is left waiting for a person, or is dropped. A run halted by a library move is none of these; its `onEnd` goes on to its continuation.
- A Stop asked during the listing ends the run as `stopped` (a capture by hand too). The design's 7a (giving up by itself after a time) stays unbuilt (FR-822).
- `nextDueAt(sch, projectId)`: the project is required.
- "Check now" in one project beside a scheduled check of another project is allowed.
- `RunEnd` may carry an optional `reason`. Task 4 reads the recorded outcome, not `RunEnd`, and is not affected.

## Self-review

- Spec coverage: design points 1 (Task 3 options, Task 4 S3/S4), 1a (Task 2 set is the deliberate act; nothing else calls `startProfileRun` with `startedBy: "schedule"`), 2 (held run-waiting, Task 3), 3 (held / refused, Task 3), 4 (Task 1), 5 (Task 2), 7a (Task 3); "What you will see" (Task 4, 5); "Where a schedule lives" (Task 2); times (Task 4); notice rules (Task 5).
- Types: `ProfileSchedule`, `ScheduledCheckOutcome`, `CheckHold`, `RunEnd`, `startProfileRun` are named the same in every task.
- Proportion: decisions, signatures and test names; no bodies but the due rule's description.
