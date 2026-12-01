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

---

# Second look (fix round d781652..58989d5, Ruling R773)

Same reviewer. `git status --short` is empty, and my probe has been removed.

## Verdict: READY WITH FIXES

I1, I3, FR-689 and Minors 1, 2, 4, 5 and 7 are mended as ruled, and each has a test that fails when its mend is removed. I2 is NOT mended as the ruling intends. A lone word that another participant's name spells EXACTLY now prints the source's own participant's code, where the base printed the exact one. One line mends it (I2-a below).

## Important

**I2-a: "own first" overrides the exact choice the base already made.** `packages/core/src/participant-names.ts:624` reads `mine ?? exactCode(…) ?? codeByWords(…) ?? p.code`, and `ownCode` (:607) counts the own participant from the words of ANY of its names, its handle included.

The base never had "own first". It had R416's exact choice among the pattern's candidates. It printed the source's own participant only because, when no candidate was exact, the fallback was the first candidate, or because the other participant was not a candidate at all (only a word of their longer name).

So wherever another participant is a real candidate with an exact spelling, the head departs from the base. The rows are in the table (marked ≠).

Smallest fix, at :624: `exactCode(…) ?? mine ?? codeByWords(…) ?? p.code`. I applied this for one run and then restored the file.
- Every row of the table where the source has its own participant then equals the base, except where the base's citation disagreed with its own folder name; there the fix gives the own exact code in both.
- `citation.test.ts` 128/128 and `pseudonyms` stay green.
- One assertion of `naming.test.ts` fails. It pins the departure: `naming.test.ts:863` `pseudonymize("Peña y Pena", two, ["P-002"])` expects "P-002 y P-002". The base gives "P-001 y P-002", because "Peña" is P-001's own one-word name, spelled exactly. Change it to "P-001 y P-002".
- Every example the ruling names (Lucía, both García rows, La familia Peña) stays the own participant's code with the fix: there the own participant is the only candidate, or no candidate is exact.

**Your question (the implementer's flag), "Santos" alone in a source by María Santos, map {Santos→P-001, María Santos→P-002}:**
- **Base: P-001** (folder name and citation).
- First round: P-001.
- **Now: P-002.**
- By the ruling's intent ("exactly what the base printed"), **P-001 is right**. "Santos" is P-001's whole name, spelled exactly, and P-001 was a candidate at the base.
- The same holds for "SANTOS", for "Santós" against {Santós→P-001}, for "Rosa" against {Rosa→P-001} in a source by Rosa Pérez or Rosa María Pérez, and for "Cocinera"/"cocinera" against {Cocinera→P-001} in a source by "@cocinera".
- The fix above gives P-001 in all of them.

## Minor (3)
1. A word of the own participant's HANDLE now gives the own code. With {Rosa→P-001} and a source by "@rosa.cocina" (P-002), "Rosa" was P-001 at the base and is P-002 now.
   - The ruling speaks of "one word of a name, given or family"; a handle is neither.
   - `ownCode` :609 takes words from every index entry. The fix of I2-a closes this row.
   - To close it for good, count the own participant only among `p.cands`, not `ix.words`.
2. Limit note, new point: "it is given the code of the participant the source belongs to". This is true for folder names and citations. It is not true for the open export's file names: `project-export.ts:436` calls `pseudonymize(out, map)` with no `own`, so the exact choice decides there. The implementer states this as a known limit. Either pass the source's codes there, or end the point with "(in citations and folder names)".
3. After a lock, `Fieldwork.tsx:218-227` clears the participants' details and the pairs, but not the sessions' places and notes. Those stay shown until the re-read settles, and stay for good if the re-read fails (the service cannot be reached). The locked line is shown meanwhile. Fix: clear the identifying fields of sessions and consents too, or empty both lists at the lock.

(The implementer's NEEDS A RULING 3: in an unencrypted project the bibliography now says "no name recorded … yet" where the true reason is that no list can be kept. This is not part of this batch. Before, it said "no participant code yet", which is also untrue, so the fix makes nothing worse.)

## Table: lone words in a source that has its own participant (folder name / citation; base 7a7125e, first round d781652, now 58989d5)

| Map, source by | Text | Base | First round | Now | Now = base? |
|---|---|---|---|---|---|
| {Santos→P1, María Santos→P2}, by María Santos (P2) | Santos | P1/P1 | P1/P1 | P2/P2 | ≠ (base right) |
| same | SANTOS | P1/P1 | P1/P1 | P2/P2 | ≠ (base right) |
| mirror: same map, by "Santos" (P1) | Santos | P1/P1 | P1/P1 | P1/P1 | = |
| {Santós→P1, María Santos→P2}, by María Santos | Santós | P1/P1 | P1/P1 | P2/P2 | ≠ (base right: exact) |
| same | Santos | P2/P1 | P2/P2 | P2/P2 | folder = (base's citation was the folded P1) |
| {Ana Peña→P1, Ana Pena→P2}, by Ana Pena | Peña / Pena / PEÑA | P2 | P1/P2/P1 | P2 | = (ruled) |
| same, by Ana Peña (P1) | Peña / Pena | P1 | P1/P2 | P1 | = |
| {Ana Pena→P2, Peña→P1 (a detail)}, by Ana Pena | Peña | P1/P1 | P1/P1 | P2/P2 | ≠ (base right: exact) |
| same | Pena | P2/P1 | P2/P2 | P2/P2 | folder = |
| {Ana García→P1, Luis Garcia→P2}, by Luis Garcia | García / Garcia | P2 | P1/P2 | P2 | = (ruled) |
| {Ana García→P1, Luis García→P2}, by Luis García | García | P2 | P2 | P2 | = |
| {Lucía Fernández→P1, Lucia Lopez→P2}, by Lucia Lopez | Lucía / Lucia | P2 | P1/P2 | P2 | = (ruled) |
| same, by Lucía Fernández (P1) | Lucia / Lucía | P1 | P2/P1 | P1 | = |
| {Rosa→P1, Rosa María Pérez→P2}, by P2 (another's WHOLE name, exact) | Rosa | P1/P1 | P1/P1 | P2/P2 | ≠ (base right) |
| {Rosa→P1, Rosa Pérez→P2}, by P2 | Rosa | P1/P1 | P1/P1 | P2/P2 | ≠ (base right) |
| {Pena→P1, Ana Peña→P2}, by Ana Peña (own part exact, folds to another's whole name) | Peña | P2/P1 | P2/P2 | P2/P2 | folder =, citation ≠ (now right: own and exact) |
| same | Pena | P1/P1 | P1/P1 | P2/P2 | ≠ (base right: P1's whole name, exact) |
| {Cocinera→P1, @cocinera→P2}, by @cocinera (a lone handle) | cocinera / Cocinera | P1/P1 | P1/P1 | P2/P2 | ≠ (base right) |
| same | @cocinera | P2 | P2 | P2 | = |
| {Rosa→P1, @rosa.cocina→P2}, by the handle | Rosa | P1/P1 | P1/P1 | P2/P2 | ≠ (Minor 1) |
| {Trần Hương→P1, Tran Huong→P2}, by Tran Huong | Hương / Huong | P2 | P1/P2 | P2 | = |
| {Işık Yılmaz→P1, Isik Yilmaz→P2}, by Isik Yilmaz | IŞIK / Işık / ISIK | P2 | P1/P1/P2 | P2 | = |
| {Nguyễn Văn An→P1, Nguyen Van An→P2}, by P2 | Nguyễn / Nguyen | P2 | P1/P2 | P2 | = |

**The own participant NOT a candidate (point 2):**
- By Wei Chen (P3), with {Ana Peña, Peña→P1; Ana Pena, Pena→P2}: "Peña" gives P1, "Pena" P2, "PEÑA" P1, "Pêna" P1 (the folded fallback). "Santos" against {Santos→P1, María Santos→P2} gives P1.
- These are identical in all three versions.
- No probe row has a span replaced at the base and left as written now, or the other way round. Only codes change; `findPlain`'s spans are untouched by both rounds.

**Two words (point 3), now = first round = wanted:**
- "Maria Lopez" gives P1 in both of I1's maps, as at the base, and in a source by Maria Ruiz too.
- FR-698 (i): "Ana Peña" and "Peña, Ana" give P1. The mirror: "Ana Pena" gives P1 and "Ana Peña" P2.

## Points 4 to 7
- **4, pairs:**
  - The answer is `likelyPairs: [["P-001","P-002"]]`. `fieldwork-governance.test` reads the raw JSON and checks that no name is in it, and core checks `/Luc|Fern|maria|Cocina/`. `likelyPairs` (core :985) builds codes only, so no map key can reach the answer.
  - The note is word for word as ruled: `Fieldwork.tsx` :367-371, asserted through `textContent`.
  - At most 20 notes, then "and N more pairs." ("and 1 more pair." for one): tested.
  - How the screen learns of a lock: the route already follows the library's event stream on /fieldwork (`onGovernance`) and re-reads the projects. Its `projectLocked` is now passed to Fieldwork (`routes/governance.tsx:37`). There an effect clears the pairs, strips `details` from every participant, sets `complete` false and re-reads (:216-228). `governance.test` "R773 I3" pushes a lock on the stream and sees the note go.
  - Still in memory after the lock: the sessions' and consents' records until the re-read settles (Minor 3). No participant detail remains in the screen's state.
- **5, FR-689:** core's error has a `reason`. `csl-map.ts:325` gives "no-names"; :333 and the default give "no-code". `errors.ts:166-168` gives the ruled sentence only for "no-names". The tests cover `exportBibliography` and `citeSources` with both reasons, and `toApiError` with both and the default. No HTTP-route test exercises it (the mapping is unit-tested).
- **6, the limit note:** all six points are word for word as the brief gives them.
  - Point 2 is true: "Li and Li Na" are kept.
  - Point 3 is true: "김 민 수" is kept in both a title and a file name.
  - The new point is true for folder names and citations, with Minor 2 for the export's file names. It is also stronger than "differ only in accents": while I2-a stands, it applies even to identical spellings (the Santos rows). After the fix it holds as written.
- **7, existing tests changed by the fix round:** each one is a ruled change.
  - naming "(ii) a lone family name written exactly…" (I2); citation "(ii) a lone family name in a source by Ana Pena…" (I2); pseudonyms "(ii) a source by Ana Pena…" (I2);
  - naming FR-677 `pair` helper (I3); pseudonyms FR-677 "two creators…" (I3); fieldwork-governance FR-677 "two participants…" (I3) and "…locked…" (Minor 1); Fieldwork "one note per pair…" (I3) and "the note and its five points" (Minors 4, 5).
  - No test of the base was loosened.

## Mutations (each restored)
- I1: `(!several || c.lone)` made always true. naming fails "R773 I1: a span of two words…", and citation fails "R773 I1: 'Maria Lopez' in a title…".
- I2: `ownCode` never called. naming fails 2 (the "R773 I2" test and the "(ii) …not a candidate" test), citation fails 4 (the three "R773 I2" tests and the Minors 4, 5 point), pseudonyms fails 2.
- I2-a variant (exact before own; see above): only `naming.test.ts:863` fails, the assertion that pins the departure.
- Earlier rounds: the space stripping and the locked guard are now covered (the implementer's report; not repeated here).

## Runs (single files, nice 10)
- core: naming 119/119, citation 128/128.
- library: pseudonyms 22/22, refman-participants 17/17.
- service: fieldwork-governance 26/26.
- ui: Fieldwork 36/36, governance routes 27/27.
- Typechecks of core, library, library-service and ui: clean.

## Not checked
- A real lock from another window in the desktop app (only jsdom tests).
- An auto-lock, if one exists.
- WebKit and VoiceOver.
- The bibliography and citation HTTP routes end to end.
- e2e.
