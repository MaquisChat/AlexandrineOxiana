# FR-832 report: a destruction "with derived files" no longer misses a derived file stored between its plan and its change

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-832`, branch `fr-832-destroy-plan`, base 56dbf89. Not pushed.
Commits: a4cf458 (fix and tests), ad80f37 (service route test), b55aee9, 442ccac and 0709b1a (tests). Head **0709b1a**. `git status --short` is empty.
Read: the brief, r21/r22/r23-common.md, impl-common-reader.md, and the rulings R26, R92, R117, R147 and R379. R859 is not in the ledger yet; the brief carries it.

## What was built, ruling by ruling
1. **One rule, one function.** `goesWithDestroyed(assets, originals, includeDerived)` at `packages/library/src/repo/destroy.ts:65` is the only copy of the rule. It returns the originals, their proxies always, every other derived file with `includeDerived`, and what derives from those, as a fixpoint. It never adds a linked file or a destroyed one. Two callers use it: the planner (`retention.ts:369`) and the check inside the change (`destroy.ts:150`). The planner's own loop is gone.
   - One addition beyond the old planner loop: it now skips a **linked** derived file. The ruling's wording says so. No path makes a linked derived file (`deriveAssets` always copies), so nothing changes in practice.
2. **The plan is checked inside the change** (`destroyAssets`, `destroy.ts:136-151`):
   - After `assertDue`, the change reads every planned source as `cur`. The NotFound check runs first, unchanged, so a plan naming a file that is gone still behaves as today.
   - The rule is then applied again to `cur`. The roots are the plan item's ids that are originals in `cur`.
   - If it names any live id the plan does not hold, the change throws `DestroyPlanStaleError` (`repo/errors.ts:210`, exported from `repo/index.ts:26`). This happens before any file is moved, any stray is shredded or any certificate is written. `runMutation` rolls back the (empty) transaction and nothing reaches the audit log.
   - The destroy loop reuses the same `cur` objects.
   - **Interface change:** `DestroyInput.includeDerived: boolean` is new and required (`destroy.ts:94`). `DestroyPlanItem` is unchanged. Its only caller is `destroyRawLocked`.
3. **Plan again, from the start** (`retention.ts:352-441`):
   - `destroyRawLocked` wraps the whole plan in `attemptOnce(attempt)`: file sets, names and paths, policy and time zone, stray copies, holding backups, old copies, and the certificate and the input to `destroyProjectAssets`.
   - On `DestroyPlanStaleError` it calls `attemptOnce` again, at most `DESTROY_PLAN_RETRIES = 3` further times (`retention.ts:327`, also exported from the package entry `index.ts:329`). Any other error goes out at once.
   - After the last stale attempt the error goes out as it is.
   - Everything after the change (the `retention.destroyed` entry, the old-copies note, `settleBackups`) uses the plan of the attempt that succeeded.
4. **The "due" path** goes through the same function, so it gets the same check and re-plan. `assertDue` is unchanged and still runs first inside the change.
5. **Nothing else changes.**
   - The certificate is built by the same code with the same key order. The audit details of `retention.destroy` are unchanged: `includeDerived` is not added to them.
   - Without "include derived files", a destruction still takes proxies only.
   - No new sentence, no new dependency; the lockfile and package.json are untouched.
   - Existing tests are unedited and pass.
   - **Which test pins the certificate:** no existing test pins its whole content. The closest are `retention.test.ts:128` (toMatchObject of the main fields and the notice) and `retention.test.ts:165` (`written` toEqual `r.original`, `backups` toEqual, the asset ids and `trashedCopies`). So I added `retention-plan-stale.test.ts:389`. It pins the full content, the key order of the certificate and of the `retention.destroy` audit details, and the file text as `JSON.stringify(...,2)+"\n"`. It passed on 56dbf89 before any change and still passes.

## The seam
`retentionSeams.betweenPlanAndChange({ projectId, attempt, hold })` (`retention.ts:509`) is added to the existing test-only `retentionSeams` object.
- It is called through the existing `testSeam` helper (honoured only when NODE_ENV is "test", R47), after the whole plan of each attempt and just before the governed change (`retention.ts:391`).
- `attempt` counts from 0. `hold` lets a test take a backup under the destruction's own maintenance hold.
- It is not exported from the package entry.
- A test shows it is silent under NODE_ENV=production (`retention-plan-stale.test.ts:427`).
- The service test reaches it by a relative import, as `search-settings-routes.test.ts` already does.

## Tests (`packages/library/src/retention-plan-stale.test.ts`, plus one in the service)
The late file is stored through `repo.addDerivedAssets`, the same `deriveAssets` change that `addOcrAsset` (the OCR queue) uses.

- **Failed first.** On 56dbf89 every test failed except the certificate pin (no seam, no constant). I then added the seam alone, with no product change, and ran again. These failed for the real fault:
  - line 102, late text: one attempt, late file survives;
  - line 136, encrypted: late file not destroyed;
  - line 162, due path;
  - line 201, late proxy;
  - line 219, two levels: the transcript was not destroyed;
  - line 257, every attempt stale: the constant is missing;
  - line 296, backups: only one backup named;
  - lines 321 and 351, the two crash tests: the destruction resolved.
- **Guards that passed on the base, as they should** (behaviour that must not change):
  - line 182: without derived files, a late text is left alone, one attempt;
  - line 238: a late file of another original of the same source is left alone, one attempt;
  - line 389: the certificate pin.
- **Search.** "Search no longer finds its words" is checked on an index rebuilt from the library (`rebuildIndex`, then `search`). The live index cannot be used for this; see the first NEEDS A RULING item. An `it.fails` probe at line 378 pins that pre-existing defect.
- **Every attempt stale** (line 257) checks that:
  - the error goes out as `DestroyPlanStaleError` after exactly 4 seam calls;
  - nothing is destroyed and no certificate is written;
  - the audit log has no `retention.destroy` or `retention.destroyed` entry, only the derived stores;
  - the stray copy in `.tmp/trash-*` is still there;
  - no txn marker is left;
  - with `seams.failUndo = "trashed"` no rolled-back-incomplete-write warning appears, which proves the stale attempt moved no file.
- **Crashes.**
  - Line 321: a SimulatedCrash between the stale attempt and the next. Nothing is left behind (no marker or trash, nothing destroyed, no certificate, no entry, chain verifies). The destruction then succeeds and takes the late file. Only one retry happened, because only a stale plan is retried.
  - Line 351: a crash at `before-audit` in the attempt after a stale one rolls back fully on reopen (R26).
- **Service.** `apps/library-service/src/fieldwork-governance.test.ts` has a new test, "FR-832: a plan made stale on every attempt…". The route answers **500 `{code:"INTERNAL", message:"Something went wrong. Nothing was changed by this request unless it says otherwise."}`**. That sentence already exists (`apps/library-service/src/errors.ts:247`, the generic fallback) and is true here. The file stays due and no certificate is listed. No product change in the service.

## Mutations (each alone, run on the new test file, restored with `git checkout -- <file>`)
| # | Mutation | Caught by |
|---|---|---|
| M1 | stale check removed (destroy.ts) | 9 tests (late text, encrypted, due, proxy, two levels, every-attempt, backups, both crashes) |
| M2 | check applied to the plan's own snapshot (`cur.assets` filtered to planned ids) | the same 9 |
| M3 | re-plan reuses the first attempt's holding backups | backups test |
| M4a | one fewer retry (`>= RETRIES-1`) | every-attempt-stale test |
| M4b | one more retry (`> RETRIES`) | every-attempt-stale test |
| M5 | shared rule: "what derives from those" removed (parents checked against originals only) | two-levels test |
| M6 | check skipped on the due path | due-path test |
| M7a | stale thrown inside the destroy loop, after the item's files were moved to the trash | every-attempt test (only through the `failUndo` assertion added for it; before that it survived, because the rollback puts the files back) |
| M7b | stale thrown after the stray copies were shredded | every-attempt test (the stray copy is gone) |
| M8 | planner passes `includeDerived: false` to the change | 8 tests |
| M9 | change always checks as if with derived files | without-derived late-text test, certificate pin |
| M10 | any error is retried, not only a stale plan | both crash tests |
| M11 | seam not guarded by NODE_ENV | the seam test |
| M13 | rule ignores proxies when without derived files | late-proxy test, certificate pin |
| M14 | check's roots are every original of the source, not the planned ones | another-original test |
| M15 | planner's rule loses the includeDerived switch | 7 tests |

Not covered by a test: the re-plan re-reading the **old copies** (a mutation keeping the first attempt's `copies` would survive). The brief's test list names only the backup case; the old copies are re-read by the same `attemptOnce` code.

## Ruling 6: other places that decide a set outside a governed change and apply it inside one later
| Place | file:line | Set decided outside? | Could a file stored in between be missed? |
|---|---|---|---|
| Delete a source | `repo/sources.ts:894-930` | No: read inside (`deleteSourceInTx`), whole folder trashed | No: anything stored before the change is in the folder |
| Import undo: merges | `import/bulk/undo.ts:131-180`, `merge.ts:196-199` | Added asset ids come from the journal; derived files are found inside, from `now` | No window. Note: the derived step is one pass, not a fixpoint. It catches a chain only because assets are appended in order. A pre-existing minor, not this fault |
| Import undo: created sources | `undo.ts:186-212` | Ids decided outside, each deleted in its own change | No: each deletion trashes the whole folder read inside. A new source of the batch cannot appear: the batch's slot is held (R63) |
| Import undo: collections/tags | `undo.ts:215-256` | "In use" decided outside | Not files. A source put in a collection meanwhile loses that membership (`deleteCollection` strips it inside, `repo/collections.ts:177`). A tag added meanwhile is left dangling (`deleteTags(ids, [])`). No data left behind |
| Delete participant / session; withdraw consent | `repo/fieldwork.ts:424, 510, 544` | No: links read inside | No |
| Remove a Find queue entry with its held file | `repo/review.ts:831` | No: inside | No |
| Detach a consent form | `repo/fieldwork.ts:~320-340` | Inside; deletes no file | No |
| Destruction: stray copies in `.tmp/trash-*` | `retention.ts:385` (plan), shredded in `destroy.ts` | Yes | Hardly. A new orphan between plan and change would need a change whose marker is gone, and a failed roll-back keeps its marker (skipped anyway). Same as before |
| Destruction: backups to remove | `retention.ts:388` | Yes, by design (R147); now re-read on each attempt | No new backup can appear while the maintenance hold is held. A backup made after the change holds no destroyed file |
| Destruction: old copies | `retention.ts:394` | Yes, by design (R379); now re-read on each attempt | A move between plan and change is not expected under the hold. Not examined further |
| Prune backups | `export/backup.ts:1499-1530` | Under the maintenance hold | No |
| Emptying the trash | none found | `grep -i "empty trash"` in packages and apps finds nothing | — |

Nothing in this table needs a ruling for leaving a **file** behind.

## NEEDS A RULING
1. **The live search index keeps the words of a destroyed derived text.** This is pre-existing and independent of FR-832. It happens after **any** destruction with derived files, with or without a late file.
   - **What the brief says:** the late text's words are "no longer found by search".
   - **What I found:**
     - `readExtractedText` (`packages/library/src/index/load.ts:69-89`) picks the newest ocr-text or transcript. Once that one is destroyed it finds no file and gives `undefined`.
     - `putSource` (`packages/library/src/index/db.ts:314`, `extractedText ?? old?.extracted_text ?? ""`) then keeps the old text.
     - So the destroyed words stay searchable until the index is rebuilt.
     - Proved by the `it.fails` probe at `retention-plan-stale.test.ts:378`; I also ran a probe on the unmodified destruction path, which found the word.
   - **Options:**
     - (a) A destroyed asset never counts as text, and an empty result clears the stored text: `readExtractedText` skips `status === "destroyed"` and the sink passes `""` rather than `undefined` when it read nothing.
     - (b) `destroyAssets` re-indexes with an explicit `""` when it destroyed the source's text assets.
     - (c) Leave it as it is.
   - **Recommendation:** (a), as its own small task with a test. The certificate tells the researcher the text is gone, but search still shows the source for those words.
2. **Pending OCR entries of a destroyed original are kept** (observed, not examined). `destroyAssets` drops `pendingProxies` of destroyed assets but not `pendingOcr`. A finished OCR is still refused by R92 I4 (`DestroyedParentError`), so nothing is stored, but the queue entry stays. Recommendation: look at it with the OCR queue's owner. It is probably minor.

## Runs (each alone, foreground, `nice -n 10`)
| Run | Result |
|---|---|
| `src/retention-plan-stale.test.ts`, three times at the end | 14 passed each time (6.8 s, 6.0 s, 6.1 s): steady |
| `src/retention.test.ts` | 23 passed |
| `src/retention-confirm.test.ts` | 3 passed |
| `src/retention-closing.test.ts` | 10 passed |
| `src/retention-old-copies.test.ts` | 41 passed |
| `src/export/retention-r147.test.ts` | 37 passed |
| `src/destruction-reading.test.ts` | 4 passed |
| `src/export/backup-r138.test.ts` | 20 passed |
| `src/export/restore-governed.test.ts` | 77 passed |
| `src/export/retention-restore.test.ts` | 9 passed |
| `src/export/retention-check-unmade.test.ts` | 1 passed |
| `src/repo/damaged-project.test.ts` | 19 passed, 1 skipped |
| `src/seams-inert.test.ts` | 10 passed |
| service `src/fieldwork-governance.test.ts` | 31 passed |
| service `src/close-during-attach.test.ts` | 14 passed |
| service `src/media.test.ts` | 35 passed |
| service `src/server.test.ts` | 167 passed, 1 skipped, 2 failed: the two known citation tests that need `pnpm fetch-csl` (POST /cite; R390 (c) /bibliography) |
| `pnpm --filter @ao/library typecheck` | clean |
| `pnpm --filter @ao/library-service typecheck` | clean |

No repo-layer test calls `destroyAssets` directly; the repo layer is covered through `destroyRaw` by the files above.
Scratch: I made one folder in my own scratchpad with one script (`fr832/mut.py`). Both were removed by exact name. No shared scratch folder was used, no command was refused, and no background process was started.
