# Pages in a real browser: the tests' made-up pages beside real ones (25 December 2026)

> Written 25 December 2026 UTC by a reader who compared the tests' stand-ins with the real tool or service, offline (R1168). Paths are those of the repository at `bf87010e`. "(session folder)" was a folder on that session's machine and is gone; it held the unpacked tools and the small programs that ran them. Nothing of the tools was copied into the repository.

[V] ran it, [R] read in the real source or documentation, [I] inferred. Line numbers are those of bf87010e.

## 1. Pasted page: a page that changes its own address while it opens is not saved at all (every Wikipedia redirect title, links with campaign words)

Harm: feature-broken. How it was found: ran it. Listed before: no (LEDGER.md:4655, R1061 (2), records "permits hash-only changes, rejects second documents"; nowhere is said what that costs)

- **What the product asks:** packages/library/src/capture/page-fetch/fetch.ts:168-173 ends the run with "no-answer" when the main frame's address (without the part after #) is not the answered one; :200 and :213 check the same after loading and after the pictures; :130 and :164 end it at any second document. The person reads "The app could not open the page. Try again later." (packages/ui/src/components/PageCaptureOutcome.tsx:12 and :20).
- **What the real one does:** [R] Wikipedia's program answers a redirect title under the typed address and then its own script rewrites the address bar: mediawiki master, resources/src/mediawiki.action/mediawiki.action.view.redirect.js:47 `history.replaceState( history.state, '', canonical )`, asked for by includes/Page/Article.php:1276-1279 for every redirect view. [R] The Go package site drops utm_source on every page load: golang/pkgsite static/frontend/frontend.ts:56-62 and :113-125. [R] github.com/wistia/fresh-url exists to remove the UTM codes from the address bar. [R] The Discourse forum program replaces the topic address while one reads (frontend/discourse/app/routes/topic.js:235). [R] Google's guide on lazy loading tells endless pages to update the address with the History API. [V] I served MediaWiki's real script and the Go site's real script offline to the product's own fetchPage: /wiki/UK gives no-answer, the same article under its own title is saved; /net/http?utm_source=godoc gives no-answer, without the word it is saved ((session folder)/realtools/browser-pages/out/g15.txt). [V] Also nothing saved: utm words dropped at once or 200 ms after loading, a router's pushState, an address that follows the text while the APP scrolls, meta refresh 0, a Refresh header, location.replace, a cookie check that reloads once, a rewritten trailing ? or %27, a download started after loading, a mailto (out/g1.txt, g14.txt, g16.txt in the same folder). [V] With a meta refresh after 2 seconds the in-between page "One moment." is saved instead of the article.
- **What the stand-in does:** packages/library/src/capture/page-fetch/fetch.test.ts:28-33 serves such pages and :102-104 EXPECTS "no-answer" for /rewrite, /reload and /replacement. Only a changed # part is accepted (:96-100). The one real page ever opened in a run was example.com, which has no script (docs/handoff/LEDGER.md:4603).
- **What a person gets:** Pastes https://en.wikipedia.org/wiki/UK, or a link from a newsletter with ?utm_source=..., and reads "The app could not open the page. Try again later." Trying again never helps. Nothing says that another form of the address would work.
- **Repair:** Accept a change of address inside the same document: keep the answered address, run the platform check and the private-address check on the last address, then save. Follow a few further documents (refresh, location.replace, one reload) before the pictures, through the same proxy checks. Turn the three test cases round. No word on a screen changes.

## 2. Extension: "Capture profile as I scroll" finds no videos on a YouTube channel, because YouTube changed its cards

Harm: feature-broken. How it was found: read it in the documentation. Listed before: no

- **What the product asks:** apps/browser-extension/src/content/selectors.json:72 reads only `ytd-rich-grid-media a#video-title-link[href]` and `ytd-rich-grid-media a#thumbnail[href]`; used by src/content/extractors/index.ts:62-81; with nothing found the popup says src/background.ts:215 "No post links were noted. Scroll the profile, then press Finish."
- **What the real one does:** [R] Several maintained public programs say that a channel's video grid now uses another card (lockupViewModel, on the page `yt-lockup-view-model`), which has neither `ytd-rich-grid-media` nor these ids: yt-dlp yt_dlp/extractor/youtube/_tab.py:403-407 reads `lockupViewModel` first for the grid; github.com/liziq21/bili issue 208 measured on 1 October 2026 that all 30 videos of a Videos tab were `lockupViewModel`; github.com/mocaOS/cortex-registry pull 1 (28 July 2026): "YouTube migrated channel video grids from videoRenderer to lockupViewModel"; DeArrow's thumbnail selectors carry the comment "2026 Nov homepage, related, and channel pages". Shorts use `ytm-shorts-lockup-view-model`. [V] The present extension on a page with 30 cards of the present form: "0 posts noted", then the sentence above, nothing sent; on the older form 30 noted and sent ((session folder)/realtools/browser-pages/out/x2.txt). YouTube's own live page was not opened.
- **What the stand-in does:** none: no fixture of a channel page exists in tests/fixtures/pages; the end-to-end test of the profile feature uses Instagram only (apps/browser-extension/e2e/extension.spec.ts:183-222).
- **What a person gets:** Scrolls a whole channel. The counter stays at 0. Finish says that no post links were noted and advises to scroll.
- **Repair:** Read every link of the grid (`ytd-rich-grid-renderer a[href]`), as Instagram's line does with `main a[href]` (selectors.json:24). youtube.ts:27-31 already keeps only links to videos. No word changes.

## 3. Extension on YouTube: after a click from one video to the next, the first video's date is stored for the second

Harm: wrong-result. How it was found: read it in the documentation. Listed before: no (FR-861 is about a Conflict badge, another matter)

- **What the product asks:** apps/browser-extension/src/content/selectors.json:60, 61 and 64 read date, views and thumbnail from the page's VideoObject data block. src/content/extractors/index.ts:30-35 compares only the canonical link with the address; :55-57 take the other fields unchecked. The app stores the date: packages/library/src/capture/browser-capture.ts:354 and :360.
- **What the real one does:** [R] YouTube changes videos without loading the page again, and its data block stays behind. The maintained YouTube reader of github.com/zotero/translators (YouTube.js, updated 2026-12-07) says at :282: "YouTube won't update the meta tags for the user, if they open e.g. a suggested video in the same tab. Thus we scrape them from screen instead."; at :225 it calls the data "SPA stale"; it reads `itemprop` dates only from a freshly loaded page. [V] On the repository's own video page, changed inside the page to a second video, the extension sent the second video's address, title and channel with the first one's date 2026-02-01, views 48213 and thumbnail (out/x2.txt in (session folder)/realtools/browser-pages). [V] The product's own storing code kept issued 2026-02-01 as "single-source", with no mark (out/store.txt). Coming from the home page there is no block: no date at all. With "also download" ticked the downloader's date wins [V], so only captures without the downloader are wrong. YouTube's live page was not opened.
- **What the stand-in does:** tests/fixtures/pages/youtube-watch.html:16-21: the block always belongs to the video shown; no test moves inside the page.
- **What a person gets:** Clicks through suggested videos and captures each. Every record after the first carries the date of the video opened first. In a study of timing this is false data, and nothing hints at it.
- **Repair:** Use the block only if the page was loaded for this video (the canonical link or the loading address names the same id); otherwise leave date, views and thumbnail out. No word changes.

## 4. Extension on ordinary sites that change pages without loading: title, author and date of the page opened first are stored for the page shown

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** The record is made from the head tags: packages/library/src/extract/html.ts:78 (first og:title before the window's title), :90 (author), :99 (article:published_time), through packages/library/src/capture/browser-capture.ts:314 and :353-361; the extension's own reading is the same (apps/browser-extension/src/content/selectors.json:81-82).
- **What the real one does:** [R] Discourse, the forum program of many communities: its front end renews og:title, og:url and the canonical link at each move (frontend/discourse/app/instance-initializers/meta-tag-updater.js:17-28) but never article:published_time, which the server writes for each topic (app/views/topics/show.html.erb:188, app/helpers/application_helper.rb:403-404). So after a click from topic to topic the first topic's date stays. [V] A page of my own that moves from article one to article two and leaves its head tags: stored for /2026/03/harbour-strike were the title "Floods in the north", the author Talia Fen and the date 2026-01-05 of the first article, although the window's title said "Harbour strike ends" (out/x5.txt and out/store4.txt in (session folder)/realtools/browser-pages). [R] React Helmet replaces only tags that it made itself (src/HelmetUtils.js:427-428), so a fixed og:title in a site's shell stays first; [V] the product's pageDeclared then takes the site's name as the title (out/declared.txt). That second case also touches pasted pages.
- **What the stand-in does:** Every fixture is a page loaded whole with one set of head tags, for instance tests/fixtures/pages/article.html and packages/library/src/capture/browser-capture-details.test.ts:45-48.
- **What a person gets:** Moves from one topic or article to the next and captures the second. The library shows it with the date (on some sites also the title and the author) of the first. The address is right, so the record looks sound.
- **Repair:** If the page has moved inside itself since it was loaded (its navigation entry names another path), take the window's title and leave author and date out. If a page has several og:title tags, take the last. No word changes.

## 5. Pasted page: the PDF prints every fixed bar and consent banner on every page, over the text

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/page-fetch/render.ts:120 sets the screen's styles and :59-67 prints the page as it stands. The plan chose this "so it matches the picture" (docs/superpowers/plans/2026-12-03-paste-an-address.md:512, D (a)).
- **What the real one does:** [R] CSS 2, visuren.html, position 'fixed': "In the case of the print media type, the box is rendered on every page". [R] W3C CSS group, issue 12481 of 14 July 2025, written by a Chrome engineer: browsers follow this rule, and on an ordinary recipe page "some of the text is overwritten by the repeated position:fixed elements on pages 2+". Because the app prints with the screen's styles, a site's own print rule that hides its bar is not used [V]. [V] The product's fetchPage on a 90-paragraph article ((session folder)/realtools/browser-pages/out/g13.txt, picture of the pages out/fixed-pdf-pages.png): with a head bar of 80 pixels one and a half paragraphs are hidden at the top of every page from the second on; with a banner of 230 pixels at the bottom three paragraphs are hidden on every full page; with a consent dialog in the middle every page is dimmed and the dialog covers its middle. The picture shows the bar once and the HTML is whole. The notes are empty.
- **What the stand-in does:** none has a bar fixed to the window: tests/fixtures/pages/pasted/article.html, consent.html (227 bytes of plain text), and packages/library/src/capture/page-fetch/render.test.ts.
- **What a person gets:** Saves a news article. The app's browser is always a first visitor, so the consent banner is always there. In the PDF, lines are missing under the banner or under the site's bar on page after page. The app says "PDF saved."
- **Repair:** After the picture and before printing, turn each fixed element into one placed once (position: absolute), so that the PDF matches the picture as decided. No word changes.

## 6. Extension: the full-page picture leaves out every sticky heading and table head below the first screen

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** apps/browser-extension/src/content/screenshot.ts:147-154 makes every element of the page whose position is fixed OR sticky invisible, called after the first frame at :206. README.md:218 describes it as "Hide fixed and sticky bars after the first frame, so they appear once."
- **What the real one does:** [V] In a real browser a sticky element keeps its own place in the page until it is scrolled past, so hiding all of them blanks those that were not yet seen. A page of seven sections with sticky headings: DAY 1 and DAY 2 are shown, DAY 3 to DAY 7 are blank gaps. Three tables with sticky heads: the head row of the third is blank. The same on a screen with double pixels. The popup says only "Captured: saved to your library." (out/x3.txt, out/ext/sticky.png, out/ext/table.png, out/ext/sticky-2x.png in (session folder)/realtools/browser-pages).
- **What the stand-in does:** apps/browser-extension/e2e/extension.spec.ts:116-180 checks the picture's size and that the one top bar is visible again; the fixture has a single sticky bar at the top, which the first frame shows. content/screenshot.test.ts has no test of hideFixed.
- **What a person gets:** The saved picture of a long table or a page with day or chapter headings has no heads further down. It is evidence that looks as if the headings had never been there.
- **Repair:** For the picture give sticky elements position: static and hide only the fixed ones; put both back afterwards. No word on a screen changes.

## 7. Extension: an Instagram post opened by its own address has no <article>, so author, date and caption are not read

Harm: wrong-result. How it was found: read it in the documentation. Listed before: no

- **What the product asks:** apps/browser-extension/src/content/selectors.json:10-15: every field of a post begins with `article ...`. Without them the app makes the title from the number: packages/library/src/capture/browser-capture.ts:353.
- **What the real one does:** [R] Public helper scripts that are kept up with Instagram's page treat such a post as a page without <article>: IG Helper 5.5.5 (updated 22 December 2026, github.com/SN-Koarashi/ig-helper main.js): "section:visible > main > div > div > div > div > div > hr << (single foreground post in page, non-floating ...)", with <article> only on the /{username}/p/{code} route and in the window over a profile; and further down: "The <hr>-based layout is kept because Instagram still uses it for some single foreground post layouts." Instagram Download Button (greasyfork 406535) also has its own branch, "check independent post page". [V] The present extension on the repository's own post page in that shape sent only address, kind and number, and the product stored the title "instagram post C0FAKEPOST2", no author, no date (out/x4.txt and out/store3.txt in (session folder)/realtools/browser-pages). Instagram's live page was not opened.
- **What the stand-in does:** tests/fixtures/pages/instagram-post.html:26 has <article> with a <header>.
- **What a person gets:** Opens a post from a link, presses Capture, reads "Captured: saved to your library." The library shows "instagram post ..." with no author, no date and no caption. The picture is there.
- **Repair:** Add second choices to selectors.json that begin with `main` for a page without <article>. No word changes.

## 8. Extension: YouTube channels with names outside a-z, and /c/ and /user/ addresses, are not recognised; their videos are stored without an author

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** apps/browser-extension/src/content/extractors/youtube.ts:7 accepts only `@[A-Za-z0-9._-]{3,30}` or /channel/UC...; the handle pattern in src/content/selectors.json:57 is the same. The app keeps the author only when there is a handle: packages/library/src/capture/browser-capture.ts:142 and :359.
- **What the real one does:** [R] YouTube's help (support.google.com/youtube/answer/11585688): handles may use letters of 75 supported languages, some of them may have only 1 or 2 letters, and the address is copied from the browser in an encoded form. The app itself accepts encoded handles, /c/ and /user/ (packages/core/src/capture/platforms.ts:186-191). [V] On such channels the extension noted 0 posts even with the older cards (out/x2.txt). [V] For a video of the channel "港口檔案", or of one linked by /channel/UC..., the name was read and sent, but `creators: []` was stored (out/x3.txt and out/store2.txt in (session folder)/realtools/browser-pages).
- **What the stand-in does:** Only names in a-z: @coastlab.example in tests/fixtures/pages/youtube-watch.html.
- **What a person gets:** A researcher of Chinese, Arabic or Russian YouTube gets videos without a channel, and cannot collect such a channel by scrolling. No word says why.
- **Repair:** Accept encoded names of any letters and /c/ and /user/, with the rule of platforms.ts; store the shown name as author when there is no handle. No word changes.

## 9. Pages whose text scrolls in a box of its own: picture and PDF hold only the first screen, both ways

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/page-fetch/render.ts:39-55 scrolls the window and :129-138 takes the height from the document. The extension does the same: apps/browser-extension/src/content/screenshot.ts:128-136. Promised: "a picture of the whole page, a PDF" (packages/shared/src/api/page-capture.ts:100).
- **What the real one does:** [V] On pages built like many document sites, mail readers and web apps, the document is as high as the window and an inner box scrolls. Pasted: 1280 x 800 and one PDF page; the same text on an ordinary page gives 2,194 pixels and 4 pages; no note (out/g3.txt in (session folder)/realtools/browser-pages). Extension: 1280 x 720 (out/x1.txt). [V] The same happens when a consent dialog holds the page still (html and body with height 100% and overflow hidden): one PDF page of a 90-paragraph article (out/g13.txt, w-cookie-locked). The HTML is whole.
- **What the stand-in does:** All fixtures scroll as a document.
- **What a person gets:** Reads "Picture saved." and "PDF saved." and later finds only the top of the text in both.
- **Repair:** Before the picture, find the box that holds most of the text and lift its height and overflow limits (and those of html and body); put them back in the person's own browser. Without a repair a note would need a new sentence.

## 10. Pasted page: parts that fade in while one scrolls are blank or pale in the picture and the PDF

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/page-fetch/render.ts:47-54 scrolls in steps of 640 pixels with 120 ms each and jumps back to the top; :125-128 then stops the page's scripts and holds all animations still.
- **What the real one does:** [V] With the real library framer-motion 11.18.2 and React 18.3.1 and its usual `whileInView`: of the parts of a page, 1 and 3 are blank, 2, 4 and 5 nearly invisible, the rest pale; notes empty (out/g11.txt, out/fm-default.png and .pdf in (session folder)/realtools/browser-pages). With `once: true` all are there and the last is pale. With the real AOS 2.3.4 the text is readable, the last part pale (out/g10.txt). The HTML is whole. The extension's own picture of such pages is right (out/x1.txt).
- **What the stand-in does:** packages/library/src/capture/page-fetch/render.test.ts:112 checks only that style animations are held still; no fixture shows parts on scrolling.
- **What a person gets:** The saved picture and PDF of a scroll-story or a modern institute page have large empty areas. Nothing says so.
- **Repair:** After the scroll, make the window as tall as the page (up to the picture's limit), wait briefly so that the parts finish, then hold and take picture and PDF. No word changes.

## 11. Extension on a tab that shows a PDF: "Captured: saved to your library.", but only one screen of the viewer and an empty page are kept

Harm: wrong-result. How it was found: ran it. Listed before: no (FR-565 and FR-569 are about Find)

- **What the product asks:** apps/browser-extension/src/background.ts:114-161 captures any tab and never looks at the document's type.
- **What the real one does:** [V] Chrome lets the extension into its PDF viewer's outer page. Result: a picture of 1280 x 720, HTML of 272 characters without text, stored as the web page "news.test/file.pdf" (out/x1.txt and out/store.txt in (session folder)/realtools/browser-pages). [V] Firefox 162 and 128 refuse: "This page cannot be captured from here. Open the extension on the page itself and try again." (out/f1-162.txt, out/f1-128.txt).
- **What the stand-in does:** none: the only PDF tab in the tests belongs to Find (apps/browser-extension/e2e/find.spec.ts:156 and :202).
- **What a person gets:** Reads an article as a PDF in the browser, presses "Capture this page", is told that it is saved, and later finds a picture of page 1.
- **Repair:** Look at document.contentType first; for application/pdf refuse, or say that this is a PDF file. That needs a sentence from the owner; until then the present refusal sentence would do.

## 12. Text that sits in page components or in frames is missing from the saved HTML and from the search text

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/page-fetch/render.ts:165-177 takes `outerHTML` and counts `innerText`; the extension copies the document element: apps/browser-extension/src/content/index.ts:26-38. Frames are then removed (packages/library/src/capture/html-strip.mjs:22).
- **What the real one does:** [V] A browser leaves the content of components (shadow roots) and of frames out of outerHTML. Pasted: a page wholly in components is saved without its text and with the note "looks empty or blocked", although the picture is good; comments in one component are missing without any note; an article in a frame or an old frameset is missing with that note (out/g3.txt in (session folder)/realtools/browser-pages). Extension: 261 characters for the component page and 199 for the frame page, no note (out/x1.txt).
- **What the stand-in does:** No fixture has a component with its own root; the one frame in packages/library/src/capture/page-fetch/fetch.test.ts:19 is a download.
- **What a person gets:** Searches the library for a word that stands in the saved picture and does not find it. For the component page the note sends them to the extension, which does no better.
- **Repair:** Write the open component roots, and the documents of frames of the same site, into the copy before it is cleaned. No word changes.

## 13. Extension: likes, views, comments and media links are read and sent, then thrown away by the app

Harm: wrong-result. How it was found: ran it. Listed before: no (R112 limits only the number of media links sent)

- **What the product asks:** apps/browser-extension/README.md:4-6 promises that counts and media links are "stored as `page-dom` evidence"; docs/handoff/SPEC.md:262 names "engagement counts" for the browser capture.
- **What the real one does:** [V] The app's own check copies only eight fields (packages/library/src/capture/browser-capture.ts:116-121). `counts` and `mediaUrls`, declared at :64-65, are read by nothing. After storing the extension's real bodies neither appears anywhere in the record (countsAnywhere false, mediaAnywhere false: out/store.txt and out/store3.txt in (session folder)/realtools/browser-pages).
- **What the stand-in does:** The stand-in service keeps the whole body and answers "created" (apps/browser-extension/e2e/stub-service.ts:164-167); the reading tests check that counts are READ (src/content/extractors/extractors.test.ts:27, 52, 68). No test asks whether they are stored.
- **What a person gets:** A study of reach captures posts with the extension and finds no number of likes or views in the library. Only the picture shows them.
- **Repair:** Keep the counts, with their day, as field evidence or in the platform snapshot; or correct README and the specification. No word on a screen changes.

## 14. Pasted page: the memory guard counts shared memory many times, so long photo pages are refused with a number they did not reach

Harm: feature-broken. How it was found: ran it. Listed before: no (FR-904 is another fault of the same guard)

- **What the product asks:** packages/library/src/capture/page-fetch/fetch.ts:38-60 adds the resident size of every process of the browser, :62-85 asks `/bin/ps -A -o pid=,ppid=,rss=` each second and ends with "memory" above 1.5 GiB. The person reads "The page used more memory than the app allows (1.5 GB), so it was stopped and nothing was saved." (packages/shared/src/api/page-capture.ts:125).
- **What the real one does:** [V] The browser is 7 to 13 processes that share most of their program and picture memory. A page of a few words: 500 MB counted, 140 MB truly used. A page with 40 WebP photographs of 2400 x 1600: ended with "memory" and nothing saved, 1,582 MB counted and 1,134 MB truly used; the same with larger ones: 1,544 counted, 1,204 used (out/g6.txt and out/g7.txt in (session folder)/realtools/browser-pages). Measured on Linux; the figures of a Mac are not known.
- **What the stand-in does:** packages/library/src/capture/page-fetch/fetch-endings.test.ts:113-128 answers with a made-up list of four processes; it cannot show shared memory.
- **What a person gets:** A photo essay or a museum page is refused every time, with a number that is not true.
- **Repair:** Count the main process whole and of each child only its private part, or raise the limit after a measurement on a Mac. No word changes.

## 15. Extension: a capture that fails after the popup has closed is told to nobody; the sentence written for "another tab came to the front" can never be read

Harm: wrong-sentence. How it was found: ran it. Listed before: no (the plan of FR-986 names showing a result at the next opening as a question for the owner; that failures vanish like successes is not listed)

- **What the product asks:** apps/browser-extension/src/background.ts:132 "The capture stopped because another tab was brought to the front. Try again and stay on the page until it finishes."; :154-156 give the reply only to the popup; :159 clears the mark on the button.
- **What the real one does:** [V] With the browser started by my own program and no test tool attached to the tabs: the browser closes the popup itself at the moment another tab comes to the front. In six of six tries nothing was sent, the page was put back, and nothing was said; the next opening of the popup shows an empty status line and no mark (out/r2.txt and out/r3.txt in (session folder)/realtools/browser-pages). [V] The same when the app refuses the page while the popup is closed: one request, refused, no word later.
- **What the stand-in does:** The end-to-end tests of the capture keep the popup open. Only Find has a test with a closed popup (apps/browser-extension/e2e/find.spec.ts:217), and only Find keeps its sentence for the next opening (src/background.ts:44).
- **What a person gets:** Goes to another tab while a long page is photographed. The "..." on the button disappears as after a success. Nothing is in the library, and nobody says so.
- **Repair:** Keep the last capture's sentence for the popup's next opening, as Find does. The sentence exists; only the time at which it is shown is new.

## 16. Pasted page: a part that is over a limit is left out without a word; when it is the HTML, the page has no text, no author and no date

Harm: wrong-sentence. How it was found: ran it. Listed before: no (a comment at PageCaptureOutcome.tsx:71 says why the sentences are not shown)

- **What the product asks:** packages/library/src/capture/page-fetch/render.ts:140-141 (picture over 25 MB), :160 (PDF over 50 MB), :176 and :181 (HTML over 5 Mi characters, measured with the page's scripts still in it). The notes picture-too-large, pdf-too-large and html-too-large fall into `default: return null` (packages/ui/src/components/PageCaptureOutcome.tsx:71-72).
- **What the real one does:** [V] 40 ordinary JPEG photographs make a picture over 25 MB: it is dropped (out/g7.txt in (session folder)/realtools/browser-pages). [V] A short page that carries 6 MB of data in a script: its HTML is dropped although the cleaned text is tiny (out/g14.txt, h-much-data). Then packages/library/src/capture/page-capture.ts:96 and :151 make neither details nor search text. The extension removes scripts before it measures and shrinks a large picture (apps/browser-extension/src/content/index.ts:29 and :89, screenshot.ts:219-225).
- **What the stand-in does:** render.test.ts:159 and :170 check that the part is left out; no test asks what the person reads.
- **What a person gets:** The list simply lacks "Picture saved." or "Page HTML saved." A person who does not know the three lines does not notice that a part is missing.
- **Repair:** Shrink the picture as the extension does; remove scripts before measuring the HTML. Both need no word. The approved sentences P53 and P54 wait only for proof of which parts were kept.

## 17. The stored page.html of a page in an older character set is unreadable outside the app

Harm: wrong-result. How it was found: ran it. Listed before: no (FR-115 is about reading other character sets at import)

- **What the product asks:** packages/library/src/capture/html-strip.mjs:216-232 keeps the page's own charset line, while the file is written as UTF-8 (packages/library/src/capture/browser-capture.ts:207-218).
- **What the real one does:** [V] Real pages in windows-1251 (Russian) and windows-1256 (Arabic), saved with the product's code and opened from the folder in a browser: the word "Статья" is shown as a row of wrong letters, because the file still says charset=windows-1251 (out/g9.txt in (session folder)/realtools/browser-pages). Inside the app the text is right.
- **What the stand-in does:** All fixtures say utf-8.
- **What a person gets:** Opens the kept HTML from the library's folder, or hands it on, and sees letters that mean nothing. The library is meant to be readable without the app.
- **Repair:** Write charset=utf-8 into the copy's own charset line. No word changes.

## 18. Pasted page: a consent page of ordinary length gets no note

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/page-fetch/render.ts:174 notes "looks-blocked" only below 200 characters of text. The plan expects sentence P56 for "a page with a consent banner" (docs/superpowers/plans/2026-12-03-paste-an-address.md:566).
- **What the real one does:** [V] A page "Before you continue" with the usual paragraph about partners and personal data has about 550 characters and is saved without any note (out/g3.txt, c-consent, in (session folder)/realtools/browser-pages). A full article under a consent dialog also gets none (out/g13.txt).
- **What the stand-in does:** tests/fixtures/pages/pasted/consent.html is 227 bytes in all.
- **What a person gets:** Finds a consent page in the library instead of the article, although the app listed "Picture saved.", "PDF saved." and "Page HTML saved." and nothing else.
- **Repair:** Also give the note when a dialog covers the window, or when a short page (say up to 1,500 characters) has accept or agree buttons. The present sentence stays.

## 19. Pasted address of a picture, a film or a sound: "looks empty or blocked"

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/page-fetch/fetch.ts:178 knows a file only by a started download. The sentence for a file is P57 (packages/shared/src/api/page-capture.ts:130).
- **What the real one does:** [V] The browser shows PNG, SVG, MP4 and MP3 by itself and starts no download. The app saves a web page made of its viewer, with the note that the site may need a sign-in or refuse automated browsers (out/g2.txt in (session folder)/realtools/browser-pages). PDF, zip, csv and docx are recognised rightly.
- **What the stand-in does:** packages/library/src/capture/page-fetch/fetch.test.ts:20 knows only a file with Content-Disposition: attachment.
- **What a person gets:** Pastes the address of a photograph and is told that the site blocks them and that the extension would help. A web page is stored, not the photograph.
- **Repair:** If the main answer's content type is a picture, sound or film, end as for a file (P57). No new word.

## 20. Pasted page: a web letter shape that never arrives ends in "The app's browser stopped unexpectedly" and nothing is saved

Harm: wrong-sentence. How it was found: ran it. Listed before: no (FR-904 has another cause)

- **What the product asks:** packages/library/src/capture/page-fetch/fetch.ts:287-290 turns every unknown error into "crashed"; the sentence is P63 (packages/shared/src/api/page-capture.ts:135).
- **What the real one does:** [V] The picture waits for the page's letter shapes. When a server of such files does not answer, the picture step runs into its own time limit: "crashed" after 36 seconds, nothing kept (out/g4.txt, h-font-hang-two, in (session folder)/realtools/browser-pages). A picture that never arrives is handled well.
- **What the stand-in does:** No test holds a letter file back; fetch.test.ts:31 holds an image only.
- **What a person gets:** Is told that the app's browser stopped and that the page may be too heavy. The browser was well; a foreign server was slow.
- **Repair:** If only the picture step runs out of time, leave the picture out and keep PDF and HTML, as for a picture that is too large. No word changes.

## 21. Extension: a page address over 2,048 characters is refused with the words "\"url\" is too long."

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** apps/library-service/src/routes/capture.ts:443 limits the address to 2,048; apps/library-service/src/routes/util.ts:39-44 makes the words; the popup shows them as they are (apps/browser-extension/src/background.ts:104).
- **What the real one does:** [V] The real browser gives the whole address of the tab. With an address of more than 2,048 characters, as library search pages, sign-in links and shared maps have, nothing is saved and the popup shows exactly these words (out/x1.txt, long-address, in (session folder)/realtools/browser-pages; my stand-in kept the service's rule).
- **What the stand-in does:** apps/browser-extension/e2e/stub-service.ts:164-167 takes an address of any length.
- **What a person gets:** Reads a line in the language of the program and cannot save the page.
- **Repair:** Raise the limit for this field (the whole request is limited already), or send the page's canonical address when the tab's is longer. No word changes.

## 22. Pasted page: a site with an invalid certificate, or a mistyped name, reads "The app could not open the page. Try again later."

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/page-fetch/fetch.ts:189-193 makes "no-answer" of every failed opening; the sentence is at packages/ui/src/components/PageCaptureOutcome.tsx:12.
- **What the real one does:** [V] The browser reports each cause by name (a certificate error, a name that does not exist). Both end after about 0.2 seconds with "no-answer" (out/g8.txt, s-bad-certificate and s-no-such-name, in (session folder)/realtools/browser-pages).
- **What the stand-in does:** No test has a certificate at all; fetch.test.ts:16 only cuts the connection.
- **What a person gets:** Mistypes an address, or meets an old university server with an expired certificate, and is advised to wait. Waiting never helps.
- **Repair:** Tell the two causes apart. This needs one or two new sentences from the owner.

## 23. Pasted page: the app's browser calls itself "HeadlessChrome" and names no language

Harm: small. How it was found: ran it. Listed before: no (FR-538 and FR-539 are about Find's fixed name)

- **What the product asks:** packages/library/src/capture/page-fetch/owned-browser.ts:185-188 opens its context without a name and without a language.
- **What the real one does:** [V] What a site receives: user-agent "... HeadlessChrome/159.0.8154.112 ...", sec-ch-ua "HeadlessChrome", no accept-language line at all, and navigator.webdriver is true, although the system's language was set to German; a site that chooses by that line gave its English page (out/g12.txt in (session folder)/realtools/browser-pages). [R] Public lists used to sort out programs contain the name: github.com/omrilotan/isbot src/patterns.json:140 "headless"; github.com/monperrus/crawler-user-agents "HeadlessChrome". [I] How many real sites refuse it or show another language is not measured.
- **What the stand-in does:** The test server answers everybody alike (fetch.test.ts:14-38).
- **What a person gets:** May get the English version of a site they read in German, or a page that says no to programs.
- **Repair:** Send the language of the Mac. Whether the app should give another name is a question of honesty for the owner. No word changes.

## 24. Pasted page over plain http: an answer with more than about 16 KB of header lines gives "no page"

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/capture/page-fetch/proxy.ts passes plain http through Node's own client with its usual limit for header lines.
- **What the real one does:** [V] One header of 20,000 characters, or 30 cookies of 700 characters, over http: "no-answer". The same over https is saved, because it goes through as it is (out/g8.txt in (session folder)/realtools/browser-pages). A person's own browser accepts far more.
- **What the stand-in does:** The test servers send short headers.
- **What a person gets:** A rare http page with many cookies cannot be saved. Reads "Try again later."
- **Repair:** Give the proxy's client a larger limit (maxHeaderSize, for instance 256 KB). No word changes.

## 25. Pasted page: only the first address of a name is tried

Harm: small. How it was found: inferred. Listed before: no (the plan states the choice as a limit)

- **What the product asks:** packages/library/src/capture/page-fetch/proxy.ts:383-387 looks up all addresses, checks them and takes `ips[0]`; :137-139 opens it with autoSelectFamily: false.
- **What the real one does:** [I] A person's browser tries the next address, and IPv4 beside IPv6, when the first does not answer. The app does not. On a network with broken IPv6, or with one dead server of several, the page fails here and opens in the browser. Not run.
- **What the stand-in does:** Tests use 127.0.0.1 only.
- **What a person gets:** "The app could not open the page. Try again later." for a page that opens in their own browser.
- **Repair:** Try the checked addresses one after the other, or let Node choose among the checked ones. No word changes.

## 26. Small faults of the pictures: scroll bar strips, white bands on snapping pages, a profile under an opened post, wide tables cut

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** apps/browser-extension/src/content/screenshot.ts:131-134 and :204-215; packages/library/src/capture/page-fetch/render.ts:130 (width 1280).
- **What the real one does:** [V] The tests' browser hides scroll bars; a browser that draws them (on a Mac: with a mouse, or set to always) leaves a strip with pieces of the bar down the right side of the extension's picture (out/r1.txt and out/ext/raw-plain.png in (session folder)/realtools/browser-pages). [V] On pages that snap from section to section white bands appear, because the page stops elsewhere than asked (out/x1.txt, snap). [V] A post opened over a profile: the post once, then thousands of pixels of the profile (1280 x 4636, out/x1.txt, overlay). [V] Pasted page with a table of 2,400 pixels: the picture ends at 1,280 without a note (out/g14.txt, h-wide-table). [V] At 90 and 150 % zoom hair-thin lines between the frames, no text lost.
- **What the stand-in does:** extension.spec.ts:116-180 checks size only; render.test.ts:89 expects the cut on the right.
- **What a person gets:** Pictures that look a little wrong, or lack the right side of a wide table.
- **Repair:** Hide the scroll bar during the capture; scroll in the steps the page really makes; a note for a cut on the right would need a sentence.

## 27. The same YouTube video can get a day of difference, depending on how it was captured

Harm: small. How it was found: read it in the real source. Listed before: no

- **What the product asks:** packages/library/src/capture/browser-capture.ts:132-135 takes the day as written on the page; the downloader's day is stored otherwise.
- **What the real one does:** [R] yt-dlp yt_dlp/extractor/youtube/_video.py:4698-4705: the page's date "appears to be in US/Pacific timezone", and yt-dlp turns it into the UTC day. So a video published in the evening in California has one day in the extension's record and the next day in the downloader's. [V] In a capture with both, the downloader's day wins and no false conflict is shown.
- **What the stand-in does:** tests/fixtures/pages/youtube-watch.html:18 has 09:00 in the morning, where both days are the same.
- **What a person gets:** Two records of the same video in two projects may differ by a day.
- **Repair:** Turn a page date that carries a time and a zone into the UTC day, as the downloader does. No word changes.

## Equal

- [V] Pairing: code, port, token and origin work as the app expects in Chromium 159, Firefox 162.0.2 and Firefox 128.0 (chrome-extension:// or moz-extension:// on POST, none on GET /projects, no extra question before the request); also with no test tool attached.
- [V] The extension's requests to 127.0.0.1 are allowed with its host permission; the browser's newer rule for local addresses does not stop it and no switch was needed.
- [V] Firefox: the add-on loads as a temporary one, the host permissions are given, a page is captured whole (1280 x 1869). 128 warns only about the unused `background.service_worker` line.
- [V] Two pictures a second is the browser's limit; the extension waits 550 ms. No refusal in any run.
- [V] Screens with double pixels (2560 wide) and page zoom of 90 to 150 %: the text is whole at every seam.
- [V] The extension puts the page back after a stopped capture (scroll place, hidden bars).
- [R] Another tab cannot be photographed by mistake: the right given by the click counts for one tab, and background.ts:132 checks the tab before every picture.
- [V] The copy of the page is made without loading anything again; <noscript> texts are removed on both ways.
- [V] Limits agree on both sides: 32 MB a request, 5 Mi characters of HTML, 500 links, 2,048 characters a link; the forms of post links that the extension keeps are accepted by the app.
- [V] A capture merged with the downloader: the downloader's date wins and no false conflict arises. For social posts the title comes from the page's visible text, not from old head tags.
- [V] The browser's PDF viewer reports application/pdf, as Find relies on; Find keeps its sentence for the next opening.
- [V] Page browser: https through the app's proxy, http to https, several redirects, names on the browser's built-in https list (counted as one redirect), letters of other alphabets and blanks in the address.
- [V] Files: PDF (shown or attached), zip, csv, docx and unknown types give the right sentence P57. XHTML, XML, RSS, JSON, plain text and a missing type are saved.
- [V] Dialogs: 20 alerts in a row are closed; a page that calls the print dialog, and one that then closes itself, is saved; a page rewritten after loading is saved as rewritten.
- [V] A change of the # part, and a replaceState with the same address, are accepted.
- [V] A picture that never arrives: the page is saved with "The page was still loading after 30 seconds."
- [V] 0 to 30 frames of other sites: the number of browser processes stays the same and the page is saved.
- [V] A page behind a password question (401) is saved with the note, as the plan says.
- [V] Pages in windows-1251 and windows-1256 are read rightly inside the app.
- [R] Usual head tags of news sites and blogs (og:title, author, article:published_time, og:site_name) are understood; an author given as a web address is left out.
- [V] The form of the `ps` list, with real processes, is the one that the guard reads.
- [R] The pinned browser did start and print on a Mac: example.com, in the Mac check of 12 December (docs/handoff/LEDGER.md:4603).

## Not compared

No live site was opened, on purpose. What YouTube, Instagram and Discourse do today comes from their own or other maintained public programs' source and dated reports, not from their pages; what I ran were pages of my own in that shape, and the real scripts of MediaWiki and of the Go package site. Nothing ran on a Mac: memory figures, scroll bars, the signature check and a window covered by another program are not known. The page browser here was version 159.0.8154.112, the app pins 158.0.8127.107. Edge was not run. Safari is not claimed. TikTok's names in the selectors, the hashed class names in Instagram's selectors and YouTube's present names for views, likes and comments were not compared with anything real. How many sites refuse the name HeadlessChrome is not measured. An installed (not temporary) Firefox add-on was not tried. Left out as asked: FR-986 (keeping the worker awake), FR-904 (false crash), FR-1006, FR-1007, FR-840. My programs and their output are in (session folder)/realtools/browser-pages (src and out); all ran without a network, no program of mine is left running, and no repository folder was changed.
