# FR-851: the overwrite opens what it checked (small design)

Lens: the smallest change that truly closes the gap, reusing what FR-837 built. Code read in
`/home/user/AlexandrineOxiana/.claude/worktrees/fr-837` at 908fe52 (branch `fr-837-working-copies`), read only.
All paths below are under `packages/library/src/` unless written in full. Line numbers are that commit's.

In one sentence: the overwrite must write only to the file that was checked. A link swapped in at the LAST
part of the path can be closed in Node, on every platform. A folder swapped in the MIDDLE of the path cannot
be closed in Node 22. That gap stays open on purpose, for the reasons given in section 2.4.

---

## 1. WHAT HAPPENS TODAY

### 1.1 The three primitives (`fs/shred.ts`)

- `openForOverwrite(path)` (:33-36): the seam `failFor`, then `fsp.open(path, "r+")`. It makes no check of
  its own and follows a symbolic link at any part of the path.
- `overwriteFile(path)` (:38-45): `fsp.open(path, "r+")` (it follows links), then `overwriteThrough` (:19-27:
  `fh.stat()` for the size, zeros written through the handle, `fh.sync()`), then close.
- `shredPath(path)` (:48-64):
  1. `lstat(path)` (:51). A missing path returns.
  2. A folder (:56-59): `readdir(path)` (:57, which follows a link), then `shredPath(join(path, name))` for
     each name, then `rm(path, {recursive, force})` (:58).
  3. Anything else: the seam (:61); a regular file by the lstat gets `overwriteFile(path)` (:62); then
     `rm(path, {force})` (:63). Removing a single entry never follows a link at the last part of the path.

### 1.2 Where a path is checked and then used, caller by caller

Each row gives the check, the later use by name, what a program of the same user gains by swapping a link
in between, and what can close it.

| # | Place | Check, then use | Swap and gain | Closable in Node? |
|---|---|---|---|---|
| P1 | `shredPath` :51 → :62 (`overwriteFile` :39) | lstat says regular file → open "r+" | the file is replaced by a link to a person's file: **that file is zeroed** (second look H-e) | YES: O_NOFOLLOW, and the opened file's device and inode compared with the lstat |
| P2 | `shredPath` :51 → :57 | lstat says folder → readdir and walk by name | the folder (or any folder below it during the walk) is replaced by a link to a person's folder: **its files are zeroed and removed** | NO (a folder on the path; see 2.4) |
| P3 | `shredPath` :63, `rm` | removes the last entry by name | a link swapped in at the last part is removed as a link | already safe at the last part; a middle folder is P2's class |
| P4 | `destroy-jobs.ts` `overwriteEach` :321 → :328 (`openForOverwrite`) | lstat says regular file → open "r+" | the same as P1: **a person's file zeroed** (second look: "same window as H-e") | YES, as P1 |
| P5 | `overwriteEach` :321 → :323 | lstat says folder → readdir and walk | the same as P2, but overwrite only (the removal is `removeStaleEntry`'s `rm`) | NO |
| P6 | `removeStaleEntry` :314-316 | `rm(path, {recursive, force})` after the overwrite | Node's recursive removal walks by name: a subfolder swapped for a link can have a person's files **removed** | NO (P2's class) |
| P7 | `destroyAside` :188, `shredPath(aside)` | P1 and P2 on the set-aside folder | as P1 and P2 | P1 part YES, P2 part NO |
| P8 | `destroyAside` :199, `rmSync(folder, {force})` | removes the empty holding file | a link is removed as a link; a folder makes it fail (a comment says so) | already safe |
| P9 | `setAsideAndHold` :283 `renameSync`; `placeHolder` :341 `writeFileSync(..., "wx")` | rename moves the entry itself; "wx" (create only) fails on any existing name, a dangling link included | nothing | already safe |
| P10 | `stored-copies.ts` `dropStoredCopies` :31-39 | realpath of `.tmp`, of the work folder and of the file → `within` → `lstat(real).isFile()` → `shredPath(real)` (destruction in the project) or `rm(real)` | (a) a swap at the last part after :38: `rm` removes the link; `shredPath` checks again and then hits P1. (b) a folder between the work folder and the file (`zip-1`) swapped for a link after :35: **a person's file of the same name is removed**, and also zeroed in the shred mode (second look H-f) | (a) YES through P1; (b) NO |
| P11 | `dropStoredCopies` :39, the fallback `.catch(() => fsp.rm(real))` | after a failed shred, a plain removal by name | a link at the last part is removed as a link | safe at the last part |
| P12 | The opening sweeps: `repo/repo.ts` `sweep` :583-599 (`clear` over `.tmp`, `removeStaleEntry` for each matching name) and `worker-client.ts` `removeStaleTemp` :1212-1224 | readdir of `.tmp`, then remove each matching entry by name | the top entry: a link is removed as a link (pinned by S4); the inside is P5 and P6 | top part safe; inside NO |
| P13 | Work-folder removals by plain `rm` recursive: `import/bulk/run.ts` :1014 (before the `mkdir`), :1050 (the batch's end), :3391; `capture/link-capture.ts` :362 (the capture's end) | removal by name | P6's class (removal only, no overwrite) | NO |
| P14 | Other `shredPath` callers on a destruction's path: `repo/mutate.ts` :600 (`tx.shred`), `repo/txn.ts` :1051 (`finishCommittedSteps`, also run by recovery), `repo/destroy.ts` :211 (`strayCopies`), `worker-client.ts` :803 (published outputs of a cut job), `index/rebuild.ts` :180 (`shredIndexFile`; its own lstat :178 comes first, and `shredPath` checks again) | P1 to P3 | as P1 and P2 | P1 part YES (through `shredPath`) |
| P15 | `index/rebuild.ts` `openToOverwrite` :219-227 | `lstat(path).isFile()` → `openForOverwrite(path)` | as P1, on the index file in the library root (the rebuild's swap; not a work folder) | YES, as P1 |
| P16 | Other `shredPath` callers outside a destruction: `export/backup.ts` (:1004, :1117, :1120, :1183, :1327, :1336, :1593), `export/project-export.ts` (:545, :649, :713, :717, :728), `repo/restore.ts` :675 | P1 to P3 | as P1 and P2 | P1 part YES (through `shredPath`), with no change of their own |

Outside the scope and left alone: `repo/io.ts` :240 `truncateDurable` opens "r+" by name, but it cuts back the
journal's own tail. It is not an overwrite and not a work-folder path.

### 1.3 The life of each kind of file today

**A. A stored archive entry or a Zotero Web download in a batch** (`.tmp/batch-<id>/…`, folder 0700, `run.ts` :1014-1016):
1. unpacked or downloaded into the work folder;
2. stored (one governed change);
3. `dropStored` (`run.ts` :2300-2303) → `dropStoredCopies`: the realpaths (:31-35), `within` (:36), `lstat` (:38), then
   `shredPath(real)` if a destruction is in progress in the project (P1 and P2 inside), else `rm(real)`;
4. what is left goes at the batch's end, `rm` recursive (:1050, P13);
5. after a crash: the next start's `sweep` removes `batch-*` plainly (P12, P6).

**B. A link capture's media, captions and transcript** (`.tmp/capture-<uuid>/`, 0700, `link-capture.ts` :352-354):
stored, then `dropStoredCopies` (:439, :630, :658), then `done()` `rm` recursive (:362), then the sweep after a crash.

**C. A worker job's, OCR item's, viewing-copy item's or transcript edit's folder** (`.tmp/worker-…`, 0700, `worker-client.ts` :1264-1265):
1. written by the job;
2. a destruction of its input: `endJobsOn` → `setAsideAndHold` (:283 rename to `<name>-<uuid>`, :292 holding file);
3. `destroyAside` → `shredPath(aside)` (:188, P7);
4. later `rmSync` of the holding file (:199);
5. a crash before step 3, or a failed overwrite: the sweep's `removeStaleEntry` → `overwriteEach` (P4, P5), then `rm` (P6).

**D. A destroyed library file:** moved into the change's trash and listed in `tx.shred`. After the commit,
`mutate.ts` :600 runs `shredPath` on each. If that fails, the marker stays (R26), and the next open's
`finishCommittedSteps` (`txn.ts` :1051) runs `shredPath` again, then removes the marker.

---

## 2. THE DESIGN

### 2.1 In words

There is one rule, applied in one place. **The overwrite opens the file without following a link at the
last part of its path, where the system can (macOS, Linux). It then compares the opened file's device and
inode with the lstat its caller took, and writes nothing unless they match.**

The rule goes into `openForOverwrite`, and `overwriteFile` is folded into it, so every overwrite in the
library goes through it:
- every `shredPath` caller (P1, P7, P10, P14, P16);
- the sweep (P4);
- the rebuild (P15).

The lstat becomes a required argument. A caller that has not checked the path cannot open it for an
overwrite, and the type checker shows a caller that forgets.

What goes wrong today is P1 and P4. A same-user program replaces the checked file between the check and the
open, and a person's file is zeroed. With the mend:
- **On macOS and Linux**, O_NOFOLLOW makes an open of a link fail (ELOOP) before anything of the link's target
  is opened.
- **On every platform, Windows included**, where no O_NOFOLLOW exists, the comparison refuses any other object
  swapped in after the lstat: a link that was followed, a hard link to a person's file renamed into place, a
  FIFO, a different file. Writes then go through the handle, so a swap after the open writes to the file that
  was checked.

A refused open is an overwrite failure, the same as today's I/O error or the seam's "simulated overwrite
failure". Each caller already handles that failure (section 3). No new error path is written and no new
sentence is shown.

Nothing else changes. Section 2.4 says what stays open, and section 2.5 says what is deliberately left alone.

### 2.2 File by file

**`fs/shred.ts`** (the only product file that changes in substance):

```
export async function openForOverwrite(path: string, seen: { dev: number; ino: number }): Promise<fsp.FileHandle>
```
In this order:
1. The seam: `if (shredSeams.failFor?.(path)) throw …` (unchanged; first, as today).
2. `fh = await fsp.open(path, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0))`. The `?? 0` follows the
   precedent in `asset-content.ts` :143. On Windows the flag is absent and the open follows a link, and step 3
   catches that. "r+" is O_RDWR, so a file that is not swapped is opened exactly as today: no create, no
   truncate.
3. `now = await fh.stat()`. If `now.dev !== seen.dev || now.ino !== seen.ino`, then `await fh.close()` and
   throw a plain `Error` (an internal message, never shown; the same class as the seam's error).
4. Return `fh`.

`overwriteFile(path, st)` keeps its place and its `try/finally` close. Its open becomes
`openForOverwrite(path, st)` instead of its own `fsp.open(path, "r+")`, so it has one way of opening.

`shredPath`: the only change is at :62, which becomes `if (st.isFile()) await overwriteFile(path, st)`. Its
lstat (:51) is the `seen`. The folder branch (:56-59) and the removal (:63) do not change.

The seam at :61 stays where it is. It now runs twice for a regular file, once at :61 and once inside
`openForOverwrite`. The predicate is the same, and the first one throws, so nothing changes.

`overwriteThrough` does not change.

**`destroy-jobs.ts`**: `overwriteEach` :328 becomes `openForOverwrite(path, st)`, using its own lstat from :321.
Nothing else changes: the walk, the carry-on past a failure, and `removeStaleEntry`'s `rm` stay as they are.

**`index/rebuild.ts`**: `openToOverwrite` :219-227 keeps its lstat in a const and passes it:
`const st = await fsp.lstat(path); if (!st.isFile()) return undefined; return await openForOverwrite(path, st);`.
This is a forced change: the argument is required. Its `catch` already turns any failure into `undefined`,
which means "as before: not overwritten through the handle". Its behaviour does not change except on a swap.

**`stored-copies.ts`**: no change. It reaches the mend through `shredPath`. Its `rm` and its fallback `rm`
remove a link as a link (P10a, P11).

The size: about 6 changed or added lines in `shred.ts`, 1 in `destroy-jobs.ts` and 2 in `rebuild.ts`, with
no new module, no new seam and no new export. Add the comment lines that say what O_NOFOLLOW and the
comparison do, and what they cannot do: a folder in the middle of the path.

### 2.3 Why the comparison AND O_NOFOLLOW (each earns its place)

- **The comparison** is the actual close. It is the only guard against a regular file of another identity
  renamed into place, for example a hard link to a person's file on the same volume, which O_NOFOLLOW does
  not see. It is also the only guard on Windows.
- **O_NOFOLLOW** means a link swapped in is never opened at all. The person's file is not opened read-write
  even for a moment: no lock or sharing effect on it, and no open of a FIFO or device the link leads to. And
  if the comparison were ever weakened, O_NOFOLLOW still stops the commonest swap. It costs one flag in one
  expression.
- **Left out on purpose: O_NONBLOCK.** A FIFO renamed in directly opens at once with O_RDWR, and the
  comparison then refuses it. One reached through a link is stopped by O_NOFOLLOW. The flag would add a line
  with no case of its own.
- **Left out on purpose: a separate `isFile()` test after the open.** `seen` came from a regular file's
  lstat, and an equal device and inode is that same object.

### 2.4 What stays open on purpose: a folder in the middle of the path (P2, P5, P6, P10b, P12 inside, P13)

Every walk and every removal by name, Node's own recursive `rm` included, resolves the path's folders again
at each call. A same-user program that replaces a folder on the path by a link between two calls can make:
- `shredPath`'s and `overwriteEach`'s walk zero files in a person's folder;
- the removals remove a person's file of the same name.

None of the tools that could close this works here:
- **O_NOFOLLOW** guards only the last part of the path.
- **Opening the folder first and working relative to it** (openat, unlinkat, fdopendir) is not offered by
  Node 22's `fs`. It would need a native module. A native module is a new dependency with its own builds for
  Mac and Windows, which is far beyond this fault.
- **A realpath check** is itself a check by name followed by a use by name. It moves the window; it does not
  close it. `dropStoredCopies` already uses one for a different purpose: it keeps the removal to the work
  folder against links that are ALREADY there, and that use is right.
- **`process.chdir` into the folder and relative names** would be fd-relative. But it is global to the
  process, it breaks every concurrent relative path, and it is refused in worker threads. Rejected.
- **`/proc/self/fd/N/<name>`** is Linux only. It does not work on the Mac, which comes first.
- **macOS `O_NOFOLLOW_ANY`** (macOS 11 and later, flag value 0x20000000, not named by Node) would close the
  OPEN against a middle link. It would not close the removal (H-f) or the readdir. And it would refuse every
  path that legitimately runs through a link, such as `/var` → `/private/var`, or a library reached through a
  link, unless every caller passed a realpath first. That is a larger change: see open question Q2.

Why leaving this open is acceptable. It is the ruled position of R910 4, which is also FR-851's own text: "a
folder in the middle of the path cannot be closed this way".
1. Only a program running as the same user can make the swap, inside folders the app makes 0700 (`run.ts`
   :1015-1016, `link-capture.ts` :353-354, `worker-client.ts` :1264-1265).
2. Such a program can already zero or remove the person's files directly, so the window gives it nothing new.
3. The app itself never makes such a swap.
4. No ordinary tool (sync client, backup tool) is known to replace a folder by a symbolic link in place.

One honest limit. The window is not "under a millisecond" for the walk: it lasts as long as the walk, and
the walk can take seconds while a large file is overwritten. This does not change the reasons above, but the
papers should not call this window tiny.

The last-part close is not cosmetic. It is the swap that needs the least of a program (one rename of one
file), and it is the one the second look showed zeroing a file (H-e).

### 2.5 Deliberately left alone

- **`dropStoredCopies`.** Its guards (realpath, `within`, regular file only) are right for links that are
  already there, and its removals do not follow a link at the last part.
- **The folder branch of `shredPath`, and `overwriteEach`'s walk.** A re-lstat of each folder before each
  child would narrow P2 without closing it: Q3.
- **The destruction registry.** `destroyAside`, `endJobsOn`, `setAsideAndHold` and `placeHolder` are already
  safe (P8, P9) or reach the mend through `shredPath`.
- **`removeStaleEntry` and both sweeps.** They reach the mend through `overwriteEach`.
- **A hard link present BEFORE the check** (R906 6). An equal inode is the same file, so the comparison does
  not see it. A `nlink > 1` refusal would see it, but it would cost the tests their way of seeing an overwrite
  (they take hard links), and nothing in the app makes one: Q4.
- **`repo/io.ts` `truncateDurable`.** It is not an overwrite path.

---

## 3. WHAT EACH BAD MOMENT DOES

The mend adds no write, no rename and no removal. It only refuses an open. So the crash table of every caller
is the table of today. A refused open behaves exactly like an overwrite that fails, and each caller already
has a path for that.

- **A crash between the lstat and the open, or between the open and the comparison:** nothing has been
  written. On the next start:
  - a destroyed library file: the marker is still there, `finishCommittedSteps` runs `shredPath` again;
  - a set-aside folder: `removeStaleEntry`;
  - a batch or capture copy: the plain sweep, as today.
- **A crash during the writes:** the same as today. The writes go through the handle to the file that was
  checked, and the next pass overwrites it again.
- **A swap refused inside a destruction's change** (`mutate.ts` :600): `shredded = false`, so the marker stays
  (R26). The next open's recovery runs `shredPath`, which now finds the link, removes it as a link, succeeds,
  and removes the marker.
  - The destroyed file's own bytes are wherever the swapping program moved them. They are not overwritten,
    which is the same as today; today the person's file would ALSO be zeroed.
  - This is a copy made by another program, not by the app.
  - It is the same "known" case as any overwrite failure after the change: the marker records it, and the
    certificate says overwriting is a best effort.
- **A swap refused in `destroy.ts` :211 (`strayCopies`, before the certificate):** the destruction fails, as
  it does on an I/O error, with the existing failure sentence.
- **A swap refused in `destroyAside`** (a job's set-aside folder):
  - `endJobsOn` lets the error out, as for any overwrite failure (R891): the destruction fails rightly;
  - in `endDestruction` the error is caught (:254, as today);
  - the folder keeps its set-aside name, so the next sweep's `removeStaleEntry` overwrites what it can, then
    removes the entry.
- **A swap refused in `overwriteEach`:** caught at :334 (a comment already says "removed plainly with its
  entry"). The other files are still overwritten, then the entry is removed. The swapped-in link is removed
  as a link, and the person's file is untouched.
- **A swap refused in `dropStoredCopies`'s shred mode:** the fallback `rm(real)` removes the link. The person's
  file is untouched. It never throws.
- **A swap refused in the rebuild's `openToOverwrite`:** `undefined`, which is the rebuild's existing "not
  overwritten through the handle" case.
- **A lock arriving:** the lock moves or holds work folders by `rename` and `holdPlace`. Those are not
  checked-then-opened files, and the mend does not touch them. A lock that renames a folder between a
  `shredPath`'s lstat and its open is a middle-folder change: the open finds nothing (ENOENT, an overwrite
  failure, as today). It cannot follow the lock's rename, because a rename changes no inode.
- **A destruction arriving before, during or after a batch's or capture's store:** the timing of
  `dropStoredCopies` does not change (Ruling A: the project-wide `destroyingIn` decides between shred and
  unlink). Only its `shredPath` refuses a swapped file.
- **A failure to overwrite:** unchanged. The refused open is one more such failure.
- **Two at once:**
  - Two shreds of the same name (for example the sweep and a `destroyAside`; this cannot happen while
    `activeTemp` holds the name): the second one's open finds ENOENT, as today, or finds a new file at that
    name, which now has another inode and is refused instead of zeroed.
  - A destruction and a capture or import in the same project: as today.
  - The app itself never replaces a file it is shredding (destroyed files are moved into the trash first). So
    a mismatch can only come from another program.
- **Windows** (built later): no O_NOFOLLOW (`?? 0`), and the comparison does all the work. libuv answers
  `dev` (the volume serial) and `ino` (the file index) for lstat and fstat from the same file-information call,
  so a file that is not swapped compares equal. `ino` above 2^53 loses precision as a number, but it loses it
  the same way in both stats, so the comparison still holds for the same file. If Windows ever answered
  differently, every overwrite would refuse. That is loud (destructions fail), never a person's file touched.
  Q1 asks whether to gate the comparison.

---

## 4. TESTS FIRST

New file: `packages/library/src/fs/fr851-overwrite-opens-what-was-checked.test.ts`.

**No product seam.** The file wraps `node:fs/promises` with `vi.mock`, as `capture/fr837-capture-copies.test.ts`
:37-44 does for `rm`. `lstat` is wrapped so that, ONCE, after the real lstat of a marked path has answered,
the test's swap runs before the answer is returned. That is exactly the window between the check and the
open.

The person's file is made outside the library (`kit.tmp`) with known bytes. Its bytes, size, mtime and inode
are read before and after each test. Tests that make symbolic links are `skipIf(process.platform === "win32")`.
The hard-link tests run everywhere.

| Test | Set-up and swap | Asserts | Catches if removed |
|---|---|---|---|
| **NF1** shredPath, link swapped in | a regular file `w/a.bin` (64 KiB of 0x5A); after its lstat, `a.bin` is replaced by a symlink to the person's file | `shredPath` rejects; on macOS and Linux the error's code is `"ELOOP"`; the person's file is still there, byte-identical, with the same size, mtime and inode | the `ELOOP` code catches dropping O_NOFOLLOW; byte identity catches dropping both guards |
| **NF2** shredPath, another regular file renamed in | as NF1, but the swap is `rename(H, a.bin)`, where H is a hard link (in the same temp volume) to the person's file | `shredPath` rejects; the person's file is byte-identical (no zero anywhere), same inode; `a.bin` still exists (nothing removed after the refusal) | the comparison in `openForOverwrite`, and `shredPath` passing its lstat to `overwriteFile` |
| **NF3** sweep, swap inside a set-aside folder | `.tmp/worker-<uuid>-<uuid>/` with `partA`, `partB` (hard links to both taken beforehand); after the lstat of `partA`, `rename(H, partA)` as in NF2 | `removeStaleEntry` resolves (never throws); the person's file is byte-identical; `partB`'s hard link reads zeros over its full length (carry-on kept); the folder is gone | `overwriteEach` passing its own `st` (`:328`) |
| **NF4** sweep, link swapped in | as NF3, but `partA` is replaced by a symlink to the person's file | as NF3; also the person's file is still there (the link was removed as a link) | dropping O_NOFOLLOW together with the comparison (a regression net for the sweep) |
| **NF5** `dropStoredCopies` in a destruction, link swapped in | a `capture-<uuid>` work folder under `.tmp` with `media.bin`; a destruction held in the project (`beginDestruction`), so the shred mode is taken; after `shredPath`'s lstat of the real path, the file is replaced by a symlink to the person's file | resolves; the person's file is byte-identical and still there; `media.bin` (the link) is gone through the fallback `rm`; `endDestruction` after | the mend reaching the FR-837 helper through `shredPath`, and pins that the fallback removes only the link |
| **NF6** `openForOverwrite`, a stale check | `seen` = the lstat of file X; `openForOverwrite(Y, seen)`, where Y is another regular file | rejects; Y is byte-identical; no handle is left open (Y can be removed at once; on Windows this is what shows a leak) | the comparison itself, and the `close()` before the throw (a leak shows on Windows only, as R910 3 notes; on POSIX the assertion is the rejection) |
| **NF7** nothing swapped: the ordinary overwrite still works | `shredPath` of a file and of a folder with 2 files; `openForOverwrite(path, lstat)` then `overwriteThrough` | hard links read zeros over their full length; the paths are gone | a comparison that refuses a file that was not swapped (for example comparing `mtime` or `size`, which the overwrite does not change but a careless version might) |

Compile-time pin: `seen` is required, so a caller that drops it (`rebuild.ts`, `overwriteEach`, `overwriteFile`)
does not type-check. The library's typecheck is part of the verification.

The mutations the builder must run, each alone and restored, each failing by assertion:
- (a) O_NOFOLLOW dropped: NF1's code assertion fails.
- (b) the comparison dropped: NF2, NF3 and NF6 fail.
- (c) `shredPath` passing no lstat (a mutation by cast): NF2 fails.
- (d) `overwriteEach` passing no lstat: NF3 fails.
- (e) the `close` before the throw dropped: NF6's removal check, on Windows only. It is listed, not required
  on the Mac.

---

## 5. WHAT DOES NOT CHANGE

These must stay, and the existing tests that pin them must pass unchanged:

- **The ordinary overwrite.** It overwrites in place with zeros over the full length, fsyncs, then unlinks;
  it removes a link as a link; it walks a folder. Pinned by:
  - `fr837-working-copies.test.ts`: S1 to S5, T2, T3, H1 to H3, U1;
  - `fr834-destroy-ends-jobs.test.ts`;
  - `retention.test.ts`, `retention-closing.test.ts`;
  - `index/destroyed-text-files.test.ts`;
  - `export/retention-*.test.ts`, `export/backup-*.test.ts`, `export/restore-*.test.ts`.
- **A failing overwrite.**
  - In `dropStoredCopies`, it falls back to a plain removal: FB1 (the R910 3 test in the FR-837 files).
  - In a sweep, it carries on: S2, S3.
  - In a destruction, it fails the destruction: the FR-834 tests.
- **FR-837's guards.** A person's file outside the work folder, a link leading out, a directory, the work
  folder itself: never touched (U1, H1 to H3, OWN1, OWN2 in `import/bulk/fr837-bulk-copies.test.ts`, and the
  capture tests in `capture/fr837-capture-copies.test.ts`).
- **The seam.** `shredSeams.failFor` still fails the overwrite at the same moment, before any open (S2, S3,
  FB1).
- **Governance, audit, the marker (R26).** No library mutation is added or reordered. A refused overwrite in
  the change keeps the marker, as any overwrite failure does today (`mutate.ts` :596-605, `txn.ts` :1046-1060).
- **Words.** No sentence a person sees is added or changed. The thrown error is internal. It reaches the
  person only by the paths an I/O error already takes, as the existing failure sentences. The builder confirms
  that the destruction's failure sentence does not quote `err.message` (it does not for the seam's
  "simulated overwrite failure" today); if it does, that is Q5.
- **The full library suite** runs once, because `node:fs/promises` is mocked in several test files.
  - Those mocks pass `open` through. `export/backup-read-fails.test.ts` hooks `open` only for "wx".
  - No test hooks the string "r+", which becomes numeric flags. A grep found none.

---

## 6. OPEN QUESTIONS

**Q1. The comparison on Windows** (not testable on this Linux checkout; Windows is built later).
- (a) Compare device and inode on every platform. A Windows answer that differed would make overwrites fail
  loudly, never touch a person's file, and show in the Windows build's run of NF7.
- (b) Compare only where O_NOFOLLOW exists, and keep Windows exactly as today, still open to H-e.
- **Recommend (a):** it is the only guard Windows would have, and its failure mode is loud and safe.

**Q2. macOS `O_NOFOLLOW_ANY` for the middle folders of the OPEN.**
- (a) Not now. List it with Q3's narrowing as a future hardening.
- (b) Build it on the Mac: every overwrite opens `realpath(dirname) + name` with 0x20000000. This closes the
  middle-folder zeroing in the walk. It does not close the removals (H-f) or the readdir. It relies on a flag
  value Node does not name, and it changes every caller's path into a realpath.
- **Recommend (a):** it is not the smallest change, it closes only half of the middle-folder class, and the
  attacker gains nothing new (R910 4).

**Q3. Narrow (not close) the middle-folder window of the walks:** re-lstat each folder before each child
(device and inode equal to the folder's first lstat, still a folder), in `shredPath` and `overwriteEach`.
- (a) No.
- (b) Yes, about 4 lines and two tests. It turns a window of seconds into microseconds.
- **Recommend (a)** under this lens: it closes nothing, and it adds a failure mode (a refused walk) for no
  gain against a same-user program. But the papers should stop calling the walk's window "under a
  millisecond" (2.4).

**Q4. A hard link present before the check** (R906 6 left it unguarded).
- (a) Leave it as ruled.
- (b) Refuse an overwrite when `nlink > 1`. This needs the FR-837 and FR-834 tests rewritten, because they see
  an overwrite through hard links.
- **Recommend (a).**

**Q5. Words.** Only if the builder finds that a destruction's failure shows `err.message`:
- (a) give the refusal the message text of an existing overwrite failure;
- (b) ask the owner for a sentence.
- **Recommend (a).** No new sentence is expected.

**Q6. Process.** FR-851 is listed as FULL process (it is the code a destruction uses).
- (a) The full process: build, adversarial review, second look.
- (b) A build and one look, given about 9 product lines that only refuse.
- **Recommend (a)**, as listed. The look's hardest press point: a file that was NOT swapped must never be
  refused on the Mac (APFS, an external HFS+ or exFAT disk, a network share), because every destruction would
  then fail.
