# Round 21, batch D — fix round (Ruling R781)

You are a FRESH implementer taking over batch D after its review. The branch `r21-d-bulk` (worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-3b`, head 439554c) already holds the batch as built: bulk import and Zotero import — FR-654 (M1, M2, M3, M4), FR-658, FR-660, FR-693, FR-701 (ii)–(iv), and a mend outside its brief (the run no longer removes its work folder before storing the group in hand). The review found no Critical and no Important fault; you add the tests it found missing, close two small gaps, and give the person the button a sentence already promises. You rebuild nothing.

## Read first, in this order
1. The common brief: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` (it binds you: tests first and seen failing, single test files at `nice -n 10`, the trailers, nothing under `docs/`, the rule on refused commands).
2. The batch's brief: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-d-brief.md`.
3. The first implementer's report: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-d-report.md`.
4. **The review, in full:** `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-d-review.md` (Minors 1–7, its table of the ways a run ends, and its line about "Resume").
5. The diff so far: `git diff 7a7125e..439554c` in your worktree.

## The coordinator's rulings on the review
**Minor 1 — add the test** of the work-folder mend on the R721 cancel path (the reviewer's probe: cancel from `freeSpace` on the last attachment's folder; every stored source has its asset). It must fail with the old ordering: prove it by putting the old ordering back, then restore (if a permission check refuses a command for that, do not try another way: say so and show it by reading).

**Minor 2 — two tests and one mend.** FR-701 (iv): a test each for the two stop paths that survived mutation in `zotero-web.ts` (a stated length above the free room less the margin; a full disk while the file is written). And the fourth path is closed: when unpacking a compressed file fails for a full disk (about :658–660), the error is let through so that the batch stops — an item is never brought in without its file for want of room. Test it.

**Minor 3 — pin the margin:** one case with a non-zero margin, where the free room is at least the declared size but below the declared size plus the margin: refused.

**Minor 4 — "once" is asserted:** the test named "…is tried once in that run" asserts what it gathers, and a case is added where `skip(key)` is asked twice in one run (a listing that starts again): the item is tried once.

**Minor 5 — test the fail-closed path** of FR-660: the rules file made unreadable between two items: the second makes no title search.

**The button the sentence promises — mend.** M2 and FR-701 (iv) stop a batch as `failed` with the existing sentence "The import stopped because the disk is full. Free some space, then resume the import.", and the engine and the service can resume such a batch (the tests prove it) — but the import's run screen offers "Resume" only for `paused` and `interrupted` (`packages/ui/src/screens/import/StepRun.tsx` about :76 and :203), and the report step offers none. Ruling: wherever the person sees a batch that stopped as `failed`, the existing "Resume" (the same button, the same request, the same words) is offered too. Find where a `failed` batch lands (the run step, the report step, the list of batches) and offer it there; a double click sends one request; after the resume the screen follows the batch as it does after a pause. Tests on the screen (the button is there for `failed`, absent for a finished batch; one request) and, if none exists, one on the service that a `failed` batch can be resumed. If a `failed` batch cannot safely be resumed for some OTHER kind of failure (say which, with file:line), offer the button only for the kinds that can, and say so.

**Minor 7 — the sync says what happened.** Since FR-701 (iv), a Zotero sync with too little room ends "Something went wrong during the sync." (`zotero-sync.ts` about :557, reason `error`). It says instead, word for word: "The sync stopped because the disk is full. Free some space, then sync again." Find how the sync's reasons become sentences and add this one in that form (a reason of its own if that is how the others are told apart). If that needs more than a few lines in the sync's own code and its screen, build nothing and put it under NEEDS A RULING. Test: a sync with too little room ends with that sentence and brings no item in without its file; a sync that fails for another cause keeps the general sentence.

**Minor 6 — NOT yours** (a failed container line that stays listed as failed when its retry succeeds: listed as a follow-up).

## Not yours
The BibTeX readers and the agreement rule (batch C, already joined), the service's log lines (batch F), the folder notice and the watch in `apps/library-service/src/state.ts` (another piece of this round), the engine's roll-back (batch A).

## Runs and report
Run alone every test file of the code you touch and the files that import it (`bulk.test.ts`, `disk-full.test.ts`, `zotero-web.test.ts`, the `*abandon*` files under `import/bulk/`, the sync's tests, `ImportWizard.test.tsx` and the import screens' tests, the service's import and sync route tests), and the typechecks of the packages touched. One commit per point. Append a section "Fix round (R781)" to `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-d-report.md`: per point what changed with file:line, each test and that it failed first (or, for a test of existing behaviour, the mutation that fails it), every sentence a researcher sees that is new (word for word), where "Resume" is now offered, the runs.
Final message to the coordinator, at most 150 words, exactly one: status, head commit, tests added, where Resume is offered, anything refused or left, the runs in one line.
