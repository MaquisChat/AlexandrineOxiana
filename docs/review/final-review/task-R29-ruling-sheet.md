# Round 29 ruling sheet: FR-828 point 4, Part 0 and FR-868

Written 9 December 2026 for the coordinator. Read only; nothing run. Code checked in the worktree `kg-join` at 183c299
(`r28-join`); line numbers are of 183c299. "P4" = `design-FR828P4.md`, "P0" = `design-FR828R882.md`, "J" =
`design-FR828R882-judge.md`, all in `docs/review/final-review/`.

## 1. Point 4: questions a to h

**a. Does "Lock project" wait for the helper's end?** Today the lock answers at once and the work stops a moment
later. Waiting (at most 2 s) until the project's helpers have exited and its jobs settled makes "nothing works on the
recording" true at the answer. Choices: (a) wait (stage 3); (b) no. **Owner: settled, (a).** P4, A, B: (a). Recommend
(a), with a ruling amending R386 (b) for the HTTP answer only. Cost: ~15 lines plus K21, K21b, K21c, e2e. Unchecked by
all: the screen during a 2 s answer. Where: P4 K.a, D.2 step 5, D.5.4.

**b. What the wait covers.** Only transcription helpers, or every job of the project the engine runs (OCR, viewing
copies, downloads, still in the long-lived worker). An OCR job reading a decrypted scan is the same risk. Choices: (a)
every job; (b) transcriptions only. Owner: not settled (asked about transcriptions; same 2 s). P4: (a). Recommend (a):
the same lines, one bound. Cost: a lock during OCR with a hung worker answers at 2 s. Where: P4 K.b, D.5.2.

**c. Kill at once, no grace.** Whether lock, cancel, destruction and close kill the helper outright (SIGKILL) or first
ask it to stop. It holds nothing worth saving. Choices: yes; a grace. Owner: nothing. P4 and B: yes. Recommend yes; no
cost (K3, M3). Where: P4 K.c, D.5.1 `kill()`.

**d. The worker's old HTTP transcription path.** The app stops using it, but existing tests pin it. Choices: (a) keep
it, list its removal (E6); (b) remove now. Owner: nothing. P4 and B: (a). Recommend (a). Cost: two paths until E6; K22
and M18 pin that the service and the command line use the new one. Where: P4 K.d, E6, G.5.

**e. Which projects.** Every transcription in its own helper, or encrypted projects only. A cancel and a destruction
need the kill in plain projects too. Choices: (a) all; (b) encrypted. Owner: nothing. P4 and B: (a). Recommend (a): one
path. Cost: the per-run model load (PP3) for plain projects too. Where: P4 K.e, K19.

**f. Helpers at once.** Each helper loads its own model. Choices: (a) 2 (today); (b) 1. **Owner: settled, "one at a
time".** P4: (a) until the owner answered, then stage 4. Recommend `TRANSCRIPTION_SLOTS = 1` inside stage 2 and drop
stage 4 (K18 asserts 1; M17 becomes "two slots"). A second transcription waits as "queued" with existing words. Where:
P4 K.f, D.5.1, I.

**g. Design A's cancel-after-done fix in the worker** (FR825P4 B6). No transcription uses that path after this.
Choices: (a) list with FR-863; (b) build here. P4: (a); A: (b). Recommend (a): it concerns OCR and viewing copies; no
cost beyond today's. Where: P4 K.g, E9.

**h. Who runs PP1 and PP3 on a Mac.** The coordinator cannot read GitHub run pages now, and the Mac run of build 27
(run 39) was red. Choices: (a) the build runner; (b) the owner with written steps. Owner: nothing. P4: (a). Recommend
(a): stage 1's own smoke test does PP1 (P4 D.4.4 a to c) on the runner and writes ONE line into the run summary that
`desktop-macos.yml` already writes (:321-330); the owner pastes it. Never ask the owner to run a script. Cost: a few
lines in `smoke_test.py` and the summary step. Where: P4 K.h, F, I.

**Count:** 2 settled (a, f), 6 open (b, c, d, e, g, h). The owner's third answer confirms P4 D.3 as written ("The
transcription could not be finished, and nothing was saved. Try again.").

## 2. Part 0: P0 a to g and J a to f, merged

**P0-1 = P0 a = J a. When the zeroing starts.** The lock opens the copy's files, removes their names, and zeros them
after answering. P0 starts when the writer has ended (three hooks in `worker-client.ts`), at the latest 2 s after the
lock; J (F5): the hooks never stop zeroing under a live writer, they only save up to 2 s. Choices: (a) one timer at
lock + 2 s; (b) the hooks; (c) at once. Owner: answer 1 makes 2 s more acceptable. P0: (b); J: (a). Recommend (a):
three fewer edits in the riskiest file; W4, W4c, M5, M7 go. Cost: a destruction just after lock and unlock waits up to
2 s more. Where: P0 K.a, C.0, C.3; J F5.

**P0-2 = P0 b. Bulk Import's unpacked archive at a lock.** (a) a new list entry; (b) here, under the caps. P0, J: (a).
Recommend (a): thousands of files, still being written (R852 7). Cost: a plain unlink stays. Where: P0 K.b, H7.

**P0-3 = P0 c + J f. The caps.** At most 64 handles per folder and 512 per process; the rest unlinked plainly. J f (in
which order) is **settled by F2** (largest first). Numbers: open. P0 and J: 64/512; J: the per-folder cap optional.
Recommend 64/512, changed only if PP-B reads a limit below 2 048. Where: P0 K.c, C.2; J F2.

**P0-4 = P0 d = J c (F8). A copy not zeroed, and the certificate.** Copies beyond the cap or whose zeroing fails are
not overwritten; Part 0 point 3 says no certificate while a copy is known un-overwritten. Choices: (a) count, close, the
certificate stands (as R928 Part 3 Q2); (b) retry; (c) refuse destructions meanwhile. P0 and J: (a), ruled explicitly.
Recommend (a), in words: "a copy the lock could not hold or zero does not stop the certificate". Cost: the certificate
overstates in those rare cases, as today. Where: P0 K.d; J F8.

**P0-5 = P0 e + J d. Close and quit while zeroing runs.** **P0 e settled by owner answer 2** (an external disk "in use"
for those seconds): (a), the zeroing goes on after the close's 2 s wait. Open: J d, rule that a quit counts as a crash for
what is left (Part 0 point 4 names a crash only). Recommend yes: the shell gives 5 s, the drain uses 2. Cost: blocks
left unzeroed after a quit. Where: P0 K.e, C.2 `drain`; J 7.d.

**P0-6 = P0 f. The destruction's bound.** **Settled by owner answer 1:** 2 s; the destruction fails once with
"Something went wrong. Nothing was changed by this request unless it says otherwise." and works a moment later.
Revisit only if PP-D shows tens of seconds. Where: P0 K.f, C.4.

**P0-7 = P0 g = J e. The set-aside listener (C.5.2).** **Settled by the first rulings (F1 taken):** (a), with the try
in flight kept in its own field; take F7 too. Cost about 50 lines, own commit. Where: P0 K.g, C.5.2; J F1, F7.

**P0-8 = J b (F3). Key of the destruction's wait.** By project id alone, or root and project id. A moved library or a
differently spelled root escapes the second. Owner: nothing. J: project id. Recommend project id; the retry owner's
`LeftAside` needs `projectId` (C.5.1 adds it). Where: J F3, 7.b; P0 C.2.

Not questions: take J's F4 (one never-throwing hold-remove-register call), F6 (four test fixes), F9, F10, F11 as builder
instructions. **Count:** P0 a to g: 3 settled (e, f, g), 4 open (a, b, c numbers, d); J a to f: 2 settled (e, f), 4 open
(a, b, c, d). Merged: 6 open items (P0-1, -2, -3, -4, -5's quit, -8).

## 3. FR-868 inside Part 0

The entry names two mends: (1) no recursive removal against a held place's own path (remove what is inside, then
`rmdir` the path, which cannot remove the lock's empty file); (2) the lock's end waits for a removal under way. **(1)
fits:** `endAtLock` (and P0's C.5.1, C.5.2) runs synchronously inside `lockProject` and cannot await; P4's route waits
for runs, not for the retry owner. The removals that can be under way on an in-place folder's own path are
`removeBounded` (`destroy-jobs.ts:405-413`, used by `giveUp` and `endAtClose`: L-1) and `shredPath`'s final unchecked
`fsp.rm(path, { recursive: true, force: true })` (`fs/shred.ts:223`, a retry's try: L-2). Mend: one helper (children
removed, then `rmdir`), used by both for a held place, and its synchronous twin in `endAtLock` (:428) and in P0's new
hold-and-remove call. Tests: the second look's probes A2 (lock just after the close's removal began) and B1 (lock during
a retry's last removal) as tests: once the removal has ended, the place is the empty file and `heldTemp` holds the name;
a unit test that the helper leaves a path that has become a file; W10 and W11 also with a folder in place. Mutation:
`rmdir` back to a recursive `rm`, in each place. About 25 product and 150 test lines, in S5. (Bulk Import mended the
same class the other way: 432ecab puts the empty file back.)

## 4. Press points

**PP1 (Mac).** Two packaged workers at once; SIGKILL one during `model.transcribe`; time to `exit`; the other still
answers; step 0: OCR ran `ao-worker -m ocrmypdf`. Two at once impossible: STOP the design. Exit 0.2 to 2 s: build and
record. Above 2 s: STOP. Smallest form: stage 1's smoke test (D.4.4 a to c, the runner's cached `tiny` model is enough
for kill timing) adds one summary line, e.g. "one-job: two at once ok; kill to exit max N ms; parent killed, child gone
in N ms; OCR child ok". Building can start: stage 1 is where it runs; stage 2 may be built and reviewed, but no build for
the owner holds stage 2 before that line is read. Needs a Mac run that reaches the smoke step.

**PP2 (here).** Close the helper's input at each stage and time the exit, with a control that holds the interpreter
lock. A long hold changes nothing in the lock path; it bounds the service-crash row and is listed. Not a gate. Here: the venv has `faster_whisper`, `av`,
`ctranslate2`, `onnxruntime`; no model is cached and the download host was not tried; with `tiny` or `small` about 1 to
2 hours.

**PP3 (Mac).** Load times of `small`, `medium`, `large-v3`; peak memory. `medium` above 15 s: the warm spare (E4) becomes
a question before stage 2 ships. The memory branch is moot (one at a time). The runner caches only `tiny`; `medium` is a
1.5 GB download per run. Smallest form: a "load small N s" line in the same summary, or defer to a later session.
Nothing but E4 waits for it.

**PP4 (here).** A `node -e` script holding the index's SQLite database and a file open spawns Python listing
`/proc/self/fd`: only 0, 1, 2. More: STOP stage 2. About 15 to 30 minutes; run before stage 2.

Part 0's own: PP-A's Linux half and PP-E run here; PP-A's APFS half and PP-B to PP-D need the runner (summary lines)
and change only the caps and the bound's revisit.

## 5. Proposed stages (each one branch, its own review)

| Stage | What | Size (product / tests) | Process |
|---|---|---|---|
| S0 | PP4, PP2, PP-A Linux, PP-E here; a report | none | — |
| S1 | P4 stage 1: `jobs.execute`, `one_job.py`, `entry.py`, fake script, smoke test with the summary line | ~220 / ~350 | FULL (it will hold the decrypted recording and its texts), short |
| S2 | P4 stage 2 with 1 slot: `job-process.ts`, `runOwnProcess`, kills, exit tail, `settledFor`, wiring | ~450 / ~1 250 | FULL; after PP4; no owner build before the PP1 line |
| S3 | P4 stage 3: the route awaits `lockSettled` | ~15 / ~250 | FULL (the lock); may run beside S4 |
| S4 | P0 stages 1 to 3 with J's changes (one timer, project key, F2, F4, F6) | ~180 / ~700 | FULL; after S2 joined |
| S5 | P0 stages 4 and 5 (`endAtLock`, set-aside listener with F1, F7) and FR-868 | ~100 / ~400 | FULL; after S4 |

**Words on a screen.** Neither design adds or changes a sentence, so nothing must go to the owner first, provided a
reviewer checks no builder added one. Existing sentences meet new situations, each already accepted by the owner:
from S2, "The transcription could not be finished, and nothing was saved. Try again." (`transcriptions.ts:50`, a helper
that ends by itself), "The transcription was stopped before it finished. Nothing was saved." (:45, a cancel), "The
project was locked before the transcription could finish, so nothing was saved. It runs again when the project is
unlocked." (:46), and "Stopping the transcription… The media helper is asked to stop; nothing of this run is saved."
(`packages/ui/src/screens/TranscriptViewer.tsx:1020`); from S3 the lock's answer may take up to 2 s; from S4 "Something
went wrong. Nothing was changed by this request unless it says otherwise." (`errors.ts:250`) after a lock, an unlock and
a destruction within seconds. The owner's note on decision 38 (a warning that a copy is held) would be a new sentence;
not part of these stages.

## 6. What no longer fits the code at 183c299

1. **`worker-client.ts` lines moved** (both designs cite 4a42077): `onLock` :705-710, `onDestroy` :715-722, the post
   and poll :756-800, "from :777" is now :801-862, `finally` :881-909, `tail` :1005, `endForLock` :1064, `close()`
   :371-376, `run` :578, `startWorker` :1608. Same shapes.
2. **The texts in the answer (round 28) are in.** `inMemory` is decided at :656; `returnText: true` is added at :761 INSIDE
   the HTTP send, so `runOwnProcess` must take `params` from a line moved above the branch; `takeTexts(state, inMemory)`
   (:808) takes a `WorkerJobState`, so the `done` frame must be wrapped as `{ status: "done", result }`; the guard at :816
   and `sealTexts` (:838) then apply unchanged. The worker returns `texts` at `transcribe.py:260-266`; `get` still forgets
   a finished job (`jobs.py:230-237`, FR-863).
3. **`state.ts` `workerClientFor` (:133)** takes `(Client, worker, repo, index)`, not a provider. P4 D.5.3's
   "`provider.jobProcess`" must go through `WorkerProvider` and `defaultWorkerProvider`'s `clientFor` (:138-150). The lock
   route is unchanged (`routes/projects.ts:179-191`, `void` at :188).
4. **`destroy-jobs.ts` holds the merged retry owner** (ee66614): `endJobsOn` :491-515 (P4 cites :219-243); `endAtLock`
   :419-437 now guards on `e.settled` (9abbff1; P0 read 2f9b255); new `moveOut` (:333-357), `inPlace` and `finish`
   (:273-290), `settle` puts the empty file back in place (:478); `LeftAside` has no `projectId`; `destroyAside` still
   clears `j.aside` first (:210-213), so F1 holds.
5. **The index log (FR-833) is in the base:** `openForOverwriteSync` `fs/shred.ts:112-140`, `overwriteDetachedSync`
   :146-157, flags :35, `sameFile` :58, used by `index/db.ts:234, 268`. J's corrected numbers now match.
6. **`retention.ts`:** `endJobsOn` is called at :454 inside `attemptOnce` (:410), the change at :456, the loop at
   :498-504 (a plain error goes through, as J said); P0 C.4's wait goes after :454.
7. **Bulk Import's lock handling:** `cleanupAtLock` is :1037-1043 (P0 cites :1029-1035); the dry scan and a run's last
   removal now hold the place too (3725833, 432ecab, bf60a2d).
8. **Small:** `entry.py` already calls `freeze_support()` (harmless); `transcribe.run` :187, `_run` :286.

Not checked: `service.rs`, the worker's life line, `ao-worker.spec`, the link capture's callers, the e2e fixtures, the
screen during a slow lock answer.
