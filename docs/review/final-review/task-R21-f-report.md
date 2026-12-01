# Round 21, batch F — report (FR-794, FR-793, FR-665)

Branch `r21-f-said` in worktree `.claude/worktrees/kg-5`, on 7a7125e (build request 20). Not pushed. Three commits, one per item:

- 8b24d90 — FR-794
- c3ec925 — FR-793
- 1028fe8 — FR-665 (head)

`git status --short` is empty.

## FR-794: log lines carry the error's kind, its codes and its frames, never its message

**What I found.** 22 log calls in `apps/library-service/src` were handed an error or a description of one:
- `state.describe(err)` (name and message through `scrubPaths`): 18 calls.
- `err.message`: 1 call (`keep-awake.ts`).
- `err.name`: 4 calls, plus the import batch's line, which already logged the kind only (R755).

The logger blanks top-level `code`, `*.code` and `*.*.code` (`server.ts:173`, REDACT). That is why the codes go under the field names `errCode` and `errno`.

**What I built.**
- `errorLogFields(err)` in `apps/library-service/src/errors.ts` (after `eventError`). It returns:
  - `err`: the class name, through `errorName`. Anything thrown that is not an Error gives `"Error"`, because a string's first word may be a name.
  - `errCode`: the app's own code, one word of the form `^[A-Za-z][\w.-]{0,63}$`, such as `CONFLICT`, `TOOL_FAILED` or `move-unfinished`.
  - `errno`: the system's code, of the form `^E[A-Z0-9]{2,31}$`.
  - `at`: up to 20 stack frames.
- How the frames are taken:
  - Everything in the stack up to the end of the message is cut, so a message's own lines that look like frames are never taken as frames.
  - Only lines of the form `^\s+at ` are kept.
  - `file://` is removed, then each line goes through `scrubPaths(line, [APP_ROOT])`. `APP_ROOT` is the repository when the service runs from `src`, or the built service's folder when it runs from its bundle. Any other absolute path becomes `<path>`.

| file:line (now) | carried before | carries now |
|---|---|---|
| state.ts:536 move not finished at the new place | `{err: describe(err)}` | `errorLogFields(err)` |
| state.ts:577 `${kind} failed` (registered work) | describe | helper |
| state.ts:631 resuming stopped work | describe | helper |
| state.ts:860 `${what} failed` (tracked tasks) | describe | helper |
| state.ts:992 remembering the open library | describe | helper |
| state.ts:1134 last open library not reopened | describe | helper |
| state.ts:1142 reopening the last library | describe | helper |
| state.ts:1177 forgetting the open library | describe | helper |
| state.ts:1382 import batch failed | `{err: errorName, errno}` | helper (now with the frames, and the app's code under `errCode`) |
| state.ts:2229 resuming a destruction | describe | helper |
| state.ts:2323, 2364 look up again: review queue unreadable | describe | helper |
| state.ts:2378 look up again: an entry | describe | helper |
| transcription-list.ts:166, 204 | describe | helper |
| server.ts:383 request failed (5xx) | describe | helper |
| downloads.ts:334 download-run failed | describe | helper |
| routes/libraries.ts:119 list of libraries set aside | `err.name` | helper |
| routes/libraries.ts:381 move did not finish after close | describe | helper |
| routes/libraries.ts:429 moved library not opened | `{err: describe, attempt}` | `{...helper, attempt}` |
| routes/zotero-sync.ts:262, 568, 590 | `{note: err.name}` | helper |
| keep-awake.ts:101 | `err.message` (or the exit object) | helper for an Error; the child's `{code, signal}` as before |
| state.ts:1937 (new, FR-793) media helper not started | — | helper |

**Tests.**
- `apps/library-service/src/log-fields.test.ts` (new) checks the helper:
  - A TypeError whose message holds a title, a quoted file name, `Projects/Fieldwork 2024/…`, a person's name and `https://host.example/x?key=SECRET123`. None of them is in the object. The kind and the frames are there, and the frames are relative to the app.
  - A system error: its code goes under `errno`, and no `code` field is written.
  - An `ApiError`: its code goes under `errCode`.
  - A message with lines that look like frames: they are not taken as frames.
  - A code or name of the wrong form is left out; a thrown value that is not an Error gives `"Error"`.
- The same file holds the source guard, written in the form of the colour scan (`scanSource` / `scanFiles`). It walks `src/**/*.ts` except tests, finds each `log.(fatal|error|warn|info|debug|trace)(…)` with balanced brackets, and refuses `.message`, `.stack`, an error's `.name`, `String(err)`, `${err}`, `describe(` and an error object itself (by value, in shorthand or as the first argument). It also has bypass cases and allowed cases.
- Seen failing first: the guard listed 39 findings; the helper tests failed because the helper did not exist yet.
- Existing tests changed: `downloads-routes.test.ts`, "a Resume whose run fails after the answer is logged and published as it now reads". It asserted that the log contains the error's message ("the journal could not be written"). It now asserts the line `{err: "Error", at: [...]}` and that the message is not in the log. `event-errors.test.ts` (the import batch's line) passes unchanged.

## FR-793: three places that sent raw error text to the interface

| place | before | now |
|---|---|---|
| The capture route's 503 when the media helper cannot start (`errors.ts` toApiError; `state.ts` ensureWorker) | `{code: WORKER_UNAVAILABLE, message: "The media helper is not running.", reason: <the helper's start-up text>}` | `{code: WORKER_UNAVAILABLE, message: "The media helper is not running."}`. The `WorkerUnavailableError` now carries a fixed text, and the start's failure is logged by its kind (`"the media helper could not be started"`, through errorLogFields). |
| The opening note of a move that did not finish (`state.ts:537`, `detail`) | `describe(err)` = "Name: message" | `eventError(err, roots).message`: the sentence a route answers for that failure, for example "The disk is full. Free some space and try again.". The warning's `kind` stays its code. |
| The watched folders' warning (`state.ts:1326`) | `err.message` | Unchanged. It is reached only for `WatchedFoldersUnreadableError`, whose message is the app's own sentence, so the fault did not hold here. A guard test asserts that the detail equals `eventError(...)`'s sentence. |

- **The screens.** Capture.tsx (`plainError`, `errorText`) already ignored the 503's reason. StatusBanner never shows `detail`; it chooses its words by `kind`. So no screen changed, and no researcher-visible sentence is new or changed.
- **Tests.**
  - `capture-routes.test.ts` (new): "FR-793: a media helper that cannot start…". It checks the profile route and the links route: the exact answer body, nothing of the start-up text in the log, and the log line `{err: "Error", errno: "ENOENT"}`. Seen failing first (the body had 3 keys).
  - `move-finish.test.ts`, disk-full test (one assertion added): detail equals the DISK_FULL sentence. Seen failing first ("Error: no space left on device (simulated)").
  - `device-notices.test.ts`, watched-folders test (one assertion added). This is a guard only: it held already.

## FR-665: a capture whose address held a sign-in token or a password says why it failed

**What I built.**
- **Core** (`packages/core/src/capture/platforms.ts`):
  - `addressHeldSecret(url)` is true when the cleaning removes a user name, a password, or a secret-named parameter from the query or the path (the same `secretName` rule). Tracking parameters and a fragment do not count. For an address that does not parse, it checks whether there is user information.
  - `HELD_SECRET_NOTE`. Both are exported from `@ao/core`.
- **Library** (`capture/errors.ts`): `noteHeldSecret(x, held)`. It acts only when `held`, the status is `failed`, and the code is the fetch's own. It sets `heldSecret: true` and follows `reason` with the note. It does nothing to:
  - the app, the project, the helper or a tool (`TOOL_*`), the disk, or the platform's pace;
  - cancelled, interrupted, an unexpected `CAPTURE_FAILED`;
  - a result already marked.
  
  It is exported from `@ao/library`.
- **The link** (`link-capture.ts`): `captureUrl` (and so `captureUrls`) passes its outcome through `noteHeldSecret(…, addressHeldSecret(url))`. `CaptureOutcome.heldSecret?: true`.
- **The profile** (`profile-capture.ts`): `captureProfile`'s report goes through the same function, with `opts.heldSecret === true || addressHeldSecret(profileUrl)`. `ProfileCaptureOptions.heldSecret?: boolean` and `ProfileCaptureReport.heldSecret?: true`. `outcomeOf` carries the field.
- **The download run** (`download-run.ts` `start`): the boolean is stored with the run's options in the journal (`options.heldSecret: true`). It never stores the address as typed. So the first failure and a Resume both say it, and the run's own `reason` in its summary says it too.
- **The queue registry** (`queues.ts`) and the shared types (`CaptureItemOutcome`, `CaptureRunReport`) carry `heldSecret`.
- **The interface** (`packages/ui/src/api/capture.ts`):
  - `itemExplanation` follows the UI's own sentence for the failure with the note when the item carries `heldSecret`.
  - When the library's sentence is shown (an unknown code, or a profile run's `stopReason`), the library has already added the note.
  - `itemOf` keeps the field.
- **The command line**: it prints the library's `reason`, which already holds the note.

**The new sentence, word for word.** "This address held a sign-in token or a password, which the app does not keep. Open the page in your own browser and save it with the browser extension instead."

It replaces the brief's second sentence ("Capture the page from your own browser instead."). The app's existing words for that way are "save … from the browser extension" (for example the Capture screen's "pages can still be saved from the browser extension."). See NEEDS A RULING 1.

**Tests.** All of these were seen failing first, except the profile report on the screen and the command line, which are guards: the library's reason already carries the note.
- core `held-secret.test.ts` (3): true and false cases, the stored address losing the secret, and the sentence word for word.
- library `link-capture.test.ts`, "FR-665…":
  - captureUrl and captureUrls fail with the note;
  - the same link without a secret: no note;
  - no media helper: no note;
  - a success: no note;
  - the secret and the password are in no file under the library.
- library `profile-capture.test.ts`, "FR-665…": checks the raw address, the address through a link (the note is said once), the cleaned address with `heldSecret: true`, no secret held, a success, and that the secret is in no file. Seen failing under the mutation `false && …` and passing restored.
- library `download-run.test.ts`, "FR-665…": checks the start and a Resume, a run with no secret, and that the secret, the password and `access_token` are in no file (the journal included). Seen failing under the same mutation.
- service `held-secret.test.ts` (new), against a worker that refuses every download (LOGIN_REQUIRED):
  - A links queue of [a link with a secret, a plain link]: the event outcomes and GET `/captures/:qid`.
  - A profile run: its end event's report, the queue read again, and `/projects/:id/downloads`.
  - The secret and the password are in no file under the temporary folder (library and settings), no event, no answer and no log line.
  - Seen failing first at the registry's read.
- ui `CaptureQueue.test.tsx`, two tests: the failed link with `heldSecret` shows "This post needs a signed-in session. Try again with “Use my browser session”. " followed by the note, and the other failed link does not; the profile report's own sentence is shown.
- cli `output.test.ts`: the printed lines hold the note after the login hint, and nothing of the secret.

## Researcher-visible sentences, new or changed
- New: "This address held a sign-in token or a password, which the app does not keep. Open the page in your own browser and save it with the browser extension instead." It is said after a failure's sentence: in the capture queue's row, a profile run's end, the downloads list's run reason, and the command line.
- None changed by FR-793 or FR-794 (log lines are not shown to the researcher).

## Existing tests changed
- `apps/library-service/src/downloads-routes.test.ts`, "a Resume whose run fails after the answer is logged and published as it now reads". It asserted that the error's message was in the log; FR-794 forbids that. It now asserts the kind and the frames, and that the message is absent.
- Assertions were only added (nothing loosened) to `move-finish.test.ts` (disk-full test) and `device-notices.test.ts` (watched-folders test).

## NEEDS A RULING
1. **FR-665's wording.**
   - The brief: "…Capture the page from your own browser instead."
   - Built: "…Open the page in your own browser and save it with the browser extension instead." This is closer to the app's words, which say pages are "saved from the browser extension".
   - Options: keep, or take the brief's sentence. It is one constant, `HELD_SECRET_NOTE` in `packages/core/src/capture/platforms.ts`, plus the core test.
   - Recommendation: keep.
2. **FR-793, the move note's detail.**
   - `toApiError` does not map `MoveFinishRefusedError` (files differ, journal damaged, old copy unreachable…), so for those the detail is now the general sentence "Something went wrong. Nothing was changed by this request unless it says otherwise." That sentence speaks of a request.
   - No screen shows it today (StatusBanner chooses its words by `kind`), and I added no `code` field to the session warnings: the `kind` is the code, and a new field would change a shape three move-finish tests read exactly.
   - Options: (a) leave it; (b) map `MoveFinishRefusedError` in `toApiError` to CONFLICT with its own (app-written) message; (c) add `code` to the warning.
   - Recommendation: (a) now, and (b) if `detail` is ever shown.
3. **FR-665's reach in a profile run.**
   - The note goes on the run's own failure (its listing refused). It does not go on the failures of the single videos inside a run, which are fetched at addresses the platform listed, not at the address typed.
   - Download runs whose journal was written before this build do not carry the boolean, so they never say it. This is consistent with R749, under which earlier runs are not rewritten.
   - Recommendation: as built.

## Found that the brief did not expect
- `media.ts:535-536` logs `{code: e.code, when}` and `keep-awake.ts:90` logs `{code, signal}`. The logger blanks `code`, so these lines always say `"[redacted]"`. I left them: they are not errors' text. A rename to `errCode` would mend them.
- `state.ts:2245` (`runScheduledBackups`) still returns `error: this.describe(err)` in its result. It is not logged or published (the event uses `eventError`); its callers are tests and the scheduler. `describe()` stays for it.
- `state.ts:1260` logs a watched folder's warning string through `scrubPaths`. These are the app's own sentences, not errors, so they are left; the guard does not flag them.
- The guard knows an error by its name (`err*`, `e`, `e2`, `error`, `failure`, `cause`). An error held under another name would pass it.
- The queue registry also drops `platformReason` from a kept outcome. This is older than this batch and was left.

## Runs
Each command was `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter <pkg> exec vitest run <file> --testTimeout 120000`, one at a time.

| package | file | result |
|---|---|---|
| @ao/core | src/capture/held-secret.test.ts | Tests 3 passed (3) |
| @ao/core | src/capture/platforms.test.ts | Tests 269 passed (269) |
| @ao/library | src/capture/queues.test.ts | Tests 14 passed (14) |
| @ao/library | src/capture/link-capture.test.ts | Tests 67 passed (67) |
| @ao/library | src/capture/download-run.test.ts | Tests 37 passed (37) |
| @ao/library | src/capture/profile-capture.test.ts | Tests 65 passed (65) |
| @ao/library-service | src/held-secret.test.ts | Tests 2 passed (2) |
| @ao/library-service | src/capture-queues.test.ts | Tests 33 passed (33) |
| @ao/library-service | src/log-fields.test.ts | Tests 8 passed (8) |
| @ao/library-service | src/event-errors.test.ts | Tests 12 passed (12) |
| @ao/library-service | src/move-finish.test.ts | Tests 48 passed (48) |
| @ao/library-service | src/device-notices.test.ts | Tests 17 passed (17) |
| @ao/library-service | src/keep-awake.test.ts | Tests 5 passed (5) |
| @ao/ui | src/components/CaptureQueue.test.tsx | Tests 28 passed (28) |
| @ao/ui | src/api/capture.test.ts | Tests 42 passed (42) |
| @ao/cli | src/output.test.ts | Tests 7 passed (7) |

Run after the FR-665 commit (the last result lines are added at the end of this report):
- src/downloads-routes.test.ts
- src/capture-routes.test.ts
- src/transcription-list-routes.test.ts

These passed earlier in the session, before the FR-665 commit:
- downloads-routes: 47 passed (with FR-794)
- capture-routes: 11 passed (with FR-793)

Typecheck passed for each of these: `pnpm --filter <pkg> typecheck` for @ao/core, @ao/shared, @ao/library, @ao/library-service, @ao/ui and @ao/cli.

No CSS was touched. No browser scenario was run (the brief asks for none). Not run: `server.test.ts` (very long) and other service files that import `state.ts` only indirectly; the coordinator's full verification covers them.

**After the FR-665 commit (1028fe8), @ao/library-service:**

| file | result |
|---|---|
| src/downloads-routes.test.ts | Tests 47 passed (47) |
| src/capture-routes.test.ts | Tests 11 passed (11) |
| src/transcription-list-routes.test.ts | Tests 24 passed (24) |

## Fix round (R775)

Fresh implementer, same worktree and branch, on 1028fe8. Not pushed. Four commits, one per finding mended:
- 15b4f4e — I1 (find and acquire's sink)
- 26fbcea — Minor 1 (no frames when the message is not in the stack)
- ad85d61 — Minor 4 (`code` → `errCode`)
- 6f4760b — I2 (the guard as an allow-list; the calls it refused changed) (head)

`git status --short` is empty.

### I1 — find and acquire's debug sink
- `apps/library-service/src/state.ts:1872` `findLog` (new, beside `importLog`), handed to the runner at `state.ts:1853` (`debug: this.findLog`): it logs a note only when it starts with `find:`. Any other note is dropped and no line is written: for example a look-up's ``metadata lookup via … failed: …``, which can quote the address asked.
- Test: `import-log.test.ts`, "find and acquire's log (R775, FR-794 I1)". It hands `findLog` a `metadata lookup via openalex failed: … https://api.openalex.org/works/10.1234/…` note and a `find:` note. It asserts that exactly one "find and acquire" line is written, that it holds the `find:` note, and that nothing of the look-up note is in the log. Seen failing first ("expected … not to contain 'metadata lookup'"): `findLog` was extracted with the old raw behaviour, then mended.

### I2 — the guard is an allow-list read with the TypeScript parser
`apps/library-service/src/log-fields.test.ts` (from its "the guard" section on). `typescript` imports from the package's tests (`import ts from "typescript"`, the root's 5.9.3), so no tokenizer was written. `checkSource(text, file)` parses the text and walks every node:
- **A logger's call.** It is a call of `<L>.<level>(…)`, where `<level>` is fatal, error, warn, info, debug or trace, and `<L>` is an identifier `log` or `logger`, or a property read ending in `.log` or `.logger`. That covers `this.opts.log`, `req.log`, `request.log`, `app.log`, `svc.app.log` and `this.log?.`. The call passes only if:
  - the message is a string literal or a template with no substitution;
  - a single literal argument stands alone, and a literal followed by more arguments is refused;
  - there are at most two arguments;
  - the fields are either a direct call of a helper (`errorLogFields`, `kindNote`) or an object literal. In the object literal, each property must be one of:
    - a spread of a helper's call;
    - shorthand whose name is on `NAMES`;
    - `key: value`, where the value is a literal, `undefined`, a call of `errorLogFields`, `kindNote` or `errorName`, or an identifier or property read whose (last) name is on `NAMES`.
- **Refused anywhere in a scanned file:**
  - `<L>.<level>` not in the callee position (`.catch(log.warn)`, `x.then(null, log.error)`, `log.warn.bind(log)`);
  - `<L>[…]`;
  - `const { warn } = <L>`;
  - the identifier `console` in any position except as a property name, unless the file is in `CONSOLE_FILES`. That list is empty today: no file needs `console.`, and `main.ts` writes to stderr through `process.stderr.write`, which the guard does not read (see Minor 5).
- Each finding gives `file:line`, the rule and the text.
- Files: every `src/**/*.ts` except `*.test.ts`.

**The allow-list (`NAMES`, 7 names)**, with why each is safe:
- `attempt`: a count.
- `code`: an app code or an exit status. It is logged as `errCode`.
- `kind`: the service's own work label.
- `length`: a count.
- `signal`: a signal's name.
- `what`: the service's own work label.
- `when`: one of two fixed phrases.

The helper calls a value may hold are `errorLogFields`, `kindNote` and `errorName`.

**Calls changed so that they pass** (the guard named 15 findings in 9 calls; they are listed by their current lines):
- `state.ts:581`: `` `${kind} failed` `` became `{ ...errorLogFields(err), work: kind }, "work failed"`.
- `state.ts:864`: `` `${what} failed` `` became `{ ...errorLogFields(err), work: what }, "background work failed"`. No test read either message.
- `state.ts:943` (the index's warning) became `{ warning: kindNote(w, ["library.sqlite could not be opened"]) }`.
- `state.ts:1268` (the watched folders' warning, was `scrubPaths(w)`) became `kindNote(w, WATCH_WARNINGS)`. `WATCH_WARNINGS` is at `state.ts:98`: `WATCH_REASONS.settingsUnreadable` and the beginning of `watch-choices.ts`'s set-aside sentence.
- `state.ts:1864` (`importLog`) and `state.ts:1873` (`findLog`): the note goes through `kindNote(note, ["bulk import"])` and `kindNote(note, ["find:"])`.
- `routes/zotero-sync.ts:256`: `kindNote(scrubPaths(String(note), roots), ["zotero sync"], 300)`. The same bound as before; a note that does not start "zotero sync" is now dropped.
- `routes/zotero-sync.ts:337`: `kindNote(note, ["zotero sync scheduler"])`.
- `keep-awake.ts`: `failed(why, msg)` logged a parameter as its message and a conditional as its fields. Each place now logs where the failure is found (`:75`, `:84` `errorLogFields(err)`; `:91` `{ errCode: code, signal }`), and `failed()` (`:99`) only holds. The messages and the number of lines are as before (keep-awake tests unchanged and passing).
- `server.ts:235`: the forwarding wrappers `(o, m) => app.log.info(o, m)` became `log: app.log`. The logger itself is handed to the state, so every call of it is a call the guard reads.
- `main.ts:122`: `warn: (m) => svc.app.log.warn(m)` became `warn: () => svc.app.log.warn("the port could not be remembered for next time")`. `port-memory`'s only warning is the fixed `PORT_NOT_REMEMBERED`. A log line, not seen by the researcher.

**New helper.** `kindNote(note, known, max = 2000)` at `errors.ts:308`. It returns the note, at most `max` characters, only when it begins with one of `known`; otherwise it returns `undefined`, and pino leaves an undefined field out. NEEDS A RULING (small): the ruling named the helper of `errorLogFields` and `errorName`. This second helper is my addition, so that the six note and warning sinks pass without putting `note` or `warning` on the allow-list. The alternative was to drop those lines.

**The guard's own tests:**
- "refuses …": 45 rows. These are the review's 28 shapes, caught and missed alike (rows 1–31: the 28, plus the old table's `err` as the first argument, `e.stack` and `err.name`). After them come the brief's shapes:
  - a message with a substitution, and a message held in a variable;
  - the old keep-awake conditional;
  - `x.then(null, log.error)`, `describe(…)`, `.message.slice`, a spread note;
  - a `title` field;
  - `log["warn"]`, `.bind`;
  - `console.log`, `console` taken as a value;
  - raw `{ note }`, and `scrubPaths(w)`.

  Each row must give at least one finding.
- "a finding names its file and line".
- "lets through …": 16 rows, one for each shape the sources use.
- "every log call in the service's sources …": no finding. Seen failing first with the 15 findings above. Proved again afterwards: I created `apps/library-service/src/r775-guard-probe.ts` holding `log.warn({ reason: err }, "probe")`. The test failed with 1 finding, and the file was removed by its exact name. No permission check refused this.
- "kindNote (R775)": keeps, bounds, drops (a non-matching note, a note not at the start, a non-string).

### Minor 1 — `errors.ts:285-291`
- When the message is not empty and is not found in the stack, `at` is left out.
- An empty message still drops only the stack's first line, which is the error's name.
- Test: `log-fields.test.ts`, "a message changed after the stack was read …". This is the reviewer's probe: the stack is read, then the message is changed. It expects `{ err: "Error" }` and none of the planted text. Seen failing first: `at` held `https://host.example/x?key=SECRET123`.

### Minor 4 — `media.ts:535-536`, `keep-awake.ts:91`
- The field `code` became `errCode`.
- Tests, each reading the line written by the service's own logger, with its redaction:
  - `media.test.ts`, "R775 (FR-794 Minor 4) …" (a damaged recording): `{ errCode: "CONFLICT", when: "before the first byte" }`, with no `code` field.
  - `keep-awake.test.ts`, "R775 (FR-794 Minor 4) …" (KeepAwake on `svc.app.log`): both exits, the long-run one and the quick one, log `{ errCode: <n>, signal: null }`.
- Both were seen failing first: the field was `"[redacted]"` under `code`.

### Existing tests and calls changed
- `log-fields.test.ts`: the old regex guard (`LOG_CALL`, `ERR_NAME`, `RULES`, `scanSource`) and its two tables were replaced by the allow-list guard. All the old "refuses" rows are kept as rows. The old "allows" row `req.log.info({ code: e.code, when }, …)` became `errCode`. The old "allows" row `this.opts.log.info({ note }, "find and acquire")` is now a "refuses" row, because the call was changed.
- No other existing test was changed. The calls changed are listed above.

### Minor 5 — where the service's stderr goes (found out, not mended)
1. The shell pipes the service's stdout and stderr (`apps/desktop/src-tauri/src/service.rs:214-262`). It echoes every line (pino's JSON lines included) to its own stderr as `[service] …` (`lib.rs:97-98`). No file is written. From Finder, a Mac app's stderr is not kept by the app; I could not check what macOS keeps.
2. A stderr line that starts "The library service could not start:" is also taken as the start-up reason (`service.rs:165-167`, `plain_reason`). Only its absolute, home-relative or Windows paths are replaced by "[a folder]". A quoted path is replaced whole, but an unquoted path that contains a space is only partly hidden, so a folder's later words can still show (corrected in R786). It is then SHOWN in the shell's error window (`lib.rs:168-170` → `fail`, `user_message`).
3. `startupErrorMessage` (`startup-token.ts:265`) is the raw message, with the token replaced. It can carry a path and other text quoted in the error, and that text can reach the error window and the shell's stderr. Corrected in R786: in the built app a start-up error comes before any library is opened. The shell passes no `AO_LIBRARY`, and `reopenLast` is not awaited. So a library's path reaches this message only in a development run with `AO_LIBRARY`; the app's settings paths can reach it in the product.

### Known limits
- Minor 2 (accepted): a frame carries its function's name. The app has no computed function names.
- Minor 3 (accepted): `scrubPaths` on a code path outside the app leaves a fragment when the last part of the path has a space. This affects code paths only.
- Minor 6 (accepted): `addressHeldSecret` is false where a short secret-named value, or a platform link's other parameters, are dropped anyway, and for an address with no scheme.
- The guard trusts the names on `NAMES` by name. Also, `code` read from a third-party error could be any text: today it is read only from an `ApiError` (`media.ts`) and from a child's exit status (`keep-awake.ts`).
- The guard does not read the arguments of a helper call.
- The guard does not read `process.stderr.write` (Minor 5).
- `kindNote` trusts what a sink's own notes say after their prefix. The `find:` notes quote `err.name` (runner.ts:1674) and a `FetchFileError`'s code.
- A watched-folders or index warning not on the known list is logged without its text.

### Runs
Each command was `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library-service exec vitest run src/<file> --testTimeout 120000`, one at a time, after the last commit (6f4760b), except where noted.

| file | result |
|---|---|
| log-fields | Tests 11 passed (11) |
| import-log | Tests 2 passed (2) |
| keep-awake | Tests 6 passed (6) |
| event-errors | Tests 12 passed (12) |
| capture-routes | Tests 11 passed (11) |
| move-finish | Tests 48 passed (48) |
| device-notices | Tests 17 passed (17) |
| downloads-routes | Tests 47 passed (47) |
| find-routes | Tests 47 passed (47) |
| find-browser-routes | Tests 44 passed (44) |
| zotero-sync-routes | Tests 43 passed (43) |
| media | Tests 35 passed (35) (after ad85d61; `media.ts` was not changed later) |
| port-memory | Tests 10 passed (10) |
| transcription-list-routes | Tests 24 passed (24) |
| main | Tests 15 passed (15) |

`pnpm --filter @ao/library-service typecheck` passed. `server.test.ts` was not run (very long); the coordinator's full run covers it.

## Second fix (R786)

One commit: 8c073eb (head), on 6f4760b. Not pushed. `git status --short` is empty.

### What changed
All of it is in `apps/library-service/src/log-fields.test.ts`, except the helper's run-time check (3).

1. **I3: a logger is read however it is reached.**
   - **Every level call is checked.** Every call of `<anything>.<level>(…)` or `<anything>["<level>"](…)` is held to the rule, whatever its receiver. The levels are trace, debug, info, warn, error and fatal. `skip()` now also looks through `as`, `<T>` and `satisfies`, as well as parentheses and `!`.
   - **A logger used as a value is refused.** A logger is an identifier `log` or `logger`, `.log` / `.logger`, or `["log"]`. It is allowed only as:
     - the receiver of a level call or of `.child(…)`;
     - the value of a property named `log` (`{ log: app.log }`, `{ log }`);
     - either side of an assignment to a member named `log` (`this.log = opts.log`, `keep-awake.ts`).
   - **Declarations and types are not values.** Names being declared, properties' names and types are not counted as uses.
   - **`<logger>.child(…)`:** its single argument is held to the rule for fields.
   - **A level method taken as a value** is refused when its receiver is a logger. A property of that name read from anything else is data. For example, `errorBody(…).error` appears three times in today's sources.
   - **Two short named lists, each entry with a reason:**
     - `RECEIVERS`: `port-memory.ts: opts`. This is `ListenOptions.warn`, a sink that is handed only the fixed `PORT_NOT_REMEMBERED`; `main.ts` turns it into a log call with a literal. Under my rule it would fail, because its message is a constant, not a literal.
     - `LOGGER_VALUE_FILES`: `end-process.ts`. It reads the logger's destination stream (pino's symbol) to wait for its last write before the exit, and writes nothing to the logger. The ruling named only a list of receivers, so this second list is mine. The only other way was to rename the product's parameter just to avoid the guard.
   - **Confirmed:** today's level calls on other receivers are `zotero-sync-scheduler.ts:161,189` (`this.o.debug?.("…")`, literals: these pass the rule) and `port-memory.ts:86` (named above).
2. **A computed key in the fields object is refused** (`{ [k]: v }`).
3. **An empty `kindNote` prefix.**
   - The helper (`errors.ts:309`) ignores an empty beginning, so `[""]` keeps nothing.
   - The guard refuses a `kindNote` call whose array of beginnings holds an empty literal, or that has no second argument.
   - Tests:
     - "kindNote (R775) > an empty beginning keeps nothing (R786)". Seen failing first: it kept the look-up note.
     - The "refuses" row `{ note: kindNote(err.message, [""]) }`.
4. **`console` is refused wherever it is reached:** bare, as any member's name (`globalThis.console`, `window.console`), or as `x["console"]`. Only a property assignment's own key is exempt.
- **Known limits.** A comment at the top of the guard says what it does not catch:
  - a variable whose NAME is on the allow-list can still hold anything;
  - `err.code` taken from another library's error.

### Tables
- **"refuses": 68 rows, each with at least one finding.**
  - The 45 earlier rows.
  - The second look's 22 shapes less the 3 of the known limits: 19 rows. These are the 11 refused before, the 5 of I3, the computed key, the empty prefix and `globalThis.console`.
  - 4 neighbours: `log.child(fieldsOf(err))`, `window.console.error`, `globalThis["console"]`, and a logger handed on under another name (`start({ sink: this.opts.log })`).
  - **All 19 of the 22 shapes that should be refused are now refused.**
- **"lets through": 20 rows.** The earlier 16, plus:
  - `new KeepAwake({ log: this.opts.log, … })`;
  - `this.log = opts.log`;
  - `log.child({ attempt }).info({}, "x")`;
  - the scheduler's `this.o.debug?.("…")`.
- **"passes, known limits": 3 rows.**
  - `function n(kind) { log.warn({ kind }) } n(err.message)`;
  - `const what = err.message; log.warn({ what })`;
  - `{ errCode: err.code }`.

### Real files
- No product call had to change. The two named entries above are what today's sources needed.
- The real-files test passes on today's sources.
- **Proof that it fails on a planted I3 call.** I created `apps/library-service/src/r786-guard-probe.ts` (`const l = opts.log; l.warn({ reason: err }, "probe")`). The test failed with 2 findings ("logger as a value: opts.log", "field: reason: err"), and the file was then removed by its exact name. No permission check refused this.

### Runs
Each one alone, `nice -n 10`, at 8c073eb:
- log-fields: Tests 13 passed (13)
- import-log: Tests 2 passed (2)
- keep-awake: Tests 6 passed (6)
- `pnpm --filter @ao/library-service typecheck`: exit 0. A first run found one type error in the guard (`QualifiedName.right`), which I fixed before the commit.
