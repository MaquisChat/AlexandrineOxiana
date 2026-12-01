# Round 18, batch C — FR-776 (the watched-folders test that hung under load): report

Branch `t18-c-watch`, worktree `.claude/worktrees/kg-3a`, base 765e02b, head **0b12d1b** (one commit, tests only).

## Verdict
**It is the test, not the product.** Both hangs of R699 (the 90 s test limit, then the 60 s `afterEach` close) come from
the test's ordering plus the order in which vitest runs its hooks. Stopping a watch does not wait forever in the product:
it waits for exactly one thing, the act in hand, and that act waits for exactly one thing, its register write. A real
write is a governed local append that ends (it is written or it throws). No product code is changed.

## Diagnosis, step by step

### Who waits on what (read from the code)
- Route `POST …/watch-origin/action` (`apps/library-service/src/routes/watched-folders.ts:862-891`): looks in the
  register on disk (`repo.watchOrigins`, :873, real file reads), then `settleWatchedFile` / `bringInNewVersion`.
- Engine (`packages/library/src/import/watch.ts`): an act on a running watch is a job (`live.exclusive`, :2568-2584);
  the job pushed synchronously; the loop runs jobs one at a time (`run()`, :2435-2437); a job first `await flush()`
  (:2574), which writes the waiting register lines through `repo.recordWatchedFiles` (:986-1018).
- `stopWith` (:2516-2545): refuses every job still queued (`jobs.splice(0)`, :2531 → `WatchStoppedError`, :2573), then
  waits for the loop (`await loopDone`, :2536), which is inside the job in hand, which is inside its write; then its own
  `flush()` (:2540).
- The test (`watched-folders-routes.test.ts`, FR-741 (2)) holds every `recordWatchedFiles` on a promise; it sent the keep
  (not awaited) and the bring-in (awaited), and stopped the watch on the **second completed** look
  (`if (++looks === 2) setImmediate(stop)`), then `letGo()` only **after** `await second`.
- vitest 3.2.7 runs `afterEach` before `onTestFinished` (`@vitest/runner/dist/chunk-hooks.js:1597` then `:1603`).

### The interleavings
- A (the one the test assumes): keep's look answers first → keep's job runs and waits on the held write → bring-in's
  look answers → its job queued → stop → bring-in refused 409 → `letGo()`. Passes.
- B (a busy disk: the two looks are concurrent file reads, either may finish first): bring-in's look answers first →
  **bring-in's** job runs and waits on the held write → keep's look answers (the 2nd completed) → stop → the **keep** is
  refused → `await second` waits on the held write, released only by the line after it → the test's limit (90 s).
  Then `afterEach` → `svc.close()` → `stopWatches` → the watch's stop waits on its loop → the bring-in's job → the held
  write, which `onTestFinished` lets go only after `afterEach` → the hook's limit (60 s). Then `onTestFinished` lets
  go, the late close returns and that `afterEach` goes on with `svc = undefined` — clearing the **next** test's freshly
  started service (and its `rm(tmp)` would remove the next test's folder): the R699 "TypeError: Cannot read properties
  of undefined (reading 'state')" at :1042 of the next test. Every step of R699's output is explained.

### Forced on purpose (temporary probes, not kept)
1. Interleaving B forced with held promises (the first look's answer held until the second's had been answered), today's
   counting kept. Output: `first (keep): [409, CONFLICT "Watching of this folder stopped…"]`;
   `second (bring) after 10 s: HUNG`; `writes asked (held): ["changed"]`, `watch.stopped: true`;
   `watch.stop() after 5 s: HUNG`; `svc.close() after 10 s: HUNG`; after `letGo()`: the bring-in answered in 100 ms and
   the close returned 124 ms after the release. So the stop and the close wait on that one held write and on nothing
   else.
2. A test that fails while a register write is held, with today's `afterEach` and `--hookTimeout 15000`: "close
   begins", never "close returned" (the hook ran into its limit). With the mend: "close returned after 33 ms".

### The product question
Can stopping a watch (and so closing the service, locking, quitting) wait for ever? Only if a governed register write
never ends. The job queued behind the act in hand is refused at once (:2531); the act in hand is waited for on purpose,
so that nothing is written after the stop returns (and so not after the lock is released; R247). A write that never
ends would equally hold the library's own close (`s.lib.close` waits for its store turn, `state.ts` close sequence), so
bounding the watch's stop would not make the close return, and would let the act's write land after the stop/lock.
A stop of one folder by its route is already bounded (`stopOne`, :359). I found no path in which a store turn is held by
something that waits for a watch's stop. No product mend; the guard test below pins the behaviour.

### Does `afterEach` hang for a reason of its own? Other tests of the same shape?
Yes: any test that holds `recordWatchedFiles` and ends before its own `letGo()` (a failed expectation, a timeout) hangs
the close for the hook's whole limit, whatever its ordering, because even with no act the stop's own `flush()` waits
on the held write and `onTestFinished` comes after `afterEach`. In this file five tests release a held promise only by
`onTestFinished`: R551 M5 (≈ :696, holds the look, not a write), `changedInMemoryOnly` (used by three R497 c / FR-741 (1)
tests), R497 c two folders, FR-741 (2). Only FR-741 (2) also had an ordering race; R551 M5 counts two looks but both are
held there, so either order is the same. The `holdFs` realpath holds (I2, I-A tests) are folder calls, which a stop
does not wait for (A6, `gate.giveUpNow`), so they cannot hang the close. In `packages/library/src/import/watch*.test.ts`
the held promises are folder calls or a download (`fetchContent`), which the stop does not wait for either, and the
held write at :3403 is a `repo.mutate` released inside the test before any stop: none has the shape.

## What was built (commit 0b12d1b, tests only)
- `apps/library-service/src/watched-folders-routes.test.ts`
  - :70-79 `letGoBeforeClose` + `letGoAtEnd(letGo)`: a held promise is let go at the start of `afterEach`, before the
    close, and still by `onTestFinished`; the five `onTestFinished(() => letGo())` lines now call `letGoAtEnd(letGo)`.
  - :178-208 `afterEach` takes its own test's service, folder, answers and log before closing, so that a close that
    returns late touches nothing of the next test's.
  - FR-741 (2) (≈ :1013-1028): each look's answer is taken up in turn (`answered` queue, released by `setImmediate`
    after the look, i.e. after its job is queued); the second act is asked for only once the first act's job is
    queued; the stop follows the second's. Every assertion of the test is kept unchanged.
- `packages/library/src/import/watch.test.ts` (new, in "the register … (Task W3)"): "FR-776: a stop while an act waits
  on the register's write returns once that write ends; the act queued behind it is refused; nothing is written after
  the stop". It holds the write of the watch's waiting line, asks for a settle (its job runs and waits) and a bring-in
  (queued), stops: the bring-in is refused with `WatchStoppedError`, the stop has not returned; after the release the
  timeline is exactly `written other.pdf:in-library`, `written paper.pdf:settled`, `act ended`, `stop returned`; the
  register is true (paper settled, other in-library), one original, no write after the stop.
  - Did it fail first? It passes on today's code (the product has no fault; it now guards the behaviour). To show it
    has teeth I made the stop not wait for the loop (`if (!inside)` → `if (false)`, temporary): the test failed on the
    timeline; restored at once (the diff of `watch.ts` is empty).
- The route test's mend could not "fail first" as a kept test (the new ordering cannot be overtaken); the before/after
  evidence is the two probes above.

## Sentences
None new or changed.

## Existing tests changed
- `watched-folders-routes.test.ts` "FR-741 (2): an act asked for while the watch runs…": its ordering (why: the race
  above); assertions unchanged.
- The same file's `afterEach` and the four other tests' `onTestFinished(() => letGo())` lines (R551 M5, the helper
  `changedInMemoryOnly`, R497 c two folders): now `letGoAtEnd(letGo)` (why: the close waits on the held write).

## NEEDS A RULING
None. (For information: the brief's product mend — refusing an act whose write "the stop can never see finish" — is not
built, because no such write exists in the product beyond a stuck disk, which would hold the library's own close the
same way, and bounding the stop would let the act's write land after the stop.)

## Found beyond the brief
- A timed-out `afterEach` in this file let its late continuation clear the next test's `svc` and remove its `tmp`: the
  real cause of the third failure in R699. Mended (`afterEach` uses its own test's values).
- `src/import/watch.scale.test.ts` is excluded by the library's vitest config (`**/*.scale.test.ts`); not run.

## Runs (last summary lines; load average 3.3-5.3 during them)
- routes file alone, 1: `Tests 59 passed (59)`, 137.1 s (FR-741 (2) 5.4 s)
- routes file alone, 2: `Tests 59 passed (59)`, 158.5 s (FR-741 (2) 6.0 s)
- routes file alone, 3: `Tests 59 passed (59)`, 138.9 s (FR-741 (2) 5.5 s)
- FR-741 (2) with the first look made 3 s slow (temporary): passed, 9.5 s
- `watch.test.ts`: `Tests 144 passed (144)`, 191.2 s (FR-776 guard 1.1 s)
- `watch-local.test.ts` 51 passed; `watch-closing.test.ts` 1 passed; `watch-settings.test.ts` 9 passed;
  `watch-choices.test.ts` 9 passed
- `pnpm --filter @ao/library typecheck`, `pnpm --filter @ao/library-service typecheck`: exit 0
- `git status --short`: empty

# Second part (Ruling R707: review I1 and M1–M4)

Fresh implementer. Branch `t18-c-watch`, worktree `.claude/worktrees/kg-3a`, head **9047eef** (one new commit, tests
only). **The product mend is not built: it stopped at the brief's "If it does not fit" point** (NEEDS A RULING below).

## The four Minors (commit 9047eef, tests only)
- **M1** `packages/library/src/import/watch.test.ts`: `letGoBeforeStop` + `letGoAtEnd(letGo)` (≈ :171-180; also by
  `onTestFinished`), let go at the start of `afterEach` (≈ :208) before the watches stop; `within(p, ms, what)`
  (≈ :182-193), the test's own short limit (10 s) around the queued act's refusal and around the stop + act in hand.
  Evidence (the review's mutation 2, `jobs.splice(0)` refusal removed, temporary, restored, `git diff` of watch.ts
  empty): before: 40 s test limit then 30 s hook limit (review); now: fails in 11.5 s on "the queued act: no answer
  within 10000 ms", no hook timeout.
- **M2** same test: `expect(timeline, "the stop waits…").toEqual([])` and the second `await w.stop(); expect(asked.length)`
  removed; the final timeline (`written other…`, `written paper…:settled`, `act ended`, `stop returned`) asserts the order.
- **M3** `apps/library-service/src/watched-folders-routes.test.ts` FR-741 (2) (≈ :1018-1025): the look's release is
  scheduled in a `finally`, so a failed look cannot leave `firstQueued` waiting to 90 s.
- **M4** same test (≈ :1036-1038): the first act's answer is asserted `[200, { done: "settled", sourceId }]` — it was the
  job in hand (a queued one is refused with 409 by the stop). Passes.
Existing tests changed: only the two named above (FR-776 guard; FR-741 (2)); no assertion loosened except the two M2
removals the review asked for.

## The product mend (I1): why it does not fit as described
The folder's limit is `WATCH_FS_TIMEOUT_MS = 30_000` (watch.ts:141), per gated call (`FolderGate.call`, watch.ts:486),
given by `deps.fsTimeoutMs` (gates made at watch.ts:1222 and :2718). Today the watch's attach (watch.ts:2009 importNext,
:2561 and :2750 bring-in via `FileIo.attach`) is NOT inside a gated call: only `readable`'s `lstat`s are. Attach's reads
of the watched file, one by one:
1. `fsp.stat(real)` attach.ts:423 and the hash `sha256File(real)` attach.ts:446 (common.ts:55): fit a read seam.
2. The type sniff `fileTypeFromFile(real)` attach.ts:435: file-type opens the file itself; fits only by reading the head
   through the gate and sniffing a buffer/tokenizer over gated reads (a seam inside attach; possible).
3. **The metadata**: `extractMetadata` (attach.ts:297; resolve.ts:321 via `resolveItem`, attach.ts:335) — the
   extractors open the file themselves (pdf.ts:47, mobi.ts:80, html.ts:23, zip for EPUB/DOCX) and images/video are read
   by the **exiftool process** (extract/exif.ts). A separate process's reads cannot go through the gate; the only way
   is to gate the whole extraction as ONE call — a limit per file, against rule 2 (a large PDF on a slow but answering
   share would be refused after 30 s).
4. **The copy's source side** runs INSIDE the governed change: attach.ts:361 `createSourceRefusing` / :303
   `addCapturedOriginal` → repo/sources.ts:624 and repo/import-ops.ts:119 `tx.copyFile` → repo/mutate.ts:272-287 (the
   transaction marker's `created` line is written at :276 before the first source byte) → fs/atomic.ts:220/:247
   `copyFileAtomic` opens and streams the source. Gating it needs a source-reader seam through `SourceInputFile`,
   `createSourceRefusing`, `ImportOps.copyOriginal`, `Tx.copyFile` and `copyFileAtomic` — the store path and the
   transaction — and a read that stops answering there cannot end "BEFORE any store write of that file" (rule 3): the
   copy IS the store write, already begun under the marker.
Points 3 and 4 are the brief's STOP conditions (store turn / transaction; per-file limit). A partial mend (1–2 only)
would not make the stop return (the metadata and the copy still hold it), so I built none of it and wrote no failing
test for it.

**What stays pending after an abandoned read:** nothing new (nothing built). Today: a stuck attach read holds the job
in hand, the project's store turn, and so the stop / close / quit (as the review says).

## Imports that are not a watch's (same exposure)
Yes. A drag-and-drop attach of a file on a mount that stops answering reads it inside the project's store turn
(`serialStore`, attach.ts:474; "once its turn has begun it is awaited", attach.ts:467-470): stat :423, sniff :435, hash
:446, metadata :297/:335, copy :361/:303 (inside a change, mutate.ts:276-287). The library's close waits for the change
in its store turn before releasing its lock (library.ts:448-496, R247 d) and `lockProject` wipes the key only after the
change in progress (repo/projects.ts:519-545, R379): a copy stuck inside its change holds the project's lock, the
library's close, the service's close and the app's quit; a stuck sniff/hash/metadata holds the store turn and the
close. Bulk Import is the same: its files are read and copied inside `serialStore` (import/bulk/run.ts:1272, :1919;
copy inputs :1544, :2404).

## NEEDS A RULING
**What the brief says:** route every read of a watched file made for a watch through the folder's gate, per call; a
read that never answers ends the act before any store write; stop always returns.
**What I found:** the metadata is read by extractors and the exiftool process (not gateable per call), and the copy is
read inside the governed change (above, file:line).
**Options:**
- **A. Gated staging.** Before attach, the watch reads the judged file through its gate, one chunk per call (as
  `gatedHash`, watch.ts:698), into a staging file in the library's work folder; attach reads the stage (named and its
  sidecars found by the watched path: one new `AttachOpts` field; other callers unchanged). A give-up ends before any
  store write; the stage is removed (and swept by `cleanupTempFiles` after a crash). Per-call limit holds, stop always
  returns. Costs: every watched file written twice; and in an ENCRYPTED project the stage is plaintext in the library
  while it is extracted (exiftool reads a path) — against encryption at rest unless the stage goes elsewhere.
- **B. Seam through the store path.** A source-reader on `Tx.copyFile`/`copyFileAtomic` (used only by the watch): each
  copy read a gated call; a give-up throws inside the change and the existing failure path takes it back (temp removed,
  atomic.ts catch; change rolled back as for an EIO today). Extraction gated as one call under an existing longer limit
  (`WATCH_FETCH_TIMEOUT_MS`, 1 h). Breaks the letter of rule 3 (the copy has begun) and rule 2 for the metadata.
- **C. Leave it** (as watch.ts:34-37 already states) and bound the app's quit in the desktop shell.
**Recommendation:** B — smallest, no double write, no plaintext stage; the change-time give-up uses the failure path
every change already has. If the "before any store write" letter is binding, A for unencrypted projects only.

## Runs (load average 1.8-3.1)
- FR-776 guard alone: 1 passed (1.5 s); under the review's mutation 2 (temporary): failed in 11.5 s, no hook timeout
- `watch.test.ts`: `Tests 144 passed (144)`, 176.3 s
- `watched-folders-routes.test.ts`: `Tests 59 passed (59)`, 135.0 s (FR-741 (2) 5.4 s)
- `pnpm --filter @ao/library typecheck`, `pnpm --filter @ao/library-service typecheck`: exit 0
- Not run (no product change): other watch test files, attach test files, lock tests of the service.
- `git status --short`: empty
