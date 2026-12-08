# FR-846 part A report

Branch `fr-846-row-words` in worktree fr-837, head 4a42077 -> 807b99f (one commit).

## What changed
- `packages/ui/src/screens/SourceDetail.tsx`: new `destroyedWords(asset)` (reads `status` and `destroyedAt` narrowly; returns `"{kind} · destroyed on {date}"` using `ACQUIRED_DATE`, or `"{kind} · destroyed"` when the date is missing/invalid; undefined for any other status). The Files line's muted span uses `destroyedWords(a) ?? <old text>`. Name still through `UserText`; `<AcquiredLine>` untouched.
- `packages/ui/src/screens/SourceDetail.test.tsx`: new describe "a destroyed file's line (FR-846 A)" with three tests; `cleanup` added to the testing-library import.

## Tests
1. destroyed line says "destroyed on Dec 7, 2026" (midday UTC), holds no "2 KB" and no "encrypted"; live line is exactly "live.pdf pdf · 1 KB".
2. no `destroyedAt` -> "talk.m4a audio · destroyed", not "destroyed on"; also an invalid date string gives the same.
3. a name with markup (`<b>x.m4a`) shows as characters; no `b` element.

## Before the change
Log `.../scratchpad/r28full/FR846A-2.log` (FR846A-1.log was the first run): tests 1 and 2 failed with
"expected 'talk.m4a audio · 2 KB · encrypted' to contain 'destroyed on '" and "... to contain 'destroyed'". Test 3 passed already (it guards the name handling).
FR846A-1.log: test 3 failed only because my first name `<b>x</b>.m4a` contains "/" and `baseName` splits on it; I changed the name to `<b>x.m4a`.

## After
FR846A-3.log: 1 file, 53 passed (53), duration 6.25s, slowest test file-level 4.0s total; no time-outs.
Typecheck (`pnpm run typecheck`, FR846A-tsc.log): exit 0. Lint: the package has no lint script, not run.

## Uncertain
- Test 3 uses a name without "/" because the screen shows only the base name.
- Files I created in the scratch folder were left in place (logs FR846A-1, -2, -3, -tsc).

## git status --short
(empty)
