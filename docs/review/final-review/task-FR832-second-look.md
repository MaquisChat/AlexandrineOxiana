# FR-832 second look at the fix round (0709b1a..2022b43, head 2022b43)

## Verdict: READY

I found no hole in the product code. Rulings 1 to 7 are built as ruled, ruling 8 is not built, and nothing else changed. Every mutation the review found surviving is now killed, or is still equivalent. The walk through a linked derived file matches 56dbf89 for every in-library file on 22,428 random trees. The findings are Minor, about tests and leftovers. None of them can leave a withdrawn participant's data on disk while the certificate says it is gone.

Findings: 0 Critical, 0 Important, 4 Minor (one is marked NEEDS A RULING).

## Findings

### Minor
**m1. The "no byte changed" proof in the several-sources test catches a moved file but not a rewritten one.** (`retention-plan-review.test.ts`, "three sources, the third made stale")
- The test hashes every file and folder under the library root, the audit log and `.tmp` included, at attempt 0's seam (after the late store) and again at attempt 1's seam. It also runs with `seams.failUndo = "trashed"`, so a stale attempt that moved a file into the trash cannot roll back quietly.
- My mutation M18 makes the stale attempt write every planned `source.json` before the check, so the roll-back has to restore a replaced file. M18 survives this test and `retention-plan-stale.test.ts`: the roll-back restores the bytes, and `failUndo` covers only `trashed`.
- Data at risk: none. The R26 roll-back puts the file back.
- But the test's claim, "the stale attempt touches nothing", is only proven for moves.
- Optional fix: a second run with `failUndo = "replaced"`, or a check that the stale attempt's marker recorded no step.

**m2. The certificate pin pins every certificate value now, but not the values of the audit entry.** (`retention-plan-stale.test.ts:401-424`)
- The certificate is pinned in full: `oldCopies` and `notice` are literal now, and each asset row is built from the stored asset, which is the input.
- Of the `retention.destroy` audit entry, the test pins only the key order and `destroyedAssets`. These values are not pinned there: `certificate` (the name), `certificateSha256` (the sha256 of the written text), `backupsToRemove` and `changes`.
- Other tests check `backupsToRemove` (stale tests, r147), and `retention-ocr-pending.test.ts` pins `changes: 4` in a different case.
- This is a small weakness.

**m3. Nothing tests that a destruction drops its files' pending viewing proxies.**
- Ruling 6 modelled the OCR drop on this proxy drop.
- My mutation M14 removes the proxy drop (`destroy.ts:167-170`). It survives all four FR-832 files, and also `retention.test.ts`, `retention-closing`, `retention-old-copies` and `export/retention-r147`.
- This is older than this branch: the line is unchanged since 56dbf89.
- Effect: the proxy queue would later refuse the entry (ORIGINAL_GONE) and remove it in a change of its own. No data is affected.
- Fix: one assertion in `retention-ocr-pending.test.ts` style.

**m4. NEEDS A RULING: OCR entries left by destructions made before this branch stay.**
- The drop keys on the assets this change marks destroyed (`destroy.ts:172`). So an entry of an original destroyed EARLIER is never touched.
- An unfailed entry like that is removed at the next `resumePending` (ORIGINAL_GONE), as before.
- A FAILED one is skipped by `runSource` (`ocr.ts:189`). It stays in `failures()` for ever, until the researcher presses Retry.
- This matters only for libraries that already hold a destruction.
- Options:
  - (a) Accept it: no library with a destruction exists outside tests.
  - (b) `failures()` and `runSource` ignore an entry whose asset is destroyed or missing.
  - (c) A destruction also drops the entries of any asset of the source that is already destroyed (my mutation M15 shows that is safe: no test changes).
- Recommendation: (a) if no build with destruction has shipped, otherwise (c).

## The checks, one by one

1. **As ruled, nothing else.**
   - `git diff --stat 0709b1a..2022b43` lists `repo/destroy.ts`, three new test files, and `retention-plan-stale.test.ts`.
   - Only two lines of an existing test changed: `oldCopies` and `notice` went from values copied out of the result to literal values. That is a stronger pin. Nothing was removed.
   - No OCR queue, worker or `ocr.ts` change (ruling 8). The `it.fails` index probe is untouched.

2. **The review's surviving mutations, applied again, each alone:**
   - R1: killed (1 test, several sources).
   - R3: killed (1, old copies read again).
   - R6: killed (1, the not-due refusal first).
   - R7: killed (3 in `destroy-rule`; `retention.test.ts` still passes 23/23, as the review predicted).
   - R26: killed (3).
   - R11, the linked rule as at 56dbf89: now killed by 4 unit tests. End to end it is still equivalent for the files destroyed; the only difference is the stray-copy name (probe B).
   - R13, R15 and R25 still survive, and are still equivalent for the review's reasons.

3. **The walk through a linked derived file.**
   - Probe A: a seeded generator made 22,428 trees: originals, some linked or destroyed; up to 8 derived files of mixed kinds, 20% linked and 12% destroyed; two parents in 15%; parents that point forward, at themselves or at nothing. Half the trees were shuffled. Planned originals were a random live subset.
   - Each tree ran with and without "include derived", 44,856 runs in all. In those runs, 11,603 trees had a linked derived file, 9,749 had two parents, and 13,702 had a forward or self pointer.
   - 8,159 runs differ, and every difference is a linked derived file that the old loop took and the new one leaves out. There is no other difference. The in-library sets are equal in every run.
   - Probe B is a hand-made source, written through a governed `source.json` write. It has original O, a linked derived text T (outside the library), T's in-library translation and proxy, a stray copy in `.tmp/trash-*` named like the translation and one named like T, and a backup.
     - With "include derived": one attempt, with no stale error out of nothing. O, O's proxy, the translation and T's proxy are destroyed and named; the stray copy of the translation is shredded and listed; the backup is named. T is left on disk and not named.
     - Without "include derived": only O and its proxy are taken. T's proxy stays, because T is not a proxy and is not walked, as for any derived text.
   - Under the 56dbf89 rule (R11 applied), the run is identical except one point: the stray copy named like T is shredded and listed there, and left now. That stray is not a copy of any file the destruction destroys: T itself is not destroyed, then or now.
   - `names` and `paths` lose T's base name and its `..` path. Backups are matched by asset id (the child's id still matches), and old copies by the child's path. So no copy of a destroyed IN-LIBRARY file goes unnamed or unshredded.

4. **The pending OCR entries.**
   - The drop is in the same `source.json` write, inside the change.
   - `assets` is `cur.assets.map(...)`, so the order is always the same and identity changes only for the assets marked here. The test is therefore right in every case: an already-destroyed planned file and a linked planned file are not marked and keep their entries (see m4). Neither can be planned today, because the planner refuses them and the rule never returns them.
   - Probe C:
     - An entry whose asset id is in no asset of the source stays. That is right: it is not a file this change destroys, and `resumePending` removes it as ORIGINAL_GONE.
     - A crash inside the change (`before-audit`) leaves the entries exactly as they were on reopen, and the destruction run again drops them.
     - A source with `pendingOcr` and no file destroyed gets the same list back. The JSON is equal, as the code shows; I did not compare the bytes of such a file directly.
   - After the destruction: `resumePending` starts nothing and writes nothing, and `failures()` does not name the file (the fixer's tests; mutations O1 to O4 and my M05, M06, M07 and M10 are killed).
   - **A job RUNNING at the destruction** (probe C, a held worker stand-in):
     - `addOcrAsset` refuses with DestroyedParentError (checked before the pending entry), so the result is ORIGINAL_GONE. The listener gets `{ok:false, code:"ORIGINAL_GONE"}`, nothing is recorded, `source.json` is byte-identical, and the worker folder is removed.
     - `recordFailure` then edits a list whose entry is already gone. The edit changes nothing, but its governed change still writes an audit entry, `store` / `asset.ocr-pending` with `changes: 0`. Before the fix the same job wrote a real removal (`changes: 1`). It is harmless, and the person sees no error.
   - Nothing outside `ocr.ts`, `assets.ts` and `destroy.ts` reads `pendingOcr`. So backups, exports and the audit trail's reading show no other change. The audit entry's `changes` count is unchanged, because no `tx.record` was added.

5. **The new tests.** Each fails for the reason it names: R1, R3 and R6 as above, and R26, R7 and the linked rows in `destroy-rule`. Each file passed three times in a row: `destroy-rule` 10/10, `plan-review` 5/5, `ocr-pending` 5/5, `plan-stale` 14/14. The "no byte changed" proof: see m1.

6. **My own mutations:** see the table.

7. **Not checked by the first review.**
   - Probe D, a crash at `before-marker-delete` (after the commit, before the `retention.destroyed` line): the next open finishes the change. Every planned file is destroyed and gone, `.tmp` is empty, the certificate exists, there is one `retention.destroy` entry, and there is no `retention.destroyed` line and no warning. This is the 56dbf89 path, unchanged; the review's notes say nothing reads that line.
   - Ruling-6 table:
     - **Delete a source** (`repo/sources.ts:895-930`): read and trashed inside the change, the whole folder. Nothing stored before it can be missed.
     - **Import undo: merges** (`import/bulk/undo.ts:144-178`, `merge.ts:196-199`): `now` is read inside the change, so nothing can be stored in between. Its derived step is one pass, and it does not drop `pendingOcr` of removed originals. Both are older than this branch; the queue's ORIGINAL_GONE path removes such an entry later.
     - **Restore** (`export/backup.ts:2271/2312`, `repo/restore.ts:620-635`): the record of destructions is read again in the commit turn, which holds the write queue. A restore runs under the maintenance hold, so no destruction can fall in between. The restore makes a new copy, so nothing stored meanwhile in the live project is lost or left. No window.

## Mutation table (each alone, restored with `git checkout --`)
"Files" are the four FR-832 test files (`destroy-rule`, `plan-review`, `plan-stale`, `ocr-pending`), plus `retention.test.ts` where noted.

| # | Mutation | Result | If it survived, what could be left behind or lost |
|---|---|---|---|
| R1 | check only the first plan item | killed (1) | — |
| R3 | retry keeps the first attempt's old copies | killed (1) | — |
| R6 | `assertDue` after the check | killed (1) | — |
| R7 | the rule in one pass | killed (3) | — |
| R26 | `some` → `every` | killed (3) | — |
| R11 | linked derived files taken again | killed (4 unit) | equivalent end to end except the stray-copy name |
| R13 | `names`/`paths` shared across attempts | survived | equivalent |
| R15 | NotFound check in the destroy loop | survived | equivalent (roll-back) |
| R25 | destroy loop reads `source.json` again | survived | equivalent (serial turn) |
| M01 | the rule returns `reached` instead of the result | killed (4) | — |
| M02 | a linked proxy's non-proxy child taken without "include derived" | killed (1) | — |
| M03 | walk stops at a linked proxy only | killed (1) | — |
| M04 | OCR drop keyed on the planned ids | survived | equivalent: planned == destroyed today |
| M05 | OCR drop for every entry of the source | killed (2) | — |
| M06 | OCR drop after `writeSourceFile` | killed (3) | — |
| M07 | empty list kept as `[]` | killed (1) | — |
| M08 | lock check moved into the change, after the plan check | survived | equivalent: locked reads fail with ProjectLockedError anyway |
| M09 | check ignores "include derived" | killed (11) | — |
| M10 | OCR drop leaves failed entries | killed (3) | — |
| M11 | the rule does not skip destroyed files | killed (2) | — |
| M12 | check never stale on a derived file | killed (12) | — |
| M13 | one retry only | killed (1) | — |
| M14 | pending proxies not dropped | survived (also `retention`, `closing`, `old-copies`, `r147`) | a stale proxy entry, removed later by the proxy queue (m3) |
| M15 | OCR drop keyed on every destroyed asset of the source | survived | none (it would also clean m4's leftovers) |
| M16 | check skips the last source | killed (12) | — |
| M18 | stale attempt rewrites `source.json` before the check | survived | none: the roll-back restores it (m1) |

M03 as first written looped for ever (my mutation's fault: the linked proxy was never marked reached). I rewrote it on the parent condition; no stray process was left.

## Runs (each alone, foreground, `nice -n 10`)
| Run | Result |
|---|---|
| `src/repo/destroy-rule.test.ts`, 3 times | 10 passed each time |
| `src/retention-plan-review.test.ts`, 3 times | 5 passed each time |
| `src/retention-ocr-pending.test.ts`, 3 times | 5 passed each time |
| `src/retention-plan-stale.test.ts`, 3 times | 14 passed each time |
| `src/retention.test.ts` | 23 passed |
| `src/retention-closing.test.ts` | 10 passed |
| `src/retention-old-copies.test.ts` | 41 passed |
| `src/export/retention-r147.test.ts` | 37 passed |
| OCR queue: `src/service-support.test.ts` | 31 passed |
| OCR queue: `src/import/queues-closed.test.ts` | 2 passed |
| OCR queue: `src/job-journal-paths.test.ts` | 26 passed |
| service `src/fieldwork-governance.test.ts` | 31 passed |
| library typecheck and service typecheck | both clean |

## Not checked
- Byte-for-byte comparison of a `source.json` that has `pendingOcr` and no destroyed file. I reasoned it from the code (an equal list goes back) rather than probing it.
- The other rows of the ruling-6 table beyond the three named.
- `server.test.ts` and `retention-confirm.test.ts`: not run this time.
- N1 timing (ruled out of scope).

## Clean-up
- My probe file `packages/library/src/fr832-second-look-probe.test.ts` was removed by exact name.
- `git status --short` is empty, and nothing was committed.
- My scratch files are in my own scratchpad folder `fr832sl/`: `mut.py`, `specs.py`, `specs.json` and `specs2.json`.
