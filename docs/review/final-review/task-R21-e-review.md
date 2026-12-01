# Round 21, batch E — review (FR-698, FR-699, FR-677, FR-702, FR-689)

Worktree `.claude/worktrees/kg-4`, branch `r21-e-names`, range 7a7125e..d781652. Reviewer did not build it. `git status --short` is empty; my probe files are removed.

## Verdict: READY WITH FIXES

One new wrong-code case in FR-698 (I1) must be mended. I2 needs a ruling. I3 is closed by the coordinator's ruling (3) if that ruling is applied in full.

## Important

**I1: FR-698 gives a code to a participant whose separate names each hold one word of the span.** In `packages/core/src/participant-names.ts:470-481` (`addWords`) and `:569-578` (`codeByWords`), a participant's words are pooled across all of their names, at any position. So a two-word span picks a participant who has no name that is the span. Probe (folder names, `pseudonymize`), old code against new:
- map {"María López"→P-001, "Maria Ruiz"→P-002, "@lopez.fan"→P-002}: "Maria Lopez" was P-001, is now **P-002**.
- map {"María López"→P-001, "Maria Ruiz Lopez"→P-002}: "Maria Lopez" was P-001, is now **P-002**. "Maria Lopez" is not a form of P-002, because R403 c makes runs contiguous.

The text is a folded match of P-001's whole name only, and the printed code belongs to another person. No test covers it.

Smallest fix: for a span of two or more words, count only that participant's one-word names (separate details, lone names), which still mends FR-698 (i). For a one-word span, keep the words of any name, as FR-698 (ii) needs. Add both rows above as tests.

**I2 (needs a ruling): the lone-word rule of FR-698 (ii) also applies to given names, and it beats the source's own interviewee.** Probe (citation): map {"Lucía Fernández"→P-001, "Lucia Lopez"→P-002}, a source by the interviewee Lucia Lopez (coded P-002), title "Entrevista con Lucía". It was "Entrevista con P-002" and is now "Entrevista con **P-001**".
- This is the same shape as the entry's case (ii), so the report's "behaviour to know about" is accurate.
- A shared given name that differs only by its accent (Lucía/Lucia, María/Maria) is far more common than such a shared family name. Here a metadata spelling without the accent now prints another person's code in that person's own interview.
- Map keys do not say which word is the family name, except for details (`firstName`/`lastName`) and creators (given/family).
- Options: (a) accept, as R416 by the letter; (b) limit the one-word step to a word known to be a family name (details and creators only). Option (b) would NOT mend (ii) when P-001 is known only by a whole-name map entry.

**I3: the pair notes stay on screen after a lock while the screen is open.**
- `Fieldwork.tsx:333-339`: `pairs` is set only by `load()`.
- The route renders `<Fieldwork key={pid}>` (`routes/governance.tsx:37`). On a lock from another window, the route re-reads the projects and shows "This project is locked", but Fieldwork is neither re-read nor remounted (it is not given `projectLocked`).
- So the two real names in each note stay visible, and stay in the page's memory, after the lock. I found this by reading the code, not by running it in a browser.
- Ruling (3) (codes only) closes this. If any name stays in the answer, clear `pairs` when the project locks.

## Minor (8)
1. `apps/library-service/src/routes/fieldwork.ts:37`: the `fw.complete ?` guard is not proved by any test. With the guard removed, `fieldwork-governance.test.ts` still passes 25/25, because the locked test has no pseudonym-map entries. Fix: have the locked test make the participants through sources (so the map is not empty), or assert that the pairs are not computed while locked.
2. `participant-names.ts:954`: removing `.replace(/ /gu, "")` keeps naming 115/115. The joined handle ("@mariacocina" against "Maria Cocina"), which is what the stripping is for, is untested. The stripping also pairs "Anabel" with "Ana Bel".
3. The pair sentence says the names "differ only in accents, marks, spacing or punctuation, or as a handle and a name". Two codes can carry identical names: a detail "Ana López" on P-011 and a map entry "Ana López" on P-010 are paired, though their names do not differ. The sentence does not mention case either ("IŞIK"/"ışık" are paired). Re-check this when ruling (3) rewrites the sentence.
4. Limit note, point 2, is stronger than the code (on the safe side). "Li Na" IS replaced in a source whose creator's given name is "Li Na" (probe: "Li Na; Li; Wang; Wang Li Na" → "P-001; Li; P-001; P-001"). File names replace a lone name of any length.
5. Limit note, point 3, narrows the limit: "김 민 수" is not replaced anywhere, file names included (probe: `pseudonymize("김 민 수 인터뷰")` gives it unchanged), not only "in a title". Fix: end the point with "it is not replaced".
6. With the separate-details map, "AnaPeña" (joined) gives P-002 while "Ana Peña" gives P-001. `codeByWords` needs one word per unit, so the joined form falls back to the folded match.
7. The FR-689 open-export sentence is tested in the plural only. Its singular branch (`project-export.ts:660`) is untested.
8. Every read of the participants screen decrypts the pseudonym map and pairs names again. This is linear: 5,000 distinct names took 80 ms on a loaded machine. Within one alike bucket the output is quadratic (500 alike names give 124,750 notes). That is unrealistic, but there is no cap.

## FR-698: probe table (text in → code out; old = 7a7125e)

| Map / creators | Text | Old | New | Right? |
|---|---|---|---|---|
| {Ana, Peña→P1; Ana Pena→P2} | Ana Peña | P2 | P1 | yes |
| same | Ana Pena | P2 | P2 | yes |
| same | Peña, Ana / ANA PEÑA | P2 | P1 | yes |
| same | AnaPeña | P2 | P2 | no (M6) |
| mirror {Ana, Pena→P1; Ana Peña→P2} | Ana Pena / Ana Peña | P2 / P2 | P1 / P2 | yes |
| {Hương, Trần→P1; Tran Huong→P2} | Trần Hương / Hương Trần | P2 | P1 | yes |
| same | Tran Huong / Trần Huong / Hường Trần | P2 | P2 | yes, or folded fallback |
| {Nguyễn Văn An→P1; Nguyen Van An→P2} | Nguyễn Văn An / NGUYEN VAN AN / Nguyễn Van An | P1/P2/P1 | same | unchanged |
| {Abd al-Raḥmān→P1; Abd al-Rahman→P2} | Abd al-Raḥmān / ABD AL-RAHMAN / Abd al-Raḥman | P1/P2/P1 | same | unchanged |
| {Ana Pérez-Gil→P1; Ana Perez-Gil→P2} | Pérez-Gil / Ana Pérez Gil | kept / P1 | same | unchanged (a run with a part under 4 letters is not a form) |
| {José Luis Rodríguez Zapatero→P1; Jose Luis Rodriguez Zapatero→P2} | Rodríguez Zapatero / Rodriguez Zapatero | P1/P2 | same | unchanged |
| folder list, source by Luis Garcia {Ana García→P1; Luis Garcia, Garcia, Luis→P2} | La familia García | P2 | P1 | by the entry's rule (ii) |
| citation, source by Luis Garcia (P2), map {Ana García→P1} | Los García de Sevilla | P2 | P1 | by rule (ii); see I2 |
| citation, source by Ana Pena (P2) | La familia Peña; Peña y Pena | P2;P2;P2 | P1;P1;P2 | as the entry asks |
| its mirror, source by Ana Peña | Peña; Pena | P2;P2 | P2;P1 | as the entry asks |
| two who share a family name exactly {Ana García→P1; Luis García, García→P2} | García / GARCIA | P2 | P2 | unchanged |
| {Santos→P1; María Santos→P2} | Santos / María Santos / SANTOS | P1/P2/P1 | same | unchanged |
| {Santós→P1; María Santos, Santos, María→P2} | Santos / Santós | P2/P1 | same | unchanged |
| {María López→P1; Maria Ruiz, @lopez.fan→P2} | Maria Lopez | P1 | **P2** | **wrong (I1)** |
| {María López→P1; Maria Ruiz Lopez→P2} | Maria Lopez | P1 | **P2** | **wrong (I1)** |
| citation, source by Lucia Lopez (P2), map {Lucía Fernández→P1} | Entrevista con Lucía | P2 | **P1** | I2 (ruling) |
| {Ana, Peña→P1; Ana Pena→P2} | Anabel y la peña flamenca | "la P-001" | same | unchanged (folder rule) |

(a) The existing test files ran untouched: naming 115/115, citation 120/120, pseudonyms 21/21. (c) No span was left that was replaced before: every probe row matches the same spans, old and new, and only codes differ. (`chooseCode` only picks the code. `findPlain` makes the same hits.) (d) Nothing new was replaced, for the same reason.

## FR-699 (a): the Turkish I
- Map {Işık→P1, Isik→P2}: "IŞIK", "Işık", "ışık", "İşık", "İŞİK" and "i̇şık" (i + U+0307) give P1, and "ISIK" gives P2, in both map orders. On the old code, "İşık" with the map order reversed gave P2.
- "DAVID" gives David (P1) in both orders. "Lİ" gives "Li" (P1).
- {Kılıç→P1, Kiliç→P2}: "KILIÇ" gives P2, by the strict key. "KİLİÇ" follows the map order. Both were so before.
- Identity: `identityKey`, `participantCodeOf` and `assignCodes` are unchanged. `looseI` appears only in `strictWords`, in `exactCode` and in `mapCode`. `mapCode` is used only by `csl-map.ts:185` `codeFor` (the printed code of a creator); its as-written and strict steps come first, so a creator recorded under its own key keeps that code.
- No case was found where the change makes another participant's name match: the folding already made the four I's alike.

## The five statements of the limit note (`Fieldwork.tsx:341-353`), checked against the code
1. A first name inside another author's or organisation's name is kept as written. **True** (probe: the author "Friends of Rosa" is kept, map {Rosa Pérez}).
2. A name of three letters or fewer alone or in a pair: only the whole name is replaced. **True for another person's source; stronger than the code otherwise** (M4).
3. "김 민 수" is not replaced in a title. **True, but narrower than the code**: it is not replaced anywhere (M5).
4. The interviewer's own name is replaced by a code when it contains a participant's whole name. **True**. Interviewer "Ana Ruiz Gómez" gives "P-001 Gómez". Interviewer given "Lucía Fernández", family "Ruiz", is coded P-001 as a whole. Interviewer "Ana Gómez" is kept.
5. A soft hyphen splits a word, so a name inside it may be replaced. **True** ("Rosa­leda" gives "P-001­leda").

## FR-677: what the service sends, and names elsewhere in the interface
- **On the wire today:** `GET /projects/:id/participants` adds `likelyPairs: [[{code, name}, {code, name}], …]`, only when `complete`.
  - The names are the pseudonym map's keys (`creatorKey`: a handle with its "@", a literal, or "given family") and each participant's whole names from details (fullName/handle/… and firstName + lastName joined). Each pair carries the first spelling found for each code.
  - The map keys were never in this answer before.
  - The page keeps the names in `pairs` state (`Fieldwork.tsx:110`) and shows them in each note. They are not cleared on a lock (I3).
  - Nothing is logged or kept on the service. The pairs are computed on each read in `repo.ts:1740` and come from the decrypted map.
  - A lock between the read and the map read is refused as locked (`core.key`).
- **The same answer already carried names:** `participants[].details` (fullName and the like) when unlocked (`fieldwork.ts:38`, `repo/fieldwork.ts:170`). They sit in the page's memory but are shown nowhere.
- **Names already shown in the interface when unlocked:**
  - No screen shows or edits participant details. The Fieldwork screen creates participants with `{}` only, and `updateParticipant` is unused in the UI.
  - Creators' names, which for interviews and social posts are the participants' names, are shown in the library table (`components/SourceTable.tsx:127`) and in the source detail (`screens/SourceDetail.tsx:613`).
  - Those names are entered at capture, at import and in "Edit details".
  - The participants screen itself showed codes only until this batch.

## FR-689
- Confirmed: the reference export (`refman-export.ts:485`) and the open export (`project-export.ts:657`) give the new reason only when the source is linked, the project is encrypted and no name key is recorded. The old sentence stays for a creator who truly has no code; the guard test passes.
- Confirmed: the false reason remains, as the coordinator says, in the formatted bibliography (`bibliography.ts:250`) and "copy as citation" (`bibliography.ts:177`). There `toCslItem` throws `ParticipantCodeMissingError` with no reason, from core `csl-map.ts:318` (no name recorded) and `:326` (a creator with no code). The service turns both into "A participant in these sources has no participant code yet, so they cannot be cited." (`apps/library-service/src/errors.ts:165`).

## Mutations (each restored)
- `chooseCode` without `codeByWords`: naming fails 3 (FR-698 i, ii, "no name is left").
- `looseI` as the identity: naming fails 1 (FR-699 a) and citation fails 1 (FR-699 a).
- `likelyPairs` without the same-code skip: naming fails 2 (three alike; one participant's two spellings).
- `likelyPairs` without the space stripping: **no test fails** (M2).
- Service: pairs computed while locked: **no test fails** (M1).
- `refman-export` without the FR-689 branch: refman-participants fails 1 (FR-689).

## Runs (single files, nice 10)
- core: naming 115/115, citation 120/120.
- library: pseudonyms 21/21, refman-participants 16/16.
- service: fieldwork-governance 25/25.
- ui: Fieldwork 34/34.
- Typechecks of core, library, library-service and ui: clean.

## Not checked
- The lock while the screen is open (I3), in a real browser or app: found by reading only.
- A real Mac (WebKit, VoiceOver reading of the notes and the list).
- The bibliography/citation route tests (not run; the fact was confirmed by reading).
- `repo.test.ts`, `server.test.ts` and the e2e scenarios (not run).
