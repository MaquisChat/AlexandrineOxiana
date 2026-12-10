# External download location on your Mac

**Separate development preview available.** Mac #44 passed on `f0f541b2`. Its application code matches held test-only head `bd4151fc`; only the test file differs. The physical-drive check itself has not been run. Linux CI #473 is still running its unit job. This preview is separate from Build 30 and is not a numbered release. [Mac #44](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48460764151) · [Linux CI #473](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48461407745)

Download and unzip the [Apple Silicon disk image artifact](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48460764151/artifacts/16361608387). Open the disk image, quit any other copy of the app, and run the test app from the mounted disk image. This keeps the regular Build 30 installation in place. The Mac debug and release disk-image launch checks passed, but no physical external-drive behavior has been rehearsed.

Use an Apple Silicon Mac, a writable external drive, and a recording you can throw away. The Linux test used a simulated drive and rejected a replacement with the same name.

1. On the external drive, create a test library in its own folder using the existing **Choose a library** control.
2. In **Optional tools** under **Download location**, press **Choose folder…**. Select a new empty folder on the same drive and press **Use this folder**. Quit and reopen the app.
3. Install **Video downloader** and a small speech model. Transcribe the test recording and check in Finder that the new downloads are in the folder you chose.
4. After the jobs finish, eject the drive normally. Check that the app opens with a local test library and that **Optional tools** says “The download folder is unavailable. Reconnect the drive or choose another folder.”
5. Reconnect the drive. Check that the downloads are available again and that you can reopen the test library on the drive. To switch back to local downloads, choose **Use this Mac**, then quit and reopen. Existing downloads stay where they are.

Choose the outcome that matches what you saw.

- **A.** Worked as described
- **B.** Worked, but something looked wrong
- **C.** Did not work (tell me which step)
- **D.** Could not try it
