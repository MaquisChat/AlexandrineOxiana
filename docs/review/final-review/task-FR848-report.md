# FR-848: builder's report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-834`. Branch `fr-848-capture-raw`, made from 85f70f9 (`r26-join`). **Head: 676db32**, one commit. It is not pushed. `git status --short` is empty.

No test that exists at 85f70f9 was changed. No sentence a person sees was added or changed. No new dependency, no migration. The lockfile and the Python worker are untouched.

## What changed

All paths are under `packages/library/src/`.

**`capture/link-capture.ts`, `captureOne`.** This is the only product change. It follows the design's section C.2, in its order.

1. **Call A** (:538-540). Right after the one read of the raw info (`const raw = …`), the code runs `await dropStoredCopies({ root, projectId, work, paths: infoFiles })`.
   - Every info file of the download leaves the folder, read or not.
   - It runs whether `raw` could be read or not.
   - It runs before the duplicate check, the refresh and the nothing-saved return, so the refresh path is covered too.
2. **`others`** (:566, :574). Beside `captions` there is a new array `others`. The classification loop has a final `else others.push(f)`, so a listed download that is none of media, thumbnail or caption lands there. The classification happens in one place.
3. **Call B** (:596-599). This comes after the comments loop (the stripped comments are written) and before `provenance`, the recheck and the store.
   - `keep` is the set of `resolve(p)` for every `inputs[].path` and every caption.
   - The call is `await dropStoredCopies({ root, projectId, work, paths: [...commentFiles, ...others].filter((f) => !keep.has(resolve(f))) })`.
4. **Code comments.** The comment at :519 now says the raw output stays "until its stripped form is made (FR-848)". `resolve` was added to the `node:path` import.
5. **Not touched:** FR-837's removals (after the store, after each caption, after the transcript), `refresh`, `done`, `fetchMetadata`, `runTranscription`, `transcribeSource`.

**`stored-copies.ts`.** Comments only. The module comment gains one paragraph naming FR-848's use. The doc line of `paths` now reads "The files just stored, or a capture's raw tool output once its last read is done (FR-848)." The signature is unchanged.

**The rules for each removal are FR-837's helper, unchanged:**
- only a regular file whose real path lies inside this capture's own folder under `.tmp` is touched;
- the file is overwritten through `shredPath` when `destroyingIn(root, projectId)` holds (Ruling A), and removed plainly if that overwrite fails;
- otherwise the file is unlinked;
- nothing throws.

Removals under `.tmp` are not library changes, so there is no audit entry and no transaction marker (R896 3). The store itself is unchanged: it stays governed, audited and crash-safe (R26).

## Tests

There is one new file, `capture/fr848-raw-output.test.ts`, with 13 tests. It uses the kit of `fr837-capture-copies.test.ts`:
- the stand-in worker with the fake downloader;
- the `fs/promises` `rm` hook;
- a wrapper of the worker client, which holds the transcription and can add to a download's result;
- `retentionSeams.betweenPlanAndChange`;
- `publishSeams.afterFile`, for hard links taken into a folder outside the library.

Each held capture is awaited by a race between "held" and "settled", so a capture that ends early fails by assertion, not by a time-out.

**Seen failing first.** The whole file was run against the base `link-capture.ts` twice: before the build (log `FR848-1-fail-first.log`) and again with the final test file (`FR848-4-base-again.log`). All 13 tests failed by assertion, each for the right reason (the removal never happened, or the file was still there).

| test | what it pins |
|---|---|
| T1 | Plain link, held in its transcription. The `rm` of `aoTest00001.info.json` happened while no source for the post existed. While held, no `*.info.json` is in the folder and no file there holds `fake-secret-cookie` or `sig=SECRET`. Afterwards the outcome is `created`, and the stored snapshot holds the title and not the cookie. |
| T2 | T1 in an encrypted, unlocked project, checked by name only. The stored snapshot decrypts and holds the title. |
| T3 | A profile item with comments, held in its transcription. At the `rm` of `<post>.comments.json`, no source for the post existed and `comments-0.platform-comments.json` already existed. While held, no `*.comments.json` or `*.info.json` is in any capture folder. The stored comments original is as in the existing comments test. `destroyRaw` of all the post's originals gives a certificate, and after it no file under `.tmp` holds `Lovely!`, `commenter_one` or `FAKECOOKIE`. After release, `created: 1`. |
| T4 | The FR-848 case: held, then `destroyRaw` of every original of the captured source gives a certificate. After that, no file under `.tmp` is named `*.info.json` or holds the info's secrets. After release, `created`. |
| T5 | A destruction of another source is held before its change. Once the info name has gone, its hard link reads zeros over its full, unchanged length. The destruction then gives a certificate, and the capture is `created`. |
| T6 | No destruction. Once the info name has gone, the hard link still reads the raw bytes, so there is no blanket overwrite. |
| T7 | A wrapper adds `aoTest00001.live_chat.json` (holding `chat_author_x`) to the folder and to `meta.files`. While held, the file is gone and nothing under `.tmp` holds `chat_author_x`. The outcome and the stored kinds equal those of a reference run without it, including one platform-captions asset. |
| T8 | A person's file outside the library (`zperson/notes.xyz`) and a symbolic link to it inside the folder are listed in `infoJson`, `comments` and `files`. The test runs once without and once with a held destruction of another source. In both runs the person's file keeps its bytes, inode, size and modification time, the info file is gone while held, and the outcome and stored kinds equal the reference run. |
| T9 | A listed file named `snapshot.platform-metadata.json` (bytes `NOT-STRIPPED`) sits next to an unclassified `live_chat.json`. While held, the chat file is gone (so call B ran). The source is created, and its stored snapshot holds the title and not `NOT-STRIPPED`. |
| T10 | A refresh (`refreshIfExists`) while a destruction of another source is held. The hard link to the new info file reads zeros over its full length, and the outcome is `refreshed`. |
| T11 | A second info file, `aoTest00001.zextra.info.json`, is added to `meta.infoJson`. While held, neither info file is in the folder and no file holds the secrets. |
| T12 | Every `rm` of a `*.info.json` or `*.comments.json` inside a capture folder fails with EACCES. The hook did fire. The answer, the source count and the stored kinds and hashes equal those of a run where removals work. Nothing is unhandled, and no capture folder remains. |
| T13 | Encrypted project, locked from the `rm` hook at the info file's removal. The hook fired once. At the folder's own removal the info file was already gone. The capture settled, nothing is unhandled, and no capture folder remains. |

## Mutations (each alone, restored with `git checkout --` after the commit)

| design F # | mutation | failing tests | how |
|---|---|---|---|
| 2 | `commentFiles` removed from call B | T3 (1) | assertion: `expected [] to deeply equal [{ source: false, stripped: true }]` |
| 4 | the input and caption exclusion in B removed | T9 (1) | assertion: the capture settled instead of being held (its store failed) |
| 6 | A folded into B (call A removed, `infoFiles` added to B) | T10 (1) | assertion: the hard link was not zeros |

Logs: `FR848-M2.log`, `FR848-M4.log`, `FR848-M6.log`. After each mutation, `git status --short` was empty again.

## Test results (head 676db32, each run in the foreground, nice -n 10, no `--testTimeout`)

| file | result | file duration | slowest test |
|---|---|---|---|
| capture/fr848-raw-output.test.ts | 13 passed | 6.4 s | T8, 611 ms |
| fr837-working-copies.test.ts | 25 passed | 5.7 s | E3 (an edit cut by a destruction that then fails), 2088 ms |
| import/bulk/fr837-bulk-copies.test.ts | 20 passed | 10.9 s | MO1 (the third look's O5), 784 ms |
| capture/fr837-capture-copies.test.ts | 4 passed | 3.5 s | F2, 498 ms |
| capture/link-capture-locked.test.ts | 3 passed | 2.1 s | "the worker's info file: a lock as it is read …", 95 ms (verbose rerun) |
| capture/link-capture.test.ts | 70 passed, 1 skipped | 14.4 s | I7/M5, 830 ms |
| capture/profile-capture.test.ts | 69 passed | 120.1 s | I1, 4078 ms |
| job-journal-paths.test.ts | 26 passed | 4.1 s | "a pending job on a linked asset destroyed meanwhile …", 535 ms (verbose rerun) |
| review-later-conflict.test.ts | 18 passed | 3.7 s | R193 a (I2), 684 ms |
| `pnpm --filter @ao/library typecheck` | exit 0 | | |

All logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`, as `FR848-*.log` and `FR848-typecheck.log`.

`live.smoke.test.ts` (it needs the network), the browser capture tests (`browser-capture` is unchanged) and the `apps/library-service` tests (another package) were not run.

## Deviations from the design

1. **T11's file name.** The design names the extra file `aoTest00001.extra.info.json` and says it is "sorted after the first". By plain sorting, `.extra.` comes before `.info.`, so that file would become `infoFiles[0]` and be read as the raw info. I named it `aoTest00001.zextra.info.json` so that it really sorts after the first file, which keeps the mutation "A takes only `infoFiles[0]`" caught.
2. **T3's order of checks.** The design checks the stored comments original "after release". But the test destroys all the post's originals while the capture is held, so the original no longer exists after release. I check the stored comments original while held, before the destruction. After release I check the outcome (`created: 1`).
3. **T9 has one extra file.** Besides the snapshot-named file, T9 adds an unclassified `live_chat.json` and asserts that it is gone while held. Without this, T9 would pass at the base: call B would not exist, so nothing would be removed and the store would not fail. The extra file shows that call B ran and spared the snapshot. The rule that every test is seen failing first then holds for T9 too.
4. **T12's failing-first condition.** As in FR-837's F2, T12 asserts that the hook fired (`failed > 0`). At the base no info or comments file is removed inside the capture, so this assertion is what makes it fail first.
5. **T8 and T7 compare with a reference run** of the same held capture without the wrapper. This is how I read "the capture answers as with the real worker" and "the same run without the wrapper". In T8 the info file's absence while held is also asserted, so that T8 failed first.
6. **T13** checks that the info name is gone "afterwards" at the moment the capture's folder itself is removed (in the `rm` hook of `done()`). It locks the project by awaiting `lockProject` inside the hook. This did not hang.

## Not built

As the rulings and the design's section G say, these were not built:
- `done()` overwriting the folder (I.2);
- the plain `worker-<id>/out/` of an encrypted download (I.3, the coordinator lists it under FR-826);
- the list entry's wording (I.4, the coordinator's);
- unlisted `.part`, `.ytdl`, `.temp` and `.tmp` leftovers (I.6);
- `refresh.platform-metadata.json` (R906 6);
- `fetchMetadata`;
- browser capture;
- FR-849, FR-850 and FR-851.

## Uncertain

- **D.6, the accepted residual (I.1 (a)).** A raw file whose unlink fails stays until `done()`, then until the next writable open. T12 pins only that the capture is not changed by such a failure.
- **T3 checks every `capture-*` folder present while held.** I assume that during a one-item profile run only the item's folder is present at that moment. If another such folder held a raw file, the test would fail; it would not wrongly pass.
- **Time-outs.** Tests run with the package's own time-outs. A capture that never reaches its held transcription settles first and fails by assertion. A hang in `destroyRaw` itself would still show as a time-out.

## State of the worktree

`git -C /home/user/AlexandrineOxiana/.claude/worktrees/fr-834 status --short` is empty. The branch is `fr-848-capture-raw` at 676db32, not pushed.
