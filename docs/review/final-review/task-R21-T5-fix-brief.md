# FR-795 T5 (the service notices a library folder that is gone) — fix round (Ruling R789)

You are a FRESH implementer taking over task T5 after its review. The branch `r21-t5-gone-service` (worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-1-look`, head 9ed42e1) already holds the task as built. The review's verdict: READY WITH FIXES, one Important and four Minors; **the close of a library is unchanged by the refactor** (confirmed side by side). You mend what the review found; you rebuild nothing.

**Another agent is building the NEXT task (T6, the reopen) right now on a copy of this branch, and it is changing `closeLibrary` (a `quiet` option) and `onFolderBack`. So: keep every change of yours SMALL and INSIDE the methods named below; do not touch `closeLibrary`'s body, `onFolderBack`, or the order of anything else in `apps/library-service/src/state.ts`. The coordinator merges the two branches.**

## Read first, in this order
1. The common brief of the piece: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-795-common.md` (it binds you: tests first and seen failing, single test files at `nice -n 10`, the trailers, nothing under `docs/`, the rule on refused commands).
2. The plan: `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-01-a-library-folder-that-is-gone.md` — section 6 (the rulings) and task T5 in section 4.
3. The first implementer's report: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-T5-report.md`.
4. **The review, in full:** `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-T5-review.md` (I1, Minors 1–4, the reviewer's probe and the fix it tried).
5. The diff so far: `git diff 2b41bed..9ed42e1` in your worktree.

## The coordinator's rulings on the review
**I1 — a key must not come back while the folder is gone.** An unlock that is RUNNING when the folder goes still finishes and puts its key in the ring: `folderGone` locks only the projects that are unlocked at that moment. Mend exactly as the reviewer tried: `folderGone` calls `lockEncryptedNow` for EVERY encrypted project of the session (which overtakes an unlock in flight, R435 a), and `projectsLocked` in the frame stays computed from the projects that were in fact unlocked. Then: the unlock in flight answers as a lock that overtook it answers today (the reviewer saw 423), no key is left in the ring, the project is locked. Also: an unlock ASKED while the folder is gone is refused with S6 like every other request (prove it). Tests, seen failing first: the reviewer's probe (an unlock held in flight, the folder found gone, the unlock released: no key, locked, the frame's `projectsLocked` as ruled); an unlock asked while gone → 503 `LIBRARY_OFFLINE` with S6.

**Minor 1 — the stop runs once.** A close after the folder went runs the stop steps a second time, so work that is still stuck is waited for again. Make `stopSessionWork` itself remember, per session, that it has run for that session, and return at once the second time (inside `stopSessionWork`; `closeLibrary` is not changed). Test: the folder found gone, then a close: the stop's steps run once (count through the existing seams) and the close answers promptly.

**Minor 2 — an offline session's work is not started again.** If the folder goes during a library move, the move's "not moved" path calls `activate` again on the offline library and restarts its timers. Inside `activate`: for a session whose library is gone, the work that `stopSessionWork` stopped is not started (find the smallest guard; the state is still published). Test through the move's existing seam if it has one for "not moved"; if it has none, test `activate`'s guard directly and say that the move race itself is shown by reading.

**Minor 4 — make the "nothing written" test able to fail.** Test 3's check that nothing is written into the folder while it is gone is never challenged. Prove it: plant a write on the gone path (in a scratch change you make and revert with `git checkout -- <file>`), see the test fail, restore. If a permission check refuses a command for that, do not try another way: strengthen the test so that its file-list comparison plainly covers the places a write could land (the renamed folder AND the old place) and say so.

**Minor 3 — NOT yours** (`onFolderBack` reads `library.json` with no time limit: it belongs to the reopen task and its reviewer).

## Runs and report
Run alone: `library-gone.test.ts` (three times in a row), `library-folder.test.ts`, `close-during-attach.test.ts`, `source-stops.test.ts`, `source-wait.test.ts`, `open-library.test.ts`, `lock-during-change` and the key-lock tests of the service, `move-finish.test.ts`, `server.test.ts`, and `pnpm --filter @ao/library-service typecheck`. One commit per point. Append a section "Fix round (R789)" to `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-T5-report.md`: per point what changed with file:line (and the names of the methods you touched, so that the merge is easy), each test and that it failed first, the runs.
Final message to the coordinator, at most 120 words, exactly one: status, head commit, tests added, the methods touched, anything refused or left, the runs in one line.
