# Task P2S1-t2 — Schedules inside the project (report)

Status: DONE. Branch `p2s1-t2-schedules`, head **ee64c65** (one commit on base 755451f). Not pushed. `git status --short`: empty.

## What was built
- `packages/core/src/changelog.ts:3-14`: `| "schedule"` added to `EntityType`.
- `packages/shared/src/api/scheduled-checks.ts` (new): `PROFILE_CHECK_EVERY`, `ProfileCheckEvery`, `PROFILE_CHECK_INTERVAL_MS` (daily 86_400_000, weekly 604_800_000), `ScheduledCaptureOptions`, `ProfileFieldsChanged`, `ScheduledCheckOutcome`, as the plan declares them. Exported through `packages/shared/src/api/index.ts` (last line), which `packages/shared/src/index.ts` already re-exports with `export *`.
- `packages/library/src/repo/schedules.ts` (new):
  - `ProfileSchedule`, `ScheduleInput`, `SchedulesNewerError` (:60, its own name and a fixed message).
  - `readList` (:107): `core.assertUnlocked` first, so a locked project cannot be read even when there is no file. A missing file reads as `[]`. A sealed file is decrypted with `core.key` (as `loadPseudonyms` does). `formatVersion` > 1 throws `SchedulesNewerError`. Any other shape (bad JSON, no version, entries without id/url/platform/every/paused/options, or a decrypt failure) throws a plain Error with a FIXED message, never the parser's message, because Node's JSON error quotes the file's content. Nothing is cached.
  - `writeList` (:123): `tx.writeFile(<Project>/schedules.json | schedules.json.enc, …, { encrypt: core.encrypted(st), mode: 0o600 })`. It is only ever called inside `runMutation`.
  - `setSchedule` (:254): checks the input before anything else.
    - The URL must classify as a profile or playlist of YouTube, Instagram or TikTok, else `InvalidInputError(plainReason("UNSUPPORTED_URL"))`.
    - `every` must be daily or weekly. `until`/`maxItems` are refused with TypeError. Only the declared option keys are kept, each value-checked. `legalBasis` and `title` go through `nonBlank`.
    - It then asks the profile capture's store decision: `identifiable = policy containsIdentifiable ?? true`, and `legalBasis` = the one given, else the rules' `social-media` default.
    - Op `schedule.set`, with `auditDetails {platform, every}`. The entity is set inside the change. A profile already scheduled (same canonical address) has `every`, `options`, `legalBasis` and `title` replaced and `setAt` set; `id`, `paused`, `resumedAt`, `lastAttempt` and `lastOutcome` are kept.
  - `changeOne` helper: the other five changes (`pause`, `resume` (sets `resumedAt`), `remove`, `attempt`, `outcome`) each ask `store {identifiable:false, hasLocation:false}` with entity `{type:"schedule", id}`. A missing id gives `NotFoundError("Scheduled check", id)` inside the change: rolled back, no event.
  - `recordScheduleOutcome` (:354): checks the outcome and keeps only its kind's declared fields; `at` is normalised to ISO with milliseconds. Its `auditDetails` are `{outcome: kind}`. With `attempt` it also sets `lastAttempt = {at: o.at, trigger}` in the same change.
- `packages/library/src/repo/repo.ts:1786-1818`: the seven `Repo` wrappers with the same names, as `setProjectAutomation`.
- `packages/library/src/repo/index.ts:3-4`: exports. `packages/library/src/index.ts` already re-exports `./repo/index.js` with `export *`, so it was not changed.

## Tests (`packages/library/src/repo/schedules.test.ts`, 16)
All 16 were first run against a stub whose functions threw "not implemented", and all failed on that error. Before the stub existed, the run failed with "module not found". Then they passed. The plan's tests, with its names and values:
1. `setSchedule is governed and audited…`: one allow event, op `schedule.set`, entity schedule id. The detail keys are exactly `changes, every, op, platform, txn`. `JSON.stringify(events)` holds no address, handle, title, legal basis or reason. The file is 0600, `{formatVersion:1, schedules:[s]}`. `project.json` holds no address or handle.
2. `each of pause, resume, remove, attempt and outcome is one audited change with its op`: exactly one event each, with its op and the exact detail keys (`outcome` only on the outcome event). A missing id gives NotFoundError, no event, and the file is unchanged.
3. `kept across a reopen; a second set … replaces it and keeps lastAttempt`.
4. `refuses until and maxItems, a post link, an unsupported site; nothing written, no event`. This test also covers a bad quality and a bad `every`, a YouTube video, and that a YouTube channel, a playlist and a TikTok profile are accepted.
5. `a set without a legal basis where the rules need one and give no default is refused and audited (PolicyDeniedError)`: both an absent and a blank basis give a deny event with op `schedule.set` and nothing identifying. With a basis given it is allowed; the rules' `social-media` default also allows it.
6. `an encrypted project's schedules file holds no address in the clear; locked: listSchedules throws ProjectLockedError`:
   - The raw `.enc` bytes, `project.json` and every change-log and audit file hold no address, handle, title, basis or reason. The `.enc` file is 0600.
   - The copy a read returns can be changed without changing what is kept.
   - Locked: the read and all six writes throw ProjectLockedError, and the bytes are unchanged. After unlocking it reads again.
7. `a schedules file of formatVersion 2: …`, run twice (plain and encrypted): the read and all seven writes throw SchedulesNewerError, the file is byte-identical, no event.
8. The crash-point loop (`before-changes`, `before-audit`, `before-marker-delete`), in an encrypted project with an existing list: after a reopen the list is the old one, or the new one for `before-marker-delete`. There is exactly one file (`schedules.json.enc`), the expected count of `schedule.set` allow events, and `verifyAudit` is ok.
9. `read-only library: every write throws ReadOnlyLibraryError`. The list can still be read; the file is unchanged.
10. `recordScheduleOutcome with attempt sets lastAttempt and lastOutcome in one change`.
11. `in a project whose protocol has expired (a capture is refused): …` (R827 (5)): `checkCaptureAllowed` is refused with "Protocol expired on 2026-12-01". After that, outcome, pause, resume, attempt and remove each succeed with one allow event.

Added beyond the plan:
- `an attempt or an outcome of the wrong shape is refused; nothing written, no event`.
- `a schedules file that cannot be read is an error, never an empty list; no write replaces it`.

## Mutations (each applied alone, the test file run, the original restored; scratch files removed by name)
| Mutation | Failed |
|---|---|
| skip the seal (`encrypt: false`) | encrypted-file test, all 3 crash tests |
| address in the audit details (`{platform, every, url}`) | set test (detail keys and the text search), encrypted test |
| `pauseSchedule` writing the file outside `runMutation` | each-op test (no event), R827 (5) test |
| accept a newer format (no `SchedulesNewerError`) | both formatVersion 2 tests |
| set asks the always-allowed store (governance dropped) | legal-basis test |
| outcome with `attempt` not setting `lastAttempt` | outcome+attempt test |
| no `mode: 0o600` | set test, encrypted test |
| a read cache per project | each-op, reopen, refuses, encrypted (locked) tests |
| `until`/`maxItems` accepted | refuses test |

## Runs (last line of each)
- `schedules.test.ts`: Tests 16 passed (16)
- `src/repo/automation.test.ts`: Tests 1 passed (1)
- `src/repo/txn-completion.test.ts`: Tests 9 passed (9)
- `@ao/core src/changelog.test.ts` (the only test file that imports `changelog.ts`, found by searching for `changelog` and `EntityType`): Tests 25 passed (25)
- `@ao/shared src/api/boundary.test.ts` (I touched the api index): Tests 19 passed (19)
- `pnpm --filter @ao/core typecheck`, `@ao/shared`, `@ao/library`: clean. `@ao/library-service typecheck`: clean.

## Departures from the plan
- The shared export goes into `packages/shared/src/api/index.ts` rather than `packages/shared/src/index.ts`. The latter re-exports the former with `export *`, so the result is the same.
- The library exports go into `repo/index.ts`, where `setProjectAutomation` is exported; `src/index.ts` re-exports it with `export *`.
- `options` keeps only the declared keys. Capture options such as `refreshIfExists` and `legalBasis` are dropped silently rather than refused, so Task 4 can pass the capture form's options minus `until`/`maxItems`. Only `until` and `maxItems` are refused, as the plan says. `metadataOnly: false` and `includeComments: false` are stored as absent.
- `setSchedule` keeps `paused` and `resumedAt` on a replace. The plan lists only what is replaced and what is kept, so I left every unlisted field as it was.
- The stored `legalBasis` is the one given, not the rules' default; the default is used only for the decision.
- The deny event of a refused `setSchedule` carries no entity, because the id is not known until the file is read inside the change.

## NEEDS A RULING
None. The policy engine allows `store {identifiable:false, hasLocation:false}` in a project whose protocol has expired: protocol expiry is checked only for `capture` (`packages/core/src/governance/engine.ts:210-212`; `store` at :235-254 does not look at it). The R827 (5) test proves this.

## New sentences a person can read
None on screen. Two fixed error messages exist in code and are not shown as screen sentences (Task 4 maps them to S34/S35):
- "The scheduled checks of this project were saved by a newer version of the app"
- "The scheduled checks of this project could not be read"

## Uncertain
- An encrypted project that also has a plain `schedules.json` (or the reverse) ignores the other file.
- Whether Task 3 and 4 reviewers want unknown option keys refused rather than dropped.
