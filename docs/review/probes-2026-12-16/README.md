# Failing checks kept from 16 December 2026

These files keep checks that were written to fail. Each one states the behaviour that is wanted and fails where the app does not yet behave that way. They are kept here, as plain differences, because a branch of failing tests would start a full test run on GitHub that is bound to fail. A change under `docs/` starts no run.

Nothing here changes the app. No repair is included. All data in the checks is invented.

## How to use one

Each `.diff` file adds one test file to the verified development base, commit `e8beedbf4e4d6d847b8591e545772b0f713b9820` on `held/p2-picture-comment-governance`.

```bash
git switch --detach e8beedbf4e4d6d847b8591e545772b0f713b9820
git apply docs/review/probes-2026-12-16/<name>.diff
pnpm exec vitest run <the test file the difference adds>
```

A repair of the fault starts from the failing check: apply it, see it fail, then make it pass.

## What is kept

| File | Subject | Test file it adds or changes | Result on `e8beedbf`, by the coordinator's own run |
|---|---|---|---|
| `governance-library-switch.diff` | A rules decision reaches another library after a switch the window did not see (handover, "Parallel safety check"; R1084, R1088) | `apps/library-service/src/picture-comment-approval.test.ts` | 10 failed, 14 passed (24) |
| `fr903-capture-library-change.diff` | FR-903: the Capture screen sends an earlier library's links and legal basis after the library is replaced | `packages/ui/src/screens/Capture.libraryChange.test.tsx` | 3 failed (3) |
| `fr900-first-status-done.diff` | FR-900: the transcript screen keeps an older version when it first sees a transcription as already finished | `packages/ui/src/screens/TranscriptViewer.firstStatusDone.test.tsx` | 3 failed, 10 passed (13) |
| `fr896-job-rows-during-rebuild.diff` | FR-896: job rows written while the search index is rebuilt are lost at the swap | `packages/library/src/index/rebuild-job-rows.test.ts` | 12 failed, 9 passed (21) |
| `fr897-outside-change-hidden.diff` | FR-897: a later write hides a change made to a project's files outside the app | `packages/library/src/index/fr897-outside-change.test.ts` | 5 failed, 1 passed (6) |

The tests that pass in the FR-900, FR-896 and FR-897 files are guards and controls: they mark where each fault ends, and what a repair must leave alone.

## The reports

The `*-report.md` files are the reports of the agents that wrote the checks, with this session's machine paths removed. The log files they name were kept only for the session and are not in the repository. The coordinator repeated each final run; the table above gives those results.

- `fr903-check-report.md`: by reading the code, an ordinary library switch closes the Capture screen, so no way was found for a person to reach the fault with a different library in the app as it stands. The report also shows a separate fault that needs no library change: a legal basis typed and then hidden is still sent with a link.
- `fr900-check-report.md`: the fault needs a narrow timing and was shown with a stand-in service, not in the running app. Two of the three failing tests assume that the new version is then shown without being asked for, which is the owner's choice. The guards show what a careless repair would break: a person's newer edit would be replaced by the machine version at every opening.
- `fr896-probe-report.md`: the lost rows are not shown on any screen. A related failure can stop interrupted jobs from being resumed until the next start, in a narrow coincidence.
- `fr897-probe-report.md`: the fault shows however the library is opened. Three neighbouring findings are in its section 8.

- `switch-tests-report.md`: the report on the library-switch tests. Its last assertions for a decision that names no library were written for an earlier text of the contract (400); the repair corrects them to the decided answer (409 with the machine word `library-unnamed`). The result and the repair are recorded in ruling R1088 of `docs/handoff/LEDGER.md`.
