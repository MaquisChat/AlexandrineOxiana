# Report — R19 T4 (wave 3): watched folders (FR-780)

Worktree `.claude/worktrees/kg-3a`, branch `r19-t4-watch`, base 3895f57. Head **e66e47e**
`fix(library): a watched folder's stop no longer waits on a file that stopped answering (FR-780)`. Not pushed. `git status --short` empty.

## What was built (`packages/library/src/import/watch.ts`)
- **Ruling 8, one number:** `WATCH_FS_TIMEOUT_MS = SOURCE_STALL_MS` (:153; imported from `fs/source-stop.ts`), and a test asserts the two are equal (and 30 000).
- **Header comment** (:34-45): it no longer says "left as they are". It now says what holds:
  - attach's reads have no limit while no stop is asked;
  - the watch's own stop goes to the import and the bring-in, not to the standalone act;
  - a read before the change is let go at once, and a copy under the stall rule;
  - what happens to an import and to a bring-in that are let go;
  - adoption and recording of an outstanding read;
  - the lock.
- **The watch's own stop:** `const stopCtl = new AbortController()` (:812). `stopWith` aborts it with `new WatchStoppedError()` straight after `stopped = true` (:2575).
- **Passed to attach:**
  - the import: `stop: stopCtl.signal` (:2043);
  - the bring-in's `io.attach` (:2619);
  - the standalone act (`standaloneIo`): unchanged, no stop.
- **`importNext`** (:2050-2071):
  - `cancelled` with no reason → `imports.unshift(job)` and return.
  - `failed` with `ATTACH_REASONS.notAnswering`, and `sourceReadsOutstandingUnder(realRoot)` defined → `imports.unshift(job)`, then `gate.adopt(it)`, then `goUnreachable(withProvider(WATCH_REASONS.notAnswering, provider))`.
  - Otherwise as before. A `notAnswering` whose read has already settled falls through to a problem entry, as the plan leaves it.
- **The bring-in:** a `cancelled` outcome with no reason, while `stopped`, makes `io.attach` throw `WatchStoppedError` (:2620).
- **At the stop:** after `await loopDone` (:2593-2595), if `sourceReadsOutstandingUnder(realRoot)` is defined, the read is recorded.
  - It is recorded through a small helper, `noteReadsOutstanding([root, realRoot], it)` (:670-689). The helper calls `noteFolderCallOutstanding` for each key.
  - Difference from the plan's letter: the read is recorded under the folder's real path as well as `root`, as the gate's own `onStuck` does, because `standaloneIo` checks both.
  - If the key already holds an entry (the gate's own call, given up at the same stop), that entry is kept and settles when both have settled. Its words stay as they were. Overwriting it would let a new watch issue calls while the gate's stuck call is still outstanding. This merge is defensive and no test pins it: I found no way to have both outstanding at one stop within a single watch.

## Tests (`packages/library/src/import/watch-abandon.test.ts`, 8)
How the test file works:
- Reads are held with the `sourceTest.before` seam, and a manual `sourceTest.clock` stands for the stall limit.
- Every hold is released in `onTestFinished`, and by `letGoBeforeStop`, which runs first in `afterEach` before any watch is stopped or the library is closed (R706).
- `afterEach` then awaits `sourceReadsOutstandingUnder(tmp)`.
- `within` is used only as a failure bound.

Results before and after the change:
1. "FR-780 (R715 8): the folder gate's limit and the stall limit of a source read are one number". Added. It passes before and after, because the value was already 30 000; it is a guard.
2. "FR-780: a stop while the watch's import holds the hash returns before the read is released; nothing written; the file is not in the register". It FAILED first: the stop did not return.
3. "FR-780: a stop while the import's copy is held returns once the clock fires; no source, no marker". It FAILED first: no limit was armed. It also checks that there is no temp file and that the folder is outstanding until the read is released.
4. "FR-780: a stop while a bring-in's metadata read is held: the bring-in rejects WatchStoppedError; the stop returns". It FAILED first: the hold was never reached, because a PDF has no metadata read before the change. The test then switched to a PNG, whose location metadata is read before the change. Mutation: with no stop on `io.attach`, it FAILS.
5. "FR-780: a new watch of the folder while the abandoned read is outstanding starts with WATCH_REASONS.notAnswering and makes no call; after release it scans and imports the file once". It FAILED first: the first stop hung. The second watch's `deps.fs` counts its calls, and the count is 0.
6. "FR-780: an encrypted project locked while the watch's hash is held: the key is wiped at once, the status says WATCH_REASONS.locked, and the file comes in after the unlock". It FAILED first. Before T4, the read let go at the lock made the file's next attach answer "The folder did not answer…", and the watch recorded the file as a problem for good. Now the watch says "not answering" until the read is released, and then imports the file (asserted).
7. Added for ruling 11: "FR-780 (R717): a lock asked of a project that is NOT encrypted while the watch's hash is held changes nothing: the import goes on after release". It passes before and after; it is a guard.
8. Added: "FR-780: a folder that answers slowly is not let go: a hash held and then released with no stop comes in as before". It passes before and after; it is a guard.

Mutations, each restored afterwards:

| Mutation | Result |
|---|---|
| bring-in without the stop | test 4 FAILS |
| `notAnswering` adoption removed | test 6 FAILS |
| no record at the stop | tests 3 and 5 FAIL |

## Researcher-visible sentences
None new. Existing sentences now said in new cases:
- "This folder is not answering (the system may be offline or signed out). Watching goes on when it does.", which is `WATCH_REASONS.notAnswering`, filled by `withProvider`.
- The 409 for `WatchStoppedError`.

## Existing tests changed
None. The FR-776 guard (watch.test.ts:2210) passes unchanged.

## NEEDS A RULING
None.

## Found in the code
- `watch.ts` line numbers matched the plan's within a few lines.
- `attach.ts` reads metadata before the change only for located media (images, audio, video), so the bring-in test uses a PNG.
- The `cancelled`-with-no-reason branch in `importNext` cannot be told apart from the old closing branch on a stopped watch, because `stopWith` is then a no-op. It is kept as the plan writes it.

## Runs (single files, `nice -n 10`)
- import/watch-abandon.test.ts — Tests 8 passed (8)
- import/watch-closing.test.ts — Tests 1 passed (1)
- import/watch-local.test.ts — Tests 51 passed (51)
- import/watch.test.ts — Tests 144 passed (144)
- `pnpm --filter @ao/library typecheck` — clean

## Fix round (Ruling R725) — head 78a55fb

One commit on `r19-t4-watch`: `fix(library): a watch's copy given up at a stop is never a problem of the file; pin the kept entry and every step (FR-780, R725)`.

1. **The take-back race (m1).**
   - In `importNext`, an outcome of `failed` with `ATTACH_REASONS.notAnswering` now always puts the job back (`imports.unshift(job)`) and returns (`watch.ts` ≈2058-2071). This holds whether or not the read is still outstanding.
   - It adopts the read and says "not answering" only while the read is still outstanding.
   - It no longer falls through to a problem entry and a `failed` event.
   - No loop: attach says this sentence only after a stop, or for a folder that is still outstanding.
   - Test: "FR-780 (R725 1): a copy given up by the stop whose read answers during the take-back is still given up: no problem, no event, not in the register; the next watch brings it in once". It holds the copy, calls `stop()`, `fire()`, then releases the read at once, so the read settles during the take-back.
   - It FAILED first: `expected [ { kind: 'failed', … } ] to deeply equal []`.
2. **The kept entry (m2).**
   - Test: "FR-780 (R725 2): a stop that records a read let go keeps a call already recorded for the folder: the folder stays not answering until both have settled". This is the reviewer's P-G.
   - Steps:
     1. The import's hash is held.
     2. `noteFolderCallOutstanding(inbox, G)` is called.
     3. `stop()`.
     4. The read is released, while G stays held.
   - Checks while G is held: the folder is still outstanding; a new watch says "not answering" and makes 0 calls. After G is released, the file comes in.
   - With the plan's overwrite put back, it FAILS (`expected false to be true`). Restored afterwards.
3. **Test shape (m3).**
   - (a) Every hold in the file is now also released in a `finally`, besides `onTestFinished` and `letGoBeforeStop`.
   - (b) The "stop returns at once" test is now an `it.each` over stat, sniff, hash and metadata. Each case also checks:
     - nothing is armed on the clock;
     - there are no problems;
     - after release, the next watch imports the file exactly once.
   - (c) The bring-in test now asserts that the register line and the whole `getSource` are `toEqual` to what was there before. It also asserts the originals by SHA-256 (`[v1]`). After release and a restart, the same act returns `attached` with originals `[v1, v2]`, and the register line is `in-library` with v2's sha and size.
   - The three cases of (b) other than the hash, and (c), passed at once: they pin behaviour that was already right, as the review's probes found.
- The review's note 9: the header comment now says that only a lock of an encrypted project lets go of attach's reads (R717).
- m4 is FR-783's class and was not touched.

Researcher-visible sentences: none new. Existing tests changed: only this task's own `watch-abandon.test.ts`.

Runs (single files, `nice -n 10`):

| File or check | Result |
|---|---|
| watch-abandon | 13/13 |
| watch-closing | 1/1 |
| watch-local | 51/51 |
| watch | 144/144 |
| `@ao/library` typecheck | clean |
