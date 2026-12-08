# FR-848: closing check of the second fix round (rulings R920)

**Verdict: READY.** The round changed only the test file. Both ruled tests are present and fail under their named mutations: T18 fails under M7b and O1, and T12d fails under O7. Two mutations of my own were also caught. The file passes 21 of 21 at the final head, and the typecheck passes. I found one Minor point, about a comment, and it does not block anything.

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-834`, branch `fr-848-capture-raw`, round ceaebe1..6294b96. Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/` as `FR848-check-*.log`. I committed nothing and pushed nothing. At the end `git status --short` was empty and HEAD was still 6294b96.

## 1. What changed

`git diff --stat ceaebe1..HEAD` lists one file: `packages/library/src/capture/fr848-raw-output.test.ts` (+92/-3). No product file changed.

The three removed lines were each replaced in the same place:
- the `node:path` import, which now also imports `basename`;
- the `node:fs/promises` import, which now also imports `realpath`;
- `return real.rm(...)` in the `rm` mock. It became `const done = await real.rm(...); fsHooks.afterRm?.(path); return done;`. A rejection still reaches the caller unchanged, and `beforeRm` is still awaited first, so existing tests see the same behaviour.

No existing assertion was removed or weakened. Neither new test has a fixed wait: the diff has no `setTimeout`, sleep or delay. T18 records its data at the moment the store is entered. T12d waits on `heldCapture` and `holdOtherDestruction`. The 1 s pause in T1 and T3 (`hasPostAfterPause`) is unchanged. `afterEach` now also resets `afterRm`, `onStore` and `shredSeams.failFor`.

## 2. Ruled points

| ruled point | state | where | checked |
|---|---|---|---|
| 1. QA (a): the store is wrapped. When the post's store is entered, the real removal of the info file, a raw comment list and an unclassified download (`live_chat.json`) has ended. Fails under M7b and O1, and does not depend on how long the store takes. The 1 s pause in T1 and T3 stays. | done | T18 | fails under M7b and O1 (my logs). The record is taken as the store is entered, so the store's duration does not matter. The T1 and T3 pause is unchanged. |
| 2. QB (b), bounded: a T12b variant during a held destruction of another source. The first file's overwrite and its plain removal both fail. The second file is still overwritten and gone. Fails under O7. Existing harness only. | done | T12d | fails under O7 (my log). It uses only `holdOtherDestruction`, `shredSeams.failFor`, the `beforeRm` hook and a hard link, the same pattern as T16. |
| 3. L-4: nothing to do | done (nothing changed) | | |
| 4. No product code change | done | | the diff touches only the test file |

## 3. Mutation table

I made each mutation alone, ran only `src/capture/fr848-raw-output.test.ts` in the foreground at nice 10, and restored the file with `git checkout --`. After each restore `git status --short` was empty.

| mutation | caught | by | failing assertion line | log |
|---|---|---|---|---|
| M7b: call B (`link-capture.ts` line 599) `void` instead of `await` | caught | T18 (and T3) | T18: `AssertionError: expected [ { …(3) } ] to deeply equal [ { …(3) } ]`, with `comments.json` and `live_chat.json` false. T3: `AssertionError: expected [] to deeply equal [ { source: false, stripped: true } ]` | FR848-check-M7b.log |
| O1: call B split into an awaited call for `commentFiles` and a `void` call for `others` | caught | T18 only | `AssertionError: expected [ { …(3) } ] to deeply equal [ { …(3) } ]`, with only `live_chat.json` false | FR848-check-O1.log |
| O7: in `stored-copies.ts` the per-file catch kept only on the plain `rm` (`fsp.rm(...).catch(() => {})`, then a bare `await removal`) | caught | T12d only | `AssertionError: expected [ 'aoTest00001.info.json', …(1) ] to deeply equal [ 'aoTest00001.info.json' ]` (test file line 822) | FR848-check-O7.log |
| P1 (mine): call B moved after the store, still awaited (placed after the FR-837 drop of the stored inputs) | caught | T18 (and T3) | T18: `AssertionError: expected [ { …(3) } ] to deeply equal [ { …(3) } ]`, with `comments.json` and `live_chat.json` false. T3: `expected [ { source: true, stripped: false } ] to deeply equal [ { source: false, stripped: true } ]` | FR848-check-P1-callB-after-store.log |
| P2 (mine): in `stored-copies.ts` a failed overwrite no longer falls back to a plain removal (`shredPath(real).catch(() => {})`) | caught | T12d only | `AssertionError: expected +0 to be 1 // Object.is equality` (test file line 820, `removalFailed`) | FR848-check-P2-no-fallback-rm.log |

The four mutations in the first rows (M7b, O1, O7 and P1) match the fixer's report. Under O1 and O7 the new test is the only one in the file that fails, so it closes the gaps L-2 and L-3 that the second look named.

## 4. Do the new tests assert what their names say?

- **T18.** Yes. The record is made as `createSourcePreAuthorized` is entered, filtered to the post's draft (`platformPostId === TT_POST`). The test cannot pass with nothing recorded, for three reasons:
  - `atStore` must equal exactly one record, so a draft without the post id, or no store at all, fails.
  - `raws` must hold three named files (info, comments, `live_chat.json`), so an `afterDownload` that never ran fails.
  - Each file counts as true only after the real `rm` of its real path has resolved.

  The paths are compared by real path because `dropStoredCopies` removes by real path, which is the right key. If the removal used another spelling, the test would fail rather than pass wrongly. As the second look said, T18 does not catch call A left unawaited (that removal ends long before the store). T1's pause still covers call A, and the name does not claim otherwise.
- **T12d.** Yes, and it cannot pass for the wrong reason:
  - `overwriteFailed > 0` together with the second file's hard link reading zeros proves that the destruction path ran. Without a destruction there is no overwrite and no zeros.
  - `removalFailed === 1` proves that the fallback removal of the first file ran and failed. P2 confirms this assertion has force.
  - The listing of `.info.json` files during the hold proves that the second file was gone.
  - The other source's own destruction is not affected by `failFor`, because the pattern is limited to `capture-<uuid>/aoTest00001.info.json`.

  The `> 0` bound on the overwrite count is loose but sufficient, because the zeros check carries the overwrite claim.

## 5. Findings

### C-1 (Minor, test file comment only): the file's header list of the kit does not name the two new seams
- **What is wrong.** The test file's header lists the harness: the stand-in worker, the worker wrapper, the `fs/promises` `rm` hook, `retentionSeams` and `publishSeams`. It does not mention the new `vi.mock("../repo/repo.js")` wrapper of `createSourcePreAuthorized` (`storeHooks.onStore`), the `afterRm` hook, or the use of `shredSeams.failFor`.
- **Evidence.** Lines 15 to 17 of `packages/library/src/capture/fr848-raw-output.test.ts` at 6294b96. Each seam has its own short doc comment at its declaration, so a reader can still find them.
- **What a fix would do.** Add these three seams to the header sentence. This is optional and can be listed. It does not change what any test checks.
- **Product change needed:** no.

I found no other fault. In particular, the wrapper of `createSourcePreAuthorized` is file-wide but passes everything through, and all 21 tests pass with it.

## 6. Test results

- `src/capture/fr848-raw-output.test.ts` at 6294b96, run alone: 21 of 21 passed, tests 12.67 s, run 16.21 s. Log: FR848-check-head-1.log.
  - Slowest test: T3, 1915 ms. Next is T1 at 1470 ms; both carry the ruled 1 s pause.
  - The new tests: T18 took 615 ms and T12d 313 ms.
- `pnpm --filter @ao/library typecheck`: exit 0. Log: FR848-check-typecheck.log.
- Under the mutations the file ran 21 tests each time. The failures are listed in section 3, and every other test passed.
