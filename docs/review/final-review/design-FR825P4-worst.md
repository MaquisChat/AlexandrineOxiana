# FR-825 point 4: the transcript handed over in memory (the "worst case" design)

Code read in `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join` (branch `r27-join`, commit 4a42077), read
only. Nothing was run. Paths are under `packages/library/src/` unless written in full; the worker's are under
`services/media-worker/`. Line numbers are that commit's.

The design in one paragraph. The media worker stops writing a transcription's two results (`segments.json`,
`transcript.vtt`) as plain files. It puts their exact text in the job's result, which the engine already fetches
from the worker in one answer (`GET /jobs/<id>`). The engine then writes them sealed with the job's own copy of
the project key, from memory, into the same folder and under the same names where the sealed copies lie today. So
every step after that (the finish step, `storeTranscript`, the governed change, the link capture's and the command
line's store, the lock's removal, a destruction's overwrite, the sweeps) stays as it is. This is FR-824's pattern for
a transcript edit (`transcript-segments.ts:409-430`: the text waits in the work folder sealed, and the store takes it
as already sealed). Two small changes in the worker protocol make it safe under failure. A finished job that holds
text is kept until the engine has acknowledged it, so an answer cut half-way can be asked for again. A cancel of
such a job drops the text, which is how a lock clears it from the worker's memory. After the mend, a transcription
of an encrypted project leaves nothing plain on disk except the input copy, which is decision 38's question and not
part of this design.

---

## 1. WHAT HAPPENS TODAY (read in the code)

### 1.1 The time line of one transcription

| # | Where | What |
|---|---|---|
| T0 | `transcription-jobs.ts:41` | `outputFor`: the caller's output is `<library>/.tmp/worker-<id>/transcript` (the link capture uses `<capture work>/transcript`, `capture/link-capture.ts:431`). |
| T1 | `transcription-jobs.ts:47-83` | `transcriptionJob` builds the job: type `audio.transcribe`, input (the recording), `inputEncrypted`, params `{model, language?}`, and a `finish` step that calls `storeTranscript` (:78-81). The rerun (`transcriptionRerun`, :92-126) builds the same finish step. |
| T2 | `worker-client.ts:405` → `run` :561 → `runClaimed` :591 | Checks, the policy decision (audited once per run, :614-619), the job's own copy of the key (:630-634), the lock stop (:637) and the destruction stop (:640). |
| T3 | `worker-client.ts:660-674` | The journal line `queued` (sealed in an encrypted project). |
| T4 | `worker-client.ts:682-715` | `tmp = .tmp/worker-<id>`; registered as active; removed and made again 0700; the lock's listener (`onLock`, :683-688: `holdPlace(tmp)`) and the destruction's (`onDestroy`, :693-700) are attached; `endIfCut`. |
| T5 | `worker-client.ts:717-725` | An encrypted input is decrypted into `tmp/in/<name>` (0600). **Plain for the whole job: decision 38, not this design.** |
| T6 | `worker-client.ts:726-730` | `tmp/out` made 0700; for a transcription the worker's output is that folder; `finalBase` is the caller's output. |
| T7 | `worker-client.ts:739` | `POST /jobs {type, input, output: tmp/out, params}`. Worker side: `app.py:211-214` → `validate_job` :97-137 (reads only `type`, `input`, `output`, `params`; other keys are ignored) → `JobManager.submit` `jobs.py:220` → `_run` :286 in a thread. |
| T8 | `transcribe.py:184-251` | All in memory: `decode_audio` (:197, PyAV, no file), VAD (:202), the model (:205, read from the models folder), the segments with word timings (:211-229), the languages (:231-238), the flagging (:241). Cancel checks between the stages (:195-252). No child process, so no `.work-<id>` folder (`jobs.py:123-138` makes it only on demand). |
| T9 | `transcribe.py:253-255` | `out.mkdir`; `segments.json` (every segment's text, its start and end, its language, its scores, its flags, and **every word with its timing**) and `transcript.vtt` (every segment's text and timing) are **written plain**. File mode from the umask (normally 0644) inside the 0700 folder. On Windows `write_text` turns `\n` into `\r\n`. |
| T10 | `transcribe.py:258-261`, `jobs.py:311-325` | The result `{output, meta: {model, detectedLanguages, durationSec, flaggedCount}}`; the status becomes `done` (the result is set before the status, :319-325). |
| T11 | `worker-client.ts:768`, `poll` :880-921 | The engine asks `GET /jobs/<id>` every 500 ms (`pollMs`). Worker side `app.py:228-231` → `JobManager.get` `jobs.py:230-237`: **a terminal job is forgotten at the very fetch that returns it**; a later ask gets 404. |
| T12 | `worker-client.ts:778-788` | `cut.ended = true`; a cancelled or failed state is thrown; `endIfCut` (a lock or a destruction now ends the job; nothing is published). |
| T13 | `worker-client.ts:793-813`, `publish` :1303-1321 | `ending.busy(true)` (a destruction waits for the end, R891); inside `this.write`: `outputInWork` (:796); `publish` walks `tmp/out` and, in an encrypted project, copies each file **sealed** with the job's key copy to `finalBase` (`copyFileAtomic` with `encryptStream`, 0600); in a plain project it renames each file there. |
| T14 | `worker-client.ts:815-829` | The check before the finish step; `meta` with paths rewritten (:816); `finish` → `storeTranscript` (`transcript-store.ts:25-67`) → `repo.addDerivedAssets` (:65) → `repo/assets.ts:77-176`: ONE governed, audited change under the transaction marker; `tx.copyFile(..., {sourceEncrypted, encrypt})` (`repo/mutate.ts:284-307`) decrypts on the way and seals into the project. |
| T15 | `worker-client.ts:830` | The `done` line. |
| T16 | `worker-client.ts:851-873` | `finally`: when the job was not cut, `fsp.rm(tmp)` (:867): **the plain `out/` files go only here.** |

The link capture (`capture/link-capture.ts:417-441`) and the command line (`transcribeSource`, :455-471) use the same
`submit` without a finish step. They call `storeTranscript` on the sealed files in `<capture work>/transcript`
after `submit` returns, then `dropStoredCopies` (FR-837). By then `tmp` (T16) has already gone.

### 1.2 Every file the worker writes for a transcription

| File | Written by | Holds a participant's words? | In the clear for how long (today) |
|---|---|---|---|
| `tmp/out/segments.json` | `transcribe.py:254` | Yes: every word, its timing and its language | From T9 to T16: the end of the poll interval (up to 0.5 s), the sealing (T13), the store's governed change, which waits for its turn in the library's queue of changes (T14), and the `done` line. Normally seconds. **After a crash of the service: until the next writable opening** (`repo/repo.ts:581-599`), or the next `resumePending` (`worker-client.ts:445`, `:1212-1224`). That can be days, and it holds even while the project is locked (FR-825's probe, test 11 of `fr825-worker-lock.test.ts:722`). |
| `tmp/out/transcript.vtt` | `transcribe.py:255` | Yes: every segment's text and timing | The same. |
| a partial file or temporary copy from the speech library | none | n/a | faster-whisper decodes with PyAV into memory and keeps the model's work in memory; `hallucination.py` only computes. |
| converted audio | none | n/a | `decode_audio` returns an array; there is no ffmpeg child for a transcription. |
| `tmp/out/.work-<id>/` | none for a transcription | n/a | It is made only by `JobContext.workdir`, which `transcribe.run` never asks for. |
| `tmp/in/<recording>` | the ENGINE (T5) | The recording itself | For the whole job. **Decision 38, outside this design.** |
| `finalBase/*` | the ENGINE (T13) | Sealed in an encrypted project; plain in a plain project (the same as the stored file) | From T13 to T16 (or to `dropStoredCopies` for a capture). |

The fault list's entry says that the transcript lies plain "for the length of the job". In the code it appears only
at T9, the END of the recognition. The input copy is what lies for the whole job. The transcript's real windows are
these: the seconds between T9 and T16 at every encrypted transcription (enough for a sync service that watches the
library folder to upload it); the store's wait for its turn; and above all a crash of the service after T9, which
leaves it until the next writable opening. (I suggest a dated sentence for the entry; see question F.)

### 1.3 What each moment does today with a finished result that is not yet stored

- **A lock** (encrypted projects): `onLock` → `holdPlace(tmp)` (`tmp-registry.ts:34-46`) removes `tmp` (with `out/`)
  synchronously inside `lockProject` and leaves an empty file in its place. The job ends cancelled-locked and is kept
  (it has a finish step, R850 (A)); it runs again at the unlock (R142, R857 3). The transcript is computed again.
  If the worker is still running, its late `out.mkdir(parents=True)` fails on the empty file.
- **A destruction of the recording**: `onDestroy` → `setAsideAndHold(tmp)`; the destruction overwrites the set-aside
  folder (with `out/`) once the job has ended (R891, R892); the job ends unrecorded and then cancelled
  (`cancelPending`, :574-577). During T13 to T14 the destruction waits for the job (`ending.busy`); a cut job does
  not call its finish step (:815); what was published is shredded (`unpublish`, :801-806).
- **A crash of the worker**: the polls fail; after 3 retries with backoff (about 7 s) the engine sends a cancel and
  throws `WorkerUnavailableError` (:897-909); the job stays pending; `finally` removes `tmp` with `out/`. It runs
  again at the next `resumePending`. Nothing of the result survives.
- **A crash of the service**: the worker ends with it (its standard input closes, `__main__.py:160-163`,
  `jobs.py:266-274`). The journal line says `running`. **The plain `out/` files stay on disk** until the next
  writable opening. At the next start `resumePending` runs the job from the beginning (`removeStaleTemp` first,
  :445). Nothing of the result is used again.
- **A restart (`resumePending`)**: the record is claimed and run from the beginning (:474-547).
- **A crash between the store's commit (T14) and the `done` line (T15)**: the job is `running` in the journal; at
  the next start it runs again and **stores a second transcript** (two more derived assets). This exists today
  (the doc comment at `worker-client.ts:95-98` says so). The design neither causes it nor mends it (question E).
- **A `done` answer lost half-way** (a connection cut while the body is read): the worker has already forgotten
  the job (T11). The next poll gets 404, which `request` throws as `WorkerJobError("NOT_FOUND")` (:944-947). That
  is not `WorkerUnavailableError`, so the job is recorded **failed** and the files in `out/` are removed: **today a
  finished transcript can be lost this way.** With a body of a few hundred bytes the window is tiny; with the text in
  the answer it would grow. The design closes it (§2, steps W5 and W6).

---

## 2. THE DESIGN

### 2.1 In words

1. The engine asks for in-memory delivery with a new top-level field of the job's request, `deliver: "inline"`,
   for every `audio.transcribe` (question A: all projects, or encrypted projects only). It is not a parameter: it is
   never written in the journal (`storedJob` is unchanged), so old pending records rerun with it too.
2. The worker, when asked, writes nothing. Its result carries `inline: {"segments.json": <text>,
   "transcript.vtt": <text>}`: the same strings that it would have written, built by the same code.
3. **The worker keeps a finished job that holds text until it is acknowledged.** A `GET` returns it each time
   (so an answer cut half-way can be asked for again). A `POST /jobs/<id>/cancel` on it drops the text (the status
   stays `done`), and the next `GET` then forgets the job as today. The engine sends that one cancel as its
   acknowledgement as soon as it holds the text. A lock's own cancel does the same for a job whose answer the
   engine never read. (Question B: reuse cancel, or add a separate endpoint.)
4. The engine takes the text out of the answer at once (it never reaches `JobResult.meta`, the journal, the index,
   an event or a log). In an encrypted project it seals each text with the job's key copy (`encryptBytes`, the
   v1 format) and writes it with `writeFileAtomic` (temporary file opened `wx`, fsync, rename) to
   `finalBase/<name>`, mode 0600. In a plain project it writes it unsealed. It zeroes its own byte buffer. Every
   later step is the one that runs today: the files, names, `encrypted` flag and `JobResult` are the same.
5. Guards: if delivery was asked for and the `done` answer holds neither text nor files in `out/`, the job is
   **left pending** (`WorkerUnavailableError`) and runs again. It is never recorded done with nothing stored. An
   answer that cannot be read as a job state is treated as an unanswered poll (retried), not as a failure. A text
   under a name other than the two expected, or a text that is not a string, fails the job (`FAILED`) before
   anything is written.
6. A worker that ignores the field and writes files (an older worker; every stand-in in today's tests) is handled
   as today: the `out/` walk publishes them (question C).

How a result of several hours travels: in **one message**, the `done` answer the engine already fetches. Size: about
150 words a minute; each word with its timing is about 75 bytes of JSON. Eight hours with word timings gives
`segments.json` of roughly 6 to 8 MB, and the VTT is smaller. The answer escapes non-ASCII characters (`_send` uses
`json.dumps` with its default), which can make a non-Latin script two to three times larger: about 30 MB at the very
worst. That is loopback HTTP into one string, well inside what Python's server and Node's `fetch` handle. No bound
applies to answers (`MAX_BODY`, `app.py:20`, bounds requests only). Chunks or a pipe are rejected. They add states
(partly received, reassembly, which chunk was acknowledged), each of them a new crash window. The worker's standard
output also carries the `READY` line and its standard input is its life line (R155), so a pipe would be shared with
those. And none of it buys anything at this size. No cap is set on the text: a cap would fail a long interview that
succeeds today.

Considered and not taken: storing straight from memory into the library (a `DerivedAssetInput` that carries bytes,
written with `tx.writeFile`). It would change the governed store (R26's path) for three callers, give up
`tx.copyFile`'s refusal to overwrite (`repo/mutate.ts:287`), and leave the link capture's and the command line's
paths different from the job's. The sealed file in the work folder is existing machinery (FR-824), and the lock's
and the destruction's handling of that folder are proven.

### 2.2 File by file

**`services/media-worker/ao_worker/app.py`**
- W1 `validate_job(body) -> tuple[str, str, str, dict, str]`: also returns `deliver`. Missing means `"files"`; a value
  other than `"files"` or `"inline"` is `BadRequest("deliver must be 'files' or 'inline'")`; `"inline"` with a type
  other than `audio.transcribe` is `BadRequest("deliver 'inline' is only for audio.transcribe")`. (These are worker
  protocol messages, never shown to a person.)
- W2 `_dispatch`, `POST /jobs`: `self.server.manager.submit(type_, input_, output, params, deliver)`.
- `POST /jobs/<id>/cancel`: unchanged. It answers `job.to_json()`, which after W6 carries no text.

**`services/media-worker/ao_worker/jobs.py`**
- `Job`: new field `deliver: str = "files"`.
- `JobManager.submit(type_, input_, output, params, deliver="files")`.
- `_holds_text(job) -> bool`: `job.status == "done" and job.result is not None and "inline" in job.result`.
- W5 `get(job_id)`: a terminal job is deleted on fetch **unless `_holds_text(job)`** (it stays until acknowledged,
  or until `_evict_old` at RETAIN_FINISHED_SEC).
- W6 `cancel(job_id)`: under `self.cond`, before the existing `queued` and `running` branches: if
  `_holds_text(job)`, replace `job.result` with a copy without `inline`, log "job %s text handed over" (no text,
  no path), and return the job (its status stays `done`).
- `_run`: unchanged. A cancelled run never sets `job.result` (:296-323), so a text computed after a cancel is
  dropped with the local variable.

**`services/media-worker/ao_worker/transcribe.py`**
- `run(job, ctx)`: unchanged up to the last `ctx.check_cancelled()` (:252). Then:
  - W3 if `job.deliver == "inline"`: `seg = json.dumps(ordered, ensure_ascii=False, indent=1)`,
    `vtt = to_vtt(ordered)`; W4 `seg.encode("utf-8")` and `vtt.encode("utf-8")` (strict: a lone surrogate raises
    `UnicodeEncodeError`, which `_run` turns into `INTERNAL`, exactly as `write_text` does today); no `out.mkdir`,
    no file. Return `{"output": str(out), "meta": {...unchanged...}, "inline": {"segments.json": seg,
    "transcript.vtt": vtt}}`.
  - else: as today (:253-261).
- The module's doc comment names both deliveries.

**`services/media-worker/README.md`**: the `POST /jobs` body gains `deliver?`; `GET /jobs/{id}` says that a
finished job holding text is kept until a cancel acknowledges it; `POST /jobs/{id}/cancel` says what it does to such
a job; the job-types table names the inline result of `audio.transcribe`. (Documentation, not screen words.)

**`packages/library/src/worker-client.ts`** (the only engine file that changes)
- `WorkerJobState.result`: gains `inline?: Record<string, unknown>`.
- `const INLINE_NAMES: Partial<Record<WorkerJobType, readonly string[]>> = { "audio.transcribe": ["segments.json", "transcript.vtt"] }`.
- `function inlineAsked(type: WorkerJobType, encrypted: boolean): boolean`. One line, and the only place
  question A is settled.
- `runClaimed`, in this order (the existing steps keep their order; the new ones are marked N):
  1. … T2 to T6 unchanged.
  2. N1 `const asked = inlineAsked(job.type, dataKey !== null)`; the `POST /jobs` body (:739) gains
     `...(asked ? { deliver: "inline" } : {})`.
  3. … `poll` as today. N8 in `poll`: an answer that is not an object with a string `status` is treated as a failed
     poll (`WorkerUnavailableError`, retried with the existing backoff), not as a thrown `TypeError`.
  4. `cut.ended = true` (:778), the `cancelled` and `failed` throws (:780-783) unchanged.
  5. N2 `let inline = takeInline(state, job.type)`. This removes `state.result.inline` and returns
     `Array<[name, text]>` sorted by name, or `undefined` when there was none. It throws
     `WorkerJobError("FAILED", "the job failed")` when the field is present but not a plain object, when a name is
     not in `INLINE_NAMES[job.type]`, or when a value is not a string. (Exact names only; no separator, no `..`,
     nothing absolute can pass.)
  6. N3 if `inline`: the acknowledgement. One `POST /jobs/<workerId>/cancel` with its own
     `AbortSignal.timeout(LOCK_CANCEL_BOUND_MS)`, not awaited (`.catch(() => {})`). It does not touch
     `cut.cancelSent`: the worker has said the job ended, so no lock path sends another.
  7. `await endIfCut()` (:788) unchanged.
  8. N4 if `asked && !inline && (await walkFiles(outDir).catch(() => [])).length === 0`: throw
     `new WorkerUnavailableError("the media worker did not hand over the job's result")`. The job stays pending
     (the catch at :845 records nothing for that class), and `finally` removes `tmp` as today.
  9. `ending.busy(true)`; `this.write(async () => {...})` as today, with N5 at :809:
     `files = inline ? await publishInline(inline, finalBase, dataKey, written) : await publish(outDir, finalBase, dataKey, written)`,
     then `inline = undefined`.
  10. … the check before the finish step, `rewritePaths(state.result?.meta …)` (which no longer holds any text),
      finish, the `done` line, `finally`: all unchanged.
- N6 `async function publishInline(items: ReadonlyArray<readonly [string, string]>, to: string, dataKey: { key: Uint8Array; keyId: string } | null, written: string[]): Promise<string[]>`.
  For each item in order: `dest = join(to, name)`; `await fsp.mkdir(dirname(dest), { recursive: true })` (the same
  call `publish` makes: after a lock the empty file in `tmp`'s place makes it fail with ENOTDIR);
  `const plain = Buffer.from(text, "utf8")`;
  `const data = dataKey ? await encryptBytes(dataKey.key, dataKey.keyId, plain) : plain`;
  `try { await writeFileAtomic(dest, data, { mode: 0o600 }) } finally { plain.fill(0) }`; `written.push(dest)`;
  the existing `publishSeams.afterFile` hook. It returns `written`.
  Imports: `encryptBytes` from `./repo/io.js` and `writeFileAtomic` from `./fs/atomic.js`, both existing.
- The doc comment at the head of the file (:21-25) says that a transcription's results come in memory and are
  written sealed.

**Unchanged on purpose**: `transcription-jobs.ts`, `transcript-store.ts`, `repo/*`, `capture/link-capture.ts`,
`tmp-registry.ts`, `destroy-jobs.ts`, `job-journal.ts`, `apps/library-service/*`, `packages/ui/*`.

**Test stand-ins**: `capture/testing.ts` (`startToolWorker`) and the stand-ins inside the FR-825 and FR-834 test
files gain an OPT-IN `inline` mode that copies the real worker (W3, W5, W6). Their default stays the
file-writing worker, so every existing test runs unedited, now through the fallback path (question C).

---

## 3. WHAT EACH BAD MOMENT DOES

The steps after the mend: **S1** the request with `deliver` (T7). **S2** the recognition (memory). **S3** the worker
holds the finished text (memory, job kept). **S4** the engine has read the `done` answer (the text in its memory).
**S5** the acknowledgement (the worker drops the text). **S6** `endIfCut` and the guard N4. **S7** writing the first
sealed file. **S8** writing the second. **S9** the finish step's governed change. **S10** the `done` line. **S11**
`finally` removes `tmp`.

### 3.1 A crash of the service

| Between | Disk afterwards | Memory | Journal | At the next start |
|---|---|---|---|---|
| S1 and S4 | `tmp/in` (decision 38), an empty `out/`; **no transcript text** | Gone with both processes (the worker ends on its life line) | `running` | `tmp` swept at the writable opening; run again once. **Today:** the plain `out/` files stay until that opening. |
| S4 and S7 | the same | gone | `running` | the same |
| inside S7 or S8 | in an encrypted project, a temporary file of `writeFileAtomic` or a finished file, both **sealed**; in a plain project, plain (a copy of what the store makes plain anyway) | gone | `running` | swept; run again once |
| inside S9 | the transaction marker rolls the change back, or finishes it, at the opening (R26) | gone | `running` | run again; if the change had committed, see the next row |
| S9 (committed) and S10 | sealed files in `tmp` | gone | `running` | run again: **stored a second time. Today the same; not made worse** (question E). |
| S10 and S11 | sealed files in `tmp` | gone | `done` | swept; nothing runs |

Nothing that survives a service crash today is lost, because today nothing of a finished, unstored result survives
one either: the job is always run from the start.

### 3.2 A crash of the worker, or a worker that never answers

- Before S3: as today. The polls fail, the job stays pending, `tmp` is removed, and it runs again.
- Between S3 and S4: the text dies with the worker; as above. (Today the files in `out/` would be removed by
  `finally` all the same.)
- During S4, the answer cut half-way: `res.text()` rejects, `request` throws `WorkerUnavailableError`, and the poll
  retries. If the worker is alive, W5 still holds the job and the retry gets the whole answer, so it is stored
  once. **Today this case records the job failed (404).** If the worker died, it is pending as above.
- An answer that resolves but does not parse (N8): retried as an unanswered poll. After three retries the job is
  pending, not failed.
- Between S4 and S5, or the acknowledgement never answered: the engine already holds the text and goes on. The
  acknowledgement's own time-out is LOCK_CANCEL_BOUND_MS, and it is not awaited. The worker keeps the text in its
  memory until `_evict_old` (600 s after the end, at its next request) or until it exits. Memory only (question G).
- A worker that answers `done` with neither text nor files (a lost or dropped result): N4. Pending, run again,
  nothing stored empty. **Today `publish` returns `[]` and `storeTranscript` stores nothing, recorded `done`.**

### 3.3 A lock (encrypted projects)

| When | Today | After the mend |
|---|---|---|
| before S1, during the decryption, during the send | FR-825 as built | unchanged |
| during S2 | `holdPlace`; one cancel; the worker stops at its next check; its late write fails on the held place | the same, and the worker has nothing to write: a run that finishes after the cancel ends `cancelled` with the text dropped (`_run` :292-293) |
| S3, the engine not yet asked | `poll` ends at the lock; `endForLock`: cancel (a no-op on a done job); `GET` → `done` → `cut.ended`; cancelled-locked, kept | the cancel drops the text (W6); `GET` → `done` without text → `cut.ended`; cancelled-locked, kept; rerun at the unlock. No text anywhere. |
| during S4 (the answer being read when the lock aborts the poll's request) | (a tiny window) the job was already forgotten: `endForLock` gets 404 until the bound, `cut.ended` stays false, a tail starts, gets 404, stops; **the place stays held until the process ends** and the rerun waits until then | W5 kept the job: the cancel drops the text, `GET` → `done`, `cut.ended`; the place is freed at once and the rerun is offered at the unlock (R857 3) |
| between S4 and S7 | — | `endIfCut` (:788) → cancelled-locked; the engine's copy of the text is garbage |
| during S7 or S8 | (copying sealed from plain `out/`) `holdPlace` removes everything; the copy fails; `unpublish`; cancelled-locked | `holdPlace` removes `tmp`; the next `mkdir`, write or rename fails (ENOENT, ENOTDIR); `endedBy()` → `unpublish` → cancelled-locked. **Nothing plain at any instant**, also on Windows if the removal is held up by an open handle (R919): the only handles in `tmp` are of sealed files. |
| S9 | the store throws `ProjectLockedError`; cancelled-locked, kept | unchanged |
| between S9 and S10 | R852 5, test 10d | unchanged |

### 3.4 A destruction of the recording

- Arriving before S1: `enterJob` refuses (`DestructionInProgressError`); unchanged.
- During S2 or S3: `setAsideAndHold(tmp)`; one cancel (W6 drops a held text); the job ends unrecorded; the
  destruction overwrites the set-aside folder, which now holds no transcript at all (R894's probe X1, "the
  certificate returned while the plain transcript lay set aside", can no longer find one).
- Between S4 and S7: `endIfCut` → `JobEndedByDestructionError`; nothing written.
- During S7 or S8: `ending.busy(true)` makes the destruction wait for the job (R891, R892). After S8, the check
  (:815) → `unpublish` shreds each `written` file (sealed) → `JobEndedByDestructionError`.
- During S9: R891 (e): a store begun before the cut that returns normally stays `done`; a store after the change
  is refused for the destroyed parent. Unchanged.
- After S11: the transcript is stored; its fate is the destruction's scope, unchanged.

### 3.5 Other moments

- **Two jobs at once** (the worker runs at most two, `jobs.py:23`): separate `tmp` folders, separate held texts,
  separate acknowledgements. A lock ends both, one cancel each, and each drops its own text (test I13). Two
  resubmissions of one record: the journal claim (`claimJobRecord`) as today.
- **A full disk** at S7 or S8: `writeFileAtomic` rejects with ENOSPC and removes its temporary file; the error is not
  a cut, so the job is recorded `failed` (`FAILED`, through `errorCode`) and `finally` removes `tmp`. This is today's
  outcome for a full disk (the worker's own `write_text` fails `INTERNAL`, or the sealed copy fails `FAILED`). No
  plain file at any point. A lost transcript on a full disk is not new (it is not made a rerun here; question H).
- **A file that cannot be overwritten** at `finalBase/<name>`: `tmp` was made fresh at T4 (:708), and the capture
  folder is fresh too. A planted link at the temporary name is refused by the `wx` open. A planted link at the final
  name is replaced by the rename itself and never written through. A folder there makes the rename fail and the job
  `failed`; nothing outside the work folder is touched.
- **A close of the library** (JobInterruptedError): during the poll, as today (the cancel drops a held text; the job
  stays pending). After S4, `this.write` refuses on a closed client and the job stays pending.
- **A restart** (`resumePending`): every pending record runs from the start and asks for inline delivery
  (`deliver` is decided at each run, not stored).
- **An older worker** (ignores `deliver`): files in `out/`, published by the walk as today. Plain on disk exactly as
  today, no worse (question C).
- **An upgrade over a crash leftover of the old build**: plain `out/` files from before the mend are swept at the
  writable opening, as today.

---

## 4. TESTS FIRST

Worker tests, a new file `services/media-worker/tests/test_transcribe_inline.py`, built on the stand-in model and
audio of `test_transcribe_cancel.py` (`StandInModel`, a `run_job` helper with a `deliver` argument):

| Test | Asserts | Catches the removal of |
|---|---|---|
| P-1 `test_inline_transcription_writes_no_file` | `deliver="inline"`: status `done`; `tmp_path/"out"` does not exist; nothing new under `tmp_path`; `result["inline"]` has exactly the keys `segments.json` and `transcript.vtt`; `json.loads` of the first equals the segments; the second starts with `WEBVTT` | W3 (the inline branch): files appear |
| P-2 `test_inline_texts_equal_the_files_bytes` | the same stand-in run twice, files and inline: on POSIX `(out/name).read_bytes() == inline[name].encode("utf-8")` for both names, with segments holding non-ASCII text (accents, a right-to-left script, an emoji) | a drift in W3's serialisation (`ensure_ascii`, `indent`, a separate VTT routine) |
| P-3 `test_inline_unencodable_text_fails_like_files` | a segment text with a lone surrogate: both deliveries end `failed` with code `INTERNAL`, and inline leaves no `inline` in the job | W4 |
| P-4 `test_done_text_kept_until_cancel` | after `done`: `get` twice returns the job with the text both times; `cancel` returns it without `inline`, status `done`; the next `get` returns it once more (no text) and then `None` | W5 (forgotten at the first `get`) and W6 |
| P-5 `test_cancel_answer_carries_no_text` | through a server made by `make_server`, with `app.HANDLERS["audio.transcribe"]` replaced by a stand-in that returns an inline result: `POST /jobs` with `deliver`, poll until `done` (the body holds the text), `POST …/cancel` → 202 whose body has no `inline`; `GET` → `done` without text, then 404 | W6 ordering (the text dropped before `to_json`), the `deliver` plumbing in `_dispatch` |
| P-6 `test_cancel_during_flagging_drops_inline` | a cancel at the second window's language detection (the `on_detect` hook): `cancelled`, `result is None`, `to_json()` has no `result` | `_run`'s `cancel_after_return` path for an inline run (a text kept after a cancel) |
| P-7 `test_validate_deliver` (in `test_api.py`) | missing → `"files"`; `"inline"` with `audio.transcribe` → accepted; `"inline"` with `pdf.ocr` → BadRequest; `"x"` → BadRequest; `1` → BadRequest | W1 |
| P-8 `test_files_delivery_unchanged` | the default delivery writes both files and returns no `inline` (the old `test_transcribe_cancel.py:86` assertion, also for a completed run) | an inline branch taken by default |

Engine tests, a new file `packages/library/src/fr825-transcript-inline.test.ts`, with the harness of
`fr825-worker-lock.test.ts` (the holding stand-in, `plainFiles`, `journal`, `until`). Its stand-in gains an `inline`
option: when the request carries `deliver: "inline"`, it writes nothing, answers `done` with
`result.inline = {"segments.json", "transcript.vtt"}` holding `OUT_MARK`, keeps the job until a cancel (W5), and on
a cancel drops the text and records `dropped: true` (W6). Some tests also go in `worker-client.test.ts`, whose
`stubWorker` lets each test return the final state.

| Test | Asserts | Catches the removal of |
|---|---|---|
| I1 "an encrypted project's transcription: nothing under the library's folder ever holds the words in the clear" | the request body has `deliver: "inline"`; `plainFiles([OUT_MARK])` is empty at every seam (after the `done` answer, after each sealed file via `publishSeams.afterFile`, inside `finish`, after the `done` line, after `submit`); the stored `.vtt` and `.json` decrypt to the exact texts; one `asset.derive` entry naming two files; the journal ends `done` once | N1 (the stand-in then writes plain files and they are found), N6's `encryptBytes` (plain bytes found) |
| I2 "the sealed files are the worker's text byte for byte" | the texts with accents, a right-to-left script, an emoji and `\r` inside a segment: the stored assets' decrypted bytes equal `Buffer.from(text, "utf8")`; `sha256` and `bytes` on the asset are of those bytes | N6's encoding (`latin1`, a trim, a newline change) |
| I3 "the text reaches neither the result's meta, nor the journal, nor the index, nor the audit log" | plain project: `r.meta` has no `inline` key and no `OUT_MARK`; the journal file, the `jobs` row and every audit line hold no `OUT_MARK` | N2's removal of `state.result.inline` before `rewritePaths` |
| I4 "exactly one acknowledgement, and only for a text" | with the inline stand-in: one cancel request for the job after the `done` answer, `dropped` true; with the file stand-in: no cancel at all (today's count) | N3 (no cancel: `dropped` false) and N3's condition (a cancel with the file stand-in) |
| I5 "asked for the text, given neither text nor files: pending, run again once, stored once" | the stand-in answers `done` with no `inline` and writes nothing: `submit` rejects `WorkerUnavailableError`; nothing stored; the journal says `running`; a `resumePending` with `transcriptionRerun` and a now-normal stand-in stores exactly one pair | N4 (recorded `done` with nothing stored) |
| I6 "an older worker that writes files: stored as before" | the file stand-in (ignores `deliver`): the same result, files and journal as today's test `worker-client.test.ts:100` | N5's fallback (pending instead) |
| I7 "a malformed text is refused before anything is written" | `inline` names `../x`, `/abs`, `a/b`, `other.txt`, a number as a value, `inline` as an array: `submit` rejects `WorkerJobError` `FAILED`; nothing new anywhere under the library (a walk before and after, `tmp` included); nothing stored | N2's validation |
| I8 "a done answer cut half-way is asked for again and stored once" | the inline stand-in destroys the socket after half the body the first time it answers `done`: stored once, journal `done` once | N8 and the poll's retry (with the stand-in's W5) |
| I9 "a lock after the worker finished, before the engine asked" | the stand-in finishes and the lock lands before the next poll: `ProjectLockedError`; the stand-in's text `dropped`; cancelled-locked, kept; no held name after the bound; the unlock runs it again once, stored once | regression of FR-825 with W6 (pins `cut.ended` through a `done` with no text) |
| I10 "a lock while the engine is reading the done answer" | the stand-in sends half the body and waits; lock: `heldTemp` empty within the bound plus a margin (no 404 tail), cancelled-locked, rerun offered at the unlock | pins W5's effect on the lock path (today the place would stay held) |
| I11 "a lock between the first and the second sealed file" | `publishSeams.afterFile` locks after the first: `ProjectLockedError`; no `done` line; cancelled-locked; `plainFiles` empty at the seam and after; nothing under `.tmp` but the held place | N6's `written.push` and its error path |
| I12 "a destruction during the sealed writes" | as `fr834-review-fix.test.ts`: the destruction waits for the job; `JobEndedByDestructionError`; every written file was shredded (`shredPath` seen for each); the certificate returns with nothing readable of `OUT_MARK` | N6's `written.push` (a file left unshredded) |
| I13 "two transcriptions of one project at once, then a lock" | both `ProjectLockedError`, both stand-in texts `dropped`, one cancel each, nothing plain, both rerun once at the unlock | per-job state (no shared variable) |
| I14 "a full disk at the second sealed file" | `writeFileAtomic` rejects ENOSPC through a mock (as `copySeam`): `submit` rejects; the journal says `failed` `FAILED`; no temporary file left; nothing plain; nothing stored | pins §3.5 |
| I15 "what a crash would leave" | at each seam (after the answer, after each file, inside the finish step) the walk finds no `OUT_MARK` bytes in the clear; then the client is closed (JobInterruptedError), the library reopened writable: `.tmp` swept; `resumePending` stores once | pins §3.1 |
| I16 (only if question A is (a)) "a plain project's transcript is stored byte for byte as from a file-writing worker" | the same stand-in texts with both deliveries: equal stored bytes and `sha256` | N1 and N6 for plain projects |
| I17 "a link capture's transcription in an encrypted project" | `startToolWorker` with `inline: true`, a capture with transcription: `plainFiles([OUT_MARK])` empty at `publishSeams.afterFile` and after; the transcript stored; `dropStoredCopies` left nothing | N1 on the submit path without a finish step |

Mutations a reviewer should try (each alone, restored, each must fail by assertion): W3 write the files as well;
W4 drop the strict encode; W5 forget on the first fetch; W6 keep the text on cancel; N1 never send `deliver`; N2 leave
`inline` in `meta`; N2 accept any name; N3 no acknowledgement; N3 always acknowledge; N4 drop the guard; N6 write
plain in an encrypted project; N6 skip `written.push`; N8 drop the shape check.

---

## 5. WHAT DOES NOT CHANGE

- **No sentence a person sees changes.** Every outcome uses an existing class and code: `WorkerUnavailableError`
  (pending; the service's existing handling), `FAILED` ("The transcription could not be finished, and nothing was
  saved. Try again.", `apps/library-service/src/transcriptions.ts:50`), `PROJECT_LOCKED` (:46), and FR-834's ending.
- The store: one governed, audited change for both files under the transaction marker (`transcript-store.ts:64-66`,
  `repo/assets.ts:77-176`), with the same derivation and audit details. Pinned by `transcript-store.test.ts`,
  `transcription-jobs.test.ts`, `confirm-audit.test.ts`.
- The lock: the synchronous removal and the held place, one cancel within LOCK_CANCEL_BOUND_MS, the tail, the
  re-offer, cancelled-locked with the job kept only with a finish step (R142, R850 (A), R852, R857, R866, R869).
  Pinned by `fr825-worker-lock.test.ts` 1 to 27 **unedited** (its stand-in writes files, so they now run the
  fallback path; tests 1 and 11 still describe a file-writing worker, as OCR and the viewing copies are).
- The destruction: refusal, set aside, overwrite after the job's end, the wait bounds, cancel after success, re-offer
  after failure (R891, R892, R894, R896). Pinned by `fr834-destroy-ends-jobs.test.ts`, `fr834-review-fix.test.ts`,
  `fr837-working-copies.test.ts`, unedited.
- The journal: no new field; `storedJob` unchanged; R379 paths. Pinned by `job-journal*.test.ts`.
- `JobResult` (`files`, `output`, `meta`, `encrypted`): unchanged for every caller. Pinned by
  `worker-client.test.ts:100` and the capture tests.
- The worker's default delivery (files), its cancel checks (R852 9), its process-group kills and its other job
  types. Pinned by `test_transcribe.py`, `test_transcribe_cancel.py` (:86 included), `test_api.py`, `test_ocr.py`,
  `test_*_proxy.py`, `test_download*.py`, unedited.
- Windows: nothing Windows-only is added; `writeFileAtomic` and `renameWithRetry` are the existing Windows-aware
  primitives. A known difference: on Windows today's `write_text` gives CRLF line ends; the inline text is LF on
  every system. Windows is not built, so no stored transcript changes. It also narrows R919: during publishing, the
  only open handles in `tmp` are of sealed files.

---

## 6. OPEN QUESTIONS FOR THE COORDINATOR

**A. Which projects get the in-memory delivery?**
(a) every transcription; (b) encrypted projects only.
Recommendation: **(a)**. In production there is then one delivery for transcripts, and the guard N4 (never recorded
done with nothing stored) protects plain projects too. A plain project loses nothing: its file in `tmp` was
already a copy of a plain stored file. (b) is one line (`inlineAsked`) and leaves plain projects exactly as they
are; take it if a change for plain projects is not wanted in this FULL round. Test I16 exists only under (a).

**B. How does the engine acknowledge the text?**
(a) reuse `POST /jobs/<id>/cancel` (on a finished job that holds text it drops the text); (b) a new endpoint
`POST /jobs/<id>/release`; (c) no acknowledgement: the job is forgotten at the first fetch, as today.
Recommendation: **(a)**. It is the existing call, and a lock's cancel then clears a held text with no extra
step. (b) is clearer to read but adds a path, its validation and its tests. (c) widens today's lost-answer window
(a job recorded failed, or a place held until the process ends, §1.3 and §3.3).

**C. A worker that writes files although inline delivery was asked for.**
(a) publish them as today (the fallback); (b) in an encrypted project, refuse: record the job failed and remove
the files.
Recommendation: **(a)**. The worker ships in the same build as the engine. Every stand-in in today's tests writes
files, and (b) would edit about eight test files and their FR-825 and FR-834 assertions. (b) can follow once the
stand-ins have the inline mode.

**D. OCR, viewing copies and the other job kinds.**
(a) list them for later, with decision 38; (b) bring OCR's sidecar text into this change.
Recommendation: **(a)**. Text recognition writes `out/<name>.pdf` (the scan with its text layer) and
`<name>.pdf.txt` plain, plus ocrmypdf's temporary page images and text in `.work-<id>/` for the whole job
(`ocr.py:60-87`). The PDF must be a file, because the tool writes it. So moving the sidecar alone (its text already
travels in `meta.sidecarText`, `ocr.py:87`) leaves the same words on disk in the PDF. Viewing copies (image, video)
and downloads are files by nature. All of these are about where plain working copies live, which is decision 38.
The link capture's own transcription step IS covered by this change (I17).

**E. The second store after a crash between the store's commit and the `done` line** (existing; §1.3).
(a) list it as a new entry; (b) mend it here (record the job's id in the derivation and let a rerun's finish step
skip a job already stored).
Recommendation: **(a)**. (b) changes the asset schema in `@ao/core` and the rerun's finish step for every caller,
and it is a separate fault with its own FULL process.

**F. The fault list's wording.** The entry says the transcript lies plain "for the length of the job"; in the code it
is written at the job's end (`transcribe.py:253-255`) and lies until the store, or until the next writable opening
after a crash. (a) append a dated sentence to FR-825 saying so; (b) leave it.
Recommendation: **(a)** (paper only; no screen words).

**G. The text in memory.** The worker keeps it until the acknowledgement, a lock's cancel, `_evict_old` (600 s after
the end, at its next request) or its exit. The engine keeps a string until the job ends; its byte buffer is zeroed;
strings in JavaScript and Python cannot be zeroed. (a) accept as bounded (memory only, the same class FR-828 point 4
accepts); (b) add a timer per job in the worker that drops an unacknowledged text after a short time.
Recommendation: **(a)**. (b) adds a thread per job and a new race with a slow engine (a text dropped before it was
read: covered by N4, but it costs a rerun of hours). The pagefile of a future Windows build is listed with the
Windows work.

**H. A full disk while the sealed files are written** ends the transcription `failed` (lost, not rerun), as a full
disk does today. (a) leave as is; (b) treat ENOSPC there as pending.
Recommendation: **(a)** in this change. (b) is a behaviour change for every job kind's publishing; list it if wanted.

No new sentence is needed; none of the questions above asks for one.
