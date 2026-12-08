# Round 28: the coordinator's rulings on the designs (8 December 2026)

This paper is written in two steps. Part 0 was ruled BEFORE the designs came back (it does not depend on
them). Parts 1 to 4 answer each design's "QUESTIONS FOR THE COORDINATOR" and are added when the workflow
`round-28-designs` (run `wf_7da3b8af-d58`) has ended.

## Part 0. The lock's rule for a job's working copy (FR-828, the point added by Ruling R882) — ruled ahead

The point: a lock removes a running job's working copy by unlinking it, without overwriting it, because the
lock must answer within its bound (2 seconds). If the file is destroyed right after, that one copy was
unlinked and never overwritten, while the certificate speaks of overwriting.

**The rule (for a design in the round after this one; FULL process, it touches the lock and a destruction):**

1. When a lock answers, **no plain copy of the project's material is reachable by a name** in the library's
   folders. That is today's behaviour and stays the lock's promise. The lock's bound stays.
2. The lock may **finish overwriting after it has answered**: it opens the working copy, removes its name,
   answers, and then overwrites the still-open file to its full length and closes it (on macOS and Linux a
   file without a name can still be written through the handle that was opened before). Nothing new is
   readable by a path meanwhile.
3. A **destruction in that project waits** for the lock's outstanding overwrites before it writes its
   certificate, with the same bound and the same failure sentence as its other overwrites (Rulings R892,
   R919): a certificate is not written while a copy it speaks of is known to be un-overwritten.
4. A crash between the answer and the end of the overwrite leaves blocks without a name, as an unlink does
   today. That is accepted and is named in the design's "what this does not cover".
5. Windows cannot remove the name of an open file in the same way: the Windows half is listed with the
   Windows stage, as FR-833's Windows half is.

**What stays listed of FR-828 point 1** ("when the worker never confirms that the job stopped, the
transcription runs again only at the next start") is settled by FR-828 point 4 (each transcription in a
process of its own: ending the process IS the confirmation). It waits for the owner's word on point 4 and is
not designed separately.

FR-828's two leftovers of Rulings R866 and R872 stay listed (harmless; low value).

---

# Parts 1 to 4: the four designs (ruled 8 December 2026, after the workflow `round-28-designs` ended)

The four judged designs are accepted as the designs to build: `design-FR825P4.md`, `design-FR833.md`,
`design-FR837R892.md`, `design-FR831-856.md` (beside this paper). Each builder builds exactly its design, in the
order of its section C, with the tests of its section E written and seen to fail first. Where this paper and a
design differ, this paper wins. No sentence a person sees is added or changed in any of the four.

Rules for all four builders:

- **STOP rule.** If a step of the design turns out not to work as the design says (the engine, SQLite, Node or
  the worker behaves differently), the builder STOPS that part, builds no workaround of its own invention, and
  reports what it saw with the log. A design that rests on a behaviour is only as good as that behaviour.
- **Each added mend in its own commit** where this paper says "its own commit", so that it can be dropped at the
  join without touching the rest.
- The lighter branches of this round (`r28-jobs-line`, `r28-transcript-start`, `r28-small-engine`,
  `r28-small-screens`) are built from the same base and are NOT in the builder's worktree. `r28-small-engine`
  touches `worker-client.ts`, the failures list and the index's search; the coordinator joins them.

## Part 1. `fr-825-transcript-memory` (FR-825 point 4) — design `design-FR825P4.md`

- **Q1: (a)** encrypted projects only (the job holds a key copy).
- **Q2: (a)** the acknowledgement protocol is NOT built here. Listed as **FR-863**.
- **Q3: (a)** a `done` answer that was asked for text and brought neither text nor files ends the job `FAILED`
  (existing code, existing sentence). Never `done` with nothing stored, never pending.
- **Q4: (a)** a worker that writes files although asked for text: published as today (the fallback). Refusing it
  is noted on the FR-825 entry for when every stand-in has the in-memory mode.
- **Q5: (a)** the second store after a crash between the store's commit and the `done` line is NOT mended here.
  Listed as **FR-864**.
- **Q6: (a)** the service-level stand-in's in-memory mode is opt-in (`textInMemory`, default off).
- **Q7: (a)** the coordinator appends the dated correcting sentence to FR-825 (paper only; not the builder's).
- **Added by the coordinator (R-1).** Before any product code: read `services/media-worker/ao_worker/jobs.py`
  and `app.py` for every place where a finished job's `result` is logged, written to a file, or put into an
  error text. If there is one that would carry `texts`, STOP and report. If there is none, say so in the report
  with the lines read, and add one worker test: after a `returnText` job, the worker's captured log output and
  every file under the job's `out/` and work folder hold no word of the transcript.
- **Added (R-2).** The worker's own tests: read `services/media-worker/README.md` (the part on the virtual
  environment and `pnpm test:py`). If the virtual environment is absent in the worktree, make it as the README
  says (it needs the network; check `df -h /home/user` first and STOP under 3 GB free). Run only the test files
  you add or change, with `-m "not slow"` (the slow tests download a speech model). If the environment cannot be
  made, write the worker tests all the same, say so plainly, and go on with the engine side.

## Part 2. `fr-833-index-log` (FR-833) — design `design-FR833.md`

- **Q1: (b)** the link-count rule also binds the overwrites through a held handle (`openToOverwrite` refuses a
  file whose link count is not 1; `overwriteAndClose` writes only into a file no name reaches). NOT (c):
  `shredPath` stays as Ruling R906 point 6 left it.
- **Q2: (a)** 30 seconds.
- **Q3: (a)** with an outside connection attached: fall back to TRUNCATE as today (the words leave every file at
  once).
- **Q4: (b), bounded.** The three plain removals (`rebuild.ts` about :629 and :644 in `openIndexChecked`, and
  the swap's removal of `-wal`/`-shm` about :344-345) are folded into this branch: each becomes one call of
  `shredIndexFile`, each has a test of its own that fails today (a held read descriptor reads zeros, size above
  0), and the three are ONE commit of their own after the design's own work is committed. If any of the three
  needs more than that one call (another order of steps, a new guard), it is NOT built: it is reported and
  becomes a list entry.
- **Q5: (a)** the synchronous zero-fill is accepted. The builder measures a 4 MB and a 50 MB log (the write and
  its sync, on this machine) and reports both numbers. Nothing asynchronous is built in this branch whatever the
  numbers are; a 50 MB figure above 300 ms becomes a list entry.
- **Q6: (a)** the tests that watched an overwrite through an outside hard link switch to a held read descriptor;
  the assertions keep their meaning. Each such test's change is named in the report.
- **The press point (R-3).** The design rests on what SQLite does at `PRAGMA main.journal_mode = DELETE` and
  back (its section A.6, written from memory of SQLite's source). So: the tests L1, L2, L3, L4, L15 and L16 are
  written and run FIRST, against a `scrubLog` that holds only the design's steps 1 to 8. If the bundled SQLite
  does not remove the log's name at the switch, or touches the TEMP schema (an unlocked encrypted project's
  index), or does anything but refuse when another connection is attached, or leaves `integrity_check` other
  than ok: STOP, build nothing more, and report with the logs. No other way to empty the log is tried.
- **Added (R-4).** L1 also asserts that every pragma `openIndexAt` sets on the connection (read them from the
  code: `synchronous`, `busy_timeout`, `foreign_keys`, `secure_delete`, `wal_autocheckpoint`, whichever are set
  there) reads the same value after a scrub as before it.
- **Added (R-5).** No descriptor is ever opened by this code on the database file or on the `-shm` while a
  connection uses them (closing one would drop SQLite's own locks). The reviewer checks every `open` the branch
  adds against this sentence.

## Part 3. `fr-837-overwrite-retry` (FR-837, Ruling R892; with the tests FR-834 S13 and S14 and FR-832's three
test gaps) — design `design-FR837R892.md`

- **Q1: (a)** retries after 2 s, 10 s, 60 s and 300 s, then the end.
- **Q2: (a)** the end after the last try is a plain removal (identity checked, bounded).
- **Q3: (a)** the person is told nothing. (A sentence on the certificate for an overwrite that could not be made
  would be a new word: noted on the FR-837 entry for the owner.)
- **Q4: (a)** retried after a failed destruction too, with the worker-client offer (attack B11).
- **Q5: (a)** a failure that comes after the library's close has begun: removed at once (identity checked,
  bounded), the name freed.
- **Q6: (a)** one branch, FULL process.
- **Q7: (a)** the lock during the FIRST try is not designed here. It belongs to FR-828 (Ruling R882), ruled in
  Part 0 of this paper and designed in the round after this one; the lock listener stays registered at the
  failure, not at the set-aside.

## Part 4. `fr-831-856-bulk` (FR-831 the lock half; FR-856) — design `design-FR831-856.md`

- **Q1: (a)** a `KeyWipedError` becomes this project's `ProjectLockedError` in `stopCondition`; its own commit;
  test R2K.
- **Q2: (a)** a merge target destroyed or deleted between match and change: the item reads `failed`, a resume
  stores it as new.
- **Q3: (a)** on a stop thrown at the recheck the rest of the group leaves this run, as today.
- **Q4: (b), with a probe first.** The three findings in FR-825's real run (the design's section H, points 2, 3
  and 4) are mended in this branch, AFTER the design's own work (FR-831, FR-856, Q1) is committed, each in its
  own commit, in this order: point 3 (`ensureWorkDir`: the same re-check as the design's C.1 step 4c), point 2
  (`Run.cleanup` holds the place again only when what lies at the path is a folder), point 4 (the lock listener
  stays registered until after the after-stop flush and `cleanup`). For EACH: first a probe test that shows the
  fault on the code as it stands, failing by an assertion (after the lock answers, something lies at the work
  folder's path that is not the empty placeholder file). **If the probe cannot show the fault, that point is NOT
  mended**: the probe is removed, and the report says what was tried and seen; the point becomes a list entry.
  If point 4's mend needs more than keeping the listener to the end (another order in the `finally`, a new
  flag), it is NOT built and is reported.
- **Q5: (b)** the FR-831 tests live in a new file `fr831-dry-lock.test.ts`.

## New list entries (written by the coordinator, not by a builder)

- **FR-863**: the worker forgets a finished job at the request that answers it; an answer cut half-way loses the
  computed transcript, and a lock or destruction that cuts it leaves the place held until the process ends
  (design FR825P4, H3; the mend is the acknowledgement of the "worst" design, with one on the lock path).
- **FR-864**: a crash between a transcript store's commit and the job's `done` line stores the transcript a
  second time at the rerun (design FR825P4, H4).
- **FR-865**: after a resume of a Bulk Import, the refusals counted in the first run are gone from the report
  (design FR831-856, H7).
- Notes on FR-825 (H5, H7, H9 of its design), FR-826 (text recognition, viewing copies and downloads write
  plain files by their nature: with decision 38), FR-833 (H3, H4, H5, H8), FR-837 (H2, H4), FR-855 (point 3
  unchanged).
