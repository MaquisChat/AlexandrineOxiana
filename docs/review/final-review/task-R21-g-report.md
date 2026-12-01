# Round 21, batch G — report (worktree kg-6, branch r21-g-find-screens)

Base 7a7125e (build request 20). Head **e10a394**. Four commits, one per item built; FR-762 found already built.

| Commit | Item |
|---|---|
| 8b25e53 | FR-617: the sign-in window's retry checks that the row still waits |
| fca1963 | FR-734 (the page's part): a late cancel never undoes a newer start |
| ceb270f | FR-709: the rules first in the record part too |
| e10a394 | FR-717 (what was still open): the status line after a reconnect |

## FR-617: the retry checks that the row still waits

**What I found.** `openWindow` (`packages/ui/src/screens/FindAcquire.tsx` :1806–1841) runs R342 b's retry. The leftover window refuses the open, the page closes the leftover, waits for `closed`, then asks again. The retry checked only `live()` (a lock, a library change, the screen left). A row that the service returned while the retry waited still got a second open request.

**What I built** (`FindAcquire.tsx` :1890–1899). `startWindow` passes `() => live() && stillWaits()` as the retry's check. `stillWaits` is false in two cases:
- this start's ticket is no longer the page's `libTicket`;
- the row is gone, or a read started after the start's answer shows it out of `waiting-sign-in`.

The check is made at the same two points as the existing ones, before the close and after `closed`.

**Test** (`FindAcquire.test.tsx` :4113): "FR-617 (R364): the row leaves its wait while the retry waits for the leftover to close: the shell is not asked again, no window is opened". It **failed first** ("expected spy to be called 1 times, but got 2 times") and passes after the mend.

## FR-734 (the page's part): a late cancel never undoes a newer start

**What I found.**
- **The shell.** It opens with `openLibraryWindow(ticket, url, from)` and closes with `closeLibraryWindow(ticket?)`. A start is already identified by its one-time ticket from the service, and the shell refuses a close for an older ticket (R477 b, FR-561). So the shell needs no change, and nothing in `apps/desktop/src-tauri` was touched (no cargo run).
- **The service.** The cancel that undoes a start is the service's own: `POST /projects/:id/find/:eid/library/cancel`, with no body, naming only the entry. That route is off-limits to this batch.
- **The fault.** A press leaves the screen while the shell is still opening. On the screen opened again, the researcher cancels the entry and starts it again. The first press's late cancel then undoes the new start. This happens both on the "opened after the row left" path and on the gave-up path.

**What I built** (page only; `FindAcquire.tsx` :284–294, :1862–1863, :1874, :1929–1931, :1949):
- Each press of `startWindow` makes its own id: 16 random bytes as hex from `crypto.getRandomValues`, made as `Library.tsx`'s attach id is.
- A module-scope map `currentStarts` (project + entry → id) is set at the start's answer. It is deliberately not set at the press: a start the service refused as "busy" must not stop the older press's needed cancel (R510 I1).
- The press's own cancel (window not opened, given up, or opened after its row left) is sent only while its id is still the entry's current start. The map entry is removed in `finally` if it is still the press's own.
- This is safe because the service holds one sign-in ticket at a time. If a newer start exists, the older ticket has already ended. The researcher's own "Cancel" button is unchanged.

**Tests** (`FindAcquire.test.tsx` :3838–3878): "FR-734: the screen is left while the shell's open is out; on the screen opened again the entry is cancelled and started anew; the first open then answers that it opened the window / is given up: its cancel is not sent, and the new start still waits". There are two cases. Both **failed first** (2 cancels, not 1) and pass after the mend. The existing FR-734 (2), R510 I1 and FR-561 tests still pass unchanged.

**Not built (yours to place).** The entry's second sentence (R517, the new-window request of the old page) needs a Mac, as the brief says.

## FR-709: one order of reasons, the rules first

**What I found.** The record part (`packages/library/src/find/runner.ts` :1759–1806) gave the settings' reason when both forbade the step, in two steps:
- every record source switched off;
- a chosen person or added work whose OpenAlex is switched off.

The copy part (:2163–2187) already checks the rules first.

**What I built.** :1762–1768 and :1799–1808. With all sources off, the reason is the rules' when the rules allow none of Crossref, OpenAlex and Elicit. In the person/added-work step, the rules are checked before the settings.

| Step | Both forbidden: reason before | Reason now | One forbidden |
|---|---|---|---|
| Record: every record source off, and the rules allow none | switched-off (settings) | not-allowed (rules) | unchanged |
| Record: a chosen person / added work, OpenAlex off and not allowed | switched-off (settings) | not-allowed (rules) | unchanged (settings alone → switched-off; rules alone → not-allowed) |
| Copy: every copy service off, and free_copy not allowed | copy-not-allowed (rules) | copy-not-allowed (rules) | unchanged |

**Tests** (`runner.test.ts`):
- :1011 record, both forbidden: **failed first**.
- :2496–2516, three cases (both / rules alone / settings alone). "Both" **failed first**. The two single cases passed before and after; they guard that nothing else changed.
- :3492 copy, both forbidden: a guard. It passed before the mend, because the copy part was already in the right order.
- The existing single-reason tests (:992, :1001, F12's) are unchanged and pass.

## FR-717 (what was still open): the status line after the stream reconnects

**What I found** (`packages/ui/src/components/RecheckProject.tsx`). After a reconnect, the service's "none running" took the job out of the screen's state, so the status line went blank. The screen cannot know how the job ended:
- the finish event with its tallies was lost;
- the job's entry also goes when it is stopped for a move (R515 N2);
- `GET /projects/:id/recheck` gives only `running`.

So the existing words "Recheck finished: N sources changed…." cannot truthfully be said.

**What I built** (:19–20, :61, :99–121, :188):
- A new state `{ state: "ended" }`, with the line **"The project recheck is no longer running."** (new words, proposed).
- The button is free. `onFinished` still runs, so the badges are read again.
- A later recheck's events are taken up from "ended", as from "finished".

**Tests** (`packages/ui/src/screens/Library.recheck.test.tsx`):
- The changed test (below): **failed first** (`'' ≠ 'The project recheck is no longer running.'`).
- New: "FR-717: after the line says the recheck is no longer running, a later recheck's events are followed again". It failed first on the same sentence.

## FR-762: no longer holds; nothing built

It was built in build 16, batch C: f448286 and 4a3bd88, merged in 3ff78b9 (R647, R654).
- `Library.tsx` :491–496 sets `mounted.current = true` at mount.
- `AuditLog.tsx` :243–247 and :370–374 set `alive.current = true` at mount.
- `RebuildIndex` got the same fix.

Strict-mode tests already guard each place, and all pass here:
- `Library.test.tsx` "FR-762: under strict mode …";
- `AuditLog.test.tsx`, two tests;
- `MissingFiles.test.tsx`.

A search of `packages/ui/src` found no other alive or mounted flag that is set false and never set back. No test was added and no product code changed.

**The four FR-756 leftovers (R623).** They were taken up in the same batch C:
- (i), (ii) and (iv) were built, including Find and acquire's page host for the panel (`usePageHost(..., { panelsOnly: true })`, FindAcquire.tsx ≈:913).
- (iii) was ruled in R647 (i): a held file's card keeps its own message, with no new words.

Nothing is left there for this batch.

## Researcher-visible sentences, new or changed
- New: **"The project recheck is no longer running."** It is shown in the recheck's status line (role=status) when a reconnect finds the recheck shown as running is over.
- No other sentence changed. FR-709 changes which existing reason is shown, not any words.

## Existing tests changed
- `packages/ui/src/screens/Library.recheck.test.tsx`, "a job whose end event was lost while the stream was down: the service says none, and the button is free again". It asserted `status.textContent` to be `""`, the blank line FR-717 mends. It now asserts the new sentence.
- No other existing test changed.

## NEEDS A RULING
1. **FR-717's words.** I propose "The project recheck is no longer running." for a recheck found over at a reconnect, because the screen cannot know whether it finished or was stopped for a move. The alternative is "Recheck finished." with no tallies, which may be untrue after a move. My recommendation is the built sentence.
2. **FR-734's id stays in the page.** The service's cancel route still names only the entry. The page's id, kept in module scope, closes the case within one loaded page (the screen left and opened again). A page reloaded while a press is out has no press left to send a late cancel, so it is not a gap. If the coordinator wants the service itself to refuse a cancel for an ended start (the id or ticket in the cancel's body), that is a change to the service's route and contract, outside this batch. I recommend accepting the page's part as built.

## Found that the brief did not expect
- FR-762 and the four FR-756 leftovers were already built and ruled in build 16 (R647, R654).
- FR-734 needs no shell change: the ticket already identifies a start to the shell.
- Under load, the whole `FindAcquire.test.tsx` once failed "Try again on a record waiting for a place among the waiting files sends one retry" (5.4 s). It passed alone and in a second full run of the file (239/239). That test is not on the code paths changed here.

## Runs (last summary line of each, nice -n 10, one at a time)
- @ao/ui `src/screens/FindAcquire.test.tsx`: 239 passed (first full run: 1 failed under load; alone: passed; second full run: 239 passed)
- @ao/library `src/find/runner.test.ts`: 312 passed
- @ao/library `src/find/runner.linked-missing.test.ts`: 62 passed
- @ao/library-service `src/find-routes.test.ts`: 47 passed
- @ao/ui `src/screens/Library.recheck.test.tsx`: 13 passed
- @ao/ui files that import the changed modules:

  | File | Passed |
  |---|---|
  | dialogs.r145 | 42 |
  | SearchSources | 42 |
  | AuditLog | 20 |
  | Library | 53 |
  | Library.firstReads | 18 |
  | Library.zotero | 15 |
  | Library.notices | 4 |
  | Library.attachStop | 22 |
  | Library.dismiss | 4 |
  | Library.reader | 9 |
  | About | 18 |
  | NewProject | 14 |
  | NewProject.outcome | 26 |
  | WatchedFolders | 66 |
  | NewRecoveryCode | 12 |
  | SourceDetail.firstReads | 10 |

- Typechecks: `pnpm --filter @ao/library typecheck` and `pnpm --filter @ao/ui typecheck` both finished with no errors (`tsc -p tsconfig.json`).
- No CSS was touched (no lint:css or lint:colours needed). No Rust was touched (no cargo run).
- `git status --short` is empty. Nothing was pushed and nothing is left running.

## Fix round (R767)

Fresh implementer, branch `r21-g-find-screens`, worktree kg-6, from e10a394. Six commits, one per finding: 02b766f (Minor 2), 4bafb94 (Important 1), 14cc6c8 (Minor 1), 81da29b (Minor 3), acb591e (Minor 4), 409910d (Minor 6). Head 409910d. Minor 5 and Minor 4's second part were not mine, and I did not touch them. No sentence a researcher sees is new or changed.

### Important 1 (FR-734): a press is numbered at the press
- `packages/ui/src/screens/FindAcquire.tsx:283–300`: the per-entry map `currentStarts` (id set at the start's answer) and `newStartId` are replaced by `startPresses`. Per key (project, entry) it holds:
  - `last`: the press counter;
  - `answered`: the newest press whose start was answered, raised only by `Math.max` (:1900), so an older press's late answer never lowers it;
  - `pending`: the presses whose start has no answer yet, each with a promise settled at the answer or at the refusal;
  - `inFlight`: the presses still running. The key is dropped when this reaches 0 (:1979).
- In `startWindow`:
  - the number is taken at the press (:1873);
  - `startSettled()` runs in the start's catch, after the answer, and again in `finally`;
  - before its own cancel (:1960), a press runs `newerAnswered()` (:1882). This waits, in a loop, for every newer press still pending. If any newer start was answered, nothing is sent; if all were refused, the cancel is sent (R510 I1).
- The researcher's own "Cancel" (`cancelLibrary`) and `windowClosed` are unchanged.
- Tests (`FindAcquire.test.tsx` :3887–4025, with the helper `holdStarts`). Each failed against e10a394's logic, then passed:
  1. "the first open held, … one cancel in all, and the new start waits". Before: 3 cancels (the first run), and 2 with the close made silent. Now: 1, and the entry stays `waiting-sign-in`.
  2. "the first press's own start answers late …". Before: the first press's cancel was sent (2 where 1 was expected). Now: it is not sent; then the second open is refused twice and its own cancel is sent (2 in all, `no-open-copy`).
  3. "every newer start refused …". Before: the older press's cancel was sent while the newer start was still out. Now: it waits for the refusal (the `library-busy` sentence shows on the row), and then it is sent.
- Held promises are released in `onTestFinished`. The page holds no real timer. The tests use the file's own `quiet()` (300 ms) to show that nothing more was sent, as the sibling FR-734 tests do.
- **Concern, outside this mend (the review table's last row).** In tests 1 and 3 the shell's `closeLibraryWindow` is mocked silent. The first run showed why. When the old press closes ticket 1's window (FR-734 (2)), the shell reports `closed`. On the page opened again, `heldATicket` stays false until the new start's answer, and there is one waiting row, so R342 d routes that `closed` event to the row. `windowClosed` then sends a cancel, which undoes the new start. The real shell would report that close, so the hole is still open on that path. It depends on timing: whether the page has read the row as waiting before the event arrives. Closing it needs `windowClosed`, or R342 d's routing, to take part in the press numbers. I left it for a ruling.
- Test isolation: when test 1 failed, its held presses carried on into the next test, because the module-scope state is shared and entry ids repeat across tests. This cascades only after a failure; while all pass there is none.

### Minor 1: the retry test
- `FindAcquire.test.tsx:3030`: the retry handler now also sets `queues[PID]` to the "looking-for-copy" view, so later reads agree.
- I could not make it fail first: the review showed the fault by construction, under load.

### Minor 2: the doc comment
`sentenceOf`'s comment is back over `sentenceOf` (:302–303), and the presses' block sits above it.

### Minor 3: the condition
- `runner.ts:1780`: the condition is now the plain `!providerAllowed(ctx, "openalex")`. It is the same because `allowed = on.filter(providerAllowed)`, so for an `on` source `allowed.includes(x) ⇔ providerAllowed(ctx, x)`. The existing tests prove it: all 319 runner tests pass.
- New tests `runner.test.ts:2519`: "a work added from a person's list, then OpenAlex forbidden by both / the rules alone / the settings alone" (3 cases). They pass on the old code too, since the test was missing, not a fault. Mutation check: with the settings named first (`on.includes("openalex") && !providerAllowed(...)`), the "both" case fails.

### Minor 4, first part: the rules before "needs a key"
- `runner.ts:1774–1783`: `addedWork` and `chosenPerson` are now computed right after the `allowed` check. The OpenAlex rules check for them comes there, before the Elicit key is read and before `NEEDS_KEY`.
- The settings check for them stays after `NEEDS_KEY` (:1806), so "only the key missing" is unchanged.
- New tests `runner.test.ts:2541`, for a person chosen and for a work added. Elicit is the only source on, there is no key, and:
  - the rules forbid OpenAlex: `not-allowed by rules`. Failed first: it was `needs-key`.
  - the rules allow OpenAlex: `needs-key by settings`, as before.

### Minor 6: RecheckProject
- `RecheckProject.tsx:43–48`: `apply()`'s finished branch sets `jobsRef.current` before `setJobs`.
- New file `packages/ui/src/components/RecheckProject.test.tsx` (hook-level): "a finish event and the reconnect's answer that none runs, handled before a render: the finish with its tallies stays". Both are handled inside one `act`. It failed first (`{ state: "ended" }`).

### Existing tests changed
- Only Minor 1's test, as ruled. Nothing was loosened.

### Runs (nice -n 10, one at a time)
- FindAcquire.test.tsx ×3: 242 passed each time.
- runner.test.ts: 319 passed.
- runner.linked-missing.test.ts: 62 passed.
- RecheckProject.test.tsx: 1 passed.
- Library.recheck.test.tsx: 13 passed.
- Library.firstReads.test.tsx: 18 passed.
- `@ao/ui` and `@ao/library` typecheck: clean.
- `git status --short`: empty.
