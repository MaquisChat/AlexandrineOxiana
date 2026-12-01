# Review: R20 T1, "the engine knows the wait and can end it" (FR-783)

Worktree `kg-3b`, branch `r20-t1-wait-engine`, range `ed9d4b6..54ff054`. Paths are under `packages/library/src/`. I wrote probes in a temporary test file (`fs/zz-r20-probe.test.ts`, now deleted) and made seven mutations. Every file is restored, `git status --short` is empty, and nothing is left under `/tmp`.

## Verdict: READY WITH FIXES

The engine part is sound: the record, its clearing on every way out, the id check and the outcome mappings. Two behaviours are wrong (I1, I2), and two lines the review focus depends on are pinned by no test (I3, I4).

## Important

**I1. A stop asked during the copy's own write cuts a copy whose source answered (point 3 b).** `fs/source-stop.ts:188` and `:203`, `fs/atomic.ts:289-294`.
- **What happens.** `ownWrite()` tells only the tracker. The stall limit still counts from the last chunk READ. Suppose a lock with a key, the library's close or a caller's own stop is asked while `await fh.write` has already lasted 31 s:
  - a 0-ms timer is armed and the copy is given up (`SourceAbandonedError`, step "copy");
  - the source folder is noted as abandoned;
  - attach then says "The folder did not answer. Try again when it is reachable.", a watch says "This folder is not answering…", and Bulk Import stops the batch with the folder sentence.
  All of this is said although the SOURCE answered and only the library's own disk was slow.
- **The give-up gains nothing.** The loop sits in `await fh.write`, which cannot be cancelled, so the turn ends only when the write returns either way.
- **Round 19 in the same case:** the limit was armed for 30 s from the stop, and the `progress()` after the write re-armed it. A write that returned within 30 s of the stop let the copy finish.
- **Proof.** Probe P-A: the own write was held through the test file's `node:fs/promises` mock and the wait clock advanced 31 s. The caller's stop armed `[0]`, and the copy then rejected `SourceAbandonedError: copy`.
- The report's sentence "the give-up rule during a write is unchanged" is false. The comment at `atomic.ts:251` ("…re-armed by every write of ours…") no longer describes the code.
- **What is right, under ruling 3:** time in the copy's own write is not the source's silence, for the give-up as well as for the notice.
- **Smallest fix.** In `stallWatch`, `ownWrite()` clears a running timer and marks the read as writing; `arm()` arms nothing while it is writing; `nextRead()` sets `last = now` and, if the stop has aborted, arms the full 30 s. Add a test: "a stop asked after 31 s of the copy's own write arms nothing until the write returns, then 30 000 ms; the copy finishes".

**I2. A read inside a change that has NO stop is reported, and "Stop waiting" cannot end it.** `fs/source-stop.ts:168-169`.
- **What happens.** Before this change, `stallWatch` without a stop was a no-op. Now any read with a path inside `runMutation` is reported, for example `copyFileAtomic` called without `stop`:
  - the transaction's backup of a library file, `repo/txn.ts:211` (every `Tx.writeFile` over an existing file);
  - the worker's publish, `worker-client.ts:926/932`;
  - `hashSource` without `stop`.
  If the library's disk is silent for 30 s, the notice names the project. `stopSourceWait(id)` then answers `true` and sets `stopping: true`, but no limit can be armed, because that read has no stop. The screen stays on "Stopping…" until the disk answers.
- This contradicts ruling 3 ("A library whose own disk stops answering is not this notice's subject") and the plan's own reasoning (B: every read of a source inside a change has the turn's stop).
- **Proof.** Probe P-E: `copyFileAtomic(fifo, dest)` with no stop inside `kit.repo.mutate`. After 30 s it was reported; `stopSourceWait` gave `true`, `stopping` became true, and no stall timer was armed. It ended only when the FIFO's writer closed.
- **Smallest fix.** Report only a read that has a stop: restore `if (!stop) return NO_WATCH;`. Inside a change every SOURCE read has the turn's stop (`Tx.sourceStop`). Add a test: a stop-less copy inside a change is never reported.

**I3. "A chunk after the stop re-arms a full 30 s from that chunk" is pinned by no test.**
- **Mutation M2:** `answer()` no longer updates `last` (`source-stop.ts:194`). Under it, a copy that keeps answering after a stop is cut once 30 s have passed since its START, which is exactly what R715 forbids.
- It survived all of `fs/source-wait`, `repo/source-wait-stop`, `fs/atomic-abandon`, `repo/copy-abandon` and `fs/source-stop`. Only my probe P-B failed (it expected 30 000 after the chunk and got less).
- **Why.** Round 19's "answering after the stop" tests (`atomic-abandon.test.ts:~300-370`) run on the real wait clock, so the remaining time barely moves. Every manual clock ignores the time a timer is armed for.
- **Fix.** Add P-B's test: a FIFO copy, stop at 10 s gives 20 000; a chunk at 15 s gives 30 000; the copy finishes. Ideally also a 29-s-cadence copy AFTER a stop, on the virtual wait clock.
- **The 30 s itself is pinned** by `source-stop.test.ts:69` and by "the remaining 20 000 ms" (a mutation to 3 s fails both).

**I4. The id check of `stopSourceWait` is pinned by no test (review focus 1).**
- **Mutation M7:** remove `w.view.id !== id` at `repo/state.ts:336`. All 9 tests of `repo/source-wait-stop.test.ts` pass.
- **Why.** In the "stale id" test the next turn does not itself wait on a silent read, so `this.wait` is empty and `!w` alone answers false.
- **What it guards.** Under M7, a stale press arriving while the NEXT turn (possibly another project's save) has its own wait would end that turn. My probe P-C (a second wait in the same turn) caught M7.
- **Fix.** In the stale-id test, make the next turn's copy silent for 30 s, so that it reports its own wait. Then the stale id answers false, the next turn's stop is not aborted, and its own id answers true.

## Minor (5)

1. **The R47 gate of `waitClock` is untested** (`source-stop.ts` `waitClock()`). The gate of `sourceTest.clock` is tested at `source-stop.test.ts:262`. By reading, both gates use the same `isTest()`, and the real clock is `performance.now()` with unref'd timers.
2. **`stopping` follows only the turn's own stop.** A watch's stop or a Bulk Import cancel arms the give-up but leaves "Stop waiting" active. Under 1 (a), the notice can then appear with `stopping: false` at the very moment the read is given up: a flash, then `ended: "given-up"`. Nothing is left hanging, but the window shows no N3. Harmless; say it on the owner's page or carry `tx.sourceStop()`'s state.
3. **The report's tracker travels through AsyncLocalStorage into detached work.** Work begun after the turn ended gets an inert handle (probe P-D: no call, no timer). A read started by detached work WHILE the turn still runs would be reported as that turn's wait, although the turn does not await it. I found no such caller; this is from reading only.
4. **`stopSourceWait` answers `true` when a lock's stop is already armed** (an AbortController keeps its first reason). The outcome then follows the lock: "The project is locked…" for this project's lock. That is consistent with R717, but it is not said in the report.
5. **The report's "Existing tests changed: none … ruling 1 (a) changed no assertion"** is true, but only because those tests cannot see a timer's length (see I3). It is not evidence that round 19's rule is unchanged.

## Points asked, answered

- **1. Without a stop nothing is armed.** "No stall timer runs before a stop" holds, and `copy-abandon`'s `armed()` counts pass unchanged. The 30 s is pinned (`source-stop.test.ts:69`, "remaining 20 000"). The re-arm on an answer is not pinned (I3).
- **2. Ruling 1 (a).**
  - The 31 s case gives 0 and the 10 s case gives 20 000 (tests). A chunk in between gives 30 000 (P-B).
  - A read with no chunks counts from its start: the seam and the noFollow open are both `stallable`, whose watch is made at the read's start.
  - The timer and a chunk in the same turn of the loop: whichever callback runs first wins. If the timer fires first, the read is over, the chunk's `progress()` is a no-op and the tracker reports given-up. If the chunk comes first, the timer is cleared before it runs. The state is consistent either way.
- **3. The copy's own write.** (a) The test "a copy whose own write is held for 60 s is never reported" fails under mutation M5 (the writing flag ignored). (b) See I1. (c) Once the write returns, `nextRead()` sets the time of the last answer in both the stall watch and the tracker, so the silence counts from the write's return (P-B).
- **4. Two reads at once (P-C):** the first reported is shown. When it answers, the other is shown with a new id; the old id answers false. A read's end clears only its own record. Without the end-of-turn backstop, mutation M6 fails "a turn that ends with the watch never disposed".
- **5. Stale ids:** a wait that has ended answers false; a second call answers true and does not re-emit. Read with I4.
- **6. `stopping`:** a lock with a key sets it, the close sets it, and R717 leaves it false (tests). See Minor 2 for a caller's own stop.
- **7. Memory, logs and timers:**
  - The path is dropped at every way out, and the tracker is closed at the turn's end.
  - The error messages carry no path ("Waiting for a file was stopped.", "A file being brought in was let go before it answered.").
  - The outcomes of attach and Bulk Import carry no path.
  - Each read has one lazy timer, unref'd, and the way-out tests assert `wclock.armed() === 0` afterwards.
  - The cost per chunk is two `now()` calls and assignments.
- **8. The callers' outcomes:** the attach, Bulk Import and watch tests pass. Bulk Import made exactly one copy per file and no item-by-item retry.
- **9. Runs** (single files, all passing):
  - `fs/source-stop` 11, `fs/atomic-abandon` 10, `fs/atomic` 23, `repo/copy-abandon` 9
  - `import/attach-abandon` 20, `import/bulk/bulk-abandon` 50, `import/watch-abandon` 13
  - `repo/key-lock-race` 11, `repo/lock-stop` 5, `repo/txn-completion` 9, `repo/close-inside-change` 3
  - `fs/source-wait` 10, `repo/source-wait-stop` 9
  - `consent-docs-abandon` 5, `crypto/crypto` 53, `export/project-export-anchors-locked` 2
  - `find/queue-store` 81, `find/runner.linked-missing` 62, `find/runner` 307
  - `import/in-library` 32, `library` 35, `reconnect` 58, `registry-race` 5
  - `repo/pseudonyms` 16, `repo/repo` 61, `repo/restore-sealed-purposes` 12, `repo/review-held.linked` 6, `repo/review-held` 67
  - `import/attach` 69, `import/attach-asked-to-wait` 12, `import/attach-closing` 5
  - `import/bulk/bulk` 103, `import/bulk/disk-full` 14, `import/watch` 144

  `pnpm --filter @ao/library typecheck` is clean.

## Mutations

| | Mutation | What the tests did |
|---|---|---|
| M2 | `last` not updated on an answer | **survived everything** (I3) |
| M4 | ruling 1 (a) off | 3 tests in `source-wait-stop` failed (31 s → 0 ms, the remaining 20 000, the lock) |
| M5 | the own-write flag ignored | "own write held 60 s" failed |
| M6 | no `endWaits` backstop | "a turn that ends with the watch never disposed" failed |
| M7 | id unchecked | **survived** `source-wait-stop` (I4) |
| | `SOURCE_STALL_MS` = 3 s | pinned by reading `source-stop.test.ts:69` and the 20 000 assertion |

The three most important tests, proven by mutation: "stopSourceWait after 31 s … 0-ms timer" (M4), "own write held 60 s is never reported" (M5), and "cleared on every way out: a turn that ends with the watch never disposed" (M6).

## What I could not check

- The real monotonic clock across a sleep of the Mac (ruling 2; on the owner's list).
- How a real stalled SMB or cloud mount behaves.
- The service (T2), and whether it keeps the path out of logs.
- Whether any detached work in the product starts a source read inside a change's context while the turn runs (Minor 3).
