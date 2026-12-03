# Task P2S1-t2: fix round report (schedules inside the project)

Worktree `.claude/worktrees/p2-t2`, branch `p2s1-t2-schedules`. Base ee64c65. Head **30da22d**. Not pushed.

Commits:
- `514a2fb` fix(library): a schedule's file is read strictly; a set clears the pause; comments need a legal basis at the set; unreadable rules refuse every change (stage 1, T2 review)
- `30da22d` fix(library): a restored copy's scheduled checks come back paused (stage 1, T2 review)

The rows below give line numbers as they are at 30da22d. "Red" means I applied the mutation alone, ran the file, and restored the file from a scratch copy, which I then checked with `cmp`.

## Ruling 1: unreadable rules refuse every change
- Built:
  - Code: no change. `decide` already fails closed, and no `unreadablePolicyFallback` is passed.
  - Comments rewritten in the agreed words: the head comment at `schedules.ts:8-16` and the `PLAIN_STORE` comment at `schedules.ts:75-80`.
- Test: `schedules.test.ts:402` "where the project's rules cannot be read, every change is refused (PolicyDeniedError): the file byte-identical, no txn marker left".
  - Setup: `governance.yaml` is damaged (`identifiability: [unclosed`).
  - Checks: the set and each of the five changes is refused with `PolicyDeniedError`. The schedules file keeps its bytes. No `.tmp/txn-*` is left.
- The test passed when first written, because the behaviour already existed.
- Red check: I passed an `unreadablePolicyFallback` (a minimal open policy) in `changeOne`. Result: red ("promise resolved instead of rejecting").
- A first, too-small fallback policy survived. It defaulted to encryption required, so the store was still denied. I corrected the mutation, not the test.

## Ruling 2: a set clears the pause
- Built: `schedules.ts:343` sets `paused: false` on a replace, and `:345-348` deletes `resumedAt`. The doc comment is at `:308-313`.
- Test: `schedules.test.ts:420` "a set clears the pause: paused false and no resume instant". It runs set, pause, resume, pause, then set.
- Failed first, as expected: "expected true to be false".
- Red checks:
  - `paused: false` removed: red.
  - `delete next.resumedAt` removed: red.

## Ruling 3: the read is strict
- Built in `readBody`, `schedules.ts:98-123`, with helpers `isInstant` `:126`, `writtenAs` `:129-135` and `attemptOf` `:138-141`.
- Fields already checked before this round:
  - `id` and `url` are strings.
  - `platform` is youtube, instagram or tiktok.
  - `every` is in `PROFILE_CHECK_EVERY`.
  - `paused` is a boolean.
  - `options` is an object.
- Fields checked now. Each failure gives the same fixed "The scheduled checks of this project could not be read":
  - `setAt` is required and must be an instant in the one form, `new Date(v).toISOString() === v` (UTC with milliseconds, as `tx.at` writes it).
  - `resumedAt`, if present, must be an instant in the same form.
  - `title`, if present, must be a string.
  - `legalBasis`, if present, must be a string.
  - `options` must deep-equal (`isDeepStrictEqual`) what `scheduledOptions` would write for it. This refuses:
    - `until` and `maxItems`;
    - any key outside since, contentTypes, metadataOnly, includeComments, quality, cookiesFromBrowser, transcribe, transcribeModel;
    - a value that is not one of the choices;
    - a `false` flag (the type allows `true` only).
  - `lastAttempt`, if present, must deep-equal `attemptOf(v)`: `{ at, trigger: "scheduled"|"now", runId?: non-blank string }`, with `at` in the one form and no other key.
  - `lastOutcome`, if present, must deep-equal `outcomeOf(v)`. That means:
    - one of the five kinds of `ScheduledCheckOutcome` (`packages/shared/src/api/scheduled-checks.ts`), with every required field of that kind and the right types;
    - `at` in the one form;
    - for `completed`, the counts are whole numbers of 0 or more, and `profile`, if present, holds only true flags;
    - no key beyond the kind's own.
  - No two entries share an `id`.
  - No two entries share a `url`.
- Test: `schedules.test.ts:434` "the read is strict…". It is one table of 22 bad files, including `formatVersion` 1.5. For each one:
  - `listSchedules` throws the fixed text;
  - `setSchedule` on top throws it;
  - the file is unchanged.
- A readable two-entry file reads first, so each bad entry differs from a good one by one field only.
- Failed first: "promise resolved instead of rejecting".
- Red checks, each line removed alone, all red:
  - the duplicate-id check;
  - the duplicate-url check;
  - the `setAt` check;
  - the `resumedAt` check;
  - the `title` check;
  - the `legalBasis` check;
  - the `lastAttempt` check;
  - the `lastOutcome` check;
  - the `options` check;
  - `Number.isInteger` in the newer check.
- "The instant must be in the one form" first survived. I added the row "setAt an instant not in the one form", and it is now red.

## Ruling 4: comments need a legal basis at the set
- Built:
  - `schedules.ts:331-332`: with `includeComments` and no basis (neither given nor the rules' social-media default), `InvalidInputError(plainReason("LEGAL_BASIS_REQUIRED"))` is thrown before `runMutation`, so there is no audit entry and no marker.
  - `:333`: `identifiable = comments || (rules' containsIdentifiable ?? true)`.
- The existing sentence, quoted from `capture/errors.ts:53`: **"Record a legal basis for this project's social-media data, then try again."** I added no new sentence.
- Test (a), `schedules.test.ts:480`: refused with that message; no event, no file, no `.tmp/txn-*`. The same set without comments is allowed. With the rules' default basis, comments are allowed.
  - Failed first: "expected … to be an instance of InvalidInputError".
  - Red check: the refusal disabled turns it red.
- Test (b), `schedules.test.ts:497`: the project is encrypted, its rules say `containsIdentifiable: false` and `pseudonymizeFileNames: true`.
  - A set without comments is audited `{result:"allow"}`.
  - A set with comments and a basis is audited `allow_with_conditions` with `pseudonymize-names`. This proves the store was asked as identifiable.
  - Failed first, as expected.
  - Red check: `|| includeComments` removed turns it red.
- Note: in an unencrypted project whose rules leave `pseudonymizeFileNames` at its default (true), a set with comments and a basis is refused by the engine with "Pseudonymized names need the encrypted pseudonym map…". A capture with comments is refused there in the same way (`storeCheck(true)`). That is why the default-basis case in test (a) uses an encrypted project.

## Ruling 5: a restored copy's schedules come back paused (own commit, 30da22d)
- Built:
  - `schedules.ts:143-162` exports the pure function `pausedSchedulesText(text): string | null`. It reads with the strict `readBody`, sets `paused: true` on every schedule, deletes `resumedAt`, and returns the file text. It returns null for a file the read refuses (unreadable or newer).
  - The walker in `restore.ts:742-755` handles `schedules.json` and `schedules.json.enc`:
    - a file that cannot be decrypted is kept as it is;
    - a file the read refuses (null) is kept byte for byte;
    - otherwise the paused text goes through the restore's usual `map` and is written back (sealed with the project key for `.enc`, 0600).
  - The import is at `restore.ts:61`.
- Only the root-level names are matched (`files` is relative to the project's staging folder).
- Tests in `repo/restore-sealed-purposes.test.ts`, the only restore test file beside `restore.ts`. Each runs plain and sealed:
  1. "after a backup and a restore, every schedule of the copy is paused with no resume instant; the original's are unchanged":
     - The copy's `listSchedules` equals the original's with `paused: true` and no `resumedAt`.
     - The original's list is unchanged.
     - Sealed case: no file under the library root holds the address, handle, title or legal basis in the clear, and the copy has only `schedules.json.enc`.
     - Failed first: the `resumedAt` and `paused` diff.
  2. "a schedules file the read refuses (unreadable, newer, not decryptable) is restored byte for byte, and reads in the copy as it did":
     - Cases: bad JSON, `formatVersion` 2, and (sealed only) a file sealed under another key.
     - The copy's bytes equal the original's. The copy reads as "could not be read" or `SchedulesNewerError`.
     - Failed first: the restore threw on the bad JSON.
- Red checks:
  - no pause: red;
  - `resumedAt` kept: red;
  - the decrypt failure rethrown: red;
  - a refused file rewritten generically: red.

## Ruling 6: tests for rules nothing pinned
Each test below turned red when I broke the line it guards.
- Sealed file that cannot be decrypted, `schedules.test.ts:510` (truncated; another project's sealed file). Covers `listSchedules` and the set on top, with the bytes untouched. Red with decrypt failure → `return []`.
- Change log, `schedules.test.ts:528`, plain and sealed (sealed lines opened with `openLine`). Checks the exact entries for set (create with the whole schedule), pause, resume (`/paused` and `/resumedAt`), attempt, outcome and remove (delete with the whole schedule). Sealed case: no needle is in the change-log files.
  - Red without `tx.record` in `changeOne`.
  - Red without `tx.record` in `setSchedule`.
  - Note: diffToChanges writes one change per changed field, so "one entry" is read as the exact before/after changes of that one schedule.
- `formatVersion` 1.5: a row of the strict table. Red without `Number.isInteger`.
- Unknown option keys are dropped, `schedules.test.ts:573`. Red when `scheduledOptions` keeps the given keys.
- An instant normalised, `schedules.test.ts:580`. `+01:00` is stored as UTC with milliseconds, in both `lastOutcome.at` and `lastAttempt.at`; a bad one is refused with the file untouched. Red when `moment` does not normalise.
- A set without a title removes it, `schedules.test.ts:592`. Red without `else delete next.title`.

## NEEDS A RULING
None.

## Not built (as listed)
- Review Minor 3 (capital letters, `classifyUrl`).
- Review Minor 9 (rules read outside the queue).
- The integrity check.

## Runs (last lines)
- `schedules.test.ts`: 28 passed (28).
- `src/repo/restore-sealed-purposes.test.ts`: 16 passed (16).
- `src/export/backup.test.ts`: 23 passed (23).
- `pnpm --filter @ao/library typecheck`: clean. `@ao/shared` and `@ao/core` are not touched.
- `git status --short`: empty.
- Scratch files: the mutation script and the copies were in my session scratchpad. I removed them by exact name.
