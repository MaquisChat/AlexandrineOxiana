# Stage 2 Mac checks

**DRAFT ON HOLD**

Internal working paper for Task 8. All three Chromium scenarios passed locally at `d242f85b`. This draft stays on hold under R898 pending Mac testing.

## Scripted Chromium coverage

- **New saved page.** A paired capture API call saves a fixture article and returns the borrowed legal basis note. The Library shows its notice, finds the page by a word in the body, and shows the declared title, author and site with their evidence. Saving a web-page default with a recorded reason clears the Governance warning and the Library notice. A second API capture returns without the borrowed basis note. The script uses the paired API directly, so the extension UI remains unverified.
- **Older saved page.** The script plants an HTML-only page before reopening a test library. One press makes the page appear in the active body-word search and leaves a single source. The stored record keeps the original snapshot and researcher edits and records the page's declared title, author, site and date as evidence.
- **Saved comments.** The profile capture API uses a fake worker profile with two synthetic YouTube videos in an encrypted test project. The Library starts each thread closed, shows comments with numbered authors when opened, and closes the thread on Hide or when switching videos. A comment word finds both videos. Adding a title word narrows the results to one, and opening that result opens its thread. Real YouTube capture and comments remain unverified.

## Owner checks pending on Mac

- Save three real articles with the extension, one from a news site, one from a blog and one behind a consent banner. Check that a word from each article finds it.
- Check that the extension shows the borrowed legal basis note when the project has only a social-media default.
- Check the Library's one-press action on pages saved by an earlier build and check that a word from an older page becomes searchable.
- Check that locking an encrypted project removes a match for a word from a saved page.
- Check that saved comments from a real YouTube video show numbered authors in a project that uses pseudonyms.
