# Instagram stories, and comments on Instagram picture posts — two short designs

3 December 2026. A DESIGN FOR THE OWNER TO READ, as Ruling R828 (4)(b) and (c) asks; checked by the coordinator (Ruling R890: the tool's source was read again for the viewer question). Nothing is built, and nothing will be before you have read it and answered its questions. Its sentences and questions are also on the checks page. Each addition sits behind its own switch, off by default. **Before (b) is built, the hands-on check B-H1 below must be done on your Mac.**

Words used: a **tool** is a free program the app already downloads and runs on its own, outside the app (yt-dlp, gallery-dl). **Signed-in session** means the tool borrows your browser's Instagram sign-in for that one capture; the app never stores it. **Project rules** are the Governance screen: what a project allows, every change recorded in the audit log.

---

## What the app does with Instagram today (what I read)

Code read in `.claude/worktrees/p2s2-join` (paths below are inside it). Third-party source read in my scratch folder, from the package registry: gallery-dl 1.32.19 (the version the app pins), yt-dlp 2026.11.23 (the latest; the app uses the latest), instaloader 4.16.1 and instagrapi 3.2.24 (for comparison only). Nothing was installed or run against Instagram.

- **Which tool takes what.** Picture posts, several-picture posts and story highlights go to gallery-dl; reels and videos go to yt-dlp (`packages/library/src/capture/link-capture.ts:212-216`). A whole profile is listed with gallery-dl (`profile-capture.ts:432`) and each post then goes the same way.
- **Licences.** gallery-dl is GPL-2.0-only and is downloaded on first use and run as its own program, so it does not join the app's code (`services/media-worker/ao_worker/toolpins.py:209-215, 247-250`; `pyproject.toml` comment). yt-dlp is public domain (the Unlicense; its `LICENSE`). Both fit AGPL-3.0-or-later as separate programs.
- **Sign-in.** Both tools are given `--cookies-from-browser <browser>` (`services/media-worker/ao_worker/download.py:429-430, 473-474`): the tool reads your browser's sign-in for that run. A project must first accept a one-time warning (`link-capture.ts:715, 738`; the words are in `packages/core/src/capture/acknowledgement.ts:6-7`: "…Platforms may restrict or suspend accounts they detect using automated tools…"). The browser extension is the fallback: it saves a picture and the HTML of the page you are looking at (`packages/library/src/capture/browser-capture.ts:1-11`). Both designs below use the same sign-in; there is no second one.
- **Pacing today.** yt-dlp waits 2 s between requests and 3–8 s between downloads (`download.py:412`); gallery-dl waits 3–8 s between downloads (`download.py:459`) and, by its own default for Instagram, 6–12 s between requests (gallery-dl `extractor/instagram.py:42`; its `docs/gallery-dl.conf:533`). A profile run that Instagram slows down waits 60, 120, 240 s, then pauses (`profile-capture.ts:9-10`).
- **Why picture-post comments are refused.** Comments exist only as an option of a profile capture (`profile-capture.ts:107-108`; the Capture screen's "Include comments", `packages/ui/src/screens/Capture.tsx:1346-1349`). The worker asks yt-dlp for them (`--write-comments`, `download.py:427-428`) and gallery-dl has no comments at all (no comment code in gallery-dl's `instagram.py`), so a gallery-dl job is marked "unsupported" (`download.py:12-15, 618-624`) and the app adds the sentence "Comments cannot be saved for this kind of post, so none were saved." (`link-capture.ts:228, 628`).
- **What is stored per post.** The picture or video files (originals), a thumbnail for videos, `snapshot.platform-metadata.json` (the tool's details, cleaned of local paths and secret parameters), and for comments `comments-N.platform-comments.json`, a separate original (`link-capture.ts:556-585`). Comments are a list in yt-dlp's shape: `id`, `text`, `author`, `author_id`, `author_thumbnail` (profile-picture address), `like_count`, `timestamp` (yt-dlp `extractor/instagram.py:230-245`). Stage 2 reads exactly this shape (`docs/superpowers/plans/2026-12-03-saved-pages-searchable.md:245-256`).
- **The rules today.** Comments always need a legal basis and permission to store identifiable data, checked before anything is downloaded (`profile-capture.ts:458-461`). Using a signed-in session records the source's access as "signed-in-session" and its legal status as "unknown" (`link-capture.ts:595-598`). Nothing in the rules knows whether an account is private, or who the commenters are. A capture is allowed or refused by method, protocol dates and approved platforms (`packages/core/src/governance/engine.ts:195-224`).
- **A finding for today's video comments.** yt-dlp asks Instagram for ONE page of comments and does not ask for more (`extractor/instagram.py:230-233`: one request, no "next page"); signed out it takes the few comments that come with the post (`:532-546`). So the comments saved today for reels and videos are already only the first part, and top-level only (no replies). The screen does not say so.
- **Stories today.** A link to one person's current stories (`instagram.com/stories/<name>/`) is not recognised: `stories` is treated as a reserved word and only highlights are (`packages/core/src/capture/platforms.ts:58, 204-206`).

---

## (b) Instagram's 24-hour stories

### The viewer question — the answer so far

**What the tool asks of Instagram for a story (gallery-dl 1.32.19, `gallery_dl/extractor/instagram.py`).** For `instagram.com/stories/<name>/` (`:737-783`):
1. the profile's web page, read as text to find the account number (`user_by_web`, `:1003-1019`, through `_webpage`, `:1182-1194`); the page's script files from Instagram's file server, to learn the names of its queries (`:1147-1180`; kept for a day);
2. one query for the profile's details, `PolarisProfilePageContentQuery`, to `/api/graphql` (`user_by_id`, `:982-1001`; `_call_graphql`, `:1275-1296`);
3. one query for the stories, `PolarisStoriesV3ReelPageGalleryQuery`, to `/graphql/query`, repeated only if there is a next page (`reels_media`, `:931-941`; `_pagination_graphql`, `:1345-1400`);
4. the picture and video files themselves, from Instagram's file servers (`items`, `:77-163`).

**None of these is a "seen" request.** All three queries the tool can name are reading queries (the list at `:19-28`); the word "seen" appears only as a date the tool reads from the answer (`:244, 256-257, 268, 316`), never as something it sends. Marking a story as seen is a separate, deliberate request: a library that does it on purpose, instagrapi, has a function for it that sends `POST /v2/media/seen/` (instagrapi `mixins/media.py:1522-1555`, called by `story_seen`, `mixins/story.py:442-459`). yt-dlp's story reader is the same in this respect: it reads the story page and `/api/v1/feed/reels_media/` only (yt-dlp `extractor/instagram.py:721-767`).

**What the documentation says.** gallery-dl's documentation says nothing about viewers either way (`docs/configuration.rst` on stories: only `include` and `stories.split`). Instaloader's says of its own story function: "Does not mark stories as seen." (instaloader `instaloader.py:806-808`). That is another tool, but it says that reading stories and marking them seen are different requests.

**What is proved, and what is not.** PROVED by reading: the tool never sends Instagram's "seen" request. NOT proved, and cannot be by reading: whether Instagram's servers put an account on the viewer list just because it asked for the stories. Only Instagram knows that, and it can change it. That is check B-H1.

### 1. What you get
"I add an Instagram profile's current stories to my project, each picture or video as its own source, with when it was posted. I can save them by pasting the stories link, or ask a profile capture or a daily check to take them too. I need my browser's sign-in, and my account has to be able to see them."

### 2. How it works
gallery-dl, already shipped, on the stories link, always with your browser's signed-in session (Instagram shows stories to signed-in accounts only; gallery-dl reads the sign-in from the browser, `instagram.py:216-231`). Each story item is asked for separately with gallery-dl's own `stories.split` option (`:774-781`), so each gets its own id and a story saved twice is found as a duplicate. About four requests per profile, paced as today. A **private account's stories** come only if your account follows it: the tool only warns that the account is private and then gets nothing (`:1021-1037`); it does not get round Instagram. If Instagram refuses or slows down, the run waits and pauses as a profile run does today. The browser extension is NOT offered for stories: looking at a story in your browser does mark you as a viewer.

**Stories and scheduled checks (stage 1).** A story lives 24 hours. A check offers "Also save current stories" only with "every day" (a weekly check would miss most). Even a daily check misses stories that are posted and gone while the app is closed: the app does not run while closed (decided, R826), and a check counts its day from its last attempt (`2026-12-03-scheduled-profile-checks.md:15, 85`). The screen says so (ST6).

### 3. What is stored and shown
Per story item: the picture or video (original), `snapshot.platform-metadata.json` (gallery-dl's details, cleaned as today), in the profile's collection, marked "Story" with its posting time. Same governed, audited change as any capture; sealed in an encrypted project; nothing written in a locked one. Searchable as a post is today (its text and details). Video stories: gallery-dl first tries a form that needs yt-dlp's code and then falls back to the plain video file (`instagram.py:146-154`; its `downloader/ytdl.py:53-64`); the builder must confirm this works in the app's copy, as for highlights today.

### 4. The switch
In the **project rules**, in "How sources may come in from the web", a new item "Instagram stories", off in every project, new and existing. Turning it on loosens the rules, so it asks for a reason and is audited, as "Pasted addresses" does (`2026-12-03-paste-an-address.md:294-323`). The words where it is switched on:
- **ST1** label: "Instagram stories: posts Instagram shows for 24 hours, saved with your browser's sign-in"
- **ST2** risk, under the label: "Stories are meant to disappear after 24 hours; saving one keeps what its author chose not to keep. Instagram shows the person who posts a story a list of the accounts that viewed it. The app does not tell Instagram that you viewed a story, and in a test on {date} the saving account was not on that list. Instagram can change this at any time, so the app cannot promise it."
- **ST3** risk, second paragraph: "Stories of a private account are saved only if your account follows it. Stories shared with a “close friends” list are saved if your account is on it. Both are especially private: your protocol should say whether you may keep them."
- **ST4** reason dialog title: "Turning on Instagram stories for this project"

### 5. Risks
| Risk | What is known | What the design does |
|---|---|---|
| The poster sees your account among the viewers | Proved by reading: no "seen" request is sent. Unknown: whether Instagram counts the reading itself. | Not built until B-H1 passes; ST2 says what is and is not promised; the extension is not offered for stories; B-H1 repeated when gallery-dl's pin changes. |
| Instagram restricts or closes your account | Documented: the project's own warning (acknowledgement.ts:6-7); gallery-dl paces 6–12 s per request by default; instaloader's documentation describes temporary bans after too many requests (`docs/troubleshooting.rst:8-30`). Unknown: Instagram's actual thresholds. | Few requests (about four per profile); today's pacing and pause; no checks more often than daily. |
| Other people's private data (private accounts, close friends, people shown in a story) | Instagram decides what the account sees; the tool does not get round it (`instagram.py:1021-1037`). The rules do not know an account is private. | Legal basis and identifiable storage checked first, as comments are; access recorded as "signed-in-session"; ST3. |
| Instagram's terms forbid automated collection | Not read here (I did not contact Instagram). The app's warning already names the risk. | ST2 and the acknowledgement; your protocol and ethics approval decide. |

### 6. What only you can check (on the Mac)
**B-H1 — does the poster see you? (before anything is built).** You need two accounts: A (the research account, signed in in your browser on the Mac) following B (a test account on your phone).
1. On the phone, as B, post a story (any picture). Do not open Instagram as A anywhere after this.
2. The builder gives you a one-off trial build that saves B's stories with gallery-dl using the browser's sign-in. Save B's stories with it. Check that the picture was saved.
3. Wait 30 minutes. On the phone, as B, open the story and swipe up to see "Viewers".
4. Then, as a control, open B's story in the browser as A, wait 10 minutes and look again.

You should see: after step 3, A is NOT in the viewer list; after step 4, A IS (this proves the list works). Wrong would be: A in the list after step 3 — then (b) is not built as designed (question B4). Write down the date: it goes into ST2.

**B-H2.** A private account that A does not follow: saving its stories gives ST9 and saves nothing. **B-H3.** A video story plays in the app.

### 7. Questions for you
- **B1. Where the switch lives.** (a) In each project's rules, so a protocol must allow it — recommended: it travels with the project, is audited, and a project that did not ask for stories never gets them. (b) In the app's settings on this computer. (c) Both.
- **B2. What one story becomes.** (a) One source per story picture or video, in the profile's collection — recommended: each has its own id and date and can be cited alone. (b) One source per profile per day, with all that day's stories as its files.
- **B3. Stories and the scheduled checks.** (a) "Also save current stories" only with daily checks, the screen saying what is missed — recommended: no new timing, no more requests. (b) Also add "every 12 hours" for stories: fewer missed, twice the requests. (c) Stories only when you press a button.
- **B4. If B-H1 shows that you ARE listed as a viewer.** (a) Do not build (b) — recommended: being seen could expose your research and the people in it. (b) Build it, with ST2 saying plainly that the poster will see your account.

### 8. Not included
Your own "stories tray" (all accounts you follow at once: too many requests, and other people's stories you did not choose); live videos; a story's viewers, likes or replies (Instagram shows them only to the poster); running while the app is closed (later in Phase 2, as decided).

### 9. Size
- T0 trial build for B-H1 (gallery-dl on one stories link, nothing stored) — lighter. **Gate: B-H1 passes.**
- T1 stories links recognised (`/stories/<name>/`, `/stories/<name>/<id>/`) — lighter.
- T2 the switch in the rules, the engine's decision, the Governance screen — **FULL** (policy engine).
- T3 the worker's story job (signed-in only, split) and a test that lists every request the pinned gallery-dl makes for a story against a local fake server and fails on any "seen" request — **FULL** (participant exposure).
- T4 storing story items: one source each, duplicates, sealed, audited — **FULL** (encryption, audit).
- T5 "Also save current stories" in profile capture and daily checks — **FULL** (a run's policy decisions).
- T6 screens and sentences; T7 a browser scenario and the owner's checks — lighter.
About the size of one stage of this phase (eight tasks, four of them with the full process), after B-H1.

---

## (c) Comments on Instagram picture posts

### 1. What you get
"When I capture an Instagram profile with “Include comments”, picture posts get their comments too, not only videos. They are shown with the post and are searchable, like video comments (stage 2). The app tells me how many it saved of how many there are."

### 2. How it works
For a picture post, after gallery-dl has saved the pictures as today, the worker runs **yt-dlp** (already shipped, public domain) once more on the same post, asking only for its details and comments (`--skip-download --write-comments --ignore-no-formats-error`). Read in yt-dlp's source: signed in, this is two requests, the post's details (`/api/v1/media/<id>/info/`, `extractor/instagram.py:438-445`) and one page of comments (`/api/v1/media/<id>/comments/`, `:230-233`); a picture post gives no video, which `--ignore-no-formats-error` turns into a warning instead of a failure (yt-dlp `extractor/common.py:1264-1267`). Signed out, only the few comments that come with the post (`:532-546`). **What comes back:** top-level comments only (no replies), with each commenter's user name, account number and profile-picture address. **How many:** one page, whose size Instagram decides (not written in the tool; unknown here), never more. So there is no "per 100 comments": always one extra request for comments per post, plus one for details, paced as today (2 s between requests). If Instagram refuses, the post is kept without comments (CM7) and the run waits and pauses as for any refusal. This is what the app already does for videos.

Alternatives looked at: **instaloader** (MIT; a separate program) can fetch all comments and replies, one request per page of comments (`/api/v1/media/<id>/comments/` with a "next page" marker, instaloader `structures.py:765-821`) plus one per reply thread longer than its preview; it needs a sign-in (`:833-834`; its docs: "This requires an additional request … for each post", `docs/cli-options.rst:66-70`) and reads the browser with another library, browser_cookie3 (`__main__.py:19, 87-95`). The **browser extension** could read the comments you have opened on screen: no automated requests, but only what is shown and easily broken when Instagram changes its pages.

### 3. What is stored and shown
Exactly today's shape: `comments-N.platform-comments.json`, a separate original of the post, in yt-dlp's shape, so stage 2 shows it with the post and makes it searchable with no second format. Sealed in an encrypted project; commenters' names never indexed and numbered where the project pseudonymises names (stage 2's rules, `saved-pages-searchable.md:21-22`). The count saved and the count Instagram reports (`comment_count`) are recorded, for CM6.

### 4. The switch
In the **project rules**, beside the stories switch: "Comments on Instagram picture posts", off in every project. Loosening asks a reason and is audited. "Include comments" on the Capture screen stays as it is; with the switch off, picture posts are skipped with CM5. The words where it is switched on:
- **CM1** label: "Comments on Instagram picture posts, fetched with your browser's sign-in"
- **CM2** risk, under the label: "Fetching comments is what Instagram limits most strictly. Each picture post with comments means two more requests from your account, and Instagram may slow down, restrict or close an account it believes is automated. Comments are other people's words and names, written without research in mind. Instagram sends only the first part of a post's comments; the app saves that part and says how many it saved."
- **CM3** reason dialog title: "Turning on comments on Instagram picture posts for this project"

### 5. Risks
| Risk | What is known | What the design does |
|---|---|---|
| Your account limited or closed | Documented: the project's warning; instaloader's documentation on temporary bans (`troubleshooting.rst:8-30`). Unknown: Instagram's thresholds for comments. | Two extra requests per picture post, paced as today; only with "Include comments"; CM2. |
| Commenters never agreed to research | The rules already require a legal basis and identifiable storage for comments (`profile-capture.ts:458-461`). | Unchanged; switch off by default; names never indexed; pseudonymised where the project says so (stage 2). |
| An incomplete record read as complete | Proved by reading: one page only (yt-dlp `:230-233`). | CM6 with the two counts; also shown for video comments, which today are silently incomplete. |
| Instagram's terms | Not read here. | As for (b). |

### 6. What only you can check (on the Mac)
**C-H1.** Capture a profile you choose, with "Include comments" and the switch on. Open a picture post with many comments. You should see: comments under the post, and CM6 when the post has more than were saved. Wrong would be: no comments and no sentence. **C-H2.** Switch off: the same capture shows CM5 for picture posts; video comments are saved as before. **C-H3.** After a profile of about 30 posts with comments, Instagram in your browser shows no warning to your account. Wrong would be: a "we limit how often…" notice (tell me: the pacing must change).

### 7. Questions for you
- **C1. Which tool.** (a) yt-dlp, already shipped: the first page of top-level comments, two requests per post — recommended: no new program, fewest requests, the same file shape. (b) instaloader (new, MIT): all comments with replies, many more requests and more risk to your account. (c) The browser extension: what you open on screen only.
- **C2. Where the switch lives.** (a) In each project's rules, like B1 — recommended, for the same reasons. (b) In the app's settings.
- **C3. Profile pictures of commenters.** (a) Remove each commenter's profile-picture address before storing — recommended: it is not needed to read a comment and it is more personal data. (b) Keep it as yt-dlp gives it.
- **C4. Without a sign-in.** (a) Allowed, saving the few comments that come with the post — recommended: no account at risk. (b) Picture-post comments only with a sign-in.

### 8. Not included
Replies to comments (C1 b would add them); comments on single links pasted in the links box (today comments exist only in profile capture); comments on TikTok photo posts (keep today's sentence); likes and likers.

### 9. Size
- T1 the switch in the rules, the engine's decision, the Governance screen — **FULL** (policy engine).
- T2 the worker: a comments-only yt-dlp job for a picture post, with the counts — **FULL** (other people's data).
- T3 the profile run: picture posts get their comments as a `platform-comments` original, sealed, audited; CM5–CM7 — **FULL** (encryption, audit).
- T4 screens and sentences; T5 a browser scenario and the owner's checks — lighter.
About half a stage (five tasks, three of them with the full process); T1 can be shared with (b)'s T2 if both are approved.

---

## New sentences (numbered, for you to read before anything is built)

`{date}`, `{n}`, `{s}` are filled in by the app.

**Project rules (Governance screen)** — ST1–ST4 and CM1–CM3 above.

**Capture screen**
- ST5 option in a profile capture: "Also save the profile's current stories"
- ST6 hint: "Needs your browser's sign-in. Instagram keeps stories for 24 hours, so a daily check saves them only if the app is open when the check is due; stories posted and removed while the app is closed are missed."
- ST7 off: "Saving Instagram stories is switched off in this project's rules. Turn on “Instagram stories” on the Governance screen to use it."
- ST8 no sign-in: "Stories can be saved only with your browser's sign-in. Choose your browser under the sign-in option first."
- ST9 nothing: "No stories were saved: this profile has none at the moment, or your account cannot see them."
- ST10 result: "1 story saved." / "{n} stories saved."
- ST11 weekly: "Stories are not saved by weekly checks: they are gone after 24 hours."

**Source view**
- ST12 label: "Story, posted {date}. Instagram shows stories for 24 hours."

**Capture results (comments)**
- CM4 CHANGED hint of "Include comments" (was "Off unless you need them. Comments are other people's personal data: saving them always needs a legal basis, and they are kept as a separate file of each post."): the same, followed by "On Instagram, comments on picture posts are saved only when this project's rules allow it."
- CM5 off: "Comments on Instagram picture posts are switched off in this project's rules, so none were saved for this post." (the existing sentence stays for TikTok photo posts)
- CM6 partial: "{s} of {n} comments were saved: Instagram sends only the first part of a post's comments." (also for videos and reels)
- CM7 refused: "The post was saved without its comments: Instagram refused them."

19 sentences: 18 new, 1 changed (CM4).

---

## What I could not find out
- **Whether Instagram's servers count reading a story as a view.** Only B-H1 can answer it, and only for the day it is done.
- How many comments Instagram puts in one page; neither yt-dlp nor instaloader sets it.
- Whether yt-dlp, run on a signed-in picture post with `--ignore-no-formats-error`, writes its details file with the comments in practice (by reading it should; the builder proves it with a recorded answer).
- Whether a story's details mark it as "close friends" (the answer is stored whole, but I saw no field for it in the tool's code).
- Instagram's current terms of use (not read: I did not contact Instagram).
- browser_cookie3's licence (needed only for C1 b).
- Note on method: `pip download` prepared each source package's metadata, which runs the package's own build step on this machine (not the tool itself). Nothing was installed and no tool was run.
