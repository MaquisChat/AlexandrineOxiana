# Review — R19 T1: the engine can give up a source read (FR-780)

Worktree `.claude/worktrees/kg-3a`, branch `r19-t1-engine`, range `605215c..0502c61`. Reviewer did not build it.

## Verdict: READY WITH FIXES

The code does what the plan says, line by line, and I could not break the product behaviour. One Important finding is about the TESTS: the per-chunk re-arm (Review Focus 3) is not pinned where it matters. Two of the coordinator's four mutations survive in their literal form.

## Important

**I1. The per-chunk re-arm is not pinned where it matters (encrypted copies, and the "when-stalled" hash).**
- `fs/atomic.ts:264` (the hasher's `watch.progress()`): I removed that line alone and all 26 T1 tests still passed (and copy-abandon 7/7). The plain-copy re-arm test (`atomic-abandon.test.ts:180`) is also re-armed by the implementer's after-write re-arm (`atomic.ts:292`), so it cannot tell the two apart.
- In an ENCRYPTED project the two are not equivalent. `encryptStream` holds back 1 MiB before it emits (`crypto/format.ts:24`, `:262`), so the after-write re-arm happens only once per MiB.
- Without the hasher's re-arm, a lock or a close would therefore cut an encrypted copy that keeps answering at less than 1 MiB per 30 s. That breaks R379 / R247 d.
- My probe P2 showed this: an encrypted project, a real FIFO source, a lock asked, 100 KB chunks. It passes on the head and fails ("timed out: re-arm") with the line removed.
- `fs/atomic.ts` `hashStream` (the `watch.progress()` in its `for await`): I removed it and every test still passed. With that line gone, the "when-stalled" hash would be cut 30 s after the stop however well it answers. That hash covers the linked file (`sources.ts:617`) and is T3's merge hash.
- Fix (tests only; the code is right): (a) a re-arm test through an encrypting `transform` (or through `Tx.copyFile` in an encrypted project) that asserts one re-arm for every source chunk smaller than 1 MiB, and that the copy finishes with the right hashes; (b) a "when-stalled" `sha256File` test that asserts a re-arm on each chunk and the right hash at the end.

## Minor (5)

**M1. The implementer's choice 2: a lock of an UNENCRYPTED project arms the stall rule** (`repo/projects.ts:579`).
- The house holds that "a project that is not encrypted has nothing to lock" (`lockStopOf`, projects.ts ≈589; the lock route, `routes/projects.ts:185-186`). The route still accepts the lock of an unencrypted project and calls `lockProject`.
- Without the arming, such a lock waits behind a stuck copy, which harms nothing: the route does not await it, and `lockStopOf` ignores the pending entry because the project is not encrypted.
- With the arming, a stuck copy is given up for a lock that means nothing. If the copy belongs to that same unencrypted project, T2's rule 2 would answer "The project is locked. Unlock it, then try again.", which is false for that project.
- Recommend arming only when the project has a key (`if (keyId)`), or a ruling that T2 never says "locked" for an unencrypted project. This needs the coordinator's word, because the plan's letter ("a lock of ANY project") allows either reading.

**M2. The turn's stop keeps the FIRST reason** (`state.ts:259`: `AbortController.abort` acts once).
- If B's lock comes before A's own lock, A's change carries B's reason. T2's rule 2 (`ProjectLockedError` with A's id → "locked") then answers "The folder did not answer…" for a project that was in fact locked.
- A lock that comes before the close gives a `ProjectLockedError` reason too. T2 checks `deps.closing` first, so the service is fine; an engine-only caller is not.
- Fix: tell T2 to classify by the project's lock state (`!isUnlocked` or pending lock) as well as by the reason.

**M3. `abandonable` still starts `op` when the stop aborts while the test seam holds** (`fs/source-stop.ts:159-162`).
- Probe P7: `op` was called once after the release.
- Production is unaffected (the seam does nothing there). In tests, though, a read that was held and given up touches the real file after its release, which could mislead later tasks' tests that count reads.
- Fix: `if (stop?.aborted) throw new SourceAbandonedError(stop.reason, step)` between the seam and `op`.

**M4. Test gap in `copy-abandon.test.ts` "locking project B while … A":** A is unencrypted, so "A's key is untouched" is never asserted. By reading it holds: only B's `keyId` is marked and removed. My probe P4 (two locks at once, B and C encrypted) passed.

**M5. Not in the plan; the implementer flagged it:** `repo/sources.ts:960` (the reconnect change re-hashes a linked file) has no stop. A stuck linked file there still holds every lock and the close. List it.

Note (older than T1, not counted): a lock and a close asked at once while a copy is stuck. The close returns after the clock fires. The lock's `serialNext` turn is refused with `LibraryClosedError` (`state.ts` enqueue), so the engine never wipes B's key; the service clears the ring at close (`apps/library-service/src/state.ts:1596`). Probe P3. The same happens without T1 with any running change.

## What was pressed, and what held
1. **Contract:** every name, signature, type, value and message under "Produces" matches. That covers `atomic.ts`, `common.ts`, `state.ts`, `projects.ts`, `mutate.ts`, `sources.ts` and `index.ts`.
   - `sha256File` keeps `Promise<string>`.
   - Extras beyond the plan: `stallWatch`, `sourceClock` and `hashSource`, all internal.
   - `withSourceStop(undefined, fn)` keeps an outer stop; the plan says nothing either way, and this is harmless.
2. **No stop asked:** no timer is ever made (the "never aborts" test checks `clock.made() === 0`; my probe P5 checked the same through `Tx` and `addSource`).
   - There are abort LISTENERS: `Tx` always passes the turn's stop. Each is removed by `dispose`.
   - There are a few microtask awaits (the "copy" seam's `stallable`, and the noFollow open), all before the streams are made. So R454 holds.
   - Under a stop, an answering encrypted copy finishes with the same bytes, hash and count, and decrypts with the real key (probe P2).
   - The after-write re-arm cannot hide a truly stuck source: it fires only as buffered data drains, which is bounded.
   - It cuts a copy only if ONE write to the library's own disk takes 30 s. Judged right, and better than the plan's letter.
3. **The lock and the key:**
   - Real FIFO, encrypted project, lock asked while stuck (probe P1): the lock is not settled before `fire()`. After it, the take-back has finished, there is no marker, no `.tmp-` and no extra path, and the ring buffer is zeroed.
   - The late bytes and the writer's close afterwards raise no unhandled rejection (a process listener caught none), and the descriptor count is back at its baseline.
   - The encryption stream zeroes its own copy of the key in `destroy` (`format.ts:279`). It is destroyed at the stall, before the turn ends.
   - A lock asked in one turn does not reach the next (mutation 4 fails a test).
4. **The failure path:** `void srcFh.close()` only when abandoned, awaited otherwise (both catches). Mutation 3 hangs the noFollow FIFO test.
5. **The register and the wrappers:** after 1,100 `abandonable`/`stallable` calls on one long-lived signal, `getEventListeners(signal,"abort")` is 0 (probe P6). `onLate` errors are swallowed. An entry is deleted when it settles.
6. **`withSourceStop`:** `enqueue` binds each turn to the context that ENQUEUED it (`AsyncResource.bind`). So the stop belongs to the request that asked for the turn, not to whichever turn ran before it. The test covers a turn that is begun outside the scope and runs next.
7. **The seam:** `isTest()` is checked at every call for both `before` and `clock`. Neither is exported from `index.ts`.
8. **`repo/sources.ts`:** with no stop, `hashSource` runs the same `for await` with the same `{ sha256, bytes }` and the same errors. `linked-file.test.ts` passes 9/9.
9. **Existing tests:** `git diff --stat` shows only new test files.

## Mutations (each restored)
| Mutation | Result |
|---|---|
| remove BOTH copy re-arms | the re-arm test fails |
| remove only the hasher's re-arm (the literal "never re-arm on a chunk") | **survives** all T1 tests; fails probe P2 (I1) |
| remove `hashStream`'s re-arm | **survives** (I1) |
| arm the timer before any stop | 3 atomic-abandon tests, 1 source-stop test and 1 copy-abandon test fail |
| await `srcFh.close()` when abandoned | the noFollow abandon test fails (does not settle) |
| one stop shared across turns | "a lock asked during one turn does not arm … next turn" fails |
| drain without `askRunningTurnToEnd` | the close test fails |

## Runs (single files, `nice -n 10`)
| Test file | Result |
|---|---|
| source-stop | 11/11 |
| atomic-abandon | 8/8 |
| copy-abandon | 7/7 |
| atomic | 23/23 |
| key-lock-race | 11/11 |
| lock-stop | 5/5 |
| attach-closing | 5/5 |
| txn-completion | 9/9 |
| linked-file | 9/9 |
| service close-during-attach | 14/14 |

`@ao/library` typecheck is clean. The probe file is removed and `git status --short` is empty.

## What only a real Mac with a real stalled drive can show
- Whether a stalled SMB, NFS, iCloud or File Provider read blocks inside libuv the way a FIFO does, or instead fails (EIO, ETIMEDOUT) or hangs earlier (in realpath or open).
- Whether `FileHandle.close` and ReadStream close behave as on Linux while a read is pending on such a mount.
- Whether a "dataless" cloud file is silent for minutes while it is fetched.
- What happens to the service when the 16 file threads are used up.
- `process.exit` with a stuck thread (that is T5's probe).
