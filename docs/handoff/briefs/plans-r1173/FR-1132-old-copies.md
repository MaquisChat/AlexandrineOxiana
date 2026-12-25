# Plan: FR-1132 — after a split, a destruction no longer finds the old copies made before it

> Written 25 December 2026 UTC by a planner; FR-1132 (R1173). A second reader was still checking it when this copy was made: do not build from it before the checked text has replaced it. "(session folder)" was a folder on that session's machine and is gone.

Read and run on `cf830f41` (worktree `the worktree p-old`). No file of the repository is kept changed.
Marks: **[ran]** I ran it and saw it. **[read]** I read it in the code. **[think]** I infer it.

Short paths: `retention.ts`, `old-copies.ts`, `move.ts`, `destruction-record.ts`, `restore-record.ts` and `library.ts` are in `packages/library/src/`. "The test file" is `packages/library/src/retention-old-copies.test.ts`.
Runs, scratch tests and the trial are in `(session folder)/plans3/old/`: `run1.log`, `run2.log`, `run3.log` (what was run), the `.full` files (the output), `lib-scratch.test.ts.txt` and `svc-scratch.test.ts.txt` (the scratch tests), `proto.patch` (commit 1), `proto-both.patch` (both commits), `repair.py`, `repair2.py`.

Names used below: a library **L** was moved whole once, and left the old copy **X**. Then it was split. Project P went away, project Q stayed. The part that went keeps the id of L. The part that stayed, **R**, has a new id.

**In short.** The fault is real, through a whole destruction, in the library and through the service's routes [ran]. The audit log and the certificate then hold an untrue record, and no warning is raised. It also reaches a project that moves away in a *second* split, and a destruction made *before* the split. The repair is small: look for old copies by the **project**, whose id a split does not change. It needs no new word. It mends libraries that were split before it. It is a change of its own, not a part of FR-1111. One existing test holds a made-up record and must be corrected on purpose (question 1).

## 1 What a person sees or loses

Q's raw data is destroyed in R. X still holds the file.

| Where | Today | Proof |
|---|---|---|
| The raw file in X | Still there, whole. | [ran: S1, O1] |
| The route's answer (`POST …/retention/destroy`) and the certificate file | `oldCopies: { status: "none", notDestroyed: [], note: "Old copies of the library left by a move: none known to this computer." }`. **Untrue:** this computer's list names X. | [ran: S1] |
| The certificate's last sentence, "This certificate covers the copies this app manages." (`retention.ts:177-178`) | **Untrue** here. It is true only because copies that are left are named (`retention.ts:76-79`). | text [ran]; judgement [think] |
| The audit log | The entry `retention.destroy` has no `oldCopiesNotDestroyed`. The log verifies. Silence there means "no old copy held it". | [ran: O1, S1] |
| The library's state and its banner | No `destruction-old-copies-pending`, no sentence, no place. | state [ran: S1]; banner [read] `StatusBanner.tsx:495-498` |
| Governance screen, the certificate's reading | The number of files, the backups, the last sentence above. It never shows the line about old copies, so nothing there hints at X. | [read] `GovernanceSettings.tsx`, `CertificateReading`; `packages/shared/src/api/destruction.ts:143, 222` |

**The person loses the only notice** that a full copy of data they had to destroy is still on the disk.

### The other cases

| Case | Today | With commit 1 |
|---|---|---|
| P, which went away in the first split (id kept) | Right: X and its folder at the old place are named [ran: O2] | The same |
| Two splits; Q stayed both times | X not found [ran: O3] | Found |
| Two splits; the project went away in the **second** | Only the folder it was split out of is named. The certificate then says "Deleting it completes the destruction." **Untrue**, X is left. [ran: O4] | Both named |
| Split, then R is moved whole | Only the newer old copy is named. The same untrue sentence. [ran: O5] | Both named |
| Q destroyed **before** the split, X named and warned of | After the split the warning loses the place. The screen's sentence becomes "This computer has no record of where it is: open the library on the computer that moved it." **Untrue**, it is this computer. When X is deleted, the warning never ends. [ran: O6; the sentence is chosen at `destruction.ts:69-77`, read] | Place shown; the warning ends |
| The list could not be read at the destruction, and is read by a later pass | The pass writes an amendment that says: checked, nothing found. The warning ends. **Untrue, and written in the audit log.** [ran: O7] | X is found, the warning stays |
| X was "deleted" by the app with something left; both parts named it; the rest is removed by hand; the library that went away is opened first | Not reached today, because R never names X. With a repair that only finds X, the part that went away would drop the record, and R's warning could never end. [ran: the planted fault m5 shows it, O8] | The record stays; both warnings end |
| X's project folder is gone, only a backup of Q is left in X's `Backups` | Not found [ran: O13] | Found |
| Restore inside R of a backup made after the destruction | The copy inherits nothing [ran: O10] | It inherits the warning and the place, and settles |
| Merge | There is no joining of two libraries in the code [read: searched]. Joining sources inside a project does not touch this. | – |
| Another computer split it; the computer with the record opens R | X not found, although this computer has the record [ran: O9] | Found |
| Another computer that never made X destroys Q | "none known to this computer", no warning [ran: O9b]. **True as worded**, and accepted (R379, R428 (1)). Still nobody is told. | The same |
| Only a split, never a whole move | Right [ran: O12] | The same |

### What else is kept by library id and used for destroying

- **The list of the library's own backups:** not by library id. It lies in the library's `Backups` folder and goes by project id. A stayed project's backup is found and removed after the split [ran: O12].
- **Backups that moved away** (`backups-moved-away.json`): file names in the library's folder, no library id (`export/backup.ts:1649-1718`) [read]. A moved project's backup that stays in the old folder is found through the split's own record, which is listed under the id that went away [ran for the plain case: P5 and P5b in the test file].
- **Exports:** no destruction looks into `Exports`, split or not. The file stays, and the certificate does not mention it [ran: O14]. Not this fault. See question 4.
- **Destroyed files a restore must not bring back:** read from the projects in the open library (`restore-record.ts`) [read]. After a split the other part's destructions are not seen. The app already names "another library" as a way to restore. Not changed here.
- **Dropping a record** (`pruneDeletedOldCopy`, `retention.ts:1575-1582`): by library id. It matters, see the row on X "deleted" above.

## 2 Cause

- The record of X is written with the id the library has at that moment (`move.ts:1064-1076`), into this computer's `pending-old-copies.json` [read].
- A split writes a new id into the folder that stays (`move.ts:1500`). Nobody changes the list [read].
- `oldCopiesOfLibrary` keeps only records with exactly the open library's id (`old-copies.ts:375-378`) [read].
- Four places ask it: the destruction (`retention.ts:1593`), a later pass that settles what was named (`:1726`), the clean-up of deleted records (`:1576`, `:1844`), and the screen's place (`:1899`) [read].

The look into a place is not at fault. `lookAtPlace` goes by the project's id and the files' paths, and finds everything once it gets the record [ran].

## 3 Since when, and the rulings

- **Since 17 November 2026,** commit `97623716` (FR-A16), which first looked for old copies at all. Splits are a week older (`splitFrom`: `7cd631c5`, 10 November) [read: git log].
- **R379:** old copies the app lists that still hold the data are named, and a warning stands. The task's brief said "every record of THIS library's id", and "An old copy of ANOTHER library does not [count]" (`docs/review/final-review/task-FRA16-brief.md:9, 19`). The review tried a split only for the project that **moved** (`task-FRA16-review.md:117`). I found no ruling that looked at the part that stays.
- **R409 (a):** a copy leaves the warning only when its place was looked at and holds none of the data. A missing record is "cannot tell". The dropped record of case O8 would break this. (b): the certificate always has its line. (d): the place goes only to the researcher's own screen.
- **R428 (1):** a computer without a record goes on saying so. (2): "none known" is only for the case that none is known. Today's line breaks (2) for R.
- **R429 (b, e, f):** "still holds" and "may still hold"; two seconds for a place; known places are shown. All kept.
- **R147:** what must go is decided once, at the destruction, and never worked out again. This bears on commit 2 (question 2). **R175:** a restored copy inherits the duty.
- **FR-681** (a person states that a copy is gone) stays listed. It would also end warnings on another computer.

Searched `LEDGER.md`, `LEDGER-INDEX.md`, `final-review-list.md` and `docs/adr` for: old copy, split, splitFrom, FR-A16, R379, R409, R428, R429, FR-682, FR-799, FR-1111, FR-1132. FR-1132 itself is not on the list in `the worktree work` yet.

## 4 The repair

### Commit 1 (needed). About 30 lines, two files. Tried: `proto.patch`

1. **`old-copies.ts:375`** `oldCopiesOfLibrary(deps, libraryId, also = {})`. A record also counts when
   - `also.projectId` is given and is in the record's `movedProjectIds` (the projects that move took), or
   - `also.ids` holds the record's own id.
2. **`retention.ts:1593`** (destruction): pass `{ projectId: what.projectId }`.
3. **`retention.ts:1726`** (later pass): pass `{ projectId: a.projectId, ids: new Set(left) }`. `a.projectId` is the project the destruction was made in, so a restored copy is served too.
4. **`retention.ts:1899`** (screen): pass `{ ids: new Set(byId.keys()) }`.
5. **`retention.ts:1580`** (clean-up): after the check of the notes, keep the record when a project it took is not in this library now. A new small function, `projectIdsAt(root)`, reads the `project.json` files and leaves out folders marked as moved away.
6. The comment at the top of `retention.ts` (:74-93), and one line in `docs/adr/0008-library-move.md` under "Consequences": old copies are found by project after a split.

**Why by project.**
- A project's id does not change in a move or a split [read: they copy files], and a restore always makes a new one (`repo/restore.ts:571`) [read; ran O10b: the ids differ]. So the same project id under two library ids comes from a split, or from a folder changed by hand. (One fault makes such a pair too, see section 7: after a second split a project that went away in the first comes back at the old place.)
- Every record has held `movedProjectIds` since the first version. So **libraries that were split before are mended at once, with nothing to convert**. Two splits, a later whole move and another computer's split need no extra rule [ran: O3, O4, O5, O9].
- It is also exact the other way. After the split the old id lives on at the part that went away. Its later old copies do not count for a project that never was there, also when their disk is unplugged [ran: O11].

**Why not another way.**
- *Copy the records to the new id, as FR-1111 does with the audit records.* It would not mend earlier splits, nor a split made on another computer. X would be listed twice and offered for deletion twice. And `deleteOldCopy` refuses a folder whose `library.json` has another id than the record (`move.ts:1760-1763`) [read].
- *Follow `splitFrom` in `library.json`.* It holds one step only and is written over by the second split (`move.ts:1500`). It also lies in the library folder, where anybody can change it.
- *Take every record of the computer.* Another library's unplugged disk would then raise a false "may still hold".

**Words.** None new, none changed. "An old copy of this library, left by the move of {date}" is true for R: on that date the folder was this library [think].

**What stays in the list.** After a split, a deleted record that took both P and Q is never dropped. It is not offered again (R409). It costs a few lines in the settings folder, a path among them, where R409 (a) lets a path be kept.

### Commit 2 (wanted, but it needs a ruling first). About 15 lines, two files. Tried: `proto-both.patch`

Commit 1 helps every destruction made after it, also in a library split long ago. It does not help a destruction **already made** in R by the app as it is: nobody looks again, because that destruction names nothing [ran: P2-1 fails with commit 1 alone].

- `retention.ts` `syncOldCopies` (:1816-1833): for each destruction, also take listed copies that took the project, are under **another** library id, are not named by it, and were made **before** the destruction. `settleOldCopies` (:1711) looks at them once. If one holds the data, or cannot be looked at, it writes the amendment that exists today for "a list checked later" (`oldCopiesCheckedAt`, `oldCopiesFound`).
- `destruction-record.ts`, the block that reads those two fields: accept them also when the destruction had not said "could not be checked".
- Tried: one amendment and no second one on the next pass; the warning stands; it ends when X is gone. X already gone: nothing is written. A copy made after the destruction, on an unplugged disk: no false warning. [ran: P2-1, P2-2, P2-3]
- The certificate file is never rewritten. Its line "none known" stays in it as written, and the amendment stands beside it with `status: "pending"` [ran]. A certificate can already differ so from its amendment today, after "could not be checked" [ran: O7].
- An older version of the app does not understand the later find: it shows no warning, as today, and harms nothing [read].

### One change with FR-1111, or a second?

**A change of its own.** FR-1111 writes a new thing before the switch, in `move.ts`. This one only reads better, in `retention.ts` and `old-copies.ts`. They share no line of the product, and neither needs the other. Since FR-1111 is being built now and touches the same service test file, put this on its finished tip as separate commits. If FR-1111 is held up, this one need not wait.

## 5 Tests first, each with the reason it fails today

In the test file unless said otherwise. The names in brackets are my scratch cases; each was seen to fail for the reason given [ran]. Not tried: the second half of T4, the "no path" part of T12, T14 and T15. For T11 the scratch case edits the list by hand (`movedProjectIds` of the first record) and removes a folder; build it from real moves if that can be done.

| # | Test | Why it fails today |
|---|---|---|
| T1 | Whole move, split, destruction in the part that stayed: X is named, the audit entry holds its id, the warning stands with X's place; X removed: the warning ends (O1) | status "none", no warning |
| T2 | Two splits, the project stayed twice (O3) | none named |
| T3 | Two splits, the project went away in the second: two copies named (O4) | one named |
| T4 | The part that stayed is moved whole: two copies named; each one deleted in turn, and the warning ends only after the second (O5) | one named |
| T5 | Destroyed before the split: afterwards the place is still given, no "no record" sentence, and it settles (O6) | no place; never ends |
| T6 | A damaged list at the destruction, readable again after it: the pass finds X (O7) | it records "nothing found" |
| T7 | X deleted by the app with remains, the rest removed by hand, the part that went away passes first: the record stays, the other's warning ends (O8) | no warning at all today; with items 1 to 4 and without item 5 it never ends |
| T8 | A split made on another computer (O9) | none named |
| T9 | Only X's `Backups` hold it (O13) | none named |
| T10 | Restore in the part that stayed: inherits, place, settles (O10) | nothing inherited |
| T11 | A copy named only because a backup in it could not be told, which never took the project: it still settles after the split (O16) | the record is not found; the warning never ends |
| T12 | `apps/library-service/src/move-finish.test.ts`: the routes from the move to the destruction; answer, certificates, state with sentence and place; no path in the library's files (S1) | answer "none", no warning |
| T13 | Commit 2: P2-1, and as guards P2-2 and P2-3 | P2-1: no amendment. The two guards are green today; say so in their comments. |
| T14 | An encrypted project, as T1 | expected as T1 [think]; not run |
| T15 | Two separate libraries. A copy of the other one, holding a file at the same path, with **its own** project's id: does not count | green today; a guard |

Guards that are green today: O2, O9b, O11 (its "not two" half), O12.

## 6 Must not change

| What | Held by |
|---|---|
| Another library's old copy does not count (R379) | the test file, `:204`. **Its made-up record gives another library's id together with THIS project's id** (`:211`), which the app cannot write. With commit 1 it fails, and only it [ran: run 2]. Change that one value to another project's id. The test then says what its name says, and it passes [ran: run 1]. See question 1. |
| A missing record on another computer is "cannot tell" (R409 a, R428 (1)) | `:289` (P1), `:513` |
| The certificate's lines and their cases (R409 b, R428 (2), R429 b) | `:362-383`, `:634-670` |
| Deleted records go when nobody names them | `:331` (P4), `:802`, `:817` |
| The library's own folder is no old copy of itself | `:554` |
| Bounded looks | `:608`, `:747` |
| A split's moved project | `:241`, `:396`, `:432` |
| Restores inherit (R175) | `:251` |
| No path in the library | `:113`, `:496`; `apps/library-service/src/server.test.ts:2228-2316` |
| Moves, and finishing cut moves | `move.test.ts`, `move-finish.test.ts` |

**Run with the trial in place** (both commits, the one value changed): 145 tests in 11 files (the destruction, retention, restore and old-copy files, and my scratch cases), all passed; 537 in `move.test.ts`, `reconnect.test.ts`, `move-finish.test.ts`, `server.test.ts`, passed, one skipped as before; the type check of `packages/library` gave no error [ran, run 2]. Commit 1 alone: 129 tests in 9 near files passed [ran, run 1].

## 7 Risks, size, open branches

- **More warnings, and truer ones.** In a library split before, a destruction now names copies nobody spoke of. That is the purpose.
- **Slower by a little.** Each more place costs at most two seconds, as today. The clean-up reads the project files only for a deleted record whose place is empty.
- **Two names for one folder.** A move that stopped, followed by a good one from the same folder, leaves two records with the same place, and both can be counted. Already so today [read]; no worse.
- **A damaged record without `movedProjectIds`** counts only under its own library id, as today, and is never dropped.
- **Somebody edits the list by hand:** outside every rule, as today.
- **The other split fault (FR-1138, the second split brings projects back).** After a second split, `splitFrom` names only the last id (`move.ts:1500`), so the mark in P's old folder is no longer accepted (`library.ts:202`), and P counts as an ordinary project there again [read]. Effects here: (a) that folder really holds P's data, and naming it is right; (b) `projectIdsAt` then counts P as present, and the clean-up in R may drop a deleted record that P's own library still names [think]. Best: repair FR-1138 first, or together. Add a case to T7 with two splits.
- **Commit 2 runs at every pass** and reads the list once for each destruction. Read it once for each pass when building.

**Size.** Commit 1: about 30 lines of product, half of them comments, and about 220 of tests. Commit 2: about 15 and 60. No screen, no route, no shared word.

**Branches.** No local branch changes `retention.ts`, `old-copies.ts` or the test file [ran: all local branches compared with `cf830f41`; no worktree has them changed and uncommitted].
- `wip/fr977-finish-cut-move` (`6f6d4094` when I looked last): contains this base; since then only `move-finish.test.ts` changed.
- `wip/fr967-latest-opening` (`0bfe9bec`): `repo/repo.ts`, `repo/state.ts`, `reconnect.ts`. No shared line.
- `wip/fr979-exports-stop` (`4d844c09`): exports and `repo/repo.ts`. No shared line.
- `wip/fr1111-split-records` (`97bc290f`, worktree `the worktree b-split`): FR-1111 is being built there now, uncommitted, in `move.ts`, `repo/audit-store.ts`, `move.test.ts`, `move-finish.test.ts` and ADR 0008. **Shared with this plan: only `move-finish.test.ts` (T12) and one line of the ADR.** It holds the newer line, so its finished tip is the best base.

Later runs of the trial with commit 1: all scratch cases but P2-1, which needs commit 2, passed [ran, run 3].

## 8 Planted faults for the two adversarial reviewers

I planted these six in the trial, one at a time. "Caught by" are my scratch cases [ran].

| Planted | Caught by |
|---|---|
| The destruction does not pass the project (item 2) | O1, O3, O4, O5, O8, O9, O10, O11, O13 |
| The later pass does not pass the project (item 3) | O7 |
| The later pass does not pass the named ids (item 3) | O16 |
| The screen does not pass the named ids (item 4) | O1, O6, O10 |
| The clean-up drops the record although a project is elsewhere (item 5) | O8 |
| Every record of the computer counts | O4, O5, O11, and the test "an old copy of another library does not count" |

More to plant (not run):

1. `projectIdsAt` counts a folder marked as moved away. Then the record is dropped too early. Note that T7 may not catch this from R's side; ask for a test there.
2. `movedProjectIds` compared with the restored copy's own id instead of the destruction's.
3. Commit 2: the "made before the destruction" condition taken out (P2-2 must fail); the later find written again at each pass; the find accepted for a copy already settled.

Points to attack:

- Encrypted projects, locked at the pass. A read-only library: nothing may be recorded.
- Can a warning end while X or a backup in X still holds the file? Try every order of opening the two parts.
- Can any record name a copy that never held the project?
- Two destructions of one project, one before and one after the split.
- X deleted by the app while the part that stayed is open. `deleteOldCopy` tells only a library with the record's id at once (`move.ts:1927-1934`); the other must learn it at its next pass.
- Does any path get into a certificate, an amendment, the audit log or a message?
- `pending-old-copies.json` missing, damaged, unreadable, at each of the four places.

## 9 Questions

**For the coordinator**

1. *Recommendation: yes.* May the made-up record in the test at `:211` of the test file name another project? The ruled behaviour, "another library's copy does not count", stays and is tested better. Without this change the project's id cannot be used, and the way over `splitFrom` leaves two splits unmended.
2. *Recommendation: yes, as a second commit with its own review.* May the app look once more at destructions already made in a part that stayed (commit 2)? R147 says that what must go is decided once, at the destruction. R409 (b) already allows a later look for a list that could not be read. Here the list was read, but wrongly. Without commit 2 those certificates stay untrue and nobody is told.
3. *Recommendation: yes.* Build this as separate commits after FR-1111, on its finished tip, and look at FR-1138 before it (section 7).
4. *Recommendation: list both, do not build here.* (a) A **restored copy** with its raw file, destroyed later: its certificate says "none known to this computer holds the destroyed data" and "backups: none", while X, and the backup it was restored from, hold the same bytes under the first project's id. No split is needed for it [ran: O10b]. (b) Raw files in `Exports` are not looked at and not mentioned, while the certificate says that it "covers the copies this app manages" [ran: O14].

**For the owner:** none. No word is new or changed. (If they are asked anything, it is whether they ever moved only some projects out of a library, as in FR-1111's question. The answer changes only how urgent this is.)

## 10 What I did not check

- No browser was started. Sentences on screens are read in the code; the state behind them was run.
- Encrypted projects after a split (T14). Windows and macOS. A real unplugged disk or a share that does not answer (a missing folder path stood in for it).
- The command line: I found no use of old copies or destruction there [read]; not run. The screens' own tests were not run; no screen file changes.
- The whole test suites: only the files named in section 6.
- The trial was run on `cf830f41`, not on later tips of the FR-977 branch.
- An unfinished split together with an older X, beyond the existing tests.
- Old copies on another computer: one settings folder for each "computer" in one test, no second machine.
- The service was run for the first split and the destruction only (S1). The other cases were run in the library.
- FR-1138's effect on the clean-up was read, not run.
