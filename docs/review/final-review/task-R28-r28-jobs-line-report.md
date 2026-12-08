# Round 28, branch `r28-jobs-line` (worktree fr-832): report

Head: dff5db7 (two commits on 4a42077). Not pushed.

## Item: FR-852 point 5 and FR-847 point 4, the line "Transcribing recordings n/100"

**Read chosen.** I added a field `transcriptions` to the existing `GET /jobs` rather than adding a new route.
The Transcript screen's read (`GET /projects/:id/sources/:sid/transcription`) works one source at a time, so it
cannot say what runs in a project or a library. `GET /jobs` already lists background work per project, takes an
optional `projectId`, and already skips locked projects (`isUnlocked`). Each entry is
`{ jobId, projectId, status: "queued" | "running", progress? }`.

**Which transcriptions count as "running or waiting".** The service lists the transcriptions it holds now as
queued or running, which are the same ones its events show on the line. It does not list a run that is only
pending in the journal and that nothing is running (the line's events already remove those with `finished: true`).

**Locked projects.** A locked project's transcription is never listed. The lock drops it from the registry, and
`running()` also checks `isUnlocked`. `GET /jobs?projectId=<locked>` returns an empty list and nothing of the job,
which matches how the route already treats a locked project's failures.

### Service (commit e038c75)
- `apps/library-service/src/transcriptions.ts`: new `Transcriptions.running(lib)`.
- `apps/library-service/src/routes/jobs.ts`: `GET /jobs` gains the `transcriptions` field.
- Tests in `src/transcription-jobs.test.ts`, describe "FR-852 (5), FR-847 (4): GET /jobs lists the
  transcriptions…":
  - "none before a start and none after the end; a running one with its progress; only transcriptions…": the
    whole entry is checked with `toEqual`.
  - "a waiting one (queued…) is listed without progress".
  - "a locked project's transcription is not listed, and nothing of it is said; another project's run still is".
  - All 3 were red before the mend (`transcriptions` was undefined) and green after.

### Screen (commit dff5db7)
- `packages/ui/src/api/library.ts`: new `runningTranscriptions()` and the type `RunningTranscription`.
- `packages/ui/src/screens/Library.tsx`: new `readTranscriptions`. It runs at three moments: when the screen
  opens (an effect), right after a lock succeeds (in the "Lock project" handler), and when the event stream opens
  again (`onOpen` when `again`). There is no polling timer.
- How the answer is applied:
  - A listed transcription that the screen does not show is added, at the progress the service knows, or 0.
  - A `transcription:` line that the service no longer lists is removed.
  - A line that an event spoke of while the read was out is left to the events (the events are numbered).
  - Lines of other kinds are never touched, and the answer's other fields are not read. `JOB_LABELS` for text
    recognition and viewing copies still never appear.
- No words were added. The existing label `JOB_LABELS.transcription` is reused.
- `packages/ui/src/test/service.ts`: the mocked service answers `GET /jobs` with no transcriptions by default.
- Tests in `src/screens/Library.test.tsx`, describe "FR-852: the transcription line is read from the service":
  - "shows on open when the service lists a run and no event has come; a waiting one shows at 0": red, then green.
  - "goes at once after a successful lock, read again from the service": red, then green. It checks that exactly
    one read follows the lock.
  - "an event still updates the number after the service's answer": red, then green.
  - "is read again when the event stream opens again…": red, then green.
  - "a text recognition, viewing copy or import the service reports adds no line": this one is a guard. It was
    green before the mend as well, because there was nothing to break yet. It stays green after.

## Checks
- **Type checks:** `npx tsc --noEmit -p` on `packages/ui` and on `apps/library-service`. Both clean.
- **Service tests:**
  - `transcription-jobs.test.ts`: 43/43. Slowest: "N-5 … a close in the middle of a rerun of many jobs", 3.7 s.
  - `tools-routes.test.ts` (it imports `routes/jobs.ts`): 19/19. No test over 300 ms.
  - `server.test.ts` (it holds the `GET /jobs` test): 167 passed, 2 failed, 1 skipped. Slowest: the SIGTERM test,
    3.3 s. Both failures are in citations ("POST /cite…", "R390 (c): POST /bibliography…"). They fail with
    "The citation styles are not installed." (503). That looks like this worktree's environment, not this change.
- **UI tests:** 66 test files, run one at a time. These are every file that imports `api/library`, `test/service`
  or `screens/Library`, which includes every `Library*.test.tsx`. All passed, for example:
  - `Library.test.tsx`: 66/66, slowest 2.1 s (D8 rebuild).
  - `Library.firstReads`: 18/18, slowest 5.1 s.
  - `routes/library`: 17/17, slowest 6.0 s.
  - `LibraryChooser`: 30/30, slowest 5.6 s.
  - `FindAcquire`: 244/244, slowest 4.1 s.
  - `TranscriptViewer`: 96/96, slowest 2.1 s.
  - `dialogs.r145`: 42/42, slowest 0.8 s.
  - No file showed an unhandled `GET /jobs`.
- Logs are in `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/r28/`,
  named `r28-jobs-line-*`.

## Not done
- Nothing from this section. The whole `@ao/ui` folder was not run in one go: the rules here ask for single files.

## Uncertain
- I read "waiting" as queued in this service, which is what the line's events show. A run that is only pending in
  the journal (no media helper) is not listed, as today.
- The two `server.test.ts` failures were not checked against the base commit, because `git stash` is not allowed
  and there is no other installed tree.
