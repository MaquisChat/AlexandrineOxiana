# Round 22, task U — second fix round, after the reviewer's second look (FR-795, the screens; Ruling R800)

You are a FRESH implementer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-2`, branch `r22-u-gone-screens`, head 6b7b782 (eleven commits on base a9ebdbf). You touch ONLY `packages/ui/`.

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r22-common.md` (it sends you to `r21-common.md`), then `r21-795-common.md` ("How to work" binds you).
2. The plan `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-01-a-library-folder-that-is-gone.md`, section 2 ("What the person sees") and section 7 in full.
3. `task-R22-u-brief.md`, `task-R22-u-fix-brief.md`, the report `task-R22-u-report.md` (with its "## Fix round") and **the review `task-R22-u-review.md`, above all its last section "## Second look"** (probes H and I tell you how to stand the two cases up).
4. The diff `git diff a9ebdbf..6b7b782`.

## The coordinator's rulings on the second look — one commit per point, tests first and each seen failing

1. **`projectsLocked` is a lock, on every screen** (the second look's SL-I2). When the time ran out the service has wiped the keys; nothing a locked project decrypted may stay on a screen or in the page's memory. Today the Library screen follows this (`markGoneLocked`, `forgetDecrypted`), and the Reader does not: its pages, the page text, the annotation list and an open note stay for as long as the folder stays gone, because its question "is the project still unlocked?" is refused while the folder is gone. Wanted: on a frame that says `projectsLocked`, the Reader of an ENCRYPTED project ends exactly as it ends for any lock ("Project locked": same view, same clearing, the unsaved note's text NOT kept — a locked project's text never stays). A Reader of a project that is not encrypted is untouched. The route keeps what it last learned about its project being encrypted (from its own question's last answer; if it never got an answer, find the safest thing the route can know and say what you chose). Then find EVERY other screen that can show a project's decrypted content while the folder is gone (a source's detail and edit form, the transcript viewer, fieldwork notes, the review queue, search results, anything else): for each, say whether it is unmounted or cleared when the Library screen marks the project locked, with file:line; mend each that is not, the same way; test each you mend.
2. **The sentences follow from point 1. Both fixed, word for word** (the number from `GONE_KEYS_KEPT_MINUTES`; curly quotes around the button's name as now):
   - **S3a:** "The projects you had unlocked stay unlocked for 10 minutes. If the folder is not back by then, they are locked and you will need their passphrases again. Text you are typing in them cannot be saved until the folder is back, and it is lost when they are locked: copy it somewhere else if the folder may be away for longer. To lock them sooner, use “Lock project” on the Library screen or quit the app."
   - **S3b:** "The projects you had unlocked were locked, because the folder was gone for more than 10 minutes; you will need their passphrases again."
3. **A refusal that arrives late does not end the document** (SL-I1). Two parts, both to be built:
   - only a `library.state` frame clears the route's `folderGone` (a `source.wait` frame with `libraryFolder: null` no longer does; a `source.wait` frame that says gone still sets it);
   - in `askOpen`, each request remembers whether the folder was said gone when it was SENT and which adoption was the last one then. A `LIBRARY_OFFLINE` refusal of a request that was sent while the folder was said gone, or before the latest adoption, is not a failure: if an adoption has arrived since it was sent, it is asked again at once, ONCE; otherwise it waits for the next adoption. No spin: a second refusal of the re-asked request waits (as the first fix round built).
   - With this, the wait is released by the gone-to-back change (an adoption), not by every `library.state` that has no `libraryFolder` (the second look's Minor 4): count only that change, and test that a state frame of a healthy library asks for nothing.
   Tests: probe I (gone, the null frame, then the late refusal → the reader stays and the range is asked again at the adoption); a refusal handled just AFTER the adoption's state for a request sent before it → asked again once, then handed over.
4. **The unsaved note in the failure view is harder to lose** (the second look's Minors 1 and 2): the sentence and the text come BEFORE "Open again" in reading and tab order; the text is kept until a document has actually opened again (an "Open again" that fails shows it again); if two note editors can be open at once (the page note's editor and a list entry's editor: find out and say), each changed draft is kept and shown, not only the last to report.

## Must not change
S1, S2, S4, S5, S6, FR-786's L1 and L2, the order of the notices, the sentence "The note you were writing was not saved. Copy it from here if you want to keep it."; every existing test except the S3a and S3b pins and any test that asserted the Reader STAYS after `projectsLocked` (name each).

## Report and final message
Append a section "## Second fix round" to `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R22-u-report.md`: per point what you built with file:line, each test and that it failed first, the table of screens for point 1, every sentence new or changed word for word, NEEDS A RULING, the runs. Final message at most 150 words.
