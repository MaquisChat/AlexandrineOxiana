# Phase 2, first part: "Capture more, and on a schedule" — the design

3 December 2026. **APPROVED by the owner on 3 December with these answers to its decisions: 1 (a) the app downloads a browser once; 2 (a) a scheduled check may use the browser's sign-in as a capture by hand does; 3 (a) checks run only while the app is open, "for now" — running while the app is closed is to be developed later in Phase 2; 4 (a) pasted pages need their own legal basis from the start, the extension keeps working on the borrowed one with a warning; and the lighter process (Ruling R826).** Written for the owner's approval; nothing was built before it. The facts behind it are in `2026-12-03-capture-more-recon.md` (same folder); the scope the owner read is `2026-11-25-phase-2-capture-and-media-scope.md`.

## What you get

1. **A profile checks itself.** For any YouTube channel, Instagram or TikTok profile you have captured, you choose "check again: every day" or "every week". The app then does, by itself, what pressing "Capture profile" does today: it takes the new posts, notes what was edited or removed, and (if your project transcribes automatically) transcribes the new videos.
2. **You paste a web address and get the page.** A picture of the whole page, a PDF you can open in the reader and highlight, the page's text (searchable), and its details (title, author, date, site) filled in.
3. **Pages saved with the browser extension become searchable too.** Today their text is not in the search. Pages you saved before this build become searchable when you press one button for them; nothing already in your library is changed without that press.

## Why

Following a channel should not depend on remembering to press a button every week, and posts can disappear between two visits. Web pages are sources like any other, and today the app refuses them unless you use the extension.

## What it will not do (this part)

- **Run while the app is closed — not in this part; the owner wants it developed later in Phase 2.** Closing the window quits the app, as today. A check that fell due while it was closed runs once, a few minutes after you next open the library. (The specification asks for exactly this in Phase 2. A helper that runs in the background is a separate, larger piece that can only be tested on your Mac.)
- **Rebuild a saved page with its pictures inside the app.** The faithful copy is the picture and the PDF. The page's HTML is still stored with its scripts removed, as today, but not displayed.
- **Zotero's site-by-site detail readers** and the **Internet Archive save request** (both in the specification; both can follow).
- **Watches, the Research Inbox, whole-site archives** (later parts of Phase 2). The "common way to plug in search services" from the scope's groundwork moves to the part that needs it ("finding new material").
- **A scheduled check is never a way around a rule.** It is asked the same questions as a capture you start by hand, before it starts and again before anything is stored.

## What you will see

On the Capture screen, for the open project:

```
Scheduled checks
Profile                    How often    Last check                              Next check
YouTube · @channel         Every week   30 Nov — 3 new videos, 1 removed        7 Dec      [Check now] [Pause] [Remove]
Instagram · @profile       Every day    2 Dec — could not run: the protocol     3 Dec      [Check now] [Pause] [Remove]
                                        expired on 1 December
TikTok · @profile          Every week   Paused                                  —          [Resume] [Remove]
```

- You set a schedule where you capture a profile: "Check again: never / every day / every week". For a profile you captured earlier, "Add a profile" in this list sets one without capturing it again.
- "Last check" says in one line what changed: new posts, posts removed or back, edited captions, and a changed name, bio or links. Follower counts are stored but not called a change.
- When a profile's last scheduled check was refused or failed, a notice says so on every screen, so that a schedule cannot fail silently for weeks. It goes when a later check of that profile succeeds, or when you pause or remove the schedule. It is not shown while the project is locked (R30, R50).
- Times in this list are in the project's time zone if it has one, otherwise your computer's (the convention of R824: only a time marked "UTC" is UTC).
- For a web page: an address box on the Capture screen. The page's source shows the picture; "Open" opens the PDF in the reader.

## Approaches considered

**The scheduler.** (A) rebuild the Zotero sync scheduler into one shared engine now; (B) a second scheduler for captures; (C) one engine that also takes over backups, "look up again" and watched folders. **Chosen: the timing core is built once as a shared module (the tick, sleep and wake, catch-up after opening, "held" while a project is locked or read-only), and captures are its first user. The Zotero scheduler is not touched in this part** and moves onto the core later, as its own small step. Reason: the Zotero scheduler's rules are subtle and well tested (R274, R276, R289, R711); reshaping it now risks what works for no gain you would see.

**Where a schedule lives.** In the library, inside the project (it travels with the library and is sealed in an encrypted project), not on the computer. A locked project's checks do not run and nothing about them is known while it is locked; when you unlock it, checks that fell due run after a few minutes.

**How a pasted page is copied** — the owner's decision 1 below. Recommended: a browser the app downloads once (about 150 MB), used only for this. It is the one route that gives a picture and a PDF, can be tested without a Mac, and is what whole-site archives need later. The page is loaded once in that separate browser, signed out, with no access to your library, your sign-ins or your home network; nothing of it runs inside the app. For a page behind a sign-in or a consent wall, the extension stays the route: it sees what you see.

**The page's text.** Main text taken with Mozilla's Readability (the reader-view code of Firefox), falling back to the whole page's text where no article is found; stored as a new derived text kind and added to the search index under the existing rules for encrypted projects (R30). **Details** come from what the page itself declares (the existing reader for `citation_*`, Dublin Core, OpenGraph and the title), marked as "from the page".

## The parts of the how that are decided

1. **A scheduled check is a download run started through the same door as "Capture profile"**, with the options of that profile's last capture, with one difference: **a scheduled check always reads the whole profile.** An end date or a "newest N" limit from the last capture is dropped (with one, nothing new would ever be found). A start date is kept, and the form says that removed posts are then not noticed (the app notices removals only on a complete, unfiltered listing, R43). The legal basis is the one you confirm when you set the schedule. Everything a run has today holds: one run per project at a time, one capture per platform at a time (R116), failed items get an error and the run goes on (R669), the rules are asked first and before every store (R42), and the project's one-time acknowledgement for using a browser sign-in is required as today.
1a. **R116 says a profile is captured only by a deliberate action. Setting a schedule for a named profile is that action**; each check runs under it. Nothing else may start a profile capture.
2. **Nothing continues by itself after a quit** (R668) stays true. A scheduled run that was interrupted, or that paused itself because the platform said "slow down", waits for "Resume downloads" like any other; while a project has such a run waiting, its scheduled checks are held and the list says why.
3. **A due check that cannot start** (project locked, read-only, library folder gone, another run in hand) is held and tried again at the next tick; it is not recorded as a failure. **A check the rules refuse** (protocol expired, platform not approved, method off) is recorded with the engine's reason, shown in the list and in the notice, and asked again at the next due time.
4. **Due times** count from the last attempt, whether it ran, failed or was refused (as the Zotero scheduler counts), not from a weekday; a held check does not count as an attempt. After the app was closed or the Mac slept, at most one catch-up check per profile. A check that finds nothing new still writes what a capture by hand writes today (a batch, a dated profile snapshot and a report): about 52 small files of each a year for a weekly profile.
5. **Every schedule change is a governed, audited change** (R26): set, pause, resume, remove, and each check's outcome.
6. **A pasted page is its own capture method** in the rules, so a project can allow the extension without allowing the app to fetch pages, or the reverse. In a project's existing rules it is off until you turn it on, and the address box says so. Web pages get their own legal-basis category (today they fall back to "social-media", which is wrong): your decision 4.
7. **The browser, if chosen,** is an optional tool like the others (R126): offered at first use, from a pinned address with its size and hash, removable. Limits on time, page length, file size and memory; requests to private or local addresses refused by the rule the sign-in window already applies (`address_allowed` in the shell, brought over to the service); no downloads, no permissions, a fresh empty profile each time. Its temporary files go to a private temporary folder that is deleted after each capture, so that nothing of an encrypted project's page stays on the disk unsealed.
7a. **If the Mac asks for permission to read a browser's sign-in while nobody is there,** the check waits a limited time, then is recorded as "could not run" with that reason.
8. **The stored HTML** is stripped exactly as today (R99, R101, R104).

## Stages (each is a build you can try)

| Stage | What | Working days (with review) |
|---|---|---|
| 1 | Scheduled checks: the timing core, schedules, the list, the notice | 7–10 |
| 2 | Saved pages become searchable: text, search, details, the legal-basis category (works for extension captures at once) | 3–5 |
| 3 | Paste an address: the downloaded browser, the capture, its limits. Its first step is a small trial build so you can confirm on your Mac that the browser downloads and makes one PDF, before the rest is built on it. | 8–12 |

About 2.5 to 4 weeks of working time: more than the scope's 1.5–2 weeks. The code reading found that nothing can fetch an ordinary web page today, that saved pages are not viewable or searchable, and that monitoring needs its own list and the held, missed and refused cases.

## Where this departs from the specification

- **Section 5.5 asks that monitoring be limited to "profiles in the project's approved scope" and that "profiles flagged as possibly belonging to minors trigger a protocol check". Neither check exists today**, for captures by hand either: the rules know approved platforms, not approved profiles, and nothing flags minors. This design does not add them; a scheduled check obeys exactly the rules a capture by hand obeys. Listed as FR-816 for your decision.
- Details through Zotero's translators, and the Internet Archive request: later (above).

## Left to the builder

The file format of a schedule inside the project; the exact intervals' arithmetic on the two clocks (to follow the Zotero scheduler's); the name of the new capture method and legal-basis category; the browser build to pin and how the service drives it; the DOM library Readability runs on (licences must fit AGPL-3.0-or-later, R218); the wording of every new sentence (the owner sees them in the plan before they are built).

## Nobody can test this here

Real sleep and wake on a Mac; whether reading your browser's sign-in unattended makes the Mac ask for permission; whether the downloaded browser starts on your Mac; how real sites behave over weeks (slow-downs, consent banners, pages that block automated browsers). Each stage ends with a short list of checks only you can do.

## Decisions that are yours

1. **How a pasted page is copied.** (a) The app downloads a browser once, about 150 MB — recommended. (b) Fetch the page without running it: about a week less work, but no picture and no PDF, and pages built by scripts come out empty. (c) Leave pasting out for now (the extension only): stage 3 is dropped.
2. **May a scheduled check use your browser's sign-in, as a capture by hand does?** (a) Yes — recommended; without it Instagram mostly cannot be read. (b) No: scheduled checks run signed out, and a profile that needs a sign-in waits for you to press "Check now". (c) You choose for each profile.
3. **When the app is closed.** (a) Checks run only while it is open, and catch up after you open it — recommended, and what the specification says. (b) Also while closed, through a helper that stays running: much more work, and testable only on your Mac.
4. **The legal basis for web pages.** A project that requires a legal basis records one for "social-media" today, and page captures by the extension borrow it. Once web pages have their own category: (a) pasted pages need the web-page basis from the start, and the extension's captures keep working on the borrowed basis with a warning until you set one — recommended; (b) every page capture, the extension's too, is refused until you set a web-page basis (captures that work today stop until then); (c) keep borrowing the social-media basis everywhere, with a warning.

## Calls I made that you may want to check

- A scheduled check drops an end date and a "newest N" limit, keeps a start date, and uses the legal basis you confirm when you set the schedule.
- Setting a schedule counts as the deliberate action R116 requires.
- Only "every day" and "every week" are offered (no hourly checks: repeated listing invites a platform's slow-downs).
- The Zotero scheduler is left alone in this part.
- The notice about a failed check has no "seen" button: it lasts until the check works again or you pause or remove the schedule.
- Pages saved earlier become searchable only on your press.
- The faithful copy of a page is its picture and its PDF; the app does not rebuild the page with its pictures.
