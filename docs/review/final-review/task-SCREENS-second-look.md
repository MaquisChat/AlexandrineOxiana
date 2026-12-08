# Second look: screens (branch r27-screens, worktree fr-832, head fcddfd6)

**Verdict: READY WITH FIXES** (tests only; no product change is needed)

Every ruled point is done as ruled. The mend of S-2 holds: no render on a wrong model, no loop of renders, the person's pick kept, the second run's model shown for the second run (probes PA, PB, PB2, PC). The title click reads the right source, once per click, and never while the form is open (probes LA, LB, LC). What is still missing is tests: three parts of the ruled order of the Speech model list can be broken with every test green (G-1). Two smaller test faults are G-2 and G-3.

Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`, named `SCREENS-look-*.log`.

## Ruled points

| Ruled point | State | Evidence |
|---|---|---|
| Q1 (a): FR-852 point 2 is not built | done | No change to Library's activity line in 1e94099..fcddfd6. |
| Q2 (a): the list keeps the model after any end | done (unchanged) | Probes PB (a person's Stop) and PB2 (a failure) keep "tiny". No test pins it (G-1). |
| Q3 (a): S-2 mended, test first | done | TranscriptViewer.tsx works out the ended run's model during render (state `followed`, render-phase set). The test "...never to the starting model in between" failed at 1e94099 with `Set{'medium','tiny'}` (fixer's SCREENS-fix-1-red.log); I repeated this: SCREENS-look-5.log. |
| S-1: held click while the form is open is not replayed | done | Test "a title click made while the form is open is not replayed..."; also the extended form test. Both catch my M3 (SCREENS-look-1.log). |
| S-1: the job-id check | done | Test "a newer run with another job id that has already ended..." catches M8 (SCREENS-look-3.log). |
| S-1: another source is read once | done | Test "clicking the title of another source opens it and reads it exactly once" catches M9 (SCREENS-look-2.log). |
| S-3: no fixed waits in the new tests; names say what they check | done | The 50 ms and 20 ms waits are gone; no new test has a fixed wait. One wait is weaker than it looks (G-2). |
| `readAgain` prop accepted | nothing to do | Unchanged. |
| The whole `@ao/ui` folder run once after the fixes | done | SCREENS-fix-all.log: 145 files, 3345 tests passed; written at 09:14, after the last commit (09:08). Typecheck clean (SCREENS-fix-typecheck.log). |
| Nothing else changed | true | 1e94099..fcddfd6 touches only TranscriptViewer.tsx and the two test files. No sentence a person sees is added or changed. |

## Findings

### G-1 (Important; tests only): three parts of the ruled order of the Speech model list have no test
The first rulings set the order: the person's pick; a running or waiting run's model; the model of the run that last ended; the starting model. Q2 adds that this holds after any end. Each of these mutations breaks the ruled order, and all 91 tests of TranscriptViewer.test.tsx stay green:
- O2 (SCREENS-look-6.log): the order `chosenModel ?? endedModel ?? runModel ?? …`. After a first run ended on "tiny", a second run on "large-v3" (for example one started from the Library) shows "tiny" while it runs. Probe PA catches it (SCREENS-look-probe1-O2.log).
- O3 (SCREENS-look-7.log): the ended model kept only after "done". A person's Stop or a failed run sends the list back to "medium", the very jump the rehearsal reported, for a Stop. Probes PB and PB2 catch it (SCREENS-look-probe1-O3.log).
- O5 (SCREENS-look-9.log): the person's pick cleared when the run ends. A person who picked "small" before a run on "tiny" was started elsewhere sees "tiny" after the end. Probe PC catches it (SCREENS-look-probe1-O5.log).

The product is right in all three cases on the head (SCREENS-look-probe1.log: PA, PB, PB2, PC pass; PA's spy saw only "large-v3" across the second run's start and end).

**What a fix needs:** three tests in the FR-852 describe block of TranscriptViewer.test.tsx, as probes PA, PB/PB2 and PC did (the probe code is quoted in this report's appendix). Each is to be shown failing under O2, O3 and O5. Tests only.

### G-2 (Minor; tests only): "a run that had already ended before the screen opened" waits for the server's count, not for the screen
The test now waits for `svc.log.jobReads > 0`, then `waitFor(() => picker().value === "medium")`, then asserts the same thing again. `jobReads` is counted in the mock handler, before the answer reaches the screen; and "medium" is the value before the job is read, so the `waitFor` can pass on its first check. If the job's answer were applied a little later, the test would pass for the wrong reason. On this machine it does catch the mutation (my M7c, SCREENS-look-11.log, fails after the 5 s waitFor, so the job had been applied), so this is a weakness, not a hole seen. The last `expect` repeats the `waitFor`.

**What a fix needs:** wait for something on the screen that shows the ended job has been read (for example a text or button that only an ended job shows), then assert "medium". Tests only.

### G-3 (Minor; tests only): a part of the render-time code that follows a newer pending run has no test
O4 (SCREENS-look-8.log): `setFollowed` only when nothing is followed yet. If the screen sees run A pending, then directly run B pending (A's end missed, for example after the event stream dropped and the reread found B), B's end sends the list to the starting model. No test sees it. The case needs a missed end, so it is narrow.

**What a fix needs:** a test where a pending run is replaced by another pending run with another id and model, which then ends; the list stays on the second run's model. Tests only.

### Seen and harmless
- A double click on a closed source's title opens it and then reads it again: two reads (probe LA). This follows the ruling word for word (the second click is on the open source's title).
- A, then B, then A quickly: reads s1, s2, s1, and the panel ends on A (probe LB).
- "Edit details" open on A, then B's title: the form closes as before (the source change), B is read once, and a later click on B's title reads B again (probe LC).
- M10 (followed run not cleared after its end, here written so it does not loop) stays equivalent (SCREENS-look-4.log): the same job ending again sets the same model.
- No React warnings in the TranscriptViewer run (SCREENS-look-base2.log). The render-phase updates end after one extra pass: a pending run sets `followed` only when its id or model differs; an end clears `followed`.
- The spy test can be trusted: under the old effect (O1) it fails with `Set{'medium','tiny'}` (SCREENS-look-5.log), and it asserts the spy saw at least one set.
- The fixer's report matches what I found: the red log, the mutation logs (M3b, M7b and the others) and the whole-folder run exist and say what the report says.

## Mutations (each restored with `git checkout --`)

| # | File | Mutation | Caught? | By | Log |
|---|---|---|---|---|---|
| 1 (review's 3) | SourceDetail.tsx | a click during the form is held and replayed when the form closes | caught | "with the Edit details form open…" (2 reads, expected 1) and "a title click made while the form is open is not replayed…" (3, expected 2) | SCREENS-look-1.log |
| 2 (review's 9) | Library.tsx | every title click bumps `titleClicks`, also when opening another source | caught | "clicking the title of another source opens it and reads it exactly once" (s2 read twice) | SCREENS-look-2.log |
| 3 (review's 8) | TranscriptViewer.tsx | the job-id check removed from the end detection | caught | "a newer run with another job id that has already ended…" | SCREENS-look-3.log |
| 4 (review's 10) | TranscriptViewer.tsx | the followed run not cleared after its end (set only when different, so no loop) | NOT caught (equivalent) | none | SCREENS-look-4.log |
| 5 (O1) | TranscriptViewer.tsx | the 1e94099 version (ended model set in an effect) | caught | "when the run ends the list is set to the run's model and never to the starting model in between" | SCREENS-look-5.log |
| 6 (O2) | TranscriptViewer.tsx | order `chosenModel ?? endedModel ?? runModel ?? …` | NOT caught (G-1) | none; probe PA catches it | SCREENS-look-6.log, SCREENS-look-probe1-O2.log |
| 7 (O3) | TranscriptViewer.tsx | ended model kept only after "done" | NOT caught (G-1) | none; probes PB, PB2 catch it | SCREENS-look-7.log, SCREENS-look-probe1-O3.log |
| 8 (O4) | TranscriptViewer.tsx | follow only the first pending run (`if (!followed)`) | NOT caught (G-3) | none | SCREENS-look-8.log |
| 9 (O5) | TranscriptViewer.tsx | the person's pick cleared at the run's end | NOT caught (G-1) | none; probe PC catches it | SCREENS-look-9.log, SCREENS-look-probe1-O5.log |
| 10 (O6) | Library.tsx | `openFromTable` compares with the stale `openSource` of its first render | caught | "a second click on the same title…" and "a title click made while the form is open…" | SCREENS-look-10.log |
| 11 (O7, like M7b) | TranscriptViewer.tsx | the ended model taken from a job already ended when nothing is followed | caught | "a run that had already ended before the screen opened…" (see G-2) | SCREENS-look-11.log |

## Probes (removed at the end by exact name)
| Probe | File | Shows | Log |
|---|---|---|---|
| PA | zz-probe2-SCREENS-tv.test.tsx | A second run on another model after the first ended: the list shows the second run's model, and the spy saw only "large-v3" across its start and end. | SCREENS-look-probe1.log |
| PB, PB2 | zz-probe2-SCREENS-tv.test.tsx | A person's Stop and a failure keep "tiny"; the spy saw only "tiny" across the Stop. | SCREENS-look-probe1.log |
| PC | zz-probe2-SCREENS-tv.test.tsx | A pick made before a run started elsewhere stays during the run and after its end. | SCREENS-look-probe1.log |
| LA, LB, LC | zz-probe2-SCREENS-lib.test.tsx | Reads per click: double click on a closed title gives s1,s1; A,B,A gives s1,s2,s1; form open on A then B gives s1,s2, and a later click on B adds one s2. | SCREENS-look-probe2.log |

## Slowest test of each file run
| File | Result | Slowest |
|---|---|---|
| Library.titleClick.test.tsx | 4 passed (SCREENS-look-base1.log) | "a second click on the same title reads the source again…", 742 ms |
| TranscriptViewer.test.tsx | 91 passed (SCREENS-look-base2.log) | "after the event stream drops, the job's state is read again…", 2150 ms |
| zz-probe2-SCREENS-tv.test.tsx | 4 passed | PA, 367 ms |
| zz-probe2-SCREENS-lib.test.tsx | 3 passed | LC, 995 ms |

## Worktree
The two probe files were removed by exact name, every mutated file restored with `git checkout --`. `git status --short` is empty and HEAD is fcddfd6. I committed nothing.

## Questions for the coordinator

**QA. G-1: the three untested parts of the list's order.**
- (a) A fixer adds the three tests (PA, PB/PB2, PC as tests), each shown failing under O2, O3, O5, before the join.
- (b) Join now and list the tests as a follow-up item.

Recommendation: (a). Tests only, short, and the probes already exist in this report.

**QB. G-2 and G-3.**
- (a) Mend them in the same round as QA.
- (b) Leave them; they are narrow.

Recommendation: (a) for G-2 (one line of waiting); (b) is acceptable for G-3.

## Appendix: probe code for the list (as run)
```tsx
it("PA", async () => {
  const a = job({ model: "tiny", status: "running" });
  const { svc } = await openWith(toolsWith(["tiny", "medium", "large-v3"]), { job: a });
  await waitFor(() => expect(picker().value).toBe("tiny"));
  act(() => svc.update({ ...a, status: "done", progress: 1, result: { files: [], flaggedSegments: 0 }, updatedAt: later(1000) }));
  await screen.findByText(/The new transcript is ready/);
  const s = spy(picker()); // the option spy of the fix round's test
  const b = job({ jobId: "00000000-0000-4000-8000-0000000000b2", model: "large-v3", status: "running", startedAt: later(2000), updatedAt: later(2000) });
  try {
    act(() => svc.update(b));
    await screen.findByRole("button", { name: "Stop transcribing" });
    expect(picker().value).toBe("large-v3");
    act(() => svc.update({ ...b, status: "done", progress: 1, result: { files: [], flaggedSegments: 0 }, updatedAt: later(3000) }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop transcribing" })).toBeNull());
  } finally { s.stop(); }
  expect(picker().value).toBe("large-v3");
  expect(new Set(s.taken)).toEqual(new Set(["large-v3"]));
});
// PB: as PA's first run, ended with { ...a, status: "cancelled" }; expect "tiny" and the spy only "tiny".
// PB2: ended with { ...a, status: "failed", error: { code: "INTERNAL", message: "It broke." } }; expect "tiny".
// PC: open with no job, selectOptions(picker(), "small"), then svc.update(a running "tiny" job), then its end; expect "small".
```
