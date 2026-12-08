# Round 28, FR-833 (the index's log): fix round 3, the two ruled tests

Branch `fr-833-index-log`, worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-821`. At the start the head was
8967fcb and `git status --short` was empty. The new head is **0556ddb**, one tests-only commit that touches only
`packages/library/src/index/fr833-index-log.test.ts` (36 lines added, 2 changed: the `node:fs` import gained
`statSync`, and H4's `afterClose` callback now also records the backup's size and modification time). No existing
assertion was changed or weakened. Nothing was pushed. Logs are in
`/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/` under names that
start with `FR833-fix3-`.

## S-1: done

- **Test:** `L8c: a waiting scrub keeps the busy wait between its switches; only a scrub with wait false turns it off;
  1000 after each`, next to L8b in the "a busy log is retried in the background" block.
- **What it asserts:** through the existing seam `indexSeams.betweenSwitches` it reads `busy_timeout` between the two
  journal switches. After a write, `handle.scrubLog()` returns `scrubbed` and the seam saw 1000; after it,
  `busy_timeout` reads 1000. After another write, `handle.scrubLog({ wait: false })` returns `scrubbed` and the seam saw
  0 (the recorded list is `[1000, 0]`); after it, `busy_timeout` reads 1000 again. No timing is involved.
- **Passes unmutated:** `FR833-fix3-1-s1.log` (32/32).
- **M2** (`opts.wait === false` becomes `opts.wait !== true` in `db.ts`): L8c FAILS, "expected [ +0 ] to deeply equal
  [ 1000 ]"; it is the only failing test (1 failed, 31 passed). Log `FR833-fix3-2-M2.log`. Restored with
  `git checkout -- packages/library/src/index/db.ts`.
- **M1** (the line `db.pragma("busy_timeout = 0")` removed): L8c FAILS, "expected [ 1000, 1000 ] to deeply equal
  [ 1000, +0 ]"; L8, L8b and X1 fail too ("expected 1008 to be less than 200", same, "expected 1004.6... to be less than
  200"). Log `FR833-fix3-3-M1.log`. Restored the same way.

## S-2: done

The seam and the spy exist as the ruling describes: `rebuildSeams.renameFails` is called in `rebuild.ts` on the line
right after `oldFh = await openToOverwrite(dest)`, and the test file's `spy.opened` records each handle
`openForOverwrite` returns, with its path.

- **Test:** the existing `H4: the replaced index with a second name is not zeroed; the rebuild succeeds`, with added
  assertions.
- **What it asserts (added):** the seam `renameFails` (returning `false`, so the rename goes ahead) records, at the
  rename, how many handles `spy.opened` holds for `dbPath()` and how many of them are still open (`fh.fd !== -1`), and
  the backup's bytes, size and modification time. H4 asserts exactly one handle on the index was opened (the check is
  not empty), none is still open at the rename, and the backup's bytes, size and modification time at the rename equal
  those at `afterClose`. H4's earlier assertions are unchanged and follow.
- **Passes unmutated:** `FR833-fix3-4-s2.log` (32/32).
- **F14a** (`openToOverwrite` returns the handle without its `nlink === 1n` check, in `rebuild.ts`): H4 FAILS,
  "expected 1 to be +0" (the held-handle count, test line 734); the only failing test (1 failed, 31 passed). Log
  `FR833-fix3-5-F14a.log`. Restored with `git checkout -- packages/library/src/index/rebuild.ts`.

## Final runs (foreground, one file at a time, `nice -n 10`; nothing timed out, nothing rerun)

| File | Result | Duration | Slowest test | Log |
|---|---|---|---|---|
| src/index/fr833-index-log.test.ts | 32 passed / 0 failed | 20.5 s | L5, 3.2 s | `FR833-fix3-6-final-fr833.log` |
| src/index/destroyed-text-files.test.ts | 14 passed / 0 failed | 5.1 s | "the destruction's checkpoint is awaited ...", 1.3 s | `FR833-fix3-7-final-dtf.log` |
| src/index/destroyed-text.test.ts | 26 passed / 0 failed | 9.4 s | "busy throughout: the destruction succeeds without an error (three tries) ...", 3.1 s | `FR833-fix3-8-final-dt.log` |

Typecheck (`pnpm --filter @ao/library typecheck`): exit 0, log `FR833-fix3-typecheck.log`.

## Stopped or uncertain

Nothing was stopped. No command was refused. No scratch file was removed. Before the commit, `git diff --stat` showed only
the test file.

## `git status --short` after the commit

Empty.
