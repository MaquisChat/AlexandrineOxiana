# Files that arrive late: the design to build

Code: `/home/user/wt/rv9660`, commit 52d6f0a5, read only. 26 December 2026 UTC. No test of the repository was run. Six adversarial readings are worked in (section 9). The rules of steps 1 and 2 ran in a small model with invented data (`../model/corrected.mjs`, section 8).
Paths begin at `packages/library/src/`; `service/` is `apps/library-service/src/`. Fault numbers are those of `late-files-r1169.md`.
"Computer 2" is the one that opens before all of computer 1's work has arrived.
The longer text before this one is `plan-before-settling.md` beside it. **Build from this paper only.** Where they differ, this one counts.

## 1. The decision

1. **The record says itself what it was built on.** `project.json` carries a random number of its state and the numbers of the states before it. The log repeats the number: only a state that the log names is taken for finished work.
2. **One look before each change**, with few outcomes. The app refuses changes for ten minutes at most, then not again for an hour.
3. **Nothing on the disk is replaced unseen.** Directly before `project.json` is written, the file there is looked at. One that memory was not built on is kept beside.
4. **What the log calls withdrawn or deleted stays so**, whichever record arrives later.
5. **The list of an encrypted project remembers what was removed**, so two lists can be joined.
6. **What is rare or needs a new clock is in "Not now"** (section 5), with what stays open because of it.

**What no step here can help**
- When nothing newer has arrived yet, the disk does not show that anything is missing. In an encrypted project the unlock itself writes the first entry of the morning. This is the largest rest; only Q2 makes it smaller.
- **An opening reads the record that is there, as today.** If the other computer's file, built without this computer's last work, was the last one sent, that work is in no file of the folder any more. Withdrawals and deletions come back from the log (step 2, F). Other work of this computer is then only in the change log and the backups.
- A project opened while the file of a failed change of the other computer lay there keeps that change.

## 2. Rules for all steps

- **In doubt, as today.** Nothing is refused, kept or skipped without a sure sign.
- **Nobody's work is replaced in silence.** Memory is replaced from the disk only by a finished state that was built on memory's own.
- **No new sentence.** Nothing in a log is rewritten.
- **One computer: nothing changes for the person.** No refusal, no wait.

### 2.1 "Several computers"

New `severalComputers(core)` in `repo/state.ts`. `core.devices` holds, for each `device` in the logs of this library (all projects and the library's own), the time of its first and last entry; filled where the logs are loaded, moved on when a log has grown. True if some other device
- has an entry later than this computer's first one, or
- has an entry of the last 30 days, or
- exists at all while this computer has no entry here yet.

So a computer that replaced an older one counts as alone after a month. Accepted limit: a single computer whose settings folder was made anew has a new device id and counts as two for up to 30 days. The step that is built first brings the function and its test.

## 3. The build steps

"READY" means: no owner's answer, no new word, no open ruling. "After" is only the order of building. Sizes are guesses: lines of code without tests.

| Step | What | State | After | Size |
|---|---|---|---|---|
| 0 | Two new people in one group (a fault found on the way) | **READY** | nothing | 20 |
| 1 | The record's state | **READY** | 0; the shared lines of `repo/mutate.ts` are joined with FR-1151 | 130 |
| 2a | The look at the log's end | **READY** | FR-1151 | 200 |
| 2b | The look at the record | **READY** | 1, 2a | 300 |
| 3 | Encrypted projects: list and sealed details | **READY** | 1; the join after 2b | 180 |
| 4 | The day of destruction | **READY** | nothing | 80 |
| 5 | A change-log file for each computer | **READY** | nothing | 80 |
| 6 | A young lock that is half written | **READY** | FR-1151 (same lines) | 60 |
| 7 | Three small places (26, 37, 34) | **READY** | nothing | 60 |
| 8 | First automatic backup after ten minutes | **READY** (R-b: yes) | nothing | 60 |
| 9 | No entry by itself into a log that is not here | **READY** (R-a: yes) | nothing | 40 |
| 10 | A part that is not here yet | **WAITS** for the owner, Q1 | 1, 2b, 3 | |
| 11 | Both changed: tell the person | **WAITS** for the owner, Q5 | 2b | |
| 12 | The other questions | **WAITS** for the owner, Q2, Q3, Q4 | each alone | |

**Order:** 0, 8, 9, 4, 1, then 2a, 2b, 3, 5, 7, 6.

### Step 0. Two new people in one group

By reading: in an encrypted project whose rules put codes for names, a group (repo/sources.ts 614) with two sources by two new people writes the record twice. The second write begins from `st.data` (677), which changes only at the commit. So the first person is missing in the record, though the first source names that person. Happens on one computer too.
**Repair:** `writeProjectData` remembers the full record it was given for this change (`pendingRecord`, a `WeakMap<Tx, …>` like `pendingManifest`, 357); `writeNewSource` begins from it if there is one.
**Test:** `createSources` with two sources by two new people: both are in the record. If the test is green on the old code, the step falls away and only `pendingRecord` is made in step 1.

### Step 1. The record's state

**What is written.** `ProjectJson` (repo/state.ts 88) gets an optional field:

```ts
state?: {
  id: string;      // 16 hex signs, randomBytes(8), new at EACH write of project.json
  entry: number;   // number of the last log entry of the change that wrote it
  before: string;  // ids of the states it was built on, newest first, separated by spaces, at most 500 ids
  sealed?: string; // encrypted projects: id of the state that last wrote fieldwork.json.enc
}
```

- **Reading** (`parseProjectJson`, 103): needed are `id` and `before` as strings (ids are 1 to 64 signs without a space) and `entry` as a whole number above 0; `sealed` counts only if it is such an id. **Unknown further fields, more than 500 ids or longer ids are never a reason to drop `state`.** Only a missing or wrong needed field is: then the number is unknown, which counts as "in doubt". An older version of the app drops the field when it writes.
- **Writing** (`writeProjectData`, repo/projects.ts 788): from the state in memory, or from the one this very change wrote last (`pendingRecord`), never from what the caller hands in. `before` is that `id` followed by its `before`, cut to 500 **ids**, never inside one.
- **A new number for each write.** A change can write the record many times (repo/sources.ts 631-640, 677-682), and a sync program can carry the first content away. The number of the earlier write goes into `before` of the next. `entry` is the same for all of them: `st.audit.head.seq` at the start of the change plus the number of its allow entries (`allowed.length`, repo/mutate.ts 579).
- `FieldworkSecrets` gets `state?: string`. When `writeProjectData` writes `fieldwork.json.enc`, that field and `state.sealed` get the number of this write. Otherwise `sealed` keeps its old value.
- `createProject` (170) writes `{ id, entry: 1, before: "" }`. A restore (repo/restore.ts 731-733) begins anew in the same way, with the number of its own `project.restored` entry.

**What the log says.** `AuditEvent` (packages/core/src/audit.ts) gets an optional `record?: string` beside `details`: the number of the **last** write of the change. `runMutation` sets it on the last allow entry of a change that wrote `project.json`; `createProject` and the restore set it too. Absent means nothing at all. Beside `details`, because tests compare whole `details`. `verifyChain` hashes every field except `hash`, so an older version verifies the entry.

**Nothing can be guessed from it.** The number is random. No checksum of any file stands in the log, so R369 (b) is kept.

**Files:** packages/core/src/audit.ts, repo/state.ts, repo/projects.ts, repo/mutate.ts, repo/sources.ts, repo/restore.ts.

**Tests first.** Create a tag: `state.id` is new, `before` begins with the old id, the last entry's `record` is the id. *Fails: no field.* A change that writes twice: two numbers, the first in `before` of the second, `record` is the second, `entry` the same. A source added in a plain project: no `record`. A change that fails: file and memory hold the old state; the next change's `before` has no trace of it. A record without `state`: read, the next write begins `before: ""`. A `state` with an unknown field, and one with 600 ids: still has its number. 500 ids and one more: 500 whole ids are written. Encrypted: `sealed` equals the number in the sealed file. No name, title or checksum in the entry; the chain verifies. A restored copy has a new number. `import/attach-abandon.test.ts` stays as it is.

**Faults to plant:** `entry` counts only one of two entries; **two writes of one change share a number**; an unknown field drops `state`; `before` is cut by signs; `state` is taken from the caller's copy; the number of a failed change stays in `before`; `record` names the first write or stands in the first entry; the restore keeps the old state.

### Step 2. The look before a change

**Where.** `lookBeforeChange(core, st)` in `repo/state.ts`: called in `runMutation` (repo/mutate.ts 551) and `authorizeOnly` (~505), inside the turn, **after** `recoveryPending` and `assertUnlocked` (a locked project is refused anyway, and F needs to read sources). It asks (A), then (B). FR-1151's question to the lock comes first; if the lock is lost nothing here is asked.

An unlock asks (A) in a turn of its own **before the key goes into the ring** (in `unlockNow` and `unlockWithKeyNow`, beside the `recoveryPending` question, writable library only). So a refused unlock leaves the project locked and records nothing.

**`auditNow` (repo/state.ts 759) never refuses.** It only catches up: whole new lines behind our last one are loaded first, then it appends. In every other case it goes on as today. Its entries often tell of something already done (a destruction, a backup, an undone import, an export); "nothing was changed" would be false there. This also covers the entries of an opening.

#### Step 2a. (A) The end of the log

`AuditStore` remembers, at `load` and `append`: the last segment's name, where our last whole line begins, its bytes, the file's size. A rollback that sets `st.audit.head = headBefore` puts this back too; a cut at the opening (repo/repo.ts 903) notes the end anew.

| Found | Several computers | One computer |
|---|---|---|
| Our last line at its place, nothing behind it, no later segment | go on | go on |
| Our last line at its place, whole lines behind it that follow from it (number, `prevHash`, own `hash`) | load the new lines, go on | the same (this is how a second computer first shows) |
| File shorter or gone; last line half here; new lines that do not follow | **wait** (C) | as today |
| Another line at our place | no wait: do what the next opening does (D) | as today |

Only the new lines are checked. A log that was already broken further up therefore goes on taking entries, as today. An empty log in memory and none on the disk: go on. After "as today" the size found is noted as the expected one.

**(D) A log that is another one, or still short after the wait.** Load what is on the disk, run `checkAnchor` with this computer's record, append the finding's entry as the opening does (`recordProblem`, repo/repo.ts 888) and push its existing warning, then go on. Today the app appends with a number that breaks the chain for good.

**The belt.** `runMutation` passes the remembered size to `AuditStore.append`; if `prevSize` differs, it throws `StillArrivingError` **before** `log.append(u)` and before a byte is written. The change is undone like any failed one. `withPatience` does not repeat this case: a bulk import falls back to storing item by item, as it does today. `auditNow` has no belt.

**The library's own log** (repo/library-audit.ts 38 `store`): if its end has changed and it verifies, it is loaded again; otherwise as today.

**(C) The wait.** The change is refused before anything is written, with the sentence that exists: `This record changed while it was being saved; nothing was changed. Try again` (`CHANGED_MEANWHILE`, repo/fieldwork.ts 200; moved to repo/errors.ts), as `StillArrivingError extends InvalidInputError`. Each new change looks again.
- **It ends ten minutes after its first refusal, whatever arrives meanwhile**, by the clock that only goes forward or by the wall clock, whichever says so first. A different cause begins a new ten minutes only if the last refusal is more than ten minutes ago.
- When it ends, everything then waited for is **given up**: the log's end, the numbers that are missing. For an hour no new wait begins for this project; what is missing in that hour is given up at once. Something given up is never waited for again until the library closes.
- Nothing is stored: the case arises only while the library is open.

**Long work waits instead of failing.** New `withPatience(signal, fn)` in repo/state.ts (an `AsyncLocalStorage`, as `inTurn`). Inside it `runMutation` and `authorizeOnly` meet a refusal **of the look** by asking again every five seconds, outside the turn, until it goes through, the signal stops it, or the library closes. It always ends, because the wait does. Set once at the beginning of: a bulk import's run; Find's runner; `job.finish` in worker-client.ts 1020 (so a finished transcription is not thrown away); the queues for text recognition and viewing copies; capture/download-run.ts; page captures; profile checks; the Zotero sync. An action by a person outside such a run is answered at once.

**Files:** repo/state.ts, repo/audit-store.ts, repo/mutate.ts, repo/projects.ts, repo/repo.ts, repo/fieldwork.ts, repo/errors.ts, repo/library-audit.ts, and the places named under "Long work".

**Tests first** ("B" is another `deviceId`).
1. Two valid entries of B laid under the open project, a tag created: the chain is whole. *Fails: a number used twice.* The same with an unlock, and with a backup's entry.
2. The log cut back while open: refused, untouched; laid back: goes through. Not laid back: after ten minutes one `audit.anchor-mismatch` entry, and the log still verifies up to its old end.
3. The log replaced by another of the same length: finding and warning at once, no second number.
4. A log broken long ago: a valid entry of B behind it, a tag goes through at once, no new finding.
5. Unlock during a wait: refused, `isUnlocked` is false, no entry. After the wait: unlocked, one entry.
6. A file arriving each minute: the wait ends at ten. Another cause six hours later: a wait of its own.
7. A destruction is done, then the log is short: its report entry does not throw "nothing was changed", the backups' step is reached.
8. One computer: 2 and 3 behave as today, also at the change after it. A computer replaced a year ago, an old backup laid back: the same.
9. A transcription that ends during a wait is stored after it. A bulk import has no failed item. The run is stopped during a wait: it ends.
10. FR-1151: B opened, wrote and closed while A slept: A's change is refused by the lock, nothing is read here.

**Faults to plant:** the look returns at once; it stands before the lock's question; only the size of the log is compared; a new segment is not noticed; a shorter log makes a single computer wait; the wait is prolonged by a new file; what was given up is waited for again; a rollback keeps the noted end; the belt notes its undo before it throws; the unlock asks after the key; patience waits inside the turn.

#### Step 2b. (B) The record

Noted for `project.json`: the sha256 of the bytes last read or written (in memory only), size, `mtimeNs`, `ctimeNs`, `ino`, and which row below it was. **After an own write only the sha256 of the bytes written is noted, no times:** the next look reads the file once. So a file that arrives just after the commit is not taken for our own. Same size, times and file number: the noted row counts again, without reading. (If the time is a whole second, or less than three seconds before the noting, the bytes are read all the same.) Same bytes: go on. Otherwise read it with `readProjectRecord`.

`M` is memory's state, `D` the file's. A missing number equals nothing. The first row that fits:

| No. | Found | What happens |
|---|---|---|
| 1 | `D.id` = `M.id` | as today (a change by hand is overwritten) |
| 2 | `D.id` stands in `M.before`, or is the number of a change that this process undid (`st.undone`, filled by the rollback) | an older file was laid back; memory goes on |
| 3 | `D` has a number, and the log has **no entry number `D.entry` whose `record` is `D.id`** | its log is not here, or the change was undone, or it is the first of several writes: **wait** (C), then row 5 |
| 4 | the log names it, and `M.id` stands in `D.before` | **take it in** |
| 5 | anything else | **both changed**: memory goes on, the file stays until the record is next written (E) |
| 6 | missing, half written or not readable, after three tries (0, 100, 400 ms) | **wait**, then as today |

The entry of row 3 is looked for with `AuditStore.readMatching(dir, [D.id])`, only when a file with an unknown number lies there.

**One computer:** a file without a number, a missing file, and a number that an entry of **this** computer names: as today. Any other unknown number counts as several computers: a new computer's first record can come before its log.

**One more sign.** An entry of another computer, arrived since the opening, carries a `record` that is not known: the newer record is on its way, **wait**. Known are: `M.id`, `M.before`, `st.undone`, and the `id` and `before` of the file on the disk and of every record kept beside. If it was so at the opening already, go on as today (Q1).

*Taking in* sets `st.data` and `st.project` (with `folder: rel`) in place, applies (F), and calls `core.onTakenIn?.(projectId)`; the service then runs `publishState()` after the turn. The index is left alone: a collection or tag made here is not put into it before the next opening either. Sources are not read again (section 5).

**When a change that does not touch the record writes it all the same.** With several computers `runMutation` writes memory's record after `fn`, inside the change, only
- in row 2;
- in row 6, after its wait, if `projectMovedAway` says no and the folder still holds one of the other marks of a project (`PROJECT_MARKS`); a moved project gets no wait either;
- in row 5, if `D` has a number **and this computer has itself changed the record since the opening, the last taking in or the last such write** (`st.recordOwn`, one flag). So one own state is put back once, and two open computers do not write over each other without end.

In every other case the file stays, as today: a computer that only adds sources never puts its older record over someone's new work. This is also so on the first day after the update and beside an older version of the app.

**It writes `await readFullData(core, st)`, read in the same turn, never `st.data`:** in an encrypted project `st.data` holds no details, and `writeProjectData` would empty the sealed file.

**(E) Kept beside: decided at the write.** `writeProjectData` reads `project.json` directly before it replaces it. If the bytes are neither those last read or written here, nor of row 1 or 2, nor of a write of this same change, the file is first copied, in the same change, to `<Project>/attention-set-aside/project-<state id>.json` (mode 0600; without a number: eight random hex signs; never a checksum). So a file that arrives during a long change is kept too, and nothing has to be remembered between two changes. The bytes read are handed to `TxnLog.replaced(…, expected)` (repo/txn.ts 207), as for governance.yaml: if the file changed once more, the change ends with `StillArrivingError`.
- One computer and a file without a number: as today, no copy.
- The name ends in `.json`, so a restore gives the file the new ids of people like every other one (repo/restore.ts 758).
- A copy whose number stands in `before` of the new one is replaced by it. The folder is chosen as repo/attention.ts 571 does (a link is never used).
- **The person is taken out of the copy when it is made:** everybody whom (F) or `retiredParticipantCodes` of memory names as deleted.
- **A deletion reaches the copies.** `deleteParticipant`, `deleteSession` and clearing a participant's details take that person or session out of every copy, in the same change. A copy that cannot be read as a record stops nothing and stays.
- **A withdrawn consent stays withdrawn.** If the other file marks a consent as withdrawn that memory holds as given, the mark is set in memory, and in what is being written, without asking the log. `retiredParticipantCodes` becomes the union of both.
- The person is not told until Q5 is answered.

**(F) What the log calls ended stays ended.** `st.ended` holds the ids and times of all entries that were not denied with op `consent.withdraw`, `participant.delete`, `session.delete` or `source.delete`: filled at the opening from the entries that are loaded anyway, and from each new line. No operation takes any of these back, and ids are never used again. It is applied to memory's record:
- a withdrawal: at the opening (before the opening's own hooks), with new lines, after a taking in: the consent gets `withdrawn: { at }` of the entry if it has no mark;
- a deleted participant or session: at the first look of a project, with new lines, after a taking in: it leaves memory's record, and its code goes into `retiredParticipantCodes`. **Not if something here is linked to it since** (the questions of repo/fieldwork.ts 757-770): then it stays.

Only memory changes; the next write of the record carries it. `writeProjectData`'s own reading of the log (FR-1065) can use the same set.

**Files:** repo/state.ts, repo/mutate.ts, repo/projects.ts, repo/fieldwork.ts, repo/repo.ts, service/state.ts.

**Tests first.**
1. B's record with one more collection and its entry: a tag created, both are there. *Fails: overwritten.*
2. Only the record: refused, log and file untouched. The log follows: it goes through, the chain is whole. *Fails.*
3. Only the log, naming a newer record: refused; the record follows: taken in. The same state at the opening: goes on. B's two changes arrive with only the second record: goes through. The record never comes: ten refused minutes in 24 hours.
4. B's change was undone, its file arrives; this computer has written an entry of the same number: never taken in, also when the old file follows. The same with this computer's own undone file and no second computer: no refusal.
5. B's change writes twice; the first content arrives, then the last: taken in, nothing lost.
6. A withdraws a consent, B renames a tag from the older state, both arrive. A then only adds a source: the withdrawal stands, also after opening again, and B's file lies beside. *Fails.* The other way round: B's withdrawal is carried over although the log does not name it. *Fails.*
7. Nothing changed here, B's new people arrive with an unknown state (first day after the update; and once written without `state`): a source is added, the people are still in `project.json`. The next tag puts B's file beside.
8. **Encrypted, with details, place, notes and a reason:** a source is added in rows 2, 5 and 6: all of them are still there.
9. B deletes a participant, A had made a tag: A adds a source: the person is in no file, the code stays retired. The same person linked to a new source here: stays.
10. A deletes a participant, then B's older record arrives and A makes a tag: the name is in no file of the project folder. Then a backup, restored, with a person deleted in the restored copy: in no file.
11. A withdraws and closes; B's file without it is the last one: after opening again the consent is withdrawn.
12. B's record is laid down while a change runs: it lies beside afterwards. Laid down between the reading and the replacing: the change is undone.
13. Row 5 found by a change that fails or is denied, then a source: B's file lies beside.
14. Both open, ten sources in turn: at most one record written by each for its own state, no more files beside after that.
15. `MOVED.json` laid in and `project.json` removed while open, a source added: no `project.json` appears.
16. One computer: a changed file, an older file, a missing file: as today, no copy, no wait.

**Faults to plant:** only times are compared; row 3 asks only whether the log is long enough; row 3 is left out; row 4 also takes in a file that memory was not built into; the undone numbers are forgotten; `st.data` is handed in; memory's record is not written back, or always; the copy is decided by the look and not at the write; the copy is not cleaned; (F) is left out at the opening; a withdrawal in the other file needs the log; the copy's name is a checksum; `onTakenIn` runs inside the turn.

### Step 3. Encrypted projects: the list and the sealed details

**The list remembers.** `Manifest` gets `removed?: string[]`. `putManifest` (repo/sources.ts 360) compares the list before and after the edit: an id that goes is put into `removed`, an id that comes is taken out. This covers a deletion, an undone import and a merge. An older version keeps unknown fields of this file, so the field survives it.

**When an id counts as removed.** `removed` alone can be the trace of a deletion that failed and was undone. So an id counts as removed if (F) names it, or the change log names its removal, or it stands in `removed` and its folder does not hold a record that opens and names this folder. If the log or the change log cannot be read, `removed` counts. A deletion whose log is late can therefore show the source a little longer, until the log arrives.

**Two lists are joined.** In step 2's look, when `manifest.json` has changed on the disk (noted like the record) and several computers use the library: all entries of both, without those that count as removed. The joined `removed` is the union of both, also for an id that is still shown. Where both have a different entry for one source, it is made again from the source's record (`manifestEntry`); if that cannot be read, memory's stays. Only memory changes; the next source writes the joined list. No wait. A missing or half-written file: memory goes on, as today. A new log line that names a removal takes the id out of memory's list.

**The list is completed from the folders.** New `completeSources(core, st)` in repo/sources.ts, called in `finishUnlock` (repo/projects.ts 302) before `projectUnlocked`, in a turn. It writes nothing, so it works read-only too. It also helps a single computer whose list is gone. For each folder in `Sources/` that the list does not name, all must be true:
- its record can be opened and names this very folder, and its id is not in the list;
- the id does not count as removed, and the change log names its creation;
- no note of an unfinished change names the folder, and no such note is unreadable.

Otherwise it is left out without a word and asked again at the next unlock. The change log is read only when there is such a folder.

**After a join and after `completeSources`, `st.sources` is set from the list** (added and removed ids): the app finds sources through it (repo/state.ts 852), not through the list.

**Sealed details are left alone when they are behind.** In `writeProjectData`: if `state.sealed` is set and `fieldwork.json.enc` is missing or carries another number, and what would be written has the same content as what was read (for a missing file: nothing), the sealed file is not written. **By content:** a missing `consents` equals an empty one, order does not count, `state` is left out. So a new tag no longer writes an older sealed file over a newer one. A change that itself sets, clears or deletes a detail goes on as today; that part needs Q1.

**What stays:** a source deleted by an older version of the app can show again until the log arrives.

**Files:** repo/state.ts, repo/sources.ts, repo/projects.ts.

**Tests first.** Two sources, `manifest.json` removed, unlock, add a third: three. *Fails: one.* An older list laid back while open: joined; `getSource` opens a joined source. A source removed by B stays away after A's next write and an older list laid back. A deleted source whose folder is laid back: not added, also when the list is gone and only the log or the change log names the removal. B's deletion is undone after its list was joined here: the source is there on both computers. A folder of an unfinished change, and a conflict copy with the same id: not added. Undoing an import of several and merging: the list is right after opening again. Sealed file older, a tag made: its bytes are unchanged; the same without `consents` and with two people in another order. *Fails.* The FR-1065 tests in repo/fieldwork.test.ts (905 and after) stay green, also the one in which a tag takes a deleted person out of the sealed file.

**Faults to plant:** `removed` is filled only by `deleteSource`; the joined list keeps only memory's `removed`; `st.sources` is not set; a joined list brings a removed source back; a source is added on its folder's word alone; the sealed file is compared by its number only, or as text.

### Step 4. The day of destruction

Fault 22 cannot be taken back, so this one refuses in doubt.

- `setGovernance` (repo/governance-edit.ts 341) adds `destroyAfter` to its entry's `details`: the effective `retention.rawDataDestroyAfter` of the rules saved, or null. A day only; it stands in the readable rules and in certificates already. No checksum.
- New `statedDestroyDay(core, st)`: the last entry with op `project.governance` that was not denied, after the last `project.restored` (`AuditStore.readMatching`, read only when the file's own day has passed).
- With several computers, files are due only if the day in `governance.yaml` **and** the stated day have both passed. A stated null: not due. No entry has the field: as today. The last such entry has no field while an earlier one has: not due, until the rules are saved here.
- Asked in `retentionDue` (retention.ts 190) and `assertDue` (repo/destroy.ts 303), with the existing `NOT_DUE`. The sentence is true where the newest known rules name a later day. In the last case above it stands for "the rules are not known", as it does today for rules that cannot be read.
- `GET /projects/:id/retention` (service/routes/governance.ts 296) gives the stated day as `destroyAfter` when it is later than the file's, or null when it is null. So the screen does not show a passed day with nothing due.
- It does not matter whose entry is the last: an older file laid back over this computer's own later rule is caught too.
- A day moved forward **by hand** in the file counts, with several computers, only after a save in the app.

**Tests first:** B saves a later day, the old file is put back: nothing due, also a month later. *Fails.* This computer saved last, B's older file is laid over it: nothing due. *Fails.* An older version's entry last: nothing due; saving here ends it. One computer, day changed by hand: as today. No entry with the field: as today. The route gives the later day.

### Step 5. A change-log file for each computer

The month's file `YYYY-MM.jsonl` belongs to the computer that wrote the log's first entry. Every other one writes `YYYY-MM.<8 hex>.jsonl` (first 8 signs of the sha256 of its device id). If the first entry is not known, the second form is used. One computer keeps its file.
- `appendChanges` (repo/changelog-store.ts 13) gets the suffix from `runMutation`; `createProject` uses the plain name.
- `newestProjectChangeId` (index/changes.ts 127) stops at the first file with an id. It must take the greatest id of **all** files of the newest month that has one.
- `CHANGE_LOG` in repo/incomplete-lines.ts 36 learns the second form.
- `linkedAfterWithdrawal` (repo/fieldwork.ts 497) relies on the order of lines: sort by `at`, then by id.
- Readers that take every `.jsonl` need nothing (index/changes.ts 219, repo/projects.ts 370, repo/restore.ts 602 and 762, import/bulk/undo.ts 153, export/backup.ts 863). The library's own `changes/` stays as it is.
- Limits: an older version of the app does not cut a half line in a file of the second form. A single computer with a new device id (2.1) goes on in a second file; nothing is lost.

**Tests first:** B's change goes into its own file, A's is unchanged. *Fails.* index/fr913-fr916-stamps.test.ts: two files in one month, the newest id in the one that is read second. A half line in a file of the second form is cut and recorded.
**Fault to plant:** the search stops at the first file.

### Step 6. A young lock that is half written

`readLock` (lock.ts) says `"corrupt"` for half content and for any reading error. Tell them apart: `"corrupt"` and `"unread"`.
- `"unread"`: tried again after 200 and 600 ms, then as today.
- `"corrupt"` in `acquireLock`, when `writtenLongAgo(root)` says no: wait the settling time, read again; still half: `{ acquired: false }` without a holder. `holder` becomes optional; the message uses the existing "another device". A lock this very opening has just written: as today.
- The heartbeat leaves a half lock alone until `STALE_MS`, then as today.
- FR-1151's `sure()` treats a young half lock as "no answer".

**Tests first:** half a lock, one second old: not acquired, bytes untouched. *Fails.* Three minutes old: acquired. A reading error once: acquired.
**Tests that change:** both lay down a fresh `garbage{` and expect it to be taken over. lock.test.ts 198-203: its first two lines stay, the half lock becomes the test above. library.test.ts 252-255: a young one opens read-only, one older than two minutes read-write. Also lock.test.ts near 325.

### Step 7. Three small places

- **26.** `addOriginalInTx` (repo/assets.ts 484): the record is read, a long copy follows, the record is written. Read it again after the copy and add the file to that one. If the source's folder is another one by then, throw as for any changed source; the change is undone. Test: replace `source.json` during the copy; both are kept.
- **37.** File names in the source's record count as taken, beside those on the disk: repo/assets.ts 218 and 495, repo/import-ops.ts 124 and 166. Test: the recorded file is missing, a second one with the same label gets another name.
- **34.** `completeRecoveryActivation` (repo/projects.ts 555), when the entry of that issue is by another computer and several use the library: if the key file in use already equals the waiting one, do nothing at all: no warning file, no entry, no removal. That computer finishes it, or its removal arrives. If they are not equal (the waiting file came first), do nothing for a day after the entry, then as today. If the entry is by this computer, as today: after a crash between the two steps the code really was never shown. (The fault list's repair, removing the waiting file whenever both are equal, would lose that true warning.) Test: repo/recovery-code.test.ts near 389, once as each computer, and the waiting file first.

### Step 8. The first automatic backup after ten minutes (ruling R-b: yes)

With several computers, until ten minutes after the opening have passed, the pass at the opening and at an unlock (service/state.ts 1449, 2988) makes no backup and starts no "look up again" (1453, 2994). The backup is made at once if the last one is more than three days old. One timer beside `startBackupScheduler` runs both ten minutes after the opening; it is cleared on closing. `resumeDestruction` in the same pass stays at once. A backup asked for by hand is not touched. Test: service/server.test.ts near 747: last backup 26 hours old, none at the opening, one after ten minutes; one computer: at once; closed after five minutes: none.
It helps projects that are not encrypted. In an encrypted one the unlock writes an entry first (Q2).

### Step 9. No entry by itself into a log that is not here (ruling R-a: yes)

A new project of the other computer has arrived, its log has not. Today the opening writes entry 1 into an empty log, and the project's chain is broken for good when the real log comes. Only this case: the log is missing or empty, this computer has no record of its head, and several computers use the library. Then the opening does not call `recordProblem`, delivers no waiting notes and runs no opening hooks for this project, and the automatic backup leaves it out. Today's warning stays (its words are already not true here; Q4 replaces them). Changes by the person, and the unlock of an encrypted project, write as today until Q4. Test: move `audit/` away, open as B: no `0001.jsonl`; put it back, open: the chain is whole.

### Step 10. A part that is not here yet (waits for Q1)

Refuse with the owner's sentence, where step 1's numbers show it:
- the record is behind its log, or came before it (row 3), **already at the opening**: any change of the project, ten minutes;
- `state.sealed` does not equal the number in `fieldwork.json.enc`, or that file is missing: a change that sets, clears or deletes details, places, notes or a reason; one day.

The time of the first refusal is kept in the app's settings folder beside the anchors, so that it also ends for the command line program, which never stays open. Afterwards as today.

## 4. The faults

| Fault | Result |
|---|---|
| 1 | closed by 1 and 2 as far as something newer is on the disk; at an opening Q1, but withdrawals and deletions come back from the log |
| 2 | (a) repaired. (b, c) ordinary changes: 3; changes of the details themselves: Q1 |
| 3 | closed by 3 |
| 4 | FR-1151 |
| 5 | (a) a new project: 9; other short logs at an opening: not now. (b) 2, and 8 for the most common cause. (c) stays |
| 10 | change log: 5. The rest: not now |
| 13 | Q3 |
| 22 | closed by 4, from the first save of the rules after it |
| 24 | closed by 6 |
| 26, 34, 37 | 7 |
| new | two new people in one group: 0. It goes into the fault list as an entry of its own |
| 9 | Q2 |
| 28 (b), 31 | Q4 |
| 36 | stands (import/bulk/review.ts 197: the copy's checksum is not compared before the item is deleted). It has to refuse, and no sentence fits: one for the next batch of words |
| 11 (a, c), 12, 15, 20, 27 | already repaired |
| the others | not now, or a step of their own in the fault list |

## 5. Not now

| Left out | Why | What stays open |
|---|---|---|
| Checksums in the log | guessable (R369 b), and not needed any more | nothing |
| The hold, an unlock that is recorded later, its delivery through the outbox | a log that gets shorter while the library is open is rare; the wait covers it | in that moment an encrypted project cannot be unlocked, ten minutes at most; an entry of a backup, an export or a destruction that falls into it goes into the short log, as today |
| Late side lists: scheduled checks, Find's list, watch registers, review list, job journal, names and codes, Zotero's record, approval documents, library tags | each needs its own sign and its own clock; the readers showed refusals without an end | faults 6, 7 and the rest of 10: such a list can begin again with one entry |
| Sources that arrive while a plain project is open | nothing is lost; they are there at the next opening | 14 (v); 16 (stored twice) |
| Find's "was removed" for a source that has not arrived (17) | needs the same question to the change log as step 3; do it after 3, as its own small step | 17 |
| A source's record that is here but older | needs a number in every source record | an edit, or work in the background, can write it over a newer one; a destroyed file can read "live" again |
| This computer's last state number kept beside the anchor in the app's settings | would show at an opening that this computer's work is missing, but has nothing to say without Q1 or Q5 | section 1, second point |
| Details cleared here, in a record of the other computer that is kept beside later | the two records do not show whether they were cleared here or added there | such details can stand in the copy until the person is deleted or cleared again |
| Another computer's unfinished change is not undone for a day (guard H, 9a) | without the late unlock it closes an encrypted project for a day; whether `.tmp` travels is not known | 21, 29, rest of 23 |
| Undoing an appended line removes only its own bytes (9b) | with 5 the change log no longer needs it, FR-1151 covers the sleeping computer; the undo's rules are delicate (R497 to R505) | the review list and Find's list after a failed change |
| Waiting at an opening for a log that is shorter than this computer's record (guard G) | a replaced or restored library would be closed for a day | 5 (a) for known projects: the opening writes its finding into the short log |
| A half last line of another computer (38) | sync programs lay down whole files | 38 |
| Joining two records by itself | after Q5 | the other version lies beside |

**First to do after steps 1 to 3:** a trial with a real sync program on two computers (also fault 8: does `.lock` travel, does `.tmp`, in which order do files arrive). Its result decides which of these come back.

## 6. What must not change

- Rulings R12, R20, R21, R26, R27, R28, R82, R99 (I7), R131, R147, R154, R174, R369 (b), R397, R421, R439, R445, R497 to R505, R509, R778, R1174; FR-803, FR-1005, FR-1065 to FR-1067, FR-1112, FR-1113, FR-1131, FR-1137, FR-1142, FR-1151. R99 (I7) changes only by R-b, R82 only by R-a.
- Tests that must pass unchanged: repo/anchor-missing, repo/pending-writes, repo/txn-completion, repo/trim-entry, repo/trim-hold, repo/opening-close, retention-plan-stale, repo/schedules, repo/derived-text, repo/picture-comment-*, index/fr913-fr916-stamps, export/retention-r147, import/attach-abandon, move.
- lock.test.ts 198 and near 325 and library.test.ts 252 change with step 6; the daily backup at the opening with two computers changes with step 8.

## 7. Questions

### Ruled by the coordinator (26 December 2026)

- **R-b (step 8): yes, as recommended.** The first automatic backup and "look up again" wait ten minutes after an opening or an unlock in a library that several computers use, unless the last backup is more than three days old. Changes R99 (I7) for that case.
- **R-a (step 9): yes, as recommended.** The opening leaves a project's log empty, writes no finding into it and only warns, when the log is missing, this computer has no record of it and several computers use the library. The warning comes again at each opening. Changes R82 for that case.

R-c (fault 14 i, ii) and R-d (fault 30) belong to the backup work and to R131, not to this design.

### For the owner

(a) is the recommendation each time.

**Q1. A part that is not here yet.** Two computers share a library in a synced folder. The other computer has added people or notes, and the synced folder has not brought them here yet. If you change the same part now, the newer details can be lost.
- (a) Refuse this one change and say: "Part of {project} was written on another computer and is not here yet. Wait until your synced folder is up to date, then try again." If the part never comes, the app goes on without it: after ten minutes for the project itself, after a day for details of people and sessions.
- (b) Go on as today. Details that arrive later can be lost.

**Q2. Another computer has the library open but has been silent for more than two minutes.** It may be asleep, or its newest changes may still be on their way.
- (a) Ask first: "This library was last open on {name} and was not closed there (last sign of life: {time}). Its newest changes may not be here yet." Buttons: "Open without changes", "Open for changes".
- (b) Open without changes, with the notice the app has today.
- (c) Take over without a word, as today.

**Q3. Raw data is destroyed, and one of the files is not on this computer.** Today the certificate says that it was overwritten, which is not true.
- (a) Destroy the others, keep this file on the list of files that are due, and write on the certificate: "{n} files were not on this computer and were not overwritten."
- (b) Refuse the whole destruction until every file is here. This needs a sentence too.
- (c) As today.

**Q4. A project that is only half here, or whose files cannot be read.**
- (a) Leave out this project alone. If parts of it have not arrived: "The folder {folder} holds a project that has not completely arrived on this computer. It appears by itself when the rest is here. Leave the folder where it is." If its files cannot be read: "Some files of {project} could not be read, so it is not shown for now. The other projects are not affected, and nothing was changed. If these files are kept online only, check that this computer is connected."
- (b) As today: the first is shown as a damaged project or a changed log, the second can keep the whole library closed.

**Q5. Two computers changed the same project at the same time, each without the other's work.** One version stays in use. The other will be kept as a file in the project's folder; there can be more than one. In a project without encryption that file can hold people's details; if you delete a person, the app deletes them there too.
- (a) Say: "Another computer changed {project} at the same time as this one. The changes made on this computer stay in use. The other version is kept in the project's folder and has not been joined in."
- (b) Keep it without a word.

## 8. What was checked, and what was not

**The model** (`../model/corrected.mjs`): two or three computers, files that travel singly and in any order, the last upload wins, random runs of 16 to 24 steps, 60,000 each for five settings (also a file that arrives during a change, no number yet, an older app beside it). With the rules above it found none of these: another's work replaced and in no copy; an undone change taken in; a deleted person written back or in a later copy; a withdrawal in the log and the consent given in memory; an untouched older record over newer work; a refusal when everything has arrived. Seven rules were taken out one at a time; each was found. It does not cover step 3, the noted times, real files, a crash between two writes, or the time a person loses. "Nothing found" in random runs is no proof.

**Not checked**
- No sync program was tried. The order of arrival and the ten minutes are assumptions.
- FR-1151 was read as a plan, not as code. The place of the look must be checked against what was built.
- That no reader of `project.json` or `manifest.json` stumbles over the new fields: searched in the code, not tried. Tests that compare these files or log entries whole were searched by pattern only.
- Step 0's fault was found by reading. The joining of lists (step 3) was followed by reading only.
- If a log was split and one computer's entries are gone from it, its record is never "named by the log": it is kept beside after the wait, not taken in.
- A withdrawal in a file of the other computer's failed change is carried over as if it had been made. In doubt a consent counts as withdrawn.
- Before both computers have opened the library with the new version once, and beside an older version, records have no number in common: nothing is taken in, and nothing is put over them except by a change of the record itself, which keeps the other file beside.
- More than 500 states between two computers while one has the project open: counts as "both changed".
- The places for `withPatience` were found by reading; whether each is the beginning of all writes of its run must be followed by the builder. A run that comes to a backup's or an export's own turn meets no refusal there.
- Whether several requests of one import that fail at the belt leave something in the run's memory: not followed; the path is today's for a group that fails.
- In a copy kept beside nothing but persons and sessions is removed by a deletion. Collections, tags and reasons of withdrawals stay in it, and it goes into backups.
- Sizes in section 3 are guesses.

## 9. Corrections

"Taken" means it is in the text above. The first and second reading, and what became of them, stand in `plan-before-settling.md`, section 12.

### Fifth reading (findings in its order)

1. *One number for two contents.* **Taken:** a new number for each write.
2. *"Exactly this form" closes the format.* **Taken.**
3. *An undone change is taken in.* **Taken:** row 3 asks for the entry itself; own undone numbers are remembered.
4. *An older record written over a newer one by a change that does not touch it.* **Taken**, with one flag; put back once for each own state.
5. *A deletion made elsewhere is reversed.* **Taken, more simply:** (F), from the log alone. The other record's retired codes only join the list: they alone do not show that a deletion was finished.
6. *A copy made after a deletion.* **Taken.** For details that were cleared here **declined**: the other file does not show whether they were cleared here or added there, and the copy may be their only place (section 5).
7. *A wait that comes back.* **Taken**, both parts; the free hour gives up at once what it meets.
8. *"Nothing was changed" after a deed.* **Stands. Solved by cutting:** `auditNow` never refuses, so no patience is needed there. The price is named in section 5.
9. *The sealed details are emptied.* **Taken.**
10. *A record that arrives between look and write.* **Taken:** the copy is decided at the write.
11. *`removed` of an undone deletion; the union.* **Taken**, but the id stays in `removed` and only does not count, so that a late log still takes the source out.
12. *A withdrawal lost at an opening.* **Taken**, already at the opening and not only in the first change. The state number in the app's settings: not now (section 5).
13. *The clock belongs to the cause.* **Taken**, but a different cause within ten minutes shares the clock, or a row of arrivals would wait without end.
14. *Two new people in one group.* **Taken** as step 0.

### Sixth reading (steps 1 to 7)

1. *Sealed details emptied.* **Taken** (as 9 above).
2. *Row 5 replaces ordinary work.* **Taken** (as 4 above).
3. *A deleted person comes back.* **Taken** as (F), with the union of the codes.
4. *The unlock is refused after the key.* **Taken:** asked before the key.
5. *Belt and table contradict each other.* **Taken:** the size found is noted; also after a cut.
6. *A log broken long ago.* **Taken, more simply:** only the new lines are ever checked.
7. *Waiting for states already dealt with.* **Taken** (as 7 above).
8. *The duty to write back gets lost.* **Taken:** the row is noted with the file; the copy is decided at the write.
9. *Two open computers write without end.* **Taken:** once for each own state; a newer copy replaces the older of its line; Q5 says that there can be several.
10. *The copy keeps old ids in a restore.* **Taken:** its name ends in `.json`.
11. *A moved project is made again.* **Taken.**
12. *`authorizeOnly`, exports, backups.* **Taken** for the first; the others are never refused.
13. *Entries at the opening.* **Solved** by 8 above.
14. *The index does not follow.* **Declined, and the plan's own rebuild cut:** `indexProject` (index/db.ts 845) writes only the project's name row, and a collection made here (repo/collections.ts 20) is not put into the index at once either. The next opening compares the change logs.
15. *The file noted after a commit can be the other's.* **Taken:** the bytes written are noted, not the times.
16. *`st.sources` and `removed`.* **Taken.**
17. *Compared as text.* **Taken.**
18. *Two lock tests turn red.* **Stands, taken.**
19. *Fault 34, the waiting file first.* **Taken.**
20. *500 signs or 500 ids.* **Taken.**
21. *A new device id.* **Named** as a limit. The other proposal is declined: more rules for no loss.
22. *A passed day without a reason.* **Taken.**

Found while correcting: the look stood before `assertUnlocked`; it moved behind it. What the log names as withdrawn or deleted must also be applied after a taking in, and to a record that was already old at the opening (found by the model).

### Third reading (findings in its order)

1. *A change with two requests makes its first entry look like an older version's.* **Stands** (repo/mutate.ts 612-630). **Solved by cutting:** nothing is read from an absent field any more.
2. *Checksums let a deleted name be confirmed.* **Stands**; the record is plain in an encrypted project too (repo/projects.ts 837). **Taken further:** its random value replaces the checksum instead of standing beside it. For the rules only the day is recorded.
3. *Step 1 has no `M`.* **Stands** (the loader drops the bytes). **Solved:** the number is part of the data that memory holds.
4. *`txn.resolve` looks like an older version.* **Stands**; solved as 1.
5. *Row 6 replaces memory by an unknown record.* **Taken:** the row is gone. A record without a number is never taken in.
6. *The wait comes back at every opening.* **Taken:** no wait at an opening. With Q1 it ends by a stored time.
7. *A withdrawal is lost when the log forked.* **Taken** as proposed.
8. *`rulesAreNewest` says yes to an older file.* **Taken:** the days are compared, whoever wrote last. In doubt nothing is due.
9. *The grace never begins or never ends.* **Stands; cut** with `notHereYet`.
10. *A file can return to bytes it had.* **Stands; cut**; for the record each write has a new number.
11. *The owed unlock is lost through `moveOutboxIntoProject`.* **Stands** (repo/repo.ts 957, repo/attention.ts 505); **cut** with the owed entry.
12. *The copy beside is not reached by a deletion.* **Taken**, and named in Q5.
13. *A random value in each plain file.* **Taken** for `project.json`; **declined** for schedules and source records, since nothing asks about them now.

### Fourth reading

1. *The hold sends the person into the harm.* **Stands** (`recordProblem` at the opening). **Taken:** no hold.
2. *The hold costs too much.* **Taken**, all of it is cut, with R-e.
3. *The smallest set.* **Taken as the shape of this paper, except one point:** it would load the project again whenever another computer's entry follows ours. That computer may have had our entry and not our file; a withdrawal would go. So the record's own line decides, not the log.
4. *The first backup belongs to the front.* **Taken** (step 8), with "look up again". The other work that begins by itself (Find, text recognition, watched folders) is **declined** for now: it writes only when something was left over, and a person would see it stand still.
5. *The wait never ends for the command line program.* **Taken:** without Q1 it cannot arise there; with Q1 the time is stored.
6. *The wait has no upper limit.* **Taken:** ten minutes, never prolonged, once an hour.
7. *A finished transcription is thrown away.* **Stands** (worker-client.ts 1018-1048). **Taken** as `withPatience`.
8. *An old computer makes a library "shared" for ever.* **Taken** as proposed. A second computer that was retired after this one began still counts; the cost is ten minutes in a rare case.
9. *Fault 10 is not closed.* **Stands** (job-journal.ts 417 and 581 go past `TxImpl`; Find's list is lines). Named as open in section 5.
10. *attach-abandon.test.ts would go red.* Stood for `records`; that field is gone, and `record` is not written when a source is added.
11. *The warning for an empty log is untrue for a new project.* **Stands** (StatusBanner.tsx 103); goes with Q4. Until then no entry (step 9).
12. *Two meanings of "usable".* **Cut**, both.
13. *`NOT_DUE` is not quite true.* **Taken:** with two days it is true in the main case; the rest is said in step 4.

Found while settling: the fault list's repair for 34 would lose a true warning (step 7). The refusal needed for 36 has no sentence yet (section 4).
