# "Capture more, and on a schedule" — fact-finding

3 December 2026. Code read on `kg-join`; nothing run. Pointers [A1]… below; *(gk)* = general knowledge, to check.

## 1. Today

### Piece 0: schedules and search services

- **Five timers, not one scheduler:** Zotero sync [A1]; backups (hourly, catch-up at opening) [A2]; "Look up again" (10 min) [A3]; watched folders [A4]; the media sweep [A5]; each started and stopped by hand [A6].
- **The Zotero scheduler** [A1]: one 60-second timer, re-armed after each pass, starting runs only through the manual door (R274 d).
  - *Closed when due:* nothing runs; one catch-up run at least 2 minutes after opening.
  - *Asleep:* one pass on waking; wall and steady clocks both read, the longer counts, 5-minute steady floor (R276 c).
  - *Locked, read-only, moving, shutting down:* "held", nothing started or recorded, retried next tick (R274 a) [A7]. A gone folder also reads "held"; no test names it.
  - *Settings:* per computer (`<appConfigDir>/zotero-sync.json`); 30, 60 or 240 minutes: **no "weekly"** [A8].
  - *Tests:* fake timers on both clocks; a sleep is the wall clock jumping [A9].
- **Find asks three search services, not two:** Crossref, OpenAlex and, with a key, Elicit, chosen by one hard-coded expression [A10]. Copy-finding (Unpaywall, arXiv, Europe PMC…) is a separate list [A11]. **No `SearchProvider` interface exists** (SPEC §2.2). Every host is on a fixed list [A12].

### Piece 4: profiles

- **A re-capture is pressing "Capture profile" again.** Every profile capture is now a **download run** [A13]: journaled, one per project at a time, carries on after sleep. After a quit it shows "interrupted" with **Resume downloads**; never resumed by itself (R668) [A14].
- **What it compares** [A15]: new posts (only these downloaded); edited captions; posts back; posts gone, only on a whole listing (R43). Deleted posts are never taken again (R44).
- A dated **profile snapshot** (bio, counts, links) is stored each run [A16], but **nothing compares two snapshots or shows the difference.**
- **The rules, checked first** [A17, A18]: one audited `capture` decision, then `store` (legal basis; comments always need one). The engine checks method enabled, protocol number if required, approval start and expiry, platform in the protocol's list. **No "profile within approved scope" check and no minors check**, though SPEC §5.5 names both. The decision is asked again before every store; a change ends the run with `POLICY_CHANGED`.
- **Results are shown** as one line in the Capture queue ("Finished: 3 new posts saved, 1 post no longer on the platform…") [A19], kept at most an hour [A20]; in the downloads and problems lists; and in a report file [A21].
- **Every run writes a batch, a snapshot file and a report, even with no news** [A21]: about 52 of each per profile per year if checked weekly.

### Piece 1: web pages

- **The app refuses plain web pages.** Capture takes only YouTube, Instagram and TikTok addresses [A22]. No service module fetches an arbitrary address; the two download modules use fixed host lists [A12, A23].
- **The extension** (on the researcher's click only, R110) sends a stitched full-page PNG of at most 30,000 px [A24] and the HTML with scripts removed [A25].
- **Stored:** the HTML re-stripped with parse5 to a fixpoint (R101, R104) [A26]; both files as originals of a `webpage` source, method `browser_capture` [A27]. No PDF, no readable text, no images, styles or fonts, no details beyond the extension's. The legal basis falls back to the **"social-media"** category [A27].
- **The stored HTML is shown nowhere.** `SnapshotFrame` exists [A28] but no screen uses it; the source screen shows only the screenshot [A29].
- **It would not look faithful if shown:** the stripper drops all `data:` addresses [A30], remote ones lose their queries, and the frame loads nothing from the network [A28], so pictures and fonts never appear. A faithful copy needs stored resources and either a relaxed `data:` rule or a viewer serving stored files as `blob:`.
- **Scripts never run:** stripped twice; a sandboxed `blob:` frame with `script-src 'none'` (R101, R105, R109).
- **Search:** one full-text table of title, creators, container and "extracted text" (newest derived `ocr-text` and `transcript`) [A31, A32]. **A new text enters by being a derived asset of a kind added to that list.** Encrypted projects index in memory only (R30).
- **An HTML details reader exists** (Highwire `citation_*`, Dublin Core, OpenGraph, `<title>`, body text), offline, for attached files [A33].

### The desktop shell

- **Closing the last window quits the app**, service and worker included [A34]. No menu-bar icon, no login item: **nothing runs while the app is closed.** During downloads the service keeps the Mac awake with `caffeinate -i` (not with the lid closed) [A35].
- **First-use downloads** (R126, pinned by address, size, hash): yt-dlp, deno, ffmpeg, gallery-dl, speech models [A36]; no Mac tesseract [A37].
- **No headless browser ships**; Playwright is test-only [A38].
- **The Mac's own web view already loads outside pages in one place: the "sign-in window"** [A39], an isolated window with its own data store that fetches one PDF. It is 5,592 lines and took many rulings (R325–R360).
- **The service cannot ask the shell anything** (it only receives lines [A40]), so a web-view capture starts from the open window. The command line's `capture-profile` [A41] seems not to ship.

**Against the scope document:** three search services, not two; snapshot differences recorded but not shown; extension snapshots not viewable and pictureless; nothing fetches arbitrary pages; no "weekly" interval.

## 2. What the specification asks

- **Piece 0:** "SearchProvider — the search side of a capture provider …; returns candidate items without capturing them" (§2.2). Watches run "on a schedule (hourly / daily / weekly)" (§5.7). "Phase 2: on the desktop while the app is open (missed runs catch up on next launch)" (§5.7, of agents). Tests cover "schedule catch-up" (§10).
- **Piece 4:** "Optional scheduled monitoring (e.g., weekly) for profiles in the project's approved scope"; "Profiles flagged as possibly belonging to minors trigger a protocol check before capture" (§5.5).
- **Piece 1:** "Browser extension or pasted URL; full snapshot (HTML + rendered PDF/image), readable text, metadata via Zotero's open-source translators; optional Internet Archive save request" (§5.1). §5.6 (site archive) adds "readable text (indexed for search in all languages)" and "Chromium via Playwright".

## 3. Rulings that bind

- **R26:** every change crash-safe, governed and audited (schedules, results, snapshots).
- **R30, R50:** nothing identifying about a locked project in memory; encrypted index content in memory only.
- **R41 I3 / R668:** an interrupted download resumes only on a person's press, rules asked again.
- **R42:** the capture decision is asked again before storing.
- **R43, R44:** gone posts only on a complete listing; deleted posts never taken again.
- **R99 I8:** web pages stripped like platform snapshots, platform "other".
- **R101, R104, R105, R109:** archived HTML only in the sandboxed `blob:` frame, stripped to a fixpoint, 5 MB. **Forbids replaying stored scripts; its `data:` rule is why pictures vanish.**
- **R110:** the extension acts only on a click: **no scheduled work.**
- **R116:** one capture per platform at a time; profiles only by the deliberate action.
- **R126, R164:** optional tools only when chosen, from pinned addresses; a browser would join them.
- **R14:** only four metadata services are exempt from declaring where data goes.
- **R274, R276, R289, R711:** the Zotero scheduler's rules (no-run when held, interval by its own count, "not before", a Stop holds an interval, 5-minute floor, test switches only in test mode, a lock ends the pass). A shared scheduler must keep them.
- **R668, R669:** one run per project at a time; failed items get an error and the run goes on; one "Resume downloads"; **nothing continues by itself after a quit.**
- **R218:** AGPL-3.0-or-later; any browser or extractor must fit.
- **R824:** owner's approval of a design before building.

## 4. Ways to build each piece

### Piece 0: the scheduler

- **A. Turn the Zotero scheduler into a shared engine** that Zotero, profile checks and later watches register with. Moderate cost; risks regressions in subtle, well-tested rules.
- **B. A separate scheduler for captures**, copying Zotero's pattern. Cheapest, but two schedulers to keep in step.
- **C. One scheduler that also absorbs backups, "Look up again" and the watched folders.** Dearest; touches five tested areas.

**Where schedules live:** in the library per project (travels, sealed when encrypted), or per computer like Zotero's (a copied library does not start checking on a second Mac). **Missed while closed:** run once after opening; show "missed — check now?" (closest to R668); or skip. **Running while closed** needs a menu-bar or login helper: a new way of running the shell, Mac-only to test. The command line does not ship, so cron is not open.

### Piece 0: search services

- **A.** One interface over today's three services; small, pays off at the watches. **B.** Postpone: pieces 4 and 1 need none.

### Piece 4: monitoring

- **The run:** a download run started by the scheduler with the last manual options; held while locked or read-only; refused, recorded and said when the protocol expired or the platform left the list.
- **Media:** full (gigabytes possible, plus automatic transcription) or details only, with "Download the new ones".
- **"Changed":** some of new, gone and returned posts, edited captions, changed bio/name/links (stored, so comparable), follower counts (noisy).
- **Shown:** (a) the Capture queue (forgets after an hour); (b) a lasting library-screen notice; (c) a per-project "Monitoring" list (last check, next, changes); (d) the report only. The Inbox comes later.
- **Risks:** unattended cookie reads may raise a Keychain prompt *(gk)*; repeated listing invites slow-downs (R668's waits apply); no-news runs pile up files.

### Piece 1: the faithful copy

1. **Browser downloaded at first use** (Chromium via Playwright, about 150 MB, more unpacked; Apache/BSD *(gk)*). Renders the live page (the stored copy keeps no scripts), scrolls lazy pages, gives a full-page PNG, a real PDF, a single-file copy *(gk)*. Schedulable, testable on Linux, reusable for site archives. Costs a pinned tool, a driver, time/size/memory limits; risks Gatekeeper *(gk)* and updates. Variant: drive an installed Chrome or Edge (no download; not always present).
2. **Mac web view via the shell** (hidden isolated window): PDF, picture, `.webarchive` *(gk)*, nothing to download. Dearest: shell code on the sign-in window's scale, Mac-only, **untestable in CI** (R458); starts only from the open window.
3. **Extension only, improved** (store resources, text, PDF from the screenshot): small; no pasting, no schedule (R110).
4. **Plain fetch, no scripts** (HTML, images, styles, fonts): small–medium; needs an address rule refusing private networks (like `address_allowed`); script-built pages come out blank; no picture.

**Format kept** (the PDF and PNG sit beside it in every case):
- (a) one self-contained HTML, which needs R101's `data:` rule relaxed for images and fonts;
- (b) HTML plus resource files served as `blob:` at display, with no rule change;
- (c) MHTML or `.webarchive` as an original, for other programs only;
- (d) WARC/WACZ, which piece 2 needs anyway.

### Piece 1: readable text, search, details

- **Text:** (a) Mozilla Readability, main text only *(gk: Apache-2.0)*; (b) the existing whole-page reader [A33], clutter included; (c) trafilatura in the worker *(gk: check licence)*; (d) the rendering browser's own text.
- **Search:** store the text as a new derived kind (for example `page-text`) and add it to [A32], keeping R30.
- **Details:** (a) the existing HTML reader [A33]; (b) Zotero's translators, per-site code making its own requests *(gk)*; (c) (a) now, (b) later.
- **Governance:** reuse `browser_capture` or add a method; web pages need their own legal-basis category.

## 5. What only the owner can decide (for the owner)

1. **When the app is closed, should weekly checks still happen?**
   (a) Only while it is open, as the specification says. Simplest.
   (b) Also when closed, through a small helper left running. Much more work, and only checkable on your Mac.
2. **A check fell due while the app was closed. On opening:**
   (a) it runs once by itself after a few minutes;
   (b) the app says "1 check was missed" and waits for your click, like "Resume downloads";
   (c) it waits for the next due time.
3. **What a weekly check saves:**
   (a) new posts in full, with transcription if your project does that automatically (can be large);
   (b) only their details, with a button to download;
   (c) your choice per profile.
4. **What counts as "changed":**
   (a) new and removed posts;
   (b) also edited captions and a changed bio, name or links;
   (c) also follower counts, which change constantly.
5. **Where you see results:**
   (a) a "Monitoring" page listing each profile, its last and next check and what changed;
   (b) a notice on the library screen;
   (c) both;
   (d) only the written report.
6. **How faithful page copies are made:**
   (a) download a browser of about 150 MB at first use: best quality, works on a schedule, serves site archives later;
   (b) use your Mac's own browser engine: nothing to download, slower to build, testable only on your Mac;
   (c) the browser extension only: small, but no pasting addresses into the app;
   (d) fetch pages without running them: small, but some come out blank and there is no picture.
7. **Should copied pages show their pictures?** By loosening one safety rule for pictures and fonts, or by a little more building.
8. **Page details:** (a) read from the page now, or (b) Zotero's site-by-site readers, which take longer.
9. **Offer to ask the Internet Archive to save each page?** That sends the address to an outside service.
10. **May a weekly check use your browser's sign-in?** Your Mac may ask permission with nobody there to answer, and platforms may notice.

## 6. Risks, and what cannot be tested without a Mac or the real websites

- **Unproven on the owner's Mac:** a real capture, transcription, extension capture (Task 55).
- **Mac only:** real sleep and wake, `caffeinate`, the Keychain prompt, WKWebView capture (R458), Gatekeeper and a downloaded browser, any background helper. GitHub's Mac runners are often unavailable (R552, R630).
- **Real websites only:** slow-downs over weeks, consent banners, lazy pages, sites blocking automated browsers; fixtures prove logic only.
- **Disk growth** from weekly full media; **Zotero regressions** if its scheduler is reshaped.
- **Arbitrary hosts** (copy options 1, 4) are new network reach needing address rules.

## 7. Rough size

Days of work at the recent pace, including review and hardening. Assumes Linux end-to-end tests and one Mac check at the end.

- **Scheduler:** B 3–4; A 5–7; C 8–10.
- **Search interface:** 2–3, or 0 if postponed.
- **Monitoring** (after the scheduler): 4–6. Its screen, the held, missed and refused cases, and the change summary make it more than the scope's "small".
- **Page snapshots:** viewing with pictures 2–3; text and search 2–3; details from HTML 1–2; the copy: plain fetch 4–6, downloaded browser 8–12, Mac web view 12–18, extension only 2–3; Zotero translators +6–10; Internet Archive +1–2.
- **The whole part:** about 2 weeks (plain fetch, B) to 3 (downloaded browser, A), above the scope's 1.5–2, chiefly because snapshots are not yet viewable.

## 8. Things I could not find out

- Whether the Zotero scheduler is stopped, not only "held", while the library folder is gone.
- A Mac Chromium's real size today, and whether it runs on the owner's Mac without our signature.
- Whether reading cookies unattended raises a Keychain prompt there.
- The current licences of trafilatura and of Zotero's translation server.
- Whether the command line will ever ship with the Mac app.
- Any ruling on where Phase 2 schedules should live.

## Appendix: file:line pointers

Relative to `.claude/worktrees/kg-join`.

- A1 `apps/library-service/src/zotero-sync-scheduler.ts:1-32`, `:35-40`, `:137-149`, `:205-252`
- A2 `apps/library-service/src/state.ts:1363-1367`, `:3144-3160`; `apps/library-service/src/server.ts:227`
- A3 `state.ts:338`, `:3357-3361`
- A4 `packages/library/src/import/watch.ts:2572`
- A5 `apps/library-service/src/media.ts:256`
- A6 `state.ts:1321-1381`, `:1570-1620`, `:1799`
- A7 `apps/library-service/src/routes/zotero-sync.ts:310-341`, `:354-366`; `state.ts:567-569`
- A8 `packages/library/src/import/zotero-sync-settings.ts:6`, `:132-138`
- A9 `apps/library-service/src/zotero-sync-scheduler.test.ts:87-93`
- A10 `packages/library/src/find/search.ts:4-6`, `:22-27`, `:501-503`; `find/elicit.ts:1-21`
- A11 `packages/library/src/find/free-copy.ts:1-25`
- A12 `packages/library/src/lookup/http.ts:1-25`
- A13 `apps/library-service/src/routes/capture.ts:253-282`
- A14 `apps/library-service/src/downloads.ts:9-21`; `packages/library/src/capture/download-run.ts:1-25`; `packages/library/src/lists/run-journal.ts:1-15`; `packages/library/src/job-journal.ts:107`
- A15 `packages/library/src/capture/profile-capture.ts:1-46`
- A16 `profile-capture.ts:713-715`; `capture/profile-snapshot.ts:1-30`
- A17 `profile-capture.ts:378`, `:436-460`, `:567`
- A18 `packages/core/src/governance/engine.ts:195-222`; `packages/core/src/governance/schema.ts:244`
- A19 `packages/ui/src/components/CaptureQueue.tsx:43-57`
- A20 `packages/ui/src/screens/Capture.tsx:1394`
- A21 `profile-capture.ts:565`, `:885-897`
- A22 `packages/library/src/capture/errors.ts:48`; `capture/link-capture.ts:726`
- A23 `packages/library/src/find/fetch-file.ts:1-30`
- A24 `apps/browser-extension/src/content/screenshot.ts:1-13`
- A25 `apps/browser-extension/src/content/index.ts:21-37`
- A26 `packages/library/src/capture/browser-capture.ts:126-139`; `capture/html-strip.mjs:1-18`, `:336-338`
- A27 `browser-capture.ts:146-157`, `:180-219` (type 192, legal category 184, provenance 205-213); `packages/library/src/repo/sources.ts:470`; `routes/capture.ts:412-438`
- A28 `packages/ui/src/components/SnapshotFrame.tsx:16`, `:31-40`
- A29 `packages/ui/src/screens/SourceDetail.tsx:4-5`, `:173`
- A30 `html-strip.mjs:9-14`, `:113`
- A31 `packages/library/src/index/migrations/0001.sql:158-169`; `packages/library/src/index/db.ts:132`
- A32 `packages/library/src/index/load.ts:65-90` (kinds at 71)
- A33 `packages/library/src/extract/html.ts:1-5`; `extract/names.ts:110`
- A34 `apps/desktop/src-tauri/src/lib.rs:11-18`, `:476-525`
- A35 `apps/library-service/src/keep-awake.ts:1-12`
- A36 `services/media-worker/ao_worker/toolpins.py:1-10`, `:140-215`, `:236-264`; `services/media-worker/pyproject.toml:9-25`
- A37 `toolpins.py:192-199`
- A38 `apps/desktop/package.json:20`; `packages/ui/package.json:39`
- A39 `apps/desktop/src-tauri/src/library_window.rs:1-49`
- A40 `apps/desktop/src-tauri/src/service.rs:1-15`
- A41 `apps/cli/src/index.ts:90`; `apps/desktop/scripts/build-sidecars.mjs:1-3`
