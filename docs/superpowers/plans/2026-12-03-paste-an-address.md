# Paste an Address (Phase 2, stage 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Capture screen a person pastes a web address. The app opens the page once, in a browser it downloaded for this purpose only (signed out, a fresh empty profile, no way to the library, the sign-ins, the computer or the home network). It stores a picture of the whole page and a PDF as the faithful copy, plus the page's HTML with its scripts removed. Through stage 2's code the page also gets its text and its declared details. All of it is stored as governed, audited, crash-safe changes under the project's own capture method and the web-page legal basis. A small trial build comes first and proves the download and the browser on the owner's Mac.

**Architecture:** The media worker installs Chrome Headless Shell (from Chrome for Testing) as one more optional tool, pinned by address, size and sha256. It also writes a list of every installed file's hash. The library service drives the browser with `playwright-core`, over a pipe (no debugging port). Every request goes through a small filtering proxy inside the service. For each connection the proxy resolves the name itself, checks every address it gets against the shell's `address_allowed` rule (ported to TypeScript), and then connects to the address it checked. The browser's profile and cache live in ONE private working folder outside the library (`pageWorkRoot`, the one place decision 38 could change). That folder is removed at the end of the capture, synchronously at a lock of an encrypted project, at a close or a quit, and at every start. The outputs come back as bytes over the pipe and are stored through the sealed temporary path FR-821 built.

**Tech Stack:** pnpm 10, Node 22, TypeScript strict, ESM, Vitest, Fastify, React 19, MSW stand-ins, Playwright (tests). Python 3.13 worker (pytest). New runtime dependency: `playwright-core` `1.65.1` in `@ao/library`. New downloaded tool: Chrome Headless Shell `158.0.8127.107`.

**Spec:** `docs/superpowers/specs/2026-12-03-capture-more-design.md` (approved, R826; stage 3 only; the owner's 1 (a) and 4 (a)); brief rulings R849; facts in `docs/superpowers/specs/2026-12-03-capture-more-recon.md`. Code was read on `.claude/worktrees/p2-join` (stage 1 merged). Stage 2 was read from its plan `2026-12-03-saved-pages-searchable.md`, together with Rulings R845 and R847.

## Global Constraints

- Built on the join branch the coordinator names: stage 2 (with R847's background text), FR-821/FR-824 (sealed capture temp files), FR-825 (a lock ends worker jobs). Nothing is built before the owner has read "New sentences" and "Open points" (R849).
- Capture method `"page_fetch"`, added to `CAPTURE_METHOD_NAMES` (`core/src/model/source.ts:33`). No `governance.yaml` is rewritten: the method is off until the person ticks it (design point 6).
- Legal basis (decision 4 (a)): the basis given in the box, else the `web-page` default; NEVER the `social-media` default. Where one is needed and none applies, the page is refused and audited before the browser starts, and again at the store (R41, R42).
- Address rule: connections only to public addresses by the exact rule of `address_allowed` (`apps/desktop/src-tauri/src/library_window.rs:562`), only on `PAGE_FETCH_PORTS = [80, 443]`, checked for EVERY connection (the address, each redirect, sub-resource, frame, WebSocket) on the addresses the proxy itself resolved, then connected to the checked address. Loopback only under `NODE_ENV=test` with `AO_TEST_PAGE_LOOPBACK=1` (R47, R289 a).
- The browser always runs over a pipe, with `chromiumSandbox: true` (Playwright's default is false), `acceptDownloads: false`, `serviceWorkers: "block"`, no permissions, viewport 1280 × 800, `deviceScaleFactor: 1`, the arguments `--use-mock-keychain`, `--disable-quic`, `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`, `--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`, `--proxy-bypass-list=<-loopback>`, `--disable-breakpad`, `--disk-cache-size=1`, `--js-flags=--max-old-space-size=512`, and `HOME`, `TMPDIR` inside its working folder. Only `AO_TEST_PAGE_NO_SANDBOX=1` under `NODE_ENV=test` (CI containers) turns the sandbox off.
- Limits (exact): `PAGE_NAV_TIMEOUT_MS = 30_000` (to the load event); `PAGE_SETTLE_MS = 5_000` (network quiet after load); `PAGE_SCROLL_MS = 10_000` (scrolling for lazy content); `PAGE_CAPTURE_BUDGET_MS = 90_000` (the whole capture, store excluded); `PAGE_MAX_BYTES = 100 * 1024 * 1024` (received through the proxy); `PAGE_MAX_REQUESTS = 2_000`; `PAGE_PICTURE_MAX_HEIGHT_PX = 16_384`; picture at most `BROWSER_CAPTURE_LIMITS.screenshotBytes` (25 MB); `PAGE_PDF_MAX_PAGES = 100`; `PAGE_PDF_MAX_BYTES = 50 * 1024 * 1024`; HTML at most `BROWSER_CAPTURE_LIMITS.htmlChars` (5 MB, then the page cleaner's own limits, R101, R104, R107); `PAGE_MAX_RSS_BYTES = 1_536 * 1024 * 1024` (the browser's whole process tree, read each second). PDF: A4, `printBackground: true`, screen media (Open point D).
- One page capture at a time in the app; a second is refused (P59), never queued.
- Encrypted projects (R30, R50, R840): nothing of the page under the library's folder in the clear at any moment; the working folder is outside the library and gone before `lockProject` returns; the store uses FR-821's sealed `.tmp/capture-*` files.
- Every library change is one governed, audited `runMutation` (R26); audit details hold ids, the method, the platform `"other"`, the legal category and counts, never an address, title, basis or text (R177).
- Theme tokens; addresses, titles and reasons through `UserText`; never `innerHTML`; the stored HTML is shown nowhere (only ever through `SnapshotFrame`); the picture is the existing "Page screenshot".
- Every sentence a person reads is copied from "New sentences"; dates as stage 2 (R824).
- Pinned exactly (R218): `playwright-core` `1.65.1` (Apache-2.0, no dependencies; 13 Nov 2026, the newest at least two weeks old: the implementer checks again with `pnpm view playwright-core time`, a newer one goes to the coordinator), in `KEPT` (`build.mjs:74`), its `LICENSE` and `NOTICE` through the notices step (R165). Browser pin `158.0.8127.107` (Chrome for Testing Stable, 1 Dec 2026).
- macOS on Apple Silicon first; Linux x64 for tests; nothing for Windows, nothing that shuts it out.
- Commits end with the trailers of the session that makes them; no model name in any file or commit; push after each task.

## Review Focus

1. **The fetch reaches the computer or the home network.** A public address that redirects to `http://192.168.1.1/`, a page whose `<img>`, `fetch()`, `<iframe>` or WebSocket points at `127.0.0.1` or `169.254.169.254`, and a name whose DNS answer changes from public to private between two lookups (rebinding). Each must be refused at the connection, never reached. Pinned in Task 3 (`a redirect, a sub-resource, a frame and a WebSocket to a private address are refused at the proxy; the private server counts 0 connections`; `a name that resolves public then private is connected only to the address that was checked`).
2. **An encrypted project's page left readable on disk after a lock, a crash or a quit.** Pinned in Task 4 (`a lock during the fetch: before lockProject returns, the working folder is gone and no browser process holds it`; `a killed service leaves a folder that the next start removes without a key, and no browser process survives the pipe`).
3. **The downloaded browser replaced or tampered with between its check and its start.** Pinned in Task 2 (`one byte changed in the executable after install: the capture refuses with P26 and starts nothing`; `a file made group-writable or a symbolic link added: refused`).
4. **A page's script or markup reaching the app.** Pinned in Task 6 (`the stored HTML is the stripped one: no script, no event handler, no remote address with a query`) and Task 7 (`a page title of <img src=x onerror=…> shows as text in the result; no img element, no innerHTML`).
5. **A capture stored with the method switched off or on the wrong legal basis, or a page that never finishes holding the capture, the lock or the quit.** Pinned in Task 5 (`only a social-media default: refused before the browser starts, deny audited`), Task 6 (`method switched off during the fetch: nothing stored, the deny audited`) and Task 4 (`a page that never finishes loading ends at 90 s; lockProject and close return within 1 s while it loads`).

## What reuses what

**The browser binary. Recommended: Chrome Headless Shell from Chrome for Testing, 158.0.8127.107 (Stable).**

| | Chrome Headless Shell (CfT) | Full Chrome for Testing | Playwright's Chromium builds |
|---|---|---|---|
| Publisher | Google (Chrome for Testing, `storage.googleapis.com/chrome-for-testing-public/<version>/<platform>/…`) | Google, same place | Microsoft's CDN, a copy of Chrome for Testing pinned to each Playwright release (1.65: revision 1255 = 159.0.8154.6, a Beta-channel build) |
| Licence | Chromium's BSD-3-Clause, with the third-party licences in `LICENSE.headless_shell` inside the zip. Downloaded on demand from the publisher, not redistributed by us; run as a separate program (aggregation under R218) | the same | the same binaries |
| Download macOS arm64 / Linux x64 | **105,065,585 / 132,004,236 bytes** (unpacked 215 MB / 295 MB) | 200,359,156 / 208,053,173 bytes (unpacked 394 MB on the Mac) | about the same as CfT |
| Stable pinned address, known sha256 | yes: a fixed address per version, never replaced. Google publishes only md5 and crc32c, so the sha256 is taken by downloading and hashing, as for every pin in `toolpins.py` | yes | per Playwright revision; no published sha256 either |
| Fits our unpacker (`unpack.py`: no links) | **yes: 16 plain files, no links** | **no: 5 symbolic links in the `.app` framework**, which `unpack.py:35-40, 64` refuses | the Mac shell yes; the full browser no |
| macOS signing | not documented. The CfT README covers only the "damaged" message when a browser marks the zip quarantined; curl-style downloads (as the worker's) are not marked. The trial build reads the signature (`codesign -dv`) on the owner's Mac | the same; it is a `.app` | the same |
| Security updates | Stable gets a new version every one to two weeks (a major one every four). A pin moves by editing one entry in `toolpins.py` (address, size, sha256) and one constant in the service; the installed copy then reads "update available" (Open point A) | the same | only with a new Playwright release |

Not taken: full Chrome for Testing, because it is twice the size, has links our unpacker refuses on purpose, and brings a GUI the app never shows. Playwright's builds were not taken because they track Beta and come from a second publisher whose address scheme is not documented as stable. Driving an installed Chrome or Edge was not taken either: it is not always there, it carries the person's profile, and it has no pin. The Mac's own web view (recon option 2) was not taken: it is Mac-only and untestable here (R458).

**The library that drives it. Recommended: `playwright-core` 1.65.1 (Apache-2.0).**

| | `playwright-core` 1.65.1 | `puppeteer-core` 25.18.1 | Our own small DevTools-protocol client |
|---|---|---|---|
| Licence | Apache-2.0 | Apache-2.0 | ours (AGPL) |
| Size added | 14.0 MB unpacked, **no dependencies**; 1.64.1 is already in the lockfile for the UI's tests | 6.4 MB plus `chromium-bidi` 9.4 MB (pulls `zod`), `devtools-protocol` 3.8 MB, `ws`, and `@puppeteer/browsers` with `yargs` | near 0 (Node 22's own WebSocket, or the pipe) |
| Maintenance | monthly releases (Microsoft); drives Chrome for Testing in its own CI | frequent (Google); 25.18.1 targets Chrome 157, older than Stable | all ours: frames, crashes, lazy pages, full-page pictures, lifecycle |
| Request control | `context.route`, `request`/`response` events, a `proxy` option with user name and password, `serviceWorkers: "block"`, `acceptDownloads: false`, `launchPersistentContext(userDataDir)` | `setRequestInterception`, a proxy only by argument (no credentials) | by hand (`Fetch.enable`) |
| PDF / full-page picture | `page.pdf()` (Chromium), `screenshot({ fullPage, clip })` | the same | `Page.printToPDF`, `Page.captureScreenshot` by hand |
| Limits | `chromiumSandbox` defaults to false (we set true); redirects and service-worker requests are not seen by `route`, so the proxy is the enforcement point | sandbox on by default; same blind spots | everything to build |

Not taken: `puppeteer-core` (more weight in dependencies, an older target, no proxy credentials) and our own client (the hard parts are exactly what a maintained library solves; R825 asks for reuse). The filtering proxy is written here (about 200 lines on `node:http` and `node:net`): the existing proxy packages decide where to connect after their own lookup, and the check must sit between our lookup and our connect.

**Existing code each task builds on:**
- Optional tools: `services/media-worker/ao_worker/toolpins.py` (`Component`, `Download`, `Tool`, `COMPONENTS`, `TOOLS`), `tools.py` (`install_component` :469-535: staging, verify, unpack, `_strip_quarantine` :433, self-check, `_swap` :538; `remove_component` :554; `sweep` :403; `catalogue` :342; `component_status` :218), `fetch.download` (hosts allow-list, size, sha256), `unpack.extract_zip`; the service's `routes/tools.ts` (`MESSAGES`, `requireShell`, the job map); `@ao/shared` `TOOL_IDS` (`api/tools.ts:17`); UI `ToolsSetup.tsx` (`GROUPS` :40), `FirstUseTools.tsx` (`ACTIVITIES` :65), `MissingToolNotice.tsx` (`TOOL_SENTENCE`, `missingToolOf`, `toolsHref`); `AO_TOOLS_DIR` from `apps/desktop/src-tauri/src/helper_env.rs:90`.
- The address rule: `address_allowed`, `v4_allowed` and their tests (`library_window.rs:531-588`, `:2875-2925`); `checked_address` (:755-785) as the model for "resolve, check all, connect to the checked one".
- The capture door: `requireUnlocked`, `checkCaptureAllowed` (`packages/library/src/source-actions.ts:22`), `authorizeProcessing`, `state.captureStopping` (`state.ts:822`), `state.startWork` (:658), `closeLibrary` (:1713), `lockEncryptedNow` (:2886); the browser capture route (`routes/capture.ts:435-459`) and its `capture.progress` event.
- The lock: `lockStopOf` (`packages/library/src/repo/projects.ts:708`, aborted synchronously inside `lockProject` :647-650); FR-825's engine rule as the model.
- Storing: `captureBrowserPage` (`capture/browser-capture.ts:121-228`, with FR-821's sealed `.tmp/capture-*` and `projectDataKey`), `stripHtmlSnapshot` and its pool (:242-341), `repo.createSource`, `repo.recheckSource`, `cleanAddress` (`core/capture/platforms.ts:241`), `classifyUrl`, `Provenance.platformSnapshot` (`core/model/source.ts:45`).
- Stage 2 (consumed, by name from its plan): `legalBasisFor`, `WEB_PAGE_LEGAL_CATEGORY`, `LegalChoice` (its Task 1); `pageTextApplies`, `pageTextNeeded`, the background text job of R847 and its awaitable (named in `task-P2S2-t2-fix-report.md`), `addDerivedText` (Task 2); `extractHtmlString`, `PAGE_DECLARED` (Task 3); the Governance web-page field and `captureNeeds` (Task 1).
- Screens: `Capture.tsx` (the links form :1140-1192, the profile form :1286), `Hint`, `FieldError`, `UserText`; `SourceDetail.tsx` (`picturesOf`, `PICTURE_LABELS` :173, `ReaderLink` :538); `ReaderLink.tsx` ("Read the PDF", any original PDF); `GovernanceSettings.tsx` `CaptureMethods` (:818-899), `governanceModel.ts` (`CAPTURE_LABEL` :42, `WEB_CAPTURE_METHODS` :61).
- Builds: `apps/library-service/scripts/build.mjs` (`KEPT` :74, `LAYOUT` :47, the smoke script), `.github/workflows/desktop-macos.yml` (the build request file `apps/desktop/mac-build-request.json`; ad-hoc signed, `hardenedRuntime: false` in `tauri.macos.conf.json`).
- Tests: `makeKit`, `makeProject`, `auditEvents`, `seams.crashAt`; the write-recording harness of `browser-capture-sealed.test.ts`; e2e `libraryWithProject`; the worker's local file server for pins.

## Where the browser's files live (decision 38, planned as recommended)

- `pageWorkRoot(appConfigDir: string): string` in `packages/library/src/capture/page-fetch/work.ts` is THE one place: it returns `<appConfigDir>/page-work` (inside the app's private data folder, outside every library). Changing decision 38 means changing this function and its test. It does not use `os.tmpdir()`: on the Mac the service is not given `TMPDIR` (`helper_env.rs:147`), so `os.tmpdir()` would be the shared `/tmp`.
- Each capture gets `<root>/<pid>-<uuid>/` (mode 0700) holding `profile/`, `home/`, `tmp/` and `browser.pid`. All three are used for every project, encrypted or not, so there is one path to test.
- The folder is removed: at the capture's end, whatever the ending; synchronously at an encrypted project's lock (a listener on `lockStopOf`), before `lockProject` returns; at the library's close or move; at the service's quit; and at every service start by `sweepPageWork(root)`. The sweep needs no key: it kills a leftover browser only if `browser.pid` names a live process whose command line holds that folder's path, and removes every folder whose pid is not this process.
- The outputs (PNG, PDF, HTML) never touch this folder. They come back as `Buffer`s over the pipe and go to the store through FR-821's sealed temporary files.

## Windows later (nothing built)

The same zip exists for `win64` (129,064,493 bytes) and `playwright-core` supports Windows. What would differ: `pageWorkRoot` under `%LOCALAPPDATA%`, with an ACL in place of mode 0700; killing a process tree by `taskkill /T /F` in place of a signal to the process group; Defender in place of Gatekeeper; `ps` replaced for the memory reading. The proxy, the address rule, the limits and the store are the same.

## Decomposition and process weights

The coordinator's cut is kept with two changes. "The fetch" is split into the address rule with its proxy (Task 3) and the browser's run with its endings (Task 4): a reviewer can reject the first while approving the second, and the first is the security core. "The browser as an optional tool" follows the trial (Task 2) instead of preceding it: the trial needs the pin and the install, and Task 2 adds the offer, the start-time check, update and removal. Task 5 needs nothing of Tasks 1–4 and may be built beside Tasks 3 and 4.

| Task | Weight (R825) | Why | Smaller model? |
|---|---|---|---|
| 1 Trial build | lighter | one download and one browser start; nothing enters a library | no: the Mac failure mapping needs judgement |
| 2 The browser as an optional tool | lighter | the tools path exists; the tamper test is pinned | no |
| 3 The address rule and the proxy | FULL | a fault exposes the computer and the home network to a stranger's page (in doubt, the full one) | no |
| 4 The browser's run and its endings | FULL | a locked project's page and the lock | no |
| 5 The method and the legal basis | FULL | the policy engine's decisions | no |
| 6 Storing the page | FULL | encryption, the audit log, governed changes | no |
| 7 The address box and the source | lighter | a screen over governed routes | yes |
| 8 Scenario and the owner's list | routine | a test and a list | yes |

---

### Task 1: The trial build

**Process:** lighter (see table).

**Files:**
- Modify: `services/media-worker/ao_worker/toolpins.py` (`PAGE_BROWSER` component; `Download.executables`), `tools.py` (status branch `page-browser`; per-download executables; `files.json` manifest; the self-check's failure codes); Test: `services/media-worker/tests/test_page_browser_pin.py`
- Modify: `packages/shared/src/api/tools.ts` (`"page-browser"` in `TOOL_IDS`), `packages/library/package.json` (`playwright-core` `1.65.1`), `apps/library-service/scripts/build.mjs` (`KEPT`)
- Create: `packages/library/src/capture/page-fetch/browser.ts`, `work.ts` (+ tests); `apps/library-service/src/routes/page-trial.ts` (+ `page-trial-routes.test.ts`); `packages/ui/src/components/PageBrowserTrial.tsx` (+ test), placed at the end of `ToolsSetup.tsx`
- Modify: `.github/workflows/desktop-macos.yml` (one step after the launch check: `node apps/library-service/scripts/page-trial.mjs` against the built folder, real download)

**Interfaces:**
- Produces:
```ts
// page-fetch/work.ts
export function pageWorkRoot(appConfigDir: string): string;               // <appConfigDir>/page-work
export interface WorkFolder { path: string; profile: string; home: string; tmp: string; removeSync(): void }
export function makeWorkFolder(root: string): Promise<WorkFolder>;        // 0700, "<pid>-<uuid>"
export function sweepPageWork(root: string): Promise<{ removed: number; killed: number }>;
// page-fetch/browser.ts
export const PAGE_BROWSER_VERSION = "158.0.8127.107";
export interface BrowserFound { executable: string; version: string; folder: string; source: "managed" | "override" }
export function locateBrowser(toolsDir: string, env: NodeJS.ProcessEnv): Promise<BrowserFound | undefined>; // AO_PAGE_BROWSER_BIN override, as AO_YTDLP_BIN
export type BrowserStartFailure = "quarantined" | "killed" | "wrong-arch" | "not-executable" | "no-answer" | "crashed";
export function launchArgs(work: WorkFolder, proxy?: { server: string; username: string; password: string }): { args: string[]; env: Record<string, string> };
export interface TrialResult { version: string; pdfBytes: number; pdfPages: number; pictureWidth: number; pictureHeight: number; pictureBase64: string; seconds: number;
  signature: string; quarantined: boolean }
export const TRIAL_PAGE_URL = "https://example.com/";
export function runTrial(found: BrowserFound, root: string): Promise<TrialResult>; // throws TrialError { code: BrowserStartFailure | "page-not-loaded" | "no-pdf" | "no-picture" }
// routes (desktop shell only, requireShell)
POST /tools/page-browser/trial → { trialId }; GET /tools/page-browser/trial → { running: boolean; result?: TrialResult; error?: { code; message } }
```
Decisions:
- The pin: `PAGE_BROWSER = Component(id="page-browser", name="Browser for saving web pages (Chrome Headless Shell)", version="158.0.8127.107", licence="BSD-3-Clause (Chromium), with the licences in LICENSE.headless_shell", kind="pinned", root="tools", folder="page-browser", hosts=("storage.googleapis.com",))`. Its downloads: macos-arm64 = the `mac-arm64` zip, size 105_065_585, `unpacked=240_000_000`; linux-x64 = the `linux64` zip, size 132_004_236, `unpacked=320_000_000`; both with `extract_all_under="browser"` and `executables=("browser/chrome-headless-shell-<plat>/chrome-headless-shell", …the .dylib/.so files)`. macos-x64 is `Unavailable` (Intel builds off, R169). **The implementer downloads each zip once and writes its sha256** (as the file's header says every pin was checked), and records the date.
- `Tool(id="page-browser", group="capture", …)` with P18–P21.
- The manifest `files.json` (`{ "<relative path>": { "sha256", "size" } }`) is written in staging after the unpack and before the swap.
- The self-check runs `<exe> --version` and reads the last `\d+\.\d+\.\d+\.\d+`. Its failures map to worker codes `BROWSER_QUARANTINED` (the attribute is still there after `_strip_quarantine`), `BROWSER_KILLED` (ended by SIGKILL), `BROWSER_WRONG_ARCH` (errno 86 or ENOEXEC) and `BROWSER_NOT_EXECUTABLE` (EACCES). The service's `MESSAGES` gives P8–P11.
- The trial launches without the proxy of Task 3. A `context.route` allows only `TRIAL_PAGE_URL`'s host and aborts every other request. Nothing goes into a library. The PDF is checked with `pdfjs-dist` (page count). The picture is returned for display only. The working folder is removed at the end. `signature` is the `Authority=` or `Signature=adhoc` line of `/usr/bin/codesign -dv` on macOS, and "not checked" elsewhere.

- [ ] **Step 1: Write the failing tests**
```python
def test_page_browser_pin_is_one_zip_per_platform_from_the_pinned_host(): ...  # size, 64-hex sha256, host storage.googleapis.com, mac-x64 Unavailable
def test_install_from_a_local_server_writes_files_json_and_makes_the_executables_0755(): ...
def test_a_zip_with_a_link_is_refused_TOOL_ARCHIVE_UNSAFE(): ...
def test_self_check_maps_sigkill_to_BROWSER_KILLED_and_errno_86_to_BROWSER_WRONG_ARCH(): ...  # stand-in programs
```
```ts
it("pageWorkRoot is <config>/page-work and never under os.tmpdir() or a library", …)
it("sweepPageWork removes folders of dead pids and kills a leftover browser only when its command line holds that folder", …)
it("launchArgs carries the mock keychain, no QUIC, the WebRTC policy, the resolver rule and HOME/TMPDIR inside the work folder", …)
it("runTrial with the test browser makes a PDF of 1 page and a 1280-wide picture of a local fixture; nothing is left in the work root", …)  // AO_TEST_PAGE_LOOPBACK, fixture in place of TRIAL_PAGE_URL via the test seam
it("each TrialError code answers its own sentence P8–P16", …)
it("the trial routes answer 403 to an extension token", …)
it("the trial panel shows P1–P3, then P5 with the picture, the details lines P6 and P7; a failure shows its sentence", …)
```
- [ ] **Step 2: Run to verify they fail** — `cd services/media-worker && python -m pytest tests/test_page_browser_pin.py`; `pnpm --filter @ao/library exec vitest run src/capture/page-fetch/`; `pnpm --filter @ao/library-service exec vitest run src/page-trial-routes.test.ts`; `pnpm --filter @ao/ui exec vitest run src/components/PageBrowserTrial.test.tsx` → FAIL.
- [ ] **Step 3: Implement** as declared. The panel goes at the end of the Optional tools screen, under the heading P1.
- [ ] **Step 4: Run the same commands** → PASS. Also `tests/test_tools.py` unchanged and passing, and `pnpm -r typecheck`. Build the service folder (`node apps/library-service/scripts/build.mjs --out <scratch>`) and confirm that `node_modules/playwright-core` and its licence are in it and that `page-trial.mjs` makes a PDF there on Linux.
- [ ] **Step 5: Commit** `feat: trial — download the page browser and make one PDF (stage 3, T1)`; push. The coordinator then raises `apps/desktop/mac-build-request.json` and gives the owner the steps under "Nobody can test this here", part 1.

---

### Task 2: The browser as an optional tool

**Process:** lighter.

**Files:**
- Modify: `packages/ui/src/components/FirstUseTools.tsx` (`ACTIVITIES`: P23), `MissingToolNotice.tsx` (`TOOL_SENTENCE["page-browser"]`: P22), `screens/ToolsSetup.tsx` (it shows in group `capture`; no new code beyond the id)
- Create: `packages/library/src/capture/page-fetch/verify.ts` + `verify.test.ts`
- Test: `packages/ui/src/components/FirstUseTools.test.tsx`, `MissingToolNotice.test.tsx`

**Interfaces:**
- Consumes: Task 1 `locateBrowser`, `PAGE_BROWSER_VERSION`, `files.json`.
- Produces:
```ts
export type BrowserCheck = { ok: true; found: BrowserFound } | { ok: false; code: "not-installed" | "outdated" | "changed" };
export function checkBrowserBeforeStart(toolsDir: string, env: NodeJS.ProcessEnv): Promise<BrowserCheck>;
```
Decisions: before EVERY start, the service checks `files.json` against the folder. Every file must be listed (and nothing unlisted), be a regular file (no link), be owned by the current user, have no group or other write bit, have the listed size, and, for the executable and every `.dylib`/`.so`, have the listed sha256. Anything else gives `changed` (P26). A managed version that is not `PAGE_BROWSER_VERSION` gives `outdated` (P25, Open point A (a)), and the tools screen's existing "update available" applies. An override (`AO_PAGE_BROWSER_BIN`) is not hashed and is used as found, like other overrides. Removal is the existing `tool.remove`. The residual window (a file changed by the same user between this check and the start) is accepted: such a process could change the app itself.

- [ ] **Step 1: Write the failing tests**
```ts
it("one byte changed in the executable after install: the capture refuses with P26 and starts nothing", …)
it("a file made group-writable or a symbolic link added: refused", …)
it("a file added that files.json does not list: refused; a missing files.json: refused", …)
it("an installed 157.x with the pin at 158.0.8127.107: outdated (P25), nothing started", …)
it("hashing the executable and libraries of a 215 MB install takes under 2 s on the test machine (measured, reported)", …)
it("the first-use dialogue offers P23 with the browser pre-selected; the missing-tool notice says P22 with the link", …)
```
- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/library exec vitest run src/capture/page-fetch/verify.test.ts`; `pnpm --filter @ao/ui exec vitest run src/components/FirstUseTools.test.tsx src/components/MissingToolNotice.test.tsx` → FAIL.
- [ ] **Step 3: Implement** as declared.
- [ ] **Step 4: Run the same commands** → PASS; `src/screens/ToolsSetup.test.tsx` passing; `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat: the page browser as an optional tool, checked before every start (stage 3, T2)`; push.

---

### Task 3: The address rule and the filtering proxy

**Process:** FULL.

**Files:**
- Create: `packages/library/src/capture/page-fetch/address.ts`, `proxy.ts`, `address.test.ts`, `proxy.test.ts`

**Interfaces:**
- Produces:
```ts
export function addressAllowed(ip: string, allowLoopback: boolean): boolean;   // the shell's rule, exactly
export const PAGE_FETCH_PORTS: readonly number[] = [80, 443];
export type Refusal = "private-address" | "port" | "unresolved" | "too-many-requests" | "too-much-data" | "scheme";
export interface ProxyStats { requests: number; bytes: number; refused: Array<{ reason: Refusal; mainFrame: boolean }> }
export interface FetchProxy { server: string; username: string; password: string; stats(): ProxyStats; isMainRefused(url: string): Refusal | undefined; close(): void }
export function startFetchProxy(o: { allowLoopback: boolean; resolve?: (host: string) => Promise<string[]>; maxBytes: number; maxRequests: number }): Promise<FetchProxy>;
```
Decisions: the proxy listens on `127.0.0.1:0` and requires a random user name and password for each capture (407 without them). It handles `CONNECT host:port` (a tunnel; no TLS interception, so the browser checks certificates itself) and absolute-URI `GET`/`POST`/… for plain http. For each request: is the port in `PAGE_FETCH_PORTS`; resolve the host with `dns.lookup(all: true)` (or a literal); is EVERY address allowed; then connect with `net.connect({ host: <the first checked address> })`, never to the name. The proxy counts bytes both ways and stops at `maxBytes`. The address rule is ported from `v4_allowed`/`address_allowed` line by line, and both Rust test tables are copied as they stand. `isMainRefused` lets Task 4 tell a refused page from a refused part.

- [ ] **Step 1: Write the failing tests**
```ts
it("addressAllowed refuses every address of the shell's first table and allows its public ones; loopback only with allowLoopback", …)
it("addressAllowed holds the shell's transition, reserved and documentation table, inside and just outside each range", …)
it("a redirect, a sub-resource, a frame and a WebSocket to a private address are refused at the proxy; the private server counts 0 connections", …)
  // a fixture "public" server (allowLoopback seam: only its port treated as public) whose page loads <img src=http://10.0.0.1>, fetch(), <iframe>, new WebSocket, and a 302 to 192.168.1.1
it("a name that resolves public then private is connected only to the address that was checked", …)  // resolver stand-in answers A then B; the socket's remoteAddress is A
it("a name with one private address among public ones is refused whole", …)
it("port 8080 and port 22 are refused; 80 and 443 pass", …)
it("without the proxy credentials: 407, nothing resolved", …)
it("after 100 MB the tunnel ends and stats().refused has too-much-data; after 2,000 requests, too-many-requests", …)
it("the proxy never logs a host or an address", …)
```
- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/library exec vitest run src/capture/page-fetch/address.test.ts src/capture/page-fetch/proxy.test.ts` → FAIL.
- [ ] **Step 3: Implement** as declared.
- [ ] **Step 4: Run** → PASS; `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat(library): every request of the page browser checked against the private-address rule (stage 3, T3)`; push.

---

### Task 4: The browser's run for one page, its limits and its endings

**Process:** FULL.

**Files:**
- Create: `packages/library/src/capture/page-fetch/fetch.ts` + `fetch.test.ts`, `fetch-endings.test.ts`
- Create: `apps/library-service/src/page-captures.ts` + `page-captures.test.ts`; Modify: `apps/library-service/src/state.ts` (field `pageCaptures`; `sweepPageWork` at start; `endAll("close")` in `closeLibrary` and at a move; `endAll("quit")` in the service's close)

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
```ts
export type PageNote = "picture-cut" | "pdf-cut" | "still-loading" | "data-limit" | "parts-refused" | "error-status" | "looks-blocked" | "pdf-too-large" | "picture-too-large" | "html-too-large";
export interface FetchedPage { requestedUrl: string; finalUrl: string; status: number; redirects: number; title: string; html?: string; pdf?: Buffer; png?: Buffer;
  pngSize?: { width: number; height: number }; pdfPages?: number; notes: PageNote[]; browserVersion: string }
export type FetchEnd = "private-address" | "port" | "no-answer" | "budget" | "memory" | "download" | "crashed" | "start-failed" | "stopped" | "locked" | "closed";
export class PageFetchEnded extends Error { constructor(public end: FetchEnd, public detail?: BrowserStartFailure) }
export function fetchPage(url: string, o: { found: BrowserFound; workRoot: string; allowLoopback: boolean; stop: AbortSignal; noSandbox?: boolean }): Promise<FetchedPage>;
// service
export class PageCaptures {
  start(s: Session, projectId: string, run: (stop: AbortSignal) => Promise<void>): string;   // captureId; 409 PAGE_CAPTURE_RUNNING (P59) while one runs
  stop(captureId: string): void; endAll(why: "close" | "quit"): void; running(): { captureId: string; projectId: string } | undefined;
}
```
Decisions:
- The run: `chromium.launchPersistentContext(work.profile, { executablePath, args, env, proxy, chromiumSandbox: true, … })` as in Global Constraints. `goto(url, { waitUntil: "load", timeout: PAGE_NAV_TIMEOUT_MS })`. If the response never comes, the run ends `no-answer`. If it commits but `load` does not come, the page is saved as it is with `still-loading`. Then the run waits for network quiet up to `PAGE_SETTLE_MS`, scrolls to the bottom in steps up to `PAGE_SCROLL_MS` or the picture limit, and returns to the top. Then it takes the picture (`fullPage`, clipped at 16,384 px → `picture-cut`), the PDF (`pageRanges: "1-100"` when longer → `pdf-cut`) and `page.content()`.
- A refused main address → `private-address` or `port`. Refused parts → `parts-refused`. A main status ≥ 400 → `error-status` (Open point B (a)). Status 401/403/407/429/451, or fewer than 200 characters of visible text → `looks-blocked`. A navigation that becomes a download → `download`.
- New pages (pop-ups) are closed at once. Dialogs are dismissed.
- Memory: the process tree's resident size is read each second (`ps -A -o pid=,ppid=,rss=`); above the limit the run ends `memory`.
- **Every ending runs one `finish()`**: SIGKILL to the browser's process group, `work.removeSync()`, `proxy.close()`, and nothing more is stored. The stop signal is the person's Stop, the budget timer, `endAll`, and for an encrypted project `lockStopOf(projectId)`. That signal's `abort` listener calls `finish()` synchronously, so the folder is gone before `lockProject` returns (FR-825's rule, R840).
- A move or a quit is not held (R847's measure).

- [ ] **Step 1: Write the failing tests** (the test browser: Playwright's own headless shell on Linux, through `AO_PAGE_BROWSER_BIN`; fixtures on loopback with the test switch)
```ts
it("a fixture article: picture 1280 wide, PDF of its pages, the HTML, status 200, title, no notes", …)
it("a lazy page loads its images while scrolled; a 40,000 px page gives a 16,384 px picture with picture-cut", …)
it("a page of 150 printed pages gives 100 PDF pages with pdf-cut", …)
it("a page that never finishes loading ends at 90 s; lockProject and close return within 1 s while it loads", …)
it("a lock during the fetch: before lockProject returns, the working folder is gone and no browser process holds it", …)  // checked synchronously after the call, via fs and ps
it("Stop, close, quit and a browser crash each end the run, remove the folder and store nothing", …)
it("a killed service leaves a folder that the next start removes without a key, and no browser process survives the pipe", …)  // child process with SIGKILL; within 5 s no process holds the folder
it("a page asking for downloads, notifications, the camera or geolocation gets none; a pop-up is closed", …)
it("a page that allocates without end ends with memory and nothing is stored", …)
it("after a run, nothing new under HOME, os.tmpdir() or the library's folder; only the work root was written", …)
it("a 401 page is saved with looks-blocked; a 404 page with error-status", …)
it("a second capture while one runs answers 409 PAGE_CAPTURE_RUNNING", …)
```
- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/library exec vitest run src/capture/page-fetch/fetch.test.ts src/capture/page-fetch/fetch-endings.test.ts`; `pnpm --filter @ao/library-service exec vitest run src/page-captures.test.ts` → FAIL.
- [ ] **Step 3: Implement** as declared.
- [ ] **Step 4: Run** → PASS, three times each (are they steady?); `src/lock-during-zotero.test.ts` and FR-825's lock tests passing; `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat: one page opened in the page browser, bounded, ended at a lock, a close or a quit (stage 3, T4)`; push.

---

### Task 5: The capture method and the web-page legal basis

**Process:** FULL.

**Files:**
- Modify: `packages/core/src/model/source.ts:33` (`"page_fetch"`), `packages/library/src/capture/legal-basis.ts` (stage 2's; add `pastedPageBasis`), `packages/ui/src/screens/governanceModel.ts` (`CAPTURE_LABEL.page_fetch` P27; `WEB_CAPTURE_METHODS` gains it; `captureNeeds`), `GovernanceSettings.tsx` (N2 changed to P28; P29)
- Test: `packages/core/src/governance/engine.test.ts`, `packages/library/src/capture/legal-basis.test.ts`, `packages/ui/src/screens/GovernanceSettings.test.tsx`

**Interfaces:**
- Consumes: stage 2 Task 1 `legalBasisFor`, `LegalChoice`, `WEB_PAGE_LEGAL_CATEGORY`.
- Produces:
```ts
export function pastedPageBasis(policy: Pick<GovernanceConfig, "consent"> | null | undefined, given?: string): LegalChoice; // category "given" | "web-page" | "none"; never "social-media-borrowed"
export async function preflightPastedPage(repo: Repo, projectId: string, url: string, given?: string): Promise<LegalChoice>;
  // requireUnlocked first; checkCaptureAllowed(repo, projectId, [url], ["page_fetch"]); then the engine's store decision with the chosen basis
  // ({ op: "capture.preflight" }: a deny audited, an allow not); throws PolicyDeniedError with the engine's reason
```
Decisions: the platform asked is `"other"` (Task 6 refuses platform addresses before this). `captureNeeds` adds P29 when `page_fetch` is ticked, the rules need a basis for identifiable data, and no web-page default is set (a social-media default does not count).

- [ ] **Step 1: Write the failing tests**
```ts
it("page_fetch is a capture method; a project's existing rules do not include it; the engine denies it until ticked", …)
it("only a social-media default: refused before the browser starts, deny audited", …)  // pastedPageBasis → none; preflight throws; one deny event; JSON of the event lacks the address
it("web-page default or a given basis: allowed; a zero-width given basis counts as none", …)
it("Governance: P27 ticks page_fetch as a loosening with a reason; P28 is the web-page field's label; P29 shows while needed", …)
```
- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/core exec vitest run src/governance/engine.test.ts`; `pnpm --filter @ao/library exec vitest run src/capture/legal-basis.test.ts`; `pnpm --filter @ao/ui exec vitest run src/screens/GovernanceSettings.test.tsx` → FAIL.
- [ ] **Step 3: Implement** as declared.
- [ ] **Step 4: Run** → PASS; `src/governance/schema.test.ts src/governance/merge.test.ts` passing; `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat: pasted addresses are their own capture method, on the web-page legal basis only (stage 3, T5)`; push.

---

### Task 6: Storing the page

**Process:** FULL.

**Files:**
- Create: `packages/library/src/capture/page-capture.ts` + `page-capture.test.ts`, `page-capture-sealed.test.ts`
- Modify: stage 2's `capture/page-text.ts` (`pageTextApplies` and `pageTextNeeded` accept `captureMethod` `page_fetch`)
- Create: `apps/library-service/src/routes/page-capture.ts` + `page-capture-routes.test.ts`; register in `server.ts`; `packages/shared/src/api/page-capture.ts` (types, `PAGE_CAPTURE_TEXT` P30–P66)

**Interfaces:**
- Consumes: Task 4 `fetchPage`, `PageCaptures`; Task 5 `preflightPastedPage`; stage 2 `extractHtmlString`, `PAGE_DECLARED`, the background text job and its awaitable; `stripHtmlSnapshot`; FR-821's sealed temporary files.
- Produces:
```ts
export interface PastedPageResult { sourceId: string; notes: PageNote[]; htmlNote?: string }
export async function capturePastedPage(repo: Repo, projectId: string, url: string, o: { legalBasis?: string; fetch: (stop: AbortSignal) => Promise<FetchedPage>; stop: AbortSignal }): Promise<PastedPageResult>;
// routes (desktop shell only; 423 for a locked project before anything)
POST /projects/:id/page-capture { url, legalBasis? } → { captureId }      // 400 P39/P42; 403 engine reason (P65); 409 P59; 409 TOOL_NOT_INSTALLED "page-browser"; 409 P25/P26
POST /projects/:id/page-capture/:cid/stop → 204
GET  /projects/:id/page-capture → { running?: { captureId; phase: "opening" | "saving" }; last?: PageCaptureOutcome }
// capture.progress: { kind: "page", projectId, captureId, phase, finished, sourceId?, notes?, end?: FetchEnd, reason? }
```
Decisions:
- Address checks, in order: `isWebAddress` and no credentials (the existing sentences); `classifyUrl(url).platform !== "other"` → P42. Then `preflightPastedPage`, `checkBrowserBeforeStart`, `PageCaptures.start`.
- After the fetch, `checkCaptureAllowed(…, ["page_fetch"])` is asked AGAIN before the store (R42). Then: the HTML through `stripHtmlSnapshot` (a refusal gives `htmlNote`, and the picture and the PDF are still kept); the three files written sealed (encrypted project) or 0600 to `.tmp/capture-*`; ONE `repo.createSource`; `repo.recheckSource`.
- The draft: type `webpage`; title from `extractHtmlString`, else the page's title, else host and path; creators, `issued` and `container` as stage 2's Task 3 with `PAGE_DECLARED` evidence; `identifiers.url` = `cleanAddress(finalUrl)`; platform `"other"`.
- The originals: `screenshot` (png, label `page screenshot {day}`), `page-pdf` (`application/pdf`, label `page PDF {day}`), `html-snapshot` (label `page snapshot {day}`).
- Provenance: `captureMethod: "page_fetch"`, `originalUrl: cleanAddress(requestedUrl)` (never the address as given, R391 f), `tool: { name: "chrome-headless-shell", version }`, `access: "public"`, `legal.basis` from `pastedPageBasis`, `identifiable` from the policy, and `platformSnapshot: { kind: "page-fetch", requestedUrl, finalUrl (both cleaned), status, redirects, driver: "playwright-core 1.65.1", viewport: "1280x800", notes }`.
- The audit details: `{ method: "page_fetch", legalCategory }`.
- The text follows in the background as stage 2's R847 job (the predicate widened).
- The answer arrives through the event. GET keeps the last outcome for a reloaded screen while the library stays open.

- [ ] **Step 1: Write the failing tests**
```ts
it("a pasted fixture page becomes one webpage source with screenshot, page-pdf and html-snapshot originals and page_fetch provenance", …)
  // originalUrl and platformSnapshot.finalUrl cleaned (a ?token= dropped); status, redirects, browser version recorded; one createSource audit event, details {method, legalCategory} only
it("the stored HTML is the stripped one: no script, no event handler, no remote address with a query", …)
it("method switched off during the fetch: nothing stored, the deny audited", …)
it("legal basis removed from the rules during the fetch: the store is refused with the engine's reason", …)
it("an encrypted project: no plain byte of the page under the library's folder at any moment; nothing in library.sqlite, -wal, -shm", …)  // FR-821's write recorder
for (const point of ["before-changes", "before-audit", "before-marker-delete"]) it(`a crash at ${point} leaves the source or nothing once reopened`, …)
it("the page's text and declared details arrive through stage 2: a page-text child of the html-snapshot after the awaitable; title and site from the page", …)
it("a lock between the fetch and the store: nothing stored, the buffers dropped, the sealed temp folder gone", …)
it("a YouTube address answers 400 with P42; an address with a user name answers the existing sentence", …)
it("routes: 423 locked before anything; 403 for an extension token; GET after a reload gives the last outcome; stop answers 204 and the event says stopped", …)
```
- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/library exec vitest run src/capture/page-capture.test.ts src/capture/page-capture-sealed.test.ts`; `pnpm --filter @ao/library-service exec vitest run src/page-capture-routes.test.ts` → FAIL.
- [ ] **Step 3: Implement** as declared.
- [ ] **Step 4: Run** → PASS; stage 2's `page-text.test.ts`, `browser-capture-sealed.test.ts`, `browser-capture-legal.test.ts` passing; `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat: a pasted address stored as a picture, a PDF and the stripped page, governed and sealed (stage 3, T6)`; push.

---

### Task 7: The address box, the source's view, and the trial removed

**Process:** lighter.

**Files:**
- Create: `packages/ui/src/components/PastePage.tsx`, `PastePage.css`, `PastePage.test.tsx`; `packages/ui/src/api/pageCapture.ts`
- Modify: `packages/ui/src/screens/Capture.tsx` (`<PastePage>` after the profile form), `SourceDetail.tsx` (`PICTURE_LABELS` unchanged; the "Page screenshot" picture first for a `page_fetch` source), `packages/ui/src/test/captureService.ts` (stand-ins)
- Delete: `routes/page-trial.ts`, `PageBrowserTrial.tsx` and their tests, the trial sentences P1–P7 and P13–P17, and the CI trial step (P8–P12 stay as the browser's start failures)

**Interfaces:**
- Consumes: Task 6 routes and event; Task 2 `TOOL_NOT_INSTALLED` with `"page-browser"`; Task 5 rules (`captureMethods` from the governance read already on the screen).

Decisions: the box shows P34 in place of the form when `page_fetch` is off. It shows P24 with the download size from the catalogue when the browser is not installed (pressing it starts `tool.install`, with the progress inline). The legal-basis field (P37) shows only when the rules need it and give no web-page default. Notes after a save are shown one per line (P44–P56). `looks-blocked` shows P56 with the extension's pairing link. "Open" is the existing "Read the PDF" link in the source's details.

- [ ] **Step 1: Write the failing tests**
```ts
it("method off: P34 and no form; on: P30–P33 and the field", …)
it("not installed: P24 with “about 105 MB”, the download's progress, then the form", …)
it("a save: P35 then P36 with the link to the source; notes as P44–P56; a blocked page shows P56", …)
it("each refusal and end shows its sentence (P38, P42, P43, P45, P48, P52, P57–P65)", …)
it("a page title of <img src=x onerror=…> shows as text in the result; no img element, no innerHTML", …)
it("the source's details show the page screenshot and “Read the PDF”", …)
it("the Optional tools screen has no trial section and the trial route answers 404", …)
```
- [ ] **Step 2: Run to verify they fail** — `pnpm --filter @ao/ui exec vitest run src/components/PastePage.test.tsx src/screens/Capture.test.tsx src/screens/SourceDetail.test.tsx src/screens/ToolsSetup.test.tsx` → FAIL.
- [ ] **Step 3: Implement** as declared.
- [ ] **Step 4: Run** → PASS; `pnpm lint:css && pnpm lint:colours`; `pnpm -r typecheck`.
- [ ] **Step 5: Commit** `feat(ui): Save a web page on the Capture screen; the trial removed (stage 3, T7)`; push.

---

### Task 8: A browser scenario and the owner's checks

**Process:** routine; may go to a smaller model.

**Files:** Create `e2e/paste-page.spec.ts`, `tests/fixtures/pages/pasted/` (an article with `citation_*`, a lazy image, an `<img>` and a `fetch()` to a second loopback port standing for a private address); Modify `e2e/fixtures.ts` (service started with `AO_TEST_PAGE_LOOPBACK=1` and `AO_PAGE_BROWSER_BIN` = Playwright's installed headless shell), `docs/owner-checklist.md` ("Saving a pasted address (stage 3)").

- [ ] **Step 1: Write the scenario** (Chromium only; sentences imported from `@ao/shared`). The steps:
  1. A project whose rules need a basis, with a web-page default. P34 shows. Tick "Pasted addresses" on Governance, then paste the fixture → P36. The source shows the picture and "Read the PDF", and the reader opens the PDF. Searching a rare word finds the page.
  2. The "private" port's server counts 0 requests and the result shows P44.
  3. A page that never loads; press Stop → P60.
  4. With only a social-media default → P38 and nothing stored.
- [ ] **Step 2: Run** `pnpm e2e -- --project=chromium e2e/paste-page.spec.ts` → PASS. A product defect stays as a failing test and is reported (R289 d).
- [ ] **Step 3: Write the owner's checks** (from "Nobody can test this here", part 2).
- [ ] **Step 4: Commit** `test(e2e): a pasted page saved; owner's Mac checks (stage 3, T8)`; push.

---

## New sentences

`{n}`, `{w}`, `{h}`, `{s}` numbers; `{size}` as the tools screen formats it; `{status}` the answer's number; `{reason}` the engine's text and `{note}` the cleaner's (through `UserText`).

**The trial (Optional tools screen; P1–P7 and P13–P17 go in Task 7)**
- P1 heading: "Trial: the browser for saving web pages (temporary)"
- P2: "This trial downloads the browser the app will use to save web pages (about 105 MB) and uses it once to make a PDF and a picture of one public test page, https://example.com/. Nothing is added to a library. It is here only to check that the browser works on this Mac, and it goes in a later build."
- P3 buttons: "Download the browser and try it" · "Try it again"
- P4 progress: "Downloading the browser…" · "Starting the browser and opening the test page…"
- P5: "The browser works on this computer. It made a PDF of {n} page ({size}) and a picture of {w} × {h} pixels in {s} seconds." ("{n} pages" for more than one)
- P6 details heading and lines: "Details for the developers" · "Browser: {version}" · "Signature: {signature}" · "The download was marked as quarantined: yes" / "… no"
- P7 button: "Copy the details"
- P8: "macOS marked the downloaded browser as quarantined and the app could not clear the mark, so it was not started. Nothing was installed."
- P9: "macOS stopped the browser as soon as it started, which usually means it did not accept the browser's signature. The browser cannot be used on this Mac yet."
- P10: "The downloaded browser is not made for this kind of Mac, so it could not start."
- P11: "The browser could not be started, because the app's tools folder does not allow programs to run."
- P12: "The browser started but did not answer within 30 seconds, so it was stopped."
- P13: "The browser started but could not open the test page within 30 seconds. Check the internet connection, then try again."
- P14: "The browser opened the test page but could not make a PDF of it."
- P15: "The browser made the PDF but could not make the picture of the page."
- P16: "The browser stopped unexpectedly during the trial."
- P17: "If macOS showed a message or asked for a permission during the trial, write down what it said: that is part of what this trial checks."

**Optional tools and the first-use question**
- P18 name: "Browser for saving web pages"
- P19 purpose: "Opens a web address you paste on the Capture screen in a separate browser, signed out and with nothing of yours, and saves a picture of the whole page, a PDF and its text (Chrome Headless Shell, from Chrome for Testing)."
- P20 without: "Web pages cannot be saved from a pasted address; they can still be saved with the browser extension."
- P21 notice: "This browser is published by Google under the Chromium licences for automated use. The app downloads the exact version it was built with and checks it before every use."
- P22 missing: "The browser for saving web pages is not installed on this computer, so pasted addresses cannot be saved."
- P23 activity: "Save web pages from their address" — hint "Paste a web address on the Capture screen and keep the page as a picture, a PDF and its text."
- P24 offer: "Saving a pasted address needs the browser for saving web pages, a download of about {size} used only for this. It is downloaded once from Google's Chrome for Testing site and checked before every use." — button "Download the browser"; progress "Downloading the browser… {n}%"
- P25 outdated: "This version of the app needs a newer browser for saving web pages, because the one on this computer may have known security faults. Update it on the Optional tools screen (about {size})."
- P26 changed: "The browser for saving web pages on this computer is not the one the app downloaded (one of its files has changed), so it was not started. Remove it on the Optional tools screen and download it again."

**Governance screen**
- P27 method: "Pasted addresses: web pages the app opens and saves in its own browser"
- P28 CHANGED (stage 2's N2): "Default legal basis for web pages (saved with the browser extension or from a pasted address; recorded with each page that gives none)"
- P29 need: "Pasted addresses need a legal basis for web pages, because this project holds identifiable data. Set one above; the social-media basis is not used for them."

**Capture screen, "Save a web page"**
- P30 heading: "Save a web page"
- P31: "Paste the address of a web page. The app opens it once in its own browser, signed out and with nothing of yours, and saves a picture of the whole page, a PDF, its text and its details."
- P32 label and buttons: "Web page address" · "Save the page" · "Stop"
- P33 hint: "For a page behind a sign-in or a consent banner, use the browser extension instead: it saves the page as you see it."
- P34 off: "Saving pasted addresses is switched off in this project's rules. Turn on “Pasted addresses” on the Governance screen to use it."
- P35 progress: "Opening the page…" · "Saving the page…"
- P36 done: "The page is saved: a picture, a PDF and its text." — link "Show it in the library"; when the HTML was refused: "The page is saved as a picture and a PDF; its HTML was not kept: {note}"
- P37 legal field: "Legal basis for this page" — hint "This project's rules need a legal basis for web pages that can identify people, and give no default. It is recorded with the page."
- P38: "Enter the legal basis for this page. This project's rules need one for web pages that can identify people, and they give no default."
- P39: "Paste the address of a web page."
- (Not new: "This is not a web address. It must start with https:// or http://." and the existing sentence about a user name or password in a link.)
- P42: "This is a YouTube, Instagram or TikTok address. Capture it under “Capture links” or “Capture profile” above, which save the post with its details."
- P43: "The page was not saved: its address leads to this computer or to a private network (such as a home or office network), which the app's browser never opens."
- P44: "Some parts of the page were not loaded, because they are on this computer or on a private network; the saved copy shows the page without them."
- P45: "The page was not saved: its address uses a port other than the usual web ports (80 and 443), which the app's browser does not open."
- P46: "The page did not answer within 30 seconds, so nothing was saved. Try again later."
- P47: "The page was still loading after 30 seconds; it is saved as it was then."
- P48: "Saving the page took longer than 90 seconds, so it was stopped and nothing was saved."
- P49: "The picture shows only the top of the page (16,384 pixels), because the page is longer than that."
- P50: "The PDF holds only the first 100 pages of this page."
- P51: "The page loaded more than 100 MB, so loading was stopped there; the page is saved as it was then."
- P52: "The page used more memory than the app allows (1.5 GB), so it was stopped and nothing was saved."
- P53: "The page's PDF was larger than 50 MB, so it was not kept; the picture and the text were."
- P54: "The page's picture was larger than 25 MB, so it was not kept; the PDF and the text were."
- P55: "The address answered “{status}” (for example, page not found). The page is saved as the site showed it."
- P56: "The saved page looks empty or blocked: the site may need a sign-in, show a consent banner, or refuse automated browsers. To save it as you see it, use the browser extension."
- P57: "The address leads to a file to download, not a web page, so nothing was saved. To keep a file from the web, download it and add it to the library."
- P59: "Another page is being saved. Wait until it has finished, then try again."
- P60: "Stopped. Nothing was saved."
- P61: "Stopped because the project was locked. Nothing of the page was kept."
- P62: "Stopped because the library was closed or moved. Nothing was saved."
- P63: "The app's browser stopped unexpectedly while opening the page, so nothing was saved. Try again; if it happens again, the page may be too heavy for it."
- P64: "The browser for saving web pages could not be started: {one of P9–P12}"
- P65: "The page was not saved: {reason}"
- P66 file label: "page PDF" (beside the existing "page screenshot" and "page snapshot")

(P40, P41 and P58 are not used.) That makes 63 numbered entries: 62 new and one change to a stage 2 sentence (P28). P1–P7 and P13–P17 exist only in the trial build. Every task waits for the owner's reading (R849). Task 3 adds no sentence a person reads.

## Open points

**Questions for the owner (my recommendation first)**

- **A. When a new version of the app pins a newer browser.** (a) Pasted addresses are refused until the update (about 105 MB) is downloaded, with P25. Recommended: the browser opens strangers' pages, and an old version may have known security faults. (b) Old browsers keep working and the tools screen offers the update.
- **B. A page whose address answers an error (page not found, server error).** (a) It is saved as the site showed it, with P55. Recommended: an error page is sometimes the evidence. (b) Nothing is saved.
- **C. A YouTube, Instagram or TikTok address pasted in the box.** (a) It is refused with P42, pointing to the link and profile captures, which have their own rules and details. Recommended. (b) It is saved as an ordinary web page (signed out, usually a sign-in wall).
- **D. How the PDF looks.** (a) As on screen (screen styles, backgrounds printed), so it matches the picture. Recommended. (b) As the site prints it (its print styles, which often leave parts out).
- **E. Decision 38 (yours, still open).** This plan puts the browser's working files in a private folder in the app's data folder, outside the library, removed at the end, at a lock, at a close and at every start (`pageWorkRoot`, one function). If you choose (a) instead, only that function changes.
- **F. Earlier builds and the new method.** Once a project ticks "Pasted addresses", an earlier build cannot read that project's rules (it does not know the method, `governance/schema.ts:76-88`, so it refuses every change there), and it cannot read a pasted page's record (`repo/sources.ts:142`). (a) Accept this and say so in the build's note. Recommended. (b) Record pasted pages under the extension's method, which goes against design point 6 (the rules could not tell the two apart).

**Found against the code or the rulings**

- The design's "Open" is the existing "Read the PDF" link (`ReaderLink.tsx:19-27`), reused: no new button.
- "`address_allowed` … brought over to the service": the service has no address check today; Task 3 ports it with both Rust test tables (`library_window.rs:2875-2925`).
- "About 150 MB": the Mac download is 105 MB (215 MB unpacked); full Chrome for Testing is 200 MB with links `unpack.py:35-40, 64` refuses.
- `Provenance` has no place for the final address, status or browser version (`core/model/source.ts:39-55`): `platformSnapshot` holds them.
- Playwright's `chromiumSandbox` defaults to false: set true.
- The Mac service gets no `TMPDIR` (`helper_env.rs:147`): `os.tmpdir()` would be the shared `/tmp`, so it is not used.
- `p2-join` writes an encrypted project's capture inputs unsealed (`browser-capture.ts:145-156`): stage 3 needs the branch with FR-821.
- The Mac app is ad-hoc signed without the hardened runtime (`tauri.macos.conf.json`, `desktop-macos.yml:6`): the trial proves today's state and must be repeated after Task 37g. It is also the first check of ADR 0014's risk R3 (Gatekeeper on downloaded tools, still "not verified").
- The brief cites R391 for legal basis by category; the rule is R41 I1 (R391 c is the one `blank()`), as stage 2 found.

**Rulings by the coordinator (Ruling R851, 3 December 2026):**

- The plan is accepted as what the owner reads. On the checks page the open points are the decisions `dec-3A`, `dec-3B`, `dec-3C`, `dec-3D` and `dec-3F`; point E is decision 38.
- Task 3 is built first and now (it adds no sentence and depends on no open point): without a browser and without `playwright-core`. Its browser-level test ("a redirect, a sub-resource, a frame and a WebSocket to a private address…") is written with plain Node clients speaking to the proxy; the same scenario through the real browser is added to Task 4's tests. Further rulings on it are in `docs/review/final-review/task-P2S3-t3-brief.md` (the check on resolved addresses only; one lookup per connection; constant-time credentials; `close()` destroys every socket before it returns; a connect time-out of 10 s and an idle time-out of 30 s; nothing logged; loopback "public" only through an option named for tests).
- Task 1: the workflow step that downloads the real browser must not fail the Mac build when the download host cannot be reached; its result goes into the run's summary.
- Everything except Task 3 waits for the owner's reading; Task 1 waits for the first group of sentences (P1 to P17).

**Rulings by the coordinator (Ruling R853, 3 December 2026), after Task 3 was built (f70e711):**

- `startFetchProxy`'s options `testOnlyPublicLoopbackPorts`, `testOnlyExtraPorts`, `testOnlyTimeouts` and `testOnlyConnect` are ignored unless `process.env.NODE_ENV === "test"`. No task passes one from product code.
- `PROXY_RESOLVE_TIMEOUT_MS = 10_000` (a third exported time-out beside the two the plan names).
- **For Task 4:** `isMainRefused(url)` answers for the exact address for plain http and for the host and port for https (the proxy sees no more of a `CONNECT`). Task 4 asks it for the pasted address and for the address of each main-frame redirect only, and takes "the page itself was refused" from those; whether a refused request was the main frame's comes from the browser's own events.
- **For Task 4:** `allowLoopback` is true only when `NODE_ENV === "test"` and `AO_TEST_PAGE_LOOPBACK === "1"`; Task 3 reads neither.
- **For Task 4:** the browser-level test of Task 3's scenario (a redirect, a sub-resource, a frame and a WebSocket to a private address; the private server counts 0 connections) is Task 4's to add, through the real browser.

**Rulings by the coordinator (Ruling R855, 3 December 2026), after Task 3's adversarial review:**

- **For Task 4 (replaces the R853 line on `isMainRefused`):** `isMainRefused(url)` answers the MOST RECENT refusal recorded for that address's key (the exact address for plain http; host and port for https), or `undefined` when none was ever refused. Task 4 asks it ONLY after the browser reported that the main-frame navigation failed, or was answered with status 403 on plain http (a refused plain-http main frame arrives in the browser as an ordinary page with status 403, so the proxy's record is the only way to tell it from the site's own 403). A page that loaded is never asked about.
- **For Task 4:** the reviewer's probe through real Chromium (seventeen routes to a private server: 0 connections; nothing around the proxy) is the model for Task 4's browser-level test; its list of routes is in `docs/review/final-review/task-P2S3-t3-review.md`, press point 9. `::1` could not be probed on the build machine (no IPv6 loopback): Task 4's test skips it there and the Mac list covers it.
- An upstream answer 407 reaches the browser as the proxy's fixed 502; `PROXY_HEADER_TIMEOUT_MS = 10_000` is a fourth exported time-out.
- The address rule refuses seven more special-purpose ranges (`192.88.99.0/24`, `100::/64`, `100:0:0:1::/64`, `2001:2::/48`, `2001:10::/28`, `3fff::/20`, `5f00::/16`), in the port and (FR-829) in the shell.

**Rulings by the coordinator (Ruling R865, 3 December 2026), after Task 3's second look:**

- **For Task 4 (binding): the proxy's user name and password go ONLY to the proxy.** The second look saw real Chromium, launched with Playwright's `proxy: { server, username, password }`, answer a web SERVER's `401` with the proxy's credentials (Playwright turns launch-level proxy credentials into credentials for every challenge). Task 4 therefore does not hand the credentials to Playwright in that form: it answers the browser's authentication requests itself (for example `Fetch.authRequired` through a CDP session: the credentials only when the challenge's source is the proxy, a cancel for a server's challenge), or by another means that gives the same. Task 4's browser-level test: a "public" origin that answers `401` with `WWW-Authenticate: Basic`, on plain http AND inside an https tunnel, never receives an `Authorization` header; the page from behind the proxy still loads. If no clean means exists with the pinned Playwright, the implementer reports the options before building.
- The record of refusals is bounded in characters too: a key longer than 2,048 characters is recorded as its first 2,048 characters, `#`, and the SHA-256 of the whole key; `isMainRefused` shortens its lookup key the same way.
- The proxy reads its options once at the start, into an object without a prototype; a later change of the caller's options object changes nothing. Task 4 passes the final options at the start.

## Nobody can test this here

Part 1, the trial build (Optional tools screen, last section):
1. Press "Download the browser and try it" (P3). You should see P4, then P5 with a picture of the test page.
2. Press "Copy the details" and paste them into your reply (version, signature, quarantine).
3. Note any message macOS showed (P17): a Keychain prompt, "cannot be opened", a local-network question.
4. In Activity Monitor, check that no "chrome-headless-shell" process is still running a minute after the trial.
5. Press "Try it again" with Wi-Fi off. You should see P13, not a hang.

Part 2, after Task 7 (in `docs/owner-checklist.md`):
6. Save three real pages: a news article, a blog, a page with a consent banner. The last should show P56.
7. In an encrypted project, start a slow page, lock the project, and check in Finder that `~/Library/Application Support/<app>/settings/page-work` is empty.
8. Quit the app during a capture, then reopen it. The folder should be empty and no browser process left.
9. Paste your router's address (for example `http://192.168.1.1/`). You should see P43.
10. Open a saved page's PDF with "Read the PDF" and highlight in it.

## Self-review

- Spec coverage: the address box, the picture, the PDF, the stripped HTML, the text and the details (Tasks 6, 7); its own method, off until ticked, said by the box (Tasks 5, 7); the web-page basis from the start (Task 5); the browser as an optional tool, offered at first use with its size, pinned, verified and removable (Tasks 1, 2); the limits, private addresses, no downloads and no permissions (Tasks 3, 4); the sign-in and consent route said (P33, P56); macOS first, Windows not shut out (sections above); the trial first, its removal (Task 7) and the Mac list.
- Types: `BrowserFound`, `WorkFolder`, `FetchedPage`, `PageNote`, `FetchEnd`, `pastedPageBasis`, `capturePastedPage`, `PageCaptures` are named the same in every task.
- Proportion: decisions, signatures, values, test names and assertions; no bodies.
