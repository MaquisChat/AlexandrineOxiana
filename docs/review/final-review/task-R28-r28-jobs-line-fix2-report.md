# Round 28, branch `r28-jobs-line` (worktree fr-832): second fix report

Head: 3ce3375, one commit on top of 65f3673. Nothing was pushed. The commit ends with the two trailer lines.

All logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/`. Their names begin with `r28-jobs-line-fix2-`.

All new tests are in `packages/ui/src/screens/Library.test.tsx`, in the describe "FR-852: the transcription line is read from the service".

## Product lines changed

- `packages/ui/src/screens/Library.tsx`, component `Library`:
  - Two new refs beside `readSeq`: `applied` (the number of the newest read whose answer was used) and `lockEpoch` (a count of successful locks on this screen). The ref comment above them was rewritten to say so.
  - Function `readTranscriptions`: each read now also remembers `lockEpoch` when it is sent. The old line `if (n !== readSeq.current) return` is replaced. An answer is now dropped when its number is lower than `applied`, or when its remembered count is not the current `lockEpoch`. An answer that passes both checks sets `applied` to its number, then seeds and prunes exactly as before. The failure handler is unchanged.
  - The "Lock project" handler: after `markLocked`, `lockEpoch` goes up by one, before `readTranscriptions()` sends the lock's own read.
- `packages/ui/src/api/library.ts`, `runningTranscriptions`: when the answer's `transcriptions` is not an array, the call now throws (it rejects). When it is an array, entries without a string `jobId` are left out, as before. The thrown error is never shown to a person; the screen's failure handler swallows it.
- No sentence, label or word that a person sees was added or changed.

## Points

### C2: the rule "the newest read sent wins" is replaced by `applied` and `lockEpoch` (product change)

- **T-a1:** "an older read's answer is used when the newer reconnect read fails (R28 second rulings, T-a1)". The open read is held and lists j1 of p1 at 0.4. The stream drops; the reconnect read answers 500. The held read is released. The line "Transcribing recordings 40/100" shows.
  - Seen failing first against the code as it stands, by an assertion: "expected '' to be 'Transcribing recordings 40/100'". Log: `r28-jobs-line-fix2-2-asis.log` (and `-1-asis.log`, where the last check was still a query by text).
- **T-a2:** "an older read's answer is used when the newer reconnect read never answers (R28 second rulings, T-a2)". The same, with a reconnect read that never answers.
  - Seen failing first against the code as it stands, same assertion. Log: `r28-jobs-line-fix2-2-asis.log`.
- **T-b:** "an older read that answers [] after a newer read seeded the line leaves the line (R28 second rulings, T-b)". The open read is held. The reconnect read answers with j1 at 0.4 and the line shows. The held read then answers `[]`. The line stays.
  - It passed against the code as it stands (as the table expects).
  - Seen failing under the closing check's mutation M7 (`if (n !== readSeq.current && list.length > 0) return;`), by "expected '' to be 'Transcribing recordings 40/100'". Log: `r28-jobs-line-fix2-4-M7.log`. (An earlier run, `-3-M7.log`, failed the same test while its last check was still a query by text; I then made that check compare the status text.) M7 was undone with `git checkout --`.
  - Seen failing with the new rule built and the `applied` check removed (`if (epoch !== lockEpoch.current) return;`), same assertion. Log: `r28-jobs-line-fix2-6-no-applied.log`.
- **T-c:** "a read sent before a lock brings no line back when the lock's own read fails (R28 second rulings, T-c)". The open read is held and lists j1 of p2. The person unlocks "Clinic interviews" and locks it; the lock's read answers 500. The held read is released. No line shows.
  - It passed against the code as it stands, and passed with the new rule (`r28-jobs-line-fix2-5-rule.log`).
  - Seen failing with the `lockEpoch` check removed (`if (n < applied.current) return;`), by "expected <span></span> to be null". Log: `r28-jobs-line-fix2-7-no-lockEpoch.log`.
- **How the two mutations of the new rule were undone:** the rule was not yet committed, so `git checkout --` would have removed it too. Instead I kept a copy of the built file in the scratch folder (`r28-jobs-line-fix2-Library.tsx.keep`), copied it back after each mutation run, checked with `cmp` that it was identical, and removed the copy by its exact name at the end.
- **The existing tests stay green:** the finding 2 test (the reviewer's P2) passes under the new rule. It also passes with the `lockEpoch` check removed, because there the lock's read answers `[]` and `applied` then drops the older answer; T-c is the test that needs `lockEpoch`.

### C1: a malformed answer rejects (product change)

- **T-d1:** "an answer %s leaves a line made by an event and adds none (R28 second rulings, T-d1)", an `it.each` with two cases: "without transcriptions" and "with transcriptions as a string". An event makes the line "Transcribing recordings 20/100" on the first stream. Every read of `/jobs` answers the malformed body. The stream drops and the reconnect read is answered. The "Background jobs" status reads exactly "Transcribing recordings 20/100". Vitest reported no unhandled rejection.
  - Seen failing first against the code as it stands, both cases, by "expected '' to be 'Transcribing recordings 20/100'". Log: `r28-jobs-line-fix2-2-asis.log`. It still failed with only the C2 rule built (`r28-jobs-line-fix2-5-rule.log`), and passed once `runningTranscriptions` rejected (`r28-jobs-line-fix2-8-C1.log`, 79/79).
- **T-d2:** "an entry without a jobId is left out and the good entry's line shows (R28 second rulings, T-d2)". The answer is an array with one entry without `jobId` (progress 0.5) and one good entry j1 at 0.3. The status reads exactly "Transcribing recordings 30/100".
  - This is a pin. Seen failing with the entry filter removed (`return list as RunningTranscription[];`), by "expected 'Transcribing recordings 50/100Transcr…' to be 'Transcribing recordings 30/100'". Log: `r28-jobs-line-fix2-9-no-filter.log`. The finding 7 case "with an entry that has no jobId" failed there too. The mutation was undone the same way (a scratch copy, `r28-jobs-line-fix2-library.ts.keep`, copied back, checked with `cmp`, then removed by name).
- **Finding 7 test, expectation changed:** "an answer %s adds no line and throws nothing (R28 finding 7)". The cases "without transcriptions" and "with transcriptions as a string" now expect `testApi().runningTranscriptions()` to REJECT, not to resolve to `[]`. The case "with an entry that has no jobId" still expects `[]`. The check that the status is empty is unchanged in all three cases.

### C3 (test only)

- Covered by T-b above: it catches M7, which the closing check found surviving.

## Stopped

Nothing. Every point of section 5 is done.

## Test results

Each file was run alone in the foreground with `nice -n 10`, after the final code, before the commit (the commit holds exactly those files). No run timed out.

| File | Result | Duration | Slowest test |
|---|---|---|---|
| src/screens/Library.test.tsx | 79/79 | 37.4 s | "an older read's answer is used when the newer reconnect read never answers (R28 second rulings, T-a2)", 2.3 s |
| About.test.tsx | 18/18 | 5.2 s | no test over 300 ms |
| NewProject.test.tsx | 14/14 | 9.4 s | "after the encryption refusal, choosing a passphrase completes the create as an encrypted project", 700 ms |
| Library.recheck.test.tsx | 13/13 | 12.5 s | "a job still running when the stream comes back: the button stays off, and its progress is brought up to date", 2.2 s |
| Library.attachStop.test.tsx | 22/22 | 9.2 s | "while attaching, Stop attaching sits beside Attaching…", 861 ms |
| Library.dismiss.test.tsx | 4/4 | 3.7 s | "a double press sends one request; the banner leaves; the focus stays in the banner area", 503 ms |
| WatchedFolders.test.tsx | 69/69 | 25.6 s | "a service that stays unreachable is asked again once per opening of the stream, never in a loop", 4.1 s |
| Library.notices.test.tsx | 4/4 | 3.4 s | "no notice, no banner", 305 ms |
| NewRecoveryCode.test.tsx | 12/12 | 7.6 s | "explains, asks for the passphrase, then shows the new code once with the same saved-it step", 691 ms |
| NewProject.outcome.test.tsx | 26/26 | 17.1 s | "an encrypted project that was created is not created again: its code cannot be shown, the passphrase opens it", 870 ms |
| Library.firstReads.test.tsx | 18/18 | 23.6 s | "a projects read that failed is made again once at each new opening of the stream, never in a loop", 5.1 s |
| Library.zotero.test.tsx | 15/15 | 5.9 s | "an unreadable state leaves the screen as it was", 624 ms |
| Library.reader.test.tsx | 9/9 | 8.5 s | "makes no request per row: 100 annotation hits and a second answer ask for no source's details at all", 2.8 s |
| Library.titleClick.test.tsx | 4/4 | 5.4 s | "a second click on the same title reads the source again and the panel shows the new state", 998 ms |
| SourceDetail.firstReads.test.tsx | 10/10 | 7.4 s | "R641 C2 (i): the library's own read given up AFTER the panel's…", 1.4 s |

- **Which files:** the changed test file, and every test file under `packages/ui/src` that imports the Library screen (found with grep for imports of `./Library`). No other test file names `runningTranscriptions`.
- **Logs:** `r28-jobs-line-fix2-10-Library.log` and `r28-jobs-line-fix2-11-<file>.log`.
- **Type check:** `npx tsc --noEmit -p packages/ui` exits 0 with no output. Log: `r28-jobs-line-fix2-tsc.log`.
- **Warnings:** Library.test.tsx still prints the MSW warnings for an unhandled `GET /zotero/sync`, as before. No test fails because of them.

## Uncertain

- The mutations of the new rule (the `applied` check removed, the `lockEpoch` check removed) and of the entry filter were undone by copying back a saved copy of the file, not by `git checkout --`, because the rule was not yet committed. Each restore was checked with `cmp`.
- `applied` drops an answer whose number is lower (`n < applied.current`), as the ruling says. Numbers are never equal, so "lower or equal" would behave the same.

## Worktree state

`git status --short` in the worktree is empty after the commit. HEAD is 3ce3375 on `r28-jobs-line`. The two scratch copies I made were removed by their exact names.
