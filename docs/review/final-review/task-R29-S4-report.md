# Report: round 29, stage S4 — a lock's working copies are zeroed, not only deleted (FR-828 Part 0, Ruling R882)

Builder's report. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-22`, branch `r29-s4-held-copies`, made
from f71f98b (checked: the worktree was clean; HEAD was f71f98b after the checkout). Not pushed.

**Head: 317bf09.** Three commits, in the design's order:

| Commit | Stage | What |
|---|---|---|
| 154caa4 | 1 | `fs/shred.ts` (`holdTreeForOverwriteSync`, `overwriteDetached`), new `lock-overwrites.ts`, their unit tests |
| 9657206 | 2 | `worker-client.ts` (`onLock`'s one line, the close watch); W1, W1b, W2, W3, W4b, W5, W9, W12 to W16; W5b in the new service file |
| 317bf09 | 3 | `retention.ts` (the destruction's wait); W6, W7, W8; W7's service half |

`git status --short` is empty. No process of mine is left (checked with `ps`).

## 1. What was built, file by file

### `packages/library/src/fs/shred.ts` (+93, -1)
- `holdTreeForOverwriteSync(path, cap): { fds, plain }`. Synchronous, never throws. On `win32` it returns
  `{ fds: [], plain: 0 }` (nothing opened). Otherwise it walks the tree with `lstatSync` (bigint, `throwIfNoEntry:
  false`); it never follows a link. It collects every regular file with its size. A folder more than 16 levels below the
  start is not walked and counts as 1 in `plain`. A link, a FIFO or a socket is skipped (the removal takes it). An
  unreadable folder is skipped. It then sorts the files LARGEST FIRST and opens them through FR-833's
  `openForOverwriteSync` (identity, link count 1, O_NOFOLLOW, O_NONBLOCK) until `cap` descriptors are open. A refused
  open does not use up a place under the cap. Every file refused or over the cap counts in `plain`. If anything throws
  inside, it closes what it opened and returns no descriptors.
- `overwriteDetached(fd): Promise<boolean>`. The asynchronous twin of `overwriteDetachedSync`: `fstat` (bigint) through
  the callback API; if the link count is not 0, it returns `false` and writes nothing. Otherwise it writes zeros in 1 MB
  writes (`promisify(fs.write)`) over the size found now, then `fsync`, and returns `true`. It does not close the
  descriptor. A zero-byte write throws; any I/O error is thrown.
- One paragraph added to the module comment.

### `packages/library/src/lock-overwrites.ts` (new, 223 lines)
- `LOCK_HOLD_CAP_PER_FOLDER = 64`, `LOCK_HOLD_CAP_TOTAL = 512` (exported).
- `holdRemoveAndOwn(path, remove, meta)` with `meta = { root, projectId, at, boundMs, watchClose? }`: the one call.
  It returns nothing and never throws.
- One timer per entry at `meta.at + meta.boundMs`. The zeroing starts there, or at the library's close (the drain),
  and nowhere else.
- `fill`: one file after another. Each file goes through the test seam `beforeFill`, then `overwriteDetached`; a
  `false` result or a throw counts as `failed`. A `finally` closes the descriptor and decrements the held count. Then
  the entry is removed, the log line is written, and `done` resolves.
- `overwritesSettled(projectId, untilMs)` is keyed by the project id alone. It starts nothing, never rejects, and
  counts an entry that has not started as pending.
- The drain (built in `own` through `watchClose`) starts every entry of that root and waits at most the entries' bound.
  Its comment gives the true reason (judge F9).
- `heldCount()` and `entryCount()` (readings). `lockOverwriteSeams` (`onHold`, `beforeFill`, `capPerFolder`,
  `capTotal`, `log`) is read only under `NODE_ENV === "test"`.

**The order inside `holdRemoveAndOwn`, and what happens at each step that can fail:**
1. `room = max(0, min(capPerFolder, capTotal - heldNow))`.
2. `holdTreeForOverwriteSync(path, room)`. Then `heldNow += fds.length`, then the test seam `onHold(path)`. On any
   throw here (only the seam can throw), every descriptor is closed with `closeSync`, `heldNow` is decremented, and
   those copies count in `plain`.
3. `remove()` in its own `try`. A throw is swallowed. Names that stay keep a link count above 0, so the zeroing never
   writes into them (they count in `failed`). The removal ALWAYS runs, whatever happened in step 2.
4. If nothing is held, `report(plain, 0)` runs and the call returns. Nothing is registered.
5. `meta.watchClose?.(drain)` in its own `try`. If it fails, there is no drain for that library, and the entry still
   starts at its timer.
6. `own()`: it builds the entry, sets the timer, and does `entries.add(e)` LAST. If `own` throws (it cannot in
   practice), the descriptors are closed (`giveUp`), counted, and the line is written. Registering last means that a
   registered entry's descriptors are closed only by its own fill: no descriptor number can be closed twice or reused
   under a running fill.

### `packages/library/src/worker-client.ts` (+14, -1)
- `onLock`, in this order:
  1. `if (cut.at) return;`
  2. `cut.at = Date.now(); cut.by = "lock";`
  3. `ownRef.proc?.kill();` (S2, unchanged)
  4. `holdRemoveAndOwn(tmp, () => holdPlace(tmp), { root, projectId, at: cut.at, boundMs: LOCK_CANCEL_BOUND_MS,
     watchClose: this.watchClose });` (one line in place of `holdPlace(tmp)`)

  Steps 1 to 3 are today's code. Step 4 never throws.
- `watchClose`: a private arrow field. It registers ONE `onClose(lib, { drain, holdsTurn: () => false })` per library,
  using a module-level `WeakSet<Library>`, the same shape as `retention.ts`'s owner drain.
- Nothing else in the file changed: no `writerEnded`, no `lockOwn`. `processesEnded`, `settledFor`, the tails and
  `close()` are untouched.

### `packages/library/src/retention.ts` (+4)
- In `attemptOnce`, right after `await endJobsOn(ending, LOCK_CANCEL_BOUND_MS)` and before the seam
  `betweenPlanAndChange` and the change:
  `if ((await overwritesSettled(projectId, Date.now() + LOCK_CANCEL_BOUND_MS)).pending > 0) throw new Error("a working
  copy of this project is still being overwritten");`
- It runs once per attempt. It is a plain `Error`, so the attempt loop passes it through (it retries only
  `DestroyPlanStaleError`) and `errors.ts` gives the general sentence.

## 2. The twelve rulings

1. **One timer (P0-1, F5): done.** No `writerEnded` and no `lockOwn`; `holdRemoveAndOwn` returns nothing. W4 and W4c
   are not built, and neither are M5 and M7. W4b is named "the zeroing starts at the bound, not inside the lock" and also
   catches the timer started at the lock (X7 below).
2. **One call that holds, removes and registers and never throws (F4): done** (`holdRemoveAndOwn`). The removal runs
   even when the hold throws, which a seam test shows (unit test, and W1b's second case).
3. **Largest first under the cap (F2): done.** W12 has the judge's assertion: with the cap at 8, the large `in/` copy is
   among the zeroed ones. A unit test makes the directory's LAST-listed file the biggest, so its bite does not depend on
   the order of entries in the directory.
4. **Caps 64/512, exported: done.**
5. **Wait keyed by the project's id alone (P0-8, F3): done.** The root is used only by the drain.
6. **Counted, closed, one line of numbers: done.** The library has one existing way to put a line in the app's log:
   `process.stderr.write` (`device-notices.ts:61`). The shell writes every standard error line of the service to its
   log (`apps/desktop/src-tauri/src/service.rs:254-259`, `log(&line)`). `worker-client.ts` and `destroy-jobs.ts` write
   no log line. I used that same way; I did not invent one. The line is:
   `A lock deleted <n> working files of a job without overwriting them, and <m> overwrites of working files failed
   (FR-828).` It holds numbers only: no path, no name, no project id. It is written once per entry, at the end of its
   zeroing, and only when a count is above 0. When nothing could be held at all, it is written at once. Tests read it
   through `lockOverwriteSeams.log`. It does not start with the shell's `plain_reason` prefixes, so it is never shown as
   a reason on a screen.
7. **The destruction's wait (P0-6): done.** W7 checks that the attempt loop does not retry: the rejection is a plain
   `Error` (not `DestroyPlanStaleError`) and comes within bound + 1 s. Mutation X6 (throwing a stale-plan error) is
   caught.
8. **The close (P0-5) and F9: done.** The drain starts every entry of the library that has not started, waits at most
   the bound, and lets the rest go on in the background. Its comment says that the worker client's close (which comes
   before the library's) has killed the helper processes, and that a job on the HTTP path may still be alive (design H3).
9. **The four test fixes (F6): done.** W2 and W3 each hold a second ordinary file and assert that it reads zeros. W1b
   takes the order from `lockOverwriteSeams.onHold` and the stand-in launcher's recorded kill. W13 asserts
   `heldCount() === 0` and that no `/proc/self/fd` entry points at the test files' inodes. W14 asserts that no entry
   under the CHILD's `/proc/self/fd` points at the held file's inode.
10. **Not built: done.** Nothing in `import/bulk`, `destroy-jobs.ts`, `lockProject`, `processesEnded` or `settledFor`.
11. **Windows: done** (W16, and the unit test).
12. **W5b in a new service file: done** (`fr828-service-lock-overwrite.test.ts`). `fr825-service-lock.test.ts` is not
    edited.

## 3. The tests, each seen to fail by an assertion before its code

Logs in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`. The
pre-code runs were against stubs: stage 1's functions returned nothing (`S4-1.log`, `S4-3.log`, `S4-4.log`); stage 2
ran against the base worker client (`S4-7.log`, `S4-9.log`); stage 3 ran against the base `retention.ts`
(`S4-14.log`, `S4-15.log`). Times are from the final runs (`S4-final-13.log`, `S4-final-9.log`). Vitest prints no time
for a test under 300 ms.

**Shred unit tests** (`fs/fr828-held-copies.test.ts`, 15 tests, 128 ms in all). 13 failed first, for example:
- "after the name is gone: zeros over the size found at the write": `expected false to be true`
- "an I/O error is thrown out": `promise resolved "false" instead of rejecting`
- "F2: the LARGEST files first": `expected [] to have a length of 3 but got +0`
- "B1: a file with a second name": `expected +0 to be 1`
- "a cap of 0": `expected { fds: [], plain: +0 } to deeply equal { fds: [], plain: 2 }`
- "stops descending at 16": `expected [] to deeply equal [ 2278033n ]`

Two passed on the stubs because they are guards for faults only the real code can have: "writes nothing while a name
still reaches the file" (it catches M3b) and the Windows unit test (it catches M19).

**`lock-overwrites` unit tests** (in `fr828-lock-overwrite.test.ts`):

| Test | First failure | Time |
|---|---|---|
| caps are 64/512 | (passed on the stub: the constants existed) | <300 ms |
| opens before the removal, zeros at `at + bound`, not before | `expected [] to deeply equal [ true ]` | 409 ms |
| the hold throws: the names still go, descriptors closed, one line | `expected [] to have a length of 1 but got +0` | <300 ms |
| the removal throws: no throw; named files never written | `expected [Function] to not throw an error but 'Error: a removal that fails' was thrown` | <300 ms |
| the per-process cap | `expected +0 to be 8` | <300 ms |
| P0-4: numbers only in the line | `expected [] to have a length of 1 but got +0` | <300 ms |
| without the seam the line goes to standard error | `expected [] to have a length of 1 but got +0` | <300 ms |
| P0-8: keyed by project id; bounded | first a time-out; rewritten, then `expected [] to have a length of 1 but got +0` | 410 ms |
| an entry not yet started counts as pending | `expected { pending: +0 } to deeply equal { pending: 1 }` | 1 011 ms |
| the close's drain | `expected [] to have a length of 1 but got +0` | 610 ms |
| a fill that fails on one file goes on | `expected [] to have a length of 2 but got +0` | <300 ms |

**Engine tests** (fake launcher from `fr828-own-process.test.ts`'s pattern, encrypted project):

| Test | First failure | Time |
|---|---|---|
| W1 | `expected +0 to be 1` (nothing held) | 2 193 ms |
| W1b (order kill, hold, removal) | `expected [ 'kill', …(1) ] to deeply equal [ 'kill', …(2) ]` | 2 081 ms |
| W1b (the hold fails: the names still go) | `expected [] to deeply equal [ [ 1, +0 ] ]` | <300 ms |
| W2 | `expected +0 to be 1` | 2 051 ms |
| W3 | `expected +0 to be 2` | 2 084 ms |
| W4b | `expected [] to have a length of 1 but got +0` | 2 074 ms |
| W5 (256 MB) | `expected +0 to be 2` | 3 263 ms |
| W9 | `expected [] to have a length of 1 but got +0` | 2 088 ms |
| W12 | `expected +0 to be 8` | 2 068 ms |
| W13 | `expected +0 to be 4` | 2 090 ms |
| W14 | `expected [] to have a length of 1 but got +0` | 2 116 ms |
| W15 | passed before the code (a guard; it catches M18) | <300 ms |
| W16 | passed before the code (a guard; it catches M19) | 2 365 ms |
| W6 | `expected [ 'change' ] to deeply equal [ 'zeroing released', 'change' ]` | 2 655 ms |
| W7 | `expected 'resolved' to be an instance of Error` | 4 157 ms |
| W8 | passed before the code (a guard; it catches M12 and the root key) | 2 125 ms |
| W5b (service) | `expected +0 to be 1` (nothing held) | 3 823 ms |
| W7 (service) | `expected 200 to be 500` | 5 704 ms |

W5 measured: the lock's synchronous part 5 ms, the largest event-loop pause during the zeroing 2 ms, the zeroing
134 ms.

## 4. Mutations (each alone, restored with `git checkout -- <file>`)

Script: `S4-mut.py` and `S4-mut.sh` in the scratch folder; one log per run, `S4-mut-<id>-<file>.log`. **None was missed,
and every mutation fails at least one test by an ASSERTION.** Some mutations also make other tests fail by the time-out
of the `afterEach` registry check; those are listed as consequences.

| # | Mutation | Caught by (assertion) |
|---|---|---|
| M1 | no hold in `onLock` | W1 `expected +0 to be 1`; also W1b, W2, W3, W4b, W5, W9, W12-W14, W6-W8 |
| M2 | the hold after `holdPlace` | W1 (zeros false), W1b `['kill','hold, names there: false',…]`, W2, W3, W5, W12, W13 |
| M3 (open) | link-count check removed at the open | W2 `expected 2 to be 1`; unit B1 `expected +0 to be 1` |
| M3 (write) | link-count check removed at the write | unit "writes nothing while a name reaches" `expected true to be false`; unit "the removal throws" `expected [ false, false ] to deeply equal [ true, true ]` |
| M4 | the walk follows links (`statSync`) | W3 `expected 3 to be 2`; unit B2 `expected 1 to be +0` |
| M6 | no timer | W4b `{ pending: 1 }`; every test then fails at its registry check |
| M8 | the synchronous fill | W5 `expected 357 to be less than 120` (largest pause × 3 against the whole zeroing) |
| M9 | the route waits for the zeroing | W5b `expected 'late' not to be 'late'` (see section 7) |
| M10 | no wait in `retention.ts` | W6 `[ 'change' ]`; W7 `'resolved'` |
| M11 (after) | the wait after the change | W6 `['change','zeroing released']`; W7 `expected 1 to be +0` (the change ran) |
| M11 (unbounded) | the wait bounded by an hour | W7 `expected 'late' to be an instance of Error` |
| M12 | the wait over every project | W8 `expected Error … to not be an instance of Error`; unit P0-8 |
| M13 (no drain) | the worker client registers no drain | W9 `expected [] to have a length of 1` (nothing started by the close) |
| M13 (closes) | the drain closes the descriptors without zeroing | W9; unit drain `expected +0 to be 1` |
| M16 | the caps ignored | W12 `expected 21 to be 8`; unit per-process cap `expected 16 to be 10`; unit P0-4 |
| M17 (close) | no close in the fill's `finally` | W13 `expected [ 58, 59, 60, 61 ] to deeply equal []`; unit `expected [ 2, 2, 2 ] to deeply equal [ 1, 1, 1 ]` |
| M17 (stop) | the fill stops at its first failure | unit "a fill that fails" `expected [ true ] to have a length of 2`; W13 and others |
| M18 | a hold at every job's end (plain projects too) | W15 `expected [ Array(1) ] to deeply equal []`; W9, W14, W6, W8 |
| M19 | no Windows branch | W16 `expected 1 to be +0`; the unit Windows test |
| X1 | the removal skipped when the hold throws | unit "the hold throws" and W1b (hold fails): `expected true to be false` |
| X2 | directory order instead of largest first | unit F2 `expected [...] to include 2162773n`; W13 (fill order). **W12 did not catch it in this run**: in W12 the `in` folder may come early in the directory's order. The unit test is the one that pins it. |
| X3 | the per-process cap ignored | unit per-process cap `expected 16 to be 10` |
| X4 | the wait keyed by the root again | W8 `expected Error … not to be an instance of Error`; unit P0-8; many others |
| X5 | the wait placed after the change | = M11 (after) |
| X6 | the error taken for a stale plan | W7 `expected 'late' to be an instance of Error` (retried 3 × 2 s) |
| X7 | the timer started at the lock | W4b `expected 2 to be greater than or equal to 1950`; unit "not before" |
| X8 | the drain closing descriptors without zeroing | = M13 (closes) |
| X9 | the log line carries a path | unit P0-4 `expected '/tmp/…' not to match /[/\\]/` |

Two test fixes came from the mutation runs; both are folded into commit 2:
- W5 first caught M8 only by 124 ms against 100 ms. I added "largest pause × 3 < whole zeroing", which does not depend
  on the machine's speed.
- W5b first caught M9 only by the test's time-out. It now races the route against bound + 500 ms.

I then rebuilt commits 2 and 3 locally so that each stage carries its own tests, and once more to gate the `/proc`
checks on Linux (see section 7). Product code was not changed by either rebuild (checked with `git diff`).

## 5. Final runs (head 317bf09, or bd33d5f for files whose content did not change since)

| Run | Result | Log |
|---|---|---|
| `src/fr828-lock-overwrite.test.ts` | 27 passed | `S4-final-13.log` |
| `src/fs/fr828-held-copies.test.ts` | 15 passed | `S4-final-14.log` |
| `src/fs/fr851-overwrite-opens-what-was-checked.test.ts` (shred.ts changed) | 24 passed | `S4-final-3.log` |
| `src/fr825-worker-lock.test.ts` | 56 passed | `S4-final-4.log` |
| `src/fr828-own-process.test.ts` | 69 passed, 1 skipped (K20, which needs the media worker's Python environment; it skips itself here) | `S4-final-5.log` |
| `src/fr834-destroy-ends-jobs.test.ts` | 39 passed | `S4-final-6.log` |
| `src/fr834-review-fix.test.ts` | 26 passed | `S4-final-7.log` |
| `src/fr837-working-copies.test.ts` | 25 passed | `S4-final-8.log` |
| `src/fr833-*.test.ts` | none exist | — |
| service `src/fr828-service-lock-overwrite.test.ts` | 2 passed | `S4-final-9.log` |
| service `src/fr825-service-lock.test.ts` | 10 passed | `S4-final-10.log` |
| typecheck `packages/library` | clean | `S4-final-15.log` |
| typecheck `apps/library-service` | clean | `S4-final-12.log` |

The library's test files (`S4-final-1`, `-2` and `-4` to `-8`) ran on bd33d5f. Of the files they test, only the two
gated test files differ at 317bf09, and those were run again there (`-13`, `-14`). No test failed by a time-out in any
final run.

## 6. Line counts

- Product: +334, -2. `shred.ts` +93/-1, `lock-overwrites.ts` +223, `worker-client.ts` +14/-1, `retention.ts` +4.
- Tests: +1 404. `fr828-lock-overwrite.test.ts` 912, `fs/fr828-held-copies.test.ts` 260,
  `fr828-service-lock-overwrite.test.ts` 232.

## 7. Where the code differs from the design (and why)

- **W5 uses a 256 MB copy, not 64 MB, and has a second assertion.** Here, a synchronous zeroing of 64 MB took 45 ms
  (measured), so M8 would pass the design's 100 ms bound. With 256 MB and "largest pause × 3 < whole zeroing" the
  mutation fails on any machine speed. The design's 100 ms bounds are kept as well.
- **M9 is tested in the route's form.** On this branch the lock route never awaits `settledFor` (S3 adds that on
  another branch), so "the zeroing inside P4's settle" cannot be seen at the route here. The mutation I ran makes the
  route itself await `overwritesSettled`; W5b catches it. W5b's own bound (bound + 500 ms) also holds once the route
  waits up to 2 s for the job's end (S3).
- **The service file also holds W7's service half.** It checks the 500 answer with the general sentence, that no
  certificate is listed, and that the destruction goes through afterwards. Its stand-in worker refuses any job after the
  first: without that, the job the unlock offers again stays "running" for ever, and the service's close then took
  about 35 s. That 35 s close with an HTTP job held "running" is today's behaviour, not something this stage adds; I
  did not look into it further.
- **The unit tests are in a new file** (`fs/fr828-held-copies.test.ts`), because the FR-851 file mocks `node:fs` for
  the whole file.
- **A too-deep folder counts as 1 in `plain`**, not as its files (they are not walked, so not counted).
- **`overwriteDetached` returning `false`** (a name still reaches the file) counts as a failed zeroing.
- **The `/proc` checks run only on Linux**: W13 and W14 use `it.runIf(linux)`, the two unit `/proc` assertions use
  `if (linux)`, and so does the shred "no leak" test. CI runs the library tests on Ubuntu (`ci.yml`), so they run there.
- **`heldCount()` and `entryCount()` are plain exports** (readings, harmless). The seams are read only under
  `NODE_ENV === "test"`.

## 8. Every timing bound, and why it is safe and still bites

- **Unit "zeros at `at + bound` and not before"** (bound 400 ms): at 150 ms the files still hold their bytes, and the
  zeroing ends at or after 395 ms. Node never fires a timer early by more than about 1 ms. A timer at the lock would
  zero them within a few milliseconds.
- **Unit P0-8**: the other project returns in under 200 ms; it does not wait at all. The same project reports
  `pending: 1` at 400 ms (≥ 390, < 2 000). Margins are large on both sides.
- **Unit "not yet started"**: a bound of 1 000 ms against a waiter of 200 ms.
- **Unit drain**: a bound of 600 ms. The drain took ≥ 590 ms (it waited) and < 1 600 ms (bounded).
- **W4b**: the zeroing starts ≥ 1 950 ms after `t0`. `cut.at` is taken after `t0`, so only timer rounding could make it
  early. It starts < 3 500 ms after (1.5 s of margin on a loaded machine). The mutation measured 2 ms.
- **W5**: the lock's synchronous part < 100 ms (measured 5 ms). The largest pause × 3 < the whole zeroing (2 × 3
  against 134; the mutation gave 119 × 3 against 120). The largest pause < 100 ms (design).
- **W9**: the drain started < 1 500 ms after the lock (it would be 2 000 ms without a drain; measured: tens of ms). The
  close took ≥ 1 900 ms (the drain's own 2 000 ms timer; it cannot fire 100 ms early) and < 2 500 ms.
- **W6**: the release comes 500 ms after the destruction starts, and the destruction took ≥ 490 ms.
- **W7**: the rejection comes ≥ 1 950 ms and < 3 000 ms after the start (`within`). A retry would take ≥ 4 s; an
  unbounded wait never ends.
- **W8**: < 1 500 ms. With the mutations it does not merely run slower: it rejects, which is asserted.
- **W16**: waits bound + 300 ms, then the bytes are still there.
- **W5b**: answers within bound + 500 ms. On this branch the route answers at once (W5b took 3.8 s in all, most of it
  the setup and the wait for the zeroing to start). On the build joined with S3 the route may wait up to 2 s for the
  job's end, which leaves 500 ms of margin. **This is the tightest bound** (see section 9).
- **W14, W6, W7, W8**: the wait for the zeroing to start is bound + 3 000 ms, then a length assertion.

## 9. What I am unsure of

- **W5b on the joined build.** If S3's route waits the full 2 s on a loaded machine, 500 ms of margin may be tight. The
  ruling's "a small margin" is what I used. A reviewer of the join should watch it.
- **The log line goes to the service's standard error.** That reaches the app's log through the shell, by the way
  `device-notices.ts` already uses. No test of the shell proves it for this line; it rests on `service.rs`'s loop over
  every standard error line. The text is plain and has no path, but it is new text in a log (not on a screen).
- **W12 does not by itself pin "largest first"** (directory order). The deterministic unit test does.
- **A lock that comes while the library's close is already running** registers its drain too late to be run by that
  close. The timer still zeroes at the bound while the process lives. This is not tested.
- **The judge's F10 gaps stay as they are**: the walk's snapshot (a file a live writer creates between the walk and the
  removal is only deleted) and network shares (a hidden renamed name keeps the link count above 0, so nothing is
  written). F11 (line numbers) is moot: I found each place by its name.
- This machine runs as root, so permission-based refusals (a 0444 file) behave differently here than on a user's
  machine. No test of mine relies on them.

## 10. Where an adversarial reviewer should attack first

1. **`holdRemoveAndOwn`'s failure paths.** Does any path leave a descriptor open without an entry, or close an entry's
   descriptor twice (a reused descriptor number written with zeros)? Look at `giveUp` and the order in `own()`.
2. **Link-count rule at the write.** `overwriteDetached` checks the count once, before the first chunk. The judge
   accepted this because an ordinary user cannot give a nameless file a name again. Try a removal that fails half-way
   (a read-only subfolder as a non-root user): the files that keep their names must never be written.
3. **The drain.** Its root key against a library moved after the lock; a close that runs while a lock is registering;
   a drain whose timer fires while a fill holds; the HTTP-path writer still alive at the drain (accepted, H3).
4. **The destruction's wait.** It runs on every attempt, before `betweenPlanAndChange`. Look for a path that reaches the
   change without it (another caller of `destroyProjectAssets`?). The internal error's text must never reach a person.
5. **The caps and `heldNow` under many locks in a row.** `heldNow` must never go negative or drift. My tests check it
   per test (the `afterEach` registry check), not over a thousand locks.
6. **The tests' honesty.** W5's ratio; W9's "started by the close" bound; W14's sanity check that the parent itself sees
   the held inode.
