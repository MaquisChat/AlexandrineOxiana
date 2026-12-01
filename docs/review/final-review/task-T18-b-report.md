# Round 18, batch B — report (FR-773, FR-777)

Worktree `.claude/worktrees/kg-2`, branch `t18-b-cases`, from build 17 (765e02b). Three commits, not pushed:
- `5504621` test: one shared file of download error cases for the worker and the stand-in (FR-773)
- `26d7560` fix(ci): the Mac build reads Xcode's whole version text before taking its first line (FR-777)
- `85d6ab5` fix(library): the stand-in worker splits the downloader's text into lines as the worker does (FR-773, R705)

## FR-773 — one shared file of download error cases

**Found.** The two tables are, today, the same text: `services/media-worker/ao_worker/download.py:85-104` (`_ERROR_PATTERNS`) and `packages/library/src/capture/testing.ts:43-56` (`ERROR_PATTERNS`), with the same HTTP-answer guard (`download.py:145-150`, `testing.ts:62-67`). All 86 shared cases get the same code on both sides. No table was changed.

**Built.**
- `services/media-worker/tests/fixtures/download-error-cases.json` — 86 cases `{stderr, code, why}` (95 after R705, below) (the folder the worker's other test data uses, beside `fixtures/bin`). It holds every case of the existing `test_map_error`, `test_map_error_gallery_dl_http_answers_and_fragments` and the two single cases; one case for every alternative of every pattern of all eight table codes; the ordering traps (private video + "Sign in" / + "--cookies … authentication" → PRIVATE; a private post "could not be found" → PRIVATE; geo blocked + "unavailable" → GEO_BLOCKED; HTTP 503 "Service Unavailable" and "Video unavailable … try again later" → RATE_LIMITED; "Authentication timed out" → LOGIN_REQUIRED; a full disk + "Connection reset" → DISK_FULL; "fragment 3 not found" → NETWORK_LOST; "ffmpeg not found … --ffmpeg-location" → TOOL_NOT_INSTALLED); the rulings' cases (HTTP 404 / 403 / 429 / 5xx never a lost connection, also with "timed out" or "Connection reset" in the text, R670/R671; a lost connection without an HTTP answer is NETWORK_LOST; a gallery-dl and a yt-dlp warning about a timeout before the error line is not the failure, R671 I1); and texts that fall through to EXTRACTOR_ERROR (an unsupported link, "could not be found", HTTP 403, no ERROR line and no pattern).
- `services/media-worker/tests/test_download_error_cases.py` — every case through the worker's own `map_error` (parametrised, ids = `why`); each case well formed with a code in `ERROR_CODES`; every code of `_ERROR_PATTERNS` plus `EXTRACTOR_ERROR` has a case.
- `packages/library/src/capture/download-error-cases.test.ts` — reads the same file by a path relative to the repository (`new URL("../../../../services/media-worker/tests/fixtures/download-error-cases.json", import.meta.url)`, as `import/test-switches-callers.test.ts` reaches the repository root); every case through the stand-in's `mapError`; every code of the stand-in's table plus `EXTRACTOR_ERROR` has a case.
- `packages/library/src/capture/testing.ts:43` — `ERROR_PATTERNS` is now exported (for the coverage check) with a one-line comment naming the shared file. Nothing it does changed.

**Failed first:** both test files failed with the file missing (ENOENT); with the DISK_FULL cases left out, both coverage tests failed naming `DISK_FULL` (Python `assert {'DISK_FULL'} == set()`, TypeScript `expected [ 'DISK_FULL' ] to deeply equal []`); a mutation of the stand-in (the HTTP-answer guard removed) failed the TypeScript case test. Restored, all pass.

**Bundle:** the worker's bundle takes only the `ao_worker` package's data (`packaging/ao-worker.spec:39`, `collect_data_files("ao_worker")`; `pyproject.toml` packages = `["ao_worker"]`); the new file is under `tests/`, outside it. `test_packaging_manifest.py` passes.

## N1 as ruled (R705) — commit 85d6ab5
- `packages/library/src/capture/testing.ts:58-65`: new `downloaderLines()` splits at `\r\n`, a lone `\r` and `\n`, with a comment that Python also splits at `\v`, `\f`, `\x1c`-`\x1e`, `\x85`, `\u2028`, `\u2029`, and that these are not expected in a downloader's text. Used by `mapError` (`:69`) and also by `platformReason` (`:185`), which split the same way and differed the same way (the worker's `platform_reason` uses `splitlines()` too, `download.py:177`).
- The shared file now has 95 cases: nine new ones, with a lone `\r` and with `\r\n`: the N1 case (warning about a lost connection, then an error line → EXTRACTOR_ERROR); a lost connection after `\r` progress lines and a warning carrying HTTP 503 → NETWORK_LOST (and the same at `\r\n`); an HTTP 404 on its own error line before a "timed out" error line → NOT_FOUND_OR_REMOVED (`\r` and `\r\n`); "unavailable" in a warning before an HTTP 403 error line → EXTRACTOR_ERROR (`\r` and `\r\n`); gallery-dl's retry warning then `[instagram][error] NotFoundError` at `\r` → EXTRACTOR_ERROR; `\r` progress and no ERROR line → whole text, NETWORK_LOST.
- Failed first: the TypeScript case test failed on the stand-in as it was (`expected EXTRACTOR_ERROR`, got `NETWORK_LOST`); run against the old `testing.ts` separately, 4 of the new cases got a different code (the four lone-`\r` cases where a warning held a pattern or an HTTP answer); after the mend, 0. The `\r\n` cases and the HTTP-404-on-its-own-line cases agree on both versions (guards). The Python test passed unchanged (97 = 95 cases + 2).
- `testing.test.ts`: one new test, "the platform's reason is taken from the last error line, lines split at a lone \\r …" (the worker answers "This video is private"; the old stand-in "Video unavailable"); failed first, passes now. No existing test changed.
- Library tests that use the stand-in's classifier (through `startToolWorker`, `mapError` or `platformReason`), each alone at `nice -n 10`: `download-error-cases.test.ts` 3 passed; `testing.test.ts` 7 passed; `link-capture.test.ts` 66 passed; `download-run.test.ts` 36 passed; `profile-capture.test.ts` 64 passed. (`worker-client.test.ts` and `run-journal.test.ts` name `platformReason` only as a field, not the stand-in.)

## FR-777 — Xcode's version without a pipe closed early

**Found.** `.github/workflows/desktop-macos.yml`, step "The pins (apps/desktop/macos/pins.json) and the machine": `Xcode $(xcodebuild -version 2>/dev/null | head -1)`. The workflow sets no `shell:` and no `defaults:`, so GitHub runs the step as `bash -e {0}` (no pipefail).

**Built.** `.github/workflows/desktop-macos.yml:126-130`:
```
xcode=$(xcodebuild -version 2>/dev/null) || xcode=""
xcode=${xcode%%$'\n'*}
echo "macOS …; Xcode ${xcode:-?}"
```
Reasoning: the command substitution reads all of the output until xcodebuild exits, so nothing closes its stdout early; `|| xcode=""` keeps `set -e` (and pipefail, if ever set) from ending the step when xcodebuild is missing (127) or fails; `${xcode%%$'\n'*}` keeps the first line in the shell, no pipe; an empty version prints `Xcode ?`. The log line on the Mac stays as before ("Xcode Xcode 16.4"; the word was doubled before too).

**Test** (`apps/desktop/scripts/build-macos.test.mjs:583`, in "the Mac workflow"): takes the step's own `run:` script from the workflow, asserts no single `|` after `xcodebuild` (`||` is allowed), and RUNS it under `bash -e` and under `bash --noprofile --norc -eo pipefail` with fake `sw_vers` and three `xcodebuild`s: one that prints the real two lines and then 1 MB (more than a pipe holds) with SIGPIPE ignored and leaves a marker when a write fails on a closed pipe; one that fails; none. Each run must exit 0, leave no marker, and end with `Xcode Xcode 16.4` or `Xcode ?`. Failed first on the old line (the pipe assertion; and, with that assertion removed, the behaviour: "-e, xcodebuild works: xcodebuild wrote to a closed pipe").

No researcher-visible sentence is new or changed (the build log's "Xcode ?" when the tool is missing is not a screen).

## Existing tests changed
None. (The new FR-777 test is added to the existing file `build-macos.test.mjs`, with an import of `spawnSync`.)

## NEEDS A RULING
None open. N1 below was ruled by the coordinator (R705: mend the stand-in) and is built; see "N1 as ruled".

**N1 (as first reported) — the two sides split the error text into lines differently.** The worker uses Python's `str.splitlines()` (`download.py:143`, and `:177` in `platform_reason`), which also splits at a lone `\r` (and `\v`, `\f`, `\x1c-\x1e`, `\x85`, ` `, ` `); the stand-in uses `split(/\r?\n/)` (`testing.ts:60`, and `:176` in `platformReason`). Shown: `"WARNING: [youtube] x: Connection reset by peer\rERROR: [youtube] x: Unable to extract data"` — the worker says `EXTRACTOR_ERROR` (only the ERROR line is read), the stand-in `NETWORK_LOST` (one line, which contains ERROR and "Connection reset"). The rulings named (R670-R675) settle the patterns and the HTTP guard, not the line splitting, so I changed nothing and left this case OUT of the shared file (it would fail the TypeScript test). Options: (a) mend the stand-in to split as `splitlines()` does (one regex, `/\r\n|[\n\r\v\f\x1c-\x1e\x85  ]/`, in both `mapError` and `platformReason`) and add the case; (b) leave it (yt-dlp runs with `--newline`, so a lone `\r` is rare). Recommendation: (a), small and it makes "mirrors the worker" true.

## Found, not expected by the brief
- Further theoretical differences between Python `re` and JavaScript regexes without the `u` flag, not material for real downloader text and not in the file: `\b` and `\d` are Unicode-aware in Python and ASCII in JavaScript; `re.I` folds a few non-ASCII letters (long s, Kelvin sign) that `/i` does not.

## Runs (last line of each)
- `pytest tests/test_download_error_cases.py -q`: 88 passed; after R705, 97 passed
- `pytest tests/test_download.py -q`: 109 passed
- `pytest tests/test_packaging_manifest.py -q`: 31 passed
- `vitest run src/capture/download-error-cases.test.ts` (@ao/library): Tests 3 passed (3)
- `vitest run src/capture/testing.test.ts` (@ao/library): Tests 6 passed (6); after R705, 7 passed (7)
- after R705 (@ao/library): `link-capture.test.ts` 66 passed (66); `download-run.test.ts` 36 passed (36); `profile-capture.test.ts` 64 passed (64); `download-error-cases.test.ts` 3 passed (3); typecheck no errors
- `pnpm --filter @ao/library typecheck`: no errors
- `node --test scripts/build-macos.test.mjs` (apps/desktop): tests 36, pass 36, fail 0
- `node --test scripts/mac-targets.test.mjs` (apps/desktop): pass 12, fail 0
- `pnpm test:scripts`: tests 87, pass 87, fail 0
- `git status --short`: empty

## Fix round (review READY, six Minors, all ruled to be mended) — commit 1604bd4
- **M1.** I read the whole of `apps/desktop/scripts/build-macos.test.mjs`. It imports only Node built-ins and `build-macos.mjs`, `node-release.mjs` and `build-common.mjs`, which also import only built-ins. It reads files that are in the repository (`paths.rs`, `Info.plist`, the constraints files, the workflow, `pins.json`), writes only under `os.tmpdir()`, makes symlinks (fine on Linux), and makes fake Mach-O files in memory. The only things it needs from the machine are `bash` and `jq`, for the FR-777 test. GitHub's `ubuntu-24.04` image, which `ci.yml` uses for `test:scripts`, has both: jq is preinstalled on GitHub's Ubuntu images. It needs no network, no macOS tool and no build output. So I added it to the root `test:scripts` in `package.json:13`. That run went from 87 to 123 tests.
- **M2.** In the FR-777 test (`build-macos.test.mjs:583`), the step now runs with `PATH` set to the fake `bin` folder only. That folder holds the fake `sw_vers`, the fake `xcodebuild` (or none, for the "missing" case) and a symlink to the real `jq`. bash is spawned by its absolute path, and the fake tool writes its marker with `: >` rather than `touch`. The architecture comes from the real `uname -m`: `aarch64` or `arm64` gives `arm64`, anything else `x64`. **One more change, and why:** the step compares `uname -m` with `arm64`, but on Linux on ARM `uname -m` says `aarch64`. A link to the real `uname` would therefore fail the step's own machine check. So `uname` in the fake folder is a fake that answers as a Mac of this machine's kind would (`arm64` or `x86_64`). The test asserts that answer in the printed line. The test still fails on the old line: the fake writes to a closed pipe.
- **M3.** Added these cases, each with the worker's answer today:
  - TOOL_NOT_INSTALLED before PRIVATE: "Private video. Postprocessing: ffprobe and ffmpeg not found"
  - PRIVATE before GEO_BLOCKED: "This account is private and not available in your country"
  - GEO_BLOCKED before RATE_LIMITED: "… not made this video available in your country. HTTP Error 429 …"
  - RATE_LIMITED before LOGIN_REQUIRED: "HTTP Error 429 … Use --cookies-from-browser or --cookies for the authentication."
  - LOGIN_REQUIRED before DISK_FULL: "Sign in to confirm you're not a bot; … No space left on device"
  - a bare "[Errno 8] nodename nor servname provided, or not known" (NETWORK_LOST)

  The stand-in answers all of them as the worker does, so there is no new disagreement.
- **M4.** "(constructed)" now ends the `why` of 58 existing cases and of the 6 new M3 cases. Unmarked cases are the texts of the worker's own tests (`test_map_error`, `test_map_error_gallery_dl_http_answers_and_fragments`, the two single cases, and `[Errno 54] … Giving up after 3 retries` from the partial-download test) and four lines of real yt-dlp or YouTube wording: "Sign in to confirm your age …", "… account associated with this video has been terminated.", "Unsupported URL", and the new geo text. I added yt-dlp's own geo text as a real case: "This video is not available from your location due to geo restriction. You might want to use a VPN or a proxy server (with --proxy) to workaround." (GEO_BLOCKED, found only through "geo restrict"). The R705 cases with `\r` are marked constructed.
- **M5.** `download-error-cases.test.ts` now uses `it.each(CASES)("$why", …)`: one test per case.
- **M6.** I checked mechanically that all 34 entries of `WORKER_CASES` are in the shared file with the same code. One was missing: the "abc" text of "Video unavailable. This video has been removed by the uploader" (only the "x" one was there). It is now added, with the same code. **I chose to delete** the copied table and its test, `testing.test.ts` › "the stand-in worker mirrors the real one (R674 B)" › "the stand-in names failures as the worker does". The shared test runs exactly the same assertion, `mapError(stderr)` equals the code, over a set that now contains every one of those texts. A comment in its place points to the shared file. The unused `mapError` import is removed. **Existing test changed, by this ruling:** that test is removed, and nothing it asserted is lost.
- The shared file now has 103 cases.

Runs (fix round, each alone at `nice -n 10`):
- `pytest tests/test_download_error_cases.py -q`: 105 passed
- `vitest run src/capture/download-error-cases.test.ts`: Tests 105 passed (105)
- `vitest run src/capture/testing.test.ts`: Tests 6 passed (6)
- `node --test scripts/build-macos.test.mjs`: tests 36, pass 36, fail 0
- `pnpm test:scripts`: tests 123, pass 123, fail 0
- `pnpm --filter @ao/library typecheck`: no errors
- `git status --short`: empty
