# Round 22, task U — "a library folder that is gone": what the screens say and keep (FR-795; Ruling R796)

You are the implementer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-2`, branch `r22-u-gone-screens`, base `r22-gone` a9ebdbf. Another agent (task G) builds the service at the same time on its own branch: you touch ONLY `packages/ui/` (and nothing in `packages/shared/`: the view type and the constant you need are already there).

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r22-common.md`, then `r21-common.md` as it says, then `r21-795-common.md` (its "How to work" binds you; your report file is `task-R22-u-report.md`).
2. The plan `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-01-a-library-folder-that-is-gone.md`: section 2 ("What the person sees"), section 6, and **section 7 IN FULL (rulings 19, 20's I1, and 21 are yours)**.
3. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-T6-review.md` (I1; "Notes on T5"; the table of what a page can ask or hear) and `task-R21-T7-report.md`, `task-R21-T7-review.md`.
4. The code: `packages/ui/src/components/SourceWaitNotice.tsx` and its test, `packages/ui/src/api/sourceWait.ts`, `packages/ui/src/routes/library.tsx` and `library.test.tsx`, `packages/ui/src/screens/Reader.tsx` (and what it mounts: the document view, `AnnotationList`, the note editor), `packages/shared/src/api/sources.ts` (`LibraryFolderView`: `projectsKept`, `projectsLocked`; `GONE_KEYS_KEPT_MINUTES`).

## What to build (one commit per numbered point; tests first, each seen failing)

1. **S3 becomes S3a and S3b** (ruling 19, word for word; the number comes from `GONE_KEYS_KEPT_MINUTES`, never typed into the sentence):
   - with `projectsKept`: "The projects you had unlocked stay unlocked for 10 minutes. If the folder is not back by then, they are locked, and you will need their passphrases again. To lock them sooner, quit the app."
   - with `projectsLocked`: "The projects you had unlocked were locked, because the folder was gone for more than 10 minutes; you will need their passphrases again. If you were typing in one of them, copy your text somewhere else now: it cannot be saved here."
   - never both; the order of S1 to S5 stays as T7 built it, S3a or S3b where S3 was. A frame that changes `projectsKept` into `projectsLocked` changes the sentence in place; a screen reader hears the change once (keep T7's live region as it is; assert it).
   - T7's tests of S3 are changed to the two new sentences and NAMED in your report.
2. **A failed reopen shows "Library not found" on the Library screen too** (T6's review, I1, with its "smallest fix"): in `LibraryFlow` a `library.state` of `open: false` looks again (`GET /libraries`) instead of going straight to the chooser, so that `notFound` gives "Library not found" with "Wait for the drive", and a deliberate close still gives the chooser. Tests in `library.test.tsx`: both cases, and that the look happens once (no loop when the answer is "closed").
3. **The Reader keeps the document and the note while the folder is gone** (ruling 21). Today a page range that has not been fetched yet fails with 503 `LIBRARY_OFFLINE`, the Reader goes to its failure view, and the note editor is unmounted with the text in it (for a plain project too). Wanted:
   - while the notice's state says the library's folder is gone, a fetch that fails with `LIBRARY_OFFLINE` does NOT replace the reader by the failure view: the Reader stays mounted, what is already drawn stays, the note editor keeps its text and its focus;
   - a page that cannot be drawn shows the existing kind of placeholder for a page that is not ready, with nothing new to read unless there is no such placeholder — then one plain line: "This page cannot be shown until the library's folder is back." (report it word for word);
   - when the library is open again (the `library.state` after the adoption: same `libraryId`, read-write or read-only, no `libraryFolder`), the document is read again and shown at the page where the person was; the note's text is still in its editor and can be saved;
   - any other failure, and `LIBRARY_OFFLINE` when the folder is NOT said gone, behave exactly as today (test both).
   First find out, by reading and with a failing test, what really happens today on each path (the document's load, a later range, a page render, the annotations' own requests, the "A9" question that asks whether the project is still unlocked). If keeping the reader mounted needs more than about 150 changed lines of product code, build what is safe (the note's text must survive: that is the point), and put the rest under NEEDS A RULING with what you found.
4. **Report only, build nothing:** while the folder is gone and `projectsKept` is said, can the person lock a project from a screen (is the Lock control shown and enabled in a read-only, offline library)? Say what the screens do today, with file:line. The service will accept a lock while gone (task G).

## Must not change
- S1, S2, S4, S5, S6 and FR-786's L1 and L2, word for word; the order of the notices; round 20's notices.
- Colours from theme tokens only; outside text through `UserText`; accessible names; focus asserted through `document.activeElement`; a stale answer dropped.
- Run every test file that imports what you changed, and `lint:css` / `lint:colours` if you touched CSS.

## Report (`task-R22-u-report.md`) and final message
As `r21-common.md` says. Every sentence new or changed, word for word. Final message at most 150 words.
