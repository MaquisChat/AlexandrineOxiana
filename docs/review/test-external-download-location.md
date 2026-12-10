# External download location on your Mac

**Development draft.** This check has not been run on a physical Mac. It awaits Mac workflow #44 and Linux CI #473. It is separate from Build 30 and is not a numbered release. [Mac #44](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48460764151) · [Linux CI #473](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48461407745)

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
