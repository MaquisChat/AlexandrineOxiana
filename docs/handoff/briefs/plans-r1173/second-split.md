# Plan: FR-1138 — a second split brings the projects of the first split back

> Written 25 December 2026 UTC by a planner and corrected by a second reader; FR-1138 (R1173). The corrections and the rulings at the end count more than the text above them. "(session folder)" was a folder on that session's machine and is gone.

Read and run on `97bc290f` (worktree `the worktree p-split`), and the trial also on `64637340` (FR-1111 built). No file of the repository was kept changed.
Marks: **[ran]** I ran it and saw it. **[read]** I read it in the code. **[think]** I infer it.

Short paths: `library.ts`, `move.ts`, `old-copies.ts`, `retention.ts`, `restore-record.ts`, `index/…`, `repo/…` are under `packages/library/src/`. Line numbers are those of `97bc290f`.
Runs and scratch files, all in `(session folder)/twice/`: `run-base.log` (the product), `run-fix.log` (the trial, the existing tests, the planted faults, then the trial on `64637340`), `lib.ts.txt` and `svc.ts.txt` (scratch tests), `proto.py` and `proto.patch` (the trial), `run.sh`, the `.full` files (whole output).

Names in the examples: a library holds A, B, C, D. Split 1 takes A and B to N1. Split 2 takes C to N2. D stays in the old place.

**In short.** The fault is real, in the library and through the service's routes [ran]. The repair is one more field in `library.json`, written in the same single write in which the split gives the old place its new id. About 25 lines of code in two files. No new word. My 27 scratch cases (26 in the library, one through the routes) ended as wanted, and 445 existing tests in six files stayed green [ran]. Libraries that were split twice before the repair are **not** changed by it: the copies stay visible, because the app cannot know whether somebody needs them. That is the one question for the owner.

## 1 What a person sees or loses

### After the second split, in the library that stayed

| Where | What happens | Proof |
|---|---|---|
| List of projects (`GET /projects`) | A and B stand beside D again. Nothing says that they are old copies. The library is open for changes, with no warning. | [ran, library TW 1 and routes TWS] |
| Sources and search | A's sources are listed, and a text search in A finds them. | [ran, TWS: 200, one hit] |
| Audit log, "Verify" | A and B are "found altered" (`audit.anchor-missing`), because this computer has no record of them under the new id. Right after opening, the app has already **written into the copies**. | [ran, TWS, TW 15] |
| Check of the library | It covers A and B as projects of this library. | [ran, TWS: 2 projects, 1 with the repair] |
| Backups | A backup of the copy can be made [ran, TWS]. The daily backup runs for every listed project (`apps/library-service/src/state.ts:3307-3335`) [read], so copies get backups that nobody asked for. | |
| Command line | It lists the projects of the same opening, so it shows them too. | [read] |

### When somebody works in such a copy

| Step | Result | Proof |
|---|---|---|
| A PDF is attached to A in the old place | Taken. A at N1 does not get it. Now there are two different A's with the **same project id**. | [ran, TWS: 3 sources here, 2 at N1; TW 2] |
| The rest is moved whole | A and B go along. The mark is never copied (`move.ts:599`), so at the new place nothing at all tells that they were copies. | [ran, TW 2, TWS] |
| The rest is split a third time, and A is chosen | A goes to N3 as an ordinary project. The mark of split 1 is written over by the mark of split 3. | [ran, TW 3] |
| Any third split | Now C stands up again, for the same reason. | [ran, TW 3, TW 14 before the repair] |
| A backup of the copy is restored | An ordinary new project "A (restored …)" with a new id, here and at N1. It carries the old `MOVED.json` inside. It is visible. | [ran, TW 10] |
| "Delete the old copy" of split 1 is asked for **after** split 2, by the package's own function | It deletes the copy's `project.json` and all unchanged files, and keeps the changed ones. **What the person added stays as loose files in a folder without a project.** The next opening says that A and B are damaged, also when nobody worked there. | [ran, TW 4, both cases] |

The last row cannot be reached from a screen today: the service keeps the token of the last finished move only (`routes/libraries.ts:516-518`, `state.ts:1783`) [read]. It shows how fragile the state is.

**Nothing is deleted by the fault itself.** The loss is: work goes into an outdated copy, two versions grow apart, and private data of a project that left is searchable, backed up and moved on.

### Other ways into the same state

| Case | Today | With the repair |
|---|---|---|
| The library was moved whole first, then split back into the old place, then split again | A and B come back [ran, TW 12] | They stay away [ran] |
| Three splits, each taking one | Each split brings back what the one before the last took. A later whole move takes them along. [ran, TW 11] | Only D stays, and only D is moved [ran] |
| The old folder is copied by hand after two splits, file times kept | A, B, D [ran, TW 8] | D [ran] |
| The same, file times not kept: `project.json` is newer than the mark | Every marked project comes back, also after **one** split [ran, TW 8, TW 9]. This is FR-071, graded minor. | Unchanged. See 4. |
| Restore | A restore makes a new project with a new id in a new folder. No mark hides it [ran, TW 10]. | A cannot be backed up here any more; it is not there [ran] |
| Split 2 is cut half-way through its marking | The old place opens read-only as moved, C2 and D shown. After finishing: A and B are back. [ran, TW 5] | After finishing: D only [ran] |
| Split 2 is cut later | A and B are back at once [ran, TW 5] | D only, at once [ran] |

## 2 Cause

- A split leaves a `MOVED.json` in each moved project's folder. It names the library id of that time (`move.ts:1482`) [read].
- `projectMovedAway` believes a mark only when it names the library's present id or its `splitFrom` (`library.ts:202`) [read].
- `splitFrom` holds one id. Each split writes over it (`move.ts:1500`) [read].

After split 2 the library has id 3 and `splitFrom` = id 2. The marks of A and B name id 1.

### Every reader

**`splitFrom`** has one reader: `library.ts:202`. It has one writer: `move.ts:1500`. [read: searched all packages, apps and services]

**`projectMovedAway`** decides in seven places [read]. All seven are repaired by repairing the one function.

| Reader | What it decides |
|---|---|
| `repo/state.ts:756` | which projects the library has (service, command line, audit, backups follow from it) |
| `repo/state.ts:274` | which damaged project folders are said |
| `index/changes.ts:49` | what the search index, its rebuild and the check of the library look at |
| `move.ts:564` | what a move plans, asks the rules of, copies, or leaves (`projectsMovedAway`) |
| `repo/attention.ts:632` | whether a folder is an unknown project |
| `restore-record.ts:197` | whether a folder counts as a project's remains |
| `move.ts:795, 928` | through `move.ts:564`: the plan's and the move's own lists |

**`MOVED.json` itself** is also read, with its own rules, by [read]:

- `library.ts:314`: the mark at the top of a whole old copy. `repo/state.ts:172`, `reconnect.ts:214, 603, 780` and `state.ts:671` of the service also look only at the top. Not touched.
- Finishing a cut move: `move.ts:515, 1213-1216, 1235, 1370-1374, 1388, 1400`, and `old-copies.ts:279, 317, 345`. **Each needs the mark of its own move, unchanged.** This decides against way 2 below.
- `retention.ts:1546`: leaves the mark out when it asks "does the place still hold data?".
- Destroying raw data looks for old copies by this computer's list, the project's id and the file paths (`retention.ts:1408-1445`). It does not ask whether a folder is marked. So N1's destruction still finds the folder in the old place, before and after the repair.
- `move.ts:1806-1871`: deleting an old copy goes by the move's own list and checksums. It does not ask whether the project is living again. That is why TW 4 goes wrong.

### A mark whose `project.json` is newer

The rule (`library.ts:203-204`) means "somebody changed the project after it moved, so it is a living project". It is the only protection for real work there. I keep it.
But it is weak in both directions. Adding a source does not touch `project.json` [ran, TW 15: only the audit log and the change log of A changed]. And a copying tool that does not keep times makes every mark invalid [ran, TW 8]. So a newer `project.json` proves no work, and an older one proves no rest.

## 3 Since when, and the rulings

- **Since 10 November 2026, 00:44 UTC**, commit `7cd631c5`. It brought `splitFrom` and `projectMovedAway` together [ran: `git log -S`].
- **R33** (`LEDGER.md:106`): a split marks the moved project folders, and the library treats them as not its own. A second split is not mentioned. The fault breaks this ruling.
- **Task 13, round 2** (`LEDGER.md:109`): "marker validation" (N2). A mark that is not valid makes an ordinary project. This is the rule "a planted mark hides nothing".
- **Task 13, deferred** (`LEDGER.md:111`): "marker validity depends on mtimes" = **FR-071**. Graded D (minor) in `final-review-triage.md:267`. `task54-wb2-review.md:43` (M5) describes two writable copies of one project after copying by hand, and leaves it minor. It does not know the second split.
- **R583, R590 (N1, N3)**: a finishing needs the marks it recorded, or it refuses. Binding for the repair.
- **R607, R610**: the mark carries the move's id. Older versions read only the library id and the date.
- **R804, R806**: the FR-803 rule for a folder without `project.json` under a *top* mark. Not touched.
- **FR-1111** (built, `64637340`): records of the audit logs go only to projects that really stay.
- **ADR 0008, line 50**, writes the present rule down: "its libraryId is this library's id or `splitFrom`". It must be changed with the repair.

I found no ruling that saw or accepted a second split. Searched `LEDGER.md`, `LEDGER-INDEX.md`, `final-review-list.md`, `final-review-triage.md`, the review papers and `docs/adr` for: splitFrom, MOVED.json, movedAway, moved project, splits, second split, twice, FR-071, FR-1138. FR-1138 has no entry there yet.

## 4 The repair

### What to build (`proto.patch`)

1. **`library.ts:32`**, `LibraryJson`: a new optional field `movedAway?: string[]`. It lists the projects that splits took away from this library, the last split's and all earlier ones'. `splitFrom` stays as it is.
2. **`library.ts`**, a small function `movedAwayKey(library id in the mark, folder name or project id)`: a SHA-256 digest. Two entries for each project: one for its folder, one for its project id. And `projectIdIn(folder)`, which reads the id from `project.json`.
3. **`library.ts:202`**: a mark that names neither the present id nor `splitFrom` counts only when **this folder, or the project in it, is listed together with the library id that the mark names**. The rule about a newer `project.json` stays.
4. **`move.ts:1500`**: the same single write that gives the new id and `splitFrom` also writes `movedAway`. A new function `movedAwayKeys` beside it collects: the folders this split moved (`sw.movedFolders`), and those that were already away when the split was planned (`sw.projectsMovedAway`, in the journal since the first version). It reads the older marks and never writes them.
5. ADR 0008, lines 43 and 50.

### Why this is safe at each step (R26)

Everything hangs on one write that is replaced as a whole.

| Moment | State |
|---|---|
| Before it | `library.json` is the old one. All older marks count as before. |
| After it | New id, `splitFrom` and the list are there together. There is no moment in between. |
| Cut before it, finished later | The list is made from the journal and the marks, again, with the same result. |
| Cut after it, finished later | The write is skipped, as today (`move.ts:1499`). |

[ran, TW 5: cut at seven points, the old place opened in between, finished from another process number. A and B never came back.]

If an older mark cannot be read at that moment, it is listed under the split before. The move does not stop. [ran, TW 18: right after two splits. With three or more splits this guess can name the wrong one; then that project comes back and is visible, as today.] [think]

### Older versions of the app

| Who made the splits | What the repaired app shows |
|---|---|
| repaired, then an older one | Right. The older one keeps the field, because it writes back what it read (`library.ts:286`, `move.ts:1500`) [read]; the state was written by hand and opened [ran, TW 13] |
| repaired, then an older one **twice** | The project taken by the middle split comes back [ran, TW 13]. The older version leaves nothing that could be listed. |
| older, then repaired | Right: `splitFrom` and the marks are read at the second split [think; the same path as TW 14, where C is listed] |

An **older** version that opens a library split twice still shows A and B. Only way 2 would help there, at a price I would not pay.

### Why digests, and why the folder and the project

- The new place gets a copy of `library.json`, and with it the list. After a split a person may give N2 to somebody else. A list of folder names would tell that person the names of projects that are not theirs. The digests show no name [ran, TW 1: no folder name in the file]. Somebody who already knows the library id and guesses a name could check the guess [think].
- **The folder name** is needed because `project.json` can be gone: "Delete the old copy" keeps a folder in which a file was added later. By the project id alone, such a folder would then be called damaged. [ran, TW 17]
- **The project id** is needed because people rename leftover folders. By the folder alone, A came back after such a rename [ran, `run-fix-folder-only.log`, TW 17: before and after].

### A planted or copied mark

| A `MOVED.json` laid into the living project E, after two splits | Hidden? |
|---|---|
| The mark of split 1, copied from A's folder | **No** [ran, TW 7] |
| A mark that names another library; not JSON; empty | No [ran, TW 7] |
| The mark of split 2, copied from C's folder | **Yes, as today** [ran, TW 7, before and after] |
| After one split, the mark of that split | **Yes, as today** [ran, TW 7 `afterOne`] |

So the repair does not widen the hole. **The last two rows are an older fault, and the strict rule in the brief does not hold for it today.** There is a nearer way into it: somebody puts A's folder from the old place, by hand and with its times kept, in place of A at N1. The mark names N1's own id, and A vanishes at N1 without a word [ran, TW 16]. I do not repair this here. See question 3.

### Other ways, and why not

| Way | Why not |
|---|---|
| **1. A plain list of all earlier ids** (`splitFrom` for each) | The simplest: about 8 lines. But then one copied mark of *any* earlier split hides *any* living project. The planted fault "any folder" shows it: E vanishes [ran]. This is just what must not be. |
| **2. The second split writes the older marks anew** with its own id | Also helps older versions. But the older marks belong to the moves that wrote them. If split 1 is not finished at N1 yet, which can be the case while the old place already works on [ran, TW 6], the finishing at N1 then refuses for good: "mark-missing" (R590 N3) [ran, TW 6b]. It also needs many writes, in folders which this split may not touch (`move.ts:1453-1456`). |
| **3. Remove the leftover folders at the second split** | Deletes data without being asked. Never. |
| **4. Believe a mark when a `library.split` entry in a remaining project names its move** | Needs no new field, and would reach libraries split before. But it reads audit logs for every folder at every opening, marks before 25 November carry no move id, and it hides copies in which somebody has worked. |
| **5. A file of its own for the list** | Two files must then agree after a crash. Each move, deletion and older version would have to know the file. |

### Libraries split twice before the repair

**They stay as they are.** The repaired app lists only what is hidden when a split begins. A, visible and perhaps worked in, stays visible, also through later splits. [ran, TW 14: A, B and D before and after a third split; and C no longer comes back]

What can be known about such a copy:

| Source | What it tells | Limit |
|---|---|---|
| The mark in the folder | The library id and date of the move. Since 25 November also the move's id. | Anybody can copy it. |
| `library.split` in the log of a project that stayed (D) | The move's id, and the ids of the projects that went. It matched A's mark. [ran, TW 15] | Proves "this project was moved from here". Not what happened since. |
| This computer's list of old copies, with a checksum of every file | Where the project went, and whether each file is still the one that was moved. The move's id matched. [ran, TW 15] | Only on the computer that made the split, and only while the entry is there. |
| `library.move` at the new place | The project arrived there. | Only if that place can be reached. |

**Can an untouched copy be told from one that somebody worked in?** On the computer that made the split: yes, file by file.

- B, untouched: only the audit log differed, with one more line, `audit.anchor-missing`. The app wrote it by itself. [ran, TW 15]
- A, worked in: the change log differed too, and two new files were there. [ran, TW 15]
- So "untouched" would be: every file as it was moved, nothing added, and in the audit log only lines the app writes by itself. The daily backup also writes lines [read].

**But untouched does not mean unneeded.** The person may have deleted N1, because A was plainly there in the old place. Then the copy is the only one. So the app must not hide it by itself. On any other computer it cannot be told at all. This is question 1.

## 5 Tests first

In `move.test.ts` unless said otherwise. My scratch cases can be the start (name in brackets). "Fails today" was seen [ran] unless marked.

| # | Test | Why it fails today |
|---|---|---|
| T1 | Two splits: the library has D only; the index entries, the plan and `projectsMovedAway` agree; the older marks are byte for byte as before (TW 1) | A, B, D |
| T2 | Two splits, then a whole move: the new place has D only (TW 2, TW 11) | A and B go along |
| T3 | Three splits, one project each; each new place holds its own project only (TW 11) | each split brings one back |
| T4 | The second split cut at each of the seven points, the old place opened in between, then finished (TW 5) | A and B back after the finishing; for the later cuts at once. The first cut is green today: a guard. |
| T5 | A split back into the emptied old place, then a second one (TW 12) | A and B back |
| T6 | "Delete the old copy" of split 1 after split 2: no project is called damaged, nothing is left over (TW 4) | two damaged projects |
| T7 | A copy of the folder with its times kept (TW 8, first half) | A, B, D |
| T8 | A moved folder renamed by hand; and one whose `project.json` is gone (TW 17) | A back [ran: visible under its new name] |
| T9 | An older mark that cannot be read while the second split writes (TW 18) | A back [think: in my first run the test was set up wrongly; the planted fault shows that it catches the missing line] |
| T10 | A library whose second split was made by an older version: the list of the first one stays and counts (TW 13) | no list |
| T11 | No folder or project name stands in `library.json` (add to T1) | green today; a guard |
| T12 | `apps/library-service/src/move-finish.test.ts`: two splits through the routes; the list of projects; 404 for A's sources; the check counts one project; then the whole move (TWS) | A listed, 200 |

Guards that are green today, or that hold what must not change. Say so in their comments:

- G1: the mark of an earlier split copied into a living project hides nothing; another library's, a torn and an empty mark neither (TW 7).
- G2: a newer `project.json` still brings a project back, after one split and after two (TW 9).
- G3: split 1 not finished at N1 while split 2 is made: N1 is still finished (TW 6).
- G4: a library split twice before (field taken out by hand): after a third split nothing that was visible has gone (TW 14). Today the test fails only because C also comes back.
- G5: a damaged field (text, null, numbers, plain names) counts as empty; the library opens (TW 13).

FR-1111's test of two splits (`move.test.ts:3652` on `wip/fr1111-split-records`) says in a comment that A and B "wrongly stand in this library again". After this repair the comment is untrue. Let the test look at the whole library then.

## 6 Must not change

| What | Held by |
|---|---|
| One split: moved projects are gone, those that stayed are there | `move.test.ts:1295` |
| Finishing a cut split; the marks are needed (R590 N3) | `move.test.ts:1904-1955, 2064, 2160, 2391`; `move-finish.test.ts:641` |
| A mark of another library, or one older than its `project.json`, makes an ordinary project | `move.test.ts:1426` |
| Folders moved away earlier are kept when an old copy is deleted | `move.test.ts:1558` |
| Destroying raw data finds old copies | `retention-old-copies.test.ts` |
| Which folders are damaged projects | `repo/damaged-project.test.ts:422-519` |
| Reconnect and the top mark | `reconnect.test.ts:210, 369` |
| Every word on every screen | no file of a screen, a route or the command line changes |

Run with the trial in place [ran]: `move.test.ts`, `library.test.ts`, `reconnect.test.ts`, `retention-old-copies.test.ts`, `repo/damaged-project.test.ts`, `move-finish.test.ts`: 445 passed, one skipped as before. The type check of `packages/library` gave no error.

## 7 Risks, size, open branches

- **The list stays when it is no longer needed.** A few digests of 64 letters. After a whole move it names folders that are not there. Harmless, because it counts only together with a mark that names the right library id.
- **A person may miss A after the update? No.** The repair hides nothing that is visible today (G4).
- **A little more reading.** Only for a folder whose mark names an older id, and only when its folder is not listed.
- **Somebody edits `library.json`** and adds digests, together with a planted mark: a project could be hidden. Whoever can do that can change the id there today with the same effect [think].
- **A hidden project with the same id inside another folder:** if somebody copies A's marked folder to a second name, both stay hidden. So it is after one split today [think].
- `library.json` has a new field. `formatVersion` stays 1. Older versions open it as before [read].

**Size.** About 25 lines of code and 25 of comments in `library.ts` and `move.ts`. About 200 lines of tests. Two lines in ADR 0008. One commit.

**Branches** (`git worktree list`; every worktree looked at for changes in `library.ts` and `move.ts`) [ran]

| Branch | Shared lines |
|---|---|
| `wip/fr1111-split-records` (`d0b10cde` when I looked; FR-1111 and FR-1112 are committed there) | The only one that changes the same two files. In `move.ts`: the imports, `executeMove` near `:938` and `:1060`, the `remainingLibraryId` line at `:1089`. Mine: the import at `:29` and `markOld` at `:1500`. In `library.ts`: theirs `:18`, `:62`, `:316`; mine `:1`, `:32`, `:188-206`. No line is shared. ADR 0008: different lines. **Build on its tip.** `proto.patch` applies there as it is [ran: check only]. On `64637340` I ran it: my 27 cases and all 320 tests of `move.test.ts` and `move-finish.test.ts` passed [ran]. |
| `wip/fr967-latest-opening`, `wip/fr977-finish-cut-move` | Already contained in `97bc290f` [ran]. |
| `wip/fr979-exports-stop` | Does not change these files. The patch applies there [ran: check only]. |
| Lists kept under the old id (`plans3/old/plan.md`, FR-1132) | No shared line: `retention.ts` and `old-copies.ts`. But its new `projectIdsAt` "leaves out folders marked as moved away". Without this repair it would take A for a project of the old place after a second split, and drop the record of an old copy too early [think]. **So build this one first**, or say so in its test T7. |

## 8 Planted faults for the two adversarial reviewers

I planted these six in the trial [ran]:

| Planted | Caught by |
|---|---|
| The earlier splits are left out of the list | 18 cases |
| An unreadable mark is left out instead of listed under the split before | TW 18 |
| Any listed library: the folder and the project are not compared | TW 7, TW 14 |
| The project id is not looked at | TW 17 |
| The folder is not listed | TW 13, TW 17 |
| This split's own projects are left out | TW 13 only. Keep T10; no other test needs this line. |

More to plant (not run):

1. The list written in a write of its own, before or after the new id. T4 must fail; if it does not, a cut between the two is missing.
2. The list added to what was there before, instead of made new. Then a project that is living again (G2) stays listed.
3. A plain folder name written instead of the digest (T11).
4. The older mark written anew with the new id (G3).
5. The rule about the newer `project.json` taken out for listed projects (G2, after two splits).

Points to attack:

- Can any project that is visible before the update, or before a split, be gone afterwards? Try worked-in copies, restored copies, a project given the folder name of one that left.
- Encrypted and locked projects among those that left first.
- Split 1 unfinished, split 2 made, both then finished, in both orders.
- Names that differ only in capitals or in the form of an accent, on macOS and Windows.
- Folder names of the first split that a new project takes after the leftover folder was removed by hand.
- Two computers that take turns with splitting one library on a shared disk.
- Does a name reach `library.json`, a log or an answer?

## 9 Questions

**For the owner**

1. *Recommendation: change nothing in libraries that were split twice before the repair, unless you have such a library. Then tell us, and we look at it together.*
   Did you ever move only **some** projects out of a library, and later again some projects out of the part that stayed? If yes, the projects of the first time stand in the old library again, although they live at their new place. The repair stops this for the future. It does not take the old copies away, because the app cannot know whether you have worked in them, or whether the new place still exists. The app could show which ones are such copies, and offer to put them away. That would need a new sentence and a new button. We would propose the words to you first.

**For the coordinator**

2. *Recommendation: yes.* Build this straight after FR-1111/FR-1112, on the same branch's tip, and before FR-1132 (section 7).
3. *Recommendation: list it as a fault of its own, do not build it here.* A mark of the **last** split, or one that names the library's own id, copied into a living project hides that project without a word (TW 7 `afterOne`, TW 16). It is older. The new list makes a stricter rule possible: where a library has a list, believe only what is listed. But a library whose last split was made by an older version has an incomplete list, and there the strict rule would bring projects back. It needs its own thinking.
4. *Recommendation: list it.* FR-071 (a copying tool that does not keep times brings back every project that left, after one split too) has the same effect as this fault. It was graded minor. With FR-1138 graded grave, the grade should be looked at again. The list could help there as well.
5. *Recommendation: list it.* "Delete the old copy" does not ask whether the project it deletes from is a living project of the library that is there now (TW 4). No screen reaches this today.

## 10 What I did not check

- No browser was started. What a screen shows is inferred from the routes' answers.
- The command line was read, not run. The daily backup was read, not run; I made a backup by the route.
- A destruction of raw data after two splits: by reading only. Also what a destruction inside a revived copy then says of N1.
- Encrypted projects, Windows, macOS, a shared disk with two computers, a really full disk.
- An older version of the app was not started. Its `library.json` was written by hand, as its code writes it.
- The first half of "older, then repaired": not run with a split made by older code.
- More than three splits; a very large number of projects.
- The whole test suites: only the files named in section 6.
- Uncommitted work in other worktrees: looked at for `library.ts` and `move.ts` only, at one moment.

---

## Corrections from the check

By the second reader, 25 December 2026. Where this part and the text above differ, this part counts.
Files, all in `(session folder)/twice/check/`: `chk.ts.txt` (my scratch cases, "CK"), `run-1.log`, `run-2.log`, `run-3.log`, `guard.patch` (**the trial with C1 in it; start from this one, not from `proto.patch`**), `run.sh`, the `.full` files.

**Verdict.** The fault, its cause and the repair hold. One change to the plan is needed (C1). The other points correct single statements.

What I ran, beside the cases above [ran]:

| Case | Today | With the repair |
|---|---|---|
| CK 1: locked encrypted projects leave first, second and last; one folder is renamed afterwards | they come back | they stay away; nothing is called damaged |
| CK 3: 14 random libraries, 54 splits, cut at random points, finished at once or later, new projects in between; compared with a plain list | 66 wrong lists | 0 wrong |
| CK 6: a new project "A" and a restored "A" after A has left; then a third split | C comes back | both new ones stay visible |
| CK 7: a library already in the bad state; the old copy of A is itself split off; then one more split | each split brings one back | nothing that was visible vanishes, except what was moved |
| CK 8: EIO before the first mark; a full disk after the last mark; opened by a second computer; its lock held there; a copy of the marked folder under another name | A and B come back | right in each case; the finishing refuses while the other computer holds the lock |

**C1. This changes the plan: `library.json` may be written only while it still carries the id of the library that was split.**
There is one way in which the repair above still brings projects back [ran, CK 2 with two and three later splits, CK 9].

1. Split 1 writes everything into the old place. But the note "mark-old is done" cannot be written at the new place (disk full, drive unplugged).
2. The old place opens for changes, rightly. The person splits it again, once or more.
3. Later N1 is opened, and split 1 is finished. `markOld` runs again. It sees an id that is not split 1's (`move.ts:1499`), and writes split 1's id and split 1's short list over the newer ones.

- Result: projects of the later splits come back. With one later split no project comes back.
- In CK 2, with one later split too, the old place also gets back an id that the next new place already has: **two living libraries with one id** [ran: `sameIdAsNewPlace`]. This part is older than the repair and happens today.
- CK 9 is the same with two computers: split 2 is cut half-way here, another computer splits on, then split 2 is finished here.
- So "there is no in-between state after a cut" is true for one split, not when a later split came between.

The repair is one line in `markOld`, before the `if` at `move.ts:1499`:

```ts
if (meta.libraryId !== j.libraryId && meta.libraryId !== sw.remainingLibraryId) return;
```

It also skips the line that registers the old place under the outdated id (`move.ts:1502`). With it all CK cases pass, and so do the colleague's 27 cases and the 445 existing tests of the six files (472 passed, 1 skipped); the type check of `packages/library` is clean. On `d0b10cde` (FR-1111 and FR-1112) it applies; the CK cases and all 342 tests of `move.test.ts` and `move-finish.test.ts` pass, and the type check is clean [ran].

Add two tests: **T13** (CK 2, with two later splits; also expect that the old place's id does not change) and **T14** (CK 9).

**C2. A small price of C1, to be listed, not built.** When split 1 is finished after split 2, the entry `library.split` of split 1 does not reach the audit logs of the projects that stayed. The library's sentence says that it "is kept on this computer and recorded when the library is next opened here". It is kept under an id which the old place no longer has, and after the next opening it was not in the log. This is so today whenever the step was recorded [ran, CK 10]; C1 makes the rare unrecorded case behave the same. No person sees the sentence on this path: the service does not use the finishing's warnings (`state.ts:673-679` of the service) [read].

**C3. The digests do not keep a name secret; section 4 says too little.** The file at N2 holds the list and, beside it, `splitFrom`, the very id that the digests of split 1 are made with. So anybody who has N2 can test guesses. I found "A" and "B" from N2's `library.json` alone, and "Zed" was rightly not found [ran, CK 4]. No name stands there in clear, but a short or likely name (a person's name) can be confirmed. Today N2 gives no such hint. The builder's comment must not say that names are safe, only "no name in clear". The plan stays as it is; whether this is good enough is a question for the coordinator (C9).

**C4. "The repair hides nothing that is visible today" is not true for one step done by hand.** Somebody copies A's marked folder, with its file times, from the old place into the library that later moved on whole (a rescue, when N1 is lost). Today A is visible there. With the repair it is hidden without a word, until `MOVED.json` is taken out of the folder [ran, CK 5]. By the code it is the same today after a single split [think]. I accept it: it is the rule of one split. But the sentence in section 7 and guard G4 hold only for libraries as they are at the update, not for folders laid in later.

**C5. One reader is missing in section 2.** A whole move writes the list of the folders that were already away into this computer's record of old copies (`move.ts:1073`, `old-copies.ts:38`). Deleting the old copy (`move.ts:1808`) and the look for remaining data (`retention.ts:1537`) skip those folders. After the repair A and B are in that list. This is right: each still has the record of its own split. No change.

**C6. No word is new or changed. But one sentence becomes less exact at a new moment.** Case: two splits, then a whole move, then "Delete old copy".

- Today A and B go along and are deleted at the old place with the rest.
- With the repair they stay on the disk there (TW 11: `Projects` is left). The screen still says "The library at its old place will be deleted." and "The old copy was deleted." (`MoveLibrary.tsx:253, 444`) [read].
- The answer names the folders (`movedAwayKept`), but the screen does not show them.
- It is already so for the projects of the last split, today. So it is not a reason against the repair. A sentence about it would be a new word: the owner's.

**C7. A note in the records is left out above.** Point M5 of the review `docs/review/final-review/task54-wb6-review.md:46`, listed as FR-655 (WB6 M5) in `docs/review/open-items-2026-12-25.md:114`: before a move the screen does not show which project folders were moved away earlier and will stay. After this repair that list is longer, and right. It belongs with C6. R646 and R647 (FR-760: marks without a move's id) also touch these marks; the repair does not conflict with them. I found no ruling that accepts the fault either.

**C8. Planted fault 2 of section 8 is caught by no test.** I planted it (the list added to the older one instead of made new): all 26 library cases (TW 1 to 18) and the 11 CK cases that existed then stayed green [ran, `run-2.log`, "union"]. So either say in the test plan that nothing holds this choice, or add a test that expects the exact list after a project came back to life and a further split was made. Making the list new is still the better way.

**C9. Question for the coordinator (from C3).** *Recommendation: accept it and list it.* The way to avoid it: leave the field out of the `library.json` that a new place gets. The new place does not need it, because marked folders are never copied. But that file is compared with the old one byte for byte during the check of the move, so it costs more code in a sensitive place.

**Not checked by me:** the routes and screens after C1 (only `move-finish.test.ts` and the colleague's route case ran with it); a drive that hangs (the new code only adds reads of small files beside those the move makes already, under the same lock; a read that fails is caught, one that never answers would hold the split as any other read does [read]); a lock lost in the very moment of the write; Windows and macOS; a real older version of the app; planted faults 1, 3, 4 and 5; the colleague's six planted faults were not run again.

## Rulings of the coordinator (25 December 2026, 21:15 UTC; they count more than everything above)

1. Built with C1, starting from `check/guard.patch`: `library.json` is written only while it still carries the id of the library that was split. T13 and T14 are part of it.
2. The digests at the new place are accepted (C3, C9). The comment says "no name in clear", never "secret"; the limit goes into the list.
3. C2 is listed, not built. C6 is listed with FR-655 (WB6 M5); no new sentence.
4. C8: a test of the exact list is added, so that planted fault 2 is caught.
5. Nothing is done for libraries that were split twice before; that is the owner's question.
6. Built on the finished tip of `wip/fr1111-split-records`, before FR-1132.
