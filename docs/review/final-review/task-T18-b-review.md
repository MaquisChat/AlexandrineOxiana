# Round 18, batch B — review (FR-773, FR-777)

Worktree `.claude/worktrees/kg-2`, branch `t18-b-cases`, range `765e02b..85d6ab5` (5504621, 26d7560, 85d6ab5).

## Verdict: READY

No Critical, no Important. Six Minors below. None blocks the merge.

## Findings

### Critical
None.

### Important
None.

### Minor

**M1. The new FR-777 test runs in no CI workflow.** This was already true before the batch.
- Where: `apps/desktop/scripts/build-macos.test.mjs:583`.
- What happens: `build-macos.test.mjs` is run only by `apps/desktop/package.json:16` (`pnpm --filter @ao/desktop test`). Root `test:scripts` (`package.json:13`) does not list it. `ci.yml` and `desktop-macos.yml` never run it. `apps/desktop/vitest.config.ts` excludes `scripts/**`. So the guard on the workflow file works only when someone runs the desktop package's tests. The report says the test "guards the real file", but CI does not check it.
- How I know: by reading the files (grep of `.github/workflows`, the `package.json` scripts, the vitest config).
- Smallest fix: add `apps/desktop/scripts/build-macos.test.mjs` to `test:scripts`, or run it in the CI job. Without that, write in the report that only the coordinator's verification runs it.

**M2. The FR-777 test passes only on x86_64 Linux.**
- Where: `build-macos.test.mjs:597` and `:618`.
- On Linux on ARM (for example `ubuntu-24.04-arm`): `uname -m` gives `aarch64`, but the test substitutes `arm64`. The step's own machine check then exits 1 and the test fails.
- On a Mac with Xcode: `PATH` contains `/usr/bin`, so the "missing" case finds the real `/usr/bin/xcodebuild`. It prints the real version, and the test fails where it expects `?`.
- What the test needs: bash, `jq` in `/usr/bin` or `/bin`, and `uname`. GitHub's standard Ubuntu x64 runners have all of these, so CI would pass if it ran the test.
- How I know: by reading the test. I did not run it on ARM or on a Mac.
- Smallest fix: derive `matrix.arch` from `uname -m` (`aarch64`/`arm64` → `arm64`). Give the step a `PATH` of only the fake `bin` folder, with symlinks there to `jq`, `uname` and the other tools it needs, so `/usr/bin` is not on it.

**M3. The coverage check is per code. Some alternatives and orderings are not distinguished by any case.**
- Where: `test_download_error_cases.py:33`, `download-error-cases.test.ts:28`.
- How I found it: an in-memory mutation scan of the worker's table. No file was changed. Each alternative was removed in turn, and each adjacent pair of codes was swapped, then all 95 cases were run.
- The removals that survived are almost all covered by another alternative (`\b429\b`, `login required`, `\b404\b`, `video unavailable`, …). One is a real gap: `nodename nor servname` appears only in a case that also says `urlopen error`.
- These adjacent swaps survive, so a reordering drift between these codes would go unseen: TOOL_NOT_INSTALLED↔PRIVATE, PRIVATE↔GEO_BLOCKED, GEO_BLOCKED↔RATE_LIMITED, RATE_LIMITED↔LOGIN_REQUIRED, LOGIN_REQUIRED↔DISK_FULL.
- Every ordering trap the tables' comments name does have a case and is caught. So this is within the brief.
- Smallest fix: add a few texts that carry two codes' words (for example an HTTP 429 with yt-dlp's `--cookies` advice), and one bare `[Errno 8] nodename nor servname provided, or not known`.

**M4. Many cases are made-up texts, and they are not marked as such.**
- Examples: `ERROR: Disk full`, `ERROR: unable to write file: ENOSPC`, `ERROR: [instagram] x: rate-limit reached`, `[twitter][error] Account suspended`, `ERROR: [twitch] x: Use --cookies to pass your account`.
- The cases taken from the existing tests, and the ruling cases, are real downloader wording. These others were built from the patterns' alternatives.
- The file is still a real guard, not a mirror: its expectations are written by hand and the mutations fail it (below). But a reader cannot tell which texts were seen from a downloader.
- yt-dlp's own default geo text, "not available from your location due to geo restriction", is not in the file. Today it matches only through `geo[- ]?restrict`.
- Smallest fix: mark the made-up cases in `why` (for example "(constructed)"), and add the real geo text.

**M5. The TypeScript case test stops at the first wrong case.**
- Where: `download-error-cases.test.ts:24`.
- What happens: all cases run inside one `it` loop, so a drift reports only one case. Python reports every case.
- Smallest fix: use `it.each(CASES)` with `why` as the name.

**M6. A second copy of the worker's cases still exists.**
- Where: `packages/library/src/capture/testing.test.ts:15-50`.
- What happens: `WORKER_CASES`, 37 cases copied from `test_download.py`, now duplicates the shared file and can drift on its own. The brief forbade changing existing tests, so it was rightly kept.
- Smallest fix: list it for a later round, to replace it with the shared file.

## The settled cases (rulings R670, R671, R673, R674, R675)

Every case the rulings settle is in the file, and each expected code agrees with the rulings and with both tables:
- HTTP 404 → NOT_FOUND_OR_REMOVED, also with "timed out" in the text.
- HTTP 403 → EXTRACTOR_ERROR, also with "Connection reset" in the text.
- HTTP 429 → RATE_LIMITED.
- HTTP 500, 502, 503 and 504 → RATE_LIMITED. The 504 case also says "timed out".
- A lost connection without an HTTP answer → NETWORK_LOST.
- "Private video. Sign in if …" → PRIVATE, with and without the `--cookies` advice.
- 503 "Service Unavailable", and "Video unavailable … try again later" → RATE_LIMITED.
- A retry warning before a gallery-dl or yt-dlp error line is not taken as the failure (R671 I1).
- Fall-through texts → EXTRACTOR_ERROR.

R673 and R675 rule on partial downloads, not on the classifier, so no case applies to them.

## Mutations (each one restored; `git status --short` is empty)

| Mutation | Result |
|---|---|
| Worker: `rate[- ]?limit` removed from RATE_LIMITED | Python test: 2 failed (`rate-limit`, `rate limited`) |
| Worker: HTTP-answer guard disabled | Python test: 4 failed (403 + reset, 404 + timed out, both line-split 404 cases) |
| Stand-in: same `rate[- ]?limit` removal | TypeScript case test failed |
| New code `PAYWALLED` added to the worker's table, no case | Python coverage test failed: `{'PAYWALLED'} == set()` |
| New code `PAYWALLED` added to the stand-in's table, no case | TypeScript coverage test failed: `expected [ 'PAYWALLED' ] to deeply equal []` |
| Stand-in line split reverted to `/\r?\n/` | TypeScript case test failed, and the new `platformReason` test in `testing.test.ts` failed |
| Workflow: `\| head -1` put back | FR-777 test failed on the "no pipe" assertion |
| Workflow: pipe hidden behind a variable (`v=xcodebuild; $($v … \| head -1)`) | FR-777 test failed on the same assertion |
| Workflow: `\| head -1` put back, with the static assertion removed from the test | FR-777 test failed in 3 runs of 3: "-e, xcodebuild works: xcodebuild wrote to a closed pipe". Deterministic, because 1 MB is more than a pipe holds. |

## Other checks

- **Same file on both sides:** yes. Python reads `Path(__file__).parent/"fixtures"/…`. TypeScript reads `new URL("../../../../services/…", import.meta.url)`, which does not depend on the working directory, so it holds in CI.
- **Python test is collected:** `pyproject.toml:40` has `testpaths = ["tests"]`; `pnpm test:py` runs it (`ci.yml:90`).
- **Outside the bundle:** the bundle takes only `collect_data_files("ao_worker")` (`packaging/ao-worker.spec:39`). The JSON is under `tests/fixtures/`. `test_packaging_manifest.py`: 31 passed.
- **Worker code:** unchanged (`git diff 765e02b..85d6ab5 -- services/media-worker/ao_worker` is empty).
- **Callers of `mapError` and `platformReason`:** only `runDownload` in `testing.ts`. No fake tool writes `\r` to stderr.
- **Who uses the stand-in:** the library tests (`testing`, `link-capture`, `download-run`, `profile-capture`) and two service files the implementer did not run: `apps/library-service/src/downloads-routes.test.ts` and `transcription-list-routes.test.ts`. I ran them all, each alone, and all passed:
  - `testing` 7, `link-capture` 66, `download-run` 36, `profile-capture` 64, `download-error-cases` 3
  - `downloads-routes` 46, `transcription-list-routes` 24
  - Python `test_download.py` 109, `test_download_error_cases.py` 97
  - `@ao/library` typecheck clean
- **FR-777 under GitHub's shell:** the step has no `shell:` and the workflow has no `defaults:`, so GitHub runs it as `bash -e {0}`.
  - `xcodebuild` missing: the 127 is absorbed by `|| xcode=""`. The "command not found" message goes to the redirected stderr, so nothing is printed.
  - `xcodebuild` fails, or prints nothing: the line ends `Xcode ?`.
  - `xcodebuild` prints several lines: `${xcode%%$'\n'*}` keeps the first.
  - Nothing is word-split: assignments are not split, and the `echo` argument is quoted.
  - No other `xcodebuild` or `| head` remains in the workflows.

## What I could not check

- On a real Mac: whether `xcodebuild -version` read whole no longer aborts. The next Mac build should upload no `mac-crash-reports` artifact.
- The real wording of yt-dlp and gallery-dl on a live network.
- The FR-777 test on ARM Linux or on macOS (M2).
