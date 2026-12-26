# A default legal basis for files you add yourself (FR-845, decision 41 a)

Design paper, 25 December 2026. It replaces the paper of 16 December, which is lost (R1166).

Code read: `/home/user/wt/page` at `af85a1f8`. Records read: `/home/user/wt/work/docs`. The next line of the code is `wip/r1165-line` at `7a5e16ac`. Of the files the tasks name, three differ there: `GovernanceSettings.tsx` (much), `routes/governance.ts` (a little) and the service's `errors.ts` (a comment). Every statement with a file and line was read in the code. "(inferred)" marks what I conclude from it. I ran nothing.

"A usual project" means one made with the "New project" box as it opens: it holds identifiable information, and no compliance profile is ticked.

## 1. In short

- The "New project" box gets one more field, "Default legal basis for files you add yourself", shown while "This project holds identifiable information about people" is ticked.
- In a usual project, a person who fills it in can add files at once. Nobody has to switch off a rule for that any more.
- They may leave it empty. Files are then refused, as today, but the refusal names the field and says where it is.
- The same field is on the Governance screen, where it can be set, changed or emptied at any time. Setting or changing it asks for a reason.
- The text is written into the record of each new source it counts for. Sources already in the project keep what they have.
- A watched folder tries its refused files again when the rules allow them: at once after a save in the app, otherwise within five minutes.
- One question to the owner decides what is built: does the one field also count for imports from Zotero, a reference file, Calibre, and a camera or phone folder?

## 2. What the owner has already decided

- The decision, 8 December: "(a) Add a field for it: “Default legal basis for files you add yourself” on the Governance screen and in the “New project” box when the project holds identifiable information; the refusal then says where to set it." (`docs/review/owner-answers-2026-12-08.md:57`, also `:22`; Ruling R935, points 4 and 7.)
- So these are settled: the field, its label word for word, its two places, and that the refusal says where. The field may be left empty (inferred: the decision still expects a refusal).
- How it was put to them: the project "refuses every file you drop, attach or import", "a person sets it once", and "the new words come to you first" (`docs/review/final-review-for-the-owner.md:2126`). Asking at each add was choice (b), and was not chosen.
- It counts as a fault, not a wish (R903, deciding R898 point 4). The refusal's sentence goes to the owner for its wording, and that task takes the full process (R1090).
- I found no later change of decision 41 in the ledger, the plan or the briefs. (The "decision 41 b" in R1090 is the plan for earlier comments, another matter.)

## 3. What happens today

**The cause, in three steps.**

1. A usual project is made with the default rules. They say that a legal basis is needed, and hold none (`packages/core/src/governance/schema.ts:246`). The box for identifiable information starts ticked (`packages/ui/src/screens/NewProject.tsx:220`).
2. The rules then refuse to store anything identifiable without a basis: "Record a legal basis for identifiable data before storing it" (`packages/core/src/governance/engine.ts:251-253`).
3. A file gets its basis only from the line `manual-upload` in the project's rules file (`packages/library/src/import/common.ts:54`, `:77-97`). The Governance screen has fields for social media and web pages (`GovernanceSettings.tsx:1099-1117`) and typed references (`:1287-1350`). It has none for files.

The app already reads and uses that line. Only the field is missing, and a refusal that says where to go.

**Every way a file comes in.**

| Way | Where its basis comes from | In a usual project today |
|---|---|---|
| Drop, or add by path, on the Library screen | the `manual-upload` line (`import/attach.ts:253`, `:384`) | refused: "Not added: Record a legal basis …" (`Library.tsx:132`, `:1384`) |
| Watched folder | the same (`import/watch.ts:2098`) | refused, listed under "Show files that did not come in", and **not tried again** (4.4) |
| Import: folder, ZIP archive | the same (`import/bulk/run.ts:570-584`) | refused at "Scan" (`:3334`) and at the start (`:3083`) |
| Import: Zotero, reference file, Calibre, camera or phone folder | a line of its own for each kind: `zotero-import`, `refman-import`, `calibre-import`, `device-import` | **refused too**, and no screen has a field for these lines either |
| Zotero sync | `zotero-import` | refused: "This project's rules do not allow this sync. Change them in the project's Governance settings." (`packages/shared/src/api/zotero-sync.ts:233`) |
| Command line, `ao import` | as the imports above | refused with exit code 2 (`apps/cli/src/commands/import.ts:216`). No command adds a single file |
| Signed consent form, Fieldwork screen | the `manual-upload` line (`consent-docs.ts:139`). A form always counts as identifiable (`:165`) | refused, and the screen says only "This project's rules do not allow that." It leaves the reason out (`Fieldwork.tsx:263`) |
| A file put onto a source that exists; "Bring in the new version" of a watched file | that source's own basis (`attach.ts:250-251`, `watch.ts:2682`, `:2875`) | works if the source has a basis |
| Again after a refusal | read afresh each time | the person drops the file or starts the import again. Items refused while an import runs are tried again if it is resumed (`run.ts:982`); a finished one cannot be resumed (`:3146`) |

Only the drop and the folder's "Scan" have been seen refused in the running app (R903). The other rows are read in the code, not seen on a screen.

Not touched by this fault: captures, web pages and comments (they have their own fields), references typed into Find (own field, own sentence), and approval documents (stored as not identifiable, `protocol-docs.ts:173`).

## 4. The design

### 4.1 The field on the Governance screen

- Place: card "Capture methods" (`GovernanceSettings.tsx:628`; next line `:754`), group "How sources may come in from files and other programs" (`:1125-1128`; next line `:1261-1264`), under its five boxes.
- It works like the two web defaults (`:1099-1117`). It is taken over when the person leaves it or presses Enter, and holds at most 2,000 characters. Setting or changing it loosens the rules, so it asks for a reason (`packages/core/src/governance/merge.ts:254-257`). Emptying it asks for none.
- It writes the line `consent.defaultLegalBasis.manual-upload`. Everything else in the rules file is kept, comments included (`governanceModel.ts:335-338`).
- An older rules file may hold the text under the old name `manual_upload` (`schema.ts:367-377`). The field shows that text, because it is the one in use. (The screen's own reader does not know the old name, `governanceModel.ts:193-201`, so the field looks for it itself.) A change writes the new name and removes the old line in the same step, or the screen's note about the old name (`packages/shared/src/api/governance.ts:66-69`) would never go. Emptying removes both, or the old one would come back into use.
- The rules file can be read without the passphrase. In an encrypted project the existing sentence that says so stands under the field (row 4 in section 5).
- The field is off, with the reason the screen already gives, when the project is locked, the library is read-only, or the rules cannot be read.

### 4.2 The field in the "New project" box

```
[x] This project holds identifiable information about people
      Names, faces, voices or anything else that identifies a person. …
      Default legal basis for files you add yourself
      [                                                        ]
      For example: Public task, GDPR Art. 6(1)(e). If you leave this empty, …
      In an encrypted project this text can be read without the passphrase. …
[x] Encrypt this project
```

- It shows only while the first box is ticked (`NewProject.tsx:599-605`). It holds at most 2,000 characters and may stay empty. The app never fills it in. The last line shows while "Encrypt this project" is ticked, as it is in a usual project.
- Its text goes into the rules the project is made with (`newProjectRules`, `:61`). Left empty, those rules are letter for letter what they are today.
- A text of spaces or invisible characters counts as empty, and `newProjectRules` itself leaves it out. Otherwise the box would fail at the first space typed: it works out the rules at every change (`:74-76`, `:312`), and a default of spaces makes them unreadable (`schema.ts:146`).
- No reason is asked. Nothing is loosened, because the project has no earlier rules.
- If the person unticks the first box, the text is not sent. If they tick it again, the text is still there. It also stays after a refused create or a lost answer. Only passphrases are cleared.

### 4.3 The refusal says where

- The engine's own sentence stays as it is: in the engine, the audit log, an import's record, captures, and later changes to old sources. The app compares it word for word in one place (`packages/ui/src/components/PastePage.tsx:104`), and many tests hold it.
- A new sentence takes its place on the screen only when all three are true: the rules refused to store a NEW file, no default is set for it, and with a basis they would let it in.
- The code finds this out by asking the engine a second time with a basis given. It never compares sentences. Find does the same today (`find/runner.ts:1473-1486`).
- It is not said when a file goes onto a source that has no basis of its own. The default would not help there.
- For an import and a signed consent form the service sends it as its message, with no second reason. So it is said once. (Saying the same thing twice was the complaint in FR-847.) The Fieldwork screen shows the message only, so this mends its bare refusal too.
- On the command line it stands alone, with "in the app" added, because no command can set the rules. The exit code stays 2.

### 4.4 Watched folders look again

- Today a refused file is not looked at again until it changes or the app is opened again (`watch.ts:1771`). The list made every five minutes passes it over (`:150`, `:1659`). A save of the rules tells only Find (`apps/library-service/src/routes/governance.ts:241-242`). So the folder's list would go on asking for a legal basis after the person has set one.
- **What is noted.** Each refused file's own record, in memory, notes that the rules refused it, and whether as a file with a location. The list on the screen cannot carry this: beyond 5,000 entries it drops the oldest (`watch.ts:154`, `:1325-1330`).
- **When it asks.** While a folder holds such files, it asks the rules each time it makes its five-minute list (`watch.ts:2514-2521`). A save on the Governance screen makes it ask at once. The regular look covers what the app does not see happen: the rules file changed in a text editor or on another computer, or a protocol approval that starts on a later day (`engine.ts:206-209`).
- **What it asks.** At most two questions: may a file without a location come in, and may one with a location? (A file whose details cannot be read counts as having one.) Both use the default as it stands now. Asking writes nothing into the audit log (as `wouldRefuse`, `packages/library/src/repo/repo.ts:1169`).
- **What follows.** Files whose question is answered yes go through the usual steps again. The others are not read, and nothing is written about them. If the rules now refuse them for another reason, the list shows that reason. Files with another problem are left alone.
- **Why the location counts.** An unencrypted project refuses a photo for its location alone, unless its rules keep locations (`schema.ts:250`, `repo/mutate.ts:418-423`). With one question for the whole folder, each such photo would be read in full and refused again after every save of the rules, with one more entry in the audit log.
- It needs no new word, and nothing new on disk. Find already looks again after a save (R282 f, FR-796).

### 4.5 Every state that matters

| State | What happens |
|---|---|
| First use | Filled in: in a usual project the first file comes in. Empty: the refusal says where. |
| "University IRB" is ticked | Files are refused until a protocol number is entered, default or not, with today's sentence (`engine.ts:202-204`). Only then is a missing default named. |
| A project made before, without the field | Refused as today until somebody sets the default. The app changes no rules file by itself. |
| Files refused before | Nothing of them was stored, so the person adds them again. A drop is refused before the file is read in full (`attach.ts:492`, then `:495`). A watched folder reads a new file in full first, to see whether the library already holds it (`watch.ts:2037`, then `:2098`). It tries refused files again by itself (4.4). |
| The default is changed while files come in | What is stored after the change gets the new text. An import reads the default again every two seconds and when it is resumed (`run.ts:2086-2092`, `:3153`), a drop and a watched folder at each file (`attach.ts:384`). So one import can hold two texts. |
| The requirement is switched off | Nothing is refused for want of a basis. The default can still be set, and is written into each new source's record (`common.ts:93-96`). |
| No identifiable information | The "New project" box shows no field, and files come in. Only a signed consent form is refused (see 3), and its refusal names the Governance field. |
| A source with its own basis | Setting, changing or emptying the default never touches it. A record's basis cannot be changed at all (`repo/sources.ts:158`, `:825`). |
| Locked, or a read-only library | The field is off. The default stands in the rules file, readable like every rule (`repo/projects.ts:171`, `repo/governance-edit.ts:328`). In an encrypted project the copy in each source's record is sealed with the record. |
| A crash half way | Governance: one governed change through the transaction marker (`governance-edit.ts:283-330`), so the old rules or the new ones, never a mix (inferred from how the marker works). New project: it is built in a hidden folder that gets its name last (`projects.ts:141`, `:197`), so a whole project with its default, or none. |
| A stop, a pause, a lock | A drop in progress behaves as today. A watched folder asks when it goes on. After the app is opened again it looks at every refused file anyway (inferred: its records are kept only in memory). |
| The rules file was changed elsewhere meanwhile | A save on the screen is refused with the existing sentence. A watched folder notices within five minutes (4.4). |

**An older version of the app.** It neither loses nor ignores the default. It has read the line since 10 November 2026 (`471938b2`), and its Governance screen keeps the line when it saves something else. It only has no field, and its refusal has the old sentence. With answer (a) below it still refuses the Zotero, reference file, Calibre and camera imports.

### 4.6 What is stored, and what the audit log says

- Stored: one line in the project's rules file, and the basis in each new source's record. Both forms exist today.
- Set, changed or emptied on the Governance screen: "project.governance", as for every change of the rules. Setting or changing also names `consent.defaultLegalBasis` as loosened, and records the reason. In an encrypted project the log holds only that a reason was given and a keyed fingerprint of it. The reason itself is sealed (`governance-edit.ts:354-355`, `mutate.ts:604-623`; R362 b, R369 b), so no test looks for it in the log.
- Set in the "New project" box: "project.create", as today, without naming the default. The project's first rules file holds it.
- A refused file: the refused "store" entry with the engine's sentence, as today. "Scan" writes none, as today.

### 4.7 The test pages that describe the way round

- The pages of builds 25 to 29 tell the owner to untick "Every identifiable source records its legal basis" in each new project (`docs/review/test-build-25.md` lines 22 and 78, `-26` 25 and 81, `-27` 27 and 83, `-28` 24 and 83, `-29` 24 and 86). So do the long page (`final-review-for-the-owner.md:2061`) and the checks page (`mac-checks-page.published.html:231`, `final-review/checks-rehearsed-cards.json:10`). The page of build 30 sends the reader to build 29's steps with a link (`test-build-30.md:13`). They describe builds without the mend, so they stay as they are.
- The page of the first build with the mend has steps of its own, and no link to build 29's. It says: fill in the new field, or set it under "Governance and records". It is written from a rehearsal in the running app (R898).
- **That page needs one warning.** Files added while the box was unticked have no basis on record, and none can be added. If the person ticks the box again, the rules refuse every later change to those files, even a note, a correction or a place in a collection. A test already shows this for one kind of change (`fr846-hide-row-routes.test.ts:154-161`). For the others it is inferred: each asks with the source's own basis (`repo/sources.ts:128-133`, `:835`, `repo/annotations.ts:159`, `repo/collections.ts:468`). So: in those projects leave the box unticked, and set the new default there. It is then written into each new source's record.

### 4.8 Other ways, and why not

- Fill the field in for the person: the app must not state a legal basis that nobody chose.
- Make the field compulsory: a person may not know their basis yet, and the decision expects a refusal later.
- Keep one text for a whole import, even if the default is changed meanwhile: a decision of its own, which nobody has asked for.
- Change the engine's sentence itself: it would change captures, the audit log and the comparison named in 4.3.
- Put a link "Open Governance" beside the refusal: the words exist (`Library.tsx:1218`), but the same screen already has the link "Governance and records" (`:1066`). It can come later without a new word.

## 5. Every sentence, label and accessible name

NEW texts wait for the owner. A field's label is also its accessible name. Its hint, and row 4, are read out with it.

| # | Place, and when | Text | Status |
|---|---|---|---|
| 1 | Label of both fields | Default legal basis for files you add yourself | DECIDED by the owner (section 2) |
| 2 | Hint. Governance: both sentences. New project: the first only | For example: Public task, GDPR Art. 6(1)(e). Setting or changing it loosens the rules, so it asks for a reason. | EXISTING, `GovernanceSettings.tsx:1107` |
| 3 | Before 2 in both hints, **only with answer (a)** | Recorded with each new source you add or import, also from Zotero, a reference file, Calibre, or a camera or phone folder. | **NEW** |
| 4 | Under both fields, while the project is, or will be, encrypted | In an encrypted project this text can be read without the passphrase. Do not put a person's name in it. | EXISTING, `ReadableNameNote.tsx:10` |
| 5 | New project: after 2 | With (a): If you leave this empty, the project refuses files you add or import until you set it under Governance. With (b) or (c): the same without "or import". | **NEW.** Other: leave it out, because the refusal says it later |
| 6 | Governance: the box "Record a reason", after setting or changing | Setting the default legal basis for files you add yourself to “{text}” loosens the project's rules, so it needs a reason. | **NEW** up to “{text}”; the rest EXISTING, `GovernanceSettings.tsx:397`. Other: the existing general line (`:400`), which names the rule by its key: Setting consent.defaultLegalBasis.manual-upload to "{text}" loosens the project's rules, so it needs a reason. |
| 7 | The refusal: after "Not added:" on the Library screen, after a file's name in a watched folder's list, on the Import and Fieldwork screens | This project's rules need a legal basis for this. Set “Default legal basis for files you add yourself” on the project's Governance screen, under “Capture methods”. | **NEW.** Other, only with answer (b), in the form approved for typed references (`packages/shared/src/api/find.ts:120`): "This project's rules need a legal basis for files you add yourself. Record one in the project's Governance settings." |
| 8 | The same on the command line | This project's rules need a legal basis for this. Set “Default legal basis for files you add yourself” on the project's Governance screen in the app, under “Capture methods”. | **NEW**, goes with 7 |
| 9 | Around the refusal and the save | "Not added", "Attached files", "… did not come in", "Show files that did not come in"; "Record a reason", "Approved by", "Record reason", "Save changes", "Saved." | EXISTING, `Library.tsx:132`, `:1384`; `WatchedFolders.tsx:105`, `:1024`; `ReasonDialog.tsx:84`, `:120`, `:125`; `GovernanceSettings.tsx:744`, `:749` |

The refusal of a Zotero sync (section 3) and the two notes about the old name (4.1) stay as they are.

I recommend the first form of 7. It names the field to look for and the card that holds it, and the Governance screen is long. It is also true for a consent form and, with (a), for Zotero.

## 6. Questions for the owner

**1. Does the one field also count for what you import from Zotero and other programs?**

A new project made with the usual choices refuses more than the files you drop. It also refuses what you import from Zotero, from a reference file (BibTeX, RIS), from Calibre, and from a camera or phone folder. No screen has a field for those either.

Two things you have read point in different directions. Decision 41 was put to you as "every file you drop, attach or import". But on the Governance screen the new field will stand under a box that says "Files you add yourself: dropped, added by path, or imported from a folder or ZIP archive". Zotero and the others have boxes of their own there.

With every answer, the text is written into each record it counts for, also into the record of every signed consent form. It cannot be changed there later.

- **(a) Yes, one field for everything (recommended).** You fill in one field, and each new source you add or import comes in with that text. A sentence under the field says so. If a project's rules already hold a line you typed for your own files, that text will then count for these imports too, also for a Zotero sync that runs by itself.
- **(b) No, only for the files that box describes.** Imports from Zotero and the others stay refused until somebody types a line into the project's rules by hand.
- **(c) A field for each kind.** Five fields on the Governance screen instead of one. Only this lets you give Zotero, Calibre and the others a text of their own on the screen, as the guide's example does in the rules file. It is the most exact, and the most to fill in. "New project" shows only the one for files. You would have at least four more labels to read first.

I recommend (a). It is how decision 41 was put to you. With (b), a person who starts with their Zotero library still meets a refusal that no field can solve. And (a) can grow into (c) later, because a line for one kind always comes before the general text. Choose (c) now if your own kinds of sources need different texts.

**2. Have you ever typed a legal basis for your own files into a project's rules by hand?** Decision 41 named this as one way round. The line is called `manual-upload`. Yes, in this project: … / No / I do not know. It matters only with (a): such a project should be looked at before the new version opens it.

Besides these, the owner approves or changes the new texts 3, 5, 6 and 7 (with 8). Nothing else needs an answer.

## 7. Tasks, in order, tests first

| Task | Size | Process | Waits for |
|---|---|---|---|
| T1 The code knows why a file was refused | small to medium | full | nothing |
| T2 Watched folders look again | medium | full | T1, and the join of the next line (`routes/governance.ts` differs there) |
| T3 The field on the Governance screen | small | full | the join (`GovernanceSettings.tsx` differs there) |
| T4 The field in the "New project" box | small | full | nothing |
| T5 The refusal says where | small to medium | full (R1090) | T1, T2, the join (`errors.ts`), the owner's word on text 7, and their answer (it decides which imports say it) |
| T6 Only with answer (a): the one default counts for every import | small | full | the owner's answer |
| T7 The whole path in the browser, the guide, the test page | small | lighter | T2 to T6 |

**T1 and T4 can start now:** no word, no answer, and no file that differs on the next line. **T2 and T3 need no word and no answer either**, but they wait for the join, or are built on the next line from the start. **T5 and T6 wait for the owner.** T3 and T4 use the decided label and existing sentences (in T3 the general line of row 6). They get texts 3, 5 and 6 when these are approved, one line each. Whichever of the two comes first puts the label into `packages/shared/src/api/governance.ts`. They go into the same build. To save reviews, T1 with T2, T3 with T4, and T5 with T6 can share one review round each.

**T1.** Files in `packages/library/src`: `import/common.ts`, `import/attach.ts`, `import/bulk/run.ts`, `consent-docs.ts`, `repo/repo.ts`, `repo/errors.ts`. One function asks the rules without an audit entry and gives their reason (`wouldRefuse` says only yes or no). Another says whether only the default is missing. The refusal carries that mark and the kind of import. It is still the same kind of error, so nothing else has to change. The answer to a drop stays as it is, because existing tests compare it whole. Only a watched folder's file gets a mark: refused by the rules, with or without a location. Tests that fail today:
- `import/common.test.ts`: "only the default is missing" is said for a usual project. It is not when a default stands, the requirement is off, the rules cannot be read, a protocol number is missing, or a photo is refused for its location.
- `import/bulk/bulk.test.ts`: "Scan", start and resume carry the mark for every kind of import. Words and audit entries stay as today.
- `repo/fieldwork.test.ts`: the same for a signed form, also in a project without identifiable information.
- `import/attach.test.ts`: a watched folder's file carries its mark. An unsupported file does not, and the answer to a drop is what it is today.

**T2.** Files: `packages/library/src/import/watch.ts`, `apps/library-service/src/state.ts`, `routes/governance.ts`. Tests that fail today:
- `watch.test.ts`: a refused file comes in at the next five-minute look after the default was written into the rules file outside the app, and on the day an approval starts. So does one the full list no longer shows.
- `watch.test.ts`: with "University IRB", once the protocol number is saved, the list names the missing legal basis instead.
- `apps/library-service/src/watched-folders-routes.test.ts`: after a save through the service the file comes in at once. The count of files that did not come in goes away.

Guards: a photo with a location in an unencrypted project stays in the list after another rule is saved, unread, with no new audit entry, and so does every file the rules still refuse; a file with another problem is not looked at again; a folder that is paused or locked meanwhile asks when it goes on; a stopped one does nothing.

**T3.** Files: `GovernanceSettings.tsx`, `governanceModel.ts`, the label. Tests that fail today (`GovernanceSettings.test.tsx`):
- The field stands in the second group with its label and hint, and is empty in a usual project. In an encrypted project row 4 stands under it and is read out with it.
- Typing and leaving it asks for a reason. "Save changes" then sends the rules with the new line, and everything else is kept, comments included.
- Cancelling the reason brings the saved text back. Emptying removes the line without a reason.
- A text under the old name is shown. A change sends the new line only, so no note about the old name is left. Emptying removes both names.
- The field is off when the project is locked or the library is read-only.

Guard: an approval for comments on picture posts is carried over a save of this field, as over any other save.

**T4.** Files: `NewProject.tsx`, the label. Tests that fail today (`NewProject.test.tsx`):
- The field shows only while the first box is ticked, with its label and hint. Row 4 shows while "Encrypt this project" is ticked.
- Its text is in the rules that are sent, also with a colon, a quotation mark or a "#" in it. It takes at most 2,000 characters.
- Unticked, it is not sent. Ticked again, the text is still there. It stays after a refused create.
- Typing a space first does not break the box. The Tab key reaches the field and stays inside the box.

Guard: left empty, or filled with spaces or invisible characters, the rules are letter for letter what they are today.

**T5.** Files: the sentences in `packages/shared/src/api/governance.ts`; `attach.ts`; `apps/library-service/src/errors.ts`; `apps/cli/src/errors.ts` and `commands/import.ts`. Tests that fail today:
- `attach.test.ts`, `watch.test.ts`: the new sentence is the reason a person sees.
- Service tests: Import and the signed form answer 403 with the new sentence as the message and no second reason.
- `Fieldwork.test.tsx`: the screen shows it. `apps/cli/src/cli.test.ts`: `ao import` says its own form alone, with exit code 2.

Guards: the audit entry and an import's record keep the engine's sentence. A file put onto a source without a basis, a pasted address, a capture and a Zotero sync keep their words.

**T6, only with answer (a).** File: `storeInputs` in `common.ts`. A kind of import without a line of its own uses the `manual-upload` line. Text 3 goes under both fields. Tests that fail today (`common.test.ts`, `bulk.test.ts`, `zotero-sync.test.ts`): with only this default set, all four kinds come in, each record holds the text, and a Zotero sync goes through. Guards: a line of its own wins; one that holds only a zero-width space counts as none; captures, web pages, comments and typed references never use this default.

With answer (b) T6 falls away. Text 7 is then said only for files and signed consent forms, and the other imports keep today's sentence. With answer (c) T6 is four more fields with new labels, medium, and text 7 names the field of its kind.

**T7.** `e2e/library.spec.ts`: a usual project with the field filled in, then one file: it is in. A second project without it: the refusal, the Governance screen, the reason, the save, the same file again: it is in. The rehearsal also tries a project with "University IRB". Then the guide (`docs/governance/README.md:44-69`; the example with a text for each kind is at `:61-68`): the field and its two places, that a line typed for one kind of import keeps its text, and the second risk below. Then the next test page and its card (4.7).

## 8. Risks, what must not break, what I could not find out

**Risks**
- A hasty text stays for good. It is written into each new source's record, nobody can change it there, and no screen shows it. With answer (a) one text can go into thousands of Zotero records. The web defaults work the same way today.
- Somebody may change the default for the sake of one import and change it back afterwards. Everything that comes in meanwhile then gets that text too: drops, watched folders, signed consent forms, and a Zotero sync that runs by itself (every 30 minutes at the most often, `zotero-sync-settings.ts:47`). The guide warns of it. Different texts on the screen need answer (c).
- With answer (a), the new version loosens the rules of a project that holds a hand-typed `manual-upload` line, and asks for no reason (question 2).
- After the mend a person may want to tidy up and tick the requirement again in an older project. That blocks later changes to the files added meanwhile (4.7). Unticking it again, with a reason, opens them.

**What must not break:** the engine's sentence and everything that holds it (4.3); the audit entries of refused files; the rules text of a new project whose field is empty; the reason that is asked for a loosening; the own basis of every stored source; the defaults for captures, web pages and typed references.

**Found on the way.** Not for this work, but for the list of faults, where I did not find them:
1. Ticking the requirement again closes every source stored without a basis to later changes (4.7). The refusal does not say how to get out of it, and nothing in the app can add the basis.
2. Fieldwork, "Add session" with a place or notes is refused in a usual project for the same missing basis (`repo/fieldwork.ts:62-66`; an existing test holds the refusal, `repo.test.ts:436`). The screen has no field for it and says only "This project's rules do not allow that." It needs a decision of its own, because the new label speaks of files.
3. A project made on the command line with `--default-legal-basis` still refuses `ao import`. The option fills only the line for social media (`apps/cli/src/commands/project.ts:37`, `:50`), and no command can set the rules.
4. The three default fields the Governance screen has today (social media, web pages, typed references) do not say that their text can be read in an encrypted project. The sentence in row 4 exists.

**What I could not find out**
- How the refusals I only read in the code look on a screen (section 3, and "Add session" above).
- The table of open items says that "six questions" of the lost paper waited for the owner. I cannot know them. I found two, and only the first changes what is built.
- How the longer hint looks in a narrow window. The rehearsal for T7 should show it.

## Rulings of the coordinator after the first review of T3 and T4 (26 December 2026, 02:31 UTC; they count most)

1. A legal basis that carries a YAML anchor another line uses: emptying or changing the field never throws. The other line keeps its present text (the first alias takes over the text and the anchor), and the field's own line is written as asked. Repaired in the one place that both basis fields (files and web page) use, or in both writers; the shared way of writing the other rules stays as it is.
2. A test for each rule named as missed.
3. When the whole section is an alias, emptying changes nothing today: older, listed, not built here.
4. For T1 and T2 (first review, 26 December): only tests are missing; one for each rule named as missed. "Policy could not be evaluated" while the rules file cannot be read is accepted: it is an existing sentence and true at that moment.
