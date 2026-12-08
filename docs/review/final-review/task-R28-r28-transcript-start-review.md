# Review: branch `r28-transcript-start` (FR-862), worktree `.claude/worktrees/fr-834`

Reviewed: `git diff 4a42077..HEAD` (one commit, e8a68d6). Files: `packages/ui/src/components/MissingToolNotice.tsx`
(new `useSpeechModelsRead`, `useSpeechModels` delegates to it), `packages/ui/src/screens/TranscriptViewer.tsx`
(button `disabled` adds `toolsPending`; a render-time clear of a refused start's "not installed" line),
`packages/ui/src/screens/TranscriptViewer.test.tsx` (6 new tests).

**Verdict: NOT READY.** Both mends are there and behave as asked in every state I tried, but one condition
of mend 2 (`refusedModel !== undefined`, the guard that keeps every other kind of refusal line) can be removed
with no test failing (mutation M8). One added test closes it.

## Against the brief

- Part 1: the button is off while the first tools read has neither answered nor failed; on with no tools api;
  the list and the read's "not known" answer are untouched (`startingModel` unchanged). Uses the existing disabled
  look; no words. Smallest state: one `settled` flag in the hook. Stop/run-in-progress untouched. OK.
- Part 2: cleared only when a refused start's TOOL_NOT_INSTALLED names speech model X, the shown model is not X,
  and the catalogue says the shown model is installed (`=== true`). Stays while the list shows X, on a move to a
  model marked not installed, and when it is not known. OK for refused starts. A line from a run that ENDED with
  TOOL_NOT_INSTALLED is not cleared (F3; the builder said so).
- No refactoring beyond the hook split. Both parts are in one commit (the brief asks for small commits; F6).

## Findings

**F1 (important, test gap).** The guard `refusedModel !== undefined` in
`TranscriptViewer.tsx` line 234 is not pinned by any test. Mutated to `transcribeFailure && refusedModel !== model
&& installedModels?.[model] === true`, all 102 + 9 + 12 tests pass (M8). Under that mutation every other refusal
line (rules forbid, media helper not running, …) vanishes at once whenever the catalogue says the shown model is
installed: the person presses, sees nothing. The existing "fix 1 I1" (POLICY_DENIED) test opens without a tools
api, so `installedModels` is undefined and it cannot see this. The brief says "It must NOT be cleared in any other
case". Probe P3 confirmed the current code keeps such a line ("The project's rules don't allow this. …") after a
move to tiny.
Mend: one test in the FR-862 block: tools with tiny and medium installed, the start refused 403 POLICY_DENIED,
the line shows, then the list moves to tiny, the line is still there.

**F2 (small, test gap).** `setSettled(true)` is placed before the `Array.isArray(r.tools)` check on purpose
(any answer settles the read), but moving it after the check survives every test (M5). Under that mutation an
answer without a tools list leaves Re-transcribe off for good with no words. Probe P4: the current code gives
`disabled: false, picker: medium` for `catalogue → {}`.
Mend: a test where the catalogue answers `{}`: the button is enabled and the list shows medium.

**F3 (small, scope; disclosed by the builder).** A run that ENDED with TOOL_NOT_INSTALLED for medium shows the
same red line ("The speech model “medium” is not installed on this computer, so nothing was transcribed with it.
Install it from the Optional tools screen."), and that line stays beside tiny after the person picks tiny.
Probe P2: `picker: tiny`, alert still names medium. The brief's part 2 speaks of "the red … line" in general; its
"what a person meets" case is the refused press. The owner should say whether the ended-run line is in scope.
Mend if it is: hold the job id whose line was dismissed, and leave `jobFailure` undefined for it while the shown
model is installed and differs from `jobFailure.model`.

**F4 (small).** Clearing `transcribeFailure` lets `failureText` fall back to `jobFailure`: an earlier failed run's
line, which the refused press had replaced, comes back when the person picks tiny. Probe P1: after the pick, the
alert reads "The speech tool failed while transcribing. The service said: “The media helper could not finish the
job.”" These are existing words, already shown on opening, so no word rule is broken; but the person sees the
alert change to an older failure in the moment they expected it to go.

**F5 (nit, residual risk).** The tools read has no time limit (the screen's other first reads have
`firstReadMs`). While `GET /tools` waits for the media helper to start, Re-transcribe is off without any words.
That is what the brief asks ("neither answered nor failed"), but a read that never ends now leaves the button
off for good, where before it worked.

**F6 (nit).** Equivalent mutants: the `if (live)` guards on `setSettled` (M6) and `setFailedWith(undefined)` in
the clear (M12) change nothing a person can see in React 18 (`failureFrom` is read only with `transcribeFailure`).
Both parts are in one commit.

## Mutations (each run on `TranscriptViewer.test.tsx`; restored with `git checkout --` after each)

| # | Change | Caught by |
|---|--------|-----------|
| M1 | `disabled` without `toolsPending` | 3 FR-862 tests (pending/answers, fails, held click) |
| M2 | no `setSettled` on an answer | "disabled while … pending and enabled once it answers" (+2) |
| M3 | no `setSettled` on a failure | "the tools read fails: … enabled …", "not known … keeps the line" |
| M4 | `pending: !settled` (no tools api counts as pending) | 16 Task 62 tests |
| M5 | settle only when `tools` is an array | SURVIVED (also firstReads 12/12, hookups 9/9) |
| M6 | `setSettled` without the `live` guard | SURVIVED (equivalent in React 18) |
| M7 | the clear never runs (`false &&`) | "a refusal line for medium goes when the list moves to tiny" |
| M8 | drop `refusedModel !== undefined` | SURVIVED (also firstReads 12/12, hookups 9/9) |
| M9 | drop `refusedModel !== model` | "goes when … tiny", "the line stays while the list does not move …" |
| M10 | drop `installedModels?.[model] === true` | "the line stays …", "not known … keeps the line" |
| M11 | `=== true` to `!== false` | "when it is not known … keeps the line" |
| M12 | clear without `setFailedWith(undefined)` | SURVIVED (equivalent) |

Each new test fails under at least one mutation, so the tests were plausibly written first.

## Probes (file `packages/ui/src/screens/r28-transcript-start-probe.test.tsx`, run once, removed)

- P1 earlier failed run + refused medium + pick tiny: the old run's line comes back (F4).
- P2 run ended TOOL_NOT_INSTALLED medium, pick tiny: the medium line stays (F3).
- P3 refused POLICY_DENIED, pick tiny: the line stays (correct now; untested, F1).
- P4 catalogue answers `{}`: button enabled, list medium (correct now; untested, F2).

## Words

None added or changed. The diff adds only code comments and test strings; no JSX text, label, title,
aria text or error sentence. The existing sentence "The speech model “medium” is not installed on this computer,
so nothing was transcribed with it. Install it from the Optional tools screen." now goes away earlier (once the
list shows an installed model), and an older failed run's existing line can show again in its place (F4).

## Rules

- Commit ends with the Co-Authored-By and Claude-Session trailers; no model name elsewhere in the diff (grep).
- No `innerHTML`, no colour literal in the diff.
- Worktree clean at the end; probe removed by exact name.

## Runs (one file at a time, `nice -n 10`, logs `scratchpad/r28/r28-transcript-start-review-*.log`)

- `npx tsc --noEmit -p packages/ui`: exit 0, no errors.
- `TranscriptViewer.test.tsx` 102/102; slowest 2095 ms ("after the event stream drops, the job's state is read again …").
- `TranscriptViewer.firstReads.test.tsx` 12/12; slowest 3047 ms ("a stream that has opened is never dropped").
- `transcriptModel.test.ts` 5/5; slowest 2 ms.
- `MissingToolNotice.test.tsx` 11/11; slowest 192 ms ("names the tool in a plain sentence and links to the tools screen").
- `MissingToolNotice.hookups.test.tsx` 9/9; slowest 180 ms ("a speech model that is not installed is named …").
- `routes/tools.test.tsx` 10/10; slowest 332 ms ("reaching the Optional tools screen from the banner …").
- `Capture.test.tsx` 114/114 (uses `useSpeechModels`); slowest 2328 ms (FR-772 "connections held open past the quiet …").
