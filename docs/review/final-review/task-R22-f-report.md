# Round 22, batch F — report (branch `r22-f-find-bulk`, worktree `kg-5`, base e793996)

Four commits, one per item. Not pushed.

| Item | Commit | Kind |
|---|---|---|
| FR-796 | 10a8b0b | fix (library, Find and acquire) + tests |
| FR-801 | 15fcc8d | test + a test-only seam (library, folder watch) |
| FR-802 | 942930e | fix (service start-up) + tests |
| FR-800 | 51dbd0f | fix (library, bulk import journal) + tests |

## FR-796 — a save of the rules wakes what the rules had refused; the switch named before the key

**Found.**
- A save of the rules already resumes the project's queue: `routes/governance.ts:191` calls `state.resumeFind` → the runner's `resume`. (A save of Search sources calls `wakeSettings` through `state.wakeFindSettings`.)
- `resume` re-queued the copy part's resting entries (a rules refusal there is `record-complete`, so it was already woken). It did not re-queue the record part's: `failed`, no record, reason `by: "rules"`.
- R782: for a person or an added work, the "OpenAlex switched off" check came after the Elicit key check. With only Elicit on and no key, the row said `needs-key`. Saving the key then led to "switched off".

**Built** (`packages/library/src/find/runner.ts`).
- `recordRestsRuled` (:221) and `openAlexOnly` (:223).
- `recordRuled(ctx, on, entry)` (:1480) is the record part's one rule for the rules' refusals before anything is asked. It checks, in this order:
  - the lookup itself;
  - with no source on, every lookup service (FR-709);
  - with sources on, those sources;
  - OpenAlex, for a person or an added work.

  `lookup` now uses it (:1804), so the lookup and the wake share one rule. Its results are unchanged, case by case.
- `storeRuled` (:1489) is the store's refusal, judged as `refusalOf` judges it: the project's `storeInputs` and a store evaluation.
- `wakeRuled` (:2808) is called inside `resume` (:2886), before the opening's other work.
  - It reads the settings and the rules as they are now.
  - An entry they now allow goes back to `looking-up` in one write: attempts 0, reason and next try dropped, each entry only on the version judged. It is then queued. The lookup then decides what stops it, if anything: a row refused by BOTH and allowed by the mended rules rests "switched off" if the settings still forbid it, which `wakeSettings` then wakes.
  - An entry still refused, or one whose settings or rules cannot be read now, is left as it is. Nothing is asked and nothing is written.
- R782: the "OpenAlex switched off" check for a person or an added work now comes before the Elicit key (:1816). With OpenAlex switched off and no key, the row says "Switched off in Search sources." (the existing sentence). Saving a key changes nothing.
- The waking also happens at an opening and an unlocking, since those call `resume`. That is consistent with R282 f.

**Tests** (`runner.test.ts`).
- New describe "FR-796: a save of the rules wakes the entries the rules had refused" (:1034), 8 tests. Three kinds of refusal (`reference_lookup` not allowed; no lookup service allowed; identifiable data with no legal basis, i.e. the store refused), each with:
  - the rules mended: the entry is woken, looked up and its record made;
  - a save of rules that still refuse: the queue file is byte-equal, no change event, no request.

  Then: refused by both, the rules mended, the settings still off: it rests `switched-off`/settings with no request, and switching a source on then wakes it. Then: another project's refused entry is untouched.

  All the "mended" tests and the both-refused test failed first. Two "still refuse" rows passed at once, as guards. With the store check removed, the store row's "still refuse" test fails.
- New "R782 (FR-796)" for a person and for an added work (:2661):
  - "switched off";
  - a key saved and "Try again": the same reason, nothing asked;
  - OpenAlex switched on and `wakeSettings`: it is asked.

  Both failed first. With the old order restored, 9 tests failed.
- FR-734 (the page's sequence number per press) is page code. It is untouched by this engine change; `FindAcquire.test.tsx` was not run (it does not import the runner).

## FR-801 — "status is coalesced…" made load-proof

**Found.** Two separate causes.
- (1) The test slept `INTERVAL + 300` ms on real timers for the last push, and measured the interval by `Date.now()` in its listener.
- (2) **The cause of the "timed out".** I reproduced it, once in 20 runs and once in 10. My diagnostic read the status at the moment: `cameIn: 0`, `waiting: 0`, reason massGone ("Most files in this folder disappeared at once…").
  - The burst started while the watch's start-up listing was still under way. The loop takes the listing's `walkStep` only when nothing else is pending (`watch.ts` loop ≈:2545).
  - `readdir` saw the folder (nearly) empty. The burst's files then came in through events.
  - When `finishWalk` ran, it removed every record it had not listed (`watch.ts:1644-1650`). The counts fell, and nothing re-adds them until the 5-minute rescan.

  This is a fault of the engine (see "Found that the brief did not expect").

**Built.**
- A test seam `statusClock` (`watch.ts:389`). It is honoured only when `NODE_ENV=test` (R47). It gives the status pushes alone their clock and timers (`pushClock`, :1388). In production the behaviour is unchanged: `Date.now`, and an unref'd `setTimeout`.
- The test (`watch.test.ts`, "status is coalesced…"):
  - runs on a `PushClock` the test moves, 100 ms at each look of its wait;
  - asserts the interval exactly (≥ 1000, no 5 ms tolerance);
  - makes the last push by moving the clock one interval once the engine is at rest. No sleep.
  - waits for the start's listing to end (`!status().scanning`) before the burst.
- `start()` gained an optional `onStatusAt` listener.

**Proof.**
- The new test failed before the seam existed ("expected 1556 to be 2000").
- With coalescing broken it fails:
  - `touch` always sends: "expected 0 to be ≥ 1000";
  - the trailing push timer at 300 ms with the early guard removed: "expected 300 to be ≥ 1000".

  Each time the code was restored.
- 20 runs in a row passed (load average 9 to 11).
- **Refused:** my command that ran another test file in the background beside the 20 runs (it ended that loop with `pkill -f`) was refused by the permission check. I did not try it another way. The 20 runs were made on the shared machine with the other agents' load beside them.
- Before the listing wait was added, the same 20-run loop gave 1 failure ("timed out" at 60 s).

## FR-802 — the service's start-up error on its error stream

**Found.**
- `main.ts:128` wrote `The library service could not start: <raw message>` with the token replaced.
- The shell (`apps/desktop/src-tauri/src/service.rs:165-168, 251-260`) keeps the LAST stderr line beginning "The library service will not start:" or "…could not start:". It scrubs paths from that line. That line becomes the error window's message and the shell's own `<App> could not start: …` line (`lib.rs:105`). Every stderr line is also passed to the shell's log.
- Launch check D uses a stand-in service that writes "The library service will not start: this is the launch check's stand-in." It does not run `main.ts`, so it is unaffected. Neither are `desktop.test.ts` and `readShellLog`.

**Built.**
- `startupFailureText(err, token)` (`startup-token.ts:302`), used by `main.ts:129`. It writes:
  - line 1: `The library service could not start: <kind>[ (<code>)].`, from `errorLogFields` (the kind, and `errCode`/`errno`; no frames);
  - line 2, only where the failure has the service's own fixed sentence: `The library service could not start: <sentence>`, with the token replaced as before.
- Own sentences:
  - a `StartupTokenError` (all fixed, in-file; I checked each: no path or name, only the variable name AO_SERVICE_TOKEN and a number of seconds);
  - `DeviceIdUnreadableError` (fixed, no path);
  - five whole sentences thrown as plain `Error` (`OWN_START_SENTENCES`, :280), matched whole and only on a plain `Error`. They are the AO_SERVICE_PORT sentence and the four test-only switches (secrets.ts, zotero-web.ts, downloads.ts, end-process.ts); each names only a variable.
- A raw message from Node or a library is never written. No Rust change.

**What the shell shows (the error window and `<App> could not start: …`), produced in tests.**

| Failure | Today | Now |
|---|---|---|
| Settings folder cannot be made (ENOTDIR, a path with a space) | `The library service could not start: ENOTDIR: not a directory, mkdir '[a folder]'` (the raw line held the full path) | `The library service could not start: Error (ENOTDIR).` |
| The port asked for is taken | `The library service could not start: listen EADDRINUSE: address already in use 127.0.0.1:45921` | `The library service could not start: Error (EADDRINUSE).` |
| Token in the environment (and every `StartupTokenError`) | `…could not start: An access token was found in the environment (AO_SERVICE_TOKEN). …` | unchanged (the last line); a line `…could not start: StartupTokenError.` before it, in the shell's log |
| AO_SERVICE_PORT not a number; the device file unreadable; the test switches | the sentence | unchanged (the last line), after a kind line |

**Tests.**
- `main.test.ts`, describe "FR-802" (:339), 3 tests on the real entry. They check: no path, no port or address, no raw system text, and the line the shell would show. All three failed first.
- `startup-token.test.ts`, "startupFailureText (FR-802)" (:398), 5 tests. I wrote them after the implementation (the integration tests had failed first). They cover:
  - a system error with a path;
  - a library error with its code, a TypeError, a thrown string;
  - the own sentences, with the token replaced;
  - the four test switches' real throws;
  - an own sentence's words in another kind of error, or with text added: not kept.
- `log-fields.test.ts` passes.

## FR-800 — a container's failed line after its retry succeeded

**Found.**
- The containers and their keys:
  - an archive: `a.zip`, with items `a.zip!/…` (scan.ts:292, 337);
  - a whole export, or the Calibre library folder: `<identity>#`, with items `<identity>#…` (refman.ts:470, calibre.ts:199). This is "a folder that could not be read": the folder walk itself skips an unreadable subfolder silently and writes no line;
  - the local Zotero library: `zotero:`;
  - the Zotero Web scan: `zotero-web:`, with items `zotero:…`.
- How lines supersede each other: the newest line per key wins (`latestByKey`). The counts, the report (`batchReport`: counts and failures), the record (`recordCounts`) and the screen (which shows the report's counts and failures) all read it. Undo reads lines with a source or a merge only.
- `readJournal` keeps any line with a string key, and `outcome` is typed `ItemOutcome | string`. An unknown outcome is therefore tolerated by every reader.

**Chosen: (a), a superseding outcome `container-read`.** The format needs no change.
- A build before it reads such a line as an item of no known outcome. It is counted in `items` as its `failed` line was, no longer as failed. It is not listed in failures, ignored by undo, and never retried (only `failed` lines are).
- An old journal reads exactly as before, since it holds no such line.

  Rule (b) would have changed how a build-21 journal reads: a container retried successfully by build 21 has later lines under it.

**Built.**
- `batch.ts`:
  - `"container-read"` is in `ItemOutcome`, with its doc (:100);
  - `isUnderContainer(container, key)` (:394);
  - `countOutcomes` counts the line neither as a failure nor as an item (:460).
- `run.ts`: `containersRead` (:851) is called once a whole scan has ended with no cancel and no pause (:1234). Each container still in the retry set (so not yielded again) that has items under it yielded or passed by in this run gets a `container-read` line, written with the run's flush.
  - A container that fails again has its new `failed` line.
  - A container that came in partly is not failed itself; its failed files are.

**Tests** (`bulk.test.ts`):
- FR-800 describe (:1379):
  - an archive through the real folder adapter: the retry succeeds; the counts, the report, the record and the journal (`["failed","container-read"]`) agree; a resume after it writes nothing and changes nothing; undo removes all its sources;
  - an archive whose retry fails again (passed at once: a guard);
  - an archive that came in partly;
  - a Calibre library folder (real adapter and fixture) that could not be read, then read;
  - an old journal reads as it did, and the superseding line;
  - which keys are under a container (written after the implementation).
- "FR-800 (R781): the Web scan as a whole failed (a refused key)…" (:2116), with the FakeZotero stand-in.
- The archive, partly, Calibre, Zotero Web and old-journal tests failed first. With `containersRead` not called, 4 fail again.

## Researcher-visible sentences, new or changed
- New form on the error stream, which the shell's error window shows for a failed start that has no sentence of the service's own: `The library service could not start: <Kind> (<CODE>).`, for example `The library service could not start: Error (ENOTDIR).` A line of that form with no code, `The library service could not start: <Kind>.`, now also comes before each own sentence (in the shell's log only).
- Find and acquire: a person or an added work with OpenAlex off and no Elicit key now shows "Switched off in Search sources." (existing) instead of "The only search source switched on needs a key, …" (existing).
- No other sentence is new or changed.

## Existing tests changed
- `runner.test.ts`, "FR-709 (R767): … Elicit the only source on, no key, the rules allowing OpenAlex: the key is named, as before". It now expects `switched-off`/settings (R782), and its title says so.
- `watch.test.ts`, "status is coalesced to one per second during a burst of 2,000 files": rewritten as above (FR-801). `start()` gained an optional `onStatusAt`.
- `zotero-test-switches.test.ts`, "in test mode a switch not in its exact form refuses the start…": its anchored regex now expects the kind line `…could not start: Error.` before the sentence. The sentence and the end anchor are unchanged.

## NEEDS A RULING
1. **FR-802, the error window for a failed start with no own sentence** shows less than before. The table above gives what it showed and what it shows now. Options:
   - (a) as built: kind and code;
   - (b) a plain sentence for common codes (EADDRINUSE, EACCES/EPERM, ENOTDIR, ENOSPC). These would be new sentences;
   - (c) no prefixed line at all for those failures: the shell then says its existing "The library service stopped while it was starting.", and the kind and code go to its log only.

   I recommend (a). It is safe, and a code helps support.
2. **FR-796, Wanted (2), "switching it on with no key says the key"** cannot happen as written. With OpenAlex switched on, a person's or an added work's row goes on through OpenAlex, which needs no key; the only key is Elicit's, which such rows never use. As built, switching OpenAlex on wakes the row and it is asked (tested). Please confirm.
3. **FR-801's cause is an engine fault** in the folder watch (not mine, per the brief). A file that arrives while a listing is under way (the start's, or a rescan every 5 minutes), and that is brought in before the listing ends, is dropped from the records (`finishWalk`, `watch.ts:1644-1650`). The counts then fall, and by reading `markGone` its register entry can be noted "gone", or trip "massGone". I recommend listing it.
4. **FR-800, edges.**
   - A container whose retry reads fine but yields nothing under it (an empty archive, a library emptied meanwhile) keeps its failure.
   - A build before this one counts a `container-read` line in `items` (no category).

## Found that the brief did not expect
- The FR-801 engine fault above.
- FR-796: the wake also happens at every opening and unlocking, since both call `resume` (R282 f).
- FR-796: the R782 case for added works was masked in `askedWorks` by the person's list. The test measures from the count before the choice.

## Runs (single files, `nice -n 10`; last summary line)
- library `src/find/runner.test.ts`: Tests 329 passed (329)
- library `src/find/runner.linked-missing.test.ts`: Tests 62 passed (62)
- library-service `src/find-routes.test.ts`: Tests 47 passed (47)
- library `src/import/watch.test.ts`: Tests 144 passed (144); "status is coalesced…" alone 20 of 20 passed in a row
- library-service `src/main.test.ts`: Tests 18 passed (18)
- library-service `src/startup-token.test.ts`: Tests 34 passed (34)
- library-service `src/zotero-test-switches.test.ts`: Tests 3 passed (3)
- library-service `src/log-fields.test.ts`: Tests 13 passed (13)
- library `src/import/bulk/bulk.test.ts`: Tests 124 passed (124)
- library `src/import/zotero-sync.test.ts`: Tests 82 passed (82)
- library `src/import/bulk/cancel-saved.test.ts`: Tests 4 passed (4)
- typecheck `@ao/library`: exit 0; typecheck `@ao/library-service`: exit 0
- `git status --short`: empty
