# Build 30: two checks for you

I rehearsed both actions in Chromium with synthetic audio and fake speech. Use these checks on your Mac with an installed speech model once both GitHub runs are green. [CI #437](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48440719248) · [Desktop (macOS) #42](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48440719246)

**Current gate:** Desktop (macOS) #42 is green, but CI #437 is red on two unit tests. Do not use these manual checks until CI is green as well. The CI failures are under investigation; if both are proven test-only, both workflows will be rerun under request 30 with an updated note. [CI #437 unit job](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48440719248/job/148791355233) · [Desktop (macOS) #42](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48440719246)

**Automated Mac result:** Desktop (macOS) #42 succeeded with all three jobs green. The release/disk-image check and debug launch-check passed. The nonexpired `alexandrine-oxiana-macos-apple-silicon` artifact is ID 16353046138; the extension artifact is ID 16351178241. The run logs report `one-job:` maximum kill-to-exit 46 ms, child gone 31 ms after parent kill, worker still answering; `telemetry:` no request or file in 50 seconds while the comparison wrote; and `held-copy:` zero readback, 2048 MB in 1197 ms, largest pause 10 ms, with lock parts 11 ms (2048 MB and 20 files) and 35 ms (500 files). The held-copy probe is informative, not a release gate. [Desktop (macOS) #42](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48440719246) · [Apple Silicon job](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48440719246/job/148791421829) · [CI #437](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48440719248)

For each check, make a separate encrypted test project and use a recording you can delete. Set up the project and its legal-basis rule as in the first two steps of Build 29's lock check. [Build 29 setup](test-build-29.md#t1-lock-an-encrypted-project-during-a-transcription-about-15-min)

## A. Lock, then unlock, during transcription

1. Add the test recording and open it. Press **Play the recording and transcribe it**, choose an installed speech model and press **Re-transcribe**.
2. Press **Back to library** while the transcription is running. Check that “Transcribing recordings” is visible.
3. Press **Lock project**. Check that the project is marked “Locked” and the transcription progress has disappeared.
4. Enter the project passphrase and press **Unlock**. Wait for transcription to finish, then open the recording and check that a new transcript version was saved.

**Answer:** A. Worked as described · B. Worked, but something looked wrong (say what) · C. Did not work (say what happened) · D. Could not try it.

## B. Destroy a due recording while it is transcribing

Add the disposable recording to your second test project. Before transcribing, open **Governance and records**. In **Retention and destruction**, set **Destroy raw data after** to yesterday and press **Save changes**. Wait for “Saved.” and check that the recording appears under **Due for destruction**. Then press **Back to library**.

1. Start a transcription of the test recording and return to the Library. While “Transcribing recordings” is visible, open **Governance and records** and press **Destroy raw data**.
2. In the confirmation box, type `destroy` and press **Destroy permanently**.
3. Check that the box closes and the page says “Nothing is due for destruction.” Check the newest destruction certificate: it should say “This certificate matches the project's audit log.”
4. Return to the Library, open the recording's source, and look under **Files**. The line should identify the kind and date, in the form `audio · destroyed on …`. The transcription should stop, and no transcript should be saved for the destroyed recording.

**Answer:** A. Worked as described · B. Worked, but something looked wrong (say what) · C. Did not work (say what happened) · D. Could not try it.
