# The video downloader (yt-dlp) for single posts: the tests' stand-ins beside the real tool (25 December 2026)

> Written 25 December 2026 UTC by a reader who compared the tests' stand-ins with the real tool or service, offline (R1168). Paths are those of the repository at `bf87010e`. "(session folder)" was a folder on that session's machine and is gone; it held the unpacked tools and the small programs that ran them. Nothing of the tools was copied into the repository.

[V] ran it, [R] read in the real source or documentation, [I] inferred. Line numbers are those of bf87010e.

## 1. 1. Subtitles in all languages end almost every YouTube capture that has automatic captions

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:410 asks for '--write-subs --write-auto-subs --sub-langs all' in every single-video job, also when only the details are wanted. download.py:626-642 fails the job when the exit code is not 0 and no finished video is there. Captions are stored in packages/library/src/capture/link-capture.ts:669-694. Nothing reads them afterwards (packages/library/src/index/load.ts:84-85).
- **What the real one does:** [R] The real order is captions, thumbnail, details file, video. 'all' includes every machine translation of the automatic captions ((session folder)/realtool/pkg/yt_dlp/extractor/youtube/_video.py:4256, 4330-4341). The first refused caption ends the video (YoutubeDL.py:4493-4494; the default is ignoreerrors='only_download'). There is no pause between captions by default (downloader/common.py:457-459). [V] One automatic English track, translations refused: the first request is the translation 'ab', answer 429, exit 1, nothing kept. With the author's own captions: those are written, then 'ab-en' is refused, exit 1. If YouTube answers them all: 157 caption files for one automatic track, 469 with two author's tracks. [R] The tool's public issue 13831 (open), maintainer on 6 January 2026: 'Only subtitles/captions that have been automatically translated into another language are affected'. Issue 18244 (12 December 2026, newer version 2026.12.06, 180 seconds between captions): 'ERROR: Unable to download video subtitles for 'es': HTTP Error 429: Too Many Requests'.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:155 writes ONE caption '<id>.en.vtt', after the video. services/media-worker/tests/fixtures/bin/yt-dlp:54 does the same. Neither ever refuses a caption.
- **What a person gets:** [V] Whole app chain with the real tool: 'The platform is limiting requests right now. Wait a while, then try again.' Nothing is saved, and the second try ends the same way. [V] Refreshing a video that is already saved fails in the same way. [R] The check whether a known post was edited then counts as 'not checked' (packages/library/src/capture/profile-capture.ts:1161 onwards). [V] In a whole channel (list from the stand-in, videos from the real tool): video 1 without captions is saved. Video 2 with captions waits 1, 2 and 4 minutes, then the run is paused. Video 3 is never reached, and every later run stops at the same place. So this is what the owner meets next as soon as FR-1006 is repaired.
- **Repair:** Tried, it works [V]: drop '--write-auto-subs' and ask '--sub-langs all,-live_chat'. Then the video, the author's captions, thumbnail and details are saved, exit 0. '--ignore-errors' turns a refused author's caption into a warning and the video is still saved [V]. If the automatic caption in the original language is wanted: a separate second call after the video, '--skip-download --write-auto-subs --sub-langs .*-orig'. It gives one file '<id>.en-orig.vtt' with one request [V], and its failure must not touch the video. For details-only jobs (refresh, edit check) ask for no captions. No word on a screen changes.

## 2. 2. A TikTok picture post behind a '/video/' address is saved as a song only, and the pictures cannot be fetched later

Harm: data-loss. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/link-capture.ts:216-220 chooses the picture tool only when the address says '/photo/'. packages/library/src/capture/profile-snapshot.ts:67 builds a '/video/' address for every TikTok post.
- **What the real one does:** [R] The tool's own list of a profile also writes every post as '/video/<id>', picture posts too ((session folder)/realtool/pkg/yt_dlp/extractor/tiktok.py:107-108, 1123). For a picture post it has only the sound (tiktok.py:685 'audio-only slideshows', 870, 950). [V] Exit 0, files: details and an m4a. No pictures and no warning.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:49 and 90: every TikTok post is a '/video/' address and gives an mp4. A picture post never occurs in a profile.
- **What a person gets:** [V] The source is called 'created' but holds only a song and the text. No word says that the pictures are missing. Afterwards the right '/photo/' link answers 'duplicate', so the pictures cannot be added without deleting the source.
- **Repair:** When a TikTok post gives only sound although a picture was asked (quality is not 'Audio only'), fetch the same id with the picture tool through its '/photo/' address. No word changes.

## 3. 3. TikTok videos are saved with the song in place of their own sound

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:49-55 and 71: '720p' is the default and asks 'bv*+ba/b' (best picture plus best separate sound). 'Audio only' asks 'ba[ext=m4a]/ba/b'.
- **What the real one does:** [R] TikTok files whose address ends in '/media-video-hvc1/' are marked as having no sound, and the only separate sound on offer is the music record 'music.playUrl' ((session folder)/realtool/pkg/yt_dlp/extractor/tiktok.py:611-617, 645-654; the tool's own issues 16622 and 17372 are named there). [V] The default took 'bytevc1_720p_900000+audio'. The saved video sounds at 1500 Hz (my song) instead of 300 Hz (the post's own sound). With a page that gives 576 as width, '1080p' and 'best' save the song too. 'Audio only' always saves the song. Only 'Ready-made file' always gave the own sound.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:149 writes one mp4 whatever quality is asked. No formats, no separate sound.
- **What a person gets:** The person's own voice is missing from the saved video and the song plays instead, with no word about it. A later transcript is then made from the song [I]. If the post is itself the origin of its 'original sound', both sounds are the same and nothing is noticed [I]. How often TikTok offers such soundless files is known to me only from public reports.
- **Repair:** Tried, it works [V]: for TikTok ask '-f b/bv*+ba', and for 'Audio only' ask 'b/ba' with '-x'. The own sound is kept, sometimes with a smaller picture. No word changes.

## 4. 4. A video link that carries 'list=' stores the whole list as one source, under another video's title

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/core/src/capture/platforms.ts:174 keeps 'list=' and calls the link one video. packages/library/src/capture/link-capture.ts:398 hands it on. download.py:406-450 has no '--no-playlist'. link-capture.ts:550-555 reads the first info file in alphabetical order.
- **What the real one does:** [R] Without '--no-playlist' the real tool takes the whole list ((session folder)/realtool/pkg/yt_dlp/extractor/youtube/_tab.py:2328-2330, extractor/common.py:4045-4059). YouTube's automatic mix has no upper limit (_tab.py:819-848). [V] A list with 4 videos: 4 videos, 4 pictures, 4 details files.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:135-144 picks the fixture by the id in the address and ignores 'list='. The tests treat such a link as one video (packages/core/src/capture/platforms.test.ts:13-14 and 135, packages/library/src/capture/link-capture.test.ts:124).
- **What a person gets:** [V] One source with 4 videos and 4 pictures. Title and id are those of the first video of the list, not of the video that was asked for. With an automatic mix the capture has no natural end [R]. With the browser session a private 'Watch later' or 'Liked videos' list is visible to the tool and would be saved [R]. A link copied while a list plays always has this form.
- **Repair:** Add '--no-playlist' when a single post is asked. Tried [V]: 3 files, only the video asked for. No word changes.

## 5. 5. A live stream: the job runs until the stream ends, then keeps only the last seconds

Harm: hang. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:410 asks for all subtitle languages. For a stream that includes 'live_chat'. There is no check for 'is live' and no time limit for a job.
- **What the real one does:** [R] The live chat counts as a subtitle and is fetched first, until the stream ends ((session folder)/realtool/pkg/yt_dlp/extractor/youtube/_video.py:4418-4430, downloader/youtube_live_chat.py). [V] A made-up stream of 14 seconds: the job lasted 17.8 seconds, first the chat, then a video of 5 seconds, exit 0, no warning. Without chat the job lasts as long as the stream. A details-only job also waits for the chat.
- **What the stand-in does:** none. No live stream anywhere in the stand-ins.
- **What a person gets:** A stream of 8 hours blocks the capture for 8 hours, and the source called 'created' then holds only the last seconds. Progress shows 99 % from the start. A pasted link has no Stop. Other YouTube captures wait behind it, and it takes one of the two places for jobs.
- **Repair:** Ask '--sub-langs all,-live_chat', and refuse a stream that is live now, for example with '--match-filters !is_live'. The first part needs no word. A sentence such as 'This stream is still live' is a new word for the owner.

## 6. 6. Details only: a video with the author's captions becomes an empty source that is never mended

Harm: data-loss. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:635: for details-only jobs 'keep' is true as soon as any file is there. packages/library/src/capture/snapshot.ts:246 then stores an empty title.
- **What the real one does:** [R] Captions are written before the details file (YoutubeDL.py, order in process_info). So when a translation is refused, a caption is there but no details. [V] Exit 1, files: one caption only.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:146-147 writes the details first and with '--skip-download' stops before captions and thumbnail. The real tool writes both.
- **What a person gets:** [V] Channel with 'details only': one source without title, creator and date, holding one caption: 'Only part of this post was saved. The platform is limiting requests right now. Wait a while, then try again.' The next run takes it as known and does nothing (created 0, incomplete 0). A pasted link answers 'duplicate'.
- **Repair:** Keep a details-only job only when a details file is there (download.py:635 'infos' instead of 'files or infos'), and ask for no captions in such jobs. No word changes.

## 7. 7. A video tool that is present but cannot start gives a silent video that is called 'created'

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:586 only looks whether the file ffmpeg exists. An exit code of 0 is trusted. Warnings and unjoined files are not looked at (download.py:546-558 is used only after a failure).
- **What the real one does:** [V] Exit 0 with only 'WARNING: You have requested merging of multiple formats but ffmpeg is not installed. The formats won't be merged' ((session folder)/realtool/pkg/yt_dlp/YoutubeDL.py:3539-3544). Two files stay: '<id>.f136.mp4' without sound and '<id>.f140.m4a'.
- **What the stand-in does:** The test of a vanished ffmpeg (services/media-worker/tests/test_download.py:392-396, 412-413) uses only the text of the sound conversion, with exit 1. For a video the real tool ends with 0.
- **What a person gets:** [V] The source is 'created' with a silent video and a separate sound file, and no word. The same link again answers 'duplicate'. On a Mac this can happen when the system blocks the program or it is damaged [I]. 'Audio only' is right: exit 1 and 'not installed'.
- **Repair:** With exit 0, treat a left-over unjoined name (the pattern in download.py:546) or this warning as 'video tool missing'. The existing sentence fits. No new word.

## 8. 8. Chrome, Edge, Brave on a Mac: password store refused, the capture runs signed out but is recorded as signed in

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:430 '--cookies-from-browser'. packages/library/src/capture/link-capture.ts:633 writes access 'signed-in-session' because it was asked for, not because it worked.
- **What the real one does:** [R] A refusal is only a warning: 'find-generic-password failed' and 'cannot decrypt v10 cookies: no key found' ((session folder)/realtool/pkg/yt_dlp/cookies.py:995-1006, 508-516). [V] On a pretend Mac (the real cookie code, a made-up home, a fake 'security' program that refuses): exit 0, signed out. [R] The question to the password store has no time limit, so the job waits as long as the Mac's window is open.
- **What the stand-in does:** none. No stand-in reads a browser.
- **What a person gets:** [V] The source says it was captured in a signed-in session, although it was not. That is a false statement about how the data was obtained. For an age-limited video: 'This post needs a signed-in session. Try again with 'Use my browser session'', although it was just used. The Mac's password question may come back with every video, because the tool starts anew each time [I]. The app never mentions this question.
- **Repair:** Recognise these two warnings also at exit 0. Then store access 'public', or refuse. The stored value needs no word. A sentence that explains the Mac's password question is a new word for the owner.

## 9. 9. Safari closed to the app, or the chosen browser not installed: the app advises an update of the tools

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:85-104 (error patterns). Neither text is in the list.
- **What the real one does:** [R] (session folder)/realtool/pkg/yt_dlp/cookies.py:568-592: 'could not find safari cookies database', or the system's own refusal when the file is opened. [V] On the pretend Mac: 'could not find chrome cookies database' (also firefox, safari, edge, brave), and '[Errno 1] Operation not permitted' for Safari. I made this second text up after the system's usual refusal. On a real Mac it may be the first text instead. Both end with the same sentence in the app.
- **What the stand-in does:** none. The shared error cases (services/media-worker/tests/fixtures/download-error-cases.json) hold no failure of the browser sign-in.
- **What a person gets:** [V] 'The downloader could not read this page. The platform may have changed; updating the capture tools may help.' The real cause is a permission of the Mac or a browser that is not there. No update helps.
- **Repair:** Add a pattern for 'cookies database' and 'Operation not permitted'. A fitting sentence (allow access in the Mac's settings, or choose another browser) is a new word for the owner.

## 10. 10. Instagram reels: the account number is stored as the person's handle and marked 'verified'

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/snapshot.ts:207 reads 'uploader_id', then 'owner_username', then 'channel'. packages/core/src/verify/checks.ts:306 checks against the same two fields.
- **What the real one does:** [R] In the real tool 'uploader_id' is the account number and 'channel' is the user name ((session folder)/realtool/pkg/yt_dlp/extractor/instagram.py:195-197).
- **What the stand-in does:** none. There is no details file of a reel among the fixtures.
- **What a person gets:** [V] The creator is shown as 'River Person (@2815873)' instead of '@river.person', and the check says 'verified'. This also happens when the browser extension's page names the right handle. Without a full name the file names carry the number. References and searches by handle go wrong.
- **Repair:** For reels read 'channel' first (snapshot.ts:207) and let the check use the same field (checks.ts:306). No word changes.

## 11. 11. Instagram share links are taken for something else and fail

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** packages/core/src/capture/platforms.ts:200 treats '/<handle>/reel/<code>/' as a post, so 'share' is taken for a handle and the share code for the post's code.
- **What the real one does:** [R] The real tool follows such links since version 2025 ('instagram: Support share URLs', its issue 11677) and shuts 'share/' out of the normal pattern ((session folder)/realtool/pkg/yt_dlp/extractor/instagram.py:278). [V] Given the link unchanged, it follows the redirect and saves the reel.
- **What the stand-in does:** none. platforms.test.ts has no share link.
- **What a person gets:** [V] 'https://www.instagram.com/share/reel/BALabc123X' becomes 'https://www.instagram.com/reel/BALabc123X/', a post that does not exist. The answer: 'This post needs a signed-in session', with half a sentence of the tool beside it. '/reels/audio/123456/' becomes a post named 'audio'.
- **Repair:** In platforms.ts:200 do not accept 'share' as a handle (nor 'audio' as a code) and hand the link on unchanged. The post's id is then known after the download, as with TikTok's short links. No word changes.

## 12. 12. Dates of YouTube comments are estimates, shown as exact to the minute

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/comment-original.ts:49-50 reads only 'timestamp'. packages/ui/src/components/SavedComments.tsx:102 shows date, hour and minute.
- **What the real one does:** [R] YouTube gives only words such as '2 years ago'. The tool computes a time from them and keeps the words in '_time_text' ((session folder)/realtool/pkg/yt_dlp/extractor/youtube/_video.py:2404-2411, with the note 'we need a way of showing that it is an estimate'). [V] '2 years ago' became 2024-12-25 00:00 for all 320 comments of my test.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:84-85 gives exact times and no '_time_text'.
- **What a person gets:** [V] Every comment 'of 2 years ago' shows the same made-up day and minute, like a fact. A researcher who counts comments per day or quotes a date gets wrong data.
- **Repair:** When '_time_text' is there, do not read 'timestamp' as a date. Showing no date needs no word. Showing the platform's own words ('2 years ago') is a new thing on the screen for the owner to decide.

## 13. 13. YouTube comments without any limit

Harm: hang. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:428 '--write-comments' without a maximum, together with 2 seconds of pause per request (412).
- **What the real one does:** [R] The default has no limit, newest first, replies included ((session folder)/realtool/pkg/yt_dlp/extractor/youtube/_video.py:2445-2680). [V] 200 threads and 120 replies: 51 requests and 118 seconds of prescribed pauses. That is one request per 20 threads and one per thread with replies.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:81-87 gives two comments at once.
- **What a person gets:** [I, computed from 2 seconds per request] About 10,000 comments take more than an hour, 100,000 half a day or more. The video itself is only saved after that. There is no Stop inside one video, and all other YouTube captures wait.
- **Repair:** Fetch comments in a separate step after the video, or set a maximum with '--extractor-args youtube:max_comments=N'. A maximum must be said to the person, so that is a word for the owner.

## 14. 14. Members-only, premiere, coming stream, paid, protected: the app says 'updating the capture tools may help'

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:85-104 (patterns) and 166 (the platform's own words are shown only for four codes).
- **What the real one does:** [V] The tool passes the platform's words on after 'ERROR: [youtube] <id>:'. These end as EXTRACTOR_ERROR: 'Join this channel to get access to members-only content like this video, and other exclusive perks.', 'Premieres in 3 hours', 'This live event will begin in 2 days.', 'This live stream recording is not available.', 'This video requires payment to watch.', 'This video is not available', copy protection, 'The page needs to be reloaded.', and 'Requested format is not available' (choice 'Ready-made file' when no joined file is offered). TikTok: 'Video not available, status code N' and 'Your IP address is blocked from accessing this post'. Instagram: 'There is no video in this post'. The tool builds these lines in extractor/youtube/_video.py:4066-4103, tiktok.py:1008-1015, instagram.py:530. The wording of the YouTube sentences comes from my knowledge of the site, not from a live answer.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:23-31, 63-73 knows only private, removed, robot check, network and disk. The shared error cases hold none of the texts above.
- **What a person gets:** [V] 'The downloader could not read this page. The platform may have changed; updating the capture tools may help.' The person updates in vain and does not learn that the video is for members or starts in 3 hours. The platform's clear words are thrown away.
- **Repair:** Show the platform's own words also for this code (add it to download.py:166). The line exists on the screen, so no new sentence is written. For members-only and coming streams own codes can follow; their sentences are for the owner.

## 15. 15. A connection cut in the middle of a file is not recognised as a lost connection

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:141-143 splits the error output into lines and looks only at lines that hold 'ERROR'.
- **What the real one does:** [R] The tool writes 'ERROR: ', then a lone carriage return, then '[download] Got error: ...' ((session folder)/realtool/pkg/yt_dlp/downloader/common.py:416). Python's line splitting cuts at that sign, so the line with 'ERROR' is empty. [V] Real texts: '... bytes read, ... more expected. Giving up after 3 retries', 'Connection broken: ConnectionResetError', 'Read timed out.' (after 81.5 seconds). '[Errno 50] Network is down' and a failed certificate check are not in the list either.
- **What the stand-in does:** services/media-worker/tests/fixtures/download-error-cases.json:58-62, 68-69 has kinder, constructed texts: 'ERROR: [Errno 54] Connection reset by peer. Giving up after 3 retries', all in one line.
- **What a person gets:** [V] 'The downloader could not read this page ... updating the capture tools may help' instead of 'the connection was lost'. A whole-channel run does not wait for the network, but marks this video as failed and goes on to the next (packages/library/src/capture/profile-capture.ts:833, 975 wait only for a lost connection).
- **Repair:** Read 'ERROR: ' plus carriage return as one line, and add 'bytes read, .* more expected', 'Connection broken' and 'Network is down'. Put the real texts into the shared cases. No word changes.

## 16. 16. A link to search results, a feed, a hashtag or the home page becomes one source of many people's videos

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/link-capture.ts:766 refuses only links of other sites. Links of kind 'unknown' (packages/core/src/capture/platforms.ts) still go to the tool.
- **What the real one does:** [R] The real tool takes such pages as lists ((session folder)/realtool/pkg/yt_dlp/extractor/youtube/_tab.py:1035-1066, _search.py; tiktok.py:1243 and 1267 for music and stickers). [V] A page of search results: all its videos are downloaded.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:141-144 answers 'Unsupported URL' for every link it does not know.
- **What a person gets:** [V] One source under the first result's title and creator, holding the videos of several different people. Its creator is wrong for most of the material, and the download can be very large.
- **Repair:** For links that are neither a post nor a short, share or clip link answer with the existing sentence 'This link is not a YouTube, Instagram or TikTok post, so the downloader cannot capture it.' No new word.

## 17. 17. A TikTok short link to a picture post fails, although the long link works

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** packages/core/src/capture/platforms.ts:213-216 calls 'vm.tiktok.com' links 'unknown'. link-capture.ts:216-220 then always takes the video tool.
- **What the real one does:** [V] The tool follows the short link and ends with 'ERROR: Unsupported URL: .../photo/...' ([R] TikTokVMIE, (session folder)/realtool/pkg/yt_dlp/extractor/tiktok.py about 1511-1571). A short link to a video works.
- **What the stand-in does:** The stand-in always answers a short link with a video (FAKE_FIXTURE, packages/library/tests/fixtures/fake-tools/yt-dlp:140).
- **What a person gets:** [V] 'The downloader could not read this page. The platform may have changed; updating the capture tools may help.' The phone app shares exactly such short links. A short link to a whole profile would store the profile as one source [I].
- **Repair:** On 'Unsupported URL' with a '/photo/' address start the picture tool with that address. No word changes.

## 18. 18. An Instagram reel link whose post holds two videos: wrong post id, and the same link is stored twice

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/link-capture.ts:550-555 reads the first info file in alphabetical order.
- **What the real one does:** [R] For a post of several parts the tool writes one info file per part and one for the post ((session folder)/realtool/pkg/yt_dlp/extractor/instagram.py:208-222). [V] The part's number is usually a little smaller, so its file comes first.
- **What the stand-in does:** none. No post of several parts through this tool.
- **What a person gets:** [V] The source gets the number of a part, 'needs review', and the same link captured again makes a second source instead of answering 'duplicate'.
- **Repair:** Take the info file whose id is the one asked for, or the one with '_type: playlist'. No word changes.

## 19. 19. Asked for 1080p, got 360p, and nothing says so

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/link-capture.ts:597 stores the asked quality ('requestedQuality') on the file. Nothing compares it with what came, and no screen reads it.
- **What the real one does:** [V] When YouTube gives the larger files without an address, the tool takes the small joined file 18 (640 x 360), exit 0, with a warning: 'Some ... client https formats have been skipped as they are missing a URL. YouTube may have enabled the SABR-only streaming experiment for the current session' (it names its public issue 12482, open). How often this happens is not known to me.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:149 writes the same few bytes for every quality.
- **What a person gets:** [V] A source 'created' with a 360p video that is recorded as 'asked: 1080p'. The true size stands only in the stored details file. Another try on another day may give the full size [I], but the link answers 'duplicate'.
- **Repair:** Store also the real height from the details file next to 'requestedQuality'. That needs no word. A note to the person ('saved in 360p') is a new word for the owner.

## 20. 20. A paid film: the trailer is saved as if it were the film

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/link-capture.ts:562-567 trusts the id that comes back and never compares it with the id that was asked.
- **What the real one does:** [R] For a film that must be paid the tool silently goes to the trailer ((session folder)/realtool/pkg/yt_dlp/extractor/youtube/_video.py:3957-3963). [V] Exit 0, files of the trailer 'TTTTTTTTTTT' for the link 'AAAAAAAAAAA'.
- **What the stand-in does:** none.
- **What a person gets:** [V] 'created', with title, id and video of the trailer. No word says that the film itself was not available.
- **Repair:** When a YouTube video link was asked and another id came back, mark the source 'needs review'. The sentence exists. No new word.

## 21. 21. The disk gets full while picture and sound are joined: the app blames the platform

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:95 looks for 'No space left on device'.
- **What the real one does:** [R] For a failed joining the tool shows only the last line of ffmpeg ((session folder)/realtool/pkg/yt_dlp/postprocessor/ffmpeg.py:360). [V] On small in-memory disks: 'ERROR: Postprocessing: Conversion failed!'. Full while downloading is recognised rightly.
- **What the stand-in does:** services/media-worker/tests/fixtures/download-error-cases.json:47-51 has for joining only a constructed text 'the disk is full'.
- **What a person gets:** [V] 'The downloader could not read this page ... updating the capture tools may help' instead of 'The disk became full'. A channel run is not paused by this code; it goes on until the check of free space before a later video stops it.
- **Repair:** At 'Conversion failed' look at the free space of the disk and then use the existing sentence. No new word.

## 22. 22. 'This post could not be found' for a robot check and for a copyright block; half a sentence for Instagram

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:101-103: 'video unavailable' always means not found or removed. The platform's words are cut in download.py:155-160.
- **What the real one does:** [V] 'Video unavailable. YouTube is requiring a captcha challenge before playback' and 'Video unavailable. This video contains content from SME, who has blocked it in your country on copyright grounds'. [R] Instagram's empty answer: (session folder)/realtool/pkg/yt_dlp/extractor/instagram.py:522.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:29 has only 'This video has been removed by the uploader'.
- **What a person gets:** [V] 'This post could not be found. It may have been removed, or the link may be wrong.' The platform's words stand beside it and say something else. For Instagram's empty answer the shown words stop in the middle: '... If it is not, then'.
- **Repair:** Put 'captcha' under the sign-in or limit code and 'blocked it in your country' under the country code, both before 'video unavailable'. Cut the platform's words only at the end of a sentence. No new word.

## 23. 23. TikTok videos lose their thumbnail

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/link-capture.ts:210 lists the picture endings. Line 592 drops all others without a word.
- **What the real one does:** [V] The real file is named '<id>.image', because TikTok's picture addresses end so.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:156 writes '<id>.webp'. The fixture tiktok-video.info.json has an address that ends in '.jpeg'.
- **What a person gets:** [V] A TikTok source has no preview picture. Nothing says so.
- **Repair:** Accept '.image' after a look at the first bytes, and store it with its true ending. No word changes.

## 24. 24. A past stream: the whole chat with the viewers' names is fetched unasked

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:410 'all' includes 'live_chat'.
- **What the real one does:** [V] A stream recording with chat: 400 pages of chat with names and account numbers were fetched before the video. [R] (session folder)/realtool/pkg/yt_dlp/extractor/youtube/_video.py:4418-4430. The tool's own help recommends 'all,-live_chat'.
- **What the stand-in does:** none.
- **What a person gets:** [V] The chat is not stored and the work folder is empty afterwards. But a long stream takes many minutes more, and private data of viewers lies in the library's work folder during that time, although nobody asked for comments.
- **Repair:** '--sub-langs all,-live_chat' (the same repair as in 1 and 5). No word changes.

## 25. 25. Details only: the thumbnail is stored as the post's main picture

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/link-capture.ts:591: a picture is a thumbnail only when a video or sound file is there. Otherwise it counts as the main file.
- **What the real one does:** [V] With '--skip-download' the real tool still writes the thumbnail.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:147 stops before the thumbnail.
- **What a person gets:** [V] A video saved with 'details only' looks like a picture post: its file has the kind 'image', not 'thumbnail'.
- **Repair:** When the tool is yt-dlp and only details were asked, sort pictures as thumbnails. No word changes.

## 26. 26. TikTok: the legal status is always 'unknown', while the fixture says 'public'

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/link-capture.ts:631 sets 'public' only when the details say availability 'public'.
- **What the real one does:** [R] For a video read from TikTok's web page the tool gives no 'availability' at all ((session folder)/realtool/pkg/yt_dlp/extractor/tiktok.py:666-712). [V] In my run the stored status was 'unknown'.
- **What the stand-in does:** packages/library/tests/fixtures/capture/tiktok-video.info.json and packages/library/tests/fixtures/fake-tools/yt-dlp:77 both say 'public'.
- **What a person gets:** Every TikTok source shows an unknown legal status, although the tests promise 'public'. The careful value is not wrong, but the tests test something that does not happen.
- **Repair:** Take 'availability' out of the TikTok fixtures, so that the tests show the true result. Whether a TikTok post should count as public is the owner's decision. No word changes.

## 27. 27. TikTok comments: the stand-in gives two, the real tool none

Harm: small. How it was found: ran it. Listed before: FR-1015

- **What the product asks:** services/media-worker/ao_worker/download.py:428 asks '--write-comments' for TikTok too.
- **What the real one does:** [R] The TikTok part of the tool has no code for comments. [V] No comments in the details file and no warning.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:81-87 gives two comments for TikTok posts as well.
- **What a person gets:** Comments were asked for and none are saved. This is listed; I add only that the stand-in hides it.
- **Repair:** Let the stand-in give no comments for TikTok. The sentence for the person belongs to FR-1015.

## 28. 28. A YouTube video filmed with several cameras gives several videos

Harm: small. How it was found: read it in the real source. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:406-450 has no '--no-playlist'.
- **What the real one does:** [R] The tool takes all camera views as a list unless '--no-playlist' is given ((session folder)/realtool/pkg/yt_dlp/extractor/youtube/_video.py:4012, 4028-4055).
- **What the stand-in does:** none.
- **What a person gets:** One source with several videos and the title of one of them [I]. Such videos are rare.
- **Repair:** The same '--no-playlist' as in 4. No word changes.

## 29. 29. The stand-ins fail in an order that the real tool cannot produce

Harm: small. How it was found: read it in the real source. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/download.py:626-642 has the case 'finished video there, then an error'. The tests for 'only part was saved' rest on it.
- **What the real one does:** [R] For one video the real order is captions, thumbnail, details, video, joining. After the finished video no more requests are sent, so a 429 cannot come then. It can come only before the video (see 1), or between the videos of a list.
- **What the stand-in does:** packages/library/tests/fixtures/fake-tools/yt-dlp:149-154 and services/media-worker/tests/fixtures/bin/yt-dlp:48-53 write the mp4 first and then fail with 429. Both write captions and thumbnail last.
- **What a person gets:** Nothing directly. But this order is why the tests stayed green while the first difference ends captures.
- **Repair:** Turn the order round in both stand-ins: captions (one of them a translation that can be refused), thumbnail, details, then the video. With '--skip-download' still write captions and thumbnail. No word changes.

## Equal

- [V] Exit codes: 0 when all went well, 1 for every failure. The worker reads them rightly, except where 'created' is trusted at exit 0 (differences 7 and 8).
- [V] File names: '<id>.mp4' after a real joining with H.264 picture and AAC sound, '<id>.jpg' or '.webp', '<id>.info.json', '<id>.<language>.vtt'.
- [V] Names of unjoined files ('<id>.f136.mp4', '<id>.f140.m4a') match the worker's pattern in services/media-worker/ao_worker/download.py:546.
- [V] All options the app gives are accepted by the real tool, and the address after '--' is read rightly.
- [V] The version line and its reading.
- [V] The pauses: 2 seconds between requests, 3 to 8 seconds before a download, 3 retries.
- [V] The progress lines '[download]  NN.N% of ...' and 'Downloading item N of M'.
- [V] YouTube title, date, handle, channel address and video id.
- [V] TikTok title, name, handle, date and post id.
- [V] A TikTok short link to a video (vm.tiktok.com): saved with the right id.
- [V] YouTube 'Ready-made file' when a joined file is offered, and 'Audio only' as m4a.
- [V] The original voice is kept when YouTube's page prefers a machine-dubbed track (720p, best and audio).
- [V] The archive file: line 'youtube <id>', and the second run skips with exit 0. The library never passes an archive file.
- [V] Refusals recognised rightly, with the real words: private, removed by the uploader, account closed, age limit, robot check, not available in your country, YouTube's session limit, 429, TikTok private and sign-in, Instagram limit and followers-only.
- [V] Technical failures recognised rightly: name lookup failure as on a Mac, refused proxy, disk full while downloading, missing ffmpeg for the sound conversion, 'fragment N not found'.
- [V] A short break of the server in the middle of a file: the tool goes on by itself and the file is whole.
- [V] Links 'youtu.be/<id>?list=', '/live/<id>', '/embed/<id>' and '/shorts/<id>' lose the list and give one video.
- [V] The five browser names the app offers (chrome, firefox, safari, edge, brave) are accepted by the tool.
- [V] The stored details file, made from the real tool's file, holds no media addresses, signatures, cookies, request headers or local paths. I looked through four of them: YouTube, TikTok video, TikTok picture post, Instagram reel.
- [V] The work folder under '.tmp' was empty after every run, also after failures.
- [R] The JavaScript runtime option 'deno:<path>' has the form the tool wants. The version the app offers (2.9.8) is above the tool's minimum (2.3.0), and the needed scripts are part of the tool's Mac build.
- [R] A list that is not visible without sign-in: the tool says 'Downloading just video' and takes the one video.

## Not compared

How it was done. No live service was asked. All pages and answers were made up by me from what the real tool's code reads; the tool's code (version 2026.11.23) and the worker's code were unchanged copies. 'Ran it' therefore means: the real tool and the app's real code did this with my made-up answers. What YouTube, TikTok and Instagram really send today I know only from the tool's source, its change list and its public issues. That holds above all for how often translated captions are refused (1), how often TikTok offers soundless files (3), how often YouTube gives only the small file (19), and the exact wording of YouTube's sentences for members and premieres (14).

Not compared. (a) No Mac here: the password store's window, Safari's permission, and the start time of the tool. The Mac build is a one-file program that unpacks at each start; public reports speak of up to 11 seconds, and the app starts it twice per job (once for the version). I did not measure this. (b) ffmpeg here was 6.1.1; the app offers 9.0.2. (c) No Deno here, so the runtime itself did not run; I only read its option and minimum version. (d) The app always fetches the newest tool. Version 2026.12.06 exists; I compared 2026.11.23. A public report shows that difference 1 is still there in 2026.12.06. (e) The picture tool, the listing of whole channels and the update of the tool belong to other parts. In my channel runs the list came from the stand-in and only the videos from the real tool. FR-1006, FR-1007 and FR-840 are left out as asked.

Two things for the order of work. First: when FR-1006 is repaired, a whole channel will stop at the first video with automatic captions, because of difference 1; both should reach the owner together. Second: the check by hand 'O1. Capture one real YouTube video' is still open in the test builds (for example docs/review/test-build-29.md:197). A video with speech would show difference 1 at once, if the public reports are right.

One set of small changes to the command (download.py:406-450) repairs differences 1, 4, 24, 28 and the chat half of 5: no '--write-auto-subs', '--sub-langs all,-live_chat', '--no-playlist' for a single post, and no captions for details-only jobs. I tried the captions change and '--no-playlist' separately, not all together.

State. The repository the repository is unchanged (clean, bf87010e). I made no commit and wrote only under (session folder)/realtools/yt-dlp-single/ (78 MB; the test scripts are in its folder 'scripts'). None of my programs is still running.
