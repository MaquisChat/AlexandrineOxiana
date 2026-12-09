# Rehearsal of build 28: set-up

Written by the SETUP agent on 2026-12-08 (about 23:35 UTC; the date passes midnight UTC soon after).

## State of the checkout

- Disk before the work: 7.6 GB free on `/home/user`; 7.6 GB free after it.
- Worktree: `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal`, moved from `rehearsal-r27` (4a42077, clean) with `git checkout -B rehearsal-r28 r28-join`. HEAD is now `183c299` ("Merge fr-837-overwrite-retry into the join for build 28").
- Between `r27-join` and `r28-join` 56 files changed: the browser extension (`apps/browser-extension/src/background.ts`), the service (`apps/library-service/src`), library code (`packages/library/src`), screens (`packages/ui/src`: `screens/Library.tsx`, `SourceDetail.tsx`, `TranscriptViewer.tsx`, `screens/import/shared.tsx`, `components/MissingToolNotice.tsx`, `api/library.ts`) and the media worker (`services/media-worker/ao_worker/app.py`, `transcribe.py`). Checked with `git diff --stat r27-join r28-join`: NOTHING changed under `e2e/`, `scripts/`, `apps/library-service/scripts/`, `packages/library/tests/` (the stand-ins), `packages/core`, `packages/shared`, the root `package.json` or `pnpm-lock.yaml`. (`packages/library/src/capture/testing.ts` changed, but that is the unit tests' stub worker; the e2e harness does not use it.)
- `pnpm install --frozen-lockfile` ran clean (exit 0; log `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b28/setup-install.log`).

## What I rebuilt

- **Screens:** `pnpm --filter @ao/ui run build` into `packages/ui/dist` (exit 0; log `setup-build-ui.log` in the same scratch folder; `dist/index.html` dated 2026-12-08 23:36:28 UTC). Checked in the built bundle `packages/ui/dist/assets/main-JQqCb9hA.js`: it holds the new line `` `${n.kind} · destroyed${r?` on ${…}`:""}` `` (FR-846 A) and "This project's rules do not allow that" (FR-847). The global set-up of the next run did not build them again (the date stayed).
- **Browser extension:** `node scripts/build.mjs` in `apps/browser-extension` (as `rehearsal-b24-b25.md` did), into `apps/browser-extension/dist` (exit 0; log `setup-build-extension.log`; all files dated 23:36). Checked: `dist/background.js` holds the new `` `${e.message} (${e.reason})` `` for a `POLICY_DENIED` refusal (FR-847 point 3).
- **Library and service code:** need no build; the service runs them from source through tsx (as before).
- **Media worker: runs from the checkout, not from a copy.** The `.venv` in `services/media-worker` holds `ao_worker` only as an EDITABLE install: `site-packages/__editable__.ao_worker-0.1.0.pth` and its finder, whose mapping is `{'ao_worker': '/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal/services/media-worker/ao_worker'}`; there is no copied `ao_worker` folder in `site-packages`. The e2e stand-in `packages/library/tests/fixtures/fake-speech/ao-worker` (named in `AO_WORKER_BIN` by `e2e/fixtures.ts` with `fakeControl`) does `cd services/media-worker` and `PYTHONPATH=<fake-speech> exec ./.venv/bin/python -m ao_worker`, so the current folder (the checkout) is also first on the path. Proof: the venv's Python, with the same `PYTHONPATH`, imports `ao_worker` from `/home/user/AlexandrineOxiana/.claude/worktrees/rehearsal/services/media-worker/ao_worker/__init__.py`, `ao_worker.transcribe` from `.../ao_worker/transcribe.py` (the build 28 file, now checked out), and `faster_whisper` from the stand-in `packages/library/tests/fixtures/fake-speech/faster_whisper/__init__.py`. So build 28's worker code runs with nothing to rebuild; the worker's dependencies did not change between the builds. The venv was not touched.

## The command to run one spec file

Run from the `e2e` folder of the worktree, in the foreground, with the tool call's time-out raised to ten minutes (600000 ms). For group A:

```
cd /home/user/AlexandrineOxiana/.claude/worktrees/rehearsal/e2e && nice -n 10 pnpm exec playwright test --trace off --project=chromium --output /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b28/pw-out-A zz-rehearsal-A.spec.ts > /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b28/A-run-1.log 2>&1; echo exit $?; cd /home/user/AlexandrineOxiana
```

For group B, replace the `A` in `pw-out-A`, `zz-rehearsal-A.spec.ts` and `A-run-1.log` with `B`. Count the run number up for each new run. Add `-g "<test title>"` before the file name to run one test of the file. Read the log with Read, `grep` or `tail`; never pipe the run into `rev` or `head`.

This is the Playwright run that `pnpm e2e -- --app-only …` starts, without the two shared things in `scripts/run-e2e.mjs`: the JSON report `reports/playwright-app.json` (deleted and rewritten by every run) and the default output folder `e2e/test-results` (emptied by every run). Use this command, not `pnpm e2e`.

The proof: `e2e/zz-rehearsal-setup.spec.ts` (now removed) was run exactly this way (`--output …/rehearsal-b28/pw-out-setup`). Log `setup-run-1.log`: "1 passed (4.7s)", "HEADING: Choose a library". Screenshot `setup-1.png` and page text `setup-1.txt` in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/rehearsal-b28/`. That spec opened no library, so the worker did not start in it; the worker's code was checked by the import test above.

Things to know about a run (unchanged from build 27, the harness files did not change):
- Playwright's own time-out per test is 120 seconds (`e2e/playwright.config.ts`). A scenario takes longer: put `test.setTimeout(540_000)` (or less) at the top of the test.
- The global set-up (`e2e/global-setup.ts`) builds the screens again only if a file under `packages/ui/src`, `packages/ui/public`, `packages/ui/index.html`, `packages/ui/vite.config.ts`, `packages/ui/package.json`, `packages/core/src` or `packages/shared/src` is newer than `packages/ui/dist/index.html`, and makes the Python environment only if it is missing. Both are current now. Do not edit any of those files (the next run would rebuild the screens, and two runs could build at the same time).
- Only the named spec file is loaded; the other group's spec in `e2e/` is not.
- The page is 1280x720 ("Desktop Chrome"); `deviceScaleFactor: 1` in `test.use`.

## How the harness is driven

As in `rehearsal-b27-setup.md`, "How the harness is driven" (every point still holds; `e2e/fixtures.ts` did not change). In short:
- `import { expect, test, gotoWhenQuiet, APP_ORIGIN, libraryWithProject, decryptStoredFile } from "./fixtures.js";` and `test.use({ fakeControl: true, deviceScaleFactor: 1 })`.
- Fixtures `app` (own temporary folder `app.root` under `/tmp` (`ao-e2e-…`) with `config/`, `libraries/` = `app.librariesDir`, `tools/`, `models/`; the real service from source on port 0, the real worker when a library opens; all stopped and removed at the test's end) and `page` (built screens at `http://tauri.localhost/`, opened on "Choose a library"). Any request outside the app and its service fails the test.
- Libraries and projects by the screens (folder under `app.librariesDir`, never `/root/Alexandrine Oxiana`), or `libraryWithProject(app, page, { library, project, governanceYaml, passphrase })` for set-up that is not part of a card.
- Service calls: `app.api(method, path, body)`.
- Files in: make them inside `app.root` (`/usr/bin/ffmpeg` for audio/video; `buildScanPdf(n)` from `tests/fixtures/generate.mjs` for PDFs); then a DOM drop (`dragenter`/`dragover`/`drop` with `text/uri-list` = `file://` URL) on the Library's drop zone, "Attach files…", or the Import wizard.
- `.tmp`: `join(<library folder>, ".tmp")`, `readdirSync` from the spec, polled every 20 ms where asked.
- Restart: `await app.restart()`, then `await gotoWhenQuiet(page, APP_ORIGIN + "/")`. Encrypted projects are locked after it.
- Screens: `gotoWhenQuiet(page, url)`, not `page.goto`.
- Browser extension (card T5): load the freshly built `apps/browser-extension/dist` into a second headless Chromium, press its toolbar button with `Extensions.triggerAction` over the DevTools protocol, and serve `tests/fixtures/pages/instagram-post.html` at `https://www.instagram.com/p/C0FAKEPOST1/` as the extension's own suite does (a picture post, not a video).
- Holding `GET /tools` (card T1 step 4): as `rehearsal-b27-settle.md` part c.

## The stand-ins

Unchanged from build 27 (`packages/library/tests/fixtures` and `e2e/fixtures.ts` did not change); see `rehearsal-b27-setup.md`, "The stand-ins": the fake `faster_whisper` (three fixed English segments, `holdSpeech`/`releaseSpeech`/`heldSpeech`), the empty models folder with `installSpeechModel("tiny"|"small"|"medium"|"large-v3")` (large-v3 needs two more files), fake `yt-dlp`/`gallery-dl` answering from `capture/*.info.json` by id with `hold`/`release`/`held`/`runs`/`setProfile`, replayed metadata lookups, 500 GB free reported to the download code. New in build 28 is only what the REAL worker does with the fake's segments in an encrypted project (FR-825 point 4: texts returned in the answer, no files written); the fake itself is the same.

## PARALLEL: safe

PARALLEL: safe, with the command above (each group its own spec file, its own `--output` folder and its own log), and not safe with `pnpm e2e`.

The reason, from reading `scripts/run-e2e.mjs`, `e2e/playwright.config.ts`, `e2e/global-setup.ts`, `e2e/fixtures.ts`, `apps/library-service/scripts/dev.mjs` and the stand-in `ao-worker` script, none of which changed between build 27 (where the same reading gave the same answer) and build 28 (`git diff --stat r27-join r28-join` over `e2e`, `scripts`, `apps/library-service/scripts`, `packages/library/tests` is empty):
- Ports: the service starts with `AO_SERVICE_PORT=0` and reports the port it got; the page is served from disk by Playwright. No fixed port.
- Library and settings folders: each test makes its own `mkdtemp` folder under `/tmp` (settings, libraries, tools, models, and the stand-ins' `fake-control/`), and removes only that.
- Processes: the harness stops only the service it started and that service's own descendants (by parent process id); nothing ends "stale" processes by name; no `pkill`/`killall` in harness, service or worker.
- Global set-up: rebuilds the screens only when older than their sources (current now), makes the Python environment only when missing (present). No global tear-down.
- Shared output: `pnpm e2e` deletes/writes `reports/playwright-app.json` and Playwright empties `e2e/test-results`; the command avoids both (no JSON reporter, own `--output`).
- Lock files: each library's `.lock` is in the test's own library folder; `workers: 1` applies within one run only.
- What remains shared: the processors. Timing-dependent steps (a lock within seconds, polling `.tmp` every 20 ms, `GET /tools` held 4 s / 25 s) may behave differently while the other group runs; say so when a timing looks odd.

## Clean-up

- `e2e/zz-rehearsal-setup.spec.ts` removed by its exact name; `git -C /home/user/AlexandrineOxiana/.claude/worktrees/rehearsal status --short` is empty.
- `pgrep -fa "library-service|vite|media_worker|chromium"` showed nothing (exit 1) before and after my run.
- Left in the scratch folder: `setup-install.log`, `setup-build-ui.log`, `setup-build-extension.log`, `setup-run-1.log`, `setup-1.png`, `setup-1.txt`, and Playwright's output folder `pw-out-setup`.
