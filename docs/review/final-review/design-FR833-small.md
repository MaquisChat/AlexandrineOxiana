# FR-833 (round 28): the index's log is overwritten, not cut short; an owed one is retried; kept-aside names that are the live index are never zeroed; the index test gaps (design, small lens)

Code read in `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join` at 4a42077 (branch `r27-join`), read only.
Nothing was run. Paths are under `packages/library/src/` unless written in full; line numbers are that commit's.
Rulings read: R863, R868, R871, R874, R878, R880, R883, R885, R906 (point 6), and the round's scope paper.

The design in one paragraph. There is ONE place where the index's log is emptied: `checkpointTruncate` in `index/db.ts`.
Every path the fault names goes through it (the destruction's checkpoint, the rebuild pass's final checkpoint, the
swap, the close, every open). Its body changes, its name and its six callers do not: it opens the log file through
FR-851's guarded open (made synchronous), then asks SQLite to leave write-ahead mode (`main.journal_mode = DELETE`).
SQLite does that only when it is the database's only connection: under its own exclusive lock it copies the whole log
into the database, syncs it, and deletes the log's name. The open descriptor then reaches a file that no name reaches
and no SQLite connection uses; it is zeroed over its whole length and synced. The connection goes back to write-ahead
mode in the same synchronous step. When another connection is open (only an outside tool can be one), SQLite refuses
the switch and today's `wal_checkpoint(TRUNCATE)` runs as the fall-back, so nothing is ever worse than today. If both
fail, the destruction's index handle retries in the background every 30 seconds until it succeeds or the index closes.
The kept-aside removal refuses to overwrite a file that IS the live index (or its log, or a running pass's file) and
removes only that name. Five slow tests get a test-only bound.

---

## 1. WHAT HAPPENS TODAY (read in the code, as a time line)

### 1.1 The connection
- `index/db.ts:11` the binding is `better-sqlite3` (synchronous: every statement and pragma runs to its end on the
  main thread; no other JavaScript of the process runs in between).
- `openIndexAt` :84-106: `new Database(path, { timeout: 1000 })` (:85; a busy handler that waits up to one second),
  `journal_mode = WAL` (:87), `synchronous = NORMAL` (:88), `secure_delete = ON` (:89; freed pages of the database
  file are zeroed), `temp_store = MEMORY` (:90; the TEMP schema of an unlocked encrypted project's content never
  touches the disk), migrations (:91; 0004 sets FTS5 `secure-delete`), TEMP schema (:92), then `checkpointTruncate(db)`
  in a try (:100-104; busy: left to the close or the next open).
- `IndexHandle` :46-76 owns the one live connection of the process; `close()` :61-69 makes `checkpointTruncate` in a
  try (:63-67), then `conn.close()` (:68). As the last connection, SQLite's own close then checkpoints and DELETES
  `library.sqlite-wal` and `-shm` (an unlink, not an overwrite; R878 point 1 already says so for the pass).
  `reopen()` :71-75 = close + open.
- `checkpointTruncate` :109-112: `PRAGMA wal_checkpoint(TRUNCATE)`; throws when the row says `busy` (:111).
  TRUNCATE copies every frame into the database, syncs, resets the log and `ftruncate`s the file to 0 bytes: the old
  page images in the log, which hold the destroyed words (pages written when the text was indexed, and every
  later version of those pages), go back to the file system's free blocks without being overwritten.
- `checkpointTruncateRetrying` :118-135: three tries, 200 ms apart, never throws, returns false when still busy.
- No other connection to `library.sqlite` exists in the product (searched: every `new Database(`/`openIndexAt(` of the
  library and the service; the rest open other files or are tests). `move.ts:871` also calls `checkpointTruncate`.

### 1.2 A destruction (plain project, with derived files)
1. `repo/destroy.ts:163-166` at the commit, `markRebuildsOvertaken(core.root)` (rebuild.ts:111-122).
2. :167-170 the first index hook waits `rebuildDiscardsSettled` (rebuild.ts:129-137; at most
   `REBUILD_DISCARD_WAIT_MS` = 10 000, :88) and `rebuildSwapsSettled` (:143-147).
3. :196 per source, `sink.indexSource` (sink.ts:158-166) re-indexes with an explicit text; the FTS5 rows are rewritten
   with secure-delete: the new page versions go into the log.
4. :200-203 the checkpoint hook: `maybeCrash("before-index-checkpoint")`, then `sink.checkpointLog` (sink.ts:187-189)
   -> `checkpointTruncateRetrying(() => handle.db, sleep)` -> `checkpointTruncate`. Success: the log's bytes are in
   freed blocks (point 1 of the fault). Busy three times (another process holds a read transaction): false, nothing
   scheduled; the words stay READABLE in `library.sqlite-wal` until the next destruction, the close or the next open
   (point 2).
5. :238 after the change, `shredIndexCopies(core.root)` (rebuild.ts:155-168) -> `shredIndexFile` (:176-184): `lstat`;
   a regular file or a symbolic link -> `shredPath(path)` (fs/shred.ts:122-159): `lstat`, `openChecked` (:72-89:
   O_NOFOLLOW, O_NONBLOCK, regular file, same inode as that `lstat`), zeros, fsync, a second `lstat`, `rm`. Nothing
   compares the file with the live index: a hard link `library.sqlite.corrupt-x` made by hand to `library.sqlite`
   passes every check (it IS the file its own `lstat` found) and the live index is zeroed under its open connection
   (point 3). The same for a `library.sqlite.rebuild-<x>` name linked to the live `-wal`, or to a running pass's file
   (the running set is matched by NAME only, :164).

### 1.3 A rebuild pass
1. Start, rebuild.ts:279-281: leftovers by name, `shredIndexFiles` (:187-189) -> `shredIndexFile` (same gap as above).
2. :305 `openIndexAt(tmp)`; :309 populate; :324 mark cleared; **:325 `checkpointTruncate(nextDb)`** (the pass's log
   cut short: point 1, second place); :326 `journal_mode = DELETE` (SQLite deletes the now empty log); :327 close.
3. Overtaken branch :335-338 discards its files (`shredIndexFiles(tmp)`).
4. Swap :340-359: **:341 `checkpointTruncate(handle.db)`** of the LIVE index (throws when busy: the swap aborts with
   the old index intact); :342 `handle.close()` (a second TRUNCATE, then SQLite's own delete); :344-345 `rm` of the
   live `-wal`/`-shm` (normally absent by then); :350 `openToOverwrite(dest)` (:219-228, async guarded open);
   :352 rename; :356 reopen; :358 `overwriteAndClose(replaced)`.
5. Catch :368-403: pass side files held open across the close (:371-378); :384 `shredIndexFiles(tmp)`; **:386
   `await oldFh?.close()`** (the handle on the old index after a failed rename; no test notices if it is dropped);
   :381 and :402: a close wins over a destruction's stop (pinned only through the loop `rebuildIndexIfNeeded`).
6. `finally` :404-409.

### 1.4 The five slow tests
Their seam `await`s the destruction while it holds the pass, and the destruction waits for that pass's discard, so
each ends only at the 10-second bound (fix report of R880, runs of R885):
`index/destroyed-text.test.ts:492` ("a rebuild running during the destruction keeps its own file..."), `:543` ("a
destruction inside the pass..."); `index/destroyed-text-files.test.ts:107` ("...then the pass is aborted..."), `:127`
("overtaken, then the pass fails with another error..."), `:319` ("the G4 window...").

---

## 2. THE DESIGN

### 2.1 In words, and why this way (SQLite's rules)
- What a complete checkpoint guarantees: every committed frame is in the database file and the database is synced
  (with `synchronous = NORMAL` the log is synced before, the database after a checkpoint). After it the log's frames
  are redundant. "Busy" (the row's `busy` = 1) means it could not finish: a reader still uses frames, or a writer
  holds the log; with TRUNCATE the busy handler waits up to the connection's timeout (1 s here) first.
- The `-shm` file is the log's index: header, salts, checksums, read marks, and tables of page NUMBERS to frame
  numbers. It holds no page content, so no word. It is left to SQLite.
- `secure_delete` zeroes freed pages of the database file only; it does nothing to page images in the log.
  `journal_size_limit` only truncates the log to a size after a reset: it frees, it does not overwrite. Neither helps.
- REJECTED: RESTART, then zeros through a second descriptor, then TRUNCATE (the map's sketch). Between the RESTART's
  return and the zeros, no SQLite lock is held by us (SQLite refuses a checkpoint from a connection inside a
  transaction, so we cannot checkpoint under our own write lock). Inside the process the steps can be made one
  synchronous run, but a writer of ANOTHER process can restart the log in between and commit frames that we then
  zero: a write lost and the index damaged silently. Guarding it (a write transaction after the RESTART, then
  `PRAGMA data_version` to see an intruding commit) costs more lines and more reasoning than the way below.
- REJECTED: closing the live connection to let SQLite delete the log. The TEMP schema (an unlocked encrypted project's
  whole content, R30) lives in the connection; a reopen loses it and its reload is long and asynchronous.
- TAKEN: a short switch of journal mode. `PRAGMA main.journal_mode = DELETE` leaves write-ahead mode only when SQLite
  gets an EXCLUSIVE lock on the database file (every other connection in write-ahead mode holds a shared lock as long
  as it is open, so the switch is refused while any other connection is open). Under that lock SQLite checkpoints
  completely, syncs, closes its descriptor of the log and deletes its name, and deletes `-shm`. It cannot be done
  inside a transaction (refused with an error). `PRAGMA main.journal_mode = WAL` right after it puts the connection
  back (the log is created again by name, a NEW file, at the next transaction). The TEMP schema is untouched (`main.`
  only). The codebase already relies on the switch at rebuild.ts:326.
- The overwrite: the log is opened BEFORE the switch, through FR-851's guarded open (made synchronous: O_NOFOLLOW,
  O_NONBLOCK, a regular file, the same device and inode as the `lstat` just before). After the switch the descriptor
  reaches a file that SQLite no longer uses. It is zeroed only when the switch answered `delete` AND the name
  `library.sqlite-wal` no longer reaches that file (`lstat`: absent, or another inode). Otherwise nothing is written.
  So the zeros can never land on a log SQLite still uses: that is the whole safety argument.
- Synchronous from the switch to the end: no other statement of this process can run between the two switches, so no
  write of the app can come in between; another process is held off by SQLite's own exclusive lock during the part
  that matters (checkpoint and delete). The zeros go to a file nothing can reach by name.
- The fall-back: when SQLite refuses the switch (another connection is open, or a transaction is open), today's
  `wal_checkpoint(TRUNCATE)` runs, with today's busy rule. With an idle outside connection it still empties the file
  (as today); with an outside reader inside a transaction it is busy (as today) and the log is owed.
- The retry (point 2): when the destruction's three tries all fail, its `IndexHandle` starts one background timer
  (30 s, `unref`ed). Each tick runs the same emptying with the busy wait turned off for that tick (no one-second
  freeze of the service each tick); success stops the timer; `close()` stops it before its own attempt; a tick finds
  a closed connection and stops. Nothing is persisted: after a crash or restart, the open empties the log (as today).
- An encrypted project's index is not exposed this way: its content (titles, creators, extracted text, bigrams)
  is written only into the connection's in-memory TEMP schema (`db.ts:5-9`, `temp_store = MEMORY`); the log and the
  file hold only its manifest-level rows. A destruction there gains nothing and loses nothing by this change. A LOCK
  of a project does not touch the timer and is not waited on by it; the timer reads no key and holds nothing in the
  clear (FR-825's rule is not concerned).
- Point 3: the kept-aside removal first collects the identities (device, inode) of the live `library.sqlite`, its
  `-wal` and `-shm`, and of every running pass's file of this library (and their side files). A kept-aside name whose
  file is one of them is UNLINKED only (the live file keeps its own name; an unlink touches no open descriptor and no
  lock). Any other is shredded as today, with the identity just read handed to `shredPath` as its `expect` (FR-851),
  so a swap between this `lstat` and `shredPath`'s is refused. A pass discarding its OWN files excludes itself from
  that set.

### 2.2 File by file (signatures and the order of steps; no finished code)

**`fs/shred.ts`** (FR-851's module; two synchronous twins of what exists, about 30 lines)
- `export function openForOverwriteSync(path: string): number | undefined` - 1 `lstatSync(path, { bigint: true })`;
  ENOENT or not a regular file -> undefined. 2 `openSync(path, OVERWRITE_FLAGS)` (:30); ELOOP -> undefined.
  3 `fstatSync(fd, { bigint: true })`; not a regular file or not `sameFile(st, seen)` (:53-55) -> `closeSync`,
  undefined. 4 return fd. The seam `shredSeams.failFor` (:58) applies as in `openForOverwrite` (:97).
  Never throws (an error -> undefined: the emptying goes on without the overwrite, as today).
- `export function overwriteDetachedSync(fd: number, path: string): boolean` - 1 `fstatSync(fd)` for its identity and
  size; 2 `lstatSync(path)`: if the name still reaches that identity -> return false, nothing written; 3 zeros in
  1 MB chunks with `writeSync` over the whole size, `fsyncSync(fd)`; 4 return true. Does not close the fd. Throws an
  I/O error (the caller catches).
- The module comment gains one sentence: the synchronous open exists for the index's log, which must be opened
  before a synchronous SQLite step and written after it.

**`index/db.ts`**
- `export function checkpointTruncate(db: IndexDb, opts: { wait?: boolean } = {}): void` - same name, same throw
  ("index checkpoint failed: the database is busy"). Order:
  1 `if (!db.open) throw` (as better-sqlite3 does today).
  2 `fd = process.platform === "win32" ? undefined : openForOverwriteSync(db.name + "-wal")` (`db.name` is the path
  the connection was opened with; `-wal` absent -> undefined).
  3 try: `mode = db.pragma("main.journal_mode = DELETE", { simple: true })`, an error -> "wal".
  4 if `mode === "delete"`: `db.pragma("main.journal_mode = WAL")` in a try (an error: the connection stays in
  rollback mode until the next open sets WAL, :87); then, if fd, `overwriteDetachedSync(fd, db.name + "-wal")` in a
  try (a failure: the bytes stay in that unreachable file and are freed at its close, as today); return.
  5 else (refused): when `opts.wait === false`, `busy_timeout = 0` for the next pragma and back to 1000 in a
  `finally`; `wal_checkpoint(TRUNCATE)`; busy -> throw as today.
  6 finally: `closeSync(fd)` if opened.
  The doc comment says: the log is emptied by a switch of journal mode and its file overwritten (FR-833 round 28);
  with another connection open, by TRUNCATE as before.
- `checkpointTruncateRetrying` :118-135: unchanged.
- `IndexHandle`: a field `private logRetry?: ReturnType<typeof setInterval>`;
  `retryLogLater(ms = LOG_RETRY_MS): void` - if already running, return; `setInterval` whose tick: if
  `!this.conn.open` -> stop; try `checkpointTruncate(this.conn, { wait: false })` then stop; catch -> keep going;
  `unref()` the timer.
  `get logRetrying(): boolean` (for the tests and nothing else).
  `private stopLogRetry()` - `clearInterval`, field cleared.
  `close()` :61: `this.stopLogRetry()` first, then as today. (`reopen()` goes through `close()`.)
- `export const LOG_RETRY_MS = 30_000;`
- `openIndexAt` :100-104 and `close()` :63-67: unchanged lines; they now overwrite through the new body.

**`index/sink.ts`**
- `createIndexSink` opts: `logRetryMs?: number` (a test seam, beside `sleep`).
- `checkpointLog` :187-189: `if (!(await checkpointTruncateRetrying(...))) handle.retryLogLater(opts.logRetryMs);`

**`index/rebuild.ts`**
- `async function liveIdentities(root: string, except?: string): Promise<Set<string>>` - `lstat({ bigint: true })` of
  `INDEX_FILE` with `""`, `-wal`, `-shm`, and of each `RUNNING_REBUILDS` key whose `root` is this library's (except
  `except`) with the same three suffixes; errors skipped; each as `` `${dev}:${ino}` ``.
- `shredIndexFile(path, keep: Set<string>)` :176-184 - 1 `lstat(path, { bigint: true })`; neither a regular file nor
  a symbolic link -> return. 2 a regular file whose identity is in `keep` -> `fsp.unlink(path)`, return (name only).
  3 `shredPath(path, st)` (the identity as `expect`). Never throws, as today.
- `shredIndexFiles(base, keep)` :187-189 passes `keep` on.
- `shredIndexCopies` :155-168: `const keep = await liveIdentities(root)` once, before the loop.
- `rebuildOnce` :281 (leftovers): `keep = await liveIdentities(root)`; :337 and :384 (its own files):
  `await liveIdentities(root, tmp)`.
- :325, :341: unchanged lines; they overwrite through the new body. :326 unchanged (after the new body the pass's
  connection is back in WAL with no log file; the switch to DELETE then finds nothing to delete).
- `rebuildSeams.discardWaitMs?: number` (R47: honoured only when `NODE_ENV` is "test"); `rebuildDiscardsSettled`'s
  default `ms` reads it there, else `REBUILD_DISCARD_WAIT_MS`. `destroy.ts:168` unchanged.

**Tests**: a new file `index/index-log.test.ts` (sections 4.1-4.4); `fs/fr851-overwrite-opens-what-was-checked.test.ts`
gains the two helper tests; one line in each of the five slow tests.

Size: about 30 lines in `shred.ts`, 35 in `db.ts`, 3 in `sink.ts`, 25 in `rebuild.ts`. No new sentence. No change to
the governed change, its transaction marker (R26), its audit entry or its certificate: everything here runs in the
index hooks after the commit, or at open and close, as today.

---

## 3. WHAT EACH BAD MOMENT DOES

The new body's steps: S1 guarded open of `-wal`; S2 switch to DELETE (inside SQLite: exclusive lock, checkpoint,
sync, close and delete `-wal`, delete `-shm`, header write); S3 switch to WAL (header write); S4 `lstat` of the name;
S5 zeros and fsync; S6 close of the descriptor.

| Moment | What happens | What the next opening finds |
|---|---|---|
| Crash before S1, or between S1 and S2 | nothing changed; the descriptor dies with the process | the log as it was; the open's `checkpointTruncate` (:101) empties and overwrites it |
| Crash inside S2 | SQLite's own atomicity: the log is deleted only after the complete, synced checkpoint; the header byte is written through a rollback journal | either the log still there (recovered by SQLite, then emptied and overwritten by the open) or no log and a database in rollback mode; :87 sets WAL. Nothing lost |
| Crash between S2 and S3 | the database is in rollback mode, no log | :87 sets WAL; nothing to empty |
| Crash between S3 and S5, or inside S5 | the detached file is freed by the system at the process's death, unzeroed (in part) | a clean index. This is the one remaining exposure: a crash inside a window of milliseconds; the bytes are in freed blocks only, never in a file (as every TRUNCATE today) |
| Crash after S5 | done | a clean index |
| S2 refused (another connection open) | TRUNCATE as today; busy -> throw as today | as today |
| S2 succeeds, S3 fails | the connection stays in rollback mode (writes are journaled and crash-safe; each journal holds pre-images of pages written AFTER the destruction, so no destroyed word); the overwrite still happens | :87 sets WAL |
| S1 fails, or the name is a symbolic link, a hard link swapped in, not a regular file | no descriptor; the switch still empties the log; its bytes freed as today | clean |
| S4 finds the name still on the same file (SQLite kept the log) | nothing written | as SQLite left it |
| S5 fails (I/O) | caught; the detached file is freed at S6 | clean |
| Destruction's three tries all busy | the destruction returns as today (no error, R868 1 a); the timer starts | if the process dies before a tick succeeds: the open empties and overwrites |
| A tick while an outside reader is still in its transaction | refused at once, TRUNCATE busy at once (wait off): returns in about a millisecond | - |
| A tick after the reader left but its connection is still open | S2 refused, TRUNCATE succeeds: the words leave the file (freed blocks, as today); the timer stops | - |
| A tick after the outside tool closed | overwrite as at a destruction; the timer stops | - |
| Close while the timer runs | stopped first; then the close's own attempt (overwrite, or TRUNCATE, or owed to the next open as today); no timer left | - |
| A swap while the timer runs | :341 is the same body (throws busy: the swap aborts as today, the timer goes on); :342 `close()` stops the timer; the new connection's open empties its log | - |
| Two destructions | serialized by the write queue (R880 fix report: hooks run inside `core.serial`); the second's tries run while the timer exists; whichever succeeds first empties; a later tick finds an empty log, succeeds, stops | - |
| A destruction before, during, after a tick | a tick and a destruction's try are each one synchronous run: they cannot overlap. Before or after: either order ends with an emptied log | - |
| A search, a job row, a lock's `purgeProject` during the switch | impossible: synchronous | - |
| An index statement inside an open transaction during a tick | S2 errors ("from within a transaction"), TRUNCATE errors or is busy: the tick keeps going | - |
| A project LOCK | does not touch the log or the timer; its TEMP rows are dropped as today (R30); nothing of it was in the log | - |
| Restart | the timer is not persisted; the open empties and overwrites (:101) | as above |
| A rebuild pass's final checkpoint (:325) with another connection on its file (a test's `peek`) | refused, TRUNCATE as today; :326 as today | as today |
| Point 3, a pass swaps between `liveIdentities` and the shred | the pass's file was in the set (running), so its new name is still protected; the old live inode is no longer live (the swap overwrites it anyway) | - |
| Point 3, a hard link to the live index named `library.sqlite.corrupt-x` | the name is unlinked; the live index is untouched | - |
| Windows | no descriptor (the guarded open is skipped, as `openToOverwrite` :220 does); the switch empties and deletes the log; bytes freed as today; listed with FR-833's Windows half | - |

---

## 4. TESTS FIRST

A hard link taken outside the library before the step is how the existing tests see an overwrite (R874, R880); the
new tests do the same, and always assert the linked file is NOT EMPTY and all zeros (a TRUNCATE leaves a 0-byte link,
which "all zeros" alone would pass).

### 4.1 The overwrite of the log (`index/index-log.test.ts`)
1. **"a destruction's checkpoint overwrites the log: a link to library.sqlite-wal taken before it held the word and
   reads as zeros over its whole length when destroyRaw returns; integrity ok, the live word found, journal mode wal"**
   - Catches: S5 removed (the link keeps the word); the old TRUNCATE body (0-byte link); S3 removed (mode "delete").
2. **"a rebuild pass's final checkpoint overwrites the pass's log"** - in `beforeComplete` link `<pass>-wal`; the pass
   completes; the link is non-empty zeros; the new index finds a word it indexed.
   - Catches: rebuild.ts:325 reverted to a plain `wal_checkpoint(TRUNCATE)`.
3. **"the swap's checkpoint overwrites the live log"** - link `library.sqlite-wal` (unwritten since the last write);
   forced rebuild; the link is non-empty zeros.
   - Catches: :341 reverted.
4. **"a close overwrites a log the destruction owed"** - an outside connection in a read transaction during the
   destruction (three tries busy); link the log; the outside connection CLOSES; `handle.close()`; the link is
   non-empty zeros.
   - Catches: `close()` :63-67 left on a plain TRUNCATE.
5. **"the next open overwrites a log left by a crash before the checkpoint"** - as the crash test at
   destroyed-text.test.ts:426, then a link to the rewritten `-wal`; `openIndexChecked`; the link is non-empty zeros.
   - Catches: :101.
6. **"another connection open: the log is emptied as before (by truncation), nothing is written through the
   descriptor"** - an idle second connection; destruction; the words are in no byte of the three files; a link to the
   log is EMPTY (truncated), never zeroed while the name reaches it.
   - Catches: the fall-back removed (the words stay); S4 removed would still pass here, see 4.2 (8).

### 4.2 The helpers (`fs/fr851-overwrite-opens-what-was-checked.test.ts`)
7. **"openForOverwriteSync refuses a symbolic link, a folder, a FIFO and a file swapped after its lstat; opens a
   regular file"**
   - Catches: O_NOFOLLOW, the regular-file check, `sameFile`.
8. **"overwriteDetachedSync writes nothing while the name still reaches the file; zeros it once the name is gone"**
   - Catches: S4.

### 4.3 The retry (`index/index-log.test.ts`; `logRetryMs: 20`, `sleep` a no-op)
9. **"busy throughout, then the outside tool closes: the background retry overwrites the log without another
   destruction, close or open"** - after `destroyRaw` returns, `handle.logRetrying` is true and the words are in the
   log; the tool closes; within 2 s the link is non-empty zeros, the words are in no byte, `logRetrying` is false.
   - Catches: the `retryLogLater` call in sink.ts; the tick's stop on success.
10. **"no timer is left at close"** - owed as in (9); `handle.close()`; `logRetrying` false; 100 ms later no tick
    has run (a counter on the outside tool's statements or a spy on the handle's connection being reopened: none).
    - Catches: `stopLogRetry` in `close()`.
11. **"a tick never blocks: with the reader inside its transaction, the event loop's longest delay over 300 ms of
    ticks stays under 200 ms"**
    - Catches: `wait: false` (with the 1 s busy wait every tick blocks about 1 s).
12. **"a tick on a closed connection stops the timer without an error"**
    - Catches: the `conn.open` check.

### 4.4 Point 3 (`index/index-log.test.ts`)
13. **"a hard link to library.sqlite named library.sqlite.corrupt-x: a destruction removes the name only; the live
    index is untouched (integrity ok, words found)"**; the same for `library.sqlite.rebuild-zz-wal` linked to the live
    `-wal`.
    - Catches: the identity check in `shredIndexFile`.
14. **"a hard link to a running pass's file under another rebuild-* name: a destruction removes the name only; the
    pass completes and its index works"**
    - Catches: running passes in `liveIdentities`.
15. **"a rebuild's start meets a leftover name linked to the live index: the name goes, the index is intact"**
    - Catches: the `keep` at :281.
16. **"an overtaken pass still overwrites its OWN files"** - the existing R874 1 tests already pin it (they fail if
    `except` is dropped: the pass's own file would be only unlinked, their links not zeros). Named, not added.

### 4.5 Point 4
17. **"a failed rename leaves no handle on the old index open"** (in `index-log.test.ts`, with `vi.mock` of
    `../fs/shred.js` passing every export through and recording each `FileHandle` that `openForOverwrite` returns):
    `rebuildSeams.renameFails`; the rebuild rejects; at least one handle was recorded, and every recorded handle's
    `fd` is -1 (Node sets it so on close).
    - Catches: rebuild.ts:386.
18. **"one pass, a destruction's stop then a close: rebuildIndex rejects with the close's own reason (the same
    object), not as overtaken; no pass file; no destroyed word in any file at the destruction's return"**, and
    **"the other order, a close then a destruction"** - `rebuildIndex` alone (not the loop), `opts.signal` from an
    AbortController, the seam racing the destruction against the pass's signal (as destroyed-text-overtaken.test.ts
    does).
    - Catches: `&& !opts.signal?.aborted` at :381 (resolves overtaken) and :402 (rejects with "overtaken by a
      destruction").
19. **"rebuildDiscardsSettled honours rebuildSeams.discardWaitMs under test: a promise that never settles is given up
    after about 20 ms"**; and the existing bound test (destroyed-text-overtaken.test.ts:277, unedited) still measures
    at least `REBUILD_DISCARD_WAIT_MS - 50` with the seam unset.
    - Catches: the seam not read (19), or read outside tests or leaking (the bound test).
20. The five slow tests (1.4) each set `rebuildSeams.discardWaitMs = 100` (the three in destroyed-text-files.test.ts
    are cleared by its `afterEach` :29; the two in destroyed-text.test.ts set and clear it in a `finally`). Nothing
    else in them changes; each ends in well under a second's wait instead of 10 s.

Mutations for the reviewer, each alone: S5 dropped; S4 dropped; the fall-back dropped; S3 dropped; `wait: false`
dropped; `stopLogRetry` dropped from `close()`; `keep` empty; `except` dropped; :386 dropped; :381's second half
dropped; the seam read without the `NODE_ENV` test.

---

## 5. WHAT DOES NOT CHANGE (and the tests that pin it, unedited)

- The destruction's tries: three, 200 ms apart; it never fails for its checkpoint (destroyed-text.test.ts:386 "busy
  once", :406 "busy throughout" (waits `[200, 200]`, owed, made at the close), destroyed-text-files.test.ts:408).
- The crash rule: a checkpoint owed after a crash is made at the next open (destroyed-text.test.ts:426).
- The words of a destroyed text in no byte of `library.sqlite`, `-wal`, `-shm` (destroyed-text.test.ts:187).
- The journal mode is WAL after every open (index.test.ts:135-136).
- A swap whose checkpoint is busy aborts with the old index intact, message matching /checkpoint/ (index.test.ts:652
  "I2: a checkpoint that cannot complete...").
- No log orphaned after a close: only `library.sqlite` remains (index.test.ts:636 "I2: sink writes after a rebuild...").
- An encrypted project's content never in the file (index.test.ts:577-607 and :609 "a rebuild with the project unlocked...").
- Kept-aside copies overwritten and removed; near names, folders and symbolic links handled as today
  (destroyed-text.test.ts:472, destroyed-text-files.test.ts:272 and :287, destroyed-text-overtaken.test.ts:356).
- Every R874/R880 overwrite through a handle (the replaced index, a failing pass's side files), the swap's order, the
  bound of 10 s in production (destroyed-text-files.test.ts whole file; destroyed-text-overtaken.test.ts:277).
- The library move's checkpoint (`move.ts:871`) keeps its meaning (the log emptied into the file before the copy);
  the move tests are run unedited.
- No sentence a person sees changes. The internal error text "index checkpoint failed: the database is busy" stays.
- The certificate, the audit entry, the governed change and its transaction marker: untouched.

---

## 6. WHAT I DELIBERATELY LEAVE ALONE (listed for later)

- The plain removals of an index log at `openIndexChecked` (rebuild.ts:629 a `-wal` without its database, :644 the
  log of an index kept aside as corrupt) and at the swap (:344-345, normally absent by then). They can hold old text;
  they are not in FR-833's points. A new list entry.
- The overwrite through the handle of the index a swap replaces (:350-358) zeroes a hard link a person may have made
  to `library.sqlite` (the R874 tests rely on exactly that). Same class as R906 point 6.
- `shredPath` itself takes no stand on link counts (R906 point 6 ruled the guard out for work folders).
- FR-833's Windows half (the replaced index, and now the detached log, are not overwritten on Windows).
- The name `checkpointTruncate` no longer says what it does (see Q4).
- Nothing tells the person that a destruction's index log was owed (see Q5).
- A synchronous zero-fill of a log grown large by one big transaction blocks the service for that write (see Q6).

---

## 7. OPEN QUESTIONS for the coordinator

**Q1. Point 3's rule.** (a) The identity rule above: a kept-aside name whose file IS the live index, its log, or a
running pass's file is unlinked only; every other is overwritten as today. Closes the named harm (zeroing the live
index), needs no test change. (b) The task's wording: any regular file with a link count above one is unlinked only.
Also protects a person's own file hard-linked under such a name, but the existing tests that see an overwrite through
an outside hard link (destroyed-text-files.test.ts:107, :127, :144, :163, :272, :374; destroyed-text.test.ts:543;
destroyed-text-overtaken.test.ts:277) would then see only an unlink and must be rewritten to watch through a
descriptor held open instead; that is the cost R906 point 6 refused for work folders. (c) Both. **Recommend (a).**

**Q2. The retry's interval.** (a) 30 s. (b) 5 s (more ticks against a tool that stays open; each a millisecond).
(c) 2 min. **Recommend (a).**

**Q3. When another connection is open.** (a) Fall back to TRUNCATE as today: the words leave the file at once, their
bytes in freed blocks, never worse than today. (b) Keep the log whole and owed until the switch can be made, so that
it is always overwritten: but the words stay READABLE in the file for as long as an outside tool keeps the index
open. **Recommend (a).**

**Q4. The name.** (a) Keep `checkpointTruncate` (six callers unchanged; its comment says what it does). (b) Rename it
`emptyIndexLog` in the same change (six call sites, one import each). **Recommend (a)** for this round; (b) is free
to do later.

**Q5. Telling the person that the log was owed.** (a) No: nothing shown, as today; the certificate already calls the
overwrite best effort. (b) A field in the certificate or the audit entry: new words, the owner's first. **Recommend
(a).** The design above is the version without new words.

**Q6. The synchronous zero-fill on the main thread.** (a) Accept: the log is usually a few megabytes; a destruction
already makes a synchronous checkpoint with fsync. (b) Split it: the open and the switch synchronous, the zeros
asynchronous through a handle (the descriptor stays safe: nothing can reach the file by name), at the price of a
second code path for the close and the open, which are synchronous. **Recommend (a)**, with the builder measuring the
time on a 50 MB log and reporting it.
