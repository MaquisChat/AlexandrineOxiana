# Closing check 2 of branch `r28-jobs-line` (worktree `.claude/worktrees/fr-832`, 65f3673..3ce3375)

**Verdict: CLOSED WITH NOTES.** Every point of section 5 of the second rulings is done as ruled and nothing more.
No sentence, label or word that a person sees changed. Every mutation that section 5 names is caught. One mutation
of my own survives and changes what a person sees (P1, test only). Three orders give a wrong end state; two of them
follow the rule exactly as ruled (P2, P3) and one lies outside it (P4). Each needs a ruling, not a fix on this
round's terms.

Head checked: 3ce3375 (one commit on 65f3673, with the session's two trailers). At the end `git status --short`
was empty and the head was still 3ce3375. I committed nothing.

## 1. The rulings, point by point

| Point of section 5 | Done as ruled? |
|---|---|
| `applied`: an answer with a lower number is dropped and neither seeds nor prunes; a read that fails or never answers changes nothing | Yes. `if (n < applied.current \|\| ...) return;` comes before any `setJobs`. The failure handler does not touch `applied`. |
| `lockEpoch`: goes up by one when "Lock project" succeeds, BEFORE the lock's own read is sent; each read remembers it when sent; a stale one is dropped | Yes. `lockEpoch.current += 1` comes after `await api.projects.lock` and `markLocked`, and before `readTranscriptions()`. `const epoch = lockEpoch.current` is taken when the read is sent. A failed lock throws before the increment, so the count does not go up (probe Q1). |
| An answer that passes both checks sets `applied`, then seeds and prunes as before | Yes. `applied.current = n` follows the checks, and the seed and prune code is unchanged. |
| The failure handler stays as it is | Yes. Only its comment is unchanged too. |
| C1: `runningTranscriptions` rejects when `transcriptions` is not an array, and filters entries without a string `jobId` | Yes (`throw new TypeError("transcriptions")`). The screen is the only caller. Its failure handler swallows the rejection, so no sentence shows. |
| C3 and the tests T-a1, T-a2, T-b, T-c, T-d1 (two cases), T-d2 | All present. Each fails under the mutation the ruling names (table 3). |
| The finding 7 cases: the no-list cases now expect a rejection | Yes. The two no-list cases expect `rejects.toThrow()`, and the no-jobId case still expects `[]`. The fixer said so. |
| Nothing more | Yes. The diff touches `api/library.ts` (3 lines), `Library.tsx` (2 refs, 2 lines in the read, 1 line in the lock handler, comments) and `Library.test.tsx`. |
| Words a person sees | None changed. The only new string is the `TypeError` message, and no one ever sees it. |

The fixer says the existing finding 2 test (P2) also passes with the `lockEpoch` check removed. That is confirmed:
under mutation 3 only T-c fails.

## 2. Problems

- **P1 (small; test only).** Nothing pins the rule that the count goes up only when the lock SUCCEEDS.
  - Mutation 6 survives all 79 tests (`r28-jobs-line-close2-6.log`). It moves `lockEpoch.current += 1` to before `await api.projects.lock(...)`, so the count also goes up when the lock fails.
  - Probe Q1 shows that a person can see the difference. The open read is held and lists a run of the unlocked p1. "Lock project" of p2 fails with a 500. Then the open read answers.
  - With the code as it stands, the line shows "Transcribing recordings 40/100" (`r28-jobs-line-close2-probe-1.log`).
  - Under mutation 6 it shows nothing (`r28-jobs-line-close2-6b.log`).
  - Mend: a test like Q1 in `Library.test.tsx`.
- **P2 (small; needs a ruling; a product change if it is to be mended).** After a lock whose own read fails, a run of a project that was never locked can lose its line.
  - Probe Q2: the open read is held and lists a run of the unlocked p1. "Lock project" of p2 succeeds, and the lock's own read fails (500). The open read then answers.
  - Its answer is dropped by the `lockEpoch` check, so p1's running transcription has no line ("Q2 line: \"\"", `r28-jobs-line-close2-probe-1.log`). The line comes back only with p1's next progress event.
  - This is exactly what the rule says: every answer to a read sent before the lock is dropped. It is the same kind of lost line as C2, now caused by a failed lock read instead of a failed reconnect read.
  - A possible mend, for the coordinator: use an answer sent before a lock, but leave out the entries whose `projectId` was locked since. Each entry carries its `projectId`.
- **P3 (small; same root as P2; needs a ruling).** With two locks in a row, the first lock's good read is thrown away.
  - Probe Q3: p2 and p3 are both unlocked and running, with lines at 10/100 and 20/100. "Lock project" of p2 succeeds, and its read is held; that read would answer with p3's run only. "Lock project" of p3 succeeds, and its read fails. Then p2's lock read answers.
  - It is dropped by the `lockEpoch` check, so both lines stay ("Q3 line: \"Transcribing recordings 10/100Transcribing recordings 20/100\"").
  - p3's line staying is the accepted case, because p3's own read failed. p2's line staying is not, because p2's own read answered without it. A line of a locked project therefore stays until the screen is opened again.
  - The old rule ("newest sent wins") gave the same result, so this is not a regression of this round.
- **P4 (small; question; outside the rule).** A lock refused with PROJECT_LOCKED marks the project locked but raises no count and sends no read.
  - Probe Q4: the open read is held and lists p2's run. "Lock project" of p2 is refused with 409 PROJECT_LOCKED, and `fail` marks p2 locked. Then the open read answers.
  - It is used, so a line shows for the locked p2 ("Q4 ... line: \"Transcribing recordings 10/100\""). A line that p2 already had would also stay.
  - The ruling counts only a lock that succeeds, so this is as ruled. The branch introduced it in its first round, not in this one.
  - Question for the coordinator: should the PROJECT_LOCKED path also raise the count and read again?
- Notes. Mutations 5, 11 and 14 are equivalent:
  - The two checks are pure, so their order does not matter.
  - `n` is unique to each read and each answer is handled once, so `<=` behaves as `<`.
  - Raising the count before `markLocked` changes nothing, because both lines run in the same synchronous step.
- Noise: both files print MSW warnings for an unhandled GET /zotero/sync, as the first closing check noted. No test fails because of them.

## 3. Orders of the reads (step 3)

O is the open read, L the lock's own read and R the reconnect read. "Lock A" is a successful "Lock project" of
project A. B is an unlocked project that is never locked. The numbers grow O < L < R in the order the reads are sent.

| # | Order | End state | Right? |
|---|---|---|---|
| 1 | O answers | O's runs have lines | Right |
| 2 | O fails or hangs | Lines follow events only | Right (failure handler, as ruled) |
| 3 | O held; R answers; O answers | R applied; O dropped (lower number) | Right |
| 4 | O held; R fails or hangs; O answers | O applied | Right (T-a1, T-a2) |
| 5 | O held; R answers and seeds; O answers `[]` | O dropped; the line stays | Right (T-b) |
| 6 | O answers; R answers | Both applied in turn | Right |
| 7 | O held [A,B]; lock A; L answers [B]; O answers | L applied; O dropped (count); B shows, A does not | Right (finding 2 test) |
| 8 | O held [A]; lock A; L fails; O answers | O dropped; no line | Right (T-c) |
| 9 | O held [B]; lock A; L fails or hangs; O answers | O dropped; B has no line until its next event | **Wrong** (P2, probe Q2), as ruled |
| 10 | O answered [A,B]; lock A; L answers [B] | A pruned; B stays | Right |
| 11 | O answered [A]; lock A; L fails or hangs | A's line stays | Wrong, but this is the accepted failed-lock-read case (failure handler unchanged by ruling) |
| 12 | Lock A; L held; R answers [B]; L answers `[]` | L dropped (lower number); B stays | Right (probe Q6) |
| 13 | Lock A; L held; R fails or hangs; L answers | L applied | Right |
| 14 | R sent during the lock call; R answers after the lock succeeded | R dropped (count); L decides | Right; if L also fails, B's run in R is lost, as in row 9 |
| 15 | R sent during the lock call; R answers before the lock succeeded [A] | R applied and seeds A; L then prunes it | Right; if L fails, A stays, as in row 11 |
| 16 | Lock A (L1 held); lock C; L2 answers; L1 answers | L1 dropped (number and count) | Right |
| 17 | Lock A (L1 held, answers [C]); lock C; L2 fails; L1 answers | L1 dropped; A's and C's lines stay | **Wrong** for A (P3, probe Q3), as ruled |
| 18 | Lock A; L1 answers; lock C; L2 fails | A pruned; C stays | As row 11 |
| 19 | O held [B]; the lock FAILS (500); O answers | Count not raised; O applied; B shows | Right (probe Q1); wrong under mutation 6 (P1) |
| 20 | O held [A]; the lock is refused with PROJECT_LOCKED; O answers | A marked locked; O applied; A's line shows | **Wrong** (P4, probe Q4); outside the rule |
| 21 | Lock A, unlock A, lock A again | Count 2; reads of the first lock dropped | Right |
| 22 | O held; screen left and opened again; new O answers `[]`; old O answers | New screen shows nothing | Right (probe Q5) |
| 23 | Any order: a line of another kind (text recognition, viewing copy) | Never touched: the prune keeps every key not starting `transcription:` | Right (finding 5 test; code unchanged) |
| 24 | Any order: a malformed answer (no list, or a string) | Rejects: nothing seeded, nothing pruned, `applied` unchanged, so an older good answer can still be used | Right (T-d1) |

Probes ran in `packages/ui/src/screens/r28-jobs-line-close2-probe.test.tsx` (source kept as
`scratchpad/r28/r28-jobs-line-close2-probe.test.tsx.txt`; the file was removed from the worktree by its exact name).
Against the code as it stands, Q1, Q5 and Q6 passed and Q2, Q3 and Q4 failed: each failure proves a wrong end state
(`r28-jobs-line-close2-probe-1.log`). Under mutation 6, Q1, Q2 and Q3 failed (`r28-jobs-line-close2-6b.log`).

## 4. Mutations (one at a time; each file restored with `git checkout --`; logs `scratchpad/r28/r28-jobs-line-close2-<n>.log`)

| # | Source | Change | Result |
|---|---|---|---|
| 1 | Section 5 (M7) | Library.tsx: an older `[]` still prunes (`(...) && list.length > 0`) | Caught by T-b |
| 2 | Section 5 | Library.tsx: the `applied` check removed | Caught by T-b |
| 3 | Section 5 | Library.tsx: the `lockEpoch` check removed | Caught by T-c only |
| 4 | Section 5 | api/library.ts: the entry filter removed (`return list as RunningTranscription[]`) | Caught by T-d2 and the finding 7 "entry that has no jobId" case |
| 5 | Own | The two checks in swapped order | Survived; equivalent (pure checks) |
| 6 | Own | Count raised before the lock call (so also when the lock fails) | **SURVIVED** all 79; visible (probe Q1, log 6b); P1 |
| 7 | Own | Count raised after the lock's read is sent | Caught by "goes at once after a successful lock" and "a line made by an event goes after a successful lock (finding 1)" |
| 8 | Own | The count taken when the answer comes, not when the read is sent | Caught by T-c |
| 9 | Own | The read number taken when the answer comes, not when the read is sent | Caught by T-b |
| 10 | Own | `applied = n` set before the checks | Caught by T-b |
| 11 | Own | `<=` instead of `<` | Survived; equivalent (each number unique, each answer handled once) |
| 12 | Own | Malformed answer resolves to `[]` again | Caught by both T-d1 cases and both finding 7 no-list cases |
| 13 | Own | The failure handler raises `applied` to its number | Caught by T-a1 |
| 14 | Own | Count raised before `markLocked` | Survived; equivalent (same synchronous step) |

## 5. Test results

| File | Result | Slowest test |
|---|---|---|
| `packages/ui/src/screens/Library.test.tsx` (the only test file the fix changed) | 79 passed (79), 34.6 s (`r28-jobs-line-close2-0-base.log`) | "an older read's answer is used when the newer reconnect read never answers (R28 second rulings, T-a2)", 2292 ms |
| Probe file (removed) | 3 passed, 3 failed as described in section 3 (`r28-jobs-line-close2-probe-1.log`) | Q6, 2430 ms |
| `npx tsc --noEmit -p packages/ui` | exit 0, no output (`r28-jobs-line-close2-tsc.log`) | |

No test timed out, so nothing had to be run again.
