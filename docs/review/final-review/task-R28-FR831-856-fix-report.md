# Round 28, branch `fr-831-856-bulk`: the fix round's report (rulings Part 4, key FR831-856)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-1b`, branch `fr-831-856-bulk`. Started at 2f5f272 (checked:
head 2f5f272, `git status --short` empty). Head now bc842e2. Nothing was pushed. Logs are in
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`, all named
`FR831-856-fix-*`.

## Commits (in order)

1. 3725833 PRODUCT, commit A (F-1): a place the lock held during the run's own last removal is released at the run's end.
2. 432ecab PRODUCT, commit B (Q4): with an unpacking still in flight, a place whose empty file a lock-time removal took is
   held again (the real run's helper and the dry scan's end).
3. 46a4fb4 tests only (F-4, F-6).
4. 675ed56 tests only (F-2, F-3, F-5).
5. bc842e2 tests only: a type fix in the Q4b test of commit B (see "Uncertain and notes").

Each commit ends with the two given trailers. No model name appears anywhere else.

## Product changes (only `packages/library/src/import/bulk/run.ts`; 41 lines added, 2 removed, comments included)

- Commit A. One private helper on `Run`, `releaseAfterCleanup()`, called at both places where `await this.cleanup()`
  is followed by the removal of the `cleanupAtLock` listener (the suspended end and the usual end), directly after that
  removal. As A made it: if `this.cutAtLock`, `heldTemp.has(this.workName)` and not `unpackingInFlight(this.workName)`,
  `releasePlace(<library>/.tmp/<workName>)`. `cleanup()` is not changed.
- Commit B. The same helper gains the in-flight arm: when an unpacking IS in flight and no regular file lies at the
  path (`lstatSync` gives nothing, or a folder), `holdPlace(dir)`; a regular file there (the empty file) is left as it
  is; an unreadable path is left as it is (as `cleanup`'s own `lstatSync` does). The dry scan's end line
  (`if (cutAtLock && heldTemp.has(name) && !unpackingInFlight(name)) releasePlace(dir);`) gets the same arm, written
  out inline (no new module function), with a comment.
- Bound check: only the helper, its two calls, and the dry scan's end arm changed. `cleanup()`, `cleanupAtLock`,
  `ensureWorkDir` and `tmp-registry.ts` are untouched. The H2, H3, H4 tests (P2, P3, P4) and
  `fr825-bulk-lock.test.ts` are unchanged and green (`FR831-856-fix-A-825.log`, `FR831-856-fix-B-825.log`,
  `FR831-856-fix-final-825.log`). No sentence a person sees was added or changed.

## Per ruled point

All new tests are in `packages/library/src/import/bulk/fr831-dry-lock.test.ts` (describe "FR-825's real run at a lock
(Ruling R928 Part 4 Q4)") or `packages/library/src/import/bulk/fr837-bulk-copies.test.ts` (describe "FR-856, a merge
refused at the recheck").

### F-1 (product, commit A)

- Test P4b, "a lock during the run's own last removal: once the run has ended, nothing lies at the path and its name is
  no longer held" (the reviewer's PR1). A finished run in an encrypted project whose adapter left `copy.bin` at the work
  folder's root; `fsp.rm` of the work folder held; `lockProject`; the removal let go. Asserts: place `none`, name not in
  `heldTemp`, `isStaleWorkDir` true, no `batch-*` left, nothing plain.
- Seen failing at 2f5f272 for the right reason: place `none` passed, then `heldTemp.has(name)` was true
  ("expected true to be false"), `FR831-856-fix-A-fail.log`. Passing after A, `FR831-856-fix-A-pass.log`.
- Mutations at the final head: drop the helper's call on the usual end: P4b fails ("expected true to be false") and Q4a
  fails (`FR831-856-fix-mut-A2.log`). Drop the call on the suspended end: P4c fails (`FR831-856-fix-mut-A1.log`).

### Q4 (probe first, then commit B)

- Probe Q4a (kept as a test), the real run: an encrypted project, b.zip's unpacking held at its room check through the
  existing `bulkSpaceSeams.freeSpace` seam; the batch cancelled (the unpacking is given up but stays in flight);
  cleanup's `fsp.rm` of the work folder held through the existing `beforeRm` seam; `lockProject`; the removal let go.
- What the probe showed at commit A's head: after the run's end the name WAS held (`heldTemp.has` true) and NOTHING lay
  at the path ("expected 'none' to be 'held'", `FR831-856-fix-Q4-probe.log` and `FR831-856-fix-Q4-probe-2.log`). A
  throwaway soft-assertion run (`FR831-856-fix-Q4-probe-soft.log`, the file restored at once) also showed that the late
  unpacking's `mkdir` of `.tmp/batch-<id>/zip-1` then succeeded under the lock. That is what the ruling describes, so
  commit B was made.
- Probe Q4b (kept), the dry scan: a hand-made adapter wraps the folder adapter, gives up its own scan while b.zip's
  unpacking is held (so the dry scan reaches its `finally` with that unpacking in flight and not cut by the lock), the
  dry `finally`'s `fsp.rm` held, `lockProject`, the removal let go. At commit A's head: name held, place `none`
  (`FR831-856-fix-Q4b-probe.log`).
- After commit B both pass (`FR831-856-fix-B-pass.log`). Both assert: after the end, name held and the place is the
  empty file, nothing plain; when the unpacking answers, the release seam names the place, no `mkdir` under the name
  succeeded after the lock, place `none`, name not held, no folder left, nothing plain.
- Mutations at the final head: drop the run helper's `holdPlace` arm: Q4a fails ("expected 'none' to be 'held'",
  `FR831-856-fix-mut-B1.log`). Drop the dry scan's `holdPlace` arm: Q4b fails, same message (`FR831-856-fix-mut-B2.log`,
  again after the type fix `FR831-856-fix-mut-B2b.log`).

### F-4 (tests only)

- Test P4c, "a lock during a SUSPENDED run's own last removal: nothing plain once lockProject has returned; after the
  run's end nothing lies at the path and its name is no longer held" (the reviewer's PR2, with PR1's last assertions
  added as the rulings say). Asserts the copy is listed before the lock, nothing plain at once after `lockProject` is
  called, state `paused`, then place `none` and name not held.
- Mutation O4 (listener removed before `cleanup()` on the suspended end only): P4c fails, "expected
  ['.tmp/batch-<id>/copy.bin'] to deeply equal []" (`FR831-856-fix-mut-O4.log`). Also caught: drop the helper's
  suspended-end call ("expected true to be false", `FR831-856-fix-mut-A1.log`).

### F-2 (tests only)

- Test R1s, "(refused first; design F: q2 carries q1's DOI). the refused item's placeholder is not put back: q2,
  imported after that recheck, is stored once with its own line, not as a duplicate". Asserts: `finished`, no
  `deniedByRules`; one line each for q1, q2 and a4; one `import.merge` deny audit; q1 `failed` with its reason; q2
  `created` or `needs-review`; q2 and a4 stored once; q1's bytes in no source; counts `failed: 1, merged: 0,
  duplicates: 0`.
- Mutation F15 (the reviewer's exact one, the placeholder put back before `itemError` in the new catch): R1s fails, q2's
  line is `failed` with "an unexpected error (NotFoundError)" (a merge into the never-stored placeholder),
  "expected ['created', 'needs-review'] to include 'failed'" (`FR831-856-fix-mut-F15.log`; the probe runs before the
  final assertions: `FR831-856-fix-R1s-probe-2.log` at head, `FR831-856-fix-R1s-probe-F15.log` under F15).
- Deviation, and why: the design's literal set-up (q2 in the same group, sharing q1's DOI, with the other writer's
  source carrying that DOI) cannot test this. Tried first (`FR831-856-fix-R1s-probe.log`, with a throwaway diagnostic
  line in `recheck`, restored at once, `FR831-856-fix-R1s-debug.log`): q2 meets q1's placeholder at its own import, the
  group is stored there before any other writer, and q2 then merges into q1's own source; and in any case `recheck`
  filters placeholders out, so a placeholder put back cannot touch an item of the same recheck loop. What F15 can harm is
  an item looked at after that recheck. So in R1s the other writer's source carries only q1's ISBN (stored before q2 is
  yielded), q1 carries the DOI and that ISBN, q2 carries q1's DOI: q2's import meets q1's placeholder, the group is
  stored (the recheck merges q1 into the ISBN source and is refused), and q2 is looked at again. The archive test
  adapter's `Entry` gained an optional `isbn` (test helper only; no existing test changes behaviour). R1s has its own
  set-up and does not use `recheckBatch`.

### F-3 (tests only)

- Test R2K-group, "a key wiped while the GROUP store decrypts, in an encrypted project, is the lock: no item of the
  group gets a line, and the group is not stored item by item". `recheckBatch({matched: [], noOtherWriter: true,
  encrypted: true})` with `hooks.groupThrows` giving a `KeyWipedError`. Asserts: the hook was called; `failed`; the
  report's notes hold the lock's note; no `synthetic:` line and no `failed` line; no "bulk import group store failed"
  debug line; no item's bytes stored.
- Mutation F17 (the reviewer's exact one, from `FR831-856-rev-muts.json`): R2K-group fails, "expected 'finished' to be
  'failed'", while R2K still passes, as the design foresaw (`FR831-856-fix-mut-F17.log`).

### F-5 (optional, tests only)

- R6 widened: after its existing `batchDirs()` assertion it now also asserts that `.tmp` holds nothing at all
  (`FR831-856-fix-R6.log`). The existing assertion is kept. Mutation: drop `cleanup`'s removal of the work folder: R6
  fails (`FR831-856-fix-mut-R6.log`), at the existing `batchDirs()` line, which comes first. I found no product
  mutation that the old line misses and the new one catches; the new line is a stricter end state.
- `BatchSuspendedError` through `h.suspend()` during the merge's change: LEFT. Tried in a few lines (`hooks.merge`
  calls `h.suspend()` then the change, and records what it throws): the change did not throw at all, so no
  `BatchSuspendedError` was reached ("expected undefined to be 'BatchSuspendedError'", `FR831-856-fix-R2S.log`).
  Reaching it would need a copy inside the merge's change that waits on the suspend stop, which this set-up does not
  have. The attempt was removed.

### F-6 / Q3 (b), probe kept, no product change

- Test F6, "a lock between ensureWorkDir's removal and its mkdir: the mkdir fails under the lock's empty file and the
  batch stops on that error, not on the lock (today's behaviour)". The test file's pass-through `node:fs/promises` mock
  gained a `beforeMkdir` seam (cleared in `afterEach`); `lockProject` is called there on the run's work folder.
- What it showed (`FR831-856-fix-F6-probe-3.log`): `workDir()` rejects with a plain `Error`, code EEXIST; the batch ends
  `failed` with 0 items; the run's "bulk import stopped:" debug line names EEXIST, so its note is the "stopped" note,
  NOT the lock's; the record cannot be saved under the lock (after unlock the report reads `interrupted` with no notes);
  nothing at the path, name not held, nothing plain.
- As ruled, the test asserts today's behaviour and its comment says the coordinator lists it with FR-831 and that the
  test changes when that entry is mended. Mutation (the C.1.4b mapping put into `ensureWorkDir`: a failed `mkdir`
  becomes `ProjectLockedError` when `cutAtLock`): F6 fails, "expected undefined to be 'EEXIST'"
  (`FR831-856-fix-mut-F6.log`).

Every mutation was undone with `git checkout -- packages/library/src/import/bulk/run.ts` (all product work was
committed first), and `git status` checked clean of `run.ts` after each.

## Test results (final runs, one file at a time, foreground, nice -n 10)

| File | Tests | Duration | Slowest test | Log |
|---|---|---|---|---|
| import/bulk/fr831-dry-lock.test.ts (changed) | 17 passed | 4.17 s | D1, 417 ms | `FR831-856-fix-final-831b.log` |
| import/bulk/fr837-bulk-copies.test.ts (changed) | 73 passed | 21.96 s | Z1 ("an item stored in a group, then..."), 2920 ms | `FR831-856-fix-final-837.log` |
| import/bulk/fr825-bulk-lock.test.ts | 6 passed | 3.68 s | 5., 480 ms | `FR831-856-fix-final-825.log` |
| import/bulk/bulk.test.ts | 134 passed | 47.36 s | "keeps a batch tag and a batch collection that the user put to use, and says so", 1828 ms | `FR831-856-fix-final-bulk.log` |

Typecheck `pnpm --filter @ao/library typecheck`: exit 0 (`FR831-856-fix-typecheck.log`, the second run; the first run
failed on the Q4b test, see below). No test timed out; nothing was run again for a time-out.
`src/repo/lock-mid-read.test.ts` was not run, as instructed.

Tests added: 7 (P4b, Q4a, Q4b, P4c, F6 in fr831-dry-lock; R1s, R2K-group in fr837-bulk-copies); one existing test
widened (R6), as F-5 allows.

## STOPs and points not done

- No STOP: both product commits stayed inside the bound.
- F-5's `BatchSuspendedError` point: left, as the ruling allows (see F-5).

## Uncertain and notes

- Commit B (432ecab) as committed did not typecheck: Q4b called `.next()` on the adapter's `scan()` result, typed
  `AsyncIterable`. Vitest ran it (it is a generator at run time). Mended in the tests-only commit bc842e2
  (`[Symbol.asyncIterator]()`); the Q4b mutation was run again after it and still fails as before. So 432ecab alone
  fails the typecheck; every commit after it passes.
- F-2's set-up deviates from the design's words, for the reason given under F-2; the coordinator may want to check that
  R1s is accepted as "q2 carries q1's DOI".
- Q4b lives in the "FR-825's real run" describe, next to Q4a, although it is about the dry scan.
- In commit B's arm, an unreadable path (an `lstatSync` that throws) is left as it is, as `cleanup` already does; no
  test reaches that branch.

## git status --short

Empty at head bc842e2.
