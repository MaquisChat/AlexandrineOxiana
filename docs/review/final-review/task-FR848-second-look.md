# FR-848: second look at the fix round (rulings R919)

**Verdict: READY WITH FIXES.** Every ruled point is done as ruled, and only the test file changed. All five mutations the first review left uncaught (M1, M7b, M9, M10, F12) now fail a test. Two small gaps remain in the tests, and both are about timing or splitting call B. No product change is needed. The fixes are optional tests, so they can also be listed instead of mended.

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-834`, branch `fr-848-capture-raw`, head ceaebe1 (one commit on 676db32). Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/` as `FR848-look-*.log`. At the end `git status --short` was empty and the head was still ceaebe1. I committed nothing and pushed nothing.

## 1. Ruled points

`git diff 676db32..HEAD` touches one file, `packages/library/src/capture/fr848-raw-output.test.ts` (+182/-7). `link-capture.ts` and `stored-copies.ts` are as at 676db32. No other test was edited, and no sentence a person sees was added or changed.

| ruled point | state | where | checked |
|---|---|---|---|
| Q1 PB (F-1): a raw comment list is overwritten under another source's held destruction | done | T15 | fails under M1 (look-M1) |
| Q1 PC (F-1): an unclassified download is overwritten under a held destruction | done | T16 | fails under M1 (look-M1) |
| Q1 PE (F-2): the hooks wait before they look for a source (T1 and T3) | done as ruled; the wait is a bounded pause of up to 1 s (see L-1) | T1, T3, helper `hasPostAfterPause` | T3 fails under M7b (look-M7b); T1 fails when call A is not awaited (look-6-A-void) |
| Q1 PD (F-3): the stripped comments' own name is spared | done | T17 | fails under M10 (look-M10) |
| Q1 PF (F-4): call A runs when the info file cannot be read | done | T14 | fails under M9 (look-M9) |
| Q1 F-5: two info files, only the first removal fails, the second is gone | done | T12b | fails under F12 with only the per-file catch removed (look-F12) |
| Q1 F-6 T12: renamed, or given a profile item with comments | done both ways: T12 renamed, comments case added as T12c | T12, T12c | T12c fails under F12c (fixer's log `FR848-fix-F12c.log`; not repeated) |
| Q1 F-6 T13: assert the real outcome instead of `toBeDefined()` | done | T13: `toEqual({ e: expect.any(ProjectLockedError) })` | fails under the fixer's own mutation (`FR848-fix-T13-m2.log`; not repeated) |
| Each new test shown to fail under its mutation | done | fixer's logs | I repeated M1, M7b, M9, M10 and F12 myself |
| Q2: nothing changed here (FR-859) | done | | no product change |
| F-7: nothing to do | done | | |

Nothing else was changed. T2 (the encrypted twin of T1) still looks without a pause. The ruling named only T1 and T3, so this is not a deviation.

## 2. Findings

### L-1 (Minor, tests only): T1's and T3's "the store waited" check is a 1 s bounded wait, and a slow store escapes it
- **What is wrong.** T1 and T3 now prove that the store waited for the removal only if the store comes within 1 s of the removal starting. If the store takes longer than the pause, an unawaited call B goes unseen. The fixer named this. I proved it.
- **Evidence.** Probe PZ3 is T3's hook unchanged, with the store (`createSourcePreAuthorized`) made 1.5 s slow by a wrapper. On the head it passes. Under M7b it still **passes** (log `FR848-look-probe-M7b.log`), so the mutation is not seen. In the normal fixture T3 does catch M7b (log `FR848-look-M7b.log`). The test cannot fail wrongly on the product. Its only cost is 1 s per test: T3 is the slowest test of the file (1870 ms, log `FR848-look-0-head.log`) and T1 takes 1423 ms.
- **What a fix would do.** Add a check at the store itself: wrap `createSourcePreAuthorized` with `vi.mock("../repo/repo.js")` and record, as the post's store is entered, whether each raw file's real `rm` has *ended* (record it after the real `rm` in the existing `node:fs/promises` mock). Probe PZ2 does this. It passes on the head and fails under M7b and under O1 below (logs `FR848-look-probe-head2.log`, `-probe-M7b.log`, `-probe-O1.log`), and it does not depend on how long the store takes. PZ2 does **not** catch call A left unawaited (log `-probe-Avoid.log`), because that removal ends long before the store anyway. So the pause in T1 should stay, and the store check would be added to it.
- **Product change needed:** no.

### L-2 (Minor, tests only): "call B is awaited before the store" is pinned for the raw comment lists but not for the unclassified downloads
- **What is wrong.** T3 pauses inside the `rm` of the raw comment list only. If call B is split so that the comment lists are awaited and the `others` (for example a live replay's chat, which is third-party personal data) are not, every test of the branch passes.
- **Evidence.** Mutation O1 (B split into an awaited call for `commentFiles` and a `void` call for `others`): 19 of 19 pass (log `FR848-look-1-others-void.log`). Probe PZ1 is T1's pause applied to the `rm` of `aoTest00001.live_chat.json`. It passes on the head (`[false]`, log `FR848-look-probe-head2.log`) and fails under O1 (log `FR848-look-probe-O1.log`). PZ2 also catches O1.
- **Reachability.** This only matters if someone splits call B later. The design's C.1 point 4 requires all of call B to end before the store, so the guard is real but has no test for this half.
- **What a fix would do.** Add PZ1 (or the store check from L-1 with an unclassified file in the list, as in PZ2).
- **Product change needed:** no.

### L-3 (Minor, tests only; the helper's guard from FR-837, outside the ruled points): the per-file catch on the destruction path has no test
- **What is wrong.** T12b pins that one failed removal does not stop the next one only when no destruction is in progress. If the catch is kept on the plain `rm` and taken off the overwrite path (`shredPath(...).catch(() => fsp.rm(...))`), then a file whose overwrite fails and whose removal also fails ends the loop during a destruction.
- **Evidence.** Mutation O7: the fr848 file passes 19 of 19 (log `FR848-look-7-destroying-no-catch.log`), and `fr837-working-copies.test.ts` passes 25 of 25 (log `FR848-look-7b-destroying-no-catch-fr837.log`).
- **Weight.** For this to happen, both the overwrite and the removal of one file have to fail during a destruction. The mutation also changes the shape of the code (today one catch covers both paths). I list it for completeness and do not ask for it before merge.
- **What a fix would do.** A T12b variant with `holdOtherDestruction`, where the first file's overwrite and removal both fail.
- **Product change needed:** no.

### L-4 (Minor, a note on test bodies; nothing to mend)
- In T17, `not.toContain("RAW-COLLIDE")` cannot fail because of call B. `writeSnapshot` writes the stripped comments to the same path before B runs, so that check is already met. The real guard is `created: 1` together with exactly one stored comments original. Under M10 that guard fails because the item's store fails (`CAPTURE_FAILED`). T9 has the same shape.
- In T15 and T17, the loop `for (const dir of await captureDirs())` would pass with no capture folder at all. T15 does not depend on it: its link and zeros assertions carry the test.
- Probe PZ4 confirms that T15's zeros come from the destruction: with no destruction, the raw comment list's hard link still reads `Lovely!` (log `FR848-look-probe-head2.log`).

## 3. Attacks on the mends (the new tests only)

- **Passing for the wrong reason.** T15: no, its zeros come from the destruction (PZ4). T16: no, it fails under M1 and under O2 (overwrite taken off for `others` only). T14: no, it fails under M9 and O4. T17: the main guard holds (see L-4). T12b: no, it fails under F12. T12c: it fails under F12c but not under F12. That is expected, because only one comment list is handed in, and T12b covers F12. T13: no, the new assertion distinguishes the locked error from a plain error.
- **Timing.** T1 and T3 depend on a bounded 1 s wait (L-1). Every other new test waits on gates (`heldCapture`, `holdOtherDestruction`, `linkAtPublish`) and has no fixed wait.
- **Asserting less than the name says.** T1 and T3 say that "the store waited for that removal". That is true only within the 1 s bound (L-1). T3 also covers only the comment half of call B (L-2). The other names match their bodies.

## 4. Mutation table

Each mutation was made alone, run against `src/capture/fr848-raw-output.test.ts` unless another file is named, and restored with `git checkout --`. I ran each file in the foreground at nice 10. No `--testTimeout` was used.

| # | mutation | caught | by | log |
|---|---|---|---|---|
| M1 | call B given `projectId: "not-this-project"` (never overwrites) | yes | T15, T16 | FR848-look-M1.log |
| M7b | call B `void`, not awaited | yes (within the 1 s bound; see L-1) | T3 | FR848-look-M7b.log |
| M9 | call A guarded by `if (raw)` | yes | T14 | FR848-look-M9.log |
| M10 | `keep` built before the comments loop | yes | T17 | FR848-look-M10.log |
| F12 | only the per-file `.catch(() => {})` removed in `stored-copies.ts` | yes | T12b | FR848-look-F12.log |
| O1 | B split: comment lists awaited, `others` `void` | **NO** | none (probe PZ1 and PZ2 catch it; L-2) | FR848-look-1-others-void.log |
| O2 | B split: `others` never overwritten (wrong project id), comment lists right | yes | T16 | FR848-look-2-others-no-overwrite.log |
| O3 | B split: comment lists never overwritten, `others` right | yes | T15 | FR848-look-3-comments-no-overwrite.log |
| O4 | call A skips an unreadable first info file (`raw ? infoFiles : infoFiles.slice(1)`) | yes | T14 | FR848-look-4-unread-info-kept.log |
| O5 | `keep` leaves out the stripped comments (`kind !== "platform-comments"`) | yes | T17 | FR848-look-5-keep-no-comments.log |
| O6 | call A `void`, not awaited | yes | T1, T13 | FR848-look-6-A-void.log |
| O7 | per-file catch kept on plain `rm` only (off the overwrite path) | **NO** (fr848 19/19, fr837-working-copies 25/25) | none (L-3) | FR848-look-7-destroying-no-catch.log, FR848-look-7b-destroying-no-catch-fr837.log |

Probes, in `packages/library/src/capture/zz-probe2-FR848-a.test.ts` (removed by exact name at the end):

| probe | head | under M7b | under O1 | under A void | log |
|---|---|---|---|---|---|
| PZ1: pause in the `rm` of an unclassified chat | pass | fail | fail | pass | probe-head2, probe-M7b, probe-O1, probe-Avoid |
| PZ2: at the post's store, the raw files' `rm` have ended | pass | fail | fail | pass | same |
| PZ3: T3's hook with the store made 1.5 s slow | pass | **pass** (M7b escapes) | | | probe-M7b |
| PZ4: T15 without a destruction, the link still reads the comments | pass | | | | probe-head2 |

The first probe run (`FR848-look-probe-head.log`) failed because of a fault in my own probe: PZ2 also recorded the profile's own store. I fixed the probe, and the second run (`-probe-head2`) passes.

**Slowest tests:** fr848 file: T3, 1870 ms (T1 1423 ms; file 15.9 s, log `FR848-look-0-head.log`, 19 passed). Probe file: PZ3, 4569 ms. `fr837-working-copies.test.ts` was run only under mutation O7.

## 5. Questions for the coordinator

**QA. L-1 and L-2 (the "store waited" check is a 1 s pause, and it covers only the comment half of call B).**
- (a) Add one test like PZ2: wrap the store, and record that every raw file's removal has ended when the post's store is entered, with an unclassified file in the list. Keep T1's and T3's pause.
- (b) Add only PZ1 (the pause for the unclassified chat), and accept the 1 s bound.
- (c) Accept both as they are and list them.

Recommended: (a). It is about 30 lines of test code that the probe has already written once, it does not depend on how long the store takes, and it covers both halves of call B.

**QB. L-3 (the per-file catch on the destruction path).**
- (a) List it with FR-837's helper; nothing here.
- (b) Add a T12b variant with a held destruction now.

Recommended: (a). The mutation changes the shape of the code, and the case needs two failures on one file during a destruction.
