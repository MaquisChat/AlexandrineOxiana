# Round 28, FR-825 point 4: the second look

**Verdict: READY.**

Branch `fr-825-transcript-memory`, worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`. At the start HEAD was
cf2ee22 and `git status --short` was empty. At the end both are the same. I committed nothing.

I read the rulings (`task-R28-fix-rulings.md`: the rules at the top, Part 1 and the last section; `task-R28-rulings.md`
Part 1), the first review, the fixer's report, the fix round's diff (`4d157b3..HEAD`, one commit) and the code it pins
(`worker-client.ts` N1, N4, `takeTexts`, `sealTexts`; `transcribe.py` and `jobs.py` around the in-memory return).

Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`, named
`FR825P4-look-*.log`. The mutation helpers `FR825P4-look-mut.py` and `FR825P4-look-run.sh` are there too.

## 1. The ruled points

| Point | Ruling | State | What I checked |
| --- | --- | --- | --- |
| F1 | Test: a plain project's transcription and an encrypted project's non-transcription job, each answered `done` with empty output, resolve with `files: []` and are recorded done; must fail under O5 | **done** | Test 41. It fails under O5 at case 1 (line 2114). It fails under O5b/A2 (the guard applied to every encrypted job) at case 2 (line 2126). |
| F2 | (b) P2 variant on `JobManager(cancel_after_return=False)`; must fail under M3; STOP if over about 40 lines | **done** | The new pytest is 30 lines, plus a 2-line keyword on `run_job` whose default leaves the other tests unchanged. It fails under M3 with `'done' == 'cancelled'`, and it is the only test that does. |
| F3 | (a) Test 28 asserts 0600 for each sealed file (skipped on Windows); the zeroing and the lone `delete` stay untested | **done** | It fails under O6 (0644), under A3 (0640) and under A4 (no mode passed). O3 and O4 are still not caught, as the ruling allows. |
| F4 | Await the walk at an existing seam, or drop the racy `atLock` look and say which | **done (drop)** | No awaited hook exists on the lock path; I agree with the fixer's reading. The `atLock` look is gone. The test passed 10 of 10 runs in a row, and it still fails under O1. |
| Q3 | (a) `repo/lock-mid-read.test.ts` is not run this round | **done** | Not run by the fixer, and not run by me. |

- **No product file changed.** `git diff --stat 4d157b3..HEAD` names two test files only: `fr825-worker-lock.test.ts` and
  `test_transcribe_cancel.py`. There is no product commit, so the one-commit-per-product-change rule does not apply.
- **Nothing outside the rulings was built.** The only extra is the code comment in test 32, which explains the drop.
- **The typecheck passes** (`FR825P4-look-typecheck.log`).

## 2. Attacks on the mends

1. **F1 / O5.** Caught by test 41, case 1. Case 2 guards something of its own, which three mutations show:
   - A2 (O5b): the guard applies to every job of an encrypted project. Caught at line 2126.
   - A6: `capture.download` is added to `TEXT_RESULTS`. Caught: `returnText` was sent.
   - A8: `encrypted` is derived from `inMemory`. Caught at line 2128.
2. **F2 / M3.** I moved the last `ctx.check_cancelled()` below the in-memory return, leaving it in front of the file
   writes. Only the new test fails; P2 still passes.
   - The test pins the handler's own order, not the manager's: it asserts the manager's flag is `False`, and with that
     flag `jobs.py:_run` never turns a returned result into `cancelled`.
   - Removing the check entirely (A5) fails both the new test and the old file-path test.
3. **Test 32.** I ran it 10 times in a row in one foreground command (`-t "32\. "`): 10 of 10 passed
   (`FR825P4-look-t32-1.log` to `-10.log`).
   - The racy assertion was dropped, not made deterministic.
   - What remains is still worth its name. It checks:
     - `ProjectLockedError`;
     - nothing was sealed at any seam (`atSeams` equal to `[]`);
     - nothing is under the final folder;
     - nothing plain is left;
     - the job is cancelled-locked and kept.
   - O1, the `endIfCut` removed between `takeTexts` and the write, still fails it.
4. **0600.** O6, A3 and A4 each fail test 28 at line 1749. The mode is read through `stat` inside the finish step, while
   the sealed files exist, so the check does not depend on timing.

No probe file beyond the mutations was needed: each of the four questions was answered by a mutation of the product
line. I created no `zz-probe-` file in the worktree.

## 3. Findings

None. The fix round's mends hold, and every ruled point is done as ruled.

Not findings, but noted:

- O3 (`plain.fill(0)` removed) and O4 (the lone `delete state.result.texts` removed) are still not caught. The rulings
  accept this, and the coordinator lists them on the FR-825 entry.
- Test 41, case 1 replaces the transcription's real finish step with a stand-in, so it checks N4's scope only and not
  how the transcript store takes an empty file list. That part is unchanged from the base and outside this round.

## 4. Mutation table

Each mutation was made alone in the product file, the named test file was run (the fr825 runs used `-t "FR-825 point 4"`,
O1 used `-t "32\. "`), and the file was restored with `git checkout --`.

| # | Mutation | Test file | Caught? | By |
| --- | --- | --- | --- | --- |
| M3 | `transcribe.py`: the last `check_cancelled` moved below the in-memory return | test_transcribe_cancel.py | **caught** (was not) | the new `test_return_text_the_handler_itself_sees_the_cancel_before_returning_text` |
| O3 | `plain.fill(0)` removed | fr825 | not caught | accepted by the rulings (F3) |
| O4 | `delete state.result.texts` removed on its own | fr825 | not caught | accepted by the rulings (F3) |
| O5 | N4 without `inMemory &&` | fr825 | **caught** (was not) | test 41, case 1 |
| O6 | sealed files 0644 | fr825 | **caught** (was not) | test 28 |
| O8 | `written.push` after the seam | fr825 | not caught | equivalent in production (the first review; not ruled) |
| O13 | `inMemory` by `job.inputEncrypted` | fr825 | not caught | equivalent in practice (`repo/sources.ts:610`; the first review; not ruled) |
| O1 | the `endIfCut` before the write removed | fr825 (test 32) | caught | test 32 |
| A1 | N4 guarded by `job.type === "audio.transcribe"` instead of `inMemory` | fr825 | caught | test 41, case 1 |
| A2 | N4 guarded by `(inMemory \|\| dataKey !== null)` | fr825 | caught | test 41, case 2 |
| A3 | sealed files 0640 | fr825 | caught | test 28 |
| A4 | `writeFileAtomic` without a mode | fr825 | caught | test 28 (`644`) |
| A5 | the last `check_cancelled` in `transcribe.py` removed | test_transcribe_cancel.py | caught | the new test and `test_cancel_in_the_last_flagging_call_stops_before_anything_is_written` |
| A6 | `capture.download` added to `TEXT_RESULTS` | fr825 | caught | test 41, case 2 (`returnText` sent) |
| A8 | `encrypted: inMemory !== undefined` | fr825 | caught | test 41, case 2 |

## 5. The new tests

- **Test 41.**
  - Each case asserts what the name says: no `returnText` sent, a resolved result (not an error), `files` equal to
    `[]`, and the journal record `done`.
  - It cannot pass for the wrong reason: the result is checked with `not.toBeInstanceOf(Error)` before its fields are
    read.
  - It has no wait other than the client's own.
- **The new pytest.**
  - It asserts that the flagging ran to its last check, then `cancelled`, `result is None`, and no output folder.
  - It is deterministic: the cancel is set synchronously inside the last flagging check.
  - It relies on the manager honouring `cancel_after_return=False`. If `jobs.py` ignored the flag, the test would still
    pass even though it then guards nothing; but that is a change to `jobs.py`, not a single mutation of the handler.
- **Test 28's mode check** reads the mode with `stat` inside the finish step. It has no wait and is skipped on Windows.
- **Test 32.** Its walks run after `submit` ends. The `until` wait on `atLock` is gone, and it has no fixed wait.

## 6. The runs (each alone, in the foreground, at `nice -n 10`; nothing timed out)

| File | Result | Slowest test |
| --- | --- | --- |
| `src/fr825-worker-lock.test.ts` (whole file) | 56 passed, 81.7 s | "25c. (R866 2) a lock while the job is being sent …", 5.2 s |
| `services/media-worker/tests/test_transcribe_cancel.py` (`-m "not slow"`) | 11 passed, 0.27 s | `test_uncancelled_stand_in_writes_its_outputs`, 0.07 s |
| `src/fr825-worker-lock.test.ts -t "32\. "`, 10 times | 10 of 10 passed | (one test) |
| `pnpm --filter @ao/library typecheck` | exit 0 | |

I did not run `src/repo/lock-mid-read.test.ts`.

## 7. Questions for the coordinator

- **QA. The new pytest relies on `JobManager` honouring `cancel_after_return=False`.**
  - (a) Leave it as it is.
  - (b) Add one line asserting that a handler returning after a cancel on such a manager ends `done`, so that the
    flag's meaning is pinned next to the test.

  **Recommendation: (a).** The flag is pinned by `test_tools.py:1058` and by the tool-install tests.
- **QB. F4's dropped "at the lock" look.**
  - (a) Accept the drop.
  - (b) Ask for a synchronous look inside `onProgress(1)`.

  **Recommendation: (a).** No single product mutation that I or the fixer found would be caught by such a look, and the
  remaining guards catch O1.

## 8. State at the end

- `git -C /home/user/AlexandrineOxiana/.claude/worktrees/fr-825 status --short` is empty, and HEAD is cf2ee22.
- Every mutated file was restored with `git checkout --`.
- No probe file was created in the worktree.
- My scratch files, which all stay, are:
  - `FR825P4-look-*.log`;
  - `FR825P4-look-mut.py`;
  - `FR825P4-look-run.sh`.
- The `FR825P4-look-A5.log` mutation run was repeated once by mistake into `FR825P4-look-M3.log`. The real M3 run then
  overwrote that log, so `FR825P4-look-M3.log` holds the M3 result.
