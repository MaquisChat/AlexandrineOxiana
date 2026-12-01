# Review — R19 T4 (wave 3): watched folders (FR-780)

Worktree `.claude/worktrees/kg-3a`, branch `r19-t4-watch`, range `3895f57..e66e47e`. I did not build this work.

## Verdict: READY WITH FIXES

I could not make a watch's stop wait on its own file. A stop with the import held before the change, at stat, sniff, hash or metadata, returns at once. With the import's copy held, the stop returns only after the clock fires. A bring-in rejects `WatchStoppedError`, and a second act queued behind it is refused. The next watch starts "not answering", makes no call, and imports the file exactly once. The lock, the library's close and the plan-letter mutations behave as the plan says. All fixes below are Minor. One unbounded wait remains, but it belongs to FR-783, not to T4 (m4).

## Critical / Important
None.

## Minor (4)

**m1. If the read answers during the take-back, a copy given up by a stop becomes a "problem".** `watch.ts:2058-2069`
- What happens: after the stall, `copyFileAtomic` rejects and the change is rolled back. If the late read settles during that rollback, `sourceReadsOutstandingUnder(realRoot)` is undefined when `importNext` checks it. The `failed` result with "The folder did not answer. Try again when it is reachable." then falls through to `setProblem` and emits a `failed` event.
- Probe P-E (a stop, `fire()`, then the read released at once): the event list shows `failed … "The folder did not answer…"` and 1 problem on the stopping watch. This contradicts section E ("nothing for the file") and press-point 2.
- Effect on the stopping watch: none that anyone sees. The service has no `onEvent`, the problem lives in memory only, and the next start imports the file.
- Probe P-F, a running watch whose copy is given up by ANOTHER project's lock, with the read answering in the same window: the file stays a problem ("did not come in", 0 sources, status "watching") until the file changes or the watch restarts.
- This needs a drive that answers just after the 30 s limit, so it is rare.
- Fix: in `importNext`, treat `failed` with `ATTACH_REASONS.notAnswering` and no outstanding read as "look again". That means `imports.unshift(job); return;`, or a `settling` entry so the file is decided again. Attach only says this sentence after a stop, or for a folder that is still outstanding, so a retry cannot loop.

**m2. The kept-entry deviation is right, but no test pins it.** `watch.ts:675-688`
- Probe P-G, reproducible:
  1. A watch's import holds its hash.
  2. `noteFolderCallOutstanding(inbox, G)`, as the service's own folder check does (R234 I-A).
  3. `stop()`.
  4. The read is released, G stays held.
- Result: with the code as built, the folder is still outstanding (correct). With the plan's letter (overwrite), it reads `folderCallOutstanding(inbox) === false` while G is still outstanding, so the next watch would issue calls beside a stuck one.
- Fix: add P-G as a test. It is in the scratchpad copy listed at the end.

**m3. The tests are narrower than their names and than the plan's F.**
- (a) Holds are released by `onTestFinished` and `letGoBeforeStop`, but by no `finally` (plan F and the dispatch ask for all three). Functionally `letGoBeforeStop` covers it. Under the mutation "no abort at stop", 4 tests fail on their own 10 s limits and no `afterEach` hook times out (40 s run).
- (b) Only the hash step is tested before the change. Probe P-A, an `it.each` over stat, sniff, hash and metadata, passes all four: the stop returns before release, nothing is written, there are no events or problems, and the next watch imports the file once. Add it.
- (c) The bring-in test compares only the register line's `state`. P-B shows the whole line is equal and that a retry after restart works (2 originals). Assert both.

**m4. For the coordinator, FR-783's class, not T4's.** A watch's stop still waits without bound when its import's change, or its register flush, is queued on the library-wide write queue behind ANOTHER caller's copy that nobody asked to stop.
- Probe P-H: project Q has a drag-and-drop copy held with no stop. P's watch picks up a file, then `stop()`. After 2 s the stop is still pending and nothing is armed. It returns only once Q's read is released.
- `Tx.sourceStop` applies only inside a change. Waiting for the turn has no stop.
- In the service this reaches watch restarts (`startWatches` → `stopWatches(s, projectId)`) and the stop that comes with removing a watch.
- It is bounded only by a lock or close, which arms Q's copy.
- The plan places this under FR-783 (ruling 10), so it does not count against T4.

## The two deviations
- **Recording under the real path too: right and harmless.** A running watch always has `realRoot === root`: `checkRoot` stops with `notWhereChosen` otherwise (`watch.ts:1433`), so the `Set` collapses to one key. Before `checkRoot`, `realRoot` is `root`. It does match `standaloneIo`'s second check (`:2788`).
- **Keeping an existing entry: right, and the plan's letter would be a fault** (m2, probe P-G).
  - The merged entry settles only when both reads have settled. Each read's `settled` never rejects (`source-stop.ts:251`). So the merge cannot leave a folder "not answering" after both have settled.
  - The old entry's own `then` no longer deletes the key, because it compares identity. The merged entry's `then` does delete it.
  - I found no path that forgets an outstanding read.

## Pressed and held
1. **Stop returns.**
   - Before the change: at stat, sniff, hash and metadata (P-A, test 2), with nothing armed on the clock.
   - Copy: not settled before `fire()`, settled after (test 3). The copy waits for the stall rule as R247 d requires.
   - Bring-in plus a queued `settleWatchedFile`: both reject `WatchStoppedError`, and the stop returns (P-B).
   - Library close with the hash held: returns at once (P-C2). With the copy held: returns only after `fire()`, with no marker (P-C).
   - Encrypted lock with the copy held: the key is untouched until `fire()`, then wiped. The status is "locked", then "not answering" after unlock. The file comes in once after release, with 0 problems (P-D).
   - Service close: `stopWatches` → `Promise.allSettled(w.stop())` (state.ts:1323-1331), which is bounded by the above. Read only, not probed in the service.
2. **Nothing lost or doubled:** tests 2 and 5, and P-A/P-B. The "copy given up after the first bytes" case cannot be reached through a watch: the copy seam holds before the first chunk. That case is T1's FIFO test. The exception is m1.
3. **Folder still stuck:** test 5 counts the second watch's calls through `deps.fs`: 0. It imports once after release.
4. **Lock:** test 6 and P-D. For an unencrypted project nothing is armed and the status stays "watching" (test 7).
5. **Folder that answers:** `WATCH_FS_TIMEOUT_MS = SOURCE_STALL_MS`, which is 30 000 as before (base `watch.ts:141`). No existing test file changed (`git diff --stat` lists only the new file). `watch.test.ts` passes 144/144, including FR-776.
6. **Standalone act:** before the change, attach gets the project's lock stop and `deps.closing`, which the service passes as `s.closing.signal` (state.ts:1233). Inside the change, the turn's stall rule is armed by a lock or close. `standaloneIo` refuses a folder in `outstandingFolders` under either key. I found no path that the bound table calls bounded and that is not. Later acts chained behind a hung one (`standaloneActs`) are bounded only by their request: FR-783's class.
7. **Test shape:** see m3(a).
8. **Mutations:**

   | Mutation | Result |
   |---|---|
   | No stop passed to the import's attach | tests 2, 3 and 5 FAIL |
   | No abort in `stopWith` | tests 2, 3, 4 and 5 FAIL fast; no hook timeout |
   | No record at the stop | tests 3 and 5 FAIL |
   | A new watch does not adopt (scans while outstanding) | test 5 FAILS (status) |
   | Bring-in resolves instead of rejecting | test 4 FAILS |
   | No `imports.unshift` in the cancelled branch | all pass |
   | No `imports.unshift` in the adopt branch | all pass |
   | Kept entry replaced by overwrite | P-G FAILS |

   Why the two `imports.unshift` mutations survive:
   - **Cancelled branch: an equivalent mutant.** Only `stopWith` aborts `stopCtl`, so that branch is reached only on a stopped watch, whose queue is dropped.
   - **Adopt branch: the resume after the gate settles rescans.** A FORCE flag could be lost there until the next re-check (60 s). Keeping the job, as the code does, is right; no fix needed.
9. **Head comment** (`watch.ts:35-46`): true. One imprecision: "A lock of the project lets go of attach's reads" holds only for an encrypted project (R717).
10. **Runs** (`nice -n 10`, one at a time):

    | File or check | Result |
    |---|---|
    | `watch-abandon.test.ts` | 8/8 |
    | `watch-closing.test.ts` | 1/1 |
    | `watch-local.test.ts` | 51/51 |
    | `watch.test.ts` | 144/144 (173 s) |
    | `@ao/library` typecheck | clean |

    The probes were removed. `git status --short` is empty. The probe file is kept outside the repository at `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/zz-probe-t4.test.ts`.

## What only a real Mac with a real stalled drive can show
- Whether an SMB, NFS, iCloud or FileProvider read really hangs in a libuv thread, rather than failing with EIO or ETIMEDOUT.
- How long a "late" answer takes in practice, which is the m1 window.
- exiftool on a stalled image or video (the metadata step for located media).
- What 16 threads held by abandoned reads do to the service.
- `fs.watch` events from a stalled mount.
- APFS case or Unicode spellings of a chosen folder (`root` vs `realRoot`, which leads to `notWhereChosen`).
- `contentState` on dataless files that are being fetched when a stop comes.
