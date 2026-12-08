# Rulings for the work of build 27 (the coordinator's; they bind the builders and the reviewers)

Base for every branch: `r26-join` at commit 85f70f9. Ledger: Rulings R917 and R918 (8 December 2026).

## FR-848 (FULL process) — design `design-FR848.md` is accepted as written, with these answers
- I.1: (a). A raw file whose unlink fails may outlive a destruction until the capture ends, then until the next open. Accepted; named in the closing note. No new sentence, no zeroing in place.
- I.2: (a). `done()` is not changed.
- I.3: (a). The plain raw output in an encrypted project's `worker-<id>/out/` is added to FR-826's list by the coordinator; not built here.
- I.4: (a). The list entry is corrected by the coordinator.
- I.5: (a). FULL process.
- I.6: (a). Unlisted `.part`, `.ytdl`, `.temp`, `.tmp` leftovers are left to `done()`. No walk of the folder.
- Branch `fr-848-capture-raw`, worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-834`.

## FR-849 (FULL process) — design `design-FR849.md` is accepted as written, with these answers
- 1: (a). The test M2, which pins the gap, is inverted (the design's T5).
- 2: (a). FR-850 is NOT built. Its list entry is widened by the coordinator.
- 3: (a). Listed as FR-854 (a destroyed file still counts in the batch's own duplicate map). Not built here.
- 4: (a). The residuals left plain are listed as FR-855. Not built here: no count of destructions, no overwriting cleanup.
- 5: (a). The lexical filter (the path lies inside the work folder by its spelling, before any system call) is also applied in FR-837's `dropStored`. One line; a test pins that no system call is made on a person's file there.
- 6: (a). The lost group is listed as FR-856. No per-item catch here.
- 7: (a). The tests go into new `describe` blocks of `packages/library/src/import/bulk/fr837-bulk-copies.test.ts`.
- 8: (a). FULL process.
- Branch `fr-849-bulk-copies`, worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-833`.

## FR-851 (FULL process) — design `design-FR851.md` is accepted as written, with these answers
- Q1: (a). On Windows the inode alone is compared; elsewhere device and inode.
- Q2: (a). The destruction's stray trash copies are built here (the identity found is handed to `shredPath`; the design's test NF9).
- Q3: (a). `O_NOFOLLOW_ANY` for the middle of the path is listed as FR-857. Not built.
- Q4: (a). Node's recursive removals are listed as FR-858 (every caller named). Not replaced here.
- Q5: (a). A hard link to a person's file renamed in stays as Ruling R906 point 6 decided; the papers say that the compare only defers this case to the next pass. Files with more than one link are NOT refused.
- Q6: (a). `shredPath` goes on stopping at its first failure; the trigger is added to the gap listed by Ruling R896 point 5.
- Q7: (a). FULL process. **The press point for the builder and for every reviewer: a file that was NOT swapped must never be refused.** A false mismatch makes every destruction on that disk fail. The identity compare must hold on APFS, HFS+, exFAT and a network share as far as this machine can show it (here: the Linux file systems at hand, and a reasoned argument from Node's and libuv's documented behaviour for the others; say plainly what could not be tried). If the builder finds any doubt that `lstat` and `fstat` agree on device and inode for an unswapped regular file on a system the Mac app can meet, they STOP and report instead of shipping the compare.
- Branch `fr-851-overwrite-guard`, worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`.

## Two screen faults from the rehearsal of build 26 (lighter process)
Evidence: `rehearsal-b26.md` (sections 1 and 7), screenshots in the scratchpad folder `rehearsal-b26/` (`B-r2-B7-07b-clicked-240s.png`, `B-r2-B7-07c-close-and-title.png`, `B-B3-10-reopened-running.png`, `B-B3-11-after-run-not-picked.png`, `B-B6-05b-locked.png`).
- **FR-853 (built):** on the Library screen, when the panel of a source is open and the person clicks that source's title again, the panel shows nothing new (44 clicks over four minutes left "Text recognition of … has not run yet." standing after the reading had finished; "Close" and a new click showed the new file). **Ruled:** a click on the title of the source whose panel is open reads that source again and the panel shows the fresh state. No timer, no reading by itself. What the person has typed in an open "Edit details" form must not be lost by this: if the form is open, the click does nothing new (as today). No new sentence.
- **FR-852 point 1 (built):** on the Transcript screen, the "Speech model" list follows a running or waiting transcription (Ruling R908); when that run ends the list jumps back to "medium". **Ruled:** when a run the list was following ends, the list stays on that run's model until the person picks another or the screen is left. The order is then: the person's pick; a running or waiting run's model; the model of the run that last ended while this screen was open; the starting model as R908 rules it.
- **FR-852 point 2 (built only if simple):** right after "Lock project" the Library screen's header may go on showing "Transcribing recordings 5/100" for up to 3 seconds beside the locked box. **Ruled:** after a lock succeeds the screen reads that activity line again at once. If reading it at once would still show the line (because the service still counts the job for a moment), build nothing for this point and say so.
- **FR-852 point 3 (NOT built; it needs a new sentence):** after "Save changes" a typed, unsaved time zone looks the same as a saved one.
- The whole `@ao/ui` test folder is run once before the branch is handed over (Ruling R914 point 2).
- Branch `r27-screens`, worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-832`.
