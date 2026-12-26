# FR-1151: after sleep, a computer can write into a library that another one has taken over

Base: `02f9a7ab` (`wip/r1166-join`; FR-1131 and FR-1137 are in it). Every file:line is of that commit unless "patch" is said. Paths without a folder are under `packages/library/src/`.

Marks: **[ran]** I ran it and saw it. **[read]** I read it in the code or the records. **[think]** I infer it.

Beside this paper: `scratch-repair.patch` (the repair I tried), `fr1151-sleep.test.ts` (the tests), and the logs named in section 6. The worktree holds none of it.

## 1 What a person sees or loses

Two computers use one library on a shared drive or in a synced folder. A falls asleep with the library open. After two minutes without a sign of A, B may open it and work. A wakes. Until A's next heartbeat (up to 30 seconds after waking) A does not know.

What A does in that time today:

- **It saves.** The screen says saved. [ran] A's entry takes the next number A remembers, which B has used already. The project's audit log then no longer verifies. [ran, in the case of the half-done change below]
- **A change that was half done goes on.** B's opening undid A's half and B wrote its own line. A then writes its second half behind it and says saved. [ran: the file holds "B1, A2", A1 is missing]
- **A's own undo removes B's work.** If A's half-done change fails after waking, A undoes it. In the test the whole file with B's saved line is gone, although B's log says it was saved. The same happens when A slept during an opening that undid an older change. [ran]
- **A large file still being copied goes to its place** over a file of the same name that B made. [ran]
- **A's heartbeat can write over B's lock.** Asleep between the reading and the writing of the lock file, it puts its own lock back. B then turns read-only at its next heartbeat, although B holds the library lawfully. [ran]
- **If B has closed the library again, A never learns of it.** There is no lock file. A's heartbeat takes that for its own missing lock, writes a new one and works on with old knowledge, for as long as the library is open. This is a second hole, worse than the first, because it does not end after 30 seconds. [ran]

**What a person sees in a log that already has two entries of one number** [read]

- At each opening: "The audit log of ⟨project⟩ does not hold together: an entry was changed or removed outside the app. Your sources are unchanged; check the verification report." (`packages/ui/src/components/StatusBanner.tsx`, `chain-broken`). "Outside the app" is not true here: the app did it.
- On the Audit log screen: "Hash chain broken at event ⟨n⟩ of ⟨m⟩: …" (`packages/ui/src/screens/AuditLog.tsx:31`). `ao verify-audit` says the log does not verify.
- Each writable opening records the finding once more in the log. Entries that wait to be recorded late are not delivered to such a log (`repo/repo.ts:954`, `tidy() && verify.ok`). An interrupted change in that project cannot be undone by the app (`txn-recovery-skipped-audit-unverifiable`).
- The project still takes changes. The sources are there. A change that B undid or A overwrote is not seen by this check.

**Can anything be done for such a log without the owner?** No. Rewriting a log so that it verifies would remove the very thing the log is for. A sentence that says what happened needs new words. Restoring a backup made before is the way that exists. See question 3.

## 2 Cause

**How the lock works today** [read]

| Step | Where | Clock |
|---|---|---|
| Taken at opening: write, wait 1.5 s, read again | `lock.ts:140-195` | none |
| Renewed every 30 s by a timer | `lock.ts:206-262` | the timer's clock |
| Judged stale by another computer: 120 s without a renewal | `lock.ts:52-60` | that computer's wall clock against `heartbeatAt` |
| Checked by the file system's own times, so that differing clocks do no harm (FR-815) | `lock.ts:66-107` | the drive's clock; if it cannot be measured, the wall clock alone |
| Seen as lost: another's name in the file at a heartbeat | `lock.ts:228` | the timer's clock |
| Seen as lost: no renewal succeeded for 120 s | `lock.ts:237` | wall clock, looked at only after a failed tick |
| No lock file, or an unreadable one | `lock.ts:229-234` | taken as ours, written anew |
| Lost: the handle turns read-only | `library.ts:441` | |

**The fault.** `assertWritable` (`repo/state.ts:613`) asks the handle's mode. The mode changes only at a heartbeat. No place asks how old the last heartbeat is. The process also trusts the next audit number it holds in memory (`repo/audit-store.ts:212`).

**Clocks in sleep**

- Wall clock: jumps ahead on waking. It can also be set back. [think]
- Monotonic clock (`performance.now`): on Linux it stands still in suspend. On macOS it depends on the runtime's version: older ones stand still, newer ones count the sleep. **[think], must be tried on a real Mac.**
- Timers: after waking, a timer may fire at once or only after the rest of its 30 s. [think]
- "Dark wake" on a Mac: the process may run for seconds in the night. Those runs may renew the lock, or be cut in the middle of a write. [think], must be tried.
- The repair does not depend on any of these answers: either clock showing the gap is enough. The service already works by this rule for its keys (R801).

**Where writing begins** [read]

| Group | Places | Asked today | In the repair |
|---|---|---|---|
| A. Changes in a turn of the write queue | `repo/mutate.ts:551-705`; everything that uses `runMutation`, `importChange` | mode at the start | build 1 |
| B. Records without a change | `auditNow` `repo/state.ts:745`; library log `repo/library-audit.ts:50, 76`; `publishRecorded` `repo/repo.ts:1102-1130`; late refusal `repo.ts:1156` | mode | build 1 |
| C. New project, restored project | `repo/projects.ts:85-235`, `repo/restore.ts:505` onward | mode at the start | build 1 |
| D. The opening (FR-1131) | `repo/repo.ts:759-1000`, `repo/pending-writes.ts:453-582`, `repo/incomplete-lines.ts`, `repo/txn.ts:1178` | mode before each step | build 1 |
| E. The lock file itself | `lock.ts` | nothing | build 1 |
| F. Work outside the queue | backups' list and state `export/backup.ts:365, 592, 1129, 1508, 2169`; worker journal `worker-client.ts:1557, 1571, 1588, 1626`, `job-journal.ts:385-393`; run lists `lists/run-journal.ts:56`, `lists/transcription-list.ts:73`; retention `retention.ts:1134, 1868`; index `index/rebuild.ts:343, 862`; a move's marks in the old place `move.ts:428, 1434-1479`; temporary work folders; look-up cache | mode at the start, or closed only | build 2 |
| G. Not in the library | outbox, anchors, registry (this computer's own folder) | | not needed |

Imports and captures store through A. Exports write outside the library, and their record is B.

## 3 Since when, and the rulings

Since the lock exists: `32ec8bd9`, 9 November 2026. [read] The part "heartbeat writes a missing lock anew" is as old. No repair made it; FR-1131 made the gap visible.

| Ruling | What it says | What follows here |
|---|---|---|
| R21 | A lock found lost makes the library read-only and tells the app. Late sync is "best effort". | Kept. The same state, found earlier. |
| R247 c, d | Nothing is written after the lock is released. A record being made ends before the lock goes. | Kept: closing is untouched. |
| R309 (Zotero settings file) | The holder looks whether the lock is still its own directly before writing; it names the sleeping computer. | The same idea, for the library. |
| R546, R551 | A write refused by the library's state is a condition of the batch, never an item's failure. | See section 4, "Imports". |
| R758, R759 | No synchronous call to a silent folder. A folder that has gone: full reopening. | No synchronous read. The folder watch stays the judge of "gone". |
| R735, R796, R801 | Silence is measured on the clock that only goes forward; the keys timer uses both clocks. | Both clocks. |
| R817, R819, R821 | Staleness by the drive's own clock, only ever more careful. | Untouched. |
| FR-1131 | Before each step of an opening the mode is asked. | The same places now also ask the lock after a gap. |
| FR-979 (the owner's A5) | An export is refused when the library can no longer be changed from this computer, with the usual message. | The same refusal, the same words. |

No ruling speaks against the repair. [read; I searched the ledger for sleep and lost locks, not every line of it]

## 4 The repair, exact lines and why this way and not another

**In one sentence:** when the last good check of the lock is more than a minute old, the lock file is asked again before the next step that writes; if the library is no longer ours, the step is refused as in any read-only library.

Why one minute: a renewal comes every 30 s, so ordinary work never waits. Another computer may take the library after 120 s, so 60 s leaves half in reserve.

### Build 1 (tried; 14 files, about 240 lines added, 60 changed)

1. **`lock.ts`, the heartbeat.**
   - It notes the time of its last good check by both clocks. The time is taken **before** the lock is read, not after it is written (today `lock.ts:235` takes it after).
   - `sure()`: younger than 60 s by both clocks, and the wall clock has not gone back. Reads nothing.
   - `confirm()`: runs the check now, or joins the one that runs. All waiting work shares one check.
   - **The check after a gap** reads the lock. Another's name: lost. **No lock while `library.json` is there: lost.** Ours: write it, wait 1.5 s, read again, as an opening does. Cannot be read, or the whole folder is not there: ask again each second, 20 times at most; each question waits 30 s at most; then lost, as today after two minutes of failures.
   - A heartbeat after a gap takes the same careful way.
   - A heartbeat that itself slept does not write its lock over another's: the time is looked at again directly before the rename. This uses `checkWrite`, which `fs/atomic.ts` has already.
2. **`library.ts:441-480`.** The handle remembers "the lock was lost" (`lost`), apart from "offline". Three package-internal functions: `lockSure`, `confirmLock`, `lockLost`. After the drive was taken out, the age of the last heartbeat still counts, so a change under way does not go on when the drive is back.
3. **`repo/state.ts:663`, the start of a turn.** Sure: exactly today's path. Else the turn first awaits the check. Then today's `assertWritable` refuses. A project's lock (`next`) is not delayed: its key is wiped whatever the drive says.
4. **`repo/state.ts`, new `holdLock()`.** Awaits the check when needed and throws the existing `ReadOnlyLibraryError`. It is awaited:
   - before each step of a change: `repo/mutate.ts:242` (`guard`);
   - before each line of the change's note: `repo/txn.ts:174` (`add`);
   - directly before each appended line: `mutate.ts:353` (`appendLine`) and `mutate.ts:584` (`onPlan`: change log, and the audit entry that makes the change count);
   - before a long copy or write goes to its place: new `beforePlace` in `fs/atomic.ts`, used at `mutate.ts:301, 324`;
   - in `auditNow` (`state.ts:746`), the library log (`library-audit.ts:52, 82`), a recorded choice (`pending-writes.ts:582`);
   - before a new or restored project gets its name (`projects.ts:197`, `restore.ts`, before `renameWithRetry(staging, final)`).
5. **A change that is cut off is not undone here** (`mutate.ts:637-639`). If the lock is lost, the note stays and the project takes no more changes from this handle. The undo belongs to whoever holds the library. An undo that has begun asks before each step (`txn.ts:476`).
6. **The opening.** `mayWrite` and `tidy` (`repo.ts:774, 776`) become awaited and ask the lock too. The same for `goOn` in `txn.ts:1178` and `pending-writes.ts`, and `trim` in `incomplete-lines.ts`. An undo that recovery has begun: "offline" still lets it end, as FR-1131's tests want; a lost lock stops it at the next step.
7. **Unlocking** (`projects.ts:312`): lost meanwhile, the project is unlocked and nothing is recorded, as in any read-only library.

**Imports, one more line (not tried).** `import/bulk/run.ts:749`, `isClosingCut`: add `ReadOnlyLibraryError`. Today a refusal in a lost library is tried item by item and each is noted as failed in memory (`run.ts:1604`, `2325`). [read] By R551 it is a condition of the batch. The batch then stays on disk as "running", is read as interrupted and can be resumed. Needs its own test. No new word, but another existing state is shown.

### Build 2 (not tried): group F

One helper, `await holdLock(lib)`, in place of the plain look at `lib.mode` at the places of group F, and once more directly before the renames of the backups' list and state. The run lists' `writable()` is synchronous and has to become awaited. This touches the lines of three open branches, so it should wait for them. Until then group F has today's gap, but a smaller one: any change in the queue that runs first, or the first heartbeat, turns the library read-only. The harm there is a list with a stale entry, not a broken log. [think]

### Why this way

| Way | For | Against |
|---|---|---|
| **a. Ask again after a gap (chosen)** | Costs two looks at a clock in ordinary work. Covers a sleep in the middle. | Many small places. |
| b. Read the lock before every write | Simple to say | A read for each step on a slow or network drive, forever. A silent drive holds every step. Does not close the gap either: a sleep can fall between the read and the write. |
| c. Only a check at waking (system event, or the 5 s folder watch) | Few lines | Nothing makes it run before the first write. The command line has no such event. A change in the middle goes on. |
| d. Check only at the start of a change | Few lines | A long change, a large copy and the opening slip through. Three of my tests would stay red. |
| e. Read the log's last entry again before adding one | Finds the double number itself | Protects the log only, not the files. The other's entry may come late in a synced folder. |
| f. A number for each holder, written into every record | Would let a reader sort it out | New format, new library version. Does not stop a write to a plain folder. |
| g. A synchronous read when in doubt | No gap in the code | Stops the whole service on a silent drive (R758). |

### What it costs

- Ordinary work reads no lock file. [ran: five changes, none read]
- After waking, the first change waits about 1.5 s, once.
- A drive that does not answer: the change ends refused after 30 s and does not hang. [ran, with the wait set to 0.1 s] The time is my choice (question 2).
- A drive that comes back late: the change waits and is saved. [ran]

### No unsaved work is lost silently

The save is refused with the message the app has: "This library is open read-only, so nothing can be changed." The banner is the one it has: "Read-only (locked by ⟨computer⟩). Changes are off until the library is closed there." Nothing is said to be saved that is not. **What a form does with its text after such a refusal I did not check**; it is the same as today's refusal after a heartbeat.

### What stays open, said openly

1. **A sleep between the last look at the clock and the write itself.** These are neighbouring instructions for an appended line, and one file-system call for a rename. Where a file is moved to the trash or a folder is made, one short line of the change's note is written in between. If the computer sleeps exactly there, today's harm happens. No check in the program can close this.
2. **A synced folder brings the other's lock late.** A wakes, reads its own old lock, writes it, waits 1.5 s and goes on. If B's lock arrives after that, both write. This is R21's "best effort". Only the drive or the sync service could prevent it.
3. **File times that cannot be measured, together with clocks that differ by more than a minute.** B may then judge A stale too early while A is awake. That is today's state (R817).
4. **Changes of B in its own memory** are not touched by A any more, but if A wrote before this repair, the log stays as it is.
5. `markOnline` (`library.ts:634`) takes a missing lock again without asking whether another computer was there. No app uses it. It should get the same rule or go. [read]

## 5 Tests first, each with the reason it fails today

File: `packages/library/src/repo/fr1151-sleep.test.ts`. Two computers in one process, each with its own clock-driven heartbeat. "Sleep" is ten minutes on the clock and on the lock file's time. On `02f9a7ab` **15 of the 16 are red**, each for the reason given here; with the repair all 16 are green. [ran: `red-final.log`, `set-d.log`]

| Test | Why it fails today |
|---|---|
| Another computer holds the library: refused, nothing written | saved; mode not asked |
| Only the clock that goes forward shows the gap | saved; no clock is asked |
| Another took it, saved and closed it | saved; a missing lock is not looked at |
| The same, the heartbeat comes first | the heartbeat takes the lock anew |
| A new project: refused, no folder | made |
| Nobody took it: saved, and the lock is renewed | saved, but the lock is not renewed first |
| The folder is not there yet, then it is | the lock is not asked at all |
| The drive goes offline while a change is under way | the change is written |
| The drive does not answer: refused, no hang | saved without asking |
| Asleep in the middle, the change goes on | the second half is written after the other's roll-back |
| Asleep in the middle, the change fails | its undo removes the file with the other's line |
| Asleep before the last step of a large copy | the other's file is replaced |
| The heartbeat sleeps between reading and writing | the other's lock is overwritten |
| An opening goes on after waking | it cuts and records in the other's log |
| An undo at the opening | it removes the file with the other's line |

Green on both sides, as a guard: ordinary work reads no lock file.

Still to be written by the builder: an entry in the library's own log; a restored project; `publishRecorded`; an encrypted project (sealed change log); the reason text beside a library entry; the bulk import's condition; a lock file that cannot be read; the wall clock set back alone (nobody took the library: saved after one check); many changes waiting at once share one check; a project's lock is not held up by a silent drive.

## 6 Must not change, with the tests that hold it

All of this ran with the repair in place [ran]:

| Log | What | Result |
|---|---|---|
| `set-a.log` | the types of the library package, and 19 test files: openings, locks, pending writes, notes of changes, logs, attention | types clean, 366 passed |
| `set-b.log` | repo, undo by hand, keys, project locks, restores, overlapping openings, exports of a lost library | the 18 files that ended all passed; the wrapper stopped the run after ten minutes in `repo/lock-mid-read` |
| `set-c.log` | the service: folder gone, folder back, lock during a change, look-up cache; backups; moves | 449 passed |
| `set-f.log` | five rows of `repo/lock-mid-read`, without and with the repair | 5 passed both times, 49 s and 51 s |

`repo/lock-mid-read` as a whole does not end in ten minutes on this busy machine. I did not find out whether it does without the repair.

- Closing waits for work and writes nothing after it: `repo/close-inside-change`, `repo/pending-writes-close`, `export/backup-closing`.
- Taking, renewing and judging a lock: `lock.test`, `library.test`, `overlapping-opens`, `repo/latest-opening`.
- A folder that goes and comes back: `reconnect.test`, and the service's `library-gone`, `library-back`.
- An opening that loses the lock: `repo/opening-close` (FR-1131). My first try broke three tests there, because it stopped an undo also at "offline". Point 6 of build 1 is the mended form. A builder who simplifies it will meet them.
- Undo and recovery after a crash: `repo/txn-*`, `repo/rollback-*`, `repo/trim-*`.
- Projects' keys and locks: `repo/key-*`, `repo/lock-*`.
- Moves, backups, restores: `move.test`, `export/backup.test`, `export/restore-*`.

## 7 Risks, size, and open branches that change the same lines

**Risks**

- **A missing lock now means lost.** If a sync program or a person removes `.lock` while the computer sleeps, the library turns read-only although nobody worked in it. It has to be opened again. Within ordinary work a missing lock is still written anew, as today (needed by FR-798). See question 1.
- **The words "locked by another device … until the library is closed there" are not true** when the other has closed it already, or when the drive was silent. The app says them in the second case today too.
- **More awaits in the opening and in changes.** Something may now happen between two steps that ran in one go before. FR-1131's lines matter most: `tidy` is asked, then the entry is written, as before.
- **Tests that turn a clock by more than a minute** now meet the check. In the sets I ran, none failed for that reason.
- A second program of the same computer is not concerned: it judges by the process, not by time.

**Size:** build 1 about 240 lines of code, a test file of about 280 so far; one to two rounds of review. Build 2 about 60 lines and its tests.

**Open branches** [read]

| Branch | Same lines | Order |
|---|---|---|
| `wip/fr946-work-at-a-move` | the strongest: `repo/txn.ts:174` (`add`, the line after mine), `repo/mutate.ts` imports, `audit-store.ts` `append`, `projects.ts:132-147`, `restore.ts:821`. Its change is `mkdir` to `makeInside`. No conflict in meaning. | build on it, or join it first |
| `wip/fr1066-late-quick` | `repo/library-audit.ts:84-90` (the undo of a reason line) and `:163` (`checkLibraryAudit`); `state.ts:200` and `repo.ts:1664` are elsewhere in the file. It stops removing whole reason lines, so a line left by a lost lock stays and is not shown. | join first |
| `wip/fr1142-split-backups` | `backup.ts`, `move.ts`: build 2 only | join before build 2 |
| `wip/fr1132-older-copies` | `retention.ts`: build 2 only | join before build 2 |

No open branch touches `lock.ts`. [read, for the branches in the list above and `wip/fr1011-merge-keeps-texts`, `wip/fr825-private-copies`]

## 8 Planted faults for the two adversarial reviewers

Each must turn a test red. None was planted by me.

1. `sure()` asks only the wall clock.
2. `sure()` asks only the monotonic clock.
3. A wall clock that went back counts as fresh.
4. The time of the last check is taken after the write.
5. A missing lock after a gap is written anew.
6. A missing lock counts as lost although the whole folder is not there.
7. No second reading after the 1.5 s.
8. The heartbeat writes without looking at the time again.
9. No limit on a question the drive does not answer.
10. `holdLock` in `onPlan` stands before the note's line instead of after it.
11. The undo in the process runs although the lock is lost.
12. The undo asks once at its start only.
13. `recoveryPending` is not set after a change was left to the other computer.
14. `beforePlace` is left out of copies, or of plain writes.
15. The check delays a project's lock.
16. The opening asks only the mode (FR-1131's form).
17. `keepsLock` is given to recovery as the mode check, so that "offline" stops an undo in the middle (three tests of `opening-close` must turn red).
18. After "offline" the age of the last heartbeat is forgotten.

Attacks beyond the tests: two real processes with `SIGSTOP` and `SIGCONT` in place of sleep; stop at every write of a change in turn; a real network folder; a drive that answers reads but not writes.

## 9 Questions

For the coordinator:

1. **A missing lock after a gap counts as lost. Agreed?** I recommend yes. The other choice is to go on with a log and files that may be old, and that is the harm itself. The price is one needless reopening when only the lock file was removed.
2. **30 seconds for a drive that does not answer, 20 tries for one that is not back. Agreed?** I recommend these. The folder watch calls a folder gone after about 10 seconds and then reopens it by itself, so the longer times are for the command line and for silent drives.

For the owner, both can wait and neither holds the repair:

3. **A project's log that already has two entries of one number says "changed or removed outside the app". That is not true if two computers wrote at once. Shall the app say so?** I recommend: leave the words now, and decide a sentence only if such a library is really found. The repair stops new ones.
4. **When the other computer has closed the library already, the banner still says "Changes are off until the library is closed there". Shall there be a sentence that says to open the library again?** I recommend yes, together with the next batch of words. Until then the existing sentence is shown.

## 10 What I did not check

- Nothing on a real Mac or Windows computer: how the clocks and timers behave in sleep, dark wake, and how fast a network drive or a synced folder is back. To try on a Mac: open a library, sleep for ten minutes, print both clocks before and after.
- No real sleep and no two real processes. All tests drive the clocks.
- No real synced folder, no real network drive.
- Build 2 and the line for bulk imports: planned from reading, not tried.
- An encrypted project, a restored project, the library's own log and `publishRecorded` after a sleep: repaired in the patch, without a test of their own.
- What the forms do with typed text after a refused save.
- The full test run, the end-to-end tests, and the tests of the command line.
- `repo/lock-mid-read` in full, `repo/close-guard` in full (a run was cut; what had run was green), `retention`, the worker's tests and the imports' tests.
- After sets a to c I changed one comment in the patch and added one test. Only the test file and the five rows ran after that.

## 11 Corrections from the check

By the second reader, 26 December 2026. These count more than the text above. Base `02f9a7ab`. Tests, logs and patches are in `check/`, beside this paper. "The patch" is `scratch-repair.patch`. A and B are the two computers.

**Outcome.** The fault is real and the main idea holds: ask the lock file again after a gap. The patch as it stands is not enough. With it, eleven of my rows still damage B's work, B's lock or the log, or hang. All but one of them (C10 a) are cured by the small additions below, tried in `check/mended-2.patch`.

**The fault shown again with two real processes and real clocks** [ran: `check/base.log`, `check/rep.log`]. A saves as fast as it can, is stopped for 125 s with `SIGSTOP`, B opens and saves, A goes on with `SIGCONT`.

| | On `02f9a7ab` | With the patch |
|---|---|---|
| B still has the library open | A saves once more; two entries have one number; the log does not verify | nothing saved, log verifies |
| B has closed it again | A saves 566 more changes in four seconds, and does not stop; the log does not verify | nothing saved, log verifies |

Section 5's sixteen tests are green with the patch here too. [ran]

**C1. The taking of the lock itself can still end with two holders. This changes the plan: the lock file is read once more directly before each new lock goes to its place, in the check after a gap, in the heartbeat and in `acquireLock`.** Section 4 says a renewal works "as an opening does". Two cases. With the patch both computers save, and the log does not verify. [ran: L2, L3; L3 is the same on the base, where L2 cannot arise because nothing is checked]
- A wakes and reads its own lock. Writing the new one is slow. Meanwhile B judges the old lock stale, writes its own, waits and reads it: B has the library. Then A's write lands over it, and A reads its own lock. The patch lets up to 60 s pass between A's reading and its rename; B's wait is only 1.5 s.
- B judges A's lock stale and then stands still (`lock.ts:144-167`). A wakes, checks, works. B goes on and writes its lock over A's. A counts as sure for up to 60 s. The patch does not touch `acquireLock`, though the table in section 2 puts the lock file (E) in build 1.

Repair, tried, both green: the new hook `beforePlace` reads the lock again when the new file lies ready. If it is not what was judged, start again. What stays is the rename itself.

**C2. A silent drive can still hang a change without end. This changes the plan: the ordinary heartbeat's reading and writing get the same time limit.** If the heartbeat was already reading when the drive fell silent or the computer slept, `confirm` waits for that heartbeat, and its reading has no limit. The change had not ended after 3 s, where the limit was 0.1 s. [ran: L1; the cause is read] So "a silent drive ends in a refusal, not a hang" is not true of the patch. Repair tried, green.

**C3. A check that was given up can still write its lock later, over B's.** [ran: L5] Repair, tried with `mended-1.patch`: `fresh` also refuses when the check was given up or the heartbeat was stopped.

**C4. Silence must not count as loss. This changes the plan and the answer to question 2.** With the patch, a drive that needs more than 30 s to answer after waking makes the library read-only for good, with "locked by another device", although nobody took it. Today such a library goes on by itself when the drive answers. [ran: L11, green on the base, red with the patch] The same when the lock cannot be written for a while in ordinary work: today the limit is two minutes, with the patch about 80 to 110 s [think, from the numbers]. [ran: L6, green on the base, red with the patch] So "as today after two minutes of failures" is not right. R759 already names "locked by another device" for a missing folder as false (see C11). Repair, tried, green:
- No answer at the start of a turn: only that step is refused. The handle stays in doubt and asks again at the next step or heartbeat. Nothing is written in doubt.
- Failures count as loss only when the last good check is also more than two minutes old, as today.
- No answer in the middle of a change: the handle is given up as in the plan, because the change's note must be left to the next opening. That opening undid it cleanly. [ran: L12]
- Ask once per change. My build asks twice, which doubles the wait.

The wording at the first point is in C12.

**C5. An undo must ask directly before it touches something, not only before each step. This changes the plan.** Between the question and the act, an undo reads whole files and copies the kept original (`repo/txn.ts:617, 637, 663, 675` and the rename back). Asleep there, A's undo put the old file back over B's saved file, with the patch in place. [ran: S1] Section 4's "What stays open" does not name this gap; it says only neighbouring instructions are left. Repair, tried, green: ask before each removal, truncation and rename, and in `beforePlace` for the copy put back. A refusal there must not be read as "could not look".

**C6. Undoing or closing an interrupted change by hand is not covered. This changes the plan: `repo/pending-writes.ts:253, 257` and `486, 488` belong to build 1.** Section 2 lists lines 453-582, but the patch changes only the opening's part. Asleep in the middle of "undo", A removed the file with B's line and the app said it was done. The log verified, so nothing shows the loss. [ran: S7, red with and without the patch] Repair, tried, green: pass the question into both undos, and ask before the choice is recorded, before the cut-off line is cut (`:236`) and before the note is removed (`:278`). `closePendingWrite` got only part of this in my build (its two undo lines, not `:486` and `:508`) and has no test of its own.

**C7. A can write its note of the change anew after B has removed it. This changes the plan: `retractDir` (`repo/txn.ts:259`) asks too.** A sleeps before it makes a folder; B undoes A's change, removes the note and makes a folder of that name; A wakes, finds the folder and writes the whole note again. With the patch, the change is refused, but the note stays. At the next opening the project takes no changes ("interrupted change"). [ran: S3] Repair, tried, green.

**C8. The gap after the note's line can be closed, and it is the commonest one. This changes the plan: ask once more after the note's line, before the file, folder or trash step.** Section 4 names trash and folders and says no check can close them. It leaves out small files (`repo/mutate.ts:317`), which are most writes. The note's line is a file of its own with a flush to the disk, which can be slow. Stopped there, A replaced B's file, and in the other case moved B's file into the trash of a change that no longer exists; the next opening clears that away [think]. [ran: S4, S5; here B's work was done by hand in one go] Repair, tried, green: `holdLock` before `mutate.ts:282, 317, 377`. In ordinary work it costs two looks at a clock.

**C9. A line whose writing fails after waking is cut off without asking (`repo/io.ts:195`). This changes the plan.** The flush fails because the drive is not back yet; the program cuts the file to the old length, and B's line goes. [ran: S6, B's work by hand] Repair, tried, green for `appendLine`. The change log and the audit log use the same function and need it too. So does the undo in `changelog-store.ts:30` [read].

**C10. Smaller things that are not as the paper says.**
- a. **Closing.** Asleep between reading the lock and removing it (`lock.ts:257-261`), A removes B's lock. [ran: L4; red with the patch and with my additions] It is a third gap that stays. B's next heartbeat writes the lock again if B is awake; until then a third computer could open. The table's "E: build 1" hides this.
- b. **"A second program of the same computer … judges by the process, not by time" is wrong.** `isStale` asks the time first (`lock.ts:59`). After a sleep a second program of the same computer takes the library at once, although the first one lives. [ran: L7] The repair covers it, but the banner then names this very computer as the one that has it locked. [read]
- c. **"A project's lock is not delayed" is wrong** when a change is already waiting for the check. The lock waits for the turn in progress, so for the whole limit: 2 s with a limit of 2 s, 0 s today. [ran: E2] This agrees with R379 and R758 (4), so I would accept it, but the limit is 30 s and more, and planted fault 15 must say "with an idle queue".
- d. The check has no limit as a whole: twenty tries, each with up to three questions of up to 30 s. A slow drive could hold a change for many minutes. [read] Give the whole check one limit.

**C11. Rulings the paper leaves out.** [read in the ledger]
- R379: a project's lock waits only for the change in progress. See C10 c.
- R758 (4): a lock under a stuck write does not wipe the key. The paper takes only "no synchronous call" from R758.
- R759: its design found that "locked by another device" is false when the folder is only gone. That is why silence must not set this state (C4).
- R309 also says that the instant between the check and the write is recorded and accepted. That supports the gaps that stay.
None of them forbids the repair.

**C12. Words. No word is new. Three existing ones are untrue at a new moment.**
- "locked by … until the library is closed there", when B has closed it already. Named in question 4. It is now a sure case, not a rare one.
- "locked by another device" for a silent drive: comes earlier and more often with the plan. C4 takes it away, except in the middle of a change.
- In its place, with C4, one refused save says "This library is open read-only, so nothing can be changed." while no banner stands there, since the library is not read-only. It is untrue too, but it passes by itself. A true sentence would be a new word and is the owner's.

**C13. What held.** [ran, with the patch, unless said]
- Twenty waiting changes share one check and are all saved. A clock set back alone does no harm.
- A, B, A by turns: whoever lost it is refused, the log verifies.
- A wakes while B's opening is undoing A's change: A writes nothing, B's undo ends cleanly.
- Asleep after the change counts: it is said to be saved, and both computers' work stands.
- An encrypted project: refused after a take-over, saved when nobody took it, and it can be locked.
- With my additions: types of the product code clean; 21 neighbouring files passed, among them `repo/close-guard` in full (942), `opening-close`, `reconnect`, `overlapping-opens`, `retention`, and the `txn`, `trim`, `rollback` and `pending-writes` files. [ran: `check/m2.log`] Four rows were red in that run: C10 a and C10 c; one of the colleague's rows, which expects "locked by another device" for a silent drive (C4); and my L5, which expected a refusal where the second try rightly saved. So C3 was last seen green in `check/rep.log`, before the C4 change.

**C14. Tests and size.** The builder takes `check/fr1151-check.test.ts` (L1 to L12, S1 to S9, E1, E2) beside the first file, and `check/fr1151-real.test.ts` as a check by hand (over four minutes). L4 and E2 state facts and must be turned round; L5 needs a second look after C4. Order of the branches as in section 7; `wip/fr946-work-at-a-move` now also meets C9, because it changes `repo/io.ts`. [read]

**C15. Questions, changed.** Question 1: yes, I agree. Question 2: the times are fine for one refused step, but silence should not count as loss (C4). Question 3 and 4: unchanged.

**What I did not check:** no Mac or Windows, no real sleep, no real network drive or synced folder. The additions together with the service's tests, the imports, the workers, the command line, moves and backups. `closePendingWrite`, a restored project and `publishRecorded` after a sleep. Build 2. Whether the plan's line for bulk imports works. Every line of the ledger (I searched it by words). The worktree is clean at `02f9a7ab` again.

### From the third reader (harm to what works, and completeness)

26 December 2026. Base `02f9a7ab`. Files in `check/`: `fr1151-third.test.ts` (rows T1 to T8), `mended-3.patch` (the first reader's `mended-2.patch` plus C16 to C22, 19 files, 355 lines added, 87 removed), logs `t1.log` to `t4.log`. The lines named are of the base unless "patch" is said.

**Outcome.** The fault, the cause and C1 to C10 hold where I tried them: the first reader's rows gave the same results here. But both patches still leave four places where A destroys or strands B's work (C16 to C19), and C4 brings three new harms of its own (C20 to C22). All seven are cured by small additions, tried, without a new word.

**C16. A library move is the worst place left out, and it is not "a stale entry". This changes the plan: a move's marks (`move.ts:1462-1468`, `1473-1482`) belong to build 1.** A checks its copy against the old place, sleeps, B opens the old place and saves. A wakes and marks the old place as moved. A says the move is done. B's saved line is not in the new library, and the old place is closed to changes. [ran: T6, red on the base and with `mended-2.patch`] The check of a big library takes long, so there is time for a sleep. For a split the same step also gives the old place a new library id. [read: `move.ts:1500-1525`] If A already knows the loss and B has closed, `move.ts:1475` takes the old lock itself and marks all the same. [read]
Repair, tried, green: before the marks, and directly before each write into the old place, ask the lock of the source. Lost or no answer: the move ends with the existing `MoveVerificationError`. Its sentence is true here: "The copied library did not verify; the old copy is kept and nothing was switched." B goes on, and a later move takes B's work along. That later move needs another folder: the first one is refused as a stale copy, as today. A move during which A slept and nobody came ends as today. [ran: T6, T6b] A split was not run.

**C17. A's backup after waking destroys the backup B is making. This changes the plan: the start of a backup and `settlePending` (`export/backup.ts:1129, 1265-1268`) belong to build 1.** A's backup first tidies up what "an interrupted backup" left, before anything passes through the queue. It takes B's running backup for one, and removes its file. B's backup then fails. [ran: T5, with two separate copies of the program's memory; red with `mended-2.patch`, although A is refused a moment later] The daily backup starts from a timer [read: `state.ts:3310-3347`], so it can be the first thing that runs after waking [think]. So section 4's "any change in the queue that runs first" does not protect here. Repair, tried, green: ask the lock before the first step of a backup and in `settlePending`. Pruning by hand passes through `settlePending`, but must itself stop when the answer is no; I did not build or try that.

**C18. The list of library-wide tags can lose B's tag. This changes the plan: `repo/collections.ts:327-346` and `:422` belong to build 1.** These writes run in the queue, but not through a change with a note, so no step asks after the start of the turn. Asleep there, A writes its old list over B's; B's tag is gone. [ran: T3, red with `mended-2.patch`] If the log line then fails, A also puts the older list back. [read; my row T3b did not reach that place] Repair, tried: ask in `beforePlace`, before the log line, and before the put-back.
The record of kept warnings (`repo/kept-warnings.ts:112, 133, 179`) is of the same kind and asks nothing. [read] It needs the same line; not tried.

**C19. A new recovery code of A can replace the one B gave out. This changes the plan: `activateStaged` (`repo/projects.ts:525-537`) belongs to build 1.** The key file is written after the change counts, outside every step that asks. Asleep there, A writes its older key file over B's. The recovery code B was shown no longer matches the key file, and A says its own is good. The passphrase is not touched. [ran: T4, red with `mended-2.patch`: the file is A's; I did not try B's code itself] Repair, tried, green: ask in `beforePlace` and before the staged file is removed. When refused, use the existing sentence for "put in place, but could not be shown", not the one that says the current code still works: B's opening has put A's earlier code in place itself. `completeRecoveryActivation` (`:581-582, 589`) writes the same files at an opening after one question; add the same. [read, not tried]

**C20. C4 is wrong for an opening. This changes the plan: an opening that gets no answer gives the handle up.** C4 says that the handle "stays in doubt and asks again". An opening asks once, stops tidying for good, and the repository then takes no change until the library is opened again (`repo/state.ts:442, 610`). The handle still says read-write. So every save is refused, no banner stands, and nothing passes by itself. A silence of 0.7 s with a limit of 0.1 s was enough. [ran: T2, green on the base, red with `mended-2.patch`] Repair, tried, green: if there was no answer while the opening ran, call `giveUpLock` at its end. The banner is then the existing one. The condition must be "no answer", not "opened in part": my first try took the second and broke a test of `opening-close` (FR-1131). [ran]

**C21. With C4, an unlock can be refused although the project is unlocked. This changes the plan: `finishUnlock` (`repo/projects.ts:310-319`).** The key is put in memory first, then the entry is written. If the lock gives no answer in between, the person sees a refusal, but the key stays in memory and the log has no `key.unlock`. The service does not reach `afterUnlock` or `publishState` (`routes/projects.ts:171-175`), so the screen can go on showing the project as locked. [ran: T1 for the library; read for the service] Repair, tried, green: when the entry is refused for that reason, lock the project again, then refuse.

**C22. Section 4's line for imports is needed, and it works. This changes the plan: it is part of build 1, not an extra.** Without it, 80 references with a take-over after the first 64 gave 16 "failed" items. With `ReadOnlyLibraryError` in `isClosingCut` (`import/bulk/run.ts:749`) none failed, and the import ends as paused. [ran: T8] A short silence now pauses an import too, and it must be resumed by hand. [ran: T7] That is a price of C4.
Find has the same trouble and is not in the plan. One refusal stops it for the project as "read-only" (`find/runner.ts:1654`). It starts again only at an unlock or an opening. [read: `find/runner.ts:2869`, `state.ts:2294, 2972`] After a lost library that is right. After a mere silence it is not: the library can be changed again, but Find stands still. The builder should let a refusal without a reason wake Find again when the lock is good. Not tried.

**C23. The table in section 2 is not complete.** [read]
- In the queue, but without a question after the start of the turn: C18, C19, and the copy back of a missing file (`reconnect.ts:1355-1407`; it never replaces a file, so the harm is small).
- Marks for the audit log are asked already: `holdsLock` (`repo/attention.ts:252`) reads the lock file before each. Leave it.
- The harm in group F is larger than "a list with a stale entry": see C16 and C17. Of group F, what then stays for build 2 is the list and state files of backups, worker journals, run lists, retention, the index, work folders and the look-up cache. An index rebuild also replaces the index file B has open (`index/rebuild.ts:459`); it can be built again.

**C24. Two small points on C1.** [read] `acquireLock` tries twice only. If the lock changes under it both times, the answer names this very computer as the holder (`last = mine`). It should read the lock again and name who is there. And if the heartbeat finds another's lock directly before its rename, `mended-2.patch` ignores it while the last check is younger than 60 s; it should count as lost at once.

**C25. Rulings left out, beside C11.** [read in the ledger]
- R154 e: nothing is written under another device's lock. This is the ruling the whole repair serves, and backups name it in their own code (`export/backup.ts:1506`).
- R247 c is read too narrowly in section 3. The code of the move applies it to the marks: they are written only under the old copy's lock (`move.ts:1470-1472`). C16 breaks that today.

**C26. Words.** No word is new. To C12 add:
- After a refused unlock (C21), "This library is open read-only, so nothing can be changed." is untrue in the same way as in C12, third point.
- After an opening without an answer (C20), "locked by another device" stands although nobody took it. Without C20 there would be no banner at all, which is worse.
- The two existing sentences used in C16 and C19 are true. In C19 there is one exception: after a silence without a take-over, "put in place" becomes true only at the next opening.

**C27. What held.** [ran]
- With `mended-2.patch`: the service's tests for a folder gone, back and silent, a lock during a change, the look-up cache at closing, backups, backups at closing, and moves: 10 files, 485 passed. The first reader had not run these with the additions.
- With C16 to C21 added: closing and disk-full imports, worker client, job journals, Find's runner and queue, run lists, download runs, watches at closing, unfinished moves, project locks in the service, and the command line: 17 files, 774 passed, 17 skipped.
- With all of it: types of the product code clean; 14 files, 742 passed, among them moves, reconnect, keys, recovery codes, openings, and imports. Three rows were red, all three explained in C13: L4, L5, E2.
- Ordinary work costs no reading of the lock in a change. The heartbeat now reads the lock twice every 30 s instead of once. [read]

**C28. Size and order, changed.** Build 1 is now about 355 lines added and 87 removed in 19 files, without tests. It then touches `move.ts` and `backup.ts`, so `wip/fr1142-split-backups` must be joined before build 1, not only before build 2. If that should not wait, make C16 and C17 a small build of their own right after that branch; the rest of build 1 does not need them. The builder takes `check/fr1151-third.test.ts` as well.

**What I did not check:** a real Mac, Windows, sleep, network drive or synced folder. A split with a sleep in it. The kept warnings, pruning by hand, `completeRecoveryActivation`, relink, Find after a silence, and the rest of group F: read only. Resuming the paused import of T8 at a new opening. The screens themselves. The full test run. The ledger was searched by words, not read line by line. The worktree is clean at `02f9a7ab` again.
