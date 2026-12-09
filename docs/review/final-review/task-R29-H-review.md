# Review: FR-846 parts B and C ("Hide from this list"), task R29-H

**Verdict: NOT READY.** One product fault in the screen (H-1, Important): if a person opens another source while a hide or "List again" is still being answered, that next source's "Hide from this list" item and "List again" button stay disabled until the panel is closed. The library, service and audit side held under every attack I made: no file that still exists could be hidden, no record or field was lost, and no destroyed data got into a backup.

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`, branch `fr-846-hide`. At the start HEAD was df9b5fd and `status --short` was empty. At the end HEAD is still df9b5fd and `status --short` is empty: every probe file is removed and every mutated file is restored.
Logs and probe sources are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/`:
- logs `H-rev-1.log` to `H-rev-7.log` and `H-rev-m1.log` to `H-rev-m47.log`;
- probe sources `H-rev-probe-library.test.ts.txt`, `H-rev-probe-core.test.ts.txt`, `H-rev-probe-routes.test.ts.txt` and `H-rev-probe-screen.test.tsx.txt`;
- the mutation runner `H-rev-mut.py` and the mutation list `H-rev-mutspec.py` / `H-rev-mutations.json`.

## Rulings

| Ruling | State | Notes |
|---|---|---|
| 1. One governed, audited, crash-safe change to one file's record, without a re-index | Done | `hideAssetRow` (sources.ts) does these, in order: `assertWritable`, `assertUnlocked`, `runMutation`, a fresh read inside the change, `writeSourceFile`, `tx.entity`, `tx.record`. It has no `tx.index` (M12 is caught). The crash tests and my probe in an encrypted project roll it back. |
| 2. Field `hiddenFromListAt: Timestamp.optional()` in the core model | Done | M46 (a plain string instead of a time) is caught. |
| 3. Refuse unless the file is in that source and destroyed; refuse when locked or read-only; a second hide is a success with no audit entry; refusals audited as in the model | Done | A policy deny is audited with op `asset.hide-row`. A not-found or not-destroyed refusal is not audited, which matches `relinkLinkedAsset`, the model. Probes: the record, audit and change-log bytes are identical after every refusal, including another project, path-like ids and an empty id. |
| 4. "List again" is one change that clears the field on every hidden destroyed file | Done | Nothing hidden: nothing written, nothing audited. The destroyed-only limit has no test (M14, finding H-4). |
| 5. Op names `asset.hide-row` and `asset.show-row`; nothing in `PLAIN_OPS` | Done | |
| 6. The same `storeRequest`; the probe | Done | I checked the builder's probe against `engine.ts` `store()` and `mutate.ts` `decide`/`enforceConditions`. A store request reads only `identifiable`, `hasLocation` (false here) and `legalBasis`. The only rule that can refuse it is `requireLegalBasis` switched on after an identifiable source was stored without a basis, or the GDPR profile added in the same situation. The person then reads the existing policy sentences. The new-project default is `requireLegalBasis: true` (schema.ts:239). I agree with the builder's verdict. |
| 7. The screen | Done, with faults | The menu, its name through `aria-labelledby` and the file name's `UserText`, Enter, Space, Escape, a press outside, read-only disabled, focus to the "Files" heading and no key on the row are all built as ruled. Done differently: Tab also closes the menu, and a press on a control outside the menu leaves the focus on that control (both said in the report). Faults: H-1 (busy state is not reset when the source changes), H-2 (the menu stays open across a re-read), H-3 (focus lost after a refusal). |
| 8. Readers of the record keep working | Done | Pinned by the builder's tests. My probes add these cases, all passing: a hide on its own just before a backup's commit keeps the backup, with no raw bytes in it. A later re-index of the source still hands the index `status: "destroyed"`. A hide and a destruction at once both land. A hide and a destruction of the same file at once never hide a live file. A hide and "List again" at once: each audited once, nothing torn. A hide during a lock: refused or done whole. |
| 9. No index schema migration | Done | |
| Clarification: a line is left out only when its record is BOTH destroyed AND holds the field | Done | `isHiddenLine`. M29 (hiding on the field alone) is caught. |

## New words a person can see or hear (diff of packages/ui and packages/shared; packages/shared is unchanged)

| Where | Text | Owner's words? |
|---|---|---|
| SourceDetail.tsx `FileLineMenu` item | `Hide from this list` | Yes, character for character |
| SourceDetail.tsx `notListedWords` | `1 destroyed file is not listed.` | Yes |
| SourceDetail.tsx `notListedWords` | `${n} destroyed files are not listed.` | Yes |
| SourceDetail.tsx count line button | `List again` | Yes |
| The menu's accessible name | the file's name, through `aria-labelledby` | Not a new word |
| The service's 409 | `Something changed in the meantime.` | Already the screen's CONFLICT lead; `errorText` says it once |
| Fallback | `The change could not be saved.` | Already in the panel |
| 404 for a made-up asset id | `Asset <id> not found` | An existing library sentence, reachable only in a race; see H-5 |

No other new visible or spoken word. The `<h3>` "Files" gains `tabIndex=-1`, which adds no speech.

## Findings

**H-1 (Important, needs product code).** The panel's busy state for these changes (`rowsBusy`) is never reset when the panel switches to another source while a hide or "List again" is still out.
- Why it sticks: `changeLines` clears it in `finally` only when `g === gen.current`. The source-change branch of the read effect (SourceDetail.tsx ~339-349) resets `rechecking` and the other states but not `rowsBusy`.
- What a person sees: in the Library screen the panel is not remounted per source (Library.tsx:1391 has no `key`). After a person right-clicks "Hide from this list" and opens another source before the answer, every later source shows "List again" disabled and the menu item disabled, until the panel is closed. `changeLines` also returns early for every later click.
- Evidence: probe U1 in `H-rev-probe-screen.test.tsx.txt`, log `H-rev-7.log`: `PROBE U1 listAgainDisabled=true itemDisabled=true`, assertion "expected true to be false".
- Fix: reset `rowsBusy` (and `lineMenu`, see H-2) in the source-change branch, as `setRechecking(false)` does; or clear it in `finally` whatever the generation, as `save` does. Add a test that opens another source during a held hide.

**H-2 (Minor, needs product code).** The open menu (`lineMenu`) is not closed when the panel reads its record again (title click, `refreshKey`, after a refusal) or when the source changes.
- Probe U3 (`H-rev-7.log`: `menuAfterReread=open`).
- Consequence: the menu survives a re-read. Also, if a line whose menu was open is hidden elsewhere and later listed again, the menu reopens by itself and takes the focus.
- Fix: clear `lineMenu` when a new record is shown for a new read and when the source changes; add a test.

**H-3 (Minor, needs product code).** After a hide is refused, the focus is lost to the document body.
- Cause: `hideLine` unmounts the focused menu item and gives the focus to nothing; only success moves it to the heading.
- Probe U6 (`H-rev-7.log`: `focus=BODY`).
- A keyboard or screen-reader user after a refusal starts again from the top of the page. The alert is announced.
- Fix: on refusal, move the focus to the "Files" heading (or to where it was before the right click); add the assertion to the refusal test.

**H-4 (Minor, tests only).** Guards and details with no test:
- (a) "List again" clears only destroyed files: M14 (clearing a stray field on a live file too) is not caught. This is harmless in effect, but it is a ruled limit.
- (b) The client's `seg(aid)` encoding: M27 is not caught. The test id "a 3" is encoded by fetch anyway. Use an id with "/" in the test.
- (c) No test for a double press. Probe U2 shows that one request is sent; it is held by the `disabled` state, and the `rowsBusy` guard is redundant (M38 is not caught even by my probe).
- (d) No screen-level F11 test that a transcript's line is unchanged after its original is hidden. The library test pins the record only.

**H-5 (Minor, product, optional).** A hide for an id the source does not have answers 404 with the library's sentence `Asset <id> not found`, which echoes the caller's text (for example "Asset ../../x not found"; the service scrubs absolute paths to "<path>").
- From the screen this is reachable only in a race, if the file left the source after the read.
- It is an existing pattern (relink, annotations, content), so it is not new text.
- Optional fix: map a missing asset on this route to the 409 conflict sentence. Not required by the rulings.

## Attacks that held (probes, all passing)

- (1) Refused hides write nothing: another project's id (404 "That source was not found."), another source's file, path-like asset ids (`../x`, `..`, `/etc/passwd`, `%2e%2e`, empty) and path-like source ids, a live file in plain and encrypted projects (409). In every case the record, audit log and change log are byte-identical (`H-rev-1.log`, `H-rev-6.log`). Locked and read-only are pinned by the builder's tests.
- (2) Hide, reopen and "List again" in a plain project, an encrypted project and an encrypted pseudonymized project, each with three files, a transcript and an annotation: every field of every file, the annotations and the source (apart from `modifiedAt` and `modifiedBy`) are identical (`H-rev-2.log`). Crashes before the audit entry (hide) and before the changes ("List again") in an encrypted project roll back on reopen.
- (3) and (5) The audit entry carries op, actor, time, txn and `changes: 1`. The change-log line holds only `/hiddenFromListAt`. No file name or path is newly written anywhere (`H-rev-1.log`).
- (4) A hand-edited live record holding the field: the hide refuses it, and "List again" leaves it. The screen draws it and never counts it (builder's test and M29).
- (7) Markup and a 400-character name in a file name stay text, with no element made, and the menu's label is the literal text. Right clicks on the count line, its button, the list and the panel are not prevented. A click on "List again" while the menu is open closes the menu and lists again. Colours are tokens only (`--surface`, `--line-strong`, `--space-1` exist in theme/tokens.css and theme/base.css).
- (8) The 183c299 asset schema reading a record with the field drops only `hiddenFromListAt`, and every other field is kept. A record without the field reads the same in both (`H-rev-4.log`).

## Mutations (each applied alone, its test file run, the file restored with git checkout)

| # | Mutation | Test file | Result |
|---|---|---|---|
| 1 | hide: no `assertWritable` | sources-hide-row | Caught: read-only test, "promise resolved instead of rejecting" |
| 2 | hide: no `assertUnlocked` | sources-hide-row | NOT caught. Equivalent: the read of a locked project refuses the same way |
| 3 | refusal of a not-destroyed file removed | sources-hide-row | Caught: refusal test, "resolved instead of rejecting" |
| 4 | that condition inverted | sources-hide-row | Caught: 17 tests |
| 5 | missing file returns another file instead of NotFound | sources-hide-row | Caught: refusal test |
| 6 | re-read inside the change removed | sources-hide-row | Caught: race test, "expected undefined to be '2026-12-08…'" |
| 7 | inside already-hidden check removed | sources-hide-row | Caught: race test, "expected 4 to be 3" |
| 8 | outside already-hidden short cut removed | sources-hide-row | NOT caught. Near-equivalent: the inside check rolls it back unaudited |
| 9 | `tx.record` removed (hide) | sources-hide-row | Caught: "expected 0 to be greater than 0" |
| 10 | `tx.entity` removed (hide) | sources-hide-row | NOT caught. Equivalent: the audit entity falls back to the option's entity |
| 11 | op name changed | sources-hide-row | Caught: 4 tests |
| 12 | re-index added | sources-hide-row | Caught: F4 test, `['indexSource']` |
| 13 | field written on every other file too (live included) | sources-hide-row | Caught: 6 tests |
| 14 | List again clears the field on live files too | sources-hide-row | **NOT caught** (H-4 a) |
| 15 | List again clears only one | sources-hide-row | Caught: List again test and race test |
| 16 | List again: no `assertWritable` | sources-hide-row | NOT caught. Equivalent: `runMutation` refuses; with nothing hidden nothing is written |
| 17 | List again: no `assertUnlocked` | sources-hide-row | NOT caught. Equivalent: the read refuses |
| 18 | List again: `tx.record` loop removed | sources-hide-row | Caught: "expected 4 to be greater than 4" |
| 19 | List again: inside nothing-to-change check removed | sources-hide-row | Caught: "expected 3 to be 2" |
| 20 | List again: outside short cut removed | sources-hide-row | NOT caught. Equivalent |
| 21 | hide: no-op sentinel rethrown instead of answered | sources-hide-row | Caught: race test |
| 22 | List again audited as `asset.hide-row` | sources-hide-row | Caught: 2 tests |
| 23 | `AssetNotDestroyedError` mapping removed | fr846 routes | Caught: "expected 500 to be 409" |
| 24 | hide route: `sourceOf` removed | fr846 routes | Caught: 404 message |
| 25 | show route: `sourceOf` removed | fr846 routes | Caught: 404 message |
| 26 | hide route: `requireSession` instead of `requireWritable` | fr846 routes | NOT caught. Equivalent: the library refuses READ_ONLY |
| 27 | client: aid not encoded | library.test | **NOT caught** (H-4 b) |
| 28 | client: show-rows with PUT | library.test | Caught |
| 29 | screen hides on the field alone | SourceDetail.test | Caught: 2 tests |
| 30 | count off by one | SourceDetail.test | Caught: "'2 destroyed files…' to be '1 destroyed file…'" |
| 31 | singular and plural swapped | SourceDetail.test | Caught: "'1 destroyed files are not listed.'" |
| 32 | menu item not disabled when read-only | SourceDetail.test | Caught |
| 33 | "List again" not disabled when read-only | SourceDetail.test | Caught |
| 34 | `preventDefault` removed | SourceDetail.test | Caught |
| 35 | right click on every line | SourceDetail.test | Caught |
| 36 | focus to heading removed | SourceDetail.test | Caught: 3 tests |
| 37 | re-read after a refusal removed | SourceDetail.test | Caught: 2 tests |
| 38 | `rowsBusy` guard removed | SourceDetail.test (and my U2 probe, M47) | NOT caught. Equivalent at a reachable level: `disabled` holds |
| 39 | `readOnly` guard removed in `changeLines` | SourceDetail.test | NOT caught. Equivalent: the controls are disabled |
| 40 | Escape no longer closes | SourceDetail.test | Caught |
| 41 | menu no longer takes the focus | SourceDetail.test | Caught: 5 tests |
| 42 | `aria-labelledby` removed | SourceDetail.test | Caught |
| 43 | hidden lines drawn | SourceDetail.test | Caught: 4 tests |
| 44 | menu state not cleared on hide | SourceDetail.test | Caught |
| 45 | outside press no longer closes | SourceDetail.test | Caught |
| 46 | field accepts any string | model.test | Caught |

Of the 46 mutations, 34 were caught by an assertion. Of the 12 not caught, two are real test gaps (M14, M27) and ten are equivalent or redundant guards. The new tests did not catch the real fault H-1; the probe found it.

## The new tests (step 4)

- Every new test asserts what its name says.
- The failure messages in the report fit what was missing at each step: "hideAssetRow is not a function", "404 There is no such route." (the same fallback my probe saw), "Unable to find … menuitem …".
- The clarification test passes on 183c299 by construction. That is stated, and M29 shows it bites.
- The F6 backup test passes partly because the hide at `afterSnapshot` makes the backup retry once. The case where it does not retry (a hide just before the commit) is not in the builder's suite, but my probe shows it holds.
- No new test can pass for the wrong reason, except the client encoding test (H-4 b).

## What I could not check

- The right click in the desktop app on a Mac, and what VoiceOver says (not runnable here).
- Whether the absolutely placed menu is clipped by an overflow of the pane in the real layout.
- A real re-import through the import pipeline: checked only by reading `index/db.ts` 576-579 and by the index-sink probe.
- The whole suites: I ran single files only. `lock-mid-read.test.ts` was not run, as the brief says.

## Questions for the coordinator

- **A. H-1, how to fix the stuck busy state.**
  - (a) Reset `rowsBusy` and `lineMenu` in the panel's source-change branch, as `rechecking` is reset, with a test that opens another source during a held hide.
  - (b) Clear `rowsBusy` in `finally` whatever the generation.
  - Recommend (a): it matches the panel's pattern and also clears the stale menu (H-2).
- **B. "List again" for a stray field on a live file.**
  - (a) Keep it to destroyed files, as built, and add the missing test.
  - (b) Clear the field wherever it is found.
  - Recommend (a): it is what ruling 4 says.
- **C. Focus after a refused hide (H-3).**
  - (a) The "Files" heading, the same as after a success.
  - (b) Back to where it was before the right click.
  - Recommend (a).
