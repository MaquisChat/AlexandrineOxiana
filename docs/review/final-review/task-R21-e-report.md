# Round 21, batch E — report (participants' names: FR-698, FR-677, FR-699, FR-702, FR-689)

Worktree `.claude/worktrees/kg-4`, branch `r21-e-names`, base 7a7125e. Head **d781652**. Five commits, one per item (FR-699 b and FR-702's limit share one), not pushed. `git status --short` is empty.

| Commit | Item |
|---|---|
| f4242dd | FR-698: the exact choice reaches separate name details and a lone family name |
| 428c83c | FR-699 (a): the Turkish I's are alike where text is matched against a name |
| 14fdd24 | FR-689: one true reason in both exports |
| bd9a94d | FR-677: likely pairs are said on the participants screen; nothing is merged |
| d781652 | FR-699 (b) and FR-702's Hangul limit: the limits are stated on the participants screen |

Every new test below was run against the old code and failed for the right reason, unless it is called a guard. For FR-698 and FR-689, I checked this by putting the old `participant-names.ts` back into the working tree for one run and then restoring my version. I did not use git stash.

## FR-698 — the exact choice for separate name details and a lone family name

**What I found.** Both of the entry's cases still held:
- "Ana Peña", with the map {Ana, Peña → P-001; Ana Pena → P-002}, gave "P-002".
- "La familia Peña; Peña y Pena", in a source by Ana Pena, gave "P-002; P-002 y P-002".

The cause is in `patterns`. Candidates for one match are compared only when their folded units are identical. So a two-word match whose only candidate is P-002 is never weighed against P-001's separate one-word entries. A lone "pena" form from the creator is never weighed against the word "Peña" inside P-001's whole name.

**What I built** (`packages/core/src/participant-names.ts`):
- Each index now also keeps `words`: every word of every name as written, with its participant and the word's strict form (`addWords` inside `patterns`). These words never create a match. They are used only to choose a code.
- `exactCode` now returns `undefined` when no candidate is exact. It used to fall back to the first candidate itself.
- New `codeByWords(span, p, indexes)`, used only when no candidate is exact. If every word of the span is, by the strict key, a word of one participant's names as written, that participant gives the code. The match's own participant is tried first.
- New `chooseCode` applies, in order: the exact candidate (R416, R427 a), then the words, then the folded match by the map's order, as before.
- The hit records `chooseCode(...)`.

What is replaced does not change, only which code is printed. Every span replaced before is still replaced.

**Tests** (all failed first):
- `packages/core/src/naming.test.ts`, describe "FR-698": (i) the entry's case, both map orders, the rotation "Peña, Ana", and the mirror image {Ana, Pena → P-001; Ana Peña → P-002}. (ii) "La familia Peña; Peña y Pena" gives "La familia P-001; P-001 y P-002", plus its mirror image. Then "no name is left": "Ana Pêna" and "Pêña" are still replaced by the folded match (these two are guards); "ANA PEÑA" now gives P-001.
- `packages/core/src/citation/citation.test.ts`, describe "FR-698 … in the citation": (i) in a title; (ii) in a source by Ana Pena (author P-002, title "La familia P-001; P-001 y P-002"), plus the mirror image with a source by Ana Peña.
- `packages/library/src/repo/pseudonyms.test.ts`, describe "FR-698": the folder-name list built by the real `participantNames`, from `firstName`/`lastName` details and from the creators. Both cases and their mirror images.

I did not touch any existing test file of these modules beyond adding to it. Results: naming 115/115, citation 120/120, pseudonyms 21/21.

**Behaviour to know about.** A lone name written exactly as a word of another participant's name now takes that participant's code, even inside a source by someone else. For example, "Lucía" in a source by Lucia Lopez gives the code of the participant Lucía Fernández. This is R416's rule applied to words. Before, the source's own creator gave the code.

## FR-699 (a) — the Turkish capital I

**What I found.** Folding already makes I, İ, ı and i alike, so the name was always replaced. The fault was in *choosing* the code, because the strict key lowercases "I" to "i", not "ı":
- with the map {Işık → P-001, Isik → P-002}, "IŞIK" took the first entry in the map's order: P-002 when Isik came first;
- the citation coded a creator "IŞIK YILMAZ" the same way, through `mapCode`.

**What I built.** `looseI` (participant-names.ts) reads "i" + combining dot and "ı" as "i". It is applied:
- inside `strictWords`;
- as a new step in `exactCode`, after the strict key;
- as a new map step in `mapCode`, between the strict key and the folded name.

`identityKey`, `participantCodeOf` and `assignCodes` are unchanged, so who counts as the same person does not change.

**Tests:**
- naming.test.ts, "FR-699 (a)": "IŞIK", "Işık", "ışık" and "İŞİK" give P-001; "ISIK" and "Isik" give P-002; both map orders. "DAVID" gives David, not Dávid. These failed first.
- citation.test.ts, "FR-699 (a)": the creator and the title "IŞIK YILMAZ". This failed first.
- pseudonyms.test.ts, "FR-699 (a)": a guard. Text "IŞIK" is replaced as ışık, while `participantCodeOf(map, "IŞIK")` is still undefined (identity is unchanged).

## FR-689 — one true reason in both exports

**What I found.** In an encrypted project whose list of names is empty, `toCslItem` throws `ParticipantCodeMissingError` (core `csl-map.ts:318`). `buildExport` then filed the source under `PARTICIPANT_CODE_MISSING_NOTE`.

**What I built:**
- `refman-export.ts`: new `PARTICIPANT_NO_NAMES_NOTE` and a `noNames` count. They apply under toCslItem's own condition: the project keeps a list, the source has participants, and `mapKeys(rules.pseudonyms).size === 0`. `mapKeys` is now exported from `@ao/core`.
- `project-export.ts`: its own sentence in `notes.txt`.
- The existing sentence stays for a participant who truly has no code.

**Tests** (`refman-participants.test.ts`, "FR-689"):
- PSEUDO_GOV encrypted, P-001 with no details linked to an interview by the interviewer only: the new reason and notes in all three formats, for one source and for two, and in the open export. This failed first.
- The other condition: the list holds a name and a creator truly has no code. The old sentences appear in both exports. This is a guard.

## FR-677 — likely pairs said; nothing merged

**Where.** The participants screen (`packages/ui/src/screens/Fieldwork.tsx`, section "Participants"). Until now it showed codes only.

**What I built:**
- **core** — `likelyPairs(names)` (participant-names.ts): pairs of codes whose `normName`, with its spaces removed, are equal. That covers accents, voicing marks, case, spacing, "@" and punctuation, and a handle against a name. Each pair of codes is said once, with the first such names found. Exported with the type `NamedCode`.
- **library**:
  - `participantWholeNames(participants)` (pseudonyms.ts) takes each participant's whole names from its details: a name key that is not a part (`fullName`, `handle`, …), and first and last name joined. A first name alone is never used, so people who only share a first name are not paired.
  - `likelyParticipantPairs(repo, projectId, participants)` (repo.ts, exported from the package) combines the pseudonym map with those names. It is computed on each call and is kept and logged nowhere.
- **service** — `GET /projects/:id/participants` adds `likelyPairs`, computed only when `complete` (unlocked). A locked project gets `[]`. Sessions and consents are unchanged.
- **UI** — `LikelyPair` type. One note per pair (`role="note"`); codes and names go through `UserText`.

**Three alike:** I decided each pair is said once, so three participants give three notes.

**What the screen offers:** nothing that merges. Names cannot be edited on this screen: there is no details form, although the API has PATCH. A participant the pseudonym map refers to cannot be deleted. The sentence therefore says only that.

**Tests** (all failed first):
- core: the entry's two pairs, plus voicing marks and "김 민수"/"김민수"; three alike; no pair for a shared first name or for two spellings of one code.
- library: whole names from details; a real encrypted project with five creators gives exactly the two pairs, and the participants are unchanged afterwards.
- service: the pair, a shared first name not paired, sessions without the field; an encrypted project locked gives `likelyPairs: []` and no name in the body.
- UI: two notes word for word, every name in `dir="auto"`, nothing sent; `[]` and a missing field give no note.

## FR-699 (b) and FR-702's Hangul limit — stated

**Where.** The app says how names are replaced in the existing hint on the participants screen ("…identifying details stay out of citations and file names."). The UI has no reference-export or bibliography screen. I put the note directly under that hint, as a paragraph and a list labelled "What to check in an export".

**Test:** Fieldwork.test.tsx, "FR-699 (b), FR-702": the note and its five points, word for word. It failed first. Nothing in the matching changes.

## FR-702 — a profile filed under one code, its sources on another record

**Not built** (see NEEDS A RULING 1). Nothing already loaded can show the mismatch:
- the participants screen shows codes only and no profiles or collections;
- the source detail does not show participants;
- the collection "Profile: P-001" is never shown next to the participant record its sources point at.

## Researcher-visible sentences (new), word for word

1. Reference export, per source: "This source involves a participant, and no participant's name is recorded in this project yet, so it cannot be exported."
2. Reference export note: "1 source was left out because it involves a participant and no participant's name is recorded in this project yet, so the app cannot tell which names to replace. Cite it by hand." / "N sources were left out because they involve a participant and no participant's name is recorded in this project yet, so the app cannot tell which names to replace. Cite them by hand."
3. Open export `notes.txt`: "1 source is not in sources.bib and sources.csl.json because it involves a participant and no participant's name is recorded in this project yet, so the app cannot tell which names to replace. Cite it by hand." / "N sources are not in … because they involve … Cite them by hand."
4. Participants screen, per pair: "‹P-001› (‹Lucía Fernández›) and ‹P-002› (‹Lucia Fernandez›) may be the same person: their names differ only in accents, marks, spacing or punctuation, or as a handle and a name. They are kept as two participants, each with its own code, sources and consent records; nothing has been merged, and this screen cannot merge them."
5. Participants screen: "Names are replaced by codes in citations, exports and file names, but not every way of writing a name is found. When you check an export, look for:" followed by these points:
   - "a first name alone inside another author's or organisation's name (“Friends of Rosa”): it is kept as written;"
   - "a name of three letters or fewer, alone or in a pair (“Li”, or “Li Na” out of “Wang Li Na”): only the whole name is replaced;"
   - "a Korean name written with a space between every syllable (“김 민 수”): it is not replaced in a title;"
   - "the interviewer's own name: it is replaced by a code when it contains a participant's whole name;"
   - "a word with an invisible (soft) hyphen in it: its parts are read as separate words, so a participant's name inside it may be replaced."

   The list's accessible name is "What to check in an export".

## Existing tests changed

None. Every addition is a new describe block at the end of an existing file.

## NEEDS A RULING

1. **FR-702: seeing the mismatch needs a new scan.** No screen has both the profile's folder/collection code and the participant record of its sources loaded.
   - **Cost:** per project, one listing of `profiles/`, one read and decrypt of each `profile.json`, and one read of each profile's source (plus its posts' participant links if they are checked too), all while unlocked. That is linear in the number of profiles and small in practice.
   - **Options:** (a) do this on the participants read and say per profile: "The profile filed under P-001 has its sources on P-002's record: the profile's folder and its sources disagree." (b) Leave it as a stated limit only.
   - **Recommendation:** (a), as a small task of its own.
2. **FR-689: the formatted bibliography and "copy as citation" still give the false reason.** Both refuse the whole request through the service's "A participant in these sources has no participant code yet, so they cannot be cited." (`apps/library-service/src/errors.ts:165`), in the no-names case and in the unencrypted no-list case. Core throws one `ParticipantCodeMissingError` for every case. The brief's "both exports" were built as the reference export and the open export, which the FR-A14 review's M1 names.
   - **Recommendation:** give core's error a reason (no names) and add a second service sentence: "A participant in these sources has no name recorded in this project yet, so the app cannot tell which names to replace, and they cannot be cited."
3. **FR-677: real names are now shown on the participants screen (unlocked only)** inside the pair notes. Until now that screen showed codes only. This is as the brief asks; I name it because it is new on that screen.

## Found that the brief did not expect

- FR-699 (a): folding already made the Turkish I's alike, so the name was always replaced. The fault was only in choosing the code (the strict key), which is what I mended. Identity is unchanged: creators "IŞIK" and "ışık" still become two participants, and FR-677's note now says them as a likely pair.
- `participantRules`' comment says `keepsNameList` tells "no list" apart in the bibliography too (R390 d). The formatted bibliography does not use it (point 2 above).
- The common reader brief's step "merge `claude/pdf-reader-highlights`" belongs to another round. I did not do it: my base is 7a7125e, as the dispatch says.

## Runs (last summary line of each; one file at a time, `nice -n 10`)

- core `src/naming.test.ts`: Tests 115 passed (115)
- core `src/citation/citation.test.ts`: Tests 120 passed (120)
- core `src/model/model.test.ts`: Tests 27 passed (27); `src/blank.test.ts`: Tests 31 passed (31) (both after FR-698)
- library `src/repo/pseudonyms.test.ts`: Tests 21 passed (21)
- library `src/repo/fieldwork.test.ts`: Tests 31 passed (31)
- library `src/export/bibliography.test.ts`: Tests 33 passed (33)
- library `src/export/refman-export.test.ts`: Tests 21 passed (21)
- library `src/export/refman-participants.test.ts`: Tests 16 passed (16)
- library `src/export/project-export.test.ts`: Tests 20 passed (20)
- library `src/capture/profile-capture.test.ts`: Tests 64 passed (64)
- library `src/repo/repo.test.ts`: Tests 63 passed (63)
- service `src/fieldwork-governance.test.ts`: Tests 25 passed (25)
- service `src/server.test.ts`: Tests 166 passed | 1 skipped (167)
- ui `src/screens/Fieldwork.test.tsx`: Tests 34 passed (34)
- ui `src/dialogs.r145.test.tsx`: Tests 42 passed (42); `src/screens/governance.firstReads.test.tsx`: Tests 37 passed (37); `src/routes/governance.test.tsx`: Tests 26 passed (26)
- typecheck: @ao/core, @ao/library, @ao/library-service, @ao/ui clean
- `lint:colours`: "ok: no hard-coded colours"; `lint:css`: clean

---

# Fix round (R773)

Fresh implementer. Worktree `.claude/worktrees/kg-4`, branch `r21-e-names`, from d781652. Head **58989d5**: eight commits, one per finding, not pushed. `git status --short` is empty.

| Commit | Finding |
|---|---|
| 07beb3f | I1: a span of two words takes only a participant's one-word names |
| f4da8eb | I2: a lone word takes the source's own participant's code first |
| 806a0ea | I3: a pair is two codes only; at most 20 notes; cleared at a lock |
| 85fc8f0 | FR-689, the bibliography and "copy as citation" |
| 3efbd5a | Minor 1: the locked service test can fail |
| 2489ace | Minor 2: the joined-handle test |
| eb055d7 | Minors 4 and 5: the limits note |
| 58989d5 | Minor 7: the singular open-export sentence |

"Failed first" below means I ran the test against the code before the mend and saw it fail for the right reason. For I1 and I2, I put HEAD's `participant-names.ts` (and `naming.ts`) back for one run from a copy in my scratchpad, and then restored my version. For Minors 1, 2 and 7 the test already passed, so I proved it can fail by removing the guarded line for one run and then restoring it with `git checkout -- <file>`. I did not use git stash.

## I1: no pooling across names (`packages/core/src/participant-names.ts`)
- The words index now records, for each word, whether its name is that one word (`WordCand.lone`, :445; set in `addWords`, :489).
- `codeByWords` (:589) counts only `lone` words when the span has two or more words. A one-word span still takes the words of any name.
- Tests (all failed first):
  - naming.test "R773 I1": the review's two rows give P-001. In the other direction, separate one-word details ("Maria", "Lopez" → P-002) still give P-002, and "María López" gives P-001.
  - citation.test "R773 I1": both rows in a title give P-001.
- FR-698 (i) still holds: its tests are unchanged and pass, the mirror image included.

## I2: the source's own participant first (by ruling; FR-698 ii is not mended)
- `ScrubOptions.own` (participant-names.ts:282): the codes of the source's coded creators.
- `ownCode` (:607): applies only to a one-word span. When an own code has a name that folds to the word (in the matched pattern's candidates, or as a word of any name in any index), that code is printed. If the exact candidate is one of the own codes, it is that one; otherwise the match's own code if it is an own code; otherwise the first found.
- `chooseCode` (:622) tries `ownCode` first, then exact, then words, then the folded match.
- Callers:
  - `pseudonymize(text, map, own = [])` (naming.ts:195). The folder name passes the creators' codes (`repo/sources.ts:574`). The export's file names pass none.
  - The citation's text scrub passes the coded creators' codes (`csl-map.ts:356`).
- Tests:
  - naming.test "R773 I2…": a source by Ana Pena (own P-002) and its mirror give P-002 throughout, while whole names are still chosen exactly. This failed first.
  - naming.test "(ii) where the source's own participant is not a candidate…": the exact spelling and the words step decide. With own P-002 the result is P-002. This failed first on the own assertion; the rest is a guard.
  - citation.test, four tests:
    - "Ana Pena" plus its mirror: failed first.
    - "Lucía" in Lucia Lopez's interview → P-002, and "Lucia" in Lucía Fernández's → P-001: failed first. On HEAD the second gave P-002, a further wrong code that the review had not listed.
    - "Los García de Sevilla" → P-002: failed first.
    - Own participant not a candidate, so the spelling picks between two others: a guard.
  - pseudonyms.test:
    - "(ii)" via `participantNames` with own codes: failed first.
    - A real `addSource` in an encrypted project: "La familia García" by Luis Garcia gives the folder "… P-002 - La familia P-002". This failed first: it was P-001.
- **Existing tests changed by the ruling** (all from the first implementer):
  - naming.test "(ii) a lone family name written exactly…", now "R773 I2: a lone name in a source by Ana Pena…";
  - citation.test "(ii) a lone family name in a source by Ana Pena…", now "R773 I2: …her own code, 'Peña' and 'Pena' alike…";
  - pseudonyms.test "(ii) a source by Ana Pena (P-002)…", now "R773 I2: …alone are her own code…".

## I3: codes only, at most 20 notes, cleared at a lock
- core `likelyPairs` (:985) returns `Array<[string, string]>` (two codes). `NamedCode` is removed.
- library `likelyParticipantPairs` (repo.ts:1735) returns codes. The service passes the result through unchanged.
- The UI type is `LikelyPair = [string, string]` (`api/governance.ts`).
- In `Fieldwork.tsx`, each note names the two codes through `UserText`. `MAX_PAIR_NOTES = 20`, and beyond that one line says how many more.
- **Lock.** The sibling screen, the Governance form, learns of a lock through the route's `projectLocked` (the route already follows the event stream on /fieldwork, R463 M4). So:
  - the route now passes `projectLocked` to Fieldwork (`routes/governance.tsx:37`);
  - at a lock, Fieldwork clears the pairs and every participant's `details`, sets `complete` false (which shows the existing line "This project is locked: identifying details, places and notes are hidden until it is unlocked."), and reads the records again;
  - at an unlock it reads them again;
  - an answer that started before the lock is dropped by `useLatestRead`.
  - This is about 15 lines (Fieldwork.tsx:216-229), so I built it.
- Tests (all failed first):
  - core "R773 I3: a pair carries the two codes only";
  - Fieldwork.test:
    - the note word for word, with the codes isolated;
    - 23 pairs give 20 notes and "and 3 more pairs."; 21 give "and 1 more pair."; 20 give no line;
    - the lock: with the re-read held back, the notes are gone at once and the locked line is shown; after the unlock the pair is said again;
  - governance.test "R773 I3": a lock pushed on the stream while Fieldwork is open removes the note and shows the locked line. With the route's prop removed, this test fails.
- **Existing tests changed:**
  - naming.test FR-677: the `pair` helper now gives codes;
  - pseudonyms.test FR-677 "two creators…": the pairs are now codes;
  - fieldwork-governance.test FR-677 "two participants…": the pairs are now codes, and no name appears in `likelyPairs`;
  - Fieldwork.test FR-677 "one note per pair…": replaced by "R773 I3: one note per pair, naming the two codes only".
  - Each change is by ruling (3).

## FR-689, the formatted bibliography and "copy as citation"
- `ParticipantCodeMissingError` now has a `reason` (`csl-map.ts:92-104`):
  - `"no-names"` when there are participants and the map is empty (:325);
  - `"no-code"` for a creator without a code (:333), which is also the default.
  - The message is unchanged.
- `apps/library-service/src/errors.ts:165-169` maps `no-names` to the new sentence. Every other case keeps the existing sentence.
- Tests (all failed first):
  - citation.test "R773 (FR-689)": both reasons, from toCslItem.
  - refman-participants.test "R773": `exportBibliography` and `citeSources` reject with `no-names` in an encrypted project with P-001 and no name, and with `no-code` in another project where a creator has no code.
  - fieldwork-governance.test "R773 (FR-689)": `toApiError` gives the new sentence for `no-names` and the old one for `no-code` and for the default.

## Minors
- **Minor 1.** I changed the existing test fieldwork-governance.test "an encrypted project, locked: no pair is said". Its participants are now made through two identifiable interview sources in a project with `pseudonymizeFileNames: true`, so the map holds "Lucía Fernández" and "Lucia Fernandez" and the details are empty. With the route's `fw.complete ?` guard removed, it fails with 423. Restored, it passes.
- **Minor 2.** naming.test "R773 (Minor 2)": "@mariacocina" against "Maria Cocina", both orders, plus "Maria Cocinas" not paired. With the space-stripping removed, it fails.
- **Minors 4, 5.** The limits note was changed as ruled, and the existing UI test "the note and its five points" became "…six points…". It failed first.
  - citation.test "R773 (Minors 4, 5)" checks each point against the code. These three are guards and pass on the code as it stands:
    - "Li and Li Na talk" with {Wang Li Na} is kept, and "Wang Li Na" gives P-001;
    - "김 민 수 인터뷰" is kept in a title and in a file name, while "김민수"/"김 민수" give P-001;
    - "Entrevista con Lucía" in Lucia Lopez's interview gives P-002.
- **Minor 7.** refman-participants.test FR-689: the open export with one such source says "1 source is not in … Cite it by hand.". With the singular branch removed, it fails.
- **Minors 3, 6, 8**: see the known limits below.

## The review's probe table, after the fix round
Checked by a probe script on the current code: `pseudonymize`, with own codes where the row is a source's.

| Map / creators | Text | Old | Review's "new" | After the fix round |
|---|---|---|---|---|
| {Ana, Peña→P1; Ana Pena→P2} | Ana Peña | P2 | P1 | P1 |
| same | Ana Pena | P2 | P2 | P2 |
| same | Peña, Ana / ANA PEÑA | P2 | P1 | P1 / P1 |
| same | AnaPeña | P2 | P2 | P2 (M6, accepted) |
| mirror {Ana, Pena→P1; Ana Peña→P2} | Ana Pena / Ana Peña | P2 / P2 | P1 / P2 | P1 / P2 |
| {Hương, Trần→P1; Tran Huong→P2} | Trần Hương / Hương Trần | P2 | P1 | P1 / P1 |
| same | Tran Huong / Trần Huong / Hường Trần | P2 | P2 | P2 / P2 / P2 |
| {Nguyễn Văn An→P1; Nguyen Van An→P2} | three spellings | P1/P2/P1 | same | P1/P2/P1 |
| {Abd al-Raḥmān→P1; Abd al-Rahman→P2} | three spellings | P1/P2/P1 | same | P1/P2/P1 |
| {Ana Pérez-Gil→P1; Ana Perez-Gil→P2} | Pérez-Gil / Ana Pérez Gil | kept / P1 | same | kept / P1 |
| {José Luis Rodríguez Zapatero…} | Rodríguez Zapatero / Rodriguez Zapatero | P1/P2 | same | P1/P2 |
| folder, source by Luis Garcia | La familia García | P2 | P1 | **P2** (I2; also proved through a real addSource) |
| citation, source by Luis Garcia (P2), {Ana García→P1} | Los García de Sevilla | P2 | P1 | **P2** (I2) |
| citation, source by Ana Pena (P2) | La familia Peña; Peña y Pena | P2;P2;P2 | P1;P1;P2 | **P2;P2;P2** (I2) |
| its mirror, source by Ana Peña (P1) | Peña; Pena | P2;P2 | P2;P1 | P1;P1 (own first) |
| {Ana García→P1; Luis García, García→P2} | García / GARCIA | P2 | P2 | P2 / P2 |
| {Santos→P1; María Santos→P2} | Santos / María Santos / SANTOS | P1/P2/P1 | same | P1/P2/P1 |
| {Santós→P1; María Santos, Santos, María→P2} | Santos / Santós | P2/P1 | same | P2/P1 |
| {María López→P1; Maria Ruiz, @lopez.fan→P2} | Maria Lopez | P1 | P2 (wrong) | **P1** (I1) |
| {María López→P1; Maria Ruiz Lopez→P2} | Maria Lopez | P1 | P2 (wrong) | **P1** (I1) |
| citation, source by Lucia Lopez (P2), {Lucía Fernández→P1} | Entrevista con Lucía | P2 | P1 | **P2** (I2) |
| {Ana, Peña→P1; Ana Pena→P2} | Anabel y la peña flamenca | la P-001 | same | la P-001 |

The same spans are replaced before and after; only codes differ. No existing test of participant-names, pseudonyms or the citation code had to change, apart from the ones named above as changed by ruling.

## Researcher-visible sentences, new or changed (word for word)
1. Participants screen, per pair (codes through `UserText`; replaces the first implementer's sentence with names): "‹P-001› and ‹P-002› may be the same person: their names are the same or differ only in capitals, accents, marks, spacing or punctuation, or as a handle and a name. They are kept as two participants, each with its own code, sources and consent records; nothing has been merged, and this screen cannot merge them."
2. Beyond 20 notes: "and N more pairs." (N in digits). For N = 1: "and 1 more pair." (see NEEDS A RULING).
3. Service, formatted bibliography and "copy as citation", when no name is recorded: "A participant in these sources has no name recorded in this project yet, so the app cannot tell which names to replace, and they cannot be cited."
4. Limits note, points 2 and 3 changed and one point added:
   - "a name of three letters or fewer, alone or in a pair (“Li”, or “Li Na” out of “Wang Li Na”): it may be left as written;"
   - "a Korean name written with a space between every syllable (“김 민 수”): it is not replaced;"
   - "a first name or a family name alone, when two participants' names differ only in accents: it is given the code of the participant the source belongs to;"
   - The other points are word for word as before.

## NEEDS A RULING
1. **"and 1 more pair."** The ruling gives "and N more pairs.". I used the singular for N = 1, as the app's other counted sentences do (FR-689's notes, for example). This is a one-line change (Fieldwork.tsx, the `pairs.length - MAX_PAIR_NOTES === 1` branch) if the plural is wanted for every N.
2. **Own first also beats a participant whose one-word WHOLE name is the text.** Example: map {"Santos"→P-001, "María Santos"→P-002}, in a source by María Santos. "Santos" alone was P-001 before this batch (written exactly as P-001's whole name), and is now P-002 by the letter of I2 ("even if another participant's spelling matches the text exactly"). The review's Santos row has no own participant, so it is unchanged. If the ruling meant only a word of a longer name, `ownCode` should skip an own code when another candidate's whole one-word name is exactly the span.
3. **Not mine, seen in passing.** In an unencrypted project (no list possible), the formatted bibliography also gets the reason "no-names". So the service now says "has no name recorded in this project yet" where it used to say "no participant code yet". Neither sentence names "not encrypted", as the reference export's `PARTICIPANT_NO_LIST_NOTE` does. A third reason ("no-list") would be needed to say that.

## Known limits
- Minor 3 is closed by the new pair sentence ("are the same or differ only in capitals…").
- Minor 6 (accepted): "AnaPeña", written joined, gives the folded match (P-002) where "Ana Peña" gives P-001.
- Minor 8 (accepted): the pairs are computed on every read and are quadratic within one bucket of names that fold alike. The UI shows at most 20 notes and the rest as a count, but the service still computes and sends every pair (codes only).
- `own` reaches folder names and citation text. The export's file names (`project-export.ts` `nameOf`) have no source context, so a lone word there is chosen by the exact choice.
- The participants screen clears what it holds at a lock only through the route's `projectLocked`, which is followed on /fieldwork as on /governance. Rendered elsewhere without the prop, it does not clear.

## Runs (single files, `nice -n 10`, one at a time)
- core `src/naming.test.ts`: Tests 119 passed (119)
- core `src/citation/citation.test.ts`: Tests 128 passed (128). The FR-A10 time test failed once under load in an earlier run while other tests ran, and passed in every run after that.
- library `src/repo/pseudonyms.test.ts`: Tests 22 passed (22)
- library `src/export/refman-export.test.ts`: Tests 21 passed (21)
- library `src/export/refman-participants.test.ts`: Tests 17 passed (17)
- library `src/export/bibliography.test.ts`: Tests 33 passed (33)
- library `src/export/project-export.test.ts`: Tests 20 passed (20)
- library `src/repo/fieldwork.test.ts`: Tests 31 passed (31)
- library `src/repo/repo.test.ts`: Tests 63 passed (63)
- service `src/fieldwork-governance.test.ts`: Tests 26 passed (26)
- service `src/server.test.ts`: Tests 166 passed | 1 skipped (167)
- ui `src/screens/Fieldwork.test.tsx`: Tests 36 passed (36)
- ui `src/routes/governance.test.tsx`: Tests 27 passed (27)
- ui `src/screens/governance.firstReads.test.tsx`: Tests 37 passed (37)
- ui `src/dialogs.r145.test.tsx`: Tests 42 passed (42)
- typecheck @ao/core, @ao/library, @ao/library-service, @ao/ui: no errors
- No CSS was touched, so `lint:css` and `lint:colours` were not run.
- **Refused:** a permission check refused my removal of my own scratch copies and probes, so they were not deleted. They are in this session's private scratchpad, not a shared folder: pn-i1.ts, pn-i2.ts, naming-i2.ts, pn-m2.ts, pe-m7.ts, fg-full.ts, probe-i1.ts, probe-table.ts, runs.sh and runs.out. They are left for the owner to delete.

# Second fix (R783)

Commit 524eb52 on r21-e-names (from 58989d5). Not pushed.

## What changed
- `packages/core/src/participant-names.ts:618-626` (`chooseCode`): the exact candidate (`exactCode`) is checked first again, as at the base; the source's own participant (`ownCode`) decides a lone word only when no candidate is exact; then `codeByWords`, then the folded match. Doc comment updated. `ownCode` is unchanged.

## Rows (lone words; folder name and citation give the same code at each column)
| Text | Map | Source's own participant | Before (58989d5) | After (524eb52) | Base (7a7125e) |
|---|---|---|---|---|---|
| Santos | {Santos→P-001, María Santos→P-002} | María Santos, P-002 | P-002 | P-001 | P-001 |
| SANTOS | same | P-002 | P-002 | P-001 | P-001 |
| Santós | {Santós→P-001, María Santos→P-002} | María Santos, P-002 | P-002 | P-001 | P-001 |
| Peña | {Ana Pena→P-002, Peña→P-001} | Ana Pena, P-002 | P-002 | P-001 | P-001 |
| Pena | {Pena→P-001, Ana Peña→P-002} | Ana Peña, P-002 | P-002 | P-001 | P-001 |
| Rosa | {Rosa→P-001, Rosa María Pérez→P-002} | Rosa María Pérez, P-002 | P-002 | P-001 | P-001 |
| Rosa | {Rosa→P-001, Rosa Pérez→P-002} | Rosa Pérez, P-002 | P-002 | P-001 | P-001 |
| Cocinera / cocinera | {Cocinera→P-001, @cocinera→P-002} | @cocinera, P-002 | P-002 | P-001 | P-001 |

The ruled examples stay the own participant's code (existing tests, untouched, green): "Entrevista con Lucía" in Lucia Lopez's interview, "Los García de Sevilla" / "La familia García" by Luis Garcia, "La familia Peña" by Ana Pena (all P-002). "Maria Lopez" (I1) stays P-001 in both maps.

## Tests added (each seen failing first: every assertion gave P-002, checked one by one with soft assertions, then restored)
- `packages/core/src/citation/citation.test.ts:1295` "R783: a lone word spelled exactly as another participant's WHOLE name is that participant's code, even in the source's own participant's source (as before R773)" (citation titles, all rows above).
- `packages/library/src/repo/pseudonyms.test.ts:172` same name (the folder-name list from `participantNames`, all rows above).

## Existing test changed
- `packages/core/src/naming.test.ts:863`, in "(ii) where the source's own participant is not a candidate, the exact spelling picks the code of a lone family name": `pseudonymize("Peña y Pena", two, ["P-002"])` now expects "P-001 y P-002" (the base's answer), was "P-002 y P-002".

## Rows left (the base's citation disagreed with its folder name) — not mended
The reviewer's table has three such rows (the coordinator's brief says two; all are listed). Each now prints the source's own code in both places (probed, probe removed):
- "Santos", {Santós→P-001, María Santos→P-002}, by María Santos: base P-002 folder / P-001 citation; now P-002 / P-002.
- "Pena", {Ana Pena→P-002, Peña→P-001}, by Ana Pena: base P-002 / P-001; now P-002 / P-002.
- "Peña", {Pena→P-001, Ana Peña→P-002}, by Ana Peña: base P-002 / P-001; now P-002 / P-002.

## The limits note (Fieldwork.tsx:384)
True for the case it describes: when two participants' names differ only in accents ("Ana Peña"/"Ana Pena", "Lucía"/"Lucia …", "García"/"Garcia", Hương, Işık, Nguyễn rows), a first or family name alone is a word of those names, no candidate is an exact whole name, and the own participant's code is given (the existing tests pass untouched). One edge: where a participant's WHOLE recorded name is the single word itself ({Peña→P-001, Pena→P-002}, the test at naming.test.ts:863), the exact spelling now wins, as at the base and as ruled, so "Peña" in P-002's source is P-001. Whether that counts as "a family name alone" is for the coordinator; I did not reword the note.

## Runs (single files, nice 10)
core naming 119/119, citation 129/129; library pseudonyms 23/23, bibliography 33/33, refman-participants 17/17, project-export 20/20; service fieldwork-governance 26/26; typecheck @ao/core and @ao/library clean.
