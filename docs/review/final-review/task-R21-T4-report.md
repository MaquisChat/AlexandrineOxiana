# R21 T4 report: the probe says what it found; `markOffline` exported (FR-795)

Branch `r21-t4-folder-verdict`, worktree `.claude/worktrees/agent-af6a47bbaabbe0f35`. Head commit **513827f** `feat(library): the folder probe says whether the library's folder is there (FR-795)`. It is one commit on 48d5a82. It is not pushed, and `git status --short` is empty.

## What was built (file:line, `packages/library/src/`)
- **`fs/library-folder-watch.ts`**
  - :20-27 the module doc gains the FR-795 paragraph.
  - :40 `FolderAnswer`.
  - :46 `NO_VERDICT_CODES`: EMFILE ENFILE ENOMEM EAGAIN EINTR EBUSY.
  - :54 `folderAnswerOf`. A resolved value whose `isFile` is a function returning false gives `gone`/`NOTFILE`; any other resolved value (including `undefined` and `{}`) gives `there`. A rejection with a string code outside the set gives `gone` with that code; any other rejection gives `no-verdict`.
  - :94 `opts.onAnswer`.
  - :119 helper `hand`. It calls `onAnswer(folderAnswerOf(r))` and swallows a throw, as `tell` does. Nothing is logged.
  - :129-149 the settle. It gives `answered` the outcome, then checks token and `stopped`, then `hand(r)`, and only then the existing silent → `onChange(false)` step. So the answer comes before `onChange(false)`, once per settled probe, and never after `stop()`.
- **`index.ts`**
  - :7-8 exports `NO_VERDICT_CODES`, `folderAnswerOf` and the type `FolderAnswer`.
  - :49 exports `markOffline`.
- **Doc lines only (ruling 2):**
  - `reconnect.ts:1348` (watchAvailability): "Not used by the service (FR-795)…".
  - `library.ts:536` (markOnline): the same line.
  - `library.ts` markOffline's doc: "Package-internal" was replaced by "Exported for the service… (FR-795, R759 2)". library.ts is not in the plan's file list. I touched it for ruling 2's doc line on markOnline: comments only.

## Something the plan did not expect
- **A `stat` that throws synchronously** used to be turned into `Promise.resolve()`, which would have classified it as `there`.
  - It is now `Promise.reject(error)` (:144), so it is classified like a rejection. `onChange` behaviour is identical: both paths reach the same `answered`.
  - T1's test "a stat that throws at once is an answer…" passes untouched.
- **The plan names `lock.test.ts` as "must not change". No such file exists.**
  - The lock and heartbeat behaviour is tested in `library.test.ts` and `reconnect.test.ts`; I ran both.
  - No test file references `startHeartbeat` or `HEARTBEAT_MS` except the new one.

## Tests (all new, in `fs/library-folder-watch.test.ts`; the 15 existing tests are untouched; only the import line was widened)
All of these failed first unless noted. The first run gave 26 failures out of 41: `onAnswer` was never called (`expected [] to deeply equal [...]`), `NO_VERDICT_CODES is not iterable`, and `markOffline is not a function`.
- **Classification:**
  - "a file is there" (:539).
  - "%s is gone with its code" ×9 (:554).
  - "%s is no verdict" ×6 (:569).
  - "the no-verdict codes are exactly the six process-local ones" (:582).
  - "an error without a code is no verdict" (:586): also a non-string code, a string, undefined and null.
  - "a stat that throws at once is classified like a rejection" (:605). It failed first, with no `onAnswer`. That it catches the old `Promise.resolve()` (which would give `there`) is shown by reading only.
  - "library.json that is a folder is gone (NOTFILE)" (:626): a real folder under a temp root.
- **"onAnswer once per settled probe; none after stop(); onChange as before" (:642):**
  - the order `[true, {gone EIO}, false]`;
  - a probe in flight at `stop()` gives nothing;
  - a stray tick after stop gives nothing.
- **"the real folder renamed away and back under the temp root: gone ENOENT, then there" (:682):** real `stat`, manual clock, `vi.waitFor`.
- **The coordinator's throw tests:**
  - "an onAnswer that throws on a resolved probe…" (:707).
  - "…on a rejected probe…" (:736).
  - "…without a clock, is no unhandled rejection from the settle" (:762).
  - First run: they failed because `onAnswer` was not called.
  - Then, with `onAnswer` called directly (no guard): the manual-clock tests failed with `onChange(false)` missing (`[true, {there}]`) and the default-clock test failed with `strays` holding `Error: listener fault`.
  - With `hand`, they pass. Each asserts `silent()`, the `onChange(false)` after the throwing answer, a new probe at the next tick, and no stray errors.
- **"markOffline from the package index: a change is refused with ReadOnlyLibraryError('offline'); with the folder renamed away, 5 heartbeat ticks over 150 s of the fake clock leave the reason 'offline', never 'locked-by-other-device'" (:836):**
  - It imports from `../index.js`.
  - It includes a control: a second library without markOffline, folder away, the same 5 ticks, which gives `locked-by-other-device`. The control passed before the export existed; the test then failed at `markOffline is not a function`.
  - It asserts the heartbeat timer was cleared and the error's `reason === "offline"`.
  - Every library is closed in `finally`, after the folder is renamed back, and the temp roots are removed by `onTestFinished`.

## Researcher-visible sentences
None.

## Existing tests changed
None. Only the test file's import statement was replaced by a wider one.

## NEEDS A RULING
(empty)

## Runs (each alone, `nice -n 10`)
- `src/fs/library-folder-watch.test.ts`: Tests 41 passed (41)
- `src/reconnect.test.ts`: Tests 58 passed (58)
- `src/library.test.ts`: Tests 35 passed (35)
- `src/import/zotero-sync.test.ts` (uses markOffline): Tests 78 passed (78)
- `pnpm --filter @ao/library typecheck`: clean (tsc, no output)

minor (deferred): none.
