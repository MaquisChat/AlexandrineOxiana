# FR-851: the overwrite acts only on what it checked (the design to build)

Judged from the two designs `design-FR851-small.md` ("small") and `design-FR851-worst.md` ("worst").
Code read in `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837` at 908fe52 (branch `fr-837-working-copies`), read only.
Nothing was run. Paths are under `packages/library/src/` unless written in full. Line numbers are that commit's.

Verdict in one paragraph. The small design is the base: one guarded open (O_NOFOLLOW where the system has it,
then the opened file's device and inode compared with the check), required by the type checker at every overwrite.
The worst design's large rewrite of the walk (its own `rmdir` walker in place of Node's recursive removal, three
modes, a compare before every removal, an `expect` on the helper) is NOT taken: most of its extra checks only move a
window that is already two adjacent system calls wide, it changes the destruction's own removal code that three
reviews have just passed, and two of its claims are false (attacks W-1 and W-3). Grafted from it: exact (bigint)
identities, O_NONBLOCK, an internal error class that carries no system code, a check of the folder before each child
of a walk, and a compare before the one removal that follows a long overwrite. Added by me, missed by both: the
stray trash copies of a destruction are checked by name seconds before they are overwritten (`retention.ts`
`strayCopies` → `repo/destroy.ts:211`), and a middle-folder swap in that time gets a person's file zeroed; the
identity taken at the check is now handed to `shredPath`.

---

## A. WHAT HAPPENS TODAY (verified)

### A.1 The primitives, `fs/shred.ts`

- `overwriteThrough(fh)` :19-27: `fh.stat()` for the size, zeros through the handle, `fh.sync()`. No check.
- `openForOverwrite(path)` :33-36: the seam `shredSeams.failFor` (:34), then `fsp.open(path, "r+")` (:35). It checks
  nothing and follows a link at the last part and in the middle.
- `overwriteFile(path)` :38-45: its own `fsp.open(path, "r+")` (:39), `overwriteThrough`, `close` in `finally`.
- `shredPath(path)` :48-64: `lstat` (:51; ENOENT returns). A folder: `readdir` (:57), `shredPath(join(path, name))`
  for each in turn, then `fsp.rm(path, { recursive: true, force: true })` (:58; Node's own recursive removal, which
  normally meets an empty folder here). Otherwise: the seam (:61), `overwriteFile(path)` if `isFile()` (:62), then
  `fsp.rm(path, { force: true })` (:63; never follows a link at the last part).

### A.2 Every check by name followed by a use by name, in the code a destruction or a clean-up uses

| # | Place (verified) | Check → use | What a same-user program gains by a swap in between | Closable in Node 22? |
|---|---|---|---|---|
| C1 | `shredPath` :51 → :62 → `overwriteFile` :39 | lstat says regular file → open "r+" | file → symbolic link to a person's file: that file is ZEROED (second look H-e); file → hard link renamed in: ZEROED | last part: O_NOFOLLOW (POSIX); open-then-fstat compare (every system) |
| C2 | same, a folder on the path swapped between :51 and :39 | as C1 | a person's same-named file ZEROED | fstat compare (the open reaches another inode) |
| C3 | `shredPath` :51 → :57 and the loop | folder lstat → readdir → each child by joined name, for as long as the walk lasts (seconds: each child is a full overwrite with fsync) | the folder (or a sub-folder) swapped for a link to a person's folder: every same-named file of it is ZEROED and REMOVED: the worst single case | narrowed, not closed: a check of the folder's identity before each child |
| C4 | `shredPath` :62 → :63 | after the overwrite (seconds for a large file) → `rm` by name | a middle folder swapped during the overwrite: a person's same-named file REMOVED | narrowed, not closed: an lstat compare just before the `rm` |
| C5 | `shredPath` :58 and every plain recursive `rm` | Node's recursive removal: its own lstat, rmdir, on ENOTEMPTY a readdir and joined names | a sub-folder swapped inside it: the person's same-named files REMOVED (never zeroed) | not in Node 22 (no `unlinkat`) |
| C6 | `destroy-jobs.ts` `overwriteEach` :321 → :328 (`openForOverwrite`) | as C1 | as C1 (second look: "same window as H-e") | as C1 |
| C7 | `overwriteEach` :321 → :323 and its loop | as C3 | as C3 but overwrite only | as C3 |
| C8 | `removeStaleEntry` :316 | recursive `rm` | as C5 | as C5 |
| C9 | `destroyAside` :188 | `shredPath(aside)` | C1 to C5 | as those |
| C10 | `destroyAside` :199 `rmSync(folder, { force: true })` (not recursive) | — | a link is unlinked as a link; a folder makes it throw (caught) | already safe |
| C11 | `setAsideAndHold` :283 `renameSync`; `placeHolder` :341 `writeFileSync(..., { flag: "wx" })` | rename moves the entry itself; O_CREAT\|O_EXCL fails on any existing name, a dangling link included | through a swapped `.tmp`: an empty file made in the person's folder, or ENOENT; nothing read, zeroed or removed | already safe enough |
| C12 | `stored-copies.ts` `dropStoredCopies` :31-39 | realpath of `.tmp` and work (:31-32), realpath of the file (:35), `within` (:36), `lstat(real).isFile()` (:38), then `shredPath(real)` with fallback `fsp.rm(real)` (destruction in the project) or `fsp.rm(real)` | last part swapped after :38: `rm` and `shredPath`'s own lstat see the link (second look H-d, safe); `zip-1` swapped after :35 or :38: the person's same-named file REMOVED in plain mode and ZEROED and REMOVED in shred mode (H-f); and today the fallback `rm` after any failed shred removes through the swapped folder | plain mode: lstat → rm are adjacent calls; not closable. Shred mode: see C1, C2, C4, and the fallback (below) |
| C13 | `retention.ts` `strayCopies` :301-325 (walk: lstat :312, readdir :314, push the path :315) → `repo/destroy.ts:211` `shredPath(p)` | paths collected at :410; shredded inside the change, after `holdingBackups`, `holdingOldCopies`, `endJobsOn` (up to the cancel bound, seconds) and the test seam `betweenPlanAndChange` (:423) | a folder under `.tmp/trash-<x>/` swapped for a link to a person's folder holding a file of the destroyed file's name: that file ZEROED and REMOVED by the destruction itself. **Missed by both designs** | narrowed to adjacent calls by handing the collected identity to `shredPath` |
| C14 | `repo/mutate.ts:600` (`tx.shred`), `repo/txn.ts:1051` (`finishCommittedSteps`, also run by recovery) | `shredPath` on the change's own trash entry | C1 to C5 inside the entry; a swap of a folder ABOVE the entry before the walk's first lstat is not seen | inside: as C1-C4; above: not closable |
| C15 | `worker-client.ts:803` (published outputs of a cut job), `repo/restore.ts:675`, `export/backup.ts` :1004 :1117 :1120 :1183 :1327 :1336 :1593, `export/project-export.ts` :545 :649 :713 :717 :728 | `shredPath` | C1 to C5 | through `shredPath`, no change of their own |
| C16 | `index/rebuild.ts` `openToOverwrite` :219-227 (lstat :222 → `openForOverwrite` :223) and `shredIndexFile` :176-184 (lstat :178 → `shredPath` :180) | as C1, on `library.sqlite` and its -wal/-shm in the library root | as C1 | as C1 |
| C17 | The sweeps: `repo/repo.ts` `sweep` :581-604 (`clear` :583, `.tmp` :599 with `removeStaleEntry`), `worker-client.ts` `removeStaleTemp` :1212-1224 (:1222) | readdir of `.tmp`, then each matching name | the top entry swapped for a link: removed as a link (pinned by S4); inside: C7, C8. `.tmp` itself swapped for a link: the names matched are the app's own patterns (`batch-`, `worker-…`, `trash-`…) | top part safe; `.tmp` itself not closable |
| C18 | Plain recursive removals of work folders (no overwrite): `import/bulk/run.ts` :1014 :1050 :3391; `capture/link-capture.ts:362`; `worker-client.ts` :708 :867; `tmp-registry.ts:37` (`holdPlace`, `rmSync`); `repo/mutate.ts:610`; `repo/txn.ts` :632 :1058; also `capture/browser-capture.ts:243`, `import/bulk/scan.ts` :290 :362 :391, `import/ocr.ts:297`, `import/proxies.ts:395`, `transcript-segments.ts:468`, `import/zotero-web.ts:653`, `import/sqlite-copy.ts:179`, `repo/restore.ts` :577 :899, `repo/projects.ts:204` | Node's recursive removal | C5 (removal only). With Promise.all over thousands of names (a large batch folder) the queued lstats and unlinks of later siblings run after the parent can be swapped: the window is not one call wide | no |

Outside: `repo/io.ts:240` `truncateDurable` opens "r+" by name (the journal's own tail); not an overwrite, not a work folder.

### A.3 Facts the designs rely on, checked

- Precedents in the library: `asset-content.ts:143` opens with `O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0)`
  and turns ELOOP into its own error (:146); `import/watch.ts:2399-2402` opens with O_NOFOLLOW and then requires
  `fh.stat({ bigint: true })` to be a regular file with the judged inode. The pattern of this design exists twice.
- What a person sees when a destruction fails on an error with no class of its own:
  `apps/library-service/src/errors.ts` `toApiError` maps unknown errors to the general sentence; ENOENT/ENOTDIR and
  EACCES/EPERM get their own sentences (`errors.ts:243-244`); the event form carries the system code
  as `errno`. So an error that carries no `code` lands on exactly the answer today's seam error
  ("simulated overwrite failure") gets.
- No test calls `shredPath` or `openForOverwrite` directly; 19 test files mock `node:fs/promises`, and those that
  wrap `lstat` pass extra arguments on (`repo/linked-file.test.ts:19`), so `{ bigint: true }` reaches the real call.
- `strayCopies` is used only in `retention.ts` (:410, :427, :451, :464, :475, :481) and `repo/destroy.ts` (:102, :211).

### A.4 Claims of the two designs, checked

Small:
- True: every line number in its tables that I opened (shred.ts, destroy-jobs.ts, stored-copies.ts, rebuild.ts
  :219-227, mutate.ts :600, txn.ts :1051, destroy.ts :211, worker-client.ts :803 :1222, run.ts :1014-1016 :1050 :3391,
  link-capture.ts :353-354 :362, the 0700 folders); "no test hooks the string r+" (the two "r+" in tests are the
  tests' own opens).
- Unproven: "libuv answers dev and ino for lstat and fstat from the same file-information call" on Windows. Newer
  libuv has a by-name stat path on recent Windows that fills `st_dev` from a different structure than the handle
  path; I could not verify they agree, so a device compare on Windows may refuse every file (Q1).
- Weak: numbers, not bigint. Windows file ids carry a sequence number in the high bits and often exceed 2^53, so two
  different files can round to the same number (a false match). Mended: bigint on both sides.
- False in part (attack S-4): "the next open's recovery runs shredPath, which now finds the link, removes it as a
  link". True for a symbolic link; for a hard link renamed in, the recovery overwrites it, i.e. zeroes the person's file.
- Its list of plain removals (P13) is incomplete (see C18); its P14 misses the seconds-wide window of C13.

Worst:
- True: the line numbers of its tables and of the tests it cites (S3 :530, S4 :552, S5 :572, H1 :415, H2 :423,
  H3 :437, U1 :365, FB1 `fr837-bulk-copies.test.ts:858`, F1 :732, F2 :271, C3 :211, E1 :311, M3 :622), the
  `DESTRUCTION_NOTICE` at `retention.ts:175-176`.
- Wrong: `repo.ts:588/597` (the clear is :583, the `.creating-` call :592).
- False: 2.6 item 3, "the open is still checked by its own fstat (no zeroing)" under an ABA swap (attack W-1).
- False: W14 "rejects with the SAME error class and message" as the seam case. Its own design throws
  `NotTheCheckedFile`, the seam throws a plain `Error("simulated overwrite failure")`, and `endJobsOn` passes the error
  on unchanged (:236). The words are the same only after the service's mapping; the test must assert that, not the class.
- False: W15's end state (attack W-3).
- Vacuous: Q4 (both inodes `0n`). A strict compare already answers "same" when both inodes are 0 and the devices are
  equal; the special case only adds a path that ignores the device.

---

## B. THE ATTACKS

"Succeeds" means a person's file is zeroed or removed, a file is removed while read, a destroyed copy stays readable
without a bound, or crash-safety is lost.

### Against the small design

- **S-1. Folder swapped during the walk (C3).** A set-aside folder holds `A/big.bin` (1 GB) and `A/c.bin`. While
  `shredPath` overwrites `big.bin`, another program renames `A` away and puts at its name a link to the person's
  folder `P` (holding a `c.bin`). (Swapping a CHILD folder is safe: its own lstat sees the link and removes it as a
  link.) The next child's lstat goes through the link to `P/c.bin`, the open passes O_NOFOLLOW (the last part is a
  file) and the compare (the lstat was taken through the same link): `P/c.bin` is ZEROED and REMOVED, and so is
  every other same-named file. **Succeeds**; the design calls it
  open on purpose but its window is seconds, not microseconds (the design says so itself). Mended in C by the folder
  check before each child.
- **S-2. Middle swap during a long overwrite, then the removal (C4).** `A/sub/notes.txt` (large) is overwritten; during
  the writes `sub` is swapped for a link to `P` holding `notes.txt`; `:63` `rm` removes `P/notes.txt`. **Succeeds**
  (removal, not zeroing). Mended in C by the compare before the `rm`.
- **S-3. The helper's fallback after a refusal (C12).** Shred mode. `zip-1` is swapped for a link to `P` (holding
  `a.pdf`) between `shredPath`'s lstat and its open. The open reaches `P/a.pdf`, the compare refuses: good. Then
  `.catch(() => fsp.rm(real))` (:39) removes `P/a.pdf` through the link. **Succeeds** (removal). Mended in C: no
  fallback when the refusal is a detected swap; the work's own end-of-work removal then meets `zip-1` as a link and
  unlinks the link.
- **S-4. A hard link renamed in, and the retry.** `tx.shred` (mutate.ts :600). After the trash entry's lstat another
  program renames a hard link to the person's file onto the entry's name. The compare refuses; the marker stays
  (R26). At the next open `finishCommittedSteps` runs `shredPath` again: its lstat now sees a regular file (the hard
  link), the open and the compare agree, the person's file is ZEROED. **Succeeds after the retry.** Not closable
  without refusing files with more than one link (R906 6 ruled that out). It is the same class as a hard link present
  before the check; a program that can make a hard link to the person's file can zero it itself. Stated in C and D,
  pinned only for the first pass; Q5.
- **S-5. Stray trash copies (C13).** A destruction of `interview.m4a` collects `.tmp/trash-<x>/<src>/interview.m4a`.
  During `endJobsOn` (seconds), another program swaps `.tmp/trash-<x>/<src>` for a link to the person's folder that
  holds an `interview.m4a`. `destroy.ts:211` `shredPath(p)`: lstat through the link, the compare agrees: the person's
  file is ZEROED and REMOVED, inside the destruction. **Succeeds** under both designs. Mended in C.
- **S-6. Windows.** If `dev` differs between `lstat` and `fstat` on some Windows path, every overwrite is refused:
  every destruction fails (loud, but Windows "must at least not break"). **Possible, unverified.** Mended by Q1 (a):
  compare the inode only on Windows.
- **S-7. Hang on a FIFO.** A FIFO renamed in: O_RDWR on a FIFO does not wait on Linux; on macOS I believe it does not
  either, but it is not proven. **Not shown to succeed**; O_NONBLOCK (no effect on a regular file) removes the question
  at no cost, as `asset-content.ts:143` does.
- **S-8. Crash between lstat and open, between open and compare.** Nothing written; the existing retries run.
  **Fails** (safe).
- **S-9. The app's own work.** Nothing in the app replaces a file it shreds (destroyed files are moved into the
  trash first; set-aside folders are renamed away and held). One exception exists by design: a folder that could not
  be set aside is shredded IN PLACE (`destroyAside` `inPlace`) while, after a change that went through, the job may
  still run (R891). If that job's writer replaces a file by rename at that moment, the compare refuses, `shredPath`
  stops at that first failure (as today on any failure), `endDestruction` swallows it (:254), and the folder keeps
  its ordinary name, so the next sweep removes it plainly. Today the overwrite would have gone through. **A new
  trigger of an already listed gap** (R896 5: "a folder that could not be moved aside AND whose in-place overwrite
  failed"); the set-aside failing at all is rare on the Mac (T3 simulates EPERM). Stated in D; Q6.

### Against the worst design

- **W-1. ABA in the walk zeroes, against its own claim.** In its walk: after `readdir` and M4, the program swaps the
  folder `F` for a link to `P` just before the child's lstat (cst = `P/x`'s identity), swaps it back before M5 (M5
  passes), and swaps it to the link again before the open: the open reaches `P/x`, its fstat equals cst, `P/x` is
  ZEROED. Three timed renames. **Succeeds** (deliberate only), and contradicts its 2.6 item 3. The final design
  states the same limit honestly.
- **W-2. M8, M12, M13 move adjacent windows; they do not narrow them.** Plain mode: today `lstat(real)` (:38) is
  immediately followed by `rm(real)`. `removeIfSame` adds a second lstat and then the same `rm`: the last check and
  the removal are still two adjacent calls. Shred mode: the anchor is the helper's lstat, taken right after
  `realpath` (:35); a swap between those two poisons the anchor exactly as a swap before `shredPath`'s own lstat did.
  **The second look's exact probe H-f becomes a passing test, but the window is the same width.** Not grafted.
- **W-3. Its W15 cannot hold.** A hard link renamed in at `beforeOpen`: the first `finishCommittedSteps` returns
  false (good); "a second call returns true and the trash entry is gone" only by overwriting the hard link: the
  person's file is ZEROED by the second call. **Succeeds** (S-4's class); the test as written would fail, or pass only
  if it stops asserting the person's file after the second call.
- **W-4. The `rmdir` walker in place of Node's recursive removal.** A destruction's trash or set-aside folder where
  something appears after the walk: today removed plainly (no overwrite); worst: one more pass, then the step FAILS
  (destruction fails, or the marker stays). Safe for a person's files, but a new way for a destruction to fail, and
  in `removeStaleEntry` it now governs every matched `.tmp` entry (`trash-`, orphan backups, scratch temps, `batch-`),
  replacing removal code no one has reported broken. **No harm shown; a large behaviour change for a narrowing of
  C5 that its own Q2 leaves open for every other caller.** Not grafted; C5/C18 listed (Q4).
- **W-5. Optional `seen`.** `openForOverwrite(path, seen?)` lets a future caller skip the check silently. The small
  design's required argument is stronger. Not taken.
- **W-6. S-5 (strays)** succeeds against it too: its `shredPath(p)` at `destroy.ts:211` has no `expect`.
- **W-7. ELOOP → its own error.** Sound (no system code reaches the answer); grafted.

### Against both, accepted and stated

- A folder ABOVE a walk's start swapped before the walk's first lstat (the trash folder above a `tx.shred` entry,
  `.tmp` itself): nothing earlier to compare with. Not closable in Node 22; the names under `.tmp` are the app's own.
- Adjacent-call windows (last check → open, last check → unlink): closable only with `openat`/`unlinkat`.

---

## C. THE FINAL DESIGN

### C.1 In words

1. **One guarded open for every overwrite.** `openForOverwrite(path, seen)` opens with
   `O_RDWR | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0)` and then requires the opened file to be a regular file with the
   same inode (and, off Windows, the same device) as `seen`, the bigint lstat its caller took. `seen` is required, so
   the type checker shows every caller. A link at the last part is never opened on macOS and Linux; any other object
   put in place after the check, on any system, is opened at most and closed with nothing written. ELOOP and a
   mismatch both become one internal error, `NotTheCheckedFile`, which carries no system code.
2. **A walk checks its folder before each child.** In `shredPath` and in the sweep's `overwriteEach`, the folder's
   identity from its own first lstat is checked again (lstat, a folder, same identity) before each child is begun. The
   seconds-wide window of a walk becomes the gap between that check and the child's own lstat.
3. **After a long overwrite, the name is checked before it is removed.** In `shredPath`, after a regular file's
   overwrite and close, an lstat must show the same file before the `rm`; nothing there means gone; anything else
   is `NotTheCheckedFile`.
4. **A destruction's stray copies keep the identity they were found with.** `strayCopies` returns each path with the
   identity of its lstat; `repo/destroy.ts` hands it to `shredPath(path, expect)`, whose first lstat must match.
5. **A detected swap fails the step; it is never "skipped" and never followed by a plain removal through the same
   name.** The caller's existing failure path runs: a destruction before its change fails with today's answer; a
   committed change keeps its marker (R26) and is finished at the next open; the sweep carries on and removes the
   entry with its existing removal; the helper leaves the name to the work's own end-of-work removal (which meets a
   swapped-in link as a link). A plain I/O failure keeps today's paths, the helper's fallback included (FB1, R910 3).
6. **What stays open on purpose:** a folder in the middle of the path at the moment of an adjacent call (check → open,
   check → unlink), a timed ABA swap, a folder above a walk's start, Node's own recursive removals (C5, C18), and a
   hard link to a person's file renamed in (refused at once, but any later pass by name treats it as the app's own:
   R906 6's class). Acceptable because only a program of the same user can do any of these, inside 0700 folders it
   could not otherwise be stopped from touching, and such a program can already zero or remove the person's files
   itself (R910 4); the app itself never makes these swaps. Node 22 offers no `openat`, `unlinkat` or `fdopendir`;
   `realpath` is itself a check by name; `/proc/self/fd` is Linux only; macOS `O_NOFOLLOW_ANY` is Q3.

### C.2 File by file

**`fs/shred.ts`**
- Import `constants` from `node:fs`. `const OVERWRITE_FLAGS = O_RDWR | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0)`.
- `export interface FileId { dev: bigint; ino: bigint }`.
- `export class NotTheCheckedFile extends Error` with `kind: "link" | "other" | "folder"`; a neutral internal
  message; no `code` property.
- `function sameFile(st: BigIntStats, id: FileId): boolean`: `st.ino === id.ino && (process.platform === "win32" || st.dev === id.dev)` (Q1).
- `export async function openForOverwrite(path: string, seen: FileId): Promise<FileHandle>`, in order:
  1. the seam `shredSeams.failFor` (unchanged, first);
  2. `fsp.open(path, OVERWRITE_FLAGS)`; ELOOP → throw `NotTheCheckedFile("link")`; any other error as today;
  3. `fh.stat({ bigint: true })`; not `isFile()` or not `sameFile` → `await fh.close()`, then throw
     `NotTheCheckedFile("other")`;
  4. return `fh`.
- `overwriteFile(path, seen)`: `openForOverwrite(path, seen)` in place of its own open; `overwriteThrough`; close in
  `finally` (the close still comes before any removal, on every system).
- `async function folderStill(path, id)`: `lstat(path, { bigint: true })` must be a directory with `sameFile`, else
  throw `NotTheCheckedFile("folder")` (an lstat error is thrown as it is).
- `export async function shredPath(path: string, expect?: FileId)`, in order:
  1. `st = lstat(path, { bigint: true })`; ENOENT → return (as :51-55).
  2. `expect` given and not `sameFile(st, expect)` → throw `NotTheCheckedFile("other")`.
  3. A folder: `names = readdir(path)`; for each name: `folderStill(path, st)`, then `shredPath(join(path, name))`.
     Then `fsp.rm(path, { recursive: true, force: true })` unchanged (C5 stays; Q4).
  4. Otherwise: the seam (as :61).
  5. A regular file: `overwriteFile(path, st)`; then `now = lstat(path, { bigint: true })`: ENOENT → return; not a
     regular file or not `sameFile(now, st)` → throw `NotTheCheckedFile("other")`.
  6. `fsp.rm(path, { force: true })` (as :63; a link or anything else at the last part is removed as itself).
- `overwriteThrough`, `shredSeams`: unchanged. Comments say what O_NOFOLLOW and the compare do and do not close.

**`destroy-jobs.ts`** (`overwriteEach` :320-337 only)
1. `st = lstat(path, { bigint: true })` (`.catch(() => null)` as now).
2. A folder: for each name of `readdir` (as now): if `folderStill(path, st)` throws, return (stop this folder; never
   throws); else `overwriteEach(join(path, name))`.
3. A regular file: `openForOverwrite(path, st)`, `overwriteThrough`, close; every failure caught as now (:334).
`removeStaleEntry`, `destroyAside`, `endJobsOn`, `setAsideAndHold`, `placeHolder`: unchanged.

**`stored-copies.ts`** (:39 only)
- Shred mode: `shredPath(real).catch((e) => (e instanceof NotTheCheckedFile ? undefined : fsp.rm(real, { force: true })))`.
  Plain mode unchanged. No `expect` here (attack W-2: it would only move an adjacent window).

**`index/rebuild.ts`** (`openToOverwrite` :219-227)
- `const st = await fsp.lstat(path, { bigint: true }); if (!st.isFile()) return undefined; return await openForOverwrite(path, st);`
  Its `catch` already answers `undefined` ("as before").

**`retention.ts`** (`strayCopies` :301-325 and its users)
- The walk's lstat with `{ bigint: true }`; push `{ path: p, seen: { dev: st.dev, ino: st.ino } }`; return type
  `Array<{ path: string; seen: FileId }>`.
- :451 `strays.map((s) => toRel(root, s.path))`; :481 `strays.length` unchanged.

**`repo/destroy.ts`**
- :102 `strayCopies: Array<{ path: string; seen: FileId }>`; :211 `for (const s of input.strayCopies) await shredPath(s.path, s.seen);`

No new seam, no new export beyond `FileId` and `NotTheCheckedFile`, no library mutation added or reordered.

---

## D. WHAT EACH BAD MOMENT DOES

| Moment | Under the final design | End state |
|---|---|---|
| Last part swapped for a symbolic link between check and open (any caller) | macOS/Linux: ELOOP → `NotTheCheckedFile("link")`, nothing of the target opened. Windows: opened, compare refuses, closed, nothing written | the link stays at the name; every retry removes it as a link (shredPath :63 path, rimraf, the sweeps) |
| Last part swapped for a hard link to a person's file | refused now | a later pass by name (marker retry, sweep, destruction retry) overwrites it: R906 6's class; the helper's path does not retry (its end-of-work removal only unlinks the name) |
| Middle folder swapped between a child's lstat and its open | compare refuses | as above; retries that start below the swapped folder meet it as a link |
| Folder swapped during a walk, before the next child | `folderStill` refuses: `shredPath` throws; the sweep stops that folder | person's files untouched; the entry is removed by the existing removal, which meets the link as a link |
| Middle folder swapped during a long overwrite | the compare before the `rm` refuses | our file already zeroed (through the checked handle); nothing of the person's removed |
| Stray copy's folder swapped between `strayCopies` and the change | `expect` refuses inside the change (before the certificate) | the destruction fails with today's answer; a retry's `strayCopies` walks from the trash folder's top and meets the link as a link |
| A swap detected in `destroyAside` before the change | `endJobsOn` lets the error out: the destruction fails (R891) | the set-aside folder keeps its set-aside name; the next destruction or the next sweep handles it |
| After the change (`endDestruction` :254) | swallowed (R892) | the next sweep overwrites what it can and removes the entry (R896 5) |
| In `tx.shred` / `finishCommittedSteps` | `shredded = false`, the marker stays (R26) | finished at the next open |
| In the sweep | caught per entry (:334), the walk carries on, the entry removed | nothing followed |
| In the helper (shred mode) | no fallback removal; never throws | the name is left to the work's end-of-work removal; what the other program moved away is beyond the app (if moved inside the work folder, it is removed plainly at the work's end: FR-848/FR-849's class) |
| In the rebuild's `openToOverwrite` | `undefined` | "as before: not overwritten through the handle" |
| Crash between check and open, open and compare, compare and write | nothing written | the existing retries run; nothing new to recover |
| Crash during the writes, or between the close and the compare before `rm` | as today | the next pass overwrites again |
| A lock arriving (`holdPlace` replaces a work folder by an empty file) | a check meets ENOENT/ENOTDIR or a non-folder: fails as today | FR-825's held place |
| A destruction arriving before, during or after a batch's or capture's store | Ruling A unchanged (`destroyingIn` decides shred or unlink) | as today |
| A plain overwrite failure (EACCES, EIO, the seam) | unchanged: the helper still falls back to a plain removal (FB1); the sweep carries on (S2, S3) | as today |
| Two at once (the open's sweep and `removeStaleTemp`; two batches; two captures) | separate names or `activeTemp`; a second shred meets ENOENT, or a new file at the name, which is now refused instead of zeroed | as today or safer |
| A FIFO renamed in | O_NONBLOCK: the open does not wait; the compare refuses | step fails, nothing written |
| An in-place shred while the job's writer replaces a file by rename (S-9) | refused; `shredPath` stops at that failure; swallowed after the change | the folder, under its ordinary name, is removed plainly by the next sweep: a new trigger of R896 5's listed gap (Q6) |
| Windows | no O_NOFOLLOW, no O_NONBLOCK (`?? 0`); compare by inode only (Q1) | a swap refused; an unswapped file compares equal (NF12 on the Windows build) |

---

## E. TESTS FIRST

New file `packages/library/src/fs/fr851-overwrite-opens-what-was-checked.test.ts`. No product seam: `vi.mock("node:fs/promises")`
wraps `lstat`, `readdir`, `open` and each returned handle's `close` with one-shot hooks (`afterLstat(path)`,
`beforeOpen(path)`, `afterClose(path)`), which swap with synchronous `node:fs` calls (`renameSync` away, then
`symlinkSync` or `linkSync`). Every test asserts its hook FIRED. The person's files are made outside the library root
with known bytes; their bytes, size, mtime and inode are compared before and after. Symbolic-link tests
`skipIf(win32)`; hard-link tests run everywhere.

| Test | Set-up and swap | Exact assertion | Catches (line of the mend) |
|---|---|---|---|
| NF1 | `shredPath(<aside>/a.bin)`; `afterLstat(a.bin)`: a.bin → symlink to the person's `notes.txt` | rejects with `NotTheCheckedFile`, `kind === "link"`, `code === undefined`; `notes.txt` identical; the link is still at the name | `OVERWRITE_FLAGS` O_NOFOLLOW (kind becomes "other"); the ELOOP wrap (code "ELOOP") |
| NF2 | as NF1, the swap `renameSync(H, a.bin)`, H a hard link to `notes.txt` | rejects, `kind === "other"`; `notes.txt` identical (no zero byte), same inode | `openForOverwrite` step 3 (the compare); `shredPath` passing `st` to `overwriteFile` |
| NF3 | `<aside>/sub/notes.txt`; `beforeOpen(sub/notes.txt)`: `sub` → symlink to the person's folder holding `notes.txt` | rejects; the person's `notes.txt` identical | the compare, for a middle swap |
| NF4 | `<aside>/F/` with `x.bin`, `y.bin` (64 KiB each); `afterClose` of whichever is first: `F` → symlink to the person's folder holding `x.bin` and `y.bin` | rejects with `kind === "folder"`; both person's files identical and present | `folderStill` before each child in `shredPath` |
| NF5 | `<aside>/sub/notes.txt`; `afterClose(sub/notes.txt)`: `sub` → symlink to the person's folder holding `notes.txt`; a hard link to the original taken first | rejects; the person's `notes.txt` exists, identical; the original's hard link reads zeros over its full length | the lstat compare before the `rm` (step 5) |
| NF6 | `removeStaleEntry(<set-aside entry>)` with `partA`, `partB` (hard links taken first); `afterLstat(partA)`: symlink swap; second case: hard-link rename swap | resolves; the person's file identical and present (and in the hard-link case, its link count is back to what it was); `partB`'s hard link reads zeros; the entry is gone | `overwriteEach` passing its `st` |
| NF7 | `removeStaleEntry(<set-aside entry>)` holding `sub/a.bin`, `sub/b.bin`; `afterClose` of the first: `sub` → symlink to a person's folder with `a.bin`, `b.bin` | resolves; both person's files identical and present | `folderStill` in `overwriteEach` |
| NF8 | `dropStoredCopies` with a destruction held in the project (`beginDestruction`), for `<.tmp>/batch-x/zip-1/a.pdf`; `beforeOpen(a.pdf)`: `zip-1` → symlink to a person's folder holding `a.pdf` | resolves; the person's `a.pdf` exists and is identical; then the work's own removal (`fsp.rm(work, { recursive, force })`, as `run.ts:1050`) leaves the person's folder and file intact | `stored-copies.ts:39`: no fallback on `NotTheCheckedFile` |
| NF9 | a destruction (`destroyRetained`-level, as the retention tests) of a file named `interview.m4a` with an orphan `.tmp/trash-<uuid>-1/src/interview.m4a` (hard link taken); `retentionSeams.betweenPlanAndChange`: `src` → symlink to a person's folder holding `interview.m4a` | the destruction rejects; the person's file identical; with the seam cleared, the same destruction goes through, the person's file is still identical, and the stray's hard link reads zeros | `strayCopies` identity + `destroy.ts:211` `shredPath(s.path, s.seen)` + step 2 of `shredPath` |
| NF10 | `openForOverwrite(Y, lstat(X))`, X and Y two regular files | rejects `kind === "other"`; Y identical; the wrapped `open` count equals the `close` count | the compare and the `close` before the throw (now visible on POSIX) |
| NF11 | a refusal inside a destruction: a job cut by a destruction (as `fr834-destroy-ends-jobs.test.ts` case 1), its set-aside file swapped by a hard-link rename at `beforeOpen` | the destruction rejects; the rejection has no `code` and is not an instance of any class `toApiError` maps (so the answer is the general sentence, as for the seam's error, pinned by `apps/library-service/src/event-errors.test.ts`); the person's file identical | that no new words arise (the ELOOP wrap; no `code`) |
| NF12 | nothing swapped: `shredPath` of a 3 MiB file, of a folder with two levels, `openForOverwrite(p, lstat(p, bigint))` + `overwriteThrough` | hard links read zeros over their full length; the paths are gone; nothing rejects | a compare that refuses an unswapped file (number against bigint, a device compare that differs, a wrong flag) |

Compile-time pin: `seen` is required (`openForOverwrite`, `overwriteFile`), and `strayCopies`' new type: a caller that
drops either does not type-check. The library's typecheck is part of the verification.

---

## F. MUTATIONS a reviewer should try (each alone, restored; each must fail by assertion)

1. Drop O_NOFOLLOW from `OVERWRITE_FLAGS` → NF1 (kind).
2. Drop the identity compare in `openForOverwrite` → NF2, NF3, NF10.
3. `overwriteFile` opening by its own `fsp.open` again (cast) → NF2.
4. `overwriteEach` passing a fresh lstat taken after the hook (cast) → NF6.
5. Remove `folderStill` from `shredPath`'s loop → NF4; from `overwriteEach` → NF7.
6. Remove the compare before the `rm` in `shredPath` → NF5.
7. Restore the unconditional fallback in `stored-copies.ts:39` → NF8.
8. `destroy.ts:211` back to `shredPath(s.path)` → NF9.
9. Drop the `close` before the throw → NF10 (counts).
10. Pass ELOOP through unwrapped → NF1 (`code`), NF11.
11. Compare `dev` on Windows too, or compare numbers instead of bigints → NF12 on the Windows build (listed, not runnable here).
12. Swap the order: the seam after the open in `openForOverwrite` → S2, S3, FB1 (existing).

---

## G. WHAT DOES NOT CHANGE (and the tests that pin it, unedited)

- The ordinary overwrite: zeros over the full length, fsync, close before unlink, a link removed as a link, a folder
  walked: `fr837-working-copies.test.ts` S1-S5 (:508-600), T2 :169, T3 :209, U1 :365, H1-H3 :415-437;
  `fr834-destroy-ends-jobs.test.ts` (all); `index/destroyed-text-files.test.ts`; `retention*.test.ts`;
  `export/backup-*.test.ts`, `export/retention-*.test.ts`, `repo/restore*.test.ts`.
- A plain overwrite failure: the helper falls back to an unlink (FB1 `import/bulk/fr837-bulk-copies.test.ts:858`);
  the sweep carries on (S2, S3 :530); a destruction fails (FR-834 tests); the seam fires before any open (S2, S3, FB1).
- `shredPath` stops at its first failure; the sweep's overwrite is finished before its removal (S5 :572).
- FR-837's guards: never a person's file outside the work folder, a link leading out, a directory, the work folder
  itself (U1, H1-H3, D1 `fr837-bulk-copies.test.ts:424`, OWN1 :963, OWN2 :995, F1 :732, capture F2
  `capture/fr837-capture-copies.test.ts:271`); Ruling A (E1 :311, M3 :622, C3 :211).
- Hard links in a work folder are overwritten (R906 6; T2, T3, S1, S3, S5, M3, C3 see the overwrite through them).
- Governance, audit, the marker (R26): no mutation added or reordered; a refusal is one more overwrite failure.
- Node's recursive removals (C5, C18) and `removeStaleEntry`'s `rm`.
- Words: no sentence added or changed; `DESTRUCTION_NOTICE` untouched; NF11 pins the answer.
- The full library suite runs once (19 files mock `node:fs/promises`), and the library-service suite.

---

## H. SIZE AND WORDS

About 40 product lines across six files (`fs/shred.ts` about 25, `destroy-jobs.ts` 4, `stored-copies.ts` 1,
`index/rebuild.ts` 2, `retention.ts` 4, `repo/destroy.ts` 2), plus comments: **medium** (just over the small line,
and it reaches into the destruction's own change). No sentence a person sees is added or changed. The class name
`NotTheCheckedFile` can appear as the KIND of an error in a log line (the service logs the kind and codes, never the
message); that is not a sentence shown to a person.

---

## I. QUESTIONS FOR THE COORDINATOR

**Q1. The device on Windows.** (a) Compare the inode only on Windows, device and inode elsewhere (a rename cannot
cross volumes, and a followed link to another volume with the same file id is far-fetched). (b) Device and inode
everywhere; a disagreement makes every Windows destruction fail loudly. (c) No compare on Windows.
**Recommend (a).**

**Q2. The stray trash copies (C13, missed by both designs).** (a) Build it here (about 6 lines, test NF9).
(b) List it as its own entry. **Recommend (a):** it is the one seconds-wide window in which the destruction itself
zeroes a person's file, and it uses the same `expect` as nothing else.

**Q3. macOS `O_NOFOLLOW_ANY` for the middle of the open.** (a) List as its own entry for when a Mac unit-test run
exists. (b) Build now (raw flag 0x20000000, every caller's path made real first). **Recommend (a).**

**Q4. Node's recursive removals (C5, C18; removal only, never zeroing).** (a) List one entry naming every caller in
C18. (b) Replace them with an own `rmdir` walk now (the worst design's way). (c) Leave unlisted. **Recommend (a).**

**Q5. A hard link to a person's file renamed in.** (a) Leave as R906 6, and write in the papers that the compare only
defers this case to the next pass. (b) Refuse files with more than one link (many FR-834/FR-837 tests would need
another way to see the overwrite). **Recommend (a).**

**Q6. An in-place shred meeting its writer's own rename (S-9).** (a) Keep `shredPath` stopping at its first failure
(R906 3), and add this trigger to R896 5's listed gap. (b) Carry on past a refused file and throw at the end.
**Recommend (a).**

**Q7. Process.** (a) The full process as listed (build, adversarial review, second look); its hardest press point: an
unswapped file must never be refused on the Mac (APFS, HFS+, exFAT, SMB). (b) A lighter one. **Recommend (a).**
