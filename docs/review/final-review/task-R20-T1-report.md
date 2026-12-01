# R20 T1: the engine knows the wait and can end it (FR-783)

**Status:** DONE. Branch `r20-t1-wait-engine`, worktree `.claude/worktrees/kg-3b`, head **54ff054** (one commit on ed9d4b6, not pushed).
Commit: `feat(library): know when a change waits on a silent source, and end that wait on request (FR-783)`.

I did not merge `claude/pdf-reader-highlights`, although step 1 of `impl-common-reader.md` says to. The dispatch fixed my base at ed9d4b6, and that step belongs to the reader plan.

## What was built (paths under `packages/library/src/`)

### `fs/source-stop.ts`
- **`SourceWaitStoppedError`** (:51): name "SourceWaitStoppedError", message "Waiting for a file was stopped."
- **`WaitClock`** (an interface extending `SourceClock` with `now()`), and **`sourceTest.waitClock`**, which is honoured only when `NODE_ENV=test`.
- **The real wait clock** (:97) uses `performance.now()` with unref'd timers, as ruling 2 requires. `Date.now()` is not used anywhere.
- **`SourceWaitHandle`** has `answered()` and `end(givenUp)` as the plan gives them, plus **`writing(on)`**, which ruling 3 adds.
- **`SourceWaitReport`** and **`withSourceWaitReport`** (:139), which uses AsyncLocalStorage.
- **`stallWatch(stop, onStall, path?)`** (:167):
  - It always keeps the time of the last answer, which before any answer is the start of the read.
  - **Ruling 1 (a):** the limit is armed for `max(0, SOURCE_STALL_MS − (now − lastAnswer))`, on `sourceTest.clock`, with `now` taken from the wait clock.
  - With a path and a report in scope, it reports the read: `begin` at the start, `answered()` on each chunk, `end(false)` at dispose, and `end(true)` when the read is given up.
  - It now returns a `StallWatch` with two more methods, `ownWrite()` and `nextRead()`, used for ruling 3.
- **`sourceWaitTracker`** (:244):
  - Each begun read gets one lazy timer on the wait clock. When the timer fires it compares the time now with the last answer, and either reports or re-arms for the remainder.
  - It reports nothing while the copy is in its own write.
  - It also offers `close()`, so a turn's end can stop it as a backstop.
- **`stallable`** now passes its path to the watch.

### `fs/atomic.ts`
This file is not in T1's file list, but the plan's "stallWatch is told its path by … the copy (atomic.ts:253) and the hash (atomic.ts:346)" requires it.
- The copy's watch gets `src` (:261) and the hash's watch gets `path` (:354).
- **Ruling 3:** the copy loop calls `watch.ownWrite()` before `await fh.write(...)` and `watch.nextRead()` after it (:290). `nextRead()` replaces the earlier `progress()` there.
  - So the loop can tell its own write apart from a read. While it awaits `fh.write`, the source is not what it waits on.
  - The give-up rule during a write is unchanged: the write's return still re-arms the limit, as it did before.

### `repo/state.ts` (`RepoCore`)
- New: `SourceWait` (exported), `sourceWaitReport(projectId)` (:295), `sourceWait()`, `onSourceWait(fn)` and `stopSourceWait(id)` (:334).
- `stopSourceWait(id)` is true only when `id` is the wait of the running turn. It then calls `askRunningTurnToEnd(new SourceWaitStoppedError())`.
- When a wait is reported, `askRunningTurnToEnd` re-emits it with `stopping: true` and the same id.
- `endWaits` (:352): when a turn ends, its trackers are closed and a wait still recorded for it is emitted as undefined. This runs before the caller hears the turn's answer (:451/:455), and therefore before `close()` / `whenIdle` resolve.
- A new id is made for each silence.

### `repo/mutate.ts`
`runMutation` runs its body inside `withSourceWaitReport(core.sourceWaitReport(projectId), …)` (:497).

### `repo/repo.ts`
The `Repo` class exposes `sourceWait()`, `onSourceWait(fn)` and `stopSourceWait(id)` (:254-265).

### `index.ts`
Exports `SourceWaitStoppedError` and `type SourceWait`.

### `import/attach.ts` `stopped`
`err.reason instanceof SourceWaitStoppedError` now gives `failed(path, REASONS.notAnswering)`, whatever the step. It is checked after the closing and lock checks (:572).

### `import/bulk/run.ts` `stopCondition`
`SourceWaitStoppedError` now gives `new SourceFolderNotAnsweringError()` (:1296).

## Tests (all new; each was run and seen to fail before its implementation)

### `fs/source-wait.test.ts` (10 tests)
- **The tests below at first failed only because the API was missing** (`onSourceWait is not a function`). After the first implementation they passed:
  - "a copy silent for SOURCE_STALL_MS inside a change is reported once…; one that answers every 29 s is never reported". The 29-second part uses a FIFO source, chunk by chunk.
  - "a chunk after the report clears it, and a later silence reports a new id" (FIFO).
  - "the wait is cleared on every way out", with 5 cases: success, an EIO from the source, give-up, a throw in the change after the copy, and a turn that ends with the watch never disposed.
  - "a read outside a change (Bulk Import's own `stallable`, run.ts:1334) is never reported". This is a direct `stallable` outside any change while another change of the same project runs. It is not a real Bulk Import run.
  - "no stall timer runs before a stop while a wait is reported".
- **Ruling 3, "a copy whose own write is held for 60 s is never reported":** it failed for the right reason first (the wait was reported) while the write distinction was switched off, and passes with it.
  - The write is held through a `vi.mock` of `node:fs/promises`, which wraps `write` on the copy's temporary file only.

### `repo/source-wait-stop.test.ts` (9 tests)
These tests were first run against the real implementation with ruling 1 (a) switched off and without the attach and run mappings:
- **Failed for the right reason:**
  - the "0-ms timer" test and the lock test: the timer was armed for 30000 instead of 0;
  - "the remaining 20 000 ms": 30000 instead of 20000;
  - the Bulk Import test, before the `stopCondition` mapping.
- **Two first-run failures were faults in my test, now corrected:**
  - The R717 test awaited `lockProject`, which waits for the running change. It now awaits the lock after the release.
  - The watch test asserted `folderCallOutstanding`, which is not the path this case takes. The assertion was removed; the test still asserts the status "not answering", and then that the file comes in.
- **Passed already on that run:**
  - "stale id";
  - "the library's close";
  - "attach": the copy step already mapped to the folder sentence. The new `SourceWaitStoppedError` branch matters for a hash inside a change.
- All 9 pass now.

## Researcher-visible sentences
None new. The engine's error message is "Waiting for a file was stopped." (internal, as the plan gives it).

## Existing tests changed
None. No round-19 test pinned "another 30 s after the stop". Every existing test uses a manual clock that ignores the time a timer is armed for, so ruling 1 (a) changed no assertion. The files below pass unchanged.

## NEEDS A RULING
None.

## What the plan did not expect
1. **`fs/atomic.ts` must change** for the path and for ruling 3. This was implied by the plan but is not in the file list.
   - Possible conflict: it is the file of `cleanupTempFiles`, which the transaction-marker sweep on the other branch may touch. My hunks are only inside `copyFileAtomic` and `hashStream`.
2. **Additions to the plan's signatures:**
   - `SourceWaitHandle.writing(on)`, for ruling 3;
   - `StallWatch.ownWrite()` and `StallWatch.nextRead()`;
   - `sourceWaitTracker` returns a `SourceWaitTracker`, which adds `close()`;
   - `SilentRead` is exported.
3. **`stopping` follows only the turn's own stop.** It becomes true for a lock with a key, the library's close and `stopSourceWait`. A caller's own stop (a watch's stop, Bulk Import's cancel or suspend) arms the stall rule but does not set it.
4. **Any copy or hash of the library's own files inside a change is also reported if it falls silent.** This matches the plan: T2 leaves out the folder for files inside the library.
5. **`/tmp` cleanup:** the first run hung on a fault in a test helper (`close` replaced itself), which left two `/tmp/ao-source-wait-*` folders. They were removed, and nothing of mine is left in `/tmp`.

## Runs (single files, nice -n 10, last summary line)
- `fs/source-wait.test.ts`: Tests 10 passed (10)
- `repo/source-wait-stop.test.ts`: Tests 9 passed (9)
- `fs/source-stop.test.ts`: Tests 11 passed (11)
- `fs/atomic-abandon.test.ts`: Tests 10 passed (10)
- `repo/copy-abandon.test.ts`: Tests 9 passed (9)
- `import/attach-abandon.test.ts`: Tests 20 passed (20)
- `import/bulk/bulk-abandon.test.ts`: Tests 50 passed (50)
- `import/watch-abandon.test.ts`: Tests 13 passed (13)
- `repo/key-lock-race.test.ts`: Tests 11 passed (11)
- `repo/lock-stop.test.ts`: Tests 5 passed (5)
- `repo/txn-completion.test.ts`: Tests 9 passed (9)
- `pnpm --filter @ao/library typecheck`: clean
- `git status --short`: empty
