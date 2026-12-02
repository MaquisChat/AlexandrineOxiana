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

## Fix round

I am a fresh implementer. There are six commits on 51dbd0f, one per point, and they are not pushed. Head: f492f46.

| Point | Commit |
|---|---|
| 1. FR-796 I1: the wake starts the row afresh, as "Try again" does | 6ab9b00 |
| 2. FR-796 Minor 1: the wake holds up nothing | d17253f |
| 3. FR-796 Minor 2: the store check is the create's own | 0f2dc61 |
| 4. FR-800 Minor 3: a container read whole is not a failure | fafb6b0 |
| 5. FR-802 / R798: the fixed sentence | 27c097e |
| 6. FR-805: a file that comes in during a listing | f492f46 |

### 1. FR-796 (I1)
- **Built.** One helper, `freshAttemptDrops(cur)` (`packages/library/src/find/runner.ts:235`), lists the fields a fresh attempt of the record part starts without. Three paths use it:
  - "Try again" (`retry`, :2595);
  - the rules wake (`wakeRuled`, :2840);
  - the Search sources wake (`wakeSettings`, :2712).
- **`wakeSettings` uses the helper too.** Its own shorter list could not be kept. The table test shows that a row resting "switched off" can hold these fields, and the old list left them on 5 of 6 rows.
- **The table**, written from the base's `retry` (e793996, runner.ts :2578-2587), row by row. "Kept" means the field stays on the woken line. Every row also loses its reason, next try, `duplicateOf`, `elsewhere` and `match`.

  | Row | Kept | Dropped |
  |---|---|---|
  | A line whose work was chosen and matched, with a duplicate question and a next try | nothing | candidates, chosen |
  | A work added from a person's list; its line for choosing is its work | candidates, work, parentId | — |
  | A work added whose line for choosing is not its work | work, parentId | candidates |
  | A work added, known by its chosen id alone | candidates, parentId | chosen |
  | A person chosen among the entry's people, with their works | chosen, people, works, moreWorks | morePeople (the store's fitting drops it once a person is chosen, R271 M6, on every path) |
  | A person's id chosen that is not among the entry's people | nothing | chosen, people, morePeople |

- **Tests** (`runner.test.ts`):
  - The table, run for each of the three paths (18 tests, :1160). The "Try again" rows passed at once, which confirms the table. Before the fix, every rules-wake and settings-wake row failed except the person row (5 + 5 failed).
  - The review's probe (:1183): the researcher chooses, the store refuses, the rules are mended. The row comes back "choose" with no `chosen`, `match` or reason. It failed first: `chosen` was still set.

### 2. FR-796 (Minor 1)
- **Built.**
  - `resume` starts `wakeRuled` beside the rest of the opening (:2898). It enqueues what it wakes when it ends.
  - The promise `resume` returns now ends when the resting rows' judgement AND the wake have ended (:2922). The interface comment says so.
  - The service never awaits that promise: it only tracks it.
- **Errors.**
  - A project-level error in the wake goes through `projectLevel`, as the opening's own errors do.
  - Any other error is a debug note only. Before, inside the opening, it marked the project blocked "unexpected".
- **Test** (:1207). The settings are held until the test ends. With a resting row, a copy-part row, a looking-up row and a row refused by the rules, the copy part and the lookup are at work and the resting row is judged while the wake waits. After the settings' 5 s on the fake clock, the refused row is as it was. It failed first: it timed out with nothing at work.

### 3. FR-796 (Minor 2)
- **Built.**
  - `wouldRefuse(repo, projectId, reqs)` (`repo/repo.ts:1045`) is a dry form of the create's decision. It runs `decide` with its existing unaudited deny (the rules evaluated, then `enforceConditions`). It writes nothing, and a governance file that cannot be read refuses.
  - `storeRuled(pid)` (runner.ts:1510) asks it the create's own requests: capture `reference_lookup`, then store.
- **Test** (:1246). The governance.yaml is edited by hand to allow lookups and require encryption at rest, on a project that is not encrypted. At an opening, the queue file is byte-equal, no event is sent, no request is made and the audit is unchanged. It failed first: an audit deny `project.find.update` was written at the opening.

### 4. FR-800 (Minor 3)
- **Built** (about 20 product lines in all, so every kind was built):
  - a new callback, `ScanContext.containerRead?(key)` (`bulk/scan.ts:211`);
  - it is called by the zip reader after its listing (scan.ts:361), by refman (`refman.ts:489`), by Calibre (`calibre.ts:246`), by local Zotero (`zotero-local.ts:630`) and by the Zotero Web scan at its end (`zotero-web.ts:1315`);
  - `run.ts` collects these calls (`readWhole`, :1135, :1175). `containersRead` (:851) supersedes a container being tried again when the source read it whole, even with nothing under it.
- **The Zotero Web scan.** It counts as read when it runs to its end without its own failure line. A "lossy" scan (an incomplete picture) counts as read too; its completeness is judged by the sync as before.
- **The sync's `scanFailure`.** It comes from the newest `zotero-web:` line, so a `container-read` line ends it.
- **Tests:**
  - an empty archive: superseded, and not tried again (`bulk.test.ts:1428`). It failed first.
  - an archive inside an archive (:1449). The outer archive is superseded. The inner one is passed by: the zip reader skips archives inside archives, so it gets no line. It failed first.
  - a stop before the superseding line is written (:1464). `repo.mutate` refuses `import.batch.save` once the scan has ended. The next resume writes the line, and the source count is unchanged. It passed before the fix: it guards what the review only read.
  - a sync (`zotero-sync.test.ts:380`). A standalone note changes the library so that a run starts. The item listing is refused, and the run ends key-refused. The batch is then left interrupted, with the hint "unknown". The resumed sync is `finished`. It failed first (`failed`).

### 5. FR-802 (R798)
- **Built.** `startHelpCode` (`apps/library-service/src/startup-token.ts:301`) and `startupFailureText` (:310). A failure with no sentence of the service's own writes one line. A failure with its own sentence is unchanged.
- **Tests:**
  - in `main.test.ts`, ENOTDIR, EADDRINUSE and a new test for a folder that is not a library (:357);
  - in `startup-token.test.ts`, three tests now expect the new sentence.
  - All six failed first.
- **Launch check scenario D** (read, not run). It uses its own stand-in, which writes "The library service will not start: …". It does not run `main.ts`, so it is unaffected.

### 6. FR-805
- **Built.** In `setRec` (`watch.ts:1290`), `walk?.found.add(rel)`. A reading of the file proves it is there; one made while a listing is under way counts as found by that listing.
  - This is better than the review's `addPending` suggestion. A deletion event also reaches `addPending`, so that version would have counted a removed file as found. A deletion never makes a reading.
- **Tests** (`watch.test.ts:2327`, "FR-805", 5 tests). The listing is made slow through the `fs.readdir` seam: each subfolder of 300 answers 100 ms late until the files are in. That delay is the slow disk being simulated; it is not a wait for a result.
  1. **One file during the listing** (the review's probe): `cameIn: 1`, `gone: 0`, register `in-library`. It failed first (`cameIn: 0`).
  2. **A burst of 30 files** into a folder that had 10: no stop, `cameIn: 40`, all 40 `in-library`. It failed first ("Most files in this folder disappeared…").
  3. **A file that came in and was deleted again during the listing** is noted gone, and so stays, after a later listing. This is the accepted cost: with the fix it is noted at the NEXT listing. It passed before the fix too, because the old code noted it at once.
  4. **A file removed before a listing** is still noted gone by it. A guard: it passes before and after.
  5. **"Most files disappeared"** still stops the watch when 20 of 25 files truly went. A guard: it passes before and after.
- The mutation "every record counts as found" did not break guards 4 and 5, because `finishWalk` drops those records first. I did not look for a stronger mutation.
- Every existing test in `watch.test.ts` passes unchanged.

### Researcher-visible sentences, new or changed
- New, word for word: "The library service could not start. If you ask for help, give this code: {kind} {code}." For example: "The library service could not start. If you ask for help, give this code: Error ENOTDIR." With no code: "The library service could not start. If you ask for help, give this code: NotALibraryError."
- It replaces "The library service could not start: <Kind> (<CODE>)." for a failure with no sentence of its own.
- No other sentence changed.

### Existing tests changed
- In `startup-token.test.ts`, the FR-802 tests "a system error…" (renamed), "an error of a library with its own code…" and "an own sentence's words…" (two of its expectations) now expect the R798 sentence.
- In `main.test.ts`, the FR-802 ENOTDIR and EADDRINUSE tests now expect the R798 sentence. Their `shown(...)` assertion was removed, because the new sentence is not a line the shell picks up (see NEEDS A RULING 1).
- All of these were the first implementer's tests in this batch. No base test was changed.

### NEEDS A RULING
1. **FR-802: the shell does not show the R798 sentence.**
   - The shell's `plain_reason` (`apps/desktop/src-tauri/src/service.rs:165-168`) takes only lines that begin "The library service will not start:" or "…could not start:", with a colon. R798's sentence begins "The library service could not start." with a full stop.
   - As built, word for word, the error window shows the shell's own "The library service stopped while it was starting." (`StartError::Exited { message: None }`). The R798 sentence reaches the shell's log only.
   - Options:
     - (a) leave it as built;
     - (b) a one-line Rust change: `plain_reason` also takes a line beginning "The library service could not start." (with a Rust test). I did not make it, because this machine has no built Tauri target and I could not compile or run it;
     - (c) a colon in place of the full stop.
   - I recommend (b).
2. **FR-796: an unforeseen error in the wake** is now a debug note. Before, it marked the project blocked "unexpected". Project-level errors (a lock, a recovery, a queue that cannot be read, the library read-only, rules that cannot be read) are still handled as before. I recommend accepting this.

### Runs (single files, `nice -n 10`; last line of each)
- library:
  - `find/runner.test.ts`: 350 passed (350);
  - `find/runner.linked-missing.test.ts`: 62 passed;
  - `import/bulk/bulk.test.ts`: 127 passed;
  - `import/zotero-sync.test.ts`: 83 passed;
  - `import/zotero-web.test.ts`: 99 passed;
  - `import/zotero-local.test.ts`: 85 passed;
  - `import/refman.test.ts`: 148 passed;
  - `import/bulk/cancel-saved.test.ts`: 4 passed;
  - `import/watch.test.ts`: 149 passed;
  - `import/watch-abandon.test.ts`: 13 passed;
  - `import/watch-closing.test.ts`: 1 passed;
  - `import/watch-choices.test.ts`: 9 passed;
  - `import/watch-local.test.ts`: 51 passed;
  - `import/watch-settings.test.ts`: 9 passed;
  - `repo/watch-register.test.ts`: 30 passed;
  - `repo/source-wait-stop.test.ts`: 9 passed;
  - `import/attach-asked-to-wait.test.ts`: 12 passed;
  - `import/watch.scale.test.ts` is excluded by the configuration.
- library-service:
  - `startup-token.test.ts`: 34 passed;
  - `main.test.ts`: 19 passed;
  - `zotero-test-switches.test.ts`: 3 passed;
  - `log-fields.test.ts`: 13 passed;
  - `find-routes.test.ts`: 47 passed.
- Typecheck: `@ao/library` and `@ao/library-service` both exit 0.
- Refused by a permission check: a `rm` of my own scratch copies whose path used a shell variable. I removed them afterwards by their literal paths.
- `git status --short` is empty.

## The start-up line, with a colon

- `apps/library-service/src/startup-token.ts:301` (`startHelpCode`): the line is now `The library service could not start: {kind} {code}. If you ask for help, give this code.` (kind and code as before).
- `main.test.ts` (FR-802 block) and `startup-token.test.ts` (lines ~409-439): expect the new line; `shown(...)` assertions restored in main.test.ts for ENOTDIR, NotALibraryError and EADDRINUSE.
- main.test.ts: 3 tests failed before the product change (seen). startup-token.test.ts was run only after the change.
- Runs: main.test.ts 19 passed; startup-token.test.ts 34 passed; log-fields.test.ts 13 passed; typecheck clean.
