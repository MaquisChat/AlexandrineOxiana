# FR-874, part 1: what else can leave the computer (reading only)

Read: worktree `.claude/worktrees/kg-join`, branch r28-join, head 183c299 (checked; `git status --short` empty). Worker
packages read from the fr-825 worktree's Linux venv (read only). Nothing was run except `strings`, grep and ls.

## 1. The answer in five lines

- Class A: 3 (the known onnxruntime report, plus two scheduled lookup passes the service starts by itself at every library opening). Class B: 2. Class C: 3. Class D: 12 listed briefly. Class X: 11.
- The worst one: metadata lookups are ON by default for every project, encrypted ones included (by identifier), and run with no click: at each opening and every 10 minutes ("Look up again"), and whenever a file lands in a watched folder. They send DOIs, ISBNs and arXiv ids found in the researcher's files to Crossref, OpenAlex, Open Library and the Library of Congress (plain HTTP for unencrypted projects), with a User-Agent naming the app.
- The worker sets no switch at all: no HF_HUB_OFFLINE, HF_HUB_DISABLE_TELEMETRY, DO_NOT_TRACK or DENO_NO_UPDATE_CHECK anywhere in the app's code. ORT_DISABLE_TELEMETRY is being added on another branch.
- I could not settle three things by reading: whether deno (run by yt-dlp during a capture) checks for its own updates, whether WebKit resolves names for `dns-prefetch` links and anchors in an archived page, and what the macOS web view does by itself. Section 6 also lists the version differences between the venv I read and the Mac pins.

## 2. The findings

| # | Class | Certainty | Where | What happens, when | What it carries | How to stop it | Stopped by the app |
|---|---|---|---|---|---|---|---|
| A0 | A | DOCS (brief) | onnxruntime 1.32.0 | Usage report about 9 s after the first import (the VAD of every transcription; `--self-check`) | machine facts (per the reviewer) | ORT_DISABLE_TELEMETRY=1 | no (other branch) |
| A1 | A | READ | apps/library-service/src/state.ts:339, 1378, 1385, 3183, 3373 | "Look up again" pass at every read-write opening, at each unlock, and every 10 min | identifiers (and titles where allowed) from earlier imports; UA with version; Crossref mailto / OpenAlex key if set | project rule `processing.metadata_lookup: []` | no (on by default) |
| A2 | A | READ (resume), GUESS (what each resumed entry sends) | state.ts:2080-2084 | Find and acquire queue resumed at opening and unlock; entries left "looking-up" are asked again | the typed words or DOI of each entry; may download a free copy | remove the entries; the project rules | no |
| B1 | B | READ + STRINGS | faster_whisper/transcribe.py:700-708; ao_worker/transcribe.py:113 | A transcription whose model folder has model.bin but no tokenizer.json fetches `openai/whisper-tiny` tokenizer.json from huggingface.co | IP, `hf_hub/<v>; python/<v>` UA; in hub 2.6 also a request to `/api/agent-harnesses` | HF_HUB_OFFLINE=1, or require tokenizer.json in `model_path` | no |
| B2 | B | GUESS | toolpins.py:139-154; jobs.py:34-51 | deno's update check (dl.deno.land) when yt-dlp runs deno during a YouTube capture | IP, deno version | DENO_NO_UPDATE_CHECK=1 | no |
| C1 | C | READ | packages/library/src/import/resolve.ts:2-46, 497; lookup/context.ts:118-130; lookup/loc.ts:12 | Every imported file (drag and drop, Bulk Import, watched folder, Zotero) has its DOI/ISBN/arXiv id looked up | the identifier, which can be a cited work's DOI from the first pages; titles only where the rules say no identifiable data | project rule `processing.metadata_lookup: []` | partly (titles withheld by default; LoC not for encrypted projects) |
| C2 | C | STRINGS + GUESS | faster_whisper/audio.py:46; ao_worker/transcribe.py:200 | A user's media file that is really a playlist (m3u8, concat, reference movie) opened by PyAV with no `protocol_whitelist` | the address inside the file | pass `options={"protocol_whitelist": "file"}` to av.open | partly (ffmpeg CLI jobs restrict; libavformat's default should restrict) |
| C3 | C | GUESS | packages/ui/src/components/SnapshotFrame.tsx:16; packages/library/src/capture/html-strip.mjs:6-15 | Viewing an archived page: `<link rel="dns-prefetch/preconnect">` and anchors are kept (query removed); WebKit may resolve names outside CSP | host names of the archived page | drop `link` rel prefetch/preconnect/preload and `x-dns-prefetch-control` in the stripper | partly (CSP blocks every load) |

D (by design, on the user's action), briefly: D1 tool installs (fetch.py, UA `ao-worker`, no cookies, pinned hosts in toolpins.py);
D2 yt-dlp latest-release lookup on github.com and `--update-to stable` via api.github.com (download.py:253-400);
D3 captures by yt-dlp/gallery-dl to the platform, with browser cookies only when chosen and acknowledged
(download.py:429, 473; link-capture.ts step 3); D4 Find and acquire searches and free-copy downloads (find/search.ts,
people.ts, free-copy.ts, fetch-file.ts: Crossref, OpenAlex, Unpaywall with the user's e-mail in the query, arXiv,
Europe PMC, Semantic Scholar, DOAB, Internet Archive; no cookies); D5 Elicit search (find/elicit.ts:31, typed text and
key); D6 the settings' "test" requests (find/settings.ts:362-374); D7 Zotero Web import and sync (import/zotero-web.ts:106,
API key); automatic sync is opt-in, default off (zotero-sync-settings.ts:138), then it runs on a timer; D8 the library
sign-in window (a WKWebView on the library's https address, persistent store when "stay signed in") and its reqwest
fetch of the PDF with the cookies the shell works out (library_window.rs:26-28, 805-910); D9 "Open in my browser"
(library_window.rs:2052-2062); D10 the extension's re-fetch of its own PDF tab with `credentials: "include"`
(apps/browser-extension/src/find-tab.ts:93); D11 the extension's calls to 127.0.0.1/localhost only (manifest.json
host_permissions and CSP); D12 an Open Library / WorldCat / DOI link the user opens from "Where to get it"
(WhereToGetIt.tsx:210).

## 3. Evidence for each A, B and C finding

A1. `startLookUpAgain()` is called when a read-write library is activated (state.ts:1378, "the entries whose left-out
lookups came due while the app was closed are looked up again, in the background"), and `startLookUpAgainTimer`
(state.ts:1385, 3371-3375) repeats it every `LOOK_UP_AGAIN_CHECK_MS = 10 * 60_000` (state.ts:339), at most 20 entries a
pass (state.ts:337). It goes through the same lookup client as C1 (UA from lookup/http.ts:63-65:
`AlexandrineOxiana/<version> (+https://github.com/maquiscatta-sys/AlexandrineOxiana)`). The services are allowed by
default: `DEFAULT_GOVERNANCE.processing.metadata_lookup = ["crossref", "openalex", "openlibrary", "loc"]`
(packages/core/src/governance/schema.ts:232), and these four are exempt from the vendor-agreement rule (merge.ts:186).
It only asks again what an earlier import left out, so the first cause was the researcher's import; the request
itself leaves without a click, on a timer.

A2. `resumeFind` runs `r.resume(p.id)` for every unlocked project "at the opening" (state.ts:2076-2084, R247 a). The
runner's header (find/runner.ts) says entries in "looking-up" are taken up again; the services asked are those of D4.
Which requests a resumed entry makes I did not trace line by line.

B1. The worker checks only that `model.bin` is there (ao_worker/transcribe.py:113) and then hands the folder to
`WhisperModel` (line 132). faster-whisper 1.2.1 then does, at transcribe.py:700-708: `elif
os.path.isfile(tokenizer_file): ... from_file ... else: self.hf_tokenizer = tokenizers.Tokenizer.from_pretrained(
"openai/whisper-tiny" + ...)`. `strings` on tokenizers.abi3.so (0.23.3, the pinned version) shows `huggingface_hub`,
`repo_id`, `hf_hub_download`: the Rust side calls Python's `hf_hub_download`, online (no `local_files_only`). In
huggingface_hub 2.6.0 the request's headers come from `_headers.py:175-190`, which, unless HF_HUB_DISABLE_TELEMETRY is
set, calls `detect_agent()`, whose `_fetch_registry` GETs `{ENDPOINT}/api/agent-harnesses` once a day
(utils/_detect_agent.py:22, 175-185). HF_HUB_OFFLINE is read at constants.py:194. The full check that would catch the
missing file exists (`tools._model_status`, tools.py:301, all pinned files) but is not used by the job. A normal
install writes tokenizer.json (toolpins.py:88-114), so this needs a damaged or hand-made model folder.

B2. The video downloader is yt-dlp plus deno (toolpins.py:139-161, 241-243). The catalogue names an updater's host for
yt-dlp (`update_hosts=("api.github.com",)`) but none for deno. The child environment is an allow-list (jobs.py:34-51)
that passes no DENO_* variable and adds none. From knowledge, NOT PROVED HERE: deno checks dl.deno.land for a newer
release about once a day on most subcommands unless DENO_NO_UPDATE_CHECK is set, and yt-dlp may or may not set it when
it starts deno. To settle: read yt-dlp's deno provider in the release the app downloads, or watch a YouTube capture.

C1. resolve.ts:2-10 gives the order of steps. Step 3 is "DOI / ISBN / arXiv id (metadata fields, first pages of text) +
lookup". Lines 30-34 say a DOI from the text may be a cited work's, and it is still looked up (line 497). context.ts:
`titleSearchAllowed` is true only when the rules say `containsIdentifiable === false` (line 128; the default is true,
schema.ts:238), and "Look-ups by identifier (DOI, ISBN) are not affected" (line 136). For an encrypted project the
answers stay in memory and the Library of Congress is skipped (context.ts:30-34). Otherwise LoC is
`http://lx2.loc.gov:210/LCDB` (loc.ts:12), plain HTTP, so the ISBN crosses the network in clear. Watched folders bring
files in by themselves; context.ts:44-49 names "a watched folder's bringing-in" as a lookup caller, and the watches start at
opening (state.ts:1369). The services also see the researcher's IP and the app's name and version.

C2. faster_whisper/audio.py:46: `av.open(input_file, mode="r", metadata_errors="ignore")`, no options. `strings` on the
bundled libavformat-4639def2.so.62.12.102 (Linux wheel of av 18.1.0) shows the protocol names `http`, `https`, `rtmp`,
`rtmps`, `rtsp`, `mmsh`, `mmst`, `gopher`, `ipfs`, `ipns`, `unix`, `async`, `crypto`, `data`, and the messages
`Protocol '%s' not on whitelist '%s'!` and the default list `file,crypto,data`. From knowledge of FFmpeg (NOT
PROVED HERE): a path opened through the `file` protocol gets `file,crypto,data` as its whitelist, and nested opens
(HLS segments, concat parts) inherit it, so a local playlist cannot reach http. The worker opens only a path that
`is_file()` (transcribe.py:193). The ffmpeg program jobs pass `-protocol_whitelist file` to ffprobe and `file,pipe` to
ffmpeg (video_proxy.py:48, 99). The Mac wheel's libavformat was not read.

C3. The frame is `sandbox=""` and loads a blob: document whose first element is a CSP with `default-src 'none'`
(SnapshotFrame.tsx:5-20), so nothing is fetched. The stripper removes scripts, frames, base and meta refresh but
keeps URL attributes, with the query removed (html-strip.mjs:6-15). It has no rule for `link rel` values (grep found
none). CSP does not govern DNS prefetching in WebKit; whether WebKit prefetches in a sandboxed blob: frame is NOT
PROVED HERE.

Read and found clean (no finding): huggingface_hub's `send_telemetry` has no caller in the package. `snapshot_download`
with `local_files_only=True` (ao_worker/transcribe.py:102) makes no request (_snapshot_download.py:276, 325-339). The
hub's update checks are CLI only (cli/_cli_utils.py:1119-1135). hf_xet has telemetry strings and `cas.xethub.hf.co`, but it
is reached only through hub downloads, which the worker never makes (models come through fetch.py). ctranslate2,
numpy, Pillow, pillow-heif, rawpy, pikepdf and pypdfium2 have no network code (grep, and strings on ctranslate2 show
documentation links only). ocrmypdf's rapidocr plugin downloads models (rapidocr_ocr.py:1244, 1536), but only with
`--ocr-engine rapidocr`. The worker passes no engine (ocr.py:62-69), and rapidocr is not in the pin set. The pdf.js reader
loads cmaps, fonts and its worker from the app (packages/ui/src/reader/pdfjs.ts:52-67) and never imports the annotation
layer (no links). The service's pdf.js has no URLs (packages/library/src/extract/pdf.ts:96-100). xmldom, parse5,
turndown, exiftool-vendored, citeproc, file-type, yauzl, better-sqlite3 and @napi-rs/keyring have no network code
(grep). The UI and its built dist reference no outside host: fonts are in public/fonts and dist/fonts, and the CSP limits
connect and media to 'self' and loopback (tauri.conf.json, index.html). User text is not turned into links (UserText).
The Tauri shell has no updater or crash reporter in Cargo.lock, uses `custom-protocol` (no dev server, Cargo.toml), and has
no devUrl.

## 4. What is shipped and how I know

- Mac app bundle: the shell, `Resources/node`, `Resources/library-service`, `Resources/ao-worker` (tauri.macos.conf.json).
  The CLI (apps/cli) is not in it.
- The worker: PyInstaller one-folder from packaging/ao-worker.spec. Every package is pinned in
  packaging/constraints-macos-*.txt (56 packages: huggingface_hub 2.4.0, hf-xet 1.8.0, onnxruntime 1.32.0, tokenizers
  0.23.3, av 18.1.0, httpx2, requests, urllib3, ...). ffmpeg, tesseract, deno, yt-dlp, gallery-dl and the models are not
  bundled; they are downloaded by the tools dialogue (toolpins.py) or found on PATH (tools.which).
- The service: esbuild bundle plus native packages (apps/library-service/scripts/build.mjs). Its runtime dependencies
  are in packages/library/package.json and packages/core/package.json; the CSL styles are bundled.
- The UI: vite build of packages/ui into the shell (tauri.conf.json frontendDist), with pdf.js assets under /pdfjs/.
- The desktop shell's Rust dependencies: Cargo.toml and Cargo.lock (tauri, dialog, single-instance, reqwest with
  native-tls, objc2-web-kit).
- The environment the app gives its children: shell to service (helper_env.rs, allow-list, proxies passed), service
  to worker (worker-client.ts `workerEnv`), worker to tools (jobs.py `child_env`). None of them sets an offline or
  telemetry switch.

Class X (development only, not shipped): scripts/fetch-fixtures.mjs, fetch-csl.mjs, packages/ui/scripts/fetch-fonts.mjs,
apps/desktop/scripts/notices-targets.mjs `--fetch`, node-release.mjs, build-sidecars.mjs (pip from PyPI), better-sqlite3's
install (pnpm-workspace onlyBuiltDependencies), Playwright and e2e, `live.smoke.test.ts`, CI (HOMEBREW_NO_ANALYTICS
set, desktop-macos.yml:106), `ao-worker --self-check` (imports onnxruntime on the build machine), av.datasets and
numpy's DataSource (never called).

## 5. What a watch of a running session should look for first

1. Launch with a library open and do nothing for 11 minutes. Watch the service (node) for api.crossref.org,
   api.openalex.org, openlibrary.org and lx2.loc.gov:210 (A1), and the Find hosts (A2). Have an item with a left-out
   lookup in review, and a Find entry left "looking-up".
2. Drop a PDF with a DOI in its first page into a watched folder of an encrypted project and of a plain one (C1). Check
   that LoC appears only for the plain one and see what the User-Agent carries.
3. The first transcription after a start: the worker process, mobile.events.data.microsoft.com about 9 s after the VAD
   loads (A0). Then repeat with tokenizer.json removed from the model's snapshot folder: huggingface.co, and the
   files written under ~/.cache/huggingface (B1).
4. A YouTube capture: the deno child process, looking for dl.deno.land (B2), and anything beyond the platform's hosts.
5. Transcribe a local .m3u8 or concat file that points to a local listener's http address (C2): the worker process.
6. Open an archived page that holds `<link rel="dns-prefetch">` and many links: watch DNS queries from the WebKit
   processes (C3).
7. Outside the app's code (NOT PROVED HERE, from knowledge): WebKit's Safe Browsing check of pages in the sign-in window
   (WKPreferences' fraudulent-website warning is on by default), "Look Up" and link previews on a force click (selected
   text may go to Apple), spell checking (expected local), Gatekeeper/notarisation and trustd OCSP checks when the app or
   a newly downloaded tool first runs (tools.py:433-443 removes quarantine from verified tools) and during the sign-in
   window's native-tls fetch. Watch WebContent, Networking, trustd and syspolicyd, not only the app's own processes.

## 6. What I did not read or could not decide

- The venv I read is not the Mac pin set: huggingface_hub 2.6.0 (pin 2.4.0), ctranslate2 4.9.2 (4.9.1), cryptography
  51.0.1 (50.0.2), pikepdf 10.18.4, lxml 6.2.1, httpx2 2.18.1 and others. I could not check whether the agent-registry
  request of B1 exists in 2.4.0. The Mac wheels' compiled files (libavformat protocols, onnxruntime) were not read.
- yt-dlp, deno, ffmpeg (Riedl builds) and gallery-dl are not on this machine, so B2 and those programs' own behaviour
  are unread.
- A2: I did not follow each resumed Find entry to the request it makes.
- The undici client's use of HTTP(S)_PROXY, and whether the service ever pre-connects, were not traced.
- Wry/WebKit defaults (link previews, DNS prefetching, Safe Browsing in the main window) are from knowledge only.
- packages/ui/dist may be older than the head; I grepped it and found no outside host, but did not rebuild it.
