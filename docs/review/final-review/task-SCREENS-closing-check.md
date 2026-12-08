# Closing check: screens (r27-screens, worktree fr-832, head 18a4b03)

**Verdict: READY**

Only `packages/ui/src/screens/TranscriptViewer.test.tsx` changed (97 lines added, 3 removed). Every new test fails under its named mutation on an assertion. The file and the typecheck pass at head. The worktree is clean and HEAD is 18a4b03.

Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`.

## Step 1: what changed
`git diff --stat fcddfd6..HEAD`: one file, the test file named above. No product file, no comment in a product file.

Removed or weakened assertions: only one test was touched, "a run that had already ended before the screen opened does not move the list". It lost `await waitFor(() => expect(svc.log.jobReads).toBeGreaterThan(0))` and `await waitFor(() => expect(picker().value).toBe("medium"))`. They are replaced by `await screen.findByRole("alert")` (the failed job's sentence, which shows only once the job is read and applied), then one `expect(picker().value).toBe("medium")`. I count this as strengthened, not weakened: the old waits could pass before the job was applied (G-2 of the second look). The job changed from done to failed with an error, as the fixer said. The scenario is the same.

Fixed waits in new tests: none. No `setTimeout`, sleep or bare delay in the added lines. Every wait is a `waitFor` or `findBy*` on the screen (`noStop`, "Stop transcribing" button, "The new transcript is ready"). The `setTimeout` calls that grep finds (lines 45, 409, 1290, 1317 and others) are older and outside this round's diff.

## Step 2: results at head
| Check | Result | Log |
|---|---|---|
| TranscriptViewer.test.tsx, alone | 96 passed, 14.3 s | SCREENS-check-head-1.log |
| `@ao/ui` typecheck | exit 0 | SCREENS-check-typecheck.log |
| Library.titleClick.test.tsx | not changed in this round, so not run (the fixer's own run: 4 passed) | none |

Slowest test of TranscriptViewer.test.tsx: "after the event stream drops, the job's state is read again, so a run that ended meanwhile is not missed", 2111 ms.

## Ruled points
| Ruled point | State | Evidence |
|---|---|---|
| QA PA (second run, another model, during and after) | done | test at line ~1773; caught by O2 |
| QA PB (a person's Stop) | done | caught by O3 |
| QA PB2 (a failed run) | done | caught by O3 |
| QA PC (pick before a run started elsewhere) | done | caught by O5 |
| QB G-2 (wait for something on the screen, assert once, still fails under O7) | done differently, acceptably | waits for the alert of a failed job instead of a done job (a done job shows nothing). Fails under O7. |
| QB G-3 (pending replaced by pending, then end) | done | caught by O4 |
| No product change | done | diff is test-only |
| Run the TranscriptViewer and titleClick files, typecheck, whole folder | done by the fixer (96 / 4 / exit 0 / 145 files, 3350 tests); I re-ran the first and the typecheck | see above |

## Mutations
Each applied alone in TranscriptViewer.tsx, restored with `git checkout --`, status empty after each.

| Mutation | Caught? | By which test | Failing assertion | Log |
|---|---|---|---|---|
| O2: `chosenModel ?? endedModel ?? runModel ?? ...` | caught | "a second run on another model after the first ended shows the second run's model, during it and after it" | line 1789: expected 'tiny' to be 'large-v3' | SCREENS-check-O2.log |
| O3: ended model kept only when `job.status === "done"` | caught | "a person's Stop keeps the list on the run's model" and "a failed run keeps the list on the run's model" | lines 1810 and 1825: expected 'medium' to be 'tiny' | SCREENS-check-O3.log |
| O4: `setFollowed` only when nothing is followed | caught | "a pending run replaced directly by another pending run on another model keeps the second run's model after its end" | line 1850: expected 'medium' to be 'large-v3' | SCREENS-check-O4.log |
| O5: `setModel(undefined)` at the run's end | caught | "a pick made before a run that was started elsewhere stays during the run and after its end" | line 1838: expected 'tiny' to be 'small' | SCREENS-check-O5.log |
| O7: ended model taken from a job already ended when nothing is followed (written with a guard so it does not loop) | caught | "a run that had already ended before the screen opened does not move the list" | line 1722: expected 'tiny' to be 'medium' (77 ms, so not a time-out) | SCREENS-check-O7.log |
| own1: `setEndedModel(followed.model)` removed | caught | 6 tests, among them the five new ones | expected 'medium' to be 'tiny' / 'large-v3' | SCREENS-check-own1.log |
| own2: order `chosenModel ?? endedModel ?? startingModel(...)` (the running run's model dropped from the list) | caught | 9 tests, including the new ones | expected 'medium' to be 'tiny' (each after a 5 s waitFor, an assertion) | SCREENS-check-own2.log |
| own3: followed run replaced only when the job id differs (the model comparison removed) | NOT caught | none | none; 96 passed | SCREENS-check-own3.log |

own3 is not a finding. The model of one job id never changes in the product, so the dropped clause only matters for a job that changes its model in place. I treat it as equivalent.

## Step 4: does each test assert what its name says?
- PA: the list is "large-v3" while the second run runs (after the Stop button appears) and after its end, and an option spy sees only "large-v3". It could not pass by chance: the first run's end is waited for by its sentence on screen before the spy starts.
- PB and PB2: the end is waited for by the Stop button leaving; the list and the spy are checked. The spy assertion is `every(m => m === "tiny")`, which also passes if nothing was set at all. The final value assertion makes up for that.
- PC: the pick is made before the run; the list is checked while it runs and after its end (waiting for the ready sentence). Good.
- G-3: waits for the list to move to the replacement run, then ends it. Good.
- G-2: the alert appears only after the job is read and applied, so the single assertion is not made too early. Under O7 it fails fast, not by time-out.
- The one thing not re-checked: the fixer did not run the old done-job form against O7 again, and neither did I. It does not matter, since the new form is caught.

## Findings
None. (Minor note, no action: the spy assertion in PB and PB2 is weak on its own, as described, and is covered by the value assertion.)

## Step 5
`git status --short` empty. HEAD 18a4b03. My helper script `check-mut.sh` is left in the scratch folder (created by me, harmless).
