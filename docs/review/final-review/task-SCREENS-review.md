# Review: screens work for build 27 (branch r27-screens, head 1e94099, base 85f70f9)

**Verdict: READY WITH FIXES**

The two mends do what was ruled in every case I could reach. No data is lost, no sentence is added or changed, no effect reads for ever (probe L2). Three guards have no test (S-1), the Speech model list passes through the starting model for one render when a run ends (S-2), and the tests and report have smaller faults. Only S-2 needs a change of product code.

Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`, named `SCREENS-rev-*.log`.

## Checked against the rulings

- **FR-853.** `Library.tsx` lines 154-161: `openFromTable` bumps `titleClicks` when the title clicked is the open source's; any other id opens as before. `SourceDetail.tsx` lines 232-240: a change of `readAgain` bumps the existing `reloads` counter unless "Edit details" is open. The text "has not run yet" (SourceDetail.tsx line 764) and the "Files" list are built from the record that `reloads` reads again, so the case in the rehearsal (B7) is covered. There is no timer and no read by itself. Only the title button calls `onOpen` (SourceTable.tsx line 97). A click while the form is open is not replayed later (probe L1). The record stays on screen during the reread, so there is no "Loading…" flash. The evidence popover is a modal (DialogShell), so a title click cannot reach it while it holds typed words. Matches the ruling.
- **Named deviation: the `readAgain` prop.** Harmless. It is the smallest way to tell the panel, and SourceDetail.test.tsx passes (50 of 50).
- **FR-852 point 1.** `TranscriptViewer.tsx` lines 216-228 give the order the ruling sets: the person's pick, then the running or waiting run, then the run that ended while the screen was open, then the starting model. The Viewer is keyed by project and source (line 174), so leaving the screen clears `endedModel`. Matches the ruling. Two side effects: S-2, and the failed-run case in question Q2.
- **FR-852 point 2, not built.** I checked the builder's reason and it is true. The header line comes only from `job.progress` events (Library.tsx lines 460-471, `setJobs`), and `packages/ui/src/api` has no read of the job list. With nothing to read again, building nothing and saying so follows the ruling. But the builder's reason ("there is no read") is not the condition the ruling named ("a read at once would still show the line"). See Q1.
- **Not named by the builder:** nothing else in the diff. There is no migration, no new sentence, no colour, and no innerHTML.
- **Typecheck.** I ran `pnpm run typecheck` in @ao/ui on the head: clean (SCREENS-rev-tsc.log). The whole-folder run came before the type-only fix (the report says so). The two changed test files and SourceDetail.test.tsx pass on the head: SCREENS-rev-base1.log, -base2.log and -base3.log.

## Findings

### S-1 (Important; tests only): three guards have no test
Each of these mutations keeps the product wrong and every test green:
1. Mutation 3 (SCREENS-rev-3.log). A title click made while "Edit details" is open is held and replayed when the form closes. The ruling says that click "does nothing new". The current code is right (probe L1 shows 1 read after Cancel), but nothing pins it.
2. Mutation 9 (SCREENS-rev-9.log; Library.test.tsx also stays green, SCREENS-rev-9b.log). Every title click bumps `readAgain`, including a click that opens another source. Switching from A to B then sends two reads of B. "Any other id opens as before" has no test.
3. Mutation 8 (SCREENS-rev-8.log). The check that the job that ended is the one the list was following (`job.jobId === lastRun.current.jobId`, TranscriptViewer.tsx line 223) is removed. No test notices.

**What a fix needs:** three tests and no product change:
- In Library.titleClick: click while the form is open, press Cancel, and expect 1 read.
- In Library.titleClick: open A, then click B's title, and expect exactly one read of B.
- In TranscriptViewer: a running job is followed by a newer job with another id that has already ended, and the list does not take the first job's model.

### S-2 (Minor; product code): when a run ends, the list shows the starting model for one render, then the run's model
`endedModel` is set in a `useEffect` (TranscriptViewer.tsx lines 220-227), so it runs after the commit that already shows the run as ended. Probe P1 recorded the options the list was set to after the end: `["medium","tiny"]` (SCREENS-rev-probe1.log). In the browser, a passive effect after a non-click update usually runs after paint, so one frame of "medium" can be seen, and a screen reader can hear it. This is a small flicker; nothing is lost.

**What a fix needs:** work out the ended run's model during render (from `job` and `lastRun` with the same job-id test), or set it with `useLayoutEffect`. Add a test that spies on the options the list is set to, as P1 does. Needs a change of product code.

### S-3 (Minor; tests only): two tests depend on a fixed wait, and one name claims more than it checks
- "with the Edit details form open, the click reads nothing and the typed words stay" (Library.titleClick.test.tsx lines 42-54) waits 50 ms and checks the read count. A reread arriving later than 50 ms would pass. The "typed words stay" half does not tell the guard apart: mutation 2 kept the typed words, because a reread never resets `draft`, and was caught only by the read count at line 52.
- "a run that had already ended before the screen opened does not move the list" (TranscriptViewer.test.tsx lines 1717-1721) waits 20 ms. `openWith` waits for the transcript text, not for the job read, so a slow job read would let it pass for the wrong reason. Mutation 7 was caught on this machine.

**What a fix needs:** wait for something that shows the job read has happened (`svc.log.jobReads > 0`, or the read in the Library test) before asserting. Tests only.

### S-4 (Minor; report only): the builder's report contradicts itself
- The report says "Tests (4 new, 2 files)", then "Five tests added".
- It says "Two of the five new tests passed before the mend", but it names three guards: the form, the person's pick, and the run that ended before the screen opened. Each of the three passes on the base: before the mend the same-title click did nothing, a pick always won, and the list stayed on medium. Three passed before and two failed.

The code is not affected.

### Seen and harmless
- The new test file logs an MSW "unhandled request" for `GET …/watch-origin` (SCREENS-rev-base1.log). Library.test.tsx logs many of the same kind (SCREENS-rev-9b.log). The tests pass, and the neighbouring tests already do this.
- Mutation 10 (`lastRun` not cleared after the end) is equivalent: a later update of the same job sets the same model again, and a pick still wins.

## Probes (removed at the end)
| Probe | File | What it shows | Log |
|---|---|---|---|
| P1 | zz-probe-SCREENS-tv.test.tsx | On the run's end the list is set to "medium", then "tiny" (S-2). | SCREENS-rev-probe1.log |
| P2 | zz-probe-SCREENS-tv.test.tsx | A queued run of large-v3 (not installed) fails with TOOL_NOT_INSTALLED. The list stays on large-v3, "The speech model “large-v3” is not installed on this computer." shows, and Re-transcribe is off until the person picks. Before the mend the list went to "medium" with Re-transcribe on. This is what the ruling says; see Q2. | SCREENS-rev-probe1.log |
| L1 | zz-probe-SCREENS-lib.test.tsx | A click with the form open, then Cancel: still 1 read (correct). | SCREENS-rev-probe2.log |
| L2 | zz-probe-SCREENS-lib.test.tsx | Three quick clicks show the fresh state; reads stop at 4 and do not loop (correct). | SCREENS-rev-probe2.log |

## Mutation table
| # | File | Mutation | Caught? | By | Log |
|---|---|---|---|---|---|
| 1 | Library.tsx | `openFromTable` only calls `setOpenSource(id)` (no bump) | caught | titleClick "a second click on the same title reads the source again…" | SCREENS-rev-1.log |
| 2 | SourceDetail.tsx | the editing guard removed (always reread) | caught | titleClick "with the Edit details form open…" (read count only) | SCREENS-rev-2.log |
| 3 | SourceDetail.tsx | a click during the form is held and replayed when the form closes | NOT caught | none | SCREENS-rev-3.log |
| 4 | SourceDetail.tsx | `readAgainSeen` starts at -1 (an extra read on opening) | caught | both titleClick tests | SCREENS-rev-4.log |
| 5 | TranscriptViewer.tsx | `endedModel` taken out of the order | caught | "a run the list was following ends: the list stays on that run's model" | SCREENS-rev-5.log |
| 6 | TranscriptViewer.tsx | order `runModel ?? endedModel ?? chosenModel ?? …` | caught | "the person's pick after the run ended is kept…" | SCREENS-rev-6.log |
| 7 | TranscriptViewer.tsx | `endedModel` set from any ended job (no run seen pending) | caught | "a run that had already ended before the screen opened…" | SCREENS-rev-7.log |
| 8 | TranscriptViewer.tsx | the job-id check removed from the end detection | NOT caught | none | SCREENS-rev-8.log |
| 9 | Library.tsx | every title click bumps `titleClicks`, including opening another source | NOT caught | none (titleClick and Library.test.tsx) | SCREENS-rev-9.log, SCREENS-rev-9b.log |
| 10 | TranscriptViewer.tsx | `lastRun` not cleared after the end | NOT caught (equivalent) | none | SCREENS-rev-10.log |

Each mutation was restored with `git checkout --`.

## Slowest tests (each file run alone, foreground, nice 10)
| File | Result | Slowest test |
|---|---|---|
| Library.titleClick.test.tsx | 2 passed, 3.6 s | "a second click on the same title reads the source again…", 630 ms |
| TranscriptViewer.test.tsx | 89 passed, 12.9 s | "after the event stream drops, the job's state is read again…", 2102 ms |
| SourceDetail.test.tsx | 50 passed, 4.3 s | no single test was reported over the reporter's threshold |
| Library.test.tsx (mutation 9 run) | 61 passed, 15.9 s | "D8: while the index is rebuilt…", 2094 ms |

## Worktree
I removed the probe files by their exact names. `git status --short` is empty and HEAD is 1e94099. I committed nothing.

## Questions for the coordinator

**Q1. FR-852 point 2.** The builder built nothing because nothing reads the activity line: it comes only from events. The ruling's condition was a read at once that would still show the line.
- (a) Accept "not built" on that reason; the rehearsal card keeps "within 3 seconds it is gone".
- (b) Accept, and list a new item for a service read of running jobs that the screen can call after a lock.
- (c) Have the screen drop the jobs of the project just locked on a successful lock. This is not a read; the builder feared it could hide another project's job.

Recommendation: (a). Choose (b) if the 3-second line matters to the owner.

**Q2. A run that failed.** Should a failed run keep its model in the list? Probe P2 shows a run whose model is not installed. When it fails, the list stays on that model, shows the "not installed" notice, and keeps Re-transcribe off until the person picks. This follows the ruling, which says "a run … ends" and includes a failure.
- (a) Keep the list on the model after any end, as ruled and built.
- (b) Keep it only after "done" or a person's Stop; after a failure, fall back to the starting model.
- (c) Keep it unless the model is known not to be installed.

Recommendation: (a). The notice already tells the person what to do. (c) is the alternative if the switched-off button is judged confusing.

**Q3. S-2, the one-render flicker on the run's end.**
- (a) Mend it on this branch: a small product change plus a test.
- (b) List it and hand the branch over as it is.

Recommendation: (a), together with the three tests of S-1.
