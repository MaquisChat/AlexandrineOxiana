# Round 28, FR-825 point 4: the builder's report

Branch `fr-825-transcript-memory` in `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825`. It starts from 4a42077, and HEAD is 4d157b3. The branch was not pushed. `git status --short` is empty.

Commits:
- d66143a: the worker returns a transcription's texts in its result when asked. This holds the worker's code, its README and its tests.
- 05d0446: an encrypted project's transcript is sealed from memory and is never plain on disk. This holds the engine's code and its tests.
- 4d157b3: test 29 checks the sent parameters first. This is a test change only (see deviation 5).

## What changed

- `services/media-worker/ao_worker/transcribe.py`:
  - `DEFAULTS` gains `returnText: False`.
  - In `run`, after the last `ctx.check_cancelled()`, both texts are computed once with the same expressions as before.
  - With `returnText` set, both texts are encoded strictly as UTF-8 and the results are thrown away. A lone surrogate then fails the job `INTERNAL`, as `write_text` does. Nothing is written: no `out.mkdir` and no file. The result is `{output, meta, texts: {"segments.json", "transcript.vtt"}}`.
  - Without the flag the files are written as before.
  - The log line still names counts only. The module docstring gains one developer sentence.
- `services/media-worker/ao_worker/app.py`, `validate_job`: `returnText` joins the boolean checks, so any other value is a 400 `INVALID_REQUEST`.
- `services/media-worker/README.md`: the `audio.transcribe` row of the job table names `returnText` (false) and the `texts` result.
- `packages/library/src/worker-client.ts`. This is the only engine file that changed.
  - `TEXT_RESULTS` = `{ "audio.transcribe": ["segments.json", "transcript.vtt"] }`.
  - `WorkerJobState.result.texts?: unknown`.
  - In `runClaimed`:
    - N1: `inMemory` is set only when `dataKey !== null`.
    - N2: the POST sends `returnText: true` only when `inMemory` is set. `stored` and `job.params` are not touched.
    - N3: `takeTexts` runs right after the failed/cancelled throws and before `endIfCut`.
    - N4: after `endIfCut`, a job that was asked for text and handed over neither texts nor files throws `WorkerJobError("FAILED")`.
    - N5: inside the existing `try` of the guarded write, `sealTexts` runs when texts came and `publish` runs otherwise. Then `texts = undefined`.
  - New module function `takeTexts` (N6). It takes `texts` out of `state.result`. It returns undefined when there are none. It fails `FAILED` when texts came that were not asked for. It also fails `FAILED` when the value is not a plain object, when its keys are not exactly the asked names, or when a value is not a string. It returns the pairs in the allowlist's order.
  - New module function `sealTexts` (N7). For each text: `mkdir(to)`, encrypt with `encryptBytes`, `writeFileAtomic` with mode 0600, zero the plain buffer, push the path to `written` at once, then call the `publishSeams.afterFile` seam.
  - The head comment gains one developer sentence.
- Test stand-ins (test code):
  - `capture/testing.ts` `startToolWorker` gains an opt-in `textInMemory`, off by default. `runTranscribe` keeps the same two texts in one constant.
  - The stand-in in `fr825-worker-lock.test.ts` gains `texts` and `meta` on a job, and `transcriptInMemory`.
  - The stand-in in `fr834-destroy-ends-jobs.test.ts` gains `texts` and `transcriptInMemory`.

No sentence a person sees was added or changed. No schema migration was needed.

## R-1: where the worker logs or writes a finished job's result

I read `jobs.py`, `app.py` and `__main__.py`:

- `jobs.py`:
  - The log lines at :226, :254, :263, :288, :295, :298, :304 and :310 name the job id, its type, an error code or an exception class. None of them names the result.
  - `result` appears only at :289, :291 and :320, where it is assigned, and in `to_json` at :99-100, which builds the answer itself.
- `app.py`:
  - `_send` (:165-172) writes the answer body, which is the intended carrier.
  - `log_message` (:162-163) logs the method and the path only.
  - :240 logs an exception class only.
  - The `BadRequest` texts are built from parameter names only.
- `__main__.py` prints only start-up errors and the ready line.

No place carries `texts`, so no STOP applied. I added the worker test `test_return_text_leaves_no_word_in_the_log_or_on_disk` in `test_api.py`. It runs a real server and the real `transcribe.run` with a stand-in model. It checks that the worker's captured log at DEBUG for `ao_worker` holds no word of the transcript, that no file under the job's folders holds one, and that the output folder does not exist.

## R-2: the worker's environment

The virtual environment was absent in the worktree. With 8.9 GB free, I made it with `pnpm setup:py` as the README says (log `FR825P4-setuppy.log`). Afterwards 8.3 GB was free. `.venv` is ignored by git. The worker tests were run with `-m "not slow"`.

## Tests and what each pins

Worker (pytest):

| Test | What it pins | Seen before the product code |
| --- | --- | --- |
| P1 `test_return_text_writes_nothing_and_returns_both_texts` | With the flag there is no output folder, nothing new on disk, and both texts are byte-equal to the files a flagless run writes. | Failed: `out` existed. |
| P2 `test_return_text_cancel_in_the_last_flagging_call_returns_no_text` | A cancel in the last flagging call: the job is cancelled, there is no result and no folder. | Passed (a pin). |
| P3 `test_return_text_lone_surrogate_fails_like_files` | A lone surrogate fails both deliveries `INTERNAL`, with no result. | Failed only on my extra `not out.exists()` assertion; its status assertions passed (a pin). |
| P5 `test_transcription_return_text_must_be_a_boolean` | A non-boolean `returnText` gets 400, and `true` gets 202. | Failed: "yes" got 202. |
| P6 `test_return_text_travels_in_the_done_answer_and_is_forgotten_there` | The texts come in the done answer, and the next GET is a 404. | Passed (a pin). |
| R-1 test (above) | No word of the transcript in the log or on disk. | Failed: KeyError 'texts'. |

P4, the existing `test_uncancelled_stand_in_writes_its_outputs`, is unchanged and still passes.

Engine (vitest). Tests 28 to 40 are in `fr825-worker-lock.test.ts`, in the describe "FR-825 point 4". Each source is a real source with a recording, and each job is the real `transcriptionJob`.

- 28 (E1) checks five things:
  - (a) the POST carries `returnText: true`;
  - (b) nothing is plain while the job is held, at each sealed file, inside finish, or after submit;
  - (c) the sealed files start with the format's magic and decrypt to the exact text, and so do the stored assets;
  - (d) the journal record has no `returnText`;
  - (e) finish runs once, there is one `store asset.derive` entry naming two files, the job is done once, and the work folder is gone.
  - Before the product code it failed: `returnText` was undefined.
- 29 (E2): a plain project sends no flag, its files are moved as before, and `encrypted` is false. It passed before the product code (a pin).
- 30 (E3): texts with accents, two right-to-left scripts, an emoji and a `\r` decrypt byte for byte. The `sha256` and `bytes` fields describe those bytes. Before the product code it failed: nothing was stored.
- 31 (E4): a lock after the first sealed text. Nothing is plain, nothing is left under the place it was published to, and finish is never called. The job ends cancelled-locked and is kept. The unlock's rerun asks for the text again and stores once. Before the product code it failed.
- 32 (E5): a lock as the done answer arrives. Nothing is sealed at all, nothing is plain, and nothing is published. The job ends cancelled-locked and is kept. It passed before the product code (a pin).
- 33 (E6): six malformed answers. Each is `FAILED`. Nothing in the library changes except the journal, the run's audit entry and the index. No `escape.txt` exists anywhere, nothing is stored, and the record says failed `FAILED`. Before the product code it failed.
- 34 (E7): with only one text, the job is `FAILED`, no version exists and there is no store entry. Before the product code it failed.
- 35 (E8): asked for text and handed nothing over. The job is `FAILED` and recorded failed, and a later `resumePending` runs nothing. Before the product code it failed.
- 36 (E9): a worker that ignores the flag still gives two sealed files, stored, and the job is done. Before the product code it failed, because the flag was not sent.
- 37 (E10): text answered in a plain project is `FAILED` and nothing is stored. Before the product code it failed.
- 38 (E11): the text reaches neither `meta`, nor the decrypted journal, nor the `jobs` row, nor the audit text. The `meta` keys are the stand-in's. It passed before the product code (a pin).
- 39 (E12): two jobs, then a lock. Each gets one cancel and nothing is plain. Both rerun once, both ask for the text, and each is stored once. Before the product code it failed.
- 40 (E13): a crash before the store. Nothing is plain at the answer, at each sealed file or inside finish. Only sealed transcript files are left to sweep. A writable reopen sweeps them, and the rerun asks for the text again and stores once. Before the product code it failed.

In the other two files:

- E14 in `fr834-destroy-ends-jobs.test.ts`: a destruction while the texts are sealed. The job ends with `JobEndedByDestructionError`. The shred seam saw each sealed text that was written, each is gone, nothing readable is left of either mark, and the certificate is right. Before the product code it failed: the flag was not sent.
- E15 in `capture/link-capture.test.ts`: a link capture of an encrypted project, with `startToolWorker({ textInMemory: true })`. The flag is sent, nothing is plain at either sealed file or afterwards, both transcript files are stored sealed, and no work folder is left. Before the product code it failed: the flag was not sent.

Logs of the failing runs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28full/`: `FR825P4-py-red-cancel.log`, `FR825P4-py-red-api.log`, `FR825P4-red-fr825.log`, `FR825P4-red-fr834.log` and `FR825P4-red-capture.log`.

## Test results (all after the last commit's code)

Files I added to or changed. In vitest's default reporter a test under about 300 ms has no time shown; "none timed" means no test of the file reached that.

| File | Result | Duration | Slowest test |
| --- | --- | --- | --- |
| `services/media-worker/tests/test_transcribe_cancel.py` | 10 passed | 0.28 s | `test_uncancelled_stand_in_writes_its_outputs`, 0.07 s |
| `services/media-worker/tests/test_api.py` | 33 passed | 25.4 s | `test_refuses_when_no_token_arrives_in_time`, 10.05 s |
| `src/fr825-worker-lock.test.ts` | 55 passed | 77.1 s | "25c. (R866 2) …", 5.2 s |
| `src/fr834-destroy-ends-jobs.test.ts` | 28 passed | 31.7 s | "13. a job held in its finish step …", 4.1 s |
| `src/capture/link-capture.test.ts` | 72 passed | 22.1 s | "I7/M5: 'public' only for a post …", 1.1 s |
| `src/capture/testing.test.ts` (the stand-in itself) | 6 passed | 1.1 s | "without ffmpeg a download in better quality is refused", 0.4 s |

Other test files that run `submit` or `resumePending`, a transcription, or the capture stand-in (found with grep). All passed:

| File | Result | Duration | Slowest test |
| --- | --- | --- | --- |
| `worker-client.test.ts` | 32 passed | 12.2 s | "a parent killed with SIGKILL leaves no worker", 3.9 s |
| `transcription-jobs.test.ts` | 15 passed | 4.9 s | none timed |
| `transcript-store.test.ts` | 6 passed | 5.3 s | "a lock at every point …", 2.0 s |
| `fr834-review-fix.test.ts` | 25 passed | 66.9 s | "FR-834 (R894 2): a pending transcription is never run on another recording …", 7.1 s |
| `fr837-working-copies.test.ts` | 25 passed | 6.9 s | "E3. an edit cut by a destruction …", 2.1 s |
| `capture/download-run.test.ts` | 37 passed | 37.8 s | "a Resume whose listing came back cut short …", 2.9 s |
| `capture/fr837-capture-copies.test.ts` | 4 passed | 4.2 s | "F2. every removal …", 0.6 s |
| `capture/fr848-raw-output.test.ts` | 21 passed | 13.1 s | "FR-848: the raw comment lists …", 1.6 s |
| `capture/profile-capture.test.ts` | 69 passed | 147.4 s | "I1: a list that barely overlaps the known posts …", 5.2 s |
| `fs/fr851-overwrite-opens-what-was-checked.test.ts` | 21 passed | 2.8 s | none timed |
| `job-journal-paths.test.ts` | 26 passed | 3.8 s | none timed |
| `job-journal.test.ts` | 28 passed | 19.3 s | "updateJobRecords compacts a mostly superseded journal …", 12.2 s |
| `untranscribed.test.ts` | 3 passed | 2.6 s | none timed |
| `worker-tools.test.ts` | 10 passed | 2.2 s | none timed |
| `service-support.test.ts` | 31 passed | 4.8 s | "BatchRefusedError carries a kind", 0.6 s |
| `import/queues-closed.test.ts` | 2 passed | 2.2 s | none timed |
| `import/device.test.ts` | 28 passed | 41.3 s | "R85 C1: a mode made stricter after queueing …", 3.1 s |
| `retention-ocr-pending.test.ts` | 5 passed | 2.7 s | none timed |
| `repo/lock-guards.test.ts` | 7 passed | 2.8 s | none timed |
| `export/project-export.test.ts` | 24 passed | 6.7 s | "coarsen: the export holds the verified place …", 1.1 s |

The worker's `tests/test_transcribe.py` has only slow tests: 14 were deselected by `-m "not slow"` and none ran.

`repo/lock-mid-read.test.ts` was not run to its end; see "Uncertain".

Typecheck: `pnpm --filter @ao/library typecheck` exited 0 (`FR825P4-typecheck.log`). Nothing under `apps/` changed.

## Mutations

Each was made by hand, run against its test, and undone with `git checkout --`. All were run after the work was committed.

| Mutation | Test run | Outcome |
| --- | --- | --- |
| M2: no strict encode | P3 | Failed by assertion: `done` instead of `failed`. |
| M3: texts returned before the last `check_cancelled` | P2 | **Not caught; P2 still passed.** |
| M17: the worker keeps a finished job after the GET | P6 | Failed by assertion: `200 == 404`. |
| M8: N1 true for every project | test 29 | First run failed by a TypeError, not an assertion, so I changed test 29 (deviation 5). Rerun: failed by assertion, "expected { model: 'medium', returnText: true } to not have property returnText". |
| M5: sealing outside the `try` | test 31 | Failed by assertion: `['segments.json']` left under the place it was published to. |
| M6: no `written.push` | test 31 | Failed by assertion: `['segments.json']` left. |
| M6: no `written.push` | E14 | Failed by assertion: the shred seam never saw the sealed file. |
| The `endIfCut` before the write removed, so sealing starts after a lock (the mutation test 32 guards) | test 32 | Failed by assertion: `[[], []]` sealed-file seams where none were expected. |
| M13: `texts` not deleted, and `state.result` copied into `meta` | test 38 | Failed by assertion: `meta` contains the mark. |
| M14a: N4 removed | test 35 | Failed by assertion: the job resolved instead of `WorkerJobError`. |
| M14b: N4 throws `WorkerUnavailableError` | test 35 | Failed by assertion: not a `WorkerJobError`. |

About M3: the after-return check in `jobs.py:292` (`cancel_after_return`) turns a handler that returned after a cancel into `cancelled`, and drops its result. So in the worker as it runs, M3 changes nothing a caller can see, and P2 cannot catch it. The pin is really on `jobs.py:292`. The design (A.1) describes that check, but section F says P2 catches M3. I did not add a test outside the design to catch it.

Logs: `FR825P4-mut-*.log`.

## STOP rules

None applied. Every step behaved as the design says.

## Deviations from the design or the rulings

1. **Test 32 (E5).** The lock lands in `onProgress(1)`, as test 10b does, not in the stand-in's GET handler. A lock in the GET handler aborts the poll's GET, so the done answer never reaches `takeTexts`. The test would then pass whatever the order of N3, N5 and `endIfCut`. The `onProgress(1)` moment is deterministic and catches the order mutation.
2. **Tests 31 (E4) and E14: where the texts are published.** Both publish outside the job's own work folder, as a capture's transcript is published. Inside the work folder, the lock's or the destruction's own removal hides what the job wrote, and M5 and M6 could not be seen.
3. **Test 31: a forced failure.** After the lock, a folder is planted at `transcript.vtt`, so that the second sealed write fails, as a full disk would. Sealing from memory never fails because of a lock, so without a failing write M5 cannot be told apart from the correct code.
4. **Test 40 (E13): how the crash is modelled.** `finish` throws `JobInterruptedError`, so the job stays running in the journal, and the work folder is first copied to a leftover `worker-<uuid>`. Then the client is closed and the library is reopened writable, as test 11 does.
5. **Test 29 changed in a separate commit.** It now catches the submit's error and asserts the sent parameters first, so that M8 fails it by an assertion.
6. **P3 has one assertion beyond the design.** It also asserts `not out.exists()`. That made P3 fail before the product code; its other assertions passed then.
7. **Test 33 (E6) also allows the audit file to change.** "Differs by nothing but the journal" also allows the run's audit entry (the allow audited at submission, R367) and the index's files, which change in every run.
8. **The fr834 stand-in also gained `texts`.** Section C.5 names only the fr825 and capture stand-ins, but E14 needs it.
9. **Where the R-1 test and E15 live.** The R-1 test is in `test_api.py`, so that it covers the HTTP layer's log as well. E15 is in `capture/link-capture.test.ts`, which is the capture test that runs a transcription; the design allowed this.

## Not built

- FR-863: the acknowledgement protocol (ruled Q2 (a)).
- FR-864: the second store after a crash between commit and the `done` line (ruled Q5 (a)).
- Refusing a worker that writes files although asked for text (ruled Q4 (a)).
- The dated sentence on FR-825 (Q7): the coordinator's paper.

## Uncertain

- **M3 is not caught by any test** (see Mutations). It is harmless only because of `jobs.py:292`.
- **`repo/lock-mid-read.test.ts` was stopped by me.** grep listed it only because a fake journal record in it names `audio.transcribe`; it calls neither `submit` nor the capture stand-in. Its run printed only its header for about ten minutes, with its worker at 96% CPU. Another agent's run of the same file from another branch had been running as long at the same time. My batch command passed the tool's ten-minute limit and was moved to the background, against the foreground rule. I then stopped my own processes of that run (the loop and the vitest processes). Its result is unknown. The two files queued after it in that batch (`untranscribed`, `repo/lock-guards`) were run again afterwards in the foreground, each under a time bound, and both passed.
- No test timed out, and none was run twice.

## Worktree state

`git -C /home/user/AlexandrineOxiana/.claude/worktrees/fr-825 status --short` is empty. HEAD is 4d157b3 on `fr-825-transcript-memory`, not pushed. In the scratch folder I removed the one backup file I had made there (`FR825P4-wc-backup.ts`), by its exact name. The logs stay.
