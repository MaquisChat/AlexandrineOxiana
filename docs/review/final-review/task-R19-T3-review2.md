# Second look — R19 T3 fix rounds (R724, R727)

Worktree `.claude/worktrees/kg-3b`, branch `r19-t3-bulk`, range `ca356b2..ce00278` (5 commits). Probes removed, nothing committed, `git status --short` empty.

## Verdict: READY WITH FIXES

The three earlier Important findings and five Minors are mended. My probes P5 and P6 now pass unchanged, and every mutation, the three earlier survivors included, now fails a test. Two gaps of the same kind as I1 and I2 remain:
- a stuck file linked from OUTSIDE the batch's folders is read again on every resume;
- a ZIP being unpacked still ignores Cancel.

Both have small fixes.

## Earlier findings
| Finding | Status | How I know |
|---|---|---|
| I1 the scans' reads | **Closed, except ZIPs** (N2) | read every wrapped call; the I1 `it.each` (16 cases) passes |
| I2 resume touches the folder | **Closed for the batch's own folders**; not for linked folders outside them (N1) | P5 unchanged: zero calls under the folder (before: 6) |
| I3 withdrawn suspend | **Closed** | P6 unchanged: after the withdrawal 0 limits armed, `fire()` cuts nothing, batch `finished` (before: 1 armed, `paused`) |
| M1 revalidate check | Closed | mutation: dropping the check fails M1 and one M2 case |
| M2 the other steps | Closed | unwrapping the in-library check fails M2 "in-library check"; unwrapping the sniff fails M2 "type sniff" |
| M3 listener guard | Closed | one listener leaked per read on `atOnce`: the 200-item test fails |
| M4 every folder registered | Closed | read `Run.read` (run.ts:1301ff); both M4 tests pass |
| M5 merge hash, linked stat | Closed | tests at bulk-abandon.test.ts:1111/:1131 pass |

**The four mutations that failed before still fail:**
- unwrap the sniff: M2 fails;
- reads after a cancel "at once": the 2 R721 tests fail, and in `bulk.test.ts` "cancel after 7 items" and the 3 Zotero Web resume tests fail;
- an abandoned copy retried item by item: tests 2 and 3 fail;
- drop the check in `prepareFiles`: the second M4 test fails. Test 4 no longer catches it, because the new check at the start of the run comes first.

**P1–P4 have no regressions:**
- a group's second copy given up: all taken back, no `.tmp-`, the resume copies each file once;
- another project's lock: the ruling 5 sentence;
- cancel during stat, realpath, sniff or metadata: let go at once;
- suspend with a read before the change held: nothing given up, and a later cancel lets it go at once.

## The closed list (15 callers), judged
I found no adapter missing from it. I checked every `ImportSourceAdapter` producer: folder, ZIP, BibTeX, RIS, CSL-JSON, Zotero RDF, Calibre, Zotero desktop, Zotero Web, device. `profile-capture` batches are not listed, but their files are the library's own capture output, so that is harmless. Each adapter's remaining unwrapped `fsp`, sniff or exif calls are only `readExportBytes` (wrapped as a whole) and `rm` of the work folder.

The three left unwrapped:
- **#2 ZIP (`extractArchive`, scan.ts:277): not harmless.**
  - yauzl's reads are not cancellable: `signal` is checked only between entries (extract/zip.ts ≈ 269, pipeline at :310 has no signal). So a Cancel during an entry on a stalled drive does nothing, and the batch hangs.
  - Who waits: the run's `done`, and the service's close (60 s suspend, then 60 s after its cancel, then it gives up). Not a lock, and not the library's close: no change is open.
  - The reason given, "a late writer in the work folder", applies equally to the Zotero and Calibre database copies, which were wrapped with `onLate` removal. After an abort, `extractArchive` starts no new entry (`throwIfAborted` comes before each entry's `mkdir`), so the late writer is at most the one entry in flight, writing into a folder the run's cleanup removes. See N2.
  - `zipEntryCount` in the count IS wrapped.
- **#13 before any batch exists** (`refuseLibrarySource`, `preflightSpace`'s Zotero database size, the dry run's): acceptable.
  - With an outstanding read under the batch's folders, R727 refuses the call first.
  - Otherwise, a first-time hang holds only the request, and the service's close bounds in-flight requests at 60 s.
- **#15 the command line's stat:** its own process, with no stop to give. Harmless.

## The change to T1's `withSourceStop` (fs/source-stop.ts:228-243), judged sound
- **When it is evaluated:** `currentSourceStop()` calls the function, and its only caller is `Tx.sourceStop()` (mutate.ts:229), which runs when each copy and each merge-hash file starts. So it is evaluated at the start of each read.
- **No leak between requests:** the store is the same AsyncLocalStorage. A turn sees the store of the context that enqueued it, as before, so a function cannot reach another request's turn any more than a signal could.
- **After its scope ended:** a turn enqueued in scope and run later calls the function after `fn` has returned. It then returns the Run's current composite stop (cancel, current suspend). That is the same object a signal form would have pinned, or a fresher one, and nothing else reads it.
- **Signal callers** are unchanged. T1's three files pass unchanged (`git diff` empty): source-stop 11/11, atomic-abandon 10/10, copy-abandon 9/9.
- One nit, M2 below.

**I3, a copy in flight at the withdrawal:** it keeps its aborted stop, and the comment at run.ts:930-933 says so. If that one copy then gives nothing for 30 s, it is cut as `BatchSuspendedError` → a closing cut → the batch ends `paused` (resumable, nothing lost). That is what the ruling accepted, limited to the one copy. The comment does not say that the batch then ends paused (M1).

## A fresh start and the dry run (R727)
- **A start on a folder with an outstanding read** is refused with `SourceFolderNotAnsweringError` before any read:
  - the test's instrument sees 0 calls on or under the folder;
  - `listBatches` is empty and nothing is stored;
  - no record exists, so there is no journal;
  - the check is inside the `try`, whose cleanup removes the id from `active`.
- **The dry run** is refused the same way, after the project's lock check (run.ts:3095). In this base the service has no answer for that error: the 503 is T5's, to be checked on the join.

## New findings

### Important
**N1. A stuck file linked from OUTSIDE the batch's folders is read again on every resume and start.** This is I2's goal, not met for linked files.
- Where:
  - `sourceFolders` (run.ts:204) covers the roots and the adapter's own folder only;
  - the per-file check stays in `prepareFiles`/`revalidate`;
  - but RIS, BibTeX, CSL-JSON, RDF and Zotero desktop stat and sniff their linked files in the SCAN (`checkFiles`, refman.ts:347ff), before the run sees the item.
- Probe P7: an RIS export in `Export/`, linking absolute paths in `Elsewhere/`.
  - Cancel while the scan's stat of `Elsewhere/000-alpha.pdf` was held: `cancelled`, and that folder is outstanding.
  - Resume: no refusal and no sentence. The resumed scan's stat of that very file reached the seam again and hung until a second Cancel, leaving **2** abandoned reads.
- On a real share, each resume adds a stuck thread and hangs instead of stopping with ruling 5's sentence. A Zotero library with linked attachments on a NAS is the common case.
- Smallest fix: in `scanRead` (import/bulk/scan-read.ts:14), before reading, `if (sourceFolderOutstanding(path)) throw new SourceFolderNotAnsweringError()`. For a listing, check `sourceReadsOutstandingUnder` of the folder. The run's catch already turns that error into the batch sentence. One test: P7 with the resume ending `failed`, the sentence shown and the seam not reached.

**N2. A ZIP unpacked by the folder walk or a ZIP batch still ignores Cancel** (scan.ts:277, `extractArchive`; closed list #2). See the judgement above.
- Smallest fix: `scanRead(signal, "open", zipPath, () => extractArchive(...), { onLate: () => fsp.rm(dest, …) })`.
- A test that holds the seam at that read and cancels. Or the coordinator lists it as an FR.

### Minor (3)
- **M1.** The I3 comment (run.ts:930-933) does not say that a copy in flight at the withdrawal, if then cut, ends the batch `paused`. Add a sentence.
- **M2.** `withSourceStop(fn)` (fs/source-stop.ts:236) with a function that returns `undefined` drops an outer stop, while the doc says that "without one, an outer stop stays in force". `ownStop` never returns `undefined`, so this is a doc fix only: say so, or fall back to the outer store.
- **M3.** The roots' realpath read (run.ts:1045ff) is registered as outstanding under every APPROVED folder as well, when the hang was a root. Until that read settles, a later batch whose folder is or contains an approved folder is refused with "a folder it imports from did not answer". Register only the roots, or the folder whose realpath was under way.

## Runs (single files, `nice -n 10`)
| File | Result |
|---|---|
| bulk-abandon | 44/44 |
| bulk | 103/103 (unchanged) |
| bulk-closing | 2/2 |
| disk-full | 14/14 |
| space | 18/18 |
| cancel-saved | 4/4 |
| refman | 142/142 |
| zotero-local | 85/85 |
| device | 28/28 |
| zotero-web | 95/95 |
| source-stop | 11/11 |
| atomic-abandon | 10/10 |
| copy-abandon | 9/9 |
| service lock-clears-import-memory | 15/15 (batch H unchanged) |

`@ao/library` typecheck is clean.

## Not checked
- T2's, T4's and T5's tests against the extended `withSourceStop`: they are not in this base. They are for the join.
- The service's answer to `SourceFolderNotAnsweringError` from start and dry run (T5).
- Whether a real stalled mount blocks yauzl's read, or the Zotero/Calibre database copy, the way a FIFO blocks.
