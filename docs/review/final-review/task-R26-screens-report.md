# R26 screens report (branch r26-screens)

## Fix 1, FR-843 (commit 08b8110)
GovernanceSettings.tsx: new state `savedCount` (next to `busy`), bumped after a successful save (right after `setStatus({kind:"saved"})`); passed to `Retention` as `reloadKey`; `Retention.load` depends on it, so the existing `useEffect(load,[load])` reads the list again (same `load` path as after "Save time zone"). Refused/failed saves do not bump it.
Note: `load` also resets the time-zone input to the saved zone, as it does after "Save time zone"; an unsaved typed zone is lost on a successful rules save.
Tests (GovernanceSettings.test.tsx, "FR-843"): (a) list re-read after successful save shows the source - failed first (could not find "Interview audio"); (b) refused save (409) makes no further read - guard, passed.
No sentence added or changed.

## Fix 2, FR-847 point 2 (commit 43027b5)
TranscriptViewer.tsx: `chosenModel` state (person's pick); `model = chosenModel ?? runModel ?? startingModel(installedModels)`. Rule 1 built: the job record carries `model` (shared/src/api/transcripts.ts:99); used while `isPending(job)`. `startingModel`: medium if installed or unknown; else last installed of TRANSCRIPTION_MODELS; else medium. TRANSCRIPTION_MODELS = ["tiny","small","medium","large-v3"] (shared/src/api/tools.ts:29): ordered least to most accurate.
Tests (TranscriptViewer.test.tsx, "FR-847"): large-v3 case and running-job case failed first; medium installed, nothing installed (notice kept), not known, own choice "tiny" kept when models arrive pass (guards).
No sentence changed. No existing test changed.

## Runs (all pass)
GovernanceSettings.backup 6; .certificates 21; GovernanceSettings 104; governance.firstReads 37; TranscriptViewer.firstReads 12; TranscriptViewer 86; typecheck clean. Slowest tests per file not recorded. git status clean.

## Follow-up (third commit)
GovernanceSettings.tsx `Retention.load`: `setZone` is functional; `saved` from the answer, `input` kept when it differs from `saved ?? ""`. `reloadKey` moved to `useEffect(load, [load, reloadKey])`; `load` no longer depends on it; `void reloadKey` dropped.
Test (a) "FR-843 follow-up": typed zone kept after a successful Save changes, and the list read once more; failed first. (b) the existing test "I1: a zone saved in the Retention part changes the card at once" (and the Tokyo/Oslo one) pin the after-"Save time zone" behaviour; none added.
Slowest tests: GovernanceSettings 763ms (Elicit box and vendors field); certificates 690ms (review 2 Minor 1); backup 350ms (one press makes one backup); governance.firstReads 1116ms (a read that never settles); TranscriptViewer 2149ms (after the stream drops); TranscriptViewer.firstReads 3053ms (a stream that has opened is never dropped).

Note: the first run of the third commit failed the existing M9 test (a zone typed for one project carried to another); fixed by clearing the zone state when projectId changes (amended into the commit). Final counts: GovernanceSettings 105, certificates 21, backup 6, governance.firstReads 37, TranscriptViewer 86, TranscriptViewer.firstReads 12; typecheck clean.
