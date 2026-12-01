# Round 19, batch G — a refusal the service worded is shown in the service's words (FR-779)

## The fault
The interface's helper `errorText` (`packages/ui/src/api/library.ts` ≈ 480–500; `CODE_LEAD`) leads EVERY error whose code is `UNAVAILABLE` with "The library service could not be reached." and appends the error's `reason` when the message does not contain it. But the service also answers 503 `UNAVAILABLE` with a sentence of its own when it WAS reached and could not do the thing (an unreadable settings file, a missing resource): the person then reads "The library service could not be reached. <the service's sentence> <a bare reason word such as background>". The lead is false and the last word is an internal code. Round 18 mended one place by hand (the keep-awake switch); this item mends the helper. Read the entry FR-779 in the list and `/home/user/AlexandrineOxiana/docs/review/final-review/task-T18-a-review.md` (Minor 5) for the places.

## The rule
1. **Reached or not.** "The library service could not be reached." is said only when the service was NOT reached (no HTTP answer: the client's own network failure / status 0 / a timeout the client made — find how `ApiClientError` tells these apart: `status`, a flag, the absence of a service message). An answer the service gave with a message of its own is shown by that message alone, as `errorText` already does for `RATE_LIMITED` and `LIBRARY_CLOSED` with a message.
2. **A 503 from the service with NO message** keeps today's lead (there is nothing better to say); say in the report whether that case exists.
3. **A bare reason word is never shown.** Find every `reason` the service sends (grep the service and `packages/shared` for `reason:`): if every one is a code word, `errorText` never appends it; if some are sentences meant for people, keep those and say which, with the test that tells a sentence from a code.
4. **One helper.** `packages/ui/src/screens/import/shared.tsx` (≈ 56–60) has its own copy of the lead and its own table: make it use the one helper's rule (do not change its other sentences).
5. No new sentence. Sentences get shorter, never longer. Where the lead was the ONLY thing telling the person what failed (a message that makes no sense alone), stop and put that place under NEEDS A RULING instead of guessing.

## The places (check each, and find any other by grepping for `errorText(` and for the lead's words)
The reset failures of the settings-file offers (`ToolsSetup.tsx` ≈ 154, `AppearanceSettings.tsx` ≈ 209 and ≈ 354, `ExtensionPairing.tsx` ≈ 497); `SavedSwitch.tsx` (≈ 99; after this mend the special handling round 18 added for the keep-awake refusal may be simpler — simplify only if every test of round 18's FR-774 still passes unchanged); the import screens; the Governance switch (round 18's guard test shows such an alert).

## Tests
- `errorText` itself, as a table: not reached → the lead; reached with a message → the message alone; reached without a message → the lead; a reason code is never in the output; `RATE_LIMITED` / `LIBRARY_CLOSED` unchanged; every other code's lead unchanged (a snapshot of the whole `CODE_LEAD` behaviour before and after, differing only for `UNAVAILABLE`).
- For each place above: the exact text shown for a 503 with the service's sentence (assert the WHOLE alert text, so that a returning lead or a trailing word fails).
- Many existing tests assert the old strings. Each one you change is NAMED in the report with its old and new expected text; change nothing else in them. Expect this to be the larger part of the work: find them with a grep for the lead's words across `packages/ui/src` and `e2e/`, list them first, then change them one file at a time, running each file.
- Browser scenarios that assert the old strings (grep `e2e/`): change and name them; you MAY run a single scenario file you changed (`nice -n 10 pnpm e2e -- --app-only <file> --trace off`).

## Not yours
The service's sentences; any code's lead other than `UNAVAILABLE`'s rule; `MediaTicketPlayer.tsx` (another agent works there).
