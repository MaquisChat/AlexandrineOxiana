# Fix report: FR-846 B and C ("Hide from this list"), task R29-H

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-846-hide`.
- At the start, HEAD was df9b5fd and `status --short` was empty, as the brief requires.
- At the end, HEAD is **465ff0f**: four commits on df9b5fd. Nothing was pushed and nothing was stashed.
- Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`, files `H-fix-1.log` to `H-fix-24.log`. I created no other files there.

## Ruled points

| Point | State | Commit |
|---|---|---|
| H-1 (1), (2), (3) | Done (one line of product code). (2) already held on df9b5fd, see below | 0816b08 |
| H-2 | Done (two lines of product code) | 4ace6b3 |
| H-3 (a) | Done (three lines of product code) | 2d567de |
| H-4 (a) to (d) | Done, tests only | 465ff0f |
| H-5 | Not taken, as ruled. Nothing changed | |
| Questions B and C | (a) both. "List again" stays limited to destroyed files and is now pinned by H-4 (a). C is covered by H-3 | |
| M2, M8, M10, M16, M17, M20, M26, M38, M39, M47 | Left as they are. My H-1 change does not make the `changeLines` guard the only thing that stops a double press, so no test was added for M38 or M47 | |

All product changes are in `packages/ui/src/screens/SourceDetail.tsx`. Its CSS file was not touched. No word that a person sees or a screen reader speaks was added or changed.

## H-1: the busy mark belongs to one request

**What changed.** In the read effect's source-change branch, `setRowsBusy(false)` was added next to `setRechecking(false)`, with a one-line comment. `changeLines` already:
- drops an older request's answer when `g !== gen.current`;
- clears the mark in `finally` only when `g === gen.current`.

The generation therefore works as the request's token:
- A source change moves the generation on and now also resets the mark, so the new source is free. This gives (1).
- An older request's end matches neither check, so it clears nothing and shows nothing. This gives (3).
- A re-read of the same source does not move the generation, so the hide's own end clears the mark. This gives (2).

No other action of the panel changed.

**Tests** (in `SourceDetail.test.tsx`, block "hiding a destroyed file's line (FR-846 C)", with the helpers `gate` and `serveMany`):
- **"H-1 (1) … while a hide is still out …"** and **"H-1 (1) … while List again is still out …"**: these are the reviewer's probe U1, made stricter.
  - The check happens while source 1's change is still held (`answered` is 0).
  - Source 2's "List again" and menu item must not be disabled.
  - A hide on source 2 must be sent and its line must leave.
- **"H-1 (2) …"**: the same source is read again (`refreshKey` 0 to 1) while a hide is held. The mark must be cleared when the answer arrives, and again in a second round when a refusal (409) arrives.
- **"H-1 (3) …"**:
  - Source 1's hide is held, the panel shows source 2, and a hide is asked on source 2 (also held).
  - Source 1's answer then arrives. Source 2's "List again" must still be disabled, and its lines and count must still be its own: two.m4a is shown, one.m4a is not, and the count reads "1 destroyed file is not listed.".
  - After source 2's own answer, "List again" is enabled and the count reads "2 destroyed files are not listed.".

**First failures** (`H-fix-1.log`, 3 failed, 64 passed):
- Both H-1 (1) tests: `expected true to be false` at the check that "List again" is not disabled.
- H-1 (3): `expected [ 's1/g1' ] to deeply equal [ 's1/g1', 's2/g2' ]`. Source 2's menu item was disabled, so no hide was sent.
- **H-1 (2) did not fail.** df9b5fd already held it: a re-read of the same source does not move `gen`, so the hide's own `finally` clears the mark. The test was written first, as ruled, but it could not be seen to fail on that code. To show that it bites, I ran it under a mutation that moves the generation on for every read (`gen.current++` moved out of the source-change `if`). It then failed with `expected true to be false` (`H-fix-5.log`).

**After the change:** 67 of 67 passed (`H-fix-2.log`).

**Fails again without the change:** with the added line taken out, the same 3 tests fail with the same messages (`H-fix-3.log`). The line was then restored.

**Further check on (3):** clearing the mark in `finally` whatever the generation (the reviewer's option (b)) fails H-1 (3) with `expected false to be true` (`H-fix-4.log`). The code was then restored.

## H-2: the open menu does not outlive its record

**What changed** (two lines, each a `setLineMenu(undefined)`):
- in the read effect's `.then`, just before `showFile`, so the menu closes when a record from a new read is shown;
- in the source-change branch, so it closes when the source changes.

**Tests:**
- **"H-2: the open menu is closed when the panel reads its record again (refreshKey)"**: this is probe U3 as a test.
- **"H-2: the open menu is closed when the source changes, and does not open on the next source's file of the same id"**: source 2 has a file with the same id, g1.
- **"H-2: a line whose menu was open, then hidden (seen on a new read) and listed again, shows no menu"**.

**First failures** (`H-fix-6.log`, 3 failed, 67 passed): all three failed with `expected <div role="menu" …> to be null`.

**After the change:** 70 of 70 passed (`H-fix-7.log`).

**Fails again without the change:**
- Without the `.then` line, the re-read test and the hidden-then-listed-again test fail with the same message (`H-fix-8.log`).
- Without the source-change line, all three tests still pass (`H-fix-9.log`). The `.then` line clears the menu in the same batch in which the new source's record is shown. Before that, the lines are not drawn at all, because `setFile(undefined)` runs on a source change. So this line cannot be seen on its own, much like an equivalent mutation. I kept it because the ruling names the source change explicitly.

Both lines were restored, and the whole file then passed 70 of 70 (`H-fix-10.log`).

## H-3: focus after a refused hide

**What changed:**
- `changeLines` takes a second parameter, `refusedToHeading = false`.
- In its `catch`, after the generation check, the line `if (refusedToHeading) filesHeading.current?.focus();` was added.
- `hideLine` passes `true`.
- The doc comment on `changeLines` was updated to describe the parameter.

A refused "List again" keeps the focus on its own button, which is still on screen. That is unchanged.

**Test:** the existing refusal test is now named "… the focus goes to the Files heading (R29-H H-3)". It ends with `expect(document.activeElement).toBe(heading)`.

**First failure** (`H-fix-11.log`, 1 failed, 69 passed): `expected <body>…</body> to be <h3 class="ao-pane-subtitle" …>`.

**After the change:** 70 of 70 passed (`H-fix-12.log`).

**Fails again without the change:** with the focus line taken out, the test fails with the same message (`H-fix-13.log`). After restoring the line, 70 of 70 passed (`H-fix-14.log`).

## H-4: tests only

**(a)** In `packages/library/src/repo/sources-hide-row.test.ts`: "clears the field only on files that are destroyed: a live file's record that holds it (hand-edited) keeps it".
- The test hides a destroyed file, hand-edits the field onto the live file's `source.json`, reopens the library and runs "List again".
- The destroyed file's field is cleared. The live file keeps its field, both in the answer and on disk.
- It passes on the code (`H-fix-15.log`: 19 of 19).
- Under M14 it fails with `expected undefined to be '2026-12-08T09:00:00.000Z'` (`H-fix-16.log`). `sources.ts` was then restored with `git checkout`.

**(b)** In `packages/ui/src/api/library.test.ts`: "the file's id is encoded as one segment of the address, even when it holds a slash".
- The id `a/3` must reach `/assets/a%2F3/hide-row`, and the route must see the parameter as `a/3`.
- It passes on the code (`H-fix-17.log`: 12 of 12).
- Under M27 it fails with "The library service could not be reached." (`H-fix-18.log`): no handler matches the request, so the test client reports the service as unreachable. `library.ts` was then restored.

**(c)** "H-4 (c): two fast presses of the menu item send one hide; two fast presses of List again send one request".
- Each pair of presses is two synchronous `fireEvent.click` calls while the request is held at a gate.
- As an extra check, I removed both guards together: `rowsBusy` in `changeLines` (M38) and `rowsBusy` in the button's `disabled`. The List again half then failed with `expected [ 's1', 's1' ] to deeply equal [ 's1' ]` (`H-fix-20.log`). The file was restored.
- Either guard alone is enough to stop the second press. This matches the review's reading of M38 and M47.

**(d)** "H-4 (d): hiding a destroyed original leaves its transcript's line and the link to the transcript as they were". After the original is hidden:
- the transcript's line text is unchanged;
- the "Open the transcript" link and its `href` are unchanged;
- the count reads "1 destroyed file is not listed.".

Run of the file with (c) and (d) added: 72 of 72 passed (`H-fix-19.log`).

## Runs

| Log | What | Result | Duration |
|---|---|---|---|
| H-fix-1 | SourceDetail, H-1 tests first | 3 failed, 64 passed | 13.5 s |
| H-fix-2 | after H-1 | 67 passed | 10.4 s |
| H-fix-3 | H-1 change taken out (-t H-1) | 3 failed, 1 passed | |
| H-fix-4 | `finally` clears whatever the generation | H-1 (3) failed | |
| H-fix-5 | generation moved on every read | H-1 (2) failed | |
| H-fix-6 | H-2 tests first | 3 failed, 67 passed | 14.3 s |
| H-fix-7 | after H-2 | 70 passed | 10.1 s |
| H-fix-8 | H-2 `.then` line taken out | 2 failed, 1 passed | |
| H-fix-9 | H-2 source-change line taken out | 3 passed (see H-2) | |
| H-fix-10 | restored | 70 passed | 9.5 s |
| H-fix-11 | H-3 assertion first | 1 failed, 69 passed | 11.5 s |
| H-fix-12 | after H-3 | 70 passed | 10.3 s |
| H-fix-13 | H-3 line taken out | 1 failed | |
| H-fix-14 | restored | 70 passed | 10.4 s |
| H-fix-15 | library sources-hide-row with H-4 (a) | 19 passed | 6.7 s |
| H-fix-16 | the same under M14 | 1 failed, 18 passed | 6.7 s |
| H-fix-17 | ui api/library.test with H-4 (b) | 12 passed | 1.5 s |
| H-fix-18 | the same under M27 | 1 failed, 11 passed | 1.6 s |
| H-fix-19 | SourceDetail with H-4 (c) and (d) | 72 passed | 9.9 s |
| H-fix-20 | both busy guards removed (-t H-4) | H-4 (c) failed | |
| H-fix-21 | `pnpm run typecheck` in packages/ui (tsc -p; covers the tests) | exit 0 | |
| H-fix-22 | `pnpm run typecheck` in packages/library | exit 0 | |
| H-fix-23 | whole packages/ui `src` folder, one command | 145 files, 3404 tests passed | 359 s |
| H-fix-24 | library sources-hide-row.test.ts, final | 19 passed | 7.6 s |

No test failed only by a time-out, and no run needed repeating. A few runs printed MSW "unhandled request … watch-origin" lines. They come from older tests in SourceDetail.test.tsx and were already there.

## Outside the bounds

Nothing outside the bounds was found or changed. M14 and M27 were applied to `packages/library/src/repo/sources.ts` and `packages/ui/src/api/library.ts` only for the mutation runs, and each file was restored with `git checkout` straight away. Neither file is in the final diff (`git diff --stat df9b5fd..HEAD` lists only the two test files, `library.test.ts` and `SourceDetail.tsx`).

## What I am not sure of

- **H-1 (2) was not seen to fail first.** df9b5fd already held it, so the test guards against a later change rather than a fault that existed. Its bite is shown by a mutation instead (`H-fix-5.log`).
- **H-2's source-change line cannot be seen on its own.** It stays in as the ruling asks, but no test catches its removal.
- **Focus when the menu is closed by a re-read (H-2).** If the menu had the focus at that moment, the focus goes to the document body. The ruling only asks for the menu to close, so I did not move the focus anywhere. In practice a click on the title closes the menu first, through the existing outside-press handling. Only a re-read that the person did not start (`refreshKey`, a watched-folder reload) can leave the focus on the body.
- **Timing in the tests.** H-1 (3) and the H-2 tests wait a fixed 50 ms after an answer before checking that nothing changed. This is enough under jsdom and MSW here, but it is a fixed wait, not an event.

## Final git state

`git status --short`: empty.

`git log --oneline -6`:
```
465ff0f FR-846 tests (R29-H H-4): List again's limit, the file id's encoding, double presses, a transcript's line
2d567de FR-846 C fix (R29-H H-3): after a refused hide the focus goes to the Files heading
4ace6b3 FR-846 C fix (R29-H H-2): a file line's menu closes when a new record is shown or the source changes
0816b08 FR-846 C fix (R29-H H-1): the busy mark of a hide or List again belongs to its own source
df9b5fd FR-846 C: right click on a destroyed file's line to hide it; List again under the list
8fc7548 FR-846 B: service routes and client methods to hide a destroyed file's line and list it again
```
