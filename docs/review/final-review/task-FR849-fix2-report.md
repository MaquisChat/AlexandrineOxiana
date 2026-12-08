# FR-849 — second fix round (Ruling R920, the FR-849 part)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-833`, branch `fr-849-bulk-copies`. Start: cce9ce5 (status was empty). End: 26f0aeb, two commits:

- cb4464a: the product mend of point 1 and its test T16L.
- 26f0aeb: the tests of points 2, 3 and 4 (T1L, OWN3F, MF1G) and a realpath failure hook in the test file's `fs/promises` mock.

All logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`.

## Per ruled point

### 1. SL-1 (a): mended, test first
- Test **T16L** (`fr837-bulk-copies.test.ts`, in the T16 loop, which now runs three cases: T10, T16, T16L, with T10 and T16 unchanged). T16 run in a library reached through a symbolic link (`useLinkedLibrary`), with the abandoned read registered under the download folder's REAL path (the spelled folder from `mkdir` turned lexically into the real one through the library root's real path). It asserts that the download `zotero-web/<att>/survey.bin` is still there when the batch's own end removes the work folder.
- Red at cce9ce5: `FR849-fix2-red.log`, `AssertionError: expected [] to deeply equal [ 'zotero-web/22222KM4/survey.bin' ]` (the stated reason). 1 failed, 45 passed.
- Mend: in `dropItemCopies` a file is skipped when `sourceFolderOutstanding(p)` OR `sourceFolderOutstanding(join(workReal, relative(work, p)))` holds, with `workReal = this.workReal ?? work`. No system call on the path judged.
- Green: `FR849-fix2-green.log`, 46 passed.
- The mutation for T16L is the mend undone: `FR849-fix2-red.log`, and again in `FR849-fix2-T1L-at-cce9ce5.log` (cce9ce5's `run.ts` with the new tests: T16L fails with the same assertion).

### 2. The check: no adapter hands the work folder's files by their real path, so no second mend
- Read: every adapter that writes into the work folder takes its folder from `ctx.workDir()`, which returns the spelled path. The archive adapter (`scan.ts` `zipItems`) unpacks into `join(await ctx.workDir(), "zip-n")`; `extractArchive` builds each entry's path with `resolve(destDir)` and `join` (no realpath); `sniff` hands the path on as given. Zotero Web downloads into `join(work, a.key)` and hands on the path `file()` returns, the `dest` it was given (or the entry path of `extractArchive` for a compressed file), again with no realpath. Zotero Local and Calibre use the work folder only for their database copies, never for an item's files. The engine's `dropItemCopies` reads the adapter's own `item.files`.
- Proof: test **T1L** (new describe at the end of `fr837-bulk-copies.test.ts`). T1 in a linked library: a duplicate archive entry b. It asserts the files were handed over in the spelled form (under `lib.root`, not under its real path) and that b's unpacked file is gone when the scan asks for c. It passes at head and also with cce9ce5's `run.ts` (`FR849-fix2-T1L-at-cce9ce5.log`, T1L passed there). So: the test is kept and no product code was changed for point 2.
- No mutation is named for this test. I added one to show it discriminates: `if (!within(work, p))` made `if (!within(workReal, p))` (the spelled half dropped) makes T1L fail: `FR849-fix2-mut-P2-realonly.log`, `expected { 'a.pdf': false, 'b.pdf': true, …(1) } to deeply equal { Object (a.pdf, b.pdf, ...) }`.

### 3. SL-2 (a): the fallback
- Test **OWN3F**. OWN3's case (a folder batch, two own PDFs and an archive), with the `realpath` of the work folder failing once (EIO) right after the work folder is made, that is in `ensureWorkDir` (armed by the `mkdir` of the batch folder, disarmed by the first failure). It asserts: exactly one realpath failed; the batch finishes with three items stored; no realpath, lstat, stat, open or rm on the person's files after their group is stored; the files still exist; the archive's unpacked folder is empty when the archive's end removes it; nothing under `.tmp` holds c's bytes.
- Under L8 (`.catch(() => dir)` made `.catch(() => "/")`): fails at `expect(calls).toEqual([])` with two realpath calls on the person's `a.pdf` and `b.pdf`. Log `FR849-fix2-mut-L8.log`.
- The mock change for it: a `realpathFails` hook in `fsHooks`, reset in `afterEach`.

### 4. SL-3 (a): a file already gone
- Test **MF1G**. As MF1 (archive [a, b with a second file, c], b a duplicate of a by bytes), with b's first file removed before b is yielded. The second file is of no known type (`b-extra.bin`, `oddBytes`), so it is not stored and only `dropItemCopies` can remove it. It asserts the batch finishes, b has a journal line, and when the scan asks for c: a, b and b-extra are gone and c is there.
- First I wrote it with a PDF as the second file (as in MF1). That version was NOT caught by L7: b's second file was then stored, and FR-837's `dropStored` removed it whatever the loop did. I changed the second file to bytes of no known type, as the second look's own example (an attachment of a type not kept) describes.
- Under L7 (`if (real === null) continue;` made `break;`): fails at the `afterEach[1].exists` assertion with `"b-extra.bin": true`. Log `FR849-fix2-mut-L7.log`.

### 5. SL-4, SL-5: accepted, nothing done.

## Product lines changed
In `packages/library/src/import/bulk/run.ts`, `dropItemCopies` only: one line adds `workReal` (the work folder's real path, or the spelled one); the single guard line is split into two: the spelling check alone, then the outstanding-read check under both spellings. 3 code lines (2 added, 1 changed), 1 comment line. No sentence a person sees was added or changed.

## Test results (each file alone, at 26f0aeb)
| file | result | duration | slowest test |
|---|---|---|---|
| `src/import/bulk/fr837-bulk-copies.test.ts` | 49 passed | 16.3 s | MO1 (FR-837 R912 2), 712 ms |
| `src/fr837-working-copies.test.ts` | 25 passed | 5.9 s | E3 (FR-837 R906 5, an edit cut by a destruction that then fails), 2087 ms |
| `src/capture/fr837-capture-copies.test.ts` | 4 passed | 4.2 s | F2 (every removal in capture-<uuid>/ fails), 565 ms |
| `src/import/bulk/bulk.test.ts` | 134 passed | 58.3 s | "keeps a batch tag and a batch collection that the user put to use, and says so", 2754 ms |
| `src/import/bulk/bulk-abandon.test.ts` | 50 passed | 20.3 s | "a 200-item run leaves no abort listener behind on the project's lock stop", 4639 ms |
| `src/import/bulk/fr825-bulk-lock.test.ts` | 6 passed | 4.4 s | 5 (the batch's work folder gone when the lock has answered), 677 ms |
| `src/import/zotero-web.test.ts` | 99 passed | 13.9 s | R83/R85 M5 (a located photo in an unencrypted coarsen project), 720 ms |

Logs `FR849-fix2-final-<file>.log`. Typecheck of `@ao/library`: passes (`FR849-fix2-typecheck.log`).

## Mutation table (each alone in `run.ts`, `fr837-bulk-copies.test.ts` run alone, restored with `git checkout --`)
| mutation | test | caught | log |
|---|---|---|---|
| the R920 1 mend undone (cce9ce5's `run.ts`) | T16L | yes | FR849-fix2-red.log, FR849-fix2-T1L-at-cce9ce5.log |
| L8 fallback `.catch(() => "/")` | OWN3F | yes (`expected [ …(2) ] to deeply equal []`) | FR849-fix2-mut-L8.log |
| L7 `continue` made `break` | MF1G | yes (`"b-extra.bin": true`) | FR849-fix2-mut-L7.log |
| (not ruled) spelled half dropped, `within(workReal, p)` | T1L | yes | FR849-fix2-mut-P2-realonly.log |

## Not done
Nothing ruled was left undone.

## Uncertain
- OWN3F makes the realpath fail on the first realpath of the batch folder after its `mkdir`. That is the call in `ensureWorkDir` today; if another realpath of the batch folder were ever added between the `mkdir` and that call, the test would fail a different call (its `failed === 1` assertion would still pass).
- MF1G uses a second file of no known type rather than a PDF, as explained under point 4; with a PDF the case does not reach `dropItemCopies` alone.
- T16L registers the read in the real spelling by turning the spelled folder into the real one in the test, as the run's own given-up reads would; it does not drive a real given-up read of the run.

## git status --short
Empty at 26f0aeb.
