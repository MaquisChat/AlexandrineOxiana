# Second fix report: FR-846 B and C ("Hide from this list"), task R29-H

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-846-hide`.
- At the start, HEAD was 465ff0f, the branch was fr-846-hide and `status --short` was empty, as the brief requires.
- At the end, HEAD is **881131a**: three commits on 465ff0f. Nothing was pushed and nothing was stashed.
- Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`:
  - runs: `H-fix2-1.log` to `H-fix2-13.log`;
  - mutation runs: `H-fix2-m<name>.log`, with `H-fix2-m<name>.old` and `.new` for each;
  - the runner: `H-fix2-mut.py`. It applies one exact replacement, runs the file and restores it with `git checkout`.
- I created no other files there and removed none. I did not touch the H-rev-, H-fix- or H-look- files.

## Ruled points

| Point | State | Commit |
|---|---|---|
| M1 | Done | f55b781 |
| M2 | Done | f55b781 |
| M3 | Done (the second look's probe P2a is now a test) | f55b781 |
| M4 | Done | f55b781 |
| F1 | Done | 8c5c712 |
| F2 (a) | Done. The existing tests pass, and one test was added for a network failure | 8c5c712 |
| F2 (b), (c), (d), (e) | Done | 8c5c712 |
| T1 | Done | 881131a |
| T2 | Done | 881131a |
| T3 | Done | 881131a |
| L-8 (c), (d) | Nothing done, as ruled | |
| L-7 | Not taken, as ruled. Nothing changed | |

Bounds:
- Product changes are only in `packages/ui/src/screens/SourceDetail.tsx` (+110 and -46 lines over the three commits, with comments).
- Test changes are only in `SourceDetail.test.tsx`.
- No CSS changed, and nothing changed in packages/core, packages/library, packages/shared or apps/.
- No word that a person sees or a screen reader speaks was added or changed. The only new attribute is the menu's `id`, which is not spoken. It is built from `useId`.
- No AI model name appears in the files. The commit messages carry only the two trailers.

## Rule M (f55b781): the menu belongs to one drawn line

**What changed in the product:**
- **One predicate.** A new module function, `isListedDestroyedLine(asset)`, returns true when the file is in the record, is destroyed and is not hidden. The list uses it in two places: to attach the right click (`onContextMenu`) and to draw the menu. The M1 check uses the same function, so the two cannot drift apart.
- **One place (M1).** `showFile` now ends with `menuFollowsRecord(f)`. Every path that shows a record already calls `showFile`: the read effect, the "Try again" follow-up's reads, and the answers of save, re-check, confirm, a hide and List again. A path added later that shows a record through `showFile` gets the check too.
  - `menuFollowsRecord` reads the open menu from a ref, `lineMenuNow`. `putLineMenu` sets the ref and the state together, and every call that used to be `setLineMenu` now goes through `putLineMenu`.
  - If the menu's file is still drawn as a destroyed, listed line, the function does nothing (M2). Otherwise it clears the menu at once.
  - Why a ref and a synchronous check, rather than an effect on `file`: an effect sees only the last record of a batch. Two answers settled in the same batch, first "hidden" and then "listed again", would never show the effect the hidden state. The menu would then survive and come back, which M3 forbids. The ref also avoids the stale `lineMenu` that an async callback would carry from an older render.
- **M2.** The read effect's `.then` no longer calls `setLineMenu(undefined)`. The change-of-source branch still clears the menu, "as now". A record that still draws the line keeps the same `<li key>`, so React keeps the same menu element. Its mount effect does not run again, so the focus is not taken again either.
- **M3.** It follows from M1: once cleared, `lineMenu` stays undefined until a new right click.
- **M4, two module helpers:**
  - `focusIsLost()`: no active element, the body, an element no longer in the page, or one that matches `:disabled`.
  - `giveFocusBack(back, heading)`: focus `back` if it can take the focus (not null, not the body, still in the page, not disabled), and check that it did. Otherwise focus the heading.
  - `closeLineMenu` (Escape, Tab, a press outside) now calls `giveFocusBack` instead of `back?.focus()`.
  - When M1 closes a menu that holds the focus (checked with `document.getElementById(menuId).contains(activeElement)` before the redraw), it records `back` in a ref, `afterDraw.menuBack`, and moves a counter, `drawn`, in the same update. An effect on `drawn` then runs after the commit and, if the focus is lost, calls `giveFocusBack`.
  - Why after the commit: whether `back` is still in the page or still disabled is known only once the record is drawn. The List again button, for example, leaves the page with the last hidden line.

**Tests (written first):**
- The H-2 re-read test was rewritten to M2: "R29-H M2: a re-read the person did not start (refreshKey) that still draws the line leaves the menu open: the same element, the focus still on its item". It asserts that the menu is the same node, that it is still in the page, and that the focus is still on its item.
- "R29-H M1 to M4: the 'Try again' follow-up's reads …". This is the second look's probe P2a as a test, with Recheck focused before the right click:
  - two follow-up reads that still draw the line: the menu is the same node and the focus stays on its item (M2);
  - the line is hidden elsewhere and the next follow-up read shows it hidden (M1);
  - List again here, then one more follow-up read: there is no menu, and no menu element has the focus (M3);
  - the focus at the moment of closing was on Recheck (M4).
- "R29-H M4: … opened when no element had the focus: the focus goes to the Files heading". A read closes the menu, and the remembered element is the body.
- "R29-H M4: … (its file no longer in the record) … the element it would give the focus back to has left the page". The remembered element is List again, which leaves the page in the same record.
- "R29-H M4: Escape / Tab / a press outside closes a menu opened while List again is out (its button disabled) …". These are three tests from the second look's probe P2d.
- The tests in which the line is hidden elsewhere and later listed again ("H-2: a line whose menu was open, then hidden … shows no menu") and the change-of-source test were kept and pass.

**First failures** (`H-fix2-1.log`: 7 failed, 71 passed, 12.0 s):
- M2 re-read: `Unable to find an accessible element with the role "menu"`.
- P2a test: `expected <div role="menu" …> to be null`. The menu came back by itself after List again, so the probe fails at 465ff0f, as ruled.
- Both M4 read tests: `expected <body> to be <h3 class="ao-pane-subtitle">`.
- Escape, Tab and a press outside: the same message, `<body>` instead of the heading.
- The same seven tests fail again with the product file of 465ff0f checked out (`H-fix2-6.log`).

**A slip I fixed before the commit.** The first build (`H-fix2-2.log`: 1 failed) let the body count as a remembered element that could take the focus, so the focus stayed on the body. `giveFocusBack` now treats the body as "none". After that fix: 78 of 78 passed (`H-fix2-3.log`, 10.2 s).

**Fails again without the mend** (each applied alone to the committed state, then restored with `git checkout`):

| Mutation | Result |
|---|---|
| mM1: `menuFollowsRecord(f)` removed from `showFile` | 4 failed: P2a test, both M4 read tests, and the kept H-2 hidden-then-listed test (`expected <div …-file-menu> to be null` / `<body> to be <h3>`) |
| mM2: close on every record (predicate ignored) | 2 failed: M2 re-read and P2a (`Unable to find … role "menu"`) |
| mM4a: `closeLineMenu` back to `back?.focus()` | 3 failed: Escape, Tab, press outside (`<body> to be <h3>`) |
| mM4b: hand-back after the redraw removed | 3 failed: P2a (`<body> to be <button>`, Recheck) and both M4 read tests |

## Rule F (8c5c712): the focus is moved only when it is lost

**What changed in the product:**
- `changeLines` lost its `refusedToHeading` parameter. After the generation check, both the answer path and the `catch` path call `headingIfLost()`, which sets `afterDraw.headingIfLost` and moves `drawn` in the same update.
- The effect on `drawn` (shared with M4) handles the M4 hand-back first. If `focusIsLost()` still holds after that, it focuses the "Files" heading.
- The check runs after the commit for that end. In that same update, `finally` re-enables the controls, the menu's item has gone, and the List again button has left if no hidden line remains.
- An older request's end returns before `headingIfLost()`, so it moves nothing.
- `hideLine` no longer passes `true`. The doc comment of `changeLines` was rewritten.
- Why this mechanism: the brief's own suggestion, a counter set at the end plus an effect that reads `document.activeElement` after the commit. It uses the same "lost" test as M4, so the two rules cannot disagree about what "lost" means.

**Tests:**

| Point | Test | At 465ff0f |
|---|---|---|
| (a) | The existing Enter, Space, click and refusal tests (focus on the heading) | Pass, and still pass |
| (a) | New: "a hide asked through the menu that fails on the network …: the focus is on the Files heading" | Passes |
| (b) | Three tests: the answer, the refusal (409) and a network failure, with the person in the Title field | **Fail** |
| (c) | Two tests: List again refused (409) or failed keeps the focus on its button | Pass (they must fail under L5, see below) |
| (d) | Nothing touched: the existing "List again sends one request … the focus is on the Files heading" test | Passes |
| (d) | New: List again answered, its button gone, the person in the Title field: the focus stays there | **Fails** |
| (e) | New: a menu opened while List again is out stays the same element and keeps the focus at the answer. Escape then puts the focus on the heading, because List again has left the page | **Fails** |

**First failures** at the M commit (`H-fix2-5.log`: 5 failed, 81 passed, 10.7 s), and the same five with the 465ff0f product file (`H-fix2-6.log`):
- (b) answer, refusal and failure, and (d) Title: `expected <h3 class="ao-pane-subtitle"> to be <input id="…-title">`.
- (e): `expected <h3 …> to be <div …-file-menu>`.

**After the mend:** 86 of 86 passed (`H-fix2-7.log`, 11.4 s). The typecheck exits 0 (`H-fix2-8.log`).

**Fails again without the mend:**

| Mutation | Result |
|---|---|
| mF1: the answer path focuses the heading unconditionally | (b) answer, (d) and (e) fail |
| mF2: the `catch` path focuses the heading unconditionally | (b) refusal and failure, and both (c) tests, fail |
| mF3: the "lost" test removed from the effect | all of (b), (c), (d) and (e) fail (7 tests) |
| mF4: the heading is never focused at the end | Enter, Space, the click/List again test, the refusal test and the new network-failure test fail (`<body> to be <h3>`) |

## T1 to T3 (881131a, tests only)

- **T1.** In H-1 (2), after the re-read's answer has settled and been drawn, and before `a.open()`, the test asserts that the hide is not yet answered and that List again is still disabled.
- **T2.** Three tests: an older hide's refusal (409), network failure or lock (423) arrives while the newer source's List again is out, with its button focused and disabled. Each asserts:
  - no alert;
  - no extra read, counted both at the call in the panel and at the service;
  - no call of `onLocked`;
  - `document.activeElement` unchanged;
  - the List again button is the same node and still disabled.
  
  B's own answer then lists its lines.
- **T3.** The stand-in client (`countedApi`) wraps `sources.get`, `hideRow` and `showRows` and counts calls and settled promises. `settledTo` waits with `waitFor` for the count, then for one more turn inside `act` (a zero-delay timer, not a fixed sleep).
  - The 50 ms waits in H-1 (3) and in both H-2 tests are replaced by it.
  - None of my tests has a fixed sleep. The remaining `setTimeout` waits in the file are in older blocks outside the brief (verification, pictures, background work).
- `serveMany` gained `opts.base` (used by P2a) and `opts.ends` (refuse, net or lock for a source).
- All 89 tests passed (`H-fix2-9.log`, 10.6 s). The typecheck exits 0 (`H-fix2-10.log`).

## The second look's mutations, on the committed state

The texts changed, so each mutation was applied in the form that does the same thing in the new code.

| # | Applied as | Caught by (test, assertion) |
|---|---|---|
| L2 | `setRowsBusy(false)` on every run of the read effect | "H-1 (2) …" (T1), line 1237: `expect(listAgainOf(region).disabled).toBe(true)`, giving "expected false to be true". 1 failed |
| L5 | the `catch` path focuses the heading unconditionally (List again too) | Both "R29-H F2 (c)" tests, line 1545: `expect(document.activeElement).toBe(again)`, giving "expected <h3> to be <button>". Also F2 (b) refusal and failure, line 1525. 4 failed |
| L7 | `headingIfLost()` moved before the generation check in `catch` | All three "R29-H T2" tests, line 1314: `expect(document.activeElement).toBe(focused)`, giving "expected <h3> to be <button disabled>". 3 failed |
| L10 | the generation check in `catch` removed | All three "R29-H T2" tests, line 1310: `expect(within(region).queryByRole("alert")).toBeNull()`, giving "expected <p role="alert"> to be null". 3 failed |

The first try of L10 was refused by the runner because its text occurs twice (save's `catch` has the same lines). The runner restored the file. I made the text unique by including the `setReloads` line and ran it again.

## Runs

| Log | What | Result | Duration |
|---|---|---|---|
| H-fix2-1 | SourceDetail, M tests first | 7 failed, 71 passed | 12.0 s |
| H-fix2-2 | after the M mend (body slip) | 1 failed, 77 passed | 10.4 s |
| H-fix2-3 | after the fix | 78 passed | 10.2 s |
| H-fix2-4 | typecheck packages/ui (`tsc -p tsconfig.json`) | exit 0 | |
| H-fix2-mM1, mM2, mM4a, mM4b | M fail-again | 4, 2, 3, 3 failed | about 10 s each |
| H-fix2-5 | F tests first, at f55b781 | 5 failed, 81 passed | 10.7 s |
| H-fix2-6 | all new tests with the 465ff0f product file | 12 failed, 74 passed | 11.0 s |
| H-fix2-7 | after the F mend | 86 passed | 11.4 s |
| H-fix2-8 | typecheck | exit 0 | |
| H-fix2-mF1 to mF4 | F fail-again | 3, 4, 7, 5 failed | about 10 s each |
| H-fix2-9 | with T1 to T3 | 89 passed | 10.6 s |
| H-fix2-10 | typecheck | exit 0 | |
| H-fix2-mL2, mL5, mL7, mL10 | the second look's mutations | 1, 4, 3, 3 failed | about 10 s each |
| H-fix2-11 | SourceDetail.firstReads.test.tsx | 10 passed | 7.5 s |
| H-fix2-12 | src/reachability.test.tsx (the only SourceDetail-named file besides first reads is the main one; reachability sits in src/) | 3 passed | 6.5 s |
| H-fix2-13 | whole packages/ui `src`, one command | 145 files, 3421 tests passed | 325 s |

- 3421 is the first fixer's 3404 plus the 17 tests added here: SourceDetail went from 72 to 89.
- No test failed by a time-out, and no run was repeated.
- Some runs print MSW "unhandled request … watch-origin" lines. They come from older tests in the file and were there before.

## Outside the bounds

Nothing outside the bounds was found or changed.

## What I am not sure of

1. **A disabled button holding the focus in a real browser.**
   - jsdom keeps the focus on List again while it is disabled during its request, and the button is enabled again in the same update as the end. So F2 (c) holds: the focus stays on the button.
   - Recent Chromium applies the HTML "focus fixup" rule: when a focused control becomes disabled, the focus falls to the body. If the app's web view does that, the focus is already on the body at the end of a refused List again. F1 then counts it as lost and puts it on the "Files" heading, not on the button. That is never the body, but it is not "kept on its button".
   - I did not build around this. F1 names the heading as the only target.
   - If the coordinator wants the button back in that case, it needs a ruling: for example, remember the element that had the focus when the request started and give the focus back to it if it can take the focus.
2. **The focus can still reach the page's body in these cases:**
   - **(a) Between a hide's click and its answer.** The menu's item has gone, so the focus is on the body until the answer puts it on the heading. This is as before, and the rules do not cover that interval.
   - **(b) On a change of source while the menu holds the focus.** The whole file section, the heading included, is unmounted, so there is nowhere in the panel to put it. This is "as now". M4 lists Escape, Tab, a press outside and M1, not the change of source.
   - **(c) The F1 check runs once, at the redraw for the request's end.** Suppose a refused List again keeps its button, and then the re-read caused by the refusal shows no hidden line (listed again elsewhere in the meantime). The button leaves on that later read, and the focus falls to the body. The same happens to any control a read removes. This is outside M4, because no menu is involved, and outside F1, because it is not the request's own end.
   - **(d) A record closes a menu that does not hold the focus.** The menu closes and the focus is not moved, which is what M4's "while the focus is inside it" says. Nothing goes to the body in that case.
3. **No field loses the focus.** Neither the M4 hand-back nor the F1 move runs unless `focusIsLost()` is true after the commit. A field the person is in is never "lost", so its focus is never taken. The one exception is a field that becomes disabled: Save's form fields are not disabled while it saves.
4. **The "one more turn" in T3** is one zero-delay timer inside `act`, after the stand-in client's promise has settled. Under jsdom, React's scheduled render runs within that turn, and `act` flushes what is left. All runs were stable, but it rests on React's scheduler rather than on a DOM signal.
5. **The M1 check finds the menu element by its `id`** (`${useId}-file-menu`) to know whether the menu holds the focus. The id is not spoken. It is the only attribute added.

## Final git state

`git status --short`: empty.

`git log --oneline -8`:
```
881131a FR-846 C tests (R29-H T1 to T3): the busy mark during a re-read, older ends, no fixed waits
8c5c712 FR-846 C fix (R29-H rule F): the focus is moved only when it is lost
f55b781 FR-846 C fix (R29-H rule M): the line menu belongs to one drawn line
465ff0f FR-846 tests (R29-H H-4): List again's limit, the file id's encoding, double presses, a transcript's line
2d567de FR-846 C fix (R29-H H-3): after a refused hide the focus goes to the Files heading
4ace6b3 FR-846 C fix (R29-H H-2): a file line's menu closes when a new record is shown or the source changes
0816b08 FR-846 C fix (R29-H H-1): the busy mark of a hide or List again belongs to its own source
df9b5fd FR-846 C: right click on a destroyed file's line to hide it; List again under the list
```
