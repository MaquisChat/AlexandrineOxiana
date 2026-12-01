# Report — R19 T1 (wave 1): the engine can give up a source read (FR-780)

Worktree `.claude/worktrees/kg-3a`, branch `r19-t1-engine`, base 605215c (build request 18), head **0502c61**
`feat(library): give up a source read when a stop is asked (FR-780)`. Not pushed. `git status --short` empty.

Note on the base: `impl-common-reader.md` "First" says to fast-forward to `claude/pdf-reader-highlights`. I did NOT: the
dispatch and ruling 9 (R715) put T1 on build request 18 (605215c), which the branch already was.

## What was built (all under `packages/library/src/`)

**Step 2a — `fs/source-stop.ts` (new)**, exactly the plan's "Produces":
- `SOURCE_STALL_MS = 30_000` (:22, ruling 8); `SourceStep` (:24).
- `SourceAbandonedError` (:27; name "SourceAbandonedError", message "A file being brought in was let go before it answered.", `reason`, `step`); `SourceFolderNotAnsweringError` (:38; "The folder did not answer.").
- `AbandonHooks`, `SourceClock`, `sourceTest` (:58; honoured only when `NODE_ENV === "test"`, checked at each call).
- `abandonable` (:157): already aborted → rejects, `op` and the seam not called; else seam then `op`; on abort rejects `SourceAbandonedError(stop.reason, step)`, calls `onAbandon`, registers the read with `noteAbandonedRead`; the late value goes to `onLate`; late rejections and `onLate` errors swallowed; listener removed when `op` settles first.
- `stallable` (:194): `op` always runs; the limit is armed only once the stop has aborted (`sourceTest.clock` in tests, else global timers `unref`'d); gives up only if the timer fires while `op` is pending.
- `abandonReason` (:84), `withSourceStop`/`currentSourceStop` (:229/:234, an AsyncLocalStorage; `withSourceStop(undefined, fn)` keeps an outer stop), `noteAbandonedRead` (:247), `sourceFolderOutstanding` (:259, same `dirname`), `sourceReadsOutstandingUnder` (:266), `abandonedReadsOutstanding` (:277).
- Extra internal exports (not in the plan, used by atomic.ts): `stallWatch` (:95, the re-armable limit) and `sourceClock` (:74).
- The registered "settled" promise of an abandoned read includes its `onLate` (so a late handle is closed before `sourceReadsOutstandingUnder` resolves).

**Step 2b — `fs/atomic.ts`**
- `CopyOptions.stop?: AbortSignal` (:207).
- The O_NOFOLLOW open goes through `stallable(stop, "open", src, …, { onLate: (h) => h.close() })` (:230).
- `sourceTest.before("copy", src)` through `stallable` after the temp file is open, before the streams (:238); R454 kept (nothing awaits between making the streams and the `for await`).
- The stall limit (`stallWatch`, :253): armed when/once the stop aborts, re-armed on every chunk the `hasher` receives (:264); when it fires, `hasher` and `out` are destroyed with `SourceAbandonedError(stop.reason, "copy")` and `noteAbandonedRead(src, <raw's "close">)` is called.
- In both catch paths, when abandoned, `srcFh.close()` is started and NOT awaited (:242, :313); the error rethrown is the `SourceAbandonedError`.
- New `hashSource(path, { stop, rule })` (:326) returning `{ sha256, bytes }`: "at-once" (default) through `abandonable`, destroying the stream on abandonment; "when-stalled" with the per-chunk limit.
- `import/common.ts:59` `sha256File(path, opts?: { stop?; rule? })` as pinned; it delegates to `hashSource`.

**Step 2c — `repo/state.ts`**: `Turn.stop: AbortController` (:148, a new one per turn, :343); `RepoCore.turnStop()` (:250); `askRunningTurnToEnd(reason)` (:259, no-op when idle); the `drain` given to `onClose` first calls `askRunningTurnToEnd(new LibraryClosedError())` (:242).
**`repo/projects.ts:579`** `lockAtOnce` non-idle branch: `core.askRunningTurnToEnd(new ProjectLockedError(projectId))` before `serialNext`.

**Step 2d — `repo/mutate.ts`**: `Tx.sourceStop()` (interface :160, impl :229: the turn's stop and `currentSourceStop()`, `AbortSignal.any` only when both exist); `copyFile` passes `stop` to `copyFileAtomic` (:293).
**`repo/sources.ts:617`** the linked file's hash: `sha256File(abs, { stop: tx.sourceStop(), rule: "when-stalled" })`.
**`index.ts`** exports `SourceAbandonedError`, `SourceFolderNotAnsweringError`.

## Found in the code that the plan did not expect (no ruling needed)
- `repo/sources.ts` has its OWN local `sha256File` returning `{ sha256, bytes }` (it was :454), not import/common.ts's. I made it delegate to the new `hashSource` with the same options, and line 621 (now :617) calls it as the plan writes. import/common.ts cannot be imported from repo/ without a cycle, which is why the shared body lives in `fs/atomic.ts`.
- `projectDataKey` throws `ProjectLockedError` for a locked project (it does not return null): the tests assert that, plus the ring's buffer being all zeros.
- A library's `close()` called from inside a change is refused (`CloseInsideChangeError`, R551 M2), so the "close during a change with no source read" case holds the change at a gate and closes from outside.

## Small choices beyond the letter (please look)
1. The copy's stall limit is re-armed on every chunk the hasher receives (as the plan says) AND after each of our own writes to the temporary file completes (atomic.ts:292). Reason: under back-pressure a slow LIBRARY disk stops the source being read; without this, a stop plus a 30 s slow write to the library's own disk would cut a copy whose source answers. This only makes the cut rarer; "no limit before a stop" is unchanged.
2. `lockAtOnce` asks the running turn to end for any project's lock, encrypted or not, as the plan places it (the non-idle branch). Locking an unencrypted project therefore also arms the stall rule of a stuck copy.

## Tests (each run first: all three files failed for the right reason, "Cannot find module './source-stop.js'")
`fs/source-stop.test.ts` (11): the plan's seven by name, plus "the stall limit is thirty seconds, and the errors say so in plain words", "abandonable: a read that answers before any stop returns its value, and its abort listener is removed", "abandonable: the seam holds the read before the operation starts; a late rejection and a failing onLate are swallowed", "stallable: an already aborted stop still runs the read, under the limit".
`fs/atomic-abandon.test.ts` (8, FIFO, skipped on win32 except the regular-file one): the plan's "abandoned while its source read is held" and "with noFollow … close is not awaited" as one `it.each` over noFollow false/true; "abandoned while the source is still opening … late handle is closed" over noFollow true/false; "re-arms the stall timer on every chunk"; "a stop that never aborts … identical"; "sha256File: abandoned at once …"; plus "sha256File when-stalled: given up only once the limit runs out after the stop; an answering hash finishes".
`repo/copy-abandon.test.ts` (7): the plan's seven by name.
Behaviour checks beyond "module missing", done by temporarily breaking the code and restoring it: without the lock's `askRunningTurnToEnd`, 3 copy-abandon tests fail; with the source handle's close awaited and no per-chunk re-arm, the noFollow abandon test and the re-arm test fail.
Holds: every hold is released in `onTestFinished` and by a `letGoBeforeClose` list emptied first in `afterEach`; FIFO writers are closed first in `afterEach`, which then awaits `sourceReadsOutstandingUnder`. No product wait uses a real timer; `within`/`until` are failure bounds only.

## Researcher-visible sentences
None shown on a screen by this task. New error messages (engine): "A file being brought in was let go before it answered." and "The folder did not answer." (both as the plan pins them).

## Existing tests changed
None.

## NEEDS A RULING
None.

## Runs (last summary line of each; each single file, `nice -n 10`)
- fs/source-stop.test.ts — Tests 11 passed (11)
- fs/atomic-abandon.test.ts — Tests 8 passed (8)
- repo/copy-abandon.test.ts — Tests 7 passed (7)
- fs/atomic.test.ts — Tests 23 passed (23)
- repo/key-lock-race.test.ts — Tests 11 passed (11)
- repo/lock-stop.test.ts — Tests 5 passed (5)
- import/attach-closing.test.ts — Tests 5 passed (5)
- repo/txn-completion.test.ts — Tests 9 passed (9)
- repo/closed-library.test.ts — Tests 6 passed (6); repo/close-inside-change.test.ts — 3 passed (3); repo/linked-file.test.ts — 9 passed (9); import/attach.test.ts — 69 passed (69)
- apps/library-service close-during-attach.test.ts — Tests 14 passed (14)
- `pnpm --filter @ao/library typecheck` — clean (no output after `tsc -p tsconfig.json`)

minor (deferred): `repo/sources.ts:960` (re-checking a linked file in the reconnect change) still hashes without a stop; not in the plan's list.
