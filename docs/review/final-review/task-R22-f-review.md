# Round 22, batch F — review (branch `r22-f-find-bulk`, worktree `kg-5`, e793996..51dbd0f)

## Verdict: READY WITH FIXES

One Important (FR-796). FR-800, FR-801 and FR-802 hold under probe and mutation. The watch fault reported in FR-801 is real and reproduced. It came before this batch and the batch did not cause it.

## Important

**I1 — FR-796: a woken row keeps the choice and match of the attempt the rules refused. The screen then shows "Choose" (or "Not found") with a matched work above it.**
- Where: `packages/library/src/find/runner.ts:2830` (`wakeRuled`). It drops only `reason` and `nextTryAt`. That drop list was copied from `wakeSettings` (:2703).
- Why that list does not fit: a row that `wakeSettings` wakes never reached a record. A row refused by the store DID reach one. `completeIn`'s `settle` writes `chosen`, `match` and `candidates` onto the failed line.
- What "Try again" does instead (`retry`, :2586): it drops `duplicateOf`, `elsewhere`, `match`, `candidates` (unless an added work) and `chosen`/`people` (unless a person was chosen).
- Probe (runner.test.ts, then removed):
  - A GDPR project with no legal basis. A line found two works and the researcher chose one. The store refused: `failed` / `no-legal-basis`, with `chosen` set and `match {find-chosen, 1}`.
  - The rules were mended and `resume` called. The row came back as `{"state":"choose","chosen":<the earlier pick>,"match":{"method":"find-chosen","confidence":1}}`, with nothing created.
- What the researcher sees: `FindEntryRow.tsx:491/554` shows `matchedWork(e)` whenever `chosen` names a candidate, so the "Choose" row shows a matched work above the choice.
- The same leftovers stay on a re-lookup that ends "not-found" (`finish` at :1857/:1893 does not drop `chosen`, `match` or `candidates`).
- At the base the row stayed "failed" until "Try again", which cleared these fields.
- This is the R783 lesson: the rule should come from the base's own wake path ("Try again"), not from the brief's sentence.
- Fix: wake with retry's drop list, kept in one place (a helper that `retry` and `wakeRuled` both use). Add a test: choose, the store refuses, the rules are mended; then `chosen` and `match` are absent and the row shows no matched work.

## Minor

1. **FR-796, every opening waits on the settings.**
   - Where: `runner.ts:2886`. `await wakeRuled(...)` runs before `judgeResting`, the copy part and the looking-up entries.
   - A project with any row refused by the rules reads `deps.settings()` at every opening and unlocking, with a 5 s limit. Settings that hang therefore delay the whole queue's resume by up to 5 s. The base had no such wait.
   - Fix: run the wake after the rest of the resume has been queued, or without blocking it.
2. **FR-796, the store check is not the same as the real store.**
   - Where: `storeRuled` (`runner.ts:1489`) uses `evaluate` alone. The real create goes through `decide` → `enforceConditions` (`repo/mutate.ts:379`), which also refuses `encrypt` and `pseudonymize-names` conditions on an unencrypted project.
   - The app cannot produce that mismatch: my probe showed that `createProject` refuses such rules, and `setGovernance` refuses them too (`governance-edit.ts:156-158`).
   - A governance.yaml edited by hand would make every opening look the entry up again and be refused again at the store, writing an audit deny each time.
   - Fix: note it, or apply the same condition check in `storeRuled`.
3. **FR-800, the report's edge reaches further than it says.**
   - A container whose retry reads fine but yields or passes by nothing keeps its `failed` line, is counted failed, keeps its old reason in `failures`, and is tried again at every resume.
   - Besides an empty archive, this covers a resumed INCREMENTAL Zotero Web batch with nothing changed since its version: the scan yields nothing, so the line stays `failed`.
   - For a sync batch, `zotero-sync.ts:140` then still gives the run's `scanFailure` reason (for example "key refused") after the retry has succeeded.
   - It is rare: such a batch must be resumed after the run whose scan failed, and a run whose scan fails as a whole normally ends "finished", which is never resumed.
   - Fix: mark the container read when the scan ended without yielding the container's own failure. That needs the adapter to say so: for the Web scan, the key `zotero-web:` not yielded in a complete scan.
4. **FR-802, programmer words in the error window.**
   - The window now shows `The library service could not start: Error (ENOTDIR).` and, in a development run with `AO_LIBRARY`, `…: NotALibraryError.`
   - At e793996 the second was `…: Not a library (no library.json): <full path>`, so this is a real improvement on the leak, but it is not a plain sentence. This is the open choice in NEEDS A RULING 1.
   - It does not affect the built app: the shell never sets `AO_LIBRARY`, and its port is always 0.
5. **FR-802, the own sentences can drift silently.**
   - `OWN_START_SENTENCES` (`startup-token.ts:280`) is a copy of sentences thrown elsewhere. If a throw's wording changes, the start shows the kind alone.
   - The four test switches are pinned by a test of their real throws, and the port sentence by `main.test.ts`, so drift is caught today.
   - Fix: export each sentence as a constant from the place that throws it.

## The watch fault (FR-801, NEEDS A RULING 3): reproduced

- **Probe** (watch.test.ts in the W3 describe, then removed):
  - A recursive watch with 40 subfolders, each folder's `readdir` delayed 150 ms through the `fs` seam.
  - `x.pdf` was written into the root just after the root was listed. It came in: `cameIn: 1`, register `in-library`.
- **When the listing ended:** `cameIn: 0`, `gone: 1`, and the register line for `x.pdf` reads **`gone`**. The source stays in the library (1 source), unchanged.
- **At the next rescan:** back to `cameIn: 1` and `in-library`. Nothing was brought in twice (one `imported` event, one source).
- **What a researcher sees:**
  - For up to one rescan (5 minutes), a file they just added counts as "gone from the folder", and the counts drop.
  - If at least 20 files came in this way and they are at least half of the files there, the folder stops with "Most files in this folder disappeared at once…" (`massGone`; this is what the implementer met in the 2,000-file burst).
  - The file itself is safe. The "gone" mark is a register line only, and the rescan clears it.
- **How likely in ordinary use:** `finishWalk` runs only when nothing is pending, being imported or due to settle (`watch.ts` loop ≈:2545). A file is dropped if it arrives after its folder was listed and is imported (2 s stability, then the import) before the listing ends. That happens:
  - when a watch starts on a folder with many new files (the listing ends only after all of them are in), with a file saved meanwhile;
  - in a big tree, where every folder of the 5-minute rescan is listed before the walk ends;
  - while a cloud drive is syncing many files in.
  - A flat folder that is already in the library and quiet is rarely touched.
- **Smallest fix:**
  - In `addPending`, while a walk is running, add the file's name to a set of that walk, for example `w.seen`.
  - `finishWalk` (`watch.ts:1649`) does not remove those records, and `markGone` counts them as found.
  - Risk: a file that arrived and was deleted again during the walk is marked "gone" one rescan later.
  - Its test: the probe above, asserting `in-library` and `cameIn: 1` after the listing ends.

## Checked and holding

- **FR-796:**
  - A rules save that still refuses, for all three kinds: the queue file is byte-equal, with no event and no request.
  - Without the store check (mutation), the store row fails.
  - With no wake at `resume` (mutation), 5 of the 8 FR-796 tests fail.
  - Openings and unlockings: before the change, a row refused by the rules was never touched at an opening. Now, if the rules still refuse, nothing is written, asked or told. If they allow, the row is woken, as at a rules save.
  - `resume` returns early when the library is read-only or closed, or the project is locked. A stop or a new generation during the wake leaves the row "looking-up" un-queued, and the next resume picks it up (as for every other write in `resume`).
  - FR-734 is page code; no UI file changed.
  - The R782 case the report says "cannot happen" (switching OpenAlex on with no key says the key) is right: with OpenAlex on, `sources` keeps `openalex` (:1835), so `NEEDS_KEY` cannot be reached for a person or an added work.
  - The changed R767 test is sound: it expected the order R782 overturned.
- **FR-800:**
  - Every reader of the outcomes: `countOutcomes`, `batchReport` (`failures`, `files`), `zotero-sync.ts batchCountsOf`, the undo (lines with a source only) and `run.ts:936` (the retry set from `failed` only). Each reads `container-read` as no failure. No other file names the outcomes.
  - A build-21 journal: nothing in the code changes for the outcomes it can hold.
  - A kill before the flush: the `failed` line stays the newest, the next resume tries the container again and passes its items by, and the line is written then. Read in the code, not tested.
  - An archive inside an archive: its key `a.zip!/b.zip` and items `a.zip!/b.zip!/…` match `isUnderContainer`. Read in the code, not tested.
  - With `containersRead` not called (mutation), 4 FR-800 tests fail, as the report says. The "fails again" and "old journal" guards pass either way, as reported.
- **FR-801:**
  - The product is unchanged: the default clock is `Date.now` with an unref'd `setTimeout`, and the seam is honoured only in test mode. The only other change is `pushTimer !== undefined` for a truthy Timeout.
  - With `touch` pushing at once (mutation), the test fails with "expected 0 to be ≥ 1000". My first mutation, through `send(true)`, was harmless by design: it re-arms the timer.
  - The test passed 5 times in a row (load average 8.7). It was not run beside another file.
- **FR-802:** stderr for each failure, at the base and now (the base's main.ts was put back for the probe, then restored):

  | Failure | At e793996 | Now |
  |---|---|---|
  | `AO_LIBRARY` is a file | `…could not start: Not a library (no library.json): <full tmp path>/a file` | `…: NotALibraryError.` |
  | `AO_LIBRARY` missing | the same, with the path | `…: NotALibraryError.` |
  | stdin closed | the sentence | a kind line, then the sentence |
  | bad token | the sentence | a kind line, then the sentence |
  | port 70000 | the sentence | `…: Error.`, then the sentence |
  | ENOTDIR, EADDRINUSE | as in the report's table | as in the report's table |

  - No token, path, name or raw text appears now.
  - The shell (`service.rs:165-168`) keeps the last prefixed line, so it shows the sentence where there is one.
  - Launch check D uses its own stand-in, so it is unaffected.
  - The regex in `zotero-test-switches.test.ts` now expects the kind line. That is sound: the sentence and the end anchor are kept.
  - `log-fields.test.ts` passed 13 of 13, and `zotero-test-switches.test.ts` 3 of 3.
  - With the base's raw-message text put back (mutation), 5 tests in `startup-token.test.ts` and 3 in the FR-802 tests of `main.test.ts` fail.

## Mutations (each file restored; `git status --short` empty at the end)

| Change | Result |
|---|---|
| FR-796: `storeRuled` ignored | 1 fails (the store row "still refuse") |
| FR-796: no wake in `resume` | 5 fail |
| FR-801: `touch` pushes at once | the coalescing test fails |
| FR-802: raw message restored | 5 + 3 fail |
| FR-800: `containersRead` not called | 4 fail |

## Not checked

- A real Mac and the Tauri shell's error window: read only, no Rust run.
- `FindAcquire.test.tsx`.
- The whole of `runner.test.ts`, `bulk.test.ts` and `watch.test.ts`: only their named tests and my probes were run.
- The typechecks.
- A permission-denied start: this machine runs as root.
- A kill between a retry's success and the `container-read` flush: read, not run.
- The 20 runs of the FR-801 test beside another file.

## Second look (51dbd0f..f5ceae0, seven commits)

### Verdict: READY

Nothing Critical or Important. Three Minors, none blocking. Every probe and mutation was removed or restored; `git status --short` is empty.

### Point by point

**1. I1 (FR-796): fixed.**
- My probe, run again: the researcher chose a work, the store refused it, and the rules were mended. The row now comes back `{"state":"choose"}` with 2 candidates, no `chosen`, no `match`, no reason and no source. Before the fix it held the earlier choice and match.
- The same probe opened the project while the rules still refused: the audit grew by 0 bytes and the row stayed `failed`.
- `freshAttemptDrops` (runner.ts:235) is the base `retry` drop list, moved word for word (e793996 :2583-2586, removed by the diff). I checked the 18-row table against that code row by row and every row agrees.
  - One row needs a word of explanation. "A person chosen… drops `morePeople`" is not retry's doing: retry keeps `morePeople` when the person chosen is among the entry's people. The store's own fitting removes it. The test's comment says so, and the "Try again" rows pass on the base logic, so the row is honest.
  - The row "a work added, known by its chosen id alone" (`chosen` dropped, so it is no longer an added work) is also the base's own behaviour.
- `wakeSettings` on the helper. A probe made rows rest "switched off" by the real paths the base can produce:
  - a typed line: only `typed`;
  - a person chosen (`chosen` A5003 among `people`): kept whole by `keepChosen`;
  - a work added (`work` W1000, `candidates` [W1000], `parentId`): kept by `keepCandidates`.
  - In each, the helper removes nothing that the base's short list kept, so nothing changes for those rows. `choosePerson` and `asAuthor` both drop `candidates`, `match`, `duplicateOf` and `elsewhere` on their own, so a person's row cannot carry them either.
  - The 5 table rows that differ are written into the queue by hand, not produced by a flow.

**2. Minor 1: fixed.**
- The wake runs beside the opening (:2898). The test with held settings shows the copy part, the lookup and the judging of resting rows all at work while the wake waits.
- What changes for the person with the new debug note: nothing that matters.
  - At the base there was no wake at all. In the first version of this batch, an error in the wake stopped the whole opening.
  - Now the refused row simply stays as it was, and "Try again" still works on it.
  - Errors at the level of the project (a lock, a recovery, read-only) still go through `projectLevel`.
- The note carries only `err.name` (`errName`), like its neighbour at :2918. The log-fields guard covers the service; `log-fields.test.ts` passed 13 of 13.

**3. Minor 2: fixed.**
- `wouldRefuse` (repo.ts:1045) calls `decide` with `unauditedDeny = true` and no refuse hook. It writes nothing; an allowed decision is never audited in `decide`.
- A governance file that cannot be read gives `cfgError`, which leads to a deny with no audit, so the row is not woken. Before that point, `lookupContextFor` already returns no policy and the wake returns early.
- The test with a hand-edited `atRest: required` passes: the audit, the queue, the events and the requests are all unchanged.

**4. Minor 3 (FR-800): fixed.**
- `containerRead` is called only at the end of each reader that runs through, after the zip listing (scan.ts:361), refman, Calibre, local Zotero and the Web scan.
- Every failure path in those five readers yields its failure and then `return`s before that call. I checked each `yield fail(...)` and `unreadable` yield in zotero-web.ts, zotero-local.ts, calibre.ts, refman.ts and scan.ts. A retry that fails again therefore keeps its new `failed` line.
- Mutations:
  - the zip call removed: the empty-archive test and the archive-inside-archive test both fail;
  - the Web call removed: the new zotero-sync test fails ("a sync whose scan failed, resumed with nothing changed since… the scan's failure is not given again").
- The kill-before-flush test passed before the fix. It is a guard for what I could only read in the first review, and that is honest.

**5. FR-805: fixed, and the mend is better than mine.**
- Probes with 40 subfolders, each listed 150 ms late. Before the fix means watch.ts at 51dbd0f.

  | Case | Before the fix | With the fix |
  |---|---|---|
  | One file during the listing | `cameIn 0`, `gone 1`, register `gone` | `cameIn 1`, `in-library` |
  | A rename during the listing (r.pdf → s.pdf) | `s.pdf:gone` | `s.pdf:in-library` |
  | A file replaced by another of the same name | `r.pdf:changed`, as it should be | the same |
  | A file in a subfolder not yet listed | `in-library` | the same |

- The rename probe also failed the file's afterEach check, which counts mutations of the watched folder. That was my probe's own untracked `fsp.rename`, not the engine.
- The fix round's 5 tests:
  - with `walk?.found.add(rel)` commented out, "one file" and "30 files into 10" fail;
  - the "deleted again" test and the two guards pass with or without the fix, as the report says;
  - the mass-gone guard runs with events switched off, so it guards only the plain case. With events on, a truly removed file never gets a reading, so it is still counted missing. Checked by reading `readOne`: a failed `lstat` leads to `removeRec`, not `setRec`.
- `watch.test.ts`, whole file, three runs:
  - run 1: 148 of 149, after the container restart under load (cold transform 25 s). The failure was "a file written in 3 chunks…", which hit its own 30 s limit.
  - runs 2 and 3: 149 of 149.
  - That test alone: passed.

**6. The start-up line: holds.**
- The text, word for word: `The library service could not start: {kind}[ {code}]. If you ask for help, give this code.` (startup-token.ts:301).
- `plain_reason` (service.rs:167) takes it, because it begins with "…could not start:".
- `scrub_paths` leaves it whole: it has no quotes, and no word begins with `/`, `~/`, `X:\` or `\\`.
- A failure with a sentence of the service's own is unchanged: a kind line, then the sentence.
- Launch check D, by reading: its stand-in writes "will not start: …" and it does not run `main.ts`, so it is unaffected.

**7. Nothing broken.** Each file was run alone at `nice -n 10`:

| Test file | Result |
|---|---|
| runner | 350 / 350 |
| bulk | 127 / 127 |
| zotero-sync | 83 / 83 |
| zotero-web | 99 / 99 |
| zotero-local | 85 / 85 |
| refman | 148 / 148 |
| watch | 149 / 149 ×2 (and 148 / 149 once, above) |
| main | 19 / 19 |
| startup-token | 34 / 34 |
| log-fields | 13 / 13 |
| zotero-test-switches | 3 / 3 |

### Minors
1. **An untimed real-timer test.** `watch.test.ts` "a file written in 3 chunks is imported once…" (:340) runs on real timers with a 30 s limit. It failed once on a cold, loaded run. This batch did not change it, and it passes alone and in the two other runs. It is uncertain by construction, as FR-801's test was; list it with the other real-timer tests.
2. **Three superseding calls are untested.** The `containerRead` calls in refman (refman.ts:489), Calibre (calibre.ts:246) and local Zotero (zotero-local.ts:630) have no test of an EMPTY container. Their tests have items under the container, which supersede the line anyway, so removing these calls would fail no test. A one-line read each; low risk.
3. **The FR-805 "deleted again" test is not tied to the fix.** It passes with or without the fix, so it does not prove the gone note is DEFERRED to the next listing. Acceptable as stated in the report.

### Not checked
- A real Mac or a run of the Tauri shell (`plain_reason` and `scrub_paths` were read, not run).
- Launch check D was not run.
- Typechecks were not run by me.
