# refute-real:yt-dlp-single

> Written 25 December 2026 UTC by a second reader who tried to refute the report `yt-dlp-single.md` in this folder (R1169). Where the two differ, this one counts. Paths are those of the repository at `bf87010e`. "(session folder)" was a folder on that session's machine and is gone.

## verdicts

### 1. 1. Subtitles in all languages end almost every YouTube capture that has automatic captions
- **stands:** True
- **why:** [V] I ran the real tool in its newest release (2026.12.12, which a new install gets) and in 2026.11.23, with the app's own arguments, and then the whole app chain. The first caption asked for is the machine translation 'ab'. When it is refused (429) the job ends with exit 1, RATE_LIMITED, and nothing is kept. With the author's captions: 'en' is written, then 'ab-en' is refused, exit 1. If all are answered: 157 files for one automatic track, 469 with two author's tracks. [V] Captured twice, the app says twice 'The platform is limiting requests right now. Wait a while, then try again.' [R] Captions come before the video, and by default a refused caption ends the video (yt_dlp/YoutubeDL.py:4455-4509). [R] The tool's makers write in public (yt-dlp issue 13831, 6 January and 3 December 2026) that just the translated captions are refused, by now 'a global issue'. No other line of the app catches it.
- **corrected:** It stands. Three corrections. (1) The waits depend on the way. 'Capture profile' waits 1, 2, 4, 15, 30 and 60 minutes, then every 2 hours, 12 hours in all, then pauses. A channel link pasted under 'Capture links' waits 1, 2 and 4 minutes. A pasted video fails at once. (2) How often YouTube refuses is known only from public reports. (3) One single call is not the best repair. The tool puts the author's captions and the translations under the same language codes, and '--ignore-errors' (for a refused caption) excludes '--abort-on-error' (for no. 7). Better, tried by me [V]: TWO STEPS. Step 1, the video: '--write-subs --sub-langs -all --no-playlist --abort-on-error --match-filters !is_live', without '--write-auto-subs'. No caption is fetched, but the details file lists them. Without '--write-subs' TikTok's details list no captions at all [V]. Step 2, only when the video is saved: '--load-info-json <details file> --skip-download --write-subs --write-auto-subs --sub-langs <the author's languages from the details file>,.*-orig --ignore-errors'. It asks no page again and fetches only these captions. A refused one is a warning, exit 0, and the video is never touched. Step 1 repairs nos. 1, 4, 7, 24 and 28 and the endless wait of no. 5 in one go. I ran it on ordinary videos, a list link, a live stream, a past stream, a TikTok video, a reel and a reel with two parts [V]. Also needed: link-capture.ts:223-227 must cut '-orig' from the language, and the record must say whether the author or a machine made a caption. Details-only jobs ask for no captions.
- **test:** Worker test in services/media-worker/tests/test_download.py: a video whose translated captions are refused ends 'done' with the video and the details file. Today it ends RATE_LIMITED with nothing. Library test: such a link is 'created'. A third test pins both command lines. The stand-ins (services/media-worker/tests/fixtures/bin/yt-dlp:41-56 and packages/library/tests/fixtures/fake-tools/yt-dlp:146-157) become true when they write in the real order: captions first (for 'all' with automatic ones also 'ab', with a switch that refuses it and ends with exit 1 before anything else is written), then thumbnail, details, video. They must also answer '--load-info-json'. Best is one offline test with the real tool and made-up answers.

### 2. 2. A TikTok picture post behind a '/video/' address is saved as a song only, and the pictures cannot be fetched later
- **stands:** True
- **why:** [V] Newest release, made-up TikTok answers. A '/@name/video/<id>' link to a picture post: exit 0, '<id>.m4a', '<id>.image' and the details file, no warning. The app says 'created' and stores a song and the text. The '/photo/' link of the same post, which would use the picture tool, then answers 'duplicate'. [R] The app chooses the tool by the word in the address only (link-capture.ts:216-220). [R] The tool has only the sound for picture posts (yt_dlp/extractor/tiktok.py, its own test entry 'Slideshow, audio-only m4a format'). Nothing in the app notices the missing pictures.
- **corrected:** It stands, with two limits. Through a profile it is met only once FR-1006 is repaired; today a person meets it with a pasted '/video/' link. And the repair of no. 3 does not mend it: I tried it, the song stays the only file [V]. Repair as proposed: when a TikTok link gives only sound and 'Audio only' was not chosen, fetch the same id with the picture tool through its '/photo/' address. Posts already stored this way stay without pictures, because 'Refresh existing' only adds a details file. Old cases need their own step.
- **test:** Library test: a TikTok '/video/' link whose post is a picture post; expect the pictures in the source. Today: 'created' with one sound file, and 'duplicate' for the '/photo/' link. The library stand-in (packages/library/tests/fixtures/fake-tools/yt-dlp:49, 90, 149) becomes true when a fixture marked as a picture post gives '<id>.m4a', '<id>.image' and details with sound formats only, never an mp4.

### 3. 3. TikTok videos are saved with the song in place of their own sound
- **stands:** True
- **why:** [V] Newest release, a made-up video whose own sound is a 300 Hz tone and whose song is a 1500 Hz tone. Page width 1080: 'Up to 720p' (also what every pasted link gets) saves the song; 1080p, best and ready-made keep the own sound; 'Audio only' saves the song. Page width 576: 720p, 1080p, best and 'Audio only' save the song; ready-made keeps the own sound. No warning, 'created'. [R] The tool marks some TikTok files as soundless and offers the post's music as the only separate sound (yt_dlp/extractor/tiktok.py). No line of the app compares the two.
- **corrected:** It stands, with limits. A video is hit only when the best fitting file is a soundless one; public reports (yt-dlp issue 16622) say 'intermittently'. 'Audio only' is always hit. Nothing is lost when the post is itself the origin of its sound. The repair works [V]: '-f b/bv*+ba', and for 'Audio only' 'b/ba' with '-x', gave the own sound in the four cases I ran again (720p and 'Audio only', both widths). It must apply to TikTok only; YouTube needs the joining.
- **test:** Worker test: for a TikTok address the arguments hold '-f b/bv*+ba' (and 'b/ba' for 'Audio only'); for YouTube they stay as they are. Better a test of the result: a stand-in that reads '-f', offers a joined file, a better soundless file and a song, and writes which sound it took; expect the own sound for all five qualities. Today both stand-ins (packages/library/tests/fixtures/fake-tools/yt-dlp:149 and services/media-worker/tests/fixtures/bin/yt-dlp:48) write one mp4 whatever is asked.

### 4. 4. A video link that carries 'list=' stores the whole list as one source, under another video's title
- **stands:** True
- **why:** [V] Newest release. Asked for video B with 'watch?v=B&list=...': 4 videos and 4 pictures in ONE source, under A's title and A's id, 'created'. The same link again gives a second source, 'Refresh existing' a third. [R] platforms.ts:172-174 keeps 'list=' and calls the link one video. link-capture.ts:398 hands that address on. download.py:406-450 has no '--no-playlist'. The first details file in the alphabet names the source (link-capture.ts:555). [R] The duplicate check looks for B, but the source is stored under A. [R] The tool takes the whole list unless told otherwise (yt_dlp/extractor/youtube/_tab.py:2328-2330).
- **corrected:** It stands. '--no-playlist' repairs it: 3 files, only B [V]. The same option repairs no. 28 and the Instagram story in the extras, and it leaves a reel with several parts whole [V]. It must not be sent when a channel or a playlist is listed.
- **test:** Worker test: a job for one post holds '--no-playlist', a listing job does not. Library test: 'watch?v=B&list=...' gives one video under B's title, and the second time 'duplicate'. The library stand-in (packages/library/tests/fixtures/fake-tools/yt-dlp:135-157) becomes true when, for an address with 'list=' and without '--no-playlist', it writes every video of a small made-up list.

### 5. 5. A live stream: the job runs until the stream ends, then keeps only the last seconds
- **stands:** True
- **why:** [V] Newest release, a made-up stream of 14 seconds with chat: the job lasted 22.5 seconds, first the chat until the stream's end, then a video of 5.0 seconds, exit 0, no warning, progress 99 % from the start. [R] The worker has no time limit and runs two jobs at most. Captures of one platform never run side by side. [R] A pasted link has no Stop: there is no such route in apps/library-service/src/routes/capture.ts. Only the lock of an encrypted project, or closing or moving the library, ends it.
- **corrected:** It stands. The title is right for streams with a chat. Without a chat the video holds everything since the capture began (15.0 seconds of 14 to 15 in my run) [V], but the job still blocks until the end. '--match-filters !is_live' ends at once with exit 0 and no file [V]. The app would then say 'The downloader finished but saved no media or platform data for this link.' That does not give the reason, so the worker should know this case; the sentence is the owner's (FR-1037 point 1). With this filter past streams are still saved, without their chat [V].
- **test:** Worker test with a time limit: a stand-in mode 'live' that never ends unless '--match-filters' holds '!is_live'; expect the job to end at once with a code of its own. Today it never ends. No stand-in knows a live stream; services/media-worker/tests/fixtures/bin/yt-dlp:35-40 has only 'hang', for ending a job.

### 6. 6. Details only: a video with the author's captions becomes an empty source that is never mended
- **stands:** True
- **why:** [V] Newest release, a channel with 'Metadata only' and a video with the author's captions whose translations are refused: a source with empty title, no creator, no date and one caption file, 'incomplete'. The next run does nothing, because the post counts as known. A pasted link answers 'duplicate'. [R] Captions come before the details file, and download.py:626-642 keeps the job when any file or any details are there.
- **corrected:** It stands, and is worse than told. 'Refresh existing' first fails with RATE_LIMITED. When the platform answers again it says 'refreshed' but only adds a details file (link-capture.ts:412-424); title, creator, date and 'incomplete' stay as they were [V]. One limit: only whole channels and profiles offer 'Metadata only', so it is met only after FR-1006 is repaired. A pasted link cannot make it. The repair is enough: no captions in details-only jobs, and such a job counts only when a details file came. No word changes.
- **test:** Worker test: a 'metadataOnly' job whose captions are refused before the details file ends 'failed', not as a partial result. Library test: no source without a title comes of it. The stand-in becomes true when '--skip-download' no longer ends it before captions and thumbnail (packages/library/tests/fixtures/fake-tools/yt-dlp:146-147) and when the caption comes first.

### 7. 7. A video tool that is present but cannot start gives a silent video that is called 'created'
- **stands:** True
- **why:** [V] Newest release with an ffmpeg that is there but cannot start: exit 0, only 'WARNING: You have requested merging of multiple formats but ffmpeg is not installed. The formats won't be merged'. The app says 'created' and stores a video without sound and a separate m4a. The same link again: 'duplicate'. [R] download.py:586 only looks whether the file exists, and nothing is looked at when the exit code is 0.
- **corrected:** It stands. Besides a damaged own copy, a system copy (Homebrew) whose libraries were renewed is a likely cause [I]; the app takes the system's copy when it has none of its own (tools.py, 'which'). A simpler repair than reading warnings [V]: '--abort-on-error'. Then the tool stops before the download, exit 1: 'ERROR: You have requested merging of multiple formats but ffmpeg is not installed. Aborting due to --abort-on-error'. The pattern in download.py:86 must also know 'ffmpeg is not installed' (today this text becomes EXTRACTOR_ERROR). With a good ffmpeg nothing changes. It excludes '--ignore-errors', so captions go into the second step of no. 1. A person without any ffmpeg meets something similar; see the extras.
- **test:** Worker test: a stand-in that writes '<id>.f136.mp4' and '<id>.f140.m4a', prints that warning and ends with 0, unless '--abort-on-error' is given (then the error line, exit 1, no files). Expect 'failed', TOOL_NOT_INSTALLED, tool 'ffmpeg'. Today: 'done'. The present test (services/media-worker/tests/test_download.py:392-396, 412-413) knows only the sound conversion.

### 8. 8. Chrome, Edge, Brave on a Mac: password store refused, the capture runs signed out but is recorded as signed in
- **stands:** True
- **why:** [V] Newest release on a pretend Mac (the real cookie code, a made-up home, a password program that refuses): exit 0, 'created', and the record says access 'signed-in-session' although nobody was signed in. An age-limited video then answers 'This post needs a signed-in session. Try again with 'Use my browser session'.' to a person who did just that. [R] link-capture.ts:633 writes what was asked for, not what worked. [R] The tool only warns (yt_dlp/cookies.py:508-516, 995-1006), and its question to the password store has no time limit.
- **corrected:** It stands. The two password warnings are not enough to make the record true. Two more cases give the same untrue record, one of them without any warning; see the extras. FR-822 covers a part of the waiting. The record is listed as FR-1032, telling the person as FR-1037 point 5.
- **test:** Worker test: a stand-in that prints the warnings 'find-generic-password failed' and 'cannot decrypt v10 cookies: no key found' and ends with 0; expect a mark 'sign-in not read' in the result. Library test: the access is then not 'signed-in-session'. Today it is. No stand-in prints a warning or looks at '--cookies-from-browser' (packages/library/tests/fixtures/fake-tools/yt-dlp).

### 9. 9. Safari closed to the app, or the chosen browser not installed: the app advises an update of the tools
- **stands:** True
- **why:** [V] Newest release: 'could not find chrome cookies database in ...' (the chosen browser is not there) and '[Errno 1] Operation not permitted' for Safari's cookie file both become EXTRACTOR_ERROR: 'The platform may have changed; updating the capture tools may help.' [R] No pattern in download.py:85-104 knows them.
- **corrected:** It stands. The first text is the tool's own. The text for Safari is made up after the system's usual refusal; I found no public copy of just this line, only general advice that reading Safari's cookies needs 'Full Disk Access'. It should be seen once on a real Mac.
- **test:** Add both texts to services/media-worker/tests/fixtures/download-error-cases.json with a code of their own. Today both give EXTRACTOR_ERROR. The sentence for that code is the owner's.

### 10. 10. Instagram reels: the account number is stored as the person's handle and marked 'verified'
- **stands:** True
- **why:** [V] Newest release, a made-up reel: the source's creator has the handle '2815873', 'verified'. [R] The tool gives the account's number as 'uploader_id', the name of the account as 'channel' and the full name as 'uploader' (yt_dlp/extractor/instagram.py:195-197). [R] snapshot.ts:207 takes 'uploader_id' as the handle.
- **corrected:** It stands. For Instagram take 'channel' as the handle and keep the number as the account's id. YouTube and TikTok are read rightly [V].
- **test:** Library test with a reel's details as the real tool writes them ('uploader_id': '2815873', 'channel': 'river.person', 'uploader': 'River Person'); expect the handle 'river.person'. Today '2815873'. There is no reel among the fixtures of this tool (packages/library/tests/fixtures/capture); add one of this form.

### 11. 11. Instagram share links are taken for something else and fail
- **stands:** True
- **why:** [V] Newest release. 'instagram.com/share/reel/<code>' is cut to '/reel/<code>', a post that does not exist: LOGIN_REQUIRED with half a sentence of the platform. 'instagram.com/share/p/<code>' becomes a post for the picture tool. [R] platforms.ts:200 takes any first part before '/p/' or '/reel/' for a handle, also 'share'.
- **corrected:** It stands, with one exception: '/share/<code>' without 'p' or 'reel' is 'unknown' and reaches the tool unchanged. Repair as proposed: 'share' is not a handle, and the address goes on as it is. Both tools follow such links by themselves [R] (yt_dlp/extractor/instagram.py:278, gallery_dl/extractor/instagram.py:574-586). For '/share/p/' the picture tool is the right one.
- **test:** In platforms.test.ts: '/share/reel/<code>', '/share/p/<code>' and '/share/<code>' have no post id and keep their address. Today the first two get the share code as the post's id. Library test: a stand-in that answers a share address with a post of another id; expect that id in the source.

### 12. 12. Dates of YouTube comments are estimates, shown as exact to the minute
- **stands:** True
- **why:** [V] Newest release: 320 made-up comments, all '2 years ago' in the platform's words, are all stored as 2024-12-25 00:00 UTC. [R] The tool computes the time from the words and keeps the words in '_time_text' (yt_dlp/extractor/youtube/_video.py:2404-2411, with the makers' own note that it is an estimate). [R] comment-original.ts:49-50 reads only 'timestamp', and SavedComments.tsx:102 shows hour and minute.
- **corrected:** It stands. Only whole channels ask for comments, so it is met once FR-1006 is repaired. The stored day is simply the day of the capture minus two years, so the same comment gets another date at a later capture [I]. What to show is the owner's (FR-1037 point 3).
- **test:** Library test: a comment with 'timestamp' and '_time_text': '2 years ago' is not stored with an exact time. Today it is. The library stand-in (packages/library/tests/fixtures/fake-tools/yt-dlp:81-87) becomes true when its YouTube comments carry '_time_text' and a rounded 'timestamp'.

### 13. 13. YouTube comments without any limit
- **stands:** True
- **why:** [V] Newest release: 200 threads with 120 replies need 51 requests and 115.5 seconds of prescribed pauses, all before the video starts. [R] The tool has no limit by default (yt_dlp/extractor/youtube/_video.py:2445 onwards), and download.py:428 sets none. [I] 10,000 comments take more than an hour.
- **corrected:** It stands. Only whole channels ask for comments, so it is met once FR-1006 is repaired. It is worse than told: one refusal in the middle throws away all comments read so far and the video; see the extras. A maximum exists ('--extractor-args youtube:max_comments=N'); the number is the owner's (FR-1037 point 2).
- **test:** Worker test: a job with 'includeComments' either names a maximum or fetches the video first. Today neither. The stand-ins (packages/library/tests/fixtures/fake-tools/yt-dlp:81-87 and services/media-worker/tests/fixtures/bin/yt-dlp:42-43) give two comments or one at once; true would be one request per page, with a switch that refuses the n-th page.

### 14. 14. Members-only, premiere, coming stream, paid, protected: the app says 'updating the capture tools may help'
- **stands:** True
- **why:** [V] Newest release, the tool's real lines with made-up answers. Members only, 'Premieres in 3 hours', 'This live event will begin in 2 days.', 'This live stream recording is not available.', 'This video requires payment to watch.', 'This video is not available' and 'Requested format is not available' all become EXTRACTOR_ERROR: 'The platform may have changed; updating the capture tools may help.' [R] download.py:85-104 has no pattern for them, and line 166 holds back the platform's words for this code.
- **corrected:** It stands. One warning for the repair. If the words are shown for every EXTRACTOR_ERROR, guesses of the tool are shown as the platform's words. TikTok's answer 10204 becomes 'Your IP address is blocked from accessing this post' in this tool (yt_dlp/extractor/tiktok.py:1013-1014), but the app's picture tool reads the same answer as 'Requested post not available' (gallery_dl/extractor/tiktok.py:484-485) [R]. So a post that is simply gone could be told as a block of the person's address. The sentences for members, premieres and coming streams are the owner's (FR-1037 point 10).
- **test:** Put these lines into services/media-worker/tests/fixtures/download-error-cases.json, each with its code and with the words that may be shown. Today all give EXTRACTOR_ERROR without words. The library stand-in (packages/library/tests/fixtures/fake-tools/yt-dlp:23-31, 63-73) should read its lines from the same file.

### 15. 15. A connection cut in the middle of a file is not recognised as a lost connection
- **stands:** True
- **why:** [V] The unchanged newest release against a made-up server that cuts the line: 'ERROR: ' + carriage return + '[download] Got error: 0 bytes read, 1081120 more expected. Giving up after 3 retries', and also 'Connection broken: ConnectionResetError'. Both become EXTRACTOR_ERROR. [R] yt_dlp/downloader/common.py:416 writes the carriage return; download.py:141-143 cuts the line there and finds nothing behind 'ERROR'. [R] A channel waits only for a lost connection or a limit (profile-capture.ts:833, 975).
- **corrected:** It stands. 'Network is down' and 'UNEXPECTED_EOF_WHILE_READING' belong on the list too [I]. Not every broken connection is misread: a name that cannot be looked up and a refused proxy are recognised [V, the colleague's runs].
- **test:** Put the true texts, with the carriage return, into services/media-worker/tests/fixtures/download-error-cases.json (lines 58-69 hold kinder, made-up ones); expect NETWORK_LOST. Today EXTRACTOR_ERROR.

### 16. 16. A link to search results, a feed, a hashtag or the home page becomes one source of many people's videos
- **stands:** True
- **why:** [V] Newest release: a page of search results with three videos of three people becomes one source under 'Result A', 'created'. [R] link-capture.ts:766 refuses only other sites. Links of kind 'unknown' go to the tool unchanged, and the tool takes such pages as lists.
- **corrected:** It stands. TikTok's tag and music pages and Instagram's story pages belong to it. Short links, share links and '/clip/' links are 'unknown' too and must still pass. '--no-playlist' does not help here; it only chooses between a video and its list [R, the tool's documentation].
- **test:** Library test: 'https://www.youtube.com/results?search_query=x', '/feed/trending', '/hashtag/x' and '/' answer UNSUPPORTED_URL without starting the tool. Today the tool starts. The library stand-in (packages/library/tests/fixtures/fake-tools/yt-dlp:141-144) hides it by answering 'Unsupported URL' itself; it becomes true when it writes several videos for such an address.

### 17. 17. A TikTok short link to a picture post fails, although the long link works
- **stands:** True
- **why:** [V] Newest release: a 'vm.tiktok.com' link that leads to '/photo/' ends with 'ERROR: Unsupported URL: .../photo/...', EXTRACTOR_ERROR. [R] The app always gives short links to the video tool (platforms.ts:213-217, link-capture.ts:216-220). The long '/photo/' link goes to the picture tool.
- **corrected:** It stands. A short link to a profile would be followed to the whole profile and stored as one source [R]; the repair should refuse that. Either follow the short link once before the tool is chosen, or take the '/photo/' address out of the tool's error line.
- **test:** Library test: the stand-in answers the short link with that error line; expect a second job for the picture tool with the '/photo/' address. Today 'failed'. In packages/library/tests/fixtures/fake-tools/yt-dlp:140 a short link is always answered with a video.

### 18. 18. An Instagram reel link whose post holds two videos: wrong post id, and the same link is stored twice
- **stands:** True
- **why:** [V] Newest release: a '/reel/' link whose post has two parts. When a part's code sorts before the post's, its details file is read first (link-capture.ts:555): the source gets the part's id and 'needs-review', and the same link again makes a second source. When the parts sort after it, the id is right and the second try is 'duplicate'.
- **corrected:** It stands, but it is rare. '/p/' links never reach this tool. 'Usually a little smaller' was run by neither of us; the tool's own test data support it [R]. Repair as proposed: take the details file with the asked id, or the one with '_type: playlist'. The common cause with nos. 4 and 20 and the long reel link in the extras: the app looks for the asked id but stores the returned one.
- **test:** Library test: a stand-in that writes 'CDUMkliABpZ.info.json' and 'CDUMkliABpa.info.json' ('_type': 'playlist') for '/reel/CDUMkliABpa/'; expect the id 'CDUMkliABpa' and 'duplicate' the second time. Today a second source. No stand-in answers one link with several parts through this tool.

### 19. 19. Asked for 1080p, got 360p, and nothing says so
- **stands:** True
- **why:** [V] Newest release: the larger files come without an address, so the small joined file is saved (640x360), exit 0, 'created', with 'requestedQuality': '1080p'. The tool only warns. [R] link-capture.ts:597 stores the asked quality, and nothing compares it with what came.
- **corrected:** It stands. A pasted link hints at even less: it sends no quality, so no asked quality is stored at all. The real size stands in the details file. How often YouTube does this is not known. FR-1030 covers the record, FR-1037 point 4 the word to the person.
- **test:** Library test: details with 'height': 360 while 1080p was asked; expect the real height stored beside 'requestedQuality'. Today only the asked one. The stand-in becomes true when its details name a height that can differ from the asked one.

### 20. 20. A paid film: the trailer is saved as if it were the film
- **stands:** True
- **why:** [V] Newest release: the paid video 'AAAAAAAAAAA' with the trailer 'TTTTTTTTTTT' gives exit 0 and 'created', with title, id and video of the trailer. [R] The tool goes to the trailer without a word (yt_dlp/extractor/youtube/_video.py:4098-4104 in the newest release).
- **corrected:** It stands. The same link again makes a second source, because the app looks for the film's id but stored the trailer's [V]. In a channel it is saved once and not again [V]. 'Needs review' is the right small repair when another id comes back than was asked.
- **test:** Library test: the stand-in answers a video link with details of another id; expect 'needs-review', and 'duplicate' the second time. Today 'created' twice. No stand-in can answer with another id (packages/library/tests/fixtures/fake-tools/yt-dlp:135-145 picks the fixture by the asked id).

### 21. 21. The disk gets full while picture and sound are joined: the app blames the platform
- **stands:** True
- **why:** [V] Newest release on small in-memory disks with small test files. With 200 to 320 KB the download fits and the joining does not: 'ERROR: Postprocessing: Conversion failed!', EXTRACTOR_ERROR. With 150 KB the download itself fails: 'No space left on device', DISK_FULL, which is right.
- **corrected:** It stands. 'Conversion failed!' has other causes too, so the free space must be looked at, as proposed. A disk that is nearly full before the tool even starts is misread as well; see the extras.
- **test:** Worker test: the line 'ERROR: Postprocessing: Conversion failed!' with almost no free space gives DISK_FULL, with enough space EXTRACTOR_ERROR. Today always EXTRACTOR_ERROR. services/media-worker/tests/fixtures/download-error-cases.json:47-51 holds a made-up text; put the real one there.

### 22. 22. 'This post could not be found' for a robot check and for a copyright block; half a sentence for Instagram
- **stands:** True
- **why:** [V] Newest release: 'Video unavailable. YouTube is requiring a captcha challenge before playback' and '... who has blocked it in your country on copyright grounds' both become NOT_FOUND_OR_REMOVED: 'This post could not be found. It may have been removed, or the link may be wrong.' [V] For Instagram's empty answer the shown words end with '... If it is not, then'.
- **corrected:** It stands. The platform's own words stand beside the sentence, so a person can see the contradiction. For channels the code matters more: at a robot check the run should wait, but it goes on to the next video [R].
- **test:** Both texts in services/media-worker/tests/fixtures/download-error-cases.json: the robot check with the sign-in or limit code, the copyright text with GEO_BLOCKED. A test for platform_reason: the shown words end at the end of a sentence. Today NOT_FOUND_OR_REMOVED and half a sentence.

### 23. 23. TikTok videos lose their thumbnail
- **stands:** True
- **why:** [V] Newest release: '<id>.image' is written but not stored, and the source has no thumbnail. [R] link-capture.ts:210 does not know this ending, and line 592 drops such files without a word.
- **corrected:** It stands. Look at the first bytes and store the picture with its true ending. Listed as FR-1027 (4).
- **test:** Library test: '<id>.image' beside a TikTok video; expect a thumbnail. Today none. The library stand-in (packages/library/tests/fixtures/fake-tools/yt-dlp:156) writes '<id>.webp' for every platform; for TikTok '<id>.image' is true.

### 24. 24. A past stream: the whole chat with the viewers' names is fetched unasked
- **stands:** True
- **why:** [V] Newest release: 400 pages of chat, a file of 5.7 MB with names and account numbers in the work folder, all before the video. It is not stored, and the work folder is empty afterwards. The first progress the app sees is 99 %. [R] 'all' includes 'live_chat'.
- **corrected:** It stands. The arguments of no. 1 repair it: no chat page is asked for and the video is saved [V].
- **test:** Worker test: the arguments never let 'live_chat' through. The worker's stand-in (services/media-worker/tests/fixtures/bin/yt-dlp) becomes true when it writes '<id>.live_chat.json' before everything else for a past stream and '--sub-langs all'.

### 25. 25. Details only: the thumbnail is stored as the post's main picture
- **stands:** True
- **why:** [V] Newest release, a channel with 'Metadata only': the picture is stored as 'original/image', not as a thumbnail. [R] link-capture.ts:591 calls a picture a thumbnail only when a video or sound file is there, and the tool writes the thumbnail also with '--skip-download'.
- **corrected:** It stands. Only whole channels and profiles offer 'Metadata only', so it is met once FR-1006 is repaired. Or do not ask for the thumbnail in details-only jobs.
- **test:** Library test: a details-only job that brings a details file and '<id>.jpg'; expect the kind 'thumbnail'. Today 'image'. The library stand-in (packages/library/tests/fixtures/fake-tools/yt-dlp:147) must write the picture also with '--skip-download'.

### 26. 26. TikTok: the legal status is always 'unknown', while the fixture says 'public'
- **stands:** True
- **why:** [V] Newest release: for TikTok the tool gives no 'availability', and the stored legal status is 'unknown'. [R] link-capture.ts:631 sets 'public' only when the details say 'public'.
- **corrected:** It stands. 'Unknown' is honest; the fixture is what is wrong. Nothing untrue is told to the person.
- **test:** Take 'availability' out of packages/library/tests/fixtures/capture/tiktok-video.info.json and out of the TikTok items of the library stand-in (packages/library/tests/fixtures/fake-tools/yt-dlp:77). Tests that expect 'public' for TikTok then fail and show the difference.

### 27. 27. TikTok comments: the stand-in gives two, the real tool none
- **stands:** True
- **why:** [V] I ran it this time: '--write-comments' on a made-up TikTok video gives exit 0 and no 'comments' in the details, only the number in 'comment_count'. [R] The tool has no code for TikTok's comments.
- **corrected:** It stands and is listed (FR-1015 point 4). It is now run, not only read.
- **test:** Library test: a TikTok profile with 'Include comments'; expect no comments and the existing note 'Comments cannot be saved for this kind of post, so none were saved.' The library stand-in (packages/library/tests/fixtures/fake-tools/yt-dlp:81-87) becomes true when it gives comments for YouTube only and just 'comment_count' for TikTok.

### 28. 28. A YouTube video filmed with several cameras gives several videos
- **stands:** True
- **why:** [V] I ran it this time with the newest release: a made-up video with two cameras gives one source with two videos and two pictures. [R] yt_dlp/extractor/youtube/_video.py:4151-4190 (newest release), 4012-4055 (2026.11.23).
- **corrected:** It stands and is a little worse than told. The list's own details file has the same name as the first video's and replaces it. So the source has no creator and carries the day of the capture as its date ('2026-12-25 Unknown - The match', 'needs-review') [V]. It is rare. '--no-playlist' gives the one video with its own details [V].
- **test:** The test of no. 4 covers it: a job for one post holds '--no-playlist'. If a stand-in is wanted: for an id marked as filmed with several cameras, two videos and a details file with '_type': 'playlist' under the first id, unless '--no-playlist' is given.

### 29. 29. The stand-ins fail in an order that the real tool cannot produce
- **stands:** True
- **why:** [R] Both stand-ins write the video first, then fail with 429, and write caption and thumbnail last (packages/library/tests/fixtures/fake-tools/yt-dlp:149-156, services/media-worker/tests/fixtures/bin/yt-dlp:48-55). [V] The real order for one video, seen in all my runs: comments (when asked), captions, thumbnail, details, picture file, sound file, joining. After that no request follows.
- **corrected:** It stands. It is the reason why nos. 1, 6 and 25 stayed unseen. For one video the case 'the video is there and then a 429 comes' cannot happen; it can happen between the videos of a list.
- **test:** One small test of each stand-in itself: the files appear in the real order, a refused caption leaves no video, and '--skip-download' still gives captions and thumbnail. Today all three fail. Better still, one offline test runs the real tool with made-up answers and compares its files with those of the stand-in.

## extra

### 1. During a capture with 'Use my browser session' the browser's sign-ins lie readable in the library folder
- **ask:** services/media-worker/ao_worker/download.py:429-430 gives '--cookies-from-browser'. services/media-worker/ao_worker/jobs.py:127-143 makes the tool's temp folder '.work-<job id>' next to the output, so inside '<library>/.tmp/worker-<id>/'. packages/ui/src/screens/Capture.tsx:1430 promises: 'The downloader reads your signed-in session from that browser; it is never copied or stored.'
- **real:** [V] Newest release, also its official one-file build, made-up Firefox data, whole app chain. (1) The tool copies the browser's WHOLE cookie file into that folder ('temporary.sqlite', yt_dlp/cookies.py:163, 321, 1112-1117), with the sign-ins of every site, my made-up bank too, for a moment at each capture. Firefox's values are readable text. For Chrome, Edge and Brave the values are encrypted, but the names of the sites are readable [R]. Safari's file is read in place [R]. (2) TikTok: the tool's details file holds the person's whole TikTok sign-in ('sessionid=...') in the field 'cookies' of each video format (yt_dlp/YoutubeDL.py:2694-2728, 2990). It is written before the video and lies in '<library>/.tmp/worker-<id>/out/' until the download has ended and the app has read it. YouTube's details file holds none [V]. The app's picture tool reads the browser's file in place and copies it only when that fails [R] (gallery_dl/cookies.py:946-984).
- **standIn:** packages/library/tests/fixtures/fake-tools/yt-dlp:79 puts a made-up cookie under 'http_headers', where the real tool no longer writes it, and none under the formats' 'cookies'. No stand-in copies a cookie file.
- **person:** After a normal end nothing is left: none of the library's 10 files held the made-up sign-in, and the stored details file is clean [V]. But while the capture runs the sign-ins lie in the library folder, for an encrypted project too. A synced folder or a backup can pick them up [I]. After a crash or a power cut they stay until the library is next opened for writing. A TikTok session is enough to use the account. The sentence on the screen is not true.
- **harm:** private-data
- **how:** ran it
- **repair:** Give the video tool a private temp folder on this computer, outside the library, removed with the job and at the worker's next start. Let it write the details file there too: '-o infojson:<private folder>/%(id)s.%(ext)s' works [V]. Drop 'cookies' and 'http_headers' before the file goes into the library folder. Test: a stand-in that notes its temp folder and writes 'cookies' into the formats; expect the folder outside the library and no 'cookies' in the output. No word has to change, but the tool still makes a short copy, so the owner may want 'never kept' instead of 'never copied'.
- **listed:** no (FR-848 knows that the raw details file lies there, not that it holds the sign-in; the copied cookie file is not listed)

### 2. Of several browser profiles the tool takes the one used last, and the app never says so
- **ask:** services/media-worker/ao_worker/download.py:430 gives only the browser's name. packages/ui/src/screens/Capture.tsx:1419-1430 offers only the names Chrome, Firefox, Safari, Edge, Brave.
- **real:** [V] Newest release with two made-up Firefox profiles: a research account used an hour ago and a private account used a minute ago. The private account's cookies were sent. [R] The tool's own remark: 'if there are multiple browser profiles, take the most recently used one' (yt_dlp/cookies.py:1125-1138). The same rule holds for Chrome, Edge and Brave.
- **standIn:** none
- **person:** A researcher who keeps a research account in a browser profile of its own captures with the private account when that one was open last. The platform sees, and may block, the wrong account. Posts that only the private account may see can be saved. The record does not say which account it was.
- **harm:** private-data
- **how:** ran it
- **repair:** The tool accepts 'firefox:<profile>'. Choosing a profile, or a line such as 'the profile you used last', is new on the screen and needs the owner's word. Nothing smaller helps.
- **listed:** no

### 3. 'Signed in' is recorded also when nobody is signed in to that site, or when the sign-in has expired
- **ask:** packages/library/src/capture/link-capture.ts:633 writes access 'signed-in-session' whenever the browser session was asked for.
- **real:** [V] A Firefox profile with cookies of another site only: no warning at all, exit 0, 'created', 'signed-in-session', although YouTube got only two harmless cookies (PREF and SOCS). [V] An expired Instagram sign-in: only the warning 'The provided Instagram account cookies are no longer valid' (yt_dlp/extractor/instagram.py:450), exit 0, 'created', 'signed-in-session'. [R] YouTube has the same warning (yt_dlp/extractor/youtube/_base.py:868-873).
- **standIn:** none; no stand-in prints a warning
- **person:** The record says that the post was seen signed in, although it was seen as a stranger. In a methods section that is a false statement. For an age-limited post the app asks for the browser session that was just given.
- **harm:** wrong-result
- **how:** ran it
- **repair:** Recognise all four warnings: 'find-generic-password failed', 'cannot decrypt v10 cookies', and both texts with 'no longer valid'. In the silent case only the tool's debug line 'Found YouTube account cookies' (needs '--verbose', yt_dlp/extractor/youtube/_base.py:727) proves a sign-in. Where nothing proves it, record that the browser session was offered, not that somebody was signed in. No sentence changes.
- **listed:** FR-1032 in part (it names only a sign-in that cannot be read)

### 4. One refusal in the middle of the comments throws away all comments read so far, and the video
- **ask:** services/media-worker/ao_worker/download.py:428 '--write-comments' in the same call as the video, without '--ignore-errors'.
- **real:** [V] Newest release: the 30th comment request is refused: exit 1, RATE_LIMITED, no file at all, 62 seconds of pauses lost. [R] The comments are fetched before everything else, and a failure in them ends the video unless '--ignore-errors' is given (yt_dlp/extractor/common.py, extract_comments). [V] With '--ignore-errors': exit 1, but the video and 177 comments are kept.
- **standIn:** packages/library/tests/fixtures/fake-tools/yt-dlp:81-87 gives two comments at once and never refuses one
- **person:** A channel captured with comments waits and then starts the same video from the first comment again. A video with thousands of comments may never be saved, and nothing that was read is kept. Met once FR-1006 is repaired, because only whole channels ask for comments.
- **harm:** data-loss
- **how:** ran it
- **repair:** Fetch the comments in a call of their own after the video, with '--ignore-errors', and keep what came. The existing sentence 'Only part of this post was saved.' fits. No new word.
- **listed:** no (FR-1037 point 2 names only the missing limit)

### 5. TikTok captions: machine translations are stored like the author's, the author's own can be dropped, and a refused one loses the video
- **ask:** services/media-worker/ao_worker/download.py:410 '--sub-langs all'. packages/library/src/capture/link-capture.ts:669-694 stores every caption as 'platform-captions' with its language only.
- **real:** [V] Newest release, a made-up TikTok video with an automatic caption 'eng-US' and two machine translations: all three are fetched and stored alike. [R] The tool takes only address, language and format (yt_dlp/extractor/tiktok.py:376-385) and puts all of them under 'subtitles', as if written by the author. TikTok's own mark (ASR = speech recognition, MT = machine translation) is lost; I know the two marks from public pages about TikTok's data. [V] One caption refused with 403: exit 1, EXTRACTOR_ERROR, nothing of the video is kept. [V] The author's own captions can come as a file '<id>.eng-US.json' (format 'creator_caption', tiktok.py:341-345); the app fetches it and drops it.
- **standIn:** packages/library/tests/fixtures/fake-tools/yt-dlp:155 and services/media-worker/tests/fixtures/bin/yt-dlp:54 write one English caption for every platform
- **person:** Machine translations lie in the source and nothing says that a machine made them. The author's own captions can be missing without a word. A refused translation costs the whole video.
- **harm:** wrong-result
- **how:** ran it
- **repair:** Leaving out '--write-auto-subs' (FR-1025) does not help here. With the two steps of no. 1 a refusal is harmless [V]. Who made a TikTok caption cannot be learnt from the tool: store it as 'author or machine: not known', or leave TikTok's captions out. That is a choice for the owner, because R1168 wants no machine translations. The author's json form must be turned into text by the app.
- **listed:** no

### 6. Without the Video tools a pasted YouTube link can become a silent video and a separate sound, called 'created'
- **ask:** services/media-worker/ao_worker/download.py:432 and 588: a job without a chosen quality (every pasted link) runs without '-f' when ffmpeg is missing. services/media-worker/tests/test_download.py:321-335 pins that. The tools screen promises 'Videos can be downloaded only as ready-made, lower-quality files' (services/media-worker/ao_worker/toolpins.py:296).
- **real:** [V] Newest release, no ffmpeg on the computer, whole app chain. When YouTube offers no joined file the tool saves two files, one with only the picture and one with only the sound, exit 0. When the small joined file is offered, that one is saved (640x360). [R] The tool's choice without ffmpeg is 'best/bestvideo+bestaudio' (yt_dlp/YoutubeDL.py:2325-2347).
- **standIn:** packages/library/tests/fixtures/fake-tools/yt-dlp:149 and services/media-worker/tests/fixtures/bin/yt-dlp:48 write one whole mp4 whatever is missing
- **person:** On a new Mac without the Video tools the link is 'created', the video plays without sound, and the sound lies beside it as a second recording. After the tools are installed the same link answers 'duplicate'. How often YouTube offers no joined file today is not known to me.
- **harm:** wrong-result
- **how:** ran it
- **repair:** Without ffmpeg ask '-f b', the ready-made file that the screen promises. When none is offered the tool ends with 'Requested format is not available' [V]. Answer that with the existing sentence 'A tool this needs is not installed on this computer, so nothing was saved. Install it from the Optional tools screen, then try again.' No new word; the pinned test changes.
- **listed:** no

### 7. A private reel's long link makes a new source at every capture
- **ask:** packages/core/src/capture/platforms.ts:202 takes the whole code of the link as the post's id. packages/library/src/capture/link-capture.ts:531-532 and 565 look for that id.
- **real:** [V] Newest release, signed in with made-up answers: the link of a private reel has 28 more characters. The tool gives back the short code [R] (yt_dlp/extractor/instagram.py:37-41). The app stores the short one and looks for the long one: 'created' three times, also with 'Refresh existing', and the ids are marked 'verified'.
- **standIn:** none
- **person:** The same reel stands in the library two or three times. Notes and codes are split among the copies.
- **harm:** wrong-result
- **how:** ran it
- **repair:** After the download look for the returned id as well. This also mends the second source of nos. 18 and 20. Or cut the long code to the short one for the id only and keep the address. No word changes.
- **listed:** no

### 8. A link to one Instagram story saves all video stories of that person as one source
- **ask:** packages/core/src/capture/platforms.ts:194-212 calls 'stories/<name>/<id>' 'unknown', so the video tool gets it. services/media-worker/ao_worker/download.py:406-450 has no '--no-playlist'.
- **real:** [V] Newest release, signed in with made-up answers: of four stories (three videos, one picture) the three videos and their pictures come in one source, title 'Story by river.person', no creator, 'needs-review'. The picture story is left out without a word. [V] With '--no-playlist' only the asked one comes (yt_dlp/extractor/instagram.py:766). A picture story then gives exit 0 and no file.
- **standIn:** none
- **person:** A researcher who wants one story gets the person's other stories too, under a title that names none of them. A picture story ends with 'The downloader finished but saved no media or platform data for this link.'
- **harm:** wrong-result
- **how:** ran it
- **repair:** '--no-playlist' for single posts, as in no. 4. Give picture stories to the picture tool. No word changes.
- **listed:** no (same cause as FR-1026, which does not name stories)

### 9. A premiere or a past stream can get the day it was put in, not the day it was shown
- **ask:** packages/library/src/capture/snapshot.ts reads 'timestamp', then 'upload_date'. It never reads 'release_timestamp' or 'release_date'.
- **real:** [V] Newest release, a made-up premiere put in on 1 March and shown on 5 March: the details hold both days, and the app stores 2026-03-01, 'verified'. [R] The tool's own remark: 'The upload date for scheduled, live and past live streams / premieres in microformats may be different from the stream date.' [R] In its public pull request 2223 the makers saw a stream shown in 2012 that carried 2015, and a planned one put in six days before. They also saw that YouTube often sets the right day soon after the end, so the two days do not always differ.
- **standIn:** none; no fixture has a release date
- **person:** The date of the source, of its folder and of a citation can be wrong by days, in old cases by years, and is marked as checked.
- **harm:** wrong-result
- **how:** ran it
- **repair:** When the details hold 'release_timestamp' and the video is a past stream or a premiere, use it as the date and keep the other one in the details. No word changes.
- **listed:** no

### 10. The tool unpacks about 75 MB into the library folder at every capture, and a nearly full disk is then told as a fault of the platform
- **ask:** services/media-worker/ao_worker/download.py:353-356 starts the tool once for its version and once for the job. services/media-worker/ao_worker/jobs.py:127-156 gives the job's start a temp folder inside the library.
- **real:** The app installs the official one-file build. It unpacks itself at every start: the Linux build 87 MB in 147 files [V, measured], the Mac build 74.6 MB in 128 files [V, read from its list of contents, not run]. In the job this lies under '<library>/.tmp/.../_MEI...' [V]. [V] With 60 MB free: '[PYI-...:ERROR] Failed to extract ...: decompression resulted in return code -1!', exit 255. On a disk that lets no program run: 'failed to map segment from shared object', exit 127. Both become EXTRACTOR_ERROR.
- **standIn:** both stand-ins are small scripts that unpack nothing
- **person:** With a nearly full disk the app says 'The platform may have changed; updating the capture tools may help.' A channel of 500 videos writes about 37 GB of program files into the library folder. That is slow on an outside disk and busy work for a synced folder.
- **harm:** small
- **how:** ran it
- **repair:** The private temp folder outside the library from the first extra repairs both. Also read 'Failed to extract' as a full disk when little space is free. No word changes.
- **listed:** no

### 11. An author's second caption track loses its language and its name
- **ask:** packages/library/src/capture/link-capture.ts:223-227 reads the language from the file name and allows at most 8 characters per part.
- **real:** [R] For a track with a name of its own the tool makes the code from YouTube's track number, for example 'en-eEY6OEpapPo' (yt_dlp/extractor/youtube/_video.py:4371-4373). [V] Newest release: a second English track is stored as 'und', language unknown, and its name ('Commentary') is stored nowhere.
- **standIn:** packages/library/tests/fixtures/fake-tools/yt-dlp:155 writes only '<id>.en.vtt'
- **person:** Two English tracks lie in the source, one as English and one without a language. Nothing says which is which.
- **harm:** small
- **how:** ran it
- **repair:** Take the first part as the language when the rest is no known region or script, and keep the track's name from the details file. No word changes.
- **listed:** no

### 12. A YouTube video of several channels together names only the first as creator
- **ask:** packages/library/src/capture/snapshot.ts reads 'channel' and 'uploader', never the list 'creators'.
- **real:** [R] The newest release gives 'channel' = the first of the channels and 'creators' = all of them (yt_dlp/extractor/youtube/_video.py, about 4641-4653). 'creators' is also filled from the artists of music videos, so it cannot be taken blindly.
- **standIn:** none
- **person:** The other makers of a joint video are missing from the source and from a citation. They stand only in the stored details file.
- **harm:** small
- **how:** read it in the real source
- **repair:** When 'creators' has several names and the first is the channel's name, store the others as creators too. No word changes.
- **listed:** no
