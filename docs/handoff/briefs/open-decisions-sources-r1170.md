# Sources of the open decisions, for the coordinator

> Written 25 December 2026 UTC (R1170), together with [the owner's list](../../review/open-decisions-2026-12-25.md). "(session folder)" was a folder on that session's machine and is gone. "This list" means the owner's list.

## 1. What this rests on

- Everything was read, nothing was run by me: no test, build, typecheck or browser. No repository folder was changed.
- Code: `af85a1f8`, and the line numbers are from there. New work starts from `wip/r1166-join` (bf87010e). Of the places named here, these stand elsewhere on it: `ui/screens/GovernanceSettings.tsx` :149 → :166, :623 → :749, :677 → :803, :1686 → :1804; `ui/screens/Capture.tsx` :1470 → :1548; `ui/screens/Library.tsx` :138 → :141; `lib/index/rebuild.ts` :806 → :843; `lib/repo/mutate.ts` :424 → :425; `lib/export/project-export.ts` :439 → :445.
- Records: `docs` at 0be17e80 (R1169). The newest listed fault is FR-1076. The line numbers of HO are those of d3bc09dc, because HO changes with every ruling.
- Send the four papers with this list: `docs/handoff/briefs/designs-r1166/`. Part B holds what they ask, word for word. If a question or a sentence changes there, change it here. **B3 has other letters than its paper:** (a) here is (b) there, the drive; (b) here is (a) there, the private folder; (c) is (c). B1, B2 and B4 have the same letters.
- Short forms: LEDGER, FL (fault list), FRO (the long page for the owner), ANS (the owner's answers), OI (the table of open items), PLAN, SPEC, HO (handover of 15 December), DESIGN (`docs/superpowers/specs/2026-11-09-research-workbench-design.md`). `lib/` = `packages/library/src/`, `ui/` = `packages/ui/src/`, `core/` = `packages/core/src/`, `shared/` = `packages/shared/src/`, `svc/` = `apps/library-service/src/`, `worker/` = `services/media-worker/ao_worker/`.
- **[V]** I read it in the code or the record. **[I]** my conclusion. **[S]** another helper ran or read it today, and I only checked the place in the code. Places in the tables without a mark are [V].

**A rule that four answers touch.** What was noted when a source came in never changes, and a stored original never changes: SPEC:113, :121, :589; DESIGN:100, :108, :473, :576; R76 (LEDGER:195–196), excepted only a restore (R92, R93, LEDGER:224–225). The code holds it for every write: `core/model/source.ts:38`, `lib/repo/sources.ts:141–158`, `:825`, `svc/routes/sources.ts:56`, `svc/errors.ts:219`. So:

- C4 (a), C15 (a) and D13 row 4 are worded as a dated, audited note beside the record, which the rules read first. A field of this kind outside the provenance exists since R76: `mergedExternalKeys`, `core/model/source.ts:227`. A mark set while the file comes in touches no rule.
- C6 (a) is a true exception, for an original and for the record. It needs a ruling of its own.
- Make one short design for all four before any of them. It must cover older versions of the app: they drop a field they do not know when they write a source (plain `z.object`, format 1) [I]. “Published work” could vanish that way, and “Destroy raw data” would take the article. A newer format would be read there as damage until D11 row 17 is built.

**What needs the owner:** R1089 and R1168 (5). D3 and D10 stay questions because words appear on a screen, D6 because R1089 leaves FR-900 open. FR-898 is counted as free here, although its entry says “for the owner's choice” (R991 (2)); a line in the ledger should say so.

## 2. Where each question comes from

### Part A and part B

| No. | From | Remark |
|---|---|---|
| A1 | `docs/handoff/briefs/plans-r1163/FR-904-repair.md`, section C6; R1165; guard at `lib/capture/page-fetch/fetch.ts:62` | |
| A2 | `plans-r1163/FR-986.md` | The brief (:425–431) names more that needs a word: what the popup says when its worker ends, a time after which it gives up, clearing a “…” left over. That a page is saved twice was seen with a stand-in only (its sections 1 and 4.6). A failure after the window has closed is told to nobody: `apps/browser-extension/src/background.ts:153–160`, and `browser-pages.md`, 15 |
| A3, A4 | `FR-977.md`, `FR-978.md` | |
| A5 | `FR-979.md`, correction A2 | Its draft, which it does not recommend: “This library can no longer be changed from this computer, so nothing was saved.” |
| A6 | `FR-983.md`, corrections 1 and 2 | |
| A7 | `FR-967.md`, section G; R1152 | A sentence only if the owner wants one: “This library was opened again. Nothing was changed.” |
| A8 | `FR-987.md`, R1113 | |
| A9 | FL:1577 (FR-988) | No brief |
| B1 to B4 | `fr845-…` sections 5 and 6, `fr839-…` sections 5 and 6, `decision-38b-…` sections 5 and 6, `earlier-comments-button.md` sections 5 and 6 | B1's “good to know” is what R1167 (4) wants the owner told. B1 points 1 and 3 hold up its tasks T5 to T7, B2 its tasks 6 and 7, B3 only the rare case and the sentences, B4 its task 5. The button's name goes out after B4's task 4, with the rows of its section 5 |

### Part C

| No. | From | Today's behaviour in the code |
|---|---|---|
| C1 | LEDGER:794, only a note “for the owner”; no paper put it to them. FL FR-820 (2) | `restoreBackup` `lib/export/backup.ts:2155` is called by tests only. Messages that send people to a backup: `ui/components/StatusBanner.tsx:135`, `:230`, `ui/components/PendingWritesDialog.tsx:186`, `shared/api/interrupted-changes.ts:102`, `:146`, `:157`, `:165`. The guide: `docs/governance/README.md:92–125`. To be repaired before a screen offers it: FR-1042 (a restored copy shares its lock with the original), FR-1008, FR-1012 |
| C2 | R176, LEDGER:762–763; ANS:24, :55; FRO:2124, :2460; SPEC:495 | The sentence `ui/screens/import/ReviewQueue.tsx:1573–1577`; `ui/screens/GovernanceSettings.tsx:1686` takes every due file; “Skip” and “Merge” delete a source, `lib/import/bulk/review.ts:206–212`; the service can delete one, `svc/routes/sources.ts:351`, no screen asks. A project's export takes every source, `lib/export/project-export.ts:439–441`, `:484–497`; no rule looks at a withdrawal, `core/governance/engine.ts:279–286`; only `ao export --source` picks single ones, `apps/cli/src/commands/export.ts:15–20` |
| C3 | FL FR-1000, FR-1009, FR-1010, FR-1001, in the order of the points | (1) “Due for destruction” in `ui/screens/GovernanceSettings.tsx` prints title and count. (2) `lib/repo/destroy.ts:180–181`; the certificate's words `lib/retention.ts:177–178`. (3) `lib/capture/profile-capture.ts:722`; `destroyable` `lib/retention.ts:185` takes originals only. (4) `ui/screens/Reader.tsx` opens only a stored PDF [S]; FR-1005 must be in first |
| C4 | R237 a, LEDGER:1171, asked there “for the owner” and never answered. What it means for authors and citations stands in no list | *The mark:* every way in takes it from the project's setting, `lib/import/common.ts:93`, `lib/capture/link-capture.ts:513`, `lib/repo/sources.ts:515`; no route and no screen changes it later. *Authors:* every author gets a code and a participant, `lib/import/attach.ts:366–374`, `:398–401`, `lib/repo/sources.ts:603–612`, `lib/repo/pseudonyms.ts:146–181`; shown `ui/screens/Fieldwork.tsx:353–361`; cannot be deleted, `lib/repo/fieldwork.ts:530–532`. *Citing:* `lib/export/bibliography.ts:200–202`, `:282–288`, `ui/components/CitePanel.tsx:90`, `:172–175`, the exact text in `bibliography.test.ts:136`; with the export rule off the code is cited, `core/citation/csl-map.ts:337–350`, `bibliography.test.ts:139`, `profile-capture.test.ts:684–701`. Authors added after the import get no code, so the source is refused, `svc/errors.ts:182` [I]. *The usual settings:* `core/governance/schema.ts:245`, `core/governance/engine.ts:243`, `:251–252`, `:262`. *Destruction:* `lib/retention.ts:195`. A mark set later must also take the authors off the list and out of the folder's name, unless they are real participants; hence “medium to large” |
| C5 | (1) A helper's row 25 ([approved, but not in the code](approved-not-built-r1170.md)). (2) New, in no list | (1) `ui/screens/Fieldwork.tsx:363` creates a participant with nothing; no screen calls `updateParticipant`, `ui/api/governance.ts:383`. The names to replace: `lib/repo/pseudonyms.ts:58–76`. A file's name becomes the title, `lib/import/resolve.ts:629–633`, and goes into the folder's name, `lib/repo/sources.ts:599–618`; a folder is never renamed. The two sentences on the screen: `ui/screens/Fieldwork.tsx:366`, `:377`. (2) `linkSourceToFieldwork` `lib/repo/repo.ts:533` is called by tests only. Links are made at `lib/import/device.ts:353–366`, `lib/import/bulk/run.ts:2126`, `lib/consent-docs.ts:155`, `lib/repo/sources.ts:603–612`. The withdrawal: `lib/repo/fieldwork.ts:424–464`; its words `ui/screens/Fieldwork.tsx:736`, `:742–744` |
| C6 | FL FR-1007 and FR-1034, for what is stored already | Comments: `worker/download.py:618–620`, stored in the details file and in the record, `lib/capture/link-capture.ts:628`; “Refresh existing” stores them again [S]; no screen and no index reads them. Places: the rules are told that a post has none, `lib/capture/link-capture.ts:519`, `lib/capture/profile-capture.ts:452`, `:465`; a photo with a place is refused there, `lib/repo/mutate.ts:416–424`. From now on R1168 (3) settles it. An export would carry both, but no screen or command starts one (`lib/index.ts:333`, FR-841) |
| C7 | FL FR-1017 | `svc/routes/libraries.ts:531–541` (one file in twenty), `lib/reconnect.ts:355–400`, `:552–582`: a file that cannot be read goes to the same list as a changed one; files of locked projects and online-only files are only counted; `ui/screens/MissingFiles.tsx:119–178` reads neither list. The feature guide (:55) says so since R1167 |
| C8 | New, in no list | `ui/components/StatusBanner.tsx:100`, `:101`, `:170`, `:176`, `:210`; `ui/components/RebuildIndex.tsx:64`; `ui/components/MediaTicketPlayer.tsx:152`. The first warning rests on the log alone, `lib/repo/audit-store.ts:260–283`, the third on the list alone, `lib/protocol-docs.ts:79`. The report is planned for phase 5 (SPEC:500) |
| C9 | FL FR-1003 | The rules are asked, nothing is kept: `lib/repo/fieldwork.ts:28–38`, `:60–82`, `:190–191`; `core/model/fieldwork.ts:4–20` has no place for a legal basis. `svc/errors.ts:121`; `ui/screens/Fieldwork.tsx:263`, `:429`. The decided label speaks of files (ANS:22, :57) |
| C10 | FL FR-788; decision 32, FRO:1514 | `ui/screens/NewRecoveryCode.tsx:179`, `:199`; no change of a passphrase in `lib/crypto/keys.ts` |
| C11 | FL FR-790; decision 33, FRO:1515 | `shared/api/library-place.ts:27`; shown only at `ui/screens/LibraryChooser.tsx:371` |
| C12 | FL FR-053, FR-238, FR-752; decisions 2 and 3, FRO:989 | Notes `ui/components/ReadableNameNote.tsx:9–10`, `ui/screens/GovernanceSettings.tsx:149`; the guide `docs/first-run.md:71–77`. The rules `core/governance/schema.ts:115–215`; the log `core/audit.ts:8–26`, `lib/repo/audit-reasons.ts:4–24`; the project's record `core/model/project.ts:5–60`, which also holds its languages, time zone and Zotero library numbers. Leftovers of a lock: FR-1014, part of decision 38 (b) |
| C13 | FL FR-197 to FR-199; decision 4 | `lib/crypto/keys.ts:157`; `ui/screens/NewProject.tsx:367` |
| C14 | FL FR-795 (6); decision 35; R796 | `shared/api/sources.ts:256`; `ui/components/SourceWaitNotice.tsx:94` |
| C15 | FL FR-1002; `docs/review/test-build-29.md:24`, `:86` | Every change asks the rules with the source's own basis, `lib/repo/sources.ts:128–133`, `:835`; one kind is shown by `fr846-hide-row-routes.test.ts:154–161`, the others are read |
| C16 | FL FR-791; decision 34 | `shared/api/governance.ts:89–112`; `:103` says that the change is refused; `lib/repo/mutate.ts:425` |
| C17 | FL FR-702 | |
| C18 | Decision 22; FL FR-643; the numbers FRO:2492 | `lib/lookup/context.ts:128`. LEDGER:3874 and FRO:2492 count decision 22 as decided, LEDGER:1838 (R381 c) calls it “not built”. No answer is on record |
| C19 | FL FR-778; FRO:1291 | `shared/api/destruction.ts:156`; the rule `core/governance/engine.ts:262`, on in a new project, `core/governance/schema.ts:245` |
| C20 | FL FR-681 | `shared/api/destruction.ts:25` |
| C21 | FL FR-705 | `lib/repo/projects.ts:319`; `ui/screens/AuditLog.tsx:63–70` |
| C22 | FL FR-816; SPEC:369 | |
| C23 | R1080 (LEDGER:4837), R1084 (:4918), R1087; plan `2026-12-15-picture-comment-governance.md`. The records hold no words for the three points | `ui/screens/PictureCommentsSetting.tsx`; `ui/screens/GovernanceSettings.tsx:541–542`: with the switch on in the rules and no verified permission the box is off and grey; other unsaved changes make it grey too. The proof: `lib/repo/picture-comment-approval.ts:117–145`. The way out through the text of the rules is [I] |
| C24 | (1) FL FR-1033, FR-1037 (9). (2) FL FR-872 (2); LEDGER:3803, :3826 | (1) `~/.cache/gallery-dl/cache.sqlite3` [S]. Take out only the rows the tool's Instagram part wrote; the person may use the tool themselves. (2) Where on a Mac is not known |
| C25 | Decisions 26, 27; FL FR-686, FR-711 | |
| C26 | FL FR-714, FR-715 | |
| C27 | (1) FL FR-132 (2). (2) FL FR-1023 | `lib/import/zotero-local.ts:91`, `:181`; the report's line `lib/import/zotero-local.ts:93`, `lib/import/zotero-web.ts:248–251` |

### Part D

| No. | From | Place |
|---|---|---|
| D1 | FL FR-847 (8) | `lib/capture/link-capture.ts:231`, `lib/import/common.ts:57`. No title is read from a recording, `lib/extract/exif.ts`, `lib/extract/index.ts:86–95`. A title from the file's name counts 0.5, from a companion file 0.85, the limit is 0.9: `lib/import/resolve.ts:596–634`, `core/import/confidence.ts:27`, `:33`, `core/model/import-batch.ts:8`. That the mark stays where names are replaced is my choice; the review queue asks for a look at such titles there, `ui/screens/import/ReviewQueue.tsx:120–123`, `:1386` |
| D2 | FL FR-827; ANS:13; FRO:2427, :2463 | `ui/screens/SourceDetail.tsx:170`, `:272`, `:977` |
| D3 | FL FR-844 (2) | `ui/screens/Library.tsx:138` |
| D4 | FL FR-860 | `lib/repo/mutate.ts:424–431`; `ui/screens/Capture.tsx:1470`; the way on is in the words of `shared/api/governance.ts:104` |
| D5 | FL FR-1037, FR-1039 (3), (5); `briefs/real-tools-r1168/` | 1 FR-1037 (1), `worker/download.py:410`; R1169 (6) already passes a running stream by, only the sentence waits · 2 (10), `worker/download.py:166`: the platform's words pass for four codes only. Let only known answers through: the tool also guesses, and calls a missing TikTok post a blocked address [S] · 3 (2), `worker/download.py:412`, `:428`; over 8 MiB, about 12,000 comments, nothing is shown or searched; only whole channels ask for comments, so 3 and 4 are met once FR-1006 is repaired · 4 (3), `lib/capture/comment-original.ts:49–50`, `ui/components/SavedComments.tsx:102` · 5 (4), `lib/capture/link-capture.ts:597` · 6 (5), FR-1032; FR-822 is near · 7 (6), `lib/capture/errors.ts:42` · 8 (7), SPEC:347 · 9 (8), `ui/screens/Capture.tsx:293`, `:315`; ADR 0009:188–190 fixed the picture tool on purpose · 10 `lib/capture/link-capture.ts:631` · 11 `shared/api/find.ts:125`, `lib/find/search.ts:131–137`; `shared/api/search-settings.ts:130–139`. What the tools do is [S] |
| D6 | FL FR-900; R1087 | The early end in Check A is probably FR-1051 |
| D7 | FL FR-634, FR-635; decision 23 | `ui/screens/GovernanceSettings.tsx:623`, `:677`. “unknown” is written at `lib/import/common.ts:186`, `lib/repo/sources.ts:516`, `lib/capture/page-capture.ts:138`, `lib/capture/browser-capture.ts:381`, `lib/capture/profile-capture.ts:1087`, `lib/find/runner.ts:1585` |
| D8 | FL FR-236; decision 9 | `ui/components/CitePanel.tsx:164` |
| D9 | FL FR-506, FR-520; decisions 10, 11 | `ui/screens/zoteroWords.tsx:20–31`; `ui/screens/ZoteroSync.tsx:873–880` |
| D10 | FL FR-655 (WB6 M2) | |

**D11, row by row:** 1 FR-844 (3) · 2 FR-871 · 3 FR-844 (1) · 4 FR-869 · 5 FR-847 (6) · 6 FR-852 (3) · 7 FR-828 (2) · 8 FR-838 (2), FR-847 (5) · 9 FR-870 · 10 FR-820 (3); `lib/repo/schedules.ts:168–181` takes a missing file for “no checks” · 11 FR-254 (2) · 12 FR-655 (WB4 M2) · 13 FR-655 (WB6 M1) · 14 FR-655 (WB6 M5); only folder names are known, `lib/move.ts:550–587` · 15 FR-655 (WB7 M6) · 16 FR-745 (1) · 17 FR-803 (6) · 18 FR-926 · 19 FR-930 · 20 FR-883 (5) · 21 FR-883 (4); ANS:14 · 22 FR-943, FR-995 (5) · 23, 24 FR-995 (2) · 25 FR-995 (4) · 26, 27 FR-995 (6): the names come from `lib/location.ts:52–115` and are what the rules want typed; `core/governance/engine.ts:370`, `:390–407`; each refusal must say which rule refuses and what helps (R179) · 28 FR-890 · 29 in no list, `apps/cli/src/errors.ts:53` · 30 the approved P36 ends with {note}, and nobody wrote the reasons for it, `shared/api/page-capture.ts:110` · 31 P53 and P54 without their second half, `shared/api/page-capture.ts:126–127`, dropped on purpose at `ui/components/PageCaptureOutcome.tsx:71–72`; the other way is to wait until the text is stored (medium, no word) · 32 FR-1015 (2); CM7 is approved for picture posts only · 33 FR-1015 (1); look first whether the listing itself can tell such a reel, then no word is needed · 34 FR-1015 (4), `lib/capture/link-capture.ts:232` · 35 FR-1074, R1169 (3); `ui/screens/Capture.tsx:1352`.

**D12, row by row:** 1 FR-1015 (3) · 2 FR-813 · 3 FR-807 (4) · 4 FR-950 · 5 FR-901 · 6 FR-918, FR-933 · 7 FR-935 · 8 FR-1016 (2) · 9 FR-867. The 26 free repairs stand in section 6.

**D13, row by row** (new as a list; DESIGN): 1 `ui/screens/import/ReviewQueue.tsx:2132–2195` is the only place · 2 `svc/routes/sources.ts:57` could change the kind; `ui/components/FieldEvidencePopover.tsx:205–300` changes authors, date and an existing DOI · 3 `svc/routes/citations.ts:123`, `:150` have no caller; `apps/cli/src/commands/export.ts:15` · 4 refused today, see section 1; `core/model/source.ts:49–53`; “consented” is written only at `lib/consent-docs.ts:164`, “public” only at `lib/capture/link-capture.ts:631` · 5 `ui/screens/Fieldwork.tsx:46–66`; `svc/routes/fieldwork.ts:50–76` takes both · 6 `svc/routes/citations.ts` takes a place, no screen sends one · 7 `core/citation/csl-map.ts:85` · 8 `lib/citation/custom-styles.ts:320` · 9 `core/import/filename-patterns.ts:3` · 10 `lib/export/backup.ts:137`, `:1956`, `svc/routes/projects.ts:210` · 11 `core/governance/schema.ts:132`; D11 row 26 depends on it · 12 `lib/registry.ts:264` · 13 `core/model/source.ts:162` · 14 DESIGN:187; `core/naming.ts:10–23` · 15 DESIGN:91.

**“Already approved by you”:** FR-840 (ANS:64); its plan asks you to tell the owner about replies (`approved/FR-840.md`, correction 3) · FR-807 (1), (2) and the time in FR-847 (6) (R824) · FR-822 (R834, LEDGER:2953) · other social posts: ANS:49 (answer A b), R1050 (LEDGER:4557), `lib/capture/page-parent.ts:7–23` · the note: ANS:62 (3F a).

### Part E and part F

| No. | From |
|---|---|
| E1 | R1087; PLAN:183, :692, :866, :1016; `docs/review/private-web-proposal-2026-12-14.md` |
| E2 | Decision 17; FL FR-288, FR-324; `worker/toolpins.py:195–206`; only import runs and the Zotero sync start it, `lib/import/bulk/run.ts:2311`, `:2392`, `svc/routes/zotero-sync.ts:247`; the request for one source has no caller, `svc/routes/sources.ts:513`. Homebrew: FR-1062; the app looks only in its own tools folder and in the folders it was started with, `apps/desktop/src-tauri/src/helper_env.rs:78–87`. The languages: FR-1063 |
| E3 | `docs/superpowers/specs/2026-11-25-phase-2-capture-and-media-scope.md:54–68`: points 1, 3, 4, 5, 6 and 9 are open; 2, 7, 8 and 10 are answered (R824 to R828); 11 is E2 |
| E4 | Decision 24; FL FR-649, FR-841; SPEC:590; `lib/export/project-export.ts:439`, `:494–496`. To be settled before a screen offers it: a project without encryption whose rules hide places is refused as soon as it holds one picture, video or sound, `lib/export/project-export.ts:492–495`, `lib/repo/mutate.ts:416–424` [S], with a sentence that speaks of storing |
| E5 | R206, LEDGER:987; `lib/import/zotero-web.ts:222` |
| E6 | The rest of decision 21; `lib/lookup/http.ts:64–65`; LEDGER:3879; `ui/screens/About.tsx:320` |
| E7 | PLAN:948 |

**E8, row by row:** 1 FR-369, FR-403 · 2 FR-171 · 3 FR-356, FR-372 · 4 FR-532 · 5 FR-568 · 6 FR-607, FRO:156–160 · 7 FR-326, R169 · 8 FR-609 · 9 FR-610 · 10 FR-719 · 11 FR-722 · 12 FR-731, FRO:517–519 · 13 decision 36 · 14 PLAN:1019 · 15 LEDGER:541, :637 · 16 R221, LEDGER:1094 · 17 R207 · 18 N19, R1045 (2) · 19 R1087, ANS:71 for picture posts; for videos `lib/capture/link-capture.ts:607–613`, `lib/capture/snapshot.ts:25–40`; storing only the three things there too would need no word · 20 R154 d, LEDGER:510 · 21 LEDGER:763 · 22 R824, FRO:1970–1973 · 23 R1088 (1) to (4) · 24 FR-655 (WB2 M3); OI proposed a repair, I recommend leaving it · 25 FR-745 (2) · 26 FR-883 (6) · 27 FR-883 (7) · 28 FR-932 · 29 PLAN:1016 · 30 R224 d, LEDGER:1107, asked there and never answered; `lib/import/bulk/run.ts:1612–1636` · 31 R199, LEDGER:953, :958, asked there and never answered; `packages/ui/scripts/pdfjs-assets.mjs:14`, `:44` · 32 FR-1073 (2); DESIGN:333 says “avatar”; `lib/capture/profile-snapshot.ts:165`, `:193`; the address is stored without the part that makes it work [S].

**“Not ready to ask yet”:** FR-1063, FR-1075 and, for the cloud folders, FR-1067, FR-1068, FR-1070 · the real collecting of picture-post comments, which HO:657 calls “the T3 decisions” (HO:818); its paper of options was announced on 16 December (LEDGER:5005) and is not in the repository, so it has to be written first · project checklist, section 4 · the private-web proposal · the comments paper, question 3 · SPEC:485 · SPEC:495 · the capture design of 3 December, :19 · DESIGN:259.

**“Read this first”:** FR-1005 with HO:44; FR-1065 and FR-1066: a project's record and its list of sources are written back whole from memory, `lib/repo/projects.ts:761`, `:782`, `lib/repo/sources.ts:330–341`, and a missing list counts as an empty one, `lib/repo/state.ts:758–760` · FR-1000, `lib/retention.ts:185–200` · feature guide:21 · FR-1033, FR-1034, FR-1007 · FR-1074: `worker/download.py:430`, `worker/jobs.py:131`, `lib/worker-client.ts:806`; that the tool copies the browser's file is in its own code; the made-up sign-ins were found there [S] · FR-1002 · A2 · FR-1051: `worker/transcribe.py:207`; the library's reader ends at its first error, `faster_whisper/audio.py`; the damaged recordings [S]; FR-1052 [S] · FR-1006 and FR-1025, together as R1168 wants · FR-1018, also for an item with only a link, a picture that stands alone, or a note that holds one [S] · FR-1038; FR-1047, `lib/find/search.ts:832–863` · FR-1058, `lib/extract/exif.ts:84–85` · the extension, in no list yet: `browser-pages.md`, 3, 4 and 11, `lib/extract/html.ts:78`, `:99`, `apps/browser-extension/src/background.ts:114–161`; its second reader is still at work.

**Part F:** `docs/review/test-build-30.md` with FR-1051 and FR-1052 · ANS:73 (22 cards) · R1013, R1028, FR-907 (2), FR-908 (2) · HO:785, :833–835 · FRO:2123 · FR-822 (2) · FR-996 with FR-260, 259, 217 to 219, 234, 158, 162, 316; LEDGER:1517; FR-436; FR-633; FRO part 23, :1949–1950 · the helpers: HO at 0be17e80, :44 · FRO:216–300 · OI:249–278 · R151 · PLAN:1008, :1020 · FR-551 · FR-458. FR-302, 310, 323, 237, 289 and 343 also need a Mac, but a build and a helper, not the owner's eyes. `main` is efcf0944. It holds the date mend of R817 since 2 December (LEDGER:2867), so nothing waits there any more.

## 3. Recommendations that are my own

The records recommend nothing for these, or say so: C3 to C9, C15, C24 (1), C27 (2), D5, D8, D13, E1, E2. In D5 point 3 the number is mine too. All sentences marked *Draft* are proposals of this list, unless a row above names an approved source. Where a draft holds a number, its form for one or for several follows the same words.

## 4. Finds that stand in no list of faults yet

1. C4: in a project about people with the usual settings, every author of an article becomes a participant, “Copy citation” gives no citation for any source, and a list of references would be empty.
2. C5: the app does not know the names of participants added on the Fieldwork screen, although the screen says that names are replaced; and a recording is not linked to its participant, so a withdrawal does not find it.
3. C8: seven messages name a report that does not exist, and two of them say more than the app has checked.
4. The browser scenarios share rules for a project without data about people (`e2e/fixtures.ts:765`). One scenario in a project as the “New project” box makes it would have shown FR-845, FR-1003 and C4.
5. C23 (2), D11 rows 29 and 30, and D13 as a whole.
6. From the comments paper: comments over 8 MiB are neither shown nor searched, and nothing says so (`lib/capture/comment-original.ts:80`); the button for pages does not wait for a rebuild; a marked video can be missing from the search without a word; names inside comments (B4).
7. From the legal-basis paper: no screen shows the legal basis that is written into a source. From the working-copies paper: the page browser's cleaning can pass by a leftover (its gap 4; near FR-999).
8. There is no way to remove a whole project, and none to change a passphrase (C10 mentions the second).

**From the comparison with the real tools.** FR-1018 to FR-1064 and FR-1071 to FR-1076 hold it, all but the 27 points about saved pages and the extension (`briefs/real-tools-r1168/browser-pages.md`). What will need the owner, beside D5, D11 row 35 and E8 row 32:

- the languages of scans and recordings, why a scan could not be read, a button for one PDF (FR-1063); the account in the browser (FR-1075); a refused key in the settings (FR-1050);
- a DOI typed into Find, the title told to a library's own search, a full reference taken without asking (R1169 (2)); the Library of Congress for encrypted projects (ADR 0011);
- saved pages: sentences for a PDF tab, a mistyped address and a bad certificate; what the app's own browser calls itself;
- files that arrive late: `briefs/late-files-r1169.md`, group G10. For the certificate C3 point 2 has a draft.

## 5. Approved, but not or only partly built

A helper's checked list of today holds 54 rows: [approved, but not in the code](approved-not-built-r1170.md). Its rows that wait for the owner are all here: 11 C1, 12 F, 13 “not ready”, 14 E8, 15 F, 16 E4, 17 D7 and D13, 18 D13 and E8, 19 E8, 20 E2, 21 C22, 22 E3, 23 E1; 24 C7, 25 C5 and D13, 26 and 27 D13, 28 D11, 29 to 34 D13, 35 C5, 36 E2, 37 C27. Its row 9 is D12 row 9, its row 10 is D11 row 31.

Requests of the service that no screen uses: backup settings, text recognition of one source, the reference file, the bibliography, an own citation style, the deletion of a source, the export of a whole project.

## 6. Can start now, without a word and without an answer

**The 26 free repairs (R1089, R1168 (5)).** First the four that protect data, tests first, two independent reviews:

| Repair | Size |
|---|---|
| FR-1011: “Merge” deletes a transcript made meanwhile (“Skip” deletes the source with its texts; that stays, C2 says it) | small |
| FR-655 (WB2 M5): a project that was moved out comes back to life in the old library | medium |
| FR-655 (WB2 M1): a destruction takes another project's leftovers and writes itself down only afterwards, against R26 | medium |
| FR-1004: text typed into the rules stays on the screen after a lock | small |

Then 22 more, small unless marked: FR-695 (3) · FR-695 (4): the app asks where it completed by itself, as R237 (f) wants · FR-865 · FR-859 (“not a small fix”, FL:991) · FR-819 (medium; it changes which profiles count as one, so a short design first) · FR-939 (medium) · FR-820 (4) · FR-820 (10) · FR-946 (1), (2) · FR-812 · FR-795 (7) · FR-947 · FR-902 (medium) · FR-925 · FR-927 · FR-852 (6), (7) · FR-883 (1), (2), (3) · FR-923 · FR-934 · FR-655 (WB7 M7) · FR-995 (3) · FR-898 (medium, needs its ledger line).

**The rest**

| Task | Size |
|---|---|
| Working copies: tasks 2 to 6, after task 1 | medium to large |
| Comments saved earlier: tasks 1 to 3, after FR-1005; task 4 only measures | medium; small |
| FR-1017 without its words; FR-1042; FR-1013; FR-1016 (1); the test for FR-892 | small to medium |
| FR-1043 to FR-1046, FR-1049; FR-1072 and FR-1073 (1) after the capture branches | small to medium |
| Late files: the lock (group G2 of the brief) | small to medium |
| FR-807 (1) on the screens and (2); FR-847 (6), only the time with “UTC”; the line for the next build's note (ANS:62). All approved | small |
| The test suites on a Mac at GitHub (Task 59), after one line in the ledger: PLAN:912 holds it for a reason that is gone | medium |
| FR-734 (2); a photo's exposure (DESIGN:279); Zotero's timer onto the shared timing core. Low worth | small to medium |

**In work already** (the table in HO, “Start here at R1169”): FR-1005; FR-1006 and FR-1007 with FR-840; FR-1018 to FR-1022; FR-1024 to FR-1036; FR-1038 to FR-1041 with FR-1047, 1048 and 1050; FR-1051 to FR-1062; the quick batch of the late files; FR-1074 after task 1 of the working copies; FR-1076; legal basis T1 to T4; destroying the texts, tasks 1 to 4.

**Not ready, although it looks so:** FR-822 (needs a look on a Mac first). P53, P54 and P36 (D11 rows 30 and 31). D3, D6, D10 and D12. Legal basis T5 to T7, destroying the texts tasks 6 and 7, comments tasks 5 to 7: they wait for part B.

## 7. Left out, and why

**Answered.** Decision 1 (built). 14 (R301, R303). 25 (R380). 31 (R556). 37 (R824). 38 (R1060; the rest is B3). 39, the tick box itself (R935). 40 (built on the joining line, FR-842). 41, the field itself (R935). The “94 rough edges” (answered 24 November, FRO:196). The speed question and FR-846 (R931). Comments switch off until turned on, CM2, the count (R1077). Answers A to E, 3A to 3D, 3F, IB1 to IB4, IC1 to IC4 (ANS:49–72). Words for page captures (R1068), for browser changes (R1069). FR-906, FR-907 (R1075), FR-908 (R1077, R1079). N9 (R1042). The external drive's words (R1012, R1013). Whole channels, the design (R668). “A check held for weeks” (R828). Phase 2 points 2, 7, 8, 10. FR-875, FR-876 (R977, R990). FR-903, “Try again”, the standing permission (R1089 to R1092). FR-919 (R1096). FR-928 (R1101). Guard A and the size limit (R1105, R1162). R1113's decisions except A8. Citation follow-ups (R1120). Larger imports (R1135). FR-956 (LEDGER:6018). FR-966, FR-971, FR-975 (R1152, R1154). FR-980, FR-985 and the export sentences (R1163). Attaching by itself (R301). The licence (R218). **N19 is answered too** (R1045 (2); `earlier-comments-button.md:186`), but HO:833, HO:855, PLAN:183, :227 and :245 still call it open: close it there.

**Pointless now, because the app changed.** Decision 8 (FR-808 built the time zone field). Decision 12 (screens give up after 20 seconds). FR-706 and “Back up now” (built). FR-995 (1), the “Saved.” line that vanished (solved on the joining line, held by `governance.library-check.test.tsx:1315`). The Intel download (R169). Paid Mac machines, the allowance for builds, work branches on GitHub (the repository is public). The licence texts of two libraries (shipped).

**No question, because no person sees it, no word is needed, or it is in work.** FR-997 to FR-999, FR-1005, FR-1006, FR-1013, FR-1014, FR-1016 (1), (3), (4), the repair of FR-1007, FR-1018 to FR-1022, FR-1024 to FR-1036, FR-1038, FR-1040, FR-1041, and FR-1043 to FR-1076 but for the points named in section 4. FR-1008, FR-1012 and FR-1042 bind whoever builds C1. FR-1016 (5) belongs into a build's note.

**R1087's six questions:** FR-900 is D6. FR-903 and the standing permission are answered. The label is B4. Older versions are C23 (1). The order of the private web is E1. **R1088's six:** points 1 to 4 are E8 row 23, point 5 is FR-1013, the sixth was answered with R1089.

**The 96 open items “a person would see” (R1166 (2)), each with its place** (“free” = section 6): 790 C11 · 053 C12 · 788 C10 · 825 (3) B3 · 695 (3), (4) free · 795 (6) C14, (7) free · 803 (6) D11 · 807 (1), (2) approved, (4) D12 · 812 free, 813 D12 · 820 (2) C1, (3) D11, (4), (10) free · 840 approved · 859, 865 free, 867 D12 · 655: WB2 M1, M5, WB7 M7 free, WB2 M2 C21, WB2 M3 E8, WB4 M2, WB6 M1, M5, WB7 M6 D11, WB6 M2 D10, WB6 M3 in work · 702 C17 · 819, 939 free · 816 C22 · 254 (2) D11 · 634, 635 D7 · 745 (1) D11, (2) E8 · 827 D2 · 828 (2), 838 (2) D11 · 844 (1), (3) D11, (2) D3 · 847 (5), (6) D11, (8) D1 · 852 (3) D11, (6), (7) free · 860 D4 · 869, 870, 871 D11 · 883 (1) to (3) free, (4), (5) D11, (6), (7) E8 · 898 free · 900 D6 · 901, 918, 933, 935 D12 · 902, 923, 925, 927, 934 free · 932 E8 · 926, 930, 943 D11 · 946, 947 free, 950 D12 · 132 (2) C27 · 681 C20 · 686, 711 C25 · 705 C21 · 714, 715 C26 · 778 C19 · 791 C16 · 822 approved · 839 B2 · 841 E4 · 845 B1 · 890 D11.

## 8. What I could not establish

- What the lost papers of 16 December asked. HO:752 speaks of eleven later wording points. D11 was collected anew from the records and the code.
- Whether the owner ever answered decision 22 (C18).
- C3, C4, C5, C7, C8, C9 and C15 were read in the code. Nobody has tried them on a screen. For C4 one press of “Copy citation” in a new project settles it.
- What the real services answer. The real tools were run with made-up answers. So FR-1025 is “very probably”, until one real video was tried.
- How often Instagram sends comments without a sign-in, and so how many sources hold some (C6). How many of the owner's files have no legal basis (C15).
- Where the three Microsoft files lie on a Mac (C24).
- Whether FR-1051 is what the owner met in Check A. One new transcription of the same recording, with the repair in, shows it.
- What the second readers of the media tools and of the saved pages will say; both were still at work at 06:10 UTC. FR-1052, FR-1058 and the extension's points may still change.
- The sizes are from OI, the briefs and the papers. Where these name none, they are my estimates from reading: most of part C, D5, D12 rows 1 and 8, D13 and E. E2's is from the helper's list (its row 20).

## Part G, added 25 December 2026 UTC (R1171)

- G1: the rule "M-c" of the Governance screen's tests, `packages/ui/src/routes/governance.library-check.test.tsx:1374-1410` on `wip/r1165-line` (text typed and not yet left "never carries over to other rules"); the words of (a) at `packages/ui/src/screens/GovernanceSettings.tsx:121`. Raised by the repairer and by both looks of `wip/r1165-line`.
- G2: FR-1104 (2) and (3); the two reviews of `wip/fr986-extension-waits` at `925a17e3`. The proposal of 1 (a) is the coordinator's and has no plan yet.
- "Read this first", long waits: `briefs/long-requests-on-a-mac-r1171.md`, section 1; FR-1071.

## Added 25 December 2026 UTC (R1172)

- C27 point 2, D5 points 12 and 13, G3, G4, "Not ready to ask yet": `briefs/real-tools-r1168/reconcile.md`, part 4 (drafts 1 to 6) and its last part. The sorted paper of all differences is `briefs/real-tools-r1168/real-tools.md`.
- G2: `briefs/plans-r1172/FR-986-page.md`, sections 7 and 8.

## Added 25 December 2026 UTC (R1173)

- G5: `briefs/plans-r1173/second-split.md`, its questions, and `split-records.md`, C6. G6: FR-984 in the list.
- Not asked yet, because the build has to show it first: the points of `briefs/plans-r1173/FR-1006.md`, section 10 (live streams, channels without videos, names of collections, Instagram's estimate, commenters' names in reels captured earlier).

## Added 26 December 2026 UTC (R1174)

- G7: FR-1154. G8: FR-1011 and FR-1160 in the list (`packages/library/src/import/bulk/merge.ts`). G9: FR-1006. G10: FR-1142 (`packages/library/src/export/backup.ts`, `BackupNotRecordedError`). G11: FR-1155 and the rulings under FR-1005. The proposed sentences are by the coordinator; none is approved.
