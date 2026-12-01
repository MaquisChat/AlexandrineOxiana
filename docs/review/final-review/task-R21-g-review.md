# Round 21, batch G — review (worktree kg-6, branch r21-g-find-screens, 7a7125e..e10a394)

## Verdict: READY WITH FIXES

FR-617, FR-709, FR-717 and FR-762 hold. FR-734 makes the hole smaller but does not close it. A probe shows that a late cancel still undoes a new start (Important 1).

## Important

**1. FR-734: the late cancel can still undo a new start. The id is set when the start's answer arrives, not when the start is pressed.** `packages/ui/src/screens/FindAcquire.tsx:1874` (`currentStarts.set` at the answer), `:1931` (the guard).
- **What happens.** The guard compares against the start whose answer arrived last. While the second start's `POST …/library/start` is out, the map still holds the first press's id. If the first press's shell open settles in that interval, its cancel is sent. The cancel names only the entry. The service has already recorded the second start, so the cancel undoes it.
- **Probe** (written, run, removed). The first open is held. The screen is left and opened again. The researcher presses Cancel, then presses start again. The second start's handler records the wait and then holds its answer. With the start out, the first open is released (`answer.release(true)`), and then the second start's answer.
  - Result: `{ cancels: 3, state: "no-open-copy" }`, not `{ cancels: 1, state: "waiting-sign-in" }`. The new start is undone, and the shell is then asked to open a window for a ticket the service has ended.
- **The second variant (by reading).** The first press's own start answer can arrive late, after the screen was left and the second start was answered. It then overwrites the map with the first id (last answer wins). Two things follow:
  - the first press's cancel is sent and undoes the second start;
  - if the second open does not open, its own needed cancel is skipped, so the R510 I1 ticket stays held.
- **The walk-through of every place a cancel is sent** is below.
- **Smallest fix, in the page only.** Give each press a sequence number per key at the moment of the press, and record presses that are still pending.
  - When the older press reaches its cancel, it waits until every newer press of the same key has its start answer.
  - If a newer start was answered: send nothing.
  - If every newer start was refused: send the cancel. This keeps R510 I1, the "busy" case the implementer was guarding.
  - Set the map only from a press that is newer than the one stored.
- **What remains after that fix.** A cancel sent before the new press, but processed by the service after the new start. Only the service can close that, with the cancel naming the ticket or start (a route and contract change, outside this batch). It needs two requests on separate connections to be reordered. That residual is small. The interval the probe shows is not: it lasts as long as one start round trip.

## Minor

1. **Under load, this test can fail by construction:** `FindAcquire.test.tsx:3027` "Try again on a record waiting for a place among the waiting files sends one retry".
   - **Cause.** The mocked retry answers "looking-for-copy", but the served queue keeps the entry at held-full. The page's `readSoon` read, 50 ms after the answer, puts back the stored state. A probe saw "Record complete" 400 ms later. So the `waitFor` for "Looking for a copy" must catch a state that lasts about 50 ms. The 5.4 s failure matches the 5 s `asyncUtilTimeout` running out.
   - **Fix.** In the retry handler, also update `queues[PID]` to the "looking-for-copy" view (or `becomes(...)`), so that later reads agree. The test is not on the changed code; this flaw was already there.
2. **A doc comment is cut off from its function.** `FindAcquire.tsx:283` — the new `currentStarts` doc block was inserted between `sentenceOf`'s doc comment ("The service's own sentence for a refusal…") and `sentenceOf`. That comment now sits over nothing. Move the block above it.
3. **FR-709: the condition and its tests.**
   - `runner.ts:1801`: `on.includes("openalex") ? !allowed.includes("openalex") : !providerAllowed(ctx, "openalex")` is just `!providerAllowed(ctx, "openalex")`. Write it so.
   - The added-work branch (`workOfAdded`) with both forbidden has no test; only the chosen-person branch has.
4. **FR-709: one order, but not at every step.**
   - For a person or added work where Elicit is the only source on and allowed, with no key, `NEEDS_KEY` (:1786) is returned before the OpenAlex rules check. The researcher is sent to save a key, and is then told the rules forbid the step: the same kind of fault as FR-709, already there before this batch.
   - The stored reason now has a different effect.
     - **Before:** a both-forbidden entry rested as "switched-off", and `wakeSettings` (:2669) woke it when a source was switched on.
     - **Now:** it rests as "not-allowed by rules". No rules save wakes it, because `resume` re-queues only `looking-up`. It wakes only on "Try again".
     - **Effect:** the same number of "Try again" presses either way. But after the researcher mends the rules, the row still names the rules.
   - Neither is a regression in safety. Give it a line in the list.
5. **The FR-762 entry in the list is out of date.** `docs/review/final-review/final-review-list.md:847` still says "not built". It was built in f448286 and 4a3bd88 (merged in 3ff78b9, R647), and both are ancestors of 7a7125e. The list's status should be corrected.
6. **FR-717: the line can say less than is known.** `RecheckProject.tsx:115–121`. `apply()` does not update `jobsRef` when a job finishes; the ref catches up only at the next render. If the live finish event and the reconnect's "none running" answer are both handled before that render, the finish with its tallies is replaced by "no longer running". The window is narrow, and the same shape was there before (the line then went blank). **Fix:** set `jobsRef` in `apply`'s finished branch.

## FR-734: every place a cancel is sent (`FindAcquire.tsx`)

| Path | Sends `libApi.cancel(projectId, entryId)` (entry only)? | Guarded by the start id? | Can it land after a new start? |
|---|---|---|---|
| Not opened: the screen left (unmount) or the library changed or locked (`gen`), before the open is asked (:1886, :1929–1933) | yes | yes (:1931) | yes, if the new start's request is out when the guard is read (Important 1) |
| Gave up (`shellWithin` "gave-up", :1812–1827, then :1929) | yes | yes | yes, the same interval (probe "gave-up" variant: by reading; the probe ran the "answered" variant) |
| Opened after the row left (FR-734 (2), :1900–1909, then :1929) | yes, plus `closeLibraryWindow(ticket1)`, which the shell refuses for a newer ticket (R477 b) | yes | yes (this is the probe) |
| Refused twice, or failed (:1929) | yes | yes | yes, the same interval |
| The researcher's own "Cancel" (`cancelLibrary`, :1990) | yes | no (on purpose) | it is the researcher's own act |
| The window was closed while the row waits (`windowClosed`, :2013) | yes, from a shell `closed` event | no | on the reopened page, a `closed` event for ticket 1 is routed by R342 d (`heldATicket` false until the new answer, one waiting row). This was there before and is outside this batch. |

The unmount itself sends no cancel; the continuation of the press does. A lock and a library change only make `live()` false, the same as the paths above.

Ids come from `crypto.getRandomValues` (:294), never `randomUUID`. After a reload the map is empty, so a row restored with no id behaves as before. No press of the old page survives a reload.

## FR-617

- The check is passed as part of `live` into `openWindow`, so it is read at the same two points as the lock and library checks (:1833 before the close, :1837 after `closed`).
- **Re-entry during the retry.** The check is by state, and the view carries no ticket (`FindEntryView` has only `updatedAt`). So a row that left and re-entered its wait would be taken as still waiting. But the only place that starts a sign-in wait is this screen's `startWindow`, and on a live page the row is busy (`acting`) while its press runs. Re-entry therefore needs a second live page, which the desktop app does not have. Not reachable; no finding.
- The ticket half of `stillWaits` (`libTicket.current?.ticket !== ticket`) is not tested by itself; only the read half is.

## FR-709: other places in runner.ts

Every place the settings and the rules are both consulted:
- :1743 `acquireAllowed` is the rules alone, before the settings are read;
- :1764–1774 (the mended record part);
- :1799–1808 (the mended person and added-work step);
- :2167 then :2186 (the copy part: the rules, then the settings).

All give the rules first now. With one forbidden, the reason is unchanged: the "rules alone" and "settings alone" tests pass with the mend and against the old order.

Nothing else depends on the old order:
- the UI maps the code only;
- `find-routes.test.ts` passed in the implementer's run;
- `wakeSettings` reads the code (Minor 4).

## FR-762: proof on each path (each test fails when the mount-time reset is removed)

| Path | Test | Mutation | Result |
|---|---|---|---|
| `Library.tsx:494` `mounted.current = true` | `Library.test.tsx` "FR-762: … the list read again as the new-project dialog closes is shown" (StrictMode) | the line removed | failed (6.8 s), restored, passes |
| `AuditLog.tsx:246` (Needs attention) | `AuditLog.test.tsx` "Needs attention shows its list" | the line removed | that test failed; the other passed |
| `AuditLog.tsx:373` (library audit) | `AuditLog.test.tsx` "the library's audit log and its check are shown" | the line removed | that test failed; the other passed |

- **The rest of the screens.** I scanned every `useRef(true)` alive or mounted flag in `packages/ui/src`. Each sets itself true at mount; the `first*` flags in FindAcquire are one-shot flags, not alive flags.
- **The four FR-756 leftovers.** R647 records that batch C built (i), (ii) and (iv) and ruled (iii) ("the held file's card stays").
  - (iv) is in the code: `usePageHost(..., { panelsOnly: true })` at FindAcquire.tsx:925.
  - I did not re-test (i) and (ii); I relied on R647, R654 and their review.
- The report's account is true.

## FR-717

- **A recheck that ended:** the accepted sentence, in the changed test and the new test.
- **Still running at the reconnect:** the existing test "a job still running when the stream comes back" passes, and the running state is kept. In `ask`, only `!running` leads to "ended".
- **Never running:** the `o.again` branch is not taken (`before` is not running), and nothing is said.
- **The one changed test** (`Library.recheck.test.tsx:~307`). The `""` assertion became the sentence. Its other assertions (`asked`, the button free, no "3 of 10") are unchanged. Nothing was loosened.

## Mutations

| Item | Mutation | Test | Result |
|---|---|---|---|
| FR-617 | `live() && stillWaits()` → `live() \|\| stillWaits()` | FR-617 (R364) | failed |
| FR-617 | `stillWaits`' read check → `return true` | FR-617 (R364) | failed |
| FR-734 | the guard at :1931 removed | the two new FR-734 tests | both failed; the three older FR-734 (2) tests passed |
| FR-709 | the record part back to `SETTINGS`, and the person step back to settings first | the five FR-709 tests | "every source off and none allowed" failed; "person, both" failed; the rules-alone, settings-alone and copy tests passed (as expected) |
| FR-762 | the three resets removed | see the FR-762 table | each failed |

All files restored; `git status --short` is empty. Probe tests (`PROBE-R21G`, the 400 ms revert probe) were removed with `git checkout`.

## Runs (nice -n 10, one at a time)

| Run | Result |
|---|---|
| FindAcquire.test.tsx | 239 passed |
| runner.test.ts | 312 passed |
| Library.recheck.test.tsx | 13 passed |
| Library.test.tsx | 53 passed |
| AuditLog.test.tsx | 20 passed |
| `@ao/ui typecheck` | clean |
| `@ao/library typecheck` | clean |

## Could not check

- The real shell's timing on a Mac: how long a slow open takes, and whether it can overlap a start round trip in practice.
- The R517 second sentence (it needs a Mac).
- The whole round under load. Minor 1's flakiness is shown by construction, not reproduced under load.
- The service-side residual of Important 1. It needs a route change, so I did not probe it.
- FR-756 (i) and (ii) were not re-run (I relied on R647 and R654).

---

# Second look (fix round e10a394..409910d, R767)

## Verdict: READY

Important 1 is mended as specified, and each of its three rules has a test that fails when the rule is broken. No Critical or Important finding remains. The Minors below are optional.

## Important 1 (FR-734) as built — checked

- **My probe, re-run.** Test 1 of the fix round is my probe as a test. It now passes: one cancel in all, and the entry ends "waiting-sign-in".
- **The second variant** (test 2) passes:
  - the first press's late start answer does not lower `answered` (`Math.max`, FindAcquire.tsx:1900), and its cancel is not sent;
  - when the second open is refused twice, its own cancel IS sent.
- **R510 I1, the "busy" case** (test 3). The older press waits for the newer start's refusal, then sends its cancel.

**What the mend itself could break, by reading:**

- **Waiting for ever.** `newerAnswered` (:1882) waits on the newer presses' `pending` promises. Each is settled at the start's answer, at its refusal (`catch`), and again in `finally`. The start request has no time limit, and it is not aborted on unmount, a lock or a library change, so each of those leaves it to settle when the service answers or the connection fails. Only a service that never answers holds the older cancel, and that cancel would hang in the same service anyway (Minor 3). There is no cycle: a press waits only for NEWER presses' answers, and those never wait on older ones. After unmount, the held promise lives in module scope only until the request settles.
- **Three presses.** The wait re-reads `pending` in a loop, so a press made while another waits is waited for too.
  - p1 answered, p2 answered, p3 refused: p1 sends nothing (`answered` = 2 > 1); p2 sends its cancel (no newer press was answered).
- **Two entries at once.** The bookkeeping is per key (project + entry). A press on B never holds A's cancel. If B is refused "busy" because A's ticket is still held, A's cancel is still sent, since A has no newer press.
- **Growth.** A key is dropped when `inFlight` reaches 0 (:1979–1980). `pending` entries are removed when they settle.
- **Ids.** The random id is gone; numbers per key take its place. No `randomUUID` anywhere. After a reload the map is empty, so behaviour is as before.

## The accepted residual (R342 d → `windowClosed`)

It is the same path as the last row of my table.
- **Probe.** Test 1 with the shell's close reported WITH ticket 1, and the row read as waiting before the first open answers: 2 cancels. The new start is undone through `windowClosed`.
- **With the describe's own close (ticket null)** test 1 passes too. So the silent close hides only this path: it hides no other cancel and no retry.
- **What closing it would take, in two lines.** The shell's `closed` event does carry the ticket (`LibraryWindowEvent.ticket`, desktopShell.ts:77). Keep a module-scope record of the tickets this module's presses held or ended (per project, like `startPresses`). The reopened page's `onWindowRef` (:2066, before the R342 d branch at :2079) then drops a `closed` event for such a ticket. No shell or service change is needed.

## Minors (second look)

1. **The person and added-work step still names "needs a key" where OpenAlex is switched off.** `runner.ts:1801` before `:1806`.
   - **Where it shows.** The new test "the rules allowing OpenAlex: the key is named, as before" (`runner.test.ts:2545`) has Elicit as the only source on, so OpenAlex is switched off. The entry says "needs a key". Saving the key leads only to "switched off".
   - **Why the key is the wrong reason.** For these steps `NEEDS_KEY` can never be "only the key missing": OpenAlex on and allowed always leaves it in `sources`.
   - **Fix.** Move the `!on.includes("openalex")` → SETTINGS check up beside the moved rules check (before the key is read), and expect `switched-off` in that test.
   - The brief said "unchanged" for this case, so this is the coordinator's call.
2. **Test 3's mock records a wait for the start it then refuses.** `holdStarts` (`FindAcquire.test.tsx:3890`) calls `becomes(waiting)` before it answers, so in test 3 the refused start also puts the entry in its wait. A service that refuses "busy" changes nothing. The assertions still prove the rule, but the state the service ends in is not a real one. **Fix:** call `becomes` only when the answer is "ticket".
3. **No time limit on the start the older press waits for.** See "Waiting for ever" above. I accept it as it is; I name it so that it is known.
4. **Module-scope `startPresses` is shared across tests**, and entry ids repeat across tests. One failure carries held presses into later tests (the implementer saw this). **Fix:** a test-only reset in `afterEach`, or ids unique per test.

## Other checks

- **Minor 1.** I re-ran my 400 ms probe on the mended test: the row still says "Looking for a copy" (passed). The state the test waits for now lasts.
- **Minor 3.** `!providerAllowed(ctx, "openalex")` is the same as the old condition, because `allowed = on.filter(providerAllowed)`. All 319 runner tests pass. The added-work branch now has three tests.
- **Minor 4, first part.**
  - No key and the rules forbidding: the rules are named.
  - The rules allowing (OpenAlex switched off): `needs-key`, unchanged (see Minor 1 above).
  - Nothing stored or shown depends on the order: `wakeSettings` reads only `switched-off`, and the UI maps the code.
- **Minor 6.** The jobs ref is now set in `apply`'s finished branch. The reverse order (the answer first, then the finish event) is also safe: the event is taken up from "ended" as a finish with its tallies.
- **Existing tests.** Only the Minor 1 handler line was replaced (made stricter). Nothing was deleted or loosened.

## Mutations (all restored; `git status --short` empty)

| Mutation | Result |
|---|---|
| `if (await newerAnswered()) return;` → `await newerAnswered();` (a newer press answered no longer stops the cancel) | 4 failed: R767 tests 1 and 2, and the two earlier FR-734 tests |
| `presses.answered = Math.max(…)` → `= seq` (an older answer overwrites) | R767 test 2 failed |
| any newer press still pending stops the cancel (no waiting) | R767 test 3 (R510 I1) failed |
| Minor 6: the jobs-ref line removed | the RecheckProject.test failed |
| Minor 4: the moved rules check disabled | 6 of the FR-709 and R767 runner tests failed |

## Runs (nice -n 10, one at a time)

| Run | Result |
|---|---|
| FindAcquire.test.tsx, run 1 | 242 passed (163 s) |
| FindAcquire.test.tsx, run 2 | 242 passed (170 s) |
| FindAcquire.test.tsx, run 3 | 242 passed (197 s) |
| runner.test.ts | 319 passed |
| RecheckProject.test.tsx | 1 passed |
| Library.recheck.test.tsx | 13 passed |
| `@ao/ui typecheck` | clean |
| `@ao/library typecheck` | clean |

## Could not check (second look)

- The real shell's timing on a Mac, which decides whether the R342 d residual is reached in practice.
- The service-side residual: a cancel sent before the new press but handled after the new start.
- The whole round under load.
