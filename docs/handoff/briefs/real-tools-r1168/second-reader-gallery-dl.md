# refute-real:gallery-dl

> Written 25 December 2026 UTC by a second reader who tried to refute the report `gallery-dl.md` in this folder (R1169). Where the two differ, this one counts. Paths are those of the repository at `bf87010e`. "(session folder)" was a folder on that session's machine and is gone.

## verdicts

### 1. An Instagram profile's details are frozen at the first capture. Later captures miss removed posts, or mark posts as removed that still exist
- **stands:** True
- **why:** [V] Run through the app's own worker and library with the real tool and invented answers. The second capture asks only for the page and the list. Bio, name, count and link stay those of the first capture; the rows in the tool's file have no end date. (A) 14 posts exist and the list ends at 12: two posts that still exist were marked 'unavailable-on-platform', and the list was called whole, because the old count was 10. (B) Two posts deleted, count now 8: not noticed. No other line of the app catches it. The newest release 1.32.23 does the same [R].
- **corrected:** Right as written. Both ways of repair work with the real tool [V]: '-o user-cache=memory' together with '-o cache.file=:memory:' (four requests per list, always), or with a file of the app's own (four at first, then three). The second capture then shows the new text and the new count. A single post still needs one request.
- **test:** The stand-in keeps the first person it saw in <home>/.cache/gallery-dl/cache.sqlite3 and gives him again at every later list, unless it gets 'user-cache=memory'. The list of posts is always the present one. Test 1: capture; change bio, name and count; delete two posts; capture again: the second dated copy has the new values and two posts are marked. Test 2: all posts still exist, the list ends two early and the count says so: nothing is marked and the list is not called whole.

### 2. The place of a post goes out with shared copies although the project's rule says places are removed. The researcher's own like is stored too
- **stands:** True
- **why:** Stands in part. [V] Encrypted project, with the rule 'strip' and also with the app's default 'coarsen': the exported details file and source.json hold the place's name, number and short name, 'liked: true', the co-author and the tagged person, and the export's notes say nothing. The reference files (sources.bib, csl.json) hold none of it. Street and coordinates are not passed on by the tool [R instagram.py:286-296].
- **corrected:** Two corrections. (1) Nobody can send such a copy out today: no screen or command calls this export (packages/library/src/index.ts:333; FR-841). FR-1034 should say so. What a person meets today is the storing: in a project that is not encrypted and hides places (the app's default rule) the post is stored with its place in clear text, without a question, although a photo with a place is refused there (packages/library/src/repo/mutate.ts:416-424) [V]. (2) Do not drop places everywhere: the specification asks for 'location tags' (docs/handoff/SPEC.md 5.5). Take the place out before storing only where the project hides places and is not encrypted. In the export, treat the details file and provenance.platformSnapshot in source.json like the derived files that are already left out (project-export.ts, R94). 'liked' is never stored.
- **test:** A fixture in the tool's real form with invented location, location_id, location_slug, liked, coauthors and tagged_users. (a) Plain project with the default rule: after the capture no file of the library holds the place. (b) Encrypted project with 'strip' and with 'coarsen': search every byte of the export for the place's name, number and short name. (c) 'liked' is found nowhere. Today's fixture has 'location_slug: null' and no 'liked'.

### 3. What Instagram says about a person stays in a plain file outside the library, also for encrypted projects
- **stands:** True
- **why:** [V] After a capture into an encrypted project <home>/.cache/gallery-dl/cache.sqlite3 is there, readable without a key (rights 0600), with handle, number, name, bio, links, counts and the relation to the signed-in person. It has no end date. Nothing in the app's code names that file (searched packages, services, apps), so locking, destroying or removing does not reach it. A profile list, a reel list and highlights write it; a single post and a TikTok picture post do not [V].
- **corrected:** Right as written. The two settings of no. 1 repair it. I ran a profile list, the reels, the highlights of a profile, one highlight, one post and one TikTok picture post with them: nothing was left in the home folder [V]. Rows from earlier builds stay until somebody clears them; that needs the owner's word (FR-1037, point 9).
- **test:** Give the job a home folder of its own. Run a list, the reels, a highlight, a post and a TikTok picture post. Afterwards no file is under that folder. The stand-in writes its file there for lists and highlights unless both settings are given.

### 4. A picture that Instagram gives no address for is missing, and the post counts as whole
- **stands:** True
- **why:** [V] A post of three pictures, one without an address: two saved, status 'created', nothing said. A post with only such a picture: 'The downloader finished but saved no media or platform data for this link.' The tool writes one line, '[instagram][warning] Missing media in post <code>', and ends with exit status 0 (instagram.py:318-325). The app reads the tool's lines only when the exit status is not 0 (services/media-worker/ao_worker/download.py:626).
- **corrected:** Right as written. How often Instagram leaves an address out is not known [I].
- **test:** A stand-in mode that saves two of three pictures, writes exactly '[instagram][warning] Missing media in post <code>' and ends with 0. Expected: the post is saved 'in part' with the existing sentence, not 'created'.

### 5. When Instagram slows the app down at the first requests of a profile, the app does not see it and gives up at once
- **stands:** True
- **why:** [V] 429 at the profile's page: the tool waits four times 61 seconds, then stumbles; the app says 'could not read this page' and the run is 'failed'. 429 at the list or at a post is recognised, waited for (1, 2, 4, 15, 30, 60, 120 minutes) and ends as 'paused' after 12 hours [V]. 429 at a picture file also gets the wrong code [V].
- **corrected:** Naming the code is not enough. I ran the same profile with a copy of the worker that names the codes rightly [V]. When one picture of the post was already saved, the post is still stored 'in part' (download.py:634-638). The run does not wait, because it waits only for 'failed' (packages/library/src/capture/profile-capture.ts:975). It ends as 'finished' and says 'Wait a while, then try again.' The next run brings nothing (0 new). So for the picture tool a slow-down or a lost connection in the middle of a post must be a failure of the whole post, as already ordered for the full disk.
- **test:** Stand-in modes with the real lines: (a) 429 at the page, then the stumble; (b) the first picture saved, then '429 Too Many Requests' for the second and '[download][error] Failed to download <file>', exit 4. Expected in both: the run waits and goes on, and in (b) the post is complete at the end, not 'in part'.

### 6. A lost connection is never recognised for Instagram. The run goes on and fails every post
- **stands:** True
- **why:** [V] No connection at the start: 'could not read this page', run 'failed'. Connection lost after the list: every post fails and the run ends as 'finished'. The tool writes the cause behind 'HttpError:' (NameResolutionError, NewConnectionError, ReadTimeout). The app takes every 'HttpError' for an answer of the site and skips the rule for a lost connection (download.py:146-150).
- **corrected:** The same addition as for no. 5: with the right code alone, a connection lost at the second picture still leaves the post 'in part' for good [V, run with a copy of the worker].
- **test:** The real lines as shared cases, and a stand-in that loses the connection (a) at the list, (b) at a post, (c) after the first picture of a post. Expected: the run waits, tries again, and all posts are whole at the end.

### 7. Not signed in: the app says the platform may have changed, not that a sign-in is needed
- **stands:** True
- **why:** [V] Single post and profile, signed out: '[instagram][error] HTTP redirect to login page (...)', exit 4. The app says 'The platform may have changed; updating the capture tools may help.' The same for the challenge page. The shared cases hold an invented '[instagram][error] Log in required' instead (services/media-worker/tests/fixtures/download-error-cases.json).
- **corrected:** Right as written. Two more real answers belong to the same table and are not ordered yet: 401 and 400 (see the extras).
- **test:** Put the two real lines ('HTTP redirect to login page (...)' and '... challenge page (...)') into the shared cases in place of the invented one, and let the stand-in's 'login' mode write them. Expected code: LOGIN_REQUIRED, with the existing sentence.

### 8. The highlights of a profile are listed, but not one can be saved
- **stands:** True
- **why:** [V] Two highlights were listed. Both were then asked for as /p/_l_SFesAB/, an address that does not exist, and ended as 'could not be found'. The report said that the whole profile was listed. The app builds /p/<code>/ for everything (packages/library/src/capture/profile-snapshot.ts:64-78).
- **corrected:** Right as written. The right address is /stories/highlights/<number>/. Asked by that address the real tool saves the highlight [V].
- **test:** The stand-in lists highlights as the real tool does (id 'highlight:<number>', the shared code '_l_SFesAB') and answers 404 for /p/_l_SFesAB/. Expected: each highlight is saved once, by its own address.

### 9. A TikTok short link to a picture post always fails
- **stands:** True
- **why:** [V] vm.tiktok.com, vt.tiktok.com and www.tiktok.com/t/, each with the real video tool 2026.11.23: 'Unsupported URL' for the /photo/ address, and the app says 'could not read this page'. The long address works.
- **corrected:** Right. It is the same point as no. 17 of the part on the video tool, so count it once (FR-1027, point 3).
- **test:** The stand-in of the video tool answers a short link to a picture post with 'ERROR: Unsupported URL: https://www.tiktok.com/@<name>/photo/<number>?...'. Expected: the app then asks the picture tool with that address. Today's test uses a short link to a video only.

### 10. Instagram 'share' links: the app builds a wrong address and says the post was removed
- **stands:** True
- **why:** [V] /share/p/BACiUUUYQV: the app asked for /p/BACiUUUYQV/, got 404 and said 'could not be found. It may have been removed'. /share/reel/ and /share/ go to the video tool. The cause is packages/core/src/capture/platforms.ts:199-203: 'share' is taken for a person's name.
- **corrected:** Right as written. A third form of shared link, for a highlight (/s/...), fails too; see the extras.
- **test:** A stand-in that knows a share code only through its redirect and answers 404 for /p/<share code>/. Expected: the post behind the redirect is saved, under its own code.

### 11. Listing an Instagram profile waits 3 to 8 seconds for every picture, though nothing is downloaded
- **stands:** True
- **why:** [V] Measured with a jumping clock: 3 posts of three pictures 70 seconds, 12 posts 3.4 minutes, 30 posts 8.6 minutes, 300 posts 83 minutes. Without '--sleep': 300 posts 3.7 minutes. On a Mac it is worse than slow; see the first extra.
- **corrected:** Correction for the repair: leave '--sleep' out for lists only, not for every 'details only' job. A single post of such a run, or a refresh, also has metadataOnly. Each post is its own start of the tool, and the app itself has no pause between posts (packages/library/src/capture/link-capture.ts:264-269). There '--sleep' is the only pause: one post took 14.7 seconds with it and 0 without [V]. '--sleep-extractor 3-8' would keep a pause for single posts (8 seconds) [V].
- **test:** The stand-in counts its waits (it does not sleep): one per file when '--sleep' is given, also with '--no-download'. Expected: none for a list; one per post for the posts of a 'details only' run.

### 12. A list of reels that ends early marks the missing reels as removed
- **stands:** True
- **why:** [V] Ten reels stored. The second list ended after six, without an error, and nothing had been removed. Four existing reels were marked 'unavailable-on-platform', and the list was called whole. For reels the platform gives no number to compare with.
- **corrected:** Right. One warning for a repair that would ask each missing post again: a removed Instagram post answers 400, not 404 (public library instagrapi 3.2.26, mixins/private.py:569-628 [R]). The ordered repair (do not mark what lies beyond the end of the list; pinned ones come first) fits.
- **test:** A stand-in mode for reels that ends the list early with exit 0 and no line. Expected: nothing marked, list not called whole. Counter-test: one reel missing between two listed ones is marked.

### 13. The sign-in cannot be read from the browser: nobody is told, and the source is recorded as signed in
- **stands:** True
- **why:** [V] With an unreadable store the tool warns '[instagram][warning] cookies: ...', goes on signed out and can end with 0. The source is recorded as captured in a signed-in session (link-capture.ts:633).
- **corrected:** The warning alone does not cover every case. When a Mac refuses the password, there is only an information line: 'Extracted 0 cookies from Chrome (N could not be decrypted)' [R cookies.py]. And the number in 'Extracted N cookies' counts all sites: signed out of Instagram, with 40 cookies of other sites, it says 40 [V]. If the site is named in the option ('firefox/instagram.com', a documented form, option.py:731-740), it says 0 [V]. That works for Firefox and the Chrome family, not for Safari, where the tool ignores the site [R cookies.py:98-125]. So: 0 cookies, or a warning, means not signed in. A number above 0 is still no proof.
- **test:** Stand-in modes: (a) the real warning, (b) 'Extracted 0 cookies from Chrome (12 could not be decrypted)', both with exit 0 and a saved post. Expected: the record does not say 'signed-in-session'.

### 14. A private profile, or a list that comes back empty, is reported as 'The whole profile was listed'
- **stands:** True
- **why:** [V] For a first capture. Later captures are caught by profile-capture.ts:848 and by the rule about half of the known posts. The tool ends with 0 and writes no details file at all.
- **corrected:** Two additions. (1) The tool's own lines are the only sign: '[instagram][warning] <name>'s posts are private' and '[instagram][info] No results for <address>' [V]. They come with exit status 0, so the app must read them there too. (2) There is a second untrue sentence, before Start: for an empty list the estimate says 'Nothing new to download: every post listed is already in this project.' (packages/shared/src/api/background.ts:189, 201-203) [R].
- **test:** A stand-in mode that writes these two lines, no file, exit 0. Expected at a first capture: the list is not called whole, and the estimate does not say that every post is already in the project.

### 15. TikTok refusals (removed, sign-in, region) end as 'saved no media', because the tool ends with exit status 0
- **stands:** True
- **why:** [V] Removed post, status 10222, status 10231, redirect to the sign-in page and the robot check (two minutes of waits) all end with 0 and an '[tiktok][error] ...' line. The app says 'The downloader finished but saved no media or platform data for this link.' 429 ends with 4 and is recognised. No connection ends with 4 and gets the general code.
- **corrected:** Right as written.
- **test:** Stand-in modes with the real lines, no file and exit 0. Expected: the code comes from the lines (removed, sign-in, region) with the existing sentences.

### 16. The same highlight is stored again each time, without a title, and waits in the review queue
- **stands:** True
- **why:** [V] Captured twice by its own address: two sources, both in the review queue, both with an empty title and the number '_l_SFesAB', which is the same for every highlight.
- **corrected:** Right as written. The number to compare is the one in the address (/stories/highlights/<number>/), which the app already has (platforms.ts:205-207).
- **test:** The stand-in gives a highlight as the real tool does (post_shortcode '_l_SFesAB', the title in its own field, no caption). Expected: the second capture is a double, and the title is the highlight's title.

### 17. The pictures of a post are stored in the order of their file names, and only one picture's details are kept
- **stands:** True
- **why:** [V] A post of picture 1, video 2, picture 3 was stored as video, picture 3, picture 1. The details kept were those of part 2, with 'tagged_users: []'. The person tagged in picture 1 was lost. Whole profiles are saved oldest first [V].
- **corrected:** Right. The place in the post is the field 'num' of each details file. Real file names start with the picture's own number, so their order says nothing.
- **test:** The stand-in names files by numbers that do not follow the order (as the real tool does) instead of _1, _2, _3, and gives each picture its own 'num' and its own tagged people. Expected: order 1, 2, 3, and the details of picture 1 kept.

### 18. Pictures and videos can be saved smaller than the original, and the app does not say so
- **stands:** True
- **why:** [V] The video in a post was fetched in the last, smaller version (480x854), while the stored details say 1080x1920: the tool alone cannot read the better one (downloader/ytdl.py:53-64). A picture of 640x800 with an original of 1440x1800 was stored as 'created' without a note. The tool does warn: 'Available image resolutions lower than the original' (instagram.py:362-370).
- **corrected:** Right as written. A sentence for it is the owner's (FR-1037, point 4). What can be done without a word: store the real size of the file, not the size in the details.
- **test:** A stand-in that saves a small video while its details file names a larger size. Expected: the stored size is the file's own. (The note for the person waits for the owner.)

### 19. 'Maximum number of items' counts pictures, not posts, and an old pinned post comes first
- **stands:** True
- **why:** [V] 'At most 10' with posts of three pictures brought four posts, the old pinned one among them.
- **corrected:** The ordered repair 'max-posts' is wrong as soon as dates are set. It cuts before the date filter: at most 3, with dates in November, brought no post at all, exit 0 [V]. '--post-range 1-3' with the old '--filter' also brings nothing [V]. Right: '--post-range 1-N' together with '--post-filter "<the same dates>"' in place of '--range' and '--filter'. That brought the three right posts [V]. A pinned old post still counts. If it should not, ask for three more, order by date and keep N.
- **test:** The stand-in reads '--post-range' and '--post-filter' as the real tool does: filter first, then count posts. Test: 40 posts of three pictures, dates that begin at the tenth post, at most 3. Expected: exactly the three newest posts inside the dates.

### 20. 'Updating the capture tools may help' cannot help for pictures: the button updates only the video tool
- **stands:** True
- **why:** [R] download.py:378-401 updates only the video tool and calls the picture tool 'pinned' (ao_worker/toolpins.py:214). The screen says 'Updating them can fix links that stopped working.' (Capture.tsx:293). The Optional tools screen can only install the fixed version again until a new build comes.
- **corrected:** Right as written. docs/adr/0009-capture-tools.md:190 says 'revisit if that happens often'. It does: the tool's change log names Instagram in every release from 1.32.12 to 1.32.23 [R].
- **test:** For the owner's decision (FR-1037, point 8), so no test yet. When decided: a failed picture post must not advise an update that cannot help.

### 21. A profile name that does not exist: 'could not read this page'
- **stands:** True
- **why:** [V] The tool ends with 4 and 'Requested user could not be found'. The app knows 'not found', but not 'could not be found', and gives the general sentence. The existing sentence 'This post could not be found. It may have been removed, or the link may be wrong.' would be nearer.
- **corrected:** Right as written. Mind no. 5: after a 429 at the page the tool can write the same words, so a line with '429 Too Many Requests' before it wins.
- **test:** The real line as a shared case with the code NOT_FOUND_OR_REMOVED, and a second case with '429 Too Many Requests' before it and the code RATE_LIMITED.

### 22. The disk becomes full in the middle of a post: the sentence contradicts itself
- **stands:** True
- **why:** [R] A file that exists makes the post 'partial' (download.py:635), and the reason for a full disk says 'nothing of it was kept' (packages/library/src/capture/errors.ts). The colleague ran it.
- **corrected:** Smaller than it sounds. A whole-profile run pauses before a post when less than 10 GB are free (packages/library/src/capture/download-run.ts:322-335), except when only details are kept. So it concerns single links, which never look at the disk, or another program that fills the disk meanwhile.
- **test:** A stand-in mode that saves one of three pictures, writes the tool's real line for a full disk ('No space left on device') and ends with 128. Expected: 'failed' with the full-disk sentence, and nothing kept.

### 23. Reels with their own sound are listed as picture posts (/p/)
- **stands:** True
- **why:** [V] Ten of ten reels with their own sound were listed with /p/ addresses and saved through the picture tool.
- **corrected:** Right, and already listed as FR-1015, point 1. Release 1.32.23 gives the right address [R]. The type of the entry says that it is a reel, so the app need not wait for a new version.
- **test:** The stand-in lists a reel with its own sound as the real tool does: '/p/<code>/' with the type of a reel. Expected: the app saves /reel/<code>/ with the video tool.

### 24. A date range does not shorten the reading: the whole profile is still listed
- **stands:** True
- **why:** [V] 121 posts, dates in the last ten days of November: 14 requests, although the list is past the dates after five.
- **corrected:** FR-1035 says 'that stays', but there is a small repair, tried with the real tool [V]: '--post-filter "(date >= datetime(2026, 11, 20) or (not pinned and abort())) and date < datetime(2026, 12, 1)"' in place of '--filter'. It stops at the first post that is too old and not pinned. The same eleven posts, 5 requests in place of 14, exit 0. It works together with '--post-range 1-3'. With dates the app already treats the list as not whole. Use it for posts and reels, which come newest first, not for highlights.
- **test:** The stand-in counts how far it reads and understands the stop. Expected: with a date range it does not read past the first older post that is not pinned, and an old pinned post at the top does not stop it.

### 25. TikTok picture posts: the song is saved as the first file, and its details are the ones kept
- **stands:** True
- **why:** [V] The first file was the song (.mp3). The stored details were the song's: 'type: audio', 'image: null'.
- **corrected:** Right. The song has 'num' 0. So 'order by num' alone would put it first again; it has to be put last on purpose.
- **test:** The fixture gets a song as the real tool writes it (num 0, type audio) and two pictures. Expected: pictures 1 and 2 first, the song last, details of picture 1. Today's fixture has one picture and no song.

### 26. Only one of several links in a profile is kept
- **stands:** True
- **why:** [V] Two links, one stored. Found equal, looked at with the real tool: the form of the log lines; the exit codes for 429 and 5xx at a list or post; one details file per picture with '--no-download'; the app's waits and the pause after 12 hours; date limits (both days in, UTC); an edited caption, a removed post and a post that comes back are noticed; stored details hold no person record and no signed addresses; reference exports hold no place; all five browsers offered are supported; the packaged worker carries what the tool needs. No repository was changed.
- **corrected:** One addition: an empty 'external_url' ("") also hides the whole list 'bio_links', because profile-snapshot.ts:164 uses '??' [V].
- **test:** The stand-in gives the person 'external_url' and 'bio_links' with two entries, and a second time an empty 'external_url'. Expected: both links in both cases, each once.

## extra

### 1. On a Mac the list that is read before 'Start' is cut off after 60 silent seconds, so a profile or channel with a longer list can never be captured
- **ask:** The estimate is one request that is answered only when the whole list has been read: apps/library-service/src/routes/downloads.ts:53-85 (65). The window asks with a plain fetch: packages/ui/src/api/client.ts:300, 330. Capture.tsx:1068 says 'No hard limit (a large channel takes minutes)'. 'Start' (Capture.tsx:1132) appears only after the answer. For a new profile there is no other way on the screens.
- **real:** [R] A Mac gives up a request that gets no byte for 60 seconds. WebKit leaves the limit to the system (Source/WebCore/platform/network/ResourceRequestBase.cpp:46-52; .h:110), sets its own only for XMLHttpRequest (XMLHttpRequest.cpp:635-643) and none for fetch (FetchLoader.cpp, FetchRequest.cpp). Apple on timeoutIntervalForRequest: 'The default value is 60.' WebKit's own report 164542 names the 60 seconds for fetch. The window library wry 0.57.2 sets nothing. [V] The picture tool's own pauses for one list: 3 posts of three pictures 70 s, 12 posts 204 s; 'at most 10' 53 to 68 s plus the network. Without '--sleep' (FR-1035): 60 posts 51 s, 100 posts 81 s, 300 posts 220 s. Not tried on a Mac.
- **standIn:** packages/ui/src/test/captureService.ts:217-227 answers at once or when the test says; the stand-ins of both tools end at once. No test waits 60 seconds.
- **person:** Presses 'Capture profile'. After a minute: 'The library service could not be reached.' (client.ts:167). That is not true. There is no 'Start', so the profile cannot be captured at all. The list goes on unseen and holds Instagram's lane, because a closed request does not stop it (apps/library-service/src/downloads.ts:240). A second press waits behind it and ends the same way. YouTube channels from about 750 videos meet it too: two seconds of pause per page of 30 [I]. The owner's check O32 (at most 10 items) will probably end like this [I].
- **harm:** feature-broken
- **how:** read it in the real source
- **repair:** Answer at once with a number and give the result later: ask again every few seconds, or use the /events stream, which already sends a sign of life every 25 seconds (routes/libraries.ts:721). Stop the list when the window goes away, as routes/libraries.ts:205 does. No word changes. FR-1035 alone only moves the limit to about 70 posts. Proof in minutes on the Mac build machine: a page in the same kind of window and a local server that answers after 70 seconds.
- **listed:** no

### 2. A post that was saved only in part can never be completed
- **ask:** packages/library/src/capture/link-capture.ts:532 and 564-572 (a source that exists is 'already in the project'); profile-capture.ts:743 and 820; services/media-worker/ao_worker/download.py:634-638
- **real:** [V] One refused picture, a 429 or a lost connection at the second picture: the real tool ends with 4 and leaves the other pictures. The app stores the post 'in part'.
- **standIn:** packages/library/tests/fixtures/fake-tools/gallery-dl:94, 102-105 has such a mode, but no test captures the post again.
- **person:** The app says 'Only part of this post was saved. ... Wait a while, then try again.' Trying again says 'This post is already in the project; nothing new was saved.' 'Refresh existing' fetches only the details; the missing pictures never come. A second run over the whole profile passes over it (0 new, 'Finished') [V]. If the post is deleted later, the pictures are lost.
- **harm:** data-loss
- **how:** ran it
- **repair:** (1) For the picture tool a slow-down or a lost connection in the middle of a post is a failure of the whole post (see no. 5). (2) A source marked 'in part' is not a double: the next capture fetches the post again and adds what is missing. No word changes; the existing sentence becomes true.
- **listed:** no

### 3. Instagram's other way of slowing down, 401 'Please wait a few minutes before you try again', is not recognised
- **ask:** services/media-worker/ao_worker/download.py:89-91 (only 429 and 5xx count as slow-down); profile-capture.ts:543 (waits only for that code)
- **real:** [R] The picture tool's public issue 4368 shows HttpError '401 Unauthorized' for '.../api/v1/media/.../info/'. The troubleshooting page of the public tool instaloader names 401 with 'Please wait a few minutes before you try again' as a slow-down; instagrapi 3.2.26 treats these words so with any status (mixins/private.py:561). [V] The picture tool's line holds only the number 401, not the words, and it ends with 4.
- **standIn:** none: both stand-ins know only 429
- **person:** [V] with the real tool and an invented 401: 'The downloader could not read this page. The platform may have changed; updating the capture tools may help.' The run fails at once instead of waiting and going on.
- **harm:** feature-broken
- **how:** read it in the documentation
- **repair:** Read HttpError '401 Unauthorized' of the picture tool as a slow-down when the browser's sign-in was used, else as 'needs a sign-in'. Both sentences exist. No word changes.
- **listed:** no

### 4. One reel that Instagram lists but does not give out ends the whole list of reels, at every run
- **ask:** packages/library/src/capture/profile-capture.ts:307-322 and 988-1039 (asks for /<name>/reels/)
- **real:** [R] The tool asks for every listed reel once more, one by one, and the first refusal ends the list (instagram.py, InstagramReelsExtractor.posts). [V] Ten reels, the fifth answers 400: four listed. No option passes over it. Release 1.32.23 still asks one by one, by another call; whether it passes over one is not known.
- **standIn:** none: neither stand-in has such a mode
- **person:** [V] Only the four newest reels are saved. The line says 'Finished: 4 new posts saved ...', the run 'finished'. Only the report file says 'not listed completely (cut short ...)'. The next run stops at the same reel, so the later ones never come. How often Instagram does this is not known [I].
- **harm:** feature-broken
- **how:** ran it
- **repair:** First step: a list that was cut by an error must not end as plain 'Finished'; say it on the screen with the existing sentence for a list that was not whole. The full repair is a newer tool or a report to its makers. No new word is needed.
- **listed:** no

### 5. A post without a caption gets an empty title and goes to the review queue
- **ask:** packages/library/src/capture/snapshot.ts:168-178 (the title comes only from the caption); packages/core/src/verify/recheck.ts:9-20 (a title is required); link-capture.ts:645-660
- **real:** [R] instagram.py:281: without a caption the text is empty. Such posts are common. [V] Run with the real tool.
- **standIn:** Every fixture and stand-in has a caption: packages/library/tests/fixtures/capture/instagram-carousel.json, tiktok-photo.json; fake-tools/gallery-dl:44-48
- **person:** The source is shown as 'Untitled', its files are called 'Untitled', and it waits in the review queue with 'Some details could not be confirmed', although nothing is wrong. In a profile with many such posts the queue fills up.
- **harm:** wrong-result
- **how:** ran it
- **repair:** Use the fallback title that the capture through the browser already has: platform and post number (packages/library/src/capture/browser-capture.ts:353). Only the title of such posts changes.
- **listed:** no

### 6. A removed Instagram post answers 400, not 404: the app says 'could not read this page', not that the post may be gone
- **ask:** services/media-worker/ao_worker/download.py:101-103 (the words for a removed post hold 404, but not 400)
- **real:** [R] The public library instagrapi 3.2.26 (mixins/private.py:569-628) reads 'Media not found or unavailable', 'Media is unavailable' and '... has been deleted' from answers with status 400. [V] The picture tool's line is then only HttpError: '400 Bad Request' for '.../api/v1/media/<number>/info/'.
- **standIn:** packages/library/tests/fixtures/fake-tools/gallery-dl:27-30 invents a line with '(404)'
- **person:** [V] 'The downloader could not read this page. The platform may have changed; updating the capture tools may help.' The post was simply deleted.
- **harm:** wrong-sentence
- **how:** read it in the real source
- **repair:** Read HttpError '400 Bad Request' at '/api/v1/media/<number>/info/' as 'could not be found. It may have been removed ...'. The sentence exists. A challenge can also come with 400, but the tool shows that as its own line (no. 7).
- **listed:** no

### 7. The link that a phone's Share button gives for a highlight (/s/...) goes to the wrong tool and fails
- **ask:** packages/core/src/capture/platforms.ts:197-213 knows only /stories/highlights/<number>/, so link-capture.ts (toolFor) takes the video tool
- **real:** [R] The picture tool has a rule for this form: '/s/aGlnaGxpZ2h0...' is the text 'highlight:<number>' written in base64 (instagram.py:741-753). [V] It accepts such an address and saves the picture. The video tool keeps only entries with a video (its instagram.py, InstagramStoryIE).
- **standIn:** none: no test has such a link
- **person:** [V] With the browser's sign-in in use the app says 'This post needs a signed-in session. Try again with 'Use my browser session'.' The long address of the same highlight works.
- **harm:** small
- **how:** ran it
- **repair:** In platforms.ts, turn /s/<base64 of 'highlight:<number>'> into /stories/highlights/<number>/. That needs no request. No word changes. It fits with FR-1031.
- **listed:** no

### 8. For every single post the picture tool reads and decrypts the sign-ins of all websites
- **ask:** services/media-worker/ao_worker/download.py:472-473 passes only the browser's name; link-capture.ts starts the tool once per post
- **real:** [R] The option has the form BROWSER/DOMAIN (option.py:731-740); without the domain all rows are read. [V] 3,002 invented Chrome cookies: 4 seconds of computing at each start, 0.0 seconds with '/.instagram.com'. [R] On a Mac each start asks the password store for the browser's key (cookies.py:846-863), without a time limit.
- **standIn:** Neither stand-in reads the option.
- **person:** A run of 300 posts reads all sign-ins 300 times and computes for about 20 minutes more. On a Mac the system may ask for permission again and again until 'Always Allow' is chosen [I]. The app also reads more than it needs.
- **harm:** small
- **how:** ran it
- **repair:** Pass 'chrome/.instagram.com' or 'chrome/.tiktok.com' to the picture tool (not to the video tool, which does not know the form). For Safari the tool ignores the site, so nothing changes there. No word changes. It also helps no. 13.
- **listed:** no

### 9. Words in a TikTok caption decide what the app says about a failed picture
- **ask:** services/media-worker/ao_worker/download.py:141-152 looks for its words in the whole error line
- **real:** [V] When a picture is refused, the tool writes '[download][error] Failed to download <file name>', and for TikTok the file name holds the caption.
- **standIn:** packages/library/tests/fixtures/fake-tools/gallery-dl:96 names files <number>_1.jpg, without a caption
- **person:** [V] The same refused picture gives a different sentence for each caption: 'How to log in to the archive' says a sign-in is needed; '429 days at sea' says the platform is limiting requests, and a run would wait for it up to 12 hours; 'No space left on device, a song' says the disk is full.
- **harm:** small
- **how:** ran it
- **repair:** Cut the text behind 'Failed to download ' before the patterns are tried; the cause stands in the warning line before it. Do it together with FR-1029. No word changes.
- **listed:** no

### 10. The picture of a profile is not kept, only an address that no longer works
- **ask:** packages/library/src/capture/profile-snapshot.ts:165 (reads 'profile_pic_url_hd' or 'profile_pic_url'); snapshot.ts (cleanUrl) removes everything behind the question mark. The specification lists the avatar among the dated details (docs/handoff/SPEC.md:346).
- **real:** [V] The app stores the address of the small picture without its signature. [R] The real tool names the large one 'hd_profile_pic_url_info' (instagram.py:886), a name the app does not read. [I] Instagram and TikTok sign such addresses; public reports show 403 when the signature is changed. I asked no live service.
- **standIn:** packages/library/src/capture/profile-capture.test.ts:108 and 266 expect the shortened address and take it for a useful one
- **person:** Whoever wants to see later how a profile looked finds only a dead address in the file. No screen shows it.
- **harm:** small
- **how:** ran it
- **repair:** Save the picture itself as a file with the dated details. The tool has its own address for it (/<name>/avatar/). Whether pictures of persons shall be kept is for the owner. No word changes.
- **listed:** no

### 11. A TikTok picture post without a caption is called 'TikTok audio #...'
- **ask:** packages/library/src/capture/snapshot.ts:177 (takes the 'title' of the details that were kept)
- **real:** [R] tiktok.py gives the song the title 'TikTok audio #<number>' and the pictures 'TikTok photo #<number>' when there is no caption. [V] Run with the real tool.
- **standIn:** packages/library/tests/fixtures/capture/tiktok-photo.json has a caption, no title and no song
- **person:** A picture post stands in the library under the name of a sound.
- **harm:** small
- **how:** ran it
- **repair:** It goes away with FR-1036, point 3 (details of the first picture kept, song last). A test without a caption should be added there. Only this title changes.
- **listed:** no

### 12. The export of a project that is not encrypted is refused as soon as it holds one picture, video or sound
- **ask:** packages/library/src/export/project-export.ts:492-495 counts every picture, video and sound as a file with a place; packages/library/src/repo/mutate.ts:416-424 then refuses
- **real:** [V] A plain project with the app's default rule for places and one captured picture post: 'This project hides locations, so files with a location can only be stored in an encrypted project.' With the rule 'keep' the export works.
- **standIn:** none
- **person:** Nobody today: no screen or command starts this export (FR-841). Once a screen offers it, most projects with media would be refused, with a sentence that speaks of storing, not of exporting.
- **harm:** small
- **how:** ran it
- **repair:** Settle it before FR-841 gets a screen: the export already takes places out of its copies, so its own act should not be refused for them. No word changes now.
- **listed:** no
