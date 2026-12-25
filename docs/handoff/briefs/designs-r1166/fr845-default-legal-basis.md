# A default legal basis for files you add yourself (FR-845, decision 41 a)

Design paper, 25 December 2026. It replaces the paper of 16 December, which is lost (R1166).

Code read: `/home/user/wt/page` at `af85a1f8`. The next line is `wip/r1165-line` at `7a5e16ac`. Of the files named here only three differ there: `GovernanceSettings.tsx` (about 300 lines), `routes/governance.ts` and `errors.ts`. Every statement with a file and line was read in the code. "(inferred)" marks what I conclude from it. I ran nothing.

"A usual project" means one made with the "New project" box as it opens: it holds identifiable information, and no compliance profile is ticked.

## 1. In short

- The "New project" box gets one more field, "Default legal basis for files you add yourself", shown while "This project holds identifiable information about people" is ticked.
- A person who fills it in can add files at once.
- They may leave it empty; files are then refused, as today, but the refusal says where to set it.
- The same field is on the Governance screen, where it can be set, changed or emptied at any time, and setting or changing it asks for a reason.
- The text is written into the record of each new file; files already in the project keep what they have.
- A watched folder tries its refused files again as soon as the default is saved.
- Nobody has to switch off a rule any more just to add a file.
- One question is open: does the one field also count for imports from Zotero, a reference file, Calibre, and a camera or phone folder?

## 2. What the owner has already decided

- The decision, 8 December: "(a) Add a field for it: “Default legal basis for files you add yourself” on the Governance screen and in the “New project” box when the project holds identifiable information; the refusal then says where to set it." (`docs/review/owner-answers-2026-12-08.md:57`, also `:22`; Ruling R935, points 4 and 7.)
- So these are settled: the field, its label word for word, its two places, and that the refusal says where. The field may be left empty (inferred: the decision still expects a refusal).
- How it was put to them: the project "refuses every file you drop, attach or import", "a person sets it once", and "the new words come to you first" (`docs/review/final-review-for-the-owner.md:2126`).
- Asking at each add was choice (b). It was not chosen.
- It counts as a fault, not a wish (R903, deciding R898 point 4).
- The refusal's closing sentence goes to the owner for its wording, and that task takes the full process (R1090).
- I found no later change of decision 41 in the ledger, the plan or the briefs. (R1090 also speaks of a "decision 41 b". That is the plan for earlier comments, another matter.)

## 3. What happens today

**The cause, in three steps.**

1. A usual project is made with the default rules. They say that a legal basis is needed, and hold none (`packages/core/src/governance/schema.ts:246`). The box for identifiable information starts ticked (`packages/ui/src/screens/NewProject.tsx:220`).
2. The rules then refuse to store anything identifiable without a basis: "Record a legal basis for identifiable data before storing it" (`packages/core/src/governance/engine.ts:251-253`).
3. A file gets its basis only from the line `manual-upload` in the project's rules file (`packages/library/src/import/common.ts:54`, `:77-97`). The Governance screen has fields for social media, web pages (`GovernanceSettings.tsx:1099-1117`) and typed references (`:1287-1350`). It has none for files.

The app already reads and uses that line. Only the field is missing, and a refusal that says where to go.

**Every way a file comes in.**

| Way | Where its basis comes from | In a usual project today |
|---|---|---|
| Drop, or add by path, on the Library screen | the `manual-upload` line (`import/attach.ts:253`, `:384`) | refused: "Not added: Record a legal basis …" (`Library.tsx:132`, `:1384`) |
| Watched folder | the same (`import/watch.ts:2098`) | refused, listed under "Show files that did not come in", and **not tried again** (see 4.4) |
| Import: folder, ZIP archive | the same (`import/bulk/run.ts:570-584`) | refused at "Scan" (`:3334`) and at the start (`:3083`) |
| Import: Zotero, reference file, Calibre, camera or phone folder | a line of its own for each kind: `zotero-import`, `refman-import`, `calibre-import`, `device-import` | **refused too**, and no screen has a field for these lines either |
| Zotero sync | `zotero-import` | refused: "This project's rules do not allow this sync. Change them in the project's Governance settings." (`packages/shared/src/api/zotero-sync.ts:233`) |
| Command line, `ao import` | as the imports above | refused with exit code 2 (`apps/cli/src/commands/import.ts:216`). No command adds a single file |
| Signed consent form, Fieldwork screen | the `manual-upload` line (`consent-docs.ts:139`). A form always counts as identifiable (`:165`) | refused, and the screen says only "This project's rules do not allow that." It leaves the reason out (`Fieldwork.tsx:263`) |
| A file put onto a source that exists; "Bring in the new version" of a watched file | that source's own basis (`attach.ts:250-251`, `watch.ts:2682`, `:2875`) | works if the source has a basis |
| Again after a refusal | read afresh each time | a drop is dropped again. A refused import leaves nothing behind (`run.ts:3083` comes before `:3085`). Items refused while an import runs are tried again if it is resumed (`:982`). A finished import cannot be resumed (`:3146`), so the person imports again |

Only the drop and the folder's "Scan" have been seen refused in the running app (R903). The other rows are read in the code.

Not touched by this fault: captures, web pages and comments (they have their own fields), references typed into Find (own field, own sentence), and approval documents (stored as not identifiable, `protocol-docs.ts:173`).

## 4. The design

### 4.1 The field on the Governance screen

- Place: card "Capture methods" (`GovernanceSettings.tsx:628`; next line `:754`), group "How sources may come in from files and other programs" (`:1125-1128`; next line `:1261-1264`), under its five boxes.
- It is the same kind of field as the two web defaults (`:1099-1117`). It is taken over when the person leaves it or presses Enter. It holds at most 2,000 characters.
- It writes the line `consent.defaultLegalBasis.manual-upload`. Everything else in the rules file is kept, comments included (`governanceModel.ts:335-338`).
- Setting or changing it loosens the rules, so it asks for a reason (`packages/core/src/governance/merge.ts:254-257`). Emptying it asks for none. Both are as for the web defaults.
- An older rules file may hold the text under the old name `manual_upload` (`schema.ts:367-377`). The field then shows that text, because it is the one in use. A change writes the new name. Emptying removes both names, or the old one would come back into use.
- The field is off, with the reason the screen already gives, when the project is locked, the library is read-only, or the rules cannot be read.

### 4.2 The field in the "New project" box

```
[x] This project holds identifiable information about people
      Names, faces, voices or anything else that identifies a person. …
      Default legal basis for files you add yourself
      [                                                        ]
      For example: Public task, GDPR Art. 6(1)(e). If you leave this empty, …
[x] Encrypt this project
```

- It shows only while the first box is ticked (`NewProject.tsx:599-605`).
- The app never fills it in. It may stay empty.
- Its text goes into the rules the project is made with (`newProjectRules`, `:61`). Left empty, those rules are letter for letter what they are today. A text of spaces or invisible characters counts as empty.
- No reason is asked. Nothing is loosened, because the project has no earlier rules. The command line does the same for its own default (`apps/cli/src/commands/project.ts:37`, `:50`).
- If the person unticks the first box, the text is not sent. If they tick it again, the text is still there. It also stays after a refused create or a lost answer. Only passphrases are cleared.

### 4.3 The refusal says where

- The engine's own sentence stays as it is: in the engine, the audit log, an import's record, captures, and later changes to old sources. The app compares it word for word in one place (`packages/ui/src/components/PastePage.tsx:104`), and many tests hold it.
- A new sentence takes its place on the screen only when all three are true: the rules refused a NEW file, no default is set for it, and the same file with a basis would not be refused for that.
- The code finds this out by asking the engine a second time with a basis given. It never compares sentences. Find does the same today (`find/runner.ts:1473-1486`).
- It is not said when a file goes onto a source that has no basis of its own. The default would not help there.
- Drop and watched folder: the sentence stands after "Not added:" and after the file's name.
- Import and signed consent form: the service sends the new sentence as its message, with no second reason. So it is said once. (Saying the same thing twice was the complaint in FR-847.) The Fieldwork screen shows the message only, so this mends its bare refusal too.
- Command line: the same sentence alone. The exit code stays 2.

### 4.4 Watched folders look again

- Today a refused file is not looked at again until the file changes or the app is opened again (`watch.ts:1771`). The list made every five minutes passes it over as well (`:150`, `:1659`). A save of the rules tells only Find (`apps/library-service/src/routes/governance.ts:241-242`).
- Without a change here, the folder's list would go on saying "set a legal basis" after the person has set one.
- Design: after each successful save of the rules, the service tells the project's watched folders. Each folder first asks the rules once, without an entry in the audit log (`wouldRefuse`, `packages/library/src/repo/repo.ts:1169`). If they still refuse, nothing happens. If they allow it, the files the rules had refused go through the usual steps again. Files with another problem are left alone.
- This is kept in memory only. It needs no new word. Find already works this way (R282 f, FR-796).

### 4.5 Every state that matters

| State | What happens |
|---|---|
| First use | Filled in: the first file comes in. Empty: the refusal says where. |
| A project made before, without the field | Refused as today until somebody sets the default. The app fills nothing in and changes no rules file by itself. |
| Files refused before | Nothing of them was stored: the rules are asked before the file is read in full (`attach.ts:492`, then `:495`). The person adds them again. A watched folder does it by itself (4.4). |
| The requirement is switched off | Nothing is refused. The default can still be set, and it is written into each new file's record (`common.ts:95` does not look at the requirement). |
| No identifiable information | The "New project" box shows no field, and files come in. Signed consent forms are the exception (see 3). Their refusal sends the person to the Governance field. |
| A source with its own basis | Setting, changing or emptying the default never touches it. A record's basis cannot be changed at all (`repo/sources.ts:158`, `:825`). |
| Encrypted and locked | The field is off. The default stands in the rules file, which can be read without the passphrase, like every rule (`repo/projects.ts:171`, `repo/governance-edit.ts:328`). The copy in each file's record is sealed with the record. |
| Read-only library | The field is off. Nothing can be added, as today. |
| A crash half way | Governance: one governed change through the transaction marker (`governance-edit.ts:283-330`). The old rules or the new ones, never a mix (inferred from how the marker works). New project: it is built in a hidden folder that gets its name last (`projects.ts:141`, `:197`). A whole project with its default, or none. |
| A stop, a pause, a lock | A drop in progress behaves as today. A watched folder looks again when it goes on. After the app is opened again it looks at every refused file anyway (inferred: the list of refused files is kept only in memory). |
| The rules were changed elsewhere meanwhile | The save is refused with the existing sentence. |

**An older version of the app.** It neither loses nor ignores the default. The line has been read since 10 November 2026 (`471938b2`), the day adding files first came. I checked `main` and builds 24, 26 and 27. An older version adds files under this basis, and its Governance screen keeps the line when it saves something else. It only has no field, and its refusal has the old sentence. With answer (a) below it still refuses the Zotero, reference file, Calibre and camera imports, as it does today.

### 4.6 What is stored, and what the audit log says

- Stored: one line in the project's rules file, and the basis in each new file's record. Both forms exist today. There is no new file and no new kind of entry.
- Set, changed or emptied on the Governance screen: "project.governance", as for every change of the rules. Setting or changing also names `consent.defaultLegalBasis` as loosened, with the reason.
- Set in the "New project" box: "project.create", as today. It does not name the default. The rules file the project starts with holds it.
- A refused file: the refused "store" entry with the engine's sentence, as today. "Scan" writes none, as today.

### 4.7 The test pages that describe the way round

- `docs/review/test-build-25.md` (22, 78), `-26` (25, 81), `-27` (27, 83), `-28` (22-24, 83) and `-29` (22-24, 86) tell the owner to untick "Every identifiable source records its legal basis" in each new project. So does the checks page (`mac-checks-page.published.html:231`, `final-review/checks-rehearsed-cards.json:10`). They describe builds without the mend, so they stay as they are.
- The page of build 30 does not repeat the way round, although build 30 still refuses.
- The page of the first build with the mend drops it, and says: fill in the new field, or set it under "Governance and records".
- **That page needs one warning.** Files added while the box was unticked have no basis on record, and none can be added. If the person ticks the box again, the rules refuse every later change to those files, even a note, a correction or a place in a collection. A test already shows this for one kind of change (`fr846-hide-row-routes.test.ts:154-161`). For the others it is inferred: each asks with the source's own basis (`repo/sources.ts:128-133`, `:835`, `repo/annotations.ts:159`, `repo/collections.ts:468`). So: in those projects leave the box unticked, and set the new default there. It is then written into each new file's record.
- The page is written from a rehearsal in the running app (R898).

### 4.8 Other ways, and why not

- Fill the field in for the person: the app must not state a legal basis that nobody chose.
- Make the field compulsory: a person may not know their basis yet, and the decision expects a refusal later.
- A standing warning on Governance while it is empty: more words, not asked for. The refusal speaks when it matters.
- Change the engine's sentence itself: it would change captures, the audit log and the comparison named in 4.3.
- Start the watched folders anew after each save: possible today, but it stops a "Bring in" under way and reads every folder again.
- Put a link "Open Governance" beside the refusal: the words exist (`Library.tsx:1218`), but the same screen already has the link "Governance and records" (`:1066`). It can come later without a new word.

## 5. Every sentence, label and accessible name

NEW texts wait for the owner. A field's label is also its accessible name, and its hint is read out with it.

| # | Place, and when | Text | Status |
|---|---|---|---|
| 1 | Governance: label, always | Default legal basis for files you add yourself | DECIDED by the owner (section 2) |
| 2 | New project: label, while the box is ticked | the same | DECIDED |
| 3 | Both hints, first sentence, **only with answer (a)** | Recorded with every file you add and everything you import. | **NEW.** Other: "Recorded with every file you add and everything you import, also from Zotero, a reference file, Calibre, or a camera or phone folder." |
| 4 | Governance: hint | For example: Public task, GDPR Art. 6(1)(e). Setting or changing it loosens the rules, so it asks for a reason. | EXISTING, `GovernanceSettings.tsx:1107` |
| 5 | New project: hint | For example: Public task, GDPR Art. 6(1)(e). | EXISTING, the first sentence of 4 |
| 6 | New project: hint, last sentence | If you leave this empty, the project refuses files you add until you set it under Governance. | **NEW.** Other: leave it out, because the refusal says it later |
| 7 | Governance: the box "Record a reason", after setting or changing | Setting the default legal basis for files you add yourself to “{text}” loosens the project's rules, so it needs a reason. | **NEW** up to “{text}”; the rest EXISTING, `:397`. Other: the existing general line, `:400`, which names the rule by its key: Setting consent.defaultLegalBasis.manual-upload to "{text}" loosens the project's rules, so it needs a reason. |
| 8 | The refusal: after "Not added:" on the Library screen, after a file's name in a watched folder's list, on the Import and Fieldwork screens, on the command line | This project's rules need a legal basis for files you add yourself. Set one on the project's Governance screen, under “Capture methods”. | **NEW.** Other, in the form already approved for typed references (`packages/shared/src/api/find.ts:120`): "This project's rules need a legal basis for files you add yourself. Record one in the project's Governance settings." |
| 9 | Around the refusal | "Not added", "Attached files", "… did not come in", "Show files that did not come in" | EXISTING, `Library.tsx:132`, `:1384`; `WatchedFolders.tsx:105`, `:1024` |
| 10 | The reason box and the save | "Record a reason", "Approved by", "Record reason", "Save changes", "Saved." | EXISTING, `ReasonDialog.tsx:84`, `:120`, `:125`; `GovernanceSettings.tsx:744`, `:749` |
| 11 | Zotero sync refused | "This project's rules do not allow this sync. Change them in the project's Governance settings." | EXISTING, `zotero-sync.ts:233`, unchanged |

I recommend the first form of 8 because the Governance screen is long. It names the card that holds the field.

## 6. Question for the owner

**Does the one field also count for what you import from Zotero and other programs?**

A new project refuses more than the files you drop. It also refuses what you import from Zotero, from a reference file (BibTeX, RIS), from Calibre, and from a camera or phone folder. No screen has a field for those either. The text you give is written into the record of each source as it comes in, and it cannot be changed there later.

- **(a) Yes, one field for everything (recommended).** You fill in one field, and everything you add or import comes in. A sentence under the field says so. If one import needs a different legal basis, you change the field before that import and change it back afterwards. Each change asks for a reason.
- **(b) No, only for files you drop or attach, or import from a folder or a ZIP archive.** Imports from Zotero and the others stay refused until somebody types a line into the project's rules by hand.
- **(c) A field for each kind.** Five fields on the Governance screen instead of one. This is the most exact, and the most to fill in. "New project" shows only the one for files. You would have at least four more labels to read first.

I recommend (a) for two reasons. Decision 41 was put as "every file you drop, attach or import". And with (b), a person who starts with their Zotero library still meets a refusal that no field can solve.

Besides this question, the owner approves or changes the new texts 3, 6, 7 and 8 above. Nothing else needs an answer.

## 7. Tasks, in order, tests first

| Task | Size | Process | Waits for |
|---|---|---|---|
| T1 The code knows why a file was refused | small to medium | full | nothing |
| T2 Watched folders look again after a save of the rules | small to medium | full | T1 |
| T3 The field on the Governance screen | small | full | the join of the next line (this file differs there) |
| T4 The field in the "New project" box | small | full | nothing |
| T5 The refusal says where | small to medium | full (R1090) | T1, the owner's word on text 8, and their answer (it decides which imports say it) |
| T6 Only with answer (a): the one default counts for every import | small | full | the owner's answer |
| T7 The whole path in the browser, the guide, the test page | small | lighter | T3 to T6 |

**No word and no further answer is needed to start T1, T2, T3 and T4.** T1 and T2 change no text. T3 and T4 use the decided label and existing sentences: the example, and in T3 the general line under 7. They can be built and reviewed now, and get texts 3, 6 and 7 when these are approved, one line each. **T5 and T6 wait for the owner.** To save reviews, T1 with T2, T3 with T4, and T5 with T6 can share one review round each.

**T1.** Files in `packages/library/src`: `import/common.ts` (one function that asks the engine twice), `import/attach.ts`, `import/bulk/run.ts`, `consent-docs.ts`, `repo/errors.ts`. The refusal carries a mark and the kind of import. It is still the same kind of error, so nothing else has to change. The answer to a drop stays as it is, because existing tests compare it whole. Only a watched folder's file gets the mark in its answer. Tests that fail today:
- `import/common.test.ts`: the function says "only the default is missing" for a usual project. It does not when a default stands, when the requirement is off, when the rules cannot be read, or when a photo is refused for its location.
- `import/bulk/bulk.test.ts`: "Scan", start and resume carry the mark for every kind of import, with the kind named. Words and audit entries stay as today.
- `repo/fieldwork.test.ts`: the same for a signed form, also in a project without identifiable information.
- `import/attach.test.ts`: a watched folder's file carries the mark "refused by the rules" in its answer. An unsupported file does not, and the answer to a drop is what it is today.

**T2.** Files: `packages/library/src/import/watch.ts`, `apps/library-service/src/state.ts`, `routes/governance.ts`. Tests that fail today:
- `watch.test.ts`: a file refused for want of a basis comes in after the default is saved, without opening the app again.
- `apps/library-service/src/watched-folders-routes.test.ts`: the same through the service. The count of files that did not come in goes away.

Tests that guard the change: rules that still refuse leave the file in the list, unread, with no new audit entry; a file with another problem is not looked at again; a folder that is paused or locked meanwhile does it when it goes on; a stopped one does nothing.

**T3.** Files in `packages/ui/src/screens`: `GovernanceSettings.tsx`, `governanceModel.ts`; the label in `packages/shared/src/api/governance.ts`. Tests that fail today (`GovernanceSettings.test.tsx`):
- The field stands in the second group with the decided label and its hint, and is empty in a usual project.
- Typing and leaving it asks for a reason. "Save changes" then sends the rules with the new line, and everything else is kept, comments included.
- Cancelling the reason brings the saved text back. Emptying removes the line without a reason.
- A text under the old name is shown. Emptying removes both names.
- The field is off when the project is locked or the library is read-only.

One guard: an approval for comments on picture posts is carried over a save of this field, as over any other save.

**T4.** File: `NewProject.tsx`. Tests that fail today (`NewProject.test.tsx`):
- The field shows only while the box is ticked, with its label and hint.
- Its text is in the rules that are sent, also with a colon, a quotation mark or a "#" in it.
- Unticked, it is not sent. Ticked again, the text is still there. It stays after a refused create.
- The Tab key reaches it and stays inside the box.

One guard: left empty, or filled with spaces or invisible characters, the rules are letter for letter what they are today.

**T5.** Files: one sentence in `packages/shared/src/api/governance.ts`; `attach.ts`; `apps/library-service/src/errors.ts`; `apps/cli/src/errors.ts` and `commands/import.ts`. Tests that fail today:
- `attach.test.ts`, `watch.test.ts`: the new sentence is the reason a person sees.
- Service tests: Import and the signed form answer 403 with the new sentence as the message and no second reason.
- `Fieldwork.test.tsx`: the screen shows it. `apps/cli/src/cli.test.ts`: `ao import` says it alone, with exit code 2.

Tests that guard the change: the audit entry and an import's record keep the engine's sentence. A file put onto a source without a basis, a pasted address, a capture and a Zotero sync keep their words.

**T6, only with answer (a).** File: `storeInputs` in `common.ts`. A kind of import without a line of its own uses the `manual-upload` line. Tests that fail today (`common.test.ts`, `bulk.test.ts`, `zotero-sync.test.ts`):
- With only this default set, all four kinds come in, and each record holds the text. A Zotero sync goes through.

Tests that guard the change: a line of its own wins; a blank one counts as none; captures, web pages, comments and typed references never use this default. Text 3 goes under both fields.

With answer (b) T6 falls away. Text 8 is then said only for files; the other imports keep today's sentence. With answer (c) T6 is four more fields with new labels, medium, and T5 needs a sentence that fits each kind.

**T7.** `e2e/library.spec.ts`: a usual project with the field filled in, then one file: it is in. A second project without it: the refusal, the Governance screen, the reason, the save, the same file again: it is in. Then `docs/governance/README.md:44-69`, the next test page and its card (4.7).

## 8. Risks, what must not break, what I could not find out

**Risks**
- A hasty text stays for good. It is written into each file's record, nobody can change it there, and no screen shows it. With answer (a) one text can go into thousands of Zotero records. The two web defaults work the same way today.
- With answer (a), a project whose rules file already holds a hand-typed `manual-upload` line behaves differently. Its Zotero, Calibre, reference file and camera imports were refused until now. They would come in under that text.
- The default can be read without the passphrase, like every rule. A person should not write a participant's name there. The example points to an article of law.
- After the mend a person may want to tidy up and tick the requirement again in an older project. That blocks later changes to the files added meanwhile (4.7). Unticking it again, with a reason, opens them.

**What must not break**
- The engine's sentence and everything that holds it (4.3), and the audit entries of refused files.
- The rules text of a new project whose field is empty.
- The reason that is asked for a loosening.
- The own basis of every stored source.
- The defaults for captures, web pages and typed references.

**Found on the way. For the list, not for this work**
1. The blocked files just described: ticking the requirement again closes every source stored without a basis to later changes. The refusal does not say how to get out of it, and nothing in the app can add the basis.
2. Fieldwork, "Add session" with a place or notes is refused in a usual project for the same missing basis (`repo/fieldwork.ts:62-66`; an existing test holds the refusal, `repo.test.ts:436`). The screen has no field for it. It says only "This project's rules do not allow that." I did not find it in the list. It needs a decision of its own, because the new label speaks of files.

**What I could not find out**
- Nothing was run. The refusals of the other imports, the consent form and the session are read in the code, not seen on a screen.
- The table of open items says that "six questions" of the lost paper waited for the owner. I cannot know them. I found only one whose answer changes what is built.
- How the longer hint looks in a narrow window. The rehearsal for T7 should show it.
- Whether anybody has a project with a hand-typed `manual-upload` line.
