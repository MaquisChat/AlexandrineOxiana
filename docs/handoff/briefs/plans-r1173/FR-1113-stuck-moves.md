# FR-1113: a move that was cut short can be finished again, whatever the library still had to tidy

> Written 25 December 2026 UTC by a planner and corrected by a second reader; FR-1113 (R1173). The corrections and the rulings at the end count more than the text above them. "(session folder)" was a folder on that session's machine and is gone.

Base: `cf830f41` (worktree `the worktree p-stuck`, detached). Line numbers are those of `cf830f41`.
Marks: [ran] I ran it and saw it. [read] I read it in the code. [think] I infer it.
Files beside this paper: `repair.patch` (the tried repair with its tests), `lib.txt` (first run, today's code and then the repaired code), `r3.log` (tests, tests around it, planted faults), `svc-today.log` (tests around it on the REPAIRED code, in spite of its name), `types.log`, and the scratch tests `stuck*.scratch.test.ts`.

**In short.** The move's own opening of its new place tidies nothing any more. The first ordinary opening tidies. It is one switch in `repo.ts`, widened from the one FR-977 built. The check of the finishing stays as strict as it is. No new or changed word. Libraries that are already stuck stay stuck (section 1, question 1).

## 1 What a person sees or loses

**The two known states, today** [ran, `lib.txt` and through the service]

| State | Library: finishing, twice | Service: open, twice, and Reconnect, twice | Old place |
|---|---|---|---|
| (1) old backups removed, audit entry still waiting | refused, `files-differ`, count 2, both times | read-only, `move-not-finished-files-differ`, count 2, each time | read-only, `moved` |
| (2) `Backups/backups-moved-away.json` cut off | refused, `files-differ`, count 1, both times | the same with count 1, each time | read-only, `moved` |

- The person reads the sentence of `packages/ui/src/components/StatusBanner.tsx:219-220`: the move has not finished, the old copy still holds every file, both copies are kept, the library is open read-only [read].
- Nothing is lost. The old copy was whole in every state I made (`oldWhole: true`) [ran]. But no copy can be changed any more, and no button leads out [read].
- One more cut is enough: it does not matter whether the move itself or an earlier finishing was cut after the audit step [ran, both ways for each state].

**Everything an opening tidies, settles or rewrites in the library folder**

"Stops" = today the finishing is refused at every opening. "Free" = with the tried repair it finishes and the first ordinary opening tidies.

| # | What | Where in the code | File that changes at the new place | Stops today? | With the repair |
|---|---|---|---|---|---|
| 1 | Removal of backups without its audit entry | hook `export/backup.ts:2360`, `settlePrune` | `backups-state.json`, one line `backup.prune` in the audit log | yes, 2 [ran] | free [ran] |
| 2 | Record of moved-away backups, cut off | hook `export/backup.ts:2355` | the record is removed | yes, 1 [ran] | free [ran] |
| 3 | The same record, valid | the same | the record and `backups-manifest.json` | yes, 2 [ran] | free [ran] |
| 4 | A backup cut while it was written | hook :2360, `settleCreate` | the temporary archive is removed, `backups-state.json` | yes, 2 [ran] | free; "backup failed" then shows, as after any opening [ran] |
| 5 | A backup finished but not yet listed | the same | `backups-manifest.json`, `backups-state.json` | yes, 2 [ran] | free [ran] |
| 6 | Folder `Projects/.creating-*` | `sweep`, `repo.ts:605`, called at :785 | the folder is removed | yes [ran] | free [ran] |
| 7 | Temporary file beside `tags.json`, `library.json`, `recovery-warnings.json` | the same | the file is removed | yes, 1 [ran for `tags.json`] | free [ran] |
| 8 | Damaged `recovery-warnings.json` | `keepRecoveryWarnings`, called at :787 | moved into `.tmp/` | yes, 1 [ran] | free [ran] |
| 9 | Cut-off last line in a project's `changes/`, `review/pending.jsonl` or `jobs/journal.jsonl` | `scanIncompleteLines`, called at :823; the entry at :867 | the line is cut off, plus an audit line that the check does not allow | yes, 2 each [ran] | free [ran] |
| 10 | Cut-off last line in a project's audit log | the same | the audit line `audit.trimmed-incomplete-line` | yes, 1 [ran] | free; see below [ran] |
| 11 | Cut-off last line in the library's own audit log | :811 and `checkLibraryAudit`, :814 | the same in the library's log | yes, 1 [ran] | free [ran] |
| 12 | Cut-off last line in the library's `changes/` | :811 | the file | yes, 1 [ran] | free [ran] |
| 13 | A sealed reason without its entry (`audit-reasons.jsonl`) | `repo/library-audit.ts:98`, called at :167 | the file | yes, 1 [ran] | free [ran] |
| 14 | A new recovery code saved but not put in place | `completeRecoveryActivation`, called at :881 | three files in `keys/`, one audit line | yes, 3 [ran] | free [ran] |
| 15 | A consent form not yet linked to its consent | hook in `consent-docs.ts:204` | the fieldwork record, the change log, the audit log | yes [think, see note] | free [ran, T3] |
| 16 | Waiting audit notes and outbox entries | :847, :885, :911 | notes removed, late lines | no longer: FR-977 | unchanged |
| 17 | This computer's record of an audit log's head is missing | :850-866 and `checkLibraryAudit` | the line `audit.anchor-missing` | no: the check allows it (R599 M-1) [read] | unchanged, still written |
| 18 | An audit log that does not match that record | the same | `audit.anchor-mismatch` | refused on purpose (R599) | unchanged |
| 19 | Changes cut in the middle (markers in `.tmp/`) | recovery, before :785 | many | cannot happen: a move refuses with a marker (`move.ts:426-435`) and never copies `.tmp/` (:61) [read] | unchanged |
| 20 | `library.json` (list of places), the lock | `openLibraryInternal` | `library.json` | no: the check only wants it present (`move.ts:1222`) [read] | unchanged |

Note on 15: my first scratch test did not load the module that registers this hook, so its result "finished" in `lib.txt` says nothing. The tried test T3 loads it and passes with the repair. I did not run this state alone on today's code.

**Row 10 has a common way in.** The power fails while the move writes its own audit entry at the new place. The next finishing cuts the line off and writes a line that the check does not allow. If that finishing is cut too, the library is stuck [ran: "own-line-cut", "own-line+journal"].

**A library that is ALREADY stuck, after the repair**

- It gets the same as today: the same sentence, reading only, at both places, nothing lost. The new place already carries the change, and the check stays strict. [ran for states (1) and (2). I made the stuck state by letting an ordinary opening tidy the new place while the journal was put aside; the refusal then came twice, before and after the repair.]
- State (2) can be freed by hand: copy the cut-off record from the old copy back to the new place, then open. It finishes [ran].
- State (1) cannot be freed so. The extra line stands in the middle of a chained audit log. Taking it out by hand breaks the chain; nobody should be told to do it.
- What works for every such state while the old copy is whole: put the new place aside, remove `MOVED.json` from the old copy, open the old copy. It opens for writing, the removal is recorded, and a second move into a NEW folder succeeds [ran, state (1)]. Two warnings: the opening then says "cut short" of the audit log, falsely (this is near FR-1112), and nobody may work in both copies. The app does not say any of this today. It is help from a person, not an instruction for a screen.

## 2 Cause

1. A move copies the library, checks every copied file, and keeps the checksums. After the switch began, a finishing checks the new place again. Every file must be the same; an audit log may only have grown by the move's own lines (`move.ts:1218-1230`, :1298) [read].
2. In between, the move opens its new place itself, to write its audit entry (`move.ts:1637`; the finishing at :1262). That opening is an ordinary one, except that it leaves waiting notes alone (FR-977: `repo.ts:707`, :726) [read].
3. So it also tidies. Each piece of tidying changes a file that was just checked. The move is its own disturber.
4. If the move is then cut before its last step, the next finishing sees the difference and refuses, for good.

## 3 Since when, and the rulings

- The check came with FR-755 (`25ae9425`, 25 November 2026). It is in `main`. From then on rows 1, 4 to 15 can stop a finishing [read: the hooks for backups are of 11 November, `c5d4980a`]. Row 2 and 3 came with FR-799 (`0204501d`, 2 December 2026) [read]; `git merge-base --is-ancestor` says that it is not in `main`.
- So a released build that holds `main` can already have made a stuck library by rows 1, 4 to 15 [think].

Rulings that bind this repair (`docs/handoff/LEDGER.md` on the work branch):

| Ruling | What it says | What follows |
|---|---|---|
| R583 M5 (:2376) | the new place is checked again; if it differs, refuse | the check is not loosened |
| R590 N2 (:2390) | an audit log begins with what was verified; only the switch's own lines after it | no new allowed action |
| R596 (e) (:2402) | asked whether the finishing's own opening can add other events | yes, it could; this repair ends it |
| R599 M-1 (:2408) | `audit.anchor-missing` is allowed; `anchor-mismatch` stays refused | both stay as they are |
| R607 (:2424) | never run a move again into a stopped move's folder | the way out by hand uses a NEW folder |
| R28 (:93) | on a writable open a cut-off line is trimmed and recorded | done by the first ordinary opening. See the risk in section 7 |
| R154 (b) (:510) | what is recorded late is shown | the existing sentence shows |
| R1170 A3 (:6364) | the owner accepted that the "recorded late" sentence appears once after such a move | row 10 uses the same sentence at a similar moment |

I found no ruling that wants the move's own opening to tidy. The comment above `move.test.ts:3461` says that a repair changes that test on purpose.

## 4 The repair, exact lines and why this way and not another

`repair.patch` holds all of it. It applies to `cf830f41`; the types of `@ao/library` and of the service are right with it [ran].

**`packages/library/src/repo/repo.ts`**
1. :707-714 and :726: the option `leaveWaitingNotes` becomes `leaveAsCopied`; `const deliver` becomes `const tidy = writable && !opts.leaveAsCopied`. The three places of FR-977 (:847, :885, :911) use it. The comment above `openRepoForMove` says what is left and what stays.
2. :785 `if (tidy) await sweep(core);`
3. :787 `keepRecoveryWarnings(core, tidy || recovered.length > 0, ...)`: a damaged record is only reported in memory.
4. :811 and :823: `scanIncompleteLines(..., tidy ...)`; both `reportIncompleteLines` calls get `tidy`.
5. :814: `checkLibraryAudit` gets a last argument `tidy`.
6. :835: a cut-off line blocks the project in the move's opening only when it is in the audit log. The move appends nowhere else. Without this, a cut-off line in `changes/` would needlessly turn the move's entry into a late one.
7. :867 the "trimmed" entry, :881 the recovery code, :920 the two hook loops: only when `tidy`.

**`packages/library/src/repo/library-audit.ts`** :156 new last parameter `tidy = writable`; :167 `if (tidy && verify.ok)`.

**`packages/library/src/repo/attention.ts`** `settleOne`, about :393-419: two waiting notes of the same step of the same move become ONE entry, also when both are settled in one pass. Needed since row 10: each cut finishing leaves one more note (three in my run). Without it the log gets the move several times [ran: planted fault p10].

**`move.ts` does not change.**

**Who tidies then, and when**
- After an uncut move: the service opens the new place at once with an ordinary opening (`routes/libraries.ts`, `runMove`). So the tidying comes moments later.
- After a cut move: the opening or the Reconnect that finishes the move makes an ordinary opening straight afterwards. Both states end with writing allowed, the removal recorded once [ran through the service, both ways].
- "Delete the old copy" while the new place is closed: its own opening is an ordinary one [read; `move.test.ts`, the test before :3461 holds it].
- A move from the typed commands: the next opening of the library [think].

**May the move's opening skip them all?** Yes. The move does two things in it: it appends `library.move` to each moved project's log, and it updates this computer's record of the log heads. Only a cut-off line in that same log stands in the way (row 10). Then the move keeps its entry as a waiting note, by the path that exists for a log that cannot be written, and the first ordinary opening trims the line and records the move once, marked as late [ran, T4, T6].

**Why not another way**
- *Only skip the two hook loops.* Smaller. It frees rows 1 to 5 and 15 and leaves 6 to 14. Row 10 is the likeliest of all after a power cut.
- *Allow more in the check.* It would have to believe lines and missing files at the new place. That goes against R583 and R590.
- *Tidy before the copy.* The source's opening has tidied already; the states arise after it, in the running session. It would also write into the old library at a moment when the person was promised only a copy. And it does not help row 10 at the new place.
- *Record new checksums after the tidying.* A second truth beside the check; a cut between the two leaves the same fault.
- *Let the move's opening still trim a project's audit log.* Then row 10 stays stuck.

## 5 Tests first, each with the reason it fails today

In `packages/library/src/move.test.ts`, a new group "FR-1113". They stand in `repair.patch`. The import of `./consent-docs.js` is needed: without it the consent hook is not registered and T3 would prove less than it says.

| Test | Holds | Why it fails today |
|---|---|---|
| T1 | state (1): new place as copied after the cut; finished; the removal recorded once by the first ordinary opening, not again by the second | `backups-state.json` was rewritten during the move [ran] |
| T2 | state (2): the cut-off record is there after the cut and after the finishing; gone after the first ordinary opening | the record is gone already (ENOENT) [ran] |
| T3 | rows 6 to 9 and 11 to 15 together, the finishing itself cut once; then all of it tidied | files are missing after the cut [ran in an earlier form with rows 6 to 9; the full form ran only with the repair] |
| T4 | row 10: finished; one "trimmed" entry, one `library.move` | refused, `files-differ`, 1 [ran] |
| T5 | an uncut move also leaves the tidying to the first ordinary opening | `backups-state.json` was rewritten [ran] |
| T6 | the move's own line cut off, the finishing cut twice: finished at the third, one `library.move`, no note left | refused after the first cut [ran as a scratch test]. T6 itself ran only with the repair |
| T7 | a split, cut-off line in `changes/` | not run on today's code; expected: refused, 2 [think] |

- `move.test.ts:3458-3472` (today's tidying) is replaced by T2. This is the change on purpose.
- `repo/attention.test.ts:167, 192, 269`: only the option's new name. **Line 269 must change too.** It passes the option through the public opening to show that it is not taken. With the old name it would stay green and prove nothing.
- For the builder to add, service (`apps/library-service/src/move-finish.test.ts`): states (1) and (2), each through open and through Reconnect: writing allowed, only `move-finished-at-opening` shown, one `backup.prune`, and nothing said at the next opening. `stuck-svc.scratch.test.ts` does it as a scratch test; it was refused before and right after the repair [ran].
- For the builder to add to T4: the warning of an uncut move with row 10 is the existing one, "refuses changes until ...". Planted fault p12 is not caught without it.

## 6 Must not change, with the tests that hold it

- The check of the finishing and what it allows: `move.test.ts`, groups FR-755, also :2225 (missing record of the heads).
- Waiting notes are left alone and delivered once: `move.test.ts:3248-3459`, `attention.test.ts:158-272`.
- The two inner openings cannot be reached from outside the package: `seams-inert.test.ts:159`.
- An ORDINARY writable opening tidies everything as before: `repo.test.ts`, `kept-warnings.test.ts`, `library-audit.test.ts`, `audit-reasons.test.ts`, `recovery-code.test.ts`, `fieldwork.test.ts`, the backup tests, `move.test.ts:3107`.
- What the person reads after a finished move: `move-finish.test.ts`.

With the repair [ran]: `move.test.ts` (whole, with the new group T1 to T5 in its first form), `attention`, `reconnect`, `kept-warnings`, `library-audit`, `seams-inert`, service `move-finish`: 427 passed, 2 failed. The two are `attention.test.ts:167` and `:192`, which still used the option's old name. With the new name: `attention`, `repo`, `recovery-code`, `audit-reasons`, `fieldwork` and all `export/backup*` tests: 295 passed, none failed. T1 to T7: 7 passed.

## 7 Risks, size, and open branches that change the same lines

**Size.** About 60 changed lines in three source files, much of it comment. About 170 lines of tests. No file format changes.

**Risks**
1. *Existing sentences at a new moment.* No word is new or changed. But some appear where nothing appeared before, because today the move's opening tidied in silence:
   - after a move with a cut-off line: "The last entry of an audit log in {project} was cut off by a crash and has been removed. The removal is recorded." (`StatusBanner.tsx:136`);
   - after a move with a damaged record of warnings: the sentence at `StatusBanner.tsx:166`;
   - row 10 only: on the move's result, "The move finished, with these warnings:" and the existing technical sentence with the project's number; then once "... recorded late" (`StatusBanner.tsx:187`).
   [ran: the kinds and the warning; I did not look at a screen.] They are true, and R154 (b) wants them shown. After a Reconnect the first two still do not show: that is FR-1114, unchanged. See question 2.
2. *Row 10: the move's own entry is written later.* If the new place is never opened for writing again, the entry stays a note. The note is in the project's folder and is not lost.
3. *R28.* "Trimmed on a writable open" is true again only from the first ordinary opening on. The move's opening is over in a moment and nobody works in it.
4. *A new thing that tidies in an opening* must ask `tidy`, not `writable`. T3 catches it only if its state is added to T3. The comment at `openRepoForMove` says so.

**Neighbours I found; not part of this repair**
- **N1. A split loses the waiting entry of a removal for good.** `move.ts:681` writes `pending: {}` for the new library, and the old library drops the note because the project is gone. After a split with state (1) neither library ever records the removal, and nothing is said [ran, before and after the repair: 0 entries in both]. This is a gap in the audit log. I did not find it in the list.
- **N2. The Finder can make a library stuck.** `.DS_Store` files inside the library are copied and checked like any file. If the Finder rewrites one at the new place while the move is unfinished, the finishing is refused, count 1 [ran with a file changed by hand; the Finder's own behaviour: think]. The move already passes over such files at the new place's top (`move.ts:1049`). Likely on a Mac, since a person looks into the folder.

**Open branches**

| Branch or worktree | Same lines? |
|---|---|
| `wip/r1166-join` `97bc290f` (the current line; it now holds `wip/fr967-latest-opening`) | **Start the build here.** `patch -p1` puts `repair.patch` on it completely, with shifted lines [ran]. `openInto` there already takes the move's option. The tests were not run on it |
| `wip/fr1066-late-quick` (worktree `b-lateq`, not committed) | yes: one conflict in `library-audit.ts`. It replaces `trimOrphanReasons` by `trimBrokenLastReason`. That call must also ask `tidy`. T3's line for `audit-reasons.jsonl` then needs a cut-off last line instead of an orphan |
| `wip/fr979-exports-stop`, `wip/fr977-finish-cut-move` | `repo.ts` merges without a conflict [ran] |
| `b-basislib`, `b-copies` (not committed) | other parts of `repo.ts` [read: the places of their changes] |
| `wip/fr1111-split-records` (worktree `b-split`, being built, not committed) | changes `move.ts` at four places in `executeMove` so far, not the lines of this repair [ran: its diff]. It may still touch the comparison with the record of the heads (`repo.ts:731`), close to these lines [think] |

## 8 Planted faults for the two adversarial reviewers

Run against the group "FR-1113" with the repair [ran, `r3.log`]:

| Fault | Caught by |
|---|---|
| p01 `sweep` always runs | T3 |
| p02 damaged warnings always set aside | T3 |
| p03 the library's cut-off lines always trimmed | T3 |
| p04 a project's cut-off lines always trimmed | T3, T4, T7 |
| p05 every cut-off line blocks the project | T3 |
| p06 the "trimmed" entry always written | T3, T7 |
| p07 the recovery code always put in place | T3 |
| p08 hooks always run | T1, T2, T5 |
| p09 orphan reasons always trimmed | T3 |
| p10 `attention.ts` as today | T6 |
| p11 no opening ever tidies | all seven |
| p12 a cut-off audit line does not block the project | **none.** The append refuses by itself (`repo/io.ts:169`), so the outcome is the same; only the words inside the warning differ. Section 5 names the assertion to add |

More for the reviewers, not run: `leaveAsCopied` accepted by the public `openRepo`; the ordinary opening at `move.ts:1637` for a split's old library given the move's option; `audit.anchor-missing` skipped together with the tidying (a lost record of the heads would then go unnoticed); a cut between the finishing's last step and the ordinary opening; two projects with row 10 at once; an encrypted project that is locked at the first ordinary opening.

## 9 Questions

1. **For the coordinator: should the app also free libraries that are already stuck?** Recommended: no, not in this repair. Nothing is lost, and the old copy is whole. Freeing them means that the finishing accepts files that differ. That is a change of R583 and R590 and needs its own plan. If a real stuck library turns up, a person can help with the way in section 1. If you want it: the finishing could accept exactly what the app itself does (rows 1 and 2), judged against the whole old copy, and nothing else.
2. **For the owner, only if the coordinator thinks that A3's answer does not cover it.** Recommended: yes. "After a move, the app may now say once that a cut-off last entry was removed, or that a damaged record was set aside, or that an entry was recorded late. The sentences exist already. Until now the move did this silently. May they appear?" The other choice is to keep silent, which goes against the rule that nothing is repaired silently (R154 b).
3. **For the coordinator:** list N1 and N2 as new faults? Recommended: both. N1 first, because an audit entry is lost.

## 10 What I did not check

- No screen was looked at, no browser run, and nothing on a Mac or on Windows.
- Row 15 alone, and T3 (full form), T6 and T7 were not run on today's code.
- Row 7 was run with `tags.json` only.
- "Already stuck" was made as told in section 1, not by an old build followed by a new one. Only rows 1 and 2.
- The way out by hand was run for state (1) only, through the library, not through the service, and not for a split.
- No test was run on the current line `97bc290f`; everything ran on `cf830f41`.
- The whole test suite and the end-to-end tests were not run. `move.test.ts` as a whole ran with T1 to T5 in their first form; after that only the group FR-1113 ran.
- I did not look for other programs that change files at the new place (sync folders, virus scanners). They can cause the same refusal.
- Released builds: I compared with `origin/main` as it is in this clone, not with what people have installed.

## Corrections from the check

By the second reader, 25 December 2026 UTC. Where a correction and the text above differ, the correction counts. Files are in `check/` beside this paper: `run1.log` (today's code; the repair on `cf830f41`; the repair on the line `9f5520e0`), `run2.log` (the repair with C1 and C2, on the line), `zz-check.test.ts` and `zz-check-svc.test.ts` (my own scratch tests), `source-with-corrections.patch` (the three source files with C1 and C2, for `9f5520e0`; its tests are those of `repair.patch`).

**Result.** I could not refute the cause or the repair. It holds, with one change of the plan (C1) and one small addition (C2).

**What I ran to break it** [ran, `run1.log`, `run2.log`]
- Five states (a control, rows 1, 2, 4 and 10). For each, the move cut after each of its four steps (old copy marked, registered, source closed, audit entry). Then the finishing cut five times in a row, at five places. Then one clean finishing. Today only the control ends well. With the repair all 20 runs end with writing allowed, one move entry in each project, and logs that verify.
- Two projects at once with the move's own line cut off, one of them with zero bytes instead of text; the library's own log cut off too; with and without this computer's record of the log heads; everything locked at the first ordinary opening.
- One waiting note in the project and one in this computer's outbox, then a cut in the middle of the first ordinary opening: one entry.
- An append that fails once and works the next time. Another computer that holds the new place. Two finishings at the same moment. A split in three states. A new recovery code waiting in a locked project whose log is cut off. The old copy deleted before the first ordinary opening, in five states.
- Through the service: rows 1, 2 and 10, by open and by Reconnect, each finishing cut once. A change is accepted afterwards, and nothing is said at the next opening.

**C1. This changes the plan: a cut-off line in the audit log must NOT block the project in the move's opening. Build what planted fault p12 does.** Section 4, point 6 of `repo.ts` becomes `const blocked = pending || (tidy && lines.some((l) => !l.trimmed));`, and `holds` goes.
- Why: with the repair as written, a move that is not cut (row 10) ends with the warning "Project … refuses changes until an interrupted change is resolved or its audit log is repaired. The library's integrity warnings say which, and what to do." (`repo/errors.ts:97-99`). That is untrue at that moment: the service has opened the new place already, the line is gone, and the project took a new file right away (answer 200) [ran, `run1.log`, "whole-audit"].
- With C1 the append refuses by itself, before it writes anything (`repo/io.ts:169`). The warning then holds the existing sentence of `repo/errors.ts:151-153`: "Refusing to append to Projects/Study/audit/0001.jsonl: its last line is incomplete (interrupted write) and the file was left unchanged. Incomplete lines are trimmed when the library is opened read-write, …" [ran, `run2.log`]. It is true. No word is new.
- p12 is then no fault but the code. The assertion that sections 5 and 8 ask for in T4 must want the "Refusing to append" sentence, and it must fail when the blocking comes back. Section 5 names the wrong sentence for it.
- After a move that was cut, neither text reaches a person: the service drops the warnings of a finishing (`apps/library-service/src/state.ts:673-680`) [read].

**C2. Small addition to the plan: two notes of one move step must also COUNT as one.** With the repair as written, the opening says "3 action(s) … were recorded now" where one entry was written [ran, `run1.log`, "both-logs"]. The banner does not show the number. The service's answer (`detail`) and the typed commands do (`apps/cli/src/commands/common.ts:33, 64`) [read]. `settleOne` tells its caller that the note was a second one of the same step; the caller removes the note and does not count it. With it the text says 1 [ran, `run2.log`]. One thing is still missing in `source-with-corrections.patch`: the step must be remembered (`recorded.add(ofMove)`) also when the log holds the entry already. Otherwise, after a cut in the middle of the first ordinary opening, the next one counts each left-over note again [ran: it said 3, "folder+outbox"; the added line itself is not run]. T6 should assert the number.

**C3. The patch was tried on the current line.** The line is now `9f5520e0`. `repair.patch` goes on completely; two places need `patch` to be lenient ("fuzz"), and it leaves a file `repo.ts.orig` that must be deleted. On the line with the repair: 735 tests in 22 files passed, my own among them, and the types of `@ao/library` are right [ran]. Files: `move`, `reconnect`, `seams-inert`, `attention`, `latest-opening`, `repo`, `kept-warnings`, `library-audit`, `recovery-code`, `audit-reasons`, `fieldwork`, all `export/backup*`, service `move-finish`. With C1 and C2: 507 tests in 9 files passed, T1 to T7 among them, and the types are right [ran]. The backup, `kept-warnings`, `recovery-code`, `audit-reasons`, `fieldwork` and `latest-opening` files were not run again with C1 and C2.

**C4. Sections 1, 5 and 10 say that row 15 alone, T3 in full, T6 and T7 were not run on today's code. They were, just after the paper was written** (`red.log`): row 15 is refused every time with count 3; all seven tests fail on today's code, T7 with count 2 [read in the log]. The "[think]" of row 15 and of T7 can go.

**C5. The sentences of section 7, risk 1, can also be lost.** If the old copy is deleted while the new place is closed, the opening that the deletion makes for itself does the tidying, and nobody reads its warnings. In my five runs the first opening by a person then said nothing [ran, `run1.log`, "delete-first"]. The audit log still shows it. After a Reconnect the "cut off" sentence is lost too [ran, "own-line reconnect"]. Both belong to FR-1114 and do not stop this repair. The note under risk 1 should say "may show", not "show".

**C6. After a Reconnect the sentence "recorded late" can appear in rows 1 and 2 as well.** A Reconnect that could not finish leaves its own entry waiting on this computer (`packages/library/src/reconnect.ts:884-901` [read]); the next one records it and says so [ran, "prune-not-recorded reconnect"]. It is true, and not made by this repair. A test for Reconnect (section 5) must not demand `move-finished-at-opening` alone if an earlier Reconnect was cut.

**C7. "A move from the typed commands" (section 4) does not exist.** No command of `apps/cli/src` moves a library [read]. The typed commands matter otherwise: any of them can make the first ordinary opening, and it prints the same warnings as "Warning: …" [read].

**C8. Rulings the paper leaves out.** All agree with the repair, because each speaks of a writable opening and the first ordinary opening is one: R125 and R138 (backups settled at an opening), R148 (a staged recovery code), R736 (left-over files at the root), R799 (the record of moved-away backups), R362 (b) (sealed reasons; changed by R1170 (6) for `wip/fr1066-late-quick`). R596 (e) and R599 M-1 are given rightly. R1170 A3 is given rightly, but the owner's answer speaks only of "a change waited for the audit log". It does not cover the "cut off" sentence or the "damaged record" sentence. So question 2 stands. I found no ruling against the repair.

**C9. A worse neighbour beside N1.** A finished backup that is not yet listed (row 5) is DESTROYED by a split. The split's own audit step opens the old library in the ordinary way (`move.ts:1516-1518`). The project is gone there, so the backup counts as unfinished and its file is removed (`export/backup.ts:1159-1160, 1195, 1111-1121`). Before: 3 archives and 3 "backup made" entries. After: 2 at the old place and 2 at the new one, and nothing is said [ran, `run2.log`, "split-finished-backup"]. The project's own data is safe. It is rare: the backup must have failed between its entry and its listing, with no opening since. The comment at `move.ts:649-650` says such work "stays with the old place's state" on purpose, but the old place then forgets it. List it with N1 as one fault; its repair is not part of this one.

**C10. Open branches, newer state.** `wip/fr1111-split-records` is committed (`82ae0563`) and does touch `repo.ts`, `library-audit.ts` and `move.ts`. `repair.patch` goes on that commit completely, with the same leniency [ran, in a scratch copy]; no test was run on the two together. `b-lateq` (still not committed) now also changes `export/backup.ts`, `repo/fieldwork.ts` and `index/rebuild.ts` [ran: its status]; I did not compare those with this repair. The conflict in `library-audit.ts` stands as told: its call of `trimBrokenLastReason` must also ask `tidy`.

**Not checked by me.** No screen, no browser, no Mac, no Windows. A slow or dead drive only through the built-in switches that make a step fail, not with a real one. A lock lost in the middle of a finishing: only a lock held by another from the start. The way out by hand (section 1) was read, not run again. I ran no planted faults again except p12. The dates of section 3: I confirmed that `25ae9425` and `c5d4980a` are in `origin/main` and `0204501d` is not; nothing about what people have installed. The whole suite and the end-to-end tests were not run.

## Rulings of the coordinator (25 December 2026, 21:19 UTC; they count more than everything above)

1. C1 and C2 are part of the build, with the further line C2 names; T6 asserts the number, T4 the sentence "Refusing to append …".
2. The existing sentences about a removed cut-off last entry, a damaged record set aside and an entry recorded late may show after a move where they are true: nothing is repaired silently (R154 (b), R1168 (5)). No sentence is new or changed.
3. Libraries that are already stuck are not freed here. R583 and R590 stay as strict as they are.
4. N1 with C9 is FR-1142, N2 is FR-1143 in the list. Not built here.
