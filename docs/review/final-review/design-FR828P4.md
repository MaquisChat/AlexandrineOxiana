# FR-828 point 4: each transcription in a process of its own, ended by the engine (the judged design)

The judge's paper for FR-828 point 4 (the owner's "yes", Ruling R931), with what stays of point 1. It is built from
two designs: `design-FR828P4-a.md` ("A": the media worker starts a child per transcription) and `design-FR828P4-b.md`
("B": the engine starts a process per transcription), and the facts paper `design-FR828P4-map.md` ("the map"). Code
read in `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join` (branch `r27-join`, commit 4a42077), read only:
nothing was run, built or changed there. Paths are under `packages/library/src/` unless written in full; the
worker's are under `services/media-worker/`. Line numbers are those of 4a42077. Round 28's `fr-825-transcript-memory`
(cf2ee22, Ruling R932) is the base this is built on; its lines are cited from `design-FR825P4.md`, not from its code.

**Verdict in one paragraph.** B wins, with six grafts from A and three mends of my own. For every transcription the
ENGINE starts the media worker's program once more, in a new mode `--one-job`, gives it the job as one line on its
standard input, reads progress and the result as lines on its standard output, and keeps the standard input open as
the process's life line. A lock sends that process SIGKILL synchronously, inside `lockProject`, before the work
folder's name is removed. The lock route then waits (bounded by the existing 2 s from the lock) until every process
of that project has exited and been reaped and every job of that project has settled. The engine itself sees the
exit, so no answer from a third process is needed, no tail can stay "held until the next start", and the job runs
again at the unlock, once: what stays of point 1 is closed. The long-lived worker keeps OCR, viewing copies,
downloads and tool installs. No new sentence on any screen.

---

## A. THE FAULT, AND WHAT HAPPENS TODAY (verified, with lines)

### A.1 The fault

- A transcription is one THREAD of the long-lived worker (`ao_worker/jobs.py:278-284`). A cancel sets an event and
  kills the job's child processes (`jobs.py:244-264`); a transcription has no child (`transcribe.py:184-261` starts
  none). The thread sees the event only at its next `check_cancelled` (`jobs.py:116-118`).
- Between checks: the decode of the whole recording (`transcribe.py:197`), the voice filter (`:202`), a model load
  under `_model_lock` (`:205`, `:118-134`), the work inside `model.transcribe(...)` before it returns (`:211-217`),
  one step of the segment loop (`:219`). None can be cut. Ruling R852 point 2 saw one stage run 4 s.
- During these steps the worker's memory holds the decoded recording (64 KB per second of sound, map 2.3) and the
  partial text (`raw`, `:218`, `:227`); during the decode an open handle on the decrypted copy.
- So "Lock project" answers today while a process may still compute on the recording. The engine waits at most
  `LOCK_CANCEL_BOUND_MS` = 2 000 for the worker's word (`worker-client.ts:261`, `endForLock` `:1028-1049`), then a
  key-less tail holds the place (`:969-1021`); if the worker never confirms, the place stays held until the service
  ends and the rerun waits for the next start (FR-828 point 1's remainder, `:1009-1011`).

**The goal:** when "Lock project" answers, no process is still working on that project's recording, and no
decrypted copy or partial text of it is in any process's memory or on disk under a name.

### A.2 Facts this design rests on (each checked)

1. **Node already starts this program.** `startWorker` (`worker-client.ts:1506-1586`): argv `$AO_WORKER_BIN` or
   `<venv python> -m ao_worker` with `cwd` the worker's folder (`:1509-1518`); `spawn` with three pipes,
   `windowsHide`, NOT detached (`:1520-1532`); token on standard input, kept open (`:1533`); env `workerEnv`
   (`:1477-1500`): an allow-list that passes every `AO_*` name except three secrets.
2. **The service is a process group leader** (`apps/desktop/src-tauri/src/service.rs:217-221`,
   `cmd.process_group(0)`). The shell's forced stop sends SIGKILL to the group (`:313-322`) and waits until every
   member is gone (`:325-348`). A process Node spawns without `detached` is in that group.
3. **The lock route answers without waiting for anything** (`apps/library-service/src/routes/projects.ts:179-192`:
   `void state.lockEncryptedNow(s, id, "lock"); state.publishState(); return { unlocked: false };`). Ruling R386 (b)
   rules: "The service's lock route answers at once that the project is locked for reading." Waiting in the route
   changes the wording of that ruling for the HTTP answer only (question I.a).
4. **The lock's listener runs synchronously inside `lockProject`**: `onLock` (`worker-client.ts:683-688`) sets
   `cut.at`, `cut.by = "lock"` and calls `holdPlace(tmp)` (`tmp-registry.ts:34-46`: `rmSync` of the folder, an
   empty file in its place, the name in `heldTemp`). It is registered after `privateDir(tmp)` (`:711`).
5. **The job's `finally`** (`worker-client.ts:851-873`): with `cut.ended` it removes `tmp`, deletes the held name and
   sets `life.cutEnded` (`:866-871`); `run`'s `finally` (`:579-588`) then calls `reofferIfFree` (`:391-398`), which
   does nothing while the project is locked (`:393`).
6. **Every transcription goes through `runClaimed`**: source and rerun (`transcription-jobs.ts:47-126`), link
   capture's step and the command line (`capture/link-capture.ts:417-441`, `:458`).
7. **The packaged entry refuses unknown arguments** (`packaging/entry.py:96-120`): no argument (the worker),
   `--self-check`, `-m ocrmypdf|gallery_dl`. `__main__.check_launch` refuses any argument (`ao_worker/__main__.py:94-98`).
8. **The frozen program already runs as a second copy beside the worker:** OCR runs `sys.executable -m ocrmypdf`
   (`ocr.py:35-38`) unless `AO_OCRMYPDF_BIN` is set, and nothing under `apps/` sets it (grep: none); the smoke test
   runs `pdf.ocr` through the packaged worker (map 4, item 2). Whether that ran on the Mac runner: PP1 step 0.
9. **The close**: `closeLibrary` interrupts each live transcription (`state.ts:1801-1804`), waits at most 5 s
   (`:1827-1829`), then `workerClient.close()` (`:1831`; `worker-client.ts:361-366`).
10. **The worker's life line** is read on a private copy of descriptor 0, which becomes `/dev/null`
    (`__main__.py:124-131`); its end stops the worker (`:160-163`).
11. **`fromRecord`** shows a pending record as `queued` with `waiting` (`apps/library-service/src/transcriptions.ts:82-84`);
    the stored sentences are at `:45-53`. Every outcome below uses one of them.

---

## B. THE ATTACKS, and whether each lands

Each attack names the steps, then the verdict.

| # | Attack | On A | On B |
|---|---|---|---|
| B1 | **A child that outlives a killed parent and keeps the decrypted recording.** | Worker SIGKILLed: the child is not in a new session, so the shell's group kill reaches it at quit; otherwise only its pipe watcher (needs the child's interpreter lock) or Linux PDEATHSIG end it. **Lands partly** (macOS delay unknown). | Service SIGKILLed: the same pipe watcher (needs the interpreter lock) or PDEATHSIG. The long-lived worker's death does not matter. **Lands partly, one hop shorter.** Same residue in both; bounded by PP2. |
| B2 | **A kill that is only a signal when the lock answers.** | Stage 1: the lock answers at once; the kill comes one HTTP exchange later. Stage 2: the route waits for the worker's WORD that the child is reaped; a hung worker answers nothing; the lock answers at 2 s with no proof. **Lands for a hung worker.** | The route waits for Node's `exit` event (after `waitpid`). Only a process stuck in the kernel can outlive 2 s. **Fails** (the stuck case is named). |
| B3 | **A pipe that fills and blocks.** | Child's standard error inherits the worker's, which the service drains (`worker-client.ts:1537-1543`); standard output is read by the job thread. **Fails.** | B pipes the child's standard error and says nothing of reading it. A chatty library fills 64 KB and the child blocks forever in a write; a normal transcription never ends. **Lands.** Mended: standard error drained into a 20-line tail (C.3.1). |
| B4 | **A stray print of a library corrupts the line protocol.** | `dup2(2, 1)`: frames go on a private copy of descriptor 1. **Fails.** | Any non-protocol line is `FAILED`: a library that prints one line fails every transcription. **Lands.** Mended with A's `dup2` (C.2.2 step 2). |
| B5 | **A zombie.** | `p.wait()` before `cancelled` (A's L-P3 checks with `os.kill(pid, 0)`). **Fails.** | Node's libuv reaps every child before `exit` is emitted. **Fails.** |
| B6 | **A spawn that fails (program missing, not executable).** | Python `Popen` raises at once; caught as `INTERNAL`. **Fails.** | Node emits `error` and NO `exit`. B's R6 "await `proc.exited` ALWAYS" would wait for ever: the job never ends, its place stays claimed, the lock route waits its full bound each time. **Lands.** Mended: `exited` also resolves on `error` when no pid was given; the job ends `WorkerUnavailableError` (pending, as a gone worker today) (C.3.1). |
| B7 | **A result lost between the child's end and the store.** | The worker holds the texts until the GET; the GET forgets the job (FR-863); a lock cutting that GET leaves the place held. **Lands (FR-863 stays).** | The `done` line is read on the pipe; the store runs only after exit 0; a lock before the store is cancelled-locked and reruns, as today. Nothing is forgotten by a third party. **Fails.** |
| B8 | **The job offered twice or never after an unlock.** | With the route waiting for "settled" (A's C.3.1), once. Hung worker: the tail, as today, "held until the next start" can stay. **Lands for a hung worker.** | B's `processesEnded` resolves at the EXIT, before the run's `finally`: an unlock right after the answer finds the job still `claimed` and passes it over; `run`'s `finally` then re-offers (`reofferIfFree`, unlocked by then). Once, through the re-offer path. Journal claims stop a double run (R142, R869 3). **Fails, but by the narrower path.** Grafted: A's "settled" wait, so the normal path is the unlock's own (C.3.3). |
| B9 | **The frozen Mac app cannot start a second copy of itself.** | Needs `--transcribe-child` in `entry.py`. | Needs `--one-job` in `entry.py`. Same need. Fact A.2.8 makes it likely to work today (OCR). **Neither lands; PP1 proves it.** |
| B10 | **The model's load time makes short recordings slow.** | Paid per transcription. | The same. Neither measured. **Lands as a cost for both**; PP3 measures; F says when a warm spare is built. |
| B11 | **Memory with two jobs at once.** | Two children, two models (today one shared). Total media jobs stay 2 (the worker's slots). | Two models AND the worker's own 2 slots for OCR and viewing copies: up to four heavy jobs at once. **Lands harder on B.** Mended by a slot constant and an owner question (C.3.1, question for the owner 2). |
| B12 | **A destruction in the middle.** | The overwrite waits for the job's end, learned from the worker. **Fails** while the worker answers. | `onDestroy` kills; the job ends at the exit; the overwrite runs after (R891). **Fails.** |
| B13 | **A close in the middle.** | The worker kills on the cancel; `close()` does not wait for the child. | `close()` kills every process and waits for the exits (bounded). **Fails.** Closes the map's P8 for transcriptions. |
| B14 | **A lock in the gap between "slot granted" and the spawn.** | n/a | B's R3: check and spawn in one synchronous step; `spawn` is synchronous and sets `pid`. **Fails** (pinned by tests K6, K7). |
| B15 | **The unlock races the lock's answer.** | Covered by A's "settled". | Covered after the graft. **Fails.** |
| B16 | **A test that passes for the wrong reason.** | The pytest fake holds in `time.sleep`, which releases the interpreter lock, so L-P5/L-P6 pass even if a real native step would delay the watcher. **Lands** (a probe, not a test, can show it). | The same for J5 and K20. The engine tests run a Node stand-in, so they prove the engine, not the Python child. A lock test with a fake launcher whose `exited` resolves at the kill would pass M2 ("resolve at the kill"). **Lands unless** K2 resolves the exit later than the kill (kept) and PP2 holds the lock for real (C.6). |
| B17 | **A descriptor the child should not have** (the index database, another job's pipe). | Python `close_fds=True` closes every descriptor above 2. **Fails.** | libuv opens its own descriptors close-on-exec; SQLite and Node's `fs` open with close-on-exec too (knowledge, not read). **Not shown.** K12 checks on Linux; PP4. |
| B18 | **The worker's HTTP thread starved.** | The lock's proof needs the worker's HTTP answer. **Lands for a busy worker** (rare). | No HTTP on the lock path. **Fails.** |
| B19 | **The key wipe waited for by the route** (R386 b, R379). | A waits only for jobs. | B waits only for exits. Both keep the key wipe un-awaited. **Fails.** |
| B20 | **The command line or the link capture reaches the old path.** | Same door (HTTP); fine. | Two paths exist; a client built without the launcher silently uses the worker thread. **Lands as a risk.** Pinned by K22 (the service and command line give the launcher). |

Summary: B's attacks B3, B4, B6, B11 land and each has a small mend. A's B1, B2, B7, B8, B18 land in the case where
the worker is hung, busy or forgets a result; they cannot be mended inside A without giving the engine its own proof,
which is B.

---

## C. THE DECISION

| Criterion | A | B | Weight |
|---|---|---|---|
| Proof of death at the lock's answer | the worker's HTTP word | the `exit` event in the answering process | decisive: the goal's sentence |
| What stays of FR-828 point 1 | a hung worker still leaves "held until next start" | closed: SIGKILL always ends, the exit always comes | high: the ruling says point 4 settles point 1 |
| FR-863 (result forgotten at the GET) for transcriptions | stays | gone | medium |
| Parent crash chain | service → worker → child (two life lines) | service → child (one) | medium |
| Engine diff | ~70 lines | ~450 lines, a second transport | cost |
| Existing tests | unchanged | unchanged (they pin the HTTP path that stays) | equal |
| Concurrency | one queue | two queues (mended by a constant) | low |
| Windows order (kill, then remove the name) | through the worker | the engine orders it itself | low now |

**Decided: B as the base**, with these grafts from A: the private frame descriptor and `dup2(2, 1)` (A C.1 step 5);
the run map and `settledFor` (A C.3.1), so the route waits for the run to settle and not only for the exit; the
lock-then-unlock test (A L-E5) and the "only its own project" test (A L-E4); the smoke-test checks of a kill during a
long clip and of a killed parent (A C.2.6); the refusal of a token in the child's environment (A C.1 step 5). And my
mends: the drained standard error (B3), `exited` on a spawn error (B6), the slot constant with today's number (B11).
Not grafted: A's C.2.4 (a cancel after `done` drops the result in the worker) — no transcription goes through the
worker's HTTP path in the app any more; it is listed for FR-863 (question I.g).

---

## D. THE DESIGN TO BUILD, step by step

### D.1 The life of one transcription's process

| Step | Who | What |
|---|---|---|
| 1 | engine `runClaimed` | Unchanged up to `outDir` (`worker-client.ts:591-730`): policy, key copy, journal `queued`, work folder, decryption into `in/` (0600), `out/` (0700). |
| 2 | engine `runOwnProcess` (new) | `release = await acquireSlot(AbortSignal.any([stop, job.signal]))`; then `await endIfCut()` and the caller's signal checked. |
| 3 | engine, ONE synchronous step | If `stop.aborted` or `job.signal?.aborted`: no spawn. Else `proc = launcher.start(line)`; `own.proc = proc` (read by `onLock`, `onDestroy`); `cut.posted = true`. No `await` between the check and the registration. |
| 4 | engine | Listeners: `job.signal` abort → `proc.kill()`. (`onLock` and `onDestroy` kill through `own.proc`, D.2.) |
| 5 | child `one_job.main` | Hardening, descriptors, request line, life line, `accepted` (D.4.2). |
| 6 | child | `transcribe.run(job, ctx)` through `jobs.execute`, as in the worker; progress frames once per whole percent. |
| 7 | child | ONE last frame: `done` with `{output, meta, texts?}` (texts when the request has `returnText`, round 28) or `failed` with `{code, message}`; `ensure_ascii=True`; flush; exit 0. |
| 8 | engine | Lines read: `accepted` → `transition(id, "running")`; `progress` → `job.onProgress` (once per change); `done` → keep; `failed`/`refused` → keep the error; any other line → mark the run malformed. |
| 9 | engine | `await proc.exited` (always; at a LOCK raced with the bound from `cut.at`), then `cut.ended = true` (unless the bound won), `release()`, remove from the live set. |
| 10 | engine | The outcome, in this order: a destruction cut it → `JobEndedByDestructionError`; a lock cut it → `cancelForLock` (`:956-959`, job kept); the caller's signal → interrupt or `CANCELLED` (as `:776`); spawn failed → `WorkerUnavailableError` (pending); exactly one `done`, end of output, exit code 0, nothing malformed → `state = { status: "done", result }`, and the existing code from `:777` on runs unchanged (`takeTexts`, `endIfCut`, the guarded write, `sealTexts`/`publish`, `finish`, the `done` line); a `failed` frame → `workerError(error)`; anything else → `WorkerJobError("FAILED")` (question for the owner 3). |

**What the child inherits, and nothing else.**
- argv: `[$AO_WORKER_BIN, "--one-job"]`, or `[<venv python>, "-m", "ao_worker.one_job"]` with `cwd` the worker's folder.
  No path on the command line (a command line is readable with `ps`).
- Environment: `jobProcessEnv(process.env)` (new, narrower than `workerEnv`): `PATH`, `HOME`, `USER`, `LOGNAME`,
  `LANG`, `LANGUAGE`, `LC_*`, `TZ`, the Windows system names of `WORKER_ENV_NAMES` (`SYSTEMROOT`, `WINDIR`,
  `USERPROFILE`, `LOCALAPPDATA`, `APPDATA`, `PROGRAMDATA`, `COMSPEC`, `PATHEXT`), `XDG_CACHE_HOME`, `AO_MODELS_DIR`,
  `AO_WORKER_LOG_LEVEL`, `AO_FAKE_SPEECH_CONTROL` (inert without the test fake), `PYTHONUNBUFFERED=1`, and
  `TMPDIR`/`TEMP`/`TMP` = `<tmp>/tmp` (made 0700 by the engine before the spawn; removed with the folder at a lock).
  Not passed: proxies, certificate paths, `AO_TOOLS_DIR`, `AO_GALLERYDL_LIB`, any token, the passphrase.
- Descriptors: 0 (request and life line), 1 (frames), 2 (logs). Nothing else (K12, PP4).
- The request line: `{"type":"audio.transcribe","input":<in/ copy>,"output":<tmp/out>,"params":{...},"parent":<process.pid>}`;
  `params` gets `returnText: true` exactly where round 28's N2 puts it (encrypted projects); `stored` and the journal
  never see it.
- Keys: none. The key copy stays in the engine (`worker-client.ts:630-634`).

### D.2 The lock: exact order and guarantee

1. `lockProject` aborts the project's lock stop (unchanged, `repo/projects.ts:647-650`). Synchronously, the job's
   `onLock` (extended):
   a. `cut.at`, `cut.by = "lock"` (unchanged);
   b. NEW: `own.proc?.kill()`: SIGKILL is sent before `kill` returns;
   c. `holdPlace(tmp)` (unchanged on POSIX; Windows: D.9).
   A job between "slot granted" and the spawn does not spawn (D.1 step 3).
2. `lockAtOnce` wipes the key (unchanged, R379; not awaited by the route, R386 b).
3. The service's `lockEncryptedNow` forgets the transcription and stops the list (unchanged, `state.ts:2906-2911`).
4. The route publishes the state (the screens read "locked" at once, R386 b).
5. NEW (stage 3): the route awaits `state.lockSettled(s, id, at)` (`at` = `Date.now()` taken first in the route):
   first every own process of the project has EXITED, then every run of the project (any job kind) has SETTLED, both
   within one deadline `at + LOCK_CANCEL_BOUND_MS`. Never rejects.
6. The route answers.

Meanwhile, for each transcription: the exit arrives; `runOwnProcess` returns; `cancelForLock` writes `cancelled` /
`PROJECT_LOCKED` with the job kept (sealed with the job's key copy); `finally` drops the key copy, removes the empty
file and frees the name (`:866-871`), sets `life.cutEnded`; `run`'s `finally` deletes `claimed`, calls
`reofferIfFree` (does nothing: locked), and resolves the run's `settled`.

**The guarantee when the lock answers before its bound:** every transcription process of the project was sent
SIGKILL inside `lockProject`, has exited and been reaped; its memory (audio, features, partial text) is returned to
the system, which clears pages before giving them to another process (macOS encrypts swap); its handle on the
decrypted copy is closed; the copy and `out/` have no name; the engine's key copy for each job is dropped; the
journal line is written; nothing is claimed or held.

**At the bound** (a process stuck in the kernel, or a journal write queued behind a long write): the lock answers.
If the exits came, the processes are dead and only the settle was late. If an exit did not come, the place stays
held (empty file and `heldTemp`); an EXIT TAIL waits for the exit with no key and no content, then frees the name
and re-offers (D.5). SIGKILL cannot be caught: the exit comes when the kernel lets the process go.

### D.3 Every other end

| Event | Engine | Child | Left behind | A person sees |
|---|---|---|---|---|
| **The person's cancel** | `Transcriptions.cancel` aborts `job.signal` (`transcriptions.ts:227-237`); the listener kills; the exit is awaited (no bound: it comes) | dead | journal `cancelled` `CANCELLED`; folder removed in `finally` | "Stopping the transcription…" for a moment, then `CANCELLED` (`:45`) |
| **Destruction of the recording** (FR-834) | `onDestroy` (`:693-700`) kills first, then `setAsideAndHold` (unchanged); the job ends at the exit (`JobEndedByDestructionError`); `endJobsOn` waits for that end (its bound unchanged, `destroy-jobs.ts:219-243`) | dead | the set-aside folder overwritten AFTER the exit (R891); no process holds the copy | unchanged |
| **The library's close** | `closeLibrary` interrupts (unchanged, `state.ts:1801-1804`): the listener kills, the exit is awaited; the job stays pending (`:845`); NEW: `WorkerClient.close()` kills every live own process and waits for their exits within `LOCK_CANCEL_BOUND_MS`, then as now | dead | folder removed after the exit; runs at the next open | unchanged |
| **The app's quit** | `shutdown` → `closeLibrary` (above) → the worker's `stop` (`state.ts:3385-3393`); if the service hangs, the shell SIGKILLs its group, which holds the child (A.2.2), and waits until it is gone (`service.rs:325-348`) | dead | journal pending; runs at the next open | unchanged |
| **The service crashes or is killed** | — | the life line ends: the life-line thread calls `os._exit(70)`; Linux also `PR_SET_PDEATHSIG`; macOS: the thread needs the interpreter lock (PP2) | the decrypted copy stays NAMED until the next writable open's sweep (as today; decision 38) | runs at the next start |
| **The long-lived worker crashes** | no effect on a transcription | — | — | — |
| **The child ends by itself without a result** (out of memory, a crash) | `WorkerJobError("FAILED")` (question for the owner 3) | gone | folder removed | "The transcription could not be finished, and nothing was saved. Try again." (`:50`) |
| **The child cannot be started** | `WorkerUnavailableError` | — | job pending; folder removed | as when the helper is missing today |

### D.4 File by file: the worker

#### D.4.1 `services/media-worker/ao_worker/jobs.py`
- New `execute(job, handler, ctx, cancel_after_return) -> tuple[str, dict | None, dict | None]`: the body of `_run`'s
  `try/except` (`:289-310`) moved unchanged, returning `(status, result, error)`. `_run` calls it; its `finally`
  stays. No change of behaviour (the existing `test_api.py` and `test_transcribe_cancel.py` pin it).

#### D.4.2 `services/media-worker/ao_worker/one_job.py` (new, about 180 lines)
`main() -> int`, in this order:
1. `harden()`: POSIX `resource.setrlimit(RLIMIT_CORE, (0, 0))`; Linux `prctl(PR_SET_PDEATHSIG, SIGKILL)` through
   `ctypes` (a failure ignored: the pipe remains).
2. Descriptors: `frames = os.fdopen(os.dup(1), "w", encoding="ascii", buffering=1)`; `os.dup2(2, 1)` (any stray
   print goes to standard error); `life = os.dup(0)`; `/dev/null` onto 0 (as `__main__.py:124-131`).
3. Refuse (exit 2, one `refused` frame) if `AO_WORKER_TOKEN` is in the environment.
4. Read ONE line from `life`, at most 1 MiB (the worker's `MAX_BODY`); an empty read (the parent died before the
   request) → `os._exit(70)`. Parse; `type == "audio.transcribe"`; `app.validate_job(body)` (`app.py:97-137`;
   importing `app` does not run `tools.sweep()`, which is in `make_server`, `:258`). On Linux, if
   `os.getppid() != body["parent"]` → `os._exit(70)` (the parent died before the `prctl`). A refusal: one frame
   `{"event":"refused","error":{"code":"INVALID_REQUEST","message":<BadRequest text>}}`, exit 2.
5. Life-line thread (daemon): blocks in `os.read(life, 4096)`; on `b""` calls `os._exit(70)`. No clean shutdown.
6. `logging.basicConfig(stream=sys.stderr, level=AO_WORKER_LOG_LEVEL)`; frame `{"event":"accepted"}`.
7. `job = Job(id=<uuid4>, type, input, output, params)`; `ctx = OneJobContext(job, frames)`:
   `progress(v)` updates `job.progress` as the base does and writes `{"event":"progress","value":v}` when
   `floor(v*100)` changes; `check_cancelled` inherited (the event is never set); `popen` and `workdir` raise
   `JobError("INTERNAL", "no child process in a one-job process")`.
8. `status, result, error = jobs.execute(job, transcribe.run, ctx, True)`. `done` → frame `{"event":"done","result":result}`;
   otherwise `{"event":"failed","error":error or {"code":"INTERNAL","message":"cancelled in audio.transcribe"}}`.
   `json.dumps(..., ensure_ascii=True)`: one line whatever the text. Flush; return 0.
- `EXIT_PARENT_GONE = 70`. Logs: counts only (`transcribe.py:257`).

#### D.4.3 `services/media-worker/packaging/entry.py`
- In `main()` (`:96`): `if args == ["--one-job"]: from ao_worker.one_job import main as one_job_main; return one_job_main()`.
  The usage line (`:118`) names the mode (developer text on standard error, never on a screen).
- `packaging/ao-worker.spec`: `ao_worker.one_job` in the hidden imports, if the spec lists modules (not read).

#### D.4.4 Test and developer files
- `packages/library/tests/fixtures/fake-speech/ao-worker`: before the last line, `if [ "$1" = "--one-job" ]; then
  PYTHONPATH="$here" exec ./.venv/bin/python -m ao_worker.one_job; fi`.
- `services/media-worker/README.md`: the mode and its line protocol.
- `services/media-worker/packaging/smoke_test.py`: (a) one `--one-job` transcription of the smoke clip with `tiny`:
  `accepted`, progress, one `done` with meta; exit 0; (b) the same on a clip of at least 10 minutes, SIGKILL at 1 s,
  3 s, 6 s after the start: `waitpid` returns within 1 s each time; (c) started from a small parent process that is
  then SIGKILLed: the child is gone within 3 s (records the number; macOS life line).

### D.5 File by file: the engine

#### D.5.1 `packages/library/src/job-process.ts` (new, about 260 lines)
- `workerArgv(mode: "worker" | "one-job"): { argv: string[]; cwd?: string }`: the resolution of `startWorker`
  (`worker-client.ts:1509-1518`), moved here; `startWorker` calls it.
- `jobProcessEnv(env)`: D.1's allow-list.
- `interface JobProcess { readonly pid: number | undefined; readonly events: OneJobEvent[] /* queue */; next(): Promise<OneJobEvent | "eof">;
  readonly exited: Promise<{ code: number | null; signal: string | null; startFailed: boolean }>; kill(): void }`.
- `defaultJobProcessLauncher(opts?: { onLog?: (line: string) => void }): JobProcessLauncher`:
  - `spawn(argv[0], argv.slice(1), { cwd, env: jobProcessEnv(process.env) + TMPDIR, stdio: ["pipe","pipe","pipe"], windowsHide: true })`.
  - `exited`: resolves on `exit`, OR on `error` when `child.pid === undefined` (`startFailed: true`). Never rejects.
  - standard input: `child.stdin.on("error", () => {})`; write the request line; never `end()` it (the life line).
  - standard output: `createInterface` with a `line` listener (never paused); each line parsed with `JSON.parse` in a
    `try`; a non-object or unknown `event` → `{event: "malformed"}`; `close` → `"eof"`.
  - standard error: DRAINED by a `line` listener into a 20-line tail and `opts.onLog` (B3).
  - `kill()`: POSIX `child.kill("SIGKILL")`, Windows `child.kill()`; in a `try`; never throws.
- Slots: `TRANSCRIPTION_SLOTS = 2` (today's number; question for the owner 2), process-wide;
  `acquireSlot(stop: AbortSignal): Promise<() => void>` rejects with the stop's reason when aborted while waiting.
- `jobProcessSeams` (test only, `NODE_ENV === "test"`): `beforeSpawn`, `afterSpawn`, `afterAccepted`.

#### D.5.2 `packages/library/src/worker-client.ts`
- `WorkerClientOptions.jobProcess?: JobProcessLauncher`; `const OWN_PROCESS: ReadonlySet<WorkerJobType> = new Set(["audio.transcribe"])`.
- `private readonly runs = new Map<string, { projectId: string; settled: Promise<void> }>()`: set in `run`
  (`:561`) right after `claimed.add(id)`; its deferred resolved as the LAST statement of `run`'s `finally` (after
  `claimed.delete`, `ending.leave()` and the re-offer), and the entry deleted there.
- `private readonly own = new Map<string, { projectId: string; proc: JobProcess }>()`: the live own processes.
- `runClaimed`: `const ownRef: { proc?: JobProcess } = {}` beside `cut`; `onLock` gains `ownRef.proc?.kill()`
  between `cut.by = "lock"` and `holdPlace(tmp)`; `onDestroy` gains it before `setAsideAndHold(tmp)`. Where the job
  is posted (`:733-775`): when `this.jobProcess && OWN_PROCESS.has(job.type)`, `const state = await this.runOwnProcess(...)`
  replaces the post, the `running` line, `poll` and `endForLock`; a `undefined` state means "cut": the same three
  lines as `:773-776` follow, without `endForLock`.
- `private async runOwnProcess(id, projectId, job, input, workerOutput, stop, cut, ownRef): Promise<WorkerJobState | undefined>`:
  D.1 steps 2 to 10. Before step 3, `privateDir(join(tmp, "tmp"))` for the child's temp folder.
- `finally` (`:851-873`): for an own-process job `cut.ended` is set only after the exit; so `cut.at && cut.posted &&
  !cut.ended` means "a lock's bound passed before the exit". Then NOT `this.tail(...)` but
  `this.exitTail(tmp, ownRef.proc!, projectId)`: `proc.exited.then(() => { releasePlace(tmp); this.reofferIfFree(projectId); })`,
  tracked in `exitTails` (no key, no content, no polling). The `leftInPlace` branch (`:859-863`) cannot be reached
  with a live own process (a destruction always awaits the exit, D.1 step 9); it keeps its code.
- `processesEnded(projectId, untilMs): Promise<void>` and `settledFor(projectId, untilMs): Promise<void>`: all
  `exited` (resp. `settled`) of that project's entries raced with `untilMs - Date.now()`. Never reject.
- `close()` (`:361-366`): before `this.ending.abort()`, kill every entry of `own` and await their `exited` within
  `LOCK_CANCEL_BOUND_MS`; `exitTails` are not awaited (they resolve at the exits).

#### D.5.3 `apps/library-service/src/state.ts`
- `workerClientFor(...)` (`:133-150`): `jobProcess: provider.jobProcess ?? defaultJobProcessLauncher({ onLog })` (the
  provider type gets an optional `jobProcess`, so service tests give a stand-in).
- `lockSettled(s, id, at): Promise<void>`: `const until = at + LOCK_CANCEL_BOUND_MS; await c.processesEnded(id, until); await c.settledFor(id, until);`
  with `c = s.workerClient`, or at once when none.

#### D.5.4 `apps/library-service/src/routes/projects.ts` (stage 3 only)
- The lock route (`:179-192`): `const at = Date.now();` before `lockEncryptedNow`; after `state.publishState()`,
  `await state.lockSettled(s, id, at);` then the answer. The folder-gone path (`lockWhileGone`) and
  `lockEncryptedNow(..., "gone")` do not wait (no route answers there).

#### D.5.5 `packages/library/src/media-worker.ts`
- `startMediaWorker` (`:41-74`): the command line's client gets `jobProcess: defaultJobProcessLauncher()`.

Unchanged on purpose: `transcription-jobs.ts`, `transcript-store.ts`, `job-journal.ts`, `tmp-registry.ts`,
`destroy-jobs.ts`, `repo/*`, `transcribe.py`, `app.py`, `__main__.py`, `transcriptions.ts` (its sentences),
`packages/ui/*`, the worker's HTTP transcription path (question I.d).

### D.6 The offer after the unlock: once

- Normal case (stage 3): the run settled before the lock answered: journal `cancelled` / `PROJECT_LOCKED`, job kept;
  not claimed; name free. The unlock's `afterUnlock` (`routes/projects.ts:174`) offers the pending transcriptions
  (`Transcriptions.rerun`); the journal claim (R142) lets it run once. `reofferIfFree` ran while locked and did nothing.
- An unlock that overtakes the settle: the unlock finds it claimed and passes it over (`:563`); `run`'s `finally`
  then re-offers (unlocked by then). Two offers racing: the journal claim lets one run (R869 3).
- Stuck exit: the name stays held; the unlock passes over (`:566`); the exit tail re-offers at the exit.
- Journal lines: `queued`, `running`, `cancelled` `PROJECT_LOCKED` (kept); at the rerun the claim, `queued`, `running`,
  `done`. No new kind, no new field.
- What stays of point 1: nothing, except a process the kernel never lets go (a read on a network disk that hangs).

### D.7 The model's cost, and what is kept warm

- Paid per transcription: the program's start and imports (NumPy, the speech library, onnxruntime, PyAV) and a model
  load (today once per worker and model, `transcribe.py:118-134`): `small` 484 MB, `medium` 1.53 GB (the default,
  `transcribe.py:24-28`), `large-v3` 3.09 GB on disk (`toolpins.py:95-110`). The file pages stay in the system's
  file cache between jobs (no project data). None of it is measured: PP3.
- Memory: between transcriptions LESS than today (today the last model stays in the worker for its whole life); two
  at once hold two models (today one shared).
- Kept warm: nothing in this design. Listed (H4): one spare process that has done its imports and loaded the model,
  holds NO request, gets exactly one job line and ends after it. Built only if PP3 shows the load of the owner's
  model above 15 s.

### D.8 Packaging

- The same packaged program, one new argument. No `multiprocessing`, no `freeze_support` path. One-folder build:
  nothing to unpack (map 4, fact 4).
- Today ad hoc signing, no hardened runtime, no entitlements (`apps/desktop/macos/signing.json`). Node starting a
  signed program needs no entitlement. If Task 37g moves the program out of `Contents/Resources`, only
  `AO_WORKER_BIN` changes.

### D.9 Windows later (not built; nothing here rules it out)

- `kill()` is `TerminateProcess`: immediate. No signal grace is assumed.
- Windows cannot remove the name of an open file (`tmp-registry.ts:39`). The Windows `onLock` must kill and defer
  `holdPlace` to the `exit` event, which runs before `processesEnded` resolves; with the route's wait, "no name when
  the lock answers" then holds on both systems. One platform branch in `onLock`; the Windows stage builds it.
- A job object with "kill on close" is the Windows analogue of the group kill; `RLIMIT_CORE` and `PDEATHSIG` are
  skipped off POSIX and Linux. LF line ends in the texts (FR825P4 B16).

---

## E. WHAT IS NOT BUILT (to be listed)

- **E1. Part 0's overwrite** of the working copy after the answer (Ruling R928): the next design, `design-FR828R882.md`.
  Its hook: `openForOverwriteSync` before `holdPlace` in `onLock`; `overwriteDetachedSync` after the exit. With this
  design no other process holds the file when it is overwritten.
- **E2. The decrypted input copy on disk** for the job (decision 38). A later option: the bytes on a fourth pipe
  (needs PyAV to read without seeking; not checked).
- **E3. A service crash** leaves the decrypted copy named until the next writable open (as today).
- **E4. A warm spare process** (D.7).
- **E5. `image.proxy` in its own process** (a raw photo's decode is not interruptible either; `image_proxy.py:50-70`).
- **E6. Removing the worker's HTTP transcription path** once every test uses the new one.
- **E7. The Windows half** (D.9).
- **E8. Core files of the long-lived worker** (the child sets them off; the worker does not).
- **E9. FR-863 for the other job kinds, and A's cancel-after-done race (FR825P4 B6)** in `_run`.
- **E10. FR-864** (a second store after a crash between commit and `done` line): unchanged, not widened.
- **E11. OCR, video and download children outside the shell's group kill** (`jobs.py:150`; map 3).
- **E12. Transcription processes and the worker's media jobs are counted apart**: with two of each, four heavy jobs
  can run at once (today two).
- **E13. Freed memory is not zeroed** (strings in Node and Python; the engine's copy of the texts until the store, as
  round 28).

---

## F. PRESS POINTS (probes that must pass before the build starts)

- **PP1 (Mac, the CURRENT packaged app, no new code).** Step 0: read the Mac runner's last smoke log and check that
  `pdf.ocr` ran `ao-worker -m ocrmypdf` (fact A.2.8). Then from a `node -e` script: start the packaged `ao-worker`
  twice at once (two tokens), submit a transcription of a 10-minute recording with `medium` to one, and SIGKILL it
  while it is inside `model.transcribe`. Passes when both started and answered `/health`, the killed copy's `exit`
  event came within 200 ms, and the other copy still answers. **If two copies cannot run at once: STOP** (A's
  starting point has the same need); report to the coordinator. If the exit takes 200 ms to 2 s: build, and record
  the number. Above 2 s: STOP and report (the lock would answer at its bound in the common case).
- **PP2 (development machine, the venv).** A script starts `python -m ao_worker.one_job`-like code (or a 20-line
  stand-in that runs `transcribe.run` on a real `small` model in the main thread with the same life-line thread),
  closes its standard input at each stage (decode, voice filter, model load, inside `model.transcribe`, a segment
  step), and times the exit. Plus one control: the main thread inside `ctypes.PyDLL(None).sleep(5)` (a native call
  that HOLDS the interpreter lock), which must show the delay, so the probe is known to be able to see one. Passes
  under 1 s at every real stage. **If a real stage holds the lock longer:** record it; the service-crash row of D.3
  is bounded by it; it is listed; the lock path is not affected (the engine's SIGKILL needs no lock). Repeat on the
  Mac with the packaged program if the runner allows.
- **PP3 (Mac).** Time `ao-worker --self-check` and a fresh `WhisperModel(...)` load of `small`, `medium`, `large-v3`,
  int8, ten times each; peak memory of one process with `medium` on a one-hour recording (`/usr/bin/time -l`).
  **If the `medium` load is above 15 s:** the spare process (E4) becomes a question to the coordinator before stage 2
  ships. **If two `medium` processes would pass about 60 % of the machine's memory:** question for the owner 2 is
  asked with that number.
- **PP4 (Linux, development).** From a `node -e` script that holds a SQLite database and a file open, spawn
  `python -c "import os; print(sorted(os.listdir('/proc/self/fd')))"` with three pipes: only 0, 1, 2 (and the
  listing's own). **If more:** STOP stage 2 and report (the child would see the service's files); no workaround of
  the builder's own.

---

## G. TESTS FIRST (each written and seen to fail before the code)

### G.1 Worker (pytest), new file `services/media-worker/tests/test_one_job.py`

In-process tests call `one_job.main()` with descriptors replaced by pipes and `transcribe.run` monkeypatched in the
test process; subprocess tests run `python -m ao_worker.one_job` with the fake `faster_whisper`
(`packages/library/tests/fixtures/fake-speech`) on `PYTHONPATH` and `AO_FAKE_SPEECH_CONTROL` set.

- **J1 `test_one_job_answers_accepted_progress_and_done_with_texts`**: `returnText: true`: frames `accepted`, rising
  progress, ONE `done` whose `result.texts` keys are exactly the two names; exit 0; nothing under the job's folder.
  *Catches:* a file written; `done` before `accepted`; two result frames.
- **J2 `test_one_job_refuses_other_job_types`**: `image.proxy` → `refused`, exit 2, no handler called.
- **J3 `test_one_job_validates_like_the_worker`**: `model: "huge"` → `refused` `INVALID_REQUEST`.
- **J4 `test_one_job_failure_carries_no_text`**: the handler raises `ValueError("Kumasi market words")`: `failed`
  `INTERNAL`, message `ValueError in audio.transcribe`; the words absent from standard output and standard error.
- **J5 `test_one_job_ends_at_end_of_input_while_busy`** (subprocess, fake held): close its standard input: exit code
  70 within 1 s, no result frame. *Catches:* the life-line thread missing; a clean shutdown that waits.
- **J6 `test_one_job_refuses_children`**: `ctx.popen([...])` and `ctx.workdir` raise `JobError`.
- **J7 `test_one_job_sets_no_core_files`** (POSIX): after `harden()`, `getrlimit(RLIMIT_CORE) == (0, 0)`.
- **J8 `test_one_job_line_size_is_bounded`**: a 2 MiB first line → `refused`, exit 2.
- **J9 `test_execute_maps_errors_as_run_did`**: each exception kind gives the tuple `_run` gave.
- **J10 `test_stray_print_does_not_break_the_frames`** (from A): the fake prints to standard output during the load:
  frames still parse; `done`. *Catches:* the `dup2` removed.
- **J11 `test_empty_request_exits_70`**: standard input closed before any line: exit 70. *Catches:* a parent dead
  before the request leaving the child blocked.
- **J12 `test_token_in_environment_is_refused`**: `AO_WORKER_TOKEN` set → `refused`, exit 2.
- In `tests/test_packaging_entry.py`: **J13 `test_entry_accepts_one_job_exactly`**: `["--one-job"]` dispatches;
  `["--one-job", "x"]` and `["--one_job"]` → 2.

### G.2 Engine (vitest), new file `packages/library/src/fr828-own-process.test.ts`

Two stand-ins (test code): (1) `packages/library/tests/fixtures/job-process-standin.mjs`, a Node program speaking the
line protocol; by `STANDIN_MODE` it holds until released, writes a mark into `out/` and keeps its input file open
while it holds, answers malformed lines, exits without a result, traps SIGTERM, writes 1 MB to standard error,
reports env, argv, cwd and open descriptors into a marker named by its pid; (2) a fake `JobProcessLauncher` whose
`exited` the test resolves by hand. Harness from `fr825-worker-lock.test.ts` (`plainFiles`, `journal`, `until`,
`heldTemp`).

- **K1 "a lock kills the job's process and its end is awaited"**: encrypted project, stand-in holding; `lockProject`;
  `await client.processesEnded(projectId, Date.now() + 2000)`: `process.kill(pid, 0)` throws `ESRCH`; no plain mark
  under the library; journal `cancelled` `PROJECT_LOCKED`, job kept; `heldTemp` lacks the name.
- **K1b "the kill is sent inside lockProject"**: the fake launcher records `kill` calls: one call recorded when
  `lockProject` returns synchronously. *Catches:* the kill moved after the route or into a microtask.
- **K2 "processesEnded waits for the exit, not the kill"** (fake, exit 300 ms after `kill`): resolves no earlier.
- **K3 "the kill cannot be refused"** (stand-in traps SIGTERM): dead within 200 ms.
- **K4 "a process that does not exit within the bound"** (fake, no exit): `processesEnded` resolves at 2 s (±200 ms);
  the name stays held; the fake then exits with the project unlocked: the name is freed, the re-offer called once.
- **K5 "lock and unlock at once: it runs again at that unlock, once"** (A's L-E5): one claim line, one `finish`, one
  `done` line, one stored transcript; the launcher started twice.
- **K6 "a lock during the spawn"** (`afterSpawn` locks): killed; never `running`; cancelled-locked, kept.
- **K7 "a lock before the spawn starts nothing"** (`beforeSpawn` locks): start count 0.
- **K8 "a lock while waiting for a slot"**: two held jobs fill the slots; a third of another project waits; its
  project is locked; release the two: the third never spawns; cancelled-locked, kept.
- **K9 "the person's cancel kills and records cancelled"**: `CANCELLED`; folder gone; pid dead when `submit` rejects.
- **K10 "a destruction overwrites after the exit"**: at the shred seam of the set-aside folder, `process.kill(pid, 0)`
  throws `ESRCH`; certificate written; job ended for good.
- **K11 "close ends every job process before it resolves"**: pids dead when `close()` resolves; jobs pending.
- **K12 "the job process inherits nothing it does not need"**: the parent's env has `AO_PASSPHRASE`,
  `AO_WORKER_TOKEN`, `AO_SERVICE_TOKEN`, `AO_TOOLS_DIR`, `HTTPS_PROXY`: none in the child; argv holds no library path;
  `cwd` not a project folder; `TMPDIR` is the job's `tmp`; on Linux open descriptors only 0, 1, 2 while the test
  holds the index open.
- **K13 "an encrypted project's texts travel on the pipe"**: no mark in the clear under the library at any seam;
  stored files decrypt to the stand-in's text; the request line has `returnText: true`; the journal record has not.
- **K14 "a result is used only after a clean exit"**: `done` then exit 1; `done` then a second line; a non-JSON line;
  exit 0 with no `done`; malformed `texts`: each `FAILED`, nothing stored.
- **K15 "a process ended by someone else fails, it is not left pending"**: the stand-in SIGKILLs itself: `FAILED`; a
  later `resumePending` runs nothing.
- **K16 "progress reaches onProgress once per change"**.
- **K17 "a lock kills only its own project's processes"**: two projects; lock one; the other's pid alive, its
  transcription stored.
- **K18 "at most TRANSCRIPTION_SLOTS processes at once"**.
- **K19 "a plain project's transcription also runs in its own process and publishes from out/"**.
- **K20 "the parent's crash ends the child"** (needs the venv; skipped without it, saying so in its name): a small Node
  script starts `python -m ao_worker.one_job` through `defaultJobProcessLauncher` with the fake held; the test
  SIGKILLs the script; the child's pid is gone within 2 s.
- **K23 "a spawn that fails ends the job"** (B6): a launcher whose program does not exist: `submit` rejects
  `WorkerUnavailableError` within 1 s; journal pending; the name free; `processesEnded` resolves at once. *Catches:*
  `exited` waiting only for `exit`.
- **K24 "a chatty standard error does not block"** (B3): stand-in writes 1 MB to standard error, then `done`: stored.
  *Catches:* standard error not drained.
- **K25 "settledFor waits for the run's finally"**: a seam in `run`'s `finally` before `claimed.delete` delays 300 ms:
  `settledFor` resolves after it; at that moment the journal's last line is written and `heldKeys` is 0. *Catches:*
  `settled` resolved before the `finally`.

### G.3 Service (vitest), `apps/library-service/src/fr825-service-lock.test.ts`

- **K21 "the lock route answers after the transcription process has ended"**: a provider whose fake launcher exits
  300 ms after the kill: the answer comes after the exit; nothing plain at the answer; the time is printed.
- **K21b "a process that never exits: the lock answers within the bound"**: answered between 2.0 and 2.5 s after the
  request; the name held.
- **K21c "the lock waits only for its own project"** (A's L-E4): project B's process never exits; lock A: answered as
  soon as A's ended.
- **K22 "the service and the command line give the launcher"**: `workerClientFor` and `startMediaWorker().client`
  hold a `jobProcess`; with the default provider and a recording stand-in, a transcription reaches the launcher and
  the HTTP stand-in receives no `audio.transcribe`.

### G.4 End to end

- `e2e/whole-channel.spec.ts`: a held transcription (fake speech); lock: when the lock's answer has arrived,
  `liveMarkers` (`e2e/fixtures.ts:340-346`) counts 0 (the marker's pid is now the job process's; a SIGKILLed fake
  leaves its marker file, which `liveMarkers` does not count because its pid is dead).

### G.5 Existing tests that change

- `tests/fixtures/fake-speech/ao-worker` (the `--one-job` branch); the e2e specs that hold speech: the marker's pid is
  the job process's; the fake's stack walk finds `OneJobContext`, whose cancel is never set: the hold ends by the kill
  or the release.
- `packaging/smoke_test.py` (D.4.4).
- Not edited: `fr825-worker-lock.test.ts`, `fr834-*.test.ts`, `worker-client.test.ts`, `transcription-jobs.test.ts`:
  they build clients without `jobProcess` and pin the HTTP path that stays (question I.d).

---

## H. MUTATIONS (each alone; each must fail a test by assertion)

| # | Mutation | Caught by |
|---|---|---|
| M1 | `onLock` without the kill | K1, K1b, K5, e2e |
| M2 | `processesEnded` resolving at the kill | K2, K21 |
| M3 | `kill("SIGTERM")` | K3 |
| M4 | the route not awaiting `lockSettled` | K21, K5 |
| M5 | the held name freed at the bound in the stuck case | K4 |
| M6 | no re-offer at the late exit; or two | K4, K5 |
| M7 | an `await` between the stop check and the spawn | K6, K7 |
| M8 | a slot granted without the stop checked | K8 |
| M9 | the cancel left on HTTP | K9 |
| M10 | the destruction's overwrite before the exit | K10 |
| M11 | `close()` without killing | K11 |
| M12 | `workerEnv` for the child; a path in argv; a fourth stdio slot | K12 |
| M13 | `returnText` added to `stored` | K13 |
| M14 | the result used before the exit, or with exit code 1 | K14 |
| M15 | an unknown end treated as `WorkerUnavailableError` | K15 |
| M16 | one kill for every project; `settledFor` waiting for every project | K17, K21c |
| M17 | three slots | K18 |
| M18 | the launcher not wired in the service or the command line | K22 |
| M19 | `one_job` without the life-line thread | J5, K20 |
| M20 | `one_job` printing `str(e)` | J4 |
| M21 | `OneJobContext.popen` inherited | J6 |
| M22 | no `setrlimit` | J7 |
| M23 | `entry.py` accepting a prefix of `--one-job` | J13 |
| M24 | `exited` resolving only on `exit` | K23 |
| M25 | standard error not read | K24 |
| M26 | `settled` resolved at the start of `run`'s `finally` | K25 |
| M27 | the `dup2(2, 1)` removed | J10 |
| M28 | an empty request read as a refusal (exit 2) | J11 |

---

## I. STAGES, COMMITS, SIZE

| Stage | What | Commits | Ships alone? |
|---|---|---|---|
| 0 | PP1 to PP4. No product code. A STOP point. | none (a report) | — |
| 1 | Worker: `jobs.execute` (pure refactor, own commit), `one_job.py`, `entry.py`, spec, README, fake script, smoke test; J1-J13 | 3 | yes: an unused mode |
| 2 | Engine: `job-process.ts`; `WorkerClient` option, `runOwnProcess`, kills in lock, destruction, cancel and close, the exit tail, `runs`/`settledFor`/`processesEnded`; service and command line wiring; K1-K20, K22-K25 | 3 (launcher; client; wiring) | **yes, the first safe stage that changes behaviour**: the lock route still answers at once (R386 b untouched), but SIGKILL has been sent inside `lockProject` before it answers, and the process is reaped within milliseconds after |
| 3 | The route awaits `lockSettled`; K21, K21b, K21c; e2e | 1 | only after the owner's answer to question 1 and the coordinator's ruling I.a |
| 4 | Only if the owner chooses "one at a time": `TRANSCRIPTION_SLOTS = 1` and K18's number | 1 | yes |

Stage 1's smoke test runs at the next Mac build; it must pass before a build for the owner holds stage 2.

**Size.** Product about 700 lines (Python about 220, TypeScript about 450, fixture script, spec and README about 30)
in 11 files. Tests about 1 700 lines (TypeScript about 1 250 with the stand-in program, Python about 350, e2e about
50). Agent work: half a day of probes plus the wait for a Mac; about four days of building; two to three days for the
full process (fresh adversarial review with mutations, fresh fixer, second look). About a week and a half in all.
Join risk: `worker-client.ts` is also touched by `fr-825-transcript-memory` and `r28-small-engine` (round 28).

---

## J. WHERE AN ADVERSARIAL REVIEWER SHOULD ATTACK FIRST

1. **The kill's registration**: every microtask between the stop check and `ownRef.proc` being set; `onLock` running
   before `ownRef` exists; a lock in the same tick as the spawn.
2. **`exited`**: every way a child can end (spawn error, `exit` before `close`, a signal) and whether each resolves
   it exactly once; the stuck-exit tail and its re-offer.
3. **The route's wait**: never past the bound; never for another project; the settle after the exits under a write
   queue busy with another project's long store (the answer then comes at the bound with the processes dead).
4. **What the child inherits**: env, descriptors (PP4), argv, cwd, temp folder.
5. **The result's acceptance**: a `done` frame then a crash; a partial frame at a kill; a second frame; a 30 MB frame.
6. **Re-offers**: lock, unlock, lock, unlock in quick succession; two offers racing; the journal claim.
7. **The destruction's wait** with a process that dies late: never overwrite under a living process.
8. **The two transcription paths**: can any caller in the app reach the worker's HTTP transcription (K22).
9. **The tests' honesty**: that K1 and the e2e test fail on today's code, and that the hold in the fake checks nothing
   in a one-job process.

---

## K. QUESTIONS FOR THE COORDINATOR

- **a. Does the lock route wait (bounded by the existing 2 s) for the project's processes to end and its jobs to
  settle?** (a) yes, stage 3, which changes R386 (b)'s "answers at once" for the HTTP answer only (the project reads
  as locked from the first line, as now); (b) no: stage 2 only, SIGKILL sent before the answer, death a moment after.
  **Recommendation (a)**: only (a) makes the goal's sentence true "when it answers"; the wait is normally
  milliseconds; it is also the order Windows needs. Also asked of the owner (1).
- **b. What the wait covers.** (a) every job of the project the worker client runs (transcriptions and the worker's
  OCR, viewing copies, downloads), within the one bound; (b) transcription processes only. **Recommendation (a)**:
  the same few lines; an OCR child still reading a decrypted scan is the same class; the bound keeps the cost small.
- **c. SIGKILL at once** for lock, cancel, destruction and close, no grace. **Recommendation: yes**: the child holds
  nothing worth saving.
- **d. The worker's HTTP transcription path.** (a) keep it (existing tests pin it), list its removal (E6), K22 pins
  that the app never uses it; (b) remove it now. **Recommendation (a).**
- **e. Which projects.** (a) every transcription; (b) encrypted only. **Recommendation (a)**: a cancel and a
  destruction need the kill in plain projects too; one path.
- **f. The slot number before the owner answers.** (a) 2, today's number (no visible change); (b) 1.
  **Recommendation (a)** until the owner answers question 2; stage 4 changes it.
- **g. A's cancel-after-done fix in the worker (FR825P4 B6)**: (a) listed with FR-863; (b) built here.
  **Recommendation (a)**: no transcription uses that path in the app after this design.
- **h. Who runs PP1 and PP3 on a Mac.** (a) the build runner, with a `node -e` script against the packaged app;
  (b) the owner, with written steps. **Recommendation (a)**, (b) only if the runner cannot.
- **i. The relayed owner message** "B, yes, b show as destroyed, but give an option to remove it by right clicking":
  its "yes" is the owner's word on point 4 (Ruling R931); its "B" is the review process and its last part is FR-846,
  neither of which this paper touches. No question; noted.

---

## L. FOR THE OWNER (plain words)

- **FOR THE OWNER, 1. When you lock a project while one of its recordings is being transcribed, should "Lock
  project" wait until the transcription has really stopped before it answers?**
  (a) yes: the button answers once nothing is working on the recording any more (normally a fraction of a second,
  two seconds at the very most); the project already counts as locked from the moment you press it;
  (b) no: the button answers at once, as now, and the work stops a moment later.
  **Recommendation (a).** It is the promise you asked for.
- **FOR THE OWNER, 2. Two transcriptions at the same time, or one after the other?** Each transcription now loads the
  speech model for itself, so two at once use about twice the memory they use today, and on a Mac each already uses
  every processor core.
  (a) one after the other: the second waits until the first is done; the total time is about the same;
  (b) two at once, as now.
  **Recommendation (a)**, unless the measurement on a Mac shows memory is no concern.
- **FOR THE OWNER, 3. When a transcription's helper stops by itself** (for example the computer ran out of memory on
  a very long recording): (a) the transcription is shown as not finished, with the words you already have: "The
  transcription could not be finished, and nothing was saved. Try again."; (b) it is tried again by itself each time
  the app starts. **Recommendation (a)**: (b) could fail again and again without you knowing why.

## M. SENTENCES FOR THE OWNER

None. No word, label, menu item or sentence a person sees is new or changed. The design reuses, unchanged
(`apps/library-service/src/transcriptions.ts`): "The project was locked before the transcription could finish, so
nothing was saved. It runs again when the project is unlocked." (`:46`, now true in every case);
"The transcription was stopped before it finished. Nothing was saved." (`:45`); "The transcription could not be
finished, and nothing was saved. Try again." (`:50`). The usage line of `entry.py` is developer text on standard
error.

---

## N. WHAT I DID NOT CHECK

- I ran nothing. Every time and memory figure is unmeasured (PP1 to PP3).
- That libuv, SQLite and Node's `fs` open everything close-on-exec in the service (PP4, K12).
- That the speech library, onnxruntime and PyAV release the interpreter lock in their long steps (PP2).
- Round 28's `fr-825-transcript-memory` code (`takeTexts`, `sealTexts`, the `returnText` send): cited from
  `design-FR825P4.md`. `r28-small-engine`'s changes to `worker-client.ts`.
- `destroy-jobs.ts` beyond the lines the map cites; `transcription-list.ts` beyond its head comment (one at a time,
  `:4`) and `stopProject`; `packaging/ao-worker.spec`'s hidden imports; whether importing `ao_worker.app` has side
  effects beyond module imports (`tools`, `download`, `ocr` were not read).
- Whether the shell kills the service's group after the service crashes on its own (only its `stop` was read,
  `service.rs:300-352`).
- How the screen shows a lock answer that takes up to 2 s; the unlock route while a lock answer is pending.
- The CI workflows and the Mac runner's logs.

## O. WHAT I AM LEAST SURE OF

1. **The two-step wait's cost in a busy library.** The route waits for exits, then for the runs to settle; the
   settle includes `cancelForLock`'s journal line, which goes through the write queue. If another project's long
   store holds that queue, the answer comes at the 2 s bound every time, with the processes dead but the "settled"
   half unproven. I believe the processes' death is what the goal needs, but a reviewer may judge the settle half
   should be dropped or bounded separately.
2. **The macOS life line.** The service-crash row depends on a Python thread getting the interpreter lock while the
   main thread is in native code. If a step holds it for minutes, a crashed service leaves a transcription computing
   on a recording for minutes; neither design closes that without a second mechanism (a group or job object), and the
   shell's behaviour after a service crash was not read.
3. **That "two copies of the frozen program" and "SIGKILL ends it within milliseconds" hold on the owner's Mac**
   (PP1), and that a fresh model load per transcription is a cost of seconds, not tens of seconds (PP3). The design is
   sound only if those numbers are; I have none.
