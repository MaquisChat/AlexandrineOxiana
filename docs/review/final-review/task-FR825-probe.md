# FR-825: probes of what lies unsealed while the worker works on an encrypted project's file, and what a lock does to it

Worktree: `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`. Branch: `fr-825-probe`, made from `r23-join` (a7bc58a). No product code was changed, nothing was pushed, and nothing under `docs/` was edited.

Commits:
- 72e70a9: engine probes.
- 0432cc3: service probes.
- 991bd4a: Bulk Import probe.

Each probe file was run alone twice with the brief's command. All passed both times: 4/4, 6/6 and 1/1. `tsc --noEmit` is clean for `@ao/library` and `@ao/library-service`.

**How faults are written.** The codebase has no `it.fails` and no earlier comment for a known fault. So each fault is written as an assertion of today's behaviour, with the comment `FR-825: this is the fault`.

**The worker stand-in.** Every probe uses an in-process HTTP stand-in for the worker, modelled on `worker-testing.ts` and the service's transcription test. It holds each job: it answers "running" until it is released, and "cancelled" once it is asked to cancel. When a job is submitted, it writes the job's outputs in the clear into the `out` folder it was given. The real Python worker was not started.

**How files are checked.** Every file under the library's folder is read, as in FR-821's sealed-capture test. A file is reported if it holds a marker from the input or from the output in the clear.

Probe files:
- E = `packages/library/src/fr825-worker-lock.probe.test.ts`
- S = `apps/library-service/src/fr825-service-lock.probe.test.ts`
- B = `packages/library/src/import/bulk/fr825-bulk-lock.probe.test.ts`

## Table

Path patterns are relative to the library folder. `<stored name>` is the stored original's file name without `.enc`, for example `2026-12-03 Unknown - talk.mp3.mp3`. The decrypted input is mode 0600. The `worker-<id>`, `in` and `out` folders are 0700. The output files' modes in the probes are the stand-in's own (Node's default), so the real worker's output modes were not seen. The `.tmp` folder itself has default permissions.

| Kind of job | Situation | Plain files found | How long they outlive the lock | Worker asked to cancel? | Test |
|---|---|---|---|---|---|
| Any job (`audio.transcribe`) | During the job, unlocked | `.tmp/worker-<id>/in/<name>` (0600); `.tmp/worker-<id>/out/transcript.vtt`, `out/segments.json` | No lock. Removed when the job ends (`finally`) | n/a | E: "1. during the job, unlocked …" |
| Job with a finish step (transcription) | Lock at the engine (`repo.lockProject` while `submit` polls) | the same three files | Until the worker ends the job by itself. `submit` does not end, and the poll loop goes on regardless of the lock. Then it throws ProjectLockedError, and a sealed cancelled-locked line is added to the locked project's `jobs/journal.jsonl` | No | E: "2a. a lock while submit polls (job with a finish step …)" |
| Job without a finish step (OCR, proxies) | Lock at the engine | `in/<name>`, `out/ocr.pdf`, `out/ocr.pdf.txt` | Until the job ends by itself. The job then finishes on its own copy of the key, publishes sealed outputs and adds a sealed `done` line to the locked project's journal | No | E: "2b. … WITHOUT a finish step …" |
| Single transcription started from a source | Lock at the service (`POST /projects/:id/lock`) | `in/<stored name>`, `out/segments.json`, `out/transcript.vtt` | Until the held job is released, so the whole job. Still plain three polls (about 0.6 s) after the answer. `forgetProject` drops what the service holds but does not abort `live.ac` | No | S: "3a. a single transcription started from a source …" |
| Transcription from the project's transcription list | Lock at the service | the same three files | Until the job ends by itself. `stopProject` aborts the loop's `cut`, which only ends the loop's wait for the job | No | S: "3b. a transcription from the project's transcription list …" |
| OCR of a scanned PDF (OCR queue) | Lock at the service | `in/<stored name>`, `out/ocr.pdf`, `out/ocr.pdf.txt` | Until the job ends by itself. Nothing in the lock reaches the queue, and `submit` gets no signal (`import/ocr.ts:244`) | No | S: "3c. OCR of a scanned PDF …" |
| Viewing copy of a photo (`image.proxy`) | Lock at the service | `in/<stored name>`, `out/proxy.jpg` | Until the job ends by itself (`import/proxies.ts:323`, no signal) | No | S: "3d. a viewing copy (image.proxy …)" |
| Viewing copy of a video (`video.proxy`) | Lock at the service | `in/<stored name>`, `out/proxy.mp4` | Until the job ends by itself | No | S: "3d. a viewing copy (video.proxy …)" |
| Link capture download (`capture.download`) | Lock at the service | `out/<id>.mp4`, `out/<id>.info.json` (the input is a URL, so nothing is decrypted) | Still there when the lock answers. Gone within about one poll (200 ms): `endCaptures` aborts the capture's signal, the client sends a cancel, and `finally` removes the folder | Yes, once | S: "3e. a link capture's download …" |
| Bulk Import of a ZIP | Lock during a run that has unpacked the archive | `.tmp/batch-<id>/zip-1/notes.pdf` | Still there when `lockProject` has returned. Removed only when the run itself ends (`cleanup`). In the probe the run is held at its first store, so this is as long as that hold. Without the hold, it is as long as the run takes to notice the lock | n/a | B: "5. the unpacked entry lies plain …" |
| Crash (the work folder copied aside mid-job) | Crash, project then locked | `.tmp/worker-<id>/in/…`, `out/…` | Until the next WRITABLE open, which removes it even while the project is locked. A read-only open (a second handle) leaves it | n/a | E: "4. a crash leftover …" |

## Which break R50 as I read it (something of a locked project readable on disk after the lock has answered), most serious first

All ten lock and crash rows leave plain content behind after the lock has answered.

1. **Transcriptions (single and from the list), with the engine lock under them.** The decrypted interview recording and the plain transcript stay readable for the whole remaining job, which can be tens of minutes. The worker is never asked to stop. This is the most sensitive content, and the time is unbounded.
   - Smallest mend: in the engine, so that every caller is covered. In `WorkerClient.runClaimed` (`packages/library/src/worker-client.ts:494`, where `lockedNow` is made), join the job's signal with `repo.lockStopOf(projectId)` when the project is encrypted. Alternatively, check `lockedNow()` in `poll` (`worker-client.ts:618`, beside the `job.signal?.aborted` check).
   - Then: send the cancel, record the job as cancelled-locked as `cancelForLock` does (`:677`), and let `finally` (`:608`) remove the folder.
   - For the folder to be gone by the time `lockProject` has returned, the plain `in`/`out` also has to be removed at the abort itself, without waiting for the worker's confirmation. A `lockPurges` hook (`repo/projects.ts:667`) would be the other place.
   - A narrower service-only mend would be to abort `l.ac` in `Transcriptions.drop` (`apps/library-service/src/transcriptions.ts:344`) with a lock reason. That reaches transcriptions only.
2. **OCR and viewing copies (image and video).** The source PDF, photo or video is plain, and so are the OCR text and the copy, until the job ends. The engine mend above covers these. Otherwise they need a signal at `import/ocr.ts:244` and `import/proxies.ts:323`, because `state.lockEncryptedNow` (`apps/library-service/src/state.ts:2885-2900`) never reaches these queues.
3. **Crash leftovers.** Plain until the next writable open. The project is locked from the restart on, and a read-only open never removes them (`repo/repo.ts:742`, read-only branch). The smallest mend, unbuilt: a sweep of stale `worker-*`/`batch-*` folders that does not depend on the open mode, such as at service start, which may write in `.tmp`. Or `WorkerClient.removeStaleTemp` (`worker-client.ts:843`) called at start even when the library is read-only.
4. **Bulk Import's `.tmp/batch-<id>/`.** It outlives the lock's answer until the run notices the lock and runs `cleanup` (`import/bulk/run.ts:1018`). Smallest mend: where the run takes its lock stop (`run.ts:1100`), register `lockStop.addEventListener("abort", () => this.cleanup())`, which removes the folder at the lock.
5. **Link capture download.** It outlives the lock's answer only until the next poll, about 200 ms, because the cancel is sent from the poll loop. The engine mend in item 1 (removing at the abort) also closes this.

**Not plain, but against "nothing may be written".** After the lock, the job still appends a line to the locked project's `jobs/journal.jsonl`: cancelled-locked for jobs with a finish step, `done` for OCR and proxies. A job without a finish step also publishes its outputs. All of this is sealed with the job's own copy of the key, as R142 intends, so nothing becomes readable. The writes are at `worker-client.ts:572/586` and `:592`.

## What I could not probe, and why

- **Link capture's own transcription step** (`capture/link-capture.ts:660` → `runTranscription` `:416`) and the CLI transcription (`:464`). By reading: `submit` gets no signal, so they should behave like row 3a. Probing them needs the whole capture pipeline to store the downloaded media first, and the stand-in would have to produce a capture result that pipeline accepts.
- **Profile capture's listing** (`capture/profile-capture.ts:994`). By reading, it passes the capture's signal and so should behave like 3e. Not run.
- **The real Python worker.** Not probed: its own scratch `.work-<job>` beside the output, its output file modes, and how fast it acts on a cancel.
- **Windows.** Modes and removal of folders that are in use.
- **The proxy check copy (FR-824 P4) during the window of the lock.** After the lock, `projectDataKey` refuses, so no check copy is made then. A lock that lands while the check copy exists was not staged.
- **How long Bulk Import's folder lives without the test's hold.** It depends on when the run next reaches a store or a read.
- **Memory and logs.** OCR's `meta.sidecarText`, the worker's stderr tail, and the service's logs.
