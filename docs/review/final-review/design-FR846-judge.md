# FR-846: judgement of the design (design-FR846.md)

Base read: worktree `.claude/worktrees/kg-join`, branch r27-join, commit 4a42077 (checked: `git log -1` gives 4a42077). Paths are relative to that worktree unless they start with `docs/`.
Owner's decision (R931 1, `docs/handoff/LEDGER.md:3674`): "show as destroyed, but give an option to remove it by right clicking". Open for the owner after the design: what "remove" does in the library, and whether a confirmation is asked.

**Verdict: SOUND WITH CHANGES.** Part A is right and can ship alone today. Part B's choice (a) is right: hide the row by a recorded change, never delete the record. One claim the design leans on is wrong (F1): the Governance screen does not name the destroyed file. That makes the way back ("list again") necessary, not optional. Five smaller changes follow.

## Facts checked and found true

- The "Files" list draws every asset with no status filter, size and "encrypted" included: `packages/ui/src/screens/SourceDetail.tsx:730-742` (line 737).
- `picturesOf` already leaves destroyed files out: SourceDetail.tsx:181-187.
- A destruction keeps the record and sets `status: "destroyed", destroyedAt`: `packages/library/src/repo/destroy.ts:180`. Linked files are never destroyed (`!a.linked`, destroy.ts:175, 180), so a destroyed row is never a linked file.
- The record reaches the screen whole: the route spreads the assets (`apps/library-service/src/routes/sources.ts:86-92, 228-231`); the screen's `Asset` type keeps unknown keys (`packages/ui/src/api/library.ts:294-304`). So `status` and `destroyedAt` are on the screen today.
- The asset schema keeps the record as evidence (`packages/core/src/model/asset.ts:54-58`) and is a plain zod object (asset.ts:28-29), so a new field must be added to the core model.
- A locked project: `getSource` calls `assertUnlocked` (`packages/library/src/repo/sources.ts:691-694`), the panel turns that into `onLocked` (SourceDetail.tsx:273-276 `failed`). No list, no row, no menu. (The design marked this "not checked"; it is now checked in the code, not in the running app.)
- The model change `relinkLinkedAsset`: `assertWritable`, `assertUnlocked`, `runMutation`, re-read inside, `tx.entity`, `tx.record`, op `asset.relink` (sources.ts:942-988).
- No `contextmenu` handler anywhere in `packages/ui/src`, `apps/desktop/src`, `apps/desktop/src-tauri/src` or `tauri.conf.json` (grep, no hits). Tauri 2.12.5 (`apps/desktop/src-tauri/Cargo.toml:24`).
- The colour menu pattern exists: `packages/ui/src/reader/AnnotationList.tsx:419-433, 555-605`.

## Findings

**F1 (important). The design says the Governance screen's certificate "names the file (by path and hash)". It does not.** The screen shows only "1 file destroyed on {at} by {actor}." (`packages/shared/src/api/destruction.ts:170-174`, shown at `packages/ui/src/screens/GovernanceSettings.tsx:1577-1583`). "Copy the reading" copies the same line, the backups lines and the file name of the certificate, no file names (destruction.ts:222-231). The certificate FILE lists path and hash (`packages/library/src/retention.ts:436-454`), but in an encrypted project it is written sealed (`.json.enc`, destroy.ts:211-215), so it cannot be read outside the app. The audit log screen shows the op name, not the files (`packages/ui/src/screens/AuditLog.tsx:69-74`).
So, after a hide with no way back, the name of the destroyed file is shown NOWHERE in the app. A supervisor or ethics board asking "which recording was destroyed?" gets "1 file" and a date. The record still holds the name, so nothing is lost for good; but nothing shows it.
Change: keep the way back (the line under the list, E 4) and make it a requirement, not an owner's option. Remove option (B) of the owner's question 2 as written, or state its cost in plain words ("then the app no longer shows which file it was"). A later, separate list entry could make the certificate on the Governance screen list the file names; not in this task (larger than asked).

**F2 (minor, scope). The source panel is not the only place that shows a destroyed file as if present.** The review queue's facts of a source list every asset by name and type, with no status filter: `packages/ui/src/screens/import/ReviewQueue.tsx:2329-2340`. No size there, so it misleads less. Change: not in this task (the owner decided about the source panel); a new list entry, question (e) below.

**F3 (minor). The field name `unlisted` is already a word in the library with another meaning:** `unlistedConflicts`, `hasUnlistedConflicts`, `queueUnlistedConflicts` (`packages/library/src/repo/review.ts:195-225`, used at `repo.ts:336`). Change: another name, for example `hiddenFromListAt` (a timestamp alone). `{ at, by }` repeats what the audit entry already holds (who, when, txn id); a timestamp is enough and keeps the record small. The op name likewise, for example `asset.hide-row` / `asset.show-row`.

**F4 (minor). Do not copy relink's re-index.** relink ends with `tx.index((sink) => sink.indexSource(sf))` (sources.ts:982). A hide changes nothing the index holds. Change: no `tx.index` in the hide. This also keeps the change away from R863 and R868 (the destroyed text and the index's log, destroy.ts:199-210), which a re-index after a destruction must respect.

**F5 (press point). Which governance request the hide asks.** Every change to a source record asks `storeRequest(current.source.provenance)` (relink sources.ts:958; annotations `packages/library/src/repo/annotations.ts:159`; assets.ts:97). If the project's rules now refuse to store that source (for example a rule changed after import), the hide would be refused for a reason that has nothing to do with it, and the refusal would be audited as a refused store. Change: decide (question (f)) and prove by a probe what the hide asks and what a person sees when it is refused.

**F6 (press point). A hide while a backup is being made.** The backup discards itself when it finds a file destroyed during it (`packages/library/src/export/backup.ts:1400-1404, 1473-1480`, as the design says). Not checked: whether any other change to `source.json` during a backup (the hide is one) makes the backup inconsistent or discarded. The hide must not make a backup keep destroyed data, and should not throw a good backup away. A test in part B.

**F7 (important for the keyboard). Keys alone do not work on a Mac.** The owner checks the app on a Mac (FR-633, `docs/handoff/LEDGER.md:1805`). A Mac keyboard has no context-menu key, and whether WebKit on macOS sends a right-click event for Shift+F10 is not known (not checked). So way (i) of the design leaves Mac keyboard users without the action. A visible button is needed. The design's (ii) puts a button "More" that opens a menu with one item: two steps and a new word for one action. Change: the visible button carries the action itself, "Remove from this list" — words the app already uses for a row's button (`packages/ui/src/components/WorkLines.tsx:589`, R679 C2). Right click on the row opens the small menu with the same words. No "More", no focusable row. But a visible button makes the action visible on every destroyed row, which is more than "by right clicking": FOR THE OWNER (question C).

**F8 (minor, words). Use the words the app already has.** "Remove from this list" exists (WorkLines.tsx:589); "Remove from list" does not. "Show them" exists for showing more lines (ReviewQueue.tsx:37, WorkLines.tsx:181). Change: pick "Remove from this list" for the menu item and the button.

**F9 (minor, larger than asked). The audit-log sentence (E 6) is not needed.** `PLAIN_OPS` holds two ops only (AuditLog.tsx:63-66); the destruction itself (`retention.destroy`) and relink (`asset.relink`) show their raw names (AuditLog.tsx:74). A plain sentence for hiding a row but none for the destruction would be odd. Change: drop E 6; the raw op name shows, as for every other change. (The raw op name is still seen by a person: it is listed under "Sentences for the owner".)

**F10 (minor). The read-only case.** The panel's other row buttons use plain `disabled` (SourceDetail.tsx:716). Change: the same here, with no new sentence; right click on a read-only library opens the menu with the item disabled (or does nothing new). No new words either way.

**F11 (check, passes). A transcript or annotation made from the destroyed file.** The hide changes one asset's record only. A transcript kept after a destruction is a live derived asset; its row, its transcript link (`packages/ui/src/components/TranscriptLink.tsx:19-26`) and its `derivation.parents` stay. Annotations keep their asset id; new ones on a destroyed file are refused (annotations.ts:163). Change: one test that hiding a destroyed original leaves its transcript's row and link as they were, and that nothing cascades.

**F12 (check, passes). "Remove" for a file that still exists.** In the screen only destroyed rows get the handler and the button. In the service the change must re-read inside `runMutation` and refuse unless `status === "destroyed"` (the design says so). Calling the service directly for a live file then writes nothing. Keep the design's tests (409, nothing written).

**F13 (check, passes). Crash-safe and audited.** `runMutation` gives the R26 marker, the txn id and the audit entry, as relink (sources.ts:953-987). Keep the design's crash test.

**F14 (desktop shell's own menu).** No context-menu setting exists in the shell, so a right click today shows the web view's own menu (what it holds on a Mac: not checked). `preventDefault()` on the row's right click should keep it away for that row only. Press point: probe it in the desktop app on a Mac before building part C.

## Answers to the design's questions

- a. Keyboard way: neither (i) nor (iii). A visible button with the action's own words, "Remove from this list", and the right-click menu on the row; no focusable row, no "More". Reason: F7 (a Mac has no menu key; one action needs no menu behind a button). If the owner does not want a visible button (question C), then (i) plus a description on the row, and the Mac keyboard gap is written down as a known limit.
- b. On the asset, yes; but not named `unlisted` (F3), and a timestamp, not `{ at, by }`.
- c. Ship A now, B and C later as one full-process task: yes.
- d. Do not switch the web view's own menu off app-wide in this task: agreed (larger than asked).

## Questions for the coordinator

- e. The review queue's file list (ReviewQueue.tsx:2329-2340) shows destroyed files unmarked. Recommend a new list entry, fixed with the same row words once the owner has read them; not in this task.
- f. What governance request the hide asks (F5). Recommend: the same as other source-record changes (`storeRequest`) only if a probe shows it cannot be refused by a rule unrelated to listing; else a request that is not a store (as the destruction asks `{ action: "delete" }`, destroy.ts:140, is the wrong word too). Decide after the probe.
- g. Whether to drop the audit-log sentence (F9). Recommend drop.

## Press points (prove by a probe before building)

1. In the desktop app on a Mac: a right click on a destroyed row opens the app's menu and not the web view's; a right click elsewhere is unchanged.
2. The hide is refused (nothing written) for a live file, a missing file, a locked project and a read-only library, when the service is called directly.
3. What the hide's governance request is, and whether a project rule unrelated to listing can refuse it (F5).
4. A hide during a backup neither lets destroyed data into the backup nor discards a good backup (F6).
5. After a hide, "List again" brings the row back with the same words and date, and a restored or exported project keeps the field (asset.ts parse with the field added).

## Size

Part A: about 15 lines in SourceDetail.tsx and 50 of tests; about 1 hour; lighter process.
Part B and C, with the changes above (no "More" menu button, no audit sentence, no re-index): about 220 lines of code and 400 of tests; about 6 to 7 hours; full process.

## Not checked

- The running app (no app was run; read-only).
- What the web view's own right-click menu holds on a Mac, and whether Shift+F10 sends a right-click event in WebKit on macOS.
- Whether a source change during a backup affects the backup (F6).
- What VoiceOver does with a right-click handler on a row.
- Whether coming back from the Governance screen reads the panel again (Library.tsx:1340, as the design says).
- R336 e (shown unavailable with its reason) was read for its own screen only; whether it binds this panel was not checked.

## For the owner

**What you will see.** In a source's "Files" list, the line of a destroyed file keeps its name but no longer shows a size or "encrypted"; instead it says it was destroyed and when. If you right click that line, a small menu offers to remove it from the list. When you do, the line goes, and a short line under the list says how many destroyed files are not listed, with a button to list them again. Nothing is deleted from the library: the app keeps the record of what was destroyed, the certificate and the log. Removing the line is written in the project's log.

Why the "list again" button matters: the Governance screen's certificate says only "1 file destroyed on … by …", not which file. Once the line is removed, the list's "list again" is the only place in the app that can show you which file it was.

**The words** (my pick first):
1. On the destroyed file's line: "destroyed on Dec 7, 2026" — or "destroyed Dec 7, 2026", or "file destroyed on Dec 7, 2026". (The date is written as the app already writes "Fetched on Dec 7, 2026".) With no date known: "destroyed".
2. The menu item (and the button, if you want one): "Remove from this list" (the app already uses these words elsewhere) — or "Remove from list", or "Hide from this list".
3. The line under the list after a removal: "1 destroyed file is not listed." / "3 destroyed files are not listed.", with the button "List again" — or the button "Show them".

**Questions** (my recommendation in each):
- A. The destroyed line's words: (1) "destroyed on Dec 7, 2026", (2) "destroyed Dec 7, 2026", (3) "file destroyed on Dec 7, 2026". I recommend (1).
- B. After removing a line, should you be able to bring it back? (1) Yes, with the line under the list and its button, and no question asked when you remove. (2) No: the app asks you to confirm, and afterwards the app no longer shows which file was destroyed. I recommend (1).
- C. Someone who uses the keyboard and not the mouse (and on a Mac there is no key for "right click"): should each destroyed line also have a small visible button "Remove from this list"? (1) Yes, a small button at the end of each destroyed line, besides the right click. (2) No, right click only; a keyboard user then has a key for it on Windows and Linux, but not on a Mac. I recommend (1).
- D. Should removing a line count on every computer that opens this library, and be written in the project's log? (1) Yes. (2) No, only on this computer and not logged. I recommend (1).
