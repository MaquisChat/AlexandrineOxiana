# Stage 3 Mac checks

**DRAFT ON HOLD**

Internal working paper for Task 8, part 2. Two scripted Linux rehearsals at `36f3919e` passed, one scenario each. Publication stays on hold under R898 until the Mac rehearsal.

## Scripted Linux rehearsal

- **Allow pasted addresses.** The rehearsal started in an existing, unlocked encrypted project that required a legal basis and had no default. The test browser was already available. In **Capture from the web**, **Save a web page** said pasted addresses were switched off. From **Back to library**, the script opened **Governance and records**, ticked **Pasted addresses** under **Capture methods**, filled **Reason** and **Approved by**, then chose **Record reason** and **Save changes**. Governance showed “Saved.”
- **Save a page.** Back in **Save a web page**, the script entered the synthetic article in **Web page address** and pressed **Save the page**. The form asked for **Legal basis for this page**. With a basis entered, the result showed “Picture saved.”, “PDF saved.”, “Page HTML saved.” and “Some parts of the page were blocked.” The second test server received zero requests.
- **Open and find the saved article.** **Show it in the library** opened the source with a picture under **Pictures**. **Read the PDF** opened the reader. The script selected a word on page 1 and pressed **Highlight**. The word was highlighted on the page and appeared in **Annotations (1)**. In the library, **Search sources** returned zero sources for a word absent from the article and one for a word from its body.
- **Check the extension guidance.** A synthetic page that answered 403 showed the three saved-part lines, the 403 notice and the **use the browser extension** link. A real page with a consent banner still needs checking on Mac.
- **Set a default and check cleanup.** In **Governance and records**, the script entered a **Default legal basis for web pages**, pressed Enter, recorded the reason and saved changes. Later captures started without a per-page basis field. The encrypted project's temporary, unencrypted copy notice appeared in Governance and beside the running job. Each slow capture had one temporary work folder and seven headless browser processes in the service's process tree while loading. Pressing **Stop** showed “Stopped. Nothing was saved.” A second capture was still running when the script chose **Back to library**, then **Lock project**. Unlocking brought back the saved article. On a third capture, the script sent SIGTERM to the library service, restarted it and reopened the same project, which showed as locked. After each of the three interruptions, there were zero work folders and zero headless browser processes in the service's process tree. The script also checked that the original browser processes had exited before restarting the service.
- **Use the managed browser.** In the separate rehearsal, the real worker installed the pinned Linux Chrome Headless Shell `158.0.8127.107` from a cached archive. The app's tool catalogue reported it as installed, usable and managed. With a web-page default already set, the script saved the synthetic article, opened its picture and PDF, and found it by a word from its body.

## Owner checks pending on Mac

- Save a real news article, a blog post and a page with a consent banner using **Save a web page**. Record what each attempt saves and whether the consent page shows the **use the browser extension** link. Search for a word from the body of a saved page.
- In an encrypted project, start a slow capture. Check for the temporary-copy notice beside the running job and in Governance. While the capture runs, go **Back to library** and choose **Lock project**. In Finder, check that `~/Library/Application Support/org.alexandrineoxiana.desktop/settings/page-work` is empty.
- Start another slow capture, Quit the desktop app while the capture is running, and reopen it. Check in Finder that the same folder is empty and in Activity Monitor that no capture browser process remains.
- Paste your router's address in **Web page address**, press **Save the page**, and check that the app refuses to open the private address and saves nothing.
- From a saved page in the library, choose **Read the PDF**, select text and press **Highlight**. Check that the highlight appears on the page and in **Annotations**.

Mac installation and download, project creation and crash recovery also remain unverified. The Linux rehearsals used synthetic pages and test setup for browser availability.
