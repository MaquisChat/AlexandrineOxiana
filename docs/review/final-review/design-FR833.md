# FR-833 (round 28), the judged design: the index's log is zeroed before it is let go; an owed log is retried in the background; an index file with a second name is never written; the index test gaps

Judge's paper. Code read at `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join`, commit 4a42077 (`r27-join`),
read only; nothing was run. Paths are under `packages/library/src/` unless given in full. Line numbers are that
commit's. Designs judged: `design-FR833-small.md` ("small") and `design-FR833-worst.md` ("worst"). Rulings read:
R825, R863, R868, R871, R874, R878, R880, R883, R885, R906 (point 6); the round's scope paper and the map's five
FR-833 entries (and the critic's correction: BOTH places, and a design because zeroing an open log can damage the
index).

**Verdict in one paragraph.** Both designs reach the same core: do not zero a log that still has a name; let SQLite
itself empty and unlink the log by a short switch of journal mode (`main.journal_mode = DELETE`, then `= WAL`), with
the log opened beforehand through FR-851's guarded open, and zero the held file only once no name reaches it. I
checked that core against SQLite's own rules (section A.6) and it holds. "Worst" is the better base: its test for
"no name reaches the file" (`fstat().nlink === 0`) is right where small's (`lstat` of the one name) zeroes a file a
person reaches through a second name (attack B3); it re-reads the database after the switch back, without which an
existing test breaks (B4); it repairs a failed switch back (B6); and it follows the task's rule for point 3 (link
count above one: remove the name only), where small's identity rule lets a kept-aside name hard-linked to a person's
own file be zeroed (B2, a "must never"). Grafted from small: the tick's busy wait turned off (a tick never freezes
the service for a second), and no change on Windows beyond today. Mended in both: a log that is absent or empty is
not switched at all (no needless rewrites of page 1 at every open and close); the held-handle overwrites of R874
(the replaced index, a failing pass's side files) write only into a file with no name left; the kept-aside shred does
its own guarded open instead of adding an option to `shredPath`; `move.ts` keeps today's plain checkpoint.

---

## A. WHAT HAPPENS TODAY (verified, with lines)

### A.1 The connection (`index/db.ts`)
- :11 the binding is `better-sqlite3` (12.11.1 in the store, SQLite bundled). Every statement and pragma is
  synchronous: no other JavaScript of the process runs between two statements of one synchronous function.
- :84-106 `openIndexAt(path)`: `new Database(path, { timeout: 1000 })` (:85, a one-second busy handler);
  `journal_mode = WAL` (:87, unqualified); `synchronous = NORMAL` (:88); `secure_delete = ON` (:89); `temp_store =
  MEMORY` (:90); `migrate` (:91); `TEMP_SQL` (:92); then `checkpointTruncate(db)` in a try, failure ignored (:97-104).
- :109-112 `checkpointTruncate`: `PRAGMA wal_checkpoint(TRUNCATE)`; throws "index checkpoint failed: the database is
  busy" when the row's `busy` is not 0. TRUNCATE copies every frame into the database, syncs it, and `ftruncate`s
  the log to 0 bytes: the page images in the log go back to free blocks unzeroed.
- :118-135 `checkpointTruncateRetrying(db, sleep, tries = 3, gapMs = 200)`: never throws, false when still busy.
- :46-76 `IndexHandle`: one connection (`conn`); `close()` :61-69 = `checkpointTruncate` in a try, then
  `conn.close()` (as the last connection, SQLite's own close checkpoints and DELETES `-wal` and `-shm`: an unlink);
  `reopen()` :71-75 = `close()` + `openIndex`.
- Nothing in `packages` or `apps` sets `journal_size_limit`, `wal_autocheckpoint`, `persist_wal` or `locking_mode` for
  the index (grep; only import tests set them on other files). So the log is reused from its start after an
  automatic (PASSIVE) checkpoint and never shrinks except at a TRUNCATE checkpoint or SQLite's last close.
- Callers of `checkpointTruncate` outside tests (grep): `db.ts:64` (close), `db.ts:101` (open), `db.ts:128`
  (the retrying one), `index/rebuild.ts:325` (the pass's final checkpoint), `:341` (the swap), `move.ts:871` (before a
  library move's copy). `checkpointTruncateRetrying` has one caller, `index/sink.ts:187-189` (`checkpointLog`). No test
  file imports either function.
- Connections to `library.sqlite` in the product: one `IndexHandle` per open library (`apps/library-service/src/
  state.ts:1029` through `openIndexChecked`; `apps/cli/src/session.ts:104`; `reconnect.ts:908`, closed at :917). Each
  only in read-write mode. The service closes the handle in `beforeRelease`, before the library's lock goes
  (state.ts:1747-1755).

### A.2 A destruction with derived files, plain project (`repo/destroy.ts`)
1. :164-166 `tx.onCommit` -> `markRebuildsOvertaken(core.root)`.
2. :167-170 first index hook: `rebuildDiscardsSettled(overtook)` (bound `REBUILD_DISCARD_WAIT_MS` = 10 000,
   rebuild.ts:88, :129-137), then `rebuildSwapsSettled`.
3. :196 per source: `sink.indexSource(sf, textAtDestruction(...))` - an explicit text; FTS5 rows rewritten with
   secure-delete; the new page versions go into the log.
4. :204-209 last hook: `maybeCrash("before-index-checkpoint")`, `await sink.checkpointLog?.()` -> three tries of
   `wal_checkpoint(TRUNCATE)`. Success: the log's frames (which can hold the destroyed words: the pages written when
   the text was indexed, if since the last truncation, and every later version of those pages) are freed unzeroed:
   **point 1, first place.** Busy three times: nothing is scheduled; the words stay READABLE in `library.sqlite-wal`
   until the next destruction, close or open: **point 2.**
5. :238 after the change: `shredIndexCopies(core.root)`.

### A.3 A rebuild pass (`index/rebuild.ts` `rebuildOnce` :268-410)
- :278-281 leftovers `library.sqlite.rebuild-*` not owned by a running pass -> `shredIndexFiles`.
- :305 `openIndexAt(tmp)`; :309 `populate` (the whole library's plain text goes through `tmp-wal`).
- **:325 `checkpointTruncate(nextDb)`** (the pass's log cut short: **point 1, second place**); :326 `journal_mode =
  DELETE` (SQLite unlinks the empty log); :327 close. The overtaken branch (:335-339) comes after, so an overtaken
  pass's text is in freed blocks of its log.
- Swap: :340 `swapping`; **:341 `if (handle.isOpen) checkpointTruncate(handle.db)`** (busy throws: aborts with the old
  index intact); :342 `handle.close()`; :344-345 plain `fsp.rm` of the live `-wal`/`-shm`; :350 `oldFh =
  openToOverwrite(dest)`; :351 seam `renameFails`; :352 rename; :353-359 reopen, then `overwriteAndClose(replaced)`.
- Catch :368-403: the pass's `-wal`/`-shm` opened before `nextDb.close()` and overwritten through the handles after
  (:371-378, no link-count check); :384 `shredIndexFiles(tmp)`; **:386 `await oldFh?.close()`** (no test notices its
  loss: **point 4a**); :381 `stoppedByDestruction` needs `!opts.signal?.aborted`, :402 throws the close's reason
  (pinned only through `rebuildIndexIfNeeded`: **point 4b**).

### A.4 Kept-aside copies (`rebuild.ts:155-189`, `fs/shred.ts`)
- `shredIndexCopies` :155-168 lists `library.sqlite.corrupt-*` and unowned `rebuild-*` names; `shredIndexFile`
  :176-184: `lstat`; a regular file or a symbolic link -> `shredPath(path)`; never throws.
- `shredPath` (shred.ts:122-159): bigint `lstat`; `overwriteFile` -> `openChecked` (:72-89: `OVERWRITE_FLAGS` :30 =
  O_RDWR|O_NOFOLLOW|O_NONBLOCK; `fstat` must be a regular file and `sameFile` :53-55: same inode, same device except
  on Windows); zeros + fsync (`overwriteThrough` :62-70); re-`lstat`; `rm`. `openForOverwrite` :97-100 is the exported
  guarded open (seam `failFor` first). **Nothing looks at the link count**: a hard link IS the file its `lstat`
  found, so `sameFile` passes. A `library.sqlite.corrupt-x` that is a hand-made hard link to the live
  `library.sqlite` is zeroed under the open connection (the index damaged); one that is a hard link to a person's
  own file is zeroed (**point 3**). FR-851's guard gives: no symbolic link followed, no FIFO, the file checked is the
  file written. It does not give: "this file has no other name".
- `openToOverwrite` (rebuild.ts:219-228): undefined on Windows; bigint `lstat`; a regular file -> `openForOverwrite`.
  No link-count check either: a hand-made hard link to `library.sqlite` (a person's "backup") is zeroed at every
  swap (the R874 2 tests rely on exactly that to observe the overwrite).

### A.5 The five slow tests (point 4c)
Each holds the pass in a seam that awaits the destruction, which itself waits for that pass's discard: each ends only
at the 10-second bound. Read: `index/destroyed-text.test.ts:492` and `:543` (`beforeComplete` awaits `destroyRaw`);
`index/destroyed-text-files.test.ts:107`, `:127` (same), `:319` (the G4 window). `destroyed-text-files.test.ts:27-29`
and `destroyed-text-overtaken.test.ts:27-28` clear every `rebuildSeams` key after each test;
`destroyed-text.test.ts:28-35` does not.

### A.6 SQLite's rules the design rests on (from the documentation and the `pager.c`/`wal.c` source as I know it;
the tests in E measure each on the bundled version)
- **A complete checkpoint** (`busy` = 0) has copied every committed frame into the database file and, with
  `synchronous = NORMAL`, synced the database file. After it the frames are redundant.
- **Busy**: a reader of another connection still uses frames, or another connection holds the writer lock. RESTART
  and TRUNCATE wait (busy handler, here up to 1 s) for every reader to read from the database file only.
- **A WAL connection holds a SHARED lock on the database file for as long as it is open, idle or not.** That is how
  SQLite's last close knows it is last: `sqlite3WalClose` takes EXCLUSIVE on the database file and only then
  checkpoints and deletes the log.
- **Leaving WAL mode** (`PRAGMA main.journal_mode = DELETE`): refused inside a transaction or with another statement
  running ("cannot change out of wal mode from within a transaction"); `sqlite3PagerCloseWal` takes EXCLUSIVE on the
  database file WITHOUT the busy handler and fails at once (SQLITE_BUSY, better-sqlite3 throws) while any other
  connection is attached. When it succeeds: under that lock it checkpoints completely, syncs the database, closes its
  own descriptor of the log, unlinks `-wal` and `-shm` (no truncation first: `persist_wal` and `journal_size_limit`
  are unset), then rewrites bytes 18-19 of page 1 through a small rollback-journal transaction (`-journal` holds
  page 1 only: the database header and the schema table's root, no text).
- **Entering WAL mode** again rewrites page 1 the same way (it needs the write lock; with another connection reading
  in rollback mode in that instant it can be refused after the busy wait); the new `-wal`/`-shm` are created (new
  files, new inodes) at the next read of `main`, not by the pragma itself.
- **The `-wal` carries no lock**: SQLite's unix VFS opens every file but the main database with `noLock`; locks live
  on the database file and the `-shm`. A second descriptor on the `-wal`, opened and closed by Node, cannot release a
  lock of SQLite. (Closing a second descriptor on the database file or the `-shm` WOULD drop SQLite's POSIX locks:
  the design never opens those two while a connection uses them.)
- **The `-shm`** holds the WAL index: header, salts, checksums, read marks, and tables of page NUMBERS to frame
  numbers. No page content, never a word. Left to SQLite.
- **`secure_delete = ON`** zeroes freed content inside the database file; it does nothing for the log.
  **`journal_size_limit`** shortens the log after a reset: it frees, it does not overwrite. Neither helps.
- **RESTART, then zeros through a second descriptor, then TRUNCATE**: unsound here. A checkpoint cannot be made from a
  connection inside a transaction, so the zeros cannot run under our own write lock with a checkpoint before them;
  between the RESTART's return and the zeros a writer of another process can restart the log and commit frames,
  which the zeros would then destroy (a write lost, readers then read zeroed pages: silent damage). Rejected by both
  designs; I agree.
- **Closing the connection** to let SQLite delete the log (the R874 1 pattern): sound for the file, but the TEMP
  schema (an unlocked encrypted project's whole content, R30) dies with the connection, and its reload is long and
  asynchronous: a window where search misses those projects, at every destruction. Rejected; I agree.

### A.7 An encrypted project
`indexSource` (db.ts:409-458): a protected source writes only `manifestDetail` (title, creators, keys emptied) to
`main` (:446-447), its content to the in-memory TEMP schema (:445, :454-456); `temp_store = MEMORY` keeps TEMP and its
journal off the disk. A rebuild pass writes manifest-level rows only (rebuild.ts:536). So an encrypted project's text
never reaches `library.sqlite` or its log: **not exposed the same way.** What reaches the log of an encrypted project
is what R30 allows there (ids, type, year, folder name).

### A.8 Where the words can be today, in one list
(a) Freed blocks of every earlier truncation or deletion of the live log (open, close, destruction, swap: :101, :64,
:128, :341, and SQLite's last close) since the text was indexed; (b) freed blocks of each pass's log (:325-326);
(c) the live log, readable, while a checkpoint is owed (point 2); (d) a kept-aside copy (shredded, R868 3); (e) the
replaced index (overwritten, R874 2). This round mends (a) and (b) from the build on, (c) by the retry; (a) and (b)
written by EARLIER builds stay out of reach (H).

---

## B. THE ATTACKS and their outcome

**B1. Zero a log that still has a name (the map's sketch).** RESTART; a second process (an outside tool that writes)
restarts the log and commits; our zeros land on its frames; readers read zeros. **Succeeds against the sketch**; both
designs reject it; neither design writes into a file that has a name. Fails against both.

**B2. A kept-aside name hard-linked to a person's own file** (`ln ~/thesis.docx <lib>/library.sqlite.corrupt-x`), then
any destruction (`shredIndexCopies`) or a rebuild's start (:281 if named `rebuild-*`). Small's rule (a) unlinks only
names whose identity is the live index, its log or a running pass; the person's file is none of these and is
**zeroed: succeeds against small** (a "must never": a person's file reached through a link overwritten). Against
worst and the final design: `nlink` is 2, the name is removed only, the file keeps its bytes. **Fails.** Residual:
a link made between the guarded open's `fstat` and the zeros (milliseconds, by a program of the same user, inside the
library folder) cannot be refused without kernel help; named in H, same class as shred.ts:15-20.

**B3. A second name on the live log** (`ln library.sqlite-wal ~/x`) before a destruction. SQLite's switch unlinks
`library.sqlite-wal`; small then `lstat`s the old name, finds it gone (or a new inode), and **zeroes the inode that
`~/x` still names: succeeds against small.** Worst and final: `fstat(fd).nlink` is 1, nothing written. **Fails.**

**B4. An existing test** (`destroyed-text.test.ts:479`: after a destruction the names are `library.sqlite`, `-shm`,
`-wal`, `.backup`). Small switches back to WAL and reads nothing; the new `-wal`/`-shm` appear only at the next read of
`main`, and nothing in `destroyRaw` reads the index after its last hook. **Succeeds against small (an existing test
breaks; no harm).** Worst and final read `main` once after the switch back. Fails.

**B5. A crash at every step of the switch** (live index): see D.1. No committed write is lost (the log's name goes
only after a complete, synced checkpoint; page 1's byte is written through a rollback journal); the only exposure is
a crash between SQLite's unlink and the end of the zeros: the inode is freed with its bytes (freed blocks, never in a
file). **Fails** (bounded and named).

**B6. An outside connection opens the database in the instant between the two switches.** The switch back needs the
write lock; refused after the busy wait; the connection stays in rollback mode. Small: "until the next open". Then a
later destruction's re-index runs in rollback mode: its `-journal` holds the PRE-images of the FTS pages, i.e. the
destroyed words, and DELETE mode unlinks that journal unzeroed. **Succeeds against small** (freed blocks, needs an
outside program in a window of microseconds). Worst and final: the scrub reads the mode back; not `wal` -> owed; the
tick restores WAL first; and every later scrub's first switch (`= DELETE`, already) is followed by `= WAL`. The
window then lasts at most one retry interval. **Bounded, named in H.**

**B7. An outside reader in a read transaction for minutes** (point 2). Today: owed until the next destruction, close or
open. Both designs: one slow timer; small's tick turns the busy wait off (a refused try costs a millisecond), worst's
tick waits up to the 1 s busy handler on the main thread each time. **Worst's form freezes the service up to 1 s
every 30 s for as long as the tool reads: graft small's.** Close clears the timer first: no timer survives a close.

**B8. An outside connection that stays attached, idle** (a database browser left open). The switch is refused at
every try; TRUNCATE succeeds: the words leave every file, their bytes freed unzeroed. Same as today, and only while
an outside program holds the index. **Known and bounded; Q3.**

**B9. The library closes while a tick is due / the swap closes the handle.** `close()` clears the timer before its own
scrub; `reopen()` goes through `close()`; the reopened connection's open scrub owes again if busy. A tick never runs
on a closed connection (it checks `conn.open` and does not reschedule). **Fails.**

**B10. A destruction during a tick, two destructions, a tick during a swap's statements.** Every scrub and every tick
is one synchronous run; two cannot overlap; the write queue serializes destructions; :340-342 are synchronous. Between
awaits, a tick finds either an open connection (scrubs it: harmless, idempotent) or a closed one (stops). **Fails.**

**B11. A lock of an encrypted project during an owed retry.** The scrub touches `main` only (`main.journal_mode`), never
TEMP; the lock's `purgeProject` is synchronous and cannot interleave with a scrub; the log never held that project's
text (A.7). FR-825's rule (work folders removed synchronously, places held) is not touched: no work folder is made.
**Fails.**

**B12. An index statement left running (an iterator) when the scrub runs.** `grep .iterate(` finds only
`import/sqlite-copy.ts:283` (another database). If one ever existed on the index: the switch errors, TRUNCATE errors
or is busy -> owed, retried. **Fails** (no damage, no throw out of a destruction).

**B13. A hard link to the live index under the R874 2 overwrite** (a person's `ln library.sqlite ~/backup.sqlite`,
then any forced or stale rebuild). Today and in small: the swap zeroes the old inode through its handle; the person's
`~/backup.sqlite` is zeroed. **Succeeds against today's code and small (a "must never")**; worst only by its Q3(b).
The final design: a held-handle overwrite writes only into a file whose `nlink` is 0 at the write; `openToOverwrite`
refuses a file whose `nlink` is not 1 at the open. Fails. (The person's backup keeps old words: their own copy.)

**B14. A failing pass's side files when an outside connection held `tmp`.** Today the catch zeroes `tmp-wal` through
its handle although SQLite did not unlink it (another connection kept it). Only the pass's own discarded file suffers.
Final: not written through the handle (`nlink` 1); `shredIndexFiles(tmp)` then shreds it by name (nlink 1). **Fails.**

**B15. The pass is overtaken after its final step.** Today its log is already truncated (freed unzeroed) when the
overtaken branch runs. Final: the final step zeroes the unlinked log before the check. **Fails.**

**B16. A crash with the destruction's checkpoint owed, then the app restarts with an outside reader still in a read.**
Today: the open's checkpoint fails, ignored; nothing retries until a destruction or a close. Final: the open's busy
scrub owes at construction; the timer starts. **Fails.**

**B17. Something reading the detached log** (Spotlight, a backup tool holding a descriptor). It reads zeros afterwards;
nothing it reads belonged to the index any more (SQLite closed it after a complete checkpoint). No "file removed while
something still reads it" of the app's own (the removal is SQLite's, as at every close today). **Fails.**

**B18. APFS / SSD.** An overwrite in place may land in new blocks (copy-on-write, snapshots, wear levelling).
shred.ts:6-8 and the certificate already call every overwrite best effort. **Not closable in software; named in H.**

---

## C. THE FINAL DESIGN, file by file

### C.1 `fs/shred.ts` (FR-851's module: two synchronous twins; no change to `shredPath`)
- `export function openForOverwriteSync(path: string): number | undefined`
  1. `shredSeams.failFor?.(path)` -> undefined.
  2. `lstatSync(path, { bigint: true })`; ENOENT, or not a regular file -> undefined.
  3. `openSync(path, OVERWRITE_FLAGS)`; any error (ELOOP included) -> undefined.
  4. `fstatSync(fd, { bigint: true })`; not a regular file, or not `sameFile(st, seen)`, or `nlink !== 1n` ->
     `closeSync(fd)`, undefined.
  5. return fd. Never throws.
- `export function overwriteDetachedSync(fd: number): boolean`
  1. `fstatSync(fd, { bigint: true })`; `nlink !== 0n` -> return false (a name still reaches it: nothing written).
  2. zeros in 1 MB chunks with `writeSync(fd, buf, 0, n, off)` over the whole size; `fsyncSync(fd)`; return true.
     Does not close. An I/O error throws (the caller catches).
- `export async function hasNoName(fh: fsp.FileHandle): Promise<boolean>` - `(await fh.stat({ bigint: true })).nlink
  === 0n`.
- Module comment: one sentence each: the synchronous twin exists for the index's log (opened before a synchronous
  SQLite step, written after it); an overwrite through a held handle writes only into a file no name reaches.

### C.2 `index/db.ts`
- `export type LogScrub = "scrubbed" | "emptied" | "busy";` - `scrubbed`: no frame left in any file, and the log that
  held them (if any) zeroed or never held words; `emptied`: the switch was refused, TRUNCATE succeeded (in no file;
  freed blocks); `busy`: the log may still hold frames in the file.
- `export function scrubLog(db: IndexDb, opts: { wait?: boolean } = {}): { scrub: LogScrub; walRestored: boolean }`
  - synchronous throughout; `wal = db.name + "-wal"`. Order:
  1. `!db.open` or `db.inTransaction` -> `{ busy, walRestored: true }`.
  2. `process.platform === "win32"` -> go to 8 (Windows: today's TRUNCATE; FR-833's Windows half).
  3. Mode now: `db.pragma("main.journal_mode", { simple: true })`. If it is `wal` and the log is absent or 0 bytes
     (`lstatSync`, ENOENT counts as absent) -> go to 8 (nothing to zero; TRUNCATE is a no-op; no page-1 rewrite).
  4. `fd = openForOverwriteSync(wal)` (undefined when absent, refused or failing: the scrub goes on without zeros).
  5. try `db.pragma("main.journal_mode = DELETE")` catch {}; `left = mode read back === "delete"`. Not left -> close
     fd (nothing written), go to 8.
  6. try `db.pragma("main.journal_mode = WAL")` catch {}; `walRestored = mode read back === "wal"`; then (in a try)
     `db.prepare("SELECT 1 FROM main.meta LIMIT 1").get()` so the new `-wal`/`-shm` exist as after an open.
  7. If fd: try `overwriteDetachedSync(fd)` catch {} (an error: freed with its bytes, as today); `closeSync(fd)` in a
     finally. Return `{ scrub: zeroed ? "scrubbed" : "emptied", walRestored }` (`zeroed`: the descriptor was held
     and `overwriteDetachedSync` returned true).
  8. Fallback: with `opts.wait === false`, `busy_timeout = 0` for this pragma, back to 1000 in a finally;
     `wal_checkpoint(TRUNCATE)`; busy -> `{ busy, walRestored: mode === "wal" }`; else `{ mode was wal and log
     absent/empty (3) or win32 (2) ? "scrubbed" : "emptied", ... }`. Never throws.
- `checkpointTruncate` :109-112 unchanged (kept for `move.ts:871`). `checkpointTruncateRetrying` :118-135 removed.
- `openIndexAt` :97-104: the try/catch around `checkpointTruncate(db)` becomes `scrubLog(db)`; its result is kept on
  the connection for the handle through an internal `openIndexScrubbed(path): { db; scrub; walRestored }`;
  `openIndexAt(path)` keeps its signature (returns `.db`). Line 87 unchanged (it repairs a crash between switches).
- `IndexHandle` :46-76:
  - `constructor(root, opts: { logRetryMs?: number } = {})`; `export const LOG_RETRY_MS = 30_000`. Opens through
    `openIndexScrubbed`; a `busy` scrub or `!walRestored` -> `this.owe()`.
  - private `owed?: true`, `timer?: ReturnType<typeof setTimeout>`.
  - `scrubLog(opts?): LogScrub` - calls `scrubLog(this.conn, opts)`; result `busy` or `!walRestored` -> `owe()`;
    otherwise clears `owed` and the timer. Returns the scrub.
  - `owe()`: `owed = true`; if `conn.open` and no timer -> `timer = setTimeout(tick, logRetryMs)`, `unref()`. Never
    more than one timer.
  - private `tick()`: `timer = undefined`; `!conn.open` -> return (no reschedule); `this.scrubLog({ wait: false })`
    (which re-owes when still busy).
  - `close()`: FIRST `clearTimeout(timer)`, `timer = undefined`; if open: `this.scrubLogNoOwe()` (the same call
    without `owe()`: busy is left to the next open, as today); `conn.close()`.
  - `reopen()`: `close()`, then `openIndexScrubbed`; busy or `!walRestored` -> `owe()`.
  - `get logOwed(): boolean` (tests only read it).
- The comment at :57-60 and :97-99 says: the log is emptied by a short switch of journal mode and the detached file
  zeroed (FR-833 round 28); refused (another connection attached): TRUNCATE as before; busy: retried in the
  background every 30 s until it succeeds or the index closes.

### C.3 `index/sink.ts` (`checkpointLog` :187-189)
- `for (let i = 0; ; i++) { const r = handle.isOpen ? handle.scrubLog() : "busy"; if (r !== "busy") return; if (i + 1
  >= 3) return; await sleep(200); }` - same three tries and 200 ms waits (the `sleep` seam, :131); `handle.scrubLog`
  owes on its own when busy (a closed handle starts no timer: its reopen's open scrub owes if needed). Never throws
  (R868 1 a). The import of `checkpointTruncateRetrying` (:8) goes.

### C.4 `index/rebuild.ts`
- `rebuildSeams.discardWaitMs?: number`; `rebuildDiscardsSettled(passes, ms?)`: `ms ?? (process.env.NODE_ENV ===
  "test" && rebuildSeams.discardWaitMs !== undefined ? rebuildSeams.discardWaitMs : REBUILD_DISCARD_WAIT_MS)`.
  `destroy.ts:168` unchanged. `REBUILD_DISCARD_WAIT_MS` stays 10 000.
- `shredIndexFile(path)` :176-184 (point 3), never throws, in order:
  1. `lstat(path, { bigint: true })`; a symbolic link -> `fsp.rm(path, { force: true })` (as today through
     `shredPath`); neither file nor link -> return.
  2. Regular file with `nlink > 1n` -> `fsp.unlink(path)`; return (the name only; nothing opened).
  3. `fh = await openForOverwrite(path, st)`; `(await fh.stat({ bigint: true })).nlink !== 1n` -> close, unlink the
     name, return.
  4. `overwriteThrough(fh)`; close; `lstat` again: still `sameFile` and a regular file -> `fsp.rm(path, { force: true
     })`; otherwise left (the next destruction or start tries again). Any error: left in place, never removed
     without its overwrite (R874 1, as today).
  (Own guarded steps, so `shredPath` and its other callers keep R906 point 6 as ruled.)
- `openToOverwrite(path)` :219-228: after `openForOverwrite`, `fh.stat({ bigint: true }).nlink !== 1n` -> close,
  undefined.
- `overwriteAndClose(fh)` :231-239: writes only when `await hasNoName(fh)`; else closes with nothing written (B13,
  B14).
- New `async function emptyPassLog(db: IndexDb, base: string): Promise<void>` - the pass's final step:
  1. `side = await openToOverwrite(base + "-wal")`.
  2. Synchronously: try `db.pragma("main.journal_mode = DELETE")` catch {}; read the mode.
  3. In a try/finally that closes `side` unless handed on: mode not `delete` -> throw `new Error("index checkpoint
     failed: the database is busy")` (the existing internal text; the catch discards the pass, as a failed
     checkpoint does today); else `side` -> `overwriteAndClose(side)` (zeros only if no name is left).
- `rebuildOnce`: :325-326 become `await emptyPassLog(nextDb, tmp)`; :327 unchanged.
- :341 becomes `if (handle.isOpen && handle.scrubLog() === "busy") throw new Error("index checkpoint failed: the
  database is busy")` (same text: index.test.ts:652 matches /checkpoint/). :342-345, :350-359, the catch and
  `finally`: unchanged.

### C.5 Unchanged files
`move.ts:871` keeps `checkpointTruncate` (a move's own meaning: the log emptied into the file before the copy).
`repo/destroy.ts`, `repo/mutate.ts`, `repo/state.ts`, `apps/*`: unchanged. No library mutation is added: the index
is the rebuildable cache, every step runs in the index hooks after the commit, or at open and close, as today (R26's
marker, the audit entry and the certificate untouched). No new sentence; no log line (the library has none).

### C.6 Size
About 45 lines in `shred.ts`, 80 in `db.ts`, 8 in `sink.ts`, 45 in `rebuild.ts`. Medium.

---

## D. WHAT EACH BAD MOMENT DOES

### D.1 A crash inside one scrub of the live index (what the next opening finds)
| Crash between | On disk | Next opening |
|---|---|---|
| start and the held open; held open and the switch | as before | SQLite recovers the log; the open's scrub zeroes and removes it |
| inside the switch's checkpoint | `-wal` named, database partly written | SQLite recovers from the log; the open scrubs |
| checkpoint synced, before the unlink | `-wal` named, database complete | the log is replayed (same pages); the open scrubs |
| unlink done, page 1 still says WAL | no `-wal`; database complete and synced | opens in WAL with a new log; nothing lost; the old inode freed with its bytes (bounded: this crash only) |
| inside either page-1 transaction | a hot `-journal` (page 1 only) | rolled back by SQLite; :87 sets WAL |
| between the two switches | database in rollback mode | :87 sets WAL |
| inside the zeros, before the descriptor's close | an unlinked, partly zeroed inode | nothing can name it; freed at the crash (bounded) |
| after | nothing | nothing |
No point loses a committed write: each is either in a log that still has its name or was copied and synced before
the name went. No point makes SQLite read a zeroed page: the only file written has no name (`nlink` 0 on the
descriptor itself).

### D.2 The pass's final step
| Crash between | Next opening / rebuild |
|---|---|
| side open and the switch | `tmp`, `tmp-wal`, `tmp-shm` are leftovers: the next rebuild's start (:278-281) or the next destruction shreds them (nlink 1) |
| switch done, before the zeros | `tmp` (maybe `tmp-journal`) leftover; the unlinked log freed unzeroed (bounded) |
| after the zeros, anywhere up to the rename | as today (R874): leftovers shredded at the next start; the old index intact and still marked, so the open rebuilds |

### D.3 Other moments
- Destruction, three tries busy: returns as today (no error, R868 1 a); `logOwed` true; one timer.
- Tick, outside reader still in its read: switch refused at once, TRUNCATE busy at once (wait off): about a
  millisecond; rescheduled.
- Tick, the reader ended but stays attached: `emptied`; the timer stops (the words in no file; freed blocks: Q3).
- Tick, the tool closed: `scrubbed`; the timer stops.
- Close while owed: timer cleared first; the close's own scrub (busy: left to the next open, as today).
- Process dies while owed: the open's scrub (busy -> owed again at construction).
- Switch back refused (B6): mode `delete`; `walRestored` false -> owed; the tick's scrub sets WAL; the next open sets
  WAL in any case.
- `openForOverwriteSync` refused (a link, a second name, a FIFO, `failFor`): the switch still empties the log; the
  unlinked file is freed with its bytes (today's state); the result is `emptied` (C.2 step 7 returns `scrubbed` only
  when the descriptor was held and zeroed; step 8 only when the log was absent or empty).
- Zeros fail (EIO, ENOSPC on a copy-on-write disk): caught; freed with its bytes; result `emptied`.
- A statement or transaction open: `busy`, owed.
- A full disk at page 1's rewrite: the read-back mode decides (still `wal`: nothing changed but the log's checkpoint;
  `delete` with WAL not restored: owed).
- A lock of an encrypted project: not involved (B11). The library's close: the timer goes before the lock (the
  service closes the handle in `beforeRelease`, state.ts:1747-1755).
- Two handles on one library (tests only): each holds SHARED; every switch refused; TRUNCATE as today.
- Windows: TRUNCATE as today (C.2 step 2); the Windows half stays listed.

---

## E. TESTS FIRST

New file `index/fr833-index-log.test.ts` (helpers as in `destroyed-text-files.test.ts`: `makeKit`, `setUp(word)`,
`destroy`, `found`, `rawIndexBytes`). "Held" = `fs.openSync(path, "r")` taken by the test on the `-wal` (never on
the database or `-shm` while a connection uses them), closed in `afterEach` after every connection is closed.
"Reads zeros" = `fstatSync(fd).size > 0` AND every byte read through the descriptor over that size is 0 (a TRUNCATE
leaves size 0, which "all zeros" alone would pass).

| # | Name | Exact assertion | Catches (line of the mend) |
|---|---|---|---|
| L1 | a destruction zeroes the log it lets go | before: the held `-wal` contains the word; after `destroyRaw` returns: held reads zeros; `main.journal_mode` is `wal`; names include `-wal` and `-shm`; `integrity_check` = ok; live word found; `indexErrors` empty | C.2 step 7 zeros; step 5 (TRUNCATE gives size 0); step 6 switch back and the read |
| L2 | no write is lost across scrubs | 200 sources' rows written through the sink, `handle.scrubLog()` after every tenth; close; reopen: all 200 found; `integrity_check` ok; mode `wal` | step 6 |
| L3 | a second name on the live log is never written | `link(-wal, outside)` before a destruction: outside's bytes identical after; index sound; mode `wal` | `overwriteDetachedSync` step 1 (`nlink`), and `openForOverwriteSync` step 4 |
| L4 | an idle outside connection: refused switch, TRUNCATE | outside `Database` attached, idle; destroy: no byte of `library.sqlite*` holds the word; `handle.logOwed` false; `handle.scrubLog()` returns `emptied` | step 8 |
| L5 | busy throughout, then the background retry scrubs with no further destruction, close or open | `new IndexHandle(root, { logRetryMs: 30 })`; outside reader in a read; destroy: `waits` `[200, 200]`, `logOwed` true, word in the `-wal`; reader commits and closes; within 2 s: held reads zeros, `logOwed` false, no file holds the word | the owe in `IndexHandle.scrubLog`; `tick` |
| L6 | no timer survives a close | fake timers; owed as L5; `handle.close()`: `vi.getTimerCount()` 0, `logOwed` irrelevant; advancing ten intervals calls no scrub (spy) | `clearTimeout` first in `close()` |
| L7 | one timer, slow, until it succeeds | fake timers; reader held over two intervals: after each exactly one timer pending, one scrub per interval, none sooner than `logRetryMs`; reader ends; the third succeeds; no timer left | single timer; reschedule on busy |
| L8 | a tick never blocks | real timers, `logRetryMs: 20`, reader in a read for 300 ms: the event loop's longest delay (measured with a 5 ms interval) stays under 200 ms | `wait: false` / `busy_timeout = 0` in step 8 |
| L9 | an open that finds the log busy owes it | as the crash test (destroyed-text.test.ts:426) with an outside reader started on the rewritten files before `openIndexChecked`: `handle.logOwed` true; reader closes; within 2 s held reads zeros | `owe()` in the constructor |
| L10 | a crash before the destruction's scrub: the next open zeroes | as destroyed-text.test.ts:426 with a held `-wal` on the rewritten log: after `openIndexChecked` held reads zeros; word in no file; live word found | `openIndexAt`'s `scrubLog` |
| L11 | the close zeroes the log | held `-wal`; `handle.close()`; reads zeros | `close()`'s scrub |
| L12 | the pass's own log is zeroed at its final step | `beforeComplete` holds `tmp-wal` (it holds the word): rebuild returns; held reads zeros; and the same when a destruction overtakes at `beforeRename` (pass ends overtaken) | `emptyPassLog` (else size 0) |
| L13 | a pass whose final switch is refused fails cleanly | `beforeComplete` attaches an outside connection to `tmp`: rejects /checkpoint/; no `rebuild-*` name left; old index finds the word; every handle opened by `openForOverwrite` closed (`fd === -1`, captured as in G1) | the `finally` in `emptyPassLog` |
| L14 | the swap's busy scrub aborts with the old index intact | outside reader in a read at `beforeRename`: rejects /checkpoint/; old index works and is marked | C.4 :341 |
| L15 | a switch refused between the two: WAL restored by the retry | a test seam `indexSeams.betweenSwitches` (NODE_ENV test only) attaches an outside reader in a read: after the destruction `main.journal_mode` is `delete`, `logOwed` true; reader ends; after a tick: `wal`, live word found | `walRestored` and its owe |
| L16 | TEMP survives; an encrypted text never reaches the log | an unlocked encrypted project's word in no byte of `library.sqlite*`; a plain destruction (a scrub) between; the encrypted word still found | `main.` qualification; pins A.7 |

Point 3 (same file):
| # | Name | Assertion | Catches |
|---|---|---|---|
| H1 | a kept-aside name hard-linked to the live index: name removed, never written | `link(library.sqlite, library.sqlite.corrupt-x)`; destroy: name gone; `integrity_check` ok; live word found; no page of the live file all zeros | C.4 shredIndexFile step 2 |
| H2 | a `rebuild-*` name hard-linked to a person's outside file: name removed, file kept | outside bytes equal after a destruction and after a rebuild's start | step 2 through `shredIndexFiles` |
| H3 | a link made between the lstat and the open is refused on the handle | `vi.mock("node:fs/promises")` makes the link right after the `lstat`: nothing written, name removed | step 3 |
| H4 | the replaced index with a second name is not zeroed; the rebuild succeeds | `link(library.sqlite, outside)` before a forced rebuild: outside keeps its bytes; new index in place | `openToOverwrite`'s `nlink` |
| H5 | a failing pass's side file still named is not written through the handle; it is shredded by name | outside connection on `tmp` makes the pass fail at its final step; a held read fd on `tmp-wal` reads zeros (by name), and no write came through the side handle while named (spy) | `overwriteAndClose`'s `hasNoName` |
| H6 | `openForOverwriteSync` refuses a link, a folder, a FIFO, a swapped file, a second name; `overwriteDetachedSync` writes nothing while named | unit tests in `fs/fr851-overwrite-opens-what-was-checked.test.ts` | C.1 |

Point 4:
| # | Name | Assertion | Catches |
|---|---|---|---|
| G1 | a failed rename leaves no handle on the old index open | `vi.mock("../fs/shred.js")` passes every export through and records each handle `openForOverwrite` returns; `rebuildSeams.renameFails = () => true`; rejects; at least one recorded; every recorded `fd === -1` | rebuild.ts:386 |
| G2 | one pass: a close wins over a destruction's stop, both orders | `rebuildIndex(handle, ring, lib, undefined, { signal: ac.signal, beforeComplete })`; the seam calls `markRebuildsOvertaken(root)` then `ac.abort(reason)` (and the other order): `rejects.toBe(reason)`; no pass file; old index finds the live word | `&& !opts.signal?.aborted` at :381; the throw at :402 |
| G3 | the bound's seam is a test seam only | `rebuildDiscardsSettled([never])` with `discardWaitMs = 50` resolves within 1 s; with `NODE_ENV` "production" for the call and fake timers: pending at 9 999 ms, resolved at 10 000 | the NODE_ENV guard |
| G4 | the five slow tests (A.5) set `rebuildSeams.discardWaitMs = 100`; assertions unchanged; `destroyed-text.test.ts` gains the `rebuildSeams` clean-up in its `afterEach`; each ends well under 1 s of wait | - |

Observation change forced by point 3 (meaning kept: "overwritten, not merely removed"): tests that watch an overwrite
through an outside hard link to a file the code now refuses to write switch to a held read descriptor taken at the
same moment (`linkOut` -> `holdOpen`, `allZeros(paths)` -> `allZeros(fds)` with the same checks):
`destroyed-text.test.ts:446-490` (corrupt copy, `outside` at :466) and :543-558; `destroyed-text-files.test.ts:107,
127, 144, 163, 176, 189, 227, 272, 374`; `destroyed-text-overtaken.test.ts:277-300`. Each held descriptor is closed
only after the pass and the handle are closed (never a descriptor on a live database closed while it is in use).

---

## F. MUTATIONS a reviewer should try (each alone)
1. `overwriteDetachedSync` without the `nlink` check -> L3.
2. Step 8 removed (no fallback) -> L4.
3. `owe()` removed from `IndexHandle.scrubLog` -> L5.
4. `clearTimeout` removed from `close()` -> L6.
5. `wait: false` dropped in `tick` -> L8.
6. The constructor's `owe()` removed -> L9.
7. `openIndexAt` back to `checkpointTruncate` -> L10 (size 0).
8. `emptyPassLog` back to TRUNCATE + DELETE -> L12.
9. The `finally` in `emptyPassLog` removed -> L13.
10. The read of `main` after the switch back removed -> L1 (names), `destroyed-text.test.ts:479`.
11. `walRestored` ignored -> L15.
12. `main.` dropped from the switches -> L16 may pass (SQLite ignores the switch for TEMP): record as equivalent.
13. `shredIndexFile` step 2 removed -> H1, H2. Step 3's `nlink` removed -> H3.
14. `openToOverwrite`'s `nlink` removed -> H4. `hasNoName` removed -> H5.
15. rebuild.ts:386 removed -> G1. `!opts.signal?.aborted` at :381 removed, or :402 removed -> G2.
16. The seam read without the NODE_ENV check -> G3.
17. Step 3's "absent or empty: no switch" inverted (always switch) -> no test should fail (an optimization); the
    reviewer confirms it is only that.

---

## G. WHAT DOES NOT CHANGE (tests that pin it, unedited unless listed in E's observation change)
- A destruction never fails because of the log; three tries, 200 ms apart: `destroyed-text.test.ts:386` (waits
  `[200]`), :406 (waits `[200, 200]`; owed; made at the close, with the reader still attached: TRUNCATE),
  `destroyed-text-files.test.ts:408`.
- No byte of `library.sqlite`, `-wal`, `-shm` holds the word when the destruction returns: `destroyed-text.test.ts:187`
  and every `rawIndexBytes` check.
- The crash rule (the open makes an owed checkpoint): `destroyed-text.test.ts:426`.
- The names after a destruction: `destroyed-text.test.ts:479`.
- WAL after every open: `index.test.ts:135-136`. No orphaned log after a close: `index.test.ts:636`. A swap whose
  checkpoint is busy aborts with the old index intact: `index.test.ts:652` (/checkpoint/).
- R30: an encrypted project's content only in memory: `index.test.ts:577-609`; L16.
- R871/R880 order, the 10 s bound in production: `destroyed-text-overtaken.test.ts` (all; :277 keeps asserting
  `10_000`), a close wins through the loop: :134.
- Symbolic links and folders named like copies; near names: `destroyed-text-overtaken.test.ts:356`,
  `destroyed-text-files.test.ts:272`, `:287`.
- The swap's closed window: `destroyed-text-files.test.ts:227`.
- `move.ts:871` and `move.test.ts`.
- `shredPath` and every other caller of it (R906 point 6 as ruled).
- No sentence a person sees; the internal text "index checkpoint failed: the database is busy"; the certificate, the
  audit entry, the change log, the transaction marker.

---

## H. WHAT IS LEFT OPEN ON PURPOSE (to be listed)
1. Freed blocks written by EARLIER builds (every truncation of the live log and every pass's log before this build):
   no software step can reach them. Stated, not mended.
2. Copy-on-write file systems, snapshots, SSD wear levelling (the Mac's APFS): every overwrite is best effort, as
   shred.ts:6-8 and the certificate say.
3. An outside connection attached: TRUNCATE (freed blocks) instead of zeros (B8); an outside connection slipping in
   between the two switches: rollback mode until the next tick (B6); an outside connection detaching in the instant
   between the close's scrub and `conn.close()`: SQLite's last close unlinks a log with frames. All need another
   program on the index.
4. A crash between SQLite's unlink and the end of the zeros (D.1, D.2).
5. A hard link made between the guarded open's `fstat` and the zeros (same class as shred.ts:15-20).
6. Plain removals next to this path, not in this round's points: `openIndexChecked` removes a log without its
   database and the log of an index kept aside as corrupt with `fsp.rm` (rebuild.ts:629, :644); the swap's `fsp.rm`
   of `-wal`/`-shm` (:344-345, normally a no-op). A new list entry, FULL process (Q4).
7. FR-833's Windows half (the replaced index; now also the log, which stays on TRUNCATE there).
8. The synchronous zero-fill of a large live log blocks the service for that write (Q5).

---

## I. QUESTIONS FOR THE COORDINATOR
**Q1. Where the link-count rule applies.** (a) `shredIndexFile` only (the task's words). (b) Also the R874 overwrites
through a held handle (`openToOverwrite` refuses `nlink` not 1; `overwriteAndClose` writes only into a file with no
name): a person's hand-made hard link to `library.sqlite` is never zeroed at a swap (B13, a "must never" today);
three more tests change their observation. (c) Also `shredPath` everywhere (reopens R906 point 6). **Recommend (b).**

**Q2. The retry's interval.** (a) 30 s; (b) 5 s; (c) 2 min. **Recommend (a)** (a refused try costs about a
millisecond with the wait off).

**Q3. With an outside connection attached.** (a) Fall back to TRUNCATE as today: the words leave every file at once
(freed blocks). (b) Keep the log whole and owed until the switch succeeds, so it is always zeroed: the words stay
READABLE in the file for as long as the tool stays attached. **Recommend (a).**

**Q4. The plain removals at rebuild.ts:629, :644, :344-345.** (a) A new list entry (FULL process). (b) Fold into this
branch (`shredIndexFile` for each; three lines and two tests). **Recommend (a)**; (b) if the coordinator wants them
now.

**Q5. The synchronous zero-fill on the main thread.** (a) Accept: the live log is normally at most about 4 MB (the
automatic checkpoint at 1 000 pages); the builder measures a 50 MB log and reports. (b) Zero the detached file
asynchronously from the async callers (the destruction's hook, the tick; it is safe: no name reaches it), keeping the
synchronous form for the open and the close. **Recommend (a)**, (b) if the measurement exceeds about 50 ms.

**Q6. The observation change in existing tests** (E: hard links become held read descriptors). (a) Accept: the
assertions keep their meaning. (b) Keep the links and exempt them (impossible: a test's link cannot be told from a
person's). **Recommend (a).**

No new sentence a person sees is needed; none is designed.
