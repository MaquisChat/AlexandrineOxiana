# Internal transcript resume diagnosis

14 December 2026 UTC

All five new synthetic tests passed on test-only `0a88c032` (`held/speech-resume-checks` from `6f93213a`) and Build 30 source `8bf98e77` with the same four test file changes applied locally as `ae19d9b3`. The comparison made no release changes.

- The worker decoded 90 seconds of PCM audio with PyAV and ran bundled Silero. Only the recognizer was mocked. It received measurable tones at 12, 52 and 75 seconds. JSON and VTT contained those cues on disk and in memory.
- Separate service tests used real encrypted writes and a stub worker. The resumed job kept its ID and preserved the pair ending at 48 seconds. Success stored a new pair with a cue starting at 75 seconds. A missing `medium` reported by the worker triggered no new write.
- Chromium used the real service, an encrypted project, 90 seconds of silence and a fake recognizer. It saved v1 through 48 seconds, locked during a held `tiny` retry, unlocked and reopened the viewer while the resumed job was held. On release it automatically showed v2 with a 71–75 second cue. Raw JSON and VTT were checked for both versions. Selecting unavailable `medium` disabled submission and sent no additional request.

Timing probes on both sources delayed initial status requests. With the new event connection live through completion, the viewer selected v2 automatically. When both the first status GET and the new `/events` GET were held until the resumed job finished, the initial list loaded v1 and never refreshed. The initial status read and the reread on connection returned genuine `done` replies. Reopening from the Library showed v2 on both sources. The local-only failing check `0fabb626` from `0a88c032` used the same two delays and verified both raw files per version. Its automatic selection check timed out at 15 seconds twice on the development head.

`TranscriptViewer.tsx:634–655` refreshes on completion only if that viewer previously saw the job queued or running. In R1063 the viewer saw a running job and refreshed the list, then kept v1 selected after a journal reply without result paths. [R1063](../handoff/LEDGER.md#r1063--transcript-viewer-journal-completion-probe-14-december-2026-utc)

The FR-900 fix awaits the owner's choice under R1029. The cause of Check A remains open, including the role of the owner's recording, drive, model and Mac. Real speech recognition and any data loss in Check A remain unverified. [Build 30 owner report](test-build-30.md#owner-report--10-december-2026)
