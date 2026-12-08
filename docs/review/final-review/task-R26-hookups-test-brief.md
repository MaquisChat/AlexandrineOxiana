# Task: bring one screen test up to the ruled behaviour of the Speech model list (test only)

You have none of the earlier context; this brief is complete. Work only in the worktree
`/home/user/AlexandrineOxiana/.claude/worktrees/kg-join` (branch `r26-join`). Use `git -C` and absolute paths.
Do not push. Do not change any product file. Do not use `git stash`.

## What happened

The full test run of this branch has ONE failing test:

`packages/ui/src/components/MissingToolNotice.hookups.test.tsx`, in `describe("the transcript viewer")`:
`it("uses the app's default model (R158); one that is not installed is shown as such with a link, and is not started")`
— `expected 'small' to be 'medium'` at the line `expect(select.value).toBe("medium");`.

The test pins the OLD behaviour (the list always starts on "medium"). The behaviour was changed on purpose
(ruling R908, list entry FR-847 point 2), in `packages/ui/src/screens/TranscriptViewer.tsx`:

The Speech model list starts on
1. the model of a job that is running or waiting, if there is one; otherwise
2. "medium" (the app's default, R158) when it is installed, or when what is installed is not known; otherwise
3. the most accurate model that IS installed; otherwise (none installed) "medium".
A model the person picks is kept.

The product is right; the test is out of date. The screen's own tests for this are in
`packages/ui/src/screens/TranscriptViewer.test.tsx` under
`describe("FR-847: the Speech model list starts on a model that is installed")` — read them for the style.

## What to do

Replace that one `it(...)` with tests that pin the ruled behaviour and keep everything the old test guarded
(the hook-up of the "not installed" notice and its link). Keep the fixtures the old test uses
(`catalogue()`, `toolsService`, `transcriptService`, `server.use(...cat.handlers, ...svc.handlers)`).

1. **Only "small" installed** (the old test's catalogue): after the catalogue has loaded
   (`waitFor` on the "medium" option's text matching `/not installed/`), the list's value is `"small"`;
   the options are still `[...SPEECH_MODELS]`; no text matching `/is not installed/i` is shown as a notice
   (mind: the option text "… not installed" inside the `<select>` is not the notice — assert on the notice the
   way the old test's last lines do, or with a query that cannot match an `<option>`); "Re-transcribe" is enabled.
   Then the person picks "medium": the notice `speech model “medium” is not installed` appears with the link
   named `/optional tools/i` whose `href` is `` `${PATHS.tools}?tool=speech-medium` ``; "Re-transcribe" is disabled.
   Then picks "small" again: enabled, notice gone.
2. **No speech model installed** (the unchanged `catalogue()` if none is installed there — check; otherwise map
   every `speech-*` tool to not installed): the list starts on `"medium"`; the notice and the link for
   `speech-medium` are shown; "Re-transcribe" is disabled. This keeps the old test's title claim
   ("one that is not installed is shown as such with a link, and is not started").

Titles in plain words, naming R158 and FR-847. Each test ends with `view.unmount()` as the old one does.
If the timing of the first render makes the value read "medium" before the catalogue loads, wait with `waitFor`
for the ruled value; do not weaken the assertion.

## Check that each new test can fail

For each new test, say in the report which assertion fails if the product line is changed back. Do this by
reasoning from `startingModel` in `TranscriptViewer.tsx`; do NOT edit the product file to try it.

## Running tests (strict; another long test run is using this machine)

- Run ONLY this one file, in the foreground, once per attempt, never anything wider:
  `cd /home/user/AlexandrineOxiana/.claude/worktrees/kg-join/packages/ui && nice -n 19 pnpm exec vitest run src/components/MissingToolNotice.hookups.test.tsx > /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/hookups-test.log 2>&1; echo "exit $?"; cd /home/user/AlexandrineOxiana`
  then read the log file with the Read tool or `grep`/`tail`. Never pipe test output into `rev` or `head`.
  Do not pass `--testTimeout`. Raise the tool call's own time-out to 5 minutes.
- Do NOT run `pnpm test`, the typecheck, the linter, or any other test file. (They run afterwards, alone.)
  Write the test so that it type-checks: use only names the file already imports; add an import only if needed.
- If a command is refused by the permission check, do not try it in another spelling or with another tool; report it.
- Remove only files you created yourself, by exact name. The log file stays.

## Commit

One commit on `r26-join` in that worktree, only this test file:

```
test(ui): the missing-tool hook-up test follows the Speech model list's ruled start (FR-847, R908)

<two or three plain lines on what the tests now pin>

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model names anywhere else. No other file changes.

## Report (short, no file dumps)

- the commit id; the test titles; the file's result line from the log (tests passed/failed, duration);
- for each new test, which assertion would fail on the old behaviour;
- anything uncertain, or anything you found in the file that still pins old behaviour.
