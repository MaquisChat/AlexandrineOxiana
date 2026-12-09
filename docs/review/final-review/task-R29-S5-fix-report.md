# Round 29, stage S5: fix report (rulings M-1 to M-10)

Worktree `.claude/worktrees/fr-833`, branch `r29-s5-in-place`. Checked first: head a591dd2, branch right, status empty.
Not pushed. No git stash used. Nothing under docs/ touched. `lock-overwrites.ts` unchanged. No dependency added.

Commits (head 1e6b9e8):
- 246b04a `FR-828 Part 0 / FR-868: no removal reads or removes through a link (M-1)`
- b73712f `... the lock's listener is armed on the project's current stop (M-2)`
- e2ab01b `... a try whose folder in place a lock took ends quietly only when it is gone (M-3)`
- 3e09c8c `... pin the bound of a lock's zeroing and the hard-link case (M-4, M-5)`
- 1e6b9e8 `... endAtLock's comment says what an owner's try in flight meets` (comment only)

At the end `git status --short` is empty and `ps` shows no vitest, tsc or node process of mine.

## Rulings

| Ruling | State | Where |
|---|---|---|
| M-1 (a) `shredPath` last removal = plain `fsp.rmdir`, second checked walk on ENOTEMPTY/EEXIST, at most HELD_PASSES (2) walks, ENOENT/ENOTDIR done, other answers thrown | done | fs/shred.ts:369-404 (loop at 369, rmdir at 397); comment at the doc of `shredPath` (above line 359) |
| M-1 (b) `removeHeldFolder(path, id, untilMs?)`, `lstat` identity check before each entry's removal and before `rmdir`; returns when gone / not a directory / other identity; no check before `readdir` | done | fs/shred.ts:294 (`stillTheFolder`), 318-344; only caller `removeBounded` passes `e.id` (destroy-jobs.ts:555) |
| M-1 (c) twin deleted; `endAtLock` and `asideAtLock` hand `rmSync(path, { recursive: true, force: true })` for both kinds | done | destroy-jobs.ts:362 and 584, comments say "no recursive removal of a held place's own path OUTSIDE a lock's synchronous step" and why |
| M-1 (d) tests T1-T8 | done | fr828-lock-aside.test.ts:833-988 and 1182-1276 |
| M-1 (e) mutations H1-H3, S1-S4, L1, L2 caught by assertion | done | table below |
| M-2 `Ends.lockStopNow`, `ownerEnds` gives it, `watchAside` arms on it | done | destroy-jobs.ts:82 (type), 303-307 (`watchAside`), 454 (`leaveAside` comment); retention.ts:386 |
| M-3 quiet end only when the folder is really gone from its place | done | destroy-jobs.ts:274-281 (`shredAside` catch), 436 (`stillAt`), `asideAtLock` comment above 337 |
| M-4 test of the bound of `asideAtLock`'s zeroing | done | fr828-lock-aside.test.ts:1429 |
| M-5 hard-link variant of 10a | done | fr834-destroy-ends-jobs.test.ts:713 (`10a-link`) |
| M-6 | settled by M-1 (c), T6, T7 | |
| M-7 | not built (as ruled); one sentence in the helper's comment | fs/shred.ts doc of `removeHeldFolder` |
| M-8 | nothing beyond M-1 and M-3 | |
| M-9, M-10 | not built (as ruled) | |

Small choices inside the rulings, said plainly:
- `stillTheFolder` (the helper's check) treats an `lstat` answer of ENOTDIR (a part of the path above is no longer a
  folder) like ENOENT: the path is gone, return. Any other `lstat` error is thrown, as ruled.
- `stillAt` (M-3, synchronous, in destroy-jobs.ts) treats an `lstat` error other than a missing name as "the folder
  is still there" (so the error goes to the owner): it does not end the try quietly on an unknown answer.
- In `shredPath` the second walk is the same loop as the first, including its `readdir`: if the path vanished between
  the ENOTEMPTY answer and the second `readdir`, that `readdir` error is thrown, as a first walk's would be.
- `NotTheCheckedFile` is no longer imported in destroy-jobs.ts (M-3 no longer looks at the error's kind).

## How each swap is staged

Spies on the file-system calls only (the test file's existing mocks of `node:fs` and `node:fs/promises`, which call
the real functions); no new member on `shredSeams` and no new product seam.
- T2 (second entry): the hook `afterRemoval` (run right after each `fsp.rm`/`fsp.rmdir` ends, before its caller goes
  on) swaps the folder after the FIRST entry's removal has ended, so the next step is the helper's check before the
  second entry. T2 (rmdir): the same hook after the SECOND entry's removal; the next step is the check before `rmdir`.
- T1: the link is put at the path before the call (the id is the real folder's, taken before the swap).
- T3 and T4: `afterRemoval` of the subfolder's (T3) or top folder's (T4) last child, i.e. after that child was
  overwritten and removed and right before the folder's own last removal.
- T5: the hook `readdir` on the third read of the set-aside name (first try's walk, the one try again's walk, then the
  helper's first step inside `removeBounded`), i.e. after `removeBounded`'s synchronous identity check.
- T6 and T7: the existing seam `lockOverwriteSeams.onHold` (between the hold's opens and the removal).
- T8: the hooks `rmdir` and `rm` on the folder itself (right before its last removal, whichever call the code makes,
  so that mutation S1 meets the same writer).
- M-3 (iii): `rmSync` of `node:fs` made to throw EPERM once for the place (new hook `rmSyncFails` in the test's mock).
- The swap moves the walked folder to a `moved-<uuid>` folder inside the test's own temporary library folder. Every
  target is `target-<name>-<uuid>` there, holding `keep.txt` and `keepdir/k.txt`; `intact()` checks both exist with
  their content.

## Red runs before each product change (logs in the shared scratch folder r29)

- M-1: S5-fix-1-red-M1.log. All new M-1 tests fail by assertion (T1, T2 x3, T3, T4, T5, T6, T7, T8 x2: "expected
  false to be true", T8 second: "expected 3 to be 2"). The two adapted bound tests ("written into again at every try",
  "without a bound") time out at 30 s against the old code: the old signature `(path, untilMs)` read the new `id`
  argument as the bound, so the writer never stopped. That is the signature change, not a product behaviour.
- M-2: S5-fix-4-red-M2.log: "expected [ Array(1) ] to deeply equal []" (a plain name under `.tmp` at the lock).
- M-3: S5-fix-7-red-M3.log: (i) fails ("expected Error: ENOTDIR … lstat … to be 'resolved'"); (ii) and (iii) pass on
  the code before the change (they pin what the new condition must keep: (ii) the quiet end with an earlier failure the
  lock cannot hold, (iii) the throw when the folder is still there). Their red is shown by B2, MNTF and the others below.
- M-4 and M-5 are tests only. M-4 passes on the product (S5-fix-10-M4.log); its red is mutation O12. 10a-link passes on
  the product (S5-fix-11-M5.log, S5-fix-12-M5b.log): it pins the accepted behaviour.
- Green after each: S5-fix-2-green-M1.log (35/35), S5-fix-5-green-M2.log (36/36), S5-fix-8-green-M3.log (39/39);
  typechecks S5-fix-3-tc-M1.log, S5-fix-6-tc-M2.log, S5-fix-9-tc-M3.log, S5-fix-13-tc-M45.log clean.

## Mutation table

Each alone, applied by S5-fix-mutations.py.txt through S5-fix-mut.sh, run against src/fr828-lock-aside.test.ts (40
tests), restored with `git checkout --`, status empty after each. Logs S5-fix-mut-<id>.log. NONE timed out; every
one is caught by assertion.

| Id | Mutation | Caught by |
|---|---|---|
| H1 | helper's check before an entry's removal dropped | T1, T2 link, T2 folder, T5 |
| H2 | helper's check before `rmdir` dropped | T2 rmdir (empty folder) |
| H3 | helper ignores the identity | T2 folder, T2 rmdir |
| S1 | `shredPath` last removal back to recursive `fsp.rm` | T3, T4, T8 x2, B1, W11 in place last removal |
| S2 | no second walk | T3, T8 x2 |
| S3 | second walk replaced by a plain recursive removal of what is inside | T8 (first) |
| S4 | no limit of walks | T8 (second) |
| L1 | `endAtLock` removal entry by entry then `rmdirSync` | T6 |
| L2 | `asideAtLock` removal entry by entry then `rmdirSync` | T7 (also M-3 (iii), whose forced `rmSync` failure is then never reached) |
| A1 | `watchAside` on the captured stop | M-2 test |
| B1 | condition narrowed to the folder error only (kept `stillAt`, added `err instanceof NotTheCheckedFile && err.kind === "folder"`) | M-3 (i) |
| B2 | "really gone" part dropped (`taken && inPlace`) | M-3 (iii) |
| O12 | `at: Date.now() - 1e9` in `asideAtLock` | M-4 test |
| M14 | `endAtLock` plain `rmSync` (adapted to the new line) | W10, close drain, W10 in place, T6, M-3 (iii) |
| M15 | no listener | 17 tests |
| MW | brief's `watchClose` | close drain test |
| MCLR | `asideAtLock` keeps `j.aside` | lock before in place, T7 |
| MNTF | in-place quiet end dropped (adapted: the `stillAt` line) | W11 in place x2, M-3 (i), M-3 (ii) |
| MRB | `removeBounded` recursive (adapted: `e.id` in the line) | A2, T5 |
| O1 | identity dropped in `asideAtLock` | swapped-name test |
| O2 | identity dropped in `endAtLock` | swapped-name test |
| O7 | `activeTemp.delete` dropped | lock before, queue folder, setAside-before |
| O8 | `placeHolder` dropped | W11 in place x2, lock before in place, W11 in place last removal, T7 |
| O11 | other projectId in `asideAtLock` | 11 tests |
| O16 | `lockDrains.get(root)` dropped | close drain test |
| O18 | ENOTDIR not "done" | T3, T4 (the older "last removal in place" test no longer catches it: under M-3 that try ends quietly because the folder is gone) |
| O19 | bound ignored | helper bound test |
| O22 | other projectId in `endAtLock` | W10, W10 in place |
| O24 | `at` far in the past in `endAtLock` | owner try in flight |

Adapted edits: M14, MNTF, MRB (their lines changed); B1 adds the `NotTheCheckedFile` import back. L1/L2 add
`readdirSync`, `rmdirSync` to the import of `node:fs`.

## Final runs (foreground, nice 10, one file per command)

| File | Result | Log |
|---|---|---|
| src/fr828-lock-aside.test.ts x5 | 40/40 each (tests about 9.0 s, about 12 s wall) | S5-fix-final-aside-1..5.log |
| src/fr828-lock-overwrite.test.ts | 30/30 | S5-fix-final-lockow.log |
| src/fr828-fill-syncs-and-closes-once.test.ts | 2/2 | S5-fix-final-fillsyncs.log |
| src/fs/fr828-held-copies.test.ts | 15/15 | S5-fix-final-heldcopies.log |
| src/fs/fr851-overwrite-opens-what-was-checked.test.ts | 24/24 | S5-fix-final-fr851.log |
| src/destroy-jobs-retry.test.ts | 19/19 | S5-fix-final-retry.log |
| src/fr837-working-copies.test.ts | 25/25 | S5-fix-final-fr837.log |
| src/fr834-destroy-ends-jobs.test.ts | 40/40 (39 + 10a-link) | S5-fix-final-fr834.log |
| src/fr834-review-fix.test.ts | 26/26 | S5-fix-final-fr834rf.log |
| src/fr825-worker-lock.test.ts | 56/56 | S5-fix-final-fr825.log |
| src/fr828-own-process.test.ts | 69 passed, 1 skipped (K20, expected) | S5-fix-final-ownproc.log |
| src/export/project-export.test.ts | 24/24 | S5-fix-final-projexport.log |
| src/export/project-export-read-fails.test.ts | 4/4 | S5-fix-final-projexport-rf.log |
| typecheck packages/library | clean | S5-fix-final-tc-library.log |
| apps/library-service src/fr828-service-lock-overwrite.test.ts | 2/2 | S5-fix-final-svc-lockow.log |
| apps/library-service src/fr825-service-lock.test.ts | 10/10 | S5-fix-final-svc-lock.log |
| typecheck apps/library-service | clean | S5-fix-final-tc-service.log |

No test failed by a time-out in the final runs. Why the two export files: of the callers of `shredPath`, only
export/project-export.ts hands it a FOLDER outside destroy-jobs.ts (a stale partial export folder, the export's `root`
after a failure, its `workDir`, the `finalRoot` after a close); project-export.test.ts covers the partial sweep and
the export's clean-up, project-export-read-fails.test.ts the failed export. backup.ts, restore.ts, txn.ts, mutate.ts,
stored-copies.ts, worker-client.ts and repo/destroy.ts hand it files (archives, temp files, assets, written outputs,
stray copies) by reading; fr851 (in the list) calls `shredPath` on folders directly.

## Timing bounds and margins

- Destruction bound B = 300 ms in the new file.
- M-4: asserts the fill starts at or after t0 + 300 - 2 ms (t0 is taken before `lockProject`, the entry's time inside
  it; 2 ms allows a timer that fires a millisecond early) and that the held descriptor still reads the marker at
  t0 + 200 ms (100 ms before the earliest bound). The check time is always before the bound whatever the machine's
  speed (the bound counts from a time at or after t0). The test took 438-454 ms in the five runs. A slow machine
  only delays the fill; it cannot make it early.
- Helper bound test: 300 ms, asserted 290 to 5 000 ms; measured 315-319 ms.
- Owner try in flight (unchanged): lock bound 1 500 ms, test 1 613-1 627 ms.
- Waits with conditions: `overwritesSettled(…, now + 5 000)`, `within(h.shredded, 1 000)`, T5's `until(held empty,
  5 000)` (the one try again after 50 ms). 10a-link: `overwritesSettled(…, now + 10 000)`.

## `git diff --stat a591dd2..HEAD`

```
 packages/library/src/destroy-jobs.ts               |  77 ++-
 packages/library/src/fr828-lock-aside.test.ts      | 531 +++++++++++++++++++--
 .../library/src/fr834-destroy-ends-jobs.test.ts    |  57 ++-
 packages/library/src/fs/shred.ts                   | 119 ++---
 packages/library/src/retention.ts                  |   8 +
 5 files changed, 673 insertions(+), 119 deletions(-)
```

## Test lines removed or changed

- fr828-lock-aside.test.ts, the twin's test ("the synchronous twin: a path that has become a file is left; …") is
  REMOVED with the twin (M-1 (c)). What it pinned for the lock's synchronous step is now pinned by T6 and T7 (a link
  is removed as a link); the "file at the path is left" part has no synchronous remover left to pin.
- The five builder helper tests are kept and adapted only to the new signature: each takes `idNow(f)` and passes it
  (`removeHeldFolder(f, id)` / `removeHeldFolder(f, id, Date.now() + 300)`). The "without a bound" test's title drops
  "(shredPath's last removal)", which is no longer true (shredPath no longer calls the helper). Assertions unchanged.
- The import of `removeHeldFolderSync` is removed; `shredPath`, `FileId`, `PASS` and `symlinkSync` are imported.
- The test file's mock of `node:fs` gains a hook `rmSyncFails` (pass-through unless set); afterEach resets it and
  `lockOverwriteSeams.log`.
- fr834-destroy-ends-jobs.test.ts: only additions (the 10a-link test, imports of `readdirSync` and
  `lockOverwriteSeams`). Test 10a itself is unchanged.
- No other existing assertion is changed.

## M-5: which test pins the destruction's own overwrite by name

Tests "1. a PLAIN project …" and "2. an ENCRYPTED, unlocked project …" in fr834-destroy-ends-jobs.test.ts make hard
links to every file of the job's work folder (`linksTo`) before the destruction, with no lock, and assert through those
second names that each file reads zeros at its full length (`overwritten(links)` equal to all true). So "the
destruction's own try (no lock) overwrites a file by name whatever its link count, so that a second name reads zeros"
is pinned; no new test was needed.

## What I could not check

- macOS and Windows (not run here).
- A real queue item (OCR, viewing copy, transcript edit) cut and locked through the real queues.
- `ownerEnds.lockStopNow` end to end through `destroyRaw` with a lock and an unlock before the cut: the M-2 test builds
  the same `lockStopNow` itself (`() => kit.repo.lockStopOf(p.id)`); retention.ts is covered by the typecheck and the
  fr834 and fr825 runs, not by a test that fails without it.

## What I am unsure of

- O18 is now caught only by T3 and T4 (shredPath's own `rmdir` meeting a link). The helper's `rmdir` ENOTDIR answer is
  only reachable there after a swap between its check and its `rmdir`; no test isolates that answer in the helper.
- M-3 (iii) is staged by making `rmSync` throw EPERM; a real refusal (a file held open the system will not remove)
  could leave the folder partly emptied rather than untouched. The rule (folder still at its place: thrown to the
  owner) is the same either way.
- `stillAt` reads an `lstat` error other than ENOENT as "still there". That keeps a doubtful case loud; the coordinator
  may prefer the opposite.
