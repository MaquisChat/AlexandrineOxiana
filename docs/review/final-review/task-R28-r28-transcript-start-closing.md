# Closing check: branch `r28-transcript-start` (FR-862), worktree `.claude/worktrees/fr-834`, head 95b67f3

**Verdict: CLOSED WITH NOTES.**

All three points the rulings took (F1, F2, F5) are done as ruled and nothing else. Both mutations the first review
reported as surviving (M5, M8) are now caught. Of my own mutations on the new product lines, one with real effect
(N2) survives every test, and one with no visible effect (N6) also survives. Both need only a test, not product code.
No reachable sequence showed a wrong screen.

## 1. Against the rulings

- **F1 (Taken, test only): done.** "R28 F1: a refusal of another kind (the rules forbid it) stays when the list moves
  to tiny, an installed model". It uses tools with tiny and medium installed and a 403 POLICY_DENIED. The line shows,
  the list moves to tiny, and the line is still there. No product change. Under M8 the test fails at the step where
  the line should show, because the line is cleared at once. That is still a failure caused by the mutation.
- **F2 (Taken, test only): done.** "R28 F2: a tools answer without a tools list settles the read …". The catalogue
  answers `{}`, the button is enabled, and the list shows medium. No product change.
- **F5 (Taken, product change): done as ruled.**
  - `useSpeechModelsRead` (`packages/ui/src/components/MissingToolNotice.tsx`) takes an optional `pendingMs`. A timer
    marks the read settled when that time passes. The request is not cancelled, and a later answer still fills
    `installed`.
  - `Viewer` (`packages/ui/src/screens/TranscriptViewer.tsx`) passes its existing `firstReadMs`. Its default is
    `FIRST_READ_TIMEOUT_MS`, 20 000 ms, the same bound the screen's other first reads use. The tests use that same
    prop as their seam. No number was invented.
  - Once the bound passes, `installedModels` stays undefined, so `startingModel` gives "medium" (R908 holds).
  - The two tests asked for, (i) and (ii), are present.
  - The Capture screen calls `useSpeechModels` without the argument, so it is unchanged.
- **F3 (Not in scope), F4 (Accepted), F6 (Accepted): nothing was done**, as ruled.
- **Words:** I grepped the fix's diff of the product files. The only changes are code and one doc comment. No JSX
  text, label, title, aria text or error sentence was added or changed. Across `4a42077..HEAD`, the only model names
  are in the commit trailers.

## 2. Problems

| id | weight | what is wrong | evidence | needs |
|---|---|---|---|---|
| C1 | small | Mutation N2 survives every test: the bound's timer also cancels the tools request (`ac.abort()`). The real client (`toolsApi.catalogue` → `client.request` with the signal) rejects when its signal aborts. So under N2 a late answer is lost: the list never moves to the installed model and "(not installed)" is never marked. That is exactly what ruling F5 (ii) says must still happen. The F5 (ii) test's stub ignores its signal, so it cannot see this. | Under N2, `TranscriptViewer.test.tsx` passes 106/106 (log `-4`). My probe, whose stub rejects on abort as the real client does, fails 3 of 5 under N2: P1 "expected 'medium' to be 'tiny'", P2 "aborted: expected true to be false", P5 (log `-11-probe-N2`). The probe passes 5/5 on the real code (log `-10-probe`). | Test only: give the F5 (ii) stub a catalogue that rejects when its signal aborts. |
| C2 | small | Mutation N6 survives every test: `clearTimeout(bound)` is dropped from the clean-up. The screen is left, but the timer keeps running for up to the bound (20 s by default). It then does nothing, because the `live` guard holds. Nothing a person sees changes, but it is the "timer left running after the screen is left" case, and no test pins it. | Under N6, `TranscriptViewer.test.tsx` passes 106/106 (log `-8`). Probe P3 (spies on setTimeout and clearTimeout, unmounts before the bound, and expects the bound's id to be cleared and the read aborted) fails under N6 (log `-12-probe-N7`) and passes on the real code. | Test only, if wanted. Optional. |

Notes that are not problems:

- **N7 is an equivalent mutant.** Dropping `if (live)` in the timer passes all tests. The clean-up's `clearTimeout`
  already makes that guard redundant. N6 shows the converse: each of the two guards is redundant while the other is
  there.
- **The timer runs on after an early answer.** It is not cleared when the read answers before the bound, so it later
  calls `setSettled(true)` once more. The value is already true, so nothing renders. The clean-up clears it when the
  screen is left.
- **Earlier behaviour is not changed by this fix.** A change of the `tools` object does not reset `settled` or
  `installed`. The route memoises `tools` per client, so this was already so before the fix.

## 3. Mutations

Each mutation was made in the product file and run on `packages/ui/src/screens/TranscriptViewer.test.tsx` unless
noted. "Block" means the run was limited with `-t "FR-862"` to the FR-862 describe block. Each was restored with
`git checkout --`. Logs are `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/r28-transcript-start-close-<n>.log`.

| # | change | log | result |
|---|---|---|---|
| M5 (review) | `setSettled` moved after the `Array.isArray(r.tools)` check | 1 (block) | caught by "R28 F2 …" (expected true to be false) |
| M8 (review) | `transcribeFailure && refusedModel !== model && …` (drop `refusedModel !== undefined`) | 2 (whole file) | caught by "R28 F1 …" (toMatch got undefined); 105 others pass |
| N1 | no timer is ever set (`pendingMs === undefined \|\| true`) | 3 (block) | caught by both "R28 F5" tests |
| N2 | the timer also calls `ac.abort()` | 4 (whole file) | **NOT caught** (106/106); caught by probe P1, P2, P5 (log 11). Problem C1 |
| N3 | the timer sets `live = false` (drops later answers) | 5 (block) | caught by "R28 F5: a tools answer that comes after the bound …" ('medium' to be 'tiny') |
| N4 | Viewer passes the constant `FIRST_READ_TIMEOUT_MS` instead of the `firstReadMs` prop | 6 (block) | caught by both "R28 F5" tests |
| N5 | the timer fires at 0 ms instead of `pendingMs` | 7 (whole file) | caught by 4 tests: "disabled while … pending", "the tools read fails …", "with the tools read held, a click sends no request …", "R28 F5: a tools read that never answers …" |
| N6 | `clearTimeout(bound)` dropped from the clean-up | 8 (whole file) | **NOT caught** (106/106); caught by probe P3 (log 12). Problem C2 (no visible effect) |
| N7 | `if (live)` dropped in the timer | 9 (block) | not caught: equivalent, because the clean-up clears the timer |

The probe log for N6 is named `-12-probe-N7` from an earlier numbering; it is the clean-up mutation.

## 4. Attacks (probe `packages/ui/src/screens/r28-transcript-start-close-probe.test.tsx`)

The probe ran once on the real code and passed 5/5 (log `-10-probe`). It was then removed. A copy is kept at
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/r28-transcript-start-close-probe.test.tsx.txt`.

- **P1.** The bound passes and the person presses with "medium". The press is refused as "not installed", and the line
  shows. A late answer then says only tiny is installed: the list moves to tiny, the line goes, and the button stays
  on. Correct.
- **P2.** With a stub that honours its signal, the request is not aborted at the bound, and the late answer still
  arrives. Correct.
- **P3.** The screen is left before the bound: the bound's timer is cleared and the read is aborted. Correct.
- **P4.** A late answer after a pick by hand leaves the pick ("small") in place. A late failure leaves the button on
  and "medium" shown. Correct.
- **P5.** A late answer that says no model is installed turns the button off again, with "medium" marked. This is
  the rule from before the fix (`installedModels?.[model] === false`). Correct.

Open question I did not prove: after a lock and "Try again", the tools read is not repeated, because the effect
depends only on `api`. That was so before the fix; the fix did not change it.

## 5. Test results (each file run alone in the foreground at `nice -n 10`, on 95b67f3)

| file | log | passed | slowest test |
|---|---|---|---|
| `screens/TranscriptViewer.test.tsx` | 20 | 106/106, 17.3 s | 2099 ms, "after the event stream drops, the job's state is read again, so a run that ended meanwhile is not missed" |
| `screens/TranscriptViewer.firstReads.test.tsx` | 21 | 12/12 | 3060 ms, "a stream that has opened is never dropped by the limit, however long it stays quiet" |
| `components/MissingToolNotice.test.tsx` | 22 | 11/11 | 146 ms, "names the tool in a plain sentence and links to the tools screen" |
| `components/MissingToolNotice.hookups.test.tsx` | 23 | 9/9 | 187 ms, "a speech model that is not installed is named, with a link to install it (no raw id)" |
| `components/MissingToolNotice.capture.test.tsx` | 24 | 4/4 | 280 ms, "its capture tools section links to the optional tools screen" |
| `screens/Capture.test.tsx` | 25 | 114/114 | 2367 ms, FR-772 "… held open past the quiet limit … each is opened again" |

- The two new F5 tests take about 1.55 s each, because of the 1500 ms bound.
- No test timed out.
- The type check `npx tsc --noEmit -p packages/ui` exited 0 with no output (log `-tsc-1`).

I also checked the fixer's account: its logs `-fix-3-M8`, `-fix-4-M5`, `-fix-6-F5-red` and `-fix-7-F5-green` exist,
and the red log shows the two F5 tests failing before the change.

## 6. Worktree

- The probe file was removed by its exact name.
- Every mutated file was restored.
- `git status --short` is empty.
- HEAD is 95b67f3.
- Nothing was committed or pushed.
