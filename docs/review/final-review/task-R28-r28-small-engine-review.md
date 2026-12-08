# Review: branch `r28-small-engine` (worktree fr-833), 4a42077..04372e8

Verdict: **NOT READY**. Three of the mends are present, small and caught by their tests. One part of item (a) point 3 is not covered: the service's hand-over of the index (`apps/library-service/src/transcriptions.ts`) can be removed and no test fails. This is the change a person actually depends on in the app. Several conditions inside the new `inputDestroyed` are also untested, including the brief's explicit "if no asset can be found for the path, behave as today".

Commits: four, one per item. Each touches only its item's files. Each ends with the two trailer lines (Co-Authored-By, Claude-Session), and no model is named anywhere else. The diff has no `innerHTML`, no colour and no new visible string.

## Findings

### F1 (important): FR-838 (3), the service's half of the mend is not covered by any test
- What: `Transcriptions.rerun` now passes `s.index` to `transcriptionRerun` (apps/library-service/src/transcriptions.ts:194). Mutation M12 removed that argument. The tests that exercise this code still all pass: apps/library-service `transcription-jobs.test.ts` (40/40) and `transcription-list-routes.test.ts` (24/24). The new library test (`fr838-destroyed-input-rerun.test.ts`, "the jobs row is no longer queued after the rerun") calls `transcriptionRerun(kit.repo, rec, undefined, handle)` directly and never goes through the service.
- Why it matters: in the app this hand-over is the only route by which the row gets updated. `transcriptionRerun` cancels the record first. The client's own FR-838 (1) cancel then finds it already ended (`cancelPendingJob` returns false before `upsertJobRow`). If the argument is lost, the row stays `queued`, which is exactly the fault FR-838 (3) describes, and no test would notice.
- Smallest mend: add one service-level test, for example in apps/library-service/src/transcription-jobs.test.ts. Leave a transcription pending, destroy its recording, call `state.resumeWorkerJobs` (or `transcriptions.rerun` followed by the client's `resumePending`), then assert that the index's `jobs` row is `cancelled`.

### F2 (small): "no asset found for the path → as today" is not asserted
- `inputDestroyed` ends with `return false` when no asset matches the path. Mutation M8 changed it to `return true`, which silently cancels any path-only record whose file is missing. No test failed: fr838 (4/4), job-journal-paths (26/26), worker-client (30+2 skipped), fr834-destroy-ends-jobs (27), fr834-review-fix (25), job-journal (28).
- The brief asks for this behaviour by name. A person would otherwise lose a failure report for a file that went missing without being destroyed.
- Mend: add a test with a path-only pending record whose file was removed outside the app (the asset is still live) or which matches no asset. Assert that it still fails once with INPUT_NOT_FOUND.

### F3 (small): the `extras.input === undefined` guard is untested
- Mutation M6 dropped the guard and nothing failed: fr838 4/4, library transcription-jobs 15/15.
- The guard matters in one case. A transcription record that names no recording (the "fallback" in `transcriptionRerun`) and whose stored path is a destroyed copy is rerun on the source's other recording (`extras.input` set). Without the guard it would be cancelled instead.
- Mend: one test for that case, or a comment-free assertion in the FR-834 fallback test.

### F4 (small): other conditions of `inputDestroyed` survive mutation
- M4: dropping `!a.linked &&` from the path search survives.
- M9: `catch { return true }` survives. A failure to read would then cancel instead of settling "as before", as the JSDoc promises.
- Neither is a wrong behaviour today. Both are untested conditions the mend adds.

### F5 (small): FR-835, "index open during a rebuild" is pinned only by older tests
- Mutation M18 dropped `!s.index.isOpen`, which turns every rebuild into an empty list. The new fr835 file still passes, because its "index open" case has no rebuild in progress. open-library.test.ts catches it (3 failures).
- Mend (optional): in fr835, set `indexStatus` to rebuilding with the handle open and assert that the items are listed.

### F6 (note, not a fault): what a person sees at the swap
- Probe: a real forced rebuild, with the list asked from inside `afterClose`. With the handle closed, `s.indexStatus` is `{state:"rebuilding", done:1, total:1}`, and the route answers 200 `{total:0, items:[], index:{…rebuilding}}` for both the plain and the text query. `findIndexState` says "needs-rebuild" at that moment, as the brief warned; the route does not use it. After the rebuild the list answers normally (total 1).
- The screen (packages/ui/src/screens/Library.tsx:1306) then shows the existing sentence "The library's search index is being rebuilt from its files. …" for that moment, where the list was before. It re-reads when the rebuild ends (Library.tsx:659-667). This is an existing sentence shown at another time, which the brief allows.
- One difference from a mid-rebuild answer: there is no `incomplete` flag and no items. This is acceptable because nothing can be searched while the handle is closed.

## Mutation table

| # | Mend / condition | Change | Caught by |
|---|---|---|---|
| M1 | (a) new block in resumePending | condition forced `false` | fr838: path-only and asset-linked tests; job-journal-paths R400 (d) |
| M2 | (a) asset-linked branch | `return false` | fr838 asset-linked; job-journal-paths R400 (d) |
| M3 | (a) path branch, asset found | `return false` | fr838 path-only |
| M4 | (a) `!a.linked &&` | removed | **SURVIVED** (fr838) |
| M5 | (a) `existsSync(path)` | inverted | fr838 path-only |
| M6 | (a) `extras.input === undefined &&` | removed | **SURVIVED** (fr838, library transcription-jobs) |
| M7 | (a) cancel with `this.index` | index dropped | fr838 both kind tests (rowOf) |
| M8 | (a) no asset found → `false` | `true` | **SURVIVED** (fr838, job-journal-paths, worker-client, fr834-destroy-ends-jobs, fr834-review-fix, job-journal) |
| M9 | (a) `catch → false` | `true` | **SURVIVED** (fr838, job-journal-paths) |
| M10 | (a) path outside library → `false` | `true` | job-journal-paths (4 tests) |
| M11 | (a3) transcriptionRerun passes `index` | dropped | fr838 (3) |
| M12 | (a3) service passes `s.index` | dropped | **SURVIVED** (service transcription-jobs 40/40, transcription-list-routes 24/24) |
| M13 | (b) `\p{Cs}` replace | removed | html-strip: both FR-836 surrogate tests |
| M14 | (b) only lone surrogates | `[\uD800-\uDFFF]` (pairs too) | html-strip: emoji byte-for-byte test |
| M15 | (c) `!destroyed.has(j.assetId)` | removed | retention-ocr-pending new test |
| M16 | (c) only destroyed assets in set | all assets | retention-ocr-pending (2 tests) |
| M17 | (d) the new guard line | removed | fr835 closed+rebuilding |
| M18 | (d) `!s.index.isOpen` | removed | fr835 passes; open-library (3 tests) |
| M19 | (d) `state === "rebuilding"` | removed | fr835 closed, no rebuild (500) |

Each mutation was undone with `git checkout -- <file>`, and the status was clean after each one.

## Words

The diff adds or changes no string a person can see: only code comments, test names and a commit text. Existing words now show at other times:
- FR-835: at the swap moment, the existing "The library's search index is being rebuilt from its files. The sources appear here as soon as it has finished; nothing in the library has been lost." shows instead of the list's error.
- FR-838: a failed OCR or viewing-copy job (INPUT_NOT_FOUND) is no longer shown for a destroyed input.
- FR-832: fewer OCR failure lines and a lower count.
- FR-836: "The page's HTML could not be processed, so only its screenshot was kept." no longer shows for such pages. A saved page can now hold U+FFFD (a character, not a sentence).

## Type checks and test files (one at a time, nice -n 10)

`tsc --noEmit -p .` returned 0 for packages/library and 0 for apps/library-service.

Results are given as passed (+skipped) / the slowest test.

packages/library:
- fr838-destroyed-input-rerun: 4 / 228ms
- transcription-jobs: 15 / 247ms
- worker-client: 30+2 / 1.24s
- job-journal-paths: 26 / 189ms
- job-journal: 28 / 12.7s
- retention-ocr-pending: 6 / 160ms
- capture/html-strip: 150 / 5.1s
- fr834-destroy-ends-jobs: 27 / 4.1s
- fr834-review-fix: 25 / 7.1s
- fr825-worker-lock: 42 / 5.2s
- fr837-working-copies: 25 / 2.1s
- service-support: 31 / 0.56s
- transcript-store: 6 / 1.46s
- worker-env: 3 / 34ms
- worker-tools: 10 / 129ms
- repo/lock-guards: 7 / 256ms
- fs/fr851: 21 / 210ms
- export/project-export: 24 / 0.94s
- capture/download-run: 37 / 3.9s
- capture/estimate: 3 / 2ms
- capture/fr837-capture-copies: 4 / 0.65s
- capture/fr848-raw-output: 21 / 1.7s
- capture/link-capture-locked: 3 / 115ms
- capture/link-capture: 70+1 / 0.73s
- capture/live.smoke: 0+1 / -
- capture/profile-capture: 69 / 5.0s
- import/attach-closing: 5 / 1.2s
- import/attach: 82 / 0.83s
- import/device: 14+14 / 237ms
- import/queues-closed: 2 / 118ms
- import/bulk: 134 / 3.1s
- import/watch: 149 / 4.3s
- import/zotero-local: 85 / 4.6s
- repo/lock-mid-read: 42 passed, **2 failed**; slowest 260s (R404 restoreBackup).
  - Both failures are `CslBundleMissingError` (no CSL bundle in this environment; the builder saw the same). They are unrelated to the diff.
  - This run took about 11 minutes, over the ten-minute bar. Another session was running the same file at the same time, so the machine was loaded. The tool moved the run to the background, and I waited for it to end before starting any other run.

apps/library-service:
- fr835-sources-during-swap: 3 / 193ms
- records: 11 / 0.85s
- sources-list-pdf: 5 / 2.1s
- open-library: 28 / 4.0s
- transcription-jobs: 40 / 3.7s
- transcription-list-routes: 24 / 1.35s

Probe: apps/library-service/src/r28-small-engine-probe.test.ts ran a real forced rebuild and asked for the list in `afterClose`. It passed, and its output is described under F6. The file was removed afterwards by its exact name.
