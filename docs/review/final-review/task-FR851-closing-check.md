# FR-851 closing check: fix round 2 (Ruling R920) on branch `fr-851-overwrite-guard`

**Verdict: READY.** Every ruled point is done. Each new test fails under its named mutation, caught by an assertion. Only the test file and the module comment of `fs/shred.ts` changed. Two Minor findings follow. Neither needs a change before the join.

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`. The round runs from fdc2385 to 4cb4269. Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/` and are named `FR851-check-*.log`. Paths below are under `packages/library/src/` unless written in full. I changed nothing and committed nothing. At the end `git status --short` was empty and HEAD was still 4cb4269.

## 1. What changed

`git diff --stat fdc2385..HEAD` lists two files:
- `fs/fr851-overwrite-opens-what-was-checked.test.ts`: 49 lines in, 4 out.
- `fs/shred.ts`: 3 lines in, 1 out. Every changed line lies inside the module comment (lines 15 to 21). No line of code changed.

In the test file:
- No existing assertion was removed or weakened. No `-` line of the diff holds an `expect`.
- The `lstat` wrapper now catches a failed `lstat`, fires the new one-shot hook kind `lstatFailed`, and throws the same error on. A successful `lstat` behaves exactly as before.
- Two lines of the file's header comment were rewrapped to name the new hook kind.
- The new tests NF19 and NF20 hold no fixed wait. The diff has no `setTimeout`, no sleep and no bare delay.

## 2. The ruled points

| Ruled point | State | Checked how |
|---|---|---|
| Q-1 (a) PA: an ENOTDIR at the walk's re-check is refused with that error; fails under L3 | Done (NF19) | Fails under L3 at line 630, `expected 'resolved' to be 'ENOTDIR'` (`FR851-check-L3.log`) |
| Q-1 (a) PB: a gone start folder's recursive removal is not run, and a person's folder renamed in at that name is left whole; fails under L1 and L2 | Done (NF20) | Fails under L1 and under L2 at line 648, `expected false to be true` (`FR851-check-L1.log`, `FR851-check-L2.log`) |
| Q-2 (a): one sentence in the module comment of `fs/shred.ts`, in the list of what is not closed, beside "a timed swap there and back" | Done, slightly differently | The sentence stands on its own straight after the list, not inside it. It opens by naming the list's "timed swap there and back" and cites Ruling R920 Q-2. What it says matches the ruling. Only its place differs (finding C-2) |
| Point 3: the test file and the library typecheck run after the changes | Done | 21 of 21 pass (`FR851-check-head-1.log`). The typecheck exits 0 (`FR851-check-typecheck.log`) |
| The only change in a product file is the comment | Done | See section 1 |

## 3. Mutation table

Each mutation was made alone in `fs/shred.ts`. The one test file was run, and the file was restored with `git checkout -- packages/library/src/fs/shred.ts`. `git status --short` was empty after each restore. Every catch was by an assertion. None was by a type error, a syntax error or a time-out.

| Mutation | Result | Caught by | Failing assertion | Log |
|---|---|---|---|---|
| L3 (ruled for NF19): line 137, `code === "ENOENT"` becomes `code !== undefined` | caught | NF19 only | line 630, `expect(r.ok ? "resolved" : ….code ?? r.e).toBe("ENOTDIR")`: `expected 'resolved' to be 'ENOTDIR'` | FR851-check-L3.log |
| L1 (ruled for NF20): line 137, `return` becomes `break` | caught | NF20 only | line 648, `expect(existsSync(join(T, "notes.txt"))).toBe(true)`: `expected false to be true` | FR851-check-L1.log |
| L2 (ruled for NF20): line 137, `return` becomes `continue` | caught | NF20 only | line 648, the same assertion: `expected false to be true` | FR851-check-L2.log |
| O1 (own): the walk's re-check removed (line 134, `await folderStill(path, st);` becomes `void folderStill;`) | caught | NF4 (line 230), NF14 (line 515), NF20 (line 646, `expect(back.fired).toBe(true)`). **NF19 passes** | each `expected false to be true` | FR851-check-O1.log |
| O2 (own): the mend undone, so an ENOENT at the re-check is thrown (line 137, `"ENOENT"` becomes `"ENOENT-never"`) | caught | NF13 (line 611), NF20 (line 647) | `expected 'ENOENT' to be 'resolved'` | FR851-check-O2.log |

## 4. Do the new tests assert what their names say?

| Test | Asserts what its name says? | Could it pass for the wrong reason? | Fixed wait? |
|---|---|---|---|
| NF19 | Yes. It checks that the hook fired, that the walk is refused with `ENOTDIR`, and that one of F's two files is still in the moved folder | Partly (finding C-1). With the re-check removed altogether (O1), the child's own `lstat` meets the same ENOTDIR, so NF19 still passes. It pins L3, which is what was ruled. It does not by itself show that the refusal came from the re-check | No |
| NF20 | Yes. It checks that both hooks fired, that the walk resolves, and that the person's file is at `T/notes.txt` with the same bytes, size, modification time and inode | No. `back` fires only when an `lstat` of exactly `T` fails, and only the re-check makes that call after the first child. O1 fails it at `back.fired`. L1, L2 and O2 each fail it at an assertion of its own | No |

The new `lstatFailed` hook is one-shot. No earlier test uses that kind, and the 19 earlier tests all still pass.

## 5. Findings

### C-1. Minor: NF19 passes even when the re-check is removed
- **What is wrong.** NF19's name says the ENOTDIR arises "at the re-check". With the re-check gone (O1), the walk goes on to `shredPath(T/F/y.bin)`. That call's own `lstat` meets the same ENOTDIR and throws it, so NF19 stays green (`FR851-check-O1.log`: NF19 is not among the 3 failures).
- **Why Minor.** The ruling asks NF19 to fail under L3, and it does. Removing the re-check is caught by NF4, NF14 and NF20. Nothing is left unguarded. NF19 alone just does not show where the error came from.
- **What a fix would do (optional).** Assert that no `lstat` of `F/y.bin` took place, for example with a hook on that path that must not fire. Or say in NF19's name that it pins the mend's boundary, not the re-check itself.
- **Code change needed:** none (tests only, if wanted).

### C-2. Minor: the comment's sentence stands after the list, not inside it
- **What is wrong.** Ruling R920 Q-2 says "in the list of what is NOT closed, beside 'a timed swap there and back'". The sentence comes straight after the list, which ends with "Ruling R906 point 6)". It names the timed swap by its words. The fixer reports this himself as uncertain.
- **Why Minor.** The meaning is what was ruled, and the sentence is next to the list in the same paragraph. Only the place of the words differs.
- **What a fix would do.** If the coordinator wants it inside the list, move the words only. No code changes.
- **Code change needed:** none.

### Noted, not a finding
- NF20 is not skipped on Windows, and neither is NF13. It has not been run there. On Windows a folder renamed while a handle is open can fail differently. That is for the Windows run of the full verification.
- A few lines of the test file run past 120 characters. That was already true of the file before this round (for example lines 159, 164 and 182), so it is not new.

## 6. Test results

| Run | Result | Slowest test | Log |
|---|---|---|---|
| `fs/fr851-overwrite-opens-what-was-checked.test.ts` at 4cb4269, alone | 21 of 21 pass, 3.85 s (tests 718 ms) | NF11 at 153 ms (NF9 next at 141 ms). NF19 took 17 ms and NF20 took 20 ms | FR851-check-head-1.log |
| `pnpm --filter @ao/library typecheck` | exit 0 | (not a test run) | FR851-check-typecheck.log |

## 7. What I checked in the fixer's account

- "21 of 21 pass, typecheck 0": confirmed.
- "L3 fails NF19 with `expected 'resolved' to be 'ENOTDIR'`": confirmed.
- "L1 and L2 fail NF20 at line 648": confirmed.
- "Only the module comment changed in `fs/shred.ts`": confirmed.
- "Commit 4cb4269 and an empty `git status --short`": confirmed.

## 8. Questions for the coordinator

- C-2: is a sentence straight after the list close enough to "in the list"? If not, it is a move of words only.
