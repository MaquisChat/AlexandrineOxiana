# Two small screen fixes (FR-843; FR-847 point 2). Lighter process. Build.

You are the builder. Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join`, branch `r26-screens` (made from `r25-join`, d7bc7aa; dependencies installed). Work only there, in `packages/ui`. Use `git -C <worktree>` and absolute paths.

What the code is: a local-first research app for social scientists (TypeScript monorepo: pnpm 10, Node 22, strict ESM, Vitest; the screens are React in `packages/ui/src/screens`, tested with Testing Library). Both faults were SEEN in the running app on 7 December.

## Working rules (binding)
Read `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/r21-common.md`, then `r22-common.md` and `r23-common.md` in the same folder: every working rule in them binds you. In short: tests first and seen FAILING before the fix; single test files in the FOREGROUND at `nice -n 10`, one command at a time, each run under ten minutes, the tool call's own time-out raised so nothing goes to the background; no background processes; never pass `--testTimeout`; never `git stash`; never push; do not edit anything under `docs/`; remove only files you created, by exact name, never a wildcard; a command a permission check refuses is NOT tried again in another spelling or with another tool; no model name anywhere but the two commit trailers. UI rules of the project: colours from theme tokens only; user and source text through `UserText`; never `innerHTML`.

## Fix 1 — FR-843: the "Due for destruction" list is read again after "Save changes"
`packages/ui/src/screens/GovernanceSettings.tsx`. The `Retention` card reads the list of what is due only when the screen opens, after "Save time zone" and after a destruction (about :1333, :1343, :1352). "Save changes" (`save`, about :289–:313) does not touch it. So after a person saves a destruction date that has passed, the card goes on saying "Nothing is due for destruction." until the screen is closed and opened again.
- **Rule:** after a SUCCESSFUL "Save changes", the card reads the due list again and shows the new answer. After a save that failed or was refused, nothing is read again. While the list is being read again the card behaves as it does after "Save time zone" (use the same path; do not invent a new state).
- **No new sentence, no changed sentence.**
- **Tests** (in `GovernanceSettings.test.tsx` or the file that already tests the Retention card; find it): (a) the list is empty at opening ("Nothing is due for destruction."); the api's due-list answer then changes to one source; "Save changes" succeeds: the card lists the source without the screen being reopened (fails before the fix); (b) a save that is refused does not read the list again (count the api calls).

## Fix 2 — FR-847 point 2: the "Speech model" list starts on a model that is installed
`packages/ui/src/screens/TranscriptViewer.tsx`: `const [model, setModel] = useState<TranscriptionModel>(DEFAULT_SPEECH_MODEL)` (about :197); `installedModels = useSpeechModels(tools)` (about :169; `undefined` while not known; `installedModels?.[m] === false` means not installed). Today the list always starts on "medium", also when "medium" is not installed, and then shows the notice that "medium" is not installed, even while a transcription with another model is running.
- **Rules:**
  1. While a transcription of this source is running or waiting AND its record says which model it uses, the list shows that model. (If the job's record does not carry the model on this screen, do not build rule 1; say so in your report with file:line.)
  2. Otherwise, once the installed models are known: "medium" if it is installed; else the most accurate installed model (the order of `TRANSCRIPTION_MODELS`, the last installed one in it; check that the list IS ordered from least to most accurate and say so); if none is installed, or it is not known which are: "medium", exactly as today.
  3. Once the person has changed the list themselves, their choice stays for as long as the screen is open: rules 1 and 2 never override it.
- **No new sentence, no changed sentence.** The notice for a model that is not installed stays as it is and still shows when the person picks such a model.
- **Tests** (in `TranscriptViewer.test.tsx`): "medium" not installed, "small" and "large-v3" installed → the list shows "large-v3" and no "not installed" notice is shown (fails before the fix); "medium" installed → "medium"; nothing installed → "medium" with today's notice; not known → "medium"; the person picks "tiny", the installed models then arrive or change → still "tiny"; rule 1 if built.

## Nothing else changes
No other screen, no engine or service code, no new dependency, the lockfile unchanged. No test that exists today is weakened; if an existing test must change, list each changed line and why.

## Runs to report
Each alone, in the foreground: `nice -n 10 pnpm --filter @ao/ui exec vitest run <file>` for every `GovernanceSettings*.test.tsx`, `governance.firstReads.test.tsx`, `TranscriptViewer.test.tsx`, `TranscriptViewer.firstReads.test.tsx` (name each file's slowest test); then `nice -n 10 pnpm --filter @ao/ui typecheck`. (If the package's filter name differs, read `packages/ui/package.json`.) `git status --short` empty at the end.

## Commit
Two commits: `fix(ui): the due-for-destruction list is read again after a save (FR-843)` and `fix(ui): the speech model list starts on an installed model (FR-847)`. Each message ends with exactly:

```
Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01JfZFTcXP1442Jh7BrkG3hS
```

No model name anywhere else. Do not push.

## Report
`/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/task-R26-screens-report.md`: per fix what you changed with file:line; each test and that it failed first; anything you could not build as written (say NEEDS A RULING, with options); the runs with counts. Final message: at most 120 words — the head commit, the counts, anything uncertain. No file dumps.
