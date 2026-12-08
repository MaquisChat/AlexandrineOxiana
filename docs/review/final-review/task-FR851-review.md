# FR-851 review (adversarial): the overwrite acts only on what it checked

**Verdict: READY WITH FIXES** (one Important finding, which needs tests only; no product code change is required).

Reviewed: branch `fr-851-overwrite-guard`, worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, head 0694459 on base 85f70f9.
I read the whole diff, the rulings for FR-851 (`task-R27-rulings.md`), the design (`design-FR851.md`) and the builder's report.
Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/` and are named `FR851-rev-*.log`. Paths below are under `packages/library/src/` unless written in full.
At the end `git status --short` was empty and HEAD was still 0694459. I committed nothing.

## 1. Does the change match the design and the rulings?

Yes, line for line, apart from the deviations below. These match the design:
- `OVERWRITE_FLAGS`, `FileId`, `NotTheCheckedFile` (no `code`), and `sameFile` (inode only on Windows: Q1 (a)).
- The seam comes first in `openForOverwrite`.
- `folderStill` runs before each child in both walks.
- The lstat compare runs before the `rm`.
- `expect` in `shredPath`, and the stray copies' identities (Q2 (a)).
- The helper has no fallback after `NotTheCheckedFile`.
- `rebuild.ts` `openToOverwrite`.
- `strayCopies`' new type, with the certificate still mapping `s.path`.

Every caller of `openForOverwrite`, `overwriteThrough` and `shredPath` was checked by grep. No overwrite path is left outside the guard (the only other "r+" open is `repo/io.ts:241` `truncateDurable`, which the design puts out of scope).
Nothing more was built: there is no new seam, no change to Node's recursive removals (Q4), no refusal of files with several links (Q5), and `shredPath` still stops at its first failure (Q6). No existing test was changed. `pnpm --filter @ao/library typecheck` exits 0 (`FR851-rev-typecheck.log`).

The deviations the builder named:
1. **`overwriteFile` goes through the internal `openChecked`, not `openForOverwrite`.** Harmless. At the base `shredPath` ran the seam once and then `overwriteFile` opened without it, and that is still so. The guarded code is the same. Mutation 3 is caught by 5 tests.
2. **`folderStill` is exported.** Harmless. Its only importer is `destroy-jobs.ts`, which the design itself names.
3. **The handle is also closed when `fh.stat` fails.** This is an improvement. It is not tested, which is acceptable because a failing fstat cannot be made to happen here.
4. **NF4 swaps at `afterRm`, and the mock wraps `rm`, not `readdir`.** Harmless and correct. With the swap at `afterClose`, the compare before the `rm` would refuse first (kind "other"), so the design's `kind === "folder"` could not hold. Mutation 5a shows NF4 now pins `folderStill`.
5. **NF10 has no hook.** Harmless: it asserts `opens > 0` and `opens === closes`, and mutation 9 is caught.
6. **NF11 uses a stand-in worker and a class-shape check.** Sound. I read `apps/library-service/src/errors.ts` `toApiError`: every mapping there is by `instanceof` of a named class, by `code`, by `isDiskFull` (which walks `code` and `cause`), or by `name === "ZodError"`. An error whose class extends `Error` directly, with no `code` and no `cause`, lands on the general sentence.

Deviations the builder did not name: none found in product code. Two differences in the tests:
- The design says mutation 10 is caught by "NF1 (`code`), NF11". Only NF1 catches it, because NF11 swaps in a hard link, which never raises ELOOP. This is harmless, since NF1 catches it by assertion (see M-10).
- The design says mutation 12 is caught by "S2, S3, FB1 (existing)". That is false (finding F3).

## 2. Findings

### F1. Important: the identity half of `folderStill` has no test, and without it a person's folder is zeroed and removed
- **What is wrong.** `fs/shred.ts:112` refuses a folder that is no longer a directory **or** no longer the same directory. Every test that swaps a walked folder (NF4, NF7) swaps that folder itself for a **symbolic link**, so `isDirectory()` alone already refuses it. Nothing tests the case where the identity compare is the only guard: a folder **above** the walked folder (the walk's start, still inside the walk) swapped for a link to a person's folder that holds a real folder of the same name. In that case the next `lstat` meets a real directory.
- **Evidence (mutation M-13 and probe).** Mutation M-13 reduced line 112 to `if (!st.isDirectory()) throw …`. The whole branch file still passes: 13 of 13 (`FR851-rev-13.log`).
- **The probe** was `zz-probe-FR851-ancestor.test.ts`, with the same `node:fs/promises` wrap as the branch's test file. It is now removed.
  - P1: `shredPath(<aside>)`, where `<aside>/F/` holds `x.bin` and `y.bin`. After the `rm` of the first child, `<aside>` is replaced by a symbolic link to the person's folder `P`, which holds `F/x.bin` and `F/y.bin`.
  - P2: the same, through `removeStaleEntry` (the sweep's `overwriteEach`), with the swap at `afterClose` of the first file.
  - At head both pass: P1 rejects with kind "folder", and the person's files are identical (`FR851-rev-probe-1-head.log`).
  - Under M-13 both fail. In P1 `shredPath` **resolves**, and the person's `F/x.bin` and `F/y.bin` are both gone: `y.bin` was zeroed and removed, then Node's recursive `rm` of `<aside>/F` removed the folder through the link. In P2 the person's files changed (`FR851-rev-13-probe.log`).
- **What a fix must do.** Add a test, in both walks, that swaps an ancestor of the walked folder (or the walked folder itself, for a person's real folder moved in by rename) so that the `lstat` at the folder's name meets a real directory. Assert the refusal (kind "folder" for `shredPath`), and assert that the person's files are present and identical. The probe's P1 and P2 can be taken over as they are.
- **Code change needed:** tests only. The product code is right.

### F2. Minor: a walked folder that someone else removes during the walk now makes `shredPath` reject (ENOENT)
- **What is wrong.** Before, a child's missing `lstat` returned, and the final `rm(..., { force: true })` succeeded, so `shredPath` resolved. Now `folderStill`'s `lstat` throws ENOENT, as the design's "an lstat error is thrown as it is" says.
- **Evidence.** Probe P3 shows it: `shredPath(<aside>)` rejects ENOENT when `<aside>/F` is removed after its first child (`FR851-rev-probe-1-head.log`, "P3 result: rejected ENOENT").
- **Reach.** I found no caller where this turns a destruction that worked into one that fails:
  - before the change, `destroyAside` runs only on jobs that have ended (`j.left`), and nothing else removes a set-aside folder;
  - after the change, `endDestruction` swallows the error;
  - the sweep never throws;
  - `export`'s and `backup.ts`'s folder shreds either `.catch` the error or shred folders that only they own.
- **What a fix would do.** Either treat ENOENT in `folderStill` as "the walk is over" (this is safe: a missing name follows nothing), or leave it and state it in the papers.
- **Code change needed:** a product-code change if it is mended; none if it is stated. See question Q-B.

### F3. Minor: the seam's place in `openForOverwrite` (seam first, before any open) is pinned by no test
- **Evidence (mutation M-12).** I moved the seam after `openChecked`, with the handle closed before the throw. `fr837-working-copies` still passes 25 of 25 (S2, S3), and `index/destroyed-text-files` passes 14 of 14 (`FR851-rev-12.log`, `FR851-rev-12b.log`). FB1 does not go through `openForOverwrite` at all: the helper uses `shredPath`, whose seam is its own line.
- **Effect.** This is a test seam only, and the order has no effect on a person's files. The design's section F claim that existing tests catch it is false.
- **What a fix would do.** Add a test that counts opens when the seam fails (zero expected), or drop the claim from the papers.
- **Code change needed:** tests only.

### F4. Minor: the device half of `sameFile` and the O_NONBLOCK flag have no test
- **Evidence.** M-16 (`true || st.dev === id.dev`) and M-17 (O_NONBLOCK dropped) both leave 13 of 13 passing (`FR851-rev-16.log`, `FR851-rev-17.log`).
- **Why this is accepted.**
  - Making the same inode number appear on two devices within one test is not practical. It is the far-fetched case, and a rename cannot cross devices.
  - On Linux, opening a FIFO with O_RDWR does not wait whether O_NONBLOCK is set or not, so no Linux test can tell. The design keeps the flag as a free precaution for macOS (S-7).
- **What a fix would do.** Nothing in code. If a Mac test run ever exists, it should get a FIFO test.
- **Code change needed:** none.

### F5. Minor: some assertions are weaker than the test names
- NF9 asserts that the first destruction rejects, but not with what. M-8 and M-14 show the rejection comes from the guard today, but a future unrelated rejection would also satisfy it. Fix: assert `instanceof NotTheCheckedFile`.
- NF3 does not assert `kind`.
- NF12 covers `shredPath` and a direct `openForOverwrite`, not the sweep's `overwriteEach` or the strays path on an unswapped file. Those are covered by the existing tests S1 and S5 (`fr837-working-copies`) and by `retention.test.ts` "also destroys its media proxies, trashed copies…", which I re-ran: 23 of 23 pass (`FR851-rev-run-retention.log`).
- Fix: tests only.

### F6. Minor (process): the full library suite and the library-service suite were not run, though design G asks for both
- The builder ran 42 chosen files. Of the 19 library files that mock `node:fs/promises`, I also ran the two that touch the shred paths and that the builder had not run: `import/bulk/bulk-abandon` (50 of 50 pass; it records the `lstat` and `open` calls) and `export/backup-read-fails` (1 of 1). The other mocks pass their arguments on (`repo/linked-file.test.ts:19`).
- No service file changed.
- **Code change needed:** none. It is a step to run before merge (question Q-C).

### Attacks tried that found nothing new (beyond what the design accepts)
- (a), the person's files:
  - a symbolic link or a hard link renamed in at the last part (NF1, NF2, NF6);
  - a swap in the middle before the open (NF3);
  - a swap of the walked folder (NF4, NF7) and of an ancestor (probe P1, P2);
  - a swap during a long overwrite before the `rm` (NF5);
  - the helper's fallback (NF8);
  - the stray copies (NF9);
  - a socket renamed in: the open fails with ENXIO, thrown as it is, the same as at the base.
  - A hard link renamed in is overwritten by a later pass, as Q5 (a) accepts.
- (b), removal while read: no removal is moved earlier. A refusal only leaves more in place.
- (c), copies left readable: a refused file is either moved away by the other program (beyond the app, as accepted), or left for a bounded retry: the marker (R26), a destruction's retry (NF9's second run zeroes the moved stray), or the sweep. A refused set-aside file in the sweep is removed plainly with its entry, which matches design D.
- (d), crash-safety: no mutation was added or reordered. A refusal inside the destruction's change throws before the certificate, and the change rolls back (NF9). The strays already overwritten before the refusal stay destroyed, as with any failure at the base.
- (e), false refusals:
  - `index/rebuild.ts` and `shredIndexFile` never throw, and a SQLite `-wal` recreated between the two calls is now left, not zeroed under a live connection;
  - the in-place shred against its writer's rename is S-9, accepted (Q6);
  - `folderStill` compares an `lstat` with an `lstat` (same kind of call), so only `openChecked` compares `lstat` with `fstat`.
  - I re-ran `fr834-destroy-ends-jobs` (27 of 27), `fr837-working-copies` (25 of 25) and `retention` (23 of 23): all pass.
  - The Mac file systems could not be tried here (see Q-A).

## 3. Mutation table

Each mutation was made alone in the product file, run against the named test file, and restored with `git checkout -- <file>`. `git status --short` was empty after each.

| # | Mutation | Test file run | Result | Caught by | Log |
|---|---|---|---|---|---|
| 1 | O_NOFOLLOW dropped from `OVERWRITE_FLAGS` | fr851 | caught | NF1 | FR851-rev-1.log |
| 2 | identity compare dropped in `openChecked` (`isFile()` kept) | fr851 | caught | NF2, NF3, NF6 (hard link), NF8, NF10, NF11 | FR851-rev-2.log |
| 3 | `overwriteFile` opens with its own `fsp.open(path, "r+")` | fr851 | caught | NF1, NF2, NF3, NF8, NF11 | FR851-rev-3.log |
| 4 | `overwriteEach` passes a fresh `stat` taken after the hook | fr851 | caught | NF6 (hard link) | FR851-rev-4.log |
| 5a | `folderStill` removed from `shredPath`'s loop | fr851 | caught | NF4 | FR851-rev-5a.log |
| 5b | `folderStill` removed from `overwriteEach` | fr851 | caught | NF7 | FR851-rev-5b.log |
| 6 | compare before the `rm` removed | fr851 | caught | NF5 | FR851-rev-6.log |
| 7 | unconditional fallback restored in `stored-copies.ts` | fr851 | caught | NF8 | FR851-rev-7.log |
| 8 | `destroy.ts` back to `shredPath(s.path)` | fr851 | caught | NF9 | FR851-rev-8.log |
| 9 | no `close` before the mismatch throw | fr851 | caught | NF10 | FR851-rev-9.log |
| 10 | ELOOP passed through unwrapped | fr851 | caught | NF1 (not NF11, contrary to the design) | FR851-rev-10.log |
| 11 | device compared on Windows too | not runnable here (Windows) | n/a | NF12 on a Windows build | n/a |
| 11b | Linux part of 11: `shredPath`'s `lstat` not bigint (number against bigint) | fr851 | caught | NF3, NF4, NF5, NF9, NF11, NF12 | FR851-rev-11b.log |
| 12 | seam moved after the guarded open in `openForOverwrite` | fr837-working-copies; index/destroyed-text-files | **NOT caught** | none (F3) | FR851-rev-12.log, FR851-rev-12b.log |
| 13 (own) | `folderStill` checks `isDirectory()` only, not the identity | fr851; probe | **NOT caught** by the branch's tests; caught by probe P1 and P2 | none (F1) | FR851-rev-13.log, FR851-rev-13-probe.log |
| 14 (own) | `expect` check in `shredPath` removed | fr851 | caught | NF9 | FR851-rev-14.log |
| 15 (own) | `sameFile` with `||` in place of `&&` | fr851 | caught | NF2, NF3, NF5, NF6 (hard link), NF8, NF9, NF10, NF11 | FR851-rev-15.log |
| 16 (own) | device never compared (`true ||`) | fr851 | **NOT caught** (accepted, F4) | none | FR851-rev-16.log |
| 17 (own) | O_NONBLOCK dropped | fr851 | **NOT caught** (cannot be seen on Linux, F4) | none | FR851-rev-17.log |
| 18 (own) | helper never falls back (every error treated as a swap) | import/bulk/fr837-bulk-copies | caught | FB1 | FR851-rev-18.log |

Each catch was by assertion, not by a time-out.

### Test runs at head, with each file's slowest test

| File | Result | Slowest test |
|---|---|---|
| fs/fr851-overwrite-opens-what-was-checked | 13 of 13 | NF11, 155 ms |
| fr837-working-copies | 25 of 25 | E3, 2074 ms |
| fr834-destroy-ends-jobs | 27 of 27 | "13. a job held in its finish step…", 4122 ms |
| retention | 23 of 23 | "also destroys its media proxies, trashed copies…", 318 ms |
| import/bulk/bulk-abandon | 50 of 50 | "a 200-item run leaves no abort listener behind…", 4620 ms |
| export/backup-read-fails | 1 of 1 | its single test, 147 ms |

The builder's four tests of 10 to 11 s (`index/destroyed-text*`, `repo/rollback-rerun`) are bounded waits by their names. I did not re-time them.

## 4. Questions for the coordinator

**Q-A. The press point (Ruling Q7) on the Mac.** Only ext4 and tmpfs could be run. The builder's argument is sound as far as it goes:
- on POSIX, libuv copies `st_dev` and `st_ino` unchanged;
- macOS `rm -P` makes the same `lstat`/`fstat` compare;
- so does `fts`;
- the library already ships the same compare in `import/watch.ts`.

The argument does not cover a library inside a cloud-synced folder (iCloud Drive "optimize storage", or a File Provider such as Dropbox or Google Drive). There an open could materialise a dataless file between the two calls. I believe that happens in place, with the same file id, but it is not shown.
- (a) Accept as argued, and add a Mac run of NF12 (plus one file under an iCloud Drive library) to the next rehearsal's checklist.
- (b) Hold the merge until a Mac run exists.
- (c) Accept without a further check.

**Recommendation: (a).** A false refusal is loud: the destruction fails with the general sentence, and nothing is lost. The rehearsal can show it before release.

**Q-B. F2, ENOENT from `folderStill` during a walk.**
- (a) Leave it as designed, and state in the papers that a walked folder removed by someone else now fails the shred.
- (b) Treat ENOENT in `folderStill` as the end of that folder's walk (about 2 lines, plus a test like probe P3).

**Recommendation: (b).** It is safe, because a missing name follows nothing. It brings back the base behaviour for a vanished folder, and the cost is small. (a) is also acceptable, since no reachable caller turns it into a failed destruction.

**Q-C. F6, the suites design G names.**
- (a) Before the merge, run the full library suite and the library-service suite once (one file at a time if the owner's rules require it).
- (b) Accept the 42 files plus my 6 re-runs.

**Recommendation: (a),** because 19 library files mock `node:fs/promises` and only 6 of them were run.

**Q-D. F1, F3 and F5, the tests to add.**
- (a) The builder adds the ancestor-swap tests (F1, for both walks), the stronger assertions (F5), and a seam-order test (F3) on this branch, with no product change.
- (b) Only F1 now; F3 and F5 are listed.

**Recommendation: (a).** All three are tests only and small. F1 is the one that matters: it is the only guard whose removal leaves a person's folder zeroed and removed with every test green.
