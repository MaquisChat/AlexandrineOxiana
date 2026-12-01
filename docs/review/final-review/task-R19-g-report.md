# Round 19, batch G — report (FR-779)

Branch `r19-g-errortext`, worktree `.claude/worktrees/kg-2`, one commit `75a2d37` on 605215c. Not pushed.

## What I found
- `ApiClientError.status` already tells "reached" from "not reached": the client makes every "no answer" error itself with status 0 (`client.ts:162` `unreachable()`, `:164` `noAnswerInTime()`); every answer from the service carries its HTTP status (`errorFrom`, `client.ts:172`). So "not reached" = `status === 0`.
- A 503 UNAVAILABLE with NO message: `errorFrom` only builds a service error when `message` is a string, and every `ApiError` in the service has a sentence. The only way is an empty string, which the service never sends. The case does not exist in practice; it keeps the lead (tested).
- Reasons the service sends (grep of `new ApiError(`, `toApiError` in `apps/library-service/src`): almost all are code words (`background`, `appearance`, `fonts`, `extension-pairings`, `closed`, `locked`, `read-only`, `offline`, `finished`, `RUN_FINISHED`, `speech-small`, `allowed: none`, `TOOL_*`, worker codes, `browser-*`, …). Sentences meant for people: POLICY_DENIED's reason (the policy engine's `deny(...)` sentences, `packages/core/src/governance/engine.ts:186-344`, and `backup.ts:1297`), and MoveNotAllowedError's message sent as the reason of POLICY_DENIED (`errors.ts:207`, e.g. "The destination folder is not empty; choose an empty folder"). Internal, not for people: WorkerUnavailableError's text sent as reason (`errors.ts:210`, "the media worker is not reachable (…)", lowercase) — now hidden.
- The test that tells a sentence from a code: a reason is shown only if it begins with a capital letter AND has more than one word (`reasonForPeople`, `packages/ui/src/api/library.ts`).

## What I built
- `packages/ui/src/api/library.ts` (after `CODE_LEAD`): `answeredUnavailable(err)` = UNAVAILABLE, status ≠ 0, with a message; `reasonForPeople(err)`. `errorText` drops the lead when `answeredUnavailable`, and appends only `reasonForPeople`. Every other code's lead and composition is unchanged.
- `packages/ui/src/screens/import/shared.tsx` `errorText`: the same two rules from the one helper (its lead table and other sentences unchanged; a sentence reason still in parentheses).
- `packages/ui/src/screens/ToolsSetup.tsx` `onSaveFailed`: simplified — it no longer returns `e.message` for the keep-awake refusal; the usual `errorText` now gives exactly that. Every FR-774 test passes unchanged (ToolsSetup.test.tsx 50/50).
- Checked every `errorText(` call site (62) for rule 5: every 503 UNAVAILABLE sentence the service sends stands alone (settings files, "The citation styles are not installed.", "This computer's keyring is not available.", "The folder did not answer. Try again when it is reachable.", find's "closed"/"inbox", Zotero offline/no-store, move not finished, old copies / watched / approved folders unreadable). Nothing needed a ruling on that ground.

## Tests (all failed first against the old code, then pass)
- `api/library-error-text.test.ts`: table — not reached → lead; time limit → lead + its sentence (unchanged); reached with sentence → sentence alone; reached missing resource; reached with no message → lead (with and without a reason code); code reasons never shown across 7 codes; sentence reasons kept (policy rule, move refusal); every code's output with and without a message (only UNAVAILABLE differs from before).
- `screens/import/shared.test.ts`: the same rule for the import screens.
- Whole-alert tests for a 503 in the service's words: `ToolsSetup.test.tsx` (keep-awake reset failure; a save refused by another 503), `AppearanceSettings.reset.test.tsx` (appearance reset ≈354; fonts list reset ≈209; double given an optional `resetReason`), `ExtensionPairing.test.tsx` (reset ≈497), `GovernanceSettings.test.tsx` (the project's switch, SavedSwitch), `import/ImportWizard.test.tsx` (scan refused).

## Researcher-visible sentences
No new sentence. Changed: a 503 UNAVAILABLE that carries the service's sentence now reads that sentence alone (was "The library service could not be reached. <sentence> <reason word>"). A code-word reason is no longer appended after any code's text (e.g. READ_ONLY's "… nothing was changed. locked-by-other-device" → "… nothing was changed."; WORKER_UNAVAILABLE no longer ends with the worker's internal note).

## Existing tests changed (3 assertions)
1. `routes/governance.test.tsx` "a failed project list is shown (41b2 M2)": `toMatch(/projects could not be read|could not be reached/)` → `toMatch(/projects could not be read|The service is not answering\./)` (the fixture's 503 sentence, now shown alone).
2. `screens/SourceDetail.test.tsx` "a failed recheck says why and keeps the badges": `toContain("The library service could not be reached.")` → `toBe("x")` (the fixture's 503 message).
3. `screens/import/ImportWizard.test.tsx` "shows a service error in plain words": `toContain("governance: lookups.online = never")` → `not.toContain(...)` (a code-like reason, never shown now).
No browser scenario asserts the old strings (grep of `e2e/`: only comments mention "could not be reached"); none changed or run.

## NEEDS A RULING
- The sentence/code test (capital letter + more than one word) is a heuristic over strings; the cleaner fix is for the service to mark people-facing reasons. Recommend accepting the heuristic for now.
- Status 0 "did not answer in time" still reads "The library service could not be reached. The library service did not answer in time." through `errorText` (unchanged; the brief counts a client timeout as not reached). Most screens already show `noAnswerInTime` alone via their own checks.

## Found beyond the brief
- `MediaTicketPlayer.tsx:125-126` calls `errorText`, so its text for a 503 in the service's words also loses the lead now (file not edited; its tests in TranscriptViewer.test.tsx pass).

## Runs
- 72 single UI test files (every file asserting the lead, UNAVAILABLE, a reason, or a service error) run one at a time: all pass after the 3 changes (governance.test 26/26, SourceDetail.test 47/47, ImportWizard.test 57/57, shared.test 7/7, library-error-text 23/23, ToolsSetup 50/50).
- `pnpm --filter @ao/ui typecheck`: clean. No CSS touched. `git status --short` empty.
