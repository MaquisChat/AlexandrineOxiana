# The owner's checks page: add stage 3's sentences and five questions (data only)

You change ONE file, `/home/user/AlexandrineOxiana/docs/review/mac-checks-build-23.json`, and one scratch output. You do NOT change the template. Run NO project test, NO type check, NO install and NO build; the only programs you run are the page builder and one small headless check, each at most three times. Do not use git to change anything (no commit, no stash, no push). A command a permission check refuses is not tried again in another spelling or with another tool. Remove only files you created, by exact name.

## What the page is
The owner of this project (a researcher, not a programmer) reads new sentences and answers questions on one web page, built from two files in `/home/user/AlexandrineOxiana/docs/review/`: `mac-checks-build-23.json` (the data: `build`, `ready`, `notice`, `sections`; a section has `id`, optional `kind`, `title`, `intro`, `checks`; a check is a card) and `mac-checks-page.template.html`. Built with:

`python3 /home/user/AlexandrineOxiana/docs/review/build-mac-checks-page.py /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/page/mac-checks-build-23.html`

Read the JSON's sections `sentences2` (kind `sentences`) and `decisions` (kind `decisions`) first: you add data of exactly these two shapes. Answers are stored per card `id`, so NEVER change or reorder an existing card's `id`, and never reuse one.

## 1. A new section `sentences3`, placed THIRD (after `sentences2`, before `decisions`)
- `"id": "sentences3"`, `"kind": "sentences"`.
- `"title": "To read now: the new sentences for saving a web page from its address (stage 3)"`
- `"intro"` (word for word): `"Stage 3 lets you paste a web address on the Capture screen. The app opens the page once in a separate browser that it downloads for this purpose (signed out, with nothing of yours) and saves a picture of the whole page, a PDF and the page's text. These are all the words it would add: 63 entries, 62 new and one that changes a stage 2 sentence (P28 replaces N2). The first group (P1 to P17) belongs to a small trial build whose only job is to check that the browser works on your Mac; those words go away again in a later build. No screen with these words is built until you have answered. In them, {n}, {w}, {h} and {s} are numbers, {size} is a size such as “105 MB”, {status} is the number the site answered (such as 404), {reason} is the app's own reason and {note} is the page cleaner's."`
- Its `checks`: six cards, in this order, each shaped exactly like a card of `sentences2` (`id`, `title`, `why`, `items`; an item is `{ "n", "role", "text" }`):
  1. `"id": "s3sent-1"`, title `"The trial build (P1 to P17)"`, why `"A first small build downloads the browser and makes one PDF and one picture of a public test page, so that you can confirm it works on your Mac before anything is built on it. Nothing is added to a library."`
  2. `"id": "s3sent-2"`, title `"The Optional tools screen and the first-use question (P18 to P26)"`, why `"The browser is an optional tool like the others: offered when first needed, downloaded once, checked before every use, removable."`
  3. `"id": "s3sent-3"`, title `"The Governance screen (P27 to P29)"`, why `"Saving a pasted address is its own switch in a project's rules, off until you turn it on, and it needs the legal basis for web pages."`
  4. `"id": "s3sent-4"`, title `"The Capture screen: “Save a web page” (P30 to P39, P42)"`, why `"The address box, its buttons, and what it says before anything is opened."`
  5. `"id": "s3sent-5"`, title `"What was not saved, or only partly, and why (P43 to P57)"`, why `"Refusals, limits reached, and pages that come out empty or blocked."`
  6. `"id": "s3sent-6"`, title `"Stopping, and the rest (P59 to P66)"`, why `"What the screen says when a save is stopped, by you, by a lock or by a close, and when the browser fails."`
- The `items` of each card are EVERY numbered entry of that range from the section `## New sentences` of `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-03-paste-an-address.md` (read that whole section), in the plan's order, the words copied character for character (the same quotation marks, dashes and braces). For each entry: `n` is its number ("P1"); `role` is the plan's own word for where it stands (the word after the number: "heading", "buttons", "progress", "details heading and lines", "button", "name", "purpose", "without", "notice", "missing", "activity", "offer", "outdated", "changed", "method", "need", "label and buttons", "hint", "off", "done", "legal field", "file label"; where the plan gives none, use "sentence"); for P28 the role is `"changes a stage 2 sentence (N2): label"`; `text` is everything the plan gives for that entry after the role (several quoted pieces joined as the plan joins them, with its " · " separators and its words in between, such as `— hint "…"` or `("{n} pages" for more than one)`). The unnumbered line under P39 ("Not new: …") is left out. P40, P41 and P58 do not exist: do not invent them. In the JSON the outer quotation marks of a sentence are kept as `\"`, as `sentences2` does.

## 2. Five new cards at the END of the existing `decisions` section's `checks` (after `dec-38`), exactly these
```json
{
  "id": "dec-3A",
  "title": "Stage 3, A. When a newer version of the app needs a newer browser for saving web pages",
  "why": "The app downloads one exact version of this browser and checks it before every use. A later version of the app will name a newer one, because an old browser may have known security faults, and this browser opens pages written by strangers.",
  "options": [
    { "letter": "a", "text": "Pasted addresses are refused until you download the update (about 105 MB); a sentence says so.", "recommended": true },
    { "letter": "b", "text": "The old browser keeps working, and the Optional tools screen offers the update." }
  ]
},
{
  "id": "dec-3B",
  "title": "Stage 3, B. A pasted address that answers with an error (page not found, server error)",
  "why": "Sometimes the error page is itself the evidence, for example for a post that was taken down.",
  "options": [
    { "letter": "a", "text": "Save the page as the site showed it, with a note that the address answered an error.", "recommended": true },
    { "letter": "b", "text": "Save nothing, and say why." }
  ]
},
{
  "id": "dec-3C",
  "title": "Stage 3, C. A YouTube, Instagram or TikTok address pasted into the web-page box",
  "why": "These have their own captures (“Capture links” and “Capture profile”), with their own rules and details. Opened signed out in the app's browser they mostly show a sign-in wall.",
  "options": [
    { "letter": "a", "text": "Refuse it there and point to “Capture links” or “Capture profile”.", "recommended": true },
    { "letter": "b", "text": "Save it as an ordinary web page." }
  ]
},
{
  "id": "dec-3D",
  "title": "Stage 3, D. How the PDF of a saved page looks",
  "why": "A site can have a separate layout for printing, which often leaves parts of the page out.",
  "options": [
    { "letter": "a", "text": "As on screen, with backgrounds, so that it matches the picture.", "recommended": true },
    { "letter": "b", "text": "As the site would print it." }
  ]
},
{
  "id": "dec-3F",
  "title": "Stage 3, F. Opening a project in an OLDER build of the app after “Pasted addresses” was switched on in its rules",
  "why": "An older build does not know this new way of capturing. It then cannot read that project's rules, so it refuses every change in that project, and it cannot read a pasted page's record. Nothing is damaged, and the newer build reads everything.",
  "options": [
    { "letter": "a", "text": "Accept this; the build's note says so.", "recommended": true },
    { "letter": "b", "text": "Record pasted pages under the browser extension's method instead. Older builds keep working, but a project's rules can then not allow the one and refuse the other." }
  ]
}
```
Also, in the `decisions` section: change its `title` to `"To decide now: eleven questions with lettered answers"` and its `intro` to (word for word): `"Each question has two or three answers; pick one. My recommendation is marked, with the reason in the question's text. Nothing a person can see is built on a recommendation before you have answered. A to E are about saved pages and saved comments (stage 2); 38 is about encrypted projects and comes from a fault found on 3 December; the five marked “Stage 3” are about saving a web page from a pasted address (stage 3's own question E is the same as 38)."` Change nothing else in that section.

## 3. The page's `notice`
Append to the existing top-level `notice` string one sentence (keep what is there): ` Added on 3 December, 9:10 am Central: the sentences and five questions for stage 3 (saving a web page from a pasted address).`

## Check
- The JSON parses (`python3 -c "import json; json.load(open('<the file>'))"`).
- Build the page with the command above (it prints or writes the output file; a non-zero exit is a failure to report).
- One headless check with the pre-installed Playwright (`require('playwright')` works from any directory; `chromium.launch()` needs no options; write your script into `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/page/check-stage3.cjs` and run it with `node`): open the built file by its `file://` path at a width of 420 px and at 1280 px; assert that the page shows the section titled "To read now: the new sentences for saving a web page from its address (stage 3)" with six cards, that the text of P43 and of P66 is on the page word for word, that the decisions section shows eleven cards with "Stage 3, A." to "Stage 3, F." among them, that no element is wider than the window at 420 px (`document.documentElement.scrollWidth <= window.innerWidth`), and that the browser's console shows no error other than those about the page's database being unavailable from a file (the existing checks in that folder, `check42.cjs` and `check-decisions.cjs`, show how the earlier checks treated that: read them first).
- Count check to report: the number of items in each of the six cards (expected 17, 9, 3, 11, 15, 8: P1–P17; P18–P26; P27–P29; P30–P39 and P42; P43–P57; P59–P66; total 63) — if your count differs, say exactly which numbers the plan holds and do NOT invent or drop any.

## Report (final message, at most 120 words)
The six item counts and the total; that the JSON parses and the page builds; the headless check's result at both widths; anything in the plan's sentence list that was unclear (which entry, what you did).
