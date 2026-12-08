# FR-828 point 4, design B: each transcription in a process the ENGINE starts and ends

Written 8 December 2026. One of two independent designs. Starting point given: the library engine (Node) starts a
separate media-worker process for each transcription and ends it itself at a lock, a cancel, a destruction or a close;
the long-lived worker stays for the other kinds of job.

Code read in `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join` (branch `r27-join`, commit 4a42077), read only.
Paths are under `packages/library/src/` unless written in full; the worker's are under `services/media-worker/`.
Line numbers are those of 4a42077. Nothing was run but `grep`, `sed` and `git log`.

**The design in one paragraph.** For every transcription the engine starts the media worker's program once more, in a
new mode `--one-job` (in development `python -m ao_worker.one_job`). The job travels on the child's standard input as
one line, never on its command line. The child answers on its standard output with lines: `accepted`, progress, and
one last line with the result (for an encrypted project the two transcript texts, as round 28 built). Standard input
stays open as the child's life line: when it ends, the child ends at once with `os._exit`. The engine ends the child
with SIGKILL at a lock, a cancel, a destruction and a close, and WAITS for the exit (the process reaped) before it says
the job ended. The lock route answers only after every transcription process of that project has exited, within the
existing bound of 2 s. Because the engine sees the exit itself, the job's place is freed at once and the job runs again
at the next unlock, exactly once: what stays of FR-828 point 1 is closed. The long-lived worker keeps OCR, viewing copies,
downloads and tool installs. No new sentence a person sees.

---

## A. THE FAULT

A transcription runs today as one THREAD of the long-lived worker (`ao_worker/jobs.py:284`). A cancel sets an event
that the thread reads only between stages (`jobs.py:116-118`; the checks in `transcribe.py`, map 2.2). Several stages
cannot be interrupted: the decode of the whole recording (`transcribe.py:197`), the voice filter (`:202`), the model
load under `_model_lock` (`:118-134`), the work that `model.transcribe(...)` does before it returns (`:211-217`), one
step of the segment loop (`:219`). During these the thread holds the recording's audio and the partial text in the
worker's memory, and (during the decode) an open handle on the decrypted copy.

So when "Lock project" answers today: the work folder's names are gone (`tmp-registry.ts:34-46`), but a thread may still
be computing on the recording, for seconds or more; the engine waits at most 2 s for the worker to confirm
(`worker-client.ts:261`, `:1028-1049`), then leaves a TAIL that holds the place until the worker confirms
(`:969-1021`). When the worker never confirms, the place stays held until the process ends and the transcription runs
again only at the next start (FR-828 point 1's remainder). The goal: when the lock answers, no process works on the
recording, and nothing of it is in any process's memory or under a name on disk.

---

## B. THE FACTS THIS DESIGN RESTS ON (checked in the code)

1. **How the worker is started today.** `startWorker` (`worker-client.ts:1506-1586`): argv is `$AO_WORKER_BIN` or
   `<venv python> -m ao_worker` with `cwd` = the worker's folder (`:1509-1518`); `spawn` with three pipes and
   `windowsHide` (`:1520-1532`), NOT detached; the token as one line on standard input, which then stays open for life
   (`:1533`); the environment is `workerEnv(process.env)` (`:1488-1500`): an allow-list that passes every `AO_*` name
   except `AO_WORKER_TOKEN`, `AO_PASSPHRASE`, `AO_SERVICE_TOKEN` (`:1477-1486`). `stop()` = close standard input,
   SIGTERM, SIGKILL after 5 s (`:1547-1556`). So Node already starts this exact program, packaged and in development.
2. **The service is a process group of its own** (`apps/desktop/src-tauri/src/service.rs:220`,
   `cmd.process_group(0)`). The shell's forced stop kills the whole group (`:311-322`) and waits until every member
   is gone (`:325-348`). A child that Node spawns without `detached` stays in that group: the shell's group kill reaches
   it. (The worker's OWN children leave the group, `jobs.py:150`, map section 3.)
3. **The packaged entry refuses unknown arguments** (`packaging/entry.py:100-120`). It accepts no argument (the
   worker), `--self-check`, and `-m ocrmypdf|gallery_dl`. A new mode needs one new branch there. `__main__.check_launch`
   refuses any argument (`ao_worker/__main__.py:94-98`), so the new mode is a new module, not a flag of `__main__`.
4. **The handler can run outside the job manager.** `transcribe.run(job, ctx)` (`transcribe.py:184`) needs a `Job`
   (`jobs.py:76-96`) and a `JobContext` (`jobs.py:106-158`). It starts no child and writes nothing except `out/` at
   the end (map 2.3; round 28's `returnText` removes that write for an encrypted project). The mapping of errors to codes
   without text lives in `JobManager._run` (`jobs.py:286-329`): messages are `"<ExceptionType> in <type>"`, never the
   exception's text.
5. **Job validation** is `app.validate_job` (`app.py:97-137`), reusable as is.
6. **The lock today.** `lockProject` aborts the project's lock stop synchronously (`repo/projects.ts:636-654`); the
   job's `onLock` (`worker-client.ts:683-688`) records the cut and calls `holdPlace(tmp)`. The route does NOT wait for
   anything after that: `void state.lockEncryptedNow(s, id, "lock")` then answers
   (`apps/library-service/src/routes/projects.ts:188-190`); `lockEncryptedNow` itself returns the key wipe's promise
   and the route does not await it (`state.ts:2886-2913`). **This is a fact the map does not state:** today "when the lock
   answers" means "when the synchronous part of the lock has run". This design adds an awaited step to the route.
7. **Where the job is ended today when the worker confirms**: `finally` in `runClaimed` (`worker-client.ts:851-873`):
   with `cut.ended` the folder is removed and `life.cutEnded` set; `run`'s `finally` then calls `reofferIfFree`
   (`:579-588`, `:385-392`), which offers the project's pending jobs if it is unlocked.
8. **The close.** `closeLibrary` interrupts each live transcription (`state.ts:1801-1804`), waits at most 5 s for the
   rest of the work (`:1827-1829`), then `workerClient.close()` (`:1831`). The app's quit: `shutdown` = `closeLibrary`,
   then the worker's `stop` (`state.ts:3385-3393`).
9. **Every transcription goes through `WorkerClient.runClaimed`**: the source and the rerun (`transcription-jobs.ts`),
   the link capture's step and the command line (`capture/link-capture.ts:417-441`, `:458-471`). The command line gets
   its client from `startMediaWorker` (`media-worker.ts:41-74`); the service builds its own with `workerClientFor`
   (`apps/library-service/src/state.ts:133-150`).
10. **Round 28's in-memory texts** (`fr-825-transcript-memory`, map 6.1): the param `returnText`, the `texts` in the
    result, `takeTexts` and `sealTexts` in the engine. This design keeps them and carries them on a pipe instead of an
    HTTP answer. It is built on top of that branch.

---

## C. THE DESIGN, step by step

### C.1 The life of one transcription's process

**Who starts it.** The engine, in `WorkerClient.runClaimed`, at the point where today it posts the job
(`worker-client.ts:739`), through a launcher given to the client (`WorkerClientOptions.jobProcess`, new). The launcher
lives in a new file `job-process.ts`. When the option is given, every `audio.transcribe` job runs in its own process;
the other job types go to the long-lived worker as today.

**With what.**
- argv: `[$AO_WORKER_BIN, "--one-job"]`, or `[<venv python>, "-m", "ao_worker.one_job"]` with `cwd` = the worker's
  folder (the same resolution as `startWorker`, `:1509-1518`, factored into one function `workerArgv(mode)`). No path of
  any project is on the command line: other processes of the same user can read a command line with `ps`.
- `spawn` with `stdio: ["pipe", "pipe", "pipe"]`, `windowsHide: true`, NOT detached (fact B.2: it stays in the
  service's process group).
- the job as ONE line on standard input: `{"type":"audio.transcribe","input":<in/ copy>,"output":<tmp/out>,"params":{...,
  "returnText": true when encrypted}}`. Standard input is then left open: it is the life line.

**What it inherits.** Nothing it does not need.
- Environment: a NEW, narrower allow-list `jobProcessEnv(env)`, not `workerEnv`: `PATH`, `HOME`, `USER`, `LOGNAME`,
  `LANG`, `LANGUAGE`, `LC_*`, `TZ`, the Windows system names (`SYSTEMROOT`, `WINDIR`, `USERPROFILE`, `LOCALAPPDATA`,
  `APPDATA`, `PROGRAMDATA`, `COMSPEC`, `PATHEXT`), `XDG_CACHE_HOME`, `AO_MODELS_DIR`, `AO_WORKER_LOG_LEVEL`,
  `AO_FAKE_SPEECH_CONTROL` (inert without the test fake), plus `PYTHONUNBUFFERED=1`; and `TMPDIR`/`TEMP`/`TMP` set to
  the job's own folder `tmp/` (0700, removed at the lock). Not passed: `AO_TOOLS_DIR`, `AO_GALLERYDL_LIB`, proxies,
  certificate paths (the child makes no network call), any token, the passphrase.
- Keys: none. The key copy stays in the engine (`worker-client.ts:630-634`). The child reads only the decrypted copy in
  `in/` that the engine made (decision 38 unchanged).
- Open files: none but the three pipes. Node (libuv) opens its files and pipes close-on-exec; test K12 checks it on
  Linux (`/proc/self/fd`), because the claim is from knowledge of libuv, not from this repository.
- Paths: only its own `in/<name>` and `out/`, inside its own `.tmp/worker-<id>/`.

**What the child does** (`ao_worker/one_job.py`, new, about 150 lines):
1. First: `resource.setrlimit(RLIMIT_CORE, (0, 0))` (no core file can ever hold the recording); on Linux only,
   `prctl(PR_SET_PDEATHSIG, SIGKILL)` through `ctypes`, then a check that the parent is still the one that started it.
2. Moves the life line off descriptor 0 exactly as `__main__.main` does (`__main__.py:124-131`), reads ONE line (at most
   1 MiB, the worker's `MAX_BODY`), parses it, checks `type == "audio.transcribe"` and `validate_job` (`app.py:97`).
   A refusal: one line `{"event":"refused","error":{"code":"INVALID_REQUEST",...}}`, exit 2.
3. Starts the life-line thread: it blocks in `os.read` on the life line; at its end it calls `os._exit(70)`. No clean
   shutdown: there is nothing to keep, and a clean shutdown would wait for an uninterruptible step.
4. Prints `{"event":"accepted"}`.
5. Builds a `Job` and a `OneJobContext` (a subclass of `JobContext`): `progress(v)` prints `{"event":"progress",
   "value":v}` when the whole percent changes; `check_cancelled` never raises (a cancel is a kill); `popen` raises
   `JobError("INTERNAL", ...)` (a transcription starts no child, and a child in a new session would escape the kill).
6. Runs `transcribe.run(job, ctx)` through `jobs.execute(job, handler)` (new: the body of `_run`'s error mapping,
   `jobs.py:289-311`, moved into a function both use; `_run` calls it, unchanged in behaviour).
7. Prints ONE last line: `{"event":"done","result":{output, meta, texts?}}` or `{"event":"failed","error":{code,
   message}}`, with `ensure_ascii=True` (one line, whatever the text), flushes, exits 0.

**How it reports progress.** The lines of point 5. The engine reads standard output with `readline`, forwards each
progress value to `job.onProgress` (as `poll` does today, `worker-client.ts:911-918`).

**How it hands over its result.** On the pipe, in memory. For an encrypted project the two texts are in the `done`
line, exactly as round 28's `texts`; the engine runs round 28's `takeTexts` and `sealTexts` on them. Nothing is a file.
A plain project's child writes `out/` as today (no change to publishing). No line length cap (round 28's ruling: a cap
would fail a long interview; about 30 MB at worst, design FR825P4 B15).

**How it ends.** Normally: the `done` line, exit 0. The engine uses a result ONLY when it has (a) one parsed `done`
line, (b) end of standard output, and (c) the exit with code 0. So at every store no transcription process is alive.
Any other end is a failure (C.3, question f).

**At most two at once.** The worker allows two media jobs at once today (`jobs.py:23`). The engine keeps the same number
for transcription processes, process-wide: a slot counter in `job-process.ts`. A job waiting for a slot has its
`queued` line, no process, and waits on a promise that its stop (lock, destruction) or its signal (cancel, close) ends.

### C.2 THE LOCK

**The order of steps.**

1. `lockProject` aborts the project's lock stop (unchanged, `projects.ts:647-650`). Synchronously, in the job's `onLock`
   (`worker-client.ts:683`, extended):
   a. `cut.at`, `cut.by = "lock"` (unchanged);
   b. NEW: if the job has a process, `proc.kill("SIGKILL")` (synchronous: the signal is sent before `kill` returns);
      if it is between "slot granted" and "spawned", the spawn is not made (C.9, step R3: the stop is checked in the same
      tick as `spawn`, and the process is registered in that tick);
   c. POSIX: `holdPlace(tmp)` as today (the names go, an empty file holds the place). On Windows see C.8.
2. `lockAtOnce` wipes the ring's key (unchanged).
3. NEW, in the service's `lockEncryptedNow` (`state.ts:2886`): it also returns
   `s.workerClient?.processesEnded(id)`, a promise that resolves when every transcription process of that project has
   EXITED (Node's `exit` event, which comes after the operating system reaped it), or when `LOCK_CANCEL_BOUND_MS` (2 s)
   has passed since the lock, whichever is first. It never rejects.
4. NEW, the lock route (`routes/projects.ts:188`): `await state.lockEndsJobs(s, id)` (that promise only; NOT the key
   wipe's promise, which R386 b says the answer does not wait for), then `publishState`, then the answer.
5. After the exit (normally before the answer): in `runClaimed`, `cut.ended = true`; the journal's line `cancelled` /
   `PROJECT_LOCKED`, job kept (unchanged, `cancelForLock`, `:956-959`, sealed with the job's key copy); the key copy
   dropped; `finally` removes the empty file and frees the name (the existing `cut.ended` branch, `:866-871`); no tail.

**The guarantee when the lock answers.** Each transcription process of the project has been sent SIGKILL and has
exited and been reaped: it runs no instruction and its memory is returned to the system (the system clears a page before
giving it to another process; macOS encrypts swap). The decrypted copy and anything in `out/` have no name (as today).
The only open handle on the decrypted copy was the dead process's: it is closed. The engine's own memory holds no audio
(it never reads it; it only decrypts through a stream into the file) and, for a job cut before its `done` line was read,
no text.

**The bound.** At most 2 s (the existing bound). A process that has not exited by then is one stuck in the kernel (for
example a read on a network disk that hangs). Then the lock answers anyway (the lock's bound stays, Part 0 point 1); the
job's place stays held (the empty file and `heldTemp`); the job's `finally` waits for the exit with no key and no
content (a "wait for exit" in place of today's polling tail); at the exit the name is freed and the project's jobs are
offered again if it is unlocked (`reofferIfFree`). The exit always comes: SIGKILL cannot be caught.

**The working copy and the work folder.** Names removed synchronously at the lock (as today). The blocks of the
decrypted copy are freed when the last handle closes, which is now the moment the process dies. Part 0 (overwrite after
the answer through a handle opened before the unlink) is designed on top of this one (FR-828 entry, R931). It hooks in at
step 1c: `openForOverwriteSync` before `holdPlace`, `overwriteDetachedSync` after the exit. This design makes it simpler:
when the overwrite runs, no other process holds the file.

**What a person sees.** As today: the transcription line shows the stored sentence "The project was locked before the
transcription could finish, so nothing was saved. It runs again when the project is unlocked."
(`apps/library-service/src/transcriptions.ts:46`). That sentence becomes true in every case (point 1). The lock button
may answer a few milliseconds later than today (at most 2 s in the stuck case): question O2.

### C.3 The other ends

| Event | Engine | The child | Left behind |
|---|---|---|---|
| **The person's cancel** | `Transcriptions.cancel` aborts `job.signal` (unchanged, `transcriptions.ts:227-237`); the own-process path kills at once (SIGKILL) and waits for the exit, unbounded (it always comes; the screen says "Stopping the transcription…" until then, as today) | dead | journal `cancelled` `CANCELLED` (unchanged); folder removed after the exit; nothing held |
| **Destruction of the recording while it runs** (FR-834) | `onDestroy` (`:693-700`) also kills; `setAsideAndHold` unchanged; the job ends at the exit; `endJobsOn` waits for that end (bounded, unchanged); the set-aside folder is overwritten AFTER the exit (R891: never under running work) | dead | the overwrite is real: no process holds the copy |
| **The library's close** | `closeLibrary` interrupts (unchanged): kill, wait for the exit; the job stays pending (an interrupt is not recorded, `:845`); NEW: `WorkerClient.close()` also kills any transcription process still alive and waits for the exits (bounded 2 s) before it resolves | dead | folder removed after the exit (closes the map's open fact P8 for transcriptions); runs at the next open |
| **The app's quit** | `shutdown` → `closeLibrary` (above) → the worker's `stop`; if the service hangs, the shell kills its process group after 10 s, which holds the transcription processes (B.2), and waits until they are gone | dead | journal pending; runs at the next open |
| **The service crashes or is killed** | — | the life line ends (the kernel closes the service's pipe ends): the life-line thread calls `os._exit(70)`. Linux also: `PR_SET_PDEATHSIG`. And the shell, when it stops the service's group, finds the child in it | the decrypted copy stays NAMED on disk until the next writable opening's sweep (as today: decision 38; noted in F) |
| **The worker (long-lived) crashes** | no effect on a transcription | — | — |
| **The process ends by itself without a result** (out of memory, a crash) | `failed` `FAILED` (question f) | gone | existing sentence "The transcription could not be finished, and nothing was saved. Try again." |

**The life line's weak spot.** `os._exit` is called from a Python thread: it needs the interpreter lock. If the main
thread is inside native code that holds the lock, the exit waits for that call to end. faster-whisper's decode is a
Python loop over frames, and the recognition library is expected to release the lock while it computes; this is not
checked here and is press point PP2. The engine's kill does not depend on this: only the service-crash case does.

### C.4 After the lock: the job offered again at the unlock, exactly once

- The journal: the lock writes `cancelled` / `PROJECT_LOCKED` with the job kept (unchanged form, R850 (A), R379). No
  new field.
- In the normal case the process exits within milliseconds, before the lock answers; the place is freed then. An unlock
  after the answer finds nothing held: `afterUnlock` (`routes/projects.ts:173`) runs `resumePending(projectId)` as today,
  which claims the record once (`claimJobRecord`) and runs it.
- In the stuck case (exit after the bound) the unlock finds the place held (`heldTemp`, `worker-client.ts:566`) and
  passes over the job; at the exit, `run`'s `finally` calls `reofferIfFree` (unchanged path, `life.cutEnded`), which runs
  it if the project is unlocked. If both offers race, the journal claim lets exactly one run (R142, R857). R866's "once
  per released job where once per project would do" stays harmless and listed.
- Lock, unlock, lock in quick succession (R869 3): each lock kills whatever process runs; each run is a fresh claim.

### C.5 The cost

- **What is paid per transcription.** (a) the start of the program and its imports (numpy, the recognition library,
  onnxruntime, PyAV): unmeasured; I expect one to three seconds on a recent Mac with a warm disk cache, which is a guess;
  (b) the speech model loaded every time (today only at the first job or a change of model, `transcribe.py:118-134`):
  the file is 484 MB (small), 1.53 GB (medium, the default, `transcribe.py:24-28`), 3.09 GB (large-v3)
  (`toolpins.py:95-110`); reading it is fast once the system's file cache holds it; the conversion to int8 at load costs
  more: unmeasured, I expect seconds, not minutes; (c) memory: each process holds its own model copy; two at once hold
  two (today they share one); (d) decode, voice filter and recognition cost the same as today.
- **Is it acceptable.** A transcription of an hour's interview takes minutes to tens of minutes; a few seconds more per
  transcription is small. For a transcription list of many short recordings it adds up (twenty clips: maybe a minute
  more). It is acceptable if PP3's numbers say "seconds"; if the load of `medium` takes more than about 15 s, a spare
  process (below) is the remedy.
- **Kept warm.** In stage 1, nothing but the system's file cache, which the operating system keeps by itself and which
  holds the model file's pages (no project's data). Not built, listed as a later option: ONE spare process, started
  ahead when a transcription list has more items, that has done its imports and loaded the model named for the next item,
  and waits for its job line. It holds nothing of any project until it gets the job line; it ends after its one job.
  Rejected: one process for several jobs (even of one project): a recording's memory would meet the next one's, and a
  kill would cut both.

### C.6 The packaged Mac app

- **Can the packaged program be started a second time?** Node already starts it (B.1). This design starts it again with
  one new argument, `--one-job`, handled in `packaging/entry.py` beside `--self-check`. No `multiprocessing`, no child
  of the worker, no `freeze_support` path: the frozen program is simply run again. One-folder build: nothing to unpack
  (map 4, fact 4). Two copies run at once (the long-lived worker and one or two job processes): nothing in the
  repository suggests a single-instance rule, but it is not shown either.
- **Signing.** Today ad hoc, no hardened runtime, no entitlements (`apps/desktop/macos/signing.json`). Starting a signed
  program from Node needs no entitlement. Under Task 37g's hardened runtime the program may move from
  `Contents/Resources` to `Contents/Helpers` (`apps/desktop/README.md:484-486`): only `AO_WORKER_BIN` changes, and this
  design inherits it.
- **THE PRESS POINT (PP1), before anything is built.** On a Mac, with the CURRENT packaged app (no new code): from a
  `node -e` script, start the packaged `ao-worker` twice at once (two tokens), submit a transcription of a 10-minute
  recording with `medium` to one, and while it is inside `model.transcribe` send it SIGKILL. It passes when: both copies
  started and answered `/health`; the killed copy's `exit` event comes within 200 ms of the kill; the other copy still
  answers. This proves the three things the design needs on a Mac: a second running copy, a kill that ends native work at
  once, and an exit Node sees. (The `--one-job` mode itself is then proved by the smoke test, stage 4.)
- **If PP1 fails.** If two copies cannot run at once: STOP; this starting point does not work on the Mac; the other
  design (a child inside the worker) has the same need (two processes of the same program), so report to the coordinator
  before either is built. If the exit takes longer than 200 ms but less than 2 s: build, and record the measured number.
  If it takes longer than 2 s: STOP and report: the lock would answer at the bound with the place held in the common case,
  which is today's tail.
- **PP2 (development machine, any OS).** A 20-line script in the venv: load `small`, start a transcription in the main
  thread, close standard input from the parent at each stage (decode, voice filter, model load, inside
  `model.transcribe`, a segment step); measure the time to exit through the life-line thread. Passes under 1 s at every
  stage. If one stage holds the interpreter lock for longer: the service-crash case is bounded by that stage; record it
  and list it (the engine's kill, the lock's guarantee, are not affected).
- **PP3 (Mac).** Time `ao-worker --self-check` (imports) and a fresh `WhisperModel(...)` load of small, medium and
  large-v3, int8, ten times each; peak memory of one process with medium on a one-hour recording (`/usr/bin/time -l`).
  Decides question O1 and whether the spare process is needed.

### C.7 Other job kinds

Out, and they stay in the long-lived worker:
- `pdf.ocr`, `video.proxy`, `capture.download`: their long work is already a CHILD (ocrmypdf, ffmpeg, yt-dlp or
  gallery-dl) that a cancel kills (`jobs.py:258-262`, map 4). A lock ends them within the worker's grace.
- `image.proxy`: decodes in the worker's thread (`image_proxy.py:50-70`); a large raw photo's decode cannot be
  interrupted either. Seconds, not minutes. Listed, not built. The launcher is written per job type
  (`OWN_PROCESS: ReadonlySet<WorkerJobType>`), so adding it later is one entry plus its handler in `one_job.py`.
- Tool installs: hold no project data.

### C.8 Windows later: what this design must not rule out

- The kill: Node's `kill()` on Windows ends the process at once (TerminateProcess). No signal grace is needed.
- The order: Windows cannot remove the name of a file a process holds open (`tmp-registry.ts:39`). So on Windows
  `onLock` must NOT remove names synchronously while the process lives: it kills, and the removal runs on the `exit`
  event, BEFORE `processesEnded` resolves; the route's await (C.2 step 4) makes "no name when the lock answers" hold on
  both systems. This design gives that order a place (one platform branch in `onLock`); it is not built now.
- The life line is a pipe on every system. Windows has no process group kill from the shell (`service.rs:349-352`); a
  Windows job object with "kill on close" (made by the shell) is the later analogue.
- `ao-worker.exe --one-job`; no `fork` needed; no `multiprocessing`.
- `RLIMIT_CORE` and `PR_SET_PDEATHSIG` are skipped off POSIX/Linux.
- The texts: LF line ends (round 28's B16, unchanged).

### C.9 File by file

**`services/media-worker/ao_worker/jobs.py`**
- New `execute(job, handler, cancel_after_return) -> (status, result, error)`: the try/except of `_run`
  (`:289-311`) moved, unchanged. `_run` calls it. No behaviour change (the existing tests pin it).

**`services/media-worker/ao_worker/one_job.py`** (new): C.1 steps 1-7. `main() -> int`. `OneJobContext(JobContext)`.
Logs to standard error, counts only (as `transcribe.py:256-257`).

**`services/media-worker/packaging/entry.py`**: `if args == ["--one-job"]: from ao_worker.one_job import main as
one_job_main; return one_job_main()`. The usage line names it (developer text).

**`services/media-worker/README.md`**: the mode, its line protocol (developer documentation).

**`packages/library/tests/fixtures/fake-speech/ao-worker`** (test fixture): when `$1` is `--one-job`, exec
`python -m ao_worker.one_job`; else as now.

**`packages/library/src/job-process.ts`** (new, about 250 lines)
- `workerArgv(mode: "worker" | "one-job"): { argv: string[]; cwd?: string }` (moved from `startWorker`, which calls it).
- `jobProcessEnv(env)`: C.1's allow-list.
- `interface JobProcess { pid: number; lines: AsyncIterable<OneJobEvent>; exited: Promise<{ code: number | null;
  signal: string | null }>; kill(): void }`.
- `interface JobProcessLauncher { start(line: OneJobRequest): JobProcess }` and `defaultJobProcessLauncher()`.
- The slot counter: `acquireSlot(stop: AbortSignal): Promise<() => void>` (two slots; rejects at the stop).
- `jobProcessSeams` (test only): `beforeSpawn`, `afterSpawn`, `afterAccepted`.
- `kill()` = `child.kill("SIGKILL")` on POSIX, `child.kill()` on Windows; never throws.

**`packages/library/src/worker-client.ts`**
- `WorkerClientOptions.jobProcess?: JobProcessLauncher`; `OWN_PROCESS = new Set(["audio.transcribe"])`.
- A per-client map `procs: Map<jobId, { projectId; proc?: JobProcess; exited: Promise<void> }>`.
- `runClaimed`: everything up to the decryption and `outDir` unchanged. Where the job is posted (`:733-775`), when
  `this.jobProcess && OWN_PROCESS.has(job.type)`, the new private `runOwnProcess(...)` replaces the post, the
  `running` line, `poll` and `endForLock`:
  - R1 `await endIfCut()`; `release = await acquireSlot(stop)`.
  - R2 `await endIfCut()`; the caller's signal checked.
  - R3 in ONE synchronous step: `if (stop.aborted || job.signal?.aborted) → no spawn`; else `proc = launcher.start(...)`;
    `procs.set(id, ...)`; `cut.posted = true`. (No `await` between the check and the registration.)
  - R4 the job's signal and `stop` each get a listener that calls `proc.kill()`; `onLock` and `onDestroy` call it too.
  - R5 read lines: `accepted` → `transition(id, "running")`; `progress` → `onProgress`; `refused`/`failed` → error;
    `done` → keep the result. Any line that is not one of these → `FAILED`.
  - R6 `await proc.exited` ALWAYS (never only the bound), then `cut.ended = true`, `release()`, `procs.delete(id)`.
  - R7 the outcome, in this order: cut by a destruction → `JobEndedByDestructionError`; cut by the lock →
    `cancelForLock`; the caller's signal → interrupt or `CANCELLED` (as `:776`); `done` + end of output + exit code 0
    → the state `{status: "done", result}` handed to the existing code after `poll` (`:777` on), so `takeTexts`,
    `endIfCut`, the guarded write, `sealTexts`/`publish`, `finish` and the `done` line run unchanged; `failed` →
    `workerError`; anything else → `WorkerJobError("FAILED")`.
  - The `finally` (`:851-873`): for an own-process job `cut.ended` is set only after R6, so `cut.at && cut.posted &&
    !cut.ended` (a tail) is reached only if `runOwnProcess` returned before the exit, which it does only in the stuck lock
    case: there the "tail" is `proc.exited.then(() => { releasePlace(tmp); this.reofferIfFree(projectId); })`, no key,
    no polling.
- In the stuck lock case `runOwnProcess` stops waiting at the bound: `Promise.race([proc.exited, boundFrom(cut.at)])`
  in place of R6 when `cut.by === "lock"`. A destruction waits for the exit (bounded by `endJobsOn`, unchanged).
- `processesEnded(projectId: string): Promise<void>`: all `exited` of that project's entries, raced with the bound from
  the latest cut. Never rejects.
- `close()`: kills every entry, waits for their exits (bounded 2 s), then as now.

**`apps/library-service/src/state.ts`**
- `workerClientFor(...)` passes `jobProcess: defaultJobProcessLauncher()` (the provider gets `jobProcess` in
  `ServiceWorker`, so tests can give a stand-in).
- `lockEndsJobs(s, id): Promise<void>` = `s.workerClient?.processesEnded(id) ?? Promise.resolve()`.

**`apps/library-service/src/routes/projects.ts`**: the lock route awaits `state.lockEndsJobs(s, id)` after
`lockEncryptedNow` (question b).

**`packages/library/src/media-worker.ts`**: the command line's client gets the same launcher.

**`services/media-worker/packaging/smoke_test.py`**: one transcription through `ao-worker --one-job` (the line
protocol), and one kill during it.

Unchanged on purpose: `transcription-jobs.ts`, `transcript-store.ts`, `job-journal.ts`, `tmp-registry.ts`,
`destroy-jobs.ts`, `repo/*`, `transcribe.py`, `app.py`, `packages/ui/*`, `transcriptions.ts` (its sentences).

---

## D. WHAT EACH BAD MOMENT DOES

Steps: **S1** slot → **S2** spawn → **S3** `accepted` → **S4** recognition → **S5** `done` line → **S6** exit 0 →
**S7** `takeTexts`, sealed write, `finish` → **S8** `done` line in the journal → **S9** `finally`.

| Moment | Today | This design |
|---|---|---|
| Lock at S1 (waiting for a slot) | (queued in the worker) | no process ever; cancelled-locked, kept |
| Lock between the check and the spawn | — | impossible: R3 is one synchronous step |
| Lock S2-S5 | one cancel; the thread runs on to its next check; a tail if no confirmation in 2 s | killed; exit awaited before the answer; place freed; rerun at the unlock |
| Lock S5-S6 (the result line read) | (the GET's answer; FR-863: a cut answer holds the place to the next start) | killed; the line discarded; place freed; rerun at the unlock |
| Lock S7-S9 | unchanged (round 28's rows) | unchanged; no process alive |
| Cancel S2-S5 | one cancel; "Stopping…" until the thread checks | killed; ends within milliseconds |
| Destruction S2-S5 | one cancel; overwrite after the end (bounded wait) | killed; overwrite after the exit |
| Close S2-S5 | interrupt; a cancel; plain `in/` until the answer | killed; folder removed after the exit; pending |
| Service crash S2-S6 | the worker ends at its life line (clean, up to 5 s for threads) | the child ends at its life line (`os._exit`), bound PP2 |
| Child ends without result | (worker crash: pending, rerun at next start) | `failed` `FAILED` (question f) |
| `done` line then exit 1 | — | `FAILED` |
| Lock and the exit not seen in 2 s | the tail | the lock answers at the bound; place held until the exit; then rerun if unlocked |

---

## E. WHERE THIS STARTING POINT IS WEAK, and what the other would do better

The other starting point: the long-lived worker starts a child of itself for each transcription and kills it at a
cancel; the engine keeps its HTTP protocol.

Weak here, better there:
1. **Process handling in two languages.** The worker already knows how to start, group, kill and clean up a child
   (`jobs.py:140-200`, `child_env`, `kill_tree`, Windows `taskkill`). This design writes a second, smaller version in
   Node. The other design reuses the Python one.
2. **A second transport in the engine.** `runClaimed` gets a second path beside the HTTP post/poll/cancel/tail, and the
   engine tests need a second kind of stand-in (a child program speaking lines). The other design changes no engine
   protocol: the 42 lock tests and the service tests stay meaningful as they are, and the engine diff is near zero.
   This is the larger cost of my starting point, in lines and in review effort.
3. **Two schedulers.** Today the worker's two slots govern all media work. Here transcriptions get their own two slots;
   up to two transcriptions plus two OCR or viewing-copy jobs can run at once. The other design keeps one queue.
4. **The worker's environment** (models folder, log level) must be passed again from Node; the other inherits it.
5. **Two production paths for a while.** The HTTP transcription path stays (tests, and as code) until removed.

Strong here, weaker there:
1. **The confirmation is the exit itself, seen by the process that answers the lock.** No HTTP round trip, no tail, no
   reliance on the worker answering. In the other design the engine still learns of the end by asking the worker; a
   worker busy or wedged (the HTTP server's threads, a GIL-holding step in another job) can delay the answer, so the
   engine keeps the tail and its "held until the next start" case.
2. **One hop to the parent.** A service crash ends the child through its own life line. In the other design the chain
   is service → worker → child; the worker's children are started in a new session (`jobs.py:150`), so a worker killed
   with SIGKILL leaves the child running unless a second life line is added, and the shell's group kill does not reach it
   (map section 3).
3. **The shell's group kill reaches it** (fact B.2).
4. **No token, no port, no forget-at-GET** for transcriptions: FR-863's loss (a cut answer) disappears for them.
5. **Windows order**: the engine can order "kill, wait for the exit, then remove the names", which Windows needs.
6. **Packaging**: the same program started the same way by Node, one new argument. (The other design's
   "worker starts itself" also exists already, for ocrmypdf, so this is a small difference.)

**My verdict on my own starting point.** It is the right one for the guarantee the owner asked for ("when the lock
answers, no process is still working"): the engine that answers is the one that waits for the death. It is the more
expensive one to build and to test, by roughly the engine half of section I. If the judge weighs cost first, the other
is cheaper; if the guarantee and the crash case come first, this one.

---

## F. WHAT IS NOT BUILT (to be listed)

- **F1. Part 0's overwrite** of the working copy after the answer: designed on top of this (hook at C.2 step 1c).
- **F2. The decrypted input copy on disk** for the job (decision 38). A later option this design opens: give the child
  the decrypted bytes through a fourth pipe instead of a file; needs PyAV to read a pipe without seeking (not every
  format allows that). Not built.
- **F3. A service crash** leaves the decrypted copy named until the next writable opening (today's behaviour).
- **F4. The spare warm process** (C.5).
- **F5. `image.proxy` in its own process** (C.7).
- **F6. Removing the long-lived worker's `audio.transcribe`** once every test uses the new path (question d).
- **F7. The Windows half** (C.8): the deferred removal, job objects.
- **F8. Core files of the long-lived worker**: the child sets `RLIMIT_CORE` to 0; the worker does not (question i).
- **F9. FR-864** (a second store after a crash between commit and `done` line): unchanged, not widened.
- **F10. The service-crash exit bound** depends on PP2.

---

## G. TESTS FIRST (each written and seen to fail before the code)

### G.1 Worker (pytest), new file `services/media-worker/tests/test_one_job.py`

In-process tests call `one_job.main()` with the descriptors replaced by pipes and `transcribe.run` monkeypatched in
the test process; the subprocess tests run `python -m ao_worker.one_job` with the fake `faster_whisper` folder on
`PYTHONPATH` (the e2e fake, `packages/library/tests/fixtures/fake-speech`).

- **J1 `test_one_job_answers_accepted_progress_and_done_with_texts`**: one job line with `returnText: true`: the lines
  are `accepted`, progress values rising, ONE `done` whose `result.texts` has exactly the two names; exit 0; nothing
  under the job's folder. Catches: a file written; the `done` line before `accepted`; two result lines.
- **J2 `test_one_job_refuses_other_job_types`**: `image.proxy` → `refused`, exit 2, no handler called.
- **J3 `test_one_job_validates_like_the_worker`**: `model: "huge"` → `refused` `INVALID_REQUEST`. Catches skipping
  `validate_job`.
- **J4 `test_one_job_failure_carries_no_text`**: the handler raises `ValueError("Kumasi market words")`: `failed`
  `INTERNAL`, message `ValueError in audio.transcribe`; the words absent from standard output AND standard error.
- **J5 `test_one_job_ends_at_end_of_input_while_busy`** (subprocess, fake held via `AO_FAKE_SPEECH_CONTROL`): close
  the child's standard input: the child exits within 1 s, code 70, no result line. Catches a missing life-line thread;
  a clean shutdown that waits for the handler.
- **J6 `test_one_job_refuses_children`**: `ctx.popen([...])` raises `JobError`. Catches a `popen` left as the base's.
- **J7 `test_one_job_sets_no_core_files`**: after `one_job.harden()`, `resource.getrlimit(RLIMIT_CORE) == (0, 0)`
  (POSIX only).
- **J8 `test_one_job_line_size_is_bounded`**: a 2 MiB first line → `refused`, exit 2.
- **J9 `test_execute_maps_errors_as_run_did`**: `jobs.execute` with each exception kind gives the same tuple `_run`
  gave; the existing `test_api.py` and `test_transcribe_cancel.py` stay unedited and pass.
- In `tests/test_packaging_entry.py`: **J10 `test_entry_accepts_one_job_exactly`**: `["--one-job"]` dispatches to
  `one_job.main`; `["--one-job", "x"]` and `["--one_job"]` → 2.

### G.2 Engine (vitest), new file `packages/library/src/fr828-own-process.test.ts`

Two stand-ins (test code): (1) `tests/fixtures/job-process-standin.mjs`, a Node program speaking the line protocol;
by its env (`STANDIN_MODE`) it holds until released, answers malformed lines, exits without a result, traps SIGTERM,
reports its env, argv, cwd and open descriptors into a marker file named by its pid, and keeps its input file open
while it holds; (2) a pure fake `JobProcessLauncher` whose `exited` the test resolves by hand. Harness from
`fr825-worker-lock.test.ts` (`plainFiles`, `journal`, `until`, `heldTemp`).

- **K1 "a lock kills the job's process and its end is awaited"**: encrypted project, stand-in holding; `lockProject`;
  `await client.processesEnded(pid's project)`: `process.kill(pid, 0)` throws `ESRCH`; no plain file under the library;
  journal `cancelled` `PROJECT_LOCKED`, job kept; `heldTemp` lacks the name; `tailsEnded()` resolves at once.
- **K2 "processesEnded waits for the exit, not the kill"** (fake launcher, exit 300 ms after `kill`): resolves no
  earlier than the exit.
- **K3 "the kill cannot be refused"** (stand-in traps SIGTERM): dead within 200 ms.
- **K4 "a process that does not exit within the bound"** (fake, no exit): `processesEnded` resolves at 2 s (±200 ms);
  the name stays held; then the fake exits with the project unlocked: the name is freed, the re-offer is called once.
- **K5 "lock and unlock within two seconds: it runs again at that unlock, once"** (FR-828 point 1): one claim line,
  one `finish`, one `done` line.
- **K6 "a lock during the spawn"** (`jobProcessSeams.afterSpawn` locks): killed; never recorded `running`; cancelled,
  kept.
- **K7 "a lock before the spawn starts nothing"** (`beforeSpawn` locks): the launcher's start count is 0.
- **K8 "a lock while waiting for a slot"**: two held jobs fill the slots; a third of another project waits; its
  project is locked; release the two: the third never spawns; cancelled-locked, kept.
- **K9 "the person's cancel kills and records cancelled"**: `CANCELLED`; folder gone; pid dead when `submit` rejects.
- **K10 "a destruction overwrites after the exit"** (`fr834` shred seam): at the shred of the set-aside folder,
  `process.kill(pid, 0)` throws `ESRCH`; certificate written; job ended for good.
- **K11 "close ends every job process before it resolves"**: pids dead when `close()` resolves; jobs pending.
- **K12 "the job process inherits nothing it does not need"**: the parent's env has `AO_PASSPHRASE`, `AO_WORKER_TOKEN`,
  `AO_SERVICE_TOKEN`, `AO_TOOLS_DIR`, `HTTPS_PROXY`: none in the child; argv holds no path under the library; `cwd` is
  not a project folder; on Linux the child's open descriptors are only 0, 1, 2 (while the parent holds the index open).
- **K13 "an encrypted project's texts travel on the pipe"**: no `OUT_MARK` in the clear under the library at any seam;
  stored files decrypt to the stand-in's text; the request line has `returnText: true`; the journal record has not.
- **K14 "a result is used only after a clean exit"**: one case each: `done` then exit 1; `done` then a second line;
  a line that is not JSON; exit 0 with no `done`; malformed `texts`: `FAILED`, nothing stored.
- **K15 "a process ended by someone else fails, it is not left pending"**: the stand-in SIGKILLs itself: `failed`
  `FAILED`; a later `resumePending` runs nothing.
- **K16 "progress reaches onProgress once per change"**.
- **K17 "a lock kills only its own project's processes"**: two projects; lock one; the other's pid alive and its
  transcription stored.
- **K18 "at most two processes at once"**.
- **K19 "a plain project's transcription also runs in its own process and publishes from out/"** (question e).
- **K20 "the parent's crash ends the child"** (needs the venv; skipped without it, saying so): a small Node script
  starts `python -m ao_worker.one_job` through `defaultJobProcessLauncher` with the fake held; the test SIGKILLs the
  script; the child's pid is gone within 2 s.

### G.3 Service (vitest)

- In `apps/library-service/src/fr825-service-lock.test.ts`: **K21 "the lock route answers after the transcription
  process has ended"** (a provider whose fake launcher exits 300 ms after the kill): the route's answer comes after the
  exit; nothing plain at the answer.
- **K22 "the service and the command line give the launcher"**: `workerClientFor` and `startMediaWorker().client`
  hold a `jobProcess`; with the default provider and a recording stand-in, a transcription reaches the launcher and the
  HTTP stand-in receives no `audio.transcribe`.

### G.4 End to end

- `e2e/whole-channel.spec.ts`: a held transcription (fake speech); lock: right after the lock answers, `liveMarkers`
  (`e2e/fixtures.ts:340-346`) counts 0 (the marker's pid is now the job process's).

### G.5 Existing tests that change

- `tests/fixtures/fake-speech/ao-worker`: the `--one-job` branch.
- `e2e/fixtures.ts`, the e2e specs that hold speech: the marker's pid is now the job process's; the fake's stack walk
  finds the `OneJobContext` (a `JobContext`), whose cancel event is never set; a held fake is ended by the kill.
- `packaging/smoke_test.py`: the `--one-job` transcription.
- `fr825-worker-lock.test.ts`, `fr834-*.test.ts`, `worker-client.test.ts`, `transcription-jobs.test.ts`: unchanged;
  they build clients without `jobProcess`, so they pin the HTTP path that stays (question d).
- Service tests that build clients through test providers: unchanged.

### G.6 Seams needed

`WorkerClientOptions.jobProcess`; `jobProcessSeams` (`beforeSpawn`, `afterSpawn`, `afterAccepted`, test only);
`processesEnded`; `ServiceWorker.jobProcess` in the service's provider; `one_job.harden()` as its own function.

---

## H. MUTATIONS a reviewer should try (each alone; each must fail a test by assertion)

- M1 `onLock` without the kill → K1, K5, E2E.
- M2 `processesEnded` resolving at the kill → K2, K21.
- M3 `kill("SIGTERM")` → K3.
- M4 the route not awaiting `lockEndsJobs` → K21.
- M5 freeing the held name at the bound in the stuck case → K4.
- M6 no re-offer at the late exit → K4; re-offer twice → K4 (count), K5 (one claim).
- M7 an `await` between the stop check and the spawn (R3) → K6, K7.
- M8 a slot granted without the stop checked → K8.
- M9 the cancel path left on HTTP → K9.
- M10 the destruction's overwrite before the exit → K10.
- M11 `close()` without killing → K11.
- M12 `workerEnv` instead of `jobProcessEnv` → K12 (`AO_TOOLS_DIR`); the input path in argv → K12; an extra stdio
  slot → K12.
- M13 `returnText` added to `stored` → K13.
- M14 using the result before the exit, or with exit code 1 → K14.
- M15 an unknown end treated as `WorkerUnavailableError` → K15.
- M16 one global kill (every project) → K17.
- M17 three slots → K18.
- M18 the launcher not wired in the service or the command line → K22.
- M19 `one_job` without the life-line thread → J5, K20.
- M20 `one_job` printing `str(e)` → J4.
- M21 `OneJobContext.popen` inherited → J6.
- M22 no `setrlimit` → J7.
- M23 `entry.py` accepting any `--one-job...` prefix → J10.

---

## I. STAGES, COMMITS, SIZE

| Stage | What | Commits |
|---|---|---|
| 0 | Probes PP1 (Mac, packaged), PP2 (dev venv), PP3 (Mac). No product code. A STOP point. | none (a report) |
| 1 | Worker: `jobs.execute`, `one_job.py`, `entry.py`, README; tests J1-J10 | 1 |
| 2 | Engine: `job-process.ts`; `WorkerClient` option and `runOwnProcess`; kills in lock, destruction, cancel, close; `processesEnded`; tests K1-K20 | 2 (launcher; client) |
| 3 | Service and command line: wiring, the route's await, the fake script, e2e; K21, K22 | 1 |
| 4 | Packaging: the smoke test's one-job run | 1 |

**Size.** Product: about 650 lines (Python about 200, TypeScript about 430, fixture script and README about 20) in 10
files. Tests: about 1 600 lines (TypeScript about 1 200 with the stand-in program, Python about 300, e2e about 50).
Agent work: half a day of probes (plus someone with a Mac: question for the coordinator), three to four days of
building, two to three days for the full process (fresh adversarial review with mutations, a fresh fixer, a second
look). About a week in all.

**A first safe stage.** Stages 1 to 3 without: the spare warm process, `image.proxy`, the Windows half, the removal of
the HTTP transcription path, Part 0's overwrite. Stage 4 must come before a build for the owner, because only it proves
the packaged mode. Nothing of stage 2 is shipped without stage 3's wiring test (K22): an engine path that the app does
not use would be a guarantee only on paper.

---

## J. WHERE A REVIEWER SHOULD ATTACK FIRST

1. **The gap between the stop check and the spawn** (R3) and the registration of the process with `onLock`: a lock in
   any microtask between them must still kill or prevent the process.
2. **`processesEnded` and the bound**: does it ever resolve before the `exit` event in the normal case; does a job that
   starts AFTER the lock (a resumed job on a locked project) slip past it (it must be refused before the spawn by the
   existing lock checks).
3. **What the child inherits**: env, descriptors (libuv close-on-exec is assumed), argv, cwd, the temp folder.
4. **The life line** under each uninterruptible stage (PP2), and whether anything in the recognition library holds the
   interpreter lock for long.
5. **The result's acceptance**: a `done` line then a crash; a partial line at a kill; a second line; texts.
6. **Re-offers**: lock, unlock, lock, unlock in quick succession; a stuck exit; two offers racing; the journal claim.
7. **The destruction's wait** with a process that dies late: never overwrite under a living process.
8. **The two transcription paths**: can any caller reach the HTTP path in the app (K22).

---

## K. QUESTIONS FOR THE COORDINATOR

- **a. How the child is talked to.** (a) a one-job mode with lines on pipes (this paper); (b) a second full HTTP worker
  per transcription (no new mode; keeps token, port and forget-at-GET, and its clean shutdown waits up to 5 s for an
  uninterruptible thread at a service crash). **Recommendation: (a)**: fewer parts, the exit is the confirmation, and
  the texts never touch a socket.
- **b. Does the lock route wait for the exit?** (a) yes, bounded by 2 s; (b) no, it answers once SIGKILL is sent.
  **Recommendation: (a)**: the owner's goal says "no process is still working" when it answers; the wait is normally
  milliseconds. Also asked of the owner in plain words (O2).
- **c. SIGKILL at once** for lock, cancel, destruction and close, no grace. **Recommendation: yes**: the child holds
  nothing to save; a grace would only lengthen the time it holds the recording.
- **d. The HTTP transcription path.** (a) keep it in stage 1 (the existing tests pin it), list its removal; (b) remove
  it now and move every transcription test to the new stand-in. **Recommendation: (a)**, with K22 pinning that the app
  never uses it.
- **e. Which projects.** (a) every transcription; (b) encrypted projects only. **Recommendation: (a)**: a destruction
  and a cancel need the kill in plain projects too, and one production path is easier to keep right.
- **f. A child that ends without a result** (not killed by us). (a) `failed` `FAILED`; (b) pending, run again at the next
  start (as a worker crash today). **Recommendation: (a)**: (b) can repeat an out-of-memory crash at every start.
  Asked of the owner in plain words (O3).
- **g. Slots.** Two transcription processes at once, process-wide, as the worker allows today; revisit after PP3.
- **h. The result used only after exit code 0.** **Recommendation: yes** (no store while a child lives).
- **i. Core files.** The child sets them off. (a) also the long-lived worker, in this branch; (b) list it.
  **Recommendation: (b)**: a separate small change.
- **j. Part 0's overwrite** stays its own design on top of this one (hook named in C.2). **Recommendation: yes.**
- **k. Who runs PP1 and PP3 on a Mac** (the Mac runner of the build, or the owner's machine with steps written for
  them). **Recommendation:** the build runner if it can run a `node -e` script against the packaged app; otherwise a
  written step list for the owner.
- **l. The Linux parent-death signal** (`PR_SET_PDEATHSIG`). **Recommendation: include** (three lines; development and
  test machines are Linux).

---

## L. QUESTIONS FOR THE OWNER (plain words)

- **O1. FOR THE OWNER. Two transcriptions at the same time, or one after the other?** Each transcription will now
  load the speech model for itself, so two at once use about twice the memory they use today.
  (a) two at once, as today (nothing changes on the screen; more memory);
  (b) one at a time (the second waits until the first is done; on most computers the total time is about the same).
  **Recommendation: (a)** unless the measurement on a Mac shows the memory is a problem.
- **O2. FOR THE OWNER. Should "Lock project" wait until a running transcription has fully stopped?**
  (a) yes: the button answers once the transcription's helper is gone (normally a fraction of a second; at most two
  seconds);
  (b) no: the button answers at once, and the helper is stopped a moment later.
  **Recommendation: (a)**: it is the promise you asked for.
- **O3. FOR THE OWNER. When a transcription's helper stops by itself** (for example the computer ran out of memory on a
  very long recording): (a) it is shown as not finished, with the existing words "The transcription could not be
  finished, and nothing was saved. Try again."; (b) it is tried again by itself each time the app starts.
  **Recommendation: (a)**: (b) could fail again and again without you knowing why.

---

## M. SENTENCES FOR THE OWNER

No new or changed sentence. The design reuses, unchanged:
- the transcription line after a lock: "The project was locked before the transcription could finish, so nothing was
  saved. It runs again when the project is unlocked." (`transcriptions.ts:46`), which now always holds;
- after a cancel: "The transcription was stopped before it finished. Nothing was saved." (`:45`);
- a failure (question f / O3): "The transcription could not be finished, and nothing was saved. Try again." (`:50`).

---

## N. WHAT I DID NOT CHECK

- I ran nothing: no test, no build, no probe. Every duration and memory figure in C.5 is a guess or a file size.
- That libuv opens every descriptor close-on-exec in the service (K12 checks it on Linux only); that the recognition
  library releases the interpreter lock while it computes (PP2); that two copies of the packaged program can run at once
  (PP1); that SIGKILL ends the packaged program within milliseconds on a Mac during native work (PP1).
- Round 28's branches were not read in their final state; `takeTexts` and `sealTexts` are taken from the map (6.1) and
  `design-FR825P4.md`.
- `afterUnlock` (`state.ts`) beyond its call in the unlock route; the whole of `transcription-list.ts`; how the screen
  shows a job waiting for a slot.
- Whether the shell restarts a crashed service and whether its `Drop` then kills the old group; the shell's behaviour
  when the shell itself crashes.
- Whether PyAV can decode from a pipe (F2).
- The `apps/cli` wiring beyond `media-worker.ts`.
- The relayed note "B, yes, b show as destroyed, but give an option to remove it by right clicking" does not bear on
  this design's choices; I did not act on it here.
