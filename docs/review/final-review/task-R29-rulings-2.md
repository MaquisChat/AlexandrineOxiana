# Round 29: the coordinator's second rulings (the open design questions, the stages, the press points)

Written by the coordinating agent on 9 December 2026 (UTC) after the ruling sheet `task-R29-ruling-sheet.md` (a fresh
read-only agent; code read at `r28-join` 183c299). They complete `task-R29-rulings.md` (the first rulings). "P4" =
`design-FR828P4.md`, "P0" = `design-FR828R882.md`, "J" = `design-FR828R882-judge.md`, all in
`docs/review/final-review/`. The owner's answers are in `docs/review/owner-answers-2026-12-08.md`.

## Part 1 — FR-828 point 4 (each transcription in a helper process of its own): questions a to h

- **a — settled by the owner: (a).** "Lock project" waits, at most 2 seconds, until the project's helpers have ended
  and its jobs have settled. This amends Ruling R386 (b) for the HTTP answer of the lock route only.
- **b — (a): the wait covers every job of the project that the engine runs**, not only transcriptions. One bound of
  2 seconds for all. A lock during a text-from-scan job with a worker that hangs answers at the bound; that is the
  owner's 2 seconds.
- **c — yes: the helper is killed at once** (SIGKILL; on a lock, a cancel, a destruction and a close). No grace. It
  holds nothing worth saving, and its working folder is the engine's to remove.
- **d — (a): the worker's old HTTP transcription path stays** and its removal is listed when stage 2 closes. The tests
  K22 and M18 pin that the service and the command line use the new path.
- **e — (a): every project**, encrypted or not. One path; a cancel and a destruction need the kill in a plain project
  too. The price is the model's load at every transcription; see PP3.
- **f — settled by the owner: one transcription at a time.** `TRANSCRIPTION_SLOTS = 1` is built INSIDE stage 2 (K18
  asserts 1; the mutation M17 becomes "two slots"); the design's stage 4 is dropped. A second transcription waits as
  queued, with the existing words.
- **g — (a): the cancel-after-done fix in the long-lived worker is not built here**; it is noted on FR-863.
- **h — (a), changed: the press points on a Mac run on the build runner, inside stage 1's smoke test, and the gate is
  the run's COLOUR.** The coordinator cannot read GitHub's pages and the owner is never asked to run a script. So the
  smoke test ASSERTS the STOP conditions (the Mac job goes red when one fails) and also writes one line into the run
  summary. See Part 4.

## Part 2 — FR-828 Part 0 (the lock's overwrite of a job's working copy): the merged open items

- **P0-1 — (a), the judge's form: ONE timer.** The zeroing of the held copies starts 2 seconds after the lock, with
  no "the writer has ended" hooks in `worker-client.ts`. The tests W4, W4c and the mutations M5, M7 of the design go.
  Price: a destruction just after a lock and an unlock waits up to 2 seconds more (owner's answer 1 covers it).
- **P0-2 — (a): Bulk Import's unpacked archive at a lock is NOT built here.** It gets a list entry (thousands of
  files, still being written). The plain removal stays.
- **P0-3 — the caps are 64 handles for one folder and 512 for the process**; the rest is unlinked plainly, largest
  first (F2, already taken). If the runner's line PP-B shows a limit of open files below 2,048, the process cap
  becomes a quarter of that limit; ruled then.
- **P0-4 — (a), in these words: "a copy the lock could not hold or could not zero does not stop a certificate".** It
  is counted and written to the app's log (no path, no name), the handle is closed, and a later destruction's
  certificate stands, as Ruling R928 Part 3 Q2 ruled for a folder left aside. It is a listed limit and the owner is
  told in plain words in the build's part of their document: in a rare case (more than 64 working files in one
  folder or 512 in all at one lock, or a disk error while zeroing) a working copy is deleted without being
  overwritten.
- **P0-5 — the owner settled the close (an external disk reads "in use" for those seconds). Ruled besides: a quit
  counts as a crash for what is left** (Part 0 point 4). The shell gives 5 seconds, the drain uses 2; blocks not yet
  zeroed at a quit stay un-overwritten. Listed with P0-4's limit.
- **P0-6 — settled by the owner:** the destruction's bound is 2 seconds, then it fails once with the existing
  sentence "Something went wrong. Nothing was changed by this request unless it says otherwise." Looked at again only
  if PP-D shows tens of seconds.
- **P0-7 — settled by the first rulings** (F1 with the try in flight in its own field; F7 too; own commit).
- **P0-8 — the destruction's wait is keyed by the project's id alone** (the judge's F3). `LeftAside` gets `projectId`.
- **Builder instructions, not questions:** the judge's F4 (one call that holds, removes and registers and never
  throws), F6 (the four test fixes), F9, F10, F11.

## Part 3 — FR-868 (a lock during the last removal of a working folder left in place)

- **Mend (1) of the entry is built, in stage S5, under the full process:** no recursive removal against a held
  place's own path. One helper removes what is inside the folder and then removes the folder itself with `rmdir`,
  which cannot remove the lock's empty file. It is used by `removeBounded` (`destroy-jobs.ts`) and by `shredPath`'s
  last removal (`fs/shred.ts`) for a held place, with a synchronous twin in `endAtLock` and in Part 0's new
  hold-and-remove call.
- **What the helper does at each answer of `rmdir`:** the path has become a file (the lock's place holder) or is
  gone: done, nothing touched. The folder is not empty (something wrote into it meanwhile): what is inside is removed
  again, within the bound the removal has today; after the bound the removal has failed, as a failed removal is
  treated today. It never falls back to a recursive removal of the path.
- **Tests first:** the second look's probes A2 and B1 as tests (after the removal has ended the place is the empty
  file and the name is still held); a unit test that the helper leaves a path that has become a file; W10 and W11
  also with a folder in place. Mutation: `rmdir` back to a recursive removal, at each place, each alone.
- Mend (2) (the lock's end waits) is not possible: the lock's end runs synchronously.

## Part 4 — the press points

- **PP4 (here): before stage 2 is built.** STOP stage 2 when a started child sees more than its three pipes.
- **PP2 (here): not a gate.** It needs a real speech model. The probe agent tries ONE download of the smallest model
  through the allowed network; when that is refused it is not tried another way, and PP2 is listed as not run.
- **PP1 (Mac): in stage 1's smoke test, as assertions.** Besides D.4.4 (a) to (c): (d) while a `--one-job` helper
  runs and is killed, the long-lived worker started by the same smoke test still answers `/health` (two copies of
  the packaged program at once: the only "two at once" left after ruling f). Red when: two copies cannot run at once;
  the helper's end after SIGKILL takes more than 2 seconds; the child of a killed parent is not gone within 3
  seconds. The numbers go into ONE line of the run summary ("one-job: … kill to exit max N ms; parent killed, child
  gone in N ms; worker still answering; load tiny N ms"). The design's 200 ms is recorded, not asserted.
- **The gate:** stage 2 is built and reviewed meanwhile, but NO build for the owner holds stage 2 before a Mac run of
  a build request that holds stage 1's smoke test is known green (told by the owner, Ruling R935).
- **PP3 (Mac): deferred.** The smoke line carries the load of `tiny` only. The warm spare (E4) stays a listed
  question; the owner's first transcription with their own model in a build that holds stage 2 shows the wait, and
  its card says what to expect.
- **Part 0's own:** PP-A's Linux half and PP-E run here with PP4; PP-A's APFS half and PP-B to PP-D are lines of the
  runner's summary when stage S4 is in a build; they change only the caps and the bound's second look.

## Part 5 — stages, branches, process, order

| Stage | What | Branch (from `r28-join` 183c299 unless said) | Process |
|---|---|---|---|
| S0 | PP4, PP2, PP-A (Linux), PP-E; a report | none (scratch scripts only) | a probe agent, read-only |
| S1 | P4 stage 1: `jobs.execute`, `one_job.py`, `entry.py`, the spec, README, the fake script, the smoke test with its assertions and summary line | `r29-s1-one-job` | FULL |
| S2 | P4 stage 2 with ONE slot | `r29-s2-own-process`, from S1's head | FULL; after PP4 |
| S3 | P4 stage 3: the lock route awaits `lockSettled` | `r29-s3-lock-waits`, from S2 | FULL |
| S4 | P0 stages 1 to 3 with the judge's changes | `r29-s4-held-copies`, from the join of S2 | FULL |
| S5 | P0 stages 4 and 5 and FR-868 | `r29-s5-in-place`, from S4 | FULL |
| H | FR-846 parts B and C (the hidden line), first rulings Part 1 | `fr-846-hide` | FULL |

- FULL process: built with tests first; a FRESH adversarial reviewer with mutations and probes; a FRESH fixer; a
  FRESH second look; after a product change that follows a second look the coordinator checks it himself (the
  owner's answer B).
- All agents are plain background subagents with a brief that stands alone (Ruling R931). At most three agents run
  tests at once; a whole verification runs alone.
- **Builds.** The first build request after S1 and H are closed holds S1 (an unused mode and its Mac smoke test) and
  H (the one change a person sees). Stages S2 to S5 go into the build after it, behind the gate of Part 4.
- **Words on a screen.** Neither design of point 4 and Part 0 adds or changes a sentence; every reviewer checks that
  no builder added one. H uses only the owner's words of 8 December: "Hide from this list", "1 destroyed file is not
  listed." (and its form for several), "List again". A further word needed anywhere: STOP and report.
- **What no longer fits the code** (section 6 of the ruling sheet) goes into each builder's brief: the lines are
  those of 183c299, not of the designs.
