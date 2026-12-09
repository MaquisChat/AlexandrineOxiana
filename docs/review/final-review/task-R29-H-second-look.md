# Second look: FR-846 B and C ("Hide from this list"), task R29-H

**Verdict: NOT READY.** Two product faults remain in the screen. First, the menu can still reopen by itself on a line, through a read of the record that is not the panel's read effect (L-1, Important). Second, the H-3 mend takes the focus away from a field the person is typing in when a refusal arrives (L-2, Important). Two ruled guards also have no test (L-3, L-4, Important, tests only). The library, the service and the words are as ruled.

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-846-hide`.
- At the start, HEAD was 465ff0f and `status --short` was empty.
- At the end, HEAD is still 465ff0f and `status --short` is empty. The probe file was removed by its exact name and every mutated file was restored with `git checkout`. I committed nothing.

Logs and sources are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`:
- probes: `H-look-1.log`, with the probe source kept as `H-look-probe.test.tsx.txt`;
- base runs: `H-look-2.log` to `H-look-6.log`;
- mutations: `H-look-m<id>.log`, with `.old` and `.new` for each, and the runner `H-look-mut.py`.

## Base runs at 465ff0f (all passed)

| Log | File | Result |
|---|---|---|
| H-look-2 | ui SourceDetail.test.tsx | 72 passed (10.7 s) |
| H-look-3 | ui api/library.test.ts | 12 passed |
| H-look-4 | library sources-hide-row.test.ts | 19 passed |
| H-look-5 | ui SourceDetail.firstReads.test.tsx | 10 passed |
| H-look-6 | ui reachability.test.tsx | 3 passed |

The coordinator's count of 84 is right: 72 + 12. No run failed by a time-out.

## Ruled points

| Point | State | Notes |
|---|---|---|
| H-1 (1): another source's menu item and List again not disabled; a hide there is sent | Done | Pinned by the two H-1 (1) tests (mutation L1 is caught). |
| H-1 (2): same source read again while a hide is out; the mark clears at that hide's answer or refusal | Done, but half pinned | It holds (probe P1a: title click and refreshKey, with an answer, a refusal, a network failure and a lock). The test pins that the mark ends. It does not pin that the mark STAYS while the request is out: mutation L2 (clear the mark on every read) is not caught. See L-3. As the fixer says, the test could not fail first on df9b5fd. |
| H-1 (3): an older end never clears a newer mark and changes nothing shown for the newer source | Done for an answer; not pinned for a refusal or failure | It holds in the product (probe P1d: an older refusal, network failure or lock gives no alert, no read and no lock call for B). The test covers only an older ANSWER. Mutation L10 (the gen check in `catch` removed) is not caught. See L-4. |
| H-2: the menu closes on a new read and on a change of source, and never reopens by itself | Done differently: closed only on the read effect's reads | The read effect and the change of source close it. The retry follow-up's reads (`showFile` from the poll) do not close it, and the menu reopens by itself and takes the focus (probe P2a). See L-1. The change-of-source line cannot be seen on its own (L4, equivalent), as the fixer says. |
| H-3 (a): after a refused hide the focus goes to the "Files" heading | Done | Pinned (L6 is caught). It opens a new fault: L-2. |
| H-4 (a): List again clears only destroyed files | Done | M14 is now caught by assertion. |
| H-4 (b): the client encodes the file's id | Done | M27 is now caught, by a thrown "could not be reached" error rather than by the path assertion. |
| H-4 (c): two fast presses send one request | Done | List again half: held by `disabled` and by the guard together. Menu half: held because the menu is unmounted after the first click, not by either guard. |
| H-4 (d): a transcript's line and link are unchanged | Done | |
| H-5 | Not taken, as ruled | Nothing changed. |

Commits and bounds:
- Each product mend is in a commit of its own with its test: H-1 0816b08, H-2 4ace6b3, H-3 2d567de. The H-4 tests are in 465ff0f.
- The only product file changed is `packages/ui/src/screens/SourceDetail.tsx` (+11 and -5 lines, with comments). Its CSS was not touched.
- No word a person sees or a screen reader speaks was added or changed. The added product lines hold no string apart from comments. The owner's four phrases are unchanged.
- No AI model name appears in the files. The commit messages carry only the trailers.

## Findings

**L-1 (Important, product code).** H-2 does not hold for reads that do not go through the read effect.
- What is wrong: the "Try again" follow-up for background work reads the record every `retryPollMs` and calls `showFile` directly (SourceDetail.tsx about 537-542), so `lineMenu` is not cleared.
- What happens: a menu that is open while that follow-up runs stays open across its reads. If the line is hidden elsewhere (the same premise as the ruled H-2 test, "another window"), the line leaves and `lineMenu` keeps its id. After "List again" (or a later read that lists it again), the menu reopens by itself and takes the focus.
- Evidence: probe P2a, `H-look-1.log`: `P2a readsDuringFollowUp=2 menuAfter=OPEN focus=BUTTON:Hide from this list`.
- Fix: clear `lineMenu` wherever a record is shown. The simplest place is `showFile`. Another way is to clear it when the shown record no longer draws the menu's line. Add P2a as a test.
- The other callers of `showFile` (confirm, recheck, save, `changeLines`) start with a click, and a click outside already closes the menu, so the poll is the only route without one.

**L-2 (Important, product code: a mend opens a new fault).** A refused hide now takes the focus from wherever the person has put it since.
- Evidence: probe P3a, `H-look-1.log`. A hide is held, the person opens "Edit details" and is in the Title field, and the refusal (or a network failure) arrives. The result is `focus=H3:Files inTitle=false`. Keys typed next go nowhere.
- Before H-3 a refusal left the focus alone. The success path already moves it this way (`mode=ok`, as built on df9b5fd under ruling 7). H-3 extends the same move to refusals and failures.
- Fix: move the focus to the heading only when the focus is lost, that is when `document.activeElement` is the body or null (the menu's item was unmounted). Do the same for the success path, with a test that the Title field keeps the focus.
- Reachability: the service has to be slow enough for the person to open the form before the answer comes. The size of the harm depends on that, so see question A.

**L-3 (Important, tests only).** No test pins that the busy mark stays while its own request is out during a re-read of the same source.
- Mutation L2 (`setRowsBusy(false)` on every read, not only on a change of source) is not caught by SourceDetail.test.tsx. The H-1 (2) test checks the mark before the re-read and after the answer, never in between.
- My probe P1a checks it in between, and it fails under L2 for all four ends (`H-look-mL2p.log`).
- Fix: in H-1 (2), after the re-read's answer and before `a.open()`, assert that List again (or the item) is still disabled.

**L-4 (Important, tests only).** No test pins that an older request's refusal, network failure or lock changes nothing for the newer source (ruling H-1 (3) speaks of "the end" of an older request; the test covers only an answer).
- Mutation L10 removes the `g !== gen.current` check in `changeLines`' `catch`. It is not caught. Under it, B's panel shows A's alert and reads B again.
- Mutation L7 moves the focus before that check, so an older refusal moves the focus to B's heading. It is not caught either.
- My probe P1d asserts "no alert, no extra read" and fails under L10 for refuse, net and lock (`H-look-mL10p.log`).
- Fix: add a refusal round (and a network failure) to H-1 (3), asserting no alert, no extra read and the focus unchanged.

**L-5 (Minor, product code; the fixer's question i).** A read the person did not start closes an open menu, and the focus falls to the document body.
- Probe P2c: `focus=BODY` after `refreshKey`.
- It also closes a menu the person has just opened when a re-read was already out (probe P2b: `menuBeforeAnswer=open menuAfterAnswer=closed focus=BODY`; the focus had been on Recheck).
- This is reachable: `refreshKey` is the Library's `badgesVersion`, which moves when a project recheck ends.
- Fix (optional): when a read closes a menu that holds the focus, give the focus back to `back`, as Escape does.
- It matters little, because only a mouse opens the menu, but a screen-reader user with a mouse loses their place.

**L-6 (Minor, product code, older than this round).** With List again out, a menu opened and closed with Escape gives the focus back to the disabled List again button, so it lands on the body (probe P2d: `focus=BODY`). This comes from df9b5fd, not from the mends.

**L-7 (Minor, product code, older than this round).** An old read can put a hidden line back on screen.
- What happens: a re-read of the same source that read the record before the hide was written, and answers after the hide's answer, replaces the newer record. The line comes back on screen, and the count line is gone, while on disk the line is hidden (probe P1b: `lineShown=true listAgain=absent`).
- The next read corrects it, and a second hide of it is answered as a success. No data is touched.
- The panel's other actions (save, recheck) have the same race with the read effect. This is outside the rulings.

**L-8 (Minor, tests only).**
- (a) Nothing pins that a refused List again keeps the focus on its button. Mutation L5 (the focus always goes to the heading on a refusal) is not caught. Probe P3b shows that today the focus stays on the button.
- (b) H-1 (3) and the H-2 tests wait a fixed 50 ms before they check that nothing changed. Here they caught L3, L8 and L9. Under heavy load a slower answer could let a mutant pass. A safer form waits for a signal from the request (for example a counter of settled client promises) and then for one more turn.
- (c) The menu half of H-4 (c) holds because the menu is unmounted by the first click, not because of either guard. Its name is still true.
- (d) The fixer's question iii: two native clicks dispatched in the same task send two requests (probe P1f: `shows=["s1","s1"]`), because `rowsBusy` is read from the closure. A real person cannot do this. The UI runs React 19.3.1 with `createRoot`, so a click's updates commit in a microtask, and each real input event is its own task. By the second press the button is already disabled, and a disabled button receives no click. A ref would close this fully. I do not recommend a change.

## Attacks that held (`H-look-1.log`)

- **P1a:** same source, title click (readAgain) while a hide is out, ended by an answer, a refusal (409), a network failure or a lock (423).
  - One request each time, and the mark ends.
  - Answer: the line leaves.
  - Refusal and failure: the service's own sentence shows and the line stays.
  - Lock: the locked sentence shows and `onLocked` is called once.
  - The focus ends on the "Files" heading.
- **P1c:** A's hide is out, then B is shown, then A again. The item on A is enabled (the mark belonged to the earlier A view), a second hide is sent, and after both answers A shows "2 destroyed files are not listed.". This is one request per press.
- **P1d:** an older refusal, failure or lock arrives while B has its own List again out. B stays busy, with no alert, no read and no lock call. B's own answer then lists its lines.
- **P1e:** the panel is closed while a hide is out and the answer arrives later. Nothing is thrown and no console error appears. On reopening, the panel is not busy.
- **P2d:** a menu opened while List again is out has its item disabled, and a click on it sends nothing.
- **P3b:** a refused or failed List again keeps the focus on its button. A refused or failed hide puts it on the "Files" heading.
- **Other actions:** the fix round adds no state that save, recheck, confirm, "Try again" or the watched-folder actions read. `changeLines` has no other caller. The panel's other tests pass: SourceDetail 72, firstReads 10, reachability 3.

## Mutations (each alone, its test file run, the file restored with git checkout)

| # | Mutation (where) | Test file | Result |
|---|---|---|---|
| M14 | List again clears the field on live files too (library sources.ts) | sources-hide-row | Caught by H-4 (a): "expected undefined to be '2026-12-08T09:00:00.000Z'" |
| M27 | file id not encoded (ui api/library.ts) | api/library.test | Caught by H-4 (b), by a thrown "The library service could not be reached." (no handler matched), not by the path assertion |
| L1 | change-of-source `setRowsBusy(false)` removed | SourceDetail | Caught: both H-1 (1) ("expected true to be false") and H-1 (3) ("expected ['s1/g1'] to deeply equal ['s1/g1','s2/g2']") |
| L2 | mark cleared on EVERY read, not only on a change of source | SourceDetail | **NOT caught** (L-3). The probe P1a catches it |
| L3 | `.then` `setLineMenu(undefined)` removed | SourceDetail | Caught: two H-2 tests ("expected <div role=menu> to be null") |
| L4 | change-of-source `setLineMenu(undefined)` removed | SourceDetail | NOT caught. Equivalent (the `.then` line covers it), as the fixer says |
| L5 | a refusal always moves the focus to the heading (List again too) | SourceDetail | **NOT caught** (L-8 a) |
| L6 | `hideLine` passes `false` | SourceDetail | Caught: refusal test, "expected <body> to be <h3 …>" |
| L7 | refusal focus moved before the gen check | SourceDetail | **NOT caught** (L-4) |
| L8 | `finally` clears the mark whatever the generation | SourceDetail | Caught: H-1 (3), "expected false to be true" |
| L9 | gen check after the answer in `try` removed | SourceDetail | Caught: H-1 (3), "expected undefined to be truthy" |
| L10 | gen check in `catch` removed | SourceDetail | **NOT caught** (L-4). The probe P1d catches it |
| L11 | `rowsBusy` guard in `changeLines` removed (M38) | SourceDetail | NOT caught. Equivalent at a reachable level (`disabled` holds; see L-8 d) |
| L12 | change of source sets the mark instead of clearing it | SourceDetail | Caught: 13 tests (time-outs inside `waitFor` and "Unable to find" assertions) |

Of the 14 mutations, 8 were caught by an assertion or a thrown error (M14, M27, L1, L3, L6, L8, L9, L12). Six were not caught:
- two are equivalent (L4, L11);
- three are real gaps in the busy-mark and older-request tests (L2 is L-3; L7 and L10 are L-4);
- one is a minor gap (L5, L-8 a).

## The new tests (step 4)

- **H-1 (1), both:** they assert what their names say, while the older request is still held (`answered` is 0). There is no fixed wait.
- **H-1 (2):** it asserts that the mark ends. It does not assert that the mark stays while the request is out (L-3). It cannot pass for a wrong reason, but it is weaker than its ruling.
- **H-1 (3):** it asserts the mark, the lines and the count. It uses a fixed 50 ms wait (L-8 b). It covers only an older answer (L-4).
- **H-2, three tests:** they assert what their names say. Two use a fixed 50 ms wait. The change-of-source test passes even without its own line (L4). None covers the follow-up poll (L-1).
- **H-3 assertion:** it is right and it bites (L6).
- **H-4 (a), (b), (d):** each asserts what its name says. (b) bites by a thrown error.
- **H-4 (c):** see L-8 c.

## Questions for the coordinator

- **A. L-2, focus after an answer or refusal of a hide when the person has moved on.**
  - (a) Move the focus to the "Files" heading only when it is lost (on the body), for both the success and the refusal, with a test.
  - (b) Keep it as it is, since the rulings asked for the heading.
  - (c) Change only the refusal path.
  - Recommend (a): it keeps the ruled behaviour for the person who used the menu, and never takes the focus out of a field.
- **B. L-1, where to close the menu.**
  - (a) In `showFile`, so that every record shown closes it.
  - (b) Only in the follow-up poll's `.then`.
  - (c) Clear `lineMenu` whenever the shown record no longer draws its line.
  - Recommend (a): it is one line and covers every present and future reader. The user-started callers close the menu first anyway.
- **C. L-5 (the fixer's question i).**
  - (a) When a read closes a menu that holds the focus, give the focus back as Escape does.
  - (b) Leave it.
  - Recommend (a) if L-1 is mended with (a), since the same place can do both. Otherwise (b): it is Minor.
- **D. L-3 and L-4.** These are tests only: one in-between assertion in H-1 (2), and a refusal and failure round in H-1 (3). Recommend they go into the same fix round.
- **E. L-7 (an older re-read overwrites a newer record).**
  - (a) Leave it for a general ordering of the panel's reads and changes, outside FR-846.
  - (b) Mend it here.
  - Recommend (a): it is older than this branch and shared with save and recheck.
