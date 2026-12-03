# P2S2 join: a destroyed page text (report)

Branch `p2s2-join`, worktree `.claude/worktrees/p2s2-join`. Commit 02c8eb3 is on top of 8ca068d and adds one file, `packages/library/src/capture/browser-capture-text-destroy.test.ts`, with 5 tests. No product code was changed and nothing was pushed. `git status --short` is empty.

## The tests and what each one proves
Each test uses its own rare word, found in nothing else in the library. Search always means the LIVE index, with no rebuild.

1. **Plain project.** A page is saved and its real text job finishes, so search finds the word. Before the destruction the word's bytes are in the index files, which shows that the byte check can see them. The test then destroys the html-snapshot with derived files and finds:
   - the page-text is recorded `destroyed` and its file is gone (the html-snapshot too);
   - the certificate names exactly the html-snapshot and the page-text;
   - `indexErrors` is empty;
   - the live index no longer finds the word, but still finds the source by its title;
   - no file in the library folder whose name starts with `library.sqlite` holds the word, as written or lower-cased, in UTF-8 or UTF-16LE. No checkpoint is made by the test.
2. **Encrypted, unlocked project.** The page-text is sealed (`encrypted: true`). After the destruction with derived files:
   - the page-text is `destroyed` and its file is gone;
   - the certificate names it;
   - the in-memory index no longer finds the word, but still finds the title.

   I added one check beyond the brief, because `retention-plan-stale.test.ts` already makes the same check for an encrypted project: no file under the library holds the word in either encoding.
3. **Probe P1.** A held text worker keeps the page's text back while the destruction makes its plan. Inside `retentionSeams.betweenPlanAndChange` (attempt 0), the worker is released and the job runs to its end. The page-text is then stored on disk and found by search. The destruction plans again (attempts `[0, 1]`). When it returns:
   - the late page-text is `destroyed` and its file is gone;
   - the certificate names the html-snapshot and the late page-text;
   - the live index does not find the word;
   - no `library.sqlite*` file holds its bytes.
4. **A text job that finishes after the destruction has returned.** The worker is held, the destruction runs with derived files (its certificate names only the html-snapshot), and then the worker is released. The test finds:
   - `addDerivedText` is called once and rejects with `DestroyedParentError`;
   - no page-text asset exists;
   - search does not find the word;
   - no file under `.tmp` holds the word.

   `browser-capture-text.test.ts` does not pin this case: it has no destruction at all. Until now it existed only as the removed probe P1b of the second look.
5. **Without "include derived files"** (pinned, not judged). The test destroys the html-snapshot alone and finds:
   - one attempt, so the plan is not stale;
   - the html-snapshot is destroyed and its file gone;
   - the certificate names only the html-snapshot;
   - the page-text's status stays unset (live), its file is still on disk with the word in it, and search still finds the source by the word.

## What a page-text does without "include derived files"
`goesWithDestroyed` (`repo/destroy.ts:69-85`) takes a derived file of a destroyed original only when it is a `proxy` or when `includeDerived` is set. A `page-text` is neither, so when only the html-snapshot is destroyed the page's whole text stays live and on disk (in the clear in a plain project), searchable, and absent from the certificate, while its parent is recorded destroyed. This is the same behaviour as OCR text, which `retention-plan-stale.test.ts` "without derived files" and `destroyed-text.test.ts` "(guard)" already pin.

## Mutations
Each mutation was applied alone, run against the new file, and restored with `git checkout -- <file>`.

| Mutation | Result |
|---|---|
| `"page-text"` removed from the list of kinds in `index/load.ts:82` | killed by tests 1, 2, 3, 5 |
| the filter `a.status !== "destroyed"` removed from `index/load.ts:84` | **survived** |
| the stale-plan check removed from `repo/destroy.ts:156` (the loop that throws `DestroyPlanStaleError`) | killed by test 3 |
| the destruction's re-index hook removed from `repo/destroy.ts:202` (`sink.indexSource(...)`) | killed by tests 1, 2, 3 |
| the checkpoint hook removed from `repo/destroy.ts:208` (`sink.checkpointLog`) | killed by tests 1 and 3 (the byte check) |

Why the filter mutation survives: in these tests the destroyed page-text is the only text the source has. Without the filter it becomes a candidate again, but its file is already gone, so `readExtractedText` reports `unreadable`. `textAtDestruction` turns that into the empty text, which is the same answer the filter gives at the destruction. The mutation only shows when a second live text of the same kind is shadowed, or in a later ordinary re-index of an index that still holds the words. For OCR text, `index/destroyed-text.test.ts` ("two originals …", "R863 2 (b)") kills it. I added no page-text version of those tests because they were not in the brief.

## Runs
All runs were in the foreground at `nice -n 10`, with the package's own time-outs.

| Run | Result | Duration |
|---|---|---|
| new file, run 1 | 5/5 passed | tests 3.26 s |
| new file, run 2 | 5/5 passed | tests 3.29 s |
| new file, run 3 | 5/5 passed | tests 3.31 s |
| `src/capture/browser-capture-text.test.ts` | 16/16 passed | 31.8 s |
| `src/retention-plan-stale.test.ts` | 14/14 passed | 4.7 s |
| `pnpm --filter @ao/library typecheck` | clean | |

The new file is steady across the three runs. Its slowest test is test 1 (plain project), at 914 to 1034 ms.

## NEEDS A RULING
None from a failing test: every test passes and none is marked `it.fails`. The coordinator still has to rule on the behaviour that test 5 pins: without "include derived files", the page's text survives the destruction of its page, is still searchable, and is not named in the certificate.
