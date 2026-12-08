# FR-851: never follow a link swapped in between the check and the act (design, "worst case" lens)

Read only, from the checkout `.claude/worktrees/fr-837` (branch `fr-837-working-copies`, 908fe52). Every line number below was read there. Paths are under `packages/library/src/` unless named otherwise. Nothing was run except printing Node 22.23.4's own `fs.promises.rm` source and `fs.constants` (to confirm that a recursive `rm` is Node's JavaScript rimraf, and that `O_NOFOLLOW` = 131072 and `O_NONBLOCK` = 2048 on this Linux).

The threat, stated once: another program running as the same user replaces, inside the app's own 0700 work folder, a file or a folder by a symbolic link (or a hard link) to the person's own file or folder, in the moment between the app's check of a path and its act on that path. The app itself never does this. A hostile program of the same user can already remove the person's files, so the realistic case is an accident (a sync, backup or "storage optimiser" tool working inside the library folder), and the goal is: the app's own code never becomes the tool that zeroes or removes a person's file, and every such moment ends in a known, bounded state through the machinery that exists (the destruction's failure, the transaction marker's retry, the next sweep).

What Node gives and does not give: `open` takes raw flags (`O_NOFOLLOW` guards only the last part of the path; not on Windows), `FileHandle.stat()` gives the opened file's device and inode, `lstat` never follows the last part. Node has no `openat`, `unlinkat` or `fdopendir`: every removal and every listing of a folder goes by path, so a folder in the middle of a path is resolved again at each call. That is the one thing this design cannot close, and section 2.6 says exactly what stays open.

---

## 1. What happens today

### 1.1 The primitives (`fs/shred.ts`)

- `overwriteThrough(fh)` :19-27: `fh.stat()`, writes zeros over the size, `fh.sync()`. Works on a handle; does no check.
- `openForOverwrite(path)` :33-36: the seam `shredSeams.failFor` (:34), then `fsp.open(path, "r+")` (:35). Follows a link at the last part and in the middle. It checks nothing; its callers check first (below).
- `overwriteFile(path)` :38-45: `fsp.open(path, "r+")` (:39, follows), `overwriteThrough`, `close`.
- `shredPath(path)` :48-64:
  1. `lstat(path)` :51 (ENOENT: return).
  2. A folder: `readdir(path)` :57 (by path: follows the folder if it has become a link since :51), `shredPath(join(path, name))` for each (each child's `lstat` goes through `path` again), then `fsp.rm(path, { recursive: true, force: true })` :58. That `rm` is Node's rimraf: its own `lstat`, `rmdir`, and on ENOTEMPTY a `readdir` and a recursion by joined path. A folder swapped for a link inside that sequence has its target's files removed.
  3. Not a folder: the seam :61, then if `isFile()` `overwriteFile(path)` :62 (open by name, follows), then `fsp.rm(path, { force: true })` :63 (a link at the last part is removed, not followed; a link in the middle is followed).

### 1.2 Who calls them, as a time line of each file's life

**A. A stored Bulk Import file or capture file (FR-837's `dropStoredCopies`, `stored-copies.ts:29-45`).** Called from `import/bulk/run.ts:2302` (`dropStored`, after each store, merge, update and early `unchanged` return) and `capture/link-capture.ts:439` (transcript), `:630` (the capture's files), `:658` (captions).
1. The file is unpacked or downloaded into `.tmp/batch-<id>/…` or `.tmp/capture-<uuid>/…`, then stored.
2. `realpath(<root>/.tmp)` :31, `realpath(work)` :32, `within` :33.
3. Per path: `realpath(p)` :35, `within(work, real)` :36, `lstat(real).isFile()` :38.
4. `destroyingIn` :39. With a destruction in the project: `shredPath(real)` (again `lstat` :51, open :39 of shred.ts, overwrite, `rm` :63), and on any failure `fsp.rm(real, { force: true })` (:39 fallback). Without: `fsp.rm(real, { force: true })`.
5. The rest of the work folder is removed plainly at the work's end (`run.ts:1050`, `link-capture.ts:362`).

Windows of today (all shown by the second look's probe P1, `task-FR837-second-look.md` m-C): between :38 and shredPath's :51 a last-part swap is caught (shredPath's own `lstat` sees the link; the `rm` does not follow it). Between shred.ts :51 and :39 (`open`) a last-part swap gets the person's file ZEROED (H-e). A middle folder (`zip-1`) swapped after :35 gets the person's file of the same name REMOVED by :39's `rm`, in both modes (H-f).

**B. A job's or queue item's work folder cut by a destruction (FR-834, `destroy-jobs.ts`).**
1. `setAsideAndHold(path)` :278-294: `renameSync(path, path-<uuid>)` :283 (rename never follows the last part), `placeHolder(path)` :292 (`writeFileSync(…, { flag: "wx" })` :341: O_EXCL never follows a link at the last part).
2. `destroyAside(j)` :179-211: `shredPath(aside)` :188, then for a queue folder `rmSync(folder, { force: true })` :199 (not recursive: a folder there fails and is left; a link is unlinked).
3. Everything inside the set-aside folder goes through shredPath's walk (1.1) with both of its windows: a file swapped between :51 and :39 is followed (zeroed); a sub-folder swapped between its `lstat` and its `readdir` is walked INTO, and every file of the person's folder behind it is zeroed and removed (the worst single case in this fault: a whole folder, not one file). A shredPath that throws before the change fails the destruction (`endJobsOn` :236); after the change it is swallowed (`endDestruction` :254; R892).

**C. A crashed process's leftovers (the sweeps).** `repo/repo.ts` `sweep` :578-604: `clear(<root>/.tmp, match, removeStaleEntry)` :599 (match: `isStaleWorkDir`, orphan `trash-`, orphan backups, orphan scratch temps). `worker-client.ts` `removeStaleTemp` :1212-1224 → `removeStaleEntry` :1222.
1. `removeStaleEntry(path)` :314-317: for a set-aside name, `overwriteEach(path)` :315; then `fsp.rm(path, { recursive: true, force: true })` :316 for every entry (rimraf's middle-folder window).
2. `overwriteEach` :320-337: `lstat` :321; a folder: `readdir` :323 (follows a swapped folder) and recursion; a file: `openForOverwrite(path)` :328 (follows a swapped file), `overwriteThrough`, `close`; every failure swallowed.

**D. A destruction's own files.** `repo/txn.ts` `finishCommittedSteps` :1046-1060: `shredPath(<trash entry>)` :1051 (a failure keeps the marker: retried at the next open), then `fsp.rm(…, { recursive: true })` :1058. `repo/mutate.ts:600` (`tx.shred`, the same marker rule). `repo/destroy.ts:211` (`strayCopies`, found by `retention.ts:301-325`, whose walk `lstat` :312 → `readdir` :314 only collects names). `repo/restore.ts:675` (staging). `worker-client.ts:803` (outputs already published into the project when a destruction cut the job).

**E. The index's own copies.** `index/rebuild.ts` `shredIndexFile` :176-184 (`lstat` :178, then `shredPath` :180) and `openToOverwrite` :219-227 (`lstat(path).isFile()` :222, then `openForOverwrite(path)` :223: the same lstat-then-open window).

**F. Other shredPath callers, not a destruction's and not a work folder's:** `export/backup.ts` :1004, :1117, :1120, :1183, :1327, :1336, :1593; `export/project-export.ts` :545, :649, :713, :717, :728 (an export folder OUTSIDE the library, at a place the person chose). They inherit whatever shredPath does.

**G. Plain recursive removals of work folders (no overwrite; Node's rimraf):** `import/bulk/run.ts:1014` (before `mkdir`), `:1050` (batch end), `:3391`; `capture/link-capture.ts:362`; `worker-client.ts:708` (before `mkdir`), `:867` (job end); `tmp-registry.ts` `holdPlace` :37 (`rmSync` recursive, at a lock); `repo/txn.ts:1058`; `repo/repo.ts:588/597` (`Projects/.creating-*`).

### 1.3 What each window gives a swapping program

| Window | Swap | What the app does today | Closed by |
|---|---|---|---|
| lstat → open(r+) of a file (shred.ts :51→:39; destroy-jobs :321→:328; rebuild :222→:223) | the file → a symbolic link to a person's file | zeroes the person's file | `O_NOFOLLOW` (POSIX); the fstat comparison (every system, Windows included) |
| same | the file → a HARD link to a person's file | zeroes it | the fstat comparison only (`O_NOFOLLOW` does not see a hard link) |
| lstat of a child → open, a folder above it swapped | middle folder → link | zeroes the person's same-named file | the fstat comparison (the open reaches another inode than the one checked) |
| lstat(folder) → readdir (shred.ts :51→:57; destroy-jobs :321→:323) | the folder → link to a person's folder | lists the person's folder and zeroes and removes every file in it | a second `lstat` of the folder after the `readdir`, compared by device and inode |
| a folder swapped BEFORE a child's lstat (the walk then anchors on the person's sub-folder) | middle folder → link | the same, one level down | an `lstat` of the parent after each child's `lstat`, compared |
| overwrite → `rm` by name (shred.ts :63; stored-copies :39) | a middle folder → link | removes the person's same-named file | NARROWED by an `lstat` compared with the overwritten file just before the unlink; not closable in Node (no `unlinkat`) |
| `rm` recursive (shred.ts :58; destroy-jobs :316; section G) | a sub-folder → link, inside rimraf | removes the person's files behind it | our own walk with `rmdir` (never recursive, never follows) in place of rimraf |
| realpath → within → lstat → rm (stored-copies :35→:39) | a middle folder → link | removes the person's file (H-f) | an unlink only when the name still reaches the same device and inode (narrowed as above) |
| the very first `lstat` of a walk, on a path whose middle was swapped BEFORE it | middle folder → link | everything below trusts the person's folder | NOT closed (nothing earlier to compare with), except on macOS with `O_NOFOLLOW_ANY` over a real path (question Q1) |

`realpath` checks are not proposed inside the walk: a realpath is a check by name with the same race as an `lstat`, costs more, and compares worse (case folding, firmlinks). Device and inode are what the kernel acted on. Opening the folder first (`fsp.open(dir, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)`) gives the folder's identity but nothing can be done THROUGH that handle in Node (no `*at` calls), so it adds nothing a compared `lstat` does not give.

---

## 2. The design

### 2.1 In words

1. Every open for an overwrite uses `O_RDWR | O_NOFOLLOW | O_NONBLOCK` where the system has them (`fs.constants.X ?? 0`; Windows: plain `O_RDWR`), the house pattern of `asset-content.ts:143`. A link at the last part fails with ELOOP and is never opened; a FIFO swapped in cannot block the open.
2. Right after the open, `fh.stat({ bigint: true })` must show a regular file with the same device and inode as the `lstat` that decided to open it. Otherwise the handle is closed with nothing written, and the step FAILS (it does not skip): the caller's existing failure path runs (a destruction before its change fails; a committed change keeps its transaction marker and is finished at the next open; a sweep or a stored copy's removal carries on and leaves that name). This alone closes the last-part swap on Windows too, and every swap of a folder in the middle that happens after the check.
3. Every walk of a folder (`shredPath`, the sweep's overwrite, the sweep's removal) anchors each folder by the device and inode of its first `lstat`, and re-checks the folder's `lstat` after its `readdir` and after each child's `lstat`. A folder that is no longer itself stops the walk of that folder (a failure for `shredPath`; left for the next sweep for the sweeps).
4. A file is unlinked only after an `lstat` of its name shows the same device and inode as the file just overwritten (or, for a plain removal, as the file checked). A link now at the name is unlinked (unlinking never follows the last part; the file it replaced was already overwritten or is not ours to judge). Nothing there (ENOENT, ENOTDIR) is "gone". Anything else stays, and the step fails.
5. A folder is removed with `rmdir`, never with a recursive `rm`. On ENOTEMPTY (something appeared during the walk) the walk runs once more and `rmdir` is tried again; then the step fails. Inside the destruction code and the sweeps, Node's rimraf is no longer used at all.
6. The overwrite stays a best effort on the person's side of the line: nothing new is said to a person. The error that marks a swap is an internal one and reaches a person, if at all, exactly as a failed overwrite does today (pinned by test W14).

### 2.2 `packages/library/src/fs/shred.ts`

New internal pieces (no finished code; signatures and order):

- `const OVERWRITE_FLAGS = fsc.O_RDWR | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0)` (**M1**).
- `type Seen = { dev: bigint; ino: bigint }`; `sameFile(a: Seen, b: Seen): boolean`: device and inode equal; when both `ino` are `0n` (a file system that gives none) the comparison answers true and the `isFile()` check alone holds (question Q4).
- `class NotTheCheckedFile extends Error { kind: "link" | "other" | "folder" }`: internal; message neutral; never a sentence (**M2/M3** use it).
- `async function openChecked(path: string, seen: Seen): Promise<FileHandle>`:
  1. `shredSeams.failFor?.(path)` → throw (the seam keeps its place and its message);
  2. `fsp.open(path, OVERWRITE_FLAGS)`; ELOOP → `NotTheCheckedFile("link")` (**M3**); every other error is thrown as it is today (ENOENT included: unchanged behaviour);
  3. `fh.stat({ bigint: true })`; not `isFile()` or not `sameFile(st, seen)` → `fh.close()`, `NotTheCheckedFile("other")` (**M2**);
  4. return the handle.
- `async function overwriteChecked(path, seen): Promise<Seen>`: `openChecked` → `overwriteThrough` → `close` (in `finally`; the close comes BEFORE any unlink, on every system, as today, so Windows never removes an open file) → returns the handle's identity. Replaces `overwriteFile`.
- `export async function removeIfSame(path: string, seen: Seen): Promise<void>` (**M6**): `lstat(path, { bigint: true })`; ENOENT or ENOTDIR → return (gone, e.g. a lock's `holdPlace` replaced the folder by its empty file); `isSymbolicLink()` → `fsp.rm(path, { force: true })` (non-recursive; never follows) and return; `isFile()` and `sameFile` → `fsp.rm(path, { force: true })`; anything else → throw `NotTheCheckedFile("other")`.
- `async function checkFolder(path, anchor: Seen): Promise<void>`: `lstat(path, { bigint: true })` must be a folder with the anchor's identity, else `NotTheCheckedFile("folder")`.
- One walker, three modes, `async function walk(path: string, mode: "shred" | "overwrite" | "remove", expect?: Seen): Promise<void>`:
  1. `st = lstat(path, { bigint: true })`; ENOENT → return. If `expect` is given and `!sameFile(st, expect)` → throw `NotTheCheckedFile("other")` (**M8**).
  2. A folder: `names = readdir(path)`; `checkFolder(path, st)` (**M4**); for each name: `cst = lstat(child)` (ENOENT → next), `checkFolder(path, st)` (**M5**), then the child by its kind (recursing with `expect = cst` for a sub-folder, so its own first `lstat` is compared too). Then, except in `"overwrite"` mode: `checkFolder(path, st)`, `fsp.rmdir(path)`; ENOENT → done; ENOTEMPTY → one more pass of step 2's loop, then `rmdir` again, then throw (**M7**).
  3. A regular file: `"shred"`: `id = overwriteChecked(path, st)` then `removeIfSame(path, id)`. `"overwrite"`: `overwriteChecked(path, st)` only. `"remove"`: `removeIfSame(path, st)`.
  4. Anything else (a link, a FIFO, a socket): in `"shred"` mode the seam first (as :61 today), then `fsp.rm(path, { force: true })` (non-recursive). `"overwrite"`: nothing. `"remove"`: the same `rm`.
  5. Failures: `"shred"` throws on the first failure (as shredPath does today: sequential, the first throw stops). `"overwrite"` and `"remove"` catch per entry and carry on (as `overwriteEach` does today), never throw.
- Exports:
  - `shredPath(path: string, expect?: Seen): Promise<void>` = `walk(path, "shred", expect)`. Same name and same behaviour for every caller in 1.2 D, E, F; `expect` is new and optional.
  - `openForOverwrite(path: string, seen?: Seen): Promise<FileHandle>` = `openChecked` when `seen` is given; without it, the seam and `fsp.open(path, OVERWRITE_FLAGS)` plus the `isFile()` check after the open (**M9**).
  - `overwriteTree(path: string): Promise<void>` = `walk(path, "overwrite")`, never throws.
  - `removeTree(path: string): Promise<void>` = `walk(path, "remove")`, never throws.
  - `removeIfSame` (above), `overwriteThrough` (unchanged), `shredSeams` (unchanged).

### 2.3 `packages/library/src/destroy-jobs.ts`

- `overwriteEach` :320-337 is deleted; `removeStaleEntry(path)` :314-317 becomes, in this order (**M10**, **M11**):
  1. `if (isSetAsideName(basename(path))) await overwriteTree(path);` (every overwrite finished before any removal: test S5 still holds);
  2. `await removeTree(path);` in place of `fsp.rm(path, { recursive: true, force: true })`;
  3. never throws. What the walk could not identify stays for the next sweep (a link or a swapped entry left under `.tmp` is unreadable as the person's data and is retried at the next start).
- `destroyAside` :179-211 unchanged: it calls `shredPath(aside)`, which now carries the checks. `setAsideAndHold` and `placeHolder` unchanged (rename and O_EXCL never follow the last part; see 2.6 for the middle).

### 2.4 `packages/library/src/stored-copies.ts`

`dropStoredCopies` :29-45, steps in order:
1. to 3. unchanged (`realpath` of `.tmp` and of `work`, `within`; per path `realpath`, `within(work, real)`).
4. `st = lstat(real, { bigint: true })`; not `isFile()` → next (unchanged rule, R906 3).
5. With a destruction in the project (`destroyingIn`, unchanged): `shredPath(real, st)` (**M12**: the walk's first `lstat` must match the helper's), and on any failure `removeIfSame(real, st)` in place of `fsp.rm(real, { force: true })` (**M12**: the fallback of R910 3 / FB1 keeps unlinking a file whose overwrite failed, but never a name that now reaches another file).
6. Without one: `removeIfSame(real, st)` in place of `fsp.rm(real, { force: true })` (**M13**).
7. Every error swallowed, as today. A copy left by a detected swap is left to the work's own end-of-work removal (the state FR-848 and FR-849 already describe: a plain removal later).

### 2.5 `packages/library/src/index/rebuild.ts`

`openToOverwrite` :219-227: its `lstat` is taken with `{ bigint: true }` and handed on: `openForOverwrite(path, st)` (**M14**). A swap makes `openForOverwrite` throw; the existing `catch` answers `undefined` ("that step is as before"). `shredIndexFile` :176-184 unchanged (it calls `shredPath`).

### 2.6 What stays open on purpose

1. **A folder in the middle swapped before the FIRST `lstat` that anchors a walk** (the path handed to `shredPath`, `removeStaleEntry` or the helper already reaches the person's folder at that moment). Nothing earlier exists to compare with. For the helper this is narrowed by the `realpath` + `within(work)` it already does (a path that already leads out is skipped: test H3). For `shredPath`'s callers in D and E the path is the library's own trash, set-aside or index file, chosen by the app a moment earlier. Closable on macOS only (Q1).
2. **A middle folder swapped between the last compared `lstat` and the `unlink` or `rmdir` itself** (one system call apart, no `await` of other work in between beyond the call's own). It can remove one same-named file of the person (never zero it: the overwrite went through an opened and checked handle), or an EMPTY folder of the same name (`rmdir` refuses a folder that is not empty). Node offers no `unlinkat`, so this cannot be closed from the library. Acceptable because it needs a deliberate, timed swap (two renames inside one system call's span), which only a hostile program of the same user could do, and such a program can remove that file directly.
3. **An ABA swap** (a folder swapped out and back between two compared `lstat`s, with the open or the child's `lstat` in between). The open is still checked by its own fstat (no zeroing); a child folder's anchor could be the person's (see 1). Same reasoning as 2.
4. **A hard link to a person's file placed in a work folder BEFORE any check.** It is the same inode, so every comparison passes and it is zeroed while a destruction runs. Unchanged on purpose (Ruling R906 6: nothing in the app makes one, and the tests see an overwrite through hard links). Q5.
5. **`placeHolder`'s O_EXCL create and `setAsideAndHold`'s rename through a swapped `.tmp`**: the worst is an empty file named `worker-<uuid>` created in the person's folder, or ENOENT. Nothing is read, zeroed or removed.
6. **The plain recursive removals of section G** (end of work, lock, trash after its shred): rimraf's middle window stays until Q2 is answered.
7. **Windows**: no `O_NOFOLLOW`, so a link at the last part IS opened (read-write, nothing written); the fstat comparison then refuses it before any write. Junctions are reported by `lstat` as links and are never walked into. Nothing above uses a call Windows lacks.

---

## 3. What each bad moment does

Steps of a file's overwrite in `"shred"` mode: (s1) `lstat`, (s2) parent re-check, (s3) open with no-follow, (s4) fstat compare, (s5) zeros written, (s6) `fsync`, (s7) close, (s8) `lstat` compare, (s9) unlink. Of a folder: (f1) `lstat`, (f2) `readdir`, (f3) re-check, children, (f4) re-check, (f5) `rmdir`.

| Moment | What happens | End state |
|---|---|---|
| Crash between any two of s1-s9 for a destruction's trash entry (`txn.ts:1051`) | the marker is still there; the next open runs `finishCommittedSteps` again; s1 sees the file (half-zeroed or whole), the walk zeros it again; or sees nothing (gone after s9) | finished at the next open; never readable after it (R26 through the marker, unchanged) |
| Crash with a set-aside folder half walked | its name still matches `isSetAsideName`; the sweep's `overwriteTree` zeros what is left, `removeTree` removes it | gone at the next start, every file overwritten first (as S1-S5 today) |
| Crash during the helper's removal of a stored copy | the work folder is a stale `batch-`/`capture-` folder; the sweep removes it plainly | as today (R896 3: before a destruction's return is out of the rule; a destruction that had not returned) |
| A swap detected at s3/s4 (link, other file) during `destroyAside` before the change | `shredPath` throws, `endJobsOn` rejects, the destruction fails with today's failure answer; nothing of the person's touched; the link stays in the set-aside folder | known: the destruction did not happen; a retry walks again (the link is then removed as a link) |
| The same after the change (`endDestruction` :254) | swallowed as today (R892); the set-aside folder keeps its name | the next sweep overwrites and removes it (R896 5) |
| A swap detected in `finishCommittedSteps` | `shredded = false`, the marker stays | the next open tries again (a link now there is removed as a link) |
| A swap detected in the sweep | that entry is skipped; the walk carries on; the folder's `rmdir` fails | left; the next start tries again; nothing followed |
| A swap detected in the helper | `shredPath` throws, the fallback `removeIfSame` refuses too; swallowed | the copy (wherever the other program put it) is not ours to reach; the work folder's end-of-work removal takes what is left |
| A swap at s8-s9 (middle folder) | s8 sees another inode: no unlink; the step fails | our file was already zeroed (s5-s6); nothing of the person's removed unless the swap fell inside s8→s9 itself (2.6 item 2) |
| A lock in the middle (`holdPlace` replaces the work folder by an empty file) | s1/s3/s8 meet ENOENT or ENOTDIR: s3 throws as today (the helper's fallback then sees "gone"); s8 answers gone | nothing readable by name; the held place as FR-825 rules |
| A destruction arriving before the helper's `destroyingIn` | the copy is shredded (unchanged rule) | as today |
| A destruction arriving during the helper's plain removal | the copy is unlinked, not overwritten (unchanged; Ruling A asks once per file) | as today |
| A destruction arriving after | nothing of this stored copy left | as today |
| A file that cannot be overwritten (EACCES, EIO, ENOSPC on APFS, where an overwrite needs new blocks) | s3 or s5 throws as today; the helper falls back to `removeIfSame`; the sweep carries on and removes plainly; the destruction before its change fails | unchanged |
| Two sweeps on one entry (the open's sweep and `removeStaleTemp`) | the second meets ENOENT at s1, s3 (overwrite caught), s8 (gone) or f5 (ENOENT done; ENOTEMPTY: one more pass) | gone; nothing followed |
| Two batches or two captures at once | separate work folders; no shared path | unchanged |
| A file appearing in a folder after its walk (a late writer) | f5 ENOTEMPTY → one more pass (overwritten in `"shred"` mode) → `rmdir`; still not empty → throws | never unlinked without its overwrite in `"shred"` mode (today rimraf removes it plainly) |
| A FIFO or device swapped in | `O_NONBLOCK` (POSIX): the open does not wait; s4 refuses it | step fails, nothing written |
| A link where a file was before any check | s1 sees a link: removed as a link, never followed | unchanged (S4, H3, U1) |

---

## 4. Tests first

One new file, `packages/library/src/fs/fr851-no-follow.test.ts`, plus one case each in `fr837-working-copies.test.ts` and `fr834-destroy-ends-jobs.test.ts`. No product seam is added. The swap is made by the test: `vi.mock("node:fs/promises")` wraps `lstat`, `readdir`, `open` and the returned handle's `close` with one-shot hooks (`afterLstat(path)`, `afterReaddir(path)`, `beforeOpen(path)`, `afterClose(path)`), each of which does the swap with synchronous `node:fs` calls (`renameSync` the real entry away, `symlinkSync` or `linkSync` a person's file or folder into its place). The person's files live outside the library root. Every test asserts that the hook actually FIRED (so a product that stops walking through these calls, for example back to a recursive `rm`, fails instead of passing quietly). Symbolic-link cases are skipped on Windows (`it.skipIf(process.platform === "win32")`); the hard-link cases run everywhere.

| Test | Set-up and swap | Asserts | Catches the removal of |
|---|---|---|---|
| W1 | `shredPath(<set-aside>/a.bin)`; `afterLstat(a.bin)` swaps a.bin for a SYMBOLIC link to the person's `notes.txt` | rejects with `NotTheCheckedFile` kind `"link"`; `notes.txt` byte-identical, same inode and mtime; the moved-away original still holds its bytes; the link is still at the name | M1 (`O_NOFOLLOW`: without it the kind becomes `"other"`) |
| W2 | the same with a HARD link to `notes.txt` | rejects, kind `"other"`; `notes.txt` byte-identical | M2 (fstat comparison) |
| W3 | `shredPath(<set-aside>)` holding `sub/notes.txt`; `afterReaddir(<set-aside>)` swaps `sub` for a link to the person's folder holding `notes.txt` | rejects kind `"folder"`; the person's folder and file byte-identical | M4 (re-check after `readdir`) |
| W4 | `<set-aside>/sub/inner/notes.txt`; the hook fires on the `lstat` of `sub/inner` but swaps `sub` (before that `lstat` resolves) for a link to a person's folder holding `inner/notes.txt` | rejects kind `"folder"`; the person's `inner/notes.txt` byte-identical | M5 (re-check after each child's `lstat`) |
| W5 | `<set-aside>/sub/notes.txt`; `beforeOpen(sub/notes.txt)` swaps `sub` for a link to a person's folder with `notes.txt` | rejects kind `"other"`; the person's file byte-identical | M2 in the walk (a middle swap after the checks) |
| W6 | `<set-aside>/sub/notes.txt`; `afterClose(sub/notes.txt)` swaps `sub` for a link to a person's folder with `notes.txt` | rejects; the person's `notes.txt` still exists, byte-identical; the moved-away `sub/notes.txt` reads zeros over its full length | M6 (`lstat` compare before the unlink) |
| W7 | a folder with `a.bin`; `afterClose(a.bin)` writes `late.bin` into the folder and takes a hard link to it outside | `shredPath` resolves; the folder is gone; the hard link to `late.bin` reads zeros over its full length | M7 (`rmdir` plus one more pass; with a recursive `rm`, `late.bin` is unlinked without being overwritten) |
| W8 | `shredPath(path, expect)` where `expect` is an `lstat` taken before a test-made swap of `path` for a hard link | rejects; the person's file byte-identical | M8 |
| W9 | `openForOverwrite(path, seen)` after a swap for a hard link; and `openForOverwrite(path)` without `seen` on a path that is a link to a person's file | both reject; the person's file byte-identical; no handle left open (the wrapped `open` count equals the `close` count) | M9 |
| W10 | `removeStaleEntry(<set-aside>)` holding `sub/a.bin`; `afterReaddir(sub)` swaps `sub` for a link to a person's folder | never throws; the person's files byte-identical; the hook fired; a second `removeStaleEntry` (no hook) leaves nothing under `.tmp` and the person's folder intact | M10 (sweep overwrite uses the checked walk) |
| W11 | `removeStaleEntry(<plain stale worker folder>)` holding `sub/a.bin`; `afterLstat(sub/a.bin)` swaps `sub` for a link to a person's folder with `a.bin` | never throws; the person's `a.bin` still exists, byte-identical; the hook fired | M11 (`removeTree` in place of the recursive `rm`) |
| W12 | in `fr837-working-copies.test.ts`, plain mode: `dropStoredCopies` for `work/zip-1/a.pdf`; `afterLstat(<real a.pdf>)` (the helper's own `lstat`) swaps `zip-1` for a link to a person's folder holding `a.pdf` | never throws; the person's `a.pdf` exists and is byte-identical (this is the second look's H-f, now a test) | M13 |
| W13 | the same with a destruction held in the project (`destroyingIn` true) | never throws; the person's `a.pdf` exists, byte-identical, not zeroed | M12 (both the `expect` and the fallback's `removeIfSame`) |
| W14 | in `fr834-destroy-ends-jobs.test.ts`: a job cut by `destroyRaw`, its set-aside file swapped for a hard link to a person's file at `beforeOpen` | `destroyRaw` rejects with the SAME error class and message as the existing case made with `shredSeams.failFor` on that file; the person's file byte-identical; with the hook gone, `destroyRaw` again goes through and nothing under `.tmp` holds the job's bytes | the "fail, not skip" rule of 2.1 point 2, and pins that no new sentence appears |
| W15 | `finishCommittedSteps` with a marker whose trashed entry is swapped (hard link) at `beforeOpen` | returns false, the marker stays, the person's file byte-identical; a second call (no hook) returns true and the trash entry is gone | the marker's retry carries a detected swap (R26) |
| W16 | `index/rebuild.ts` `openToOverwrite` path, through the rebuild test kit's swap seam if one exists, else through `openForOverwrite` with the `lstat` it is handed (W9's first half) | the person's file byte-identical | M14 |
| W17 | darwin only, Q1 option (b) if chosen: a middle folder swapped for a link at `beforeOpen` | rejects with kind `"link"` (the kernel's ELOOP from `O_NOFOLLOW_ANY`) rather than `"other"` | the macOS flag |

Every existing test of section 5 must still pass unchanged; none is edited.

---

## 5. What does not change

- **Words.** No sentence a person sees changes or is added. `DESTRUCTION_NOTICE` (`retention.ts:175-176`) is untouched. A swap reaches a person, if at all, through the existing failure of a destruction (W14).
- **The overwrite itself.** Zeros over the full length, `fsync`, then the unlink; the close before the unlink on every system; `shredSeams.failFor` at the same two places (before an overwrite's open; before a non-folder in `shredPath`), so S2, S3, FB1, F1 and F2 work as written.
- **`shredPath` stops at the first failure; the sweep's overwrite carries on past one** (S3: `fr837-working-copies.test.ts:530`).
- **The sweep's order: every overwrite finished before any removal** (S5 :572).
- **A link is removed as a link, never followed** (S4 :552; H3 :437; U1 :365; D1 `import/bulk/fr837-bulk-copies.test.ts:424`; OWN1 :963 and OWN2 :995: a person's linked and Zotero storage files untouched).
- **The helper removes only regular files inside the work folder by real path; a failed overwrite still unlinks the copy** (H1 :415, H2 :423, FB1 `fr837-bulk-copies.test.ts:858`; F1 :732; capture F2 `capture/fr837-capture-copies.test.ts:271`).
- **Ruling A: overwrite only while a destruction is in progress in the project** (E1 `fr837-bulk-copies.test.ts:311`, M3 :622, C3 `fr837-capture-copies.test.ts:211`).
- **FR-834's set-aside, wait and overwrite** (`fr834-destroy-ends-jobs.test.ts` cases 1 :337, 2 :389, the queue kinds :886, :914, :948, :983, published outputs :1033; transcript edit T2 :169, T3 :209).
- **Hard links in a work folder are overwritten** (R906 6; T2, T3, S1, S3, S5, M3, C3 rely on it).
- **The plain removals of section G** keep Node's recursive `rm` unless Q2 says otherwise.
- **`finishCommittedSteps` and `tx.shred`: a failed overwrite keeps the marker** (R26, R92/R94).

---

## 6. Open questions for the coordinator

**Q1. A folder in the middle, on the Mac.** macOS 11 and later have `O_NOFOLLOW_ANY` (value `0x20000000` in `sys/fcntl.h`), which refuses a link in ANY part of the path. Node does not name it in `fs.constants` but passes raw flags to `open`.
- (a) Build 2.1 as written for every system. The middle is closed for every open by the fstat comparison, except a swap before the walk's first `lstat` and the ABA case.
- (b) (a), and on darwin also `O_NOFOLLOW_ANY` on every open of the walk, with the walk's starting folder first turned into its real path (the library on a linked folder, and macOS's `/var` → `/private/var`, must keep working). Test W17 runs only on a Mac, so it needs a Mac run of the library's unit tests before the build goes out.
- (c) (b), and on Linux an anchor through `/proc/self/fd/<n>/`. This adds a second, Linux-only way of naming files, on a system the app does not ship.
- **Recommendation: (a) now; list (b) as its own entry, to be built when a Mac unit-test run exists.** An unnamed raw constant in the destruction code with no test on the machine that runs the tests goes against writing tests first.

**Q2. The plain recursive removals of work folders (1.2 G): `run.ts:1014`, `:1050`, `:3391`; `link-capture.ts:362`; `worker-client.ts:708`, `:867`; `holdPlace` `tmp-registry.ts:37`; `txn.ts:1058`; `repo.ts:588/597`.** Node's rimraf has the middle-folder window inside it (removal only, never zeroing).
- (a) Leave them and list one entry.
- (b) Route each one through `removeTree` now (one line each; `holdPlace` is synchronous and would need a synchronous twin).
- (c) Only the sweeps' removal (`removeStaleEntry`, this design), and list the rest.
- **Recommendation: (c).** The sweep is named by the fault. The others are in import, capture and lock code that has just been through three reviews, and each change would need its own door test.

**Q3. What a detected swap does.**
- (a) The step FAILS: a destruction before its change fails, a committed one keeps its marker, a sweep leaves the entry.
- (b) The step treats the name as "no longer ours": it removes the link and reports success.
- **Recommendation: (a).** It is the known and bounded state. A retry then removes the link through the existing machinery. Under (b) a destruction would return as if nothing had happened while the other program holds the moved bytes.

**Q4. File systems that give no stable inode (some network or FUSE volumes, where `ino` reads 0).**
- (a) Compare device and inode always. A mismatch fails safe: an overwrite refused, a destruction failed.
- (b) When both inodes read `0n`, check `isFile()` only.
- **Recommendation: (b).** (a) could make every destruction fail on such a volume, with no person able to tell why.

**Q5. A hard link to a person's file placed in a work folder before any check** (2.6 item 4).
- (a) Leave it, as Ruling R906 6 decided.
- (b) Refuse to overwrite a file whose link count is above 1 (unlink only). Many existing tests that observe the overwrite through a hard link would then need another way to see it.
- **Recommendation: (a).**

**Q6. The internal error `NotTheCheckedFile`.** It carries no sentence. If any layer maps library errors to words by class or message, W14 shows whether a person would see anything new.
- (a) A plain internal error, with W14 pinning that the answer equals today's failed-overwrite answer.
- (b) Reuse an existing error class.
- **Recommendation: (a).** If W14 shows a difference, it comes back as a NEEDS RULING. No new words are written.
