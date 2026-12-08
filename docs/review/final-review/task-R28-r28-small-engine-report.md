# Round 28, branch `r28-small-engine` (worktree fr-833): report

Head: 04372e8 (four commits on 4a42077). Nothing pushed. No sentence a person sees was added or changed.

## (a) FR-838 points 1 and 3 — baa5fb5
- `packages/library/src/worker-client.ts`: `WorkerClient.resumePending` has a new check placed after `prepare`/`storedInput` and before the missing-input branch. A record whose stored input is a destroyed file is now cancelled through `cancelPendingJob(..., this.index)`, under the client's write turn. Its `onEnd` is told `{ claimed: false }`, nothing is sent, and nothing is reported. A new private `inputDestroyed` does the check. An asset-linked record counts as destroyed when its asset's status is destroyed. A path-only record counts only when its file is missing and the asset at that library path is destroyed. When no asset is found, or a read fails, the record is handled as before.
- `packages/library/src/transcription-jobs.ts` `transcriptionRerun`: takes an optional 4th parameter `index` and passes it to `cancelPendingJob`. `apps/library-service/src/transcriptions.ts` `rerun` passes `s.index`.
- Tests: `src/fr838-destroyed-input-rerun.test.ts`.
  - Seen red before the mend:
    - "a record naming only a path …": it was sent to the worker.
    - "a record linked to an asset whose status is destroyed …": a failure was reported.
    - "the jobs row is no longer queued after the rerun": the row stayed queued.
  - "a record whose input still exists … runs as before" passed both before and after the mend, as intended.
  - All 4 are green after the mend.
- An older test changed: `job-journal-paths.test.ts` "a pending job on a linked asset destroyed meanwhile is not run …" (R400 d) asserted the old outcome, failed once as INPUT_NOT_FOUND. The brief asks for exactly that case to become a quiet cancel, so the test now expects `out == []` and the journal to read cancelled/CANCELLED, and its title was updated to match. It was red after the mend and before this update, and green after.

## (b) FR-836 — bcae4ed
- `packages/library/src/capture/html-strip.mjs` `stripHtml`: lone surrogates are replaced by U+FFFD at the start, using `.replace(/\p{Cs}/gu, "�")`.
  - I could not find the title code the brief refers to.
  - I used the regex form because the repo already uses it (`find/reference.ts`, `file-grants.ts`) and because `toWellFormed`/`isWellFormed` are not in the ES2022 type library.
- Tests: in `html-strip.test.ts`, the describe "FR-836: lone surrogates …".
  - "\uDC00\uDC00" in an attribute: red before (RangeError "Invalid code point"), green after.
  - A lone high surrogate at the end of the text: red before (it was passed through as-is), green after.
  - A well-formed emoji page: its expected output was recorded from the unmended code, and it stays byte for byte equal after the mend.

## (c) FR-832, the failures list — 20ab656
- `packages/library/src/import/ocr.ts` `OcrQueue.failures`: failed entries whose asset status is destroyed are no longer listed. Stored data is not touched.
- Test: in `retention-ocr-pending.test.ts`, "left out of failures() (the count follows) …".
  - Red before: 3 entries were listed where 2 were expected.
  - Green after: the live original's failed entries are still listed, the count is 2, and the stored entries are unchanged.
- The count reaches the person only through `GET /jobs` `ocrFailures`, which is built straight from `failures()`. As far as I can find, no UI screen reads `ocrFailures`.

## (d) FR-835 — 04372e8
- `apps/library-service/src/routes/sources.ts`, route `GET /projects/:id/sources`: when `s.index` exists, `!s.index.isOpen` and `s.indexStatus.state === "rebuilding"`, the route now answers `{ total: 0, items: [], index: s.indexStatus }`. This is the existing rebuilding answer: Library.tsx shows its existing "being rebuilt" sentence and reads the list again after 2 s.
- Tests: `apps/library-service/src/fr835-sources-during-swap.test.ts`.
  - Closed handle with a rebuild in progress: red before (500 INTERNAL), green after (200, rebuilding answer).
  - Index open: answers as before.
  - Closed handle with no rebuild running: still 500, as today.

## Checks run (all foreground, one file at a time)
- Type checks: `npx tsc --noEmit -p` exited 0 for `packages/library` (after a, b and c) and `apps/library-service` (after a and d).
- Library test files, 33 runs (count passed / slowest test):

| Test file | Passed | Slowest |
|---|---|---|
| worker-client | 30, 2 skipped | 1.2 s |
| transcription-jobs | 15 | 0.17 s |
| fr834-review-fix | 25 | 7.1 s |
| fr834-destroy-ends-jobs | 27 | 4.1 s |
| fr838 | 4 | 0.2 s |
| capture/download-run | 37 | 2.5 s |
| capture/estimate | 3 | 2 ms |
| capture/fr837-capture-copies | 4 | 0.5 s |
| capture/fr848-raw-output | 21 | 1.7 s |
| capture/link-capture-locked | 3 | 81 ms |
| capture/link-capture | 70, 1 skipped | 0.7 s |
| capture/live.smoke | 1 skipped | — |
| capture/profile-capture | 69 | 5.0 s |
| export/project-export | 24 | 0.8 s |
| fr825-worker-lock | 42 | 5.2 s |
| fr837-working-copies | 25 | 2.1 s |
| fs/fr851 | 21 | 0.2 s |
| import/attach-closing | 5 | 1.0 s |
| import/attach | 82 | 1.0 s |
| import/bulk/bulk | 134 | 2.3 s |
| import/device | 14, 14 skipped | 0.2 s |
| import/queues-closed | 2 | 0.1 s |
| import/watch | 149 | 4.1 s |
| import/zotero-local | 85 | 4.8 s |
| job-journal-paths | 26 (after its update) | 0.2 s |
| job-journal | 28 | 12.8 s |
| repo/lock-guards | 7 | 0.3 s |
| repo/lock-mid-read | 42, **2 failed** | 243 s |
| retention-ocr-pending | 6 | 0.16 s |
| service-support | 31 | 0.6 s |
| transcript-store | 6 | 1.5 s |
| worker-env | 3 | 44 ms |
| worker-tools | 10 | 0.15 s |
| capture/html-strip | 150 | 5.9 s |
| resources | 9 | 2 ms |

  After (c), these were run again and all passed: fr834-destroy-ends-jobs, fr834-review-fix, import/queues-closed, job-journal-paths, service-support.
- Service test files:

| Test file | Passed | Slowest |
|---|---|---|
| fr835 | 3 | 0.2 s |
| records | 11 | 0.8 s |
| sources-list-pdf | 5 | 2.3 s |
| open-library | 28 | 4.6 s |

- Note on process: the second batch of library files was moved to the background by the tool's 600 s limit while it was running. I waited for it to finish and started no other vitest run meanwhile. `repo/lock-mid-read` on its own ran close to the ten-minute bound.

## Not done / uncertain
- `repo/lock-mid-read.test.ts` has two failures: "exportBibliography" and "citeSources". Both say `CslBundleMissingError: No citation styles are available (the CSL bundle is not set up)`. This is the worktree's environment (no CSL bundle; rebuilding is not allowed here), not these mends. I did not run that file at 4a42077 to confirm.
- (a) A linked asset cannot be destroyed through the app's own doors, so the asset-linked test reads the asset as destroyed through a spy on `getSource`. The older R400 d test writes the status directly instead.
- (d) The route checks `s.indexStatus.state === "rebuilding"` and not `s.indexRebuild`. During the swap the status is always "rebuilding", because `onStart` sets it before the swap.
