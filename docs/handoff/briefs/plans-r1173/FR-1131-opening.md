# FR-1131 — an opening goes on writing after its library was closed, or after its lock was lost

> Written 25 December 2026 UTC by a planner; FR-1131 (R1173). A second reader was still checking it when this copy was made: do not build from it before the checked text has replaced it. "(session folder)" was a folder on that session's machine and is gone.

Written 25 December 2026 UTC. Code read and tried at `fe40e5d0` (worktree `p-open`, detached). Line numbers are of that commit.
Marks: **[ran]** I ran it and saw it. **[read]** I read it in the code. **[think]** I infer it.

Short names: `repo.ts`, `state.ts`, `txn.ts`, `pending-writes.ts` = `packages/library/src/repo/…`; `library.ts`, `lock.ts`, `move.ts`, `reconnect.ts` = `packages/library/src/…`; `service state.ts` = `apps/library-service/src/state.ts`; `libraries.ts` = `apps/library-service/src/routes/libraries.ts`.

**In short.** The fault is real, but it has two halves.

- **Closed while it opens.** No screen, command or shutdown of the app reaches it today: nothing in the product closes a handle while that handle's opening runs. It is a hole in the engine's promise.
- **Lock lost while it opens.** This half can happen in real use: a slow opening, or a computer that sleeps in the middle of one. The opening decides once, at its start, that it may write, and never looks again.

The repair: `close()` waits for a running opening to its end; a first opening on a closed handle is refused; an opening that lost its lock stops writing and ends as a read-only opening. It needs no new or changed word. Four engine files: 62 lines added, 31 removed.

---

## 1 What a person sees or loses

**Closed while it opens: nothing today.** [read] I followed every product call of `close()` (section 2.3). The service sets its session only after `openRepo` has returned (service state.ts:1065, `this.session = s` later in `adopt`). So "Close library", a switch and quitting never reach the handle that is being opened. Tests, and code that uses the engine directly, can.

**Lock lost while it opens: possible, rare.** What would happen: [think, from the code named]

1. Computer A opens a library on a shared or synchronised drive. The opening takes long, or A goes to sleep in it.
2. After two minutes without a sign from A (`STALE_MS`, lock.ts:15) computer B may take the library.
3. A goes on. Its heartbeat (every 30 seconds, lock.ts:14) sees B's lock and turns the handle read-only (library.ts:400-406). The opening does not look: `const writable` was fixed at repo.ts:742.
4. A can now undo a change that B is making (B's marker looks like an interrupted change), sweep B's working folders, cut a half-written last line that B is writing, and add an audit entry with a number that B also uses.

What a person would lose: at worst a change made on B, and an audit log that no longer verifies. The app would then say that the log changed outside the app. I did not reproduce two computers. I did show that the opening goes on writing after the lock was lost [ran, section 5, tests 10 and 11].

## 2 Cause

### 2.1 Why the close does not hold

- `close()` sets `closed`, waits for the registered waits, then gives the lock back (library.ts:551-562). [read]
- The only wait a repository registers is for its write queue (state.ts:445-451). [read]
- The opening runs outside that queue (repo.ts:733, 740-945). It writes directly. [read]
- FR-967 added one check, only for an opening that waited for an earlier one (repo.ts:727-732). A first opening has none. [read]

### 2.2 Every step of an opening that writes

| Step | Line in repo.ts | Writes in the library | Writes on this computer |
|---|---|---|---|
| an unreadable record of audit heads is moved aside | 748 → 665-667 | – | `audit-anchors.json` |
| recorded choices are carried out | 770 | the project's files, its audit log, the marker | – |
| interrupted changes are finished or undone | 771 | project files, logs cut back, markers, destroyed files overwritten | – |
| the sweep | 801 → 605-628 | `Projects/.creating-*`, `.tmp/*`, temporary files at the root | – |
| kept warnings | 803 | `recovery-warnings.json`; a damaged one goes to `.tmp` | – |
| cut last lines at the root | 827 | the library's own logs | – |
| the library's audit log | 830 | entries; stray reason files removed (library-audit.ts:167-188) | heads of the logs |
| cut last lines of each project | 839 | audit, changes, review queue, job journal | – |
| waiting notes go into the project | 864 | `<Project>/attention/` | the outbox entry is removed |
| entries of each project | 873, 885 | the audit log | heads |
| a new recovery code is put in place | 897 | key files, audit log (projects.ts, `completeRecoveryActivation`) | heads |
| late entries | 902 | audit log, notes removed | outbox, heads |
| the head alone | 913 | – | heads |
| notes of projects that are gone | 928 | the library's audit log | outbox |
| hooks: moved-away backups; per project backups and consent forms | 937, 940 (backup.ts:2355, 2360; consent-docs.ts:206) | `Backups/`, governed changes | heads |

All [read]. The hooks' governed changes go through the queue and are already refused after a close. The backup hooks' state file has its own refusal (backup.ts:588).

Outside `openInto`, around the same moment: `openLibrary` writes the lock, `library.json` and the register before it returns; the service opens `library.sqlite` before `openRepo` (service state.ts, in `adopt`, just before 1065). These are not part of this fault. [read]

### 2.3 Who closes while an opening may run

| Caller | What it does | Reaches a running opening's handle? |
|---|---|---|
| "Close library", switch, new library (libraries.ts:147, 177, 187, 222) | `closeLibrary` closes `this.session.lib` (service state.ts:1770-1826) | No. The library being opened is not the session yet. |
| a later open replaces one in hand (FR-798; service state.ts, `openSuperseding`) | the first goes on until its open returns, then is closed (R801, ruling 31) | No. Closed afterwards. |
| reopening at start; folder back (service state.ts:1247-1290; 2616-2686) | the same: `stillWanted`, then `close` | No. |
| `adopt` when `openRepo` fails (service state.ts:1072-1077) | closes after the failure | No. |
| quitting (server.ts:459-489, service state.ts:3532) | waits up to 60 s for requests in flight, closes the session, ends the process | No. The process ends; its lock stays, and the next start sees a dead process and takes it. As after a crash, R26 covers the half-done step. |
| the forced end after 90 s (main.ts:66) | ends the process | No. |
| a move (libraries.ts:413-489; move.ts:1510, 1252-1264, 1628-1645) | each inner opening is awaited, then closed | No. |
| Reconnect (reconnect.ts:791-915) | awaited; closed only in its `catch` | No. |
| command line (apps/cli/src/session.ts:100-123) | awaited, then closed | No. |
| Ctrl+C in the command line (apps/cli/src/index.ts:112-129) | closes only sessions already open; then ends the process | No. |
| **lost lock** (lock.ts:215-250, library.ts:400-406) | the handle turns read-only | **Yes, and the opening does not notice.** |

All [read].

### 2.4 May `close()` wait for the opening?

Yes.

- **How long.** An opening of a usual library took about 200 ms (R608, LEDGER.md:2426). A large library on a slow network drive can take much longer; I measured none. The wait has no limit, as for a change in its turn (R247 d).
- **Quitting and the 60-second waits** do not change, because no product path closes a handle that is opening. [read]
- **A dead drive.** The close would wait for a stuck read. Today's close is stuck there too: it reads `.lock` in the same folder before it removes it (`releaseLock`, lock.ts:255-265). R551 accepted this for a change in its turn. The shutdown keeps its 90-second end. [read]
- **Deadlocks.** (a) A hook of the opening that closes its own library would wait for itself. It is refused with the existing `CloseInsideChangeError`, as a change is (R551 M2, R555). No hook does this today. (b) A hook's change that waits on a silent source file is asked to end by the same close (state.ts:447). (c) Changes that hooks begin after the close are refused, so the opening's end cannot hang on them. (d) An opening that waits for an earlier one: both are waited for; the later one is refused when its turn comes. [ran: (a), and the existing test for (d); read: (b), (c)]

## 3 Since when, and the rulings

**Since when.** Openings that repair have written outside the queue since `ff0c564a` (9 November 2026). The promise "nothing after the lock goes" was given by FR-749 (24 November); it covered changes, backups and the lookup cache, not the opening. `main` has the fault. [read]

**Rulings that bind the repair.** All in `docs/handoff/LEDGER.md` on `work`.

- R26 (line 88): an interrupted change is undone at the next opening. The repair leaves every marker it does not reach untouched.
- R247 c, d (1217): nothing is written after the lock is released; what is under way finishes first, without a time limit. This is why the close waits.
- R546, R551, R555 (2302, 2312, 2320): the engine refuses whatever a caller does; a close from inside a change is refused; a second close gets the first one's promise.
- R801, ruling 31: a replaced opening goes on until it returns, then is closed. Unchanged.
- R1170, A5 (FR-979): once the library is read-only from this computer, no further entry is written. The lost-lock half follows the same rule.
- R1170, A7 (FR-967): the latest opening counts. Unchanged.
- **R1171 (7), the point A7 (6416), says the opposite of one part of this repair:** "an opening that waited for an earlier one can still begin after its handle was closed. It stays so: refusing it would be one more new refusal". `fe40e5d0` already changed that for an opening that waited. This repair extends the refusal to the first opening. I found no written ruling that withdraws the sentence of R1171. The coordinator should write one (question 1).

## 4 The repair, exact lines, and why this way

The tried change is `repair.patch` beside this paper. It applies to `fe40e5d0` and to the present `wip/fr967-latest-opening` (`0bfe9bec`). [ran]

### 4.1 state.ts: the close waits

- 252-257, `takeOverWriting`: the promise that settles at the opening's end is also kept as `core.opening`, and is cleared when the opening ends.
- After 354: a second async context, `inOpening`, and `runOpening(core, fn)`.
- After 425: the field `opening: Promise<void> | undefined`. It is never set for a check-only opening (`noHeal`).
- 446-450:

```ts
drain: () => {
  this.askRunningTurnToEnd(new LibraryClosedError());
  return this.opening ? this.opening.then(() => this.whenIdle()) : this.whenIdle();
},
holdsTurn: () => this.inRunningTurn() || (this.opening !== undefined && inOpening.getStore() === this),
```

### 4.2 repo.ts: refused on a closed handle, and asks before it writes

- 727-733: the check `if (isClosed(library)) throw new LibraryClosedError()` moves out of `if (earlier)`. Then `return await runOpening(core, () => openInto(core, opts))`.
- 742:

```ts
let writable = library.mode === "read-write" && !opts.noHeal;
const mayWrite = () => (writable &&= library.mode === "read-write");
```

  Once false it stays false.
- `mayWrite` is asked: before the recovery (767); before each marker (770, 771, through a new last parameter `goOn` of `completeRecordedResolves` and `recoverTransactions`); before each entry of the sweep (614, 627); before the kept warnings (803); before each trim (827, 839); before the library's log (830); once for each project (842); before the outbox (927); before each hook (936-941).
- 804: `} else {` becomes `}` and `if (!mayWrite()) {`. If the lock goes during the recovery, the markers that remain are reported exactly as a read-only opening reports them. `warningsKept` stops the kept warnings from being read twice.
- For each project, the tried change calls `mayWrite();` as a line of its own. A builder may write it more clearly.

### 4.3 txn.ts and pending-writes.ts

A last parameter `goOn: () => boolean = () => true`, asked at the top of each loop (txn.ts:1185, pending-writes.ts:570). Markers not reached stay as they are.

Also bring the comments up to date: `Library.close` (library.ts:71-76), `CloseDrain` (606-616), and `drains` (501-505).

### 4.4 Why this way

- **Why the close waits for the whole opening, and does not stop it half-way.** I first built the version that stops. It loses something: the opening cuts all broken last lines first (839) and writes the audit entries for the cuts later (884-892). A stop in between leaves a cut that no audit log ever mentions. Waiting has no such gap. It is also less code, and it is what R247 d says.
- **Why waiting alone is not enough.** A lost lock cannot be waited for. The other computer already has the library.
- **Why asking alone is not enough.** A step already under way would still write after the lock is given back.
- **Why not run the opening inside the write queue.** The hooks make changes through that queue. They would wait for the opening and the opening for them.
- **Why the opening does not fail when the lock is lost.** The person would read a failed opening. Today a lock lost just after the opening gives a read-only library with the usual message. The same now holds during it.

### 4.5 Words

No new and no changed word. Two existing sentences can now appear at one more moment, when the lock is lost during an opening: [ran, test 10]

- "N interrupted change(s) will be finished or rolled back when the library is opened read-write"
- "… it will be removed when the library is opened read-write"

They are the sentences of a read-only opening, and they are true then. `LibraryClosedError` at a first opening is not reachable from a screen or a command. [read]

**What stays open.** The opening looks at the handle, not at the lock file. Between the loss and the next heartbeat (up to 30 seconds), and inside the one step under way, it can still write. The same is true of every change in the app (compare the comment of FR-979 in `publishRecorded`).

## 5 Tests first

New file `packages/library/src/repo/opening-close.test.ts` (scratch copy beside this paper). A library is left by a crash: interrupted changes, two cut audit logs, a leftover working folder. "Unchanged" compares every file of the library and of this computer's app folder by hash.

Eleven tests. On the unrepaired code 10 fail and 1 passes; with the repair all 11 pass. [ran: `last.log`]

| # | Test | Why it fails today |
|---|---|---|
| 1 | First opening asked, then `close()`. After `close()` has returned, nothing changes | the interrupted change is undone, the cut lines are cut, the folder is swept, all after the close |
| 2 | The same for a later opening on the handle | the planted folder is swept after the close |
| 3 | `close()` at each moment the opening asks its clock. Nothing changes afterwards, the library reopens whole, and each cut line has exactly one audit entry | the audit logs change after the close |
| 4 | `close()` between two of six roll-backs. The later opening still says each roll-back once | the other roll-backs run after the close |
| 5 | `close()` while a hook of the opening is held | `close()` returns before the hook has ended |
| 6 | A change that a hook began and did not wait for still ends before the lock goes | **passes today**; it guards the order "opening, then queue" |
| 7 | A hook that closes its own library is refused | nothing refuses it today; needed because `close()` now waits. It guards against waiting for ever |
| 8 | First opening on a closed handle is refused and changes nothing; a check-only opening still opens and changes nothing | the first opening opens and sweeps |
| 9 | The lock is lost while a hook runs (another computer's lock file, a real heartbeat step): the next hook does not run, nothing changes | the next hook runs |
| 10 | The lock is lost between roll-backs: the rest stay, the sweep does not run, and the existing read-only sentences appear | every roll-back is made |
| 11 | The handle turns read-only at each clock call in turn: in at least one case the first project has its entry and the second does not | both always get their entry |

Test 11 uses `markOffline` in place of a lost lock, because it turns the handle read-only in one step. Tests 4 and 10 watch the marker files to find their moment; on a very fast disk they could miss it, and then fail rather than pass wrongly. A builder may prefer a gate.

## 6 Must not change, and the tests that hold it

With the repair in, 30 test files passed: 1563 tests passed, 1 was skipped. The typecheck of `@ao/library` passed. [ran: `red.log`; it held the first nine of the eleven tests]

- Crash recovery (R26): `pending-writes`, `txn-completion`, `rollback-rerun`, `txn-temp-sweep`.
- A close waits for the change in its turn; a close inside a change is refused: `closed-library`, `pending-writes-close`, `close-inside-change`.
- The latest opening counts (FR-967): `latest-opening`. The run used the 21 tests at `fe40e5d0`; the branch has gained tests since. Run them again.
- What an opening writes and says when nothing goes wrong: `repo`, `attention`, `kept-warnings`, `anchor-missing`, `library-audit`, `damaged-project`.
- A check-only opening (`noHeal`) on a closed handle still opens and writes nothing: test 8.
- The service: `open-library`, `close-during-attach`, `library-back`, `library-gone`.

## 7 Risks, size, and open branches

**Size.** Small: 62 lines added and 31 removed in four engine files, and one test file. Medium care, because it is the crash-safety code.

**Risks.**

1. A cut line without an entry, only when the lock is lost between the cut (839) and its entry (885). It is shown for that session and never recorded. Today the entry is written into a log that another computer may be using, which is worse. See question 2.
2. A code path or test that opens a repository on a closed handle is now refused. None of the 30 files I ran does. The whole suite was not run.
3. A close can take as long as the opening. No product path meets this today.

**Branches.** [ran: `git apply --check` and `git merge-tree`; read: the diffs]

- `wip/fr967-latest-opening` (`0bfe9bec`): the patch applies. Build on it, or on a line that holds it.
- `wip/fr977-finish-cut-move` (`592fc990`): conflicts with FR-967 already, in the opening's first lines and at the outbox (repo.ts:927). It adds `const deliver = writable && !opts.leaveWaitingNotes`, fixed at the start. **That would undo this repair without a conflict marker where `deliver` is used.** After the join it must be `const deliver = () => mayWrite() && !opts.leaveWaitingNotes`, asked in all three places.
- `wip/r1166-join` already holds both, so the `deliver` line is there now. The patch does not apply as it stands: the opening's first lines and the outbox line must be set by hand.
- `wip/fr979-exports-stop`: changes `publishRecorded` in repo.ts only, about 60 lines below. No overlap in meaning.
- Not committed yet (as seen at about 19:40 UTC): `b-basislib` changes repo.ts far below (about line 1167). `b-copies` adds `await clearWorkingCopies()` as the first line of `sweep`. That folder is on this computer and private to it, so it should stay unconditional. `b-lateq` changes `noteOpening` in state.ts, which this repair does not touch.

## 8 Planted faults for the two adversarial reviewers

I planted twelve; each is caught by the final tests. [ran: `around.log`, `last.log`] In the first round two were missed (2 and 12); tests 6 and 11 were added for them.

1. `close()` does not wait for the opening.
2. It waits for the opening, but not for the queue after it.
3. A first opening on a closed handle is let through.
4. A hook may close its own library.
5. `core.opening` is never set.
6. The roll-backs do not ask.
7. The sweep does not ask.
8. The trims of projects do not ask.
9. The hooks do not ask.
10. A check-only opening on a closed handle is refused too.
11. After a lost lock the read-only report is left out.
12. The entries of the projects do not ask.

Further ones for the reviewers, not run: `opened()` not called when the opening fails (a close then waits for ever); the kept warnings written after the lock is lost; `mayWrite` able to become true again after an offline spell; the outbox line not asking; after the join, `deliver` fixed at the start.

## 9 Questions

For the coordinator. Nothing here needs the owner: no word changes, and no person meets a new refusal.

1. **Withdraw the sentence of R1171 (7) about A7, in a written ruling?** Recommended: yes. A first opening on a closed handle has no lock, so it must not write. No person can meet the refusal.
2. **A cut line whose entry could not be written because the lock was lost: list it as an item of its own?** Recommended: yes, small. The clean cure is to write each project's entry directly after its cut. The same gap exists today after a crash between the two steps.
3. **Build both halves together?** Recommended: yes. The lost-lock half is the one that can happen in real use.

## 10 What I did not check

- Two real computers, a real sleep, a real network drive. How long a large opening takes.
- macOS and Windows. Lint. The end-to-end tests. The whole suite. The typecheck of packages other than `@ao/library`.
- The surrounding test files on the unrepaired code (I ran them only with the repair in).
- The patch on `wip/r1166-join`: I read the lines, I did not adapt or run it there.
- `openIndexChecked`, which writes the index before the opening, when the lock is lost during it.
- A handle that goes offline and comes back during an opening (`markOnline`). The service does not use it.
- Whether other uncommitted work than `b-basislib`, `b-copies` and `b-lateq` touches these files: I looked at the `b-…` worktrees only.
- The list entry of FR-1131: it is not in `docs/` on `work` yet, so I worked from the brief and the two reports.

Files beside this paper: `repair.patch`, `opening-close.test.ts`, `red.sh`/`red.log` (red, green, typecheck, surrounding files), `around.sh`/`around.log` (plants), `last.sh`/`last.log` (the last two tests and plants).
