# Round 21, batch F — fix round (Ruling R775)

You are a FRESH implementer taking over batch F after its review. The branch `r21-f-said` (worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-5`, head 1028fe8) already holds the batch as built: FR-794 (the service's log lines about a failure carry the kind of the error, codes and the stack's frames, never the message; one helper; a guard that reads the service's sources), FR-793, FR-665. You mend what the review found; you rebuild nothing.

**The house rule: nothing identifying of a project reaches a log line** — a path inside the library, a file's name, a title, a person's name, an address with its key can each be inside an error's text or a note.

## Read first, in this order
1. The common brief: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md` (it binds you: tests first and seen failing, single test files at `nice -n 10`, the trailers, nothing under `docs/`, the rule on refused commands).
2. The batch's brief: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-f-brief.md`.
3. The first implementer's report: `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-f-report.md`.
4. **The review, in full:** `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-f-review.md` (I1, I2 with its 28 planted shapes, Minors 1–6, and its table of every log call).
5. The diff so far: `git diff 7a7125e..1028fe8` in your worktree.

## The coordinator's rulings on the review
**I1 — mend.** `apps/library-service/src/state.ts` about :1848: Find and acquire's debug sink logs every note raw, and some notes quote a look-up error's own text, which can hold the address asked. It logs only the notes the import's sink would log (find `importLog` a few lines below and its reason, R393 b): notes that name kinds only (those that start with `find:`); every other note is dropped. Test (seen failing first): a note `metadata lookup via openalex failed: … https://host/works/10.1234/x …` handed to the sink is NOT logged; a `find:` note is.

**I2 — the guard becomes an ALLOW-LIST, not a longer deny-list.** A list of forbidden spellings will always miss the next one (the reviewer planted 28 shapes; 17 passed). Rebuild the guard in `apps/library-service/src/log-fields.test.ts` so that it reads the service's source files with the TypeScript parser (`typescript` is already a dependency of the workspace: import its API in the test; if it truly cannot be imported from that package's tests, say so and use the smallest tokenizer that skips strings and comments) and checks EVERY call of a logger — `log.<level>(…)`, `this.opts.log.<level>(…)`, `request.log.<level>(…)`, `app.log.<level>(…)`, `logger.<level>(…)`, and `console.<anything>(…)` — by this rule:
- the message argument is a string literal (or a template with no substitution);
- the fields argument, if any, is an object literal each of whose properties is one of: a spread or a value of the helper's result (`logFields(…)`, or whatever the helper is called), a call to `errorName(…)`, a literal, or a plain identifier or property read whose property NAME is on an explicit allow-list written in the guard (the names today's calls really use for ids, counts, kinds and codes — build the list from the present sources and keep it as short as they allow; a name that could carry a path, a file name, a title, a person's name, an address or an error is NOT put on it: if a present call needs one, change the call and say so);
- anything else FAILS the guard, with the file and line: an error or part of one under any name, `.message`, `.cause`, `.errors`, `.reason`, `.toString()`, `"" + x`, `` `${x}` ``, `{ ...x }`, `x as Error`, `String(x)`, `JSON.stringify(x)`, `inspect(x)`, `describe(x)`;
- a logger's method taken as a value is refused too: `const { warn } = log`, `.catch(log.warn)`, `x.then(null, log.error)`;
- `console.` is refused everywhere in `apps/library-service/src` except in files the guard names with a reason (the launcher or `main.ts`, if they must write to stderr before a logger exists: see Minor 5).
The guard's own tests: the checker is a function that takes source TEXT, so the reviewer's 28 shapes (all of them, caught and missed alike) are rows of a "refuses" table, and every shape today's sources use is a row of an "allows" table; then one test runs the checker over the real source files and expects no finding. Prove the real-files test by planting one bad call in a scratch source file that YOU create under the scanned folder and remove by its exact name (if a permission check refuses that, do not try another way: the table rows are then the proof, and say so).

**Minor 1 — mend.** `errors.ts` about :288–290: when the message is not found in the stack, the helper logs NO `at` (today a message changed after the stack was first read lets its later lines pass as frames). Test with the reviewer's probe.
**Minor 4 — mend.** `media.ts` about :535 and `keep-awake.ts` about :90 log a field called `code`, which the logger's redaction always blanks: rename the field so that it survives (`errCode`), with a test that reads the logged line.
**Minor 5 — find out, do not mend.** `main.ts` about :127 writes `startupErrorMessage(err)` to stderr with only the token replaced. Read where the shell (`apps/desktop/src-tauri`) sends the service's stderr (a file? the system log? nowhere?) and what such a message can hold (a library's path?), and say it in your report in three lines; the coordinator lists it.
**Minors 2, 3, 6 — accepted, not changed** (a frame carries its function's name; a code path outside the app whose last part has a space; `addressHeldSecret` false where a short or platform parameter is dropped anyway). Say them under "known limits".

## Not yours
The bulk import's behaviour and its `unsavedStops` (batch D), the folder notice and the watch in `state.ts` (another piece of this round: `libraryFolder…`), the Governance screen (batch I), the engine.

## Runs and report
Run alone every test file of the code you touch and the files that import it (`log-fields.test.ts`, `event-errors.test.ts`, the find routes', `downloads-routes`, `capture-routes`, `move-finish`, the media and keep-awake tests), and `pnpm --filter @ao/library-service typecheck`. One commit per finding mended. Append a section "Fix round (R775)" to `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R21-f-report.md`: per finding what changed with file:line; the allow-list of field names with one word each on why it is safe; each test and that it failed first; existing tests or calls changed and why; the answer on stderr; known limits; the runs.
Final message to the coordinator, at most 150 words, exactly one: status, head commit, tests added, the size of the allow-list, anything refused or left, the runs in one line.
