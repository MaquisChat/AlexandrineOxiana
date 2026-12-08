# Judge: design-FR828R882.md (FR-828, Ruling R882; task-R28-rulings.md Part 0)

**Verdict: SOUND WITH CHANGES.**

The core holds. The files are opened inside the lock through FR-833's guarded open, their names are removed in the
same synchronous step, and they are zeroed afterwards only while no name reaches them. Every link and link-count attack
I tried fails against it. Two things land and must change. First, the set-aside listener (C.5.2) does NOT close the
"lock during the first try" case it claims to close (F1). Second, the cap can leave the biggest plain copy, the
decrypted recording, among the files that are only unlinked (F2). Three smaller fixes, the test fixes and two
simplifications follow.

Read only. Code read: `kg-join` (r27-join, 4a42077), `fr-821` (fr-833-index-log, 00db0a4), `kg-22`
(fr-837-overwrite-retry, 2f9b255). All three heads are still the branch heads. I ran nothing.

---

## 1. Facts checked

| Design's claim | Checked at | Result |
|---|---|---|
| `onLock` sets `cut.at`, `cut.by`, then calls `holdPlace(tmp)` | kg-join `worker-client.ts:683-688`; listener `:711` after `privateDir(tmp)` `:709` | true |
| `holdPlace` = `rmSync` recursive with errors swallowed, then an empty file `wx` 0600 | kg-join `tmp-registry.ts:34-46` | true |
| The lock stop is aborted synchronously inside `lockProject`; plain projects never abort | kg-join `repo/projects.ts:647-650`, `:709-716` | true |
| The lock route answers at once today | kg-join `apps/library-service/src/routes/projects.ts:188` (`void state.lockEncryptedNow`) | true |
| `runClaimed` takes a lock stop only with a data key | kg-join `worker-client.ts:637` | true |
| A rerun is refused while `heldTemp` holds the name | kg-join `worker-client.ts:566` | true |
| The finally: a tail if posted and not ended, else rm and the name freed | kg-join `worker-client.ts:851-873`; tail `releasePlace` at `:1005` (design says :1001-1004) | true |
| `openForOverwriteSync`: lstat, O_RDWR\|O_NOFOLLOW\|O_NONBLOCK, fstat same file and `nlink === 1n`, never throws | fr-821 `fs/shred.ts:112-140`; flags `:35` (design says :30); `sameFile` `:58-60` (design says :53-55) | true; line numbers drift |
| `overwriteDetachedSync`: writes only when `nlink === 0n`, does not close | fr-821 `fs/shred.ts:146-157` | true |
| A destruction waits in `endJobsOn` before its change, and the change writes the certificate | kg-join `retention.ts:426-428` | true |
| An unknown error becomes the generic sentence | kg-join `apps/library-service/src/errors.ts:250` | true |
| The attempt loop retries only a stale plan (design C.4 asks the builder to check this) | kg-join `retention.ts` attempt loop (about :470-477): `if (!(err instanceof DestroyPlanStaleError) ...) throw err` | **settled**: a plain error goes through. The builder does not need to check it. |
| The retry owner's `endAtLock` does a plain `rmSync` | kg-22 `destroy-jobs.ts:416-435` | true |
| The owner's lock listener is registered at the failure | kg-22 `destroy-jobs.ts:313-331` | true |
| A first try that meets ENOENT stops quietly | kg-22 `fs/shred.ts:139-145` (design says :137) | true; it rethrows an earlier child's failure when there was one (`if (failed) throw first`) |
| Close drains run side by side | kg-join `library.ts:499` (`Promise.allSettled(ctl.drains.map(...))`); `onClose` never throws `:568-570` | true |
| The shell's quit grace | kg-join `apps/desktop/src-tauri/src/service.rs` about :320-322: 5 s for the close, then 5 s more | a 2 s drain fits |
| The media worker makes no hard links in a job folder | kg-join `services/media-worker/ao_worker/*.py`: only `os.replace` and `os.rename` | true (so B1's second name comes only from outside the app) |

---

## 2. The attacks named in the task

| Attack | Lands? | Evidence | Change needed |
|---|---|---|---|
| **A handle opened on the wrong file** (a link swapped in) | No | The walk uses `lstatSync` and never goes down a link. The open is O_NOFOLLOW and checks inode and device against the lstat (fr-821 `shred.ts:118-129`). A file swapped in between lstat and open is refused. The swap class of `shred.ts:15-22` (a folder in the middle swapped between two calls) stays. Even then, the write needs link count 0, and someone else's file keeps its name. | none |
| **An overwrite that zeroes a file another name still points to** | No | The open needs link count 1 (`shred.ts:129`). The write needs link count 0 at its fstat (`:148`, and the async twin C.1). An ordinary user cannot give a nameless file a new name again (Linux `linkat` with AT_EMPTY_PATH needs a privilege; macOS has no such call). So checking the count once, before the first chunk, is enough. | none |
| **The lock answers before the name is gone** | No | The hold, `holdPlace` and `add` all run synchronously inside the abort inside `lockProject` (`repo/projects.ts:648`). | none |
| **The certificate is written while an overwrite still runs** | Narrowly | C.4 waits per (root, project). The root changes when the library is moved. So "lock, move the library, unlock, destroy" waits for nothing while the old fill still runs. A lock that comes after C.4's wait is H9 (the same order as R891/R892), and a locked project's change probably fails anyway (PP-E). | **F3**: key the wait by project id only. |
| **A destruction that waits for ever** | No | `overwritesSettled` is a race against a timer. A hung disk makes each destruction fail at the bound (H6). | none |
| **A close or a quit that drops an overwrite silently** | Yes, by design | The drain waits 2 s. After that the fill goes on only while the process lives. A quit then leaves blocks unzeroed, and nothing says so. Part 0 point 4 accepts this for a **crash**, not for a quit. | Coordinator question d: a quit counts as a crash for what is left. |
| **A second lock while the first lock's overwrites run** | No | New files mean new descriptors. The caps are shared (`heldNow`). At worst the second lock holds fewer files and the rest are plain unlinks, counted (H4). | none |
| **An unlock and a new job under the same folder name meanwhile** | No | The rerun waits for `heldTemp` (`worker-client.ts:566`). The new folder gets new inodes, and a fill writes only through its own descriptors. | none |
| **A very large file** | No for the lock; yes once for a destruction | Only the walk, the opens and the unlink happen inside the lock, at a cost per file. The fill is asynchronous in 1 MB chunks. A destruction within the fill's time fails once with the generic sentence (owner question 1, PP-D). | none beyond PP-D |
| **Tests that pass for the wrong reason** | Yes, four of them | See F6. | F6 |

---

## 3. Findings

### F1. C.5.2 does not cover a lock during the FIRST try. LANDS.
- **Evidence.** `destroyAside` clears `j.aside` and `j.asideId` as its very first step (kg-22 `destroy-jobs.ts:210-213`),
  before `shredPath` starts (`:242`). C.5.2's `asideAtLock` begins `const aside = j.aside; if (!aside ...) return;`.
  So when a try is in flight, the listener finds nothing and does nothing. The folder keeps its name after the lock
  answers until that try ends. That is exactly FR-837's B8/H1 (`design-FR837R892.md:122-125`, `:383-386`), the case
  C.5.2 says it closes. W11 ("the first try held by a seam at `folderStill`") would fail against the design as
  written. The design also says to remove the listener "when `destroyAside` begins its first try's `finally`". That
  contradicts the field it reads: the field is already cleared when the try *begins*.
- **Change.** `destroyAside` keeps what it is shredding in its own field, for example
  `j.shredding = { path, id, inPlace }`, set before `shredPath` and cleared in that try's own end (success or the
  hand-over to `leaveAside`). `asideAtLock` acts on `j.aside ?? j.shredding`, with the identity check `sameId`. The
  listener is removed when the try ends or when the owner takes the folder, not when it starts. The try in flight then
  meets ENOENT (kg-22 `shred.ts:142-145`) and returns. If an earlier child had failed, it throws that failure. It then
  goes to `leaveAside`, which sees the lock stop aborted, calls `endAtLock`, finds `idOf(path)` undefined and settles
  (`:316`, `:416-435`). That path is harmless; W11 must pin both endings.
- If the coordinator does not want this, C.5.2 must say that it closes only R930's window (a lock after a failed
  destruction, before the job ends). The first-try case then stays listed.

### F2. The cap can leave the decrypted recording among the plain unlinks. LANDS for job types with many files.
- **Evidence.** C.1 opens files "for each entry in order" of `readdirSync`. That order is the directory's order, not
  alphabetical (hash order on ext4; on APFS the order is not something to rely on). The OCR, viewing-copy and download
  jobs write many files into `out/`. P4 adds `<tmp>/tmp` as the child's temporary folder (P4 D.1, "TMPDIR"). If more
  than 64 files are walked before `in/`, then `in/<copy>`, the biggest plain copy (A.1), is one of the plain unlinks.
- **Change.** Walk `in/` first, then the rest. Or, more generally, collect the regular files first (lstat sizes) and
  open the largest first, up to the cap. Add one assertion to W12: with 20 small files in `out/` and the cap at 8, the
  `in/` copy is among the zeroed ones.

### F3. The wait keyed by library root misses a moved library. LANDS narrowly. Also a simplification.
- **Evidence.** C.2 `overwritesSettled(root, projectId, ...)`, and C.3 passes `repoLibrary(this.repo).root`. D says
  "the library moved after the lock: the fill goes on through its descriptors". A destruction after the move uses the
  new root and waits for none of the old entries. On a different spelling of the same root (a resolve or symlink
  difference), the wait matches nothing; kg-22 `destroy-jobs.ts` uses `resolve(root)` while the worker client passes
  the root as it is.
- **Change.** Key by project id only. Project ids are unique UUIDs. Waiting for another library's fill of the same id
  cannot happen in practice, and if it did it would only be an over-wait. `root` stays only for the close drain.

### F4. The hold and the registration are two calls, so descriptors can be lost between them. Small.
- **Evidence.** C.3 calls `holdForOverwriteSync(tmp)` (which increases `heldNow`), then `holdPlace`, then
  `lockOverwrites.add(...)`, "each in its own `try`". If `add` throws (for example inside `watchClose` or `setTimeout`),
  the descriptors are open with no owner for the life of the process, and `heldNow` stays too high. The same holds for
  C.5.1 and C.5.2.
- **Change.** One call that never throws, for example `lockOverwrites.holdRemoveAndOwn(path, remove, meta)`. It holds
  the files, runs the removal it is given, registers the entry, and closes every descriptor if anything inside fails.
  This is also smaller: three call sites become one line each.

### F5. The `writerEnded` hooks never make the fill safer, only earlier. Can be dropped (simplification).
- **Evidence.** C.0 step 10: the fill starts at `min(writerEnded, startBy)`. A writer still alive at `startBy` is
  filled over anyway (H3). So the three hooks (the job's `finally`, P4's exit, the HTTP tail) never stop a fill from
  running under a living writer. They only start it up to 2 s sooner. With P4's stage 3, the lock already answers only
  after the exit, so a person cannot unlock and destroy within those 2 s in practice. The hooks touch
  `worker-client.ts`, the file the design itself names as the main join risk (I, "Join risk"). They also carry W4,
  W4c, M5 and M7.
- **Change (recommended, coordinator question a).** One timer per entry at `cut.at + LOCK_CANCEL_BOUND_MS`. Drop
  `writerEnded` and the `lockOwn` handle on `cut`. Keep W4b, as "the fill starts at the bound, not in `onLock`". That
  also pins M5. The cost: a destruction within about 2 s of a lock and an unlock waits for the bound and then the fill.

### F6. Tests that pass for the wrong reason.
- **W2 and W3** pass if nothing is ever written. W2 checks that `outside` still reads the marker; W3 checks that the
  outside bytes are unchanged. Neither checks that a fill ran. **Change:** each also holds a second, ordinary file in
  the same folder and asserts that it reads zeros (size above 0).
- **W1b** uses `vi.spyOn` on `holdTreeForOverwriteSync`, an ESM named export. The repository only spies on objects and
  prototypes (`untranscribed.test.ts:116`, `extract/zip.test.ts:103`). Spying on an ESM namespace export fails, or
  records nothing. **Change:** a test seam in `lock-overwrites.ts` (`lockOverwriteSeams.onHold?: () => void`) and a
  launcher stand-in that records the kill, so the order kill, hold, `holdPlace` comes from seams.
- **W14** ("the child lists only 0, 1, 2") can fail or pass because of descriptors that have nothing to do with this
  design (the test runner's own channels). **Change:** assert that no entry under the child's `/proc/self/fd` points
  at the held file's inode (`(deleted)` with that inode), not a total count.
- **W13** counts `/proc/self/fd` before and after. SQLite, sockets and timers in the same process move that count.
  **Change:** assert `heldCount() === 0`, and that no `/proc/self/fd` entry points at the test files' inodes.

### F7. Leftovers of `asideAtLock`. Small.
- After `asideAtLock` takes a set-aside folder that was not in place, `destroyAside` returns early at
  `aside === undefined` → `finishJob()` (kg-22 `destroy-jobs.ts:233`). It never reaches `done()`, which deletes the
  set-aside name from `activeTemp` (`:237`). The name stays in `activeTemp` for the life of the process, and sweeps
  skip it. **Change:** `asideAtLock` deletes it from `activeTemp` (or puts the empty file back in place) itself, and
  clears `asideId` too.
- A listener that is never removed (a destruction that succeeded, a lock days later) keeps `j` alive until that lock.
  **Change:** remove it in `destroyAside`'s own end and in `settle`, as F1 says.

### F8. Part 0 point 3 against question d and the cap. Needs an explicit ruling, not a builder's choice.
- Part 0 point 3: "a certificate is not written while a copy it speaks of is known to be un-overwritten". The design
  knows about two kinds of copy that were NOT overwritten: those beyond the cap (`plain`, counted) and the failed fills
  (`failed`, counted). It still lets the destruction write its certificate (question d (a)). There is a precedent
  (R928 Part 3 Q2: the retry owner's end is a plain removal, and the certificate stands). Still, this must be ruled
  in those words. I agree with (a). The alternative blocks a destruction for ever on a full copy-on-write disk.

### F9. The drain's reason is wrong for the HTTP path. Wording only.
- C.2 `drain`: "the close does not wait for a writer any more: the close itself has ended the jobs, P4 D.3". That is
  true for P4's processes. It is not true for an HTTP tail: R869 says a close cuts neither the send nor the cancel
  (kg-join `worker-client.ts:965-968`). A close within 2 s of a lock can start a fill under a worker job that is still
  alive. That is the H3 class, already accepted. **Change:** correct the sentence and name it under H3.

### F10. Two more gaps to name under H. They are not fixable here.
- **The walk's snapshot.** A file that a living writer (the HTTP worker) creates between `readdirSync` and `rmSync` is
  only unlinked. The window is microseconds.
- **Network shares (SMB, NFS).** Removing the name of an open file there can leave a hidden renamed name
  (`.nfsXXXX`). The link count is not 0, so nothing is written. Today's lock promise ("no name") is weaker there too.
  PP-A should add one line: on a network share, if a runner has one, record what happens; it is not a STOP.

### F11. Line numbers that drift. Trivial.
fr-821 `shred.ts` flags `:35` (not :30); `sameFile` `:58-60` (not :53-55); kg-22 `shred.ts` ENOENT stop `:139-145`
(not :137); kg-join tail `releasePlace` `:1005` (not :1001-1004). None changes a conclusion.

---

## 4. The design's questions, with my answer

- **a. When the fill starts.** The design's (a) is safe. But its safety comes from the bound, not from the hooks
  (F5). **My answer:** a single timer at the lock's bound (F5). If the coordinator keeps the hooks, (a) as written.
- **b. Bulk Import's archive.** **(a)**, agreed: a new list entry. The unpacking may still be writing (R852 7), and a
  batch can hold thousands of files, beyond the caps.
- **c. The caps.** **(a)**, agreed, with F2 (`in/` first or the largest first). PP-B can still change the numbers.
- **d. A fill that fails.** **(a)**, agreed, but it needs an explicit ruling against Part 0 point 3's words (F8).
- **e. The close with a fill still running.** **(a)**, agreed. It also needs a ruling that a quit counts as a crash
  for what is left (question d below).
- **f. The destruction's bound.** **(a)**, agreed (2 s, as ruled). Revisit only if PP-D shows fills of tens of
  seconds. That is also owner question 1.
- **g. C.5.2.** **(a)** only with F1's change. Without it, C.5.2 does not do what it says: build only the R930 part,
  or list the whole of it.
- **h. The relayed owner message.** Agreed: "B, yes, b show as destroyed, but give an option to remove it by right
  clicking" answers FR-828 point 4 (R931) and a screen question (FR-846). Nothing in this design touches what a
  person sees, so the message neither binds nor contradicts it.

---

## 5. What the design should drop to become smaller

1. **The `writerEnded` hooks** (F5). This drops three edits in `worker-client.ts`, the `lockOwn` handle on `cut`, W4,
   W4c, M5 and M7.
2. **The library root as a key of the wait** (F3). The key becomes the project id alone.
3. **The two separate calls `holdForOverwriteSync` and `add`.** Make them one call (F4).
4. **The builder's check of the attempt loop** (C.4, N). It is settled (section 1).
5. Maybe **the per-folder cap**: the total cap and F2's order cover the same risk. This is optional; keep it if PP-B
   shows a low limit.

---

## 6. Press points that must be proved before the build

- **PP-A** as the design wrote it, on Linux and on the Mac's APFS. Add: an exFAT external disk and a network share,
  where a runner has them. Record the result; those two are not a STOP (F10).
- **PP-B, PP-C, PP-D** as written.
- **PP-E** is still open. kg-join `repo/destroy.ts:288-295` (`keyOf`: "locked meanwhile" gives null) shows that part
  of the change tolerates a lock. Whether the sealed source file's write refuses was not read.
- **F1's probe**: before C.5.2 is built, a test that holds the first try at `folderStill` and locks. On the design as
  written it must show the set-aside folder still named after `lockProject` returns. Then it must pass with the field
  F1 adds.

---

## 7. Questions for the coordinator

- **a. Drop the `writerEnded` hooks and start every fill at the lock's bound?** (a) yes; (b) keep the hooks as
  designed. **Recommendation (a):** the hooks never stop a fill under a living writer (C.0 step 10). They only save
  up to 2 s, and they add three edits to the file with the most join risk.
- **b. Key the destruction's wait by project id alone?** (a) yes; (b) by root and project, as designed.
  **Recommendation (a):** a moved library or a differently spelled root otherwise escapes the wait (F3).
- **c. Part 0 point 3 against the cap's plain unlinks and the failed fills (F8).** (a) rule that a copy the lock
  could not hold or could not zero does not stop the certificate, as R928 Part 3 Q2 ruled for the retry owner's end;
  (b) refuse the destruction while any such copy of the project is recorded in this process. **Recommendation (a):**
  (b) can block destructions for ever on a full disk, and a nameless file can never be found again.
- **d. A quit with a fill still running.** Part 0 point 4 names a crash only. (a) rule that a quit counts as a crash
  for what is left after the close's bounded wait; (b) the quit waits longer. **Recommendation (a):** the shell gives
  the service 5 s (`service.rs` about :320), and the drain already uses 2 s of it.
- **e. C.5.2.** (a) build it with F1's change (the path in flight kept in its own field); (b) build only the R930
  window and list the first-try case. **Recommendation (a):** it is a few lines, and it closes FR-837's H1, which
  R928 Q7 held back only for this rule.
- **f. The cap's order.** (a) `in/` first; (b) the largest files first. **Recommendation (b):** it covers `in/` and
  also any large plain file in `out/`. It costs one lstat per file, which the walk already does.

## 8. Questions for the owner

The design's two questions stand as written. In plain words:

- **FOR THE OWNER, 1.** When you lock a project while one of its recordings is being worked on, the app now erases
  the temporary copy of that recording just after the lock. For a long video this can take a few seconds. If you
  unlock and destroy a file of that project within those seconds, the destruction stops with the message you already
  know ("Something went wrong. Nothing was changed by this request unless it says otherwise."). Trying again a moment
  later works. (a) Accept this. (b) Let the destruction wait longer, up to half a minute, without a message.
  **Recommendation (a).**
- **FOR THE OWNER, 2.** During those seconds of erasing, the Mac may say an external disk is in use if you eject it.
  (a) Accept this. (b) Give up the erasing when the library is closed, and leave the copy's bytes on the disk as today.
  **Recommendation (a).**

## 9. Sentences for the owner

None new. No word, label or menu item a person sees is added or changed. One existing sentence,
`apps/library-service/src/errors.ts:250` ("Something went wrong. Nothing was changed by this request unless it says
otherwise."), can now appear in one new situation: a destruction right after a lock and an unlock (owner question 1).

## 10. What I did not check

- I ran nothing: no test, no probe. Every timing, limit and file-system behaviour in PP-A to PP-D is unmeasured.
- That an unlinked open file reads link count 0 on APFS and exFAT; Linux behaviour is from knowledge.
- That libuv opens with close-on-exec (knowledge), and that Node raises the soft descriptor limit at start.
- Whether a destruction's change is refused in a locked encrypted project (PP-E). I read only `keyOf` in
  `repo/destroy.ts:288-295`.
- P4 is a paper: its `onLock`, exit tail and `lockSettled` exist only in `design-FR828P4.md`.
- `fr-825-transcript-memory` and `r28-small-engine` were not read.
- The full close order of `apps/library-service/src/state.ts`, and the shell's grace beyond the lines cited.
- Which job types write more than 64 files into `out/` in practice.
- Windows.
