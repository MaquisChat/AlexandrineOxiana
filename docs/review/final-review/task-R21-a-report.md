# Round 21, batch A — report (FR-789, FR-792, FR-700, FR-701 point i)

Worktree `.claude/worktrees/kg-1`, branch `r21-a-engine`, base 7a7125e (build request 20). Not pushed. One commit per item.

## FR-789 — relink serialised, shared staged name, leftovers swept (commit bc84e70)

**Found.** `relinkMissing` (`packages/library/src/reconnect.ts`) ran wholly outside the write queue: it searched and
hashed the search folder, wrote its intent record, and copied each file back (`copyBack`) with its own staged name
`${target}.tmp-${randomBytes(8)}`; only its inner parts (the linked update — a governed change — and the audit event)
took turns of their own. **Why it was built outside:** it walks and hashes a search folder of any size (six levels,
every same-size candidate hashed, decrypted for encrypted projects), which must not hold every other change of the
library; and its audit events and linked updates are turns of their own — the queue is not re-entrant, so running the
whole relink in one turn would deadlock on them.

**Built.**
- `copyBack` (`reconnect.ts` ≈ :1301–1370) now runs whole in ONE turn of the library's existing write queue, through the
  existing `writeQueueTurn(repo)` (no second queue). In that turn: a target that is already there with the right
  content (another relink restored it meanwhile) is `restored-meanwhile` — not relinked, not skipped, no longer counted
  missing (`stillMissing = missing − relinked − restoredMeanwhile`, ≈ :1213); one with other content stays
  `target-exists` as before.
- The staged name comes from `fs/atomic.ts`'s `tempPathFor` (now exported, ≈ :22; it was module-private).
- `removeStagedLeftovers(target)` (≈ :1287) removes, in the turn, before and after the copy, both forms beside the
  target — `<target>.tmp-<16 hex>` and `<target>.tmp-<16 hex>.tmp-<16 hex>` — through `isTempNameOf` and
  `removeTempFilesIn` (regular files only, no walk, no other name). Best effort, like the roll-back's sweep (R743): a
  leftover that cannot be removed stays for the next relink of that file; a relink is never failed by it.
- New test seam `relinkSeams.awaitingTurn` (runs right before a copy asks for its turn).

**Tests** (`reconnect.test.ts`, describe "FR-789 …", both seen failing first):
- "two relinks of the same file started together: one copy is made, and the second sees the first's result" — failed
  first with `expected 2 to be 1` (two copies). The first relink is held before its copy until the second has reached
  its own copy (unserialised) or is waiting for its turn (serialised): no sleep.
- "a leftover of either form beside the target is gone after a relink; one beside a file not relinked is untouched"
  (also one planted during the copy, removed by the sweep after) — failed first: the planted leftover was still there.

**Sentences:** none new. `RelinkResult` keeps its shape (no new skip reason).

## FR-792 — the rebuild reads a dotted source folder, by the repo's rule (commit 0f3c550)

**Found.** `index/rebuild.ts` :298 and `index/sink.ts` :44 skipped every `Sources/` entry beginning with a dot; the
repo (`repo/state.ts` `loadSourceIndex`) read every entry. The app makes NO staging folder inside `Sources/` (its only
staging prefix is `.creating-<id>`, in `Projects/`, by `repo/projects.ts` :135, `export/backup.ts` :2100). **Also found
(not expected by the brief):** a file directly in `Sources/` (the Finder's `.DS_Store`) made the repo's OPEN fail for a
plain project (`ENOTDIR … Sources/.DS_Store/source.json`) — proved by the test below before the mend.

**Built.** One rule in `repo/io.ts` (≈ :26–50): `maySourceFolder(name)` — every entry except the app's own staging
folders (`.creating-`); and `readSourceRecord(path)` — `readMaybe` where an entry that is not a folder holds no record
(ENOTDIR → null). Used by the repo (`state.ts` ≈ :605), the rebuild (`rebuild.ts` :298), the unlocked project's load
(`sink.ts` :45) and `readSource` (`index/load.ts`). Round 20's `_.` export stem and its sweep are untouched.

**Test** (`index/index.test.ts`, "FR-792: a source folder whose name begins with a dot …"): `.hand-made` holding a valid
source is loaded by a repo opened again and found by search after `rebuildIndex`; a `.creating-0123` folder holding a
valid record of another source is not indexed; a `.DS_Store` file in `Sources/` is neither a source nor an error
(`{ indexed: 2, lockedProjects: [], errors: [] }`). Seen failing first twice: with the `.DS_Store` file, the repo's
open threw ENOTDIR; without it, the rebuild indexed 1 (the dotted source missing).

## FR-700 — readers that answered "nothing" to a lock landing mid-read (commit 58f13f5)

| Reader | Locked mid-read, before | Called by | What was then said or decided | Now |
|---|---|---|---|---|
| `undoneBatchIds` (`import/bulk/batch.ts` :440) | `catch {}` — a batch read under the lock is "not undone" | `undoHeld` (`undo.ts` :135), `batchReport` (`report.ts` :214) | the undo would put back a "gone from Zotero" mark whose own batch was undone (R224 b); the report would show such a mark as standing | **changed**: a lock refusal → `ProjectLockedError` |
| `knownVersions` (`import/bulk/run.ts` :2673) | `catch { continue }` — the batch is left out | the batch runner (`run.ts` :1058), incremental imports | every item of the batch left out is taken as NEW (re-imported, its files fetched) | **changed**: → `ProjectLockedError`; the runner ends with its existing "The project was locked during the import; unlock it and resume the batch." |
| `webBatches` (`import/zotero-sync.ts` :172) | `catch {}` — "not of this library" | the sync's scan (:441), `zoteroImportRunning` (:191, the import route's refusal) | the scan finds no own batch and CLEARS the stored hint (`setHint(undefined)`) before the lock ends the run: the paused batch is never resumed by the sync again (proved by test); the route would take "no import running" | **changed**: → `ProjectLockedError`; the run ends `project-locked` (its existing ending), the hint kept |
| zotero-sync :471 `findBatch(...).catch(() => undefined)` (ending a never-resumable batch) | the record is not found | the run's "ended for good" path | the record is NOT marked finished, but the hint and `fullDone` are cleared and the run says `batch-ended` ("This sync could not be resumed, so it was ended here …") — false | **changed**: a lock refusal → `ProjectLockedError` (run `project-locked`, batch and hint kept); other failures as before |
| zotero-sync :435 `readBatchAt(...).catch(() => undefined)` (the hint's batch) | not found → scan | the run | the scan that follows now meets the lock (`webBatches`) and ends `project-locked` | unchanged: harmless once `webBatches` lets the lock through |
| zotero-sync :526 `findBatch` (`made`) | not found | the run, after starting a batch | the hint stays `unknown`; the next run scans (finds it) | unchanged: harmless, true enough |
| zotero-sync :535 `findBatch` (`rec`) | not found | the run's counts | "the run's own counts stand" (documented in place) | unchanged: harmless |
| `zoteroSyncRunCounts` (zotero-sync :150) | `catch { return undefined }` | the routes' counts | "undefined when the batch cannot be read (the project is locked …)" — by design | unchanged |
| `findBatch`, `readBatchAt`, `listBatches` (batch.ts :253, :235; run.ts :3018) | already let a lock through (R404) | — | — | unchanged |
| `anyImportedBefore` (run.ts :2707; not named in the entry, same pattern) | `catch { continue }` | the dry run (:3234) | the line right after checks the project's lock stop (aborted by any lock) and refuses as locked | unchanged: never reaches a statement |
| `readProjectRel` (`import/bulk/undo.ts` :41–47) | no catch: `ProjectLockedError` / `KeyWipedError` go through | step 4 of an undo | — | unchanged (does not swallow) |
| `readProjectFile` (`capture/profile-capture.ts` :343) | no catch: the lock goes through | the profile run | — | unchanged (does not swallow) |
| `readAny` / `readJson` (`capture/link-capture.ts` :297) | `catch { return undefined }` — swallowed EVERYTHING | the capture (:514, :562, :666), the profile run's listings (`profile-capture.ts` :1003) | no info file → "NOTHING_SAVED" (false: the worker saved it; proved by test); a listing read under the lock → no posts | **changed and narrowed**: lock → `ProjectLockedError` (`captureUrls` says its existing PROJECT_LOCKED "The project is locked. Unlock it, then try again."); file missing (ENOENT) or not JSON → undefined as before; anything else thrown |
| `findExisting`'s source read (`link-capture.ts` :274–281, inside "about :280–290") | `catch {}` — "not a match" | the capture's duplicate check (:490, :521) | the post is taken as NEW and downloaded again (proved by test) | **changed**: lock → `ProjectLockedError` before any download; an unreadable source is still "not a match" |

A `KeyWipedError` (a key wiped mid-read) is turned into `ProjectLockedError` at each changed reader, because the
callers' existing handling tests `instanceof ProjectLockedError` (`captureUrls` :725, the runner :1193, the sync :587).

**Tests** (each seen failing first, with the product change reverted; the lock lands through `openingSeam`, as the
lock tests do):
- `import/bulk/readers-locked.test.ts` (new): undoneBatchIds — failed first `promise resolved "Set{}" instead of
  rejecting`; knownVersions — failed first `promise resolved "Map{}" instead of rejecting`; the missing-record and
  no-batch cases answer as before (passed before and after). (`knownVersions` is now exported from `run.ts` for the
  test; `run.ts` is package-internal, `import/bulk/index.ts` names its exports, so nothing new is public.)
- `import/zotero-sync.test.ts` (two added, in "R244 (b) M4"): the scan under a lock — failed first `expected undefined
  to be 'unknown'` (the hint cleared); the never-resumable batch under a lock — failed first `expected 'batch-ended' to
  be 'project-locked'`. The file gains a `vi.mock("./bulk/run.js")` that wraps `resumeBatch` with a hook (`resumes.failed`)
  — undefined in every other test, so they run as before.
- `capture/link-capture-locked.test.ts` (new, a stand-in worker, no Python): the info file under a lock — failed first
  (NOTHING_SAVED, not PROJECT_LOCKED); the duplicate look-up under a lock — failed first `expected 1 to be +0` (a
  download made); a listed info file that is not there still answers NOTHING_SAVED.

**Sentences:** none new; the existing ones are reached.

## FR-701 (i) — a roll-back that fails during a session (commit ce8bbf7)

**Found — the entry is older than FR-736 and R528, which closed most of it:**
- The engine DOES raise a warning: `repo/mutate.ts` :566–585 (FR-736) pushes `rolled-back-incomplete-write` with its
  state (`try-again`, `could-not-read`, …) into the library's integrity warnings at once; the existing test
  `repo/rollback-words.test.ts` "FR-736: a change whose own undo fails in the running app" proves it.
- The service's sentence no longer names "integrity warnings": `RecoveryPendingError` maps (`apps/library-service/src/
  errors.ts` :203) to `RECOVERY_PENDING_TEXT` (`packages/shared/src/api/interrupted-changes.ts` :172, R528 M3): "This
  project takes no changes until an interrupted change is resolved. The warning on the library's main screen says what
  to do." — and what settles it is no longer only reopening: the list of interrupted changes rolls it back or closes it
  (R509, R528).
- **What still held, proved by a new service test:** the main screen's banner follows the `library.state` events, and a
  request whose change failed (its undo too) publishes nothing — the error handler (`server.ts` :373) does not publish.
  So until some other action published the state, the warning the refusal points to was NOT on the main screen
  ("points at warnings that show nothing"). `GET /libraries/integrity` and the list of interrupted changes did have it.

**Built (service side only):** `state.ts` ≈ :2191–2212 — `publishIfWarningsChanged()`: publishes the library's state
when the open repo's integrity warnings differ from those last published (a mark of each warning's project, kind,
state, kept id and detail, recorded by `publishState`); the error handler calls it for every failed request (in a
try/catch, never in the way of the answer). A failed request that raised no warning publishes nothing more.

**Not built — under NEEDS A RULING:** a KEPT warning (`recovery-warnings.json`) for a failed in-session roll-back.

**Test** (`apps/library-service/src/server.test.ts`, describe "FR-736: …", "FR-701 (i): a change whose own undo fails in
the running app: the warning reaches the main screen at once, and the refusal of a later write points to it"): a POST
of a collection whose audit entry fails and whose undo fails (`failAuditAppendFor`, `failUndo: "append"`) → 500; the last
published `library.state` holds `rolled-back-incomplete-write` with `state: "try-again"`; `GET /libraries/integrity`
has it; the next write is 409 with the sentence above; the list has the change. Failed first: `expected undefined to
match object { projectId, state: "try-again" }` (no state published).

**Sentence (proposed, word for word): unchanged** — "This project takes no changes until an interrupted change is
resolved. The warning on the library's main screen says what to do." It is true whether or not anything could be
written to disk: the warning is raised in memory (no write), now reaches the main screen at once, and says what to do
(the list of interrupted changes, or reopening, by its state). No new or changed sentence.

## Researcher-visible sentences, new or changed

None. (The existing sentences reached by FR-700 — "The project was locked during the import; unlock it and resume the
batch.", "The project is locked. Unlock it, then try again.", the sync's `project-locked` — and FR-701's "This project
takes no changes until an interrupted change is resolved. The warning on the library's main screen says what to do."
are unchanged.)

## Existing tests changed

None changed in what they assert. `import/zotero-sync.test.ts` gains a `vi.mock("./bulk/run.js")` that wraps
`resumeBatch` with a hook (`resumes.failed`, undefined in every other test); its 78 earlier tests pass unchanged.
`reconnect.test.ts` imports `onTestFinished`; `index/index.test.ts` imports `rename`.

## NEEDS A RULING

1. **FR-701 (i), the kept warning.** The brief: the engine raises a warning kept in `recovery-warnings.json` until
   dismissed. Found: the warning is already raised in the running app (FR-736, `mutate.ts` :566–585), and it persists by
   its own means — the transaction marker stays on disk (`mutate.ts` :567), so every later opening raises it again
   while the change is not settled, and an opening that completes the undo keeps the completed one in
   `recovery-warnings.json` (`kept-warnings.ts` `keepRecoveryWarnings`, KEPT_KINDS). A kept entry written now would
   show twice beside the marker's own warning, and stay after the change is resolved from the list until dismissed by
   hand. Options: (a) build nothing more (what this batch did: the warning now reaches the screen at once);
   (b) keep an entry, skipped at an opening while its transaction's marker is still there and removed when the change
   is resolved from the list (needs the transaction id in the kept record: a format change of `recovery-warnings.json`).
   **Recommendation: (a).**
2. **FR-701 (i), the sentence.** The brief asks for a new sentence "that says what settles it". The existing one (R528
   M3) is already true in every case once the warning reaches the screen, and the warning's own state says what
   settles it (the list, or reopening). Recommendation: keep it word for word (above).

## Found that the brief did not expect

- **The repo's open failed on any FILE directly in a plain project's `Sources/`** (e.g. the Finder's `.DS_Store`):
  `loadSourceIndex` read `<file>/source.json` → ENOTDIR → the library did not open. Mended inside FR-792 by the one
  rule (`readSourceRecord`); proved by its test.
- **FR-701 (i) was largely closed by FR-736 and R528 M3** (above); the brief's line numbers (`errors.ts` :179, the
  "integrity warnings" wording) are older than both. What still held was the event stream.
- **FR-700:** two readers named in the entry (`undo.ts` `readProjectRel`, `profile-capture.ts` `readProjectFile`) do
  not swallow at all (they let the lock through); the swallow "about :280–290" of `link-capture.ts` is the duplicate
  look-up's `getSource` catch (:274–281) as well as `readAny`. One reader of the same pattern not named in the entry
  (`anyImportedBefore`) needs nothing (the dry run checks the lock stop right after).
- **A `KeyWipedError` is not a `ProjectLockedError`:** several callers test `instanceof ProjectLockedError` only
  (`captureUrls` :725, the runner :1193, `captureWithBackoff` :942, the sync :587), so a key wiped mid-read that reaches
  them unconverted is "CAPTURE_FAILED" / a stopped batch with a cause / "error". The readers changed here convert it;
  readers that let a `KeyWipedError` through unconverted (`readProjectRel`, `readProjectFile`) can still reach these
  callers as "failed" rather than "locked". Not changed (not "nothing"); worth a line in the list.
- `fs/atomic.ts`'s `tempPathFor` was private; it is now exported (FR-789 uses it).

## The runs (last summary line of each; single files, `nice -n 10`)

- `@ao/library` typecheck: clean (after each item). `@ao/library-service` typecheck: clean.
- `src/reconnect.test.ts`: Tests 60 passed (60).
- `src/index/index.test.ts`: Tests 59 passed (59).
- `src/index/rebuild-interrupted.test.ts` 13 passed; `src/repo/key-read-race.test.ts` 32 passed;
  `src/integrity-confirm-batches.test.ts` 7 passed; `src/index/annotations-cap.test.ts`: under load (run in a sequence) its timing test "R161 (b) … CJK, plain: memory and time per write stay within the limits" failed once; re-run alone: Tests 6 passed (6).
- `src/import/bulk/readers-locked.test.ts`: Tests 4 passed (4).
- `src/import/zotero-sync.test.ts`: Tests 80 passed (80).
- `src/import/bulk/zotero-gone.test.ts` 26 passed; `src/import/bulk/bulk.test.ts` 103 passed;
  `src/capture/link-capture.test.ts` 66 passed; `src/capture/profile-capture.test.ts` 64 passed;
  `src/import/zotero-web.test.ts` 95 passed.
- `src/capture/link-capture-locked.test.ts`: Tests 3 passed (3).
- `apps/library-service`: `src/server.test.ts` 167 passed | 1 skipped (168) (the skip is the existing root-only
  `skipIf`); `src/device-notices.test.ts` 17; `src/library-audit.test.ts` 11; `src/open-library.test.ts` 26;
  `src/source-wait.test.ts` 16; `src/event-errors.test.ts` 12 — all passed.
- `src/repo/lock-mid-read.test.ts` (imports relinkMissing, findBatch, the rebuild): NOT COMPLETED — started, still in its first rows after about four minutes on the loaded machine (load ≈ 15 on 4 cores; its own limit per row is 30 min); stopped by me so that nothing is left running. Left to the coordinator's full run.
- `git status --short`: empty.

Not run: every other file that imports `repo/io.ts` (nearly the whole engine) — the coordinator's full run covers them.

## Fix round (R778)

A fresh implementer, on `r21-a-engine` from ce8bbf7. One commit per finding; not pushed. File:line are at the head of
this round.

### I1 — the same-file relink test can fail (commit bdeaa71)
`packages/library/src/reconnect.test.ts` ≈ :1197: `relinkSeams.awaitingTurn` now releases the first relink only on the
SECOND ask (`if (++asks === 2) releaseFirst()`); the first relink's own ask no longer releases it. **Proved:** with
`relinkMissing`'s queue replaced by `fn => fn()` the test failed (`expected 2 to be 1`, two copies); restored, it
passes. (The mutation was made with the editor and undone the same way; nothing refused.)

### I3 — Check library and relink by the one rule (commit b4741f3)
`reconnect.ts:456` (`expectedFiles`): `if (!maySourceFolder(name)) continue;` in place of the dot skip; a file in
`Sources/` holds no record (`readSource` → `readSourceRecord`, ENOTDIR → null). **Test** (`reconnect.test.ts:1241`, "R778
I3 … a missing file of a source whose folder name begins with a dot is found missing by the check and relinked"): a
source folder renamed `.hand-made` (record rewritten), a `.DS_Store` beside it; the check sees 3 files and no error;
with the file removed it is in `missing`; `relinkMissing` restores it (`relinked: 1`). Failed first: `expected 2 to be
3` (the dotted source not checked).

### I2 — a relink's copy obeys the write queue's rules for a silent drive (commit 3f13c6a)
- `repo/repo.ts:1599` `sourceReadTurn(repo, projectId)` (package-internal, not in `repo/index.ts`): a write-queue turn
  (re-entrant as `writeQueueTurn`) whose `fn` receives the turn's stop (`core.turnStop()`) and runs under
  `withSourceWaitReport(core.sourceWaitReport(projectId))` — exactly what `runMutation` gives a change.
- `reconnect.ts:1181` each copy back takes `sourceReadTurn(repo, f.projectId)`; `copyBack` (:1352–1354): right before
  the copy (after the `beforeCopy` seam), a stop already asked lets go at once (`SourceAbandonedError`, step "copy")
  and a folder with a read let go and not yet answered is not read again (`SourceFolderNotAnsweringError`); the copy is
  `copyFileAtomic(src, staged, { mode, stop })`, so inside it the turn's stop arms the 30 s stall rule (counted from the
  last answer), nothing is given up without a stop, a source that answers is never cut, and 30 s of silence is reported
  to the turn (`sourceWait()`; "Stop waiting" → `stopSourceWait` asks the turn to end). A copy let go leaves nothing:
  `copyFileAtomic` removes its temporary file, `copyBack`'s `finally` the staged name and the leftovers; the intent mark
  is removed at the end because nothing was copied.
- `reconnect.ts:1217–1220` the outcome: a copy let go, or a folder not answering → warning
  `<path>: The folder did not answer. Try again when it is reachable.` (`FOLDER_NOT_ANSWERING_TEXT`, the attach's
  sentence; no new sentence); a copy let go because its OWN encrypted project was locked → skipped `project-locked`
  (as attach says "locked", and as a locked project's files already are, R35/R404) — `lockedOwn` :1261.
- **Not given a stop, by design:** the verify (`hashStream` of the STAGED copy and of an existing target) reads the
  library's own disk, not the source (as the copy's own write is not the source's silence, R735 3). The search's
  stats and hashes of candidates run OUTSIDE any turn (they never held the queue), as before.
- **Tests** (new file `packages/library/src/relink-source-stop.test.ts`; seams `sourceTest.before("copy")`, a manual
  `sourceTest.clock`, a virtual `sourceTest.waitClock`; every hold released at the test's end and before any close):
  1. a lock (of another, encrypted project) asked while the relink's copy is held → the lock waits, one limit armed;
     fired → the lock completes, the relink answers the folder sentence, no file, no `.tmp-` anywhere, no mark, the read
     still held — **failed first** `expected +0 to be 1` (no limit armed);
  2. the same with the library's close — **failed first** `expected +0 to be 1`;
  3. 30 s of silence → `sourceWait()` = `{ projectId, path: <the outside file>, stopping: false }`, nothing armed;
     `stopSourceWait(id)` → true, `stopping: true`, the limit armed; fired → the folder sentence, the wait ended
     "given-up" — **failed first** `expected [] to have a length of 1` (no report);
  4. a lock asked in the turn before the copy (from the `beforeCopy` seam) → let go at once: nothing of the file read,
     no limit armed, the lock completes — failed under the mutation "no pre-copy check" (`relinked: 1`);
  5. a copy let go because its own encrypted project was locked → `project-locked` — failed under the mutation "no
     `lockedOwn`" (a warning instead);
  6. (POSIX) a source that answers every 29 s through a FIFO (both clocks one virtual clock), a lock asked meanwhile →
     never reported, never cut, `relinked: 1`, the lock completes after. A guard: it passed before the mend too (there
     was no stop at all then).
- Guard files run untouched: `fs/atomic-abandon.test.ts` 10, `repo/copy-abandon.test.ts` 9, `fs/source-stop.test.ts`
  12, `fs/source-wait.test.ts` 15, service `source-wait.test.ts` 16 — all passed.

### M5 — a file directly in `Projects/` is not a project (commit bf4fdc7)
- `repo/io.ts:51` `readEntryRecord` (readMaybe with ENOTDIR → null; `readSourceRecord` :43 now delegates to it);
  `repo/state.ts:573` `loadProjectFolder` reads `project.json` through it: an entry that is not a folder holds no
  project and is skipped silently.
- `index/changes.ts:40` `listProjectEntries` (the walk of "Rebuild library from folder", "Check library", relink and
  `indexUnlockedProject`): ENOTDIR is "not a project folder", like ENOENT — it was an error row for each stray (probe).
- **Test** `repo/stray-files.test.ts` (new): `Icon\r`, `notes.txt`, `.DS_Store` and a symbolic link to a file
  directly in `Projects/`, the three files also in the library's folder; the library opened again by another handle:
  read-write, both projects (one plain, one encrypted) listed, a source read, no integrity warning, a governed change
  (a new source with a file) made and readable; the rebuild's `errors: []` and the check's `errors: []`; the strays
  left as they were. **Failed first:** `ENOTDIR … Projects/Icon\r/project.json` (the open threw); with the loader
  mended and `listProjectEntries` not, `expected { … } to match object { errors: [] }`.

**What a stray file does elsewhere (probe with real files, `Icon\r`, `notes.txt`, `.DS_Store`, plain and encrypted
project; the probe file removed after):**

| Where | Before this round | Now |
|---|---|---|
| directly in `Projects/` | open THREW ENOTDIR (`Icon\r`, `notes.txt`, a link to a file; `.DS_Store` skipped by its dot) — the library did not open; rebuild and Check library: one error row per stray | skipped silently: opens, lists, changes; rebuild and check: no error (mended) |
| directly in the library's folder | nothing (opens, lists, changes) | unchanged |
| a project's own folder, beside `Sources/` | nothing: opens, both projects listed, sources read, changes made, rebuild 0 errors, check 0 errors | unchanged (not mended: nothing breaks) |
| `Sources/<source>/`, beside `original/` | nothing: the same (a source update with the stray there too) | unchanged (not mended) |
| directly in `Sources/` | mended by FR-792 (open) and I3 (check) | — |

Read, not changed (they do not stop a library, a project or a source list from loading): `retention.ts:1338` counts
ENOTDIR as "not there" (`ENOENT_LIKE`); `restore-record.ts:191`, `move.ts:499` and `attention.ts` `someFolderUnidentified`
look only at folders (`lstat … isDirectory`); `attention.ts` `projectFolders` swallows any failure per entry.

### M2 — an unreadable stored snapshot is "not-checked" (commit dbef04d)
`capture/profile-capture.ts` ≈ :1119–1129 (`recordEdit`): the read of the latest stored platform-metadata snapshot is
in a `try`: a lock (`isLockedRefusal`: `readAny` already turns a wiped key into `ProjectLockedError`) is let through;
any other failure → `"not-checked"` (counted as `editsNotChecked`, "1 possible edit could not be checked …" in the
run's report); a missing file is still `"unchanged"`. **Test** (`capture/profile-capture.test.ts:386`): the stored
snapshot replaced by a folder (EISDIR — the stand-in for a damaged sealed file, a permission, an evicted cloud file,
since the tests run as root), the listing showing an edit → `status: "completed", edited: 0, editsNotChecked: 1`, no
snapshot added. **Failed first:** the run threw `EISDIR: illegal operation on a directory, read`. The lock path is
covered by reading (the catch rethrows `isLockedRefusal`), not by a new test.

Row for FR-700's table:

| Reader | Locked mid-read, before | Called by | What was then said or decided | Now |
|---|---|---|---|---|
| `recordEdit`'s read of the stored snapshot (`profile-capture.ts` ≈ :1119, through `readJson`/`readAny`) | before FR-700: anything → undefined → "unchanged"; after FR-700 (as built): a lock → `ProjectLockedError`, ANY other failure thrown — the whole profile run ended | the profile run (`:837`, no catch) | one unreadable snapshot ended the run | a lock → `ProjectLockedError` (the run's existing locked ending); another failure → `"not-checked"`, the run goes on; missing → "unchanged" as before |

### M4 — changes outside a request publish their failed undo (commit ef2e202)
`apps/library-service/src/state.ts`: `publishIfWarningsChangedQuietly()` (≈ :2217, `publishIfWarningsChanged` in a
try) is called (1) at the end of every work in the background registry, `startWork`'s `finally` (≈ :577–581) — captures
(`state.ts` "capture"), downloads, transcriptions, look-ups again, backups, rechecks, retries, the index; (2) at each
status push of a watched folder (`watchDeps` `onStatus`, ≈ :1262–1266: a file brought in or refused changes the
folder's status; pushes are coalesced, the last always sent); (3) `routes/zotero-sync.ts:281` at the end of each link of
a Zotero sync, automatic (the scheduler's runs go through this same door) or started by the button (which runs in the
background after the route answers). A bulk import already published at its end (`followBatch`). Nothing is published
when the warnings did not change. **Test** (`server.test.ts:3265`, through the registry's seam `startWork`): a change
in background work whose audit entry and undo fail → after the work ends the last `library.state` holds
`rolled-back-incomplete-write` `try-again`; a second work with no change publishes nothing more. **Failed first**
(`expected undefined to match object`), and again with the `startWork` call commented out. The Zotero sync and watched
folders are covered by reading (the same call at their end), not by their own test.

### M1 — the encrypted project's dotted source (commit 3246584)
`index/index.test.ts:796` (in "fix round 2"): an unlocked encrypted project's source folder renamed `.hand-made`, a
`.DS_Store` in its `Sources/`; the project purged from the index and loaded again with `indexUnlockedProject` →
`{ indexed: 1, errors: [] }`, found by search unlocked. **Seen failing** with `sink.ts:45` put back to
`startsWith(".")` (`indexed: 0`); passes with the shared rule. No product change.

### M3 — the cap's time bound on CPU time (commit 8d697a9)
`index/annotations-cap.test.ts` `measure` (≈ :101–125) also returns `cpuMs` (`process.cpuUsage()` before and after
the synchronous call); the assertion (≈ :244) is `m.cpuMs < TIME_LIMIT_MS` with a comment saying why; the elapsed time
is still logged; the memory assertion unchanged. Run three times in a row (load average ≈ 2 then): 6/6, 6/6, 6/6.
Left as they were (not named): the N1 and N5 search tests in the same file (:159, :220–221) still bound elapsed time.

### Researcher-visible sentences
None new. Reached newly: "The folder did not answer. Try again when it is reachable." (as `<path>: <sentence>` in a
relink's warnings, the form every per-file relink warning already has).

### Existing tests changed
- `reconnect.test.ts` "two relinks of the same file started together …" — the release on the second ask only (I1).
- `index/annotations-cap.test.ts` "R161 (b) … memory and time per write stay within the limits" — the time bound is on
  CPU time (M3).
No other existing test changed; the new tests are added beside them.

### NEEDS A RULING
None.

### Found that the brief did not expect
- `listProjectEntries` reported each stray file in `Projects/` as an error row of the rebuild and of Check library;
  mended with M5 (same rule, same commit).
- A relink let go BEFORE its copy because another project's lock or the close was asked in its turn says the folder
  sentence too, as the ruling has it, though that folder was not read; inside the copy the sentence is always true (30 s
  of silence after the stop).
- After a relink's copy is given up, the same relink can still hash a NEW candidate in that folder while searching for
  a later missing file (outside any turn, so it holds only that relink, as before this batch); a copy from that folder
  is refused at once (`sourceFolderOutstanding`).

### The runs (single files, `nice -n 10`; last summary line)
- Typecheck `@ao/library`: clean; `@ao/library-service`: clean.
- `@ao/library`: `reconnect.test.ts` 61 passed; `relink-source-stop.test.ts` 6 passed; `fs/atomic-abandon.test.ts` 10;
  `repo/copy-abandon.test.ts` 9; `fs/source-stop.test.ts` 12; `fs/source-wait.test.ts` 15; `repo/stray-files.test.ts` 1;
  `index/index.test.ts` 60; `index/rebuild-interrupted.test.ts` 13; `capture/profile-capture.test.ts` 65;
  `index/annotations-cap.test.ts` 6 (three times); `integrity-confirm.test.ts` 5; `integrity-confirm-batches.test.ts` 7;
  `repo/review-held.linked.test.ts` 6; `repo/kept-warnings.test.ts` 13; `find/runner.linked-missing.test.ts` 62;
  `repo/repo.test.ts` 63; `repo/source-wait-stop.test.ts` 9; `repo/lock-stop.test.ts` 5; `repo/key-read-race.test.ts` 32
  — all passed.
- `@ao/library-service`: `source-wait.test.ts` 16; `server.test.ts` 168 passed | 1 skipped (the root-only `skipIf`);
  `zotero-sync-routes.test.ts` 43; `watched-folders-routes.test.ts` 59; `zotero-sync-scheduler.test.ts` 43;
  `capture-queues.test.ts` 33; `downloads-routes.test.ts` 47; `lock-during-zotero.test.ts` 15; `open-library.test.ts` 26;
  `integrity-progress.test.ts` 4; `event-errors.test.ts` 12; `source-stops.test.ts` 18 — all passed.
- `repo/lock-mid-read.test.ts`, run once at the end, alone (`--testTimeout 2400000`): Test Files 1 passed, Tests 44
  passed (44), Duration 1311 s.
- `git status --short`: empty. Head 8d697a9.
