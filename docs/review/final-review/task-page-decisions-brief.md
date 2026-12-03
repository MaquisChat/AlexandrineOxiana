# The owner's checks page: add a section of multiple-choice DECISIONS

You change two files and one scratch output. Run NO project test, NO type check, NO install and NO build (a long verification is using this machine); the only program you run is the page builder and one small headless check, each at most three times. Do not use git to change anything (no commit, no stash, no push). A command a permission check refuses is not tried again in another spelling or with another tool. Remove only files you created, by exact name.

## What the page is
The owner of this project (a researcher, not a programmer) answers questions on one web page. It is built from two files in `/home/user/AlexandrineOxiana/docs/review/`:
- `mac-checks-build-23.json`: the data (`build`, `ready`, `notice`, `sections`; a section has `id`, optional `kind`, `title`, `intro`, `checks`; a check is a card).
- `mac-checks-page.template.html`: the page (plain HTML, CSS and JavaScript, no framework), with the data put in where `__CHECKS_JSON__` stands. Answers are saved per card in the page's shared database (`db.doc("answers/" + id)`), shown again when the page is opened, and listed by the "Copy my answers" button.
- Built with: `python3 /home/user/AlexandrineOxiana/docs/review/build-mac-checks-page.py /tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/page/mac-checks-build-23.html`
Read the whole template first, above all how a section of `kind: "sentences"` is drawn, how an answer is saved, loaded, shown as saved or failed, and printed by "Copy my answers".

## What to add
A new section kind, `"decisions"`: each card is one question with lettered options, of which the owner picks ONE, and an optional note.

1. **Template.** For a section with `kind: "decisions"`, a card shows: its title (the question); its `why` text; the options as a group of radio buttons (a real `<fieldset>` with a `<legend>`, each option a `<label>` holding the input, the letter in bold, the option's text, and, where the option has `"recommended": true`, the words "recommended" after it, not by colour alone); below them the same optional note field the other cards have. Picking an option saves at once, in the same document `answers/<card id>` and with the same saved / not saved messages as the other cards; the chosen letter is stored in a field named `choice` (keep every other field name the existing cards use, e.g. for the note and the time). When the page is opened again the saved choice is shown checked. An option can be changed; there is no way to "un-answer" (as for the other cards, unless they have one: then the same). "Copy my answers" prints a decision as `<card id> <card title>: (<letter>) <option text>` plus the note. The counter of answered cards, if the page has one, counts a decision as answered when a choice is saved.
   - Rules of this project's pages: colours only from the CSS variables the template already defines (light and dark both work); every piece of text from the data is put on the page with `textContent` (never `innerHTML`); it must work at a phone's width (420 px) with no sideways scrolling; keyboard use works (radio groups are native inputs).
   - Change nothing about how the existing kinds are drawn or saved.

2. **Data.** In `mac-checks-build-23.json` add ONE new section, placed THIRD (after `sentences2`, before `start`), exactly this (text word for word; do not improve it):

```json
{
  "id": "decisions",
  "kind": "decisions",
  "title": "To decide now: six questions with lettered answers",
  "intro": "Each question has two or three answers; pick one. My recommendation is marked, with the reason in the question's text. Nothing a person can see is built on a recommendation before you have answered. A to E are about saved pages and saved comments (stage 2); 38 is about encrypted projects and comes from a fault found on 3 December.",
  "checks": [
    {
      "id": "dec-A",
      "title": "A. Which saved pages get their text in the search?",
      "why": "The text of a page saved with the browser extension becomes searchable. A saved Instagram or TikTok page also shows comments, and their text would then be searchable without the rules for comments (question C).",
      "options": [
        { "letter": "a", "text": "Web pages only (articles, reports, any page that is not a social post).", "recommended": true },
        { "letter": "b", "text": "Also the pages of social posts saved with the extension." }
      ]
    },
    {
      "id": "dec-B",
      "title": "B. What does the button “Make saved pages searchable” add to pages saved earlier?",
      "why": "Pages saved before this build become searchable only when you press one button. The design says the press only adds; filling in details changes what those sources show.",
      "options": [
        { "letter": "a", "text": "Their text only.", "recommended": true },
        { "letter": "b", "text": "Their text, and also the title, author, date and site the page itself declares (each marked as “from the page”)." }
      ]
    },
    {
      "id": "dec-C",
      "title": "C. How are commenters' names treated?",
      "why": "Saved comments are other people's words and names. They will be shown with their post and their text becomes searchable.",
      "options": [
        { "letter": "a", "text": "Names are never searchable. They are shown, except in a project whose rules replace names: there they read “Commenter 1”, “Commenter 2”…", "recommended": true },
        { "letter": "b", "text": "Names are never searchable, and are shown by name in every project." },
        { "letter": "c", "text": "Names are never shown: always “Commenter 1”, “Commenter 2”…" }
      ]
    },
    {
      "id": "dec-D",
      "title": "D. Comments of videos saved before this build: when do they become searchable?",
      "why": "Comments you already saved are in the library but not in the search. Making them searchable rebuilds the search index; nothing in the library itself changes.",
      "options": [
        { "letter": "a", "text": "By themselves, the first time the library is opened after the update.", "recommended": true },
        { "letter": "b", "text": "Only after you press a button, as for saved pages." }
      ]
    },
    {
      "id": "dec-E",
      "title": "E. Where does the warning show that web pages are saved under the social-media legal basis?",
      "why": "Until you record a legal basis for web pages, pages saved with the extension borrow the one for social media (your earlier answer). The warning says so.",
      "options": [
        { "letter": "a", "text": "In the extension with each saved page, and on the project's Governance screen.", "recommended": true },
        { "letter": "b", "text": "There, and also as a notice on every screen until a legal basis for web pages is recorded." }
      ]
    },
    {
      "id": "dec-38",
      "title": "38. Where may the app keep an UNSEALED working copy while it works on a file of an encrypted project?",
      "why": "The programs that transcribe a recording, read a scanned PDF or make a viewing copy cannot read a sealed file. For the length of a job (an hour for a long interview) an unsealed working copy has to exist somewhere. Today it lies in the library's own temporary folder. Whatever you choose, locking the project will end the job and remove the copy at once.",
      "options": [
        { "letter": "a", "text": "Inside the library's own folder, as now. The copy never leaves the disk the library is on: good for a library on an encrypted external disk, bad for a library in a folder that a sync service copies (iCloud Drive, Dropbox, a network share), because the unsealed copy can be copied away." },
        { "letter": "b", "text": "In a private folder on this computer, outside the library, removed when the job ends, when the project is locked and at every start of the app. A synced or shared library folder then never holds an unsealed copy; the price is that the copy is on the computer's own disk for the length of the job.", "recommended": true },
        { "letter": "c", "text": "As (a), and the app warns when a library that holds an encrypted project lies in a folder that a sync service copies." }
      ]
    }
  ]
}
```

   Also change the page's `notice` in the JSON to: `Build 23 is not out yet, so please do not start the Mac checks: I will say in the chat when it is ready. The first three sections (the new sentences of stage 1 and of stage 2, and six decisions) can be answered now.` If the template's own fixed text says how many sections can be answered now, make it agree.

## Acceptance
- The builder runs and prints a count of checks 6 higher than before (it printed 44 before; say what it prints).
- A headless check (write `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/page/check-decisions.cjs`, modelled on `check42.cjs` in that folder; `require('playwright')` works from there and `chromium.launch()` needs no options) opens the built file at 420 px wide and reports: no page error and no console error other than the database being unreachable from a file (as `check42.cjs` shows today for the unchanged page: run it once first to learn what is normal); six fieldsets in the decisions section; 15 radio inputs in all (2+2+3+2+2+3 … count them from the data and say the number); exactly six options marked "recommended"; no element wider than the viewport; clicking an option does not throw (saving will fail from a file: the page must then show its usual "could not be saved" message, not break); the existing sections still show the same number of cards as before.
- `git -C /home/user/AlexandrineOxiana status --short` shows exactly the two files under `docs/review/` as modified, nothing else.

## Report (your final message, at most 150 words)
What you added to the template (the function names), the field names an answer of a decision is saved under (an example document), what the builder and the check printed, and anything that is uncertain. No file dumps.
