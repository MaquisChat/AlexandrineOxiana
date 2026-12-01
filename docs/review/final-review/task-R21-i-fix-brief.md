# Round 21, batch I — fix round (Ruling R770)

You are a FRESH implementer taking over batch I after its review. The branch `r21-i-rules-details` (worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-8`, head 8149778) already holds the batch as built: FR-636 (the rules-file parser's notes reach the Governance screen as a code and a key, said in plain sentences) and FR-787 (a media file whose details could not be read says THAT, not "contains location data"). You mend what the review found; you rebuild nothing.

## Read first, in this order
1. The common brief: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` (it binds you: tests first and seen failing, single test files at `nice -n 10`, the trailers, nothing under `docs/`, the rule on refused commands).
2. The batch's brief: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-i-brief.md`.
3. The first implementer's report: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-i-report.md`.
4. **The review, in full:** `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-i-review.md` (one Important, seven Minors, and "The coordinator's points").
5. The diff so far: `git diff 7a7125e..8149778` in your worktree.

## The coordinator's rulings on the review
**Important (FR-636) — the sentence is false when a profile is selected.** The unknown-exception sentence becomes, word for word: "An exception in this project's rules file names a rule the app does not know. The app does not use it: it waives nothing, and every rule applies as if the exception were not there. The exception is at: {key}." Add the reviewer's case as a test in core (a profile selected, an exception naming a misspelt rule: the profile's value applies), so that the sentence is pinned to what the engine does.

**FR-787's other refusal — mend as the review's point (2) describes.** `packages/library/src/repo/mutate.ts` about :378 (`enforceConditions`, called once about :433): pass it whether the file's details could not be read (`req.store?.locationUnread === true`), and add beside `LOCATION_NEEDS_ENCRYPTION` in core's `engine.ts` a second sentence, word for word: "This file's details could not be read, so it is treated as if it had a location, and this project hides locations, so such a file can only be stored in an encrypted project." The DECISION does not change: same refusal, same audit shape, only the words and the reason's code tell the two cases apart. Tests: an unread file and a located file in a project with `atRest: optional` and coarsen, and with strip; and the case the review names (`atRest: required` in a project that is not encrypted): each gets its own sentence; the audit's deny reasons match; the raw error text of the failed read is nowhere.

**Minor 6 — the unread note must not promise what may not happen.** For a file whose details could not be read, the note becomes, word for word: "This file's details could not be read, so the app treats it as if it contained location data. It was stored as this project's rules allow; the app will try to make its viewing copy, with the location coarsened or removed, once the media helper is available." The note for a file that truly HAS location data is unchanged. Change and NAME the tests that pinned the first wording.

**Minor 1 and 2 — mend together:** the service caps `notes` as it caps `warnings` (the same bound), and "and N more." lives ONCE, in `@ao/shared`, used by the service and the screen.
**Minor 3 — mend:** the Governance screen keeps only note elements whose `code` and `key` are strings (a `null` element or a missing key from a malformed or newer answer shows nothing and takes nothing down). Test with `[null, {}, { code: "x" }, { code: "legal-basis-old-name", key: 5 }]` beside one good note.
**Minor 4 — add the test:** one bulk import that MERGES a photo into an existing source, and one that UPDATES, with the exif reader failing: the new reason and note.
**Minor 5 — mend the test's name or the test** (`bulk.test.ts` about :879) so that it does what it says.
**Minor 7 — `ProxyQueue.pendingNote`** (`packages/library/src/import/proxies.ts` about :209): if a search and the typechecks of every package prove it has no caller, remove it; otherwise leave it and say who calls it.

**NOT yours (listed by the coordinator):** the project export's "N files with a location were left out…" also counts files whose details could not be read; FR-692 (no approver field exists: a task of its own).

## Runs and report
Run alone every test file of the code you touch and the files that import it, and the typechecks of `@ao/core`, `@ao/shared`, `@ao/library`, `@ao/library-service`, `@ao/ui`. (`server.test.ts` in this worktree has two citation-style tests that fail for want of an installed styles file: name them, and do not count them against your change.) One commit per finding mended. Append a section "Fix round (R770)" to `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-i-report.md`: per finding what changed with file:line, each test and that it failed first, every sentence a researcher sees that is new or changed (word for word), existing tests changed and why, the runs.
Final message to the coordinator, at most 150 words, exactly one: status, head commit, tests added, anything refused or left, the runs in one line.
