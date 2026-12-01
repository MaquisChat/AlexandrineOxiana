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
