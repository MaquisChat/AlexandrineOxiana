# The picture downloader (gallery-dl): the tests' stand-ins beside the real tool (25 December 2026)

> Written 25 December 2026 UTC by a reader who compared the tests' stand-ins with the real tool or service, offline (R1168). Paths are those of the repository at `bf87010e`. "(session folder)" was a folder on that session's machine and is gone; it held the unpacked tools and the small programs that ran them. Nothing of the tools was copied into the repository.

[V] ran it, [R] read in the real source or documentation, [I] inferred. Line numbers are those of bf87010e.

## 1. An Instagram profile's details are frozen at the first capture. Later captures miss removed posts, or mark posts as removed that still exist

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** The app starts the picture tool without a word about the tool's own memory: services/media-worker/ao_worker/download.py:458-475. It takes name, text, link, counts and picture in the list's files as today's values: packages/library/src/capture/profile-snapshot.ts:153-179. It takes the number of posts there as Instagram's count of today, to decide whether the list is whole: packages/library/src/capture/profile-capture.ts:268. If so, it marks missing posts as removed: same file, 868-886.
- **What the real one does:** [R] Version 1.32.19 keeps what it learned about a person on the disk, without an end date: (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/instagram.py:911-922 and 982-1019. The public documentation says the same (extractor.instagram.user-cache, default "disk"). [V] The end date in the file is 0. With the clock five years ahead the old values were still used.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/gallery-dl:38-49 builds the person anew from the test's own file at every run. So every test sees fresh values.
- **What a person gets:** [V] (the app's own library code and worker, the real tool, invented answers) Trial 1: a profile was captured; then the owner changed name, text, link, picture and counts and deleted one of four posts. The second dated copy held all the old values, and the deleted post was not noticed. Trial 2: four new posts, and Instagram's list ended after 12 of 14. The old count was 10, so the list passed as whole, and two posts that still exist were marked as removed. Trial 3: the name had passed to another person. That person's posts were filed under the first person's name, text and numbers. It happens at every second and later capture of a profile by the same user of a computer, in any project. The scheduled checks that are to be built next repeat exactly this capture (hand check O32).
- **Repair:** Add `-o user-cache=memory` to the options (download.py:459). [V] With it the second copy held the new values, the deleted post was noticed, and nothing was marked wrongly. It costs two more requests for each list. No word changes. The stand-in should remember a person as the real tool does. Dated copies already stored can hold old values; nobody can tell which.

## 2. The place of a post goes out with shared copies although the project's rule says places are removed. The researcher's own like is stored too

Harm: private-data. How it was found: ran it. Listed before: no

- **What the product asks:** The app stores a post's details after taking out a fixed list of names: packages/library/src/capture/snapshot.ts:25-34. It tells the project's rules that a post has no place (`hasLocation: false`): packages/library/src/capture/link-capture.ts:519 and packages/library/src/capture/profile-capture.ts:452, 465. The export looks for places only in photo, video and sound files: packages/library/src/export/project-export.ts:492, 645.
- **What the real one does:** [R] For a post with a place the tool writes location_id, location_name, location_slug and location_url. It also writes `liked` (the signed-in person's own like), co-authors and tagged people: (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/instagram.py:276, 286-303, 400. [V] All of them stand in its files.
- **What the stand-in does:** packages/library/tests/fixtures/capture/instagram-carousel.json has an empty place and no co-author. It has no name of a place, no `liked` and no tagged person.
- **What a person gets:** [V] Encrypted project, rule: places are removed from shared copies. The exported source.json and the details file still held the place's name, number and address, `liked: true` and the co-author. The export's notes were empty, so nothing warns. [V] In a project that is not encrypted and hides places, such a post is stored without a question.
- **Repair:** Take out `liked` and the four location_ fields when the details are stored (snapshot.ts:25). Or tell the rules that the post has a place, and let the export take the fields out. No word changes for taking them out. Whether tagged people and co-authors should be kept is a question for the owner. The fixture needs an invented place, a like and a tagged person.

## 3. What Instagram says about a person stays in a plain file outside the library, also for encrypted projects

Harm: private-data. How it was found: ran it. Listed before: no

- **What the product asks:** The app takes the work folder as the only place where the tool leaves something: services/media-worker/ao_worker/download.py:459 names only `-D <folder>`. It removes the raw files there at once: packages/library/src/capture/link-capture.ts:556-558.
- **What the real one does:** [V] The tool also writes ~/.cache/gallery-dl/cache.sqlite3. It is not encrypted, and any program of the same user can read it. It holds the person's handle, number, name, text, links, counts, picture address and whether the signed-in person follows them, with no end date. [R] (session folder)/realtools/gallerydl/tool/gallery_dl/cache.py:46-63 and extractor/instagram.py:982-1019 in the same folder.
- **What the stand-in does:** Both stand-ins write only into the folder given with -D: packages/library/tests/fixtures/fake-tools/gallery-dl and services/media-worker/tests/fixtures/bin/gallery-dl.
- **What a person gets:** [V] Every capture of an Instagram profile leaves the person's details in clear text in the home folder. [R] The tool knows nothing of the project, and the app does not know this file. So encryption, locking and destroying the project do not reach it. [I] Backups of the home folder take it along.
- **Repair:** The option of the first difference (`-o user-cache=memory`), and the tool's memory in the work folder or in no file at all (`--cache-file <path>` [V], or the documented cache.file ":memory:" [R]). [V] With user-cache=memory only Instagram's query numbers are left in the file. Rows already written on the owner's Mac stay until the file is cleared (`--cache-clear instagram` [R]). No word changes, unless the owner is to be told about the old file.

## 4. A picture that Instagram gives no address for is missing, and the post counts as whole

Harm: data-loss. How it was found: ran it. Listed before: no

- **What the product asks:** The app calls a post incomplete only after an error code, or when no media came at all: packages/library/src/capture/link-capture.ts:638. After exit status 0 the worker does not look at the tool's lines: services/media-worker/ao_worker/download.py:626-644.
- **What the real one does:** [V] The tool writes only a warning, `[instagram][warning] Missing media in post <code>`, saves the rest and ends with exit status 0. [R] (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/instagram.py:318-325.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/gallery-dl:94 and 102-105: a part of a post always comes with an error line and exit status 4.
- **What a person gets:** [V] A post of three pictures was saved with two: status 'created', available, no note. [V] A post whose only picture is missing ends with 'The downloader finished but saved no media or platform data for this link.'
- **Repair:** Read the line `Missing media in post` also after exit status 0, and mark the source as incomplete. The sentence exists ('Only part of this post was saved.'), so no word changes. The numbers in the files cannot replace the line: `count` is one too many when the post has a song [V].

## 5. When Instagram slows the app down at the first requests of a profile, the app does not see it and gives up at once

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** The worker looks for 429 only in the tool's error lines: services/media-worker/ao_worker/download.py:85-104, 141-152. The app waits and tries again only for the codes RATE_LIMITED and NETWORK_LOST: packages/library/src/capture/profile-capture.ts:543.
- **What the real one does:** [V] 429 at the profile's page: the tool waits four times 61 seconds, then stumbles over its own debug line: `[instagram][error] An unexpected error occurred: UnboundLocalError - cannot access local variable 'page' ...`. [V] 429 at the profile's details: `[instagram][error] NotFoundError: Requested user could not be found`. The reason stands only in the lines before: `Waiting for 1 minutes until ... (429 Too Many Requests)`. [R] (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/instagram.py:987-1019. Version 1.32.23 still does it [R].
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/gallery-dl:54-57 and 73-76 say `HttpError: '429 Too Many Requests'` at once. So does the shared case services/media-worker/tests/fixtures/download-error-cases.json:23.
- **What a person gets:** [V] The run fails: 'The downloader could not read this page. The platform may have changed; updating the capture tools may help.' No waiting by the app, no going on later. The owner's hand check O32 (docs/review/test-build-29.md) promises: 'If Instagram asks the app to slow down, the app says so and waits'. A 429 at a picture file gives the same wrong sentence [V]. A 429 at the list or at a post is recognised, and the app waits up to 12 hours as planned [V].
- **Repair:** In map_error: when the last error line is one of these two, or `[download][error] Failed to download`, and a line before it holds `429 Too Many Requests`, answer RATE_LIMITED. [V] I tried this rule on a copy: the real lines are named rightly, and all 103 shared cases keep their code. No word changes. Do it together with the repair of the frozen details, which sends these requests at every check.

## 6. A lost connection is never recognised for Instagram. The run goes on and fails every post

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:141-152: a text with `HTTP Error` or `HttpError` is never taken as a lost connection. The waits for a lost connection hang on the code NETWORK_LOST: packages/library/src/capture/profile-capture.ts:543.
- **What the real one does:** [V] (the unmodified tool in a place without a network) `[instagram][error] HttpError:  NameResolutionError: Failed to resolve 'www.instagram.com' ([Errno -3] Temporary failure in name resolution)`, exit status 4. The tool puts `HttpError` before refused, timed-out and broken connections too. At a profile's page the `UnboundLocalError` line comes instead, exit status 5. [R] (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/common.py:149-267.
- **What the stand-in does:** The stand-ins never lose a connection. The shared cases have no lost connection in the picture tool's words, only in the video tool's: services/media-worker/tests/fixtures/download-error-cases.json:49-72, 97-109.
- **What a person gets:** [V] The connection was cut after the list was read. The run ended as finished, and all four posts had failed with 'The downloader could not read this page. The platform may have changed; updating the capture tools may help.' No wait. [V] No connection at the start: the same sentence.
- **Repair:** Count only `HttpError: '<number>` and `HTTP Error <number>` as an answer, and add the tool's own names (NameResolutionError, NewConnectionError, ReadTimeout). [V] Tried on a copy: the real lines are named rightly, and all 103 shared cases keep their code. The bare `UnboundLocalError` line holds no reason. [V] With `--verbose` the tool writes the reason just before it (`gallery_dl.exception.HttpError: ...`); the detail kept for the person should then still hold only error lines. No word changes.

## 7. Not signed in: the app says the platform may have changed, not that a sign-in is needed

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** The words that mean 'a sign-in is needed' for the app (login required, log in to, ...): services/media-worker/ao_worker/download.py:92-94.
- **What the real one does:** [V] `[instagram][error] HTTP redirect to login page (https://www.instagram.com/accounts/login/)`. [R] (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/instagram.py:188-205; the same for `challenge page`. [V] 401 at a profile's details gives `NotFoundError: Requested user could not be found`; 400 and 403 give `HttpError: '400 Bad Request'` and `HttpError: '403 Forbidden'`.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/gallery-dl:22-26 adds the words 'login required', twice. The shared cases for the picture tool are invented: 'Log in required', 'Please log in to continue' (services/media-worker/tests/fixtures/download-error-cases.json:35, 44).
- **What a person gets:** [V] Without 'Use my browser session': 'The downloader could not read this page. The platform may have changed; updating the capture tools may help.' The right sentence exists and is not shown: 'This post needs a signed-in session. Try again with 'Use my browser session'.' [I] Instagram asks for a sign-in at most profiles and many posts, so this is the first thing many people meet.
- **Repair:** Add `HTTP redirect to (login|challenge) page` to the sign-in words, and the real line to the shared cases and the stand-in. [V] Tried on a copy: rightly named, all 103 shared cases keep their code. No word changes. 401 and 403 stay unclear.

## 8. The highlights of a profile are listed, but not one can be saved

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** The app asks for /<name>/highlights/: packages/library/src/capture/profile-capture.ts:317-318. It takes `post_shortcode` as the number of each item, and the item's own address only if that holds the same number: packages/library/src/capture/profile-snapshot.ts:71-78, 172-173. Else it builds /p/<code>/ (line 66).
- **What the real one does:** [R] For a highlight the tool writes post_id (its number), post_shortcode (the same number in letters) and post_url /stories/highlights/<number>/: (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/instagram.py:234-253. So the two never agree. [V] Example: `_l_SFesAB`.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/gallery-dl:66 knows only posts and reels. It answers /highlights/ with ordinary posts.
- **What a person gets:** [V] Two highlights listed, two failed: 'This post could not be found. It may have been removed, or the link may be wrong.' The app had asked for https://www.instagram.com/p/_l_SFesAB/, which never existed.
- **Repair:** For an item with `type: highlight` take post_id as the number and post_url as the address (profile-snapshot.ts:172-173). No word changes. The stand-in needs a highlight in the real form.

## 9. A TikTok short link to a picture post always fails

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** The app cannot tell what a short link leads to (packages/core/src/capture/platforms.ts:215-218) and gives it to the video tool (packages/library/src/capture/link-capture.ts:216-220).
- **What the real one does:** [V] The real video tool (2026.11.23) follows vm.tiktok.com/... to .../photo/<number> and ends with `ERROR: Unsupported URL: https://www.tiktok.com/@.../photo/...`. [V] The real picture tool opens the same short link and saves the three pictures.
- **What the stand-in does:** The only test of a short link is given a video: packages/library/src/capture/link-capture.test.ts:699-700.
- **What a person gets:** [V] 'The downloader could not read this page. The platform may have changed; updating the capture tools may help.' The long address of the same post works. [I] TikTok's Share button on a phone gives the short form, so this is the usual link.
- **Repair:** When the video tool ends with `Unsupported URL` and a TikTok /photo/ address, capture that address again: the app then knows the kind and takes the picture tool. No word changes.

## 10. Instagram 'share' links: the app builds a wrong address and says the post was removed

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** packages/core/src/capture/platforms.ts:199-203 reads /share/p/<code> like /<name>/p/<code> and makes /p/<code>/ of it. The same for /share/reel/<code>.
- **What the real one does:** [R] The code in a share link is not the post's code: the tool's public tests pair share/p/BACiUUUYQV with the post C6q-XdvsU5v. The tool asks Instagram where the link goes: (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/instagram.py:569-596. [V] The real tool alone saved the post from the share link.
- **What the stand-in does:** none (no test or fixture has a share link)
- **What a person gets:** [V] 'This post could not be found. It may have been removed, or the link may be wrong.' although the post is there. [V] /share/<code> and shared highlights (/s/...) have no kind for the app and go to the video tool, which has no reader for them. The picture tool has one.
- **Repair:** Do not read `share` as a person's name (platforms.ts:200). Keep the address as it is, without a post number, and give it and /s/... to the picture tool, which follows them. No word changes.

## 11. Listing an Instagram profile waits 3 to 8 seconds for every picture, though nothing is downloaded

Harm: hang. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:459 always passes `--sleep 3-8`, also for a list (`--no-download`, 470-471). The list is asked for at packages/library/src/capture/profile-capture.ts:1002-1018.
- **What the real one does:** [R] The tool waits before each file, and `--no-download` takes out only the download itself: (session folder)/realtools/gallerydl/tool/gallery_dl/job.py:481-482, 735-737. [V] 300 posts of three pictures: 900 waits, 82.9 minutes. Without `--sleep`: 3.7 minutes. (Measured with a clock that jumps over the waits.)
- **What the stand-in does:** Both stand-ins answer at once.
- **What a person gets:** [V] for the time, [R] for the screen: for well over an hour 'Still asking Instagram for the list. A long list can take a few minutes.' (packages/shared/src/api/background.ts:254), and no number moves. It looks as if it hangs. [R] The list is read once for the estimate and once more after Start (packages/library/src/capture/download-run.ts:460-466; profile-capture.ts:533). Other Instagram captures wait meanwhile.
- **Repair:** No `--sleep` when metadataOnly is set. The tool's own pause of 6 to 12 seconds between requests stays. No word changes.

## 12. A list of reels that ends early marks the missing reels as removed

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** The app compares the length of a list with Instagram's count only for posts, not for reels or highlights: packages/library/src/capture/profile-capture.ts:268 (`res.listing.main`) and 318.
- **What the real one does:** [R] The tool reads on as long as Instagram names a next page, then ends well, without a line: (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/instagram.py:1345 and following. It has no number of reels to compare with. [I] That Instagram sometimes ends a list early. The app itself reckons with that for posts.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/gallery-dl:68 and 73-76: a shortened list always comes with an error line and exit status 4.
- **What a person gets:** [V] Ten reels were saved. At the next capture the list ended after six; nothing had been removed. The app took the list as whole and marked four reels as no longer available. Only when more than half are missing the app's own guard stops it (profile-capture.ts:737-742).
- **Repair:** Before a reel or highlight is marked, ask for it once: a removed post answers 404, which the app recognises [V]. No word changes.

## 13. The sign-in cannot be read from the browser: nobody is told, and the source is recorded as signed in

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:472-473 passes `--cookies-from-browser <name>`; the lines are looked at only after a failure (626). packages/library/src/capture/link-capture.ts:633 writes `signed-in-session` whenever the person ticked the box.
- **What the real one does:** [V] The tool writes a warning and goes on signed out: `[instagram][warning] cookies: Unable to find chrome cookies database in '...'`, `cookies: file is not a database`, and for Safari `cookies: [Errno 2] No such file or directory: '...'`. [R] (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/common.py:717-723.
- **What the stand-in does:** Both stand-ins take any browser's name and say nothing.
- **What a person gets:** [V] A post that everybody can see was saved with the record 'signed-in-session', although no sign-in was used. [V] Where Instagram wants a sign-in, the person reads that the platform may have changed. Trying again with 'Use my browser session' cannot help, and nothing says why.
- **Repair:** Read the `cookies:` line after every run, and write `signed-in-session` only when the tool said `Extracted ... cookies`. To tell the person needs a new sentence, so a word changes.

## 14. A private profile, or a list that comes back empty, is reported as 'The whole profile was listed'

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** The count that shows a cut list stands in the posts' own files (packages/library/src/capture/profile-snapshot.ts:179). With no post there is no count, so the list passes as whole: packages/library/src/capture/profile-capture.ts:268, 894, 1296-1297.
- **What the real one does:** [V] `[instagram][warning] <name>'s posts are private`, `[instagram][info] No results for ...`, no file, exit status 0. [R] (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/instagram.py:1029-1035.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/gallery-dl: a profile always has posts. An unknown profile ends with an error line and exit status 64 (63, 88-91).
- **What a person gets:** [V] The run ends as finished with 0 posts. The report says 'The whole profile was listed, so posts missing from it were checked.' The dated profile copy holds nothing about the person. The word 'private' appears nowhere. [V] Instagram sends an empty list for a profile with four posts: also taken as a whole list.
- **Repair:** Read the warning `posts are private` as PRIVATE, and never take an empty list as whole. The sentence for PRIVATE speaks of a post ('This post is private...'), so for a profile a word should change.

## 15. TikTok refusals (removed, sign-in, region) end as 'saved no media', because the tool ends with exit status 0

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** After exit status 0 the worker does not look at the lines (services/media-worker/ao_worker/download.py:626-644). With no file the app says NOTHING_SAVED (packages/library/src/capture/link-capture.ts:574).
- **What the real one does:** [V] `[tiktok][error] ...: Requested post not available`, `...: Login required to access this post`, `...: Region locked - Try downloading with a VPN/proxy connection`, `...: Failed to extract post (AuthorizationError: HTTP redirect to login page ...)`, each with exit status 0. [R] (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/tiktok.py:151-154, 458-493. A 429 gives exit status 4 and is recognised [V].
- **What the stand-in does:** None for TikTok. The modes `login` and `notfound` speak of Instagram and always end with exit status 4: packages/library/tests/fixtures/fake-tools/gallery-dl:22-30.
- **What a person gets:** [V] In all four cases: 'The downloader finished but saved no media or platform data for this link.' Sentences that fit (removed, signed-in session, region) exist and are not shown.
- **Repair:** With exit status 0, no file and an `[error]` line, take the code from the lines. Add `Requested post not available` and `Region locked` to the patterns. [V] Tried on a copy: rightly named, all 103 shared cases keep their code. No word changes.

## 16. The same highlight is stored again each time, without a title, and waits in the review queue

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/snapshot.ts:122 takes `post_shortcode` as the number before the highlight's own number from the link. packages/library/src/capture/link-capture.ts:531 and 564 look for doubles by the number from the link.
- **What the real one does:** [R] A highlight has a post_shortcode as well, its title stands in `highlight_title`, and there is no `description`: (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/instagram.py:246-255. [V] Example: `_l_SFesAC`.
- **What the stand-in does:** none (no stand-in and no fixture for a highlight)
- **What a person gets:** [V] One highlight captured twice became two sources. Both are called 'Untitled' and stand in the review queue, because the two numbers do not agree.
- **Repair:** For highlights take the link's number first (snapshot.ts:122), and the title from `highlight_title`. No word changes.

## 17. The pictures of a post are stored in the order of their file names, and only one picture's details are kept

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** The worker sorts the files by name: services/media-worker/ao_worker/download.py:529. The app stores them in that order and reads only the first details file: packages/library/src/capture/link-capture.ts:549-555, 587-593. The posts of a profile are taken in the order of the files too: packages/library/src/capture/profile-capture.ts:1028.
- **What the real one does:** [V] The file names are numbers (`<post>_<picture>.jpg`), not the place in the post. The place is in `num`, in each picture's own details file, with its tagged people, size and kind. [R] (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/instagram.py:371-401.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/gallery-dl:96-99 names the files _1, _2, _3 in the right order and gives each the same details.
- **What a person gets:** [V] A post of picture 1, video 2, picture 3 was stored as video, picture 3, picture 1. The kept details are those of the video only (`num: 2`, no tagged people, although two other people are tagged). [V] The posts of a profile are saved oldest first, so after a pause the newest are the ones missing. [I] How often Instagram's numbers are out of order.
- **Repair:** Sort the pictures by `num` and the posts by date, or put `{num}` first in the file name (`--filename` [R]). Keep the details of every picture, or at least who is tagged in each. No word changes.

## 18. Pictures and videos can be saved smaller than the original, and the app does not say so

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** After exit status 0 the tool's lines are not looked at: services/media-worker/ao_worker/download.py:626-644. The details' width and height are stored as they come: packages/library/src/capture/link-capture.ts:555-560.
- **What the real one does:** [V] Picture: `[instagram][warning] <code>: Available image resolutions lower than the original (640x800 < 1440x1800). Consider refreshing your cookies.`, exit status 0. [V] Video: `[downloader.ytdl][error] Cannot import yt-dlp or youtube-dl`, `[download][info] Trying fallback URL #1`, exit status 0. The last ready-made version was saved (480x854 in the invented post), and the details say 1080x1920. [R] (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/instagram.py:339-369; downloader/ytdl.py:53-64 in the same folder.
- **What the stand-in does:** none (the fixtures hold pictures only, in one size, and no warning)
- **What a person gets:** [V] Both were saved as 'created', available, without a note. For the video the record even claims the larger size. [I] How often Instagram gives smaller sizes; the tool has a standing warning for it.
- **Repair:** `-o videos=merged`: the record then tells the true size of the saved video [R]. For pictures compare `width` with `width_original` in the details. To tell the person needs a sentence, so a word changes.

## 19. 'Maximum number of items' counts pictures, not posts, and an old pinned post comes first

Harm: wrong-result. How it was found: ran it. Listed before: no (noted, not as a fault: docs/adr/0009-capture-tools.md:92 and profile-capture.ts:285)

- **What the product asks:** services/media-worker/ao_worker/download.py:462-463 passes `--range 1-N`. The field is called 'Maximum number of items': packages/ui/src/screens/Capture.tsx:1519.
- **What the real one does:** [V] The range counts files. [R] The tool has an option that counts posts (public documentation: extractor.instagram.max-posts). [V] A pinned post is the first of the list, whatever its age.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/gallery-dl:69-71 counts files too, like the real tool. No test has a pinned post.
- **What a person gets:** [V] 'At most 10' with posts of four pictures: 3 posts. 'At most 30' with three pictures each: 10 posts. 'At most 2' with an old pinned post: that one and the newest. The owner's hand check O32 uses 10.
- **Repair:** `-o max-posts=N` in place of `--range` for Instagram [R]; the app's own cut stays. No word changes.

## 20. 'Updating the capture tools may help' cannot help for pictures: the button updates only the video tool

Harm: wrong-sentence. How it was found: read it in the real source. Listed before: no (that a repair needs an app release is noted in docs/adr/0009-capture-tools.md:190)

- **What the product asks:** The sentence: packages/library/src/capture/errors.ts:46. The button 'Update capture tools': packages/ui/src/screens/Capture.tsx:293, 315. What it does: services/media-worker/ao_worker/download.py:378-401.
- **What the real one does:** [R] The tool's public change log names Instagram in every release from 1.32.12 (12 September 2026) to 1.32.23 (22 December 2026). The app is fixed to 1.32.19 (services/media-worker/ao_worker/toolpins.py:214), four releases behind. 1.32.23 asks Instagram for single posts in a new way.
- **What the stand-in does:** packages/ui/src/test/captureService.ts:313 answers as the real service does. No test asks whether the update can help.
- **What a person gets:** [R] When Instagram changes something, every picture capture fails until a new version of the app comes. The person is sent to a button that changes nothing for pictures. Its answer says the image downloader 'is installed and updated from the Optional tools screen' (Capture.tsx:245), but that screen can only install the same fixed version.
- **Repair:** A new fixed version with every app release (1.32.23 also repairs reels with their own sound). A way to update the picture tool like the video tool is a decision for the owner. An honest sentence changes a word.

## 21. A profile name that does not exist: 'could not read this page'

Harm: wrong-sentence. How it was found: ran it. Listed before: no (accepted on purpose in the shared cases)

- **What the product asks:** The words that mean 'not found' for the app (404, not found, does not exist, ...): services/media-worker/ao_worker/download.py:101-103.
- **What the real one does:** [V] `[instagram][error] NotFoundError: Requested user could not be found`. When the profile's page answers 404, the `UnboundLocalError` line comes instead. The same words come for slow-downs and refusals, so they prove nothing.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/gallery-dl:27-30 adds '(404)' to its line. The shared cases hold the real line and accept the general code on purpose: services/media-worker/tests/fixtures/download-error-cases.json:93, 104.
- **What a person gets:** [V] A mistyped name: 'The downloader could not read this page. The platform may have changed; updating the capture tools may help.'
- **Repair:** With `--verbose` the reason stands before the last line ([V] for a lost connection), so a 404 can be told from a slow-down. Then the sentence that the post 'could not be found' can be used; it speaks of a post, so for a profile a word could change. Take '(404)' out of the stand-in.

## 22. The disk becomes full in the middle of a post: the sentence contradicts itself

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** For the video tool a full disk never counts as partly saved, for the picture tool it does: services/media-worker/ao_worker/download.py:543, 626-635. The sentence is put together at packages/library/src/capture/errors.ts:66 and 124-127.
- **What the real one does:** [V] `[instagram][error] Unable to download data:  OSError: [Errno 28] No space left on device`. The pictures before it are whole. The cut one stays as a .part file, which the app leaves out.
- **What the stand-in does:** none (no mode for a full disk)
- **What a person gets:** [V] One of five pictures was kept, with the code DISK_FULL, as partly saved. [R] The sentence is then: 'Only part of this post was saved. The disk became full during the download, so nothing of it was kept.'
- **Repair:** Treat a full disk as a failure for both tools (download.py:626-635). No word changes.

## 23. Reels with their own sound are listed as picture posts (/p/)

Harm: small. How it was found: ran it. Listed before: FR-1015

- **What the product asks:** packages/library/src/capture/profile-snapshot.ts:173 takes the address from the list. The address decides which tool saves the post: packages/library/src/capture/link-capture.ts:216-220.
- **What the real one does:** [R] The sound record counts as a second file, so the reel is called a post: (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/instagram.py:421-438. [V] 100 such reels: all /p/, and no sound file is saved. Each reel costs one more request (654-656): 110 requests, 16.6 minutes. [R] 1.32.23 gives them the right address.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/gallery-dl:48 gives every post /p/, also reels without their own sound. The real tool gives those /reel/, so no test goes from a listed reel to the video tool.
- **What a person gets:** [V] Such a reel is fetched by the picture tool, as a ready-made and possibly smaller video. The line about its comments names a wrong reason (FR-1015).
- **Repair:** The new fixed version 1.32.23. Until then: a post with one picture place and a `video_url` is a reel, whatever its address says. No word changes besides those of FR-1015. The stand-in should give /reel/ for plain reels.

## 24. A date range does not shorten the reading: the whole profile is still listed

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:464-469 passes `--filter "date >= ..."`.
- **What the real one does:** [V] The filter only leaves posts out. The tool reads on to the end of the profile: 'the last 30 days' of 300 posts took 26 requests and 11.3 minutes.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/gallery-dl does not read `--filter` at all. The app's own cut (packages/library/src/capture/profile-capture.ts:280-289) hides that.
- **What a person gets:** [V] The last month of a large profile costs as many requests as the whole profile. [I] So a slow-down comes earlier.
- **Repair:** Nothing quick. The tool can stop at the first older post (`... or abort()`, public documentation [R]), but an old pinned post would stop it at once. Without the waits while listing most of the time is saved. No word changes.

## 25. TikTok picture posts: the song is saved as the first file, and its details are the ones kept

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/link-capture.ts:555 (first details file), 587-593 (media in the order of the file names), 666 and 699-700 (the first sound or video is transcribed).
- **What the real one does:** [V] The tool saves the song as a fourth file (mp3) with its own details (`type: audio`). [R] (session folder)/realtools/gallerydl/tool/gallery_dl/extractor/tiktok.py:103-107.
- **What the stand-in does:** packages/library/tests/fixtures/capture/tiktok-photo.json is one picture's details. There is no song.
- **What a person gets:** [V] The source begins with the song, then the three pictures. The kept details are the song's. [R] With 'Transcribe' on, the song's words become the post's transcript.
- **Repair:** Sort by `num` with the sound last, keep a picture's details, and do not transcribe the song. Or `-o audio=false` [R], if the owner does not want the song. No word changes.

## 26. Only one of several links in a profile is kept

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/profile-snapshot.ts:164 takes `external_url`, and `bio_links` only when that is missing.
- **What the real one does:** [V] The person's record can hold both: `external_url` (one link) and `bio_links` (all). [I] for the two names: they are Instagram's own, and I did not ask Instagram.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/gallery-dl:40 gives only `external_url`, the first of the test's links.
- **What a person gets:** [V] A profile with two links: the profile copy holds one.
- **Repair:** Keep both, without doubles. No word changes.

## Equal

- [V] Version 1.32.19 accepts every option the app passes, and they mean what the app takes them to mean: --config-ignore (a person's own settings file is not read), --write-metadata, -D (one flat folder), --range, --filter, --no-download (nothing at all is downloaded), --cookies-from-browser.
- [V] --version gives one line. The stand-in says 1.30.10 instead of 1.32.19; nothing depends on it.
- [V] One details file stands beside each picture or video, as in the stand-in. A post without any file has no details file.
- [V] The field names the app reads for a post are right: post_shortcode, shortcode, post_url, description, username, fullname, owner_id, post_date and date (UTC, the same form), num, user.
- [V] The exit status is not 0 for every refusal of Instagram that I tried (seen: 4, and 5 for the stumble at a profile's page). It is 0 for a private profile, for warnings and for most TikTok refusals; those are in the list of differences.
- [V] 429 at the list of posts, 429 at a post and 5xx at a post are recognised. With the real tool the app waits 1, 2, 4, 15, 30 and 60 minutes, then 2 hours up to 12 hours, and then pauses, as planned.
- [V] A removed single post (404) gives the right sentence ('could not be found').
- [V] One failed picture out of several makes the post incomplete, for Instagram and for TikTok.
- [V] --range counts files in the real tool and in the stand-in.
- [V] Date limits include both days, in UTC, in the real tool as in the app's own cut.
- [V] An empty list, or one that shares less than half of the known posts, does not mark posts as removed.
- [R] The library does not use the tool's archive of files already downloaded, so nothing can differ there.
- [R] The browser names the app offers are known to the tool. It reads the browser's sign-in store in place and only reads it; it makes a temporary copy only when that fails.
- [V] Signed picture addresses are taken out of the stored details. The tool's file names (for TikTok they hold the caption) do not reach the library: the app gives its own names. The worker's log holds no caption.
- [V] TikTok pictures: 429 is recognised, the pictures come in the right order among themselves, a removed picture address counts as partly saved.
- [V] A picture cut off by a full disk stays as a .part file and is not stored.
- [V] These links are read alike by the app and the tool: /p/, /<name>/p/, /reel/, /<name>/reel/, /tv/, a profile, a highlight, TikTok /photo/ and /video/.
- [V] No run of the real tool went on for ever: a slow-down ends after about 4 minutes, a lost connection after about 40 seconds, a TikTok page without data after about 2 minutes.
- [V] An answer of Instagram that holds no list at all ends as a failure, not as an empty profile.

## Not compared

How it was done. The real tool 1.32.19 ran unchanged; only the lowest layer (sending a request) was replaced by invented answers from a file, and the waits were counted with a clock that jumps. It was driven through the app's own Python worker and, for the larger trials, through the app's own library code from the repository (nothing changed there; the folder is clean). A lost connection was also tried with the wholly unmodified tool in a place without a network. The short-link trial also used the real video tool 2026.11.23 with invented answers. The trials can be run again: (session folder)/realtools/gallerydl/scripts (s1 to s14 for the worker, a1 to a10 for the library; go.sh starts the library ones).

Not compared. (1) Nothing was asked of Instagram or TikTok. So I cannot say whether their answers of today still fit the fixed version 1.32.19; only the owner's hand checks O31 and O32 can show that. (2) The invented answers follow what the tool reads. Names inside Instagram's record of a person that the tool only passes on are my assumption. (3) How often Instagram's picture numbers are out of order, how large its ready-made videos are, how often it gives smaller pictures, and whether it ends lists early. (4) Reading the sign-in from Safari or Chrome on a Mac; only the failure lines were seen here. (5) The packaged app; the picture tool ran on this machine's Python. (6) The transcription of a TikTok song: read, not run. (7) Stories, tagged posts and reposts: the app does not offer them. (8) Releases 1.32.20 and 1.32.23 were only read, not run. (9) FR-1006, FR-1007 and FR-840 were left out, as asked.

For whoever repairs the error reader: the tests' stand-in worker in the library holds the same patterns a second time (FR-773), so both must change together. The new rules were tried only on a copy (scripts/s14_rules.py), not in the app.
