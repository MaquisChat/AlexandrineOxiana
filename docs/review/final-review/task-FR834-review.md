# FR-834 — adversarial review (build d1053bb..915df41)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-834`, branch `fr-834-destroy-ends-jobs`, head 915df41. No product code changed, nothing committed; `git status --short` empty at the end.

## Verdict: READY WITH FIXES

The rulings 1 to 7 are built as ruled for every path I could drive on Linux. Twenty jobs end together within the bound, with one cancel each. A lock and a destruction in either order send one cancel in all. The refusal is lifted after every failure path I tried. No existing test was changed. One Important finding: R884's fault exists for a worker job's finish step too, and I showed it with a probe. It needs a ruling. Six Minor findings.

## Findings

### Important

**I-1. A transcription's finish step can store a damaged transcript for a live original (the R884 fault, for worker jobs). NEEDS A RULING.**
- Where: `worker-client.ts:811-823`, with `destroy-jobs.ts:154-166` and `transcription-jobs.ts:42`.
- The cause:
  - A transcription's published output is inside its own work folder (`.tmp/worker-<id>/transcript`).
  - Its finish step (`storeTranscript` → `addDerivedAssets` → `tx.copyFile`) reads from that folder.
  - The destruction overwrites the set-aside folder once the bound has expired, even while the finish step still runs. Test 13 pins exactly that.
  - Nothing checks `endedBy()` after `job.finish` succeeds, so the job goes on to `transition(done)`.
- Probe PA1: a finish step opened the transcript, read 8 bytes, and read the rest after the bound. Then the destruction's change failed (seam).
  - 90 of the 98 bytes it read were zeros.
  - The damaged transcript was STORED as a derived asset of the live original.
  - The journal says `done`.
- The same can happen with a destruction that succeeds:
  - The store is in the FIFO write queue (`repo/state.ts:529`) ahead of the destruction's change, which is enqueued only after `endJobsOn`.
  - Stores do not wait for the maintenance hold (`export/backup.ts:950-955`).
  - So the store commits before the change. With "include derived files" the re-plan then destroys it. Without, a zeroed transcript stays.
- Limits:
  - Plain projects only. In an encrypted project the sealed copy fails to decrypt (authentication).
  - The real `tx.copyFile` of a small transcript is fast, so the window is a store whose queue turn begins at about the bound. The probe's finish step is synthetic. The mechanism is the real one.
- Options:
  - (a) Extend R884's mend to worker jobs. A job cut by a destruction never calls its finish step: there is a check right before `job.finish`. A folder whose job has not ended is not overwritten under it: it is overwritten when the job ends, and after a success the destruction waits for that, bounded. A finish that ends after the cut ends `JobEndedByDestructionError`, not `done`.
  - (b) After `job.finish` returns, end the job as cut when `endedBy() === "destroy"`. This does not undo a store that already committed.
  - (c) Accept and list it.
- I recommend (a). It is the same rule R884 already set for the queues.

### Minor

**M-1. When the move aside fails, the folder is removed without being overwritten** (`worker-client.ts:852-856`, `destroy-jobs.ts:157-166`).
- Probe PB1 mocked `renameSync` to fail with EPERM, with a worker that confirms the cancel (the normal case).
  - The job's own `finally` runs `fsp.rm(tmp, { recursive: true })` and drops the held name before `endJobsOn` reaches the folder. `inPlace` is then false and `shredPath` finds nothing.
  - The hard links read their original bytes: `[false,false]`.
  - During the wait, no empty file holds the place.
- With a worker that never answers, the folder is overwritten (`[true,true]`).
- On macOS and Linux a rename in `.tmp` hardly ever fails. On Windows (after Phase 1, SPEC R122) a folder with an open file cannot be renamed, so this path becomes the usual one and the certificate would be untrue.
- The report says this fallback "shreds in place". It does not.
- Fix: the job's `finally` leaves the folder to the destruction when `cut.by === "destroy"` and the folder could not be moved aside. One condition.

**M-2. Ruling R882's "an ended transcription shows 'stopped, nothing saved' at once" is not pinned** (`apps/library-service/src/transcriptions.ts:426-431`).
- Mutation N22 removes that branch, and the service test still passes. It sees the CANCELLED state only after the record is ended.
- What could go wrong: the live job is dropped as "left pending". The person sees nothing until the destruction returns.

**M-3. The order "end the record, then lift the refusal" after a success is not pinned** (`destroy-jobs.ts:204-206`).
- Mutation N9 lifts the refusal first and survives.
- In that window, a re-offer or `resumePending` can take the still-pending record of an ended job.
  - The input is destroyed, so an OCR or proxy rerun fails with `INPUT_NOT_FOUND`. That is a failed record the person sees.
  - A transcription rerun falls back to ANOTHER recording of the source (`transcription-jobs.ts:95`, `recordingOf`).
- The window is short (one journal write).

**M-4. The destruction's own bound and the freeing of a queue folder's empty file are not pinned beyond one item.**
- Mutation N11 (`boundMs * hits.length`) survives. Every test that needs the destruction's own `within` has exactly one hit. Several OCR or proxy items stuck in the write queue would cost N × 2 s, and ruling 3 says no more than the bound in all.
- Mutation N25 (the queue's empty file freed at once, not when the item ends) survives. The builder's Q8 tests only "never freed".

**M-5. A job given the file through a symbolic link inside the library is not matched** (`destroy-jobs.ts:80`, `resolve` only).
- Probe PA3: 0 cancels, and the job was still running after the destruction returned. A path with `..` segments is matched.
- No door in the product builds such a path: every one uses `join(root, asset.path)` or the asset. This is theoretical. A `realpath` on both sides would close it.

**M-6. Ruling 8: the builder's table misses a row.**
- Transcript edit: `.tmp/worker-edit-<uuid>/transcript.vtt` (`transcript-segments.ts:413-455`).
  - A person's edited transcript of a recording lies there, plain in a plain project, for one write-queue turn.
  - It is removed by `fsp.rm` (`:454`), not overwritten.
  - A destruction of the recording does not end it. The store is refused (destroyed parent), and the file is then only unlinked.
  - It is short-lived. NEEDS A RULING with the other rows: recommend listing it with FR-837.
- Also not in the table, but no exposure: `capture/browser-capture.ts:148` (a new source of its own, not made from a stored file); `find/fetch-file.ts:248` and `find/runner.ts:2286` (downloads of new files).
- Checked: the Python worker's `tempfile` uses all write into `ctx.workdir` (inside the job folder) or the tools folder (`download.py:233`, no content). That matches the builder's rows.

### Survivors I judge equivalent or near-equivalent (not findings)
- N3 (the project check dropped): asset ids and paths are unique per project.
- N4 (a path that only starts the same matched by prefix): no planned path is the prefix of another real file's path in practice. The ruled exact match is in the code.
- N16 (lock before destruction in `endedBy`'s fallback) and N17 (`cut.by` instead of `endedBy()` in the catch): these differ only for a cut before the listeners are registered, which the earlier `endIfCut` already turns into `JobEndedByDestructionError`.
- N19 (`heldHere` without the destruction refusal): `resumePending`'s pre-check makes it a race only.
- N20 (the finish catch's destruction line removed): the outer catch at `:832` converts it anyway. That line is redundant.

## The R884 mend (asked by the brief)
- **Is the write queue first in, first out for the store and the change?** Yes. Both go through `core.serial`. Only a lock uses `serialNext`.
- **Can an item's store turn come after the destruction's change?** Only for a store called after the destruction enqueued its change. Mend (1) stops a cut item from calling its store at all. A store called before the cut is always AHEAD of the change, because `endJobsOn` runs before the change is enqueued.
- **What happens to a store called before the cut:**
  - It runs first and finds the parent live.
  - Under mend (2) it copies intact bytes.
  - The change is then stale (FR-832). The re-plan destroys the new asset with "include derived files", or keeps it as an ordinary derived file without.
- **Is the mend sound?** Yes:
  - Stores do not wait for the maintenance hold (`export/backup.ts:950-955`), so the destruction's wait for the item after a success cannot deadlock.
  - The store ahead of the change ends before the change commits, so the item ends right after.
  - The proxy queue's decrypted check copy (`proxies.ts:345`) is outside the write queue, but mend (1) stops its store.
- **Is the same fault there for worker jobs?** Yes, for the finish step: see I-1. Publishing is safe. `publish` is followed by `if (endedBy()) await unpublish()`, which overwrites what was published and ends the job, so a publish that read zeros is never stored.
- **What else can read a file while it is overwritten:** the worker's own tool (a never-answering worker reading `in/` through a descriptor; its output goes nowhere). Also an export or the search index reading a stored original that the destruction itself overwrites (this was there before FR-834).

## Check 1: what changed
- Diff: 11 files, all needed by the rulings.
  - Product: `destroy-jobs.ts` (new), `retention.ts`, `worker-client.ts`, `transcription-jobs.ts`, `import/ocr.ts`, `import/proxies.ts`, `index.ts`, and the service's `errors.ts` and `transcriptions.ts`.
  - Tests: two new files.
  - `worker-client.ts:1306/1312` adds a test seam (`publishSeams`), also on the product path but inert outside NODE_ENV "test", as `queueSeams` is.
- No test that existed at d1053bb was changed or removed (`git diff --stat d1053bb..915df41 -- '*.test.ts'` shows only the two new files).
- No new dependency. The lockfile, the Python worker and `docs/` are unchanged.
- The only new sentence a person reads is an existing one, reused: the 409 "The file this would be made from is no longer there." (`errors.ts:231`).
- A destruction with no job: `beginDestruction`, `coverPlan`, an `endJobsOn` with no hits and an `endDestruction` with nothing to tell are synchronous or resolve at once. No timer, no wait. The order of the change, certificate and audit is unchanged, and the retention files pass unedited.

## Doors (check 2): how each job start meets the destruction
| door | refused / ended where | matched by |
|---|---|---|
| Transcribe route (service) | `transcriptionJob` (`transcription-jobs.ts:59`) before anything is recorded; `WorkerClient.run` → `enterJob` (`worker-client.ts:570`) | path, or asset if linked |
| Service rerun after a restart or unlock (`state.ts:2196`, `transcriptionRerun`) | `resumePending` pre-check on the stored record (`:492`), then `enterJob` on the prepared job | path or asset |
| OCR queue (`ocr.ts:243`) | the item's `enterJob` with its folder; the inner job's `enterJob` | the item by asset; the inner job by path or asset |
| Viewing-copy queue (`proxies.ts:321`) | same | same |
| Link capture download, profile capture | `capture.download` (a URL), never matched | not a file (FR-838 listed) |
| Link capture's transcription step (`link-capture.ts:425`) | `enterJob` | path or asset (its `capture-*` folder: FR-837 listed) |
| Bulk Import | through the OCR and proxy queues' pending entries | as the queues (its `batch-*` folder: FR-837 listed) |
| `resumePending` / the client's re-offer / a second client in the process | pre-check plus `enterJob` (the registry is module state, shared) | as recorded |
| Legacy job (`upgradeLegacyJobs`) | becomes a journal record, then as `resumePending` | as recorded |
| Transcript edit (`worker-edit-*`) | not a worker job, not covered | see M-6 |

## Mutations (each alone, restored with `git -C <worktree> checkout -- <file>`; FR-834 test file, or the service test for N22/N23)
From N5 on, runs used `--bail=1`, so "killed" names the first failing test only. N5 without bail ran past the call's limit (several tests waiting on their own time-outs). It was stopped at once, and the file was restored by name before anything else.

| # | mutation | result |
|---|---|---|
| N1 | match by path dropped (`covers`) | killed, 19 fail |
| N2 | match by `inputAsset` dropped | killed, 7 fail |
| N3 | project check dropped | survived (equivalent: ids and paths unique) |
| N4 | path matched by prefix ("a name that only starts the same") | survived (no test with such a name) |
| N5 | refusal (`coverPlan`) only after the change | killed (1, by a time-out) |
| N6 | only the first attempt's plan covered | killed (7) |
| N7 | `done.changed` set BEFORE the change (record ended although the change failed) | killed (8) |
| N8 | always told "destroyed" | killed (8) |
| N9 | refusal lifted before the record is ended (success) | **survived**: M-3 |
| N10 | the success's record end not awaited before the return | killed (9) |
| N11 | the destruction's bound multiplied by the number of hits | **survived**: M-4 |
| N12 | no tail for a destruction cut (name released at once) | killed (1) |
| N13 | name kept after the worker confirmed | killed (8) |
| N14 | the lock's `onLock` acts after a destruction cut (its plain removal) | killed (10a) |
| N15 | refusal checked after the input copy instead of in `enterJob` | killed (6) |
| N16 | lock before destruction in `endedBy`'s fallback | survived (near-equivalent) |
| N17 | `cut.by` instead of `endedBy()` in the catch | survived (near-equivalent) |
| N18 | the caller's cancel not ended by a destruction in an encrypted project | killed (13) |
| N19 | `heldHere` without the destruction refusal | survived (race only) |
| N20 | the finish catch's destruction line removed | survived (redundant line) |
| N21 | a cut proxy item not mapped to PENDING | killed (proxy ii) |
| N22 | service: `JobEndedByDestructionError` not shown as cancelled at once | **survived**: M-2 |
| N23 | service: `DestructionInProgressError` not mapped to 409 | killed |
| N24 | a destruction-cut job offered again at once | killed (8) |
| N25 | a queue folder's empty file freed at once, not when the item ends | **survived**: M-4 |

## Probes (probe files written in the worktree, run alone, removed by name)
- **PA1:** see I-1.
- **PA2:** twenty jobs on one original, a worker that never answers. The destruction took 2146 ms. Every job settled, with one cancel each, and 20 names were held. Nothing unhandled.
- **PA3:** see M-5.
- **PA5:** a file of the set-aside folder cannot be overwritten (`shredSeams`).
  - The destruction FAILS with the raw error.
  - The set-aside folder stays, with the plain transcript, and is no longer in `activeTemp`. The re-offer's sweep then removes it without overwriting.
  - The record stays pending and is offered once. A new job on the file runs.
  - The original is still live and there is no certificate. This is consistent with `repo/destroy.ts:186`.
- **PA11:** a 200 MB result in the work folder. The destruction took 362 ms and nothing was left.
- **PB1:** see M-1.
- Nothing rejected unhandled in any probe (`unhandledRejection`/`uncaughtException` listened).

## Runs (foreground, `nice -n 10`, the package's own time-outs: `testTimeout` 30 s)
- `src/fr834-destroy-ends-jobs.test.ts`: 27/27 three times (32.0 s, 30.1 s, 29.4 s). Slowest test: 1 at 3.3 s. Steady.
- `src/fr825-worker-lock.test.ts`: 42/42 (73.6 s; slowest 25b and 27b, 4.4 s).
- `src/import/bulk/fr825-bulk-lock.test.ts`: 6/6.
- `src/worker-client.test.ts`: 30 passed, 2 skipped.
- `src/job-journal.test.ts`: 28/28.
- `src/retention.test.ts`: 23/23.
- `src/retention-plan-stale.test.ts`: 14/14.
- `src/retention-plan-review.test.ts`: 5/5.
- `src/retention-ocr-pending.test.ts`: 5/5.
- `src/repo/destroy-rule.test.ts`: 10/10.
- Service: `src/fr834-service-destroy.test.ts` 1/1; `src/fr825-service-lock.test.ts` 8/8.
- Both typechecks clean.
- One mutation run (the batch that reached N5) was moved to the background by the tool's limit. I stopped it at once and restored `retention.ts` by name. Every later run stayed in the foreground.

## What I did not check
- Windows behaviour (M-1 is argued from a mock).
- A real file system's case folding or Unicode forms (Linux only; the paths come from the same `asset.path` on both sides).
- The service's lists of failed and OCR jobs after a restart in a locked encrypted project (check 7). Here I relied on the journal-level tests 9 and 11.
- A crash at each separate point between the jobs' end and the certificate. Only test 11's point was run.
- A lock of the project by another route during the shredding of the set-aside folder. It reads as harmless: `onLock` returns once `cut.at` is set (N14 is killed).
- The real media worker.
