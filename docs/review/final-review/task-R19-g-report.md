# Round 19, batch G — report (FR-779)

Branch `r19-g-errortext`, worktree `.claude/worktrees/kg-2`, commits `75a2d37` (FR-779) and `4dd90cc` (Ruling R716, point 2) on 605215c. Not pushed.

## What I found
- `ApiClientError.status` already tells "reached" from "not reached": the client makes every "no answer" error itself with status 0 (`client.ts:162` `unreachable()`, `:164` `noAnswerInTime()`); every answer from the service carries its HTTP status (`errorFrom`, `client.ts:172`). So "not reached" = `status === 0`.
- A 503 UNAVAILABLE with NO message: `errorFrom` only builds a service error when `message` is a string, and every `ApiError` in the service has a sentence. The only way is an empty string, which the service never sends. The case does not exist in practice; it keeps the lead (tested).
- Reasons the service sends (grep of `new ApiError(`, `toApiError` in `apps/library-service/src`): almost all are code words (`background`, `appearance`, `fonts`, `extension-pairings`, `closed`, `locked`, `read-only`, `offline`, `finished`, `RUN_FINISHED`, `speech-small`, `allowed: none`, `TOOL_*`, worker codes, `browser-*`, …). Sentences meant for people: POLICY_DENIED's reason (the policy engine's `deny(...)` sentences, `packages/core/src/governance/engine.ts:186-344`, and `backup.ts:1297`), and MoveNotAllowedError's message sent as the reason of POLICY_DENIED (`errors.ts:207`, e.g. "The destination folder is not empty; choose an empty folder"). Internal, not for people: WorkerUnavailableError's text sent as reason (`errors.ts:210`, "the media worker is not reachable (…)", lowercase) — now hidden.
- The test that tells a sentence from a code: a reason is shown only if it begins with a capital letter AND has more than one word (`reasonForPeople`, `packages/ui/src/api/library.ts`).

## What I built
- `packages/ui/src/api/library.ts` (after `CODE_LEAD`): `answeredUnavailable(err)` = UNAVAILABLE, status ≠ 0, with a message (renamed `unavailableInOwnWords` in the second commit, see R716 below); `reasonForPeople(err)`. `errorText` drops the lead when `answeredUnavailable`, and appends only `reasonForPeople`. Every other code's lead and composition is unchanged.
- `packages/ui/src/screens/import/shared.tsx` `errorText`: the same two rules from the one helper (its lead table and other sentences unchanged; a sentence reason still in parentheses).
- `packages/ui/src/screens/ToolsSetup.tsx` `onSaveFailed`: simplified — it no longer returns `e.message` for the keep-awake refusal; the usual `errorText` now gives exactly that. Every FR-774 test passes unchanged (ToolsSetup.test.tsx 50/50).
- Checked every `errorText(` call site (62) for rule 5: every 503 UNAVAILABLE sentence the service sends stands alone (settings files, "The citation styles are not installed.", "This computer's keyring is not available.", "The folder did not answer. Try again when it is reachable.", find's "closed"/"inbox", Zotero offline/no-store, move not finished, old copies / watched / approved folders unreadable). Nothing needed a ruling on that ground.

## Tests (all failed first against the old code, then pass)
- `api/library-error-text.test.ts`: table — not reached → lead; time limit → lead + its sentence (unchanged); reached with sentence → sentence alone; reached missing resource; reached with no message → lead (with and without a reason code); code reasons never shown across 7 codes; sentence reasons kept (policy rule, move refusal); every code's output with and without a message (only UNAVAILABLE differs from before).
- `screens/import/shared.test.ts`: the same rule for the import screens.
- Whole-alert tests for a 503 in the service's words: `ToolsSetup.test.tsx` (keep-awake reset failure; a save refused by another 503), `AppearanceSettings.reset.test.tsx` (appearance reset ≈354; fonts list reset ≈209; double given an optional `resetReason`), `ExtensionPairing.test.tsx` (reset ≈497), `GovernanceSettings.test.tsx` (the project's switch, SavedSwitch), `import/ImportWizard.test.tsx` (scan refused).

## Researcher-visible sentences
No new sentence. Changed: a 503 UNAVAILABLE that carries the service's sentence now reads that sentence alone (was "The library service could not be reached. <sentence> <reason word>"). A code-word reason is no longer appended after any code's text (e.g. READ_ONLY's "… nothing was changed. locked-by-other-device" → "… nothing was changed."; WORKER_UNAVAILABLE no longer ends with the worker's internal note).

Ruling R716: a call given up at the client's time limit, shown through `errorText`, now reads "The library service did not answer in time." alone (was "The library service could not be reached. The library service did not answer in time.").

## Existing tests changed (3 assertions)
1. `routes/governance.test.tsx` "a failed project list is shown (41b2 M2)": `toMatch(/projects could not be read|could not be reached/)` → `toMatch(/projects could not be read|The service is not answering\./)` (the fixture's 503 sentence, now shown alone).
2. `screens/SourceDetail.test.tsx` "a failed recheck says why and keeps the badges": `toContain("The library service could not be reached.")` → `toBe("x")` (the fixture's 503 message).
3. `screens/import/ImportWizard.test.tsx` "shows a service error in plain words": `toContain("governance: lookups.online = never")` → `not.toContain(...)` (a code-like reason, never shown now).
No browser scenario asserts the old strings (grep of `e2e/`: only comments mention "could not be reached"); none changed or run.

## Coordinator's rulings (R716), carried out

### 1. The sentence-or-code test: every `reason` the service can send
The test: shown only if it begins with a capital letter AND has more than one word (`reasonForPeople`, `api/library.ts`). Every place the service sets an error's `reason` (from `apps/library-service/src`, `packages/shared/src` and `packages/library/src`):

| # | Where (service) | Code | Reason value(s) / shape | Test | Right? |
|---|---|---|---|---|---|
| 1 | errors.ts:115, :121 (PolicyDeniedError; BatchRefusedError denied) | POLICY_DENIED | the policy engine's sentences (`engine.ts` deny(...), `restore.ts` RESTORE_*, `backup.ts:1297`, `repo.ts:1862` "Policy could not be evaluated (…)"; import's REASONS.linkEncrypted), all capitalised, many words | shown | yes (people-facing) |
| 2 | errors.ts:207 (MoveNotAllowedError) | POLICY_DENIED | the move's message (`move.ts` 364–658, e.g. "The destination folder is not empty; choose an empty folder") | shown | yes |
| 3 | errors.ts:124 (BatchRefusedError locked) | PROJECT_LOCKED | "The project is locked. Unlock it, then try again." | shown (as before) | yes |
| 4 | errors.ts:116 (PendingWriteChoiceError) | CONFLICT | `allowed: <choices>` / `allowed: none` | hidden | yes (machine list) |
| 5 | errors.ts:119 | CONFLICT | `rollback-incomplete` | hidden | yes |
| 6 | errors.ts:153 (AppSettingUnreadableError) | UNAVAILABLE | `extension-pairings`, `fonts`, `appearance`, `background` (none for notices.json) | hidden | yes |
| 7 | errors.ts:178 (ProxyRecordRefusedError) | CONFLICT | `ALREADY_RECORDED`, `ORIGINAL_GONE`, `RULE_CHANGED` | hidden | yes |
| 8 | errors.ts:210 (WorkerUnavailableError) | WORKER_UNAVAILABLE | internal lowercase notes: "the media worker is not reachable (<system error>)", "the media worker rejected the token (…)", CLOSED | hidden | yes (internal; may hold system text) |
| 9 | errors.ts:213, transcription.ts:45, transcription-list.ts:76, capture.ts:272 | TOOL_NOT_INSTALLED | tool id: `ffmpeg`, `ocr`, `speech-<model>`, `video-downloader`, … | hidden | yes |
| 10 | errors.ts:214, :215; routes/downloads.ts:75 | TOOL_FAILED / INTERNAL | worker codes (`TOOL_*`, upper-case codes) | hidden | yes |
| 11 | transcriptions.ts:44, :91, :96 | PROJECT_LOCKED / tool / INTERNAL | `PROJECT_LOCKED`, `speech-<model>`, the worker's code | hidden | yes |
| 12 | transcriptions.ts:56 | CONFLICT | `TRANSCRIPTION_RUNNING` | hidden | yes |
| 13 | downloads.ts:100, :101; routes/downloads.ts:73 | CONFLICT / RATE_LIMITED | `RUN_ALREADY_RUNNING`, `RUN_FINISHED`, `RATE_LIMITED` | hidden | yes |
| 14 | state.ts:882 | LIBRARY_OFFLINE | `offline` | hidden | yes |
| 15 | state.ts:891, :996; find.ts:251, :304; your-library.ts:246, :262 | READ_ONLY | `locked-by-other-device`, `newer-format`, `offline`, `not-writable`, `moved`, `move-incomplete`, `read-only` | hidden | yes |
| 16 | routes/fieldwork.ts:113 | VALIDATION | `detached-form` | hidden | yes |
| 17 | routes/review.ts:226 | CONFLICT | `already-decided`, `paused`, `source-gone` | hidden | yes |
| 18 | routes/capture.ts:153, :215, :216, :277, :278 | ACKNOWLEDGEMENT_REQUIRED / CONFLICT | `cookies`, `CAPTURE_STOPPING`, `CAPTURE_RUNNING` | hidden | yes |
| 19 | routes/libraries.ts:382, :407 (and the kept FailedMove, state.ts:317) | UNAVAILABLE / CONFLICT | `move-not-finished`, `move-not-finished-split`, `move-stopped-before-switch[-disk-full\|-permission\|-read-only-disk]` | hidden | yes |
| 20 | routes/zotero-sync.ts:88–94, :428, :572, :596 | CONFLICT / UNAVAILABLE | `key-missing`, `no-store`, `key-refused`, `library-gone`, `offline`, `backing-off`, `settings-busy` | hidden | yes |
| 21 | routes/find.ts:250–528 | various | `locked`, `read-only`, `queue-full`, `queue-unreadable`, `entry-state`, `index-not-ready`, `closed`, `unknown-person`, `unknown-work`, `already-added`, `no-author`, `line`, `stopped`, `unknown-candidate`, `person-id`, `work-ids` | hidden | yes |
| 22 | routes/import.ts:165, :166 | CONFLICT | the batch's state: `running`, `paused`, `interrupted`, `cancelled`, `undone`, `finished`, `failed` (or absent) | hidden | yes |
| 23 | routes/your-library.ts:123–131, :213, :241, :247–264 | CONFLICT / VALIDATION / UNAVAILABLE / PROJECT_LOCKED | `library-not-offered`, `no-library`, `library-busy`, `library-pause`, `library-held-full`, `link-not-offered`, `link-not-a-place`, `closed`, `locked`, `stopped`, `read-only`, `entry-state` | hidden | yes |
| 24 | routes/your-library.ts:307; routes/find-browser.ts:213–275 | various | `browser-not-paired`, `browser-not-waiting`, `browser-page`, `browser-busy`, `browser-inbox`, `browser-too-large`, `browser-not-pdf`, `browser-cut-off` | hidden | yes |

24 sources; none misclassified (every people-facing reason — rows 1–3 — is shown; every code word is hidden), so the test needed no mend. Not error reasons (so not in the table): `reason` fields in success bodies (watched folders, sources, retention, review entries, pairing codes, find chances, Zotero run records) — those are read by their own screens, not by `errorText`.

### 2. A client-made "did not answer in time" is said by its own sentence alone
`unavailableInOwnWords` (`api/library.ts`, replacing the first commit's `answeredUnavailable`) now also covers the existing check `isNoAnswerInTime` (`api/firstRead.ts:63`, imported, not written again). So "The library service could not be reached." is said only for a failed connection (status 0, `unreachable()`) or an answer with no message. A no-answer-in-time error reads "The library service did not answer in time." alone. The import screens' `errorText` follows the same rule. Tests first: the `errorText` table row and the import table row (both my own new rows from the first commit, expected "The library service could not be reached. The library service did not answer in time." → "The library service did not answer in time.") failed, then passed.

Existing assertions of the doubled text: none. A grep of `packages/ui/src` and `e2e/` for "could not be reached. The library service did not answer" (and for composed forms) found nothing, and `e2e/library.spec.ts:517` already expects the sentence alone. 0 assertions changed for ruling 2.

## Found beyond the brief
- `MediaTicketPlayer.tsx:125-126` calls `errorText`, so its text for a 503 in the service's words also loses the lead now (file not edited; its tests in TranscriptViewer.test.tsx pass).

## Runs
- Ruling 2: the 37 UI test files that mention "could not be reached", "did not answer in time", `noAnswerInTime`, `firstReadMs` or `answerWithin`, run one at a time: all pass. library-error-text 23/23, import shared 7/7. ui typecheck clean.
- 72 single UI test files (every file asserting the lead, UNAVAILABLE, a reason, or a service error) run one at a time: all pass after the 3 changes (governance.test 26/26, SourceDetail.test 47/47, ImportWizard.test 57/57, shared.test 7/7, library-error-text 23/23, ToolsSetup 50/50).
- `pnpm --filter @ao/ui typecheck`: clean. No CSS touched. `git status --short` empty.

## Fix round (review READY WITH FIXES; Ruling R718) — commit `91284b0`

### I1: a reason is shown by its error's CODE
- `api/library.ts`: `REASON_SHOWN_FOR = ["POLICY_DENIED"]` (one list, in one place). `reasonForPeople` returns the reason only for a code on it. The capital-letter shape test is removed. The import screens' `errorText` uses the same helper.
- On the list: **POLICY_DENIED** alone. Its reasons are written in the policy engine's refusals (`packages/core/src/governance/engine.ts` deny(...)), `packages/library/src/repo/restore.ts` (RESTORE_*), `export/backup.ts:1297`, `repo/repo.ts:1862`, an import's `REASONS.linkEncrypted` (`import/bulk/run.ts:258`, sent as denied), and a library move's refusal (`packages/library/src/move.ts` messages, sent by `apps/library-service/src/errors.ts:207`).
- **Not on the list: PROJECT_LOCKED.** The coordinator's test list said "a locked refusal (shown)", but by the rule ("exactly the codes whose every reason is a people-facing sentence") PROJECT_LOCKED does not qualify. Besides the import's sentence "The project is locked. Unlock it, then try again." (`errors.ts:124`), it also carries the code words `locked` (`find.ts:250/323/327`, `your-library.ts:248/260`) and `PROJECT_LOCKED` (`transcriptions.ts:44`). So the locked refusal is HIDDEN, and its lead "This project is locked. Unlock it to continue." says the same. The test row asserts it hidden. If the coordinator wants it shown, the service's `locked` / `PROJECT_LOCKED` reasons would have to become sentences or be dropped first (service code, not mine).
- One borderline row, kept shown because it is POLICY_DENIED: `repo.ts:1862` "Policy could not be evaluated (<code>)", where the parenthesis is an error code or name from `reasonOf` (`attention.ts:101`, never a message or path). Flagged; not mended (library text).
- Minor 4 (a lowercase or non-Latin sentence would be hidden) falls away: the shape test is gone (test: a lowercase rule sentence and an Arabic one are shown for POLICY_DENIED).

### Redone table of every error `reason`
| # | Where | Code | Reason value(s) / shape | On the list? | Shown? | Right? |
|---|---|---|---|---|---|---|
| 1 | errors.ts:115, :121; core engine.ts deny(...), restore.ts, backup.ts:1297, repo.ts:1862, run.ts:676/2745 | POLICY_DENIED | the rules' sentences | yes | shown | yes (repo.ts:1862 borderline, above) |
| 2 | errors.ts:207 (MoveNotAllowedError, move.ts 364–658) | POLICY_DENIED | the move's sentence | yes | shown | yes |
| 3 | errors.ts:124 (BatchRefusedError locked) | PROJECT_LOCKED | "The project is locked. Unlock it, then try again." | no | hidden | yes (the lead says it) |
| 4 | find.ts:250/323/327, your-library.ts:248/260 | PROJECT_LOCKED | `locked` | no | hidden | yes |
| 5 | transcriptions.ts:44 | PROJECT_LOCKED | `PROJECT_LOCKED` | no | hidden | yes |
| 6 | errors.ts:210; reviewer's additions media-worker.ts:47, state.ts:1902, estimate.ts:26, worker-client.ts:272/448/659/668 | WORKER_UNAVAILABLE | "The media helper is not set up yet. Run `pnpm setup:py` once, then try again."; "The media helper could not be started (<system text>)."; "The media helper is not running, so nothing was downloaded. Restart the app and try again."; "the media worker is not reachable (…)"; "the media worker rejected the token (…)"; CLOSED | no | hidden | yes (was WRONG under the shape test: the capitalised ones were shown) |
| 7 | errors.ts:116 | CONFLICT | `allowed: <choices>` / `allowed: none` | no | hidden | yes |
| 8 | errors.ts:119 | CONFLICT | `rollback-incomplete` | no | hidden | yes |
| 9 | errors.ts:153 | UNAVAILABLE | `extension-pairings`, `fonts`, `appearance`, `background` | no | hidden | yes |
| 10 | errors.ts:178 | CONFLICT | `ALREADY_RECORDED`, `ORIGINAL_GONE`, `RULE_CHANGED` | no | hidden | yes |
| 11 | errors.ts:213, transcription.ts:45, transcription-list.ts:76, capture.ts:272 | TOOL_NOT_INSTALLED | tool id (`ffmpeg`, `ocr`, `speech-<model>`, …) | no | hidden | yes |
| 12 | errors.ts:214, :215; routes/downloads.ts:75; transcriptions.ts:91/96 | TOOL_FAILED / INTERNAL | worker codes, `speech-<model>` | no | hidden | yes |
| 13 | transcriptions.ts:56 | CONFLICT | `TRANSCRIPTION_RUNNING` | no | hidden | yes |
| 14 | downloads.ts:100, :101; routes/downloads.ts:73 | CONFLICT / RATE_LIMITED | `RUN_ALREADY_RUNNING`, `RUN_FINISHED`, `RATE_LIMITED` | no | hidden | yes |
| 15 | state.ts:882 | LIBRARY_OFFLINE | `offline` | no | hidden | yes |
| 16 | state.ts:891, :996; find.ts:251/304; your-library.ts:246/262 | READ_ONLY | `locked-by-other-device`, `newer-format`, `offline`, `not-writable`, `moved`, `move-incomplete`, `read-only` | no | hidden | yes |
| 17 | routes/fieldwork.ts:113 | VALIDATION | `detached-form` | no | hidden | yes |
| 18 | routes/review.ts:226 | CONFLICT | `already-decided`, `paused`, `source-gone` | no | hidden | yes |
| 19 | routes/capture.ts:153/215/216/277/278 | ACKNOWLEDGEMENT_REQUIRED / CONFLICT | `cookies`, `CAPTURE_STOPPING`, `CAPTURE_RUNNING` | no | hidden | yes |
| 20 | routes/libraries.ts:382/407 (and FailedMove, state.ts:317) | UNAVAILABLE / CONFLICT | `move-not-finished`, `move-not-finished-split`, `move-stopped-before-switch[-<cause>]` | no | hidden | yes |
| 21 | routes/zotero-sync.ts:88–94/428/572/596 | CONFLICT / UNAVAILABLE | `key-missing`, `no-store`, `key-refused`, `library-gone`, `offline`, `backing-off`, `settings-busy` | no | hidden | yes |
| 22 | routes/find.ts:252–528 | CONFLICT / VALIDATION / UNAVAILABLE | `queue-full`, `queue-unreadable`, `entry-state`, `index-not-ready`, `closed`, `unknown-person`, `unknown-work`, `already-added`, `no-author`, `line`, `stopped`, `unknown-candidate`, `person-id`, `work-ids` | no | hidden | yes |
| 23 | routes/import.ts:165/166 | CONFLICT | the batch's state word | no | hidden | yes |
| 24 | routes/your-library.ts:123–131/213/241/247/259/261/264 | CONFLICT / VALIDATION / UNAVAILABLE | `library-not-offered`, `no-library`, `library-busy`, `library-pause`, `library-held-full`, `link-not-offered`, `link-not-a-place`, `closed`, `stopped`, `entry-state` | no | hidden | yes |
| 25 | your-library.ts:307; find-browser.ts:213–275 | various | `browser-*` | no | hidden | yes |

### Minor 1: a blank message
`messageOf` (`api/library.ts`): a message of blanks counts as none, in both helpers. A blank UNAVAILABLE gets the lead, a blank CONFLICT its lead alone, and a blank VALIDATION the fallback.

### Minor 2 and 3: whole-alert tests that guard
- `ExtensionPairing.test.tsx`, my FR-779 reset test: the refusal is now served with reason `extension-pairings` (a handler of its own, placed first; the shared fixture is unchanged).
- `ToolsSetup.test.tsx` "another 503": reason `appearance` → `closed` (not contained in the message).
- `routes/governance.test.tsx` "a failed project list is shown (41b2 M2)": `toMatch(/projects could not be read|The service is not answering\./)` → `toBe("The service is not answering.")`. Original (605215c): `toMatch(/projects could not be read|could not be reached/)`.
- `import/ImportWizard.test.tsx` "shows a service error in plain words": back to its ORIGINAL `toContain("governance: lookups.online = never")`. That reason is POLICY_DENIED's, so it is shown again. This existing test is now unchanged from 605215c, so the existing assertions changed are now 2 (governance.test, SourceDetail.test).

### Mutations (single files, nice 10)
- A (the lead back for a 503 with a message; only the timeout spared): library-error-text 3 failed, import shared 2, ToolsSetup 3, AppearanceSettings.reset 2, ExtensionPairing 1, GovernanceSettings 1, ImportWizard 2, governance.test 1, SourceDetail 1.
- B (`reasonForPeople` returns `err.reason`): library-error-text 3 failed, import shared 1, ToolsSetup 3 (the "another 503" test now among them), AppearanceSettings.reset 2, ExtensionPairing 1, GovernanceSettings 1, ImportWizard 2. governance.test and SourceDetail have no reason in their fixtures, so they stay green under B.
- The ExtensionPairing numbers were taken again after its handler fix. The code was restored and confirmed by `git diff`.

### Runs (fix round)
- 74 UI test files, one at a time at nice 10 (every file naming the lead, UNAVAILABLE, a reason, a service error, the time limit, WORKER_UNAVAILABLE or PROJECT_LOCKED, including every place the brief names): all pass. library-error-text 26/26, import shared 8/8, ToolsSetup 50/50, AppearanceSettings.reset 12/12, ExtensionPairing 72/72, GovernanceSettings 87/87, ImportWizard 57/57, governance.test 26/26, SourceDetail 47/47.
- `pnpm --filter @ao/ui typecheck`: clean. `git status --short` empty.
