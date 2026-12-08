# Round 28, fr-831-856-bulk, fix 3: report

Branch `fr-831-856-bulk`, worktree `kg-1b`. Start head bc842e2 (clean). New head 08546a9 (one tests-only commit, not pushed).
It answers Part 2, S-1, of `task-R28-fix2-rulings.md`. No product file changed.

## The test

- **Name:** "D2b (R928 second look S-1, probe PR11). a lock while the unpacking is in flight: at the dry scan's end the
  empty file that already holds the place is left as it is, not held a second time, so no late write can land in it".
  It sits right after D2 in the describe "FR-831, Bulk Import's dry scan at a lock" of
  `packages/library/src/import/bulk/fr831-dry-lock.test.ts`.
- **What it asserts:** it is the probe PR11 as written (D2's set-up with P2's `afterRmSync` seam). The unpacking of
  b.zip is held at its room check; the project is locked and the place is the empty file. Then the seam is armed: if the
  held place is removed again, it makes `zip-9/notes.pdf` with the marker in that gap. After the dry scan answers with
  the locked refusal, the seam is disarmed and the test asserts: the seam never fired (`landed` is false), the place is
  still the empty file (held), and nothing plain lies in the library. When the unpacking is let go, the place is released
  (the release seam names it), nothing lies at the path and nothing plain remains.
- **Under mutation L6** (the dry scan's arm in `run.ts` calls `holdPlace(dir)` always, without looking whether a
  regular file is at the path): D2b FAILS by an assertion, `AssertionError: expected true to be false // Object.is
  equality` at `expect(landed).toBe(false)`. The other 17 tests pass. Log: `FR831-856-fix3-L6.log`.
  `run.ts` was then restored with `git checkout --`; `git diff --stat` showed only the test file.

## Q4b

Q4b MOVED, unchanged, to the end of the dry scan's describe. It uses only file-level helpers and hooks, so it was a
plain cut and paste: its text is byte for byte the same before and after, and no other line of the file was removed or
changed (checked by comparing the test's block and the sorted lines of both versions).

## Test results (scratch folder `r28full`)

- `src/import/bulk/fr831-dry-lock.test.ts`: 18 passed of 18, duration 4.07 s (tests 1.52 s); slowest test D1, 415 ms.
  Log `FR831-856-fix3-2.log` (the first green run after the edit is `FR831-856-fix3-1.log`, also 18 of 18).
- `src/import/bulk/fr825-bulk-lock.test.ts`: 6 passed of 6, duration 3.36 s (tests 1.02 s); slowest test "5. the
  batch's work folder, with the unpacked entry, is gone when the lock has answered", 462 ms. Log `FR831-856-fix3-3.log`.
- Typecheck of `@ao/library`: exit 0. Log `FR831-856-fix3-typecheck.log`.

No test failed by a time-out. Nothing was stopped and nothing is uncertain.

The helper script `FR831-856-fix3-edit.py` in the scratch folder made the edit; I left it there.

## git status --short

Empty after the commit.
