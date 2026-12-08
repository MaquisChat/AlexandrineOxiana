# Round 28: four small mends, lighter process (briefs for the builders and their reviewers)

You have none of the earlier context; this paper is complete for your part. Read "Common" and then ONLY the
section of your branch.

## Common

**The project.** "amanuensis": a local-first research workbench for social scientists (a desktop app; one
researcher on their own computer; projects can be encrypted and locked; raw data can be destroyed). pnpm 10
monorepo, Node 22, TypeScript strict, ESM, Vitest. `packages/library` is the engine, `packages/ui` the screens
(React), `apps/library-service` the local service the screens talk to, `apps/browser-extension` the extension.
The fault list is `/home/user/AlexandrineOxiana/docs/review/final-review/final-review-list.md`: one long line
per entry, beginning `**FR-nnn — `; read your entries to their END (later dated sentences override earlier ones).

**Where you work.** Only in the worktree named in your section (a git worktree on a branch that starts at the
code of build 27, commit 4a42077; dependencies are installed; do not install, do not rebuild). Use absolute
paths or `git -C`; never `cd` into another folder without returning in the same command.

**Binding rules.**
- Tests first: write the failing test, run it and SEE it fail for the right reason, then the mend, then see it pass.
- No sentence, label or word that a person sees may be added or changed. You may only change WHEN existing
  words show. If you believe a mend cannot be done without new words, stop that item and report it.
- UI: colours from theme tokens only; user and source text only through `UserText`; never `innerHTML`.
- Every library mutation stays governed, audited and crash-safe through the transaction marker; you add none.
- Test runs: in the FOREGROUND only; one vitest command at a time, single test files, with `nice -n 10`, each run
  under ten minutes and the tool call's own time-out raised to match; never `--testTimeout` or any other
  time-out flag (the package's own time-outs are the acceptance bar); output into a log file under
  `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/` (make the
  folder; file names begin with your branch name); nothing is piped into `rev` or `head`.
  Form: `cd <worktree>/<package> && nice -n 10 npx vitest run <test file> > <log> 2>&1; cd /home/user/AlexandrineOxiana`.
- Before you finish: the type check of every package you touched (`npx tsc --noEmit -p <package>` in the
  worktree, or the package's own `typecheck` script if it has one), and every test file that imports a file you
  changed (find them with grep), one at a time. If you changed a file under `packages/ui/src/screens`, run every
  test file in that screen's folder that names the screen.
- Never `git stash`. Never push. Commit on your branch only, small commits, each message ending with exactly
  these two trailer lines (the first names the co-author as given to you by the one who started you; if none
  was given, leave that line out):
  `Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS`
  No model name anywhere else: not in code, comments, tests or commit text.
- A command that a permission check refuses is NOT tried again in another spelling or with another tool: report it.
- In the shared scratch folder remove only files you created yourself, by exact name, never with a wildcard; if
  a removal is refused, leave the file.
- No person's name and no e-mail address in any file (the repository is public).
- Keep each mend as small as the entry asks. No refactoring, no renaming, no "while I am here".

**Report (short, no file dumps):** per item: what changed (file and function), the test's name and that you saw
it red before and green after, the commit; the type check and the other test files you ran with their counts and
each file's slowest test; anything you did not do and why; anything uncertain.

---

## Branch `r28-jobs-line` — worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-832`

**Entries:** FR-852 (its points 2 and 5 only) and FR-847 (its point 4 only).

**What a person meets today.** The Library screen shows a line "Transcribing recordings n/100" with a bar while
a transcription runs. That line is built only from `job.progress` events that arrive while the screen is open
(`packages/ui/src/screens/Library.tsx`, about lines 134 to 144 and 457 to 471). So (a) when a person comes back
to the Library screen while a transcription runs, the line is missing until the next progress event; with a
speech model whose number does not move for a while it stays missing; (b) after "Lock project" the line of the
locked project's transcription stays for up to about three seconds beside the locked box, because nothing tells
the screen that the lock stopped it.

**The mend.** The service tells the screen which TRANSCRIPTIONS are running or waiting, per project, and the
screen reads that (1) when it opens, (2) right after a lock of a project succeeds, and (3) when its event stream
reconnects; it then seeds or prunes its jobs list from the answer: a transcription the service lists and the
screen does not show is added (with the progress the service knows, or none); a transcription line of a project
that the service no longer lists is removed. Events go on updating the list as today.
- Look first at what exists: `apps/library-service/src/routes/jobs.ts` (GET /jobs lists failures and imports),
  `apps/library-service/src/transcriptions.ts`, and how the Transcript screen learns that a run is in progress
  (it already asks the service for a source's running transcription). Reuse an existing read if one gives what
  is needed; add a field or a small route only if none does. Say in your report which you chose and why.
- HARD BOUND: only transcriptions. The screen has labels for text recognition and viewing copies
  (`JOB_LABELS` in `Library.tsx`) that have never been shown to anyone; your change must not make them appear.
  Write a test that a running text recognition or viewing copy reported or not by the service does NOT add a line.
- A locked project: the service must not list a transcription of a locked project as running (the lock stops
  it), and the answer must not reveal anything of a locked project beyond what the screen already shows.
  Check what the route may say about a locked project by reading how other routes treat one; write a test.
- No timer that polls. Three reads: open, after a lock, on reconnect.
**Tests first:** a service test for the read (running, waiting, none, a locked project, only transcriptions); UI
tests in the Library screen's tests: the line shows on open when the service lists a run and no event has come;
the line goes at once after a successful lock; an event still updates the number; a listed OCR or viewing-copy
job adds no line.

---

## Branch `r28-transcript-start` — worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-834`

**Entry:** FR-862.

**What a person meets today.** `packages/ui/src/screens/TranscriptViewer.tsx`: the screen asks the service for
the installed tools as it opens. Until the answer is there, the "Speech model" list stands on "medium" with no
"(not installed)" marks and the button "Re-transcribe" can be pressed. If "medium" is not installed, a press in
that moment is refused by the service and the screen shows the existing red line "The speech model “medium” is
not installed on this computer, so nothing was transcribed with it. Install it from the Optional tools screen.";
that line stays when the list then moves to an installed model.

**Rules that bind (earlier rulings; do not change them).** The list's value is
`chosenModel ?? runModel ?? endedModel ?? startingModel(installedModels)`: a model the person picked by hand
wins; else the model of a run in progress; else the model of the run that just ended; else the start value:
"medium" if it is installed or if it is NOT KNOWN which models are installed, otherwise the most accurate
installed model. "Not known" must stay the answer when the read of the tools FAILED: then the list shows
"medium", unmarked, and the button works as today.

**The mend, two parts.**
1. While the FIRST read of the installed tools is still under way (neither answered nor failed), "Re-transcribe"
   is disabled. As soon as it has answered or failed, the button is as today. Use the button's existing disabled
   look; add no words, no spinner text, no tooltip. A run in progress, "Stop transcribing" and everything else
   are untouched. Find how the screen already knows "loading / loaded / failed" for the tools read; if it does
   not keep that apart, add the smallest state that does.
2. The red "… is not installed on this computer …" line is cleared when the list's shown model changes to a
   model that is installed (by the tools answer arriving or by the person's pick). It must NOT be cleared in any
   other case (it stays while the shown model is still the one the line speaks of).
**Tests first** (in the Transcript screen's test files; look at the existing tests of the model list for how the
tools read is held back and released): the button is disabled while the tools read is pending and enabled after
it answers; enabled after it FAILS, with "medium" shown; with the read held, no request to start a transcription
can be sent by a click; a refusal line for "medium" goes when the list moves to "tiny"; the line stays when the
list does not move. Then run every test file of the Transcript screen.

---

## Branch `r28-small-engine` — worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-833`

Four small, separate mends; one commit each; if one turns out larger than its sketch, stop THAT one and report.

**(a) FR-838 points 1 and 3.** Read the entry. `packages/library/src/worker-client.ts`, `resumePending` (about
lines 495 to 521) and `storedInput` / `assetOf` (about 1103 to 1126): at the next start, a waiting text-
recognition or viewing-copy record whose input file was DESTROYED is recorded as failed (`INPUT_NOT_FOUND`), or,
if the record names its input only by a path (no input asset), is sent to the worker and fails there. A
destroyed file is not a failure: end such a record quietly as cancelled (`cancelPendingJob`), telling nothing,
as the transcription case already does (look how FR-834 did it for transcriptions). Cover BOTH kinds of record:
one linked to an asset whose status is destroyed, and one that names only a path whose asset is destroyed (find
the asset by that path; if no asset can be found for the path, behave as today). Point 3:
`packages/library/src/transcription-jobs.ts` about line 107 calls `cancelPendingJob(repo, rec.projectId, rec.id)`
without the index, so the index's jobs row stays "queued"; pass the index (the caller in
`apps/library-service/src/transcriptions.ts`, about line 194, must hand it in). Tests first: one per kind of
record (asset-linked, path-only) asserting the record ends cancelled, no failure is recorded and nothing is sent
to the worker; one asserting the jobs row is no longer queued after the rerun's cancel. A record whose input
still exists must behave exactly as today (assert it).

**(b) FR-836.** `packages/library/src/capture/html-strip.mjs`, `stripHtml` (about lines 983 to 995): a page whose
HTML holds lone surrogates (for example two lone low surrogates in a row inside an attribute value) makes the
cleaner fail, and the saved page keeps only its screenshot. Replace lone surrogates by U+FFFD at the start of
`stripHtml`, as the title already does (find that place and use the same means; `String.prototype.toWellFormed`
exists in Node 22). Tests first in `html-strip.test.ts`: "\uDC00\uDC00" inside an attribute; a lone high
surrogate at the end of the text; a well-formed page with real emoji (surrogate PAIRS) comes out byte for byte
as before.

**(c) FR-832, the failures list only** (the last sentence of the entry). `packages/library/src/import/ocr.ts`,
`failures()` (about lines 128 to 140) lists every waiting entry marked failed. An entry whose original was
destroyed (by an earlier build, before destructions cleared such entries) stays listed until "Retry" is pressed.
Leave such entries out of `failures()`; do not change the stored data in this function. Tests first: a failed
entry of a destroyed original is not listed; a failed entry of a live original still is; the count the screen
shows follows.

**(d) FR-835.** `apps/library-service/src/routes/sources.ts` (about lines 183 to 205) calls
`search(s.index.db, …)` unguarded; in the few milliseconds while a rebuilt index is put in place
(`packages/library/src/index/rebuild.ts` about 342 to 356: the handle is closed, then reopened) the search
throws and the person sees an error once. Make the route answer in that moment exactly as it answers DURING a
rebuild (find that existing answer; note that `findIndexState` in `apps/library-service/src/state.ts` about
2005 to 2010 says "needs-rebuild", not "rebuilding", when the connection is closed, so test `s.index.isOpen` or
the rebuild-in-progress state itself). No new words: the existing "rebuilding" answer only. Tests first: a route
test with the index handle closed and a rebuild in progress gets the rebuilding answer, not a 500; with the
index open the search answers as before; with the index closed and NO rebuild in progress the answer is as today.

---

## Branch `r28-small-screens` — worktree `/home/user/AlexandrineOxiana/.claude/worktrees/fr-837`

Two small, separate mends; one commit each.

**(a) FR-847 point 1.** `packages/ui/src/screens/import/shared.tsx`, `errorText` (about lines 49 to 76): for the
error code `POLICY_DENIED` the screen joins its own lead "The project's rules do not allow this." with the
service's message "This project's rules do not allow that." and the reason in brackets, so a person reads the
rules sentence twice: “The project's rules do not allow this. This project's rules do not allow that. (Record a
legal basis for identifiable data before storing it)”. For `POLICY_DENIED` only, show the service's message and
its reason WITHOUT the screen's own lead: “This project's rules do not allow that. (Record a legal basis for
identifiable data before storing it)”. If the service gave no message, the lead shows as today. Every other
error code is untouched. Tests first: the exact text for a POLICY_DENIED with a reason, with no reason, with no
message; one other code unchanged. Find every test that pins the doubled sentence (grep the UI tests and
`/home/user/AlexandrineOxiana/.claude/worktrees/fr-837/e2e` for "do not allow this. This") and update only the
expected text there; list each in your report.

**(b) FR-847 point 3.** `apps/browser-extension/src/background.ts`, `errorText` (about lines 99 to 103) returns
only the message of a refused capture, so the popup says “This project's rules do not allow that.” and does not
name what is missing; the same file's other path (about line 205, for a capture that was waiting) already
appends the service's reason in brackets. Make `errorText` do the same for an error that carries a reason, in
exactly the form the other path uses (same brackets, same spacing; share the small helper if there is one).
Tests first in the extension's tests: a refusal with a reason reads “This project's rules do not allow that.
(<reason>)”; a refusal without a reason reads as today; an error that is not from the service reads as today.
Find tests that pin the old text and update only the expected text; list each.
