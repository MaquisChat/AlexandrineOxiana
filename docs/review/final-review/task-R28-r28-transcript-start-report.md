# R28 branch `r28-transcript-start` (FR-862): report

Worktree `.claude/worktrees/fr-834`, from 4a42077. One commit, e8a68d6. Nothing pushed. No words a person sees were added or changed.

## Item 1: Re-transcribe waits for the first tools read
- What changed: `packages/ui/src/components/MissingToolNotice.tsx` has a new hook, `useSpeechModelsRead(api)`, which returns `{ installed, pending }`. `pending` is true until the catalogue read has answered or failed. It is false when no tools api is given. `useSpeechModels` now returns `useSpeechModelsRead(api).installed`, so the Capture screen works as before. In `packages/ui/src/screens/TranscriptViewer.tsx` (`Viewer`), the button now has `disabled={busy || toolsPending || …}`. It uses the button's existing disabled look. Nothing else changed.
- Tests, in `TranscriptViewer.test.tsx`, describe "FR-862: …":
  - "the button is disabled while the tools read is pending and enabled once it answers"
  - "the tools read fails: the button is enabled and the list shows medium"
  - "with the tools read held, a click sends no request to start a transcription"
  - All three were red before the change and green after.

## Item 2: the "… is not installed …" line goes when the list moves to an installed model
- What changed: `TranscriptViewer.tsx` (`Viewer`), during render, the same pattern the list already uses. If `failedWith` is a TOOL_NOT_INSTALLED error for speech model X, the shown model is not X, and `installedModels[shown] === true`, then `transcribeFailure` and `failedWith` are cleared. In every other case the line stays: same model, a move to a model that is not installed, or a move while it is not known which models are installed.
- Tests:
  - "a refusal line for medium goes when the list moves to tiny, an installed model": red before, green after.
  - "the line stays while the list does not move, and when it moves to a model that is not installed": green before and after. It guards against clearing too much.
  - "when it is not known which models are installed, a move to tiny keeps the line": green before and after. Same guard.

## Checks
- Type check: `npx tsc --noEmit -p packages/ui` passed with no errors.
- Test files, each run one at a time:

| File | Tests passed | Slowest test |
|---|---|---|
| `TranscriptViewer.test.tsx` | 102/102 | about 2.1 s, "after the event stream drops, the job's state is read again…" |
| `TranscriptViewer.firstReads.test.tsx` | 12/12 | about 3.1 s, an event-stream reopen test |
| `transcriptModel.test.ts` | 5/5 | 2 ms |
| `MissingToolNotice.test.tsx` | 11/11 | 287 ms |
| `MissingToolNotice.hookups.test.tsx` | 9/9 | 213 ms |
| `routes/tools.test.tsx` | 10/10 | 300 ms |
| `Capture.test.tsx` (uses the changed hook) | 114/114 | not recorded |

## Not done
Nothing.

## Uncertain
- The line is cleared only for a refused start (`transcribeFailure`). A run that ENDED failed with TOOL_NOT_INSTALLED (`jobFailure`) is left as it is. The entry speaks only of the refused press, and clearing that line too would need extra state.
- After item 1, the "tools answer arrives" path of item 2 can hardly happen, because a press is no longer possible before the answer. That path is therefore tested through the person's pick only.
- Part 1 and part 2 are in one commit, not two.
