# Build 30: two checks for you

**Ready for your two checks.** Both GitHub runs for retry `8bf98e77` are green. Download the [Apple Silicon disk image](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744243/artifacts/16354457573). See the [CI run](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744327) and [Mac run](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744243).

I rehearsed both actions in Chromium with synthetic audio and fake speech on this same product code. Try them on your Mac with an installed speech model.

**Current result:** Mac Desktop #43 and CI #438 attempt 2 both succeeded on retry commit 8bf98e77. The unit tests reported 14,471 passed and five skipped. The scale check used 55,441 ms and 347 MB. App end-to-end reported 246 tests in 37.4 minutes. The FR-899 test passed without a test change. [CI #438 run](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744327) · [Linux unit job](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744327/job/148826484896) · [Mac Desktop #43](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744243) · [Download the Apple Silicon disk image](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744243/artifacts/16354457573)

**Current automated Mac result (retry 8bf98e77, run #43):** all three jobs green; release/disk-image and debug launch checks passed. Nonexpired artifacts: Apple Silicon disk image ID 16354457573, extension ID 16354741959, worker bundle report ID 16355646687. Logs: `one-job:` maximum kill-to-exit 115 ms, parent-killed child gone in 15 ms, worker answered, tiny load 452 ms; `telemetry:` no file/request in 57 seconds, positive control wrote; `held-copy:` no link and zeros read back, 2048 MB in 1075 ms, largest pause 15 ms, lock parts 12 ms (2048 MB and 20 files) and 36 ms (500 files). The held-copy probe is informative, not a release gate. [Mac #43](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744243) · [build job](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48446744243/job/148812338945)

**Original automated Mac result (ce775e76, run #42):** Desktop (macOS) #42 succeeded with all three jobs green. The release/disk-image check and debug launch-check passed. The nonexpired `alexandrine-oxiana-macos-apple-silicon` artifact is ID 16353046138; the extension artifact is ID 16351178241. The run logs report `one-job:` maximum kill-to-exit 46 ms, child gone 31 ms after parent kill, worker still answering; `telemetry:` no request or file in 50 seconds while the comparison wrote; and `held-copy:` zero readback, 2048 MB in 1197 ms, largest pause 10 ms, with lock parts 11 ms (2048 MB and 20 files) and 35 ms (500 files). The held-copy probe is informative, not a release gate. [Desktop (macOS) #42](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48440719246) · [Apple Silicon job](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48440719246/job/148791421829)

For each check, make a separate encrypted test project and use a recording you can delete. Set up the project and its legal-basis rule as in the first two steps of Build 29's lock check. [Build 29 setup](test-build-29.md#t1-lock-an-encrypted-project-during-a-transcription-about-15-min)

## A. Lock, then unlock, during transcription

1. Add the test recording and open it. Press **Play the recording and transcribe it**, choose an installed speech model and press **Re-transcribe**.
2. Press **Back to library** while the transcription is running. Check that “Transcribing recordings” is visible.
3. Press **Lock project**. Check that the project is marked “Locked” and the transcription progress has disappeared.
4. Enter the project passphrase and press **Unlock**. Wait for transcription to finish, then open the recording and check that a new transcript version was saved.

**Answer:** A. Worked as described · B. Worked, but something looked wrong (say what) · C. Did not work (say what happened) · D. Could not try it.

## Owner report — 10 December 2026

**Check A remains open.** The owner said the lock looked fine, though it may have taken two clicks. After unlocking, the transcript was visible through about 48 seconds and was incomplete. Audible speech continued after 0:48. Two “Re-transcribe” attempts still left only a short section visible. The drive was connected and visible in Finder when “Re-transcribe” was pressed. After the last attempt, the recording screen said “The speech model ‘medium’ is not installed on this computer. Install it from the Optional tools screen.” The owner did not confirm that the Optional tools screenshot and Check A were from the same launch. The speech model used before the retries, input duration and app/build versions are unknown.

The Optional tools screenshot shows “Choose folder…” and “Use this Mac”, identifying the external-drive preview. The tiny and small models are marked unavailable with a download folder unavailable message. The screenshot's timing relative to the retry attempts is unknown and it does not establish which model was used for Check A. **Check B has no answer yet.**

## B. Destroy a due recording while it is transcribing

Add the disposable recording to your second test project. Before transcribing, open **Governance and records**. In **Retention and destruction**, set **Destroy raw data after** to yesterday and press **Save changes**. Wait for “Saved.” and check that the recording appears under **Due for destruction**. Then press **Back to library**.

1. Start a transcription of the test recording and return to the Library. While “Transcribing recordings” is visible, open **Governance and records** and press **Destroy raw data**.
2. In the confirmation box, type `destroy` and press **Destroy permanently**.
3. Check that the box closes and the page says “Nothing is due for destruction.” Check the newest destruction certificate: it should say “This certificate matches the project's audit log.”
4. Return to the Library, open the recording's source, and look under **Files**. The line should identify the kind and date, in the form `audio · destroyed on …`. The transcription should stop, and no transcript should be saved for the destroyed recording.

**Answer:** A. Worked as described · B. Worked, but something looked wrong (say what) · C. Did not work (say what happened) · D. Could not try it.
