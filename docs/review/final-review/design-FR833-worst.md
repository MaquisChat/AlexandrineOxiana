# FR-833, its unbuilt points: the index's log zeroed before it goes, the owed checkpoint retried, the hard-link guard, the test gaps (design, worst-case lens)

Code read: `.claude/worktrees/kg-join` at 4a42077 (`r27-join`, build 27). Line numbers below are from that tree, read by
me. Rulings read: R863, R868, R871, R874, R878, R880, R883, R906 (point 6), R825; scope paper R28 and its map entries
(items 64 to 68, critic refuted 4). Nothing was run.

The four points, as the list's last sentences put them:
1. the search index's write-ahead log (`library.sqlite-wal`) is truncated, not overwritten, at a destruction's
   checkpoint and at a rebuild pass's final checkpoint (also when the pass is then found overtaken, R878 3);
2. a checkpoint owed while another program's reader holds the log is retried only at the next destruction, close or
   open (R874 5);
3. no guard against a hand-made hard link named like a kept-aside index copy (R874 3);
4. test gaps: a handle on the old index left open after a failed rename (R880 4); a close winning over a
   destruction's stop in ONE pass; five older tests that each wait the full 10-second bound (R883 2).

---

## 1. WHAT HAPPENS TODAY (time line, from the code)

### 1.1 The connection

- `packages/library/src/index/db.ts:11` uses `better-sqlite3` (12.11.1 in the store; SQLite is bundled in it).
- `IndexHandle` (:46-76) owns ONE connection (`conn`); every writer goes through `handle.db`. All calls are synchronous
  (better-sqlite3), so nothing else in this process runs between two statements of one synchronous function.
- `openIndexAt(path)` (:84-106): `new Database(path, { timeout: 1000 })`; `journal_mode = WAL` (:87, unqualified);
  `synchronous = NORMAL`; `secure_delete = ON`; `temp_store = MEMORY`; migrations; `TEMP_SQL` (the in-memory `t_*`
  tables of unlocked encrypted projects, R30). Then (:97-104) `checkpointTruncate(db)`; busy or failing: ignored.
- `checkpointTruncate(db)` (:109-112): `PRAGMA wal_checkpoint(TRUNCATE)`; throws when `busy !== 0`.
- `checkpointTruncateRetrying(db, sleep, tries = 3, gapMs = 200)` (:118-135): up to three tries; never throws.
- `IndexHandle.close()` (:61-69): `checkpointTruncate` (failure ignored), then `conn.close()`.
- `IndexHandle.reopen()` (:71-75): `close()` then `openIndex(root)`.
- Nothing sets `journal_size_limit`, `wal_autocheckpoint`, `persist_wal` or `locking_mode` for the index (grep of
  `packages` and `apps`; only import tests set them on other files).

### 1.2 A destruction with derived files (plain project)

`repo/destroy.ts` `destroyAssets`, inside `runMutation`:
1. :164-166 `tx.onCommit` → `markRebuildsOvertaken(core.root)` (R871/R880).
2. :167-170 first index hook: `rebuildDiscardsSettled(overtook)` (at most `REBUILD_DISCARD_WAIT_MS` = 10 s,
   `rebuild.ts:88`, :129-137), then `rebuildSwapsSettled`.
3. :202 one hook per source: `sink.indexSource(sf, textAtDestruction(...))` (the re-index without the destroyed text).
4. :206-209 last hook: `maybeCrash("before-index-checkpoint")`; `await sink.checkpointLog?.()`.
5. `repo/mutate.ts:611-617` runs the hooks after the commit, the marker's finish (:605) and the commit hooks (:609),
   inside the same queue turn; a hook that throws is pushed to `core.indexErrors`, never fails the change.
6. `index/sink.ts:187-189` `checkpointLog` = `checkpointTruncateRetrying(() => handle.db, sleep)`: three tries, 200 ms
   apart. When all three are busy, nothing more is done; the owed checkpoint waits for the close (:61-69) or the next
   open (:97-104), or the next destruction. **Point 2.**
7. When a try succeeds, `wal_checkpoint(TRUNCATE)` copies every frame into `library.sqlite`, then truncates the -wal
   to 0 bytes. The frames (pages that held the source's text when it was indexed, if that happened since the last
   truncation) are freed blocks, never zeroed. **Point 1, first half.**
8. `destroy.ts:238` after the change: `shredIndexCopies(core.root)`.

### 1.3 A rebuild pass (`rebuild.ts` `rebuildOnce`, :268-410)

1. :278-281 leftovers of earlier passes: `shredIndexFiles` (unless a pass in this process owns them).
2. :305 `nextDb = openIndexAt(tmp)`; :309 `populate` writes the whole library's plain text into `tmp` through its WAL.
3. :321-323 signal checks and the `beforeComplete` seam.
4. :324 `deleteMeta(NEEDS_REBUILD)`; **:325 `checkpointTruncate(nextDb)`** (truncates `tmp-wal`: every page of
   indexed text written through that log is now in freed blocks); :326 `journal_mode = DELETE` (unlinks the now empty
   `tmp-wal`); :327 `nextDb.close()`. **Point 1, second half.** The overtaken branch (:335-339) comes after this, so
   it inherits the same freed blocks.
5. :340-342 the swap: `running.swapping`; `checkpointTruncate(handle.db)` (busy throws → the catch; old index intact);
   `handle.close()`; :344-345 plain `fsp.rm` of `library.sqlite-wal` and `-shm` (normally already gone: the close of
   the last connection deletes them); :350 `oldFh = openToOverwrite(dest)` (R874 2); :351 the `renameFails` seam;
   :352 `renameWithRetry`; :353-359 `handle.reopen()` then `overwriteAndClose(replaced)`.
6. Catch (:368-403): the pass's `-wal`/`-shm` are opened (`openToOverwrite`) BEFORE `nextDb.close()` and overwritten
   through the handles after it (R874 1); `shredIndexFiles(tmp)`; **:386 `await oldFh?.close()`** (the handle opened
   for the replaced index when the rename failed; no test notices if this line goes: **point 4a**); reopen if closed.
   :381 `stoppedByDestruction` requires `!opts.signal?.aborted`; :402 a close's own reason is thrown when both
   happened (**point 4b**: pinned only through `rebuildIndexIfNeeded`, not at the level of one pass).

### 1.4 Kept-aside copies (`rebuild.ts:155-189`)

`shredIndexCopies(root)` lists `library.sqlite.corrupt-*` and unowned `library.sqlite.rebuild-*` (with -wal, -shm,
-journal); `shredIndexFile(path)` (:176-184): `lstat`; a symbolic link or a regular file goes to `shredPath(path)`;
anything else is left. `fs/shred.ts` `shredPath` (:122-159): bigint `lstat`, then `overwriteFile` →
`openChecked` (:72-89: `O_RDWR|O_NOFOLLOW|O_NONBLOCK`, `fstat` must be a regular file with the same dev and ino),
zeros + fsync, re-`lstat` the same file, `rm`. **Nothing looks at the link count:** a hard link has the same dev and
ino as its other name, so `sameFile` passes. A name `library.sqlite.corrupt-x` that is a hard link to the live
`library.sqlite` would be zeroed through, zeroing the live index; one that is a hard link to a person's own file
outside the library would zero that file (**point 3**; the never-rule "a file of the person's own ... reached
through a link" applies).

### 1.5 The tests that wait the whole bound (point 4c)

A seam that `await`s the destruction while it holds the pass: the destruction's first hook waits for the pass's
discard, which cannot come while the seam waits, so it waits the full 10 s. The five I found by reading (the
builder confirms each by its time):
1. `index/destroyed-text.test.ts:492` "a rebuild running during the destruction keeps its own file; ..." (`beforeComplete` awaits `destroyRaw`).
2. `index/destroyed-text.test.ts:543` "a destruction inside the pass: the pass's file is destroyed (overwritten), never put in place; ..." (same).
3. `index/destroyed-text-files.test.ts:107` "a destruction overtakes the pass, then the pass is aborted ..." (same).
4. `index/destroyed-text-files.test.ts:127` "overtaken, then the pass fails with another error ..." (same).
5. `index/destroyed-text-files.test.ts:319` "the G4 window ..." (`beforeRename` awaits the re-index, which follows the bounded wait).

### 1.6 Facts from SQLite's own rules the design rests on

(From SQLite's documentation and the source of `wal.c`/`pager.c`; the builder confirms each on the bundled version
with the tests in section 4, which measure rather than assume.)
- **Complete checkpoint.** `busy = 0` from `wal_checkpoint(TRUNCATE|RESTART)` means every frame was copied into the
  database file, and with `synchronous = NORMAL` the database file is synced at the end of a completed checkpoint.
- **Busy.** A checkpoint is busy when another connection's read transaction still uses frames of the log, or another
  connection holds the writer lock. A RESTART/TRUNCATE also waits for every reader to read from the database only.
- **Readers.** In WAL mode a connection keeps a SHARED lock on the database file for as long as it has the log open
  (also when idle); a reader that starts after a complete checkpoint reads from the database file only.
- **The -shm file** holds the WAL index only: the header (last frame, frames copied, salts, checksums, read marks) and
  hash tables from page numbers to frame numbers. No page content: never a word.
- **The -wal file has no lock on it**: SQLite's unix VFS locks byte ranges of the database file and of the -shm, never
  of the -wal. Opening and closing a second descriptor on the -wal therefore cannot release a lock SQLite holds
  (POSIX locks are per process and per file: closing ANY descriptor on the database file or on the -shm would drop
  SQLite's locks on it; that is why the design never opens those two while a connection uses them).
- **Leaving WAL mode** (`PRAGMA main.journal_mode = DELETE`) needs the EXCLUSIVE lock on the database file: it fails
  (an error, or the mode stays `wal`) when any other connection is attached, also an idle one; inside an open
  transaction or with an unfinished statement it fails too. When it succeeds, SQLite copies every frame into the
  database, syncs it, and **unlinks** the -wal and the -shm (it does not truncate the -wal first unless
  `persist_wal`/`journal_size_limit` are set: they are not). Then it rewrites bytes 18-19 of page 1 through a small
  rollback-journal transaction (`-journal`, holding the old page 1: the schema page, no text).
- **Entering WAL mode** again rewrites page 1 the same way; the next read of `main` creates a new -wal and -shm
  (new files, new inodes).
- **`journal_size_limit`**: unset (-1) means the log is reused from its start after a checkpoint and never shortened;
  setting it would truncate (free unzeroed blocks) at every reset. **`secure_delete = ON`** zeroes freed content inside
  the database file's pages; it does nothing for the -wal. An unqualified `PRAGMA journal_mode = X` applies to every
  attached schema, the TEMP one included (ignored there, but the design qualifies it with `main.` so nothing depends
  on that).
- **Copy-on-write file systems.** On APFS (the Mac's file system) an overwrite in place writes new blocks and frees the
  old ones with their content: zeroing through a handle does not reach the old blocks there. This is the same limit
  `fs/shred.ts:6-8` states and the certificate already calls the overwrite "best effort". The mend reaches the blocks
  on file systems that overwrite in place (HFS+, ext4, NTFS: the Windows app) and, on every system, makes sure no
  byte of the log is ever left readable by name.

### 1.7 An encrypted project

Its content goes to the connection's TEMP schema only (`db.ts:5-9`, `temp_store = MEMORY`): never into
`library.sqlite` or its -wal. The persistent rows are manifest-level (id, type, folder, year; the folder name may
carry the first author's surname and the date under R32). A rebuild pass writes the same manifest-level rows
(`rebuild.ts:518-537`, `indexSource(..., { protected: true, withTemp: false })`) and reloads the content into memory
after the swap. So the destroyed text of an encrypted project is **not** exposed through the log; the design changes
nothing there and pins it with one test (T13).

---

## 2. THE DESIGN

### 2.1 In words

**One scrub of the log, used at every place the log is emptied.** Instead of `wal_checkpoint(TRUNCATE)` (which frees
the log's blocks with their content), the index's connection first opens the -wal through the FR-851 guarded open
(a second descriptor; the -wal carries no lock, see 1.6), then leaves WAL mode (`PRAGMA main.journal_mode = DELETE`)
and enters it again (`= WAL`) in the same synchronous step, then reads `main` once so the new -wal and -shm exist as
after any open. Leaving WAL mode makes SQLite itself copy every frame into the database, sync it, and **unlink** the
old -wal. Only if the held descriptor's file then has **no name left** (`fstat().nlink === 0`) is it overwritten with
zeros over its whole length (and fsynced) through that descriptor, then closed. An unlinked file that no name
reaches cannot be opened by SQLite or by anyone again, so writing into it can never damage the index or lose a write.
The -shm is never opened (no words in it; opening it could drop SQLite's locks).

**When the switch is refused** (another connection is attached, even idle: an outside tool; or a statement is
open), the scrub falls back to today's `wal_checkpoint(TRUNCATE)`. If that succeeds the words are no longer in any
file (freed blocks only, today's state, and only while an outside program is attached). If that is busy too (an
outside reader inside a read), the scrub is **owed**: the handle keeps one slow timer (30 s, unref'ed) that tries
the scrub again until it succeeds or the handle closes; no timer survives a close.

**Where the scrub runs:** the destruction's last index hook (after three tries, as today; then the owed retry), the
handle's close, every open of the handle (the crash mend of R868 2), and the swap's checkpoint of the live index.
The rebuild pass's own file uses the same idea without the switch back: its -wal is held open, `journal_mode =
DELETE` (which today follows a TRUNCATE) is now the step that empties it, and the held file is zeroed once it has no
name. If that switch is refused the pass fails as "a failed checkpoint aborts the rebuild" says today.

**The hard-link guard:** an index file the app would overwrite (`shredIndexFile`; and, by Q3's recommendation, the
replaced index and a failing pass's -wal/-shm in `openToOverwrite`) is overwritten only when its link count is 1,
checked on the `lstat` and again on the opened handle; above 1, only that name is removed; nothing is written.

**The test seam for the five slow tests:** `rebuildSeams.discardWaitMs` (honoured only when NODE_ENV is "test", R47)
replaces the 10-second bound in `rebuildDiscardsSettled` when no explicit bound is passed. The five tests set it to
100 ms; the test that pins the bound itself does not.

Nothing here is a library mutation: the index is the rebuildable cache, as the checkpoint of R868 was. No change to
any library file, the change log, the audit log or the certificate; no new sentence; no new log line (the library
has none).

### 2.2 File by file

**`packages/library/src/fs/shred.ts`** (a synchronous sibling of the one guarded open; FR-851's rules kept)
- `export function openForOverwriteSync(path: string, seen: FileId): number` — order: the seam `shredSeams.failFor`
  (throws, as the async one); `fs.openSync(path, OVERWRITE_FLAGS)` (ELOOP → `NotTheCheckedFile("link")`);
  `fs.fstatSync(fd, { bigint: true })`; not a regular file or not `sameFile` → `closeSync`, throw
  `NotTheCheckedFile("other")`; return the descriptor.
- `export function overwriteThroughSync(fd: number): void` — `fstatSync(fd).size`; zeros in 1 MB chunks with
  `writeSync(fd, zeros, 0, n, off)`; `fsyncSync(fd)`. Does not close.
- `openChecked` (async) gains no behaviour; `shredPath` gains an option (Q3): `shredPath(path, expect?, opts?: {
  soleLink?: true })`. With `soleLink`: after the first `lstat`, a regular file with `nlink > 1n` → `fsp.rm(path,
  { force: true })` and return (only the name; nothing opened). In `overwriteFile`, with `soleLink`, the opened
  handle's bigint `fstat` must show `nlink === 1n`, else close it, nothing written, and remove the name only. Every
  other caller of `shredPath` (stray copies, the txn's shred list, sweeps) passes no option: unchanged (R906 6 stays
  as ruled for them).

**`packages/library/src/index/db.ts`**
- `export type LogScrub = "scrubbed" | "emptied" | "busy";` — `scrubbed`: the log was unlinked and its file zeroed
  (or there was no log file to zero); `emptied`: the switch was refused, TRUNCATE succeeded (freed blocks only);
  `busy`: neither (the words can still be in the -wal file).
- `export function scrubLog(db: IndexDb, walPath: string): LogScrub` — synchronous throughout, in this order:
  1. `!db.open` or `db.inTransaction` → `"busy"`.
  2. Hold the log: on Windows nothing is held (the Windows half waits); else `lstatSync(walPath, { bigint: true })`
     (absent → nothing held); a regular file → `openForOverwriteSync(walPath, st)`; any failure → nothing held.
  3. `try { db.pragma("main.journal_mode = DELETE") } catch {}`; `mode = db.pragma("main.journal_mode", { simple: true })`.
  4. `mode !== "delete"` → close the held descriptor (nothing written); go to 8.
  5. `try { db.pragma("main.journal_mode = WAL") } catch {}`; read the mode again; then `db.prepare("SELECT 1 FROM
     meta LIMIT 1").get()` (inside a try) so the new -wal and -shm exist as after an open. If the mode is not `wal`
     the caller learns it through `walOwed` (below; step 5 sets it on the handle via the return of a small record:
     the function returns `{ scrub: LogScrub; walRestored: boolean }`, written here as `LogScrub` for short).
  6. Held: `fstatSync(fd, { bigint: true }).nlink === 0n` → `overwriteThroughSync(fd)` inside a try (a failure:
     the file stays unlinked, freed with its bytes: today's state). `nlink > 0n` (SQLite did not unlink it, or a
     second name reaches it): nothing written. `closeSync(fd)` in a `finally`.
  7. Return `"scrubbed"` if the held file was zeroed or nothing was held because no -wal existed; if a held file
     still had a name, go to 8 (the log may still hold frames under that name: TRUNCATE it).
  8. Fallback: `try { checkpointTruncate(db); return "emptied" } catch { return "busy" }`.
- `checkpointTruncate` stays (fallback, and `move.ts:871` unchanged). `checkpointTruncateRetrying` goes (its one
  caller moves to the handle).
- `openIndexAt(path)`: steps unchanged up to `TEMP_SQL`; the open-time `checkpointTruncate` (:97-104) becomes
  `scrubLog(db, path + "-wal")`, its result returned through an internal `openIndexScrubbed(path): { db; scrub }`;
  `openIndexAt(path)` keeps its signature and returns `.db` (the rebuild's `tmp` open: a new file, nothing to
  scrub). The existing `journal_mode = WAL` at :87 becomes `main.journal_mode = WAL`.
- `IndexHandle`:
  - `constructor(readonly root: string, opts: { scrubRetryMs?: number } = {})` — default `SCRUB_RETRY_MS = 30_000`
    (exported). Opens with `openIndexScrubbed`; a `"busy"` scrub or `walRestored === false` → `this.owe()`.
  - private `owed = false`, `walOwed = false`, `retry?: ReturnType<typeof setTimeout>`.
  - `scrubLog(): LogScrub` — `scrubLog(this.conn, join(this.root, INDEX_FILE) + "-wal")`; sets `walOwed` from
    `walRestored`; a non-busy result with the WAL restored clears `owed`. Does not schedule.
  - `owe(): void` — `owed = true`; if the connection is open and no timer is pending, `retry = setTimeout(tick,
    scrubRetryMs)` and `retry.unref()`. Never more than one timer.
  - private `tick()`: `retry = undefined`; connection closed → return (nothing rescheduled); `walOwed` → try
    `main.journal_mode = WAL` again; then `this.scrubLog()`; still busy or WAL not restored → `owe()` again.
  - `close()`: FIRST `clearTimeout(retry)`, `retry = undefined`; if open: `this.scrubLog()` (any result; busy is left
    to the next open as today); `conn.close()`. A tick that was already running cannot exist (all synchronous).
  - `reopen()`: `close()`, then `openIndexScrubbed`; if `owed` was set before and the new scrub is busy, or the WAL
    could not be restored → `owe()`. (The swap's own scrub normally clears `owed` first.)
  - getter `retryPending: boolean` (tests).
- Test seam (R47, NODE_ENV "test" only): `export const indexSeams: { betweenSwitches?: () => void }`, called between
  steps 3 and 5 of `scrubLog` (a test opens an outside reader there to refuse the switch back).

**`packages/library/src/index/sink.ts`** (`checkpointLog`, :187-189)
- `for (let i = 0; ; i++) { const r = handle.isOpen ? handle.scrubLog() : "busy"; if (r !== "busy") return; if (i + 1
  >= 3) { handle.owe(); return; } await sleep(200); }` — the same three tries and 200 ms waits the existing tests
  pin (`waits` `[200]`, `[200, 200]`). A closed handle (mid-swap) counts as busy; `owe()` on a closed handle starts no
  timer (the reopen's open scrub covers it). Never throws (R868 1 a).

**`packages/library/src/index/rebuild.ts`**
- `rebuildSeams.discardWaitMs?: number`; `rebuildDiscardsSettled(passes, ms?)`: `ms ?? (process.env.NODE_ENV ===
  "test" && rebuildSeams.discardWaitMs !== undefined ? rebuildSeams.discardWaitMs : REBUILD_DISCARD_WAIT_MS)`.
  `destroy.ts:168` unchanged.
- `shredIndexFile(path)` (:176-184): `shredPath(path, undefined, { soleLink: true })` for a regular file; a symbolic
  link as today (`shredPath` removes it as itself).
- `openToOverwrite(path)` (:219-228), by Q3: after the guarded open, `fh.stat({ bigint: true }).nlink !== 1n` → close
  it, return `undefined` (not overwritten; "as before" for that file).
- New private `async function emptyPassLog(db: IndexDb, base: string): Promise<void>` — the pass's final step, in
  order: `side = await openToOverwrite(base + "-wal")`; then synchronously `try { db.pragma("main.journal_mode =
  DELETE") } catch {}` and read the mode; in a `try/finally` that always closes `side` when it was not handed to
  `overwriteAndClose`: mode not `delete` → throw `new Error("index checkpoint failed: the database is busy")`
  (the existing words of `checkpointTruncate`; the catch then discards the pass); else `side` with `(await
  side.stat({ bigint: true })).nlink === 0n` → `overwriteAndClose(side)`; any other `side` → closed, nothing written.
- `rebuildOnce`: :325-326 (`checkpointTruncate(nextDb)`; `journal_mode = DELETE`) become `await
  emptyPassLog(nextDb, tmp)`; :327 `nextDb.close()` unchanged. The overtaken branch (:335) now finds a zeroed,
  unlinked log; nothing else changes there.
- The swap, :341: `if (handle.isOpen && handle.scrubLog() === "busy") throw new Error("index checkpoint failed: the
  database is busy")` (as today: a failure aborts with the old index intact); :342 `handle.close()` (which scrubs an
  empty log again: cheap). :344-345, :350-359 unchanged.
- `RunningPass`, `markRebuildsOvertaken`, `rebuildSwapsSettled`, the catch (:368-409): unchanged.

**`packages/library/src/repo/destroy.ts`, `repo/state.ts`, `repo/mutate.ts`, `apps/library-service`:** unchanged.
The hook order (:206-209, `maybeCrash("before-index-checkpoint")` then `checkpointLog`) stays; the service's
`openIndexChecked` → `new IndexHandle(root)` gets the default retry interval; `closeLibrary`'s `beforeRelease`
closes the handle (clearing the timer) before the library's lock goes, as R247 c rules.

---

## 3. WHAT EACH BAD MOMENT DOES

### 3.1 Crash points inside one scrub of the live index (what the next open finds)

| Crash between | On disk | Next open |
|---|---|---|
| start and the held open | as before the scrub | WAL recovered by SQLite; the open's scrub zeroes and unlinks it |
| held open and the switch | same | same (the descriptor died with the process) |
| during the switch's copy of frames | -wal still named, db partly updated | SQLite's own recovery replays the log; the open scrubs it |
| copy and sync done, before the unlink | -wal named, db complete | recovery replays frames identical to the db; the open scrubs |
| unlink done, before page 1 says "rollback" | no -wal; page 1 says WAL | opens in WAL mode with a new log; every committed write is in the db (synced before the unlink); the old log's blocks are freed unzeroed (today's state, bounded to this crash) |
| during page 1's rollback transaction (either direction) | a hot `-journal` (page 1 only) | rolled back by SQLite; `openIndexAt` sets WAL; the journal's blocks hold the schema page only |
| between the two switches | db in rollback mode | `openIndexAt` sets `main.journal_mode = WAL` |
| during the zeroing | an unlinked, partly zeroed inode | nothing can name it; freed at the crash (bounded) |
| after zeroing, before the close of the descriptor | nothing | nothing |

No point loses a committed write: every write is either in a log that still has its name (SQLite recovers it) or was
copied and synced into the database before the log's name was removed. No point can make SQLite read a zeroed page:
the only file ever written is one that no name reaches (checked by `nlink === 0` on the descriptor itself).

### 3.2 Crash points of the pass's final step

| Crash between | Next open / next rebuild |
|---|---|
| side open and the switch | `tmp`, `tmp-wal`, `tmp-shm` are leftovers: the next rebuild's start (:278-281) or the next destruction (`shredIndexCopies`) overwrites and removes them (`soleLink`) |
| switch done, before the zeroing | leftovers `tmp` (+ maybe `tmp-journal`): same; the unlinked log's blocks freed unzeroed (bounded) |
| zeroing done, before `nextDb.close()` | `tmp` leftover: same |
| after the close, anywhere up to the rename | as today (R874): leftovers overwritten at the next start; the old index intact and still marked, so the open rebuilds |

### 3.3 Other bad moments

- **An outside program attached, idle** (holds SHARED): the switch is refused; TRUNCATE succeeds → `"emptied"`: no
  word in any file; the freed blocks keep them (only while an outside program is attached; known and bounded; no
  timer). When it detaches, the log is scrubbed at the next destruction, close or open, but the freed blocks of the
  earlier truncation are out of reach (stated, not mended).
- **An outside reader inside a read** (the case of point 2): three tries `busy`, then `owe()`: one 30-second timer,
  unref'ed, until the scrub succeeds (switch, else TRUNCATE) or the handle closes. The destruction returns at once,
  as today, with its certificate unchanged (R868 1 a: a checkpoint failure never fails a destruction).
- **The reader never ends:** the timer keeps trying every 30 s for the life of the handle; each try costs one failed
  lock (≤ the 1 s busy time-out, on the main thread, as today's close). The close clears it; the close's own scrub
  is busy too and leaves it to the next open (as today).
- **An outside reader arriving between the two switches** (the `betweenSwitches` seam reproduces it): the switch back
  to WAL is refused; the connection works in rollback mode (writes are durable; each journal is unlinked unzeroed but
  holds only pages as they were after the destruction); `walOwed` → `owe()`; the tick restores WAL first, then scrubs.
  The next open sets WAL in any case.
- **An outside writer** (interference): it can only write while attached, so it holds SHARED and the switch is
  refused; the fallback TRUNCATE is SQLite's own operation. The design never writes into a log that has a name, so an
  outside writer's frames are never zeroed (the RESTART-then-zero idea was rejected for exactly this: Q1).
- **A hard link to the live `library.sqlite-wal`** (made by hand): after the switch the inode keeps that name
  (`nlink === 1`): nothing written; the second name keeps its bytes (the person's own doing); the live index is
  untouched (SQLite has a new log).
- **A lock (an encrypted project)** in the middle: impossible inside a scrub (synchronous). Between hooks it purges the
  project's TEMP rows as today (`purgeProject`); the scrub touches `main` only (`main.journal_mode`) and the TEMP schema
  survives (T13). A lock neither starts nor stops the retry: the log never held that project's text (1.7). Nothing of
  a locked project is in the clear because of this mend, and the lock's own rule (work folders removed synchronously,
  places held) is not touched: the scrub creates no work folder.
- **A destruction arriving before** a pending retry tick: its own hook scrubs (the tick then finds nothing owed or
  scrubs an empty log). **During** a tick: impossible (synchronous). **After**: idempotent.
- **Two destructions at once:** the write queue runs their hooks one after the other; each scrub is synchronous.
- **A rebuild swap between two of the destruction's hooks:** the swap's own scrub (busy aborts the swap with the old
  index intact) and close scrub the old connection; the reopen's open scrub scrubs the new one; the destruction's
  `checkpointLog` meets a closed handle as `busy` and tries again 200 ms later on the reopened one.
- **A pass whose final switch is refused** (an outside program opened `library.sqlite.rebuild-<id>`): the pass throws
  "index checkpoint failed: the database is busy"; the catch (R874 1) holds its -wal and -shm, closes, overwrites,
  `shredIndexFiles(tmp)`; the old index stays (marked); `rebuildIndexIfNeeded` rejects as for any failed pass.
- **A full disk:** zeroing in place allocates nothing on a file system that overwrites in place; on APFS a write can
  fail with ENOSPC: caught, the unlinked inode is freed with its bytes (today's state). The page-1 rewrite can fail:
  the mode read-back decides (`delete` stays → `walOwed`, retried; `wal` with the log already closed → SQLite
  reopens a log at the next read, nothing lost because the copy was complete before the unlink).
- **A file that cannot be overwritten** (EACCES, EIO, the `failFor` seam): nothing held → the switch still empties the
  log (freed blocks, today's state); the result is `"scrubbed"` only if a held file was zeroed or no log existed —
  with nothing held and a log present it is `"emptied"`.
- **A statement left open / a transaction:** `"busy"` → TRUNCATE also refuses inside a transaction → owed.
- **A worker that dies or never answers:** not on this path (the scrub involves no worker).
- **Restart with work half done:** every open scrubs (3.1); leftovers of a pass are handled at the next start or
  destruction (3.2); an owed retry is not remembered across a restart, and needs not be: the open scrubs.
- **Two handles on one library in one process** (tests only; production has one): each holds SHARED, so the switch is
  refused for both and the fallback is today's TRUNCATE.
- **Event-loop time:** the scrub is synchronous, including the zeroing; the log is normally at most about 4 MB
  (the auto-checkpoint at 1,000 pages); a larger log (checkpoints held off by an outside reader) takes longer (Q8).

---

## 4. TESTS FIRST

New file `packages/library/src/index/fr833-index-log.test.ts` (plain project unless said; the helpers of
`destroyed-text-files.test.ts`: `makeKit`, `setUp(word)`, `destroy`, `found`). "Held handle" = `fs.openSync(path,
"r")` taken by the test (on the -wal only, never on the database or the -shm while a connection uses them; closed in
`afterEach` after every connection is closed). "Reads zeros" = `fstatSync(fd).size > 0` and every byte read through
`fd` over that size is 0.

| # | Name | Asserts | Catches the removal of |
|---|---|---|---|
| T1 | a destruction zeroes the log it empties | before: the held `-wal` handle contains the word; after `destroy` returns: the held handle reads zeros (size > 0); `main.journal_mode` is `wal`; `library.sqlite-wal` and `-shm` exist again; `integrity_check` ok; the live word found; `indexErrors` empty | `overwriteThroughSync` in step 6; the switch (replaced by TRUNCATE the held handle has size 0: the `size > 0` part fails) |
| T2 | no write is lost across scrubs | 200 rows written through the sink, a `handle.scrubLog()` after every tenth; then close, reopen: every row there; `integrity_check` ok; mode `wal` | the switch back (step 5) and the `main.` read |
| T3 | a second name on the live log is never written | a hard link to `library.sqlite-wal` taken outside the library before a destruction: after it returns the link's bytes equal those before; the index sound, mode `wal` | the `nlink === 0n` check in step 6 |
| T4 | an idle outside connection: refused switch, TRUNCATE fallback | an outside `Database` opened and left idle; destroy; no byte of `library.sqlite*` holds the word; `handle.retryPending` false; result recorded `"emptied"` (via `handle.scrubLog()` after) | step 8 (without it the word stays in the -wal file) |
| T5 | busy throughout, then the background retry scrubs without any further destruction, close or open | `new IndexHandle(root, { scrubRetryMs: 30 })`; an outside reader in a read; destroy: `waits` `[200, 200]`, `retryPending` true, the word still in the -wal file; the reader commits AND closes; after the next tick: the held handle reads zeros, `retryPending` false, no file holds the word | `owe()` in `checkpointLog`; the tick |
| T6 | the retry stops at close | fake timers; owed as in T5; `handle.close()`: `vi.getTimerCount()` 0, `retryPending` false; advancing 10 intervals runs nothing (a spy on `scrubLog` not called) | the `clearTimeout` in `close()`; the open check in `tick` |
| T7 | one timer, slow interval, until it succeeds | fake timers; reader held across two intervals: after each, exactly one timer pending, `scrubLog` called once per interval and never sooner than `scrubRetryMs`; after the reader ends, the third succeeds and no timer remains | "never more than one timer"; rescheduling on busy |
| T8 | a crash before the destruction's scrub: the next open scrubs | as the existing crash test (`destroyed-text.test.ts:426`) with a held handle on the written-back `-wal`: after `openIndexChecked`, the held handle reads zeros; no file holds the word; search finds the live word | the open's `scrubLog` (replaced by TRUNCATE: size 0) |
| T9 | the pass's own log is zeroed at its final step | `beforeComplete` holds `tmp-wal` (where the pass wrote the word): when the rebuild returns, the handle reads zeros; same with a destruction overtaking at `beforeRename` (the pass ends overtaken) | `emptyPassLog`'s zeroing; the removed TRUNCATE (else size 0) |
| T10 | a pass whose final switch is refused fails cleanly | `beforeComplete` opens an outside connection on `tmp`; the rebuild rejects "index checkpoint failed: the database is busy"; no `library.sqlite.rebuild-*` left; old index finds the word; every handle `emptyPassLog` opened is closed (`fd === -1`, captured by the `vi.mock` wrapper of G1) | the `finally` that closes `side` |
| T11 | the close zeroes the log | held `-wal`; `handle.close()`; reads zeros | `scrubLog` in `close()` |
| T12 | the swap's scrub busy aborts the swap with the old index intact | an outside reader in a read at `beforeRename`; `rebuildIndex` rejects; old index works and is marked | the busy throw at :341 |
| T13 | the TEMP schema survives a scrub; an encrypted project's text never reaches the log | an unlocked encrypted project's word: in no byte of `library.sqlite*`; a plain destruction (scrub) in between; the encrypted word still found by search | `main.` (an unqualified switch touching TEMP); pins 1.7 |
| T14 | a reader between the two switches: WAL restored by the retry | `indexSeams.betweenSwitches` opens an outside reader in a read; after the destruction `main.journal_mode` is `delete`, `retryPending` true; reader ends; after a tick: `wal`, the live word found | `walOwed` and its restore in `tick` |

Hard-link guard (point 3), same file:

| # | Name | Asserts | Catches |
|---|---|---|---|
| H1 | a kept-aside name that is a hard link to the live index is removed, never written | `link(library.sqlite, library.sqlite.corrupt-x)`; destroy: the name is gone; `integrity_check` ok; live word found; the live file's bytes before and after differ only by the destruction's own change (the word gone; never all zeros) | `soleLink` lstat check |
| H2 | a rebuild-leftover name hard-linked to a person's file outside: name removed, file kept | outside file's bytes unchanged after a destruction and after a rebuild's start | the same, through `shredIndexFiles` |
| H3 | a link made between the lstat and the open is caught on the handle | `vi.mock("node:fs/promises")` hook after the `lstat` makes the link; nothing written | the `fstat` nlink check in `overwriteFile` |
| H4 | (Q3) the replaced index with a second name is not zeroed; the rebuild succeeds | `link(library.sqlite, outside)` before a forced rebuild: outside keeps its bytes; new index in place | `openToOverwrite`'s nlink check |

Test gaps (point 4):

| # | Name | Asserts | Catches |
|---|---|---|---|
| G1 | a failed rename leaves no handle on the old index open | `vi.mock("../fs/shred.js")` wraps `openForOverwrite` to capture each handle; `rebuildSeams.renameFails = () => true`; after the rejection every captured handle on `library.sqlite` has `fd === -1` | `rebuild.ts:386` |
| G2 | one pass: a close wins over a destruction's stop, in both orders | `rebuildIndex(handle, ring, lib, undefined, { signal: ac.signal, beforeComplete })`, the seam calls `markRebuildsOvertaken(root)` then `ac.abort(reason)` (and, second case, the other order): `rejects.toBe(reason)`; no pass file left; old index found | `!opts.signal?.aborted` at :381; the throw at :402 |
| G3 | the bound's seam works in tests only | `rebuildDiscardsSettled([never])` with `discardWaitMs = 50` resolves within 1 s; with `NODE_ENV` set to "production" for the call and fake timers, still pending at 9,999 ms, resolved at 10,000 | the NODE_ENV guard; the seam's use |

The five slow tests (1.5) set `rebuildSeams.discardWaitMs = 100` at their start; their assertions are unchanged.
`destroyed-text.test.ts` gains the `rebuildSeams` clean-up in its `afterEach` (the other two files have it). The bound
test (`destroyed-text-overtaken.test.ts:277`) does not set it and still asserts `10_000`.

Observation change forced by point 3 (the assertions keep their meaning: "overwritten, not merely removed"): tests
that see an overwrite through a hard link to a file that `shredIndexFile` (or, by Q3, `openToOverwrite`) now refuses
to write switch to a held read handle taken at the same moment (`fs.openSync(p, "r")`, read through the descriptor
after the call, closed only after the pass and the handle are closed): `destroyed-text.test.ts:446-490` (corrupt
copy) and :543 (pass file); `destroyed-text-files.test.ts` :107, :127, :144, :163, :272, :374 (`linkOut` becomes
`holdOpen`), and by Q3 :176, :189, :227; `destroyed-text-overtaken.test.ts:277` (bound test's links). The helper
`allZeros(paths)` becomes `allZeros(fds)` with the same checks.

Mutations a reviewer should try (each alone): step 6 without `nlink` check (T3); step 8 removed (T4); `owe()` removed
(T5); `clearTimeout` removed (T6); the open's scrub back to TRUNCATE (T8); `emptyPassLog` back to TRUNCATE (T9); the
`finally` in `emptyPassLog` removed (T10); `main.` removed (T13 may not catch: SQLite ignores the switch for TEMP;
then it is an equivalent mutation, recorded as such); `soleLink` removed (H1, H2); :386 removed (G1); `!opts.signal?.aborted`
removed (G2).

---

## 5. WHAT DOES NOT CHANGE

- A destruction never fails because of the index's log (R868 1 a): `destroyed-text.test.ts:386` ("busy once": waits
  `[200]`), :406 ("busy throughout": waits `[200, 200]`, owed made at close), `destroyed-text-files.test.ts:408`
  (awaited, retry on a later turn) stay green unedited: with an outside connection still attached after its read
  ends, the switch is refused and the TRUNCATE fallback empties the log exactly as today.
- No byte of `library.sqlite`, `-wal` or `-shm` holds the word when the destruction returns: `destroyed-text.test.ts:187`, and every `rawIndexBytes` check.
- The file names after a destruction (`destroyed-text.test.ts:479`: `library.sqlite`, `-shm`, `-wal`, `.backup`): kept
  by the read of `main` after the switch back.
- R871/R880 order (mark at commit, bounded wait, swap waits, overtaken ends): every test of `destroyed-text-overtaken.test.ts`; `REBUILD_DISCARD_WAIT_MS` stays 10 s in production (:277-324).
- A close still rejects a pass with its own reason (`destroyed-text-overtaken.test.ts:134`).
- Symbolic links and folders named like copies (`destroyed-text-overtaken.test.ts:355`, `destroyed-text-files.test.ts:272`); near names left alone (:287).
- The swap's search window (R878 2, `destroyed-text-files.test.ts:227`): only "The database connection is not open".
- `move.ts:871` checkpoint before a move and `move.test.ts:486`: unchanged.
- Words: none added, none changed. The certificate, the audit entry and the change log are not touched (R868 4).
- R30: TEMP schema content only in memory (`index.test.ts` R30 tests; T13).

---

## 6. OPEN QUESTIONS

**Q1. How to overwrite the live log.**
(a) Leave WAL mode and enter it again with the old log held open, zero it once it has no name (this design).
(b) `wal_checkpoint(RESTART)`, then zero the named -wal under a `BEGIN IMMEDIATE`, checking `PRAGMA data_version`,
then TRUNCATE. Rejected: it writes into a log that still has its name, and relies on SQLite state that SQL cannot read
(frames copied versus frames written); an outside writer slipping in between can have its committed frames zeroed,
and readers would then read zeroed pages: silent damage. A crash mid-zeroing needs header-first ordering to avoid
SQLite recovering stale frames.
(c) Close and reopen the connection with the log held (the R874 1 pattern). Sound for the file, but the reopen loses
the TEMP schema: every unlocked encrypted project must be reloaded, with a window in which search misses them.
**Recommend (a).**

**Q2. The Mac's APFS.** The zeroing does not reach old blocks on a copy-on-write file system (1.6).
(a) Build as designed (consistent with `shredPath`'s best effort; real on HFS+, ext4 and the coming Windows app).
(b) Defer with FR-833's Windows half. **Recommend (a)**; the certificate's existing "best effort" covers it.

**Q3. Where the link-count rule applies.**
(a) Kept-aside copies and pass files only (`shredIndexFile`), as listed.
(b) Also `openToOverwrite` (the index a swap replaces, a failing pass's -wal/-shm): a second name made by hand
(a person's own `ln` "backup") is never zeroed; three more R874 2 tests change their observation.
(c) Also every `shredPath` (R906 6's class): reopens a ruled point and costs many tests their method.
**Recommend (b).**

**Q4. The retry interval.** (a) 30 s; (b) 60 s; (c) 5 s. **Recommend (a)**: one failed lock attempt per 30 s while an
outside program reads.

**Q5. Close and open scrub too** (not named in the list): without it, words written in a session are freed unzeroed at
every close and later destroyed. (a) Yes (one function, this design); (b) only the two named places.
**Recommend (a).**

**Q6. Plain removals found next to this path**, not in this round's points: `openIndexChecked` removes `-wal`/`-shm`
plainly when the index is missing or unreadable (`rebuild.ts:629`, `:644`; the unreadable index's log can hold text);
the swap's `fsp.rm` of `-wal`/`-shm` (`:344-345`, normally a no-op). (a) List as a new entry (FULL process);
(b) fold into this branch (`shredIndexFile` with `soleLink` for both). **Recommend (a)**, unless the coordinator
prefers the two lines now; then (b).

**Q7. The observation change in existing tests** (section 4: hard links become held read handles). (a) Accept: the
assertions keep their meaning. (b) Keep links and exempt the tests' links (impossible to tell apart from a hand-made
one). **Recommend (a).**

**Q8. Synchronous zeroing on the main thread.** (a) Accept (normally ≤ 4 MB). (b) Split: the switch synchronous, the
zeroing of the unlinked file awaited afterwards (safe, since no name reaches it), with the close keeping the
synchronous form. **Recommend (a)** now; (b) if a measurement shows more than about 50 ms on a large library.

No new sentence is needed; none is designed.
