# FR-825 point 4: an encrypted project's transcript handed over in memory (the small design)

Lens: the smallest change that truly closes the gap, reusing what is built. Code read in
`/home/user/AlexandrineOxiana/.claude/worktrees/kg-join` at 4a42077 (branch `r27-join`). I only read the code. I ran
nothing and changed nothing there. Paths are under `packages/library/src/` unless written in full, and the worker's
files are under `services/media-worker/`. Line numbers are those of that commit.

Summary. The real worker keeps the whole transcript in memory and writes it to two plain files only at the very end
(`transcribe.py:253-255`). The engine then reads them back from `out/`, seals them and stores them. The plain files
stay on disk from that moment until the job's `finally`, which takes seconds. After a crash of the service they stay
until the library is next opened writable, with no bound in time. The fault list says the transcript lies plain "for
the length of the job". That is true of the test stand-in, which writes at submission time
(`fr825-worker-lock.test.ts:210-214`), and not of the real worker.

The mend: for a transcription of an encrypted project, the engine asks the worker (one parameter in the request it
already sends) to return the two texts in the job's result instead of writing them. The engine then seals each text
from memory into the place where `publish` would have put it, so the finish step, `storeTranscript` and everything
after it stay unchanged. The worker's result already carries text in memory: OCR returns `meta.sidecarText`
(`ocr.py:87`). The mend touches 2 worker files and 1 engine file, plus tests. It adds no new sentence.

---

## 1. WHAT HAPPENS TODAY (read in the code)

### 1.1 The protocol

- The worker is an HTTP server on 127.0.0.1 that requires a bearer token (`app.py:143-254`). `POST /jobs` takes
  `{type, input, output, params}` (`app.py:97-137`; request bodies are limited to `MAX_BODY` = 1 MiB, `app.py:20,188`).
  It answers `{id}` (`:211-214`). `GET /jobs/<id>` answers `job.to_json()` = `{id, type, status, progress, result?,
  error?}` (`jobs.py:97-103`, `app.py:228-231`). **Answers have no size bound**: `_send` writes `json.dumps(body)`
  whole (`app.py:165-172`). `POST /jobs/<id>/cancel` sets the job's cancel event (`jobs.py:244-264`).
- A finished job is **forgotten at the first GET that returns its terminal state** (`jobs.py:230-237`), or 600 s
  after it ended if nobody asks (`RETAIN_FINISHED_SEC`, `jobs.py:31,239-242`).
- A handler's return value becomes `job.result` only when the job is `done` (`jobs.py:290-325`). If a cancel arrived
  before the handler returned, the job is recorded `cancelled` and the result is dropped (`jobs.py:292-293`).
- The worker stops when its standard input closes (`__main__.py`, R155), so a crash of the service ends it.

### 1.2 Time line of a transcription (encrypted project, unlocked, no fault)

| t | Where | What |
|---|---|---|
| T0 | `transcription-jobs.ts:47-83` (`transcriptionJob`), or `capture/link-capture.ts:416-438` (`runTranscription`), or a rerun (`transcription-jobs.ts:92-126`) | Builds a `WorkerJob`: `type "audio.transcribe"`, `output = .tmp/worker-<id>/transcript` (`:41`), or `<capture work>/transcript` for a link capture; `finish` = `storeTranscript`. |
| T1 | `worker-client.ts:561-589` `run` → `runClaimed` `:591` | Policy check and audit (`:600-629`). The job copies the key (`:630-634`). `lockStop` and `destroyStop` are set up (`:637-656`). Journal line `queued` (`:662-674`). |
| T2 | `:681-715` | `tmp = .tmp/worker-<id>` (0700). From here a lock calls `holdPlace(tmp)` (`:683-688`, `tmp-registry.ts:34-46`), which removes the folder synchronously and leaves an empty file in its place. A destruction calls `setAsideAndHold` (`:693-700`). |
| T3 | `:716-725` | The recording is decrypted into `in/` (0600). This is the input copy: decision 38, **not this design**. |
| T4 | `:726-730` | `outDir = tmp/out` (0700); `workerOutput = outDir` (a folder output, `DIR_OUTPUTS` `:63`); `finalBase = job.output`. |
| T5 | `:739` | `POST /jobs {type, input, output: outDir, params: job.params}`. |
| T6 | `transcribe.py:184-251` | Decoding (`decode_audio`, in memory), voice detection, model load, segments, language windows, flagging. **All in memory; no file is written.** `ctx.workdir` (`.work-<id>`, `jobs.py:123-138`) is never created for a transcription, because nothing calls `popen`. |
| T7 | `transcribe.py:252-255` | `check_cancelled()`; `out.mkdir(parents=True)`; **`segments.json` (every segment's text, timings and per-word timings) and `transcript.vtt` (the text) are written plain**, with the process's umask (not 0600) and inside the 0700 `out/`. |
| T8 | `jobs.py:318-325` | Status `done`; `job.result = {output, meta}` (meta: model, languages, duration, flag count; no text). |
| T9 | `worker-client.ts:880-921` `poll` | At most `pollMs` (500 ms) later, a GET returns `done`; the worker forgets the job. |
| T10 | `:778-788` | `cut.ended = true`; failure checks; `endIfCut()`: a lock or destruction that has already happened ends the job here. |
| T11 | `:793-813` | `ending.busy(true)`; the guarded write; `outputInWork` (`:796`); **`publish(outDir, finalBase, dataKey, written)`** (`:1303-1321`): each plain file in `out/` is read and encrypt-copied (`copyFileAtomic` + `encryptStream`, 0600) to `finalBase/<name>`. |
| T12 | `:815-829` | `endedBy()` check; `meta` paths rewritten; `finish` → `storeTranscript` (`transcript-store.ts:25-67`) → `repo.addDerivedAssets` with both sealed files in one governed, audited change (R26, FR-393). |
| T13 | `:830` | Journal line `done`. |
| T14 | `:851-873` `finally` | `fsp.rm(tmp, recursive)` (`:867`). **The plain `out/` files go now.** For a link capture, `dropStoredCopies` then removes the sealed copies (`link-capture.ts:439`). |

**The participant's words lie plain from T7 to T14.** Normally that is the poll gap plus publishing, the governed store
and one journal line: seconds. For a long interview it is longer, because `addDerivedAssets` copies the two files once
more.

### 1.3 Every file the worker writes for a transcription

| File | Words of a participant? | How long it lies plain today |
|---|---|---|
| `.tmp/worker-<id>/out/segments.json` (text, timings, word timings, flags) | **yes** | T7 → T14 (seconds); after a service crash, until the next writable opening (`repo.ts:596` sweep, `removeStaleTemp` `worker-client.ts:1212-1224`) |
| `.tmp/worker-<id>/out/transcript.vtt` (text and timings) | **yes** | the same |
| `.tmp/worker-<id>/in/<name>` (decrypted recording) | yes (voice) | the whole job: written by the engine, not the worker; **decision 38, out of scope** |
| `.work-<id>` | — | not created for a transcription (no child process) |
| partial or temporary files of faster-whisper or PyAV | none found | `decode_audio` decodes into memory; the model is only read (`transcribe.py:56-134`) |
| converted audio | none | in memory (`transcribe.py:197`) |
| worker log | no words | `log.info` writes counts only (`transcribe.py:257`); stderr goes to a 20-line tail in Node memory (`worker-client.ts` startWorker) |

### 1.4 What each event does today to a result the worker has finished but the library has not stored

- **Lock** (between T7 and T13): `holdPlace(tmp)` removes the folder, plain files included, before `lockProject`
  returns. The job ends `cancelled-locked` with its job kept (`cancelForLock`, `:956-958`; R850 (A)) and runs once at
  the next unlock (R142). Pinned by tests 10, 10b, 10c and 10d (`fr825-worker-lock.test.ts:652-781`).
- **Destruction of the recording**: before T1 the job is refused (`enterJob`, `:570-571`). Between T7 and T10 the
  folder is set aside and shredded (`onDestroy`), and the job ends with `JobEndedByDestructionError`, pending until the
  destruction returns. Between T11 and T12 the destruction waits for the job (`ending.busy`, R891 1); `unpublish`
  shreds what was written (`:801-806`).
- **Worker crash after T7, before T9**: the poll fails (`POLL_RETRIES` = 3) and raises `WorkerUnavailableError`. The
  job stays pending (`:845`), and `finally` removes the folder with the plain files. **The result is not used today**:
  it is rerun from the start at the next resubmission.
- **Service crash after T7, before T13**: the plain files stay until the next writable opening, which sweeps them
  (even while the project is locked: test 11, `:722-760`). The journal says `running`, so `resumePending` reruns the
  whole transcription. **The result is not used today.**
- **Restart (`resumePending`, `:439-557`)**: reruns pending records from the journal. No finished result is ever
  carried over a restart.
- **A worker that writes after the engine gave up** (the poll gave up, or the client closed with `JobInterruptedError`
  and the worker had not yet honoured the cancel): `transcribe.py:253` makes the folders again
  (`mkdir(parents=True)`) under a `tmp` that `finally` removed, and leaves the transcript plain until the next sweep.
  Under a lock the held place blocks this (an empty file stands where the folder was); without a lock it does not.

Conclusion: no result that has finished but is not yet stored ever survives a crash or a restart today. The only thing
the plain files give is a source for `publish` within the same run.

---

## 2. THE DESIGN

### 2.1 In words

1. For a job of an **encrypted** project whose type is `audio.transcribe`, the engine adds `returnText: true` to the
   params **it sends** (T5). It does not add it to the params it records in the journal: each run decides afresh from
   whether the project is encrypted, and the record and its form are unchanged.
2. With `returnText` set, the worker writes nothing at T7. It builds the same two texts it would have written
   (`json.dumps(ordered, ensure_ascii=False, indent=1)` and `to_vtt(ordered)`) and returns them in the result as
   `texts: {"segments.json": str, "transcript.vtt": str}`, beside `output` and `meta`. The texts travel once, in the
   one GET answer that reports `done`. The worker forgets them there (`jobs.py:235-236`).
3. At T11, after `publish(outDir, …)` (which now finds `out/` empty), the engine seals each text **from memory** into
   `finalBase/<name>`. It uses `encryptBytes` (`repo/io.ts:136`) and then `writeFileAtomic` (`fs/atomic.ts:121`; a
   temporary file, fsync, rename; mode 0600). Each sealed file goes into the same `written` list, so the existing
   checks for a lock or a destruction (`unpublish`) cover it unchanged. Only the two names on an allowlist are
   accepted; any other key or value is ignored and never becomes a path.
4. Everything from `endedBy()` (`:815`) onwards is unchanged. `storeTranscript` finds the two sealed files by name as
   before, and the store is the same single governed, audited, crash-safe change.
5. A worker that ignores the parameter (an older build) still writes files. `publish` seals them as today, so nothing
   breaks.

What is closed: no plain file of the transcript exists at any moment of an encrypted project's transcription. This
holds for a source's transcription, a rerun, the transcription list (which uses `transcriptionJob`) and a link
capture's transcription step, because every one of them passes through `runClaimed`. It also removes the crash
leftover (1.4, service crash) and the late write (1.4, last item) for the transcript.

Decided:
- **Encrypted projects only.** In a plain project the stored transcript is a plain file anyway. The plain path (a
  rename from `out/`, `publish` `:1310-1315`) and its tests stay untouched (see question Q1).
- **One message.** Size: three hours of speech is about 27,000 words. The word timings come to about 2 MB, the
  segments and VTT to under 1 MB, and the double JSON escaping of non-Latin text to at most a few MB more. Loopback
  HTTP with no bound on the answer carries that today; OCR already returns a whole document's text this way. Chunks or
  a pipe would add protocol state and new crash windows for nothing (see Q2).
- **Transcription only.** Text recognition writes a PDF (the scan with its text layer) and `<output>.txt` through
  `ocrmypdf` (`ocr.py:59-87`). The text is already returned in `meta.sidecarText`, but the PDF holds the same words and
  must be a file for the tool. Viewing copies (images and video from ffmpeg or Pillow) and downloads are tool outputs
  that must be files. All of these share the input copy's class of exposure: **listed for decision 38's work**, not
  here.

### 2.2 File by file (in build order)

**`services/media-worker/ao_worker/transcribe.py`**
- `DEFAULTS` (`:24-28`): add `"returnText": False`.
- `run(job, ctx)`: unchanged up to `ctx.check_cancelled()` at `:252`. Then:
  1. `texts = {"segments.json": json.dumps(ordered, ensure_ascii=False, indent=1), "transcript.vtt": to_vtt(ordered)}`
     (the same expressions as `:254-255`, computed once).
  2. If `p["returnText"]`: skip the `mkdir` and both writes; return `{"output": str(out), "meta": {...as now...},
     "texts": texts}`.
  3. Otherwise: `out.mkdir(...)`, and write `texts["segments.json"]` and `texts["transcript.vtt"]` exactly as now.
  4. The log line (`:256-257`) is unchanged and names counts only.
- The module docstring (`:3`) gets one sentence for the developer: with `returnText` the two files' texts come back in
  the result and nothing is written. This is a code comment, not a sentence any person sees in the app.

**`services/media-worker/ao_worker/app.py`**
- `validate_job`, the `audio.transcribe` branch (`:116-123`): add `"returnText"` to the `_bool` loop (`:119`), so a
  value that is not a boolean is refused with 400, as the other flags are.

**`services/media-worker/README.md`** (developer documentation): one line in the job table (`:87`), naming the
parameter and the `texts` result.

**`packages/library/src/worker-client.ts`**
- A new constant beside `DIR_OUTPUTS` (`:63`):
  `const TEXT_RESULTS: Partial<Record<WorkerJobType, readonly string[]>> = { "audio.transcribe": ["segments.json", "transcript.vtt"] };`
- `WorkerJobState.result` (`:251`): add `texts?: unknown`. It is unknown because it is parsed and checked, never
  trusted.
- `runClaimed`:
  1. After `dataKey` is known (`:633`): `const inMemory = dataKey !== null ? TEXT_RESULTS[job.type] : undefined;`
  2. At the send (`:739`): `params: inMemory ? { ...(job.params ?? {}), returnText: true } : (job.params ?? {})`.
     `stored` (the journal's copy, `:606`) is not touched.
  3. In the guarded write, **inside the existing `try` around `publish`** (`:808-813`), right after
     `files = await publish(outDir, finalBase, dataKey, written);`:
     `if (inMemory) files = await sealTexts(state.result?.texts, inMemory, finalBase, dataKey!, written);`
     A failure or a cut inside it reaches the existing `catch` → `if (endedBy()) await unpublish(); throw err;`.
  4. Nothing else changes. `meta` comes from `state.result.meta` only (`:816`), so the texts never enter `JobResult`,
     `meta`, an error, the journal or a log.
- A new module function beside `publish` (`:1303`):
  `async function sealTexts(texts: unknown, names: readonly string[], to: string, dataKey: { key: Uint8Array; keyId: string }, written: string[]): Promise<string[]>`
  1. If `texts` is not a plain object, return `written` (nothing in memory; an older worker's files were published
     already).
  2. For each `name` of `names` (the allowlist, in its order; never the keys of `texts`): `const v = texts[name]`; if
     it is not a string, skip it.
  3. `await fsp.mkdir(to, { recursive: true })`; `const dest = join(to, name)`;
     `await writeFileAtomic(dest, await encryptBytes(dataKey.key, dataKey.keyId, v), { mode: 0o600 })`;
     `written.push(dest)`.
  4. The test seam `publishSeams.afterFile(dest)` under `NODE_ENV === "test"`, exactly as `publish` has it
     (`:1318`), so the existing lock and destruction tests can cut between the two texts.
  5. Return `written`.
  It calls `encryptBytes` (new import from `./repo/io.js`) and `writeFileAtomic` (from `./fs/atomic.js`, already
  imported from there). The plaintext exists only as a JS string and a transient `Buffer` inside `encryptBytes`.

Nothing else is touched: `transcription-jobs.ts`, `transcript-store.ts`, `link-capture.ts`, the service, the journal,
`tmp-registry.ts` and `jobs.py` stay as they are.

### 2.3 What I deliberately leave alone (listed for later)

- The decrypted input in `in/` (decision 38).
- OCR, viewing copies and downloads (2.1; with decision 38).
- Plain projects (Q1).
- The test stand-in `capture/testing.ts:266-280`: it ignores `returnText` and keeps writing files, so the service-level
  tests keep running the fallback (Q4).
- The worker forgets a job at the GET that answers it, before the answer has been delivered (`jobs.py:235-236`). A
  lost answer fails the job `NOT_FOUND` on the next poll (`worker-client.ts:899` re-throws a `WorkerJobError`). This
  is the same today and in the design (Q5).
- A finished result held in the worker's memory up to 600 s when nobody fetches it (Q3).
- On Windows, Python's `write_text` translates `\n` to `\r\n`. The texts in memory keep `\n`, so on Windows an
  encrypted project's stored files would have LF where today they would have CRLF. The readers parse both (JSON;
  WebVTT allows either). This breaks nothing; it is noted for the Windows build.
- A lone surrogate in a segment's text: `write_text` would raise today (job `INTERNAL`). In memory, Node's UTF-8
  encoding turns it into U+FFFD and the job succeeds. faster-whisper's tokenizer already replaces bad bytes, so this
  should not occur; I add no line for it.
- JS strings cannot be zeroed, and memory pages can be swapped (macOS encrypts swap by default). This is the same
  class as the worker holding the transcript in memory for the whole job today.

---

## 3. WHAT EACH BAD MOMENT DOES (the design)

The steps of the new path: **S1** send with `returnText` → **S2** worker computes in memory → **S3** worker
`check_cancelled()`, then returns the texts (status `done`, result in memory) → **S4** engine GET `done` (worker
forgets) → **S5** `endIfCut` → **S6** `outputInWork`; `publish(out/)` (empty) → **S7a** first text sealed → **S7b**
second text sealed → **S8** `endedBy()` check → **S9** `finish` (`addDerivedAssets`: transaction marker, audit) →
**S10** `done` line → **S11** `finally` removes `tmp`.

| Moment | Today | Design |
|---|---|---|
| Worker crash S2–S3 | nothing written; poll fails; pending; rerun | the same |
| Worker crash S3–S4 | plain files on disk, unused; pending; `finally` removes them; rerun | texts lost with the worker's memory; pending; rerun. **Nothing that survives today is lost.** |
| Service crash S4–S7a | plain files until the next writable opening; rerun | texts only in the dead process; **nothing plain**; rerun |
| Service crash S7a–S8 | (sealed plus plain files) | one or two **sealed** files and possibly a sealed `writeFileAtomic` temporary file in `tmp/transcript/`; swept at the next writable opening (a `worker-*` folder); rerun |
| Service crash S9 (inside the governed change) | the transaction marker rolls back or completes (R26); rerun | unchanged |
| Service crash S9–S10 | `addDerivedAssets` committed, journal still `running`: rerun at the next launch (the `WorkerJob.finish` doc, `:95-98`) | **unchanged; this design opens no new window** (see Q6) |
| Lock before S1 | `endIfCut` at `:733`; nothing sent | the same |
| Lock during S2 | `holdPlace`; one cancel; `cancelled-locked`, kept; rerun at unlock | the same. If the worker finishes before it sees the cancel, `endForLock`'s GET (`:1041`) or the tail's GET (`:997`) receives the texts and drops them (only `state.status` is read); the worker forgets them at that GET |
| Lock S4–S5 | `endIfCut` (`:788`); nothing published | the same; the texts in `state` go out of scope when `runClaimed` returns |
| Lock S6–S7b | `holdPlace` removes `tmp`; a write into the placeholder fails (ENOTDIR) or `endedBy()` is set; `unpublish` removes `written`; `cancelled-locked` | the same code path: `sealTexts` is inside the same `try`, and its files are in `written` (test N3) |
| Lock S8–S10 | `unpublish` or `finish` → `ProjectLockedError` → `cancelled-locked`, kept | unchanged |
| Destruction arriving before S1 | refused (`enterJob`) | the same |
| Destruction during S2 | set aside and shredded; cancel; `JobEndedByDestructionError` | the same; nothing of the transcript on disk to shred |
| Destruction S4–S8 | `ending.busy`: the destruction waits; `endedBy()==="destroy"` → `unpublish` shreds `written` | the same; the sealed texts are in `written` (test N6) |
| Destruction after S10 | the stored transcript is the destruction's business | unchanged |
| Failure of a sealed write (disk full) | (a `publish` failure) the job is recorded `failed`; `finally` removes `tmp` | the same code path; `writeFileAtomic` removes its own temporary file |
| A worker answer with an odd `texts` (another name, `../x`, a number) | — | only the allowlisted names are written; nothing else becomes a path (test N4) |
| An older worker that ignores `returnText` | — | it writes files; `publish` seals them; `texts` is absent and `sealTexts` writes nothing (test N5) |
| Two at once: a lock and a destruction | `cut.by` is whichever came first | unchanged |
| Two jobs of one project | separate `worker-<id>` folders | unchanged |
| Restart (`resumePending`) | pending records reruns; the project's encryption is decided again → `returnText` is sent again | unchanged in form; the journal's record has no `returnText` (test N1) |
| A late writer (gave-up poll, interrupted close) | `mkdir(parents=True)` can recreate the folder and write plain | **writes nothing** (the worker never writes with `returnText`) |

No transcript is stored twice by this design: the store remains the single `addDerivedAssets` change inside the one
guarded write, and nothing is retried from memory.

---

## 4. TESTS FIRST

All of these are written and fail before the code.

### 4.1 Worker (pytest, `services/media-worker/tests/test_transcribe_cancel.py`, its stand-in model)

`run_job` gains a `params=` keyword (its default is today's params).

- **W1 `test_return_text_writes_nothing_and_returns_both_files_texts`**: run once with `returnText: True` and once
  without (a fresh `tmp_path` subfolder). Asserts: with the flag, the job is `done`, `not out.exists()`, `set(job.result["texts"]) == {"segments.json", "transcript.vtt"}`,
  each text equals the `read_text()` of the matching file of the run without the flag, and `job.result["meta"]` is the
  same. *Catches*: dropping the `returnText` branch (the folder exists); building the texts differently from the files
  (equality); leaving out a name.
- **W2 `test_return_text_cancel_in_the_last_flagging_call_returns_no_text`** (the pattern of the existing test at
  `:148`): asserts `job.status == "cancelled"`, `job.result is None` and `not out.exists()`. *Catches*: the in-memory
  return placed before the `check_cancelled()` at `:252`.
- **W3 `test_uncancelled_stand_in_writes_its_outputs`** (existing, `:81`): **unchanged**. It pins that without the flag
  the files are written as before.

`services/media-worker/tests/test_api.py`:
- **W4 `test_transcription_return_text_must_be_a_boolean`**: POST `audio.transcribe` with `params.returnText: "yes"`
  → 400 `INVALID_REQUEST`; with `true` → 202. *Catches*: removing `"returnText"` from the `_bool` loop.

### 4.2 Engine (vitest, a new `describe` "FR-825 point 4" in `fr825-worker-lock.test.ts`, reusing its helpers)

The stand-in `heldWorker` gains one thing: its `done` answer (`:180`) also carries `texts` when the `onPost` callback
put some on the job. A new `onPost`, `transcriptInMemory(job)`: if `job.body.params.returnText === true` it keeps
`{segments.json, transcript.vtt}` (both containing `OUT_MARK`) on the job and writes nothing; otherwise it calls
`writeTranscript`.

- **N1 "28. an encrypted transcription takes its text in memory: nothing of the transcript is ever plain under the library"**:
  an encrypted project with a held job. Assertions:
  (a) the recorded POST body has `params.returnText === true`;
  (b) while the job runs and again at release, `plainFiles(lib.root, [OUT_MARK])` is `[]` at every poll (the input
  copy is not asserted here: decision 38);
  (c) after `run`: `r.encrypted === true`, the basenames of `r.files` sorted equal `["segments.json", "transcript.vtt"]`,
  each file begins with `MAGIC` and `decryptBytes` gives exactly the stand-in's text;
  (d) the job journal's record of the job has no `returnText` in its params (read with `readJobJournal` before `done`
  drops the job: through the `finish` callback);
  (e) `finish` is called once; the folder is gone at the end.
  *Catches*: not sending the flag (a); `sealTexts` missing (c, no files); writing plain bytes (c, `MAGIC`); the flag
  added to `stored` (d).
- **N2 "29. a plain project's transcription is as before"**: a plain project, the same stand-in. Asserts that the POST
  body has no `returnText`, the files come from `out/` (renamed), and `r.encrypted === false`. *Catches*: the flag
  sent for every project.
- **N3 "30. a lock while the texts are sealed, after the first is written (publishSeams.afterFile)"**: asserts that
  once `lockProject` has returned there is nothing plain and nothing under `finalBase`, `finish` was never called, the
  journal holds `cancelled` `LOCKED` with the job kept, and the error is `ProjectLockedError`. *Catches*: `sealTexts`
  outside the `try` (the error would escape without `unpublish`); its file not pushed to `written` (the sealed first
  file would remain).
- **N4 "31. a texts answer with other names or values: only the two allowlisted names are written"**: the stand-in
  answers `texts: {"../../escape.txt": "x", "segments.json": 5, "transcript.vtt": "WEBVTT…"}`. Asserts that no file
  `escape.txt` exists anywhere under `tmp` (`walk`), `r.files` is only `transcript.vtt`, and the job is done.
  *Catches*: iterating over the keys of `texts` instead of the allowlist; writing a non-string.
- **N5 "32. a worker that ignores returnText (an older build) still gives a stored transcript"**: the stand-in writes
  files and returns no `texts`. Asserts the job is done and both sealed files are stored. *Catches*: skipping
  `publish` for in-memory jobs.
- **N6 "33. a destruction of the recording while the texts are sealed"** (in `fr834-destroy-ends-jobs.test.ts`, with
  its helpers): `publishSeams.afterFile` starts `destroyFile` of the recording. Asserts `JobEndedByDestructionError`,
  that what was written was overwritten (the shred seam saw it) and removed, and nothing plain. *Catches*: a sealed
  text not in `written` (it would be removed unshredded, or left).
- **N7 "34. a crash after the worker reported done: the next open sweeps sealed leftovers only, reruns once, stores once"**:
  in the manner of test 11 (`:722`): the leftover a crash at S7a would leave is built by hand (a `worker-<id>/transcript/segments.json`
  sealed, an empty `out/`, the journal `running`). Then a writable open and `resumePending` with `transcriptionRerun`.
  Asserts the leftover is gone, the transcription ran once and was stored once (one `store` audit entry), and no plain
  file was ever present. It pins 3's crash rows. It catches no line of the mend, but it would catch a design that kept
  the texts in a file for recovery.

### 4.3 Existing tests edited

None. Tests 1, 6 and 11 of `fr825-worker-lock.test.ts` keep their stand-in `writeTranscript`, which ignores the flag.
They go on asserting the fallback (plain `out/` files from a worker that writes them), which stays true. Test 1's
title describes a worker that writes plain. The coordinator may want it renamed to say "a worker that writes files";
that is a name change, not an assertion change (Q4).

---

## 5. WHAT DOES NOT CHANGE

- **No sentence a person sees.** No new error code; `INVALID_REQUEST` (the worker's 400) is a developer answer that is
  never shown.
- The journal record and its form (no `returnText` in it): `job-journal-paths.test.ts`, and the R379 tests in
  `transcription-jobs.test.ts:217`.
- The store: both files in one governed, audited change; a lock leaves both or neither; a rerun leaves one version of
  each: `transcript-store.test.ts:59-100`. The audit order (one `process` allow, then one `store`):
  `transcription-jobs.test.ts:243-360`.
- The lock rule: `holdPlace` synchronous; one cancel within the bound; `cancelled-locked` kept: every test in
  `fr825-worker-lock.test.ts` (1–27c) and `apps/library-service/src/fr825-service-lock.test.ts`.
- Destruction: `fr834-destroy-ends-jobs.test.ts`, `fr834-review-fix.test.ts`, `fr837-working-copies.test.ts`.
- Plain projects: renamed from `out/` as before (test 6 at `:520`, N2).
- The worker: cancels between stages (`test_transcribe_cancel.py`), model handling (`test_transcribe.py`), finished
  jobs forgotten once fetched (`test_api.py:366-380`), the real model's outputs without the flag
  (`test_transcribe.py:12-42, 212-221`).
- Link capture: `runTranscription` and `dropStoredCopies` unchanged (`capture/download-run.test.ts`,
  `apps/library-service/src/capture-routes.test.ts`, which use the stand-in that writes files).

---

## 6. OPEN QUESTIONS FOR THE COORDINATOR

- **Q1: Encrypted projects only, or every project?**
  (a) Only encrypted ones (the flag sent when the job holds a key).
  (b) Every project: one path, and the plain path's rename from `out/` goes; more tests are touched (test 6, the
  service's stand-in).
  **Recommendation: (a).** A plain project's stored transcript is plain anyway, so (b) closes no exposure and widens
  the change.
- **Q2: How a long result travels.**
  (a) One answer, as OCR's text already does.
  (b) Chunks fetched by offset.
  (c) A pipe or socket.
  **Recommendation: (a).** A few MB at most for hours of speech. (b) and (c) add protocol state and new crash windows
  for no gain.
- **Q3: A finished result held in the worker's memory when nobody fetches it** (up to 600 s; only when the service has
  stopped asking, and then the worker normally ends with it).
  (a) Leave it.
  (b) `JobManager.cancel` of an already finished job drops its `result`.
  **Recommendation: (a)** in this change, with (b) listed. The lock path always fetches it (`endForLock` or the tail),
  and memory is not the file this fault is about.
- **Q4: The test stand-ins.**
  (a) Leave `capture/testing.ts` and the existing `writeTranscript` as they are. They pin the fallback; N1–N6 pin the
  in-memory path.
  (b) Make `capture/testing.ts` honour `returnText` too, so the service-level tests of encrypted projects run the new
  path.
  **Recommendation: (a)** for the smallest change. (b) is a reasonable addition if the judge wants the service level
  covered; it changes no assertion.
- **Q5: The worker forgets a job at the GET that answers it, before the answer is delivered** (a lost answer fails
  the job `NOT_FOUND`). This is not new.
  (a) List it for later.
  (b) Keep finished jobs until an explicit acknowledgement.
  **Recommendation: (a).** It is the same today with files, and (b) changes the protocol for every job kind.
- **Q6: A crash between the store and the `done` line reruns the transcription** (by the `WorkerJob.finish`
  contract). Whether it then stores a second version was not verified in this reading.
  (a) Leave it out of this change, as this design opens no new window there.
  (b) Look at it as its own item.
  **Recommendation: (a) here and (b) as a separate, short check**, because the brief's rule is "never stored twice".
- **No new sentence is needed.** The design has no version that needs words.
