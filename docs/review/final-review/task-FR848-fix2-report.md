# FR-848: second fix round (rulings R920), report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-834`, branch `fr-848-capture-raw`. The start head was ceaebe1 with a clean tree. The new head is 6294b96, one commit. Nothing was pushed. Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/` as `FR848-fix2-*.log`.

## What changed

Only `packages/library/src/capture/fr848-raw-output.test.ts` changed (+92/-3). No product file changed: 0 product lines and 0 product comment lines. No sentence a person sees was added or changed. No existing assertion was weakened or removed. The 1 s pause in T1 and T3 is unchanged.

The test harness gained two seams:
- The `node:fs/promises` mock now also calls `fsHooks.afterRm(path)` after the real `rm` has ended without error. It still calls `beforeRm` first, as before.
- A new `vi.mock("../repo/repo.js")` wraps `createSourcePreAuthorized`. It calls `storeHooks.onStore(draft)` as the store is entered, then calls the real function.
- `afterEach` now also resets `fsHooks.afterRm`, `storeHooks.onStore` and `shredSeams.failFor`.

## Ruled points

| point | done | test | what it asserts | mutation it fails under | log |
|---|---|---|---|---|---|
| 1. QA (a) | yes | T18 (in the call B block) | A one-item profile with comments, plus a live replay's chat added to the item's downloads. When the store for the post (`platformPostId` of the item) is entered, the real `rm` of the item's info file, its raw comment list and the chat has already ended: `atStore` equals one record with all three true. It does not depend on how long the store takes. | M7b (call B `void`): `AssertionError: expected [ { …(3) } ] to deeply equal [ { …(3) } ]`, with comments.json and live_chat.json `false` | FR848-fix2-M7b.log (T3 fails there too) |
| | | | | O1 (call B split: comment lists awaited, `others` `void`): the same assertion fails, with live_chat.json `false` | FR848-fix2-O1.log |
| 2. QB (b), bounded | yes, within the existing harness (`holdOtherDestruction`, `shredSeams.failFor`, the `beforeRm` hook, a hard link as in T16) | T12d | During a held destruction of another source, the first info file's overwrite fails (`failFor`) and its plain removal fails (EACCES from `beforeRm`), exactly once. The second info file (`aoTest00001.zextra.info.json`) is still overwritten: its hard link reads zeros over its full length. It is gone while the capture is held, so only `aoTest00001.info.json` is left. The destruction completes, the capture is created, and no capture folder remains. | O7 (the per-file catch kept only on the plain `rm`): `AssertionError: expected [ 'aoTest00001.info.json', …(1) ] to deeply equal [ 'aoTest00001.info.json' ]` | FR848-fix2-O7.log |
| 3. L-4 | nothing to do, as ruled | | | | |
| 4. no product change | kept | | | | |

Each mutation was made alone in the product file (`link-capture.ts` for M7b and O1, `stored-copies.ts` for O7). I ran the one test file, then restored the file with `git checkout --`. After each restore `git status --short` showed only the test file.

## Test results

- `src/capture/fr848-raw-output.test.ts` at the final head: 21 of 21 passed. Tests took 9.34 s and the whole run 11.69 s. The slowest test is T3 (1523 ms), then T1 (1334 ms). T18 took 442 ms and T12d 485 ms. Log: FR848-fix2-final.log. Before the commit the same file also passed 21 of 21 (FR848-fix2-head.log).
- Library typecheck (`pnpm --filter @ao/library typecheck`): exit 0. Log: FR848-fix2-typecheck.log.

## Not done

Nothing that was ruled is left undone.

## Uncertain

- T18 checks that each `rm` ended successfully, as seen by the mock (the path is recorded after the real `rm` resolves). It compares by the real path, taken with `realpath` when the download is handed over, because `dropStoredCopies` removes by real path. If a later change removed these files by another spelling, T18 would fail rather than pass wrongly.
- T12d's overwrite-failure count is asserted as `> 0`, not as an exact number, because `failFor` is asked inside `shredPath`. The removal failure is asserted as exactly 1.

## git status --short

Empty at 6294b96.
