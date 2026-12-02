# Round 23, batch L — the library's lock when two computers' clocks differ (FR-815; Ruling R817)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-4`, branch `r23-l-lock` (from 4fd348d). You are the implementer.

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r23-common.md` (it sends you to two older common briefs: read all three; they bind you).
2. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R23-t-report.md`, "Part D" and "NEEDS A RULING" 2: the finding, by reading.
3. `packages/library/src/lock.ts` IN FULL (193 lines), then every caller: `packages/library/src/library.ts` about :316 to :395, `packages/library/src/move.ts` about :1358 and :1693 to :1700, `apps/library-service/src/routes/zotero-sync.ts` about :514.
4. How the engine names and sweeps its own temporary files: `packages/library/src/fs/atomic.ts` (`writeFileAtomic`), `packages/library/src/tmp-registry.ts`, and the sweep of leftovers at a library's opening (search for where leftover temporary files of the library's root are removed).

## The fault
A library can be kept on a network share or an external disk and opened from two computers. One at a time is enforced by `<library>/.lock`: the holder writes `heartbeatAt` (ITS clock) into the file every 30 s; an opener calls the lock stale when `its own clock − heartbeatAt > 120 s` (`isStale`). If the holder's clock is BEHIND the opener's by more than 120 s, a LIVE holder's lock looks stale: the opener takes it over, and until the holder's next heartbeat notices (up to 30 s) two programs write one library. Nothing has to go wrong but a clock.

## The coordinator's ruling
1. **A lock of ANOTHER device is stale by time only when BOTH hold:**
   (a) today's test: `heartbeatAt` cannot be read as a time, or this computer's clock minus `heartbeatAt` is more than `STALE_MS`; AND
   (b) by the file system's OWN clock the lock file has not been written for more than `STALE_MS`: the modification time of a file this opener has JUST written in the library's folder, minus the lock file's modification time. Both times are then stamped by one clock (the file server's, or the disk's host), and the difference between the two computers' clocks cancels out. A live holder rewrites the lock every 30 s, so by (b) its lock is never older than that.
   **Where (b) cannot be measured** (the probe cannot be made or read, or a time is missing or not a number), (a) alone decides, exactly as today. (b) can only make the opener MORE careful, never less: prove that with a test per case.
2. **Unchanged:** a lock of this host whose process is dead is stale at once (no probe); our own lock; an absent or corrupt lock; the settle after a take-over; the heartbeat and `onLost`; every sentence; `LockInfo`'s shape and the lock file's format.
3. **`peekLock` stays a pure read: it writes nothing and keeps today's rule.** Under a clock difference it can therefore say "not held" for a lock that `acquireLock` then rightly refuses. Say so in its comment, and check EVERY caller of `peekLock`: none may treat "not held" as leave to write or delete without then going through `acquireLock` (a table in your report: caller, what it does on "not held", whether `acquireLock` follows). If one does, that is a finding for NEEDS A RULING, not something to mend here.
4. **The probe** is made only when there IS a lock of another device that (a) calls stale — an ordinary open (no lock, our own lock, a live lock by (a)) writes nothing new. It is made, read and removed inside `acquireLock`, before the decision; it is removed on every path, also when reading it throws. Its name follows the engine's existing convention for temporary files in the library's root, so that (i) a library with a leftover probe still opens, and (ii) the existing sweep of leftovers removes one whose maker died. Do not invent a second convention: find the existing one and prove both points with tests. If `writeFileAtomic`'s own temporary file for the new lock can serve as the probe (made and read BEFORE the decision, renamed into place only when the lock is stale, removed otherwise) without changing `writeFileAtomic` for its other callers, that is preferred, because then no extra file exists at all: choose the smaller change and say why.
5. **If the probe cannot be written for a reason in `NOT_WRITABLE_CODES`**, the lock could not have been written either: let what happens today for a lock that cannot be written happen (find it and test that it is unchanged).
6. **The holder's clock AHEAD** (its heartbeat looks dated in the future; a holder that died is kept for the difference plus 120 s): NOT changed. Only a longer wait. Say it in the comment on `isStale`.
7. **Tests that fabricate a lock.** These files write or read a lock: `packages/library/src/library.test.ts`, `e2e/reader.spec.ts`, and in `apps/library-service/src/`: `documents-route`, `find-routes`, `library-back`, `look-up-again`, `open-library`, `recovery-code`, `server`, `source-availability`, `sources-list-pdf`, `watched-folders-routes`, `your-library-routes`, `zotero-sync-routes`, `zotero-sync-scheduler` (`.test.ts`). A test that fabricates a STALE lock of another device by its content alone now meets a lock file that is fresh by the file system's clock, and the take-over it expects no longer happens. For each such test: the fabricated file is also given an old modification time (`utimes`), which is what a holder that really died leaves behind. A test that fabricates a LIVE lock needs no change. List every file: "fabricates stale / live / reads only", and what you changed. No test is loosened.
8. **Tests, each SEEN FAILING first** (in `packages/library/src/lock.test.ts` or beside the existing lock tests):
   - a LIVE holder on another host whose clock is 10 minutes behind (`heartbeatAt` = the opener's clock − 10 min; the lock file fresh): `acquireLock` gives `{ acquired: false, holder }`, the lock file is byte for byte as it was, and no probe is left;
   - a holder on another host that died (`heartbeatAt` old AND the file's time old): taken over as today;
   - (b) cannot be measured (make the probe's read fail through whatever the code offers; if nothing offers it, a small optional seam on `Deps` with the real default, used nowhere else): (a) alone decides — taken over;
   - the same host with a dead process: at once, and NO probe was written (watch the directory);
   - no lock, and our own lock: no probe written;
   - the probe is gone after every path, including a throw between making and reading it;
   - a library that holds a leftover probe opens, and the sweep removes it;
   - the existing tests at exactly 120 s and at 121 s (`library.test.ts` about :214 and :222): say what you had to change and why.
9. **The limit:** about 60 changed product lines. If it needs more, or if the file's time cannot be trusted for a reason you can show (a file system in the test environment that does not behave as described), stop and report under NEEDS A RULING.

## What must not change
The lock file's format; any sentence; `peekLock`'s purity; `startHeartbeat`; `.github/`; any Vitest configuration. No new dependency.

## Runs (foreground, one at a time, `nice -n 10`)
The lock's and the library's test files; every test file of point 7 that you changed, and of the service's list at least `open-library`, `library-back`, `server` and `your-library-routes` whether changed or not; `packages/library/src/move*.test.ts` files that take the lock (find them); the typecheck of `@ao/library` and `@ao/library-service`. The e2e file (`e2e/reader.spec.ts`) you read and, if it fabricates a stale lock, change; you do not run the e2e suite (say so): the coordinator's full verification runs it.

## Report and final message
Write `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R23-l-report.md`: what you built with file:line; the probe (which file, its name, why it is swept and harmless); the table of `peekLock`'s callers; the table of the lock-fabricating test files; each test and that it failed first; what you could not show (the behaviour of a real file server's clock is not testable here: say exactly what the tests stand in for); NEEDS A RULING; the runs with counts. Commit on `r23-l-lock` with the trailers from your dispatch; do not push. Final message: at most 180 words.
