# Closing check of branch `r28-jobs-line` (worktree `.claude/worktrees/fr-832`, dff5db7..65f3673)

**Verdict: CLOSED WITH NOTES.**

The fix does what the rulings took, and nothing more. The only product change is the read number in
`readTranscriptions` (`packages/ui/src/screens/Library.tsx`). Every mutation the first review reported as
surviving is now caught. Two open points need a decision by the coordinator, not a fixer:
- finding 7's words "none is removed" are not met (the fixer stopped there, as the rules require);
- the read number makes a failed or hanging newer read throw away an older good answer.

One of my own mutations survives. It needs a test only.

## 1. The rulings, point by point

| Finding | Ruling | Done? |
|---|---|---|
| 1 | Taken, test only | Done. Test "a line made by an event goes after a successful lock when the service no longer lists the run (R28 finding 1)". It catches U5. No product change. |
| 2 | Taken, product change | Done as ruled: `const n = ++readSeq.current`, and an answer whose number is not the newest returns before it seeds or prunes. The failure handler is unchanged. Test "an earlier read that answers after the lock's read brings no line back (R28 finding 2)" is probe P2. See problem C2 for "a failed read drops nothing". |
| 3, 4 | Taken, test only | Done. A unit test calls `svc.state.transcriptions.running` directly, with another library object and with a spy that makes `repo.isUnlocked` answer false. It catches S1 and S4. No product change was needed. |
| 5 | Taken, test only | Done. An ocr line made by an event stays after a reconnect read that answers `[]`. It catches U6. |
| 6 | Not taken | Not touched: `listed.has(j.key)` is unchanged and no test was added for it. |
| 7 | Taken, test only | Partly done. "No line is added" and "nothing throws" are tested, and the test catches U9. "None is removed" is NOT met, and the fixer stopped and reported it (see C1). |
| 8, 9 | Accepted / intended | Nothing done, which is right. |

**Words.** In product files the fix adds a code comment and the `readSeq` lines, and nothing else. No string
that a person sees is added or changed. No model name appears outside the commit trailers. Both fix commits
(e5f0d68 and 65f3673) end with the two trailer lines.

## 2. Problems

- **C1 (small; needs a product change, or a new ruling).** Finding 7 says a malformed answer removes no line,
  but it does.
  - Cause: `api.runningTranscriptions` turns a missing or malformed `transcriptions` field into `[]`. The screen
    then prunes every transcription line that no event touched during the read.
  - Evidence: probe PR1 (`r28-jobs-line-close-13-probe.log`). A line "Transcribing recordings 20/100" is made by
    an event. A reconnect read answers without `transcriptions`, and the line is gone: "PR1 line after a
    reconnect read without transcriptions: (none)". This matches the fixer's own stopped point.
  - Reach: only a service that sends no field or a wrong one does this, for example one of another version. The
    service on this branch always sends the field.
  - Decision needed: either the api gives "not known" (a rejection, or `undefined`) for a malformed answer, so
    that the screen leaves its lines alone, or the ruling drops the words "none is removed".
- **C2 (small; needs a decision, and a product change if the decision is to keep the answer).** A newer read
  that fails or never answers makes the screen throw away an older read's good answer.
  - Evidence: probe PR2, in two cases. The open read is held and lists a running transcription of p1. The stream
    drops, and the reconnect read either fails (500) or never answers. Then the open read answers. Result:
    "PR2 (fail) ... (none)" and "PR2 (hang) ... (none)" (`r28-jobs-line-close-13-probe.log`).
  - Before the fix, the line showed in both cases: "Transcribing recordings 40/100", with the guard removed
    (`r28-jobs-line-close-14-probe-unmended.log`).
  - What a person sees: the line stays missing until the next progress event. That is the defect FR-852 (a)
    set out to mend, so it is lost data, not wrong data.
  - The ruling ("A failed read drops nothing and changes nothing") can be read as forbidding this. The fixer read
    it as "a failed read changes no line" (its "uncertain" point).
  - A possible mend, for the coordinator to rule on: a read that fails (or a bound on the wait) gives its turn
    back, so that an older answer still counts when no newer answer has been applied.
- **C3 (small; test only).** The "neither prunes" half of finding 2's ruling has no test. My mutation M7 survives
  it.
  - M7 changes the guard to `if (n !== readSeq.current && list.length > 0) return;`, so an older answer of `[]`
    still prunes. All 72 tests in Library.test.tsx pass under it (`r28-jobs-line-close-12-M7.log`).
  - My probe PR3 catches M7 (`r28-jobs-line-close-15-probe-M7.log`). In PR3 the open read is held and answers
    `[]` late, after the reconnect read has made the line 40/100. With the code as it stands the line stays.
  - Mend: a test like PR3 in Library.test.tsx.
- **C4 (note, no action).** Mutation M6 (`readSeq` as a plain object made again at each render) survives because
  it is equivalent. `readTranscriptions` is a `useCallback` on `[api]`, so it keeps the object of its first
  render.
- Note: Library.test.tsx and my probes print MSW warnings for an unhandled GET /zotero/sync. They are noise from
  the older lock tests' setup, and no test fails because of them.

## 3. Mutations (one at a time; each file restored with `git checkout --`)

| # | Change | Result |
|---|---|---|
| U5 | Library.tsx: `touched` = `jobEvents.current.has(key)` | Caught by "a line made by an event goes after a successful lock... (finding 1)" and "a read that answers [] leaves a line of another kind... (finding 5)" (log close-1-U5) |
| U6 | Library.tsx: `!j.key.startsWith("transcription:") \|\|` removed from `kept` | Caught by "a read that answers [] leaves a line of another kind... (finding 5)" (close-2-U6) |
| U9 | api/library.ts: the Array and jobId guard removed (`return list as RunningTranscription[]`) | Caught by all three "an answer ... adds no line and throws nothing (finding 7)" cases, with 2 unhandled errors (close-3-U9) |
| S1 | transcriptions.ts: `if (!unlocked) continue` removed | Caught by "Transcriptions.running lists no run of a project that is not unlocked now... (findings 3, 4)" (close-4-S1) |
| S4 | transcriptions.ts: `l.lib !== lib` removed | Caught by the same test (close-5-S4) |
| M1 | Library.tsx: the `n !== readSeq.current` guard removed | Caught by "an earlier read that answers after the lock's read brings no line back (finding 2)" (close-6-M1) |
| M2 | Guard inverted (`n === readSeq.current`) | Caught: 7 tests fail (close-7-M2) |
| M3 | `const n = ++readSeq.current` moved into the answer handler (across the await) | Caught by the finding 2 test (close-8-M3) |
| M4 | No increment (`const n = readSeq.current`) | Caught by the finding 2 test (close-9-M4) |
| M5 | One older answer tolerated (`n < readSeq.current - 1`) | Caught by the finding 2 test (close-10-M5) |
| M6 | `readSeq` = `{ current: 0 }` instead of `useRef(0)` | SURVIVED; equivalent (C4) (close-11-M6) |
| M7 | An older answer of `[]` still prunes (`&& list.length > 0`) | **SURVIVED** (close-12-M7); caught by my probe PR3 (C3) |

## 4. Probes (`packages/ui/src/screens/r28-jobs-line-close-probe.test.tsx`, removed after the runs)

| Probe | Result |
|---|---|
| PR1 | A malformed reconnect answer removes a line made by an event. Proves C1. |
| PR2 | When the reconnect read fails or never answers, the older open read's run is dropped. Proves C2. |
| PR3 | An older `[]` answer leaves a line that the newer read seeded. Right as it stands; catches M7. |
| PR4 | The screen is left and opened again while the first screen's read is held. Its late answer shows nothing on the new screen. Right. |

All 5 probes passed against the code as it stands (log close-13-probe). With the guard removed, PR2 (both
cases) and PR3 failed (log close-14-probe-unmended).

No timer is added and nothing re-reads for ever: the read number only drops answers. I found no case where a
button is wrongly enabled or disabled: the fix touches no button.

## 5. Test runs (foreground, one file at a time, `nice -n 10`; logs in `scratchpad/r28/r28-jobs-line-close-*.log`)

| File | Result | Slowest test |
|---|---|---|
| packages/ui src/screens/Library.test.tsx | 72/72 passed, 25.1 s | "a read that answers [] leaves a line of another kind made by an event (R28 finding 5)", 2179 ms |
| apps/library-service src/transcription-jobs.test.ts | 44/44 passed, 48.5 s | "N-5 ... a close in the middle of a rerun of many jobs...", 3792 ms |

No test timed out. Both type checks are clean: `tsc --noEmit -p packages/ui` exits 0 (close-tsc-1), and
`tsc --noEmit -p apps/library-service` exits 0 (close-tsc-2).

At the end `git status --short` in the worktree is empty and HEAD is still 65f3673. I committed nothing.
