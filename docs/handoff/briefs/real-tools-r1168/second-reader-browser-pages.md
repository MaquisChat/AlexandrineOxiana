# refute-real:browser-pages

> Written 25 December 2026 UTC by a second reader who tried to refute the report `browser-pages.md` in this folder (R1169, R1171). Where the two differ, this one counts. Its last part, "extra", holds what the second reader found in addition. Paths are those of the repository at `bf87010e`. "(session folder)" was a folder on that session's machine and is gone.

## verdicts

### 1. Pasted page: a page that changes its own address while it opens is not saved at all (every Wikipedia redirect title, links with campaign words)
- **stands:** True
- **why:** [V] I ran the app's own page program on pages of my own. A new path set by the page's script, campaign words removed by the page, an address that follows the scrolling, a cookie check with one reload, and location.replace: each time nothing was saved. The same address written again, or a change after #, is saved. [R] MediaWiki's mediawiki.action.view.redirect.js calls history.replaceState with the final title, and its Article.php asks for that script on every view of a redirect title. [R] No other line catches it: packages/library/src/capture/page-fetch/fetch.ts:168-173, :200 and :213 all end the run, and the person reads 'The app could not open the page. Try again later.'
- **corrected:** True for every Wikipedia redirect title. For links with campaign words it is true only where the site cleans its own address; elsewhere such a link is saved. The Go package site removes only three values of utm_source (gopls, godoc, pkggodev), not every one [R]. A trailing ? or %27 is refused only if the page rewrites it [V]. The repair has two halves. A change inside the same document is a plain fault, and it cannot leave the site, so the host checks cannot give another answer. Following a second document changes a decision (R1061, LEDGER.md:4655) whose cost is written nowhere, and needs all checks again for each document.
- **test:** packages/library/src/capture/page-fetch/fetch.test.ts:102-104: turn /rewrite round, so that the page must be saved. Add to its server (:14-38) one page shaped like MediaWiki's redirect view (answers under the typed title, then its script calls history.replaceState with the final title) and one whose script removes utm_source. Both are red today.

### 2. Extension: "Capture profile as I scroll" finds no videos on a YouTube channel, because YouTube changed its cards
- **stands:** True
- **why:** [V] Now seen on real pages. I ran the present extension on two channel pages that others captured from YouTube and published in public repositories (one of them on 3 October 2026). 9 and 23 videos stood on the page. Both times: '0 posts noted', then 'No post links were noted. Scroll the profile, then press Finish.', nothing sent. Two further captures from November and December 2026 have the same new cards. Evidence: (session folder)/realtools/browser-pages-check/out/e5.txt and c2.txt. Equal: a TikTok profile captured on 3 October 2026 gave 12 of 12 (e6.txt in the same folder).
- **corrected:** As stated. The proposed repair works: ytd-rich-grid-renderer a[href] finds 9 of 9 and 23 of 23 on those pages [V]. Each card links its video twice; the rule against repeats in extractors/index.ts:62-81 already handles that. Small addition: the channel's shown name is no longer found either, because its class in the page head changed.
- **test:** New fixture tests/fixtures/pages/youtube-channel.html in the present form: ytd-rich-grid-renderer > ytd-rich-item-renderer > yt-lockup-view-model with two /watch links for each video, and one card of the old form. extractors.test.ts: collectPostLinks gives each video once. A second run of the profile test in apps/browser-extension/e2e/extension.spec.ts:183-222 with this page: the counter must rise. Red today.

### 3. Extension on YouTube: after a click from one video to the next, the first video's date is stored for the second
- **stands:** True
- **why:** [V] My own run: the repository's video page, moved inside the page to a second video, was sent with the first one's date, 2026-02-01. [R] Zotero's maintained YouTube reader says that YouTube does not renew these tags when a suggested video is opened in the same tab, and it reads the date only on a freshly loaded page. [R] Nothing else catches it: sameItem in extractors/index.ts:30-35 checks only the canonical link. Equal [V]: on a really captured video page title, channel, handle and likes are read rightly.
- **corrected:** As stated for the date, when the capture is made without the downloader. Views and thumbnail do no harm, because the app drops them (claim 13), and on the captured real page the views are no longer in that block. The surest sign is in the block itself: on really captured pages it carries itemid with the address of its own video (/watch?v=... on a video page, /shorts/... on a Shorts page) [V]. So: use the block only if that number is the tab's number.
- **test:** Give the block in tests/fixtures/pages/youtube-watch.html:16 the real itemid. In extractors.test.ts read the page once under its own address (date there) and once under another video's address with the visible part changed (date must be absent). Red today: the old date comes back.

### 4. Extension on ordinary sites that change pages without loading: title, author and date of the page opened first are stored for the page shown
- **stands:** True
- **why:** [V] A page of my own moves from one article to the next and leaves its head tags. The extension sent the first article's title and date, and the app's own storing code kept title, author and date of the first under the address of the second, marked 'single-source'. [V] The same page with renewed head tags is stored rightly. [R] Discourse renews og:title, og:url and the canonical link at each move (meta-tag-updater.js), but no line renews article:published_time, which its server writes for each topic. Evidence: (session folder)/realtools/browser-pages-check/out/e7.txt and store-e7.txt.
- **corrected:** True for sites that move without loading and do not renew their head tags. On Discourse forums only the date is wrong; title and address are right. How many news sites are affected is not measured. The proposed repair also leaves out right details on sites that renew everything. That fits the plan's rule 'omitted, never guessed'.
- **test:** End-to-end: a page with the head tags of article one and a link that calls history.pushState and changes only the visible text and the window's title. Capture after the click: the title must be the window's, author and date absent. The same HTML as a case in browser-capture-details.test.ts for the stored record. Red today.

### 5. Pasted page: the PDF prints every fixed bar and consent banner on every page, over the text
- **stands:** True
- **why:** [V] My own run, and I looked at the pages: a bar fixed to the window stands on all 4 pages of the PDF and hides the first lines of pages 2 to 4. The picture has it once. [V] The same happens when the site's own print rule hides the bar, because the app prints with the screen's styles (render.ts:120). [R] The CSS rule for print says that a fixed box is drawn on every page. No note is given. Evidence: (session folder)/realtools/browser-pages-check/out/b1.txt.
- **corrected:** As stated. The owner's decision was 'as on screen, so it matches the picture'; the repeated bar is what does not match. If the bar is changed before printing, the change must be taken back (or the HTML taken first), because the app reads the HTML after the PDF (render.ts:165-177).
- **test:** packages/library/src/capture/page-fetch/render.test.ts: a page with a fixed bar that holds one rare word, and text for three PDF pages. The PDF's text must hold the word once, and the first line of page 2 must be whole. Today the word is on each page.

### 6. Extension: the full-page picture leaves out every sticky heading and table head below the first screen
- **stands:** True
- **why:** [V] My own run: on a page with sticky chapter headings those of chapters 2 to 5 are blank places in the picture. The popup says only 'Captured: saved to your library.' [R] apps/browser-extension/src/content/screenshot.ts:146-154 hides fixed and sticky elements alike after the first frame, and nothing shows them again before the end.
- **corrected:** As stated for those that the first screen did not show. The stored HTML still has the words. For the repair 'position: relative' with the offsets taken away is safer than 'static': things placed inside such a heading keep their place [R, CSS positioning rules].
- **test:** apps/browser-extension/e2e/extension.spec.ts:116-180: a page of seven sections, each with a sticky heading in its own colour. The picture must show each colour at its place. Today the later ones show the page's background. The present fixture has one bar at the top only.

### 7. Extension: an Instagram post opened by its own address has no <article>, so author, date and caption are not read
- **stands:** True
- **why:** [R] Several independent, maintained public programs agree: IG Helper 5.5.5, Instagram Download Button ('check independent post page'), the browsertrix behaviours ('different page structure when viewing a page from a timeline/profile vs when viewing single pages') and a rule file for /p/ pages. Every field in selectors.json:10-15 begins with 'article'. The colleague's run in that shape sent only address, kind and number. I looked for a really saved page of this kind and found none, so I could not run it on one.
- **corrected:** As stated. It is hardly better in the window over a profile: there the caption is read, but author and date fail too (see the extra finding on Instagram). Equal [R]: the newer addresses /name/p/... and /name/reel/... are accepted by the extension and by the app.
- **test:** A second fixture next to tests/fixtures/pages/instagram-post.html without <article>: main, the author's link, the caption, the post's own time link, and comments whose times link to /p/.../c/.... extractPage must give handle, caption and the post's own date. Red today: only number and address.

### 8. Extension: YouTube channels with names outside a-z, and /c/ and /user/ addresses, are not recognised; their videos are stored without an author
- **stands:** True
- **why:** [V] My own run with three channel links: an Arabic name in its encoded form, /channel/UC..., and a name of two letters. Each time the shown name was read and sent, but no handle, and the app's own storing code kept 'creators: []'. [R] youtube.ts:7 and selectors.json:57 allow only a-z, digits and three signs, 3 to 30 long; the app's own platforms.ts:186-192 accepts encoded names, /channel/, /c/ and /user/. [R] YouTube's help names 75 languages, with Chinese and Korean names from one letter on. Evidence: (session folder)/realtools/browser-pages-check/out/e7.txt and store-e7.txt.
- **corrected:** As stated. The video itself is recognised; only its author is lost. The shown name does reach the app and is dropped there (browser-capture.ts:142 and :359). So the smallest first repair is to keep the shown name as author when there is no handle.
- **test:** extractors.test.ts: the video fixture with the channel link /@%D8%AA...: the handle must be the decoded name. A storing test: a body with displayName and no handle must give an author with that name. Both red today.

### 9. Pages whose text scrolls in a box of its own: picture and PDF hold only the first screen, both ways
- **stands:** True
- **why:** [V] Pasted: picture 1280 x 800 and one PDF page, HTML whole, no note. [V] Extension: 1280 x 720 and 'Captured: saved to your library.' [R] Both ways take the height from the document alone (render.ts:129-138; screenshot.ts:128-136).
- **corrected:** As stated. The text itself is not lost: HTML and search text are whole.
- **test:** render.test.ts and e2e/extension.spec.ts: body of 100% height, an inner box that scrolls through five screens, a coloured last line. The picture must be higher than the window and hold that colour; the PDF's text must hold the last line. All present fixtures scroll as a document.

### 10. Pasted page: parts that fade in while one scrolls are blank or pale in the picture and the PDF
- **stands:** True
- **why:** [V] My own run. Parts that hide again when they leave the window: 1 to 6 blank and 7 to 10 pale in the picture, PDF pages 1 to 4 empty. Parts that appear once and stay: all there, the last ones pale, PDF complete. The colleague's runs with the real framer-motion and AOS agree. No note in any case.
- **corrected:** Narrower: blank only where parts hide again (framer-motion's whileInView without 'once'). With the 'show once' setting and with AOS nothing is missing. The proposed repair has a trap [V]: in a window as tall as the page, every part sized by the window grows with it. A title part of 100vh went from 800 to 3,944 pixels and the page from 3,944 to 7,088 ((session folder)/realtools/browser-pages-check/out/c4.txt). Better: wait about a second after the scroll so that the last parts finish, and take the picture window by window as the extension does; its picture of such pages is right.
- **test:** render.test.ts: ten parts, each in its own colour, which an IntersectionObserver shows with a change of 600 ms and hides out of view. Each colour must be at its place in the picture. A second page with a title part of 100vh must keep its height.

### 11. Extension on a tab that shows a PDF: "Captured: saved to your library.", but only one screen of the viewer and an empty page are kept
- **stands:** True
- **why:** [V] My own run: picture 1280 x 720, 272 characters of HTML without text, and the popup says 'Captured: saved to your library.' [R] apps/browser-extension/src/background.ts:114-161 never looks at the kind of document.
- **corrected:** As stated for Chrome. Firefox refuses with a sentence (the colleague's run). Edge was not run.
- **test:** e2e: open the PDF that find.spec.ts:156 already serves and press 'Capture this page'. Nothing may reach the stand-in service, and the popup must refuse. Today one body arrives.

### 12. Text that sits in page components or in frames is missing from the saved HTML and from the search text
- **stands:** True
- **why:** [V] Both ways: one rare word inside a component and one inside a frame are visible in the picture and missing from the HTML. [R] outerHTML and innerText leave both out, and html-strip.mjs:22 removes frames.
- **corrected:** As stated.
- **test:** render.test.ts and the extension's collecting test: a page with an open component root and a frame of the same site, each with one rare word. The saved HTML must hold both words. Red today; no present fixture has either.

### 13. Extension: likes, views, comments and media links are read and sent, then thrown away by the app
- **stands:** True
- **why:** [R] packages/library/src/capture/browser-capture.ts:116-121 copies eight fields only; I read the rest of the record building (:235-382) and nothing uses counts or media links. [V] The app's storing code, given what the extension sent from a really saved TikTok page (likes 2,044, comments 52, shares 90), keeps none of the numbers. README.md:4-6 of the extension and SPEC.md:262 promise them.
- **corrected:** True for the record. The numbers are not lost altogether: the kept page.html still holds them as text ('2044' under its own field name in the cleaned copy) [V], and the picture shows them. Storing alone does not repair YouTube: its views are no longer where the extension looks [V], and its likes are read only from the English label [R].
- **test:** A storing test with counts {likes: 2044}: the stored source must hold 2044 with the day of the capture. Red today. The stand-in (apps/browser-extension/e2e/stub-service.ts:164-167) becomes true when it runs the body through the app's own check and reports what is left, instead of keeping the whole body.

### 14. Pasted page: the memory guard counts shared memory many times, so long photo pages are refused with a number they did not reach
- **stands:** True
- **why:** [V] I measured with a copy of the app's program whose limit I raised. The guard counts 330 to 430 MB too much. 30 natural WebP photographs of 2400 x 1600: counted 1,695 MB, truly used 1,300 MB, so the present limit refuses the page wrongly. 60 JPEG photographs: counted 1,044 MB, no refusal. Evidence: (session folder)/realtools/browser-pages-check/out/b3.txt and b3-natural.txt.
- **corrected:** Only a middle range is refused wrongly: about 20 to 35 such photographs. The colleague's own example (40 of them) truly passes 1.5 GB a moment later: 1,954 MB with his pictures, 1,710 to 1,873 MB with natural ones. A true count would still refuse it. And where a true count lets a page through, picture and PDF are both dropped as too large (claim 16), so only the HTML is kept. Repair claim 16 first. Linux only; a Mac is not measured.
- **test:** fetch-endings.test.ts:113-128: replace the made-up list of four processes by one measured from the real browser, with its shared part: eight processes, sum 1,695 MB, truly used 1,300 MB. That page must not end with 'memory'; one that truly uses 1,600 MB must.

### 15. Extension: a capture that fails after the popup has closed is told to nobody; the sentence written for "another tab came to the front" can never be read
- **stands:** True
- **why:** [V] My own run, with no test tool attached to the tabs. Another tab comes to the front during the capture: the browser closes the popup itself, nothing is sent, the mark on the button is gone, and the next opening of the popup shows an empty line. [V] Control: when I stayed on the page, 'Captured: saved to your library.' was shown. Evidence: (session folder)/realtools/browser-pages-check/out/e8.txt.
- **corrected:** As stated, on Chrome. Not run on Firefox.
- **test:** e2e/extension.spec.ts: start the capture of a long page, close the popup, bring another tab to the front, come back and open the popup again: the status line must hold the sentence. apps/browser-extension/e2e/find.spec.ts:217 shows how. The test must close the popup itself, because under the test tool the popup stays open and hidden tabs count as visible.

### 16. Pasted page: a part that is over a limit is left out without a word; when it is the HTML, the page has no text, no author and no date
- **stands:** True
- **why:** [V] A page whose script holds 5.4 million characters: the HTML is dropped (html-too-large). [V] Photo pages: see below. [R] packages/ui/src/components/PageCaptureOutcome.tsx:53-72 shows nothing for the three notes; the box only lists the parts that were kept. [R] Without HTML, page-capture.ts:96 and :151 make neither details nor search text. Evidence: (session folder)/realtools/browser-pages-check/out/b2.txt and b3-natural.txt.
- **corrected:** Heavier than stated; I would call it loss of data. With ordinary WebP photographs (1,600 pixels wide, 250 KB each) the browser puts each into the PDF without loss, about 4 MB. At 10 photographs everything is kept. At 13 the PDF is over 50 MB and dropped. At 16 the picture is over 25 MB and dropped too [V]. Then only 'Page HTML saved.' is listed: no photograph is kept, and nobody says so. With JPEG the PDF stays small (40 photographs: 32 MB) and only the picture goes. The approved sentences P53 and P54 can be shown whenever the other two parts were kept. For 'both missing' there is no approved sentence, so that one needs the owner.
- **test:** render.test.ts: 16 WebP photographs of 1600 x 1067 with natural detail: picture or PDF must be kept. The screen's test: notes with pdf-too-large, and picture and HTML kept, must show P53; today nothing. render.test.ts:170: a page with a 6 MB script must keep its HTML once scripts are removed before measuring.

### 17. The stored page.html of a page in an older character set is unreadable outside the app
- **stands:** True
- **why:** [V] My own run: a windows-1251 page through the app's page program and its own cleaning step, then opened from the folder in a browser. The file says charset=windows-1251 but is written as UTF-8, so title and heading are wrong letters. Evidence: (session folder)/realtools/browser-pages-check/out/c1.txt.
- **corrected:** As stated. It touches both ways, because both use the same cleaning step [R]. Inside the app the text is right (the colleague's run).
- **test:** A test of html-strip.mjs with a page that says charset=windows-1251: the cleaned copy must say utf-8, once. And: write the copy, read it back by its own declaration, compare the title. Red today; every present fixture says utf-8.

### 18. Pasted page: a consent page of ordinary length gets no note
- **stands:** True
- **why:** [V] My own run: a consent page of the usual length is saved with no note at all. [R] render.ts:174 looks only at 'under 200 characters', while the plan (line 566) names a consent banner page as a case for sentence P56.
- **corrected:** As stated. A rule by length alone would also hit short honest pages, so the rule needs a sign such as accept or agree buttons too.
- **test:** Make tests/fixtures/pages/pasted/consent.html a usual one (about 600 characters, two buttons) and expect 'looks-blocked'. A short article of the same length without buttons must get no note.

### 19. Pasted address of a picture, a film or a sound: "looks empty or blocked"
- **stands:** True
- **why:** [V] My own run with a PNG: saved as a web page with the picture's file name as title and the note 'looks-blocked'. [R] fetch.ts:178 knows a file only by a download that starts. Film and sound I did not run myself; the colleague did.
- **corrected:** As stated.
- **test:** fetch.test.ts: a route that answers image/png without Content-Disposition. The end must be 'download' (sentence P57). Today it is saved with 'looks-blocked'. The server at :20 knows only attachments.

### 20. Pasted page: a web letter shape that never arrives ends in "The app's browser stopped unexpectedly" and nothing is saved
- **stands:** True
- **why:** [V] My own runs: the page ended with 'crashed' after 31.8 seconds and nothing was saved. [R] The picture step waits for document.fonts.ready with a limit of its own of 30 seconds (playwright-core coreBundle.js:23282-23294 and :4971), and fetch.ts:287-290 calls every unknown error 'crashed'.
- **corrected:** Not every such file. One letter file asked for from the start: the page is saved after 31 seconds with 'still loading'. It fails when the file is first needed further down the page (one single file is enough), or when two sources asked for after loading do not answer.
- **test:** fetch.test.ts: a page that first uses a web font below the first screen, and a server that never answers for that file. The page must be saved with PDF and HTML. Today the end is 'crashed'. The server at :31 holds back a picture only.

### 21. Extension: a page address over 2,048 characters is refused with the words "\"url\" is too long."
- **stands:** True
- **why:** [V] My own run with a longer address: the popup showed exactly these words and nothing was saved (my stand-in kept the app's rule). [R] apps/library-service/src/routes/capture.ts:439-443 sets the limit, routes/util.ts:39-44 makes the words, background.ts:96-108 shows them unchanged.
- **corrected:** As stated.
- **test:** apps/browser-extension/e2e/stub-service.ts:164-167 must refuse like the real service. Then a page with an address of 2,500 characters: it must be saved, or refused in plain words. Today the stand-in takes any length.

### 22. Pasted page: a site with an invalid certificate, or a mistyped name, reads "The app could not open the page. Try again later."
- **stands:** True
- **why:** [V] My own runs: a certificate that nobody vouches for ends as 'no-answer' after 0.27 seconds, a name that does not exist after 0.52 seconds. [V] The browser alone names the first cause (ERR_CERT_AUTHORITY_INVALID). Evidence: (session folder)/realtools/browser-pages-check/out/b4.txt.
- **corrected:** As stated. It needs one or two sentences from the owner.
- **test:** fetch.test.ts with a server whose certificate nobody vouches for, and with a name that does not exist. Each end must name its cause, not 'no-answer'. No present test has a certificate.

### 23. Pasted page: the app's browser calls itself "HeadlessChrome" and names no language
- **stands:** True
- **why:** [V] What my test server received: 'HeadlessChrome/159.0.8154.112' in the name line and no accept-language line. [R] owned-browser.ts:185-188 sets neither.
- **corrected:** As stated. How many real sites react to it is not measured. The pinned version 158 was not run.
- **test:** fetch.test.ts: let the test server keep the heading lines it receives. accept-language must be the system's language. Today there is none.

### 24. Pasted page over plain http: an answer with more than about 16 KB of header lines gives "no page"
- **stands:** True
- **why:** [V] My own runs over http: one line of 20,000 characters gives nothing; 24 cookies of 720 characters (about 17 KB together) give nothing; one line of 12,000 characters is saved. [R] proxy.ts:534-540 uses the client's usual limit. Evidence: (session folder)/realtools/browser-pages-check/out/b2.txt.
- **corrected:** As stated; plain http only. Rare.
- **test:** fetch.test.ts: the http test server answers with 24 cookies of 720 characters. The page must be saved. Red today.

### 25. Pasted page: only the first address of a name is tried
- **stands:** True
- **why:** [V] No longer only inferred. A name with two addresses, where only the second answers: the app gives up after 0.7 seconds with 'no-answer', the browser alone opens the page. [R] proxy.ts:383-387 takes ips[0]; :137-139 switches the second try off. Evidence: (session folder)/realtools/browser-pages-check/out/b5.txt.
- **corrected:** As stated. The plan names this choice as a limit. Small.
- **test:** The proxy's test with a look-up that gives 127.0.0.9 (nobody there) and 127.0.0.1 (the test server): the request must go through. Red today.

### 26. Small faults of the pictures: scroll bar strips, white bands on snapping pages, a profile under an opened post, wide tables cut
- **stands:** True
- **why:** [V] With drawn scroll bars, a picture of 1280 x 4920 has a piece of the bar for every screen down its right side. [V] A snapping page has a band of 60 pixels without content; the file is transparent there. [V] Pasted page with a wide table: the picture ends inside the 13th of 30 columns, without a note. The profile under an opened post I did not run; the colleague did. Evidence: e8.txt, e7.txt and b2.txt in (session folder)/realtools/browser-pages-check/out.
- **corrected:** As stated, with one addition: the wide table is cut at the same place in the PDF too [V]. Only the HTML has all columns.
- **test:** The extension's test browser must start without hidden scroll bars: the right edge of the picture must have the page's colour. A snapping page: no transparent row. render.test.ts:89: the PDF's text must hold the last column, or a note must say that the right side is missing.

### 27. The same YouTube video can get a day of difference, depending on how it was captured
- **stands:** True
- **why:** [V] The app's storing code turned a page date of 2026-10-04T20:00:00-07:00 into 2026-10-04; the same moment is 5 October in UTC. [R] yt-dlp, _video.py:4698-4705, turns the page's Pacific time into the UTC day. COMPARED AND FOUND EQUAL over the whole part: [V] title, channel, handle and likes on a really captured YouTube video page; [V] a TikTok profile captured in October 2026, 12 of 12 links; [V] the caption in a really saved Instagram pop-up; [R] the newer Instagram address forms, accepted by extension and app; [R] a Short keeps its own /shorts/ address in the record; [V] ordinary (not lazily fetched) pictures and the PDF's text are complete on a slow line; [V] an address written again unchanged, or changed only after #, is accepted; [V] renewed head tags after a move are read rightly.
- **corrected:** As stated; small. Only videos published in the late afternoon or evening of California are touched.
- **test:** A storing test: postedAt 2026-10-04T20:00:00-07:00 must be stored as 2026-10-05, the day the downloader gives. The fixture youtube-watch.html:18 has 09:00 in the morning, where both days agree; add an evening time.

## extra

### 1. Extension on YouTube Shorts: title and channel are not read; after a normal video the other video's title, channel and date are stored for the Short
- **ask:** apps/browser-extension/src/content/selectors.json:57-60 reads title and channel only under ytd-watch-metadata and the date from the data block; apps/browser-extension/src/content/extractors/youtube.ts:6 and :20-26 treat a Short as an ordinary video with the same names
- **real:** [V] On two Shorts pages that others really captured (one on 4 September 2026) ytd-watch-metadata is there, but hidden and empty. The title stands in yt-shorts-video-title-view-model, the channel in yt-reel-channel-bar-view-model, each exactly once. The extension sent neither; the app's storing code made 'youtube post <number>' without an author. [R] A public program (recipes checked December 2026) writes that YouTube keeps the previous video's page hidden in the document while a Short plays; a second public report of October 2026 says the same of ytd-watch-flexy[hidden]. [V] With a really captured video page hidden in that way and the address moved to a Short, the extension sent the OTHER video's title, name, handle, likes and date, and the app stored them as 'single-source'. (The date line had been removed by the capture tool; I put it back.) Evidence: (session folder)/realtools/browser-pages-check/out/e5.txt, store-real.txt, c2.txt
- **standIn:** none: no Shorts page in tests/fixtures/pages; youtube-watch.html is one video page loaded whole
- **person:** Captures a Short and finds 'youtube post ...' without title and author. Captures a Short after watching a video in the same tab and finds the Short's address with the other video's title, channel and date. The record looks sound.
- **harm:** wrong-result
- **how:** ran it
- **repair:** For /watch read only inside ytd-watch-flexy:not([hidden]). For /shorts/ read yt-shorts-video-title-view-model and yt-reel-channel-bar-view-model a[href] (its link ends in /shorts). Use the data block only if its itemid names the tab's number. If there is not exactly one match, leave the field out. The mark 'is-active' that other programs use was not on the captured pages, so do not rest on it alone. No word on a screen changes.
- **listed:** no

### 2. Extension on TikTok: the post's text is not read on TikTok's present pages, nor the shown name on a post opened by its own address
- **ask:** apps/browser-extension/src/content/selectors.json:33-35 asks for browse-username, browser-nickname and h1[data-e2e='browse-video-desc']
- **real:** [V] Five pages that others really saved from TikTok. Four were opened over a profile: the text stands in a div, not an h1, in all four, so it is not read. One was opened by its own address (a video of 19 December 2025): the text is [data-e2e='video-desc'], and browse-username and browser-nickname do not exist, so text and shown name are missing; the handle comes from the address. [R] A public collector read browse-video-desc in its 2025 version and reads video-desc first in its 2026 version; another public program (checked December 2026) still finds the browse-* names over a profile. Evidence: (session folder)/realtools/browser-pages-check/out/e4.txt, c2-tiktok.txt, store-real.txt
- **standIn:** tests/fixtures/pages/tiktok-video.html:19-27 has browse-username, browser-nickname and an h1 with browse-video-desc, which none of the five real pages has
- **person:** Reads 'Captured: saved to your library.' The library shows 'tiktok post <number>' with the handle, but without the text one would look for, and without a date.
- **harm:** wrong-result
- **how:** ran it
- **repair:** Drop the 'h1' in selectors.json:35 and add [data-e2e='video-desc'] as second choice. On the saved pages each then matches exactly once [V]. If later videos stand below in the same page, read only inside the item whose player carries the video's number, else leave the field out. No word on a screen changes. (The day of posting is hidden in the post's number; using it would be a new rule, so a question for the owner.)
- **listed:** no

### 3. Extension on Instagram, a post opened over a profile: the author is lost when the header has a second link, and the date is lost or taken from a comment
- **ask:** apps/browser-extension/src/content/selectors.json:10 (author: article header a[role='link'][href]) and :13 (date: article a[href*='/p/'] time[datetime]); apps/browser-extension/src/content/extractors/engine.ts:69-78 takes a value only if exactly one element matches
- **real:** [V] A reel that somebody really saved from Instagram, opened over a profile (28 August 2026, public repository). The header has two such links, the account and the sound, so no author is read. The post's own time stands in a link of the form /name/reel/..., which the rule does not match; the only times it finds are those of the two comments (/p/.../c/...), so no date. With one of the two comments taken out, the extension sent the COMMENT's time as the post's date, and the app stored that day as 'single-source' (here the same day by chance; the comment came a minute later). A second saved page has the same two links in its header. The caption is read whole. Evidence: (session folder)/realtools/browser-pages-check/out/e3.txt, e3-one.txt, store-real.txt
- **standIn:** tests/fixtures/pages/instagram-post.html has one author link in the header and comments without time links
- **person:** Captures a post from a profile. The author is missing when the post names a sound, a place or a second account. With exactly one comment on the screen, the comment's day stands as the day of the post.
- **harm:** wrong-result
- **how:** ran it
- **repair:** Take the time whose link holds the post's own number and no /c/, also in the forms /name/p/ and /name/reel/. Take a header link only if it has the form /name/, and count the same name twice as one. No word on a screen changes.
- **listed:** no

### 4. Pasted page: pictures that a site fetches only when one scrolls to them are blank in the saved picture on an ordinary line
- **ask:** packages/library/src/capture/page-fetch/render.ts:47-55 scrolls past in steps of 120 ms and goes back to the top; :122-125 then stops the page's scripts at once; the wait for a quiet network in fetch.ts:204-208 lies before the scroll
- **real:** [V] Twelve such pictures. Answer after 0.3 s: all there. After 0.6 s: 9. After 1 s: 6. After 2 s: 2. With the browser's own loading=lazy: 12, 11 and 7. Twenty photographs of 360 KB: at 20 Mbit/s 3 are missing, at 10 Mbit/s 7 (the browser's own way) or 11. Ordinary pictures are complete, and the PDF had all twenty. No note is given. The colleague's runs had no network card, so the browser believed it was offline and fetched such pictures much earlier; that hid the fault.
- **standIn:** packages/library/src/capture/page-fetch/render.test.ts:71-87 uses a picture written into the page itself (data:), which needs no network; tests/fixtures/pages/pasted/article.html has none that arrives late
- **person:** Saves a photo report over a hotel or train line. The picture has empty places. The app says 'Picture saved.' and nothing else.
- **harm:** wrong-result
- **how:** ran it
- **repair:** After the scroll wait, at most 5 seconds, until every picture in the page is complete, and only then stop the scripts. Trap [V]: calling waitForLoadState('networkidle') a second time returns after 1 ms, because that state was reached before; the picture was still missing. Waiting for document.images to be complete worked (1.4 s). Evidence: (session folder)/realtools/browser-pages-check/out/c4.txt. No word on a screen changes.
- **listed:** no

### 5. Extension: the end of a page that grows while it is photographed is cut off without a word
- **ask:** apps/browser-extension/src/content/screenshot.ts:196-199 reads the page's height once, at the start; :47-65 plans all steps from it
- **real:** [V] An article with 12 pictures fetched on scrolling, without given sizes: 9,433 pixels at the start, 14,433 at the end; the picture stops at part 8 of 12. A feed that grows while it is scrolled: 1,226 of 2,426 pixels. The popup says only 'Captured: saved to your library.' Pictures that need about 0.7 seconds to arrive are blank in some frames as well.
- **standIn:** apps/browser-extension/e2e/extension.spec.ts:116-180 uses pages whose height never changes
- **person:** The last third of an article is missing in the picture. The HTML has it, but nothing says that the picture is not whole.
- **harm:** wrong-result
- **how:** ran it
- **repair:** Measure again after each step and go on until the page stops growing or the limit of 30,000 pixels is reached (its sentence exists). Before each frame wait up to 2 seconds for the visible pictures. A feed without end then takes up to about 25 seconds. No word on a screen changes.
- **listed:** no

### 6. Extension on a YouTube address of the form /live/...: nothing of the video is read
- **ask:** apps/browser-extension/src/content/extractors/youtube.ts:11-16 knows only /watch and /shorts/; extractors/index.ts:44-58 then sends address and kind 'page' and nothing else
- **real:** [V] The same really captured video page, once under /live/<number> and once under /watch?v=<number>: under /live/ only the address was sent, under /watch title, channel, handle and likes. The popup said 'Captured: saved to your library.' both times. [R] The app itself knows this form (packages/core/src/capture/platforms.ts:178-182), and two maintained public programs read it from the browser's address bar (maze-utils src/video.ts:257 and :359; Return YouTube Dislike utils.js:100-112). [I] It is the form in which live streams and their recordings are shared. Evidence: (session folder)/realtools/browser-pages-check/out/e9.txt
- **standIn:** none: no test uses such an address
- **person:** Opens a shared link to a recorded meeting or a live stream and captures it. The library shows 'youtube post <number>' without title, channel and date.
- **harm:** wrong-result
- **how:** ran it
- **repair:** Let videoId accept /live/<11 characters>. The names in selectors.json then work as they are, because the page is the same. No word on a screen changes.
- **listed:** no
