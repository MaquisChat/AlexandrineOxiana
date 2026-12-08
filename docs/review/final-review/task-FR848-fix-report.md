# FR-848: the fixer's report (rulings R919, `task-R27-fix-rulings.md`, part FR-848)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-834`, branch `fr-848-capture-raw`. At the start the head was 676db32 and `git status --short` was empty. **Head now: ceaebe1**, one commit on top of 676db32. Nothing was pushed.

## Product lines changed

None. The only changed file is the test file `packages/library/src/capture/fr848-raw-output.test.ts` (+182/-7). The product files `capture/link-capture.ts` and `stored-copies.ts` are as at 676db32. No sentence a person sees was added or changed.

## What was done, per ruled point

All logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`. Each mutation was made alone on the product file, the whole test file was run, and the product file was restored with `git checkout --`. After each restore `git status --short` showed only the test file.

| ruled point | test | what it asserts | mutation it caught | log |
|---|---|---|---|---|
| F-1, probe PB | **T15** | A profile item with comments, while a destruction of another source of the project is held before its change. Once the raw comment list's name has gone (while the item is held in its transcription), a hard link to it, taken at publish, reads zeros over its full, unchanged length. The destruction then gives a certificate; the run ends `created: 1`. | M1 (call B given `projectId: "not-this-project"`): fails, `expected false to be true` (the link still holds the bytes) | `FR848-fix-M1.log` |
| F-1, probe PC | **T16** | A plain link; a `live_chat.json` (unclassified) is added to the download's result and hard-linked outside the library, with a destruction of another source held. While held: the file is gone from the folder and the link reads zeros over its full length. Certificate; outcome `created`. | M1: fails, `expected false to be true` | `FR848-fix-M1.log` |
| F-2, probe PE | **T3** and **T1** (hooks changed) | The `rm` hook no longer looks for the post's source at once: it pauses (a new helper `hasPostAfterPause`, which looks every 25 ms for up to 1 s and answers at once if a source appears) and then records. The assertions are unchanged (`seen` is `[{ source: false, stripped: true }]` in T3 and `[false]` in T1). | M7b (call B `void`, not awaited): T3 fails, `expected [] to deeply equal [ { source: false, stripped: true } ]`: the capture went on, stored and reached its held transcription while the comment list's removal was still pending, so the hook had not recorded yet. Call A not awaited (the A half of M7): T1 fails, `expected [ true ] to deeply equal [ false ]` (the source existed after the pause); T13 fails too. | `FR848-fix-M7b.log`, `FR848-fix-M7a.log` |
| F-3, probe PD | **T17** | A profile item with comments whose download list also names `comments-0.platform-comments.json` (bytes `RAW-COLLIDE`), written into the item's folder. The wrapper fired once. While held: no `*.comments.json` is in any capture folder; the one stored platform-comments original holds `Lovely!`, has two entries and does not hold `RAW-COLLIDE`. Then `created: 1`. | M10 (`keep` built before the comments loop): fails, `expected { v: { status: 'completed', … } } to be 'held'` (the item's store failed and the run ended without being held) | `FR848-fix-M10.log` |
| F-4, probe PF | **T14** | The info file is replaced with non-JSON text that holds `fake-secret-cookie`. While held: no `*.info.json` is in the folder and no file there holds the cookie. After release: `needs-review`, and the project holds exactly that source. | M9 (`if (raw) await dropStoredCopies(...)` for call A): fails, `expected [ 'aoTest00001.info.json' ] to deeply equal []` | `FR848-fix-M9.log` |
| F-5 | **T12b** | Two info files (`aoTest00001.info.json` and `aoTest00001.zextra.info.json`, the second sorts after the first). Only the first one's `rm` fails (EACCES from the hook); the hook fired exactly once. While held, the folder holds only `aoTest00001.info.json` (the second is gone). Then `created`, and no capture folder remains. | F12 (only the per-file `.catch(() => {})` in `stored-copies.ts:43` removed): fails, `expected [ 'aoTest00001.info.json', …(1) ] to deeply equal [ 'aoTest00001.info.json' ]` | `FR848-fix-F12.log` |
| F-6, T12 | **T12** renamed; **T12c** added | T12's name now says what it checks: a single link, whose only raw list is its info file. Its body is unchanged. T12c is the comments case: a profile item with comments, every `rm` of a raw comment list in a capture folder fails (EACCES). The hook fired once; the run is `created: 1`; the stored comments original holds `Lovely!` and no `SECRET`, `x-expires` or `signature`; nothing is unhandled; no capture folder remains. | F12c (both catches removed, so the error escapes the helper): T12c fails (`expected { status: 'completed', … } to match object { created: 1 }`), and T12 and T12b fail too | `FR848-fix-F12c.log` |
| F-6, T13 | **T13** | `expect(settled).toBeDefined()` is replaced by `expect(settled).toEqual({ e: expect.any(ProjectLockedError) })`: the capture rejects with the project's locked error. The other assertions are unchanged. | No mutation is named for it. I first removed the lock rethrow in `findExisting` (`link-capture.ts:286`); T13 still passed, because the lock does not surface there (`FR848-fix-T13-m.log`). A temporary log line (removed again, checked by grep) showed that the error comes from `writeSnapshot` → `projectDataKey` (`link-capture.ts:373`, called at :585). The mutation used: that call's error is turned into a plain `Error("snapshot not written")`. T13 fails, `expected { e: Error: snapshot not written } to deeply equal { e: Any<ProjectLockedError> }`. The old `toBeDefined()` would have passed. | `FR848-fix-T13-m2.log` (stack: `FR848-fix-T13-stack.log`) |
| Q2 | nothing | Listed by the coordinator as FR-859. | | |
| F-7 | nothing | As ruled. | | |

The rulings name the mutations M1, M7b, M10, M9 and F12. Each one now makes at least one test fail.

## Test results (head ceaebe1, foreground, nice -n 10, one file at a time, no `--testTimeout`)

| file | result | file duration | slowest test | log |
|---|---|---|---|---|
| capture/fr848-raw-output.test.ts | 19 passed | 11.0 s | T3, 1563 ms (T1 1367 ms; both now pause up to 1 s in the hook) | `FR848-fix-2-final.log` (first run at the new head: `FR848-fix-1.log`) |
| fr837-working-copies.test.ts | 25 passed | 6.3 s | E3 (an edit cut by a destruction that then fails), 2117 ms | `FR848-fix-3-fr837-working.log` |
| import/bulk/fr837-bulk-copies.test.ts | 20 passed | 12.0 s | UN2 (the second look's N3), 766 ms | `FR848-fix-4-fr837-bulk.log` |
| capture/fr837-capture-copies.test.ts | 4 passed | 4.1 s | F2, 519 ms | `FR848-fix-5-fr837-capture.log` |
| capture/link-capture-locked.test.ts | 3 passed | 2.6 s | "the worker's info file: a lock as it is read …", 95 ms | `FR848-fix-6-locked.log` |
| capture/link-capture.test.ts | 70 passed, 1 skipped | 17.3 s | I7/M5, 936 ms | `FR848-fix-7-link.log` |
| capture/profile-capture.test.ts | 69 passed | 136.7 s | "the 12 hours start again after a successful video (R674 D2)", 4368 ms | `FR848-fix-8-profile.log` |
| job-journal-paths.test.ts | 26 passed | 4.9 s | "a viewing proxy, in a plain project", 169 ms | `FR848-fix-9-journal.log` |
| review-later-conflict.test.ts | 18 passed | 5.1 s | R193 a (I2), 1109 ms | `FR848-fix-10-review-later.log` |
| `pnpm --filter @ao/library typecheck` | exit 0 | | | `FR848-fix-typecheck.log` |

## Ruled but not done

Nothing.

## Uncertain

- **The pause in T1 and T3 is a bounded wait, not a gate.** "Not awaited" cannot be seen through a gate: the test can only give an unawaited store time to happen. The helper ends early as soon as a source appears, so under the mutation it does not wait the full second; on the product it costs 1 s per test. On a very slow machine an unawaited store could take longer than 1 s, and then the mutation would go unseen. It could not make the product fail.
- **How T3 fails under M7b.** It fails because `seen` is still empty when the capture is already held, not because `source` is `true`. Both show the same fault: the capture went past call B before that removal ended.
- **T13's mutation is my own choice**, because no mutation was named for it. It shows that the new assertion tells the locked error from any other failure. The old one did not.
- **T12 was renamed, not given comments.** The ruling allowed either. The comments case is the new T12c, so that T12's comparison with a reference run of a single link stays as it was.

## State of the worktree

`git -C /home/user/AlexandrineOxiana/.claude/worktrees/fr-834 status --short` is empty. The branch is `fr-848-capture-raw` at ceaebe1, not pushed. In the scratch folder I made one temporary file, `FR848-fix-test-backup.ts`, and removed it by its exact name.
