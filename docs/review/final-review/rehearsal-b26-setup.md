# Rehearsal of build 26: set-up

Written by the SETUP agent on 2026-12-08.

## State of the checkout

- Worktree: `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, branch `rehearsal-r26`, made with `git checkout -B rehearsal-r26 r26-join`. HEAD is `85f70f9`.
- Disk before the work: 9.6 GB free on `/home/user`.
- `pnpm install --frozen-lockfile` ran clean (log: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b26/setup-install.log`).
- Between `r25-join` and `r26-join` only the screens changed among the things the harness uses (`packages/ui`, mainly `GovernanceSettings.tsx` and `TranscriptViewer.tsx`) plus library code under the hood. The browser extension, the media worker, the e2e folder, the scripts and the lockfile did not change.
- What I built: the screens, with `pnpm --filter @ao/ui run build` (into `packages/ui/dist`, log `setup-build-ui.log` in the same scratch folder). The media worker's Python environment (`services/media-worker/.venv`) was already there from the first rehearsal and was not touched. The extension was not rebuilt (it did not change and no scenario of this rehearsal uses it).
- `git status --short` in the worktree is empty after my clean-up.

## The command to run one spec file

Run from the `e2e` folder of the worktree, in the foreground, with the tool call's time-out raised to ten minutes. For group A:

```
cd /home/user/AlexandrineOxiana/.claude/worktrees/rehearsal/e2e && nice -n 10 pnpm exec playwright test --trace off --project=chromium --output /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b26/pw-out-A zz-rehearsal-A.spec.ts > /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b26/A-run-1.log 2>&1; echo exit $?; cd /home/user/AlexandrineOxiana
```

For group B, replace every `A` in `pw-out-A`, `zz-rehearsal-A.spec.ts` and `A-run-1.log` with `B`. Count the run number up for each new run.

This is the same Playwright run that `pnpm e2e -- --app-only --trace off --project=chromium <file>` (the first rehearsal's command) starts, without the two things in `scripts/run-e2e.mjs` that two agents would share: the JSON report `reports/playwright-app.json` (deleted at the start of every run and written at its end) and Playwright's default output folder `e2e/test-results` (emptied at the start of every run). Each group gets its own output folder through `--output`. Use this command, not `pnpm e2e`.

The proof: `e2e/zz-rehearsal-setup.spec.ts` (now removed) was run this way. Log `setup-run-1.log`: "1 passed (2.6s)", heading "Choose a library". Screenshot `setup-1.png` and page text `setup-1.txt` in the scratch folder.

Things to know about a run:
- Playwright's own time-out per test is 120 seconds (`e2e/playwright.config.ts`). A scenario takes longer: put `test.setTimeout(540_000)` (or less) at the top of the test.
- The global set-up (`e2e/global-setup.ts`) builds the screens again only if a source under `packages/ui`, `packages/core/src` or `packages/shared/src` is newer than `packages/ui/dist/index.html`, and makes the Python environment only if it is missing. Both are current now, so it does nothing. Do not edit any of those sources.
- Only the named file is loaded; the other group's spec file in `e2e/` is not.
- The page is 1280x720 with the "Desktop Chrome" device; for screenshots add `deviceScaleFactor: 1` in `test.use`.

## How the harness is driven

Everything is in `e2e/fixtures.ts`. Import with `import { expect, test, gotoWhenQuiet, APP_ORIGIN, libraryWithProject, decryptStoredFile } from "./fixtures.js";`.

- Fixtures: `app` and `page`. Per test, `app` makes a temporary folder `app.root` under `/tmp` (`ao-e2e-…`) with `config/`, `libraries/` (`app.librariesDir`), `tools/` and `models/`, and starts the real library service on a free port (port 0, never a fixed one), which starts the real media worker when a library opens. At the end of the test it stops the service and worker and removes the whole folder. `page` is the built screens in Chromium at `http://tauri.localhost/`, opened on "/" ("Choose a library") before the test begins. Any request outside the app and its service fails the test.
- Put `test.use({ fakeControl: true, deviceScaleFactor: 1 })` at the top of the spec. That turns on the stand-ins below and gives `app.fakes`.
- A library and projects, by the screens (as the owner's cards do): on "Choose a library" type a folder under `app.librariesDir` (for example `join(app.librariesDir, "Rehearsal library")`) in "Library folder", a name in "New library name", press "Create a new library in that folder"; then "New project" and its dialog. Never use the suggested folder `/root/Alexandrine Oxiana`. A quicker way for set-up that is not part of a card: `libraryWithProject(app, page, { library, project, governanceYaml, passphrase })` makes both through the service and opens the Library screen with the project selected (its default rules `OPEN_RULES` are a project without identifiable data and without encryption; pass your own YAML and a passphrase for the usual encrypted, identifiable project).
- Direct calls to the service for set-up or checks: `app.api(method, path, body)`.
- Files in: make the file inside `app.root` (for example `ffmpeg -f lavfi -i sine=frequency=440:duration=8 -c:a aac <app.root>/in/interview-kumasi.m4a`, run with `spawnSync`; `/usr/bin/ffmpeg` is installed). Then either (a) a real DOM drop on the Library's drop zone: dispatch `dragenter`, `dragover` and `drop` with a `DataTransfer` whose `text/uri-list` is the file's `file://` URL, which is how a Finder drop reaches the page outside the desktop shell; or (b) "Attach files…", the path in "File paths, one per line", "Attach"; or (c) the Import wizard with "Folder" and the folder path typed in "Folder path". A scanned PDF can be made with `buildScanPdf(n)` from `tests/fixtures/generate.mjs`.
- The library's `.tmp`: `join(<library folder>, ".tmp")`, listed with `readdirSync` from the spec.
- Restart the app: `await app.restart()` stops the service and worker cleanly and starts a new service on the same settings folder; then load the page again (`await gotoWhenQuiet(page, APP_ORIGIN + "/")`). Encrypted projects are locked after it.
- Screen addresses: open one with `gotoWhenQuiet(page, url)`, not `page.goto`, so the page before has finished reading.

## The stand-ins

- Speech recognition: with `fakeControl` the real worker runs with a fake `faster_whisper` first on its Python path (`packages/library/tests/fixtures/fake-speech`). It decodes no audio, says 20 seconds are speech, and gives three fixed English segments ("Welcome to the market in Kumasi.", "The traders open their stalls before sunrise." flagged for low confidence, "Prices are agreed by talking, never written down."). It answers at once. `await app.fakes!.holdSpeech()` makes every transcription wait (also after a restart) until `await app.fakes!.releaseSpeech()`; `app.fakes!.heldSpeech()` counts transcriptions waiting now. A held one stops waiting when its job is cancelled.
- Speech models installed or not: the models folder `app.root/models` starts EMPTY, so no model is installed. `await app.fakes!.installSpeechModel("tiny")` plants a model as "Optional tools" would leave it (`models--Systran--faster-whisper-tiny` with `refs/main` and four files), and the app then reports it installed. The names are `tiny`, `small`, `medium`, `large-v3`. So "medium" not installed while another is installed is: plant only `tiny` (or `small`, `large-v3`), not `medium`. "medium" installed: plant `medium`. There is no call to remove a model; to make one not installed again, remove its folder `join(app.root, "models", "models--Systran--faster-whisper-<name>")` from the spec (inside the test's own temporary folder). Plant before opening the Transcript screen; whether the screen reads the list again without being reopened I did not check.
- Downloader (Capture screen): fake `yt-dlp` and `gallery-dl` (`packages/library/tests/fixtures/fake-tools`), never the network. They answer from `packages/library/tests/fixtures/capture/*.info.json` by the id in the link, for example `https://www.youtube.com/watch?v=aoTest00001` (as `e2e/capture.spec.ts` uses). `await app.fakes!.hold("yt-dlp")` keeps a capture running until `await app.fakes!.release("yt-dlp")`; `app.fakes!.held("yt-dlp")` counts waiting runs; `app.fakes!.runs("yt-dlp")` gives the arguments of every run.
- Metadata lookups are replayed from recorded answers; free disk space is reported as 500 GB to the download code.

## PARALLEL: safe

PARALLEL: safe, with the command above (each group its own spec file, its own `--output` folder and its own log), and not safe with `pnpm e2e`.

The reason, from reading `scripts/run-e2e.mjs`, `e2e/playwright.config.ts`, `e2e/global-setup.ts` and `e2e/fixtures.ts`:
- Ports: the service listens on port 0 (any free port), and the port it remembers is kept in the test's own settings folder. The page is served by Playwright from disk, not by a server on a port. Nothing uses a fixed port.
- Library and settings folders: every test makes its own `mkdtemp` folder under `/tmp` for settings, libraries, tools and models, and removes only that folder. The stand-ins' control files (holds, profiles, run logs) are in that folder too.
- Processes: the harness stops and kills only the service it started and that service's own descendants (found by parent process id). Nothing ends "stale" processes by name; there is no `pkill`.
- Global set-up: builds the screens only when they are older than their sources (they are current), and makes the Python environment only when it is missing (it is there). Nothing is cleaned up at the end.
- What two runs would share and why the command avoids it: `pnpm e2e` deletes and writes the one report file `reports/playwright-app.json`, and Playwright empties its output folder (`e2e/test-results` by default) at the start of every run. The command runs Playwright directly (no JSON report) with a separate `--output` folder per group.
- Lock files: the library's own `.lock` is inside each test's own library folder.
- What remains: two runs at once share the machine's processors, so a step that depends on timing (for example locking within seconds while a scan is read) may behave differently than when run alone. That is not one run disturbing the other's files or processes, but say so when a timing looks odd.
