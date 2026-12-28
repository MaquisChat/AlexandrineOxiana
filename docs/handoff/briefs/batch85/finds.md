# The second scout's 37 finds (28 December 2026)

Each is a claim of a scout and an adversarial checker, to be checked, not trusted. The step number is the step of batch 85; its branch would be `wip/<name>`.

## s1 · FR-056 · fr056-anchors-race · high

Point: whole bullet (list line 70): the anchors file's lost-update race

Confirmed still open by reading (nothing run). set() and carryOver() call readAll(), change keys in memory and write the whole audit-anchors.json through writeSmallFileAtomic; there is no per-path turn and no comparison before the save. The file is per computer (AnchorStore.forConfigDir), so the app, the `ao` command line (apps/cli/src/session.ts uses the same appConfigDir) and every library opened on the computer share it; a library's write queue only serialises that library's own callers, and move.ts makes a separate store instance. Consequences, beyond what the proposer named: (a) a dropped newly added key makes the next opening find 'anchor-missing' (audit-store.ts:301), which repo.ts:917 / library-audit.ts:160 write for good into the audit log as `audit.anchor-missing` and which project-export.ts:536-545 reads, so a false and permanent audit finding; (b) a stale writer puts back another project's whole record, including a `pictureComments` pin that another writer had just cleared with update 'clear' (privacy direction). I did NOT check whether the verifier would accept such a put-back pin against the older head, so (b) is unconfirmed and is what the confirming test should settle. Free: the smallest sound repair (a per-path turn in the process plus compare the file's text just before the save and redo the change on a difference, as registry.ts does; no lock file, so no busy or refusal outcome) adds, changes and moves no sentence; the anchor write is silent and best effort (state.ts:838-840 swallows errors). The only screen effect is that a false warning caused by the race no longer arises, which is the function doing what its design says, not a sentence removed from a place. The open-decisions file has no mention of FR-056, of anchors or of AnchorStore; it is not covered by R1182/R1183 marks (the list line carries none), nor G22/G23. Caveats for the coordinator: it touches the audit log, so by R1089 and R1166-style practice it takes the full process (tests first, two adversarial reviewers); the November triage put it in group D ('only across app+CLI, weakens rollback detection only'), which understates (a) but means someone must overrule that placement; the redo in set() must recompute the pin from the freshly read `previous` (the carry rule at lines 400-403 depends on it), and after the last try it should save all the same as registry.ts does, so a window stays open. Not checked: whether two libraries in one process can really run anchor writes at the same moment (each RepoCore has its own queue, so it looks possible).

Files: packages/library/src/repo/audit-store.ts (AnchorStore.set 393-407, carryOver 419-425, private write 437-441, readAll 367-383); callers: repo/state.ts:834-841 (updateAnchor), repo/library-audit.ts:58 and :192, repo/restore.ts:901, move.ts:1029 and :1157 (its own AnchorStore instance); model for the repair: packages/library/src/registry.ts update() and inTurn() (UPDATE_TRIES, FR-721); a new test beside repo/anchor-missing.test.ts

## s2 · FR-1225 · fr1225-captured-recording · high

Point: (6)

Confirmed by reading at the head: link-capture.ts never calls extractMetadata or extractExif (text search: no hit in link-capture.ts or capture-file.ts). The place is judged from the tool's details only, the store rule is asked with hasLocation:false before the download, and the downloaded files go in as originals unread. This holds for a captured film as well as a recording, so the test should cover both kinds; the candidate named only the recording. A test alone changes no word. G22 (11) covers the joined import/export repair, not point (6), which is marked open and unconfirmed. If the test confirms it, the product repair is not free: the existing refusal would show in a new case, and an earlier ruling may have left downloaded media unread on purpose (not searched in the ledger beyond one text search).

Files: packages/library/src/capture/link-capture.ts (placeAllowed :483, refresh :529-541, the store check with hasLocation:false :687, the inputs built at about :815-830); packages/library/src/extract/index.ts (extractMetadata :86); new test beside packages/library/src/capture/link-capture-locked.test.ts

## s3 · FR-1206 · fr1206-link-capture · medium

Point: (5)

Free, but only one third of the proposal is still open, and it needs narrowing. Tests only, no product code, no word. Point (5) carries no R1182/R1183 mark (the 28 December mark is for (3) only), is not in G22/G23, and G20 (14), G19 (8) and B3 are named for points (1) and (4). Correction 1: two of the three makers already have exactly this test. browser-capture-sealed.test.ts (FR-821) reads every file under the library at each seam inside the capture, and page-capture-sealed.test.ts exists for page capture. Do not build those again. Correction 2: for link capture only a part is held: fr848-raw-output.test.ts T2 pins the sealed info file in an encrypted project, and fr837-capture-copies.test.ts C1/C2 pin that stored originals leave the folder, but nothing walks `.tmp/capture-*` of an ENCRYPTED project for a marker across the media, thumbnail, captions, comment lists (`comments-<i>.platform-comments.json`, :844) and the transcript folder (:607). That one test is the open part. Caution: these tests run with a stand-in for the download worker, so the test can only hold what link-capture.ts itself writes plus what the stand-in hands over as sealed; the real tool's clear download lies in the worker's folder (worker-client.ts header point 3: private folder of this computer for an encrypted project, FR-1074), which is another code path and where owner question B3 sits (B3 names "downloads no links"). If the new test goes red, list it and do not repair in the same step: where a clear working copy may lie is B3/C11. Found by reading; nothing was run.

Files: packages/library/src/capture/link-capture.ts (makeWork :421-444, writeSnapshot :447, download :460, runTranscription output :607, dropStoredCopies calls); new test beside packages/library/src/capture/fr848-raw-output.test.ts and link-capture-locked.test.ts; models to copy: browser-capture-sealed.test.ts, page-capture-sealed.test.ts

## s4 · FR-1222 · fr1222-run-finally · high

Point: (7)

Still as listed. The last step (zero or let go the kept-open decrypted copy, remove the lock listener) is the tail of a long finally block; the steps before it (exitTail, tail, reofferIfFree, the removals) are not wrapped, so a throw there skips it and the descriptor on the decrypted copy stays open, unzeroed after a destruction. Most awaits there carry a catch, so the throw is unlikely, but nothing enforces it. The repair is an inner try/finally around the earlier steps plus the two missing tests (a destruction during the last awaits; the wait for the name's removal before the zeroing). No outcome word of the job changes. No G22/G23 point covers it. The candidate's wording 'put it in a finally' is imprecise: it already is in one; what is needed is that nothing before it in that block can skip it.

Files: packages/library/src/worker-client.ts (the run's finally block :1201-1259; last step zeroHeld / settledOrStopped / letGo at :1250-1258); tests in packages/library/src/fr879-copy-at-its-turn.test.ts

## s5 · FR-1222 · fr1222-lock-bound · high

Point: (11)

Confirmed at the head, and larger than the candidate says. In an encrypted project the stop signal of the caller's cancel carries a 2 s time-out made when the run begins, so any cancel sent later than 2 s into the run is refused before it is sent: a person's Stop never reaches the media helper, which works on to the job's end. The it.fails test at :498 states the wanted behaviour. Repair: make the bound when the cancel is sent (three call sites), turn it.fails into it. No sentence is written. One thing to establish first: what a person reads today after such a Stop. If the job today ends as done and would then end as cancelled, an existing outcome shows in a new case; R1182 accepted the same kind as free (FR-1222 (6) and (8)), and it makes Stop do what its button says, so I count it free, to be listed for the owner as information. Not checked: whether transcription, which runs in its own process, takes this path or is ended by killing its process; OCR and viewing copies do take it.

Files: packages/library/src/worker-client.ts (lockBound :369-371; cancelStop made once at :834; used at :1080, :1275, :1294; LOCK_CANCEL_BOUND_MS = 2000 at :327); packages/library/src/fr863-worker-keeps-job.test.ts (:498, it.fails)

## s6 · FR-1219 · fr1219-removals-register · high

Point: (4)

The FR-1199 (3) repair is in the head (lock.ts :98-527) and its tests are one describe block in lock.test.ts. The entry says, from planted faults, that nothing holds the registering in the same step as the hand-over to the drive, nor the meeting of two spellings of one folder, and that a removal left registered hangs the run without a report. I did not plant the faults again. Tests only; G22 (3) asks about a limit and a sentence for the wait in the product, not about a bound inside a test. The library's lock, so high.

Files: packages/library/src/lock.ts (the removals register, :98, :198, :270, :527); packages/library/src/lock.test.ts (describe at :681)

## s7 · FR-1042 · fr1042-shared-key-lock · medium

Point: whole entry: a lock of one of two projects that share a key (lock side only)

Still open: no commit or code names FR-1042 and the list says 'Not repaired'. lockAtOnce purges the search index and runs lockPurges for the one named project only, then removes the key by keyId; lockProject aborts lockStops for that project only. restore.ts gives the copy a new project id but seals it with the original's keyId, and indexes it in full while that key is in the ring (926-935). After a lock of either one, isUnlocked is already false for the other, so its titles stay in the index behind a lock (against R30). Free, for the lock side: the sibling already counts as locked today, so purging its index, running the lockPurges for it and ending its lockStops adds, moves or removes no sentence; it depends on no answer to C1 (the brief open-decisions-sources-r1170.md lists FR-1042 under 'no question' and among the free tasks); no R1182/R1183 mark, not under G22/G23. Limits: (1) worth is medium, not high: restoreBackup is called by tests only (no route, no command, no screen), so no person can reach the fault until C1 (a) is built; it is a guard for the lock ahead of that. (2) Only the lock side is free. The unlock side is NOT a free repair: an unlock of one adds the shared key, so the other counts as unlocked with no key.unlock entry in its audit log and without its index reloaded; what the audit log should record for the sibling, or whether a restored copy should get a key of its own instead, is a design matter that belongs to C1's design. The builder should hold it in a test as present state or list it as a new point, not repair it here. (3) The purge of siblings must also run on the queued path (purge before serialNext) and must tolerate a sibling that is not encrypted or has no keyId (match only on a defined keyId of encrypted projects).

Files: packages/library/src/repo/projects.ts (lockProject 672-691, lockAtOnce 693-731, isUnlocked 761-764, unlockNow/addUnlockedKey/finishUnlock 250-330); packages/library/src/repo/state.ts:412 (lockPurges); packages/library/src/repo/watch-register.ts:182; packages/library/src/find/queue-store.ts:443; packages/library/src/repo/restore.ts:560-583, 837, 926-940; packages/library/src/export/backup.ts:2781 (restoreBackup); test beside the existing restore/lock tests of packages/library

## s8 · FR-1246 · fr1246-first-list · high

Point: (2)

Still unseparated. The code compares library ids on purpose, so a library closed and opened again at its place counts as itself and a list accepted in the closed session is captured in the reopened one (the test at :319 and :422 pins that as intended). The open question is only whether that first list's audit entries land in the reopened library's log and whether that is right. A test that holds the first list back and compares the audit log before and after changes no word and no behaviour. Not under G22 or G23 (G22 (7) is about the queue lists shown, a different point). Audit log, so high. It may end as 'no fault, as designed'.

Files: apps/library-service/src/state.ts (the capture run, :967-982, compares s.lib.id with at.libraryId); apps/library-service/src/routes/capture.ts (:254); test in apps/library-service/src/fr1198-capture-routes.test.ts (beside the case at :422)

## s9 · FR-1242 · fr1242-zotero-hung-run · medium

Point: whole entry

Code as listed: the run stays 'current' until its loop ends, and stop gives up after 60 s without clearing it, so a hung run is still the running one for the next library. A test with fake timers and a call that never answers only records this; no word. Mind FR-1244: close the service while the timers are still fake, or the test hangs. The test pins behaviour judged wrong, so it must say so as the FR-1221 (1) tests do. The repair changes which answers show and is not free. Never produced, needs a call hung for over a minute: medium.

Files: apps/library-service/src/routes/zotero-sync.ts (STOP_WAIT_MS :86; the loop's finally that clears current :291-296; stop :375-382); test beside apps/library-service/src/zotero-sync-routes.test.ts

## s10 · FR-1238 · fr1238-missing-files-line · high

Point: whole entry

Confirmed by reading at the head: the route writes { result: ... } with every finding in one line and has no paging, and the page refuses any line above 1 MiB. So a person whose library has lost thousands of files gets the refusal and not the list, exactly when the list matters. The confirming test (an answer above 1 MiB through the stream reader, and one through the route with many made-up findings to fix the real threshold) and the missing FR-161 test are tests only. The repair itself is not free: the list would show where the refusal shows today, and paging or a larger limit is a design choice. High because it hides what was lost.

Files: apps/library-service/src/routes/libraries.ts (:544-593, the whole result written as one line at :587); packages/ui/src/api/client.ts (MAX_NDJSON_LINE_BYTES :315, the checks at :496 and :544, the newline search at :528-537); test in packages/ui/src/api/ndjson.test.ts

## s11 · FR-892 · fr892-queue-item-cut · high

Point: tests only: can a real queue item (text recognition, a viewing copy, a transcript edit) be cut while the project's lock stop is already aborted, leaving a plain set-aside folder named after the lock has answered

Still as listed: `watchAside` (packages/library/src/destroy-jobs.ts :305-316) returns at `if (!stop || stop.aborted) return;` and its own comment says an aborted current stop arms nothing. `endJobsOn` calls it right after `setAsideAndHold` (:689-695). The existing tests cover the neighbours only (fr828-lock-aside.test.ts :394 the owner's end with an aborted stop; :1370-1417 N-7, a lock and unlock since the start); none uses a real queue. No FR-892 tag at head, no R1182/R1183 mark, nothing in G22/G23. Test code only, so free. The candidate is right not to propose the repair: it changes when a folder is taken under a lock and the older harness R6b expects otherwise, which needs a ruling. Two cautions for the builder. The window is short by design: the destruction's own first try overwrites the folder by name, and a failed try ends at once through `endAtLock` (`leaveAside` :462-463); so the test must look at the moment `lockProject` returns, not later. And `destroyAssets` refuses a locked project (`core.assertUnlocked`), so the only way in is a lock asked between `beginDestruction` and `endJobsOn`; `retentionSeams` has no seam there, the test may need the real queue's own hold. If no real queue can be cut there, the entry closes with the test as proof. Worth high because it is the lock's promise (nothing plain under a name when the lock has answered), though the exposure, if real, lasts only as long as one overwrite pass.

Files: packages/library/src/destroy-jobs.ts (watchAside :305, endJobsOn :685-700, leaveAside :459, asideAtLock); packages/library/src/retention.ts (ownerEnds :386-402, lockStopNow); packages/library/src/fr828-lock-aside.test.ts (where the new tests belong); the queues' own files for text recognition, viewing copies and transcript edits

## s12 · FR-889 · fr889-certificate-seam · medium

Point: step 1: a seam test that shows the certificate written while a lock's late entry is still pending

The fault is still in the code, read not run. `destroyRaw`'s `attemptOnce` in packages/library/src/retention.ts waits once (`overwritesSettled`, :479) and then runs the seam `retentionSeams.betweenPlanAndChange` (:480) and `destroyProjectAssets`; the certificate is written inside the change (`destroyAssets`, packages/library/src/repo/destroy.ts :217-225) with no second look at the project's entries. No FR-889 tag anywhere at head; no R1182/R1183 mark; nothing in G22/G23 or parts A to G. A test is test code only, so no word. The existing seam is at the right place: lock and unlock there while a cut job's folder is still set aside, then read `entryCount()` / `overwritesSettled(p.id, now)` when the destruction returns. The harness of fr834-destroy-ends-jobs.test.ts and fr828-lock-aside.test.ts already has such jobs. Note for the builder: `asideAtLock` runs synchronously at the lock's ask (destroy-jobs.ts), so a lock asked DURING the change also makes an entry the certificate does not wait for; the test should try that order too, it is a second window the entry does not name. Worth medium, not high: the files have no name by then and are zeroed within the 2 s bound (LOCK_CANCEL_BOUND_MS, worker-client.ts:327) or at the close; what is untrue is the certificate's moment.

Files: packages/library/src/retention.ts (attemptOnce :479-481, retentionSeams :595-600); packages/library/src/repo/destroy.ts (destroyAssets :128-245); packages/library/src/lock-overwrites.ts (overwritesSettled :233, entryCount); packages/library/src/destroy-jobs.ts (asideAtLock, watchAside); new test beside packages/library/src/fr834-destroy-ends-jobs.test.ts

## s13 · FR-830 · fr830-proxy-pending · low

Point: added by R872: a request with `Connection: close` followed by more bytes is answered with the proxy's fixed 403 while its own response is still pending

Still there by reading: the `clientError` handler (proxy.ts :486-491) writes REASON_403 whenever the socket is writable, with only HPE_HEADER_OVERFLOW excepted; it does not look for a pending response, and no test in proxy.test.ts or proxy-fuzz.test.ts sends bytes after a `Connection: close` request. Free by the rule: REASON_403 (:77) is a bare status line with an empty body sent to the headless capture browser, no sentence of the app; nothing is recorded for it; the open-decisions file does not name FR-830 and the entry has no R1182/R1183 mark. But the worth is low and the builder must be careful: (a) the entry itself says a browser never sends this and no private address is reached, so no person meets it; (b) the proxy has no record of a pending answer per socket today: the mend needs one (for example a set of sockets filled in the `request` handler and emptied on the answer's finish/close) rather than Node's private `_httpMessage`; (c) the pending answer is lost either way, the mend only stops a made-up 403 from being taken for the site's answer; (d) this is the code that enforces the address rule, so the test with a raw socket (lookup held, request with `Connection: close` plus trailing bytes) must be red first, and the existing cases of an unreadable request with no pending answer must still get the 403. If the red test cannot be made, do not build. Not probed, read only.

Files: packages/library/src/capture/page-fetch/proxy.ts (`server.on("clientError")` :486-491, `server.on("request")` :494 on, REASON_403 :77); tests in packages/library/src/capture/page-fetch/proxy.test.ts

## s14 · FR-1190 · fr1190-restore-annotations · medium

Point: (5)

The place the proposer did not find is restore.ts:757-760: `if (sf.annotationsSha256) sf.annotationsSha256 = createHash("sha256").update(annJson).digest("hex")`. The checksum recorded in the backup's source.json is never compared with the highlights file of the backup before it is replaced, so a file changed by hand is accepted and gets a fresh, matching checksum. Still there at head; no test in export/ or repo/ names annotationsSha256 for a restore. A test that pins this is free: test only, no word, no mark, not in G22/G23. Limits to state with it: (a) the test pins behaviour that is known to be wrong, so name it as a record of FR-1190 (5), to be turned round when the repair comes; (b) the repair is NOT free: refusing or reporting needs a sentence and belongs to C1 (bringing a project back) and C7 (a file changed without you); (c) by C1 no screen and no typed command reaches a restore today, so no person meets it now; worth is medium only because it concerns evidence of what a person highlighted. Found by reading; not run.

Files: packages/library/src/repo/restore.ts (adoptRestoredProject :507; readAnnotations :572-580 checks only that the file parses; :757-760 rewrites the file with new ids and sets `sf.annotationsSha256` to the hash of the rewritten text without comparing the old hash first); tests beside packages/library/src/export/backup.test.ts or restore-governed.test.ts

## s15 · FR-1008 · fr1008-restore-index · low

Point: whole entry

Still there at head 717e0f845: the unlocked branch of the restore writes `indexProject`, then `indexSource` for each source, then the stamping `indexProject`, and never a review row. A rebuild writes them (rebuild.ts:655-662, 724), and the service reads `review_items` for the marks (routes/sources.ts:140). The smallest repair is about two lines in the same unstamped block, before the stamping write: `for (const e of await readReviewEntries(core, st)) await unstamped.indexReviewItem?.(reviewRow(e, core.encrypted(st)))`. A rebuild writes every entry, not only the open ones, so the repair should do the same to be equal to it. The locked branch needs nothing: a rebuild writes no review rows for a locked project either. No word changes and nothing appears in a new place: `restoreBackup` (export/backup.ts:2781) is called by tests only; no route, screen or command reaches it. No R1182/R1183 mark, not in G22/G23, and no commit on any branch names FR-1008. Caution for the ruling, not a block: the records bind it to whoever builds C1 (open-decisions-sources-r1170.md:177) and put it in the late-files plan's step G11 under "For the owner first" (late-files-r1169.md:455), with item 41, FR-1012 and FR-1042. That placing is because a restore has no screen. The repair is the same whatever C1's answer is; if the owner says no to C1, it repairs code that nobody runs. `wip/r1166-restore`, which the plan said to wait for, is joined. Worth low: no data is lost, only index rows that the next rebuild gives, and nobody can meet it today. Test first: restore a backup that holds a review entry, compare the `review_items` rows with those after a rebuild, plain and encrypted with the key present. I ran no test.

Files: packages/library/src/repo/restore.ts (the index block at lines 925-941, after `loadProjectFolder`); packages/library/src/repo/review.ts (`readReviewEntries` :485, `reviewRow` :427); packages/library/src/index/sink.ts (`indexReviewItem` :359, in the per-change view's list `VIEWED` :217); packages/library/src/index/rebuild.ts:655-662, 724 (what a rebuild writes); reader of the rows: apps/library-service/src/routes/sources.ts:134-140

## s16 · FR-1239 · fr1239-index-locked-row · medium

Point: (2), with (1) and (3)

Tests only, so free; but the candidate's reason for 'private data' does not hold as stated. The row that was not marked is the project's row (main.projects.locked, written by indexProject only at a create, a restore and a rebuild; no lock rewrites it). Link capture's filter 'locked = 0' reads the view v_sources, whose mark comes from the sources' rows and the in-memory table that a lock drops, not from the project's row. By a text search the product reads only folder and encrypted from the projects table (sink.ts :137, :249), so the stale column most likely feeds nothing. The trace test settles that cheaply. (1) and (3) are tightenings of existing tests, no word. Medium, not high, for that reason.

Files: packages/library/src/index/db.ts (indexProject :855-860, the view v_sources :463-470); packages/library/src/index/sink.ts (:328-337); packages/library/src/index/rebuild.ts (:635); packages/library/src/capture/link-capture.ts (indexCurrent :369-379); tests in packages/library/src/index/fr913-fr916-stamps.test.ts

## s17 · FR-1220 · fr1220-index-tests · high

Point: (8) and (12)

Both repairs are joined (R1182) and the entry records the planted faults that pass. Tests only, no word. G22 (6) and G23 (2) are about the rebuild and its notice, not these tests. The zeroing of an unreadable index's log is what keeps an encrypted project's indexed text off the disk, so a fault that holds the database file or the -shm as well should turn a test red: high. Not rerun by me; taken from the entry. The 'test through the whole service' in (8) is the larger half and could be left out.

Files: packages/library/src/index/fr833-index-log.test.ts; packages/library/src/index/fr1108-locked-after-unlocked.test.ts; packages/library/src/index/fr913-fr916-stamps.test.ts; product read only: packages/library/src/index/rebuild.ts, sink.ts

## s18 · FR-820 · fr820-schedules-read-tests · medium

Point: (5) the schedules file's strict read: the platform check and the `paused` check have no test of their own

Confirmed by reading at head. `readBody` (packages/library/src/repo/schedules.ts :99-125) refuses an entry whose platform is outside PLATFORMS and one whose `paused` is not a boolean, but the table of the test "the read is strict" (schedules.test.ts :455-498) has 22 cases and none of these two; the older test at :321-333 covers only a broken body. No other check would catch them (`writtenAs` looks only at options, lastAttempt, lastOutcome), so removing either check fails no test today. The lock check (third part of point 5) is tested at :258 and is left out. Smallest repair: two to four rows in that table (platform "facebook", platform missing, paused "no", paused missing); the table already asserts the fixed refusal and that a set on top leaves the file byte-identical. A restore-level case is optional: restore.test.ts :276 already proves that any file the read refuses is kept byte for byte through `pausedSchedulesText`. Tests only, no product line, no sentence. The open-decisions file names FR-820 only at C1 (a restore screen, point 2 of the entry); point (5) does not depend on it. No R1182/R1183 mark on the entry, not in G22/G23. Do not build point (4): it would make the existing refusal appear for files read today. Not run, read only.

Files: packages/library/src/repo/schedules.test.ts (test "the read is strict", :455-498); checks under test: readBody in packages/library/src/repo/schedules.ts :113-114

## s19 · FR-1110 · fr1110-quiesce-test · medium

Point: whole entry (confirming test only)

Still open and unconfirmed; no test at head asks a move at varied moments right after a pause is asked. Test only, no word. By reading the code I could not find the fault: quiesce (apps/library-service/src/state.ts:1792-1843) calls suspendBatches (:1765), which awaits handle.suspend(); that returns the run's `done` promise (packages/library/src/import/bulk/run.ts:1119-1128), so a batch counts as not stuck only once its run has ended (paused or finished) or it has left s.batches; otherwise the move is refused with the existing sentence. The existing tests hold imports at rest first (importsParked, server.test.ts:1466) or use one timing (server.test.ts:2038, 60 PDFs + move), so the instant between holdBatch's pause() and the saved 'paused' record is never met by a move. A bounded repeated test is sound if it asserts on outcome (move refused with one of the two existing sentences, or done with every source in once and the audit log verifying at the new place), not on 'no write after the move's start', which no test can observe without a new seam in product code. Cautions: put it in its own file (server.test.ts is already long and slow), keep the number of runs small, and report a failure instead of repairing it. Expected yield is low: the two logs most likely came from a helper in the middle of an edit.

Files: apps/library-service/src/state.ts (quiesce, suspendBatches); packages/library/src/import/bulk/run.ts (handle().suspend); new test file beside apps/library-service/src/server.test.ts using its holdBatch pattern (lines 1441-1474, 2757-2785, 3112-3137)

## s20 · FR-1223 · fr1223-attach-tests · medium

Point: (10) and (11)

Tests only; the attach's answers stay as pinned. G22 (10) asks about the changed sentence of point (7), which these tests do not touch, but the new tests must not pin the (7) answer more firmly than today, since the owner may still say no to it. The fallback decides which file a dropped path really is, so medium. Planted faults taken from the entry, not rerun.

Files: packages/library/src/import/attach.ts and attach.test.ts; the Zotero undo's test of FR-1211 (3) in packages/library/src

## s21 · FR-993 · fr993-memory-guard-tests · low

Point: the three places outside the memory guard (tests only)

The pattern is still in the code: in all three places "no error" counts as a whole answer and nothing checks that the output is complete. By reading, an EMPTY answer is harmless in each: (a) location.ts: an empty mount list gives `mountsKnown: false` (line 227), so the place counts as uncertain; on Windows an empty `wmic` answer does not fall through to PowerShell, but the result is the same. (b) watch-local.ts: `completed: true` with empty output sets no flag and each path stays unknown. (c) disk.ts: no `VolumeName` gives null. Correction to the candidate: (b) is ALREADY held by a test, watch-local.test.ts:106-110 ("no answer for the inode is unknown, even with all the blocks", `stdout: ""`, `completed: true`), so only two tests are missing. (c) is one more line with the existing `fakeExecFile` in disk.test.ts (`{ stdout: "" }`, no error, expect null). (a) has no seam: `run` and `probeMounts` are private and `defaultLocationEnv` takes no argument, so a test must either mock `node:child_process` or get a small injected runner; the second is a change to product code, without a word, and still free. Tests only, so no word and no place of a word changes; no R1182/R1183 mark, not in G22/G23, no question in parts A to G; FR-904's own place is not touched. Limit to state in the entry when it is closed: these tests hold the empty answer only. An answer cut off half-way (a mount list or `stat` output that ends early with no error) would still be taken as whole: location.ts could then miss a removable or network drive and call the place certain; watch-local.ts stays safe, because a path with no line is unknown. That case is not confirmed and not covered by this proposal. Worth low: never seen, limits of 2 to 15 seconds, and the empty case already fails safe. I ran no test.

Files: packages/library/src/location.ts:184-188 (`run`), 201-220 (`probeMounts`), 223-228 (`defaultLocationEnv`); packages/library/src/capture/disk.ts:29-45 (`diskName`); packages/library/src/import/watch-local.ts:87-99 (`realRunner`), 205-228 (`askGroups`); tests: packages/library/src/import/watch-local.test.ts:106-110, packages/library/src/capture/disk.test.ts:55-75, packages/library/src/move.test.ts:282-324

## s22 · FR-1241 · fr1241-symlink-tests · low

Point: (4), with (2)

Still as listed: move.test.ts has 16 symlink calls and only the two FR-1143 tests carry the Windows guard. Test files only. Nothing runs these tests on Windows today, so the guards buy nothing until that exists: low. The test for the second belt at find-browser.ts :295 (a lock after the last piece) concerns a file of a locked project and is the better half; loosening the sign-in window's test is also test-only.

Files: packages/library/src/move.test.ts (16 symlink calls; guards for Windows only at :2724 and :2771); apps/library-service/src/routes/find-browser.ts (:295); apps/library-service/src/fr1014-find-lock.test.ts

## s23 · FR-632 · fr632-press-settled · low

Point: `pressByMouseNearTop` judges the page settled by looking twice, not by the last scroll event as `e2e/press.ts` does

Confirmed at head: `pressByMouseNearTop` (e2e/review-queue.spec.ts :306-330) polls the bounding box at intervals of SCROLL_SETTLE_MS + 100 until two looks agree and never reads the page's last scroll event, while `pressByMouse` (e2e/press.ts :19-45) installs a capture-phase scroll listener (`__aoLastScroll`) and also requires the last scroll to be more than SCROLL_SETTLE_MS + 50 behind. Its own comment (:301-303) still describes the two-looks rule. Used twice (:346-347). Smallest repair: let the helper share press.ts's settle step (export the wait from press.ts, or give `pressByMouse` an optional offset from the top edge) and correct the comment. End-to-end test code only; no product code, no sentence on a screen; group D with no owner question; no R1182/R1183 mark; not in G22/G23. It only makes a test steadier under load, so the worth is low. Runs only where the Chromium end-to-end suite runs.

Files: e2e/review-queue.spec.ts (`pressByMouseNearTop` :301-330), e2e/press.ts (`pressByMouse`, SCROLL_SETTLE_MS, REST_TIMEOUT)

## s24 · FR-888 · fr888-smoke-model · low

Point: whole entry: `ensure_model` in the packaged program's smoke test looks only for model.bin

Still there: services/media-worker/packaging/smoke_test.py :1127-1145 checks `(Path(path) / "model.bin").is_file()` only, while the worker (ao_worker/transcribe.py :134-143) refuses a folder that lacks any file of `toolpins.MODEL_PINS[name][1]`. No FR-888 tag, no R1182/R1183 mark, no owner question. It is the build's own test: no product code, nothing a person of the app reads; reuse the two existing result lines of `ensure_model` so that even the build log's words stay. Sound and small: `ao_worker/toolpins.py` imports only the standard library, and smoke_test.py does not import `ao_worker` today, so load the list by file path (as tests/test_no_telemetry.py :573 loads smoke_test.py) and not through the package, whose `__init__` sets switches. When a file is missing and downloads are allowed, the second `download_model` call completes the folder. A unit test with a stand-in for `download_model` and a folder that holds model.bin only needs no network. Worth low: unlikely, a build machine only, nothing sent anywhere.

Files: services/media-worker/packaging/smoke_test.py (ensure_model :1127); services/media-worker/ao_worker/toolpins.py (MODEL_PINS); services/media-worker/ao_worker/transcribe.py (:134-143, the list to match); new test in services/media-worker/tests/

## s25 · FR-1224 · fr1224-service-tests · medium

Point: (2), with (6) and (7)

Confirmed: the spawns at server.test.ts :1374 and main.test.ts :52 hand main.ts an environment without AO_SECRETS=memory (a text search finds the switch only in citation-drain.test.ts and zotero-test-switches.test.ts among the unit tests). Adding the variable to five test environments changes test files only. It protects the developer's own password store, not a user's data, so medium. (6) and (7) are a bound and an assertion in tests; free, low. One care: the switch is honoured only under NODE_ENV=test, so each spawn must carry that too or the service refuses to start (startup-token.ts :282).

Files: apps/library-service/src/main.test.ts (:52, baseEnv), open-library.test.ts (about :803), server.test.ts (:1374-1378), source-stops.test.ts (:832, :857); the switch: packages/library/src/secrets.ts (:99-104, AO_SECRETS=memory under NODE_ENV=test); example of a test that passes it: citation-drain.test.ts :35

## s26 · FR-1246 · fr1246-guard-tests-2 · medium

Point: (1)

The four guard tests are joined (a4640e3e9, b648a0e2b); the rest named in the entry have none, and the guards are in the code as listed. Tests only. Two cautions: the id-against-folder guard at state.ts :981 is partly held already by the 'moved library' case at fr1198-capture-routes.test.ts :461, so check with a planted fault before writing a new test; and the line numbers in the UI files have drifted (Capture.tsx :544 is inside leaveLibrary now). Medium: the guards keep a request from writing into the wrong library, but each is a second belt.

Files: apps/library-service/src/state.ts (:981), routes/capture.ts (:254); packages/ui/src/screens/Capture.tsx (leaveLibrary, about :389-391 and :540-546), Library.tsx (:408), the governance route file; tests: apps/library-service/src/fr1198-capture-routes.test.ts, records.test.ts, packages/ui/src/screens/Library.oneLibrary.test.tsx

## s27 · FR-1221 · fr1221-rules-move-tests · medium

Point: (2), (6), (7)

Tests only on joined repairs; no word. Points (1) and (8) wait under G22 (9) and G22 (5), and (3) to (5) change what shows; the candidate leaves them out rightly. Two parts are harder than 'a test': the check at the recheck loop's top 'cannot be reached today', so no test can hold it without a seam (leave it); and a move test with a freely running import can become timing-dependent, as FR-1239 (5) already warns. Not rerun by me.

Files: apps/library-service/src (the rules, recheck and move tests of R1182; state.ts for the recheck); packages/library/src/move.test.ts

## s28 · FR-687 · fr687-onsend-test · low

Point: Move library: the `onSend` refusal path has no test

Confirmed missing by reading, more firmly than the first scout had it. The route's `onSend` hook (apps/library-service/src/routes/libraries.ts :296-307) records a refusal answered before the handler ran. The only refusal of that kind that carries an attempt is the global preHandler's 409 while another move runs (apps/library-service/src/server.ts :399-400). The tests that read `failed` with an attempt (server.test.ts :4826-4850 and :4869-4895, transcription-jobs.test.ts :1515-1527, move-finish.test.ts :179, :956, :993) all go through the handler's own catch (:318), not `onSend`. The one test of a second move while one runs (transcription-jobs.test.ts :1457-1478) sends no attempt and does not read move/status, so taking the hook out fails nothing I found. Smallest repair, tests only: hold a first move (attempt a-1) in `beforeExecuteMove`, send a second with attempt a-2, expect the 409 with its existing sentence and move/status `failed` = { newRoot, attempt: "a-2", error CONFLICT } while `running` is still true; and a request whose body cannot be read (`askedFor` gives nothing) must leave an earlier kept failure as it was. The builder should first remove the hook and see the new test fail. No product line and no sentence changes; no part A to G question names FR-687; no R1182/R1183 mark. One caution: if the new test shows that the refused second request's record harms the first, running move's status (the record is made while a-1 still runs), that is a new finding to list, not to mend silently. The entry's other two points (mark ending early; over-long attempt id dropped at :277) stay as they are. Not run, read only.

Files: apps/library-service/src/server.test.ts (beside the R399 tests about :4852-4895); code under test: apps/library-service/src/routes/libraries.ts (`onSend` :296-307, `recordRefusal` :281-284, `askedFor` :274-279) and apps/library-service/src/server.ts (preHandler :394-405)

## s29 · FR-1240 · fr1240-cli-alone-2 · low

Point: (1) and (4)

Test files only. The case at cli.test.ts :215 still reads a conflict planted by an earlier case, so it fails alone. FR-880 (4bb62239a) repaired only the transcribe case. No person meets these; low. Whether page-text-pool's blind spot hangs or fails plainly 'was not tried', so the first step is to try it.

Files: apps/cli/src/cli.test.ts (:215, :240, :284); apps/library-service/src/page-capture-routes.test.ts; page-text-pool.test.ts; the pasted-page browser scenario under e2e

## s30 · FR-1109 · fr1109-late-banner-test · medium

Point: addition of 25 December (R1172): the sentence about changes recorded late

Still so at head: packages/ui/src/components/StatusBanner.test.tsx:130 holds 'audit-recorded-late' by the pattern /recorded in the audit log of Dissertation now.*marked as recorded late/ only, and no other test or e2e file contains the sentence (grep for 'could not be recorded at the time' finds the product line StatusBanner.tsx:188 alone). The product text equals the owner's sentence of A3 (a) (open-decisions line 173, LEDGER line 6364): 'Changes to {project} that could not be recorded at the time were recorded in the audit log of {project} now. They are marked as recorded late.' A word-for-word assertion (anchored ^...$, as the backup-failed row at line 117 does, or toBe as at lines 322/331) is a test only, changes no word and no place, and touches no open question (A3 is answered). A changed first half of an approved sentence about the audit log would pass every test today.

Files: packages/ui/src/components/StatusBanner.test.tsx:130; packages/ui/src/components/StatusBanner.tsx:188

## s31 · FR-852 · fr852-lock-learned · low

Point: the point left open by R933: a lock learned another way than the button is not counted and sends no read of the running transcriptions

Still there. In packages/ui/src/screens/Library.tsx `markLocked` (:443-456) touches neither `lockEpoch` nor `readTranscriptions`; `lockEpoch` goes up only in the button's handler (:1142) and the read is sent only after the button's lock succeeds (:1159). `markLocked` is also reached from `fail` (:474), the recheck (`onLocked: markLocked` :492) and three child screens (:1175, :1253, :1620). R1179 took only points (6) and FR-847 (7). No word changes: the line is the fixed label `JOB_LABELS.transcription` with two numbers. I count it free on two grounds: R933 named this very mend, and the sister fault FR-884 (a late list showing a locked project's controls) was repaired the same way without a question (`locksLearned`, same file). It is NOT G23 (3), which is the project list's order with names and badges. One doubt the coordinator should weigh: the repair makes an existing line go, or come, a moment earlier in a rare order, which is the kind G23 (3) put to the owner; if that reading is applied here, it becomes a 'listed so you know' line, not a question. Three points for the builder. `markLocked` is defined before `readTranscriptions`, so it must go through `readTranscriptionsRef`. The button calls `markLocked` and then raises the epoch itself; do not count twice in a way that breaks `pressed === lockEpoch.current` (:1153). And the entry's wanted test 'a lock that fails marks and counts nothing' is older than FR-828 point 4: at head the press marks at once and a failed lock follows the service's list, so the test must be worded for that. A read sent at the press can still list the job (the service answers up to 2 s later); the read after success at :1159 must stay.

Files: packages/ui/src/screens/Library.tsx (markLocked :443, fail :470, readTranscriptions :521-546, the Lock project handler :1134-1160); packages/ui/src/screens/Library test file for the jobs line

## s32 · FR-995 · fr995-reader-title · low

Point: (3)

Still there at head: all three headings are `<h1 id="ao-reader-title">{title ? <UserText>{title}</UserText> : "Reader"}</h1>`, and `UserText` renders a `span dir="auto"`, so the heading block stays left-to-right and a Hebrew or Arabic title starts at the left. No branch holds a repair (searched all refs; no commit names FR-995). Smallest repair: `dir={title ? "auto" : undefined}` on the h1 itself in the three places (the id stays for `aria-labelledby`), or an `id` prop on `UserText` and `as="h1"`. Only an attribute changes; no word is added, removed or changed, and the title stays in the same heading of the same screen. Not under G22/G23, no R1182/R1183 mark, no question in parts A to G. One finding for the records: the owner's file already tells the owner this is done. /home/user/wt/work/docs/review/open-decisions-2026-12-25.md:898, under "Built without a question", says "A title in Arabic or Hebrew starts at the right in the reader." The code does not do that yet, so the repair makes the records true; it also shows that the owner was told and that it was counted as free. Worth low: it is a matter of looks, for people with right-to-left titles only, though they meet it at every opening of the reader. Test: render the route with a Hebrew title and check the h1's `dir` in all three states (ended, locating, open); the fallback "Reader" has no `dir`.

Files: packages/ui/src/routes/reader.tsx:466, 476, 484-486 (the three `<h1 id="ao-reader-title">`); packages/ui/src/components/UserText.tsx:18-24 (`UserText` takes no `id` today); model: packages/ui/src/screens/Library.tsx:1125

## s33 · FR-1207 · fr1207-carry-over · low

Point: (6)

Confirmed by reading: the new number is made at :1156 and the list is copied at :1162; if addPendingOldCopy (:1166) or addKnownPath throws, nothing removes `store[to]`, and a second try makes another new number. No screen reads a list under a number no library has, so removing it changes no word and no place of a word. No mark, no owner question. Three limits the builder must know. (1) The number is written to the journal only at :1191, after the carry, so a crash between :1162 and :1191 leaves a copy nobody can find again; a repair by catching the thrown error covers the give-up but not the crash. Covering the crash means writing the number down before the carry, which is a change in the split's crash order and is larger than small. (2) The removal must not write when the store reads as damaged: writeStore with `damaged` sets the list aside and raises the notice `approved-folders-list-set-aside`, which is a sentence on the status banner (StatusBanner.tsx:78); a removal that causes it at a new moment would not be free. (3) Remove only if the list under the new number still equals what was carried. The audit-record carry at :1157 has the same shape; look, but it is the audit log's record of this computer, so treat it as its own step with the full review. Harm today is a few folder paths left in a settings file of this computer; hence low.

Files: packages/library/src/move.ts (:1156 newId, :1157 records.carryOver, :1162 carryApprovedFolders, :1166 addPendingOldCopy, :1191 the id first reaches the journal); packages/library/src/import/approved-folders.ts (carryApprovedFolders :134-150, readStoreStrict, writeStore); packages/library/src/repo/audit-store.ts (carryOver)

## s34 · FR-1207 · fr1207-last-open · low

Point: (4)

Free as tests and a look only: no product code, no word, no mark, not in G22/G23. The look already answers most of the point and should be written into the entry: none of the three files is kept by the library's number. find-screen.json holds checkEverything, projectId, collectionId and no library id; extension-pairings.json holds `{ v, extensions }` with token hashes and origins, nothing of a library; last-library.json holds one library id. So nothing needs carrying as FR-1134 carried the folders. What is left to pin: after a split the old number goes with the moved half, so at the next start the app reopens the moved half or the half that stays depending on whether the open after the split rewrote last-library.json (state.ts:1218); and Find's remembered projectId can name a project that is now in the other library. No test joins a split with either file (open-library.test.ts and main.test.ts test last-library without a split). Low: nothing is lost, and any repair of which library opens or which project is preselected changes what a screen shows and is not free. Not run.

Files: packages/library/src/registry.ts (rememberLastOpenLibrary :282, lastOpenLibrary :288); apps/library-service/src/state.ts:1218; apps/library-service/src/find-screen.ts (FIND_SCREEN_KEYS :11, readFindScreen); apps/library-service/src/auth.ts:89 (PAIRINGS_FILE); tests beside apps/library-service/src/open-library.test.ts and find-routes.test.ts

## s35 · FR-1236 · fr1236-compare-tests · medium

Point: (4)

Tests only (the comparison file was added by 3c342601b with the repair). Adding tie-making names to the committed random comparison against the old matcher changes no output. Privacy code that replaces names by codes, and R1089 wanted two reviewers, so the stronger committed test is worth having; the second reviewer already ran 171,456 tie cases without a difference, so no fault is expected: medium. The relative cost test is a judgement: old against new on one machine is steadier but slower, since the old code takes seconds in the bad case.

Files: packages/core/src/participant-names.compare.test.ts; product read only: packages/core/src/participant-names.ts

## s36 · FR-013 · fr013-schema-tests · low

Point: whole bullet (list line 27): the schema tests still missing (derivation, Tag.scope)

Partly open, confirmed by reading. In packages/core/src no test file contains `derivation`, and no model test names `Tag` or `scope` (scope appears only in governance/engine.test.ts and merge.test.ts, for another thing). Already covered and so not part of the remaining point: linked (model.test.ts:199-203), availability (118-127, 145), sha256 (108), SourceDraft (verify/verify.test.ts), and 'threshold' in the sense of the schema: ImportOptions.autoAcceptThreshold's default is asserted at model.test.ts:350; only its bounds (min 0, max 1, import-batch.ts:39) are untested, which could be added in the same test. `derivation` is exercised indirectly by about ten library tests (transcription-jobs, transcript-store, project-export and others), so the missing piece is only a direct schema test: required fields, optional model, params as a record (which since R1183 carries the job id), and Tag.scope accepting 'workspace' or an Id and refusing other strings. Free: test files only, no product code, no sentence; the open-decisions file does not mention FR-013; no R1182/R1183 mark on the list line. Low worth: the triage put it in group D ('schema details with no path a real file takes'), and such tests would only pin the present behaviour, not confirm a fault.

Files: packages/core/src/model/model.test.ts (to add to); schemas under test: packages/core/src/model/asset.ts:42-52 (Asset.derivation), packages/core/src/model/collection.ts:15 (Tag.scope)

## Records only (no step)

FR-865, FR-876, FR-877, FR-896, FR-921, FR-931, FR-939, FR-946, FR-947: records only: the list entries still read not built / not repaired / not started although the code at head carries the repair

The nine repairs are in the code at head; what is open is the missing closing line under each entry (list lines 1015, 1045, 1047, 1095, 1231, 1295-1299, 1333, 1365-1367, 1371 carry none). A change to the records only. Checked by reading: FR-865 `syncRecord` counts refusals over all lines (packages/library/src/import/bulk/run.ts :1285-1299; test bulk.test.ts :1505). FR-876 `DENO_NO_UPDATE_CHECK` is in `OFF_SWITCHES` (services/media-worker/ao_worker/jobs.py :46), closed with FR-875 at b2d65c7 (R990). FR-877 the library gets no path and no protocol (ao_worker/sound.py :52-54; tests/test_sound.py :569). FR-896 repaired under the full process at 8137fce4 (R1091), not only probed (worker-client.ts :595, index/rebuild.ts :483 and :570, index/rebuild-job-rows.test.ts). FR-921 the save limit is 1 s (apps/library-service/src/pairing-status.test.ts :337, :361). FR-931 the Zotero RDF row has its own limit 5.5 with the ten runs in the comment (packages/library/src/import/refman.test.ts :1153-1157; html-strip.test.ts :248). FR-939 `recoverOutcomes` from the run's journal (apps/library-service/src/profile-checks.ts :26, downloads.ts :527; packages/library/src/job-journal.ts :137-142, repo/schedules.ts :433). FR-946 registered work (apps/library-service/src/downloads.ts :481; downloads-routes.test.ts :1232-1314). FR-947 the plan looks in a write turn (packages/library/src/move.ts :178, :449; apps/library-service/src/state.ts :418, :3327). Three closing lines must keep what stays open, so they do not say more than is true: FR-876's wanted look on a Mac at whether deno checks at all was never made; FR-877's wanted proof by a watched run was replaced by construction; FR-939's recovered outcome comes without the profile's flags (profile-checks.ts :26). FR-896 was red on GitHub once (#520, R1092); the line should name the commit that made it green. I ran nothing; the ruling numbers for FR-865, FR-921, FR-931 (second half), FR-939, FR-946 and FR-947 are not in the index under those FR numbers and must be looked up in LEDGER.md before the lines are written.
