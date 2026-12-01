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

## Fix round (R742)

**Head 5dd74be** (one commit on 54ff054, not pushed): `fix(library): the copy's own write is not the source's silence, and only a read with a stop is reported (FR-783, R742)`. Paths are under `packages/library/src/`.

### I1: time in the copy's own write is not the source's silence, for the give-up too
- **Built:** `fs/source-stop.ts` `stallWatch` (:177).
  - A new flag, `writing`. `arm()` arms nothing while it is set (:202).
  - `ownWrite()` (:220) sets it and clears a running timer.
  - `nextRead()` (:226) clears it and counts as an answer (`last = now`). If the stop has already aborted, it then arms the full 30 000 ms (:231).
  - A chunk read while the loop writes still updates `last`, but arms nothing.
  - The doc comment (:160-176) says this.
- **The comment at `fs/atomic.ts:251-254` is corrected.** It now says: no limit runs during our own write, the write's return arms the full limit again, and the write is awaited outside any race.
- **Tests** (`fs/source-wait.test.ts`, new describe "only a silent READ of the source, under a stop, is the source's silence"). Both failed first on 54ff054:
  - "a stop asked after 31 s of the copy's own write arms nothing until the write returns, then 30 000 ms; the copy finishes" (:445). It failed with `expected [0] to deeply equal []`.
  - "a stop asked before the copy's own write began: the running limit is cleared at the write, nothing armed while it lasts, 30 000 ms at the next read; the copy finishes" (:469). It failed with `expected 1 to be 0`.
- **The answer asked: what a stuck own write (one that never returns) does to a lock and a close.**
  - The review is **confirmed**. The loop awaits `fh.write` at `fs/atomic.ts:294`, inside the `for await` (:288), and not in any race. The give-up (`hasher.destroy` / `out.destroy`, :261-262) can only be seen once that write returns. So the turn never ends, and both of these wait for as long as the write is stuck:
    - a lock with a key (`serialNext`, `repo/projects.ts:583`);
    - the library's close (`drain` → `whenIdle`, `repo/state.ts:261-263`).
  - **Build request 19 (ed9d4b6) and 54ff054:** the lock and the close waited the same way. In addition, 30 s after the stop (54ff054: at once, if the stop came 30 s into the write), the stall timer fired, and that firing:
    - called `noteAbandonedRead(src, …)` (:260). This registered the SOURCE folder as outstanding until the raw stream closed, which happens only after the write returns. Meanwhile new drops and batches from that folder were refused with "The folder did not answer…";
    - in 54ff054, also reported "given-up".
  - **Now:** nothing is armed, nothing is given up, no folder is noted and nothing is reported. The lock and the close still wait until the write returns: the bound is unchanged, and it is unbounded. If the write does return, a source that answers lets the copy finish. A source silent for 30 s after the write's return is let go.
  - A library disk that stops answering is FR-786's subject (ruling 3).

### I2: only a read that has a stop is reported
- **Built:** `if (!stop) return NO_WATCH;` is restored as the first line of `stallWatch` (`fs/source-stop.ts:178`), before the report is looked up.
- **Test:** "a copy with no stop inside a change is never reported, and stopSourceWait has nothing to stop" (`fs/source-wait.test.ts:496`, FIFO). It failed first on 54ff054: `expected [[{…}, undefined]] to deeply equal []`.
  - It asserts: no call and no `sourceWait()`; no wait-clock timer; `stopSourceWait` answers false; the turn's stop is not aborted; no stall timer; the copy finishes.
- **A copy WITH the turn's stop is still reported:** the existing tests pass unchanged (e.g. "a copy silent for SOURCE_STALL_MS inside a change is reported once…", and all of `repo/source-wait-stop.test.ts`).
- **Callers inside a change, and whether each passes a stop:**

| Caller (file:line) | What it reads | Stop |
|---|---|---|
| `repo/mutate.ts:296`, `:299` `Tx.copyFile` → `copyFileAtomic` | a source file | yes: `tx.sourceStop()` (:293; always the turn's stop inside a turn) |
| `fs/atomic.ts:230` `stallable("open")` (noFollow), `:238` `stallable("copy")` (the seam) | ″ (inside `copyFileAtomic`) | the copy's own `stop` |
| `repo/txn.ts:211` `TxLog.replaced` → `copyFileAtomic(abs, backup)` | a LIBRARY file (the backup made by `Tx.writeFile` over an existing file) | **no**: no longer reported |
| `repo/sources.ts:617`, `:961` `sha256File` → `hashSource(…, "when-stalled")` | linked or new source | yes: `tx.sourceStop()` |
| `fs/atomic.ts:335` `stallable("hash")` + `:348` `stallWatch` in `hashStream` | ″ (inside `hashSource`) | the hash's `stop` |
| `import/bulk/run.ts:2607` `sha256File(…, "when-stalled")` (merge) | source | yes: `ops.tx.sourceStop()` (:2606) |
| `import/bulk/run.ts:2729` `linkedAsset` → `stallable("stat")` | source | yes: the `stop` from `addFiles` (:2610) |
| `hashSource` with no stop (`fs/atomic.ts:330`) | — | none of its callers inside a change calls it without a stop. The stop-less callers (`run.ts:1706`, `:3120`; `device.ts:244`; `move.ts`) run outside a change: no report either way |

  **Not inside a change** (no report in scope, before and after this fix):
  - `worker-client.ts:536`, `:926`, `:932` (the input copy and `publish`, which runs under the client's own `write`, :271, not under `runMutation`);
  - `reconnect.ts:1293`, `move.ts:792`, `export/project-export.ts:570`, `:609`, `import/proxies.ts:341`;
  - Bulk Import's own `stallable` (`run.ts:1336`, the run's abort, outside a change).

  Any of these that ran inside a change's context passed no stop, so it is now not reported.

### I3: the re-arm after a chunk is pinned
- **Tests** (`fs/source-wait.test.ts`), on the virtual wait clock:
  - "after a stop, a chunk re-arms a full 30 s from that chunk: stop at 10 s gives 20 000, a chunk at 15 s gives 30 000; the copy finishes" (:522, FIFO, manual stall clock that records each armed length).
  - "a copy that answers every 29 s for ten rounds after a stop is never given up" (:547, FIFO). Here the stall clock is the virtual wait clock itself, so the limit fires by virtual time.
- Both passed on the fixed code and **failed under M2**: `last = wclock.now()` removed from `answer()`, which is used by `progress()` and `nextRead()`.
  - The first failed with `expected [15000, 15000] to deeply equal [30000, 30000]`.
  - The second was given up in round 2 (the copy settled), so the test's wait for the chunk timed out.
  - The two I1 tests also failed under M2 (`[0]` instead of `[30000]`).
- Restored; the restore was checked by grep and by the full run below.

### I4: the id check of `stopSourceWait` is pinned
- **Changed existing test (of this branch):** `repo/source-wait-stop.test.ts` "a stale id (that turn has ended and the next one waits) answers false and arms nothing" (:309).
  - The next turn's copy is now held at the seam and silent for 30 s, so it reports its own wait, with a new id.
  - The stale id then answers false, the next turn's stop is not aborted, no timer is armed, and "no-such-wait" answers false.
  - Its own id answers true and aborts its stop. A 0-ms timer is armed; fired, the change rejects `SourceAbandonedError` with a `SourceWaitStoppedError` reason, and the hold is not released.
- It **failed under M7** (`w.view.id !== id` removed, `repo/state.ts:336`): `expected true to be false`. Restored with `git checkout` of the unmodified `state.ts`.

### Minor 1: the R47 gate of `waitClock`
- **Test:** `fs/source-stop.test.ts:278` "sourceTest.waitClock is honoured only when NODE_ENV is exactly test; otherwise the monotonic clock (R47, R735 2)".
  - Under "test", the fake clock is used.
  - Under "production", "development", "TEST", "test " and "", it is not used, and `now()` lies between two `performance.now()` readings.
- The gate already existed, so the test passed at once. It **failed under the mutation** "gate removed" (`return sourceTest.waitClock || realWaitClock`). Restored.

### Minors 2–5
No code, as ruled.

### Existing tests changed
Only the stale-id test above (I4). No round-19 test failed under I1. `repo/copy-abandon.test.ts`'s `armed()` counts pass unchanged.

### NEEDS A RULING
None.

### Runs (single files, `nice -n 10`, one at a time; last summary line)
- `fs/source-wait` 15 passed
- `fs/source-stop` 12 passed
- `repo/source-wait-stop` 9 passed
- `fs/atomic-abandon` 10 passed
- `fs/atomic` 23 passed
- `repo/copy-abandon` 9 passed
- `import/attach-abandon` 20 passed
- `import/bulk/bulk-abandon` 50 passed
- `import/watch-abandon` 13 passed
- `repo/key-lock-race` 11 passed
- `repo/lock-stop` 5 passed
- `repo/txn-completion` 9 passed
- `repo/close-inside-change` 3 passed
- `consent-docs-abandon` 5 passed
- `pnpm --filter @ao/library typecheck`: clean
- `git status --short`: empty; nothing of mine left under `/tmp`; no stray process.
