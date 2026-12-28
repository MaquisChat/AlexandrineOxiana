# Media worker (`ao_worker`)

A local Python service that does the media work the TypeScript side cannot: transcription
(faster-whisper) with hallucination flags, capture downloads (yt-dlp, gallery-dl), image and video
viewing proxies, and PDF OCR (ocrmypdf). The app starts it, talks to it over HTTP on
`127.0.0.1`, and owns all persistence: jobs live in memory only, and a restarted worker starts
empty (the Node side resubmits pending jobs from the index's `jobs` table).

The Node client is `packages/library/src/worker-client.ts` (`startWorker`, `WorkerClient`).

## Setup

Needs Python 3.12+. The optional tools (ffmpeg/ffprobe for video proxies, tesseract for OCR,
yt-dlp with deno and gallery-dl for capture, the speech models) are installed by the first-use
tools dialogue (`GET /tools`, below) or found on the system's PATH (on a Mac also where Homebrew
puts them, `/opt/homebrew/bin` and `/usr/local/bin`, which an app opened from the Finder has not on its PATH); in development and CI they
come from the system (`tesseract-ocr ghostscript ffmpeg` from apt). Audio decoding for
transcription uses the bundled PyAV, not ffmpeg.

```sh
pnpm setup:py          # creates services/media-worker/.venv and installs the worker + test deps
pnpm fetch-fixtures    # downloads the pinned third-party test fixtures (needs network)
pnpm test:py           # runs pytest inside services/media-worker with that venv
```

`pnpm setup:py` uses `$PYTHON` if set, otherwise `python3.13`, `python3.12` or `python3`.
`pnpm test:py` skips with a message (exit 0) when the venv does not exist yet, and passes extra
arguments to pytest (`pnpm test:py -m "not slow"` skips the transcription tests, which download
the `tiny` model on first run into `$AO_MODELS_DIR` or `~/.cache/ao-worker-test-models`). Tests
that need a downloaded fixture skip with the reason when it is missing; the OCR tests skip with
the reason when `tesseract` or `gs` is missing. With `CI=true`, a missing venv makes `pnpm test:py`
fail and a fixture that cannot be fetched makes `pnpm fetch-fixtures` fail; CI installs
`tesseract-ocr ghostscript ffmpeg`, runs `pnpm setup:py` and `pnpm fetch-fixtures`, then `pnpm test:py`
(`.github/workflows/ci.yml`).

## Running

```sh
{ printf '%s\n' "$TOKEN"; cat; } | AO_WORKER_PORT=0 .venv/bin/python -m ao_worker
# prints: AO_WORKER_READY port=<n>
```

| Variable | Meaning |
| --- | --- |
| `AO_WORKER_PORT` | port on 127.0.0.1 (`0` = any free port; the chosen one is printed) |
| `AO_MODELS_DIR` | faster-whisper models (Hugging Face cache layout), installed by `POST /tools/speech-<size>/install`. A model there is loaded with no network contact; an absent one fails the job with `TOOL_NOT_INSTALLED` (tool `speech-<size>`) and is never downloaded on the fly |
| `AO_TOOLS_DIR` | the optional tools the worker installs: `yt-dlp` (ADR 0009), `deno/`, `ffmpeg/`, `gallery-dl/`, `tessdata/` |
| `AO_YTDLP_BIN` / `AO_GALLERYDL_BIN` | use this executable instead |
| `AO_WORKER_LOG_LEVEL` | default `INFO`; logs go to stderr |

The access token arrives on **standard input**, as one line (R98, R155): 32–512 characters from
`A–Z a–z 0–9 . _ ~ + / = -`; every request needs `Authorization: Bearer <token>`. The worker refuses
to start if `AO_WORKER_TOKEN` is in its environment, if it is given any argument, if standard input
is a terminal, or if no line arrives within 10 seconds. After the line, standard input stays open:
its **end** stops the worker cleanly (the service that started it is gone), so a crashed or killed
parent leaves no stray worker. SIGTERM does the same: it cancels all jobs (killing their process
groups) and exits.

`startWorker` passes the worker only an allowlisted environment (PATH, HOME, locale, temp, proxy and
CA-bundle variables, `XDG_*`, `AO_*`, Windows system folders); the worker passes child tools
(yt-dlp, gallery-dl, ffmpeg, ocrmypdf) the same kind of allowlist, never the token. Each job gets a
private scratch folder `<dirname(output)>/.work-<job id>` (0700) that its child tools use as
`TMPDIR`/`TEMP`/`TMP`, so temporary copies of (possibly decrypted) inputs never reach the system
temp folder; it is removed when the job ends, including after a cancel.

### One transcription in a process of its own (`--one-job`)

`python -m ao_worker.one_job` (packaged: `ao-worker --one-job`, exactly that one argument) runs ONE
transcription and exits (FR-828 point 4): the engine can end it at once with SIGKILL, for example when a
project is locked. Nothing in the app starts it yet. Its line protocol, one JSON object per line, ASCII:

- **Standard input:** one request line of at most 1 MiB,
  `{"type":"audio.transcribe","input":<abs path>,"output":<abs path>,"params":{...},"parent":<pid of the starter>}`,
  checked as `POST /jobs` checks a job (other job types are refused). Standard input then stays open: it is
  the **life line**. Its end ends the process with exit code 70, at once whatever it is doing, unless it
  has begun to write its last frame (see below); an end before a whole line arrived ends it with 70 too.
  The process is gone at most about one second after its standard input ended, whatever the reader of its
  standard output does. On Linux the process also dies with its parent (`PR_SET_PDEATHSIG`) and exits 70
  if `parent` is not its parent any more.
- **Standard output:** `{"event":"accepted","pid":<its own process id>}` (the engine and the smoke test
  compare it with the process they started, so a launcher that ran the helper in a child would show),
  `{"event":"progress","value":v}` once per whole percent, then exactly one
  `{"event":"done","result":{output, meta, texts?}}` or `{"event":"failed","error":{code, message}}`, and
  exit 0. Once that last frame is written whole and flushed, the exit code is 0 whatever happens to
  standard input afterwards. When standard input ends before the process has begun to write the last
  frame, the exit code is 70 and no last frame follows. When it ends while the last frame is being
  written, the process finishes the frame if the reader takes it within one second (the whole frame, exit
  code 0), and otherwise ends with 70 and the frame may be cut. Exit code 70 also means that the reader of
  standard output went away. A caller therefore trusts a `done` frame only together with exit code 0.
  A request it will not run gets one
  `{"event":"refused","error":{"code":"INVALID_REQUEST","message"}}` and exit 2 (also when
  `AO_WORKER_TOKEN` is in its environment: it takes no token). Anything a library prints goes to standard
  error, never between the frames.
- **Standard error:** logs, with codes and counts only.

The caller's side of the protocol:

- it reads the helper's standard output to its end, or kills the helper;
- it never hands that pipe to another process;
- it keeps the helper's standard input open for as long as it wants the result.

It sets no core files (on Linux it is also not dumpable: `PR_SET_DUMPABLE` 0), starts no child process and
has no scratch folder. Not dumpable also means, on Linux, that another process of the same (non-root) user
can no longer list the helper's open files or read its environment (`/proc/<pid>/fd`, `environ`, `maps`,
`exe`, `cwd`; `lsof` silently leaves the helper out), so "nobody holds this file" cannot be proved that way.
With `returnText` the helper itself writes no file of the job, and the library the voice filter uses
(onnxruntime) writes none either and sends nothing: its usage reporting is switched off (see "What the
worker's libraries would do by themselves").

## API

All bodies are JSON. Errors are `{ error: { code, message, detail? } }`; a missing or wrong token
is `401 UNAUTHORIZED`, an invalid request `400 INVALID_REQUEST`.

- `GET /health` → `{ ok: true, versions: { python, faster_whisper, yt_dlp, gallery_dl, pillow, pillow_heif, rawpy, ffmpeg, ocrmypdf, tesseract } }` (missing tools are `null`; health never downloads anything).
- `POST /jobs` `{ type, input, output, params }` → `202 { id }`. `input` is an absolute path (a URL for `capture.download`), `output` an absolute path.
- `GET /jobs/{id}` → `{ id, type, status: queued|running|done|failed|cancelled, progress: 0..1, result?: { output, meta }, error? }`. A finished media job is kept, result included, and answers every request the same, until one cancel reaches the worker (an answer lost on its way can be asked for again); after that cancel it is forgotten once this has returned its state, and later requests get 404. A job cancelled while it was queued or ran, and a finished tool job, are forgotten once this has returned their terminal state. Every finished job is forgotten 10 minutes after it ended, at the next request.
- `POST /jobs/{id}/cancel` → `202` with the job. A queued job is cancelled at once; a running job's child processes are killed as a process group (SIGTERM, SIGKILL after 3 s). A cancel of a finished media job is the caller's "I have it" (or "I no longer want it"): the worker drops the job's result, input, output and parameters and answers without them (`cancelled` for a job that was `done`, `failed` with its error for a failed one). A cancel of a finished tool job returns it unchanged.
- `POST /tools/update` → `{ ytDlp: { old, new, managed }, galleryDl: { version, pinned: true } }`. Runs `yt-dlp --update-to stable` on the managed binary only; a binary from `AO_YTDLP_BIN` or PATH is reported, not touched. Failure: `502 { error: { code: TOOL_UPDATE_FAILED | TOOL_DOWNLOAD_FAILED | TOOL_CHECKSUM_MISMATCH, message, tool } }`.
- `GET /tools` → `{ platform, tools: [{ id, group, name, purpose, without, version, downloadSize, remainingSize, sizeApproximate, installed, usable, managed, updateAvailable, available, unavailableReason?, notice?, components: [...] }] }`: the optional tools (`speech-tiny|small|medium|large-v3`, `video-downloader` = yt-dlp + deno, `image-downloader` = gallery-dl, `ffmpeg`, `ocr` = tesseract + English data). Quick local checks only; no network.
- `POST /tools/{id}/install|update|remove` → `202 { id }`: a job (`tool.install` …) polled and cancelled like any other. Pins, verification and the atomic install are described in `ao_worker/tools.py` and ADR 0009. Its result: `{ tool, action, installed, updated, skipped }` or `{ tool, action, removed }`; its error carries `tool`.

A job whose optional tool is missing fails with `TOOL_NOT_INSTALLED` and `error.tool` naming it
(`video-downloader`, `image-downloader`, `ffmpeg`, `ocr`, `speech-<size>`).

At most 2 jobs run at once; more are queued. A transcription counts as one job and uses every CPU core. Tool installs (`tool.*`) run in a lane of their own, one at a time, so a large download never holds up the media jobs. Every tool download has a stall limit (no byte for 30 s), a deadline scaled to its size, and ends within about a second of a cancel.

### Job types

| Type | Params (defaults) | Output | `meta` |
| --- | --- | --- | --- |
| `audio.transcribe` | `model: large-v3\|medium\|small\|tiny` (`medium`), `language: 'auto'\|one of faster-whisper's codes`, `multilingual` (true), `vad` (true), `computeType: int8\|float16` (`int8`), `wordTimestamps` (true), `returnText` (false) | dir with `transcript.vtt`, `segments.json`; with `returnText`, nothing is written and the result carries `texts: { "segments.json", "transcript.vtt" }` (the two files' texts; the app asks for it in an encrypted project and seals them from memory) | `{ model, detectedLanguages, durationSec, flaggedCount }` |
| `capture.download` | `tool: yt-dlp\|gallery-dl`, `cookiesFromBrowser?`, `archiveFile?`, `flatList?` (only the list: yt-dlp `--flat-playlist`; gallery-dl without `--sleep`), `maxItems?`, `dateAfter?`/`dateBefore?` (`YYYYMMDD`), `metadataOnly?`, `quality?: best\|1080p\|720p` (yt-dlp `-f`), `includeComments?` (yt-dlp `--write-comments`, moved to `<id>.comments.json`; comments that a site sends unasked are not kept; for Instagram `comment_count` in the info JSON stays Instagram's own number, not the number fetched; gallery-dl: ignored, `commentsUnsupported: true`) | dir | `{ files, infoJson, comments, commentsUnsupported?, signInNotUsed?, tool, toolVersion, partial, errorCode?, errorDetail? }` (an enumeration — `flatList`/`metadataOnly` — cut short after writing metadata is `partial`, not failed, except on a full disk; a yt-dlp list only when at least one post came. A list that yt-dlp calls whole but warns about is `partial` too, with `EXTRACTOR_ERROR`; `signInNotUsed: true`: the browser's sign-in was asked for and the tool said that it did not use it) |
| `image.proxy` | `maxEdge` (2560), `quality` (85), `location: keep\|coarsen\|strip` (`keep`) | JPEG file | `{ width, height, sourceFormat, location }` |
| `video.proxy` | `maxHeight` (1080), `crf` (23), `location` (`keep`) | MP4 file | `{ durationSec, width, height, location }` |
| `pdf.ocr` | `languages` (`['eng']`) | PDF file, plus `<output>.txt` (the text of the scanned parts; typed pages may be left out, without ocrmypdf's remarks about them) | `{ sidecarText, pages }` |

The sound is read by the worker's own loop (`sound.py`, FR-1051), packet by packet to the end of the file: damaged packets
are passed over, and where the time stamps show that time is missing, silence stands in its place, so the times are those
of the recording. MP3 and raw AAC, AC-3 and DTS files hold no time stamps: there only a damaged packet that is still found
as one keeps its time, and what follows a larger damaged stretch comes earlier by the stretch's length. Files joined end to
end (`cat`) are read on where the form is a stream of packets (MP3, AAC, Ogg, and FLAC files of one rate and number of
channels); of joined M4A or WAV files only the first is read, and of joined WebM or Matroska files the first two. In joined MP3 files a
cover picture in an APE tag, or empty bytes after an ID3 tag, can move what follows some seconds later. Channels
that cancel each other when mixed are read apart, and the louder one is taken. `durationSec` is the length read; when it is
much less than the file states, both go to the log.
A recording longer than 25 minutes goes to the speech library in pieces of 20 to 25 minutes, cut at silences, because the
library needs about 3.3 GB of memory for each hour that it is given at once.

`segments.json` is `Array<{ start, end, text, lang, avgLogprob, noSpeechProb, compressionRatio, flags, words? }>`.
Language is detected per 30 s window of VAD speech (faster-whisper's `multilingual` mode decodes
each window in its own language). Speech of 2 seconds or more (pauses of 0.3
seconds not counted) that got no line is read once more on its own, and its lines carry the
language found in it (or the one named in `language`). A line
is split where two of its words lie more than 3 seconds apart. `flags` (see `hallucination.py`): `low-confidence`
(avgLogprob < -1.0), `no-speech` (noSpeechProb > 0.6 with text, and < 50 % overlap
with Silero VAD speech), `repetition` (compression ratio
> 2.4, or the same text in ≥ 3 consecutive segments), `outside-speech` (< 20 % overlap with
Silero VAD speech), `known-phrase` (a stock phrase from `ao_worker/known_phrases.txt`, only when
also `no-speech` or `outside-speech`). Flagged segments also carry a `NOTE flags:` line in the VTT.

Capture errors map to `LOGIN_REQUIRED`, `RATE_LIMITED`, `NOT_FOUND_OR_REMOVED`, `GEO_BLOCKED`,
`PRIVATE` or `EXTRACTOR_ERROR` with the tool's stderr tail (redacted) in `detail`. A run that
fails after downloading some media is `done` with `partial: true` and the code in `errorCode`.

Image proxies keep the source's ICC profile. Capture metadata (time, device) of RAW files comes
from Pillow reading them as TIFF, which works for CR2, NEF and most DNG; **ARW, CR3, RAF, ORF, RW2,
PEF and some DNG proxies carry no capture metadata** (Pillow cannot open them, and rawpy exposes
none). Pictures of up to 300 million points (a WebP: 180 million) are opened, those above 50 million one at a time (both rules
do not look at camera RAW files); larger ones, and files
that were cut off, are `UNSUPPORTED_INPUT`. So are most damaged ones; a few damaged HEIC and AVIF files, whose reader
fails in another way, end as `INTERNAL`. Grey pictures of 16 bits are scaled to 8; those with floating-point,
signed or 32-bit values go from their smallest to their largest value.

Location: `coarsen` rounds GPS to one decimal (≈ city level) and drops altitude and the other GPS
fields (a place with any part missing or unreadable is dropped whole); `strip` removes them. Video `strip`/`coarsen` drop all container metadata and rewrite
only creation time and device make/model (and, for `coarsen`, the rounded ISO 6709 location; the
MP4 muxer writes it with four decimals, e.g. `+40.7000-074.0000/`).

## Privacy rules

- Logs never contain user file paths, cookie options, or URLs with query strings, credentials or
  fragments (`download.strip_url`); error details are redacted the same way and show the home
  folder as `~`.
- Responses contain no absolute paths except under the caller's own `output`.

## What the worker's libraries would do by themselves

The voice filter of faster-whisper runs on onnxruntime, whose usage reporting ("telemetry") is on by
default (FR-872). At its first import it writes a device id and a small database under
`<cache>/Microsoft/DeveloperTools/.onnxruntime/` and a session file `.ses` in the temp folder, and about
9 seconds later it tries to send a report to `mobile.events.data.microsoft.com` (the Linux library
through `HTTPS_PROXY` when set; what the Mac library obeys is not known). The report holds no word of the user's material, but the full path of the program, the
system, the processor and that device id.

`ORT_DISABLE_TELEMETRY=1` in the process's environment BEFORE the first `import onnxruntime` stops all
of it (no file, no connection); set later it does nothing, the library's own
`disable_telemetry_events()` does nothing, and `0` leaves it on. So the worker forces it to `1` (an
assignment, never `setdefault`) before any other import in two files: `ao_worker/__init__.py` (for
`python -m ao_worker`, `python -m ao_worker.one_job` and the tests) and `packaging/entry.py` (the
packaged program in every mode: the worker, `--one-job`, `--self-check`, the `-m` children). The app
also puts `ORT_DISABLE_TELEMETRY=1` into every worker's environment (`workerEnv()` in
`packages/library/src/worker-client.ts`), and the worker puts it into the environment of every tool it
starts (`jobs.child_env()`).

`tests/test_no_telemetry.py` proves it with fresh, empty HOME, XDG_CACHE_HOME and TMPDIR and every proxy
variable at a local listener: no file after `import ao_worker` and the voice filter (with the variable
absent, `0` or `false`), after `--self-check`, after a one-job request and after a transcription in the
long-lived worker (`python -m ao_worker`); no connection in the 20 s after the voice filter is built; a
control (onnxruntime alone, ending itself within 3 s of its start through a watchdog started before its
import, long before its first sending attempt) that DOES write its files; the switch's place and form in
both files; and the version.

The packaged smoke test checks the same on every build, the Mac ones included (see "Smoke test"
below and its `telemetry:` line); only a Mac build run shows what the Mac program does.

**At every change of onnxruntime's version, read its `Privacy.md` and run these again.**

## Packaging

The desktop app ships the worker as a self-contained folder built with PyInstaller (one folder,
one build per platform and architecture; no universal2 build, ADR 0014). The user's machine needs
no Python.

```sh
node apps/desktop/scripts/build-sidecars.mjs           # build for this machine
node apps/desktop/scripts/build-sidecars.mjs --smoke   # build, then run the smoke test
node apps/desktop/scripts/build-sidecars.mjs --skip-build --smoke
node apps/desktop/scripts/build-sidecars.mjs --resolve-for macos-x86_64   # check a pin set, no build
```

It needs Python 3.12+ (`$PYTHON`, else `python3.13`/`python3.12`/`python3`) and PyPI. It makes a
build venv per pin set under `apps/desktop/.build/` and writes
`apps/desktop/sidecars/ao-worker-<target triple>/` (both git-ignored): the executable `ao-worker`,
its `_internal/` folder and `sidecar-manifest.json` (worker and Python version, platform,
architecture, pin set, and every bundled package with its version, licence and licence files).
PyInstaller is a build-time dependency only (the `packaging` extra). The spec, the frozen entry
point and the smoke test are in `packaging/`; the spec says, for each hidden import and data
file, what broke without it.

**Inside:** the worker and its Python dependencies (with `requests`, which the downloaded gallery-dl
uses). **Not inside** (R126, Task 48a): ffmpeg, ffprobe, tesseract, ghostscript, yt-dlp, deno,
gallery-dl (GPL-2.0-only) and the speech models. The packaged worker finds them the same way as
from source: the copies it installed in `AO_TOOLS_DIR` / `AO_MODELS_DIR` first, else ffmpeg,
ffprobe, tesseract and deno on `PATH`, yt-dlp through `AO_YTDLP_BIN`. It starts and answers
`/health` and `/tools` with none of them present. The downloaded gallery-dl runs as
`ao-worker -m gallery_dl` with `AO_GALLERYDL_LIB` naming its folder; the smoke test checks that
with `--gallery-dl-wheel <the pinned wheel>`.

**Live check (R133, opt-in, never in CI):**
`.venv/bin/python scripts/live_check.py --network` installs the video downloader into a
temporary folder as the tools dialogue does and reads one public video's metadata with the real
yt-dlp and the arguments a capture uses (`--js-runtimes deno:<path>` included). Exit 0 passed,
1 drift or failure, 3 inconclusive (the site refused this computer).

**How the shell starts it:** exactly like the source worker, with the executable as the whole
command: `AO_WORKER_BIN=<folder>/ao-worker` for `startWorker`, which writes the token as one line on its
standard input (kept open for the worker's life), passes `AO_WORKER_PORT=0` in the environment and
reads `AO_WORKER_READY port=<n>` from stdout. SIGTERM ends it (exit 0) and its job processes. The
executable also runs `ao-worker -m ocrmypdf …` and `ao-worker -m gallery_dl …`, because the worker
starts those as `sys.executable -m`, `ao-worker --self-check`, and `ao-worker --one-job` (one
transcription in a process of its own, above); it refuses anything else.

**Pin sets (R133, FR-730):** the default pins in `pyproject.toml` (direct dependencies only; what
they bring with them takes the newest version of the day), the Apple-silicon set in
`packaging/constraints-macos-arm64.txt` (every package of the bundle at an exact version), and the
Intel-Mac set in `packaging/constraints-macos-x86_64.txt` (older onnxruntime, pikepdf, ocrmypdf,
rawpy and cryptography, which no longer publish Intel-Mac wheels). On each Mac the build script
uses that Mac's set by default (`--constraints none` to override); `--constraints <file>` selects
one elsewhere. A package named in the Intel file is pinned by it even where `pyproject.toml` pins
it directly. The Apple-silicon file is complete: `pyproject.toml`'s direct pins stay in force (a
direct pin that differs from its line stops pip), and after the build `manifest.py --pins-complete`
fails it when a package in the bundle is not named in the file or has another version there. Every
dependency must be a wheel. `--resolve-for macos-arm64` (or `macos-x86_64`) checks on any machine
that a pin set resolves to wheels for that Mac. Linux builds (CI's `worker-bundle` job,
`pnpm setup:py`) use the default pins.

**Changing a pin** (Apple Silicon; a deliberate act, never a side effect of a rebuild):

1. Edit `packaging/constraints-macos-arm64.txt`: change the package's version (for a direct
   dependency, change it in `pyproject.toml` too, to the same version); add a line for a package
   a new version brings with it, remove the line of one no longer in the bundle.
2. Check on any machine that the set still resolves to wheels for the Mac:
   `node apps/desktop/scripts/build-sidecars.mjs --resolve-for macos-arm64`.
3. Run the Mac build. A changed file makes a new build venv. The log's `pin set: macos-arm64` line
   names the file, and the `constraints check:` line says every package of the bundle is pinned
   by it; a package the file misses, or another version, fails the build and names it. A
   `constraints note:` line names the packages the file pins and the bundle no longer holds (not a
   failure): remove their lines. A file that names one package twice is refused.
4. The build's `sidecar-manifest.json` (the artefact `worker-bundle-report-macos-apple-silicon`)
   shows the result: each package with its version, and `constraints` with the file's SHA-256.

**Smoke test** (`packaging/smoke_test.py`, run with `--smoke`): from a temporary folder with a
clean environment (no venv, no `PYTHONPATH`/`PYTHONHOME`) it checks the self-check, the ready
line, `/health`, and clear failures for OCR, video proxies and transcription with no tools or
models (on a Mac with Homebrew's ffmpeg or tesseract, that the worker finds them without PATH); then, with this machine's ffmpeg, ffprobe and tesseract linked into `$AO_TOOLS_DIR/bin`
and the `tiny` model in `AO_MODELS_DIR`, the outputs themselves, checked independently of what
the worker reports: HEIC and DNG proxies decoded with Pillow (JPEG, 1024 px, EXIF rotation
applied, not blank), the video proxy probed and fully decoded with the supplied ffprobe/ffmpeg
(MP4, H.264/AAC, 240 lines, the input's duration), a three-page OCR, and a transcript containing
at least two of "curiosity", "beside", "moment" with a timed segment. SIGTERM must leave no
process behind. Beside that worker, `ao-worker --one-job` must transcribe the clip (`accepted`, progress,
one `done`), name in `accepted` the pid that was started (in every check, on every system: a launcher that
runs the helper in a child process fails), end within 2 s of a SIGKILL on a clip of ten minutes made from
the clip repeated (1 s after the start, while starting; right after the first progress frame of the
recognition; 3 s after that frame in a new run, still recognising: these two fail when the recognition does
not begin within 120 s or the helper ends by itself first), be gone within 3 s of its parent's SIGKILL,
and leave the worker answering `/health`; a helper that ends without its last frame fails at once. One
line starting `one-job:` gives the measured numbers (`n/a` for anything not measured), and the CI run
summaries repeat it. Every proxy variable points at a local sentinel that refuses and records
requests: none may be made while starting, answering `/health`, or transcribing with the model on
disk, and no record is thrown away: any request during a worker's whole life fails the run (the
worker never downloads a speech model by itself: a missing model is `TOOL_NOT_INSTALLED`). For the voice filter's library
(FR-872, "What the worker's libraries would do by themselves"): run 2's worker lives at least 25 s
after its first transcription was submitted with no request in that time (the seconds really watched
are reported; fewer than 25 fail); the self-check runs with the proxy variables at a sentinel, and any
request during its life fails; none of the library's files may be under the program's HOME and TMPDIR
after the self-check, each worker and the one-job checks (each with a HOME and TMPDIR of its own), nor
new or changed in the real user's `~/Library/Caches`, `~/.cache` or `~/Library/Application Support`
(`Microsoft/DeveloperTools/.onnxruntime`) or as `.ses` in the temp folder and `/tmp`.
`--telemetry-control` (CI passes it, through `build-sidecars.mjs --telemetry-control`) first runs
onnxruntime alone without the switch, before the program, its life bounded by its own watchdog (gone
within 3 s of its start), and looks where it wrote: its fresh HOME and TMPDIR, the listed places, and
every file named `deviceid`, `onnxruntime.db` or `.ses` that is new or changed under the real
`~/Library/Caches`, `~/Library/Application Support`, `~/.cache`, the temp folders and `/tmp`; the
program's file checks then also look at exactly those places. Before it, the library is loaded once WITH
the switch in a folder of its own (so that a cold disk does not count against the control's bound); that
load must leave no file in its folder and make no request, else the run fails, so it also shows the
switch at work in the build's own Python. The run fails when the control is not in
time, when the listed places changed before it (something else writes there; nothing of it is
removed), or when it saw no file or could not load onnxruntime. On a system where the library does not
obey HOME or TMPDIR, the control leaves the library's small files there: the run reports them (a line
starting `telemetry control left outside its own folders:`) and never deletes them, because `deviceid`
is shared with other programs. The smoke test does not poll the
program's sockets: the files are the fingerprint of the library's reporting having started, so once the
control has shown that the library writes them on a system when its reporting is on, "no such file with
the switch" proves that the reporting never started there. The network checks are the second line and,
outside Linux, see only requests that go through the proxy variables. One line starting `telemetry:` sums it up, and the CI run summaries repeat it. The only download is the `tiny` model, once, before any worker starts (kept in
`~/.cache/ao-worker-smoke-models` or `$AO_SMOKE_MODELS_DIR`; `--no-model-download` skips it). A
missing fixture, model or tool **fails** the run; `--allow-missing model,clip,dng,ffmpeg,tesseract`
turns the named absences into reported skips, for local experiments only (CI and the commands
above do not use it). CI runs the smoke test on `main` and on manual runs.

**Licences:** the build writes `licenses/` next to the executable: each bundled package's own
licence files (`packages/<name>/`), the build Python's licence, the GNU GPL-2.0, GPL-3.0, LGPL-2.1
and LGPL-3.0 texts (`gnu/`, copied from `packaging/licenses/`), and `README.txt`, a table of every
native library in the bundle with the package that carries it and its licence *as stated* by
that wheel's files, by the library itself (FFmpeg) or "unknown". The same facts are in
`sidecar-manifest.json` (`packages[].binaryWheelStatement`,
`packages[].copyleftIncludingNativeLibraries`, `nativeLibraries`). Facts only, no legal
assessment. The manifest must match the bundle exactly: every `*.dist-info` folder and every
native library in `_internal/` must be listed, and everything listed must be there. Writing the
manifest fails the build otherwise, and `--smoke` checks it again
(`manifest.py --bundle <folder> --out <folder>/sidecar-manifest.json --check`). The package list
follows the extras a requirement asks for (ocrmypdf needs `pikepdf[pdfa]`, which brings
jsonschema and referencing). Unit tests: `services/media-worker/tests/test_packaging_manifest.py`.

**Symbolic links (for the Mac build):** PyInstaller links every shared library that a wheel keeps
in `<package>.libs/` (or `.dylibs/` on macOS) into the top of `_internal/` (64 links in the Linux
build); its macOS library-path rewriting expects them there. `--skip-build --list-symlinks` lists
them. PyInstaller has no spec or command-line option to turn them off; a hook can suppress them
for matching paths (`bindepend_symlink_suppression` in a hook, or
`hook_api.add_bindepend_symlink_suppression_pattern()`). Untested on macOS, where suppressing them
may break library loading; signing and copying them into the app is for Tasks 37f/37g.

**Speech models:** a model already in `AO_MODELS_DIR` is loaded from disk with no network
contact. Only an absent model is downloaded (logged); a failed download is `MODEL_UNAVAILABLE`.
