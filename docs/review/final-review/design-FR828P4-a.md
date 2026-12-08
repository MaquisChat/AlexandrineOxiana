# FR-828 point 4, design A: each transcription in a child process that the media worker starts and ends

Designer A. Starting point given: INSIDE THE WORKER. The Python media worker stays one long-lived process. For each
transcription it starts a child process of its own and can end it at once. The engine changes as little as possible.

Written 8 December 2026. Read only. Code read in `.claude/worktrees/kg-join` (branch `r27-join`, commit 4a42077).
Paths are relative to that worktree. Worker paths are under `services/media-worker/`. Nothing was run, built or changed.

This design is built ON TOP of round 28's `fr-825-transcript-memory` (cf2ee22, Ruling R932): the `returnText`
parameter and the in-memory hand-over of an encrypted project's transcript texts. Its lines are cited from the
design paper `docs/review/final-review/design-FR825P4.md` (C.1, C.4), not from that branch's code.

**The design in one paragraph.** The worker's transcription handler no longer recognises speech in its own thread. It
starts one child process per transcription: the same program, in a new mode (`ao-worker --transcribe-child`, or
`python -m ao_worker.transcribe_child` in development). The child gets one request line on its standard input (the
decrypted input's path, the parameters, the models folder), nothing in its environment beyond the allow-list, no
output path, no key and no other descriptor. It writes progress and finally the two texts as JSON lines on its
standard output, and it writes NO file. The parent writes the files only for a plain project, as today; for an
encrypted project it hands the texts on in its `done` answer (round 28). A cancel kills the child with SIGKILL at
once, waits for it to be reaped, and only then lets the job read `cancelled`; the cancel's own HTTP answer waits up
to one second for that, so the engine learns "ended" from the answer it already sends. The child's standard input
stays open for its whole life: when the worker dies, the child's watcher sees the end of the pipe and ends the child
(on Linux the kernel does it too). In the engine, `endForLock` takes the job's end from the cancel's answer, and the
lock route waits, bounded by the existing 2 seconds, until every worker job of that project has ended. No new
sentence on any screen.

---

## A. THE FAULT

- A cancel inside the worker sets a flag; the transcription's THREAD sees it only at its next check
  (`ao_worker/jobs.py:116-118`, `:258-262`). A thread cannot be killed.
- Between checks there are steps that last seconds or longer and that no check can cut: the decode of the whole
  recording (`ao_worker/transcribe.py:197`), the voice filter (`:202`), the model load (`:205`, under `_model_lock`
  `:123`), the work done inside the call `model.transcribe(...)` before it returns its generator (`:211-217`; the
  facts paper, section 2.3), and each step of the segment loop (`:219`). Ruling R852 point 2 saw one stage run 4 s,
  past the 2 s bound.
- During these steps the worker's memory holds the decoded recording (about 230 MB per hour of sound), its
  features and the partial transcript (`raw`, `:218`, `:227`). After a lock the decrypted input's name is gone
  (`tmp-registry.ts:34-46`), but the open file and the memory stay until the thread reaches a check.
- So today "Lock project" answers while a process may still be working on that project's recording, holding it
  decoded, for an unbounded time (one uninterruptible step), and the engine may not hear "ended" within its 2 s
  bound. Then a key-less tail holds the place (`worker-client.ts:969-1021`) and, if the worker never confirms,
  the rerun waits for the next start: what stays of FR-828 point 1.

**The goal (the task's sentence):** when "Lock project" answers, no process is still working on that project's
recording, no decrypted copy and no partial text of it is in any process's memory or on disk under a name, and this
holds even in the middle of a step that cannot be interrupted today.

---

## B. THE FACTS THIS DESIGN BUILDS ON (each checked in the code)

1. The worker is started by the service, not detached: `spawn(...)` without `detached` (`worker-client.ts:1520-1532`),
   so it stays in the service's process group; the shell's group kill at quit reaches it (`service.rs:303-322`, facts
   paper 3).
2. Children the worker starts today go into a NEW session (`jobs.py:150`), so the shell's group kill does not reach
   them; they are killed only by `kill_tree` (`jobs.py:170-200`: SIGTERM to the group, SIGKILL after 3 s).
3. The worker's life line: the END of its standard input stops it (`__main__.py:153-163`); its stop runs
   `manager.shutdown()` (`:169`), which cancels every job and waits at most 5 s (`jobs.py:266-274`).
4. The child environment is an allow-list: no `AO_*`, no `PYTHONPATH`, no token (`jobs.py:33-51`).
5. A job's status becomes visible only at the end of `_run`'s `finally` (`jobs.py:311-329`); a handler that returns
   although a cancel was asked is `cancelled` (`:292-293`). A cancel that lands between `:292` and `:325` is too late
   (FR-825P4, B6).
6. `POST /jobs/<id>/cancel` answers `job.to_json()` at once (`app.py:232-235`; `jobs.py:244-264`); the engine's
   `endForLock` ignores that answer and asks `GET /jobs/<id>` until it reads a terminal status, within
   `LOCK_CANCEL_BOUND_MS` = 2 000 counted from the lock (`worker-client.ts:261`, `:1028-1049`).
7. The lock route answers without waiting for any worker job: `void state.lockEncryptedNow(s, id, "lock")`
   (`apps/library-service/src/routes/projects.ts:179-192`); Ruling R386 (b) says the route "answers at once that the
   project is locked for reading".
8. The lock's removal of the work folder is synchronous inside `lockProject` (`repo/projects.ts:645-650` →
   `worker-client.ts:683-688` → `holdPlace`, `tmp-registry.ts:34-46`). Unchanged by this design.
9. A job's `finally` frees the place and sets `life.cutEnded` when the worker confirmed in time
   (`worker-client.ts:866-871`); `run`'s `finally` then offers the project's pending jobs again if it is unlocked
   (`:582-588`; `reofferIfFree` `:391-398`).
10. The packaged program already starts itself as a child: `sys.executable -m ocrmypdf` and `-m gallery_dl`
    (`packaging/entry.py:23-24`, `:104-117`); anything else is refused (`:118-119`); `freeze_support()` runs first
    (`:122-126`). One-folder build (`packaging/ao-worker.spec`).
11. Every failure code the worker sends for a transcription reaches a person as an existing sentence: live,
    "The media helper could not finish the job." (`apps/library-service/src/errors.ts:238`); from the journal, the
    same for an unknown code (`transcriptions.ts:92-98`). A lock shows the existing `LOCKED` sentence
    (`transcriptions.ts:46`).
12. The worker keeps ONE model in memory between jobs today (`_model_cache`, `transcribe.py:33-34`, `:118-134`), for
    the worker's whole life.

---

## C. THE DESIGN, STEP BY STEP

### C.1 The life of one transcription's process

| Step | Who | What |
|---|---|---|
| 1 | engine | Unchanged up to the send: decrypts into `.tmp/worker-<id>/in/<name>` (0600), `POST /jobs` with `returnText` for an encrypted project (round 28). |
| 2 | worker, `JobManager._run` | The job's thread calls the handler `transcribe.run(job, ctx)` as today. |
| 3 | worker, `transcribe.run` | Checks the input exists (`transcribe.py:190-191`, kept). Builds the request `{ "input": <job.input>, "params": <p>, "modelsDir": str(models_dir()) }`. NO output path, NO token, NO other path. Calls `ctx.run_child(child_argv(), request, on_progress=ctx.progress)`. |
| 4 | worker, `JobContext.run_child` (new) | `subprocess.Popen(argv, stdin=PIPE, stdout=PIPE, stderr=None, env=transcription_child_env(), cwd=child_cwd(), close_fds=True)`, NOT in a new session (POSIX) and with `CREATE_NO_WINDOW` only (Windows). Registers the process in `job.procs` marked `kill_now`. If the job was cancelled meanwhile, kills it at once (as `popen` does, `jobs.py:152-157`). Writes the request as ONE line to the child's standard input, flushes, and KEEPS that pipe open (it is the child's life line). |
| 5 | child, `transcribe_child.main` (new) | Refuses to run if a token variable is in its environment or if it has arguments beyond its mode (as `__main__.check_launch`). Moves its standard output aside (`frames = os.fdopen(os.dup(1), "w")`, then `os.dup2(2, 1)`): any stray print of a library goes to standard error, never into the frames. Reads the ONE request line (at most 64 KiB). Starts the life-line watcher (C.1.1). Sets its umask to 077. Calls `transcribe.recognise(...)`. |
| 6 | child | Progress: one line `{"progress": 0.42}` per change of at least 0.01 (the same values as `transcribe.py:203`, `:207`, `:229`). |
| 7 | child | At the end: the two texts are built exactly as `transcribe.py:254-255` builds them (`json.dumps(ordered, ensure_ascii=False, indent=1)`, `to_vtt(ordered)`), checked with a strict `encode("utf-8")` (round 28's W4: a lone surrogate fails as today), and sent as ONE line `{"result": {"meta": {...}, "texts": {"segments.json": ..., "transcript.vtt": ...}}}` with `json.dumps`' default `ensure_ascii=True`, so the line holds no raw line break. Then exit code 0. |
| 8 | child, on an error | A `JobError` becomes one line `{"error": <JobError.to_json()>}` (code, message, tool), exit 0. Any other exception becomes `{"error": {"code": "INTERNAL", "message": "<ExceptionName> in audio.transcribe"}}` (the form of `jobs.py:309`), exit 0. |
| 9 | worker, `run_child` | Reads the child's standard output line by line (a line over 256 MiB is refused: `INTERNAL`). On end of file: closes the child's standard input, `p.wait()` (the child is reaped), removes it from `job.procs`. Then, in this order: cancel asked → `JobCancelled` (any result line is dropped); an error line → that `JobError`; a result line and exit code 0 → returns the result; anything else (killed by the system, a crash, exit without a result) → `JobError("INTERNAL", "ChildExited in audio.transcribe")`. |
| 10 | worker, `transcribe.run` | With `returnText`: returns `{"output": str(out), "meta": meta, "texts": texts}` (round 28's shape); nothing written. Without: `out.mkdir`, writes both files exactly as `transcribe.py:253-255`, returns as today. |
| 11 | worker, `_run` | Unchanged except C.2.4 (the finish and a cancel decided under one lock). |

What the child inherits, and nothing else:
- Descriptors: 0 (the request and life line), 1 (frames), 2 (the worker's standard error, which the service reads,
  `worker-client.ts:1540-1543`). `close_fds=True` (Python's default): not the worker's listening socket, not another
  job's pipes.
- Environment: `transcription_child_env()` = `child_env(None)` (`jobs.py:45-51`: the allow-list, the token removed,
  no TMPDIR given) plus exactly two names copied ONLY when set in the worker's own environment: `PYTHONPATH`
  (development and the end-to-end fake; the frozen program does not read it) and `AO_FAKE_SPEECH_CONTROL` (the
  end-to-end fake's control folder, `packages/library/tests/fixtures/fake-speech/faster_whisper/__init__.py`). No
  `AO_MODELS_DIR` (the folder travels in the request), no `AO_TOOLS_DIR`, no `AO_WORKER_*`. Question (c).
- Paths: only this job's decrypted input. The child is never told the output folder or the library's root.
- Working folder: the program's own folder (`child_cwd()`: `Path(sys.executable).parent` when frozen; the parent of
  the `ao_worker` package in development, so `-m ao_worker.transcribe_child` finds it). Never the library.
- Keys: none. The worker never holds a key (the engine decrypts, `worker-client.ts:716-725`).

#### C.1.1 The life line: a child must not outlive its parent

- **The pipe.** The worker holds the write end of the child's standard input for the child's whole life. After the
  request line, a daemon thread in the child (`_watch_parent`) blocks in `os.read(0, 4096)`. When it returns empty
  (the worker is gone: exited, crashed, killed), it calls `os._exit(75)`. The kernel closes the pipe when the worker
  dies for any reason, SIGKILL included. The same idea as the worker's own life line (`__main__.py:153-163`), but
  with `os._exit`: no clean-up, no waiting.
- **Linux, in addition:** `prctl(PR_SET_PDEATHSIG, SIGKILL)` through `ctypes` at the child's start, then a check
  that `os.getppid()` is still the pid the request names (`"parent": os.getpid()` added to the request by the worker);
  if not, `os._exit(75)` (the parent died before the `prctl`). One catch: on Linux `PDEATHSIG` fires when the
  parent THREAD that started the child ends, not only the process. That thread is the job's thread, which waits for
  the child, so it outlives the child in every normal path; L-P5 pins it. If that proves fragile, the `prctl` is
  dropped and the pipe alone remains.
- **macOS has no `PDEATHSIG`.** The pipe watcher is the only mechanism. Its delay is the time until the child's
  Python can run the watcher thread: the Global Interpreter Lock must be free. CTranslate2, onnxruntime and most
  NumPy work release it while they compute (library knowledge, not checked); a long native call that holds it would
  delay the exit until it returns. That is PRESS POINT P5b (section G).
- **The shell's group kill at quit** reaches the child, because the child is NOT put in a new session: worker and
  child stay in the service's process group (fact B1). This is better than today's OCR children (fact B2).

### C.2 The worker, file by file

#### C.2.1 `services/media-worker/ao_worker/transcribe.py`

- Split `run` (`:184-261`) into two functions, no change of behaviour inside the recognition:
  - `recognise(src: Path, p: dict, check: Callable[[], None], progress: Callable[[float], None]) -> tuple[list[dict], dict]`:
    the body of `:185-251` and the meta of `:256-260`, with `ctx.check_cancelled` replaced by `check` and
    `ctx.progress` by `progress`. Returns `(ordered, meta)`. It runs in the child; in the child `check` is a no-op
    (the child is killed, not asked). The checks stay in place: they cost nothing and keep the existing tests of the
    stage order meaningful (L.1).
  - `run(job, ctx)`: the parent handler of C.1 steps 3 and 10.
- `to_texts(ordered) -> dict[str, str]`: the two expressions of `:254-255`, one place for both the child and the
  parent's file writing, so the files of a plain project are byte for byte today's.
- `_model_cache` and `_model_lock` (`:33-34`) stay; they now live only in a child, for one job. The parent never
  imports `faster_whisper` for a transcription (it imports it lazily only inside `recognise`, `model_path`,
  `language_codes`; `validate_job` still calls `language_codes`, which imports only the tokenizer table, as today).
- The module docstring: one developer sentence on the child.

#### C.2.2 `services/media-worker/ao_worker/transcribe_child.py` (new, about 170 lines)

- `child_argv() -> list[str]`: `[sys.executable, "--transcribe-child"]` when `getattr(sys, "frozen", False)`, else
  `[sys.executable, "-m", "ao_worker.transcribe_child"]`.
- `child_cwd() -> str` (C.1).
- `main() -> int`: C.1 steps 5 to 8 and C.1.1. `if __name__ == "__main__": sys.exit(main())`.
- `_watch_parent(fd)`, `_set_pdeathsig()` (Linux only; a failure of `prctl` is ignored: the pipe remains).
- `EXIT_PARENT_GONE = 75`.
- No HTTP, no token, no `tools.sweep()`, no logging set-up beyond `logging.basicConfig(stream=sys.stderr)` with the
  level the worker passes in the request (`"logLevel"`), so the child's log lines are counts only, as today's
  (`transcribe.py:257`).

#### C.2.3 `services/media-worker/ao_worker/jobs.py`

- `transcription_child_env()` (beside `child_env`, `:45`).
- `JobContext.run_child(argv, request, on_progress) -> dict` (C.1 steps 4 and 9). The reader runs in the job's own
  thread (it is waiting anyway). The child is appended to `job.procs` and also to a new `job.kill_now: set` under
  `job.lock`.
- `kill_now(p)`: `p.kill()` (SIGKILL on POSIX, `TerminateProcess` on Windows); never `killpg` (the child shares the
  worker's group: a group kill would kill the worker).
- `JobManager.cancel(job_id, wait: float = 0.0)`: unchanged for a queued job. For a running job: under `job.lock`,
  set the cancel event and copy `procs`; then `kill_now` each process in `kill_now`, `kill_tree` the others (as
  today). Then, if `wait > 0`: `self.cond.wait_for(lambda: job.status in TERMINAL, wait)`. Returns the job.
- `CANCEL_WAIT_SEC = 1.0`.
- `_run`'s `finally` (`:311-329`): `kill_now` for any child of the job still alive (as `kill_tree` is used at
  `:313-316` today), before the workdir removal.
- `shutdown` (`:266-274`): unchanged; its cancels now kill transcription children at once.

#### C.2.4 The finish and a cancel under one lock (closes FR-825P4's race B6 for media jobs; its own commit)

- In `_run`'s `finally`, the final assignment (`:319-325`) is made under `job.lock`, and re-checks: if
  `status == "done"` and `job.cancel_event.is_set()` and `self.cancel_after_return`: `status = "cancelled"`,
  `result = None`.
- In `cancel`, the event is set under `job.lock` only while `job.status == "running"`.
- A cancel of a job that is ALREADY `done` (the cancel came after the end): for `cancel_after_return` managers the
  job becomes `cancelled` and its `result` is dropped (the texts go with it). Today such a cancel leaves it `done`
  with its result until a GET or 600 s (`jobs.py:256-257`, `:239-242`). Both callers of a cancel (the lock, the
  person's cancel, a destruction, a close) want the result not to be used; the engine never stores after it has sent
  a cancel. Question (e).
- The cancel's HTTP answer never carries a `result` (the route answers `{id, type, status, progress}` or the error).

#### C.2.5 `services/media-worker/ao_worker/app.py`

- The cancel route (`:232-235`): `self.server.manager.cancel(id, wait=CANCEL_WAIT_SEC)` (the tool manager without a
  wait); the answer without `result` (C.2.4).
- `validate_job`: unchanged (round 28 adds `returnText`).

#### C.2.6 `services/media-worker/packaging/entry.py`, `ao-worker.spec`, `smoke_test.py`

- `entry.py` `main()`: `if args == ["--transcribe-child"]: from ao_worker.transcribe_child import main as child; return child()`.
  The usage line on standard error gains the mode (developer text, never on a screen). Every other argument is still
  refused (`:118-119`). The mode runs no code given to it: it reads one JSON request and recognises one file.
- `ao-worker.spec`: `"ao_worker.transcribe_child"` in `hiddenimports` (it is imported lazily).
- `smoke_test.py` (the packaged program's own test, run on the Mac runner): around the existing transcription
  (`:456`, `:519`): (a) while it runs, a child `ao-worker --transcribe-child` exists (listed by `ps -o pid,ppid,command`)
  whose parent is the worker; (b) a second transcription is cancelled 2 s after its start (inside the model load or
  the decode of a long clip): the cancel's answer reads `cancelled` and the child pid is gone within 1 s; (c) a third
  is started and the WORKER is killed with SIGKILL: the child pid is gone within 3 s.

### C.3 The engine and the service

#### C.3.1 `packages/library/src/worker-client.ts`

- `endForLock` (`:1028-1049`): the cancel's answer is read: `const st = await this.request<WorkerJobState>("POST", ...)`;
  if `TERMINAL.has(st?.status)`: `cut.ended = true; return;`. Otherwise as today (ask until the bound).
- The tail's one cancel (`:987-990`): the same reading; if terminal, release the place at once (as `:1002-1006`).
- The person's cancel in `poll` (`:885-890`): unchanged (the next GET, 200 ms later, reads `cancelled`).
- New: a map of the runs in progress, `private readonly runs = new Map<string, { projectId: string; settled: Promise<void> }>()`,
  filled in `run` (`:561-589`) around `runClaimed` and emptied in its `finally` AFTER `claimed.delete(id)` and the
  re-offer, so that "settled" means: the job's promise has settled, its key copy is dropped, its place is freed (or a
  tail holds it), it is no longer claimed.
- New: `settledFor(projectId: string, untilMs: number): Promise<"ended" | "bound">`: waits for every run of that
  project, at most until `untilMs` (an absolute time). Nothing of other projects is waited for.

#### C.3.2 `apps/library-service/src/state.ts` and `routes/projects.ts` (Question (a))

- `lockEncryptedNow` (`state.ts:2886-2913`) is unchanged.
- New `ServiceState.workerSettled(s, id, at)`: `s.workerClient?.settledFor(id, at + LOCK_CANCEL_BOUND_MS)` or at once
  when there is no client.
- The lock route (`routes/projects.ts:179-192`): `const at = Date.now(); void state.lockEncryptedNow(s, id, "lock");
  state.publishState(); await state.workerSettled(s, id, at); return { unlocked: false };`. The project is locked
  for every read from the first line, as R386 (b) rules; only the HTTP answer waits, at most 2 s, normally the time of
  one SIGKILL and one exchange on the loopback (estimated tens of milliseconds; measured by L-E2).
- The folder-gone path (`lockEncryptedNow(…, "gone")`, `state.ts:2454`, `:2736`, `:2781`) does not wait: no route
  answers there.

#### C.3.3 Not changed in the engine

`tmp-registry.ts`, `destroy-jobs.ts`, `job-journal.ts`, `transcription-jobs.ts`, `transcript-store.ts`,
`transcriptions.ts`, `transcription-list.ts`, the screens, the protocol's request side. The stand-in workers of every
existing test still work: they answer the cancel with a non-terminal or terminal state, and `endForLock` handles both.

---

## D. EVERY WAY A TRANSCRIPTION ENDS: order, guarantee, bound, what is left, what a person sees

**The guarantee, in plain words.** When the child has been sent SIGKILL, the worker waits for it (`p.wait()`)
before the job can read `cancelled`. So "the worker says ended" means "the process is dead and reaped", not only
"signalled". The kernel frees its memory; its open descriptor of the input closes. The engine learns it from the
cancel's answer (usually) or the next GET.

| Event | Exact order | Guarantee when it answers | Bound | Work copy and folder | A person sees |
|---|---|---|---|---|---|
| **Lock** | 1. `lockProject`: the lock stop aborts; `onLock` → `holdPlace(tmp)` removes the folder's name and puts an empty file in its place (synchronous; unchanged). 2. `lockAtOnce`: index purged, key wiped (unchanged). 3. The service forgets the transcription and stops the list (unchanged). 4. NEW: the route waits (`workerSettled`). Meanwhile `poll` wakes, `endForLock` sends the one cancel; the worker SIGKILLs the child, reaps it, `_run` ends the job `cancelled`, the cancel's answer says so; the engine records `cancelled PROJECT_LOCKED` (job kept), drops the key copy, removes the empty file and frees the name (`:866-871`). 5. The route answers. | Dead and reaped; nothing of the project in the worker's or the child's memory (the worker held only progress numbers); the engine's key copy dropped; no name. | 2 s from the lock (existing bound). Normally tens of ms (estimate; L-E2 measures it on the stand-in, the smoke test on the Mac). | The decrypted input: its name goes at step 1 (unlink, not overwrite: Part 0's rule is the next design, FR828R882). With the child dead, no process holds it open when the route answers. | The lock as today, at most 2 s later. The transcription shows the existing `LOCKED` sentence after the unlock. |
| **Lock, worker does not answer in 2 s** (a hung worker: not the child, which is killed by the worker) | As above; the route answers at the bound; a tail holds the place (unchanged). | The route answers WITHOUT the proof; the name is gone as today. Named in K. | 2 s | As today. | As today. |
| **The person's cancel** | `Transcriptions.cancel` aborts; `poll` sends the cancel; the worker kills and reaps; the next GET reads `cancelled`; the folder is removed (`:867`). | Dead and reaped before `cancelled` is shown. | One poll (200 ms) after the kill. Unbounded today for a plain project (R866 3): now bounded in practice by the kill. | Removed in `finally`. | "Stopping the transcription…" for a moment, then the existing `CANCELLED` sentence. |
| **Destruction of the recording** | `onDestroy` → `setAsideAndHold`; `endIfCut`/`endForLock` with the one cancel; the child is killed and reaped; the engine reads `cancelled` from the answer; the destruction overwrites and removes the set-aside folder (R891). | The overwrite runs after the child is dead: no process reads the file while it is overwritten. | The destruction's existing bound (`LOCK_CANCEL_BOUND_MS`, `destroy-jobs.ts:219-243`), now met in the normal case. | Overwritten and removed by the destruction (unchanged). | Unchanged. |
| **The library's close** | `closeLibrary` interrupts (`state.ts:1801-1804`); `poll` sends the cancel; the child is killed; the close's 5 s wait (`:1828-1829`) ends early; `workerClient.close()`. | The child dead before the close's wait ends (normally). The job stays pending (an interrupt is not recorded). | 5 s (existing). | Removed in `finally` once the worker answered (normally within the wait). P8 of the facts paper still applies to the stand-in only. | Unchanged. |
| **The app's quit** | The shell asks the service to stop; `shutdown` closes the library (above), then `worker.stop()`: standard input closed, SIGTERM; the worker's `manager.shutdown()` kills children at once; SIGKILL after 5 s (`worker-client.ts:1547-1556`). If the shell then SIGKILLs the group (`service.rs:303-322`), the child is in that group. | No child survives the service's group. | 10 s (the shell's) at most. | The job pending; a crash leftover folder swept at the next writable open (unchanged). | Unchanged. |
| **The worker crashes or is SIGKILLed** | The kernel closes the child's standard input; the child's watcher calls `os._exit(75)`; on Linux PDEATHSIG kills it too. The engine's poll fails; the job stays pending (`WorkerUnavailableError`). | The child ends without its parent's help. | macOS: the watcher's delay (P5b); Linux: at once. | The child never wrote a file; the engine removes the folder in `finally`. | Unchanged ("waiting"; runs again when the helper is back, or at the next start). |
| **The service crashes** | The worker's standard input ends; the worker stops (`__main__.py:160-163`), its shutdown kills the child at once. | As today for the worker; the child no longer depends on a thread reaching a check. | The worker's shutdown (5 s at most; now milliseconds for a transcription). | Folder left to the next writable open (unchanged; holds no transcript text since round 28 for an encrypted project). | Unchanged. |
| **The child itself crashes or the system ends it (memory)** | EOF without a result line; exit code not 0 → `INTERNAL`. | — | — | Removed in `finally`. | "The media helper could not finish the job." (existing). |

What the WORKER process still holds of a project after the lock answers: nothing it did not hold before a job
started. During a job the worker holds the request (a path), the progress numbers, and at the very end the result
line (the texts) for the time between the child's exit and the engine's GET (one poll, 200 ms), or until a cancel
drops it (C.2.4). Python strings are not zeroed when freed (H5 of FR-825P4; same class, named in K).

---

## E. AFTER THE LOCK: the transcription runs again at the unlock, exactly once

1. In the normal case the job's `finally` has run before the lock answers (C.3.2): the journal holds `cancelled`
   with `PROJECT_LOCKED` and the job kept (`cancelForLock`, `worker-client.ts:956-959`); the job is not claimed; its
   place is free (`heldTemp` no longer has it).
2. The unlock runs `afterUnlock` (`routes/projects.ts:174`), which offers the pending transcriptions as today
   (`Transcriptions.rerun`, `transcriptions.ts:189-221`). The job is free, so it runs. `reofferIfFree` at step 1 ran
   while the project was locked and did nothing (`:393`). So it runs ONCE, by the unlock.
3. If an unlock comes before the lock's answer (another request, not the screen's own): `reofferIfFree` in `run`'s
   `finally` and the unlock's `afterUnlock` may both offer it; the second finds it claimed (`ALREADY_RUNNING`,
   `:563`) or its record already claimed by the rerun (the journal's rerun claim, R869 3). Once.
4. The journal records, in order: `queued`, `running`, `cancelled` `PROJECT_LOCKED` (job kept), then at the rerun
   the claim and `queued`, `running`, `done`. No new kind of line, no new field.
5. What stays of FR-828 point 1 after this design: only the hung-worker row of D (the worker does not answer within
   2 s). Then the tail behaves as today and the rerun waits for the worker's word or the next start. An optional
   stage 3 (K3) closes it for transcriptions: the tail releases the place when the worker PROCESS has exited,
   because a transcription child writes nothing in the library and dies with its parent.

---

## F. THE COST

What a fresh process per transcription costs (none of these numbers is measured in the repository; mine are
ESTIMATES from general knowledge and must be replaced by P2 and P3):

| Part | Today | With a child | Estimate |
|---|---|---|---|
| Start of the program and imports (NumPy, CTranslate2, onnxruntime, PyAV) | once per worker | once per transcription | 1 to 3 s on Apple Silicon for a one-folder build (no unpacking, fact B10) |
| Model load (read `model.bin`, prepare int8) | once per worker and model | once per transcription | `small` about 1 s, `medium` 2 to 5 s, `large-v3` 5 to 12 s; the second load reads from the system's file cache |
| Memory while a transcription runs | worker + model + audio | worker (small) + child (model + audio) | the same in total for one transcription |
| Memory between transcriptions | the model stays in the worker for ever (B12): 0.5 to 3 GB | nothing: the child is gone | LESS than today |
| Two transcriptions at once | one shared model | two models | `large-v3` int8 twice could pass 6 GB on a Mac with 8 GB: see Question (d) |

Is it acceptable? For an interview of an hour (tens of minutes of recognition on a CPU) a few seconds is about 1 %.
For a link capture's 30 s clip it may double the time. I judge it acceptable for every case that matters to the
owner's work, and it buys the lock's guarantee.

**Is anything kept warm?** Not in the first stages. Option for later (K4): one "spare" child, started after a
transcription ends, that imports the libraries and loads the last model, holds NO request and NO path, and waits for
one request line; it is used for exactly ONE transcription and then ends like any other child. It holds nothing of a
project because it has received nothing yet; a lock never needs to touch it. It costs the idle memory that the
worker's `_model_cache` costs today. Built only if P2 shows a load above about 10 s for the model the owner uses.

---

## G. THE PACKAGED MAC APP: THE PRESS POINT

**What is known.** The packaged program already starts itself as a child (`-m ocrmypdf`, `-m gallery_dl`; B10) and
the smoke test runs it on the Mac runner (facts paper 4, item 2). No sandbox, no hardened runtime, ad hoc signing
today (`apps/desktop/macos/signing.json`). `subprocess` on macOS starts with fork-and-exec or `posix_spawn`; nothing
of the parent's Python runs in the child before `exec`, so the "fork after native threads" hazard does not apply. I
do NOT use `multiprocessing` (its frozen `spawn` hand-over through `freeze_support` is the unproven path; facts paper
4; and it adds a resource-tracker process and pickling).

**PRESS POINT P4' (the smallest probe that must pass before anything is built):** on the Mac runner, a throwaway
build of the packaged worker whose `entry.py` has ONLY the new `--transcribe-child` mode (the module of C.2.2 in its
final form, nothing else of this design), and a probe script (not the app) that:
1. starts `Contents/Resources/ao-worker/ao-worker --transcribe-child`, sends one request for the smoke clip with the
   `tiny` model, and reads a result line with both texts (proves: the frozen program starts a second time, imports
   every native library, loads a model, and the frames travel);
2. starts it again on a clip of at least 10 minutes, and 1 s, 3 s and 6 s after the start sends SIGKILL
   (inside the decode, the model load, `model.transcribe`'s own work): `waitpid` returns within 1 s each time;
3. starts it from a parent process that is then SIGKILLed (the parent: a frozen `ao-worker` would be ideal; a plain
   Python parent is enough for the pipe): the child is gone within 2 s, at each of the same three moments (this is
   **P5b**, the watcher's delay under the interpreter lock);
4. repeats 1 to 3 with the hardened runtime switched on with NO entitlement (Task 37g's expected state,
   `apps/desktop/README.md:481-486`), if the runner can sign that way; otherwise this item waits for Task 37g and is
   named.

Also read once, before building: P6 of the facts paper (did the smoke test's OCR really run `ao-worker -m ocrmypdf`
on the runner?), which proves item 1's half for free if yes.

**If it fails:**
- Item 1 fails (the mode does not start frozen): first look at `hiddenimports` and `entry.py`; if the frozen program
  cannot be started twice at once at all, a second executable `ao-transcriber` is built in the same one-folder bundle
  (PyInstaller's multi-program build sharing `_internal/`), and `child_argv()` names it. Cost: about a day of build
  work and a check in `build-macos.test.mjs`. If that too fails, STOP: the other starting point needs the same
  program started twice, so it would fail the same way; the coordinator decides.
- Item 2 fails (a killed child is not reaped within 1 s): that is the kernel; nothing in this design can help. The
  bound of D becomes the measured time. Not expected.
- Item 3 fails (the watcher waits for a long step on macOS): the child still dies, later. Fallback, Question (f):
  the engine starts the worker as the leader of a process group of its own (`detached: true` on POSIX) and its
  `stop()` kills the GROUP after its 5 s, which reaches a transcription child (same group) at once; the worker's own
  shutdown at the end of its standard input is unchanged. The residue (the worker dies by itself, not by the engine,
  during such a step) is named.
- Item 4 fails (hardened runtime): the README already expects that code may have to move out of
  `Contents/Resources` (`:484-486`); that is Task 37g's work and the probe tells it what to do.

---

## H. OTHER JOB KINDS IN THE WORKER

- **Text from scans (`pdf.ocr`), viewing copies of videos (`video.proxy`), downloads (`capture.download`): OUT.**
  They already run their work in a child (ocrmypdf, ffmpeg, yt-dlp/gallery-dl) that a cancel kills (SIGTERM to its
  group, SIGKILL after 3 s, `jobs.py:170-200`). Two things of this design reach them anyway, at no extra cost: the
  cancel's answer waits up to 1 s for the job's end (C.2.5), so `endForLock` usually gets "ended" at once; and the lock
  route's wait covers every worker job of the project (C.3.1 counts runs of every kind). Their children stay in their
  own sessions (they may start grandchildren; `kill_tree` needs the group); the shell's group kill still does not
  reach them (fact B2): listed (K6).
- **Viewing copies of photos (`image.proxy`): OUT, listed.** A large raw photo is decoded in the worker's own thread
  (`image_proxy.py:50-70`), checks only at `:120` and `:137`. Same class as the old transcription, much shorter
  (seconds). With `run_child` in place, moving it is about 60 lines; not in this design, so that the first stage
  stays about recordings (K5).
- **Tool installs: OUT.** They hold nothing of a project.
- **A link capture's own transcription step and the command line's `transcribeSource`:** IN automatically; they send
  the same `audio.transcribe` job (`capture/link-capture.ts:417-441`, `:458`).

---

## I. WINDOWS LATER: what this design must not rule out (and does not)

- The child is started with `subprocess` (no `fork`); the frozen program is `ao-worker.exe --transcribe-child`;
  `freeze_support()` stays harmless.
- `kill_now` is `p.kill()` = `TerminateProcess`: immediate; no group needed (the child has no children). No SIGTERM
  grace is assumed anywhere.
- The life line is a pipe: its end is seen on Windows as on POSIX. A Windows build can ADD a Job Object with
  "kill on job close" around the child in `run_child` (the Windows form of PDEATHSIG); one function, one place.
- The order that Windows needs (Part 0 point 5; facts paper 8): end the process that holds the input open, THEN
  remove the name. With the lock route waiting for the job's end (C.3.2), the job's own `finally` removes the folder
  after the child is dead and before the lock answers, in the normal case; on Windows the synchronous `holdPlace`
  fails on the open file (`tmp-registry.ts:39`), and the `finally`'s removal then succeeds. So this design gives the
  Windows stage the right order without relying on unlinking an open file. Not built for Windows now.
- Line ends: the child's texts carry LF on every platform (FR-825P4 B16; unchanged).
- Nothing uses `start_new_session`, `os.killpg`, `prctl` or `/proc` without a platform guard.

---

## J. WHERE THIS STARTING POINT IS WEAK, and what the other one would do better

Honestly:

1. **The proof of death comes from the worker's word, over HTTP.** The engine cannot kill the child; it asks the
   worker, and believes the answer. If the worker is hung (a deadlock, a bug, an HTTP thread starved), the lock
   answers at its bound without the proof (D, second row). The other starting point (the engine starts a separate
   process per transcription) holds a `ChildProcess` handle: `kill("SIGKILL")` and the `exit` event are a proof that
   needs no protocol and no third party. That is strictly stronger for the sentence "dead and waited for".
2. **The engine cannot reach the child when the worker is gone.** It relies on the child's watcher (C.1.1), whose
   delay on macOS is unknown (P5b). With the engine as the parent, the service's own death closes the pipe directly,
   and the shell's group kill reaches it the same way as here.
3. **A new frozen mode.** This design needs `--transcribe-child` in `entry.py` (the press point). The other one can
   start `ao-worker` with NO argument, the start path the app already uses and the smoke test proves. (But a whole
   second worker would run its own HTTP server, its own token, its own port, and `tools.sweep()` at every start,
   `app.py:258`, which could remove a half-done tool install of the main worker: a real hazard the other designer must
   handle. And it brings back the in-thread recognition inside that second worker, so its cancel still needs a kill
   of the whole process.)
4. **One more hop for the texts.** Child → worker → engine; the worker holds the texts for one poll. The other
   design has child → engine.
5. Where this starting point is stronger: the engine changes by about 50 lines; the protocol keeps its one door;
   the lock, destruction, close and journal code is untouched; every stand-in of every existing test keeps working;
   the worker keeps one place for queueing, concurrency and the tools lane; no new port, no new token.

**My judgement, said plainly:** this starting point is good enough for the goal in every case but the hung worker,
and it is the cheaper one. If the coordinator ranks "the engine's own proof of death" first, a HYBRID is better than
either: the ENGINE starts the child of C.2.2 directly (the same `--transcribe-child` mode, the same request line and
frames, no HTTP, no sweep), holds its handle, and kills and reaps it itself at the lock. Everything in C.1, C.1.1,
C.2.2 and G carries over to that hybrid unchanged; only C.2.3-C.2.5 and the engine's side would differ. Question (b).

---

## K. WHAT IS NOT BUILT (left open on purpose, to be listed)

- **K1. The input copy's overwrite at the lock** (Part 0 of `task-R28-rulings.md`): the next design, FR828R882. This
  design makes its job easier: when the route answers, no process holds the file open (in the normal case), so an
  overwrite after the answer has no reader.
- **K2. A hung worker** (D, second row): the lock answers at 2 s without the proof; the tail as today. The fallback of
  Question (f) narrows it.
- **K3. The tail released when the worker process exits** (stage 3, optional): closes what stays of point 1 for
  transcriptions. Needs the engine to know the worker exited (`WorkerHandle.process`'s `exit`) and to apply it only to
  `audio.transcribe` jobs (an OCR child, in its own session, may outlive the worker and write).
- **K4. A warm spare child** (F).
- **K5. `image.proxy` in a child** (H).
- **K6. OCR, video and download children outside the shell's group kill** (fact B2; facts paper 3).
- **K7. Freed memory is not zeroed.** The worker's Python strings of the texts and the child's pages are freed, not
  overwritten; a dead child's pages are reclaimed by the kernel and given zeroed to any other process; swap on macOS is
  encrypted. Same class as FR-825P4 H5.
- **K8. FR-863 and FR-864** unchanged (the worker forgets a finished job at the GET; a second store after a crash).
  C.2.4 removes the B6 race from FR-863's list, nothing else.
- **K9. A child in uninterruptible kernel sleep** (a read from a network share that hangs): SIGKILL waits for the
  read; the bound then fails as for a hung worker. Only for a library on a network share.

---

## L. TESTS FIRST (each written and seen to fail before the code)

Seams needed:
- A fake speech library for pytest: `services/media-worker/tests/fixtures/fake_whisper/faster_whisper/__init__.py`
  (about 120 lines; modelled on the end-to-end fake). Driven by `AO_FAKE_SPEECH_CONTROL`: a file `stage` names where
  to block (`decode`, `regions`, `load`, `transcribe-call`, `segment`, `window`, `flag`); at that point it writes
  `held-<pid>` and blocks in a loop that checks NOTHING (`while True: time.sleep(0.01)`), so only a kill ends it; a
  file `record` makes it write the request it got and `sorted(os.environ)` and `os.listdir("/proc/self/fd")` (Linux)
  to `seen-<pid>.json`.
- `transcription_child_env()` copies `PYTHONPATH` and `AO_FAKE_SPEECH_CONTROL` (C.1), so the tests and the
  end-to-end fake reach the child.
- No product seam beyond those two names.

### L.1 Worker (pytest; new file `tests/test_transcribe_child.py` unless named)

- **L-P1 `test_child_returns_both_texts_and_writes_nothing`**: `transcribe.run` through a `JobManager`, fake library,
  `returnText: True`: `done`; `texts` keys exactly the two names; nothing under `tmp_path` but the input; the child's
  `held`/`seen` pid is not the test's pid and is gone (`os.kill(pid, 0)` raises `ProcessLookupError`). *Catches:*
  recognition still in the worker's thread (pid equal); a file written.
- **L-P2 `test_plain_files_are_byte_for_byte_todays`**: without `returnText`: the two files equal `to_texts(ordered)`
  of an in-process `recognise` with the same fake. *Catches:* a different serialisation in child or parent.
- **L-P3 `test_cancel_kills_the_child_inside_a_step_that_checks_nothing[stage]`**, parametrised over the seven stages:
  wait for `held-<pid>`; `mgr.cancel(id, wait=1.0)` returns within 1.0 s with status `cancelled`; then
  `os.kill(pid, 0)` raises (dead AND reaped: a zombie would still answer). *Catches:* a cancel that only sets the event;
  `kill_tree` used on the child (its group is the test's own: the test process is killed, the test fails); answering
  before `p.wait()`.
- **L-P4 `test_cancel_answer_says_cancelled`** (`tests/test_api.py`, the in-process server of `conftest.py:94-97`):
  `POST /jobs/<id>/cancel` on a held child answers 202 with `status == "cancelled"` and no `result`. *Catches:* no wait
  in the route; a `result` in the cancel's answer.
- **L-P5 `test_child_ends_when_the_worker_is_killed`**: the real worker started as a process (token on standard
  input, fake on `PYTHONPATH`), a held transcription, the worker SIGKILLed: the child pid is gone within 2 s.
  *Catches:* the child started in a new session AND without a watcher (on Linux PDEATHSIG alone would pass: see L-P6).
- **L-P6 `test_life_line_end_ends_the_child`**: the child started directly (`python -m ao_worker.transcribe_child`),
  held, its standard input closed while the test (its parent) lives: exit code 75 within 1 s. *Catches:* the watcher
  removed (PDEATHSIG cannot fire: the parent lives).
- **L-P7 `test_child_gets_no_token_no_ao_variables_no_extra_descriptors`**: the worker's environment holds
  `AO_MODELS_DIR`, `AO_TOOLS_DIR`, `AO_SOMETHING`; `seen-<pid>.json` lists none of them (only `AO_FAKE_SPEECH_CONTROL`
  of the AO names) and, on Linux, exactly the descriptors 0, 1, 2 (plus the one listing `/proc/self/fd`). *Catches:*
  `env=os.environ`; `close_fds=False`.
- **L-P8 `test_request_names_only_this_input`**: the recorded request's keys are exactly `input`, `params`,
  `modelsDir`, `parent`, `logLevel`; no `output`. *Catches:* the output folder sent.
- **L-P9 `test_child_error_and_crash`**: (a) the fake raises the missing-model `JobError` → `failed`,
  `TOOL_NOT_INSTALLED`, `tool` kept; (b) the fake calls `os._exit(9)` → `failed`, `INTERNAL`; (c) the fake raises
  `ValueError` → `INTERNAL`, message `ValueError in audio.transcribe`. *Catches:* a crash read as `cancelled` or
  `done`; codes not passed on.
- **L-P10 `test_stray_print_does_not_break_the_frames`**: the fake prints to standard output during `load`: the job
  ends `done` with the right texts. *Catches:* the `dup2` of C.1 step 5 removed.
- **L-P11 `test_cancel_after_done_drops_the_result`** (`tests/test_jobs.py` or in this file; a stand-in handler, no
  child): after `done`, `cancel` → `cancelled`, `result is None`; a GET then reads `cancelled` without a result. Also
  the race: a handler that returns texts and, inside `_run` just before the final assignment (a monkeypatched
  `_remove_workdir` that calls `cancel`), a cancel → `cancelled`. *Catches:* C.2.4 removed (B6).
- **L-P12 `test_shutdown_kills_held_children`**: `manager.shutdown()` with a held child: the pid is gone when it
  returns. *Catches:* `_run`'s `finally` or `shutdown` not killing `kill_now` children.
- **L-P13 `test_lone_surrogate_fails_as_today`**: the fake returns `"\ud800"` in a segment: `failed`, `INTERNAL`,
  with and without `returnText`. *Catches:* the strict encode dropped in the child.
- **L-P14** (`tests/test_packaging_entry.py`) `test_transcribe_child_mode_dispatches` and `test_other_arguments_still_refused`.
  *Catches:* the mode missing; a looser argument check.
- **Existing tests that change:** `tests/test_transcribe_cancel.py` (the R857 stage tests) call
  `transcribe.recognise(src, p, check, progress)` directly with their monkeypatches instead of a `JobManager` (their
  assertions keep their meaning: the stages stop at a raising check, nothing written). `tests/test_transcribe.py:47`,
  `:59`, `:191-193` (`_model_cache.clear()`, `_load_model`) are unchanged: they run in the test process. The slow real
  test of a `tiny` model, through `transcribe.run`, now runs the real child end to end (no edit). `test_tools.py:522`
  unchanged.

### L.2 Engine and service (vitest)

- **L-E1 "41. endForLock takes the end from the cancel's answer"** (`packages/library/src/fr825-worker-lock.test.ts`,
  its `heldWorker` stand-in given an option `cancelAnswersEnded`): the stand-in answers the cancel `cancelled` and
  never answers a GET again: the job ends `ProjectLockedError`, journal `cancelled` `PROJECT_LOCKED`, `heldTemp` does
  not hold the name, `tailsEnded()` resolves at once, no GET after the cancel. *Catches:* the cancel's answer ignored
  (a tail starts; the name stays held).
- **L-E2 "the lock route answers once the project's worker jobs have ended"**
  (`apps/library-service/src/fr825-service-lock.test.ts`): the stand-in answers the cancel after 300 ms with
  `cancelled` and records when; the lock's HTTP answer arrives after that record; at that moment `heldKeys` is 0 and
  the work folder's path does not exist. The time is printed (the figure for D). *Catches:* the route not waiting
  (C.3.2 removed).
- **L-E3 "a worker that never answers: the lock answers within the bound"**: the stand-in never answers the cancel:
  the lock answers between 2.0 and 2.5 s after the request; a tail holds the place (as today). *Catches:* an unbounded
  wait; a bound counted from the cancel instead of the lock.
- **L-E4 "the lock waits only for its own project's jobs"**: jobs in projects A and B, the stand-in never ends B's;
  lock A: answered as soon as A's job ended; B's job still running. *Catches:* waiting for every run.
- **L-E5 "lock, then unlock at once: the transcription runs again exactly once"**: lock (answered), unlock
  immediately: the stand-in sees exactly two `POST /jobs` for the job; journal: one `cancelled PROJECT_LOCKED`, one
  rerun claim, one `done`; one stored transcript. *Catches:* the point-1 race (without the wait the unlock finds the
  job still claimed and passes it over: one POST only).
- **L-E6 "the lock answers with nothing of the job left"** (the same file): at the lock's answer: no plain file of the
  stand-in's input mark under the library; `heldKeys == 0`; the journal's last line for the job is written.
  *Catches:* `settled` resolved before the run's `finally` (C.3.1 placed too early).
- **Existing tests:** none edited. Tests that pin a tail (12-14c, 18-22 of `fr825-worker-lock.test.ts`) keep their
  stand-in answering the cancel with `running`, so they still pin the tail; their comments say so.

### L.3 End to end (the real worker)

- **L-X1 "a lock during a transcription that ignores cancels ends its process before the lock answers"**
  (`e2e/whole-channel.spec.ts`): the end-to-end fake gets a second hold file, `hold-speech-hard`, that makes it hold
  without looking for a cancel (`_wait_while_held` without `cancelled()`); the marker carries the CHILD's pid. Lock
  the project: when the lock's answer has arrived, `heldSpeech()` (`liveMarkers`, `e2e/fixtures.ts:340-346`) is 0.
  *Catches:* the whole chain (today this test would hang or find the marker alive).
- **L-X2 "a destroyed recording's transcription process is gone when the certificate is written"**: the same hold,
  destroy the recording: at the answer, no live marker.
- **Existing:** `e2e/capture.spec.ts` and `whole-channel.spec.ts:314-331` keep their cooperative hold; the fake's
  stack walk for `JobContext` (`_job_cancelled`) finds none in the child and returns None (the hold then waits only for
  the file or the kill): read, the fake already handles `None` (`:59`). Its marker now names the child's pid, which
  `liveMarkers` treats right.

---

## M. MUTATIONS each test must catch (each alone; each must fail a test by assertion)

| # | Mutation | Caught by |
|---|---|---|
| M1 | recognition back in the worker's thread (`run` calls `recognise` directly) | L-P1, L-P3, L-X1 |
| M2 | `kill_now` replaced by `kill_tree` | L-P3 (the test process dies) |
| M3 | `kill_now` replaced by setting the event only | L-P3, L-X1 |
| M4 | `run_child` returns `JobCancelled` before `p.wait()` | L-P3 (`os.kill(pid, 0)` succeeds on the zombie) |
| M5 | the child started with `start_new_session=True` and no watcher | L-P5 |
| M6 | the watcher removed | L-P6 |
| M7 | `env=os.environ` | L-P7 |
| M8 | `close_fds=False` | L-P7 (Linux) |
| M9 | `output` added to the request | L-P8 |
| M10 | a crash (exit 9) read as `cancelled` | L-P9 |
| M11 | the `dup2` of standard output removed | L-P10 |
| M12 | C.2.4's re-check under the lock removed | L-P11 |
| M13 | the cancel route without `wait` | L-P4, L-E1 on the real worker (L-X1 timing) |
| M14 | the cancel's answer carrying `result` | L-P4 |
| M15 | `endForLock` ignoring the cancel's answer | L-E1 |
| M16 | the lock route not awaiting `workerSettled` | L-E2, L-E5, L-X1 |
| M17 | `settledFor` without its bound | L-E3 (times out) |
| M18 | `settledFor` waiting for every project | L-E4 |
| M19 | `runs` emptied before `run`'s `finally` | L-E6 |
| M20 | the strict encode dropped | L-P13 |
| M21 | `entry.py` accepting any `--…` argument | L-P14 |

---

## N. STAGES, COMMITS, SIZE

**Stage 0 (before anything): the probes.** P4' with P5b (G) on the Mac runner; P6 (read a log); P2 and P3 (time and
memory of a child's start and model load, `small` and `medium`, ten times each) with the same throwaway build. A
throwaway branch; nothing merged. If P4' item 1 fails: STOP and report (G).

**Stage 1, the worker (first safe stage; full process):**
1. `transcribe.py`: `recognise` and `to_texts` split out; `test_transcribe_cancel.py` moved onto `recognise`. No
   behaviour change (a pure refactor commit: every existing worker test passes unchanged in meaning).
2. `transcribe_child.py`, `JobContext.run_child`, `transcription_child_env`, `kill_now`, the fake library and
   L-P1, L-P2, L-P3, L-P5 to L-P10, L-P12, L-P13.
3. `cancel(…, wait)` and the route (L-P4).
4. C.2.4 (L-P11): its own commit, so it can be dropped.
5. `entry.py`, `ao-worker.spec`, `smoke_test.py` (L-P14).
6. The end-to-end fake's hard hold and L-X1, L-X2.
7. In the engine, only `endForLock` and the tail read the cancel's answer (L-E1).
After stage 1 the lock still answers at once (R386 (b) untouched), and the process is dead within one exchange after
it (tens of ms, estimated). That is already most of the goal.

**Stage 2, the lock's answer waits (full process; only if Question (a) is (a)):** `runs`, `settledFor`,
`workerSettled`, the route; L-E2 to L-E6.

**Stage 3, optional, each listed separately:** K3 (release on the worker's exit), the group fallback of Question (f),
K4 (warm spare), Question (d)'s one-at-a-time lane, K5.

**Size (honest):**
- Files: worker 6 (`transcribe.py`, `transcribe_child.py` new, `jobs.py`, `app.py`, `entry.py`, `ao-worker.spec`)
  plus `smoke_test.py` and `README.md`; engine and service 3 (`worker-client.ts`, `state.ts`, `routes/projects.ts`);
  tests about 8 (2 new pytest files and a fixture library, 2 pytest files edited, 2 vitest files, the end-to-end
  spec and its fake).
- Lines: product about 450 (worker 380, engine and service 70); tests about 1 000.
- Agent days: stage 0 half a day of work plus the wait for the Mac runner; stage 1 two days of building; stage 2 one
  day; the full process (fresh adversarial review with mutations, a fresh fixer, a second look) about two more days
  for stages 1 and 2 together. Five to six days in all, more if the Mac probe forces the second executable (G).

---

## O. WHERE A REVIEWER SHOULD ATTACK FIRST

1. **A child that outlives its parent on macOS** (C.1.1, P5b): SIGKILL the worker during each uninterruptible step on
   a real Mac and time the child's end. Also: a parent that dies between `Popen` and the request line (the child is
   blocked reading the request: the watcher is not yet running; the request read itself sees the end of the pipe and
   must exit; check `main` exits on an empty read).
2. **"Cancelled" before "reaped"** (C.1 step 9, C.2.3): every path in `run_child` that can raise or return before
   `p.wait()`: a reader exception, a 256 MiB line, a `JobError` frame followed by a slow exit.
3. **A result that slips past the lock**: the cancel's arrival between the child's result line and `_run`'s end
   (C.2.4), and the engine's side (`endIfCut`, `:788`) when the cancel's answer says `done`.
4. **What the child can reach**: its environment, descriptors (the worker's listening socket, another job's pipe
   opened by a concurrent `Popen` in another thread), its working folder, the request (a path only), and whether the
   frozen `--transcribe-child` mode can be made to run anything but one recognition.
5. **The lock route's wait** (stage 2): that it never exceeds the bound, never waits for another project, never
   blocks the unlock route, and that a lock during a long `finish` (the store) cannot make it wait past the bound.
6. **The frames**: a 30 MB result line (the largest FR-825P4 B15 names), a stray library print, non-ASCII text.
7. **The fake's honesty**: that the hard hold really checks nothing and that L-P3 would fail on today's code.

---

## P. QUESTIONS FOR THE COORDINATOR

- **(a) Does the lock's answer wait for the end of the project's worker jobs (bounded by the existing 2 s)?**
  (a) yes, stage 2 (C.3.2): the goal's sentence "when Lock project answers, no process is still working" then holds
  in every case but a hung worker; it amends the wording of R386 (b) for the HTTP answer only (the project is locked
  for reading at once, as before). (b) no: the lock answers at once as today; the process is dead within one exchange
  after (stage 1 only).
  **Recommendation (a).** Stage 1 alone meets the goal only "a moment after" the answer; the wait is the only way to
  meet it "when it answers", costs tens of milliseconds normally, and also closes the lock-unlock race of point 1
  (L-E5). It is also what Windows will need (I).
- **(b) The starting point.** (a) this design (child inside the worker); (b) the hybrid of J (the engine starts the
  same child directly and holds its handle); (c) the other designer's separate worker per transcription.
  **Recommendation:** (a) if the judge accepts the worker's word as the proof; (b) if the engine's own proof is put
  first. The child module, its frames, its life line and the press point are the same in (a) and (b).
- **(c) The two test names passed to the child** (`PYTHONPATH`, `AO_FAKE_SPEECH_CONTROL`). (a) pass them when set
  (C.1); (b) the fakes find their control another way (a file beside the fake module), and nothing test-related is
  passed. **Recommendation (a):** both are inert in the frozen program; (b) breaks parallel end-to-end runs.
- **(d) Two transcriptions at once** now hold two models. (a) one transcription child at a time (a lane of one inside
  the media queue; the second waits as `queued`); (b) as today, two at once. **Recommendation (a)**, for memory; it
  changes what a person sees (the order), so it goes to the owner too.
- **(e) A cancel of a job that is already done drops its result** (C.2.4). (a) yes, for media jobs, own commit;
  (b) no, leave it to FR-863. **Recommendation (a):** it is the only way the worker's memory holds no text after a
  lock that raced the end, it is ten lines, and the engine never stores after sending a cancel.
- **(f) If P5b shows the watcher can be late on macOS:** (a) the engine starts the worker as the leader of its own
  process group and `stop()` kills the group (reaches transcription children; OCR children stay in their sessions);
  (b) accept the delay and name it. **Recommendation (a)**, built only if the probe shows a delay above 2 s.
- **(g) The relayed owner message** of this workflow ("B, yes, b show as destroyed, but give an option to remove it
  by right clicking") carries the "yes" to point 4 (Ruling R931) and nothing narrower; this paper stays inside it. No
  question; noted so the judge need not check again.

---

## Q. FOR THE OWNER

Questions (plain words; marked FOR THE OWNER):

- **FOR THE OWNER, 1.** When you lock a project while one of its recordings is being transcribed, should the lock
  (A) wait until the transcription's work has really stopped before it shows the project as locked (normally a
  fraction of a second; two seconds at the very most), or (B) show it as locked at once, as now, with the work
  stopping a moment later? **Recommendation: A.** With A, "locked" on the screen means nothing is still working on
  that recording.
- **FOR THE OWNER, 2.** When two recordings are being transcribed at the same time, should they (A) run one after the
  other (the second shows 0 % until the first is done), or (B) run side by side as now (each slower, and twice the
  memory, which a large speech model on a smaller Mac may not have)? **Recommendation: A.**

**Sentences for the owner:** none. No word, label, menu item or sentence a person sees is new or changed. Every
outcome uses an existing sentence: the lock's "The project was locked before the transcription could finish, so
nothing was saved. It runs again when the project is unlocked." (`transcriptions.ts:46`), which becomes true in the
lock-then-unlock case too; "The media helper could not finish the job." (`errors.ts:238`) for a child that crashed or
was ended by the system; the cancel's existing sentence. The developer usage line of `entry.py` (standard error of a
program run by hand) and code comments are not on any screen.

---

## R. WHAT I DID NOT CHECK

- I ran nothing. Every time and memory figure in F and D is an estimate or a calculation, not a measurement.
- Whether CTranslate2, onnxruntime, PyAV and NumPy release the interpreter lock in each long step (library knowledge,
  not read): it decides P5b.
- Linux `PR_SET_PDEATHSIG`'s thread rule in this exact use (the starting thread is the job's thread).
- Round 28's `fr-825-transcript-memory` code itself (cited from its design paper); the join of build 28.
- The service's lock-route tests and the screen's handling of a lock answer that takes up to 2 s (whether the button
  shows anything meanwhile); the unlock route while a lock answer is pending.
- `closeLibrary` before line 1795 and whether a close locks encrypted projects.
- Whether `huggingface_hub`'s local look-up (`download_model(..., local_files_only=True)`) writes anything (a lock file)
  in the models folder; it does the same today in the worker.
- The Mac runner's logs (P6), `build-sidecars.mjs`, `build-macos.test.mjs` beyond the facts paper's line.
- The end-to-end fake's `_job_cancelled` returning `None` in a child was read (`__init__.py:47-55`), not run.
