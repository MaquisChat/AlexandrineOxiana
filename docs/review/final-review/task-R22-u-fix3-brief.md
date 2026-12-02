# Round 22, task U — third fix round: the five screens that still show a locked project (FR-795, the screens; Ruling R802)

You are a FRESH implementer. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-2`, branch `r22-u-gone-screens`, head 3c3e97b. You touch ONLY `packages/ui/`.

## Read first, in this order
1. `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r22-common.md` (it sends you to `r21-common.md`), then `r21-795-common.md` ("How to work" binds you).
2. The plan `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-01-a-library-folder-that-is-gone.md`, section 7, ruling 28 ("`projectsLocked` is a lock, on every screen").
3. The report `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R22-u-report.md`, its last section "## Second fix round": the table of screens and NEEDS A RULING 1.
4. The code: `packages/ui/src/App.tsx` (how routes are chosen and where `SourceWaitNotice` sits), `packages/ui/src/api/sourceWait.ts` and `components/SourceWaitNotice.tsx` (the store that hears every frame), `packages/ui/src/api/library.ts` (the project list and its `encrypted` flag), the Reader route's end view for "locked" (`routes/reader.tsx`).

## The situation
When the library's folder has been gone for 10 minutes, the service wipes the keys of the encrypted projects and says so in a frame (`libraryFolder.projectsLocked`). Nothing a locked project decrypted may stay on a screen. The Library screen, the source detail, the Reader, Fieldwork, the Governance form, Watched folders and Find and acquire now follow this. **Five screens do not: the Transcript viewer, the Review queue, the Import wizard (its report and recent imports), the Audit log, and Capture.** They cannot ask whether their project is encrypted (every read is refused while the folder is gone), three have no event stream, and two have no lock view of their own.

## The coordinator's ruling — ONE gate at the app's shell, not five mends

Build one small component at the place where the app chooses the screen to show (not inside the five screens, and with NO new request anywhere: every existing test's request list stays as it is):

1. **What the app already knows about its projects.** A small in-memory record, in `packages/ui/src/api/`, of which projects are encrypted, filled from every answer of the project list that passes through the existing API functions (find them; fill the record there, with no new read). It holds project ids and the `encrypted` flag only, lives in the page's memory, and is emptied when the library closes or another library is opened.
2. **The gate.** While the notice's store says `projectsLocked` (and only then), when the screen being shown is one of those five, the gate shows a locked view IN PLACE of the screen — the screen is unmounted, so that nothing it held stays in the page — when:
   - the screen's project is known and encrypted; or
   - the screen's project is not known (its kind was never learned, or the screen's address does not name a project: find out for each of the five how the project is chosen, and say it in your report) and it is not the case that every project in the record is known to be plain.
   A screen whose project is known to be plain is NOT touched (a person typing in a plain project keeps their text: test this).
3. **The locked view** says what the Reader's "locked" end says today, in the same words, with the same way back to the Library screen (reuse that view or its text: a sentence lives once; add no new sentence). It takes the focus as that view does.
4. **When it lifts.** When the store no longer says `projectsLocked` (the library is open again, closed, or switched), the gate shows the screen again, freshly mounted; what each screen then does with a project that is still locked is what it does today, and is not yours to change.
5. **Tests**, each seen failing first: for each of the five screens — with an encrypted project, a `projectsLocked` frame replaces the screen by the locked view and nothing of the screen's content is left in the page (assert on text, on field values and on any media element); with a plain project, nothing changes and typed text stays; with an unknown project, the gate closes it; the frame arriving through `library.state` and through `source.wait`; the gate lifting. And one test that no request is made by the gate or the record.

**The limit:** about 120 changed product lines. If the app's shell cannot host such a gate that simply, or one of the five screens cannot be covered by it, build what is covered and put the rest under NEEDS A RULING with what you found.

## Accepted (say nothing more about them)
The Reader counts a project whose kind it never learned as encrypted. Outside this task and listed: the Audit log has no lock view for an ORDINARY lock, and Capture's own lock keeps its queue.

## Must not change
Every sentence; every existing test (name any you must change and why); the seven screens already mended.

## Report and final message
Append a section "## Third fix round" to `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R22-u-report.md`: what you built with file:line; for each of the five screens how its project is known; each test and that it failed first; NEEDS A RULING; the runs (every test file of the five screens, `App.test`, `SourceWaitNotice.test`, the typecheck). Final message at most 150 words.
