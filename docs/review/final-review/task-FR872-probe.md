# FR-872 probe: what onnxruntime writes and sends (read-only investigation, 9 December 2026)

Scratch folder for every log named below: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r29/` (all names start with `FR872-`). The per-run folders are under `FR872-runs/<label>/` (`strace.log`, `stdout.log`, `stderr.log`, and the fresh `home`, `cache`, `tmp` folders). Each run's summary is in `FR872-run-<label>.log`.

## Plain summary

The speech library's voice filter uses a Microsoft component, onnxruntime, that has a built-in usage-reporting ("telemetry") system. **It is switched on by default.** As soon as the component is loaded, it writes a random device id and a small database to the user's cache folder, plus a session file to the temporary folder. **About 9 seconds later it sends a report over HTTPS to Microsoft's collection server (`mobile.events.data.microsoft.com`).** I saw it do this once here: it looked up the server's name, connected, sent about 1.3 kB and got a reply. The report holds no word, recording or file name of the user's material. It does hold the full path of the program that loaded it (on a Mac this can contain the user's account name), the operating system and version, the processor model, a hashed device id and session ids.

**One environment variable turns all of it off: no files and no network attempt.** It is `ORT_DISABLE_TELEMETRY=1`, and it must be set before the component is first loaded. The library's own Python switch-off call (`disable_telemetry_events()`) does **not** stop it.

## How I ran things

- Python: `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825/services/media-worker/.venv/bin/python` (onnxruntime 1.32.0, wheel tag `cp313-cp313-manylinux_2_28_x86_64`), worker code from kg-join (`PYTHONPATH=.../kg-join/services/media-worker`, branch r28-join at 183c299).
- Scripts: `FR872-bin/FR872-probe.py` (modes `import`, `vad` = `faster_whisper.vad.get_speech_timestamps`, `transcribe` = kg-join's `ao_worker.transcribe.run` with model `tiny`, exactly as `JobManager._run` calls it), `FR872-bin/FR872-run.sh` (runner), `FR872-bin/FR872-mkwav.py` (4 s tone-and-noise clip `FR872-clip.wav`, no speech), `FR872-bin/FR872-dbdump.py`.
- Every run used `env -i` with fresh, empty `HOME`, `XDG_CACHE_HOME`, `TMPDIR`, plus `HF_HOME=.../probes/hf`, `HF_HUB_OFFLINE=1`, `AO_MODELS_DIR=.../probes/hf/hub`. It ran under `nice -n 10 strace -f -tt -e trace=%network,mkdir,mkdirat,openat,rename,renameat2,unlink,unlinkat`.
- **Proxy variables:** unset in every run except `P-proxy-vars`.
- **Network:** I made **one** run with the real network (`vad-sleep120`). Once that run had shown the upload, every later run was made inside an empty network namespace (`unshare -n`). There every connection fails with `ENETUNREACH`, so the attempts show in strace but **nothing can leave**.

## 1. What writes the files

**No Python code writes these files.** A grep of `onnxruntime/**/*.py` for telemetry, DeveloperTools, deviceid and ORT_DISABLE finds only the re-export of `disable_telemetry_events` and `enable_telemetry_events` (`onnxruntime/__init__.py:54-55`) (`FR872-py-grep.log`).

The writer is compiled code: the 1DS telemetry SDK (Microsoft "cpp_client_telemetry", `EVT-Linux-C++-No-3.10.309.1`), linked statically into `onnxruntime/capi/onnxruntime_pybind11_state.cpython-313-x86_64-linux-gnu.so`. This is the only onnxruntime library Python loads; `strace` shows it and `libonnxruntime_providers_shared.so` being opened, and not `libonnxruntime.so.1.32.0`. The same strings are also in `libonnxruntime.so.1.32.0`. Decisive strings (`FR872-strings-filtered.log`, `FR872-strings2.log`):
```
/onnxruntime_src/onnxruntime/core/platform/posix/telemetry_1ds.cc
/onnxruntime_src/onnxruntime/core/platform/telemetry_1ds.cc
Microsoft/DeveloperTools/.onnxruntime   /onnxruntime.db   deviceid   deviceid.lock   XDG_CACHE_HOME   SQLITE_TMPDIR
lta time-delta-to-apply-millis :memory: .ses sessionfirstlaunchtime sessionsdkuid off
N11onnxruntime14OneDsTelemetryE   N9Microsoft12Applications6Events15TelemetrySystemE
Failed to persist telemetry device ID; using an in-memory identifier
```

**When:** at `import onnxruntime`, before any session is created. In run `import` (import only) all three files appear (`FR872-run-import.log`).

**Other packages:** ctranslate2, faster_whisper, tokenizers and av contain none of these strings, in their Python files or their compiled libraries (`FR872-py-grep.log`: "done-compiled" with no hit). huggingface_hub has its own telemetry (`utils/_telemetry.py`), but faster_whisper never calls it, and it is off under `HF_HUB_OFFLINE=1`. The proof is the whole transcription with only onnxruntime switched off (`T2-transcribe-off`): **zero files, zero sockets**.

## 2. Is anything sent?

### (a) Observation

`vad-sleep120`: real network, proxy unset, voice filter, then the process stays alive 120 s. All socket calls other than local unix sockets, in order (`FR872-vad-sleep120-net-order.log`):
```
connect(8, {AF_INET, port 53, "8.8.8.8"}) ; sendto(8, "...\6mobile\6events\4data\t...", 50)     <- DNS query for mobile.events.data.microsoft.com
recvfrom(8, ... from 8.8.8.8) = 170                                                             <- answer
connect(8, {AF_INET, port 443, "74.151.238.134"}) = EINPROGRESS
sendto(8, "\26\3\3...", 469)  recvfrom ... 3106 (server certificate)                            <- TLS handshake
sendto 69, 405, 789, 37 bytes of application data ; recvfrom 42, 494, 19 bytes ; recvfrom "" = 0 <- HTTPS request and response
```
There were no retries afterwards, and that run's `onnxruntime.db` event table was **empty** at the end (`FR872-db.log`). In the network-less runs the same table holds 1 queued event. So the report was taken out of the queue, which means it was accepted.

**Not established:** whether the other end was Microsoft itself or this container's network layer. The certificate was checked against the system bundle `/etc/ssl/certs/ca-certificates.crt`, which also holds this container's own CAs (`FR872-ca-check.log`).

Timing, in an isolated namespace (`vad-nonet-120`): the files are written at import (01:58:46.04). The **first upload attempt comes about 9 s later** (01:58:55.1), with retries at +14 s, +23 s, +44 s and +87 s.
- **Whole transcription** (`T1-transcribe`, kg-join's `transcribe.run`, tiny model, isolated): process start 02:04:30.9, first DNS attempt 02:04:40.9, while the job was still running. 65 non-local socket calls in all, every one a DNS attempt to 8.8.8.8 or 8.8.4.4 port 53.
- **The short `vad` and `import` runs** (under 9 s) made **no** socket call at all.
- **With proxy variables set** (`P-proxy-vars`, isolated): the uploader connects to `127.0.0.1:42253`, the `HTTPS_PROXY` value. So the embedded curl obeys `HTTPS_PROXY`, and the app passes that variable to the worker (`packages/library/src/worker-client.ts` WORKER_ENV_NAMES).

### (b) Reading

- **Collector host:** `https://mobile.events.data.microsoft.com/OneCollector/1.0`. No host appears for applicationinsights, vortex or aria (`FR872-strings2.log`).
- **Embedded transport:** curl and mbedTLS. The strings include `HTTPS_PROXY`, `NO_PROXY`, `ALL_PROXY`, `SSL_CERT_FILE` and "No readable CA bundle was found; telemetry HTTPS uploads will be unavailable".
- **`onnxruntime/Privacy.md`** (in the wheel) says: "Telemetry is turned **ON** by default in the official builds"; Linux and macOS "use the cross-platform 1DS SDK ... to send the same trace events to Microsoft's telemetry backend over HTTPS"; and "Set `ORT_DISABLE_TELEMETRY=1` before ONNX Runtime initializes ... prevents the uploader, events, and persistent device identifier from being created". Of the API it says: "ONNX Runtime may already have emitted a minimal initialization event before the API can be called."
- **SQLite file:** a copy, opened read-only (`FR872-db.log`, `FR872-payload-tokens.log`).
  - Table `events`, with columns `record_id, tenant_token, latency, persistence, timestamp, retry_count, reserved_until, payload`: 0 rows after the networked run, 1 row after each network-less run. That row is the event that is **kept to be sent later**.
  - Table `settings`, with columns `name, value`: 0 rows.
  - The queued event is `ProcessInfo`. Its readable fields:
    - tenant `o:5ad963bd…`
    - device hash `c:<64 hex>`
    - `ubuntu`, `24.04.5 LTS (Noble Numbat)`
    - **the full path of the executable**: `/home/user/AlexandrineOxiana/.claude/worktrees/fr-825/services/media-worker/.venv/bin/python`
    - `python`, `Unmetered`, `Wired`, `EVT-Linux-C++-No-3.10.309.1`, session and AppSessionGuid ids
    - `LibraryVersion 1.32.0`, `architecture x86_64`, `containerType docker`, `cpuModel Intel(R) Xeon(R) Processor @ 2.10GHz`, `deviceClass Desktop`, `deviceIdScope container`, `hostEnvironment containerOnVirtualMachine`, `osDescription Ubuntu 24.04.5 LTS`, `processorCount`, `totalMemoryMB`, `runtimeVersion 1.32.0`
  - No word, audio or file name of the material is in it.
  - The binary also holds names of model-session fields (`modelProducerName`, `modelGraphName`, `modelGraphHash`, `modelWeightHash`, `executionProviderIds`, `totalRuns`, …). No such event was queued in my runs, and I could not read what went up in the networked run, since it was encrypted.
- **`.ses`** (51 bytes): a millisecond timestamp (first-launch time) and a session UUID, e.g. `1796781526059\n417a8140-9cd5-3549-432c-16d498ccbee0\n`.
- **`deviceid`** (36 bytes): a random UUID.

## 3. Which platforms

**Known from here:**
- The Apple-silicon build pins the **same version**: `services/media-worker/packaging/constraints-macos-arm64.txt:45 onnxruntime==1.32.0`.
- The wheel's own `Privacy.md` states that official macOS builds include the 1DS telemetry, on by default, and that `ORT_DISABLE_TELEMETRY=1` disables it "on all builds with 1DS telemetry". The Python files (`__init__.py` exports `disable_telemetry_events` and `enable_telemetry_events`) are the same on every platform.

**Not known from here** (no download was allowed):
- whether the macOS arm64 binary contains the same strings and the same collector host;
- where it writes on macOS (whether it honours `XDG_CACHE_HOME`, uses `$HOME/.cache`, or uses `~/Library/Caches`, and whether `.ses` goes to `$TMPDIR`, which is `/var/folders/...` on a Mac);
- what it does inside a PyInstaller bundle;
- whether it really honours `ORT_DISABLE_TELEMETRY` there.

The **Intel-Mac** set pins **onnxruntime 1.23.2** (`constraints-macos-x86_64.txt:13`). Nothing here tells whether 1.23.2 has this telemetry or knows this variable.

## 4. How to turn it off (each in a fresh process with fresh, empty HOME, XDG_CACHE_HOME and TMPDIR; isolated network)

| Run (log `FR872-run-<label>.log`) | What | Files appear? | Non-local socket calls |
|---|---|---|---|
| `vad-nonet-120` | nothing (control), 120 s | yes, all three | 65 (DNS attempts, from +9 s) |
| `A-disable-api` | `onnxruntime.disable_telemetry_events()` right after import (the package has no separate default-environment object: `dir(onnxruntime)` shows only `disable_/enable_telemetry_events` and the logger setters, `FR872-run-info.log`) | **yes** | **39 in 30 s: still uploads** |
| `B-env-ort1` | `ORT_DISABLE_TELEMETRY=1` in the environment | **none** | **0** |
| `F-env-true` | `ORT_DISABLE_TELEMETRY=true` | none | 0 |
| `G-env-zero` | `ORT_DISABLE_TELEMETRY=0` | yes | 26 in 15 s |
| `D-setenv-before` | `os.environ["ORT_DISABLE_TELEMETRY"]="1"` in Python **before** `import onnxruntime` | **none** | **0** |
| `E-setenv-after` | the same, set **after** import | yes | 39 in 30 s |
| `C-other-names` | `ONNXRUNTIME_DISABLE_TELEMETRY=1 DOTNET_CLI_TELEMETRY_OPTOUT=1 DO_NOT_TRACK=1` (none of them is in the binary) | yes | 26 in 15 s |
| `T1-transcribe` / `T2-transcribe-off` | whole kg-join transcription without / with `ORT_DISABLE_TELEMETRY=1` | yes / **none** | 65 / **0** |

**What else the package offers:**
- `onnxruntime.get_build_info()` returns only `git-branch=HEAD, git-commit-id=fab30a4, fp8-kv-cache=1, build type=Release`. It has no telemetry flag.
- No `SessionOptions` member concerns telemetry, and in any case the files appear before any session exists.
- `ORT_DISABLE_TELEMETRY` is the only telemetry variable name in the binary.

**Containment, as a fallback only:** every run above already pointed `XDG_CACHE_HOME` and `TMPDIR` at its own folder. The files landed there and **the fresh HOME stayed empty in every such run** (0 entries). The exception is `H-no-xdg`, which left `XDG_CACHE_HOME` unset; there the files went to `$HOME/.cache/Microsoft/DeveloperTools/.onnxruntime/` instead. The machine's own `/tmp/.ses` did not change during my runs (still dated 27 Oct; `FR872-host-before.log`, `FR872-host-after.log`). **Containment does not stop the upload.** It only keeps the files in a folder that can be deleted, and a deleted queue also drops reports that could not be sent.

## 5. Where the app would have to act (read only; nothing changed)

Telemetry starts at the **first `import onnxruntime`**, so the variable must already be in the process environment before that import. Run E shows that setting it afterwards does nothing.

**Long-lived worker:** `python -m ao_worker`, or packaged `ao-worker` with no arguments (`packaging/entry.py main()` → `ao_worker.__main__.main`).
- Nothing imports onnxruntime at start-up. It is imported lazily by `faster_whisper/vad.py:298` (`SileroVADModel.__init__`), reached from `ao_worker/transcribe.py:140-144 speech_regions()` in `run()` (line 205), and again by `model.transcribe(vad_filter=True)` (line 218).
- So the variable can be set anywhere before the first transcription. The safe points are:
  - the top of `packaging/entry.py`, before `main()` dispatches. This covers the packaged worker, `--one-job` and `--self-check`; `self_check()` imports onnxruntime and calls `get_vad_model()` at lines 79 and 86, so the smoke test on the build Mac would also write and upload;
  - `ao_worker/__init__.py`, which runs first for `python -m ao_worker`, `python -m ao_worker.one_job` and the tests.

**`--one-job` helper:** branch r29-s1-one-job (b448e4e), `ao_worker/one_job.py` and `packaging/entry.py:106-109`. The worktree path `ao_worker/jobs/transcribe.py` named in the brief does not exist; the job is `ao_worker/transcribe.py`.
- `one_job.main()` imports `transcribe` at line 183, and onnxruntime comes only inside `execute(job, transcribe.run, …)` at line 190.
- Any point before line 183 works; the same two module-level points above cover it.

**Alternatively the app can pass the variable itself.** `packages/library/src/worker-client.ts:1579-1587` allow-lists the worker's environment, so `ORT_*` from the app's environment is **dropped** (only `LC_`, `XDG_`, `AO_` prefixes pass). It would have to be added explicitly in the `spawn` env (line 1627, `...opts.env`) and in any `--one-job` spawn. Setting it inside the Python process is the more robust choice, because it holds however the worker is started.

## 6. Does the current product behave the same?

**Yes.** `T1-transcribe` runs kg-join's (r28-join) own `ao_worker.transcribe.run`, the handler `JobManager._run` calls, with no helper mode. It wrote the same three files: `deviceid` 36 B, `onnxruntime.db` 24576 B, `.ses` 51 B. Its first upload attempt came about 10 s after start, during the job.

In the long-lived worker the process outlives the job, so the attempt and its retries happen even for short clips. The reviewer saw the database held open (`S1-rev-8-children.log` line 6); it stays open for the worker's life. Expect one `ProcessInfo` report per worker process (per job in helper mode), not per voice-filter call.

**Not run:** the HTTP path end to end (start `python -m ao_worker`, POST a job). I ran the same handler in-process instead.

## What I could not establish

- What exactly the one networked upload carried (encrypted), and whether it reached Microsoft or this container's network layer.
- Anything about the macOS arm64 or PyInstaller binary: file locations on macOS, whether it honours `XDG_CACHE_HOME` and `ORT_DISABLE_TELEMETRY`. Also whether onnxruntime 1.23.2 (the Intel-Mac pin) has this telemetry.
- Whether a later process uploads events left queued in the database by an earlier offline run. The SDK's offline storage is built for that; I did not test it, to avoid sending more.

## Side observation

The machine's real `/root/.cache/Microsoft/DeveloperTools/.onnxruntime/` exists, created 27 Oct. While I worked it was held open by another agent's `.venv/bin/python -m pytest` (pid 3261). That process had this container's proxy variables, so other agents' test runs here have probably been uploading this report through the proxy.

## Options for the app

1. **Set `ORT_DISABLE_TELEMETRY=1` (forced, not `setdefault`) at the top of `packaging/entry.py` and in `ao_worker/__init__.py`.** Optionally also add it in the app's worker spawn env.
   - **Cost:** a few lines, plus one test. The test starts a fresh process with empty HOME, XDG_CACHE_HOME and TMPDIR, imports onnxruntime, and asserts that no `Microsoft` folder and no `.ses` appear; that is the observable proof.
   - Runs B, D and T2 show this stops both the files and the network attempt on Linux.
   - **Must be confirmed on the Mac build** (see 4).
2. **Make the packaged smoke test prove it on each Mac build.** Run `ao-worker --self-check` with fresh empty HOME, XDG_CACHE_HOME and TMPDIR, and check that nothing appears under them and nothing under `~/Library/Caches/Microsoft`.
   - **Cost:** a small addition to `smoke_test.py`.
   - It is the only way to learn the macOS facts this probe could not. Do it with option 1 in place, so that the check itself sends nothing.
   - The Intel-Mac 1.23.2 bundle needs the same check.
3. **Containment** (per-job `XDG_CACHE_HOME`/`TMPDIR` that is deleted afterwards), as extra protection only.
   - **Cost:** small.
   - It does **not** stop the network upload. On macOS its effect is unknown.
4. **Build onnxruntime from source with `--no_telemetry`** (Privacy.md), for the Mac pin sets.
   - **Cost:** a native build of onnxruntime per architecture, kept up to date by us.
   - It is the strongest guarantee, because no telemetry code is shipped at all.
5. **Drop onnxruntime:** turn the Silero VAD off or replace it.
   - **Cost:** transcription quality and behaviour change (hallucination on silence). Larger work.

My recommendation is 1 and 2 now, with 4 considered if the owner wants no telemetry code shipped at all.
