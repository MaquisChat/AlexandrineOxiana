# FR-851 fix round 2 (Ruling R920): report

Branch `fr-851-overwrite-guard`, worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`. Started at fdc2385 with a clean tree. One commit: 4cb4269. Nothing was pushed.

Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/b27/`, named `FR851-fix2-*.log`. Paths below are under `packages/library/src/`.

## Per ruled point

### Q-1 (a), probe PA: test NF19
- **Name:** "NF19. a system error other than a gone name at the re-check (the walked folder's parent replaced by a plain file, ENOTDIR): the walk is refused with that error, and the file not yet reached is not removed".
- **What it does:** `shredPath(T/F)`. After F's first child is removed, T is renamed away and a plain file is put at T's name.
- **What it asserts:** the hook fired; the walk rejects with code `ENOTDIR`; one of F's two files is still in the moved folder.
- **Mutation:** L3, at line 135 of `fs/shred.ts`: `code === "ENOENT"` became `code !== undefined`. Only NF19 failed, with `AssertionError: expected 'resolved' to be 'ENOTDIR' // Object.is equality`.
- **Log:** `FR851-fix2-L3.log`.
- **Skipped on Windows,** like the other tests that depend on a POSIX error.

### Q-1 (a), probe PB: test NF20
- **Name:** "NF20. the walk's start folder gone at the re-check, and a person's folder renamed in at that name afterwards: the walk ends without removing the folder at that name, the person's file present and identical".
- **What it does:** `shredPath(T)`, with two files in T. After the first child is removed, T is renamed away. When the re-check's `lstat` of T fails, a person's folder from outside the library is renamed in at T's name.
- **What it asserts:** both hooks fired; the walk resolves; the person's file is at `T/notes.txt` with the same bytes, size, modification time and inode.
- **The hook:** the test file's `lstat` wrapper now also takes a one-shot hook named `lstatFailed`. It fires when the real `lstat` throws, and then the error is thrown on unchanged. This is a test-only change. No existing test uses the new hook kind, and the wrapper behaves as before for them.
- **Mutations:**
  - L1 (`return` became `break` at line 135): only NF20 failed, at line 648, `expect(existsSync(join(T, "notes.txt"))).toBe(true)`, with `AssertionError: expected false to be true // Object.is equality`. Log: `FR851-fix2-L1.log`.
  - L2 (`return` became `continue` at line 135): only NF20 failed, at the same line and with the same assertion. Log: `FR851-fix2-L2.log`.

After each mutation the file was restored with `git checkout -- packages/library/src/fs/shred.ts`.

### Q-2 (a): the comment
- I added one sentence to the module comment of `fs/shred.ts`. It comes right after the list of what is NOT closed, which ends with "Ruling R906 point 6", and it opens by naming that list's "timed swap there and back".
- The sentence: "One timed swap there and back is named here (Ruling R920 Q-2): a folder renamed away and back around a walk's re-check ends that walk as if it were gone, and a file left in it is then removed without an overwrite by the caller's removal."
- I added no new test for it, and none was ruled.

## Product lines changed
- **Product logic:** none.
- **`fs/shred.ts`:** the module comment only. The diff shows 3 lines added and 1 changed, because the comment's last lines were rewrapped.

## Test results
- **`fs/fr851-overwrite-opens-what-was-checked.test.ts`** at the final tree: 21 of 21 pass. Duration 2.59 s (tests 571 ms). The slowest test is NF11 at 124 ms. NF19 took 15 ms and NF20 15 ms. Log: `FR851-fix2-final.log`, verbose. The earlier run at the new tests without the comment, `FR851-fix2-head.log`, also showed 21 of 21.
- **Library typecheck** (`pnpm --filter @ao/library typecheck`): exit 0. Log: `FR851-fix2-typecheck.log`.

## Not done
Nothing that was ruled.

## Uncertain
- **Where the sentence sits.** The ruling asks for the sentence "in the list ... beside 'a timed swap there and back'". I put it as its own sentence straight after the list, and it names the list's timed swap, so the list's own sentence did not become a run-on. If the coordinator wants it inside the list itself, it is a move of words only.
- **NF20 on Windows.** It is not skipped on Windows (NF13 is not skipped either). It has not been run there.

## git status --short
Empty after the commit (HEAD 4cb4269).
