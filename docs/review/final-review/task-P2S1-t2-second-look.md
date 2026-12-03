# Task P2S1-t2: second look at the fix round (schedules inside the project)

Worktree `.claude/worktrees/p2-t2`, branch `p2s1-t2-schedules`, fix range `ee64c65..30da22d` (two commits: 514a2fb, 30da22d). I did not build this and did not write the first review. I changed no product code and committed nothing.

## Verdict: READY

All six rulings are built and hold under my probes. Every line the fix added is guarded by a test that turns red when the line is broken (21 of 21 fix-line mutations killed). The strict read accepts everything the code itself writes (170 sets per project kind and 30 outcome/attempt writes, read back after each), so no researcher is locked out by it. Nothing identifying reached any file of an encrypted library after the restore, after the seven changes, or after a crash at any of the three points.

There are no Critical or Important findings. I found 4 Minor findings. None needs fixing before merge; Minor 1 is the only one worth a line in the plan.

## Findings

### Minor

**m1. The read is strict about the fields the ruling listed, but not about the entry as a whole.** `schedules.ts:109-121`.
- Probe: one entry differing from a good one by one field, read with `listSchedules`. The read ACCEPTED these entries:
  - an empty `id` (`""`);
  - a `url` that is not an address (`"garbage"`);
  - a `url` of another platform than `platform` (a TikTok address with `platform: "instagram"`);
  - a non-canonical `url`;
  - a blank `title` or `legalBasis`, which the set would never write (it trims and drops blanks);
  - unknown top-level keys, including a top-level `until` or `maxItems`.
- Those keys are carried forward forever. A `setSchedule` on top of `{…, extra: "anything", until: "2026-02-01"}` succeeds, and the file written back still holds `extra` and `until` (`structuredClone(before)` at `:345`).
- With `id: ""`, `pauseSchedule(p, "")` succeeds.
- The ruling's list did not name these fields, so this is not a departure from it. But it falls short of the head comment's "exactly what the changes below can write, nothing more", which is written for options, attempt and outcome only.
- What a researcher meets: nothing, unless the file was hand-edited or damaged. Task 3 would then act on a `url`/`platform` pair that disagree.
- Possible fix: compare each entry's own key set with the type's keys, and require `url` to be `classifyUrl(url).canonicalUrl` of `platform`.

**m2. The read's older checks (platform, `paused`) are still not pinned by any test.** First review mutations M3 and M4 still survive (table below). The ruling's strict-read table adds rows only for the new checks. One more row each would kill them.

**m3. `core.assertUnlocked` in `readList` (`:166`) is still untested.** The first review's mutation still survives. By reading the code: without that line, a locked encrypted project with no schedules file lists `[]` instead of `ProjectLockedError`. The first review marked this as known; ruling 6 did not list it.

**m4. The restore's `map` over the paused text is not observable** (`restore.ts:753`). Removing `map(...)` and writing the paused text as it is leaves all 16 restore tests green. A schedule holds no id of the restore's map and no project folder path, so the map is a no-op in practice. It would only rewrite a `title` or `legalBasis` that happened to equal a mapped id or start with the old folder path. This is harmless. I note it because a later reader may think the map is load-bearing.

### Observations (no finding)
- **An empty or whitespace-only `governance.yaml` is not "unreadable".** The engine reads it as the default rules, and those rules require encryption at rest.
  - Plain project: the set and all five changes are refused ("Governance requires encryption at rest…").
  - Encrypted project: they are all allowed (`allow_with_conditions`).
  - This is `decide`'s behaviour for every change of the project, not the fix's, and it is not more permissive for schedules than for anything else.
- **A damaged rules file's deny reason quotes the YAML parser's text.** This is old `decide` behaviour, as the first review said. It contains no schedule data.
- **Comments in an unencrypted project.** Where the rules leave `pseudonymizeFileNames` at its default (true), every set with comments is refused by the engine: "Pseudonymized names need the encrypted pseudonym map…". A capture with comments is refused there in the same way. The fixer reported this.

## What I proved, per press point

1. **Fail closed.**
   - Damaged and missing `governance.yaml`, plain and encrypted: the set, a set with comments, and each of pause, resume, remove, attempt and outcome all throw `PolicyDeniedError`. The schedules file keeps its bytes. No `txn-*` marker is left.
   - Each refusal is audited as a deny with the op and no address, handle, title, basis or reason.
   - Empty and whitespace-only files: see Observations.
   - `unreadablePolicyFallback` is passed only by `governance-edit.ts:206` (grep).
   - Nothing in the fix is more permissive when the rules are unreadable. `policyOf` gives null, so `identifiable` falls back to true. A set with comments and no given basis is refused before the change (`InvalidInputError`), not allowed.
2. **A set clears a pause.** Plain and encrypted, after set, outcome, attempt, pause, resume, pause, then set:
   - The schedule has `paused: false` and no `resumedAt`, and `lastAttempt` and `lastOutcome` are deep-equal to before.
   - The audit entry is `{op:"schedule.set", platform, every, txn, changes:N}`.
   - The change log holds `/every` with its before and after, `/paused true→false`, `/resumedAt` (its old value, removed) and `/setAt` with its before and after. That is truthful.
3. **The strict read.**
   - (a) The fixer's 22 rows hold. My extra rows are refused as they should be:
     - an id that is not a string; a url that is not a string; platform `facebook`; every `hourly`; paused `"yes"` or missing;
     - options null, an array or missing; `includeComments:false`; a bad `since`, `contentTypes` or `transcribe`; `until: null`;
     - `setAt` without milliseconds; `resumedAt` with an offset or null; title null;
     - an attempt with an extra key, a blank runId, or null;
     - a completed outcome with a negative or fractional count, a profile flag set to false, or an unknown profile key;
     - a paused outcome without a runId; an outcome `at` without milliseconds; an outcome of null.
     - What it accepts: see m1.
   - (b) It accepts all the code writes. Plain and encrypted, 34 option sets × 5 title/basis variants, read back after each. The option sets cover every value of each declared list, every `every`, `transcribe` true, false and `"project-default"`, an empty and a duplicated `contentTypes`, false flags, and an unknown key. The title/basis variants are none, padded, both, and blank.
   - Every one read back. The only failures were the policy refusals of comments in a plain project (see Observations).
   - Outcomes of all five kinds, each without and with both triggers, also read back. Their instants covered `Z` without milliseconds, an offset with milliseconds, a date only, an RFC 1123 date, a fractional second, year +010000 and year 0001. The counts covered `-0` and `1e21`, and the profiles `{}`, all flags and a false flag.
   - Attempts with a padded runId, pause, resume, a pause followed by a set, and remove all read back.
4. **Comments and the legal basis.**
   - With no basis given (undefined, `""`, `"   "` or null) and none in the rules, the set is refused with the existing sentence "Record a legal basis for this project's social-media data, then try again." It leaves 0 audit entries and no marker.
   - With the basis only in the rules' default (`requireLegalBasis: true`), the set is allowed. The stored `legalBasis` is absent: only a given basis is stored.
   - In the plain project with pseudonymized names, the set with comments is refused by the engine. The deny entry is `{action:"store", decision:{deny, "Pseudonymized names need…"}, details:{op:"schedule.set"}}`, with no entity and no address. The same set without comments is allowed.
   - The engine has no rule that forbids identifiable data outright. This is the nearest case.
   - A blank basis counts as none.
5. **The restored copy.** Plain and sealed:
   - Every schedule of the copy is paused with no `resumedAt`. The last outcome is kept. The original's file keeps its bytes.
   - A schedule's `id` is kept as it was: it is not in the restore's id map. The copy's schedule ids therefore equal the original's, which is harmless because they live in different projects.
   - The copy keeps the original's key.
   - A file the strict read refuses is restored byte for byte, and in the sealed case it stays decryptable with the copy's key. I tried five such files:
     - an unknown option key and a duplicate id (copy: "could not be read");
     - a newer format (copy: `SchedulesNewerError`);
     - bad JSON and an empty body (copy: "could not be read").
   - A sealed file of random bytes, which the walker cannot open, is kept byte for byte. The restore does not fail, and no plain `schedules.json` appears.
   - A scan of every file under the library after the sealed restore found no address, handle, title, basis or reason.
   - The copy's audit log holds `backup.create` and `project.restore` entries with nothing of a schedule.
   - A set on the copy succeeds.
6. **The new tests.** See the mutation table: every fix line is killed. Of the first review's 13 mutations, 8 are now killed, 1 is not observable (M8), and 3 still survive (M2, M3, M4). M4b, which I added, is equivalent.
7. **What held before.** Encrypted project:
   - I ran a set, a refused set with comments, a replacing set, pause, resume, attempt, and an outcome with an attempt, then later a remove.
   - I crashed a set and an outcome at `before-changes`, `before-audit` and `before-marker-delete`.
     - The two early points leave the old list.
     - `before-marker-delete` leaves the new list.
     - No marker is left after the reopen, and `verifyAudit` is ok each time.
   - Scans of the kit's whole temporary root found nothing in the clear, mid-crash and after each reopen.
8. **The interface.**
   - It matches the plan's Task 2 "Produces" block: the names, the signatures, ops `schedule.set/.pause/.resume/.remove/.attempt/.outcome`, entity `schedule`, `NotFoundError("Scheduled check", id)` and `SchedulesNewerError`.
   - Newly exported: `pausedSchedulesText(text): string | null` from `repo/schedules.ts` only. It is not re-exported from `repo/index.ts`, and its one caller is `restore.ts`.

## Mutations (each applied alone, the file run, restored with `git checkout -- <file>`)

| Mutation | File run | Result |
|---|---|---|
| M1 decrypt failure → `return []` | schedules | killed (2) |
| M2 no `assertUnlocked` in `readList` | schedules | **survived** (m3) |
| M3 no platform check in the read | schedules | **survived** (m2) |
| M4 no `paused` check in the read | schedules | **survived** (m2) |
| M4b no `isObj(options)` in the read | schedules | survived (equivalent: `writtenAs` refuses it) |
| M5 no `Number.isInteger` | schedules | killed |
| M6 no `tx.record` in `changeOne` | schedules | killed (2) |
| M7 no `tx.record` in `setSchedule` | schedules | killed (2) |
| M8 `containsIdentifiable ?? false` | schedules | survived (not observable: `decide` denies unreadable rules) |
| M9 unknown option keys kept | schedules | killed (2) |
| M10 `moment` not normalised | schedules | killed |
| M11 title kept on a replace | schedules | killed |
| F1 set keeps `paused` | schedules | killed |
| F2 set keeps `resumedAt` | schedules | killed |
| F3 no duplicate-id check | schedules | killed |
| F4 no duplicate-url check | schedules | killed |
| F5 no `setAt` check | schedules | killed |
| F5b `isInstant` without the one-form test | schedules | killed |
| F6 no `resumedAt` check | schedules | killed |
| F7 no title type check | schedules | killed |
| F8 no legalBasis type check | schedules | killed |
| F9 no options check | schedules | killed |
| F10 no lastAttempt check | schedules | killed |
| F11 no lastOutcome check | schedules | killed |
| F12 `writtenAs` checks the shape only (no deep-equal) | schedules | killed |
| F13 `attemptOf` leaves `runId` unchecked | schedules | killed |
| F14 no comments/basis refusal | schedules | killed |
| F15 comments not asked as identifiable | schedules | killed |
| F16 comments refusal ignores the rules' default | schedules | killed |
| F23 `unreadablePolicyFallback` passed in `changeOne` | schedules | killed |
| F17 `pausedSchedulesText` does not pause | restore | killed (2) |
| F18 `pausedSchedulesText` keeps `resumedAt` | restore | killed (2) |
| F19 restore rethrows a decrypt failure | restore | killed (sealed) |
| F20 restore rewrites a refused file generically | restore | killed (2) |
| F21 restore's schedules branch removed | restore | killed (4) |
| F22 restore's paused text not mapped | restore | survived (m4, equivalent in practice) |

## Runs
- `src/repo/schedules.test.ts`: 28 passed.
- `src/repo/restore-sealed-purposes.test.ts`: 16 passed.
- `src/export/backup.test.ts`: 23 passed.
- `pnpm --filter @ao/library typecheck`: clean.
- Probe file `src/repo/zz-second-look-probe.test.ts`: written, run, and removed by exact name.
- Mutation script: written in my session scratchpad and removed by exact name.
- `git status --short`: empty. Head is still 30da22d.

## Not checked
- The move-library and integrity-check walkers: the fix does not touch them, and I did not run their tests.
- A real macOS file system (modes, APFS).
- Task 3's handling of a held or refused check (not built).
- Capital letters in handles (first review Minor 3) and the rules being read outside the write queue (Minor 9): listed as not to be built.
- The M2 consequence (m3): I worked it out from the code and did not run it under the mutation.
