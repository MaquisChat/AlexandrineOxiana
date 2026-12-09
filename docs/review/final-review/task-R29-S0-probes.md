# Round 29, stage S0: four probes (report)

- **PP4 (gate): PASS.** The child saw only 0, 1, 2 (the three pipes) and 3 (its own listing). None of the parent's
  25 descriptors reached it, including the SQLite index, its -wal and -shm, and two ordinary files.
- **PP-A (Linux half): PASS**, three runs out of three on ext4. After the unlink, `nlink` read 0 through both
  descriptors. The read descriptor then saw 64 MiB, all zeros.
- **PP-E: answered.** A destruction cannot start, and cannot reach its change, while its encrypted project is locked:
  it gets `ProjectLockedError`. So C.4's wait does real work only in the window "lock, unlock, destroy". There is one
  nuance: a lock that lands after the change's write turn has begun does not stop that change (R379).
- **PP2: PASS** with `tiny` and with `small`. With the input closed inside any real stage, the exit came in at most
  27 ms (`tiny`) and at most 61 ms (`small`). The control, which holds the interpreter lock, showed the expected delay
  of about 4.0 s, so the probe can see a delay.

Machine: Linux 6.18 (x86-64, 4 cores, shared with other agents; load average 3 to 5 during the runs). Node v22.23.4.
Python 3.13 from the rehearsal checkout's `services/media-worker/.venv`. Code read: `.claude/worktrees/rehearsal`
(branch `rehearsal-r28`, 183c299), read only. After all runs, `git status` there is empty and the head is unchanged.
Scratch folder (all scripts, logs and the model): `S = /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/probes/`.

File system: the scratch folder and `/home/user` are on the same device (`/dev/vda`, ext4, mounted at `/`;
`stat -f` gives ext2/ext3 for both). I therefore did not run a second time under `/home/user`: it would have been the
same file system.

---

## 1. PP4: descriptors a spawned child sees (design-FR828P4.md F, PP4)

**What the design asks.** A `node -e` script holds a SQLite database and a file open. It spawns
`python -c "import os; print(sorted(os.listdir('/proc/self/fd')))"` with three pipes. The child must see only 0, 1
and 2, plus the listing's own descriptor. If it sees more: STOP.

**What I ran.** `S/pp4-fds.cjs`, run with `node pp4-fds.cjs`. It is a script file rather than `node -e`; the code
is the same. Log: `S/pp4-run1.log`.
- The parent opens a database with the rehearsal's `better-sqlite3` 12.11.1, using the same pragmas as
  `packages/library/src/index/db.ts:134-139`: WAL, `synchronous = NORMAL`, `secure_delete = ON` and
  `temp_store = MEMORY`. It writes one row and reads it, so `-wal` and `-shm` are open.
- It also holds an ordinary file through `fs.openSync` and another through `fs.promises.open`.
- It spawns exactly as `startWorker` does (`worker-client.ts:1622-1635`):
  - the venv's python, with `cwd` set to `services/media-worker`;
  - the allow-listed environment plus `AO_WORKER_PORT=0` and `PYTHONUNBUFFERED=1`;
  - `stdio: ["pipe","pipe","pipe"]`, `windowsHide: true`, not detached;
  - a 64-character token written on standard input, which stays open.
- The child prints the sorted listing and what each descriptor points to.

**Numbers.**
- **Parent:** 26 descriptors (0 to 25). They include:
  - 20 `index.sqlite`, 21 `index.sqlite-wal` and 22 `index.sqlite-shm`;
  - 23 `ordinary.txt` and 24 `ordinary2.txt`;
  - libuv's eventpoll, io_uring, eventfd and pipe descriptors (3 to 19).
- **Child:** `[0, 1, 2, 3]`.
  - 0, 1 and 2 are `socket:[…]`. On Linux, libuv makes each "pipe" stdio a socketpair.
  - 3 is the listing's own descriptor; it was already gone by the time it was read.

**Result: PASS.** Nothing beyond the three pipes and the listing's own descriptor reached the child.

## 2. PP-A, Linux half (design-FR828R882.md E; judge §6)

**What the design asks.**
1. Write a 64 MB file with a known pattern.
2. Open it twice: `openSync` with O_RDWR, and a read descriptor.
3. Run `unlinkSync`. `fstatSync(fd).nlink` must then read 0.
4. Write zeros through the first descriptor, then `fsyncSync`.
5. Read through the second descriptor: it must show 64 MB, all zeros.

If not: STOP.

**What I ran.** `S/ppa-unlinked.cjs <folder>`, three times, with `S/ppa-data` as the folder (ext4). Log:
`S/ppa-run.log`.
- The pattern bytes are never 0.
- The first open uses `O_RDWR | O_NOFOLLOW | O_NONBLOCK`, the flags of FR-833's `openForOverwriteSync`.
- Before the unlink, the script checks that the pattern can be read through the read descriptor.

**Numbers (three runs, all the same):**

| Check | Result |
|---|---|
| `nlink` before the unlink | 1 |
| Name gone after the unlink | yes |
| `nlink` after the unlink, write descriptor | 0 |
| `nlink` after the unlink, read descriptor | 0 |
| Size seen through the read descriptor | 67 108 864 |
| Bytes read | 67 108 864 |
| Non-zero bytes | 0 |
| Time to write zeros over 64 MiB | 8.2 / 9.1 / 7.8 ms |
| `fsync` | 15.2 / 15.0 / 14.2 ms |

**Result: PASS on Linux (ext4).**

**Not done:**
- The Mac (APFS, exFAT) half and a network share. These need the build machine.
- Whether the zeros reached the disk's blocks. The read goes through the page cache, as the design's check does; no
  raw-device read was made.
- A `tmpfs` run. `/dev/shm` exists here, but the brief asked only for the scratch folder and `/home/user`.

## 3. PP-E: can a destruction start, or reach its change, while its encrypted project is locked? (design-FR828R882.md E)

**What the design asks.** It asks for a reading of the code and one small test. The expected answer is refused,
`ProjectLockedError`. The design is right either way. The probe says whether C.4's wait can be reached only after an
unlock.

**What I read** (rehearsal 183c299, under `packages/library/src/`):
- `retention.ts:356-364` and `:394-456`: `destroyRawLocked`, then `destroyRawPlanned`.
  - Its plan reads every source through `repo.getSource`. The sealed source files cannot be read while the project
    is locked.
  - Then `endJobsOn(ending, LOCK_CANCEL_BOUND_MS)` (`:454`), then the seam (`:455`), then `destroyProjectAssets`
    (`:456`).
- `repo/destroy.ts:127-134`: `destroyAssets` begins with `core.assertUnlocked(st)`, before `runMutation`.
  `repo/state.ts:640-649`: `assertUnlocked` calls `key(st)`, which throws `ProjectLockedError` when there is no key
  in the ring.
- `repo/projects.ts:628-654` (`lockProject`, R379/R386 b): a project counts as locked at once for every read and every
  new change. The key is wiped between write turns, so a change already running in its write turn finishes.
  `repo/destroy.ts:288-295` (`keyOf`, "locked meanwhile") tolerates exactly that case inside the change.

**The test.** I wrote no new test: the rehearsal already has the four that answer the question. I ran them read only
from the scratch folder:
- config: `S/ppe-vitest.config.mjs`, with `root` set to the package, `cache: false` and the package's own `net-guard`
  setup;
- `TMPDIR=S/ppe-tmp`;
- vitest 3.2.7 from the rehearsal's `node_modules`;
- `-t` filtered to the four tests.

Log: `S/ppe-run.log`. Result: 4 passed, 40 skipped. The four tests:

| Test | Time | What it shows |
|---|---|---|
| `retention-plan-review.test.ts`, "a destruction in a locked encrypted project stops with ProjectLockedError and changes no byte of the library (P5)" | 144 ms | It stops while planning. The seam before the change is never reached. |
| `retention-plan-review.test.ts`, "a lock that lands between two attempts gives ProjectLockedError and destroys nothing (P4)" | 123 ms | A lock after the plan and before the change is refused at the change. |
| `fr834-destroy-ends-jobs.test.ts`, "10a. a lock of the project while the destruction is ending its job …" | 3526 ms | A lock during `endJobsOn` gives `ProjectLockedError`. Nothing is destroyed. |
| `fr834-destroy-ends-jobs.test.ts`, "10b. a destruction while a lock is ending the same job (lock, unlock, destroy within the bound) …" | 3786 ms | Lock, then unlock, then destroy goes through. |

**Result.**
- A destruction cannot START in a locked encrypted project.
- It cannot REACH its change while the project is locked. The change's first step is `assertUnlocked`, which raises
  `ProjectLockedError`, and nothing is changed.
- C.4's wait sits between `endJobsOn` and `destroyProjectAssets`. A lock that lands before or during that wait makes
  the change refuse anyway.
- So the wait matters only in the window the design names: lock, unlock, destroy within the fill time.
- **Nuance:** a lock that arrives after the destruction's write turn has started does not stop that change (R379).
  The change finishes under the key it already has. Nothing in C.4 depends on this.

After the run, `git status` in the rehearsal is empty and no file there is newer than the run's marker.

## 4. PP2: how fast the life line ends the process at each stage (design-FR828P4.md F, PP2)

**What the design asks.**
- A 20-line stand-in runs the transcription in the main thread with the life-line thread of D.4.2 step 5.
- Its standard input is closed at each stage: decode, voice filter, model load, inside `model.transcribe`, and a
  segment step.
- The exit is timed.
- A control (`ctypes.PyDLL(None).sleep(5)`, which holds the interpreter lock) must show a delay.
- Passes when every real stage exits under 1 s.

**Model download** (one try each, `HF_HOME=S/hf`, `WhisperModel(name, device="cpu", compute_type="int8")`,
script `S/pp2-load.py`):

| Model | Log | Load time |
|---|---|---|
| `tiny` | `S/pp2-load-tiny.log` | 6.87 s, including the download |
| `small` | `S/pp2-load-small.log` | 8.77 s, including the download |

- The only warning was about unauthenticated requests to the HF Hub.
- Disk free before `small` was 7.5 GB, at least the 4 GB the brief asks for. The cache now holds 539 MB.
- All later runs used `HF_HUB_OFFLINE=1`.

**Sound.** The repository's only speech fixture is `tests/fixtures/downloaded/librispeech-voices-sp0307-sg0042.wav`
(3.4 s, 16 kHz mono; `services/media-worker/tests/conftest.py:21`). It is in the main checkout; the rehearsal has
no downloaded copy. I looped it 176 times with ffmpeg into AAC: `S/speech-10min.m4a`, 598.4 s.

**Scripts.**
- `S/pp2-child.py`, the stand-in. It follows D.4.2 step 2:
  - frames go on `dup(1)`, and 2 is copied onto 1;
  - `life = dup(0)`, and `/dev/null` is put onto 0;
  - a daemon thread blocks in `os.read(life, 4096)` and calls `os._exit(70)` when it reads `b""`.
- The main thread then calls `faster_whisper` the way `transcribe.run` does (`transcribe.py:200-232`):
  1. `decode_audio(sr=16000)`;
  2. the voice filter, `get_speech_timestamps(audio, VadOptions())`;
  3. the model load, `WhisperModel(name, device="auto", compute_type="int8", cpu_threads=os.cpu_count())`;
  4. `model.transcribe(audio, language=None, multilingual=True, vad_filter=True, word_timestamps=True)`, with the
     default parameters;
  5. `next()` on the segment iterator.
- Each stage writes `BEGIN`/`END` with `time.monotonic()`.
- `S/pp2-driver.py` starts the child with three pipes and waits for `BEGIN <stage>`. It sleeps for a delay chosen so
  that the close lands inside the stage (from baseline runs), closes stdin, and times the exit with `wait()`.
  - It records the exit code: 70 every time.
  - It checks that the stage had not ended before the close (`close_inside_stage`).
- Stage durations came from baseline runs: `S/pp2-baseline-tiny.log`, `S/pp2-baseline2-tiny.log` and
  `S/pp2-baseline-small.log`.
  - With `tiny`, a segment step that decodes a new 30 s window took about 10 s; the other steps took about 0.1 ms.
  - With `small`, the window steps took 1.8 to 4.5 s.
  - "segment1" is the first window. "segment9" is a later window step (with `small`, a 1.8 to 2.6 s step).

**Exit time after the close, three runs per stage, in ms.** Every run exited with code 70 and its close landed inside
the stage. The control runs and the first-attempt `tiny` decode runs are in their own rows below.

| Stage (delay after BEGIN) | `tiny` (`S/pp2-tiny.log`) | `small` (`S/pp2-small.log`) |
|---|---|---|
| Control: `PyDLL(None).sleep(5)` (1.0 s) | **4003.4 / 4003.8 / 4003.8** | not repeated (no model involved) |
| Decode (0.1 s) | 4.3 / 4.2 / 5.8 | 3.9 / 4.3 / 5.2 |
| Voice filter (0.8 s) | 9.2 / 11.3 / 12.7 | 9.3 / 11.5 / 9.3 |
| Model load (0.2 s for `tiny`, 0.3 s for `small`) | 26.6 / 11.4 / 25.0 | 13.5 / 13.1 / 18.2 |
| Inside `model.transcribe` (1.0 s) | 16.2 / 14.3 / 14.0 | 27.0 / 29.5 / 46.6 |
| Segment step, first window (3.0 s for `tiny`, 2.0 s for `small`) | 21.7 / 22.1 / 21.8 | 49.5 / 41.2 / 45.9 |
| Segment step, later window "segment9" (3.0 s for `tiny`, 0.8 s for `small`) | 21.7 / 18.4 / 19.5 | 53.7 / 61.1 / 53.2 |

- **First decode try with `tiny`:** the delay was 0.3 s, and the stage (about 230 ms) had already ended, so those
  three runs do not count for decode. They exited in 5.6, 6.0 and 8.0 ms, all with code 70. I measured again with a
  0.1 s delay (the row above).
- **The control:** the close came 1.0 s into a 5 s sleep that holds the lock. The exit came 4.0 s later, so the probe
  sees a lock that is held.

**Result: PASS, with both `tiny` and `small`.**
- The slowest real stage was 61.1 ms (`small`, a segment step). The threshold is 1 s.
- The exit time grows with the model's size. This probably reflects the process's teardown, not the interpreter
  lock.
- No timing looked wrong, so I measured nothing again. Load average was 3 to 5 from other agents.

**What PP2 did not cover:**
- The stand-in calls `faster_whisper` directly. It does not call `transcribe.run`, so it skips `window_languages` and
  `flag_segments`, which run after the segment loop and are not stages the design names.
- There was one close per run, at a fixed offset into each stage. A shorter native section that holds the lock
  elsewhere in a stage could be missed.
- The Mac and the packaged-program repeat ("if the runner allows") was not run here.

---

## What I could not do, and remarks

- I did not run PP1, PP3 or PP-B to PP-D, or PP-A's Mac half, as the brief says.
- No command was refused.
- I removed nothing. Everything I wrote is in `S`:
  - the scripts (`pp4-fds.cjs`, `ppa-unlinked.cjs`, `ppe-vitest.config.mjs`, `pp2-load.py`, `pp2-child.py`,
    `pp2-driver.py`);
  - the logs;
  - `pp4-data/`, which holds a made-up SQLite file and two text files;
  - `ppa-data/` (empty), `ppe-tmp/` (empty) and `ppe-marker`;
  - `speech-10min.m4a`;
  - the model cache `hf/`.
- The environment's kernel build string changed mid-session, from `6.18.44-fc-v1362` to `-v1401`. The machine was
  probably restarted or moved. The scratch files survived.
  - Before the change: PP4, PP-A, PP-E, the `tiny` download and the clip.
  - After it: every PP2 timing run and the `small` download.
