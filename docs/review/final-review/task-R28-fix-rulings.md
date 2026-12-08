# Round 28, FULL-process branches: the coordinator's rulings on the four adversarial reviews

Written 8 December 2026 (UTC) by the coordinating agent. Each part is read together with that branch's review
(`.superpowers/sdd/PLAN/task-R28-<key>-review.md`), its design (`docs/review/final-review/design-<key>.md`) and the
first rulings (`.superpowers/sdd/PLAN/task-R28-rulings.md`). Finding ids are the review's own.

Rules for every part:

- A finding ruled "test" is mended by test code only. If such a test cannot be made to pass without a product change,
  STOP on that finding, leave the product as it is, and report what the test showed.
- A finding ruled "product" is mended in a commit of its own, with the test that fails without it in the same commit.
  Tests-only work goes into one or more commits that touch no product file.
- Every new test is seen to FAIL under the mutation named for it (apply the mutation by hand, run the one file, undo
  it; `git diff` clean afterwards) and the report says so, test by test.
- Nothing is built that is not ruled here. Anything else that is noticed is reported, not mended.
- A STOP is a good outcome, not a failure: say exactly what was seen.

---

## Part 1 — FR825P4 (`fr-825`, branch `fr-825-transcript-memory`, head 4d157b3)

Verdict READY WITH FIXES, no product finding. All of it is tests.

- **F1 — taken (Q1 a).** One tests-only commit: a plain project's transcription, and a job of an encrypted project
  that is not a transcription, each answered `done` with an empty output, resolve with `files: []` and are recorded
  done (the reviewer's probe, cases 1 and 2). Must fail under the review's mutation O5 (the FAILED guard N4 applied to
  every job).
- **F2 — (b).** A variant of P2 on `JobManager(cancel_after_return=False)`, so that the handler's own order is pinned;
  it must fail under M3. If the Python seam does not allow it in under about 40 lines of test, STOP on F2 and say so;
  the design's section F is then corrected on paper by the coordinator.
- **F3 — (a).** Test 28 asserts mode 0600 of each sealed file (skipped on Windows, as the other mode tests are). The
  zeroing (`plain.fill(0)`) and the lone delete of `state.result.texts` stay untested; the coordinator names them on the
  FR-825 entry.
- **F4.** Make test 32's walk deterministic at a seam that is already there (await the walk inside the lock's own
  listener or hook). If there is none, drop the racy `atLock` assertion, keep the rest, and say which was done.
- **Q3 — (a).** `repo/lock-mid-read.test.ts` is run once, alone, at the join's whole verification. Not in this round.

## Part 2 — FR833 (`fr-821`, branch `fr-833-index-log`, head 00db0a4)

Verdict READY WITH FIXES. One product finding.

- **F-1 — taken (Q1 a), PRODUCT, own commit.** Under `wait: false` the whole scrub runs with `busy_timeout = 0`: both
  journal-mode switches and the TRUNCATE fallback; the earlier value is restored in a `finally`. With it an L8 variant
  that starts in the B6 state (rollback mode, an outside reader inside a read) and shows that a tick returns without
  waiting the busy handler's second (bound: well under 500 ms measured with fake or real time as the file's other
  tests do) and that the log is still owed. Nothing else in `scrubLog` changes. If the mend needs a change outside
  `scrubLog` and its direct caller, STOP and report.
- **F-2, F-3, F-4, F-5, F-6 — taken (Q2 a), tests only**, each as the review suggests: the one-timer guard in `owe()`
  (`vi.getTimerCount()` 1 while pending, 0 after `close()`); `busy_timeout` reads 1000 after each tick (F-3 may share
  the F-1 commit when it is the same test); `shredIndexFile`'s re-check of the name after the overwrite, with a
  person's file renamed onto the name at the second `lstat` (the person's file keeps its bytes — this one guards a
  person's file and comes first); H4 asserts that no handle on `library.sqlite` was opened while it has two names;
  `reopen()` owes when its open scrub is busy and the retry clears it.
- **F-7 — taken.** Rename the test at `destroyed-text-files.test.ts:195` to speak of a read descriptor held on
  `library.sqlite`.
- **F-8 — taken in part.** ONE cross-process test of the press point: a child process (Node, `better-sqlite3`, started
  with `child_process`) holds a connection or a read on the index while the parent runs the scrub; assert what the
  design says for that case (refused at once as busy, log owed; after the child ends, the retry empties the log). The
  parent never opens the live database or its `-shm` by name while its own connections are open. The existing
  in-process tests stay as they are; the report names which of them read the live files by name while connections are
  open (accepted as test-only, R-5 is a rule for product code). If the child cannot be started inside the package's
  test time-out, STOP on F-8.
- **F-9 — noted, nothing built.**
- **Q3 — (a).** The 300 ms of ruling Q5 covers the write and its sync; no list entry.
- **Q4 — (a).** Not built. The coordinator lists FR-866 (the log of an index kept aside as unreadable is unlinked,
  not zeroed, by SQLite's own close) and adds a note to FR-833 for the swap's removal.

## Part 3 — FR837R892 (`kg-22`, branch `fr-837-overwrite-retry`, head 2f9b255)

Verdict READY WITH FIXES. One product finding.

- **M1 — taken (Q1 a), PRODUCT, own commit.** `endAtLock` acts while the entry is not settled, also when a close has
  already made it `over`: when the identity holds, the folder is removed synchronously, then the entry settles. The
  reviewer's probe, turned round, is its test (a lock after the library's close has begun leaves nothing plain at the
  set-aside path). Only `endAtLock`'s guard changes. If the mend needs a change to `endAtClose`, `settle` or the
  `Ends` wiring, STOP and report.
- **I1 to I6 — taken (Q4 a), tests only**, each as the review suggests and each seen to fail under its mutation:
  `endAtLock`'s identity check; `removeBounded`'s identity check (two tests: swapped during the fifth try, swapped
  before a close's drain); `moveOut`'s identity check; `shredPath` with `carryOn` ends the walk at a swapped folder
  (outside files untouched); the wiring of `closed()` in `retention.ts`; the empty file that `settle` puts back.
- **M2 — taken.** R8a waits until `held()` is `[]` or the place is no longer a folder before its stat; and O6 gets a
  real assertion (the rename fails at the hand-over and works at the next try).
- **M3 — taken if simple.** A larger first delay for the E file through the seam the file already uses; if it needs a
  new product seam, leave it and say so.
- **M4 — taken in part.** R6c's assertion as the design wrote it (`finish` runs exactly once), with a spy on a seam
  that is already there. The equivalent mutants are accepted; the report names them.
- **M5 — taken.** The unit test for deviation 4 (the set-aside folder removed before the first try: the name leaves
  `activeTemp`).
- **M6 — noted, nothing built.**
- **Q2 — (a).** The coordinator notes it on the FR-837 entry. **Q3 — (a).** It is FR-828's window (Part 3 Q7).

## Part 4 — FR831-856 (`kg-1b`, branch `fr-831-856-bulk`, head 2f5f272)

Verdict READY WITH FIXES, one Critical finding (F-1), introduced by commit 2f5f272, which the coordinator had added to
this branch against the design judge's advice (first rulings, Part 4 Q4 b). Nothing is exposed by it.

What F-1 is, in the code: `Run.cleanup()` removes the work folder with an asynchronous `fsp.rm`. Since 2f5f272 the
lock listener is still on during that removal. A lock in the middle runs `cleanupAtLock`: `holdPlace` removes the
folder synchronously, writes the empty file and holds the name. The removal already under way then deletes the empty
file, and nothing releases the name. The dry scan's end has the line the real run lacks
(`if (cutAtLock && heldTemp.has(name) && !unpackingInFlight(name)) releasePlace(dir);`, design C.1.6d).

- **F-1 — (a), PRODUCT, commit A (own commit).** The real run's end gets the order the dry scan's end already has:
  the removal, then the listener off, then the check. One private helper on `Run`, called at BOTH places where
  `await this.cleanup()` is followed by the removal of the `cleanupAtLock` listener (the suspended end and the ordinary
  end), directly AFTER the listener's removal, so that no lock can run between the check and the listener going off:
  if the lock cut this run (`this.cutAtLock`), the name is held (`heldTemp.has(this.workName)`) and no unpacking into
  the name is in flight, `releasePlace(dir)`. Nothing else; `cleanup()` itself is not changed. Its test is the
  reviewer's probe PR1 (source in the review's scratch file named there): after a lock during cleanup's own removal,
  nothing is at the path and the name is not held. It fails at 2f5f272.
- **Q4 — probe first, then commit B only if the probe shows it.** The case: an unpacking into the name is still in
  flight (a cancel left it), and a lock lands during cleanup's removal. Probe (a test that is kept): after `cleanup()`
  has ended, is an empty file at the path? If the probe shows that the empty file is GONE while the name is held (so a
  late `mkdir -p` could land): commit B, PRODUCT, own commit: in that same helper, when an unpacking IS in flight and
  no regular file is at the path (nothing, or a folder), `holdPlace(dir)` (it removes a folder synchronously and puts
  the empty file back); an empty file that is there is left as it is. The same line at the dry scan's end (`run.ts`,
  the line quoted above) gets the same arm in commit B, with its own probe. The probe then shows: the place is an
  empty file after `cleanup()`, and when the unpacking answers the place is released and nothing plain is left.
  If the in-flight state cannot be reached through a seam the tests already have, there is NO commit B: report it; the
  coordinator lists it.
- **Bound for F-1 and Q4.** Commits A and B may add: the one private helper on `Run`, its two calls, and (commit B
  only) the same arm at the dry scan's end. `cleanup()`, `cleanupAtLock`, `ensureWorkDir` and `tmp-registry.ts` are not
  changed. The tests of H2, H3 and H4 (commits 32fb86f, 0b72730, 2f5f272) and `fr825-bulk-lock.test.ts` stay unchanged
  and green. If either does not hold, STOP: no product change is committed, and the report says what was seen. The
  coordinator then rules between keeping 2f5f272 with a list entry and taking it out.
- **F-2, F-3, F-4 — taken (Q2 a), tests only:** R1 'first' in which q2 carries q1's DOI (q2 stored once, with its own
  created or needs-review line, not a duplicate; fails under F15); the group-store twin of R2K through
  `hooks.groupThrows` giving a `KeyWipedError` (the batch ends failed with the lock's note, the group gets no line, no
  group-store-failed debug line; fails under F17); P4's suspended twin (the reviewer's PR2; fails under O4). After
  commit A, PR2's last assertions are those of PR1 (nothing at the path, name not held).
- **F-5 — optional, tests only.** Widen R6 to the whole `.tmp`, and reach `BatchSuspendedError` through `h.suspend()`
  during the merge's change, each only if it takes a few lines with the seams that are there; otherwise left, and said.
- **F-6 / Q3 — (b), no product change.** One probe test, kept: a lock between `ensureWorkDir`'s removal and its
  `mkdir`, so that the `mkdir` fails under the lock's empty file. The test pins what the batch's end note and state
  are today. If the note is not the lock's, the test asserts today's behaviour with a comment that names the list
  entry, and the report says so; the coordinator lists it with FR-831. If no seam reaches it, say so; nothing is built.

---

## What the second look is asked (for every part)

A fresh reviewer, who has not seen this branch: read these rulings, the review and the fix report; read the fix
round's diff (`git diff <head above>..HEAD`); for every product commit, try to break it (own probes, own mutations:
remove the mend, see a test fail; look for an interleaving the mend opens); for every test ruled here, check that it
fails under its mutation; run the changed test files. Verdict READY, READY WITH FIXES (tests only) or NOT READY (a
product fault), with questions for the coordinator. Nothing is mended by the second look.
