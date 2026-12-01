# R20 T2 — the service says it and takes the stop (FR-783) — implementer's report

Worktree `.claude/worktrees/kg-3b`, branch `r20-t2-wait-service`, base 7dbf6a6, head **d163ee9** (one commit). Not pushed.

## What was built (all in `apps/library-service/src/`)

1. **`events.ts:4-8`** — `EventType` gains `"source.wait"` (documented: `{ wait: SourceWaitView | null, ended?: "given-up" }`).
2. **`state.ts`**
   - `Session.attaches: Map<string, AbortController>` (:205-209), created empty in `adopt` (:965). It lives and dies with the session.
   - `activate` (:1180-1187) subscribes `s.repo.onSourceWait` and pushes the unsubscribe onto `s.unsubscribe`, which `closeLibrary` and the next `activate` run. Each call publishes `source.wait` `{ wait: view | null, ended? }`. The handler publishes only while `this.session === s`.
   - `closeLibrary` (:1548): right after `this.session = undefined`, it publishes `source.wait { wait: null }` if a wait is still recorded. Later engine calls (stopping, given-up) are not published, because the session is gone. `library.state { open: false }` follows at the end as before.
   - `libraryState()` gains `sourceWait: SourceWaitView | null` (:2028-2029). It is built by `sourceWaitOf(s)` from `repo.sourceWait()` each time it is asked.
   - `sourceWaitView` / `waitFolderShown` (:2033-2066):
     - `project` is the name from `listProjects()`, or "a project" if it is missing.
     - `folder` is `basename(dirname(path))`. It is left out when:
       - `!repo.isUnlocked(pid)` or `repo.lockStopOf(pid).aborted` (locked, or its lock is pending);
       - the path lies in `s.lib.root` or any of `state.roots`;
       - the project is gone, or the name is empty.
   - **The service keeps no copy of the view or the path.** Each is built when needed from the engine's own wait, which is dropped when the wait ends. Nothing is logged.
3. **`routes/libraries.ts:645-652`** — `POST /libraries/source-wait/stop { id: string ≤ 64 }` → `{ stopped: repo.stopSourceWait(id) }`.
   - It uses `requireSession`, writes no audit line and logs nothing.
   - An unknown or stale id answers `{ stopped: false }`.
   - A missing or too-long id gets a 400 with the usual sentence. With no library open, the answer is 503 `LIBRARY_OFFLINE` "No library is open." (the usual error shape).
4. **`routes/sources.ts`**
   - `ATTACH_ID = /^[A-Za-z0-9-]{8,64}$/` (:43).
   - `POST /projects/:id/attach` (:357-380): optional `attachId`. A bad one gets 400 `"attachId" must be 8 to 64 letters, digits or hyphens.`
     - The key is `${projectId}:${attachId}`.
     - **The same id while one runs is REFUSED**: 409 `CONFLICT` "These files are already being attached.", before anything is read.
     - Otherwise it registers an `AbortController`, passes `stop: signal` to `attachFiles`, and deletes the entry in `finally`, only if the entry is still its own.
     - Nothing listens for the request closing.
   - `POST /projects/:id/attach/stop { attachId }` (:385-393): `requireSession`, no audit line. It takes the project id raw from the address, so an unknown project also answers `{ stopped: false }` and never an error. If the entry exists it calls `abort()` and answers `{ stopped: true }`; otherwise `{ stopped: false }`.
   - **How the outcomes stay apart:** `attachFiles` answers `{ outcome: "cancelled" }` with NO reason for a file let go by `opts.stop`: one waiting for its turn (`stoppedByCaller`, attach.ts:533), or one whose read before the change was let go (`stopped()` → `stoppedByCaller`, attach.ts:574). For the library's closing it answers `cancelled` WITH `attachClosedSentence` (attach.ts:533 / :566). A copy inside the change that is given up after the stop answers failed with the folder sentence (attach.ts:573), as the plan says. My tests pin the no-reason form; `source-stops.test.ts` and my close test pin the closing form.

## Tests (`source-wait.test.ts`, 12 tests; all 12 failed first, 9 of them for the right reason)

The setup is that of `source-stops.test.ts`, plus a virtual `sourceTest.waitClock` and a log stream at level **trace**.

On the first run, before the implementation:
- most tests failed on a missing `source.wait`, a 404 route or a missing `sourceWait`;
- the first stream test and the "aborting" test failed at first on the test's own transport. The MockAgent refuses `fetch`, and the Host check refuses `inject` once the service listens. I mended both in the test with `node:http` and the Host header.

1. GET /events opens with `library.state sourceWait: null`; after 30 s of silence, `source.wait` carries the exact view.
   - It checks that 29 999 ms say nothing.
   - The raw frame contains neither the file's name, nor its folder path, nor the temporary root.
   - Nothing is armed. An answer gives `{ wait: null }` (no `ended`) and the file comes in.
2. The stop answers `{ stopped: true }`.
   - `stopping: true` is published at once, and a 0-ms limit is armed (R735 1 a).
   - The attach answers failed with `FOLDER_NOT_ANSWERING_TEXT`, and `{ wait: null, ended: "given-up" }` follows.
   - The audit count is unchanged and the hold is never released.
3. Stale ids:
   - an id from a wait that has ended, and an id never known, both answer `{ stopped: false }`, arm nothing, and leave the running wait;
   - a missing id and a 65-character id get 400;
   - with no library, the answer is 503 with the sentence.
4. Encrypted project: the folder is present while unlocked. After `POST /projects/:id/lock`, the view has `stopping: true` and NO folder, and so has every event after it; `library.state` has none either. Once the clock fires, the attach answers "locked" and the wait ends "given-up".
5. A file inside the library's folder (a change made directly on the session's repo) is reported with no folder.
6. During and after a wait, its stop and its give-up, the log lines (all levels) contain neither the folder's name, nor the file's name, nor the path.
7. `attach/stop` while file 1's hash is held answers `{ stopped: true }`.
   - Both files come back `cancelled` with no reason, at once (nothing armed), and nothing is stored.
   - After the answer, `attach/stop` with the same id answers `{ stopped: false }`.
8. An unknown id (and an unknown project) answers `{ stopped: false }`. An attach without `attachId` behaves as before. Malformed `attachId` values ("short", spaces, 65 characters, a number) get 400. A missing `attachId` on stop gets 400.
9. The same `attachId` twice at once: the second gets 409 with the sentence, and the first is still stopped by its id.
10. Aborting the attach request does not stop the attach. The file comes in, and the stop is gone afterwards.
11. The library's close while a wait shows: `source.wait { wait: null }` comes before `library.state { open: false }`, and nothing of the wait is said after. Once reopened, `sourceWait` is null and the attach's stop is gone.
12. The service's close while a wait shows: the last word is "no wait", and the old service's state is `{ open: false }`. A new service's stream opens with `sourceWait: null`.

**Mutations, each caught and then reverted:**
- dropping the locked or pending-lock rule fails test 4;
- dropping the in-library rule fails test 5;
- aborting the stop when the request's socket closes fails test 10.

## Researcher-visible sentences (new)
- "These files are already being attached." (409; the page makes a fresh id per drop, so a person should never see it)
- `"attachId" must be 8 to 64 letters, digits or hyphens.` (400, a developer's error)

## Existing tests changed
None. No existing service test compares `library.state` or `libraryState()` exactly: all use `toMatchObject` or read single fields. `toEqual({ open: false })` is unaffected, because the closed state is unchanged.

## NEEDS A RULING
None.

## Not expected by the plan
- **The service's close:** `server.close` begins the closing while the session is still live, so the copy is usually given up then. The windows are told `{ wait: null, ended: "given-up" }`, not the close's own `{ wait: null }`. Both are true. Test 12 accepts either, but requires that the last word is "no wait".
- A Fastify service that listens wants `Host: 127.0.0.1:<port>` on `inject`. This is test-only.

## Runs (last summary lines)
- `source-wait.test.ts`: 12 passed (12), run three times
- `source-stops`: 18 passed (18)
- `close-during-attach`: 14 passed (14)
- `attach-asked-to-wait`: 1 passed (1)
- `streams`: 3 passed (3)
- `server.test` (routes of libraries/sources, SSE): 160 passed | 1 skipped (161)
- `open-library`: 26 passed (26)
- `move-finish`: 48 passed (48)
- `library-audit`: 11 passed (11)
- `device-notices`: 17 passed (17)
- `records`: 9 passed (9)
- `source-availability`: 5 passed (5)
- `lock-during-change`: 3 passed (3)
- `watched-folders-routes`: 59 passed (59)
- `ui-only-routes`: 128 passed (128)
- `pnpm --filter @ao/library-service typecheck`: clean

`git status --short` is empty, and nothing is left under `/tmp`.

**Permission check:** one command was refused by the safety check: an `rm` of a backup file whose path resolved to `/sources.ts.bak`. It was not run. I redid the mutation with the backup in the session scratchpad, and then removed that copy.

## Fix round (R752)

Head **1081a8a** (one commit on d163ee9). Not pushed; `git status --short` is empty.

- **I1 — the pending-lock rule is now pinned by a test.**
  - `virtualWaitClock.setTimeout` now stores `AsyncResource.bind(fn)` (`source-wait.test.ts:105`), so each timer runs in the context it was armed in, as a real timer does.
  - With only that change, **the twelve earlier tests passed unchanged.** That is no finding: none of them begins a silence after a lock was asked.
  - New test (:455) "R752 I1: a lock asked before the silence: the wait begins with no folder". The lock is asked 1 s into the copy, so a 29 000 ms limit is armed. Then `advance(SOURCE_STALL_MS)`. The wait begins `{ stopping: true }` with no folder, in the event, in the frame of a stream opened earlier, in the first `library.state` of a stream opened after, and in `libraryState()`. The clock then fires and the attach answers "locked".
  - **Mutation check:** with the `lockStopOf(...).aborted` clause removed (before M4) the test FAILED (the view had five fields). The same holds with the `lockPending` clause removed after M4. Both mutations were restored.
- **M3 — both stops are answered during a move.**
  - `server.ts:149-159`: `POST /libraries/source-wait/stop` and `POST /projects/:id/attach/stop` are added to `WRITES_NOTHING`.
  - The list already held three entries: `POST /settings/your-library/derive`, `POST /settings/your-library/test` and `POST /settings/search-sources/:group/:id/test`.
  - These routes are also not counted as changes in flight, so they never hold a move up.
  - Neither route writes anything. One calls `repo.stopSourceWait`, which aborts the running turn's stop. The other calls `AbortController.abort()` on a drop's stop. Neither writes a file, a setting, an audit line or a log line. The change they end is taken back through its existing path, which records nothing.
  - Test (:622): `state.moving = true`, as server.test/device-notices do. With an unknown id, both routes answer `{ stopped: false }`. With a live wait and a live drop, both answer `{ stopped: true }`. Afterwards the attach answers with the folder sentence. It FAILED first with 503 `MOVE_IN_PROGRESS`.
- **M4 — the view only reads.**
  - The engine gains `lockPending(core, projectId)` (`packages/library/src/repo/projects.ts:629-635`): `pendingLocks.has(pid) && encrypted`. It is exposed as `Repo.lockPending` (`repo.ts:255-258`), and the service uses it (`state.ts:2059-2061`).
  - New `packages/library/src/repo/lock-pending.test.ts`, 3 tests, which FAILED first ("lockPending is not a function"):
    - a project never locked answers false and creates no `lockStops` entry;
    - an encrypted project with its key answers true between the lock's request and its end, false after, and nothing is created;
    - a project that is not encrypted answers false while its lock waits.
  - This is the only change to `packages/library`.
- **M5 — no made-up name.** `sourceWaitView` returns null when the project is not in the list (`state.ts:2044-2051`, with a comment on when it can happen). The event then says `{ wait: null }`, and `library.state.sourceWait` is null.
  - Test (:488), at the smallest seam: `vi.spyOn(repo, "listProjects")` returns `[]` during the wait. No view is sent and "a project" appears nowhere; once restored, the view comes back. It FAILED first (the view was sent).
- **M2 — the close's sentence with an `attachId` is asserted.**
  - Test 11's attach item is now checked exactly: `cancelled` with `attachClosedSentence(FILE)`.
  - New test (:654): the library closes while file 1's hash is held, two files, WITH an `attachId`. Both come back `cancelled` WITH the close's sentence.
  - Both pass on the existing code. The behaviour was already right, so these tests pin it; they did not fail first.
- **M1:** `state.ts:1184-1186` gets a comment that the guard is defensive only (`closeLibrary` unsubscribes first, and says "no wait" itself, once).
- **M6:** `state.ts:2065-2066` gets a comment that the check is lexical and that no case reaches a difference today.

**Existing tests changed:**
- `source-wait.test.ts`: the clock is bound (I1), and test 11's assertion is tightened from `toMatchObject` to an exact `reason` (M2).
- No other existing test changed.

**Runs (last summary lines).**

`source-wait.test.ts`: 16 passed (16), five times.

Service tests:

| File | Result |
|---|---|
| source-stops | 18 passed |
| close-during-attach | 14 passed |
| attach-asked-to-wait | 1 passed |
| streams | 3 passed |
| server | 160 passed, 1 skipped |
| open-library | 26 passed |
| move-finish | 48 passed |
| watched-folders-routes | 59 passed |
| lock-clears-import-memory | 15 passed |
| ui-only-routes | 128 passed |
| device-notices | 17 passed |
| library-audit | 11 passed |

The other service tests that touch a move: capture-queues 31, downloads-routes 46, fieldwork-governance 23, find-routes 47, transcription-jobs 40, transcription-list-routes 24, zotero-sync-routes 43, zotero-sync-scheduler 43, all passed.

`@ao/library`: repo/lock-pending 3, repo/lock-stop 5, repo/key-lock-race 11, repo/source-wait-stop 9, all passed.

Typecheck of `@ao/library` and `@ao/library-service`: clean.
