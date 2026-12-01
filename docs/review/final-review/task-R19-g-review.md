# Round 19, batch G — review (FR-779)

Branch `r19-g-errortext`, range `605215c..4dd90cc`, worktree `.claude/worktrees/kg-2`. Reviewer did not build it.

## Verdict: READY WITH FIXES

## Critical
None.

## Important

### I1. The reason table is incomplete, and the sentence test lets the media helper's internal notes through as "sentences for people"
`packages/ui/src/api/library.ts` `reasonForPeople` (capital letter + more than one word); report row 8.
- The report says every WORKER_UNAVAILABLE reason is "internal lowercase" and now hidden, and that "WORKER_UNAVAILABLE no longer ends with the worker's internal note". Wrong for sources the table does not list. `errors.ts:210` sends `err.message` as the reason, and the reachable messages include:
  - `packages/library/src/media-worker.ts:47`: "The media helper is not set up yet. Run `pnpm setup:py` once, then try again." and "The media helper could not be started (<system error text>)." (the second is passed through by `apps/library-service/src/state.ts:1902`);
  - `packages/library/src/capture/estimate.ts:26`: `plainReason("WORKER_UNAVAILABLE")` = "The media helper is not running, so nothing was downloaded. Restart the app and try again."
  All three start with a capital and have spaces, so `reasonForPeople` SHOWS them. A probe confirmed this: the `pnpm setup:py` note came through `errorText` for every code. The first is a developer instruction, the second carries system text, and the third doubles the lead. This is no regression (the old helper appended every reason), but the coordinator accepted the test on the condition of a complete table with nothing misclassified, and the table is neither. Callers that show it: `errorText` in general and the import screens (`shared.tsx` puts it in parentheses). `toolsErrorText`, `Capture.tsx` and `TranscriptViewer.tsx` handle WORKER_UNAVAILABLE themselves.
- Smallest fix: decide by code, not by shape. Show a reason only for POLICY_DENIED (rule and move refusals; rows 1–2) and PROJECT_LOCKED (row 3), the only codes whose reasons are written for people. This also removes Minor 4. Otherwise, at least never show WORKER_UNAVAILABLE's reason (as `toolsErrorText` already does), and correct row 8.

## Minor
1. `library.ts` `unavailableInOwnWords` uses `!!err.message`: a 503 UNAVAILABLE whose message is whitespace ("   ") now gives an alert of blanks in both `errorText` and the import `errorText` (probe; the old text was the lead followed by the blanks). The service never sends this, but `errorFrom` accepts any string. Fix: `err.message.trim()`.
2. Two of the whole-alert tests do not guard against a returning reason. The ExtensionPairing reset test's fixture (`test/msw-extension.ts:98`) has no `reason`. The ToolsSetup test "a change refused by another 503" uses reason `appearance`, which the message contains, so the de-duplication hides it. Mutation B (append `err.reason` again) left ExtensionPairing.test green and that ToolsSetup test passing. Fix: give each fixture the reason the service really sends (`extension-pairings`; a reason not contained in the message).
3. `routes/governance.test.tsx:287`: the changed assertion is still an OR regex matched against a substring. It passes with the lead back in front ("…could not be reached. The service is not answering."). Fix: `toBe` the sentence, or add `not.toMatch(/could not be reached/)`.
4. The shape test would hide a sentence that starts with a lowercase letter, a digit, a quotation mark, or a script without capitals (Arabic and Chinese tested in the probe: hidden). No source sends such a reason today. Every POLICY_DENIED reason comes from a fixed English template (`engine.ts` deny(...), `repo.ts:1862`, `backup.ts:1297`, `move.ts`), whose person-given values (method, platform, provider, project ids) are never first. Governance files have no free-text message field (`schema.ts`). The test is fragile for any future text, so it is better removed by I1's fix.

## Checked and holding
- **Reached or not.** `ApiClientError.status` is 0 only for the client's own errors (`client.ts:162/164/168`, the stream and size errors, `governance.ts:352`, `library.ts:404`). Every answer from the service carries its HTTP status (`errorFrom`), and an NDJSON line error carries 200 (it was reached: correct). The only status-0 UNAVAILABLE errors are `unreachable()` and `noAnswerInTime()`. An answer that is not JSON, or an empty 503, becomes INTERNAL "answered with an unexpected error (HTTP 503)" (unchanged). A 503 with a code but message "" keeps the lead. An aborted request rethrows the AbortError, which is not an ApiClientError, so the caller's fallback is shown (unchanged).
- **Did the lead carry meaning?** I read alone every sentence the service sends with UNAVAILABLE (`auth.ts:358`, `server.ts:251/254`, `state.ts:487/911`, `libraries.ts:141/205/382`, `review.ts:220/224`, `zotero-sync.ts` no-store/offline/settingsUnreadable, `find.ts:257/268/305/321`, `search-settings.ts:127`, `your-library.ts:247/259`, `find-browser.ts:257`, `watched-folders.ts:729`, `errors.ts:148/153/162/179/181/182/189/190` with their library messages). Each makes sense alone, and none needs "could not be reached".
- **Only UNAVAILABLE changed.** Probe: the old helper (copied from 605215c) and the new one run over 16 codes × 3 messages × 9 reasons × 3 statuses. Every difference outside UNAVAILABLE is explained exactly by a code-word reason being dropped (945 of 945). RATE_LIMITED and LIBRARY_CLOSED are unchanged apart from that. For UNAVAILABLE, only status ≠ 0 with a message, plus the timeout, lose the lead. Timeout: "The library service did not answer in time." (both helpers). Unreachable: "The library service could not be reached.".
- **ToolsSetup `onSaveFailed` simplification** is equivalent: the reason `background` is hidden and the message is shown alone. All 50 tests pass.
- **MediaTicketPlayer.tsx:125-126 (not edited).** A 503 with a message now reads "The recording could not be opened. <service sentence>." ("The recording stopped and could not be started again. …" when renewing). A timeout reads "The recording could not be opened. The library service did not answer in time.". Unreachable keeps the lead. That is right. TranscriptViewer.test 66/66.
- **Changed existing assertions (3).** Each change follows the behaviour change. None was loosened apart from what Minor 3 notes. In e2e, the only hits are comments and `library.spec.ts:517`, which already expects the timeout sentence alone.

## Mutations
- A (lead back for a 503 with a message; only the timeout spared): library-error-text 3 failed, import shared 2, ToolsSetup 3, AppearanceSettings.reset 2, ExtensionPairing 1, GovernanceSettings 1, ImportWizard 1.
- B (`reasonForPeople` returns `err.reason`): library-error-text 3 failed, shared 1, ToolsSetup 2 (not the "another 503" test), AppearanceSettings.reset 2, GovernanceSettings 1, ImportWizard 2, ExtensionPairing 0 (Minor 2).
- Restored: `git status --short` is empty, and the probe file is removed.

## Runs (single files, nice 10)
After restore: PendingWritesDialog 26/26, MoveLibrary 37/37, TranscriptViewer 66/66, dialogs.r145 42/42. library-error-text 23/23 and ToolsSetup 50/50 on clean code. The other five named files were not run on clean code; under the mutations only the tests listed above failed.

## Not checked
The whole UI suite and the ui typecheck (single-file rule; the report says both are clean). No browser scenario was run. A real Mac is not needed for this item.
