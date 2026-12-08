# FR-851: builder's report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`. Branch `fr-851-overwrite-guard`, made from 85f70f9.
**Head: 0694459** (one commit: tests and mend together). Not pushed. `git status --short` is empty.
No test that existed at 85f70f9 was changed. No new sentence a person sees, no new dependency, no migration, no new seam. The lockfile was not touched.

## Step 0
- The worktree was clean on `fr-837-working-copies`.
- `df -h /home/user` showed 9.5 GB free.
- `pnpm install --frozen-lockfile` exited 0.
  - Its log is `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/fr851-install.log`. By my slip it is in the scratchpad root, not `b27/`.

## What changed (`packages/library/src/`)

**`fs/shred.ts`**
- `OVERWRITE_FLAGS` = `O_RDWR | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0)`.
- New exports:
  - `FileId { dev: bigint; ino: bigint }`.
  - `NotTheCheckedFile` (an Error with `kind: "link" | "other" | "folder"`, a neutral message and no `code`).
- `sameFile`: compares the inode, and also the device except on Windows (Q1).
- `openChecked(path, seen)` (internal) is the one guarded open:
  - it opens with those flags; ELOOP becomes `NotTheCheckedFile("link")`;
  - it takes `fh.stat({ bigint: true })`; if that is not a regular file with the identity in `seen`, it closes the handle and throws `NotTheCheckedFile("other")`;
  - if the fstat itself fails, it closes the handle too.
- `openForOverwrite(path, seen)`: `seen` is now required. It runs the seam `failFor` first, unchanged, then `openChecked`.
- `overwriteFile(path, seen)`: opens through `openChecked`, overwrites, and closes in `finally`.
- `folderStill(path, id)` (exported): a bigint `lstat` must show a folder with the same identity, else `NotTheCheckedFile("folder")`.
- `shredPath(path, expect?)`:
  - It takes a bigint `lstat`. If `expect` is given and does not match, it throws "other".
  - A folder: `folderStill` runs before each child.
  - A regular file: it is overwritten through the checked handle. Then a bigint `lstat` must show the same regular file before the `rm`. ENOENT there returns; anything else is "other".
  - It still stops at its first failure (Q6). Node's recursive `rm` of the folder is unchanged (Q4).
- The module comment says what this closes and what it does not.

**`destroy-jobs.ts`, `overwriteEach`**
- It takes a bigint `lstat`.
- In a folder, it checks `folderStill` before each child. On a refusal it stops that folder and does not throw.
- A file is opened with `openForOverwrite(path, st)`. Every failure is caught, as before.
- `removeStaleEntry`, `destroyAside`, `endJobsOn` and the other functions are unchanged.

**`stored-copies.ts`, `dropStoredCopies`**
- In shred mode, a `NotTheCheckedFile` is no longer followed by the plain-removal fallback.
- Any other failure still falls back to `fsp.rm`, as FB1 requires.
- Plain mode is unchanged.

**`index/rebuild.ts`, `openToOverwrite`**
- It takes a bigint `lstat`, returns `undefined` unless it shows a regular file, then calls `openForOverwrite(path, st)`.
- Its `catch` still answers `undefined`.

**`retention.ts`, `strayCopies`**
- The walk's `lstat` is bigint. It now returns `Array<{ path, seen }>`.
- The certificate's `trashedCopies` maps `s.path`. The `strays.length` count is unchanged.

**`repo/destroy.ts`**
- `strayCopies` now has the type `Array<{ path: string; seen: FileId }>`.
- The change calls `shredPath(s.path, s.seen)` for each stray copy.

## Tests (new file `fs/fr851-overwrite-opens-what-was-checked.test.ts`, 13 tests)

How the file works:
- No product seam. `vi.mock("node:fs/promises")` wraps `lstat`, `open` (and each returned handle's `close`) and `rm` with one-shot, path-matched hooks: `afterLstat`, `beforeOpen`, `afterClose`, `afterRm`.
- The hooks swap names with synchronous `node:fs` calls.
- Every test asserts that its hook (or the retention seam) fired.
- The person's files lie outside the library. Each test compares their bytes, size, mtime (ns) and inode before and after.
- The symbolic-link tests are `skipIf(win32)`.

What each test pins:

| Test | Swap | Pins |
|---|---|---|
| NF1 | `afterLstat(a.bin)`: the file → a symbolic link to the person's `notes.txt` | the person's file is identical; `NotTheCheckedFile`, `kind` "link", `code` undefined; the link is still at the name (O_NOFOLLOW and the ELOOP wrap) |
| NF2 | a hard link to `notes.txt` renamed onto `a.bin` | identical, same inode, no zero byte; `kind` "other" (the compare) |
| NF3 | `beforeOpen(sub/notes.txt)`: `sub` → a link to the person's folder | refused; the person's file identical (a swap in the middle of the path) |
| NF4 | `afterRm` of the first child of `F`: `F` → a link to the person's folder | `kind` "folder"; both of the person's files present and identical (`folderStill` in `shredPath`) |
| NF5 | `afterClose(sub/notes.txt)`: `sub` → a link | the person's file present and identical; our file reads zeros (the compare before the `rm`) |
| NF6 ×2 | `removeStaleEntry`, `afterLstat(partA)`: a symbolic link, or a hard link renamed in | resolves; the person's file identical, its link count as before; partB reads zeros; the entry is gone |
| NF7 | `removeStaleEntry`, `afterClose` of the first file of `sub`: `sub` → a link | resolves; both of the person's files identical (`folderStill` in `overwriteEach`) |
| NF8 | `dropStoredCopies` under `beginDestruction`, `beforeOpen(a.pdf)`: `zip-1` → a link | resolves; the person's `a.pdf` identical, and still so after the work's own recursive `rm` (no fallback) |
| NF9 | `destroyRaw` with a stray `.tmp/trash-<uuid>-1/src/<name>`; `betweenPlanAndChange` swaps `src` → a link to the person's folder | the first destruction rejects, the person's file identical; with the seam cleared it goes through, the person's file is still identical, the stray's hard link reads zeros |
| NF10 | `openForOverwrite(Y, lstat(X))` | "other"; Y identical; opens = closes |
| NF11 | a transcription job cut by a destruction (a stand-in worker); a hard link to the person's file renamed onto `transcript.vtt` in the set-aside folder at `beforeOpen` | the destruction rejects; no `code`, no `errno`; the class extends Error directly, so no class `toApiError` maps is on its chain and the answer is the general one; the person's file identical |
| NF12 | nothing swapped: a 3 MiB file, a tree two levels deep, a direct `openForOverwrite` + `overwriteThrough` | every hard link reads zeros over its full length; the paths are gone; nothing rejects; opens = closes |

The compile-time pin: `seen` is required, and `strayCopies` has its new type. The typecheck passes.

**Seen failing first.**
- Before the build, a stub exported only `FileId`, `NotTheCheckedFile` and an optional second parameter, so that the tests would fail by assertion and not by a missing import.
- In that run, 12 failed and 1 passed. Log: `.../scratchpad/b27/FR851-1-red.log`.
- Each of the 12 failed because the person's file was zeroed or removed:
  - most by assertion: a `snap` mismatch, or `existsSync` false;
  - NF3 by ENOENT on reading the person's removed file;
  - NF10 because the open resolved.
- NF12 passed. It is the guard against false refusals and is meant to pass at the base.

## Mutations (each alone, restored with `git checkout -- <file>` after the commit)

| Design no. | Mutation | Result |
|---|---|---|
| 1 | O_NOFOLLOW dropped from `OVERWRITE_FLAGS` | NF1 fails: `expected 'other' to be 'link'` (log `FR851-mut1.log`) |
| 5 | `folderStill` removed from `shredPath`'s loop | NF4 fails: the person's files are gone (`expected false to be true`) (`FR851-mut5.log`) |
| 8 | `destroy.ts` back to `shredPath(s.path)` | NF9 fails: the first destruction went through (`expected false to be true`) (`FR851-mut8.log`) |

Each mutation was caught by an assertion, not by a time-out. `git status --short` was empty after each restore.

## Test results (head 0694459 code)

Each file ran alone, in the foreground, at `nice -n 10`, with the package's own time-outs and the verbose reporter. Logs: `.../scratchpad/b27/FR851-run-*.log`.

| File | Result | Duration | Slowest test |
|---|---|---|---|
| fs/fr851-overwrite-opens-what-was-checked | 13 passed | 2.82 s | NF9, 136 ms |
| same, with `TMPDIR` on tmpfs (`/dev/shm`) | 13 passed | 2.44 s | NF11, 108 ms |
| fr837-working-copies | 25 passed | 5.70 s | E3, 2088 ms |
| import/bulk/fr837-bulk-copies | 20 passed | 11.60 s | MO1, 839 ms |
| capture/fr837-capture-copies | 4 passed | 3.32 s | F2, 452 ms |
| fr834-destroy-ends-jobs | 27 passed | 30.83 s | "13. a job held in its finish step…", 4119 ms |
| fr834-review-fix | 25 passed | 64.37 s | P7, 7116 ms |
| retention | 23 passed | 5.60 s | "also destroys its media proxies, trashed copies…", 376 ms |
| retention-closing | 10 passed | 4.71 s | "the close comes while the step's fresh backup is held…", 413 ms |
| retention-plan-stale | 14 passed | 5.17 s | "with derived files: the late text is destroyed too…", 321 ms |
| retention-old-copies | 41 passed | 14.38 s | M4, 2182 ms |
| retention-confirm | 3 passed | 2.83 s | 164 ms |
| retention-ocr-pending | 5 passed | 2.78 s | 200 ms |
| retention-plan-review | 5 passed | 3.19 s | 282 ms |
| destruction-reading | 4 passed | 2.67 s | 212 ms |
| integrity-confirm | 5 passed | 2.88 s | 168 ms |
| index/destroyed-text-files | 14 passed | 36.37 s | "overtaken, then the pass fails with another error…", 10249 ms |
| index/destroyed-text-overtaken | 10 passed | 15.68 s | "the wait is bounded…", 10256 ms |
| index/destroyed-text | 26 passed | 31.15 s | "a rebuild running during the destruction keeps its own file…", 10222 ms |
| repo/damaged-project | 19 passed, 1 skipped | 5.42 s | R798 8, 407 ms |
| export/retention-r147 | 37 passed | 15.06 s | "the fresh backup was refused…", 3051 ms |
| export/retention-restore | 9 passed | 6.90 s | 1722 ms |
| export/retention-check-unmade | 1 passed | 2.68 s | 270 ms |
| export/backup-r138 | 20 passed | 5.73 s | R2-I1, 460 ms |
| export/backup-manifest-d15 | 13 passed | 5.99 s | 1633 ms |
| export/backup-state-closing | 6 passed | 2.76 s | 121 ms |
| export/closed-reads | 3 passed | 2.84 s | 126 ms |
| export/project-export-anchors-locked | 2 passed | 3.29 s | 208 ms |
| export/restore-governed | 77 passed | 22.99 s | 1602 ms |
| export/restore-lock-state | 15 passed | 5.74 s | 380 ms |
| repo/txn-temp-sweep | 11 passed | 2.98 s | 140 ms |
| repo/txn-temp-sweep-unit | 2 passed | 1.25 s | 11 ms |
| worker-client | 30 passed, 2 skipped | 6.76 s | "rejects and kills the worker when it is not ready in time", 1235 ms |
| import/zotero-web | 99 passed | 16.09 s | R196 (b), 796 ms |
| repo/txn-completion | 9 passed | 2.30 s | 60 ms |
| repo/rollback-rerun | 30 passed | 67.68 s | "3 steps, the file there with original bytes at the start", 10909 ms |
| repo/rollback-own-writes | 14 passed | 3.89 s | P1, 199 ms |
| repo/rollback-hand-put | 42 passed | 7.44 s | probe C, 341 ms |
| repo/close-guard | 942 passed | 70.33 s | "the reviewer's probe…", 194 ms |
| repo/review-held | 70 passed | 13.01 s | R329 f, 1025 ms |
| seams-inert | 10 passed | 3.82 s | 80 ms |
| repo/repo | 63 passed | 5.16 s | "pseudonymizes handles…", 137 ms |
| `pnpm --filter @ao/library typecheck` | exit 0 | | log `FR851-typecheck.log` |

Four tests took about 10 to 11 s, a third of the 30 s time-out:
- the three in `index/destroyed-text*`;
- the one in `rollback-rerun`.

By their names, these are bounded waits on purpose. I did not time them at 85f70f9 side by side. Every other test took under 7.2 s.

## The press point (Ruling Q7): an unswapped file is never refused

**Shown here.** The file systems at hand (`findmnt`, `df -T`) are ext4 (`/`, which holds `/tmp`), tmpfs (`/dev/shm`), and the read-only squashfs and ext4 under `/opt`.
- NF12, and every existing test that overwrites (S1–S5, T2, T3, E1, M3, C3, FR-834 cases 1–27, the `destroyed-text` files and the rest of the table), passed on ext4.
- The new file also passed in full with `TMPDIR` on tmpfs.
- A scratch probe (`.../b27/fr851-probe.mjs`, log `FR851-probe.log`) compared a bigint `lstat` with the bigint `fstat` of the guarded open, with the same flags:
  - 2000 new files on ext4 and 2000 on tmpfs, one in seven of them empty: all agree, none differ;
  - the few files found on the read-only squashfs and ext4, opened read-only: all agree.
- No FAT or exFAT tool (`mkfs.vfat`, `mkfs.exfat`) is installed here, so I could not try a FAT-family file system. APFS, HFS+, exFAT on the Mac and SMB could not be tried at all.

**The reasoned argument for the Mac** (this rests on Node's, libuv's and the systems' documented behaviour; I could not test it on a Mac):
- On POSIX, libuv's `uv_fs_lstat` calls `lstat(2)` and `uv_fs_fstat` calls `fstat(2)`. Both copy `st_dev` and `st_ino` unchanged into 64-bit fields, and Node's `bigint: true` passes them on without rounding.
- On macOS both calls answer from the same vnode's attributes (`vn_stat` → `VNOP_GETATTR`): the vnode the path's lookup reaches and the vnode the open's lookup reaches a moment later. For an unswapped file this is the same vnode, held in the name cache and then by the open itself.
  - APFS: the file id and the volume's device number.
  - HFS+: the catalog node id. For a file with hard links, the id of its inode node; both calls report it.
  - Mac exFAT and msdosfs: the drivers make up the id (from the directory entry's place on the disk); it is fixed while the file is cached, and the open holds it.
  - SMB (smbfs): the server's file id, or a hash the driver makes from the name; both calls reach the same cached vnode.
- **Precedent on the very systems in question.**
  - macOS's own `/bin/rm -P` (taken from FreeBSD) overwrites exactly this way: `lstat`, then `open(O_WRONLY|O_NONBLOCK|O_NOFOLLOW)`, then `fstat`; it refuses on a different `st_dev`/`st_ino` or a file that is not regular.
  - The BSD `fts` walk that `rm -r`, `find` and `du` use on every Mac volume compares `st_dev`/`st_ino` of a folder's `lstat` with its open handle's `fstat` (`fts_safe_changedir`), and fails on a mismatch.
  - If these disagreed on exFAT or SMB, those everyday tools would fail on such volumes.
  - The library itself already ships the inode compare after an O_NOFOLLOW open on watched folders of any kind (`import/watch.ts` `fetchJudged`).
- I found no reason to doubt the agreement on a system the Mac app can meet, so I built the compare (as Ruling Q7 asks before shipping it).

**Doubts outside the Mac** (they do not trigger the STOP; for the reviewers):
- Linux overlayfs on old kernels (before about 4.12), or without `xino`: a file in a LOWER layer opened for writing is copied up, and on such kernels `fstat` can then show a different `st_ino`/`st_dev` than the `lstat` before the open. That file would be refused. Work folders under `.tmp` are written by the app itself (upper layer), so this needs a library baked into an image layer.
- Linux vfat makes up inode numbers per mount; a cached inode evicted in the instant between the two calls would get a new number. This is far-fetched and is not the Mac.
- Windows: only the inode is compared (Q1). Mutation 11 (compare the device there too, or compare numbers instead of bigints) cannot be run here; it needs NF12 on the Windows build.

## Deviations from the design, with reasons

1. **`overwriteFile` uses the internal `openChecked`, not `openForOverwrite`.**
   - `shredPath` already runs the seam `failFor` before `overwriteFile` (design C.2 step 4). Going through `openForOverwrite` would call the seam twice for each file.
   - FR-834's test 1 lists the seam's calls and expects each file once.
   - The guarded open is the same code, and mutation 3 (an own `fsp.open` in `overwriteFile`) would still be caught by NF2.
2. **`folderStill` is exported**, against design C.2's "no new export beyond `FileId` and `NotTheCheckedFile`". `destroy-jobs.ts` `overwriteEach` needs it, as design C.2 itself writes. Exporting it is simpler than keeping a second copy.
3. **`openChecked` also closes the handle when `fh.stat` itself fails.** The design closes it only on a mismatch. Without this, a handle would stay open after a failed fstat.
4. **NF4 swaps at `afterRm`, not at `afterClose`, and the mock wraps `rm`.** The design's mock wraps `lstat`, `readdir`, `open` and `close`.
   - With the swap at `afterClose`, the compare before the `rm` (step 5) meets the person's same-named file first and throws "other", so `kind === "folder"` could never hold. This was an inconsistency inside the design.
   - After the `rm`, the next thing that runs is `folderStill`, which is what NF4 is meant to pin. Mutation 5 shows that NF4 then catches the removal of `folderStill`.
   - `readdir` needed no hook, so it is not wrapped.
5. **NF10 has no hook to fire.** It asserts that the open happened (opens > 0) and that opens equal closes.
6. **NF11 uses its own small stand-in worker** (it ends a job "cancelled" at the cancel) in the new file, not FR-834's test file. Its "not an instance of any mapped class" is pinned as "its class extends Error directly". `toApiError` is in the service package and is not imported by library tests.

## Not built
- O_NOFOLLOW_ANY for the middle of the path on macOS (FR-857, Q3).
- Node's recursive removals, C5 and C18 (FR-858, Q4).
- Refusing files with more than one link (Q5 (a)). A hard link renamed in is refused at once, but a later pass by name (the marker's retry, a sweep, a destruction retried) overwrites it. That is Ruling R906 point 6's class; the compare only defers it.
- `shredPath` going on past a failure (Q6 (a)). The in-place shred meeting its writer's own rename (S-9) adds a trigger to Ruling R896 point 5's listed gap.

## Uncertain
- Every Mac file system and SMB: argued from documented behaviour and the precedents above, not run (no Mac unit-test run exists).
- Windows (NF12 and mutation 11): not runnable here.
- The service's mapping (NF11) is pinned by class shape. The service suite was not run; design G names it, but the task's run list did not, and no service file changed.
- The full library suite was not run (design G mentions it). I ran the 42 files above, chosen by grep for every changed function's callers and for the trash and sweep tests.

## Worktree state
- `git status --short` is empty at head 0694459.
- My scratch files are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`:
  - the runner, parser and probe scripts;
  - the logs (`FR851-*.log`).
- The install log is in the scratchpad root.
- The tmpfs folder `/dev/shm/fr851-tmpfs` (mine) was removed by its exact name. The probe removed its own folders.
