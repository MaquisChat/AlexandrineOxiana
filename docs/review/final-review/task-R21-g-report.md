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
