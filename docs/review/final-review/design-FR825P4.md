# FR-825 point 4: an encrypted project's transcript handed over in memory (the judged design)

The judge's paper for branch `fr-825-transcript-memory`. It is built from two designs:
`design-FR825P4-small.md` ("small") and `design-FR825P4-worst.md` ("worst"). Code read in
`/home/user/AlexandrineOxiana/.claude/worktrees/kg-join` (branch `r27-join`, commit 4a42077), read only: nothing was
run, built or changed there. Paths are under `packages/library/src/` unless written in full; the worker's are under
`services/media-worker/`. Line numbers are those of that commit.

**Verdict in one paragraph.** The small design wins, mended in three places and with four grafts from the worst
design. For a transcription of an ENCRYPTED project, the engine asks the worker (one parameter, sent but never
recorded) to return the texts of `segments.json` and `transcript.vtt` in the job's result instead of writing them.
The engine checks that BOTH texts came, and nothing else, then seals each from memory into the place where `publish`
would have put the sealed copy. From there the finish step, `storeTranscript`, the one governed change, the lock and
destruction paths and the sweeps run as today. No plain file of the transcript exists at any moment of such a job.
No new sentence. The worst design's protocol change (the worker keeping a finished job until it is acknowledged) is
not built now: it mends a loss that exists today and is rare, and it is listed.

---

## A. WHAT HAPPENS TODAY (verified, with lines)

### A.1 The protocol between engine and worker

- The worker is an HTTP server on 127.0.0.1 with a bearer token (`app.py:143-181`). `POST /jobs` takes
  `{type, input, output, params}`; `validate_job` (`app.py:97-137`) reads only those four keys. For
  `audio.transcribe` it checks `model`, `computeType`, the booleans `multilingual`, `vad`, `wordTimestamps`
  (`:116-123`); any other param is let through and merged into `p = {**DEFAULTS, **job.params}` (`transcribe.py:187`).
  Request bodies are bounded at 1 MiB (`MAX_BODY`, `app.py:20`, `:188-189`). **Answers have no bound**: `_send`
  writes `json.dumps(body)` whole, with the default `ensure_ascii` (non-ASCII escaped) (`app.py:165-172`).
- `GET /jobs/<id>` answers `job.to_json()` (`app.py:228-231`, `jobs.py:97-103`); `result` is present only once the job
  is done. **A terminal job is forgotten by the very GET that returns it** (`jobs.py:230-237`), before the answer is
  written; or `RETAIN_FINISHED_SEC` = 600 s after it ended, evicted only when a later submit or get runs
  (`jobs.py:31`, `:239-242`).
- `POST /jobs/<id>/cancel` sets the cancel event of a running job, removes a queued one, and returns a finished job
  unchanged (`jobs.py:244-264`).
- `_run` (`jobs.py:286-329`): the handler's return becomes `job.result` only when the status is `done` (`:319-321`);
  a cancel seen at `:292` after the handler returned turns it into `cancelled` and the result is dropped. A cancel that
  lands between `:292` and `:325` is too late: the job is `done` with its result.
- The worker ends when its standard input closes (`__main__.py:160-163`), so a service crash ends it.
- The engine: `request` (`worker-client.ts:923-948`) reads the whole body with `res.text()` inside its `try`; a body cut
  half-way is a `WorkerUnavailableError`. A non-OK status (404 included) is a `WorkerJobError`. An answer that is not
  JSON becomes `undefined` and is returned as the state. `poll` (`:880-921`) retries only `WorkerUnavailableError`
  (`POLL_RETRIES` = 3, `:302`, backoff), and rethrows any other error (`:899`).

### A.2 The time line of one transcription (encrypted project, unlocked, no fault)

| Step | Where | What |
|---|---|---|
| T0 | `transcription-jobs.ts:41`, `:47-83`; rerun `:92-126`; link capture `capture/link-capture.ts:416-441`; command line `transcribeSource` `:455-471` | The job: `type "audio.transcribe"`, `output` = `.tmp/worker-<id>/transcript` (inside the job's own work folder), or `<capture work>/transcript` for a capture. The source and rerun paths have `finish` = `storeTranscript`; the capture and command line call it after `submit` returns. |
| T1 | `worker-client.ts:591-634` | Policy (audited once per run, R367), `stored` = the journal's copy of the job (`:606`, `storedJob` `:1060-1081`, `params: job.params ?? {}`), the job's own key copy (`:630-633`). |
| T2 | `:637-674` | Lock stop, destruction stop, the `queued` line. |
| T3 | `:681-715` | `tmp = .tmp/worker-<id>` (0700). From here a lock runs `holdPlace(tmp)` (`:683-688`; `tmp-registry.ts:34-46`: removes the folder synchronously, leaves an empty file, holds the name); a destruction runs `setAsideAndHold` (`:693-700`). |
| T4 | `:716-725` | The recording decrypted into `in/` (0600). **Decision 38: not this design.** |
| T5 | `:726-730` | `outDir = tmp/out` (0700); for a transcription `workerOutput = outDir`, `finalBase = job.output` (`DIR_OUTPUTS`, `:63`). |
| T6 | `:739` | `POST /jobs {type, input, output: outDir, params: job.params ?? {}}`. |
| T7 | `transcribe.py:184-251` | Decoding (`decode_audio`, PyAV, into memory), voice detection, model load (read only, `local_files_only=True`, `:99`), segments with word timings, language windows, flagging. **No file is written.** `ctx.workdir` (`jobs.py:123-138`) is made only on demand; `transcribe.run` never asks for it and starts no child. `hallucination.py` only computes. |
| T8 | `transcribe.py:252-255` | `check_cancelled()`; `out.mkdir`; **`segments.json` (every segment's text, timings, language, scores, flags and every word with its timing) and `transcript.vtt` (every segment's text and timing) written plain**, mode from the umask (normally 0644) inside the 0700 `out/`. |
| T9 | `transcribe.py:256-261`, `jobs.py:319-325` | Result `{output, meta: {model, detectedLanguages, durationSec, flaggedCount}}` (no text); status `done`. The log line names counts only. |
| T10 | `worker-client.ts:768`, `poll` | Within `pollMs` (500 ms) a GET returns `done`; the worker forgets the job. |
| T11 | `:777-788` | `cut.ended = true`; `cancelled`/`failed` thrown; `endIfCut()`. |
| T12 | `:793-813` | `ending.busy(true)` (a destruction waits, R891 1); the guarded write `this.write`; `outputInWork` (`:796`); `publish(outDir, finalBase, dataKey, written)` (`:1303-1321`): each file of `out/` copied **sealed** (`copyFileAtomic` + `encryptStream`, 0600) to `finalBase/<name>`, pushed to `written`, then the test seam `publishSeams.afterFile`. |
| T13 | `:814-829` | `if (endedBy()) await unpublish()`; `meta` paths rewritten from `state.result.meta` only (`:816`); `finish` → `storeTranscript` (`transcript-store.ts:25-67`) → `repo.addDerivedAssets` (`repo/assets.ts:76-79`): both files in ONE governed, audited change under the transaction marker (R26, FR-393); `tx.copyFile(..., {sourceEncrypted})` reads the sealed file. |
| T14 | `:830` | The `done` line. |
| T15 | `:851-873` | `finally`: `fsp.rm(tmp)` (`:867`). **The plain `out/` files go only now.** For a capture, the sealed copies are dropped after the store (`link-capture.ts:439`). |

**Correction to the fault list.** The entry says the transcript lies plain "for the length of the job". In the code
it is written at T8, the end of recognition, and lies plain from T8 to T15: the poll gap, the wait for the library's
write queue, the sealing, the governed store and a journal line. Normally seconds; longer when the write queue is busy
with another job's store. After a crash of the service it lies until the next writable opening (`repo/repo.ts:581-599`
via `isStaleWorkDir`; also `removeStaleTemp`, `worker-client.ts:1212-1224`), with no bound in time, also while the
project is locked (test 11, `fr825-worker-lock.test.ts:722`). The test stand-in writes at submission
(`fr825-worker-lock.test.ts:207-212`), which is where "the whole job" came from. Both designers found this.

### A.3 Every file the worker writes for a transcription

| File | Participant's words? | Plain for how long today |
|---|---|---|
| `tmp/out/segments.json` | **yes**: all text, every word with timings | T8 to T15 (seconds); after a service crash, until the next writable opening |
| `tmp/out/transcript.vtt` | **yes**: all text with timings | the same |
| `tmp/in/<recording>` | the voice | the whole job; written by the ENGINE; **decision 38, not here** |
| `tmp/out/.work-<id>/` | none | not made for a transcription |
| partial or temporary files of faster-whisper or PyAV | none | decoding and model work are in memory (`transcribe.py:197`, `:211-229`) |
| converted audio | none | an in-memory array (`:197`); no ffmpeg child |
| the worker's log (stderr, a 20-line tail in the service, `worker-client.ts:1540-1543`) | no | counts and ids only (`transcribe.py:257`, `jobs.py` log lines) |
| `finalBase/*` (engine, T12) | sealed | T12 to T15, or to `dropStoredCopies` for a capture |

### A.4 What each event does today to a result finished but not yet stored

- **Lock** (T8 to T13): `holdPlace(tmp)` removes the folder, plain files included, inside `lockProject`. The job ends
  `cancelled` `LOCKED`, its job kept when it has a finish step (`cancelForLock`, `:956-959`; R850 (A)); it runs again
  at the unlock (R142, R857 3). A later `out.mkdir` of a late worker fails on the empty file.
- **Destruction of the recording**: refused before T1 (`enterJob`, `:570-571`). During the job: `setAsideAndHold`,
  one cancel, `JobEndedByDestructionError`, the set-aside folder overwritten by the destruction (R891, R892, R896).
  During T12-T13 the destruction waits (`ending.busy`), and `unpublish` (`:801-806`) shreds what was written.
- **Worker crash after T8, before T10**: the polls fail; after the retries the engine sends a cancel and throws
  `WorkerUnavailableError` (`:897-909`); the job stays pending (`:845` records nothing for that class); `finally`
  removes the plain files. The result is not used; the job runs again from the start.
- **Service crash after T8, before T13**: the plain files stay until the next writable opening. The journal says
  `running`; `resumePending` (`:439-557`) runs the job from the start. The result is not used.
- **Restart (`resumePending`)**: the record is claimed and run from the start. No finished result is ever carried over.
- **Service crash after the store's commit, before the `done` line** (T13-T14): the rerun stores a SECOND version
  (`addDerivedAssets` appends; the `WorkerJob.finish` comment, `:93-98`, says the step runs once more). Exists today.
- **A `done` answer cut half-way** (worker alive): the worker forgot the job already; the retry gets 404, a
  `WorkerJobError("NOT_FOUND")`, which `poll` rethrows (`:899`): the job is recorded **failed** and the files go.
  Today a finished transcript can be lost this way; the window is a few hundred bytes of loopback. When the cut is
  made by a lock aborting the poll, `endForLock` (`:1027-1049`) gets 404 until the bound, `cut.ended` stays false, the
  tail (`:977-1013`) gets 404 and stops: the place stays held until the process ends, and the rerun waits until then.
- **A worker that writes after the engine gave up** (poll given up; the cancel not yet honoured): its
  `out.mkdir(parents=True)` remakes the folders under a `tmp` that `finally` removed and leaves the transcript plain
  until the next sweep. Under a lock the held place blocks this; without a lock it does not.
- **A `done` with an empty `out/`** (only a worker bug can make it): `publish` returns `[]`, `addDerivedAssets([])`
  returns `[]` (`repo/assets.ts:77`), the job is recorded `done` with nothing stored.

Conclusion: no finished, unstored result survives a crash or a restart today. The plain files serve only as the source
of `publish` within the same run. Moving that source into memory loses nothing that survives today.

### A.5 Claims of the two designs checked

All line claims I followed held, with these corrections: small's 1.2 table puts the result's assignment at
`jobs.py:318-325` (it is `:319-325`; immaterial). Small says unknown params are refused only after its change; they
are in fact let through today, which is why an older worker simply ignores the new parameter (both designs rely on
this; true). Worst's claim that a cut answer "is asked for again" holds only with its own worker change W5; today and
in the small design the retry gets 404. Worst's claim that "a lock's own cancel clears a held text" fails in one race
(attack B6). Small's claim that a malformed `texts` is harmless fails (attack B1).

---

## B. THE ATTACKS and their outcome

Each attack names its steps, then whether it reaches one of the things that must never happen ("never-list").

- **B1. One of the two texts, not both (both designs).** The worker answers `texts: {"transcript.vtt": "...",
  "segments.json": 5}` (or only one key). Small skips the non-string and seals one file; worst accepts any subset of
  the allowed names. `storeTranscript` (`transcript-store.ts:41-43`) skips a missing file and stores ONE transcript
  file. That breaks FR-393 / R464 c ("never one without the other"). Today the worker writes both or fails.
  **Succeeds against both.** Mended: exactly the two names, both strings, nothing else, or the job fails `FAILED`
  before anything is written (C, step E3).
- **B2. `done` with nothing (small).** The worker was asked, answers `done` without `texts`, and `out/` is empty
  (a worker bug). Small records `done` with nothing stored; a person sees a finished transcription with no transcript.
  Not on the never-list (it is today's behaviour for an empty `out/`), but the new path makes a new way to reach it.
  **Succeeds as a defect.** Mended by worst's guard, with a different outcome (B13).
- **B3. A lock while the engine reads a multi-megabyte `done` answer (both).** The lock aborts the poll's GET mid-body;
  the worker already forgot the job; `endForLock` gets 404 until the bound; the tail gets 404 and stops; the place stays
  held until the process ends. Nothing plain anywhere (the text is in two processes' memory, and the engine's copy is
  garbage). The transcription runs again at the next launch, not at the unlock. Not on the never-list; the window grows
  from microseconds to milliseconds (loopback, a few MB). Worst's W5/W6 closes it. **Fails against the never-list;
  a liveness cost, listed (H3).**
- **B4. Service crash at every step after the worker answered (both).** S4 to S7: the text dies with the processes;
  only `in/` and an empty `out/` on disk; swept; rerun once. During a sealed write: a sealed file or a sealed
  `writeFileAtomic` temporary file; swept. Inside the store: the marker rolls back or completes (R26). **Fails.**
- **B5. Worker dies after computing (both).** Text lost with the worker; pending; rerun. Today the plain files would be
  removed by `finally` all the same. Nothing that survives today is lost. **Fails.**
- **B6. The cancel race in `_run` (worst).** The lock's cancel lands between `jobs.py:292` and `:325`: the job ends
  `done` WITH its text although cancelled. Small: `endForLock`'s GET (`:1041`) receives the text, reads only the status,
  and the worker forgets the job at that GET. Worst: W5 keeps a done job holding text until a cancel acknowledges it,
  but the lock path's one cancel was already spent while the job was running, and `endForLock` sends no other: the text
  stays in the worker's memory until eviction (600 s after the end, at the worker's next submit or get, or its exit).
  Memory only, not the never-list. **Partly succeeds against worst's own claim; one reason W5/W6 is not grafted.**
- **B7. Destruction during the sealed writes (both).** `ending.busy(true)` makes the destruction wait; `setAsideAndHold`
  on the abort moves the folder aside; a next write fails (ENOENT/ENOTDIR) or the check at `:815` sees `destroy`;
  `unpublish` shreds `written`. With the sealed file pushed to `written` right after its rename, nothing is left
  unshredded, and nothing written was plain. **Fails if `written.push` and the `try` placement are kept** (mutations
  M5, M6).
- **B8. A late writer (both).** The poll gave up, the client closed, the worker still running. With the parameter the
  worker never writes; its texts are dropped at the cancel or with its memory. Today's late plain write cannot happen
  for the transcript. **Fails; this is a closure, not a hole.**
- **B9. A lone surrogate in a segment (small).** Today `write_text(encoding="utf-8")` raises; the job fails `INTERNAL`.
  Small returns the string; JSON carries `\udXXX`; Node's `Buffer.from(…, "utf8")` stores U+FFFD: the job succeeds
  with a silently altered text. Not on the never-list, but a change of what is stored. Worst's strict encode (W4)
  keeps today's outcome. **Succeeds as a behaviour change against small; worst's W4 grafted.**
- **B10. The parameter recorded in the journal (mutation).** If `returnText` entered `stored`, a record would carry it
  into reruns; harmless while only encrypted projects send it, but it changes the record's form (R379 tests). Both
  designs add it at the send only. **Fails; pinned by E1 (d).**
- **B11. A link where a file was (both).** `finalBase` lies in a folder the engine made fresh (`:707-708`, 0700), or in
  a capture work folder made the same way; `outputInWork` (`:796`) is re-checked inside the write. `writeFileAtomic`
  opens its temporary name with `wx` (`fs/atomic.ts:127`): a planted link there is refused; a link planted at the final
  name is replaced by the rename, never written through. Nothing outside the work folder is touched. **Fails.**
- **B12. Two transcriptions of one project, then a lock (both).** Separate `worker-<id>` folders, separate `state`
  objects and texts, one cancel each; both end `cancelled-locked`. **Fails.**
- **B13. Worst's guard leaves the job pending (worst N4).** A worker that always answers `done` without text and
  without files (a packaging mismatch, a bug) leaves the job pending; every launch reruns hours of recognition and never
  ends it, and the person sees a running line again and again. Not on the never-list, but an endless loop of work.
  **Succeeds as a defect against worst.** Mended: the guard ends the job `FAILED` (existing code, existing sentence
  "The transcription could not be finished, and nothing was saved. Try again.",
  `apps/library-service/src/transcriptions.ts:50`).
- **B14. A store twice (both).** The texts are sealed once, inside the one guarded write; nothing is retried from
  memory; a crash anywhere before the commit reruns from the start; after the commit and before the `done` line the
  second store is today's (A.4) and not made wider. **Fails (no new window).**
- **B15. Size (both).** Eight hours with word timings: `segments.json` 6 to 8 MB; escaped non-Latin text two to three
  times larger: about 30 MB at worst, as one Python string, one HTTP body, one Node string. V8's limit for one string is
  about 512 M characters. No cap (a cap would fail a long interview that succeeds today). **Fails.**
- **B16. Windows (both).** No Windows-only code. `writeFileAtomic` and `renameWithRetry` are the existing Windows-aware
  primitives. The in-memory text has LF line ends where Python's `write_text` would give CRLF on Windows; both readers
  (JSON, WebVTT) accept either; Windows is not built. During publishing the only open handles in `tmp` are of sealed
  files, which narrows R919. **Fails.**
- **B17. The text leaking into meta, the journal, an error, the audit log or the index (both).** `meta` is built from
  `state.result.meta` only (`:816`); the journal records `stored`; errors carry codes; the result's texts are taken out
  of `state` at once (C, E2). **Fails; pinned by E12.**
- **B18. Plain project sent the parameter (mutation).** Its stored file is plain anyway; the change would still take
  the plain path's rename away. **Fails; pinned by E2.**
- **B19. An older worker that ignores the parameter (both).** It writes files; `texts` is absent; `publish` seals them
  as today. Plain on disk exactly as today, no worse. **Fails; pinned by E9.**

No attack reached the never-list. B1, B2, B9 and B13 are defects of one or both drafts and are mended below.

---

## C. THE FINAL DESIGN, file by file

Decided: **encrypted projects only** (the job holds a key copy, `dataKey !== null`); **`audio.transcribe` only**;
**one message** (the `done` answer the engine already fetches); **the worker's protocol otherwise unchanged** (a
finished job is still forgotten at the GET that returns it). OCR, viewing copies and downloads are listed (H2).

### C.1 `services/media-worker/ao_worker/transcribe.py`

- `DEFAULTS` (`:24-28`): add `"returnText": False`.
- `run(job, ctx)`: unchanged up to and including `ctx.check_cancelled()` at `:252`. Then, in this order:
  1. `seg = json.dumps(ordered, ensure_ascii=False, indent=1)` and `vtt = to_vtt(ordered)`: the same expressions as
     `:254-255`, computed once.
  2. If `p["returnText"]` is true: `seg.encode("utf-8")` and `vtt.encode("utf-8")`, strict, results discarded (a lone
     surrogate raises `UnicodeEncodeError`, which `_run` turns into `INTERNAL` exactly as `write_text` does today).
     No `out.mkdir`, no file. Return `{"output": str(out), "meta": {...as now...}, "texts": {"segments.json": seg,
     "transcript.vtt": vtt}}`.
  3. Otherwise: `out.mkdir(parents=True, exist_ok=True)` and `write_text` of `seg` and `vtt` exactly as now, and the
     same return as now.
  4. The log line (`:256-257`) unchanged: counts only.
- The module docstring (`:3`): one developer sentence: with `returnText` the two texts come back in the result and
  nothing is written. (A code comment, not words a person sees.)

### C.2 `services/media-worker/ao_worker/app.py`

- `validate_job`, the `audio.transcribe` branch: add `"returnText"` to the `_bool` loop (`:119`), so a non-boolean is a
  400 `INVALID_REQUEST` (a protocol answer, never shown).

### C.3 `services/media-worker/README.md` (developer documentation)

- The job table's `audio.transcribe` row (`:87`): the `returnText` parameter (false) and the `texts` result.

### C.4 `packages/library/src/worker-client.ts` (the only engine file that changes)

- Beside `DIR_OUTPUTS` (`:63`): `const TEXT_RESULTS: Partial<Record<WorkerJobType, readonly string[]>> =
  { "audio.transcribe": ["segments.json", "transcript.vtt"] }`.
- `WorkerJobState.result` (`:251`): add `texts?: unknown` (parsed, never trusted).
- `runClaimed`, the existing steps keep their order; new steps marked N:
  - **N1** after `dataKey` is set (`:633`): `const inMemory = dataKey !== null ? TEXT_RESULTS[job.type] : undefined;`
    (the only place the "encrypted only" decision is made).
  - **N2** the send (`:739`): `params: inMemory ? { ...(job.params ?? {}), returnText: true } : (job.params ?? {})`.
    `stored` (`:606`) and `job.params` are not touched: the journal never records it, and every run (a rerun after a
    restart or an unlock included) decides again.
  - After `poll` and the `cancelled`/`failed` throws (`:780-783`), before `await endIfCut()` (`:788`):
    **N3** `let texts = takeTexts(state, inMemory);` (below). It throws `WorkerJobError("FAILED", "the job failed")`
    on a malformed `texts`; the existing `catch` records `failed` `FAILED`, unless a lock or a destruction cut the job
    first (the `catch`'s own order, `:837-841`, already settles that).
  - `await endIfCut()` unchanged.
  - **N4** if `inMemory && !texts && (await walkFiles(outDir).catch(() => [])).length === 0`: throw
    `new WorkerJobError("FAILED", "the job failed")`. Recorded `failed` `FAILED`; never `done` with nothing stored,
    never pending (B13).
  - `ending.busy(true)` and the guarded write unchanged, with **N5** inside the existing `try` (`:808-813`):
    `files = texts ? await sealTexts(texts, finalBase, dataKey!, written) : await publish(outDir, finalBase, dataKey, written);`
    then `texts = undefined`. A failure or cut inside it reaches the existing `catch → if (endedBy()) await unpublish();
    throw err;`.
  - Everything from the check at `:815` on (meta, finish, the `done` line, `finally`) unchanged.
- **N6** new module function `takeTexts(state: WorkerJobState, names: readonly string[] | undefined): Array<[string, string]> | undefined`:
  1. `const raw = state.result?.texts;` then `if (state.result) delete state.result.texts;` (the text lives on only in
     the returned array).
  2. If `raw === undefined`: return `undefined` (an older worker; N4 decides).
  3. If `names === undefined` (not asked: a plain project) and `raw` is present: throw `FAILED` (a worker that answers
     text it was not asked for is not trusted to have written nothing else).
  4. If `raw` is not a plain object (`null`, an array, a string), or its own keys are not exactly the set `names`, or a
     value is not a string: throw `FAILED`. Keys are compared as strings with `Object.keys`; nothing from `raw` is ever
     used as a path.
  5. Return `names.map((n) => [n, raw[n]])` in `names`' order (from the allowlist, never from `raw`).
- **N7** new module function beside `publish` (`:1303`):
  `async function sealTexts(items: ReadonlyArray<readonly [string, string]>, to: string, dataKey: { key: Uint8Array; keyId: string }, written: string[]): Promise<string[]>`.
  For each item, in order:
  1. `const dest = join(to, name)`; `await fsp.mkdir(to, { recursive: true })` (after a lock or a destruction, `tmp` is
     an empty file: ENOTDIR, as `publish`'s own `mkdir` fails today).
  2. `const plain = Buffer.from(text, "utf8")`; `try { const sealed = await encryptBytes(dataKey.key, dataKey.keyId, plain);
     await writeFileAtomic(dest, sealed, { mode: 0o600 }); } finally { plain.fill(0); }`.
  3. `written.push(dest)`; then the test seam `publishSeams.afterFile(dest)` under `NODE_ENV === "test"`, exactly as
     `publish` (`:1318`).
  Return `written`. Imports: `encryptBytes` from `./repo/io.js` (`:136`) and `writeFileAtomic` from `./fs/atomic.js`
  (`:121`), both existing.
- The file's head comment (`:21-25`): one sentence that an encrypted project's transcription results come in memory
  and are written sealed. (Developer comment.)

Unchanged on purpose: `transcription-jobs.ts`, `transcript-store.ts`, `capture/link-capture.ts`, `repo/*`,
`tmp-registry.ts`, `destroy-jobs.ts`, `job-journal.ts`, `jobs.py`, `apps/library-service/*`, `packages/ui/*`. Every
caller (source transcription, rerun, transcription list, link capture, command line) passes through `runClaimed`, so
all are covered.

### C.5 Test stand-ins (test code only)

- `fr825-worker-lock.test.ts`: a new `onPost` `transcriptInMemory(job)`: when `job.body.params.returnText === true`
  it writes nothing and keeps `{ "segments.json", "transcript.vtt" }` (holding `OUT_MARK`) on the job; otherwise it
  calls `writeTranscript`. `heldWorker`'s `done` answer (`:180`) adds `texts` when the job holds some, and a test hook
  can replace the `texts` value (for E6-E8). `writeTranscript` and every existing test stay as they are.
- `capture/testing.ts` `startToolWorker`: an OPT-IN option `textInMemory` (default false): when set and the request
  has `returnText`, `runTranscribe` (`:266-281`) returns the same two texts in `result.texts` and writes nothing. The
  default keeps every service-level test on today's path.

---

## D. WHAT EACH BAD MOMENT DOES in the final design

Steps: **S1** send with `returnText` → **S2** recognition (memory) → **S3** the worker's last `check_cancelled`, then
the result `done` (memory) → **S4** the engine's GET returns `done` (the worker forgets) → **S5** `takeTexts` →
**S6** `endIfCut`, the N4 guard → **S7a/b** first and second text sealed → **S8** the check at `:815` → **S9** finish
(`addDerivedAssets`, marker, audit) → **S10** `done` line → **S11** `finally` removes `tmp`.

| Moment | Today | Final design |
|---|---|---|
| Worker crash S2-S3 | nothing written; pending; rerun | the same |
| Worker crash S3-S4 | plain files, unused; pending; removed by `finally`; rerun | text lost with the worker's memory; pending; rerun. Nothing that survives today is lost |
| `done` answer cut, worker alive (no lock) | 404 → failed; files removed | 404 → failed; the same (H3) |
| Service crash S4-S7a | plain files until the next writable opening; rerun | **nothing plain**; `in/` (decision 38) and an empty `out/` swept; rerun once |
| Service crash in S7a-S8 | sealed and plain files | sealed files or a sealed temporary file only; swept; rerun once |
| Service crash in S9 | marker rolls back or completes (R26); rerun | unchanged |
| Service crash S9-S10 | second store at the rerun (exists) | unchanged, not widened (H4) |
| Service crash S10-S11 | sealed and plain files, swept; nothing runs | sealed only; swept; nothing runs |
| Lock before S1 | `endIfCut` (`:733`); nothing sent | the same |
| Lock during S2 | `holdPlace`; one cancel; cancelled-locked, kept; rerun at unlock | the same; a run finishing after the cancel ends `cancelled`, its text dropped (`jobs.py:292`); in the race of B6 the text reaches `endForLock`'s GET, is not read, and is forgotten there |
| Lock during S4 (reading the answer) | (tiny) place held until the process ends | the same, the window milliseconds (H3); nothing plain |
| Lock S5-S6 | `endIfCut` → cancelled-locked | the same; the engine's copy is garbage when `runClaimed` returns |
| Lock S7a-S8 | `holdPlace`; next write fails or `endedBy()`; `unpublish`; cancelled-locked | the same code path (N5 inside the `try`; N7 pushes to `written`); nothing plain at any instant |
| Lock S8-S10 | `unpublish` or `ProjectLockedError` from the store → cancelled-locked | unchanged |
| Destruction before S1 | refused (`enterJob`) | the same |
| Destruction S2-S6 | set aside, overwritten by the destruction; `JobEndedByDestructionError` | the same; the set-aside folder holds no transcript at all |
| Destruction S7a-S8 | waits (`busy`); `unpublish` shreds `written` | the same; the sealed texts are in `written` |
| Destruction after S10 | the stored transcript is the destruction's | unchanged |
| Malformed `texts` (B1) | (not possible) | `FAILED` before anything is written; nothing stored |
| `done`, no texts, no files (B2) | `done`, nothing stored | `FAILED`, nothing stored |
| Older worker, files, no texts | as today | as today (fallback) |
| Disk full at S7a/b | `failed` (`FAILED` or the worker's `INTERNAL`) | `failed` `FAILED`; `writeFileAtomic` removes its temporary file; nothing plain |
| Close of the client after S4 | `this.write` refuses; pending | the same; texts dropped |
| Two jobs, then a lock | both cancelled-locked | the same; per-job state only |
| Restart (`resumePending`) | rerun from the start | the same; the parameter is decided again from the project's encryption |
| Late writer | can remake `out/` and write plain | writes nothing |

---

## E. TESTS FIRST

Each is written and seen to fail before the code. "Catches" names the line of the mend whose removal fails it.

### E.1 Worker (pytest)

In `services/media-worker/tests/test_transcribe_cancel.py`; its `run_job` helper (`:40`) gains a `params=` keyword
(default: today's params).

- **P1 `test_return_text_writes_nothing_and_returns_both_texts`**: one run with `returnText: True`, one without (two
  fresh subfolders), segment texts holding accents, a right-to-left script and an emoji. With the flag: status `done`;
  `not out.exists()`; nothing new under its `tmp_path` subfolder; `set(job.result["texts"]) == {"segments.json",
  "transcript.vtt"}`; for each name `job.result["texts"][name].encode("utf-8") == (out_files / name).read_bytes()` of
  the run without the flag; `job.result["meta"]` equal. *Catches* C.1 step 2 (files appear), a different
  serialisation (`ensure_ascii`, `indent`), a missing name.
- **P2 `test_return_text_cancel_in_the_last_flagging_call_returns_no_text`** (the pattern of `:148`): `status ==
  "cancelled"`, `job.result is None`, `not out.exists()`. *Catches* a return placed before the `check_cancelled` at
  `:252`.
- **P3 `test_return_text_lone_surrogate_fails_like_files`**: a stand-in segment with `"\ud800"`: both deliveries end
  `failed` with `error["code"] == "INTERNAL"`, and the flagged run has no `result`. *Catches* the strict encode.
- **P4 `test_uncancelled_stand_in_writes_its_outputs`** (existing, `:81`): unchanged; pins that without the flag files
  are written.

In `services/media-worker/tests/test_api.py`:

- **P5 `test_transcription_return_text_must_be_a_boolean`**: `params.returnText: "yes"` → 400 `INVALID_REQUEST`;
  `true` → 202. *Catches* C.2.
- **P6 `test_return_text_travels_in_the_done_answer_and_is_forgotten_there`**: a server from `make_server` with
  `app.HANDLERS["audio.transcribe"]` replaced by a stand-in returning `texts`: `POST /jobs` with `returnText`, poll
  until `done`: the body carries both texts; the next `GET` → 404. Pins that the protocol is otherwise unchanged
  (a mutation keeping the job fails it).

### E.2 Engine (vitest)

A new `describe("FR-825 point 4: an encrypted project's transcript in memory")` in `fr825-worker-lock.test.ts`, using
its harness (`heldWorker`, `plainFiles`, `walk`, `journal`, `until`) and the stand-in of C.5.

- **E1 "28. an encrypted transcription: nothing of the transcript is ever plain under the library"**: (a) the recorded
  POST body has `params.returnText === true`; (b) `plainFiles(lib.root, [OUT_MARK])` is `[]` while held, after release,
  at each `publishSeams.afterFile`, inside `finish` and after `submit` (the input copy is not asserted: decision 38);
  (c) `r.encrypted === true`, the basenames of `r.files` sorted equal `["segments.json", "transcript.vtt"]`, each begins
  with the format's magic and `decryptBytes` gives the stand-in's exact text; (d) the journal record (read inside
  `finish`) has no `returnText` in `job.params`; (e) `finish` called once; one `store` audit entry `asset.derive` naming
  two files; the journal ends `done` once; `tmp` gone. *Catches* N2 (a), N7's encryption (c), N7 missing (c), the flag
  in `stored` (d).
- **E2 "29. a plain project's transcription is as before"**: no `returnText` in the POST body; files renamed from
  `out/`; `r.encrypted === false`. *Catches* N1 sending for every project.
- **E3 "30. the sealed files are the worker's text byte for byte"**: texts with accents, a right-to-left script, an
  emoji and a `\r` inside a segment: the stored assets decrypt to `Buffer.from(text, "utf8")`; the asset's `sha256` and
  `bytes` are of those bytes. *Catches* a wrong encoding in N7.
- **E4 "31. a lock after the first sealed text (publishSeams.afterFile)"**: once `lockProject` returns: nothing plain,
  nothing under `finalBase`, `finish` never called, the journal `cancelled` `LOCKED` with the job kept,
  `ProjectLockedError`; the unlock reruns it once and stores once. *Catches* N5 outside the `try`, a missing
  `written.push` in N7.
- **E5 "32. a lock that lands as the done answer is sent"** (the stand-in's GET handler locks before answering):
  `ProjectLockedError`; cancelled-locked, kept; nothing plain at any seam; nothing under `finalBase`. *Catches* N3/N5
  ordered before `endIfCut` so as to write first.
- **E6 "33. a malformed texts answer is refused before anything is written"**: one case each: a third key
  `"../../escape.txt"`, a key `"other.txt"` replacing one name, a number as a value, `texts` as an array, `texts` as a
  string, `null`. For each: `submit` rejects `WorkerJobError` with code `FAILED`; a walk of the library before and after
  differs by nothing but the journal; no `escape.txt` anywhere; nothing stored; journal `failed` `FAILED`. *Catches*
  N6 step 4 (any branch).
- **E7 "34. only one of the two texts: nothing stored (both or neither)"**: `texts` with `transcript.vtt` only:
  `FAILED`, zero transcript versions, no `store` audit entry. *Catches* N6's exact-set comparison (B1).
- **E8 "35. asked, answered done with neither text nor files: failed, not done, not pending"**: `FAILED`; journal
  `failed`; no transcript; a later `resumePending` runs nothing. *Catches* N4 (removed: recorded `done`; turned into
  `WorkerUnavailableError`: pending and rerun).
- **E9 "36. a worker that ignores returnText still gives a stored transcript"**: the file-writing stand-in, encrypted
  project: done, both sealed files stored, as today's test 1's outcome. *Catches* skipping `publish` for in-memory jobs.
- **E10 "37. text answered in a plain project is refused"**: a plain project, the stand-in answers `texts` anyway:
  `FAILED`, nothing stored. *Catches* N6 step 3.
- **E11 "38. the text reaches neither the result's meta, the journal, the index nor the audit log"**: encrypted
  project: `OUT_MARK` absent from `JSON.stringify(r.meta)`, the decrypted journal, the `jobs` row and every audit
  line; `Object.keys(r.meta)` equals the stand-in's meta keys. *Catches* N6 step 1 removed together with a change that
  copies the result into `meta`.
- **E12 "39. two transcriptions of one project, then a lock"**: both `ProjectLockedError`, one cancel each, nothing
  plain, both rerun once at the unlock and stored once each. *Catches* per-job state shared.
- **E13 "40. what a crash would leave"**: at each seam (after the answer, after each sealed file, inside `finish`) the
  walk finds no `OUT_MARK` in the clear; then the client is closed (`JobInterruptedError`), the library reopened
  writable: `.tmp` swept; `resumePending` with `transcriptionRerun` sends `returnText` again and stores once (one
  `store` entry). Pins D's crash rows.
- In `fr834-destroy-ends-jobs.test.ts`: **E14 "a destruction of the recording while the texts are sealed"**:
  `publishSeams.afterFile` starts `destroyFile` of the recording: `JobEndedByDestructionError`; every written file was
  shredded (the shred seam saw each); the certificate returns with nothing readable of `OUT_MARK`. *Catches* a sealed
  text missing from `written`.
- In `capture/download-run.test.ts` (or the capture test that runs a transcription): **E15 "a link capture's
  transcription in an encrypted project takes its text in memory"**: `startToolWorker({ textInMemory: true })`:
  no plain stand-in text under the library at `publishSeams.afterFile` or after; the transcript stored;
  `dropStoredCopies` left nothing. *Catches* N1/N2 on the submit path without a finish step.

### E.3 Existing tests edited

None. Tests 1, 6 and 11 of `fr825-worker-lock.test.ts` keep `writeTranscript`, which ignores the parameter; they now
pin the fallback (a worker that writes files), which stays true.

---

## F. MUTATIONS a reviewer should try (each alone; each must fail a test by assertion)

- M1 `transcribe.py`: write the files as well as returning the texts → P1.
- M2 `transcribe.py`: drop the strict encode → P3.
- M3 `transcribe.py`: return the texts before the last `check_cancelled` → P2.
- M4 `app.py`: drop `"returnText"` from the `_bool` loop → P5.
- M5 N5 outside the `try` → E4.
- M6 N7 without `written.push` → E4, E14.
- M7 N7 writing `plain` instead of `sealed` → E1 (c), and E1 (b) finds `OUT_MARK`.
- M8 N1 `true` for every project → E2.
- M9 N2 adding the flag to `stored` (or to `job.params`) → E1 (d).
- M10 N6 accepting any subset of names → E7.
- M11 N6 iterating `Object.keys(raw)` instead of the allowlist → E6 (`escape.txt` found, or an extra file stored).
- M12 N6 skipping a non-string instead of failing → E6, E7.
- M13 N6 not deleting `state.result.texts`, together with copying `state.result` into meta → E11.
- M14 N4 removed → E8 (recorded `done`); N4 throwing `WorkerUnavailableError` → E8 (pending, rerun).
- M15 N6 step 3 removed → E10.
- M16 `sealTexts` with `Buffer.from(text, "latin1")` → E3.
- M17 the worker keeping a finished job after the GET → P6.

---

## G. WHAT DOES NOT CHANGE, with the tests that pin it

- **No sentence a person sees.** Outcomes use existing codes: `FAILED` (`transcriptions.ts:50`), `PROJECT_LOCKED`
  (`:46`), FR-834's ending; the worker's 400 is never shown.
- **The journal record and its form**: no new field; `storedJob` unchanged; R379. `job-journal*.test.ts`,
  `transcription-jobs.test.ts` (R379 and audit order), E1 (d).
- **The store**: both files in one governed, audited, crash-safe change; a lock leaves both or neither.
  `transcript-store.test.ts:59-100`, `transcription-jobs.test.ts`, `confirm-audit.test.ts`.
- **The lock**: synchronous removal and held place, one cancel within `LOCK_CANCEL_BOUND_MS`, the tail, the re-offer,
  cancelled-locked kept only with a finish step (R142, R850 (A), R852, R857, R866, R869). `fr825-worker-lock.test.ts`
  1 to 27c unedited; `apps/library-service/src/fr825-service-lock.test.ts`.
- **The destruction**: refusal, set aside, overwrite after the job's end, wait bounds (R891, R892, R894, R896).
  `fr834-destroy-ends-jobs.test.ts`, `fr834-review-fix.test.ts`, `fr837-working-copies.test.ts` unedited.
- **Plain projects**: renamed from `out/` (test 6, `fr825-worker-lock.test.ts:520`; E2).
- **`JobResult`** (`files`, `output`, `meta`, `encrypted`) for every caller: `worker-client.test.ts`, the capture tests.
- **The worker's default delivery, cancel checks and other job kinds**: `test_transcribe.py`,
  `test_transcribe_cancel.py` (`:81` included), `test_api.py` (finished jobs forgotten once fetched), `test_ocr.py`,
  `test_*_proxy.py`, `test_download*.py` unedited.
- **Link capture and command line**: `runTranscription`, `dropStoredCopies` unchanged (`capture/download-run.test.ts`,
  `apps/library-service/src/capture-routes.test.ts`, on the default stand-in).

---

## H. WHAT IS LEFT OPEN ON PURPOSE, to be listed

- **H1. The input copy** of the recording in `tmp/in/` for the whole job: the owner's decision 38. Unchanged.
- **H2. Text recognition, viewing copies, downloads.** OCR writes `out/<name>.pdf` (the scan with its text layer) and
  `<name>.pdf.txt` plain, and ocrmypdf's temporary page images and text go to `out/.work-<id>/` for the job
  (`ocr.py:59-87`). Its text already travels in `meta.sidecarText` (`ocr.py:87`), but the PDF must be a file for the
  tool, so moving the `.txt` alone leaves the same words on disk. Viewing copies and downloads are tool outputs that are
  files by nature. Same class as the input copy: listed with decision 38 (FR-826).
- **H3. The finished job forgotten at the GET that answers it.** A `done` answer cut half-way (worker alive) fails the
  job `NOT_FOUND` and loses the computed transcript (exists today); a lock or destruction that cuts the answer leaves the
  place held until the process ends, so the rerun waits for the next launch (A.4; B3). The answer now weighs megabytes,
  so the window is milliseconds instead of microseconds. The mend is the worst design's W5/W6 (keep a finished job that
  holds text until a cancel acknowledges it), which also needs the lock path to acknowledge in the race of B6. A
  protocol change for its own FULL round: question Q2.
- **H4. A second store after a crash between the store's commit and the `done` line** (exists; `worker-client.ts:93-98`;
  `addDerivedAssets` appends). Not widened. A new entry: record the job's id in the derivation and let a rerun's finish
  step skip a job already stored (touches `@ao/core`'s asset schema): question Q5.
- **H5. Text in memory.** The worker holds the text from the end of recognition to the GET (at most a poll interval),
  or until eviction (600 s, at the next submit or get) when nobody asks (only when the service stopped asking, and then
  the worker normally ends with it). The engine holds a string until the job ends; its byte buffer is zeroed; strings in
  JavaScript and Python cannot be zeroed; memory pages can be swapped (macOS encrypts swap; a Windows pagefile is listed
  with the Windows work). Same class as the worker holding the transcript for the whole recognition today.
- **H6. An answer that is not JSON** (a worker bug) still fails the job via a `TypeError` in `poll` (exists).
- **H7. Windows**: LF instead of CRLF in an encrypted project's stored transcript files; nothing else.
- **H8. The fault list's wording** (A.2): "for the length of the job" is the stand-in's behaviour, not the worker's.
- **H9. A worker that writes files although asked** (the fallback) leaves plain files as today. Refusing it is a later
  step once every stand-in has the in-memory mode: question Q4.

---

## I. QUESTIONS FOR THE COORDINATOR

- **Q1. Which projects get the in-memory delivery?**
  (a) encrypted projects only (N1: the job holds a key copy); (b) every transcription (one path; the plain path's
  rename goes; test 6 and the service stand-in move).
  **Recommendation: (a).** A plain project's stored transcript is plain anyway, so (b) closes no exposure and widens a
  FULL change. (b) stays a one-line switch in N1 if wanted later.
- **Q2. The acknowledgement protocol (H3).**
  (a) list it as its own item (the worst design's W5/W6, plus an acknowledgement on the lock path for the B6 race);
  (b) build it in this branch; (c) leave it unlisted.
  **Recommendation: (a).** It mends a loss that exists today and is rare, changes the worker's protocol for every
  finished transcription, and in the form drafted leaves a text in the worker's memory in the B6 race. None of it is on
  the never-list.
- **Q3. A `done` answer that was asked for text and brought neither text nor files (N4).**
  (a) `failed` `FAILED` (existing code and sentence); (b) pending, run again (the worst draft); (c) `done` with
  nothing stored (the small draft, as today for an empty folder).
  **Recommendation: (a).** (b) can loop hours of recognition at every launch for a worker that never hands anything
  over (B13); (c) shows a finished transcription with no transcript.
- **Q4. A worker that writes files although asked for text, in an encrypted project.**
  (a) publish them as today (fallback); (b) refuse: fail the job and remove the files.
  **Recommendation: (a)** now; the worker ships with the engine, and (b) would edit about eight test files' stand-ins.
  List (b) for when the stand-ins have the in-memory mode.
- **Q5. The second store after a crash between commit and `done` line (H4).**
  (a) list as a new entry with its own FULL process; (b) mend here.
  **Recommendation: (a).** It is a separate fault and touches the asset schema.
- **Q6. The service-level stand-in.**
  (a) opt-in `textInMemory` (C.5), one service-level test on the new path (E15); (b) make `capture/testing.ts` always
  honour `returnText`.
  **Recommendation: (a).** (b) may change what existing service tests see on disk while a job runs; that is not this
  change's business.
- **Q7. The fault list's wording (H8).** (a) append a dated sentence to FR-825 that the real worker writes the
  transcript at the end of recognition, so the plain window is from then to the store, or to the next writable opening
  after a crash; (b) leave it.
  **Recommendation: (a)** (paper only).

**No new sentence a person sees is needed.** No question above asks for one, and no version of the design needs one.
