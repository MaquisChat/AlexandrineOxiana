# u17 — FR-891: a file the lock's removal left is no longer counted as "deleted without overwriting"

Chain Q, step u17. Worktree `/home/user/wt/n-q`. Branch `wip/fr891-hold-tree`, to start at `wip/fr886-sparse-zeroing`
(24dc99675).

STATE FOUND BY THE PLANNER (30 December 2026 UTC): the branch `wip/fr891-hold-tree` does NOT exist yet. The worktree is
on `wip/fr886-sparse-zeroing` at 24dc99675, clean. The builder's first step: `git -C /home/user/wt/n-q switch -c
wip/fr891-hold-tree` (check first that HEAD is 24dc99675 and the tree is clean; if not, an earlier attempt was cut:
read it as a stranger's work). All line numbers below were read in `/home/user/wt/n-q` at 24dc99675. The task text's
line numbers come from another worktree (`rv9660`) and are a few lines off; the ones here decide.

## Records read

- List entry: `/home/user/wt/work/docs/review/final-review/final-review-list.md:1100` (FR-891; "Not built").
- The finding: `/home/user/wt/work/docs/review/final-review/task-R29-S5-second-look.md:108-120` (S5L-F7) and
  `:290-299` (probes S5L-5a, a removal that fails part-way through a mock, and S5L-5b, a file made immutable).
- Rulings: `/home/user/wt/work/docs/handoff/LEDGER.md:4104`, `:4111` (accepted, listed as FR-891, log line belongs to
  closed stage S4), `LEDGER-INDEX.md:909` (R984). `task-R29-S5-pass2-brief.md:26` forbade touching
  `lock-overwrites.ts` in THAT pass only; this step is the listed repair.
- Open-items table: `/home/user/wt/work/docs/review/open-items-2026-12-25.md:93` (owner decision needed: no).

## What is wrong (confirmed by reading; not run by the planner)

The log line (one sentence, numbers only, to the service's standard error = the app's log file; no screen shows it):
`packages/library/src/lock-overwrites.ts:108`
"A lock deleted ${plain} working files of a job without overwriting them, and ${failed} overwrites of working files failed (FR-828)."

1. `packages/library/src/fs/shred.ts:179-228` `holdTreeForOverwriteSync` counts in `plain`, BEFORE anything is
   removed: every regular file not held (`:213-214`: refused by the guarded open, or over the cap), every folder too
   deep to walk (`:196-199`), and, when the walk itself fails, every file (`:226`). It returns only the number.
2. `packages/library/src/lock-overwrites.ts:133-169` `holdRemoveAndOwn` takes that number (`:141`), runs `remove()`
   inside a `try` that swallows a failure (`:149-153`), and reports the number unchanged (`:155` when nothing is held;
   else through `own` at `:164` and `fill`'s `report(e.plain, e.failed)` at `:222`). It never looks at the paths again.
   The comment at `:152` ("what keeps a name is never written … counted at the zeroing") is true only of HELD files
   (their descriptors answer link count above 0 at the fill, `shred.ts:290`, and are counted as `failed`). A file that
   was NOT held and keeps its name is counted as "deleted" although it is still there.
3. Callers. `packages/library/src/destroy-jobs.ts:364` (`asideAtLock`) and `:590` (`endAtLock`) pass a removal that
   throws when it fails (`rmSync(..., { recursive, force })`). `packages/library/src/worker-client.ts:928` passes
   `holdPlace(tmp)`, which SWALLOWS a failed removal (`packages/library/src/tmp-registry.ts:66-82`): so "the removal
   did not throw" does not mean the names went. The repair must look, not trust the throw.
4. Twice: when the lock's removal of a folder left in place fails, the destruction's try rejects, its owner holds the
   same folder again in `endAtLock` (`destroy-jobs.ts:575-606`), and that hold counts the same not-held file again.

How a person meets it: only by reading the app's log after a lock that could not remove a working folder (a file the
system refuses to remove: immutable, or a folder the user's other program made unwritable). The log then says, once or
twice, that a file was deleted without overwriting, while the file is still named in its place. Nothing else is wrong:
the other files are zeroed, nothing stays held (S5L-F7).

## The smallest sound repair

The hold returns WHAT it did not hold (path and identity); after `remove()`, an item that is still there under its
name, the same file, is taken out of `plain`. No word of the sentence changes.

a. `shred.ts`, `holdTreeForOverwriteSync`: the result gains one field (suggested name `notHeld`): one item
   `{ path, dev, ino, dir }`-like for every unit counted in `plain` (so `notHeld.length === plain` always; make that
   an invariant and test it): a file not held (identity from the walk's own `lstat` at `:186`, which is already
   `bigint`; keep it in `files`), a too-deep folder (its own `lstat`), and in the catch at `:218-227` every file plus
   what was counted before. Windows (`:180`): empty. Still never throws.
   This changes the return shape. Three existing assertions compare the whole object and must be EXTENDED (made
   stricter, not looser) with the new field: `packages/library/src/fs/fr828-held-copies.test.ts:261`
   (`{ fds: [], plain: 2 }` → the two paths too), `:346` and `:361` (`notHeld: []`). List them in your report. If you
   would rather not touch them, a second exported function with the richer answer, the old one calling it, is equally
   acceptable; say which you chose and why.
b. `shred.ts`, a small synchronous helper that never throws (suggested `stillNamedSync(root, notHeld): number`): how
   many of the items are still there. An item counts as still there ONLY when `lstatSync` (bigint, `throwIfNoEntry:
   false`) ANSWERS, the answer is of the same kind (a regular file for a file, a folder for the too-deep folder) and
   `sameFile` (`shred.ts:63`) says it is the same one. Anything else (absent; `lstat` throws: measured on Node 22.24,
   a path below an empty file throws ENOTDIR even with `throwIfNoEntry: false`; another file under the name) is NOT
   taken out: the count stays as it was before this repair. Reason: the sentence says "deleted"; take a file out only
   when it is positively seen, the same file, at its place.
   Cost inside the lock (the call is synchronous in `lockProject`): with an empty list do nothing. Otherwise ONE
   `lstat` of the root first: when the root is absent, or is no longer a folder (the lock's empty file from
   `holdPlace`), nothing under it can be named, so only an item whose path IS the root is looked at. Only when the
   root is still a folder (a removal that failed) each item is looked at. So the ordinary lock pays one `lstat`.
c. `lock-overwrites.ts`, `holdRemoveAndOwn`: keep the list beside `plain` (assign it at `:140-141`, before the seam
   call at `:143`, so that a throwing `onHold` keeps it); after the `try { remove() }` at `:149-153` and before
   `:154`, inside its own `try/catch` (the function NEVER throws; on a throw `plain` stays): `plain = max(0, plain -
   stillNamed)`. Everything after (`report(plain, 0)`, `own(fds, plain, …)`, the catch at `:165-168`) uses the new
   number. No other change to `own`, `fill`, `drain`, `overwritesSettled`, the caps, the timer, `report`.
d. Comments (not shown to anyone): correct the header of `lock-overwrites.ts` (`:8-13`), `Entry.plain` (`:51`), the
   comment at `:152`, the doc of `holdRemoveAndOwn` (`:127-132`) and of `holdTreeForOverwriteSync`
   (`shred.ts:167-178`): a copy that was not held and that the removal LEFT under its name is not counted at all
   (FR-891); a held one that keeps its name is counted as a failed overwrite, as before. No model name anywhere.

No change in `destroy-jobs.ts`, `worker-client.ts`, `tmp-registry.ts`.

What this does to the double count: the left file drops out of BOTH holds. The line itself can still be written by
each hold for other, true reasons (a held file that kept its name at the bound is one "failed overwrite" per hold):
that is existing behaviour, not this entry's, and stays.

## Tests first (RED before the product change; keep the red log)

In `packages/library/src/fr828-lock-overwrite.test.ts` (direct calls of `holdRemoveAndOwn`; helpers `folder`,
`removal`, `meta`, `lines`, `readFd`, `zeros` at `:107-121`, `:33-60`). A REAL refusal of the guarded open needs no
seam: give the file a second name with `linkSync` to a path in `scratch` outside the work folder (link count 2,
`shred.ts:134`), as test B1 does (`fs/fr828-held-copies.test.ts:264`).
1. RED: folder `f-0`, `f-1`; `f-0` has a second name; the removal unlinks `f-1` only and then throws (a removal that
   fails part-way, as probe S5L-5a). After `overwritesSettled`: `lines` is `[]` (today: one line counting 1); `f-0`
   is still there with its content; `f-1`'s descriptor reads zeros; `heldCount()` and `entryCount()` are 0.
2. RED: the same folder held TWICE with a removal that fails both times (the owner's second hold): `lines` is `[]`
   (today two lines of 1).
3. RED: a removal that does not throw but leaves the file (as `holdPlace` can): cap 0 (`lockOverwriteSeams.
   capPerFolder = 0`), two files, a removal that removes one and returns: exactly one line, counting 1 (today 2).
   This also covers "over the cap", not only "refused".
4. GREEN before and after (guards against over-repair): (i) the same refused file with a removal that works: one line
   counting 1, the full sentence compared by `toEqual`; (ii) the removal takes the folder away and puts ANOTHER file
   under the refused file's path (and (ii-b) an empty file at the root, as `holdPlace` does): still counted 1;
   (iii) the existing test at `:194-209` ("the removal throws … counted as not zeroed", two HELD files, a line with 2)
   stays as it is.
5. In `fs/fr828-held-copies.test.ts`: `notHeld` names exactly the files not held and `notHeld.length === plain` for:
   the cap (`:237`), a second name (`:264`), the seam refusal (`:305`), the too-deep folder (`:330`), Windows (`:349`);
   and the helper alone: gone, same file, another file under the name, a root that is now a file (no throw), an
   `lstat` that throws.
6. Through the real callers, in `packages/library/src/fr828-lock-aside.test.ts`: a NEW test beside "(iii)"
   (`:1526-1561`; do not change that test), the same staging (`refuseFirstAlways`, `inPlace`, `hooks.rmSyncFails`
   once for `place`, `holdFolderCheck`), with `lockOverwriteSeams.log` collecting: after the settle exactly ONE line,
   `"A lock deleted 1 working files of a job without overwriting them, and 0 overwrites of working files failed
   (FR-828)."` (today two such lines: the first hold's removal failed and its refused file was still there; the
   second hold's removal took it). If the first hold's own entry writes a further line for a true reason (a held file
   still named at its bound), say what you saw and pin what is true; do not bend the test to a wish.
Neighbours that must stay green UNCHANGED: `fr828-lock-aside.test.ts` test "(ii)" (`:1495-1524`, one line of 1) and
`fr834-destroy-ends-jobs.test.ts` "10a-link" (`:767-815`, one line of 1: a file with a second name whose name in the
folder really went is still counted), `fr886-default-free-space.test.ts`, `fr828-fill-syncs-and-closes-once.test.ts`,
`fs/fr886-second-look.test.ts`, `fr828-own-process.test.ts`, `fr837-working-copies.test.ts`.

Do NOT use `chattr +i` (the tests run as root here, an immutable file left behind cannot be cleaned by the next
agent, and `chmod` refuses nothing to root). The staged removals above are the test.

Planted faults after green (restore each, `git diff` clean of it): the subtraction removed; the identity comparison
removed (any file under the name counts as left); an `lstat` that throws counted as left; the root short-cut wrong
way round (items never looked at when the root is still a folder); the list not carried when `onHold` throws; in the
hold, an over-the-cap file left out of the list. Each must be caught by an assertion, not by a time-out.

Measure once and record (no test needed): a folder of 20 000 small files, cap 64, a removal that fails at once —
the extra time of the second look inside the call (the walk's own cost is noted at `shred.ts:174-175`).

Runs: only through `/home/user/bin/aotest`, named files, detached and polled; typecheck outside it. Logs
`/tmp/claude-0/s/034442023933/scratchpad/batch88/u17-*.log`.

## What must not change

- The sentence at `lock-overwrites.ts:108`, where it goes (standard error; the seam under NODE_ENV "test"), that it is
  ONE line with numbers only and no path, name or project id (test P0-4 at `fr828-lock-overwrite.test.ts:229`). The
  new list of paths stays in memory inside the call; it is never logged, stored in the `Entry`, or returned further.
- `holdRemoveAndOwn` never throws and stays synchronous; the names still go whatever happens to the hold; nothing a
  lock, `processesEnded`, `settledFor` or the close waits for is added; caps, bound, the one timer, the drain.
- Which files are opened, zeroed, removed: unchanged. This is accounting only.
- No word on any screen or in any error shown to a person; nothing under `apps/` or `packages/ui`; no new dependency;
  no new product seam (the tests need none).

## Left out, and why (to state in the record)

- The entry wants the file "counted as LEFT, once". A third number or a second sentence in the log line is a new
  word in a line a person can read in the log; no owner approval is quoted, so it is NOT built. After this repair the
  log says nothing about a file the removal left (in the real case of S5L-5b: no line at all for it). The entry
  stays open for that half; propose a follow-up number for "the log names a left file" needing the owner's words.
- A HELD file that keeps its name is still counted as a failed overwrite by each hold (twice after a second hold).
  True each time, existing, not this entry.
- Two counts the list cannot follow, both unreachable outside tests: `plain += fds.length` at
  `lock-overwrites.ts:145` (only the test seam `onHold` can throw there) and `report(plain + fds.length, 0)` at
  `:167` (`own` failing). Left as they are.
- The second look is not bounded in the number of items when a removal failed with many files over the cap (same
  nature as the walk's own listed limit). Measured, recorded, not built.
- macOS and Windows: not run (Windows holds nothing, so nothing changes there).
- The records under `/home/user/wt/work/docs` are read only for this step; the coordinator writes the list entry.
