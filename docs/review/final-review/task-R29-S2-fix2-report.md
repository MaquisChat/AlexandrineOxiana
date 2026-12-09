# R29 stage S2: second fixer's report (b7c9d7b..fc9e4a0)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, branch `r29-s2-own-process`.
At the start: HEAD b7c9d7b, branch right, `status --short` empty. Logs are in the scratch folder
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`. All my files
there start with `S2-fix2-`.

Only the four named files changed. Nothing under services/, apps/ or docs/ changed. No sentence a person can see was
added. Nothing was pushed or stashed.

## The ruled points

| Point | State | Commit |
|---|---|---|
| M | done | d2b038f |
| I4 | done (test) | d2b038f |
| E | done | e9de6a6 |
| I1 | done (tests) | fc9e4a0 |
| I2 | done (test), with one addition to the test (see below) | fc9e4a0 |
| I3 | done (option + test) | fc9e4a0 |

### M: every frame that is not allowed kills the helper
- `worker-client.ts`, the reading loop of `runOwnProcess`: one local function, `notAllowed()`. It sets
  `malformed = true` and `decided = true`, then calls `proc.kill()`. The three places now call it:
  - `finals > 0` ("nothing may follow the last frame");
  - the pid guard of `accepted` (the old three lines are now this one call);
  - the last `else`.
- The method's doc comment says so. Outcomes are unchanged (FAILED with the existing sentence). The launcher is
  unchanged for M.
- Stand-in modes `done-first-hold`, `not-json-hold` and `done-extra-hold`. Each sends its frame and then holds.
- Tests: `M: a frame the protocol does not allow kills the process at once (...)`, three cases. B's bound is 60 s in
  all three. Each checks FAILED within 5 s, the helper dead, one process, nothing finished or stored, no plain words,
  and the slot free. For `done-first-hold` the journal must be exactly `queued`, `failed FAILED`. For the other two
  only the last line is checked, because `accepted` was taken there and a `running` line rightly exists.
- First failure, before the build (`S2-fix2-1-tests-first.log`): all three failed with
  `AssertionError: expected 'late' to be an instance of WorkerJobError`.
- Passing after the build: `S2-fix2-2-after-M.log`.
- The kill taken out of its place, one place at a time, by putting `malformed = true; decided = true;` there instead of
  the call:
  - `S2-fix2-mut-M-last.log`: the "frame after the last frame" case fails, `expected 'late' to be an instance of
    WorkerJobError`.
  - `S2-fix2-mut-M-else.log`: the "done before accepted" and "not JSON" cases fail, same message.
  - `S2-fix2-mut-M-pid.log`: the existing P tests (`expected true to be false`) and I4 (`expected 0 to be greater
    than 0`) fail.

### I4: the pid guard's `decided`
- A fake-launcher test. It pushes a wrong-pid `accepted` and a right-pid `accepted` in one synchronous step. Expected:
  a kill, FAILED, the journal exactly `queued`, `failed FAILED`, and the slot free.
- On the code before M it passed, because the guard there already set `decided`. Its failure is shown by the mutation.
- Mutation P2 (`decided = true` taken out of `notAllowed`), `S2-fix2-mut-P2.log`: `AssertionError: expected [
  [ 'queued', undefined ], …(2) ] to deeply equal [ [ 'queued', undefined ], …(1) ]`. A `running` line was written.

### E: an `error` on a pipe ends the reader once
- `job-process.ts`, `readLines` now has an `ended` flag.
  - The `end` listener returns if `ended` is set.
  - A new `error` listener returns if `ended` is set. Otherwise it sets the flag, drops the unfinished line
    (`parts`, `size`, `cut` reset) and calls `on.end()` once.
  - The doc comment says so.
- Test `E: an error on a pipe ends the reader once`. It checks that the reader added exactly one `error` listener. It
  writes "a\nb" and destroys the stream with an error. Expected: lines `["a"]` and `end` once. Then a manual
  `emit("end")` must change nothing.
- First failure (`S2-fix2-1-tests-first.log`): `AssertionError: expected +0 to be 1` (no listener).
- Mutations:
  - E1, the listener taken out (`S2-fix2-mut-E1.log`): `expected +0 to be 1`.
  - E2, the `ended` guard taken out of `end` (`S2-fix2-mut-E2.log`): `expected 2 to be 1`.
- Why the listener count is checked: without it, a missing listener would crash the test run with an uncaught error
  instead of failing by an assertion.

### I1: B's kill after `failed` and after `refused`
- Stand-in modes `failed-hang` and `refused-hang`. Each sends its last frame and never exits.
- Tests `I1: ... (failed-hang)` and `I1: ... (refused-hang)`, in the B test's pattern with the seam at 300 ms. Expected
  within 5 s: the frame's own code (TOOL_NOT_INSTALLED or INVALID_REQUEST), the helper dead, nothing finished, the
  journal's last line failed with that code, and the slot free.
- Both passed on the existing code, as expected for tests of an existing guard.
- Mutations:
  - B2, no `lastFrame()` after `failed` (`S2-fix2-mut-B2.log`): the failed-hang case fails, `expected 'late' to be an
    instance of WorkerJobError`.
  - B3, the same after `refused` (`S2-fix2-mut-B3.log`): the refused-hang case fails, same message.

### I2: an overlong frame marks the run malformed
- Stand-in mode `done-overlong`: `accepted`, `done`, then 1 100 "z" bytes without a newline, then exit 0. The test sets
  `frameMaxBytes` to 1 024.
- **The addition:** written only as the brief describes, the test races. The launcher's kill could land while the
  stand-in still runs, and then the exit is SIGKILL and the run is FAILED even under F2. To make the ordering fixed,
  the test's `afterSpawn` seam blocks this process synchronously (`Atomics.wait` in 5 ms steps, at most 5 s) until the
  stand-in has exited. On Linux that means a zombie, which `alive()` treats as gone. Only then does the engine read
  the pipe. The test also asserts that the helper's exit was `{ code: 0, signal: null }`, which proves the kill landed
  on a process already gone.
- Expected: FAILED, nothing finished or stored, the journal's last line failed FAILED, and the slot free.
- Passed on the existing code.
- Mutation F2, the launcher kills but pushes no `malformed` (`S2-fix2-mut-F2.log`): `AssertionError: expected { …(6) }
  to be an instance of WorkerJobError`. The `done` was taken and stored. So F2 is caught even though M's kill exists:
  under F2 the engine never sees a malformed frame.

### I3: the bound on a standard error line
- `job-process.ts`: the option `logLineMaxBytes` of `defaultJobProcessLauncher` (marked for tests, as `frameMaxBytes`
  is). The standard error reader uses `opts.logLineMaxBytes ?? LOG_LINE_BYTES`, so the default is unchanged. The test
  helper `standinLauncher` passes it through.
- Stand-in mode `long-log`: one standard error line of 1 000 "y", then `done`.
- Test `I3: ...` with a bound of 100. Expected: frames ending in `done` within 10 s, exit 0, and the "y" lines given to
  onLog exactly `["y".repeat(100)]`.
- First failure (`S2-fix2-1-tests-first.log`, the option did not exist yet): `AssertionError: expected [ Array(1) ] to
  deeply equal [ Array(1) ]`.
- Mutation F5 (`Infinity`, `S2-fix2-mut-F5.log`): the same message.

### The mutations together
- Runner: `S2-fix2-mutate.py`. It applies one exact replacement, runs the whole test file, and writes the file back
  byte for byte, checking that its sha256 is unchanged.
- Summaries: `S2-fix2-mut-batch1.txt`, `-batch2.txt` and `-batch3.txt`.
- After the batches, `git diff --stat` was identical to the one taken before them.
- All 10 mutations failed by an assertion. None hit a time-out, and each run had one or more failing tests.
- They ran on the uncommitted final state, so files were put back by the runner, not by `git checkout`, as the brief
  allows.

## Runs at the end (foreground, one at a time, the package's own time-outs)

| Log | What | Result |
|---|---|---|
| S2-fix2-4-final-lib | fr828-own-process + worker-env | 74 passed (2 files), 15.0 s |
| S2-fix2-5-final-typecheck | `pnpm run typecheck`, packages/library | exit 0 |
| S2-fix2-6-final-svc-lock | apps/library-service `src/fr825-service-lock.test.ts` | 10 passed, 20.1 s |
| S2-fix2-7-final-lib-committed | fr828-own-process + worker-env on the committed head | 74 passed, 13.9 s |

Run 7 was added because I fixed a slip after run 4. One of my edits had dropped a space in the existing test name
"K15: a process …". I put it back, it is a string-only change, and run 7 is on the committed state. No test failed by
a time-out.

## How the commits were split
All work was done in the worktree first. Then each commit's version of a file was written to the scratch folder
(`S2-fix2-split.py`, producing `S2-fix2-c1-*` and `S2-fix2-c2-*`). Those versions were placed in the index with
`git hash-object -w` and `git update-index --cacheinfo`, so the worktree never left its final state. The third commit
staged the worktree files as they are.

The intermediate heads d2b038f and e9de6a6 were not run on their own. By construction they hold only the M/I4 parts and
then the E parts.

## Outside the bounds / unsure
- **Outside the bounds:** nothing found.
- **I2's synchronous wait:**
  - It is in the test only, and it relies on Linux's zombie state through `alive()`.
  - On macOS `alive()` cannot see a zombie: it returns true, so the wait runs its full 5 s and the race returns. The
    test would still pass with the product as it is, but it might not catch F2 there.
  - The coordinator may prefer another design.
- **M changes the order in the existing R22 test:** the progress frame before `accepted` now kills the fake helper, and
  the later `accepted` is not taken. The test's outcome (FAILED, no progress passed on) is unchanged, and it passes.
- **Hidden effect of E:** after an `error` on standard output, the engine sees `eof`. If a whole `done` had already
  come and the exit is 0, that run would count as done. This is what the ruling describes (the unfinished line is
  dropped, `end` is called). I mention it only so the effect is seen.

## State
- `git status --short`: empty.
- `git log --oneline -6`:
  ```
  fc9e4a0 Test the exit bound after failed and refused, the overlong frame mark and the log line bound
  e9de6a6 End the line reader once on a read error of the helper's pipes
  d2b038f Kill the helper at every frame the protocol does not allow
  b7c9d7b FR-828 point 4: tests for the guards the review found untested, a slot check after each test, a truer stand-in
  35c739a FR-828 point 4: no line of a helper is held whole in the engine's memory
  7a9a500 FR-828 point 4: a helper that does not exit after its last frame is killed
  ```
- Processes: after the last run, `ps` showed no vitest, no stand-in and no `node -e` process.
- I put no probe file in the worktree.
- I removed nothing from the scratch folder.
