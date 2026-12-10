# External download location on your Mac

**The separate development preview passed its Mac checks and is ready for this check.** The Linux unit and worker tests passed and the final browser tests are running. The drive check and final Linux result are the two remaining release checks. This preview is for the optional download location and stays separate from Build 30. [Mac #44](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48460764151) · [Linux CI #473](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48461407745)

Download and unzip the [Apple Silicon disk image artifact](https://github.com/MaquisChat/AlexandrineOxiana/actions/runs/48460764151/artifacts/16361608387). Open the disk image, quit any other copy of the app, and run the test app from the mounted disk image. This keeps the regular Build 30 installation in place. The Mac debug and release disk-image launch checks passed, but no physical external-drive behavior has been rehearsed.

Use an Apple Silicon Mac, a writable external drive, and a recording you can throw away. The Linux test used a simulated drive and rejected a replacement with the same name.

1. In the test app's open library, press **Switch library**. On the **Choose a library** page, use the **Library folder** field's **Choose folder…** button to select a new folder on the external drive. Enter a disposable name under **New library name** and press **Create a new library in that folder**. Use this disposable external library for the test.
2. In the open library, press **Optional tools**. Under **Download location**, note the currently shown location so you can restore it later. Press **Choose folder…**, select a new empty folder on the same external drive, and press **Use this folder**. Quit and reopen the test app.
3. Install **Video downloader** and a small speech model. Transcribe the test recording and check in Finder that the new downloads are in the folder you chose.
4. After the jobs finish, quit the preview and eject the drive normally. Open the preview again from the mounted disk image. If it shows the external library as missing, press **Open a different library**. If a local library is already open, press **Switch library**. On **Choose a library**, use **Library folder** and **Choose folder…** to select a new local folder, enter a disposable name under **New library name**, and press **Create a new library in that folder**. From this local test library, open **Optional tools** and check that it says “The download folder is unavailable. Reconnect the drive or choose another folder.”
5. Reconnect the same drive. In the local test library, press **Switch library** and press **Open** for the external test library. Check that its downloads are available again and that the test library opens. Restore the location recorded in step 2 with **Choose folder…** and **Use this folder**. If the recorded location was on this Mac, choose **Use this Mac** instead. Quit and reopen to apply the restored location. If you started with another library open, press **Switch library** and **Open** it again before quitting the preview. Existing downloads stay where they are.

Choose the outcome that matches what you saw.

- **A.** Worked as described
- **B.** Worked, but something looked wrong
- **C.** Did not work (tell me which step)
- **D.** Could not try it
