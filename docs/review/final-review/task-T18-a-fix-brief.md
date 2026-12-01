# Round 18, batch A — fix round (the coordinator's rulings on the review; Ruling R707)

You are a FRESH implementer taking over a fix round. The work so far is on branch `t18-a-ui` in the worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-1` (head d110303; base 765e02b; three commits: FR-772, FR-774, FR-775). Read, in this order: the common brief `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/t18-common.md` (its rules bind you); the batch's brief `task-T18-a-brief.md`; the first implementer's report `task-T18-a-report.md`; the review `task-T18-a-review.md` (same folder; read its Important finding, its seven Minors and its mutation list in full). Then the diff `git diff 765e02b..d110303`.

Mend the following, tests first (each new test fails before its mend), one commit per item group (FR-772; FR-774; FR-775), each with the two trailer lines your dispatch gives.

## FR-772 — what proves a connection (the review's Important finding; this amends Ruling R659)
**The fault:** as built, a connection proves itself only by an event of this project, or by being "open and silent to the quiet limit". But the real service sends a keep-alive about every 25 s (find it in `apps/library-service/src`), so a healthy connection on an idle project is never silent to the 60 s limit and never proves itself; three drops over the screen's life then bring "Progress updates are not available right now" although every reconnection worked. The test "keeps reconnecting over the screen's life when each reconnection works (review M4)" was changed by the first implementer in a way that hides this.
**The rule, now:** a connection has proved itself when EITHER it delivered an event that belongs to what this screen waits for (for Capture: a `capture.progress` or `background.progress` of THIS project, as built), OR it STAYED OPEN at least as long as the screen's quiet limit, whether silent or carrying keep-alives. An open alone proves nothing; `library.state` alone proves nothing; another project's event proves nothing; a connection that drops before the limit without such an event did not prove itself. Use the screen's existing limit; no new number.
**Do the same in the import wizard's run step** (`packages/ui/src/screens/import/StepRun.tsx` ≈ 87–124), which has the same latent fault: same rule, its own events and its own limit.
**Tests (fake timers; in `Capture.test.tsx` and the run step's test file):**
- the reviewer's probe as a test: connections held open past the limit with a keep-alive every 25 s and then dropped, more times than the allowed tries: the notice never comes, and each is re-opened;
- a connection that opens, carries only `library.state` (and a keep-alive, if one fits before the drop) and drops before the limit, again and again: the notice comes after the allowed tries, with the exact count of opens (the first implementer's test; keep it);
- restore the M4 test to its ORIGINAL meaning — "each reconnection works" now means it stayed open the limit — and say in the report exactly how its body differs from build 17's (765e02b);
- the same pair for the run step.

## FR-774 — the reset offer (Minors 1, 2, 3)
- **Minor 1:** a test that the offer appears ONLY for the refusal `UNAVAILABLE` with reason `background`: a refused save because the service cannot be reached (also `UNAVAILABLE`, status 0), and a 503 with another reason or none, show NO offer. (The review's mutation "offer for any `UNAVAILABLE`" must now fail a test.)
- **Minor 2:** prove the double-press guard: two `fireEvent.click` on "Reset the setting" inside one `act` (as the R113 tests elsewhere do) send exactly one `POST /settings/reset`. (Removing the guard must now fail a test.)
- **Minor 3:** today a refused save shows TWO alerts that say nearly the same. Follow the appearance screen (`AppearanceSettings.tsx` ≈ 526–540): ONE alert that holds the refusal sentence and the offer with its button. No sentence changes; say in the report how the one alert reads from first word to last.
- Minor 4 is accepted as built (the reset re-reads; its dialog says honestly that the default is "on"). No change.
- Minor 5 (the helper `errorText` leads every 503 with "The library service could not be reached." and appends a bare reason word) is NOT yours: it is listed as FR-779 for its own round. Do not touch `errorText`.

## FR-775 — the player's words inside the reserved box (Minors 6, 7)
- **Minor 6 (video):** in a narrow window at a large text size the alert's overlay covers the whole video, runs 18 px past the bottom of the video box, and "Try the recording again" can only be reached by scrolling inside the overlay, with no scrollbar cue on a Mac. **Rule:** the overlay never leaves the video box; the button "Try the recording again" is ALWAYS visible without scrolling (pinned in the overlay; only the sentence above it scrolls if it must); nothing below the Recording region moves, as before.
- **Minor 7 (audio):** the reserved strip has no browser proof. Add an audio recording to the browser scenario (or a second scenario beside it) with the same position check, and apply the same rule for the button: always visible without scrolling at the app's largest text size (150%).
- Extend the scenario: at a narrow width (420 px) and the app's largest text size, in the given-up state, the button is inside the video box, visible (`elementFromPoint` at its centre returns it) and focusable, for video and for audio; and the first segment's "Edit" has not moved through the phases. You MAY run `nice -n 10 pnpm e2e -- --app-only e2e/capture.spec.ts --trace off` for this item when no other command of yours is running.
- `lint:css` and `lint:colours` stay green; theme tokens only.

## Must still hold
Everything the review reports as holding; the mutations the review lists as caught stay caught. Run: `Capture.test.tsx`, `Capture.firstReads.test.tsx`, the run step's test file(s), `ToolsSetup.test.tsx`, `GovernanceSettings.test.tsx`, the transcript viewer's and the player's test files, the `@ao/ui` typecheck, both lints, and the one browser scenario file. Single commands, `nice -n 10`.

## Report
Append a section "Fix round" to `task-T18-a-report.md`: per item what you did with file:line; each test and that it failed first; existing tests changed, each named with why (M4 in particular); every sentence shown, word for word, where a layout or an alert changed; NEEDS A RULING (may be empty); the runs. Final message to the coordinator, at most 150 words: status, head commit, what needs a ruling, the runs in one line.
