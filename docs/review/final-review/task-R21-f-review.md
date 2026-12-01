# Round 21, batch F — review (FR-794, FR-793, FR-665)

Worktree `.claude/worktrees/kg-5`, branch `r21-f-said`, range 7a7125e..1028fe8. `git status --short` empty at the end. Every probe has been removed.

## Verdict: READY WITH FIXES

The three items mostly do what they say. All seven mutations were caught by a named test. Two things are missing:
- one log line that is still handed error text without the helper;
- a guard that catches only the spellings the implementer thought of.

## Important

**I1. `apps/library-service/src/state.ts:1848`: find-and-acquire's debug sink logs every note raw. Some of those notes carry error text.**
- The line is `debug: (note) => this.opts.log.info({ note }, "find and acquire")`.
- The find runner passes the same sink into `lookupContextFor(...)` (`packages/library/src/find/runner.ts:1736` and `:2155`, through `lookup/context.ts:129`).
- `packages/library/src/lookup/index.ts:76` writes ``metadata lookup via ${provider} failed: ${e.message}``.
- That `e.message` can end with the underlying error's own text: `lookup/http.ts:851-853`. The code's own comment there says that text "can hold the address it was asked". It is withheld only when the request has a query, a key or an e-mail, so a bare DOI address `…/works/<doi>` goes through.
- The import's sink filters out exactly these lookup notes, and says why (`state.ts:1853-1859`, R393 b). The find sink does not.
- FR-794 asks that every log line handed a description of an error go through the helper. This line is missing from the report's table.
- **How I know:** by reading the call chain. I did not run a find against a failing service.
- **Fix:** filter the sink the way `importLog` does: log only notes that start with `find:` (those name kinds only). Add a test that a `metadata lookup via … failed: …` note is not logged.

**I2. `apps/library-service/src/log-fields.test.ts:84-156`: the guard catches the brief's four spellings, not the shapes behind them.**
- I planted 28 log calls in a scratch source file, ran the guard, then removed the file.
- **Caught (11):** `.message`, `(err as Error).message`, `String(err)`, `` `${err}` ``, `describe(err)`, `{ err }`, `JSON.stringify(err)`, `inspect(err)`.
- **Missed (17):**
  - an error under another part or name: `{ err: err.cause }`, `{ errors: agg.errors }`, `{ reason: r.reason }`, `{ reason }`, `{ x }`, `{ why }`, `{ ex }` (`ERR_NAME` lists only `err*|e|e\d|error|failure|cause`);
  - an error turned to text: `err.toString()`, `"" + err`, `err["message"]`;
  - an error spread or cast: `{ ...err }` (this spreads a system error's `path`), `{ err: err as Error }`;
  - other data: `{ body }`, `{ path: p }`, `{ name: project.name }`;
  - calls the scan never reads: `logger.warn(…)`, `console.error(err)` (`LOG_CALL` is `\blog\??\s*\.`), `const { warn } = log; warn({ err })`, `.catch(log.warn)`;
  - a `)` inside a string ahead of the argument: `log.warn("a) b", { err })`. `parenthesised` does not skip strings.
- Today the sources contain none of these; my own search below found no such call. But the guard is meant to keep it that way, and as written it would not.
- **Fix:**
  - Add the names a file binds in `catch (X)` and in `(X: unknown) =>` / `.catch((X) =>` to that file's error names.
  - Add rules for `.cause`, `.errors`, `.reason`, `.toString(`, `+ <name>`, `...<name>` and `<name> as`.
  - Widen `LOG_CALL` to `(?:log|logger|console)`.
  - Add the missed shapes above to the "refuses" table.

## Minor (6)

1. **`errors.ts:288-290`: lines of the message can be taken as frames.**
   - If the message is changed after the stack was first read, `indexOf(msg)` is -1. The fallback then drops only the first line, so the message's later lines that look like frames are taken as frames.
   - A probe gave `at Projects/Fieldwork 2024/consent form.pdf:1:1` and `at x (https://host/x?key=SECRET:1:1)` in `at`.
   - In the app's own sources, only `ZoteroSyncFileBusyError` changes its message, and it does so in its constructor, before any read, so it is safe. A third-party error is not.
   - **Fix:** when the message is not found, log no `at`.
2. **A frame carries its function's name.**
   - A probe with a function named from data produced `at Object.Fieldnotes from the harbour (…)`.
   - The app has no `vm`, no `new Function` and no computed function names (searched), so this is a note, not a fault.
3. **`scrubPaths` on a frame outside the app leaves part of a file name when the last part of the path has a space.**
   - A probe gave `at fn (<path> form.js:1:1)`.
   - This affects code paths only, not library paths.
4. **Two log lines lose their `code` to redaction.**
   - `media.ts:535-536` (`{code: e.code, when}`) and `keep-awake.ts:90` (`{code, signal}`) are blanked by `REDACT` (`server.ts:173`), so they always say `[redacted]`.
   - The implementer found this and left it.
   - **Fix:** rename the field to `errCode`.
5. **`main.ts:127` writes `startupErrorMessage(err)` to stderr: the raw message, with only the token replaced (`startup-token.ts:265`).**
   - This is not a logger call, so it is outside the guard. I could not see whether the shell keeps stderr in a log.
6. **`addressHeldSecret` is false for some addresses whose secret-looking parameter is removed anyway.**
   - Example: `https://www.youtube.com/watch?v=…&key=SECRET&token=TOKEN`. A platform link's stored form keeps only its id, so both parameters go, but `secretName` (R391) does not count short values as secrets.
   - Also false for an address without a scheme, `ex.example.org/x?access_token=…`, which is stored as `ex.example.org/x`.
   - This follows the ruling's "secret-named" rule. It is noted so that the coordinator knows the note can be absent while the stored address did lose a parameter.

## The coordinator's three points

1. **The FR-665 wording.**
   - The extension can do this: `POST /capture/browser` saves the open tab's HTML and screenshot from the person's own browser (`routes/capture.ts:412`, `browser-extension/src/background.ts:135-153`).
   - The words match the app's elsewhere: "pages and posts saved with the browser extension", "pages can still be saved from the browser extension", "Sent from the browser extension".
   - The extension never shows the `download` outcome of a page it saves, so the note never tells someone already using the extension to use it.
2. **The general detail for `MoveFinishRefusedError` is never shown. Proven by reading every reader of the field:**
   - `StatusBanner.tsx:37` and `:93` state that `detail` "is accepted for the record but never shown". `bannersFor` (`:438-449`) passes it on, and no render path reads it. The words are chosen by `kind` (`:196-204`).
   - The governance answer types the warnings as `unknown[]` (`api/governance.ts:249`) and renders nothing of them.
   - The command line reads the repository's own warnings (`apps/cli/src/commands/common.ts:25-28`), not the service's opening notes.
   - Nothing else reads `integrityWarnings` (searched in ui, cli, browser-extension, desktop, Python).
   - The error does carry sentences the app wrote itself (`move.ts:986, 1002, 1017, 1025, 1149`, for example "The move's journal at the new place cannot be read"). They were not shown before this change either. Each kind has its own banner sentence, so nothing a person saw is lost.
3. **The profile run's own failure only:** accepted. Confirmed: the note goes on the run's report, `outcomeOf` and the run's reason, and not on its videos.

## The log calls in `apps/library-service/src` after the change

I searched for `log|logger|console` followed by `.fatal|error|warn|info|debug|trace|log(`: 46 calls. A logger handed on to other code (KeepAwake, `importLog`, debug sinks, `port-memory`'s `warn`) was followed to what it is given.

| file:line | carries now | from an error or a project? |
|---|---|---|
| state.ts:536, 577, 631, 860, 992, 1134, 1142, 1177, 1382, 1937, 2229, 2323, 2364, 2378 | `errorLogFields(err)` | kind, codes, frames |
| transcription-list.ts:166, 204 | `errorLogFields(err)` | as above |
| server.ts:383 | `errorLogFields(err)` | as above |
| downloads.ts:334 | `errorLogFields(failure)` | as above |
| routes/libraries.ts:119, 381 | `errorLogFields(err)`; 429: `{...errorLogFields(err), attempt}` | as above |
| routes/zotero-sync.ts:262, 568, 590 | `errorLogFields(err)` | as above |
| keep-awake.ts:101 | `errorLogFields(why)`, or the child's `{code, signal}` | `code` is redacted (Minor 4) |
| keep-awake.ts:90 | `{code, signal}` | exit status; `code` is redacted |
| media.ts:535-536 | `{code: e.code, when}` | ApiError code; redacted (Minor 4) |
| state.ts:938 | `{warning: w}` | the index's fixed sentence (`index/rebuild.ts:414`) |
| state.ts:1037 | `{errors: <count>}` | a count |
| state.ts:1262 | `{warning: scrubPaths(w)}` | watched folders' own sentences |
| **state.ts:1848** | **`{note}` raw** | **lookup error text (I1)** |
| state.ts:1859 | `{note}`, only `bulk import…` notes | the engine's kind, code and frames (R393 b) |
| routes/zotero-sync.ts:256 | `{note: scrubPaths(String(note)).slice(0,300)}` | the runner's notes: kinds by `debugName`, the name of a damaged settings file (`zotero-sync.ts:287`, not a project's) |
| routes/zotero-sync.ts:337 | `{note}` | the scheduler's notes (same runner family) |
| state.ts:533, 2107; transcription-list.ts:328; server.ts:348; settings-reset.ts:56; capture.ts:367; find-browser.ts:256; watched-folders.ts:781; main.ts:90 | fixed text or `{signal}` | no |
| server.ts:234; main.ts:121 | a logger handed on (to state, and to `port-memory`'s `warn` of fixed sentences) | — |
| main.ts:127 (stderr, not a logger) | the raw start-up message, token replaced | Minor 5 |

Shapes that are now gone:
- `.message`, `String(err)`, `${err}`, `describe(`, `err.cause`, an `AggregateError`'s errors, a rejected promise's reason, a response body: none are left in a log call.
- `describe()` is used once more, at `state.ts:2248` (the backup run's result). It is not logged or published.

The logger's redaction:
- `REDACT` = authorization, secret, passphrase, recoveryCode, apiKey, token, code, cookie, ticket, link, at the top level, `*.` and `*.*.`.
- The helper's fields are `err`, `errCode`, `errno` and `at`. None is on that list. Tests that parse real log lines see them (capture-routes FR-793 test, downloads-routes).
- The system's code is kept (`errno: "ENOENT"`, asserted), and so is the app's own (`errCode: "CONFLICT"`).

## The helper, probed

Probe file in `src`, removed afterwards. The test was "is it in the logged object":

| input | title / file / `Projects/Fieldwork 2024` / name / `key=SECRET` in it? |
|---|---|
| a message of several lines, each with all of them, some lines shaped as frames | none |
| `cause` holding such an error | none (the cause is not followed) |
| `AggregateError` whose inner errors hold them | none |
| `new Function`, `eval` frames | none (`eval at <anonymous> (apps/…)`) |
| a message changed after the stack was read | **leaks** (Minor 1) |
| a function named from data | **leaks** its name (Minor 2) |
| absolute frame paths `/Users/Maria Okafor/…`, `/Volumes/SECRET drive/…` | none; `<path>` (one trailing fragment, Minor 3) |
| a relative path in a frame (`Projects/Fieldwork 2024/style.csl`) | leaks; no such frame source exists in the app |

On a development run, the frames are relative to the repository (`apps/…`, `node_modules/.pnpm/…`), so the home folder is not in them. On the built bundle (`scripts/build.mjs`: one `main.mjs`, not minified), `APP_ROOT` is the bundle's folder, so the install path is scrubbed. I could not run the built app to check this.

## What is left to diagnose with (worked out by reading; I did not capture real logs)

- **A file missing in an import batch:**
  - Before: `{err:"Error", errno:"ENOENT"}` (already R755).
  - Now: the same, plus `at:[…]` and an app code where there is one.
  - Better.
- **A capture route that fails 5xx:**
  - Before: `{err:"WorkerJobError: <message, scrubbed of absolute paths>"}`.
  - Now: `{err:"WorkerJobError", errCode:"…", at:[…]}`.
  - The worker's code tells the causes apart. A refused capture (a 4xx, or a failed outcome) is not logged, before or after.
- **A failed backup:**
  - There is no log line, before or after (`state.ts:2246-2249` publishes `eventError` only).
  - Unchanged.
- The three are told apart by the line's text, `err` and `errno`/`errCode`, and the frames give the function.

## FR-793, checked

| place | before | now | screen |
|---|---|---|---|
| capture 503 (`errors.ts:218`, `state.ts:1934-1938`) | `reason`: the helper's start-up text | no `reason`; the error has a fixed text; the failure is logged by its kind | Capture.tsx:117/222, tools.ts:35, import/shared.tsx:59 choose words by code. import's `errorText` showed a sentence-like reason; its own test shows that one for WORKER_UNAVAILABLE as an example. Before this change the `reason` held the start-up text (absent in development builds that print `pnpm setup:py`), and it is now gone. Nothing a person saw in a built app is lost. The command line does not read it. |
| move opening note `detail` (`state.ts:537-539`) | `describe(err)` | `eventError(err, roots).message` | never shown (point 2 above) |
| watched folders' warning (`state.ts:1326`) | `err.message` of `WatchedFoldersUnreadableError` (the app's sentence) | unchanged; a guard assertion added | banner chooses by kind |

- Dropping the `reason` from `toApiError` also covers every other `WorkerUnavailableError`, including `worker-client.ts:659` and `:968`, which carried the fetch's message. This is broader than asked, and right.
- No new sentence.

## FR-665: the search for the secrets

- **Service test, rerun as a probe:** I added `ana:`, `ana@` and `access_token` to its search list, and gave the profile run a `user:password@` address as well. Clean in:
  - every file under the library and settings folders (the journal, the queue's files, the audit);
  - every event, every answer, the log.
  - That covers a failure on both the link and profile paths.
- **Success:** checked at the library level (`link-capture.test.ts`, "a success: no note"; the secret is in no file). I did not run a success through the service.
- **Command line:** `output.test.ts` (the secret and the password are not in the printed lines or the view).
- **`addressHeldSecret` on the dispatched sample** `https://user:PASSW0RD@www.youtube.com/watch?v=…&key=SECRET&token=TOKEN`: true, and the stored address is `https://www.youtube.com/watch?v=dQw4w9WgXcQ`.
- **No note when nothing secret was there:**
  - `utm_*` and `fbclid` only: false.
  - A success: no note (no code).
- **An earlier journal** (no `heldSecret`): `runOptionsOf` spreads the options, so the canonical address gives false and the run reads as before.
- **Where the note is shown:**
  - the queue's row (`ui`: the app's text; `service`: `UserText`);
  - a profile run's `stopReason` (`UserText`);
  - the downloads line, `lines.why`: `UserText` when the run failed (`WorkLines.tsx:610`);
  - the command line, through `reason`.
  - Once each: `itemExplanation` returns either `ui` or `service`, not both, and the registry drops `platformReason`.
- **The worker's codes:** a site's 401/403 maps to `EXTRACTOR_ERROR` (`download.py:152`), which gets the note. 5xx maps to RATE_LIMITED, which does not. Right.

## Mutations (each restored with `git checkout --`)

| # | mutation | caught by |
|---|---|---|
| 1 | `errors.ts`: the message is not cut out (`at = -1`) | log-fields "a message whose own lines look like the stack's frames" |
| 2 | `errors.ts`: frames not passed through `scrubPaths` | log-fields "a TypeError: its kind and its frames…" |
| 3 | `state.ts` + `errors.ts`: start-up text back in the error and in `reason` | capture-routes "FR-793: a media helper that cannot start…" |
| 4 | `state.ts`: the move note's detail back to `describe(err)` | move-finish "finishing that fails (the disk is full)…" |
| 5 | `queues.ts`: `heldSecret` dropped from a kept outcome | held-secret "a links queue…" |
| 6 | `ui/api/capture.ts`: `itemExplanation` ignores `heldSecret` | CaptureQueue "FR-665: a failed link whose address held a secret…" |
| 7 | `library/capture/errors.ts`: `NOT_THE_FETCH` check removed | link-capture "captureUrl > FR-665: …" |

The guard was also probed with 28 planted shapes (I2).

## Runs (single files, `nice -n 10`, one at a time)

**Tests:**
- @ao/core: held-secret 3/3; platforms 269/269.
- @ao/library: queues 14/14; download-run 37/37; profile-capture 65/65; link-capture 67 (66 passed plus 1 under mutation 7: all pass unmutated, per the implementer's run and mine minus the mutated one).
- @ao/cli: output 7/7.
- @ao/ui: api/capture 42/42; CaptureQueue 28 (27 passed plus the mutated one).
- @ao/library-service: log-fields 8/8; event-errors 12/12; device-notices 17/17; keep-awake 5/5; capture-queues 33/33; capture-routes 11/11; downloads-routes 47/47; transcription-list-routes 24/24; held-secret 2/2 (probe copy); move-finish 48 (47 passed plus the mutated one).

**Typecheck:** passed for @ao/core, @ao/shared, @ao/library, @ao/library-service, @ao/ui and @ao/cli.

19 of the report's 19 files were run.

## What I could not check

- The built app: the frames' paths in the bundle, and whether the shell keeps stderr (Minor 5).
- A real find run hitting the lookup error path (I1 is from reading).
- A successful capture through the service (checked at the library level only).
- Real logs for the three failures (worked out by reading).
- `server.test.ts` (very long; left to the coordinator's full run).
