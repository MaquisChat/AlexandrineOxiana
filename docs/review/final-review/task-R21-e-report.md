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
