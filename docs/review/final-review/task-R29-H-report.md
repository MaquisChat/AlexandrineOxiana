# Report: FR-846 parts B and C ("Hide from this list"), task R29-H

Worktree `.claude/worktrees/fr-837`, branch `fr-846-hide`. Start 183c299 (checked: branch, head, clean status). New head **df9b5fd**. Not pushed.

## Probe: what can refuse a hide

Where it is decided: `runMutation` -> `decide` (`packages/library/src/repo/mutate.ts` ~415-456) evaluates
`storeRequest(current.source.provenance)` (`packages/library/src/repo/sources.ts:114`). That gives
`{ action: "store", store: { identifiable: provenance.identifiable, hasLocation: false, legalBasis?: provenance.legal.basis } }`.
The engine (`packages/core/src/governance/engine.ts`, `store()`, ~235-255) plus `enforceConditions` (mutate.ts ~375-394) can refuse it only by:

1. **`consent.requireLegalBasis: true` with an identifiable source whose provenance has no legal basis.** The person reads (screen, through `errorText`):
   "The project's rules don't allow this. This project's rules do not allow that. Record a legal basis for identifiable data before storing it".
   The refusal is audited (`action: store`, `decision: deny`, `details.op: asset.hide-row`).
2. **`pseudonymizeFileNames` (or `encryption.atRest: required`) in an unencrypted project.** This gives a condition the project cannot honour, so the change is refused with GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON or GOVERNANCE_NEEDS_ENCRYPTION_REASON. `setGovernance` already refuses both rules for an unencrypted project that holds identifiable data (governance-edit.ts ~154-160). The only way left is `containsIdentifiable: false` together with a source stored as identifiable, which is not an ordinary case.
3. **A missing or unreadable governance.yaml.** Everything is refused ("Policy could not be evaluated: …"). This is damage, not a rule.

Location rules cannot refuse it (`hasLocation` is false). Residency, protocol, processing, capture and retention rules do not take part in a store request. The probe test checked this: tightening all of them still allowed the change.

How the probe was made: a temporary test file. It ran the same request through `updateSource` (log H-1) and was then removed. The probe is now pinned in the final suites: `sources-hide-row.test.ts` "the probe of ruling 6 …" and the route test "the project's rules refuse it … 403".

**Would an ordinary project refuse it? No, so I did not stop.**
- With a new project's defaults (`requireLegalBasis: true`, encrypted), every identifiable source must already carry a legal basis when it is imported. Provenance never changes (R76), so the store request that let it in is asked again and is allowed.
- Case 1 can only happen in a project where `requireLegalBasis` was off when the source came in and is turned on later: the Governance screen checkbox "Every identifiable source records its legal basis", or adding the GDPR profile. Turning it off needs a loosening with a reason, or hand-written rules.
- In that project, every other change of that source's record is refused the same way today: edit details, recheck, annotations, relink. The hide is no worse than those.
- There is no way out for such a source except loosening the rule, because a legal basis cannot be added to an existing provenance. This is a gap that already exists, not a new one.

## What was built (line counts: added/removed)

Commit 1, 0654d07 (core field and library):
- `packages/core/src/model/asset.ts` +6: `hiddenFromListAt: Timestamp.optional()`.
- `packages/library/src/repo/sources.ts` +109:
  - `AssetNotDestroyedError`.
  - `hideAssetRow`: asserts writable, asserts unlocked, reads outside the change and returns at once if already hidden. Inside `runMutation` it reads again, re-checks (not there -> NotFoundError("Asset"), not destroyed -> AssetNotDestroyedError, already hidden -> nothing to change), writes with `writeSourceFile`, calls `tx.entity` and `tx.record("asset", …)`. Op `asset.hide-row`. No `tx.index`.
  - `showAssetRows`: same pattern. It clears the field on every destroyed file that holds it, with one `tx.record` per file. Op `asset.show-row`, entity is the source.
  - A change that finds nothing to do once inside throws a private sentinel. The change is rolled back, not audited, and the record is re-read and returned.
- `packages/library/src/repo/repo.ts` +10: `Repo.hideAssetRow`, `Repo.showAssetRows`.
- `packages/library/src/index.ts` +1/-1: exports `AssetNotDestroyedError`.
- Tests: `packages/core/src/model/model.test.ts` +20, `packages/library/src/repo/sources-hide-row.test.ts` +395.

Commit 2, 8fc7548 (service and client):
- `apps/library-service/src/routes/sources.ts` +18: `POST /projects/:id/sources/:sid/assets/:aid/hide-row` and `POST /projects/:id/sources/:sid/show-rows`. Both use requireWritable and sourceOf, then answer `record(sf)`.
- `apps/library-service/src/errors.ts` +4: AssetNotDestroyedError -> 409 CONFLICT "Something changed in the meantime.".
- `packages/ui/src/api/library.ts` +4: `sources.hideRow`, `sources.showRows`.
- Tests: `apps/library-service/src/fr846-hide-row-routes.test.ts` +191, `packages/ui/src/api/library.test.ts` +18.

Commit 3, df9b5fd (screen):
- `packages/ui/src/screens/SourceDetail.tsx` +129/-10:
  - `isHiddenLine`: true only when the record is destroyed AND holds the field.
  - `notListedWords`.
  - `FileLineMenu` (role=menu, aria-labelledby the file name, one menuitem): takes the focus; Escape or Tab closes it and gives the focus back; a press outside closes it and gives the focus back unless the press lands on something that takes the focus.
  - `onContextMenu` only on destroyed lines, with preventDefault.
  - The "Files" heading gets tabIndex=-1 and a ref; the focus goes there after a hide and after List again.
  - The count line `.ao-files-hidden` with the "List again" button. The button and the item are disabled when read-only or while a request is out.
  - A refusal shows `failed(err, "The change could not be saved.")`, which is the existing fallback, and reads the record again.
- `packages/ui/src/components/library.css` +24: `.ao-file-line--destroyed`, `.ao-file-menu`. Tokens only (`--space-1`, `--surface`, `--line-strong`), copied from the annotation menu.
- Tests: `packages/ui/src/screens/SourceDetail.test.tsx` +209/-1.

## Tests: what each asserts, and how it failed first

Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`.

**Core** (`model.test.ts`), first failure in log H-2, before the field existed:
- The field parses, and absent is fine. Failed with "expected undefined to be '2026-12-08T09:00:00.000Z'".
- A non-time is refused. Failed with `"yesterday": expected true to be false`.
- SourceFile keeps it. Failed with "expected undefined …".

**Library** (`sources-hide-row.test.ts`, 18 tests). In log H-3 all 17 then-present tests failed with `TypeError: kit.repo.hideAssetRow is not a function` (or `showAssetRows`). The backup-discard test failed with "expected TypeError … to be an instance of BackupDiscardedError".
- One governed change. Asserts:
  - the field equals the change time and every other asset, the provenance and the annotations are unchanged;
  - there is exactly one audit entry (store/allow, entity asset, op asset.hide-row, txn, changes > 0);
  - the change log names the asset with hiddenFromListAt.
- Already hidden: same record, same bytes, no new audit entry.
- The record is read again inside the change. Two hides of two files at once both land; two hides of one file make one entry; two List agains make one entry. Added after the code. I planted a fault (used the outside read inside the change). It failed with "expected undefined to be '2026-12-08T09:00:00.000Z'" (log H-6), then I restored the code.
- Refusals: live original and transcript -> AssetNotDestroyedError; another source's file, a missing file and a missing source -> NotFoundError. In each case the bytes are unchanged and nothing is audited.
- A locked project (both changes) -> ProjectLockedError. A read-only library (both changes, including an already-hidden line) -> ReadOnlyLibraryError. Nothing written.
- The probe: legal basis turned on -> PolicyDeniedError with the rule's sentence. The deny is audited with op asset.hide-row and the record is unchanged.
- A crash at before-changes or before-audit rolls the hide back; a crash at before-marker-delete leaves it committed (R26 harness, reopen).
- No index calls (a spy IndexSink) for a hide or for List again (F4).
- F11: the transcript's record is unchanged, still names the original as parent, its file is there, and nothing cascades.
- List again: one entry (entity source, op asset.show-row); the change log grows for both files; every asset equals its record before the hide (same words and date).
- List again with nothing hidden: same bytes, no entry.
- List again with a crash before-audit: rolled back.
- A destruction plus a hide between the archive and the commit: the backup is still discarded with DESTROYED_MEANWHILE.
- F6: a hide during a backup. The backup is kept (no backup.discarded entry), no raw bytes are in the zip, and the restored copy keeps hiddenFromListAt and both destroyed records.
- A backup from before the destruction, restored after the hide: "1 file was destroyed earlier under a retention rule and was not restored.", leftOut 1.
- Export: omittedFiles 2, "2 files were destroyed under the project's retention rule and are not included.", and the exported source.json keeps the field.
- Two set-up errors were fixed after the first green run (log H-4): the lock and unlock are audited themselves, and the destruction removes the library's own backups, so an outside copy is used, as restore-governed does.

**Service** (`fr846-hide-row-routes.test.ts`, 6 tests). All failed first with `404 "There is no such route."` (log H-11). They assert:
- 200 with the record; the same record again; List again 200.
- A live file -> 409 `{code: CONFLICT, message: "Something changed in the meantime."}`, nothing written.
- 404 for a missing file; 404 "That source was not found." for a missing source.
- 403 POLICY_DENIED with the rule's sentence as reason.
- 423 for both routes on a locked project.
- 409 READ_ONLY for both on a read-only library.

**Client** (`library.test.ts`). Failed first with `TypeError: … sources.hideRow is not a function` (log H-13). Asserts the paths (encoded) and the POST method.

**Screen** (`SourceDetail.test.tsx`, 10 new tests). The first run (log H-17) had 9 failures, for example "expected true to be false" (right click not prevented), "Unable to find … menuitem … Hide from this list", "Unable to find role=alert", "… button … List again".
- A right click only on a destroyed line opens the menu. It is named "talk.m4a" through the UserText span, has one item "Hide from this list" with the focus, and the line has no button and no tabindex. A live line, the heading and the title are not prevented and open no menu.
- Escape, and a click outside, close the menu and give the focus back to "Recheck". Nothing is sent.
- Enter, and Space: one request, no dialog; the line leaves; the focus is on the "Files" heading; "1 destroyed file is not listed." with "List again", muted.
- A click on the item hides too. With two hidden: "2 destroyed files are not listed.". List again sends one request; the line comes back with the identical words; the count line goes; the focus is on the heading.
- A record that holds the field: the line is not drawn; 3 are counted in the plural; a live file with the field is drawn; with all lines hidden there is no "No files attached.".
- The coordinator's clarification: a live asset whose record holds the field is drawn "live.pdf pdf · 1 KB", with no count line and no "List again". This test passed already before the screen change, because the old screen drew every line. It pins the rule, and it fails if the `status === "destroyed"` part of `isHiddenLine` is removed.
- Read-only: the item is disabled; the menu takes the focus and Escape closes it; "List again" is disabled; nothing is sent.
- A hide refused (403): the alert reads exactly "The project's rules don't allow this. This project's rules do not allow that. Record a legal basis …", the record is read once more, and the line stays.
- List again refused (409 READ_ONLY): "This library is read-only, so nothing was changed.", and the record is read again.

## Results of every run

| Log | What ran | Result | Time |
|---|---|---|---|
| H-1 | probe | 4/4 | 2.1s |
| H-2 | core model | 3 fail (expected) | |
| H-3 | library | 17 fail (expected) | |
| H-4 | library | 15/17 (set-up errors) | |
| H-5 | library | 17/17 | 6.8s |
| H-6 | race test against the planted fault | 1 fail (expected) | |
| H-7 | library | 18/18 | 17.7s |
| H-8 | core model | 30/30 | 1.4s |
| H-9 / H-10 | typecheck core / library | ok | |
| H-11 | service | 6 fail (expected) | |
| H-12 | service | 6/6 | 8.5s |
| H-13 | client | 1 fail (expected) | |
| H-14 | client | 11/11 | |
| H-15 / H-16 | typecheck service / ui | ok | |
| H-17 | screen | 9 fail (expected) | |
| H-18 | screen | 63/63 | 8.2s |
| H-19 | typecheck ui | ok | |
| H-20 | whole `packages/core` | 20 files, 1096 passed, 20 skipped | 4.4s |
| H-21 | whole `packages/ui` | 145 files, 3394 passed | 349s |
| H-22 | library: sources-*, backup*, restore*, project-export*, retention, destruction-reading | 18 files, 282 passed | 56s |
| H-23 | service: fr846 routes, server, ui-only-routes, records, source-availability, sources-list-pdf, fr835, fr834, event-errors | 340 passed, 1 skipped, 2 failed | 116s |

The 2 failures in H-23 are in `server.test.ts`: "POST /cite …" and "R390 (c): POST /bibliography …". Both fail with "The citation styles are not installed." (CslBundleMissingError). The CSL bundle (`pnpm fetch-csl`) is not present in this worktree. This change touches no citation code, so it is a set-up gap, not caused by it. I did not fetch the bundle (no downloads).

Lint: no package touched, and not the root, has a `lint` script (checked every `package.json`), so no lint was run.

## Every new word a person can see or hear

Only the owner's words:
- `packages/ui/src/screens/SourceDetail.tsx:216` "Hide from this list".
- `:177` "1 destroyed file is not listed." / "{n} destroyed files are not listed.".
- `:867` "List again".

Names and sentences reused, not new:
- The menu's accessible name is the file's own name (aria-labelledby).
- The service's 409 message "Something changed in the meantime." (`apps/library-service/src/errors.ts:198`) is the screen's existing CONFLICT lead (`packages/ui/src/api/library.ts` CODE_LEAD). The screen says it once.
- The fallback "The change could not be saved." already exists in the panel.
- The 404 for a missing file is the existing pattern "Asset <id> not found".
- The raw op names `asset.hide-row` and `asset.show-row` show in the audit log screen as they are (ruling 5; nothing added to PLAIN_OPS).

## Known limit

A person who uses only the keyboard cannot hide a line. The row is not focusable and no key opens the menu, as the owner chose: right click only. "List again" is an ordinary button and can be reached by keyboard.

## Where the code differed from the papers, and what I did

- **A live file gets 409 CONFLICT.** The design and the judge's F12 ask for 409, so I kept it. It needed a message, and to add no new words I used the screen's existing conflict lead "Something changed in the meantime.". A missing file gets 404 NotFoundError("Asset") and a missing source "That source was not found.".
- **modifiedAt.** As in relink, the hide and List again set the source's `modifiedAt`/`modifiedBy`. The search index holds no `modifiedAt` (grep), so leaving out the re-index (F4) leaves nothing stale.
- **No-op detection.** A no-op is detected both before the change (no policy asked, no audit) and inside it (a concurrent change already did it; the change is rolled back with a private sentinel and the fresh record is returned).
- **Menu closing.** As in the annotation menu, Tab also closes the menu with the focus back. A press outside gives the focus back unless the press lands on a control that takes the focus; there the focus stays on that control.
- **Focus after a change.** After List again the focus also goes to the "Files" heading (the button disappears).
- **List again scope.** The coordinator's later note says the library's List again *may* clear the field wherever it finds it. I kept it to destroyed files (ruling 4 says "every hidden destroyed file"). A stray field on a live file stays in the record but never hides the line.
- **Shared fake service.** `packages/ui/src/test/service.ts` was not changed. The screen tests give their own handlers.
- **No dedicated keyboard menu tests.** The design's tests for keys on the row were left out, because there are no keys on the row (owner's ruling).

## Uncertain

- Whether the right click reaches the app's menu, not the web view's, in the desktop app on a Mac (the judge's press point 1 and F14). It was not run in the real app. jsdom only shows that `preventDefault` is called.
- What VoiceOver says for a row with a right-click handler. Not checked.
- The probe's verdict is a judgement. A project that once switched off "Every identifiable source records its legal basis" and later switched it back on cannot hide such a line, but in that project it can't edit that source either. The person then reads three sentences, two of which say nearly the same thing (the lead and the service message). This is existing behaviour for every policy refusal.
- The two `server.test.ts` failures were not run on the base commit to prove they also fail there. The cause (no CSL bundle in the worktree) points to the environment.

## git

`git status --short`: empty.

`git log --oneline -4`:
```
df9b5fd FR-846 C: right click on a destroyed file's line to hide it; List again under the list
8fc7548 FR-846 B: service routes and client methods to hide a destroyed file's line and list it again
0654d07 FR-846 B: hide a destroyed file's line from its source's list, and list it again
183c299 Merge fr-837-overwrite-retry into the join for build 28
```
