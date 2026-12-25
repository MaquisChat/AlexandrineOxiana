# Plan: the false "found altered" after a split, and the old copy's "shorter than" warning

> Written 25 December 2026 UTC by a planner and corrected by a second reader; FR-1111 and FR-1112 (R1173). The corrections and the rulings at the end count more than the text above them. "(session folder)" was a folder on that session's machine and is gone.

Read and run on `cb2e1d0a` (worktree `the worktree p-split`). No file of the repository was kept changed.
Marks: **[ran]** I ran it and saw it. **[read]** I read it in the code. **[think]** I infer it.

Paths are shortened: `move.ts`, `library.ts`, `old-copies.ts` and `repo/…` are under `packages/library/src/`. `AuditLog.tsx` and `StatusBanner.tsx` are under `packages/ui/src/`.
Runs and scratch files are in `(session folder)/split-anchor/`: `run1.out` (the product), `run2.out` and `run3.out` (the product, then a trial of the repair), `proto.py` and `proto.patch` (the trial).

**In short.** Both faults are real. (A) needs one copy of this computer's record, made just before a split switches. (B) needs one small rule for old copies. Neither needs a word. I tried both: the scratch cases behaved as wanted, and 508 existing tests in ten files stayed green [ran, run 2].

## 1 What a person sees

### (A) After a split (only some projects moved), in the library that stayed

| Where | What is shown | Proof |
|---|---|---|
| Audit log screen of each project that stayed, "Verify integrity" | "The audit log was found altered on {day} (recorded when the library was opened)." (`AuditLog.tsx:37`) | Route answer `ok:false, alteredAt:[…]` [ran]; the sentence [read] |
| The table on the same screen | A row with the raw action `audit.anchor-missing` (`AuditLog.tsx:586-600`) | Entry [ran]; screen [read] |
| Banner after an **uninterrupted** split | Nothing. The move's own opening already wrote the entry and dropped its warning. | [ran, SA-SVC-A] |
| Banner after a split that was **cut**, if the library that stayed is opened before the move is finished | "The audit log may have been changed outside the app ({project}): this computer has no record to check it against. It is checked from now on." (`StatusBanner.tsx:104`) | Kind [ran, SA-SVC-A2]; sentence [read] |
| "The library's audit log", if this computer had written into it | The table says "The library's audit log was found altered when the library was opened" (`AuditLog.tsx:362`). Its check says the sentence of `AuditLog.tsx:37`. | Entry and check [ran, SA1b]; sentences [read] |
| Command line, `ao verify-audit` | `The audit log of "…" is NOT intact.` and `the audit log was found altered on {day}.`, with the failure exit code (`apps/cli/src/commands/maintenance.ts:46-49`) | [read] |
| A project export with destroyed files | The note says this computer's record of the log was missing (`export/project-export.ts:523-542`), for good. | [read] |

A second effect that the reviewer did not name: **the project that stayed loses its approval for Instagram picture comments. The project that moves keeps it.** [ran, SA5] The approval is pinned inside the same record, and any `audit.*` entry after it ends it (`repo/picture-comment-approval.ts:77`).

The entry is permanent, because the log only grows.

### (B) The old copy of a whole move, opened on the same computer

| Where | What is shown | Proof |
|---|---|---|
| Banner, once for each project | "The audit log of {project} is shorter than this computer's record of it: recent entries may have been removed outside the app." (`StatusBanner.tsx:102`) | The service gives the kind for an old copy [ran, SA-SVC-B]; sentence [read] |
| The same, for the library's own log, if the new place has written into its own since | The same sentence with "library" | Kind [ran, SA4b] |
| Audit log screen, "Verify integrity" | "The audit log does not verify: audit log ends at event 5 but event 8 was recorded; the audit log changed outside the app." (`AuditLog.tsx:35`) | Route answer [ran]; sentence [read] |

The old copy's logs were byte for byte as before [ran]. Nothing is written into the old copy. The read-only banner "this is the old copy of a library that was moved" also shows (`StatusBanner.tsx:88`) [read].

## 2 Cause

The record is `<settings folder>/audit-anchors.json`. For each log it holds the number and hash of the last entry this computer saw.

- **Key:** `library id / project id`, and `library id / *` for the library's own log (`repo/state.ts:664`, `repo/library-audit.ts:34`) [read].
- **Written** after every entry (`repo/state.ts:674-687`, `repo/library-audit.ts:50-64`), at an opening (`repo/repo.ts:876-878`), and at a restore (`repo/restore.ts:865`) [read].
- **Read** at an opening (`repo/repo.ts:712, 796, 821`), at the two checks (`repo/repo.ts:211` and `:393`), when an interrupted change is recovered (`repo/repo.ts:734, 735, 769`; `repo/pending-writes.ts:88`), and for the picture approval (`repo/picture-comment-approval.ts:136`) [read].

**(A)** A split gives the old folder a new library id: planned at `move.ts:1089`, written at `move.ts:1496`. Nothing copies the records to the new id. The next writable opening finds entries of this computer and no record. It must then write `audit.anchor-missing` (ruling R82; `repo/audit-store.ts:266-272`, `repo/repo.ts:840`). That opening is normally the split's own (`move.ts:1512`). The check counts every such entry for ever (`repo/repo.ts:408-413`).

**(B)** A moved library keeps its id. Its new place writes `library.move`, and the record goes on. The old copy ends earlier. It is compared like a living library: `compareAnchors` (`repo/repo.ts:711`) is off only for a *new* place whose move stopped before the mark. The two checks (`repo/repo.ts:211, 393`) compare always.

### What else is kept on this computer

| Thing | Key | The part that stays after a split | The old copy of a whole move |
|---|---|---|---|
| Record of a project's log | library id / project | Lost: fault (A) [ran] | Wrongly applied: fault (B) [ran] |
| Record of the library's own log | library id / `*` | Lost: false entry if this computer wrote there [ran] | Wrongly applied once the new place has written there [ran] |
| Approval of picture comments | inside the project's record | Lost [ran] | Refused: the record is ahead of the log [read] |
| Outbox of entries that could not be written (`attention-outbox/<library id>/`) | library id | An entry for a project that stays goes to the new place's own log as a missing project. Known: FR-1105 (4). | Shared with the new place. The old copy is read-only and delivers nothing [read]. |
| Kept warnings (`recovery-warnings.json`) | in the library folder | Divided properly (FR-729, `move.ts:1490-1492`) [read] | Copied with it; no harm [read] |
| List of recent libraries (`libraries.json`) | library id | Entered under the new id (`move.ts:1498`) [read] | Its path stays as a known path; a moved copy is not recorded as the location (`library.ts:313-316`) [read] |
| Last open library (`last-library.json`) | library id | Follows whichever is opened [read] | The same [read] |
| Lock, and claims in the running app | folder | Not lost [read] | Not lost [read] |
| Watched folders, and the choices for them | library id / project / watch | Lost: the folder must be chosen again (`import/watch.ts:3117-3214`, `import/watch-choices.ts:159-166`) [read], not run | Shared; a read-only library does not watch [think] |
| Folders approved for imports | library id | Lost: the app asks again (`import/approved-folders.ts:78`) [read] | Shared, harmless [think] |
| Zotero sync settings and history | library id | Lost: must be set up again (`import/zotero-sync-settings.ts:6-10`) [read] | Shared, harmless [think] |
| **List of old copies** (`pending-old-copies.json`) | library id | **Lost for earlier old copies** [ran, SC2: known before the split, unknown after it, while the old copy holds the project] | Not affected |

The last row is a find of its own. The library was moved whole once, so an old copy X exists, and it was split later. Raw data destroyed in a project that stayed is then looked for only in old copies listed under the *new* id (`retention.ts:1593`, `:1726`, `:1899`). Copy X still holds that data, and nobody is told [think: the lookup was run, a destruction was not]. **It should be listed as a fault of its own. It is not part of this repair.**

## 3 Since when, and the rulings

| Commit | Date | What it did |
|---|---|---|
| `33f5916b` (R33) | 2026-11-10 00:37 | The split writes its entry through the library with the new id. The new place of a whole move is opened and gets `library.move`. **(B) begins here** [read]. |
| `c7f7de18` (R82) | 2026-11-10 15:24 | A missing record is no longer silent. **(A) begins here**, fifteen hours after the split was built [read]. |
| `fa209c31` (R154) | 2026-11-11 | The same for the library's own log [read]. |

- **R12:** the record exists and is compared at each opening. It says nothing of moves.
- **R82:** a missing record is never silent. It does not mention the split.
- **ADR 0008, line 67** (written with `33f5916b`): "Excluded projects get fresh audit anchors under the remaining library's new id, and their `library.split` event records the split." So the lost record was **known and meant**, when it had no visible effect. R82 made it a false alarm. I found no ruling that accepts the false alarm. This line must be corrected with the repair.
- **R507 / FR-732:** what an export may say of a missing record. It takes such entries as true ones.
- **R590 N2, R599 M-1:** the finishing at the *new* place refuses faults in its logs, but may itself write `audit.anchor-missing`. They do not cover the library that stayed.
- **R607 (c), R612 m-B (FR-068):** the *new* place of a move that stopped before its mark is not compared. The reason given there, "its logs are only older than the living library's", is true of (B) as well. The old copy was not considered.
- **R772, FR-682, FR-799:** backups at a split. No bearing on the record.
- **FR-1105 (4):** the outbox at a split. Listed, not repaired.

**No ruling makes (B) deliberate** [searched `LEDGER.md`, `LEDGER-INDEX.md`, `final-review-list.md`, `docs/adr` for the given words].

## 4 The repair

### (A) Carry the record over, once, before the switch

In `executeMove`, only for a split:

1. Choose the new id for the part that stays earlier: next to `const moveId = newId()` (`move.ts:1060`) instead of at `:1089`.
2. Straight after it, **before** `addPendingOldCopy` (`move.ts:1064`), copy this computer's records of the projects that stay, and of the library's own log, from `old id / …` to `new id / …`. Copy, do not move. Copy each record whole, the approval included. Write the file once.
3. A new method of `AnchorStore`, about 20 lines, called only by the move.

**Why there, and not in a step of the switch**

- The app has stopped all work and the library is idle, so the records are final.
- The new id is new and random. Until `library.json` carries it, the copied records change nothing.
- It is done before the journal says "switching". So **every** cut that can be finished later already has the records, also after a new start of the app. No step has to be repeated (R26).
- In the switch it would come too late or too early. Finishing at a later opening opens the new place *before* it marks the old one (`move.ts:1258`), and that opening may advance the library's own record.

**A cut at any point**

| Cut | Result |
|---|---|
| After the copy, before the journal | Unused records under an id nobody has. The library is as before. |
| After the journal, before any mark | That move is never resumed (R607 a). The library goes on under its old id. A later split carries fresh records. [ran, SB3] |
| Marks half done | The old library opens read-only, with no warning and the check ok. After the finishing: `library.split` only, both checks ok. [ran, SB4] |
| After mark-old, register, close-source, audit-split or audit-move; with and without opening the library that stayed in between | The project that stayed gains only `library.split`; both checks ok; no warning. [ran, ten cases of SA2] |

**If the copy fails**

- The record file is **damaged**: carry nothing and go on. The split's opening then records the missing record, as today, and that is true. [ran, SB2]
- The file **cannot be written or read** (disk full, no permission): let the move stop. Nothing is switched and nothing is listed, and the person can try again. The next lines already write into the same folder and stop the move in the same way. The answer then uses the service's existing general words [think; the builder must check that no path appears].

**Can the carried record hide a real alteration? No. It shows more than today.** It is the same number and hash that this computer held under the old id. The comparison is the same.

- A log cut short *before* the split: today `audit.anchor-missing`. With the trial: `audit.anchor-mismatch`, kind "truncated", check not ok. [ran, SB1]
- A log cut short *while the move is cut*: the same. [ran, SB1]
- A log cut short *after* the split: found, as today. [ran, SB6]
- The limit that stays: records of an earlier moment remain under an unused id. Somebody who cuts a log back to exactly that moment **and** writes that id into `library.json` is not found. That is already so today, because the old id's record stays after every split. It is the accepted limit of R82 (an older record together with a matching cut).

**The approval of picture comments** then survives for the project that stayed, as it does for one that moves [ran, SA5]. The approval belongs to the project, its rules and its log, and none of them changes at a split. R1088 refuses a request prepared for *another copy* of a project; a split makes no second living copy. I recommend keeping the record whole. If the coordinator wants today's effect, leave out the `pictureComments` part: one line.

**What (A) does not reach**

- **Another computer** that also wrote to the project and opens the library that stayed: it has the old id's record only, and writes its own false entry. [ran, SB7, before and after the trial] The repair cannot write into another computer's settings. A way exists: take the record named by `splitFrom` in `library.json`. But `library.json` lies in the library folder, where anybody can change it, and the old id's record is old. Somebody could so hide a cut back to the split. **Do not build this now. List it.**
- A split that an older version cut between the mark and its audit step, finished by the repaired version: today's entry. Rare. Accept.

### (B)

See section 6.

## 5 Libraries split before

**What the check says after the repair for such a project:** the same as today, "found altered on {day}", for good. The repair does not touch old entries.

**Is there an honest way to know a false one?**

- **Not from the log alone.** "It stands directly before `library.split`" is not safe. A correctly chained entry added while the app is closed is believed (FR-369). Somebody could alter a log, let the app record the missing record, and then add a `library.split` line. Reject this rule.
- **Yes, on the computer that made the split.** The old id's record is never removed [read]. It still says "entry *k*, hash *h*". The false entry stands at *k* + 1 [ran, SA1: record 3, entry 4]. If the log's entry *k* has hash *h*, the log ended exactly where this computer knew it to end, so nothing was altered. That proof lies outside the library folder.
- **It needs a second condition:** *every* record this computer holds for that project, under any library id, must fit the log. Without it there is a way to cheat: cut the log back to the split, give the folder a new library id, open it. The weak rule believed that log; with the second condition it was refused, because the newer record did not fit. [ran, SC1, a trial of the rule only]
- It covers projects only. The record of the library's own log goes on at the new place and proves nothing.
- On another computer there is no proof. The sentence stays.

This would be about 25 lines in the two checks and in the export's note, and it needs no word. But it changes a rule: a recorded loss "stands for good" (R82, R507). That is a decision (section 11). It should be a separate change.

## 6 The old copy

**Should it be compared?** Yes, as far as it can be. An old copy is still something a person may look into. Its chain, and any entry changed below the recorded one, should be said. But its *length* cannot be judged by a record that has gone on.

**The repair:** for a folder that carries `MOVED.json` itself, a record that lies *beyond* the end of the old copy's log is treated as "no record to compare with". Everything else stays.

- `library.ts:314-317`: the handle says that this folder is an old copy (a new field, not shown to anybody). It is **not** set for the old library of an unfinished split (`library.ts:321-322`), whose records have not gone on.
- One small function beside `checkAnchor`, used at four places: `repo/repo.ts:223`, `:406`, `:822`, `repo/library-audit.ts:163`. About 15 lines.

**What a person then sees:** no banner about the log. "Verify integrity" says the existing sentence "UNVERIFIED — 5 events, hash chain intact, but this computer has no anchor (a record of the log's last event kept outside the library) to compare it with, so a shortened log could not be detected." (`AuditLog.tsx:48`). Route answer `ok:true, anchored:false`, no warning [ran]. That is the honest state.

**What is lost:** a real cut at the end of an old copy's log no longer has its own warning. The check says UNVERIFIED instead [ran, SB5]. Today every old copy shows the warning, so a real cut cannot be told from none. An emptied log is still said [ran, SB5]. A broken chain is still said too [ran, SB5]. Nothing is ever re-recorded, because an old copy opens read-only. Deleting an old copy compares its files' own checksums and does not use this record [read].

**Why not "the record as it was when the move began"?** It works [ran, SA4: no warning and all checks ok with the earlier record put back]. It would also find a real cut. But it needs a new field in the list of old copies, a rule for old copies made before, and a rule for a list that was set aside. For a read-only leftover that is too much. It can be added later without undoing the small rule.

**A related older place** [read, not run]: the stale new place of R607 (c) shows no banner, but the two checks still compare it. The same function could cover it. Name it to the coordinator; do not add it silently.

## 7 Tests first

In `packages/library/src/move.test.ts` unless another file is named. "Fails today" was seen in my runs.

| # | Test | Why it fails today |
|---|---|---|
| A1 | After an uninterrupted split the project that stayed gains exactly `library.split`; `verifyAudit` is ok and anchored | It gains `audit.anchor-missing` too; not ok |
| A2 | The same for the library's own log, when this computer had written into it | It gains `audit.anchor-missing`; not ok |
| A3 | A split cut after each of the five steps, with and without an opening of the library that stayed in between, then finished: as A1 and A2, no warning at any opening | As A1. With the opening in between, the warning `anchor-missing` shows. |
| A4 | A split whose marking stopped after the first moved project, then finished: as A1 | As A1 |
| A5 | The log of a project that stays was really cut short before the split, and (second case) while the move is cut: `audit.anchor-mismatch`, kind `truncated`; check not ok | Today the entry is `audit.anchor-missing` |
| A6 | The approval of picture comments survives for the project that stayed | It is lost |
| A7 | The service (`apps/library-service/src/move-finish.test.ts`): split, open the library that stayed, `GET …/audit/verify` ok, no warning; the same after a cut | `ok:false`; warning after the cut |
| A8 | The record file cannot be written before the switch: the move stops, `library.json` and both folders' marks are untouched, no old copy is listed, and a second try works | There is no such write today |
| B1 | The old copy of a finished whole move: no `truncated`, `verifyAudit` is `ok:true, anchored:false` | `truncated`, not ok |
| B2 | The same after the new place wrote more, the library's own log included, also when the old copy's own library log is empty | As B1 |
| B3 | The service: open the old copy, no warning, check as B1 | As B1 |

Guards that are green today and must stay so (say so in their comments):

- G1: the record file is damaged before the split → `audit.anchor-missing`, as today.
- G2: a log cut short after the split is found at the next opening.
- G3: an old copy with a changed entry, or an emptied log, still warns.
- G4: the old library of a split whose marking stopped half-way is still compared in full.
- G5: a stopped move leaves the old id's records as they are.

My scratch cases can be used as a start: `lib-scratch-1/2/3.ts.txt`, `svc-scratch-1.ts.txt`. Two cases in `lib-scratch-2` were set up wrongly (SB4, and "an entry changed" of SB5); the right ones are in `lib-scratch-3`.

## 8 Must not change

| What | Held by |
|---|---|
| A truly missing record is never silent (R82) | `repo/anchor-missing.test.ts:61, :90`; `repo/repo.test.ts:957-969`; `apps/cli/src/cli.test.ts:911` |
| The library's own log is checked the same way (R154) | `repo/library-audit.test.ts:137` |
| Finishing on a computer whose records were lost (R599 M-1) | `move.test.ts:2230-2256` |
| The finishing refuses a fault at the new place (R590 N2) | `apps/library-service/src/move-finish.test.ts:431`; `move.test.ts`, the test after `:2256` |
| `library.split` is written once | `move.test.ts:1295, :1377, :2548` |
| A half-marked split opens read-only, and is recognised and finished | `move.test.ts:1920-1955` |
| The stale new place is not compared and never resumed (R607, R612) | the FR-068 tests in both move test files |
| Approval rules | `repo/picture-comment-anchor.test.ts`, `repo/picture-comment-approval.test.ts` |
| Every sentence on every screen | `StatusBanner.test.tsx`; no UI file changes |

I ran these in ten files with the trial in place: 508 passed. The type check of `packages/library` gave no error [ran, run 2]. Not run: `cli.test.ts`, the UI tests.

## 9 Risks

- **The record file is shared by all libraries.** It is read, changed and written without a lock between programs. If the command line writes at the same moment, one write can be lost. This is older. The new write adds one such moment. A lost copy gives today's false entry, never a hidden alteration [think].
- **Unused records** stay after a split that never happened: a few lines each. No clean-up; a clean-up that removed a wrong line would be worse.
- **A move can now stop** where it did not write before. The next line writes into the same folder, so this is not a new kind of stop [read].
- **(B) makes an old copy quieter.** The words "UNVERIFIED" say why.
- **Planting `MOVED.json`** in a living library whose log was cut would silence the length warning. The library then opens read-only as an old copy, nothing is recorded, and the full comparison returns when the file is taken away [think]. Test it.

**Size.** Product: about 45 lines in five files (`move.ts`, `library.ts`, `repo/audit-store.ts`, `repo/repo.ts`, `repo/library-audit.ts`). Tests: about 250 lines. One line in ADR 0008. (A) and (B) as two commits.

**Branches on the same lines**

- `wip/fr977-finish-cut-move` changes `move.ts` (imports, `:1258`, `:1631`) and `repo/repo.ts` (the opening). Its tip contains `cb2e1d0a` and was `cf830f41` when I looked last; it is still being worked on. **Start the build from it.** The edits of the trial fit on it without change [ran: the edits only, not the tests].
- `wip/fr967-latest-opening` adds lines in `repo/repo.ts` near `:693-705` and in `repo/state.ts`; not the same lines, but close.
- `wip/fr979-exports-stop` changes `repo/repo.ts` near `:987-1017` only.

## 10 For the reviewers

Two adversarial reviewers. Points to attack:

1. Alter a kept project's log (cut, change, empty, replace) at every moment: before the plan, between plan and copy, after each step, before the finishing, after it. Is each found, and by the right kind?
2. Cut the app at every point between the new write and `finalize`. Open the two places in both orders. Any `audit.anchor-missing`? Any `truncated`?
3. Can the library's own record be *ahead* of the part that stays? Try a finishing at a new place whose own opening writes there first.
4. A late write into the old library after the records were copied (FR-969, R1126, FR-1110). The record is then only shorter than the log, which is allowed. Can it ever be longer?
5. Two splits after each other; a split of the part that stayed; a split, then a whole move of the part that stayed; a move back into the first folder.
6. A damaged, unreadable, read-only or missing record file, a full disk, and a second program writing at the same time.
7. Is a wrong record ever copied: of a moved project, of another library, or of a project whose folder was already moved away?
8. The approval: can a split give an approval to a project that had none, or bring back one that was taken away?
9. (B): is the new field set for the old library of a half-finished split? For a library with a planted or damaged `MOVED.json`? For the new place?
10. (B): is a changed entry below the record still said? Is anything ever written into the old copy?
11. Take each new line out in turn. Does a named test fail?
12. Does any sentence, answer field or command-line line change its words?

## 11 Questions

**For the owner**

1. *Recommendation: no, leave old entries as they are, unless you have already moved only some projects out of a library that matters to you.* Did you ever do that? For such a library the app goes on saying "The audit log was found altered on {day}" about the projects that stayed, although nothing was altered. On the computer that made the split the app could prove that this was its own mistake, and then stop saying so. No new words are needed. The entry itself stays in the log. It would be a separate, careful change.

**For the coordinator**

2. *Recommendation: yes.* May the approval of picture comments go with the record to the library that stayed, as it does for a project that moves?
3. *Recommendation: yes.* Is "UNVERIFIED — …" the right existing answer for an old copy? It is shown today for logs this computer has no record of. Its words "this computer has no anchor … to compare it with" are then true of this copy.
4. *Recommendation: list, do not build now.* (a) Another computer still writes its own false entry (SB7). (b) After a split, older old copies are no longer found when raw data is destroyed (section 2). This one touches private data and deserves its own check soon. (c) Watched folders, approved folders and the Zotero sync settings are not taken to the part that stays; the same step could carry them.

## 12 What I did not check

- No browser was started. All sentences are read in the code.
- The command line and the project export were read, not run.
- Windows and macOS; a real full disk; two programs writing the record file at once.
- Encrypted projects with (A) and (B). The record does not depend on the key [think].
- The consequence for destroying raw data (section 2) is by reading, apart from the list lookup.
- The watched folders, approved folders and Zotero settings after a split: by reading.
- The trial was run on `cb2e1d0a`, not on `wip/fr977-finish-cut-move`.
- A search for later branches covered branches known to this checkout, and only `move.ts`, `library.ts`, `repo/repo.ts`, `repo/audit-store.ts` and `repo/library-audit.ts`.

## Corrections from the check

By the second reader, 25 December 2026 UTC. **These corrections count more than the text above.**
My own tests, scripts and logs are in `(session folder)/split-anchor/check/`: `run1.out` (the product, then the trial), `run2.out` (another repair of (B)), `run3.out` (the trial on the later branch).

**What stands.** Both faults are real [ran, my own cases, library and service]. Repair (A) stands: I could not break it. The cause is described rightly. The dates of `c7f7de18` and `fa209c31` are right.

### C1 — Repair (B) goes against a sentence of R82 that the paper leaves out. The plan changes.

R82 (`LEDGER.md:205`) also says: "UNVERIFIED/exit 0 only for logs this device never wrote." An old copy's log is normally one this computer wrote. With repair (B) of section 6 such a log answers UNVERIFIED, and `ao verify-audit` ends with success instead of failure (`apps/cli/src/commands/maintenance.ts:46-56`) [read]. R154 (a) (`LEDGER.md:510`) also asks for a warning when the library's own log is cut or missing. So section 3 is wrong where it says of R82 only that a missing record is never silent.

### C2 — Repair (B) hides more than section 6 says

"Any entry changed below the recorded one should be said" is not reached. After every whole move the record of each moved project is beyond the end of the old copy's log. So the rule switches the comparison off for all of them.

| What was done to the old copy | Today | Repair (B) of section 6 |
|---|---|---|
| Last entry cut off | "truncated", as for an untouched copy | nothing; UNVERIFIED (the paper says this) |
| First entry changed and the whole chain made anew | "truncated", as for an untouched copy | **nothing; UNVERIFIED** (the paper does not say this) |
| **The library's own log emptied or deleted**, when the new place had written into its own since | "empty" | **nothing; ok with 0 events** |
| A project's log emptied or deleted | "empty" | "empty" |
| An entry changed, chain not made anew | "chain-broken" | "chain-broken" |

[ran, `CK@10`]. "An emptied log is still said" is true for projects only. An empty `MOVED.json` file is enough to switch the comparison off in a living library [ran, `CK@9`].

### C3 — A better repair of (B) exists, and it needs no new field and no word

Section 6 says a comparison with the state at the move "needs a new field in the list of old copies, a rule for old copies made before". That is not so. The move already keeps a SHA-256 checksum of every file it verified, the audit logs included, in this computer's settings folder (`old-copies.ts`, `addPendingOldCopy` and `readVerifiedHashes`; written at `move.ts:1064-1077`). Every old copy still on this computer's list has it.

**The rule:** in a folder with `MOVED.json`, "truncated" or "empty" is dropped only when the log's files are byte for byte what this computer's own move out of that folder verified. In every other case everything stays as today.

I built it as a scratch change (`check/b2.py`, `check/b2.patch`) [ran, run 2]:

- An untouched old copy: no warning, check ok **and anchored**, also after the new place wrote more, the library's own log included.
- Cut, made anew, emptied, deleted or changed: each is reported. The untouched project beside it stays clean.
- A planted `MOVED.json` hides nothing.
- 291 existing tests in five files passed; the type check of `packages/library` was clean.

It keeps R82 as written. The screen then says the existing "{n} events — hash chain intact" (`AuditLog.tsx`), not "UNVERIFIED".

What it does not reach: an old copy that this computer did not move itself, or whose list entry is gone, keeps today's warning.

**Change of the plan: build (B) by the move's own checksums (C3), not by the rule of section 6. In section 7, B1 to B3 expect `ok: true, anchored: true`. G3 also covers a cut, a chain made anew and an emptied library log. Question 3 of section 11 falls away.**

### C4 — A graver fault found beside it: a second split brings back the projects moved by the first

Split a library, then split the part that stayed once more. The projects moved the **first** time stand again as ordinary projects in the library that stays, open for changes, although they live at the first new place [ran on the unchanged product, `CK@4 rest`: A and B are listed beside D, mode read-write].

Cause: the mark in a moved project's folder counts only when it names the library's present id or its `splitFrom` (`library.ts:204`). `splitFrom` holds one id, and the second split overwrites it (`move.ts:1496`) [read]. A person could then work in an outdated copy, and a later whole move takes these copies along [ran, `CK@4 N3`].

They also get `audit.anchor-missing`, with and without repair (A), because they are not among the projects that stay [ran]. No repair of the record should hide that.

I found no entry for it in the list or the ledger [searched for `splitFrom` and "second split"].

**Change of the plan: list this as a fault of its own, before (A) in weight. A test of two splits in (A) must look only at the projects that really stayed, and say why.**

### C5 — The limit named under "Can the carried record hide a real alteration?" is wider than R82 accepts

R82 accepts a record file rolled back **together with** a cut log. That needs the settings folder. Here the library folder alone is enough: cut a project's log back to the split, and write the id named in `splitFrom` into `library.json`. The app opens the library with **no warning, no entry, and the check ok** [ran, `CK@11 … the OLD library's id`, before and after the trial].

The repair does not make this worse. But it is not "the accepted limit of R82". List it. It could be closed by taking the old id's records of the staying projects away when the split is finished. That would also take away the proof that section 5 needs for later splits, which the repair makes unnecessary.

### C6 — Section 5, the rule for libraries split earlier: it can be used to hide a cut

The strict rule refuses a cut with a new library id, a deleted record file, and a second missing entry [ran]. It fails in one case: cut the log back to the split and take **one line**, the newer record, out of the record file. The app writes `audit.anchor-missing` at exactly *k* + 1, and the rule calls it "proven false" [ran, `CK@11 … row taken out`: rule true]. Today that project is said to be altered for good.

This needs the settings folder. Somebody with that access can already hide the same cut today by writing the older record in that line [ran, `CK@11b`]. So the rule gives no new power to such a person. But it would undo what R82 (1) was made for, a **removed** record.

**Change of the plan: do not build the rule of section 5. If the owner has such a library, bring it back as a separate decision and say this weakness.** The recommendation in question 1 (leave old entries) stands, and has one reason more.

### C7 — If the record file cannot be read: the new stop is a change, not "the same way"

Section 4 says the next lines would stop the move in the same way. They do not when only this one file is unreadable. With a folder in its place [ran, `CK@8 a folder`]:

- Today the split **finishes**. The entries are kept and recorded late.
- With the trial the move **stops** after the whole copy was made. Nothing is switched, nothing is marked, nothing is listed. After the file is put right, the same move works.
- The service then answers the existing "Something went wrong. Nothing was changed by this request unless it says otherwise." and the library stays open for changes [ran, `CK@S`]. No path shows.

I agree with stopping. **Change of the plan: do the carrying-over before the copy is made as a trial read only (read the record file, write nothing), so that this stop comes before a long copy; keep the write where section 4 puts it.** Test A8 should cover both moments.

### C8 — Rulings and dates put right

- ADR 0008's sentence about "fresh audit anchors" was not first written with `33f5916b`. It came with `9e9f6e36`, 10 November 2026, 00:24 UTC; `33f5916b` reworded it [ran: `git log -S`, `git show`].
- (B) also began with `9e9f6e36`. That commit already opened the new place and wrote `library.move` there (`auditAtDestination`) [read].
- "Its logs are only older than the living library's" is a comment in the code (`repo/repo.ts:707-708`), not the text of R607 (c). The ruling that gives a reason is R612 m-B: "no anchor can be newer than the copy unless the library went on elsewhere." It supports a repair of (B).
- For the approval of picture comments the ruling is **R1082**, which the paper does not name. It says that only an explicit enable creates an approval, and that it is off after a restore, while locked, or when evidence fails. It says nothing of moves. So question 2 stays open, and R1082 must be put beside it. I also recommend yes: a changed or cut log ends the approval through its `audit.*` entry.
- The two faults already have numbers in the list: **FR-1111** is (A), **FR-1112** is (B). Use them.

### C9 — What the attack on (A) showed

All with the trial in place [ran]:

- A split cut right after the journal: never finished, as today; the old library goes on clean.
- A split cut half-way through marking, and after each of the five steps; finished at the new place by another process number, with the library that stayed opened in between, and **changed** where it opened for changes: only `library.split` was added, every check ok. The half-marked one was also finished by running the move again. After the later cuts the move run again is refused as today, and nothing false is written.
- Kept and moved encrypted projects, both locked: clean.
- Two splits, then a whole move of the rest: clean for the projects that stayed (but see C4).
- A whole move, the old copy deleted, then a split back into the old place: clean.
- A computer that never saw the library, and one that looks at an old copy after another computer made the move: no warning, before and after the trial.
- A record file that is missing, not JSON, or has one bad line: `audit.anchor-missing`, as today.
- A kept log cut, changed, made anew, emptied or deleted, each before the opening, with the library open, and while the move was cut: **all 15 cases are recorded as a mismatch, for the project and for the library's own log.** Today, in four of them, the library's own log is emptied or deleted and nothing is said of it. The repair is better there.
- 379 existing tests in seven files passed with the trial, among them two files the paper did not run (`export/restore-governed.test.ts`, and `library-audit.test.ts` of the service).

The stale new place named at the end of section 6: its check does answer "truncated" while no banner shows [ran, `CK@12`]. C3 does not cover it.

### C10 — The build's starting point

The branch `wip/fr977-finish-cut-move` has gone on: its tip was `6f6d4094` when I looked, not `cf830f41`. `proto.patch` no longer applies there, because a line next to the new import changed. The same edits made by `proto.py` do fit. With them on `6f6d4094`, my cases of C9 on cuts, two splits and the split back gave the same clean results, and 326 existing tests in three files passed (`move.test.ts`, `repo/attention.test.ts`, the service's `move-finish.test.ts`) [ran, run 3]. The repair of (B) by C3 was run on `cb2e1d0a` only. **Start the build from the branch's tip as it is on that day.**

### Not checked by the second reader

- No browser. The sentences are read in the code; I compared the quoted ones with `AuditLog.tsx` and `StatusBanner.tsx`, and they are right.
- The command line was read, not run.
- The table "What else is kept on this computer" was only spot-checked (line numbers, and the lookup of old copies); I ran no destruction of raw data.
- An export from an old copy could not be made at all in my run ("The export could not be completed") [ran]; the cause is that the library is read-only [think]. So (B) has no effect on export notes.
- A full disk, a failing write (I ran as an administrator, so I used an unreadable file instead), two programs writing at once, macOS, Windows.
- C3 was not tried on an old copy partly deleted, nor for a very large library.
- C4 was run through the library's functions, not through the service.

## Rulings of the coordinator for the repair after the first review (25 December 2026, 21:04 UTC; they count more than everything above)

1. The checksums of a move prove an old copy's logs only when BOTH hold: this computer's list says that this very move got past its mark (it was finished, or its switch is known to have marked the folder), and the folder's MOVED.json carries that move's id. A mark without a move id (older versions wrote such) proves nothing: today's warning stays. An empty, planted or foreign MOVED.json proves nothing.
2. A stale list entry (the library came back into the folder by another computer or by hand, the entry of the move back is gone): close what 1 closes. What still remains, somebody who kept the real first MOVED.json, is listed beside C5 and not built. Say it in the comment, in one sentence.
3. Accepted: a log altered while the library was open and then moved at once is said at the new place and no longer at the old copy. The committed test that says so stays.
4. The cost: the list of the move's file names is read and grouped once for each opening, not once for each project.
5. Every rule named in the two reviews as untested gets a test that goes red without it (moved projects' records are not carried; "head-mismatch" is never dropped; an entry marked deleted; another library's entry; the real path; a split's entry).
6. Stop only processes you started, by their id.
