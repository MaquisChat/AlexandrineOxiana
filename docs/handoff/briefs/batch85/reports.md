# Builders' reports of batch 85 (cut off on 28 December 2026)

Claims of the builders, not facts. Only s30 had its review.

## s2 · `wip/fr1225-captured-recording`

**commits:** ['afee816b8']

**what_changed:** Tests only, as the brief decided; no product file is touched. One new file: /home/user/wt/n-c/packages/library/src/capture/fr1225-captured-place.test.ts (190 lines), committed on wip/fr1225-captured-recording on top of 717e0f845.

FR-1225 (6) is now confirmed by a run, no longer by reading. In a project that is not encrypted and hides places (locationMetadata coarsen and strip with atRest optional; strip with atRest "off"), a saved link stores the downloaded file unencrypted, byte for byte, with the place still in it. The audit has no deny and no store under a location condition. Shown for four downloads: a recording (.m4a) with a recorded route, a film (.mov) with a recorded route, a recording with a position of its own, and a preview picture (.jpg) with a position, which comes beside a film without a place.

The file has four parts:
- Control: the real reader (the vendored exiftool, no stub) finds the place in each synthetic file under the type a drop would give it (audio/mp4, video/quicktime, image/jpeg), found and not merely assumed unread.
- "As it is today, not as it should be" (plain it, 9 tests): pins the fault.
- "What should hold" (it.fails, 9 tests): after the capture no original of the project that lies unencrypted is a picture, film or recording for which mayHaveLocation is true. Nothing is asserted about status, error code, sentence, number of sources or denies, so either repair (refuse the post, or keep it without the file) turns them red.
- Control with locationMetadata keep (4 tests): the link is stored with its media and nothing is refused, today and after any repair.

Where the code contradicts the brief:
1. The capture answers "needs-review", not "created", because the stand-in's sparse details leave fields to look at. The tests accept created or needs-review and require a sourceId.
2. A preview picture alone answers "incomplete" (a post saved in part), so the picture case downloads a film without a place beside it.
3. HALF_PLACE of place-testing.ts is a place block the reader cannot read (seconds 0/0): it counts as located only as unread. The picture case uses a whole position of its own, so that a place is really found.
4. The bare placeFilm bytes are stored without tripping a probe or a viewing copy; quality "audio" was not needed for the YouTube address.

For the list: the eight points of the brief stand as what a repair must decide; none was examined further here. The fact is on record since 1 December in task-R20-a-report.md:105 and task-R21-i-review.md:98, without a ruling that it is meant so. I read those lines and the list entry, but did not search the ledger again for a ruling against reading downloaded media; the brief's search found none and calls it not proven absent.

**red_seen:** There is no old-code red in the usual sense, because nothing is repaired: the it.fails tests are the red. On the start commit all 9 "what should hold" bodies fail at expect(readablePlaces).toEqual([]), which it.fails reports as passed (log s2-run3.log).

That they fail for the stated reason and not for a set-up error is shown three ways:
- The first run (s2-run1.log) had a set-up fault: the part-1 tests, which share the set-up, were red on the wrong status while the it.fails tests looked fine. Part 1 guards the set-up.
- Fault A (the stand-in writes files without a place): all 9 it.fails turn red, so the place in the stored file is the only reason they fail today; the 9 pinned tests turn red too, the 4 reader controls and the 4 keep controls stay green.
- Fault B (hasLocation: true handed to the store of a new source in link-capture.ts, as a repair would): the 9 it.fails and the 9 pinned tests turn red, the 4 keep controls stay green.

Fault C (media and thumbnails left out of the store's inputs, the other repair pushed too far): the 9 it.fails and the 9 pinned tests turn red, and the 4 keep controls turn red, so a repair that drops files where places are kept is noticed.

After each fault the file was restored: the test file is identical to the kept copy, git status showed only the new test file. Log: s2-faults.log.

**tests:** All through /home/user/bin/aotest, logs in /tmp/claude-0/s/034442023933/scratchpad/batch85:
- s2-run3.log (final state, exit 0): src/capture/fr1225-captured-place.test.ts, src/capture/link-capture-locked.test.ts and src/capture/link-capture.test.ts together: 3 files, 215 passed, 1 skipped. src/import/attach.test.ts -t "FR-1225": 5 passed, so exiftool is available to the run.
- s2-faults.log: the three planted faults, 18, 18 and 22 of 26 red, as described under red_seen.
- s2-run1.log and s2-run2.log: the two earlier red runs that led to the corrections (status, picture alone, unreadable place block).
- Typecheck: pnpm -r typecheck | grep "error TS" gave nothing on the first draft; pnpm --filter @ao/library typecheck gave nothing on the final file.
- The worktree is clean and no exiftool process is left (the file ends the reader in afterAll).

**left_out:** - The product repair, by the brief's decision: it needs the owner's answer (refuse the post or keep it without the located file; what a profile run does; the eight points).
- A source saved in part (addRest / addMissingFiles): by reading only, no test.
- The profile run: by reading only (it shares captureOne), no test.
- Pictures from the picture tool (gallery-dl, where a picture is the media itself): no test. Only the video tool's preview picture is covered.
- Encrypted projects that hide places (stored sealed, but no location condition in the audit and no viewing copy queued): no test.
- A downloaded file whose details cannot be read: no test.
- The browser capture, named in the December records: not looked at.
- Whether any real downloader output carries a place: not checked, no internet.

**words_changed:** False

**doubts:** - An it.fails also "fails" if its set-up throws. Only the pinned tests beside it, which share the set-up, guard against that. Whoever mends the fault must turn the it.fails into plain tests and rewrite the pinned ones, which will then be red.
- The pinned tests fix "no deny" and "no location condition" in the audit. They are meant to break at a repair, but they will also break at an unrelated change of what a capture audits.
- The picture case rests on the video tool's preview picture being stored as an original of type image/jpeg; the capture does that today (asserted).
- The final file was typechecked for the library package only, not with the whole pnpm -r run; the file is used by nothing else.

## s4 · `wip/fr1222-run-finally`

**commits:** ["84c67dea2 FR-1222 (7): the job's last step stands in a finally of its own (branch wip/fr1222-run-finally, worktree /home/user/wt/n-d, on top of 717e0f845)"]

**what_changed:** The brief's claims held in the code at 717e0f845 (the finally at worker-client.ts:1201-1259, the last step at :1250-1258, nothing wrapping the earlier steps; tests 33 and 34 already exist). Nothing in the brief had to be overruled.

Product, /home/user/wt/n-d/packages/library/src/worker-client.ts only: in runClaimed's finally the earlier steps now stand in an inner `try {` and the last step (zeroHeld on a destruction, the bounded wait, letGo, the listener's removal) in its `finally {`. No statement moved, added or removed. `git diff -w` shows only `try {`, `} finally {`, `}` and one added comment sentence ("FR-1222 (7): the step stands in a `finally` of its own, so that nothing before it in the job's end can skip it."). Long lines were not re-wrapped.

Tests, /home/user/wt/n-d/packages/library/src/fr879-copy-at-its-turn.test.ts: a helper throwAtJobsEnd (vi.spyOn on activeTemp.delete: real delete first, then one planted Error for the job's exact work-folder name; restored in the test and in cleanups), and tests 37 (destruction during the job's end plus the throw) and 38 (the throw, no destruction). No product seam added.

Rank: low, not high. No step of the job's end throws today, so no person can meet the fault; this is a guard against a later edit, kept because it protects private data after a destruction.

Note for the list, FR-1222 (7): tests 33 and 34 exist since c3b30f37f; the last step now stands in its own finally; tests 37 and 38; no reachable case was found.

**red_seen:** On the old code with the new tests (log /tmp/claude-0/s/034442023933/scratchpad/batch85/s4-01-red.log): 47 passed, 2 failed.
- 37 failed at `expect(zeros(h.fd)).toBe(true)` ("expected false to be true"): the run's outcome was already the planted error (that assertion passed), so the throw landed in the job's end and the zeroing was skipped.
- 38 failed at `expect(onlyTheTests(h.ino, h.fd)).toBe(true)`: the app still held its descriptor on the removed copy (Linux only; elsewhere this check is always true).

**tests:** All through aotest; logs in /tmp/claude-0/s/034442023933/scratchpad/batch85/.
- s4-02-green.log: fr879-copy-at-its-turn.test.ts after the repair, 49 passed (33 and 34 pass before and after).
- s4-03-nb1.log: worker-client, fr825-worker-lock, fr825-private-copies, fr828-own-process, fr828-lock-overwrite: 216 passed, 3 skipped.
- s4-04-nb2.log: fr834-destroy-ends-jobs, fr834-review-fix, fr863-worker-keeps-job, transcription-jobs, job-journal: 144 passed.
- s4-05-faults.log, three planted faults on tests 27, 33, 37, 38, each restored with git checkout and an empty git diff: (a) inner finally turned back into straight code: 37 and 38 fail; (b) `if (destroyStop.aborted) zeroHeld();` removed: 33 and 37 fail; (c) `letGo();` removed: 27 and 38 fail. Exactly as the brief predicted.
- Typecheck (pnpm -r typecheck) on the committed state: exit 0, no "error TS" (s4-typecheck2.log). A first attempt under a 115 s timeout was cut by the busy machine and was run again in full.
Worktree clean, one commit, nothing pushed.

**left_out:** - The other points of FR-1222 ((1) to (6), (8) to (18)): other causes, as the brief says.
- Guarding each earlier step against the others: a throw at an earlier step still skips the steps between it and the last one (the place's release, the name's removal, the re-offer). Not what (7) names; a limit of this repair.
- runOwnProcess's own finally: untouched.
- The review list was not edited (read only); the note for it is given above.

**words_changed:** False

**doubts:** - The tests reach the fault only by spying on the exported set activeTemp; they depend on the job's last `activeTemp.delete` of its own name being the step just before the last step. If a later edit adds an earlier delete of that name, the throw would land earlier (the tests would still check the last step, but skip more of the end).
- In the (unreachable) throwing case with a destruction, the job's end can now take up to one bound longer, as the brief notes; nothing a person reads.
- Fault (b) leaves zeroHeld in use elsewhere, so it compiled; the fault runs overlapped the tail of the first typecheck, which is why the typecheck was run again on the clean committed state.
- Test 38's red is Linux only (stated in its comment).

## s8 · `wip/fr1246-first-list`

**commits:** ['4fad66f83 FR-1246 (2): tests that the first list writes nothing into the library opened again (branch wip/fr1246-first-list, worktree /home/user/wt/n-f, not pushed)']

**what_changed:** Verdict: NO FAULT, as designed. The first list, accepted before the close, writes nothing into the library opened again. Tests only; one file touched: /home/user/wt/n-f/apps/library-service/src/fr1198-capture-routes.test.ts (no product file).

Added there: an option `succeeds` for the stand-in helper (off by default; it writes an invented .info.json and .mp4 into the job's folder and returns a JobResult with encrypted:false), a reader `seen(pid)` (project audit log via GET /projects/:id/audit?limit=1000, library log via GET /libraries/audit?limit=1000, whole event lists, plus `contents(path)`), and three cases beside the one at :422, which is unchanged.

A (first list alone, download fails after the reopening): expected both logs and files equal before/after; came so. The list ends with outcome failed / TOOL_NOT_INSTALLED, no work folder left.

B (first list alone, download SUCCEEDS after the reopening): expected no source, no entry, no file; came so. listSourceIds of the open session is [], both logs identical, files identical, both audit verifies ok, no `.tmp/capture-*` entry left and the two files the stand-in wrote are gone (the old run removes its own work folder in the reopened library: its one file step there, as designed, FR-848). The list ends with one outcome failed / CAPTURE_FAILED (asserted as what the code gives today, not called right in the title; the row in the reopened library is G22 (7)).

C (two lists, new case; :422 untouched): the project's log grows after the reopening by exactly one entry, lying directly after the last entry of "before" (consecutive seq), and it is what one list writes; library log unchanged. With A and B that entry is the second list's.

Where the brief was wrong, the code decides:
- The entry's `action` is "capture"; "capture.link" stands in `details.op` (details: op, platform "youtube", cookies false). There is no "capture.preflight" entry in the project's log: accepting a list writes none when allowed, nor does the allowed store decision. So one list writes exactly ONE entry, before its download (measured in A/B between the accepting and the close).
- The project's log DOES change across the close and reopening, without any capture: the opening makes the backup that came due and writes two entries ("backup" decision and "backup.create"). The tests assert exactly these two between the accepting and "before". This is a second, innocent source of "the log changed" beside the second list's entry.
- The guard that actually holds in B is not `refusesNewChanges` at the write queue first: it is the downloader's own `checkOpen` (link-capture.ts:326, reached from writeSnapshot :455 called at :828). With `checkOpen` emptied, the next guard is `assertWritable` (repo/state.ts:659, which uses refusesNewChanges; reached via stillAllowed link-capture.ts:413/:883 -> authorizeOnly mutate.ts:530). The closed handle itself refuses nothing.
- Real helper, by reading (not run): WorkerClient.close sets `closed` and each write then throws WorkerUnavailableError (worker-client.ts:472-474, :490-491), which captureOne turns into WORKER_UNAVAILABLE (link-capture.ts:729); the stand-in has no `close`. So B's case (a download that comes back successful after the reopening) is reachable only with a stand-in. That lowers the weight of the case, not of the guards it shows.

**red_seen:** No product change, so there is no "old code" red; the tests were shown to bite by plants (each restored with git checkout, git status clean afterwards). Logs in /tmp/claude-0/s/034442023933/scratchpad/batch85/s8-plants.log and /tmp/claude-0/s/034442023933/scratchpad/batch85/s8-plants2.log.
- P1 alone (refusesNewChanges returns false): B stays GREEN, because checkOpen (link-capture.ts:326 via writeSnapshot :455/:828) refuses first.
- checkOpen emptied alone: B stays GREEN, because assertWritable (repo/state.ts:659) refuses at stillAllowed (:883).
- P1 with checkOpen emptied (both out): B RED. The old repository then stores the post: an entry `store` / `source.create` appears in the project's log with seq 3, a number the reopened session had already used (the backup entries), "expected 5 entries to equal 4", and GET /projects/:id/audit/verify answers ok:false. The open session's listSourceIds stayed [] even then (it does not see the old repository's source), so the audit and file comparisons are what carry B, not the source list. A and C stay green under this plant, as they should (nothing is attempted after a failed download).
- P2 (C expects zero new entries): C RED, "expected [1 entry] to have a length of 0".
Also two honest reds while writing: my first expectations taken from the brief (actions capture.preflight/capture.link; nothing written by the reopening) failed against the real code and were corrected to what the code gives.

**tests:** All through /home/user/bin/aotest. `pnpm --filter @ao/library-service exec vitest run src/fr1198-capture-routes.test.ts`: whole file run three times in a row, 12 passed (12) each time (/tmp/claude-0/s/034442023933/scratchpad/batch85/s8-run3.log); the nine earlier cases pass unchanged. Plant runs as above. `pnpm -r typecheck | grep "error TS"`: no line, on the committed state. Worktree clean, one commit after 717e0f845, nothing pushed. No other test file run: no product code changed, so no neighbour uses anything changed.

**left_out:** As the brief says: FR-1246 (1) and (3); the first list's row and outcome in the queue list of the reopened library and its capture.progress event there (G22 (7), owner's question; B only states the code it sees); FR-1221 (4); that capture work is not stopped at a close for a plain project; encrypted projects (their queues end at the close, other path). No repair was built because no test went red on the real code. Not built: a plant that makes A red (after a failed download the first list attempts no write, so only an invented writer would do it).

**words_changed:** False

**doubts:** 1. B rests on a stand-in: with the real helper the download cannot come back successful after the close (read, not run), so the case shows what the library's guards do if it ever did, not something a person can reach today.
2. The tests assert that the reopening adds exactly the two backup entries ("backup", "backup.create") to the project's log. That is today's behaviour of a due backup at opening; a change of the backup schedule would turn A and B red for a reason beside the topic.
3. Timing: "before" is read after workKinds shows only capture work plus 100 ms, as the neighbouring case does. Three whole-file runs and all plant runs were stable, but it is a short-grace close on a shared machine; I saw no flake, I cannot exclude one under heavy load.
4. Under the double plant the open session's listSourceIds stayed empty although the old repository had stored a source; so that assertion alone would never notice the fault. It is kept because the brief asks for it; the logs, the files and the verify carry the case.
5. One plant run was started while the shell stood in /home/user/wt/n-o (the script itself changes into /home/user/wt/n-f, and nothing was touched in n-o); the aotest header of s8-plants2.log shows that folder.

## s14 · `wip/fr1190-restore-annotations`

**commits:** ['b50226df5']

**what_changed:** Test only, as the brief decided; no product code changed. One file, /home/user/wt/n-h/packages/library/src/repo/kept-annotations.test.ts (+45 lines): an import of createHash from node:crypto and one new test, run for a plain and an encrypted project, placed after the FR-1164 restore tests and before "an index made while the new list stood alone". Its name: "FR-1190 (5), a record of what is wrong today: a backup whose highlights were changed outside the app is restored with a fresh checksum, and the copy does not say so". A comment above says that it pins behaviour known to be wrong and that the expectations marked "to turn round" are to be turned round with the repair (C1, C7).

What it checks: (1) a highlights file changed by hand (quokka -> numbat, still a valid list; sealed for the encrypted project) is shown as it is in the original, one annotations-hash-mismatch warning is raised for the original, and its record keeps the old checksum (right behaviour, stays); (2) after backupProject and restoreBackup the copy shows numbat, wombat; (3) pinned as wrong: the copy's record holds count 2 and the sha256 of the file as the restore wrote it; (4) pinned as wrong: after reads of the copy there is no annotations-hash-mismatch warning for the copy; (5) the original's record, file bytes and its single warning are unchanged.

I checked the brief's claims in the code before building (restore.ts :757-760, sources.ts :309-312 and :325-328, the helpers and line numbers of the test file) and found them right; the code behaved as the brief read it, so no expectation had to be adapted. One addition of mine: the test also checks that the original's recorded checksum equals the sha256 of the file's plain text before the change and differs after it, so the premise is checked and not assumed.

Sentence for the keeper of the records (the list in /home/user/wt/work/docs is read only and the worktree's copy has no FR-1190 entry): "FR-1190 (5): not repaired; the test in kept-annotations.test.ts records the fault and must be turned round with the repair (C1, C7)."

**red_seen:** No red on the old code, by design: this is a pinning test of behaviour that is wrong today, so it is green on the unchanged product code (232 of 232 in the file). Its teeth were shown by three planted faults, each restored afterwards (git diff of restore.ts and sources.ts empty, checked in the script):
A. restore.ts :760, the assignment removed (old checksum kept), whole file run: only the new test red, both variants (2 failed, 230 passed), at the checksum expectation (kept-annotations.test.ts:1002). Since the run stops there, the following "no warning for the copy" expectation was not seen failing on its own. This fault only shows that the test watches :760; it is not a model of the repair (with it every restored copy would warn, since the ids are new).
B. restore.ts :760 replaced by deleting the checksum: both variants red at the same expectation (:1002).
C. sources.ts :310, the mismatch check switched off: both variants red at "the original says so" (:987, expected 0 to be 1).

**tests:** Through aotest: pnpm --filter @ao/library exec vitest run src/repo/kept-annotations.test.ts -> 1 file, 232 tests passed, exit 0 (log /tmp/claude-0/s/034442023933/scratchpad/batch85/s14-run1.log). Planted faults: /tmp/claude-0/s/034442023933/scratchpad/batch85/s14-run2.log (fault A on the whole file, B and C with -t "FR-1190"). Typecheck (pnpm -r typecheck | grep "error TS") on the clean tree with the test: no errors. No other test files were run: nothing but this test file changed, so there are no neighbours that use a changed thing. Worktree clean, everything committed, nothing pushed.

**left_out:** The repair itself, as the brief decided and as I found on reading the code: each of the three ways makes something a person reads appear or differ, and no owner approval is quoted. Refusing the restore needs a new refusal sentence; carrying the mismatch into the copy makes the existing banner ("Some annotations in {project} were changed outside the app. They are shown as they are now.") appear for a restored copy where nothing shows today; a note in the restore's answer or audit entry is a new sentence or value. It waits for the owner with C1 and C7. Also left out, as the brief says: a separate test for a backup from another library changed inside the archive (same code path), and the live library's recording of the new checksum on the next write (intended there). The list was not edited (read only; the worktree's copy has no FR-1190 entry); the sentence for it is in what_changed.

**words_changed:** False

**doubts:** 1. The first typecheck ran while fault A was planted in restore.ts, so I ran it again on the clean tree; the second run is the one that counts (no errors).
2. The "no warning for the copy" expectation was never seen failing by itself: under faults A and B the test stops one expectation earlier, at the checksum. It is a plain count of warnings by kind and project, the same helper that fault C showed to bite for the original, so I think it sound, but it is not separately proven.
3. The test checks the warning straight after awaited reads, as the neighbouring tests do; the warning is recorded by a confirming second read in the write queue. It passed in both variants in every run here, but if that confirmation ever became slower than the read, the "original says so once" expectations would be the ones to flake.
4. The aotest log header names /home/user/wt/n-o as the directory (the session's start folder); the scripts cd into /home/user/wt/n-h first, and all work and the commit are there.

## s16 · `wip/fr1239-index-locked-row`

**commits:** ['7b0f6f797']

**what_changed:** Tests only, in two existing files of /home/user/wt/n-i (branch wip/fr1239-index-locked-row); no product file and no word changed. The brief's claims were checked in the code and hold (the only reads of main.projects are the two in index/sink.ts; a lock only purges; `published(db, m.id)` in the sink's indexLockedProject is the signal; repo/sources.ts:806 is the create's index call).

packages/library/src/index/fr913-fr916-stamps.test.ts
- 1a: `restoreLocked` tells the steps of the locked write by an AsyncLocalStorage<string>, not by the shared variable `inside`. L1, L2, L3 behave as before.
- 1b: L1's line `readings[0] toEqual {rows:3, stamped:false}` is loosened to `readings.find(r => r.rows === 3)` equals `{rows:3, stamped:false}` (the first reading with all three rows is unstamped). The line before it is kept.
- 2: new test L1b (after L1), the trace: project row {1,0} after create and still {1,0} after a lock (commented as the state found, not a rule); locked answers (v_sources 3 rows title "" locked 1, main.sources equal to them, temp.t_sources 0, search by project 3 with locked true, text search 0, not stale) compared as whole objects with the column set to 1 by hand and back to 0, rebuildIndexIfNeeded undefined both times; forced rebuild while locked {1,1} with the same answers; unlock {1,0} and three titles shown.
- 1c: new test L4 (after L3), at the sink: indexUnlockedProject with an afterRead that calls sink.indexLockedProject at the second read; holds `{ indexed: 2, errors: [] }` and the second source's row `{ title: "", locked: 1 }`. The other two rows are held with a comment that it is the state found (the mixed state), not a rule. The manifest entries are built from the index's own rows ordered by folder (id, type, folder), so the test does not depend on which title lands second.
- Head comment: one line naming L1b and L4.

packages/library/src/capture/link-capture.test.ts
- The set-up of the FR-1108 (5) test moved into a helper `guardSetUp(encrypted)`; its `forChange` wrapper now records at each change's `finish` how many sources the repository knows in the guarded project and how many have a row. `keepRows` became `keep.rows` (shared through the helper). Every existing assertion of the test is unchanged.
- 3a (inside the existing test, right after the first capture): some change ended with the source known, and no change ended with known != rows.
- 3b and 3c in a test of their own in the same loop ("FR-1239 (3): with the index current, a lookup reads no source file ..."): encrypted kind first purges the project's in-memory rows by hand (key stays in the ring; the comment calls it the state of an unlock whose reload has not yet loaded the source), then captures YT three times with main.projects.locked at 0, 1, 0: duplicate, same id, one source, one download each time; then indexes the source again. Both kinds: YT_CONFLICT is needs-review with 0 reads of the first source; the repeat of YT is duplicate with exactly 1 read of it. That one read is `savedInPart` (FR-1072, link-capture.ts:500), not the lookup; the comment says so.

For the record (docs are read only): FR-1239 (2): traced. The project's row keeps locked = 0 after a lock (written at a create, an unlock, a restore and a rebuild only); nothing reads the column; no answer differs with it. Not repaired, pinned (L1b). (1) and (3): tightened as built. New: the mixed state of 1c (the source loaded before the locked write stays a locked row, the one after is shown, key in the ring); recorded in L4 as found, not repaired.

**red_seen:** There is no product change, so red means planted faults, each restored with git checkout (git status afterwards showed only the two test files). Log: /tmp/claude-0/s/034442023933/scratchpad/batch85/s16-b2.log.
- F1, `published(db, m.id)` removed from the sink's indexLockedProject: L4 red, "expected { indexed: 3, errors: [] } to deeply equal { indexed: 2, errors: [] }"; L1, L1b, L2, L3 green.
- F3, the create's `tx.index((sink) => sink.indexSource(sf))` removed (repo/sources.ts:806): both FR-1108 (5) tests red at the new line `expect(e.rows).toBe(e.known)`: "expected +0 to be 1". The older lines of that test did not see it.
- F4, indexCurrent always false: the new FR-1239 (3) test red in both kinds, "expected 2 to be +0" (reads of the first source during the other link's capture).
- F5, the index branch of findExisting switched off: the same line red in both kinds, "expected 2 to be +0". The repeat's count (which the brief says would also turn, 2 against 1) was not reached because the earlier line fails first.
- F6, `AND locked = 0` removed: the encrypted FR-1239 (3) test red at the first capture after the purge, "expected {...} to match object { status: 'duplicate', ... }" (a second source is made); the plain one green. So the brief's expected red for 3c, which the planner had not run, is confirmed.
No red by nature: L1b (it records the state found), 1a (a change of the watcher only) and 1b (a loosening; I planted no fault for it).

**tests:** All through aotest, logs in /tmp/claude-0/s/034442023933/scratchpad/batch85:
- s16-b1.log: the FR-924 describe of fr913-fr916-stamps.test.ts 13 passed; link-capture.test.ts -t "FR-1108|FR-1239|I6" 5 passed.
- s16-b2.log: the five planted faults above.
- s16-b3.log: the final full run as committed: src/index/fr913-fr916-stamps.test.ts, src/index/index.test.ts, src/capture/link-capture.test.ts: 3 files passed, 294 tests passed, 2 skipped, exit 0.
- Typecheck `pnpm -r typecheck | grep "error TS"`: no line, run again on the clean final state (s16-tc2.log). The first typecheck (s16-tc1.log) overlapped the planted-fault run and does not count.
- repo/lock-mid-read.test.ts not run. No lint config exists in the repository (eslint finds none), so none was run.
Worktree clean, everything committed, nothing pushed.

**left_out:** As the brief says: keeping projects.locked at a lock (no reader, a new disk write inside a lock); the two project filters of point (3) (no answer can differ); points (4), (5), (6) and the instant between list and row; the mixed state under 1c is recorded only. Of my own: no fault planted for the loosened L1 line (1b), and no assertion for the repeat count under the fault "index off" beyond what fails first.

**words_changed:** False

**doubts:** 1. L4 builds the manifest entries from the index's rows (id, type, folder, `files: []`, no issuedYear) instead of the repository's manifest, which the test cannot reach; the sink uses only id, type, folder and issuedYear, so the write is the same for these sources.
2. L4's two "state found" lines (first source locked row, third shown) will turn if the mixed state is ever repaired; the comment says so, but a reviewer may prefer them dropped.
3. In the encrypted FR-1239 (3) test the 3c part runs before the 3b part and re-indexes the source by hand in between; 3b's counts then rest on that hand-made row plus the stamp, which the green run and faults F4/F5 (red in both kinds) confirm.
4. 3a holds `rows === known` at every change's end in the guarded project only up to the point right after the first capture; later parts of the existing test delete rows by hand, so it is not asserted there.
5. The brief's "exactly one read" on the repeat is held as exactly 1; it is the savedInPart read (FR-1072). A change that lets that question be answered from the index would turn the line.

## s18 · `wip/fr820-schedules-read-tests`

**commits:** ['d9e0f2072']

**what_changed:** Tests only, one file: /home/user/wt/n-j/packages/library/src/repo/schedules.test.ts (+21 lines), branch wip/fr820-schedules-read-tests, commit d9e0f2072 on top of 717e0f845. No product line touched; worktree clean.

The brief's claims were checked in the code and all hold (readBody lines 113/114, nothing later reads platform or paused, table of 22 rows without either, lock check doubled by core.key when a file is there).

Required rows, FR-820 point (5), added to the table of "the read is strict" (before "formatVersion 1.5"): "platform not one of the three", "platform in other letters", "no platform", "paused as text", "paused a number", "paused null", "no paused".

Optional rows, beyond the entry's letter, same two lines: "id not text", "address not text", "every not a choice", "an entry that is null". All four passed at once against the unchanged product code and each turned red under its own fault.

Optional lock test (third part of point 5), a new `it` after the test that ended at line 295: "a locked encrypted project with no schedules file: listSchedules throws ProjectLockedError, never an empty list". lockProject on a project that never used its key needed nothing more than the kit gives.

The loop, the helpers, every existing row and the test at 258 are unchanged.

Records: the open-items line reference (schedules.test.ts:434-478) is stale (the test was at 455-499 at the start commit). The list entry's lock part is TRUE: with core.assertUnlocked taken out of readList, the test at 258 stays green (seen in the run).

**red_seen:** The product code already holds the checks, so the new tests are green on it by design; red was shown by taking each check out of schedules.ts (restored after each, trap on exit, each fault checked to have applied).

BEFORE the rows (start commit's test file, log s18-0.log): platform check removed -> "the read is strict" passed; paused check removed -> passed; assertUnlocked removed from readList -> whole file 29 of 29 passed (so the test at 258 does not notice). The gap is confirmed by a run, not only by reading.

AFTER (logs s18-2.log whole file, s18-3.log strict test only); in every case exactly one test failed, 29 others passed:
- platform check removed: "the read is strict" fails, promise resolved instead of rejecting (first row hit: platform not one of the three).
- platform compared case-insensitively: fails (row "platform in other letters").
- missing platform let through: fails, resolved entry has 8 keys (row "no platform").
- paused check removed: fails (row "paused as text").
- paused weakened to `=== undefined`: fails (row "paused as text").
- paused letting numbers and null through: fails (row "paused a number").
- paused letting null through: fails (row "paused null").
- paused letting a missing key through: fails, 8 keys (row "no paused").
- typeof id removed: fails, resolved "[ { id: 5, ... } ]".
- typeof url removed: fails (row "address not text").
- every check removed: fails (row "every not a choice").
- !isObj(s) removed: fails with the label shown: "an entry that is null: expected ... 'The scheduled checks of this project ...' but got 'Cannot read properties of null (reading 'id')'".
- core.assertUnlocked removed from readList: only the new lock test fails ("promise resolved \"[]\" instead of rejecting"); the test at 258 stays green.

Note: when the read resolves, vitest prints no row label (the loop's message is not shown for a `rejects` that resolves), so the row named in brackets is inferred from which rows the fault lets through and the number of keys, not printed. Only the null-entry row is named in the output.

**tests:** All through aotest, logs in /tmp/claude-0/s/034442023933/scratchpad/batch85/:
- s18-0.log: the faults before the rows (see red_seen), exit 0.
- s18-1.log: clean code, packages/library/src/repo/schedules.test.ts and the neighbour packages/library/src/repo/restore-sealed-purposes.test.ts: 2 files, 48 of 48 passed (schedules.test.ts now 30 tests). The fault part of this log has a badly chosen output filter that hides the failing lines; s18-2.log repeats it readably.
- s18-2.log: ten faults, whole file each; s18-3.log: three more weakened checks, strict test only.
- Typecheck `pnpm -r typecheck | grep "error TS"`: no line.
- After the runs: git status shows only the test file; schedules.ts has no diff; then committed, worktree clean.
Helper scripts (not in the repo): s18-fault.py, s18-0.sh, s18-1.sh, s18-2.sh, s18-3.sh in the same folder.

**left_out:** As the brief says: point (4) of FR-820 (unknown keys, empty id, non-canonical address) because it would make the refusal appear for files read today, not approved; a restore-level case (pausedSchedulesText turns every refusal into null in one catch, and the existing restore test passed); the encrypted variant of the table; points (1)-(3) and (6)-(10). Nothing of the brief's required or optional parts was dropped.

**words_changed:** False

**doubts:** 1. Row labels are not printed when a bad file is wrongly read (only when the wrong error is thrown), so a future red run names the test but not the row; fixing that would mean changing the loop, which the brief forbids.
2. The typecheck ran in the background while the first fault script was running in the same worktree; it started during the clean phase and reported nothing, and the committed change is test rows of plain literals, but it was not repeated alone afterwards.
3. The optional rows and the lock test go beyond the task's topic sentence (platform and paused); they are in one commit with the required rows, not separate commits. If the joiner wants only the required seven rows, the commit has to be split by hand.

## s21 · `wip/fr993-memory-guard-tests`

**commits:** ['36b9fa25c']

**what_changed:** Tests only, on wip/fr993-memory-guard-tests in /home/user/wt/n-q (one commit on 717e0f845, worktree clean). No product file touched: location.ts, disk.ts, watch-local.ts are byte-identical to the start commit; move.test.ts and watch-local.test.ts unchanged.

1. NEW /home/user/wt/n-q/packages/library/src/location-probe.test.ts (7 tests). node:child_process is mocked keeping the real module with execFile replaced (records cmd/args/opts, answers in a microtask); node:fs/promises is mocked keeping the real module, readFile passes every path through except /proc/mounts (as the test says) and /sys/block/*/removable (ENOENT). process.platform set per test and restored in afterEach; the three OneDrive* variables are removed for the test and put back. Cases: linux with /proc/mounts unreadable and `mount` answering "" (also asserts execFile got "mount", [], timeout 5000); linux neighbour with /proc/mounts itself empty (named as a file, not a program); darwin `mount` ""; win32 `wmic` "" and header only (result only, nothing about PowerShell). Each asserts mounts [], mountsKnown false, and classifyLocation of a plain path = {kind: "device", certain: false} (classified with a synthetic homeDir on every platform, not only win32). Controls: darwin one real line -> one mount, mountsKnown true, certain true; linux readable /proc/mounts -> one mount, mount not asked (added by me beyond the brief, so the readFile mock is shown to work both ways); darwin execFile error -> [], false.

2. /home/user/wt/n-q/packages/library/src/capture/disk.test.ts: one added `it` after the existing ones, "diskName is null when diskutil ends without an error and without any output" (stdout "", null, diskutil asked once).

(b) watch-local: nothing added, watch-local.test.ts:106-110 already holds it (ran green).

The brief's claims were checked in the code at the start commit and all hold (lines 134, 184-188, 201-228 of location.ts; disk.ts 38-46; disk.test.ts noName case). No place where the code contradicts the corrected brief.

**red_seen:** There is no product change, so "red on old code" does not apply: both new tests are green on the unchanged code, as the brief expects (the empty case already fails safe). That they bite was shown by planted faults, each restored with git checkout (git status afterwards shows only the two test files):

- Plant A, location.ts:227 -> `mountsKnown: mounts !== null`: the four empty-answer tests (linux mount, linux /proc/mounts neighbour, macOS, Windows) fail, each ONLY on the mountsKnown expectation ("expected true to be false", location-probe.test.ts:79); the three controls stay green. The classifyLocation expectation is not reached after the failure, and by reading it would stay green under this plant (line 134, best !== null): the classification does not depend on line 227. Under the same plant `move.test.ts -t "mount list parsing"` passes 4/4: the old tests do not notice.
- Plant A2 (mine), location.ts:212 Linux fallback to `mount` replaced by a fixed text: only the linux-mount test fails ("expected [ { path: '/', ... } ] to deeply equal []"); 6 green.
- Plant C, disk.ts:46 -> `return name;`: the new test fails ("expected '' to be null", disk.test.ts:83) and so does the existing noName line (disk.test.ts:78), as the brief said.

**tests:** One aotest slot, log /tmp/claude-0/s/034442023933/scratchpad/batch85/s21-run1.log (script s21-run1.sh beside it), "[aotest] exit 0".
- Green run: `pnpm --filter @ao/library exec vitest run src/location-probe.test.ts src/capture/disk.test.ts src/import/watch-local.test.ts src/move.test.ts` -> 4 files passed, 579 tests passed (500 s under load; move.test.ts is the slow one).
- The three plants above in the same script, red as described, files restored.
- Typecheck: `pnpm -r typecheck | grep "error TS"` -> no line (/tmp/claude-0/s/034442023933/scratchpad/batch85/s21-typecheck.log holds only "done"). It ran with the test files as committed and before any plant.
No process left running.

**left_out:** For the list entry under FR-993 (the docs were not edited):
1. Only the EMPTY answer is held. An answer cut off half-way with no error is still taken as whole; whether Node ever delivers a part answer with no error is not shown.
   - (a) location: a mount list that ends early can lack the removable or network drive; the place is then `device`, `certain: true` (line 134: mountsKnown true and some mount such as `/` matches). On Linux, paths under /media, /run/media, /mnt stay removable by path. Not covered.
   - (b) watch-local: safe for a cut between lines (the path stays unknown), not for a cut inside the last line. parseLine (watch-local.ts:162-166) takes 1 to 8 hex digits, so "12 40000000" cut to "12 4" parses as flags 0x4: the dataless flag is lost and a file whose blocks cover its size counts as "local" instead of "not-downloaded" (the same cut can lose UF_COMPRESSED, which only turns "local" into "unknown"). By reading only, not tested. A repair (count a line only when it ends in a newline) would change what a person is shown in that case, so it was not built; it is its own point for the owner/coordinator.
   - (c) disk: a cut plist gives null in every case. Safe.
2. realRunner in watch-local.ts (line 96) itself is not run by any test: the existing test enters through the injected statTool. No seam without a product change; not added.
3. No injected runner for location.ts (not needed; the module mock does it).
4. No pin on "an empty wmic answer does not ask PowerShell" (an accident of the code).
5. Worth: low. Never seen; limits of 2 to 15 s; the empty case fails safe, in (a) twice over.

**words_changed:** False

**doubts:** - The location tests hold wiring, not an outcome: with an empty mount list classifyLocation is uncertain through `best !== null` alone, so line 227's `mounts.length > 0` changes no classification today. Plant A reddens only the mountsKnown expectation. The entry should not say more than that.
- location-probe.test.ts depends on location.ts calling execFile and readFile through named imports of node:child_process and node:fs/promises; a later change to another way of running programs (or a default import) would make the mock miss and the tests would call the real programs. The controls (real line -> one mount; unlisted program -> error) would then most likely fail too, so it should not pass silently.
- The linux "neighbour" case (/proc/mounts empty) is beside FR-993, kept as the brief allowed and named so; I added one more control (readable /proc/mounts) that the brief did not list.
- The green run took 500 s of the 600 s limit because I included all of move.test.ts as a neighbour under a loaded machine; a reviewer rerunning should leave move.test.ts out or run it alone.

## s25 · `wip/fr1224-service-tests`

**commits:** ['ab96566ad']

**what_changed:** One commit on wip/fr1224-service-tests in /home/user/wt/n-k, test files only (7 files, +100 -6); the worktree is clean.

(2) New guard apps/library-service/src/service-spawn-secrets.test.ts (4 tests). It reads every *.test.ts under the package's src, finds those that name the entry point as a file to start (`new URL("./main.ts"` or `"src/main.ts"`), and requires both `NODE_ENV: "test"` and `AO_SECRETS: "memory"` in their text. One test pins the six starters by name, so it cannot pass empty. One shows that a made-up "/x/main.ts" argv, a comment, and the guard itself are not starts. One shows what is reported for each missing entry. No file is exempted by name.
The pair is written out in four environments:
- main.test.ts `baseEnv`, before `...extra`; its comment is corrected.
- open-library.test.ts `runEntry`, after `...process.env`.
- server.test.ts entry-point spawn, after `...process.env`; one comment line added.
- source-stops.test.ts `serviceEnv`, before `...extra`; `withStuckChild` is left as it was.

(6) apps/cli/src/lookup-cache-close.test.ts: the first wait of the FR-1109 (8) test is now `await within(Promise.race([first.held, first.ended]), 60_000);`. Nothing else in the test changed.

(7) packages/library/src/export/project-export.test.ts: one line before the export in both it.each bodies (films "mov", recordings "m4a") shows that the made file holds the ROUTE pattern. The same line was added to the single "film's bytes stored as a recording" test (yes, it was added). One sentence was added to the comment above `holdingRoute`.

Brief against code: every claim I checked held, with one line-number slip. The unbounded wait is at lookup-cache-close.test.ts:554, not :555, and the assertion after it is at :555.

**red_seen:** Guard on the start code (log s25-red.log): "every test file that starts the service writes out both NODE_ENV: \"test\" and AO_SECRETS: \"memory\"" failed, 1 failed and 3 passed. It named exactly main.test.ts, open-library.test.ts and server.test.ts (each lacking both entries) and source-stops.test.ts (lacking only AO_SECRETS: "memory", since it already forces NODE_ENV in withStuckChild). citation-drain and zotero-test-switches were not named.

(6) and (7) have no red on the old code by their nature: a bound and a line that is green today. Their worth is shown by the planted faults.

Planted faults (log s25-faults.log), each restored with git checkout; git status was empty afterwards:
- A: the pair taken out of open-library.test.ts. The guard failed, 1 failed and 3 passed.
- A2: only AO_SECRETS taken out of source-stops.test.ts. The guard failed.
- C: ROUTE made a pattern that is in no file. 15 tests failed: the 13 that carry the new line with "expected false to be true", and the two keep tests. The old `holdingRoute(...) toEqual([])` line alone would have passed in those 13.
- B: `process.send?.("held")` taken out of apps/cli/tests/zotero-held.mts. The FR-1109 (8) test failed after 64.9 s at the next line with "expected [] to deeply equal ['held']", not at the 120 s limit. `pgrep -af zotero-held` afterwards found nothing, so no child was left behind. The child's output in the failure message was empty because the held child prints nothing.

**tests:** All runs went through aotest; logs are in /tmp/claude-0/s/034442023933/scratchpad/batch85.

- s25-svc.log: service-spawn-secrets, main, open-library, server, source-stops, citation-drain and zotero-test-switches. 278 passed, 1 skipped, 2 failed, 6 of 7 files green. The two failures are in server.test.ts ("POST /cite returns an APA string…" and "R390 (c): POST /bibliography…"), both with "The citation styles are not installed." (503). These are the two known local citation failures and do not touch the entry-point spawn. The "entry point" test of server.test.ts passed, as did main.test.ts with its letter-for-letter error-stream comparisons.
- s25-other.log: apps/cli lookup-cache-close.test.ts, whole file, 13 of 13 passed (FR-1109 (8) in 16 s). packages/library project-export.test.ts, 74 of 74 passed.
- s25-red.log: the guard's red on the start code.
- s25-faults.log: the four planted faults.
- Typecheck: `pnpm -r typecheck | grep "error TS"` printed nothing, run after all edits.

**left_out:** As the brief sets out, not built:
- FR-1224 (1), (3), (4), (5), (8).
- A per-file proof by behaviour that each spawned service uses the memory store.
- Any product change.
- New tests of product behaviour for (6): a second Ctrl+C, SIGTERM, a signal during a download.

New finds, listed and not repaired:
1. apps/library-service/scripts/launcher.test.mjs:83 and :135 start the real src/main.ts without the switch. It is a `node --test` file that no package script or CI step names, NODE_ENV is not "test" there, and the guard (which reads src/*.test.ts) does not see it.
2. apps/cli/src/cli.test.ts:770 runs `ao --json secrets set zotero-api-key` with AO_ZOTERO_API_KEY set to a made-up key, through the spawned CLI. The CLI never applies AO_SECRETS; only the service's main.ts does. The test accepts exit 0 or 1 and its comment says "This test machine has no keyring". On a developer's machine that has a password store, this would write the made-up key over the developer's real Zotero key and not take it out. That is an actual write today, not only a missing guard, so it is worse than the entry's item (2). cli.test.ts:886-890 (`import zotero --web --dry-run`) reads the key the same way. The entry does not name either; I found no record of it in the final-review folder.
3. apps/cli/src/lookup-cache-close.test.ts:375 and apps/cli/src/commands/zotero.test.ts:133, :237, :696 call `setSecret("zotero-api-key", …)` in the test process. I did not check whether a memory backend is put in place first in those files; the CLI's vitest set-up names only the net guard. Worth a look alongside find 2.

**words_changed:** False

**doubts:** - The guard reads text per file, not per spawn. A file that holds the pair once passes even if another spawn in it goes without. zotero-test-switches.test.ts passes by its text while three of its services (:105-111) start outside test mode with the real store on purpose; that is the test of the rule itself. The guard also only recognises the two spellings `new URL("./main.ts"` and `"src/main.ts"`; a start written another way (single quotes, a path built with join) would not be seen. That the pair really works on main.ts is shown only by zotero-test-switches.test.ts:131-145.
- 60 s for the new bound is a judgement: the test runs 13 to 23 s and the child loads through tsx. The test's bounds now add up to 155 s (60 + 30 + 5 + 60) against vitest's 120 s, where they were 95 s. A wait that reaches its bound fails the test at the next line, so only a run in which every wait nearly uses its bound and still succeeds could reach vitest's limit before `finally`. The other bounds and the limit were left as they are.
- Explicit `NODE_ENV: "test"` in open-library.test.ts and server.test.ts: those two pass the runner's other AO_ variables through. If a developer's shell has NODE_ENV=development and a test-only AO_ variable in a wrong form, the spawned service now refuses to start, where before it ignored the variable. This affects a developer's machine with an unusual shell only, and the brief accepts it.
- (7) makes the "no file holds the route" line non-empty for every case. It does not make a product fault fail that line alone, unless the fault copies the film out under a name `filmsIn`/`recordingsIn` does not see.
- The two server.test.ts citation failures were not rerun on the start commit. I take them as the known ones from their message ("The citation styles are not installed.") and because they are in-process route tests my change does not reach.

## s28 · `wip/fr687-onsend-test`

**commits:** ['382a877ea FR-687 (2): tests for a move refused before its handler runs, tests only']

**what_changed:** Tests only, one file: /home/user/wt/n-a/apps/library-service/src/server.test.ts (+48 lines), inside the describe "move/status says what is true after a lost connection (R379, FR-A19)", after the existing R399 c test. No product file changed; libraries.ts and server.ts are byte for byte as at 717e0f845 (git diff against the start shows the test file only). Worktree clean, branch wip/fr687-onsend-test.

The brief's claims were checked in the code and all held (the onSend hook, askedFor, recordRefusal, the global 409 in the preHandler, the 400 for an unreadable body). The 409 body is exactly { code, message }, as the brief said.

Test 1, "a second move refused while one runs keeps its reason under its own attempt (R399 c, FR-687)": first move (a-1, Moved) held at the gate; second move (a-2, Other) gets 409 with error toEqual { code: "CONFLICT", message: "A move of this library is already running." }; move/status then has running true, pending null, failed toEqual { newRoot: .../Other, attempt: "a-2", error: that same body }. The gate is released in a finally; the first move's body contains "done":true; status has pending for Moved, failed null, and running false (polled with vi.waitFor).

Test 2, "a move request whose body cannot be read leaves an earlier kept failure as it was (FR-687)": a failed move a-1 is kept; a POST with payload "{" through svc.app.inject gets 400 (message not pinned); failed toEqual the object kept before; running false (polled).

Sentence for the list (the joiner's to place): "FR-687 (2): done, tests only - the move route's onSend refusal path is now held by two tests in server.test.ts (382a877ea); (1) and (3) stay as R417 left them."

**red_seen:** Tests only, so there is no old product code to fail on; the planted faults are the proof.

Fault A (the onSend option deleted from libraries.ts): test 1 failed at the status check with "expected null to deeply equal { ...(3) }" (failed was null). Test 2 passed, as the brief foretold: it does NOT fail when the hook is removed, since nothing is recorded either way. The other 6 tests of the describe passed. Log s28-2-faultA.log.

Fault B (in the onSend hook, recordRefusal(req, body.error) replaced by state.recordMoveFailure({ newRoot: "", attempt: null, error: body.error })): test 1 and test 2 both failed with "expected { newRoot: '', attempt: null, ...(1) } to deeply equal { ...(3) }"; the existing R399 c test still passed, so test 2 holds something no earlier test held. Log s28-3-faultB.log.

After each fault libraries.ts was restored with git checkout and git diff --stat showed the test file only. Only these two faults were planted, not a third.

**tests:** All through aotest, logs in /tmp/claude-0/s/034442023933/scratchpad/batch85:
- /tmp/claude-0/s/034442023933/scratchpad/batch85/s28-1-green.log: server.test.ts -t "move/status says what is true": 8 passed (the 6 existing and the 2 new), 199 skipped; transcription-jobs.test.ts -t "a second move while one runs": 1 passed. aotest exit 0.
- /tmp/claude-0/s/034442023933/scratchpad/batch85/s28-2-faultA.log: 1 failed, 7 passed (fault A).
- /tmp/claude-0/s/034442023933/scratchpad/batch85/s28-3-faultB.log: 2 failed, 6 passed (fault B).
- Typecheck: pnpm -r typecheck | grep "error TS" gave no lines (run with the tests in place, before the faults).
The green run was made before the faults; the test file was not edited after it, and the product file was restored by git checkout, so no further run was made after the last restore.

**left_out:** As the brief sets out: FR-687 (1) the mark ending early and (3) the over-long attempt id, both left by R417; a real-socket test of a dropped connection; the screen (MoveLibrary.tsx). The docs were not marked (read only here); the sentence for the list is in what_changed. The 400's message in test 2 is not pinned, only the status.

**words_changed:** False

**doubts:** The caution's look showed no new finding: while the refused a-2 was recorded, running stayed true and pending null; the first move ended with "done":true, pending for its own destination and failed null; running came back to false after both ended.

Known and the design, not mended: the kept failure is one slot, so a 409 refusal recorded through this hook replaces an earlier window's kept failure, exactly as any later move's own failure does today.

Test 2's worth is small: it passes with the hook removed and guards only the hook's way through askedFor (shown by fault B).

The session's environment note named /home/user/wt/n-o as the working directory; all work was done in /home/user/wt/n-a as the task named, and n-o was not touched.

## s30 · `wip/fr1109-late-banner-test`

**commits:** ['0f2dc9920 FR-1109: the sentence about changes recorded late is held word for word (branch wip/fr1109-late-banner-test, on 717e0f845, worktree /home/user/wt/n-l, not pushed)']

**what_changed:** One test row and one comment line above it, in /home/user/wt/n-l/packages/ui/src/components/StatusBanner.test.tsx (2 insertions, 1 deletion). The `audit-recorded-late` row of the `it.each` table "warning %s in plain language" now holds the whole owner's sentence anchored at both ends, with both full stops escaped: /^Changes to Dissertation that could not be recorded at the time were recorded in the audit log of Dissertation now\. They are marked as recorded late\.$/ . The comment names FR-1109 and decision A3 (a) of 25 December. StatusBanner.tsx is untouched; no product code changed.

The brief's claims were checked in the code at 717e0f845 and all hold: the product sentence at StatusBanner.tsx:187-188 equals the owner's sentence in open-decisions-2026-12-25.md:173 and LEDGER.md:6364; the old row was a loose pattern; the grep finds the words in StatusBanner.tsx:188 alone; the render path adds no character. The brief and the code do not differ anywhere.

Housekeeping: the worktree was clean at the start with no earlier attempt, and is clean now with everything committed.

**red_seen:** The new row passes against the correct product, so the proof is by planted faults (log /tmp/claude-0/s/034442023933/scratchpad/batch85/s30-1.log, script /tmp/claude-0/s/034442023933/scratchpad/batch85/s30-run.sh).

- Old row, faults A and B planted together in StatusBanner.tsx: 85 of 85 passed. This is the gap.
- New row, fault A ("could not be recorded at the time" changed to "did not get recorded at the time"): 1 failed, 84 passed. The failure is "StatusBanner > warning audit-recorded-late in plain language", AssertionError: expected 'Changes to Dissertation that did not …' to match /^Changes to Dissertation that could n…/.
- New row, fault B (" Thank you." appended after the end): the same single row fails.
- New row, fault C ("now. They are" changed to "now; they are"): the same single row fails.
- New row, fault D ("Note: " put before the start): the same single row fails, expected 'Note: Changes to Dissertation that co…'.

The product file was restored after each fault; git status afterwards showed the test file alone.

**tests:** Through aotest, one slot, exit 0: `pnpm --filter @ao/ui exec vitest run src/components/StatusBanner.test.tsx` passes 85 of 85 with the new row on the unchanged product. The same file was run five more times under planted faults (see red_seen).

`pnpm -r typecheck | grep "error TS"` printed nothing.

No other test file was run: only this one test file changed, and nothing else uses the row.

**left_out:** Nothing of the brief's repair is left out. As the brief says, these stay outside this step:
- When and how often the sentence is shown (FR-986/FR-977).
- An end-to-end test of the sentence in the running app.
- Word-for-word rows for the other pattern-only rows of the same table.
- FR-1109 (2), repaired on wip/fr1109-rules-put.

The docs are read only here. For the FR-1109 entry in final-review-list.md (paragraph at :2441) the line to write is: the R1172 sentence about changes recorded late is now held word for word by StatusBanner.test.tsx (commit 0f2dc9920, test only).

**words_changed:** False

**doubts:** None of substance. Two small notes:
- The row holds the sentence for a left-to-right name ("Dissertation") and a count of 1 only. That is the same reach as the old row and the backup-failed row.
- The session's stated working directory was /home/user/wt/n-o; all work was done in /home/user/wt/n-l as the task names, and n-o was not touched.

**review:** READY: [{"severity": "minor", "regression": false, "where": "packages/ui/src/components/StatusBanner.test.tsx:131 (row audit-recorded-late)", "scenario": "The row holds the sentence only for one left-to-right name (\"Dissertation\") with the default count of 1. Not a defect of this step: the brief asks for exactly this row, and by code reading the sentence function for this kind ignores the count (StatusBanner.tsx:187-188, `(p) => ...`).", "evidence": "Code reading: WARNINGS[\"audit-recorded-late\"] takes only the project name; warningText (:203-211) passes count but this entry does not use it. The builder states the same limit in his doubts.", "suggestion": "None needed for this step. The line for the FR-1109 entry in final-review-list.md (docs are read only here) still has to be written by whoever joins the branch, as the builder says."}]
