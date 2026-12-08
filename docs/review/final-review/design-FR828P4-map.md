# FR-828 point 4: facts for the designers (each transcription in a process of its own)

Written 8 December 2026. Read only. Base: worktree `.claude/worktrees/kg-join`, branch `r27-join`, commit 4a42077.
Every path below is relative to that worktree unless a branch is named. Line numbers are those of 4a42077, except in
section 6, where they are those of the named branch's commit. Nothing was run except `grep`, `sed`, `git log/show/diff`.

The task: the owner said yes to "run each transcription in its own process so that a lock stops it at once" (FR-828
point 4). It goes with what stays of point 1 (a lock-cut transcription runs again only at the next start when the worker
never confirms the stop; `task-R28-rulings.md` Part 0 says point 4 settles it: "ending the process IS the
confirmation") and with Part 0's rule for a job's working copy (the lock answers with no plain copy reachable by a name;
it may finish OVERWRITING after it answered, through a handle opened before the name was removed; a destruction waits
for those overwrites).

---

## 1. A transcription today, end to end

### 1.1 The parts

- **Service, the screen's door.** `apps/library-service/src/routes/transcription.ts`:
  - `POST /projects/:id/sources/:sid/transcribe` (:49-74): `reserve` the source synchronously (:60); refuse when
    the journal still has a pending record, a lock-cut one included (:63-64, busy, 409); `state.workerClient()` (:65,
    503 when the helper cannot run); model installed? (:66, `requireModel` :37-47); `transcriptions.start` (:67).
  - `GET .../transcription` (:76-83): the live job, else the journal's newest record (:29-34); refused while locked (:81).
  - `POST .../transcriptions/:jobId/cancel` (:85-110).
- **Service, the live view.** `apps/library-service/src/transcriptions.ts`, class `Transcriptions` (:98-489):
  `start` (:155-182) builds the job (`transcriptionJob`) and runs `client.submit` as registered work `transcription`
  (:171-181); progress (:368-380) is published as `job.progress` events at most once per whole percent; `failed`
  (:411-442) maps errors to the stored sentences (:44-45). `rerun` (:189-221) is the same for a pending job at
  launch or unlock. `forgetProject` (:331-333) at a lock.
- **Engine, the job.** `packages/library/src/transcription-jobs.ts`: `transcriptionJob` (:47-83): input = the
  recording's stored file (:70), `inputEncrypted` (:71), output = `<library>/.tmp/worker-<id>/transcript` (:41, :74),
  params `{model, language?}` (:36-38), `finish` = `storeTranscript` (:78-81). `transcriptionRerun` (:92-126).
  Other callers of the same worker job: a link capture's own step (`packages/library/src/capture/link-capture.ts:417-441`,
  no `finish`; the capture stores after `submit` returns, :437) and `transcribeSource` (`link-capture.ts:458`, the
  command line).
- **Engine, the worker client.** `packages/library/src/worker-client.ts`, `WorkerClient.run` (:561-589) and
  `runClaimed` (:591-874); `poll` (:880-921); `request` (:923-949); `endForLock` (:1028-1049); the tail (:969-1021).
- **Engine, the store.** `packages/library/src/transcript-store.ts:25-66`: both files as derived assets of kind
  `transcript` in ONE governed change (`repo.addDerivedAssets`, :64).
- **Engine, the journal.** `packages/library/src/job-journal.ts`: `<Project>/jobs/journal.jsonl` (:2, :33), sealed in
  an encrypted project; statuses `queued | running | done | failed | cancelled` (:40); `UNFINISHED` (:42);
  `LOCKED_CODE = "PROJECT_LOCKED"` (:44). The one writer is `WorkerClient.transition` (`worker-client.ts:1194`).
  The worker itself keeps NO journal: its jobs live in memory only (`services/media-worker/ao_worker/jobs.py:1-4`).
- **The Python worker.** `services/media-worker/ao_worker/`:
  - `__main__.py`: token on standard input (:124-137); the END of standard input stops it, as SIGTERM does
    (:153-163); prints `AO_WORKER_READY port=<n>` (:165); on the way out `manager.shutdown()` (:169).
  - `app.py`: a `ThreadingHTTPServer` on 127.0.0.1 with a bearer token (:143-153, :177-181); one thread per request
    (`daemon_threads`, :144). `POST /jobs` (:211-214), `GET /jobs/<id>` (:228-231), `POST /jobs/<id>/cancel`
    (:232-235). Two job managers: media jobs, `MAX_RUNNING` 2 at once, and tool installs, 1 at once (:254).
  - `jobs.py`: `JobManager` (:206-329). Each running job is ONE THREAD of the worker process (:284). `JobContext`
    (:106-167): `check_cancelled` (:116-118), `progress` (:120-121), `workdir` (:123-138), `popen` (:140-158: a child in
    its own process group, an allow-listed environment, the job's workdir as its temp folder), `wait` (:160-167).
  - `transcribe.py`: the handler `run` (:184-261).
- **Who starts the worker, how many.** ONE long-lived worker process per service. The service starts it on first need
  (`apps/library-service/src/state.ts:2137-2156`, `ensureWorker`; provider :138-150) through
  `packages/library/src/media-worker.ts:41-64` → `startWorker` (`worker-client.ts:1506-1586`): argv =
  `$AO_WORKER_BIN` (the packaged program) or `<venv python> -m ao_worker` (:1509-1518); token on standard input
  (:1519-1535), standard input kept open for life; ready line within 30 s (:1558-1584); `stop()` = close standard
  input, SIGTERM, SIGKILL after 5 s (:1547-1556). The desktop shell starts only the service, which starts the worker
  (`apps/desktop/src-tauri/src/service.rs:1-20`); the shell gives the service `AO_WORKER_BIN` and `AO_MODELS_DIR`
  (`apps/desktop/src-tauri/src/helper_env.rs:60-93`).

### 1.2 The walk: from "the person presses Transcribe" to "the transcript is stored"

1. The screen posts `POST /projects/:id/sources/:sid/transcribe` (`routes/transcription.ts:49`).
2. The source is reserved synchronously (`transcriptions.ts:138-152`); a pending journal record refuses (`:63-64`).
3. `state.workerClient()` starts the worker if needed (`state.ts:2159-2164`).
4. `transcriptionJob` reads the source, refuses a recording being destroyed (`transcription-jobs.ts:57-59`), checks the
   project's rules (`:64`), and returns the job with its `finish` step (`:67-82`).
5. `Transcriptions.start` registers it and calls `client.submit` as registered work (`transcriptions.ts:166-181`);
   the route answers 202 at once (`routes/transcription.ts:69`).
6. `WorkerClient.run`: refused when its id is running here or its place is held by a lock (`worker-client.ts:563-566`);
   registered with the destruction registry (`:570-577`).
7. `runClaimed`: the rules, audited once per run (`:603-620`); the job's own COPY of the project key (`:630-634`);
   the lock stop for an encrypted project (`:637`) and the destruction stop (`:640-641`); the journal's `queued` line
   (`:659-674`).
8. The work folder `<library>/.tmp/worker-<id>/` (0700) (`:681-709`); from here a lock removes it (`:683-688`, `:711`).
9. An encrypted recording is DECRYPTED into `.tmp/worker-<id>/in/<name>` (0600), the decryption ending at a lock
   (`:716-725`; `endsAtLock` :1252).
10. `out/` (0700) is made (`:726-727`); for a transcription the worker's output is that folder (`:728-730`).
11. `POST /jobs {type, input, output, params}` (`:739`); the worker answers `{id}` (`app.py:211-214`); the journal's
    `running` line (`worker-client.ts:760`).
12. In the worker, `JobManager.submit` queues it, `_dispatch` starts a THREAD for it when one of the 2 slots is free
    (`jobs.py:220-228`, `:278-284`), and `_run` calls `transcribe.run` (`:286-291`).
13. `transcribe.run` (`transcribe.py:184-261`): decode the whole recording into memory (`:197`), speech regions
    (`:202`), load the model or take the cached one (`:205`), recognise segment by segment (`:211-229`), detect the
    language per 30 s window (`:231-238`), flag (`:240-241`), then write `segments.json` and `transcript.vtt` PLAIN into
    `out/` (`:252-255`) and return `{output, meta}` (`:258-261`). Progress goes to `ctx.progress` (`:203`, `:207`, `:229`).
14. The engine polls `GET /jobs/<id>` every `pollMs` (200 ms in the service, `state.ts:134`; 500 ms by default,
    `worker-client.ts:330`), forwards progress (`:911-918`) to `Transcriptions.progress` (events), until a terminal
    status (`:919`). The worker FORGETS a finished job at the GET that returns it (`jobs.py:230-237`; FR-863).
15. `done`: the engine checks again for a lock or destruction (`worker-client.ts:788`), then in one guarded write
    (`:794-832`) SEALS the files from `out/` into `job.output` with the job's key copy (`publish`, `:809`, :1303), calls
    `finish` = `storeTranscript` (`:818-829`), which stores both files as derived assets in one governed change
    (`transcript-store.ts:64`), and writes the `done` line (`worker-client.ts:830`).
16. `finally`: the key copy is dropped, the work folder removed (`:851-873`). The service marks the job done
    (`transcriptions.ts:175`, `:403-408`) and publishes the event.

---

## 2. A lock during a transcription today (FR-825's mend, R852 to R872)

### 2.1 What the lock does, in order

1. `lockProject` (`packages/library/src/repo/projects.ts:636-654`) raises the project's count of locks (:645) and,
   for an encrypted project, ABORTS the project's lock stop (:647-650). The abort runs its listeners synchronously.
2. The job's listener `onLock` (`worker-client.ts:683-688`) records `cut.at`, `cut.by = "lock"` and calls
   `holdPlace(tmp)` (`packages/library/src/tmp-registry.ts:34-46`): the name is put in `heldTemp`, the whole work
   folder is removed with `rmSync` (an UNLINK, no overwrite), and an empty file (0600, `wx`) takes its name. So
   before `lockProject` returns, the decrypted input and anything plain in `out/` have no name. A late write of the
   worker fails: `out/` is now under a FILE.
3. A decryption in progress ends (`endsAtLock`, `worker-client.ts:724`, :1252-1261).
4. `lockAtOnce` (`projects.ts:656-692`): the index is purged and the key wiped, at once, or after the write in
   progress (R379).
5. The service's `lockEncryptedNow` (`apps/library-service/src/state.ts:2886-2913`): `transcriptions.forgetProject`
   (:2909) and `transcriptionList.stopProject` (:2911; `transcription-list.ts:444-452`). The lock route answers.
6. AFTER the answer, asynchronously: `poll` wakes (`worker-client.ts:884`, :891-892, :898) and returns nothing;
   `endForLock` (`:773`, :1028-1049) sends the ONE cancel and asks `GET /jobs/<id>` until the worker says the job
   ended, all within `LOCK_CANCEL_BOUND_MS` = 2 000 ms counted from the lock (`:261`).
7. `cancelForLock` (`:956-959`): the journal's line `cancelled` with `PROJECT_LOCKED`, the job KEPT because a
   transcription has a `finish` step (R850 (A)); written sealed with the job's own key copy. `ProjectLockedError`.
8. `finally` (`:851-873`): if the worker confirmed in time, the empty file goes and the name is freed (`:866-871`), and
   the project's jobs are offered again if it is unlocked by then (`life.cutEnded`, `:587`). If not, a TAIL starts
   (`:864-865`).
9. The tail (`:969-1021`): no key, no content; only the worker's job id (or the pending send), the folder's name, the
   project's id. It sends the one cancel if none was sent (bounded 2 s, `:987-990`), then asks the worker every
   `LOCK_TAIL_POLL_MS` = 1 000 ms (`:267`, `:997-1013`) until a terminal status; then `releasePlace` (`tmp-registry.ts:53-63`)
   and a re-offer (`:1005-1006`). If the worker is gone or no longer knows the job, it stops and the NAME STAYS HELD
   until the process ends (`:1009-1011`); a rerun under a held name answers `ALREADY_RUNNING` and waits (`:566`).
   That is what stays of FR-828 point 1. A send that is never answered keeps the tail pending for the life of the
   process (R872; `:978-983`).

### 2.2 What "cancel" means inside the worker

- `POST /jobs/<id>/cancel` → `JobManager.cancel` (`jobs.py:244-264`): a queued job is removed and ended at once
  (:249-255); a running job gets its `cancel_event` set and its CHILD processes killed (`kill_tree`, :258-262:
  SIGTERM to the child's process group, SIGKILL after `KILL_GRACE_SEC` = 3 s, :24, :170-200). The handler's THREAD
  cannot be killed: it ends only when it next calls `check_cancelled` (:116-118) and raises `JobCancelled`.
- A transcription starts NO child: everything runs in the worker's own thread, in the worker's own memory.
- `_run` (`jobs.py:286-329`): a handler that returns although a cancel was asked is still `cancelled` (:292-293); the
  status becomes visible only after the scratch folder is removed (:317-325).
- The checks in `transcribe.run` (R852 point 9, built by R857): before decoding (:195), after decoding (:201), before
  and after the model load (:204, :206), before each yielded segment (:220), before each language window
  (`window_languages`, :153-154), between segments of the flagging (`hallucination.py:84-85`), before writing (:252).

### 2.3 The steps a cancel cannot interrupt (all inside the worker's thread)

| Step | Where | What it holds | How long |
|---|---|---|---|
| Decode the whole recording | `transcribe.py:197`; faster-whisper `decode_audio` (PyAV, `audio.py:19-64` in the installed 1.2.1) | reads the decrypted copy in `in/` through its own open file; builds the whole recording as float32 at 16 kHz in memory | not measured in the repository; the array is 64 KB per second of sound (16 000 × 4 bytes): about 230 MB for an hour, 1.8 GB for eight hours |
| Speech regions (Silero, onnxruntime) | `transcribe.py:202`, :137-141 | the audio array | not measured |
| Load the speech model (only when not cached) | `transcribe.py:205`, :118-134, under `_model_lock` (:33, :123): a second job waits on that lock unseen by a cancel | the model's weights (`model.bin`: tiny 75 MB, small 484 MB, medium 1.53 GB, large-v3 3.09 GB, `toolpins.py:95`, :100, :105, :110) | not measured |
| The call `model.transcribe(...)` itself | `transcribe.py:211-217`. In faster-whisper 1.2.1 it does, before it returns the generator: the voice filter over the whole audio again (`faster_whisper/transcribe.py:890`), the features of the WHOLE audio (`:916`), and the language detection when none is named (`:942`) | the audio and its features (for a 128-band model about 51 KB per second, about 184 MB an hour: computed, not measured) | not measured; it grows with the recording's length |
| One step of the segment loop | `transcribe.py:219`: each `next()` encodes and decodes one 30 s window (beam search, word timings) and may yield several segments | the segments recognised so far (the partial transcript, in a Python list `raw`, :218, :227) | not measured; "seconds" by R852 (a stage of 4 s ran past the 2 s bound in the review, LEDGER R852 point 2) |
| One language window | `transcribe.py:161` | the window's speech | short (one detection) |
| JSON and WebVTT text | `transcribe.py:254-255` | the whole transcript text | short |

Where things are during these steps (encrypted project):
- On disk: the decrypted recording `.tmp/worker-<id>/in/<name>` (0600 in a 0700 folder) for the whole job
  (`worker-client.ts:719-724`). At a lock its NAME goes (step 2.1.2); the worker's open file (during the decode only)
  keeps the data on disk until it is closed. The transcript files exist plain only from `transcribe.py:253-255` to the
  engine's publish (`worker-client.ts:809`) (corrected by R928 in FR-825's entry).
- In the worker's memory: the audio array, the features, the partial text, the model (not personal).
- In the engine's memory: the job's key copy until the job ends (`worker-client.ts:633`, dropped :855).

### 2.4 What the lock leaves behind

- The empty file at `.tmp/worker-<id>` and its name in `heldTemp` until the worker confirms (`tmp-registry.ts:17`,
  :34-46); every sweep skips it (`isStaleWorkDir`, :24-26).
- A tail if the worker did not confirm within 2 s (`worker-client.ts:864-865`), for as long as the worker computes
  (minutes: R852 point 9 says "up to minutes" before the mend; after it, up to one uninterruptible step).
- A send never answered: the tail pending for the life of the process (R872).
- The journal line `cancelled / PROJECT_LOCKED`, job kept; the rerun at the unlock, or at the re-offer when the place
  is freed (R857), or at the next start if never freed (FR-828 point 1's remainder).
- The worker thread keeps the recording's audio and the partial text in memory until its next check.
- The unlinked input copy: not overwritten (R882 point 4; Part 0 rules how this changes).

---

## 3. The other ways a transcription ends

| Event | Engine | Worker | Left behind |
|---|---|---|---|
| **The person's cancel** | `routes/transcription.ts:85-110` → `Transcriptions.cancel` aborts the job's signal (`transcriptions.ts:227-237`); `poll` sends one cancel (`worker-client.ts:885-890`), bounded by 2 s for an encrypted project (`cancelStop`, :644, :284-286), unbounded for a plain one (R866 3); then it keeps POLLING until the worker says `cancelled` (`:880-921`) | the same `cancel` as 2.2 | the folder stays (plain input, encrypted project) until the worker confirms; then removed plainly (`:866-867`). The screen says "Stopping the transcription…" until then. |
| **A destruction of the recording (FR-834)** | `retention.ts:426` → `endJobsOn(ending, LOCK_CANCEL_BOUND_MS)` (`destroy-jobs.ts:219-243`); the job's `onDestroy` sets the folder aside and holds its place (`worker-client.ts:693-700`, `setAsideAndHold`); the same one cancel and 2 s wait (`endIfCut`/`endForLock`, :650-656, :1028-1049); the folder is OVERWRITTEN and removed when the job has ended (R891; `destroy-jobs.ts:245-262`), or left in place to the destruction (`worker-client.ts:859-863`) | the same `cancel` | a folder whose job has not ended at the bound waits for its end (never overwritten under running work, R891); the job is cancelled for good after a destruction that went through (`:574-577`) |
| **The library's close** | `closeLibrary` (`state.ts:1795-1835`): the transcription's work is interrupted at once (`:1801-1804`; `ctl.interrupt` = abort with `JobInterruptedError`, `transcriptions.ts:172`); `poll` sends a cancel and keeps polling; the close waits at most 5 s for that work (`state.ts:1828-1829`), then `workerClient.close()` (`:1831`: no more journal lines; tails' polling ends, `worker-client.ts:361-366`) | the same `cancel` | the job stays PENDING (an interrupt is not recorded, `:845`) and runs at the next open; its folder is removed in `finally` once the worker answers; not checked: what is plain in `in/` between the close and that answer |
| **The app's quit** | the shell asks the service to stop and waits up to 10 s for its whole process group, then SIGKILL to the group (`apps/desktop/src-tauri/src/lib.rs:113`; `service.rs:303-322`); the service's `shutdown` closes the library, then `worker.stop()` (`state.ts:3385-3393`): standard input closed, SIGTERM, SIGKILL after 5 s (`worker-client.ts:1547-1556`) | SIGTERM or the end of standard input → `server.shutdown`, then `manager.shutdown()` cancels every job and waits at most 5 s (`jobs.py:266-274`), then the process exits with its job threads (daemon threads) | the job pending in its journal; a crash leftover folder until the next WRITABLE open's sweep (`repo/repo.ts:596`; `worker-client.ts:1212-1222`) |

The worker's own children (OCR's `ocrmypdf`, ffmpeg, yt-dlp) are started with `start_new_session=True`
(`jobs.py:150`): they LEAVE the service's process group, so the shell's group kill (`service.rs:313-322`) does not reach
them; only the worker's `kill_tree` does. A worker killed with SIGKILL leaves such a child running.

---

## 4. The worker process itself

- **One long-lived process**, started once per service run (1.1). Jobs are threads of it (`jobs.py:284`); at most 2
  media jobs at once (`jobs.py:23`, `app.py:254`); tool installs in a lane of their own (`app.py:150-152`, :254).
- **What else runs in it** (`app.py:25-32`):
  - `image.proxy` (viewing copy of a photo): decoded IN the worker's thread with Pillow or rawpy
    (`image_proxy.py:50-70`), checks at :120 and :137 only: a large raw photo's decode is not interruptible either.
  - `video.proxy`: ffmpeg as a child (`video_proxy.py:113`): killed at a cancel.
  - `pdf.ocr`: `ocrmypdf` as a child (`ocr.py:36-38`, :74): killed at a cancel.
  - `capture.download`: yt-dlp or gallery-dl as a child (`download.py:350`, :602): killed at a cancel.
  - tool installs (`tools.py:588-620`): in the worker's thread, checks between chunks.
  So only the transcription (and, to a lesser degree, the photo viewing copy) does long work in the worker's own thread.
- **A child of the worker that is the worker itself already exists.** OCR runs `sys.executable -m ocrmypdf`
  (`ocr.py:38`) and gallery-dl runs `sys.executable -m gallery_dl` (`download.py:350`). In the packaged build
  `sys.executable` IS the packaged program, and its entry accepts exactly `-m ocrmypdf` and `-m gallery_dl`
  (`services/media-worker/packaging/entry.py:23-24`, :104-117) and refuses anything else (:118-119). A new child kind
  would need a new entry there (and, in development, a module runnable as `python -m ...`).
- **Packaging (Mac).** PyInstaller 6.22.3 (`services/media-worker/pyproject.toml`, `packaging` extra), ONE-FOLDER
  build: `ao-worker/ao-worker` plus `ao-worker/_internal/` (`packaging/ao-worker.spec:1-3`, :82-92; `upx=False`,
  `strip=False` for signing). Built by `apps/desktop/scripts/build-sidecars.mjs`; staged into the app as
  `Contents/Resources/ao-worker/` (`apps/desktop/src-tauri/tauri.macos.conf.json:12`;
  `apps/desktop/src-tauri/src/paths.rs:43-50`). It is not a Tauri "sidecar" (`externalBin`): the shell finds it as a
  resource and hands its path to the service as `AO_WORKER_BIN` (`helper_env.rs:93`). Python 3.13.17 ships in it
  (`apps/desktop/README.md:333`).
- **multiprocessing.** `entry.py:122-126` calls `multiprocessing.freeze_support()` before `main()`, "a safeguard"; no
  pool is started today (ocrmypdf 17 uses threads, `entry.py:123-124`; `packaging/smoke_test.py:241-242`). On macOS
  Python's default start method is `spawn` (a fresh program; a fork after loading native threaded libraries such as
  ctranslate2 or onnxruntime is not safe). Python 3.13 on Linux defaults to `fork`. Nothing in the repository sets
  the start method (grep: none). Whether `freeze_support()` hands a `spawn` child over correctly in a FROZEN Mac
  build is not shown by any test (see 9).
- **The environment a child gets.** `child_env` (`jobs.py:33-51`) passes only an allow-list: no `AO_*` variable (so
  not `AO_MODELS_DIR`, `AO_TOOLS_DIR`, `AO_FAKE_SPEECH_CONTROL`) and no `PYTHONPATH`; a child needs them through
  `extra_env` (as `ocr.py:56-59` does for `PATH` and `TESSDATA_PREFIX`). Its temp folder is the job's `.work-<id>`
  inside the job's folder (`jobs.py:123-138`, :144); once a lock has put a file in the folder's place, making that
  folder fails, so `popen` after a lock raises (an inference from `tmp-registry.ts:42` and `jobs.py:132-134`; not tested).
- **Signing, hardened runtime, sandbox.** Today: ad hoc signing, NO hardened runtime, NO entitlements
  (`apps/desktop/macos/signing.json`, `_about`, `identity "-"`, `hardenedRuntime false`, all entitlements null).
  PyInstaller signs the worker's files ad hoc (same). No App Sandbox: no entitlements file exists at all. For Task 37g
  the README expects the worker to need "none at first; `allow-unsigned-executable-memory` only if a ctypes or cffi
  callback fails" (`apps/desktop/README.md:481-482`), and warns that code in `Contents/Resources` may have to move to
  `Contents/MacOS` or `Helpers` (:484-486). The build tests pin that the worker gets no entitlements
  (`apps/desktop/scripts/build-macos.test.mjs:411`).
- **Facts that bear on "can the packaged worker start and kill a child of itself":**
  1. It already does, for OCR and gallery-dl (above), through `ctx.popen` with a new session and `kill_tree`.
  2. The packaged smoke test runs `pdf.ocr` and `audio.transcribe` through the packaged worker
     (`packaging/smoke_test.py:442`, :456, :502, :519) and `ao-worker -m gallery_dl --version` (:560-570); the Mac
     build runs that smoke test on the runner (`apps/desktop/README.md:348`). Whether the OCR child really ran there
     as `ao-worker -m ocrmypdf` (and not through `AO_OCRMYPDF_BIN`, `ocr.py:36-38`) was not checked.
  3. No sandbox, no hardened runtime today: nothing forbids `posix_spawn` of the same program.
  4. A one-folder build has nothing to unpack at start (unlike one-file), so a second start costs the bootloader and
     the imports, not an extraction.
  5. `entry.py` refuses unknown arguments: a `multiprocessing` spawn child must be caught by `freeze_support()` first
     (it is, at :125, before `main()`); a plain `subprocess` child needs a new `-m` name in `CHILD_MODULES`.
  6. The shell's group kill does not reach a child in its own session (section 3). The worker's own shutdown does
     (`jobs.py:266-274`), but not when the worker itself is SIGKILLed.

---

## 5. The speech models

- **Library:** faster-whisper 1.2.1 on CTranslate2 4.9.1, voice filter Silero on onnxruntime 1.32.0
  (`pyproject.toml`; `packaging/constraints-macos-arm64.txt:24-25`, :45). Audio decoding PyAV 18.1.0.
- **Found:** `models_dir()` = `AO_MODELS_DIR`, else `~/.cache/ao-worker/models` (`transcribe.py:44-49`); `model_path`
  looks it up locally only, never downloads, and names a missing or damaged model (`transcribe.py:56-115`).
- **Loaded:** `WhisperModel(path, device="auto", compute_type=<int8 by default>, cpu_threads=os.cpu_count())`
  (`transcribe.py:129`; defaults :24-28).
- **Kept between jobs:** yes. ONE model (the last used, by name and compute type) is kept in the worker's memory
  (`_model_cache`, `transcribe.py:33-34`, :118-134); another model clears it first. Nothing else clears it (removing a
  model with the tools dialogue does not; grep finds `_model_cache` only in `transcribe.py` and tests). Two
  transcriptions at once share it.
- **Device:** `device="auto"`. CTranslate2's GPU back end is CUDA only (library knowledge, not checked here); on a
  Mac that means the CPU. Every core per transcription (`transcribe.py:5`, `services/media-worker/README.md:81`), two at
  once allowed.
- **Load time and memory in the tests or docs:** none found. The docs give only download sizes (5 above). The tests
  clear the cache to force a load (`tests/test_transcribe.py:47`, :59, :191) but time nothing; the smoke test gives a
  transcription a 600 s limit (`smoke_test.py:519`).
- **What a fresh process per transcription would cost, as far as the repository shows:** (a) a process start of the
  packaged program and its imports (numpy, ctranslate2, onnxruntime, av): unmeasured; (b) a model load EVERY time
  (today only on the first job or a change of model): reading 0.5 to 3.1 GB and preparing it for int8: unmeasured;
  (c) two transcriptions at once would hold two copies of the model instead of one shared copy; (d) the decode, the
  voice filter and the recognition cost the same as today. Unknown: every number.

---

## 6. Round 28's branches on top of the base (read only, diffs against 4a42077)

### 6.1 `fr-825-transcript-memory` (worktree `.claude/worktrees/fr-825`; range 4a42077..4d157b3; the worktree's head
is now cf2ee22, one tests-only commit later). Design `docs/review/final-review/design-FR825P4.md`.

- Worker: a new boolean param `returnText` (`app.py:119` at 4d157b3; default False, `transcribe.py:30`). With it,
  nothing is written; the result carries `texts: {"segments.json": <str>, "transcript.vtt": <str>}`
  (`transcribe.py:260-266`).
- Engine: an encrypted project's transcription asks for it (`TEXT_RESULTS`, `worker-client.ts:72`; `inMemory`, :647;
  the param added at :752); the texts are taken out of the answer at once and checked (`takeTexts`, :799, :1349-1364);
  asked for text but given neither text nor files → FAILED (:807); sealed from memory with the job's key copy, 0600,
  atomically, the plain buffer zeroed (`sealTexts`, :829, :1367-1382). Files from an older worker are still published.
- **How a result of that size travels today** (`design-FR825P4.md` A.1, verified against the base):
  - One HTTP/1.1 exchange on 127.0.0.1 with a bearer token. The answer is `json.dumps(body)` whole, with a
    `Content-Length`, written in one `wfile.write` (`app.py:165-172`); `ensure_ascii` is the default, so non-ASCII
    text is escaped (`\uXXXX`).
  - Requests are capped at 1 MiB (`MAX_BODY`, `app.py:20`, :188-189); ANSWERS HAVE NO CAP.
  - The engine reads the whole body with `res.text()` and `JSON.parse` (`worker-client.ts:923-948`); a body cut
    half-way is `WorkerUnavailableError`, retried up to 3 times (`:900-903`), but the worker forgot the job at the GET
    that began it (`jobs.py:235-236`), so the retry gets 404 and the job fails (FR-863).
  - Size (design B15): eight hours with word timings, `segments.json` 6 to 8 MB; escaped non-Latin text 2 to 3 times
    more: about 30 MB at worst, as one Python string, one HTTP body, one Node string. No cap.
  - So a child process could hand its texts to the worker over a pipe (its standard output) or a file in its private
    folder, and the worker would hand them on exactly as today. A file would be plain on disk again (what point 4 of
    FR-825 removed); a pipe would not.
- What it leaves, named in FR-825's entry (R928, R930): the text in the memory of worker and engine until the job ends;
  the cancel race B6 in `_run` (`jobs.py:292` to :325: a cancel landing there is too late, the job is `done` with its
  text); FR-863 (the acknowledgement) and FR-864 (a second store after a crash between commit and `done` line).

### 6.2 `fr-837-overwrite-retry` (worktree `.claude/worktrees/kg-22`, head 2f9b255). Design `design-FR837R892.md`.

- `shredPath(path, expect?, { carryOn })` (`packages/library/src/fs/shred.ts:125` on the branch): a folder's walk goes
  on past a child that failed, overwrites every other child, and throws the first failure at the end with the folder
  left in place.
- The RETRY OWNER (`packages/library/src/destroy-jobs.ts:13-18`, :250-486 on the branch): a set-aside folder whose
  overwrite failed is held in memory (`leftAside`) and tried again after 2, 10, 60, 300 s (`RETRY_DELAYS_MS`, :256).
  It ends at the project's LOCK, synchronously inside `lockProject` through the same lock stop (`leaveAside` :313-330,
  `endAtLock` :416-434: a plain `rmSync` after an identity check, so again an unlink, not an overwrite), at the
  library's close (bounded, `endAtClose` :437), or after the last try with a bounded plain removal.
- `worker-client.ts:864-871` on the branch: a folder left in place to a FAILED destruction is offered again when its
  place is released.
- Reusable for a lock: the identity check before acting (`sameId`/`idOf`, :298-311), the pattern "registered owner in
  memory, ended synchronously by the lock stop".

### 6.3 `fr-833-index-log` (worktree `.claude/worktrees/fr-821`, head 00db0a4). Design `design-FR833.md`.

- `packages/library/src/fs/shred.ts` on the branch adds the synchronous GUARDED OPEN and the OVERWRITE OF A FILE
  WHOSE NAME IS GONE: `openForOverwriteSync(path)` (:112-144: a regular file, not followed through a link, the same
  file as checked, link count exactly 1; never throws), `overwriteDetachedSync(fd)` (:146-158: zeros over the whole
  length and `fsync`, ONLY when the link count is 0), `hasNoName(fh)` (:160-162), and `sameFile` exported (:58).
- This is exactly the mechanism Part 0 point 2 needs: open the working copy before the lock unlinks it, answer, then
  overwrite through the handle. The base already has the asynchronous `openForOverwrite` and `overwriteThrough`
  (`fs/shred.ts:61`, :96 at 4a42077).

---

## 7. The tests around cancel, lock and the worker

### TypeScript (engine, `packages/library/src/`)

| File | What it pins | Stand-ins and seams |
|---|---|---|
| `fr825-worker-lock.test.ts` (1 627 lines, 42 tests) | every lock order of 2.1: nothing plain after `lockProject` returns (2a, 2b), a worker that never answers (3, 3b), late writes (4), other projects untouched (5, 6), the rerun at the unlock (7), held places and tails (12-14c), re-offers (18-22), bounded cancels (15, 23, 24), the send cut (24b-27c) | an in-process HTTP stand-in worker that HOLDS each job until released and writes plain outputs as the real one did; `cutSeams`, `publishSeams`, `tailsEnded()`, `heldKeys` (`worker-client.ts:333-336`, :400-403, :1324-1327) |
| `fr834-destroy-ends-jobs.test.ts` (22 tests), `fr834-review-fix.test.ts` (24 tests) | a destruction ends the jobs on its files, overwrites their folders, never under running work | the same kind of holding stand-in; `queueSeams`, `cutSeams` |
| `worker-client.test.ts` (27 tests) | the client against the REAL Python worker started as a process (`spawn`, :1) and stand-ins | real worker; tests skip without the venv (not checked which) |
| `job-journal.test.ts` (28 tests) | journal, rerun claims, "unlock, lock, unlock in quick succession" (R869 3) | |
| `import/bulk/fr825-bulk-lock.test.ts`, `capture/link-capture-locked.test.ts`, `capture/testing.ts` (the capture stand-in; R928 added an opt-in `textInMemory`) | lock of Bulk Import and of a capture | stand-ins |

### TypeScript (service, `apps/library-service/src/`)

| File | What it pins | Stand-ins |
|---|---|---|
| `fr825-service-lock.test.ts` | the lock ROUTE during each kind of job (single and list transcription, OCR, viewing copies, a capture's download): nothing plain once it answers, one cancel | the real worker client against an in-process stand-in that holds each job |
| `transcription-jobs.test.ts` | transcription as a job, N-5 (a close stops the rerun) | real client, stand-in worker over HTTP |
| `transcription-list-routes.test.ts`, `lock-*.test.ts` | the list, other lock paths | |

### End to end

`e2e/whole-channel.spec.ts:314-331`, `e2e/capture.spec.ts` with `e2e/fixtures.ts:127-130`, :340-367: the REAL worker
started through `packages/library/tests/fixtures/fake-speech/ao-worker` (a shell script that puts a FAKE
`faster_whisper` first on `PYTHONPATH` and runs `python -m ao_worker`). The fake holds a transcription while a control
file exists, writes a marker `held-speech-<pid>-<thread>`, and stops holding when its job is cancelled, found by
walking up the Python STACK to the worker's `JobContext` (`fake-speech/faster_whisper/__init__.py:1-17`, `_job_cancelled`
and `_wait_while_held`). `liveMarkers` counts markers whose pid is alive (`e2e/fixtures.ts:340-346`).

### Python (`services/media-worker/tests/`)

| File | What it pins | Seams |
|---|---|---|
| `test_transcribe_cancel.py` | R852 point 9: a cancel stops between decode, model load, windows, flagging; nothing written | `monkeypatch` of `faster_whisper.decode_audio`, `transcribe.speech_regions`, `transcribe._load_model` IN THE TEST PROCESS (:40-78); the job runs in an in-process `JobManager` |
| `test_transcribe.py` (slow, a real `tiny` model) | a real transcription; local-only model look-up; damaged or missing models | `transcribe._model_cache.clear()` (:47, :59, :191); `_load_model` called directly (:193) |
| `test_api.py` | cancel kills a tool's children and grandchildren (:76-94); a queued cancel (:96); token on standard input, shutdown at its end and at SIGTERM (:171-229) | the `worker` fixture runs `make_server` IN THE TEST PROCESS (`conftest.py:94-97`) |
| `test_tools.py:522` | a missing model is named | `_model_cache.clear()` |
| `test_packaging_entry.py` | the frozen entry's TLS self-check | |

### What a change of the process model would break (by reading; nothing run)

1. Every Python test that patches the transcription in the test process (`test_transcribe_cancel.py`, all of it;
   `test_transcribe.py:47`, :59, :191-193; `test_tools.py:522`): a patch does not reach a child process.
2. The end-to-end fake: a child gets no `PYTHONPATH` and no `AO_FAKE_SPEECH_CONTROL` (`jobs.py:33-51`), so it would
   load the REAL faster-whisper; its cancel detection by stack walk finds no `JobContext` in a child; its markers would
   carry the child's pid.
3. `packaging/smoke_test.py` transcriptions (:456, :519) would need the new `entry.py` child mode.
4. The TypeScript stand-ins speak only HTTP: they break only if the protocol changes (a new status, an acknowledgement,
   a new field). Tests that pin a TAIL (worker slow to confirm) stay valid as tests of the engine, but would no longer
   describe the real worker's usual behaviour.

---

## 8. Windows (a later stage): what a design must not rule out

- A child is ended with `taskkill /T /F /PID` (`jobs.py:174-176`) and started with `CREATE_NEW_PROCESS_GROUP`
  (`jobs.py:147-148`); there is no SIGTERM grace on Windows. Node's `child.kill("SIGTERM")` there ends the process
  outright (Node's documented behaviour; `worker-client.ts:1550`). The shell's group kill is POSIX only
  (`service.rs:315-318`, :349-352: `group_gone` is always true off Unix).
- The worker's life line (end of standard input stops it, `__main__.py:153-163`) works on every platform.
- Windows has no `fork`: `multiprocessing` uses `spawn`, and the frozen program must call `freeze_support()`
  (it does, `entry.py:125`). The packaged program is `ao-worker.exe` (`paths.rs:43`).
- A file held open cannot be removed or renamed on Windows: `holdPlace` notes it (`tmp-registry.ts:39`), so does the
  retry owner (`destroy-jobs.ts:428-430` on `fr-837-overwrite-retry`), R919 for an overwrite in flight at a lock, and
  Part 0 point 5 (a name cannot be removed from an open file; the Windows half goes with the Windows stage). A design
  in which the lock must first END a process that holds the input open, and only then remove the name, fits Windows
  better than "unlink while open"; it must not rely on unlinking an open file.
- `sameFile` compares only the file id on Windows (`fs/shred.ts:50-56` at 4a42077).
- Line ends: the in-memory texts have LF where `write_text` would give CRLF on Windows (`design-FR825P4.md` B16).

---

## 9. Open facts and the probe that would settle each

| # | Open fact | Short probe |
|---|---|---|
| P1 | How long each uninterruptible step lasts on the owner's kind of Mac: decode, voice filter, model load (cold and warm), the `model.transcribe` call's own work, one segment step, per model and per length of recording | a script in the venv on a Mac that times each stage of `transcribe.run` on a 1 h and a 4 h recording with `small` and `medium` (no app needed) |
| P2 | The cost of a fresh process: start of the packaged `ao-worker` with the imports of numpy, ctranslate2, onnxruntime, av, and the model load, on Apple Silicon | time `ao-worker --self-check` (`entry.py:62-93`; it imports every native library and loads Silero) and a `WhisperModel(...)` load in a fresh process, ten times each |
| P3 | The memory of one transcription process (model + audio + features) and of two at once | the same script under `/usr/bin/time -l` on a Mac |
| P4 | Whether the FROZEN Mac program can start and kill a child of itself through (a) `subprocess` with a new `-m` mode in `entry.py`, (b) `multiprocessing` `spawn` with `freeze_support()`; ad hoc signed, and again with the hardened runtime of Task 37g | a throwaway build with a `-m ao_worker_child_probe` mode that sleeps in native code (a numpy loop), started and killed from the worker; check it is gone within 1 s, under both signings |
| P5 | Whether a child killed with SIGTERM while CTranslate2 or onnxruntime computes dies at once (Python installs no SIGTERM handler by default, so it should) | part of P4: `kill_tree` on a child inside `model.transcribe` |
| P6 | Whether the packaged smoke test's OCR really ran `ao-worker -m ocrmypdf` on the Mac runner (proof that self-start works today) | read the Mac workflow's last smoke log, or run the smoke test with a log of the child's argv |
| P7 | Whether `device="auto"` is the CPU on the owner's Mac | `python -c "import ctranslate2; print(ctranslate2.get_cuda_device_count())"` in the packaged program's self-check |
| P8 | What a close of the library leaves plain in `in/` of an encrypted project between the close and the worker's answer (section 3, row 3; not part of FR-825's probes) | one engine test with the holding stand-in: close during a job, walk `.tmp` after `close()` returns |
| P9 | Whether a crash between the transcript's store and its `done` line stores twice (FR-864; "not checked" there) | an engine test: kill after the commit (a seam), reopen, rerun |
| P10 | A child's temp folder after a lock: does `ctx.popen` really fail when the job's folder is a file (inference in section 4) | a Python test: put a file at the output's parent, call `ctx.popen` |

---

## What I did not check

- I ran no test, no build, no Python or Node code; all durations above are unknown or computed from sizes, not measured.
- faster-whisper's internals were read in the main checkout's venv (`services/media-worker/.venv`, version 1.2.1, the
  pinned one); the Mac build's installed copy was not read.
- The CI workflows and the Mac build's logs were not read; `build-sidecars.mjs` was not read in full.
- `worker-client.test.ts`'s skip conditions; the service's `closeLibrary` order before line 1795; whether a close
  locks encrypted projects.
- `transcription-list.ts` beyond its `stopProject` and its calls into `Transcriptions`.
- The design files of round 28 were read only where cited; `design-FR837R892.md` and `design-FR833.md` not in full.
