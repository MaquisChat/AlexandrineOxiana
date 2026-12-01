# Round 20 census: listed, not built

Read on 1 December 2026. Nothing was changed except this file. Short names for the sources:
FRL = `docs/review/final-review/final-review-list.md`; TRI = `docs/review/final-review/final-review-triage.md`;
PLAN = `docs/PLAN.md`; OWN = `docs/review/final-review-for-the-owner.md`; IDX = `docs/handoff/LEDGER-INDEX.md`.

How the old points (FR-001 to FR-616) were settled: FRL gives most of them no status of their own. TRI (ruling R362, IDX:285)
sorted all 616 into groups: A fix (built), B rough edges (built, R460-R503), C tests (built), S superseded, E the owner's, D "left documented".
So of those 616 only group E (Table 2) and group D (Table 3) are still not built. Groups B, C of FR-617 to FR-716 were listed later and are not in that round: they are Table 1.
Group D on lines for FR-617 and later is the coordinator's own sorting (R362's meaning of D); no separate ruling number is on those lines.
"Built" things (FR-717 to FR-741 known-gaps round, FR-742 to FR-777 where the line says built, FR-779 to FR-782, the A tasks) are left out.

## Table 1: Not built, and the coordinator may build it without the owner

| No. | What it is | Severity | Status in the entry's words | Read at |
|---|---|---|---|---|
| FR-617 | The sign-in window's retry does not check that the row still waits; a window may flash | Minor | "RULED: with the rough edges (group B)" | FRL:688 |
| FR-623 (with R375 a, R419) | Attach and worker input: a link swapped in after the real-path check is still followed; give `addCapturedOriginal` the no-follow refusal | Minor (hostile local program) | "group B"; "Give it the same refusal" | FRL:694, 699, 758 |
| FR-624 | BibTeX: unclosed `@comment` then a stray brace drops entries with no word in the report | Minor | "group B"; "Direction: a line in the import's report" | FRL:695 |
| FR-627 | The sidecar `.bib` reader's value parser ignores escapes; later fields lost without a doubt | Minor | "group B"; "Direction: share the export reader's value scan" | FRL:698 |
| FR-628 | Test for stripping `#library=N` from a Zotero folder that holds the library | test | "group C - a test" | FRL:700 |
| FR-629 | Test, with a stand-in `stat`, for the import's per-file device-and-inode check | test | "group C - a test" | FRL:701 |
| FR-631 | Field-evidence dialog: no test for the `pressed` check and key-up prevention | test | "group C; a test" | FRL:703 |
| FR-636 | `parseGovernanceWithWarnings` has no caller outside core; a dropped legal basis is not said (with FR-125) | Minor | "group B, with FR-125" | FRL:708 |
| FR-638 | `sanitizeSegment` keeps a leading dot: a source titled ".hidden" gets a folder the Finder hides | Minor | "group B" | FRL:710 |
| FR-639 | `stripTracking`/`classifyUrl` keep userinfo and a `token=` parameter; the command line prints it | Minor | "group B" | FRL:711 |
| FR-651 | `ao import` prints file names unfiltered; escape sequences act on the terminal | Minor | "group B" | FRL:723 |
| FR-652 | Live events carry the raw error name and message, against R96 | Minor | "group B" | FRL:724 |
| FR-654 | WB3 minors: ZIP case-fold guard, no free-space check before unpacking, resume never retries `failed`, `..data` folder, 2 s stability rule, no look-up budget | Minor | "groups B/D" (the B parts) | FRL:726 |
| FR-658 | The "Titles were not looked up online" note appears in the bulk report only | Minor | "group B" | FRL:730 |
| FR-660 | A running bulk import keeps its look-up context when the rules change mid-run | Minor | "group B" | FRL:732 |
| FR-665 | A link whose secret parameters were dropped fails with the site's refusal; nothing says why | Minor | "group B" | FRL:737 |
| FR-672 | Rules readable but unmeetable (empty rules file, not encrypted) show no note on Governance | Minor | "group B" | FRL:743 |
| FR-673 | Review queue, Zotero sync settings and the extension fall back to strict rules without saying so | Minor | "group B" | FRL:744 |
| FR-677 (with R427) | Two participants differing only in accents or handle/name: no offer to merge | Minor | "group B" | FRL:747, 770 |
| FR-682 | A split move leaves moved projects' backups in the old Backups folder | Minor | "group B" | FRL:751 |
| FR-688 | Worker client's pre-publish check has no test that fails without it; comments out of order | Minor, test | "group C" | FRL:757 |
| FR-689 | Encrypted project with an empty name list: wrong reason "has no participant code yet" in exports | Minor | "group B. One sentence." | FRL:759 |
| FR-691 | The bibliography's default `Exports` destination is not checked against the library | Minor | "group B, with FR-623" | FRL:761 |
| FR-692 | The service requires no approver for any save of the rules | Minor | "group B"; "only if the request already carries the field" | FRL:762 |
| FR-693 | Zotero web import says only "Starting..." while it reads the listing | Minor | "group B" | FRL:763 |
| FR-695 | Import agreement threshold 0.9 lets two long titles differing by one word agree | Minor | "group B" | FRL:765 |
| FR-698 | Participants recorded by separate name details: R416's exact choice does not reach them | Minor | "group B" | FRL:768 |
| FR-699 | Name matching limits to state (Turkish capitals, three-letter words, interviewer's name) | Minor | "group B, limits to state" | FRL:769 |
| FR-700 | Readers above the engine swallow a lock landing mid-read as "nothing" | Minor | "group B" | FRL:771 |
| FR-701 | A failed in-session roll-back raises no warning; `failureGroups` twice; `unsavedStops` cleanup; Zotero item without file | Minor | "group B" | FRL:772 |
| FR-702 (with R438) | Profile filed under one participant's code while sources hang on another; handle without "@" | Minor | "group B" | FRL:774, 776 |
| FR-707 | "Choose a library" does not warn when a NEW library's folder is cloud-synced | Minor | "group B" | FRL:780 |
| FR-708 | CI: end-to-end scenarios run in one 70-minute job; split would take about 45 | Minor | "group B" | FRL:781 |
| FR-709 | Find runner names settings first for the record part, rules first for the copy part | Minor | "group B" | FRL:782 |
| FR-710 | Tests that depend on the real clock: run the suite near midnight and 31 December | Minor, test | "group C" | FRL:783 |
| FR-712 | Desktop scenario's process-environment check can report a process in the act of ending | Minor, test | "group C" | FRL:785 |
| FR-713 | `find.test.ts` about :625 ran past 5 s once on GitHub; prove, then give it a limit | Minor, test | "group C" | FRL:786 |
| FR-714 | Mac: listing and removing the sign-in window's data stores has no time limit | Minor | "group B" | FRL:787 |
| FR-716 | Linux build on Ubuntu 26.04 untried; `ci.yml` pinned to 24.04 meanwhile | Minor | "group B" | FRL:789 |
| FR-717 (leftover) | After the event stream reconnects and finds a recheck over, its status line is blank | Minor | "Still open under this number" | FRL:790 |
| FR-725 (leftover) | CJK line-join: note mark after a closing bracket; full-width digits; full-width space after a hyphen | Minor | "Still open under this number" | FRL:801 |
| FR-729 (leftover) | A project moved to another library copies the kept warnings' file to both sides | Minor | "Still open under this number" | FRL:807 |
| FR-734 (leftover) | Cancel of a Find start names only the entry; late cancel can undo a new start; shell window delivery case | Minor | "Still open under this number" | FRL:816 |
| FR-740 (leftover) | Web capture's HTML-strip worker: memory limits overridden by the process-wide setting | Minor | "Still open under this number" | FRL:825 |
| FR-742 | Media worker build: build tools, Python patch, wheel hashes, Linux side not pinned | Minor | "not built" | FRL:827 |
| FR-743 | Export notes after an older restore can call false-dated evidence verified; restore should name left-out files | Minor | "not built" | FRL:828 |
| FR-744 | A browser pairing whose save was given up can be listed again after a restart | Minor | "not built" | FRL:829 |
| FR-746 | Roll-back still cuts or deletes a hand-put file at some paths (logs; folder contents; copy instant) | Minor, far-fetched | "not built" | FRL:831 |
| FR-747 | Reader screen test "library closed ends the reader" failed once under load | test | "a test only; not built" | FRL:832 |
| FR-762 | Under React strict mode a clean-up flag is never reset (Library.tsx, AuditLog.tsx); FR-756 untidy leftovers | Minor, dev builds | "older; not built" | FRL:847 |
| FR-783 | A copy waiting on a silent drive blocks every project's writes with no word; a drop has no Cancel | Minor to Important | "not built"; round 20, under way | FRL:869 |
| FR-784 | A killed copy into an existing source leaves `<name>.tmp-<hex>`; sweep at open | Minor | "not built"; round 20, under way (IDX:733 says built) | FRL:870; IDX:733 |
| FR-785 | exiftool's 30 s limit can cut a slow answering video's metadata; limit from last sign of life | Minor | "not built"; round 20, under way (IDX:733 says investigated only) | FRL:871; IDX:733 |

## Table 2: Not built, waits for the owner

Rows 1 to 31 are the numbered decisions of OWN part 2 and later parts. OWN part 9 (line 409) says only 14 and 25 were answered; part 11 line 605 and part 13 line 817 record 31 as decided and built. No later part records an answer to the others.

| No. | What it is | Severity | Status in the entry's words | Read at |
|---|---|---|---|---|
| Decision 1 (FR-591, FR-138) | Author of the researcher's own annotations (computer's login name is stored) | defect D23 | "the owner decides" | OWN:50; FRL:405; PLAN:505 |
| Decision 2 (FR-053, FR-752) | Names readable on disk in an encrypted project: leave, or add coded folder names | | "Your decision: leave it as designed ... or have coded folder names added" | OWN:56, 977; FRL:837 |
| Decision 3 (FR-238) | Encrypted project's own name stays plain | | "Accept it and say so in the guide" (recommendation) | OWN:62; FRL:593 |
| Decision 4 (FR-197-199) | No minimum passphrase length or strength | | "Consider a ruling" | OWN:68; FRL:323 |
| Decision 5 (FR-369, FR-403) | How far the change log can be trusted (keyed chain or outside anchor) | | "for Task 54 ... a question about the audit log's design" | OWN:74; FRL:176, 180 |
| Decision 6 (FR-171) | Reopening the library after an interrupted change | | "Accept the reopening" (recommendation) | OWN:80; FRL:148 |
| Decision 7 (FR-356, FR-372) | Extension sends its token to whatever answers on the saved port | | "Accept the limit for now" (recommendation) | OWN:86; FRL:568 |
| Decision 8 (FR-388) | Capture note uses this computer's date, not the project's zone | | "to be looked at with Task 37k or the final review" | OWN:94; FRL:370 |
| Decision 9 (FR-236) | "Copy citation" copies the in-text form | | "a question for the owner's citation review" | OWN:100; FRL:591 |
| Decision 10 (FR-506) | Store Zotero library names with the links | | "a question for the owner's first look" | OWN:106; FRL:422 |
| Decision 11 (FR-520) | Say "automatic" on sync history rows | | "for the owner's first look" | OWN:112; FRL:431 |
| Decision 13 (FR-532) | Does "Add the PDF showing in the sign-in window" count as the confirmation | | "until the owner says so, it does not" | OWN:124; FRL:659 |
| Decision 15 (FR-568) | "Wait in my browser" for a library link | | "the owner can ask for it" | OWN:136; FRL:507 |
| Decision 16 (FR-607) | Confirm later-phase items stay later (signed checkpoints, certificate in verification report, etc.) | | "Left for later phases by the ledger" | OWN:144; FRL:200; PLAN:480 |
| Decision 17 (FR-288, FR-324) | Reading scanned PDFs (OCR) in the first release; needs a tesseract build | | "OCR stays unavailable" | OWN:150; FRL:242, 547 |
| Decision 18 (FR-326) | Intel-Mac pins: remove or keep | | "consider removing the unused Intel pins" | OWN:156; FRL:549 |
| Decision 19 (FR-609) | WorldCat lookup | | "not built; needs an institutional key" | OWN:162; FRL:201; PLAN:482 |
| Decision 20 (FR-610) | File names in other scripts (romanised fallback) | | "not built (ADR 0003)" | OWN:168; FRL:202; PLAN:483 |
| Decision 21 (FR-446, FR-447, FR-299) | Licences: LibRaw LGPL terms, About screen source address, nothing GPL-2.0-only shipped, Node.js licence | | "the owner supplies the public address" | OWN:176; FRL:626-627 |
| Decision 23 (FR-634, FR-635) | Two rule switches read by nothing (`consent.requireStatus`, `audit.enabled`): show always on, or enforce | | "group E - the owner's decision" | OWN:316; FRL:706-707 |
| Decision 24 (FR-649) | What the open-format export holds (real names in `source.json`/Markdown) | | "group E - told to the owner" | OWN:322; FRL:721 |
| Decision 26 (FR-686, with FR-685) | A log file for the desktop app | | "put to the owner, recommended" | OWN:352; FRL:755 |
| Decision 27 (FR-711) | Last-resort handler in the local service; restart it | | "To decide with the log file (decision 26)" | OWN:398; FRL:784 |
| Decision 28 (FR-719) | Capture queue survives a lock (links sealed in the project) | | "The owner's choice - decision 28; not built" | OWN:493; FRL:792 |
| Decision 29 (FR-722) | Honour the Mac keychain for tool downloads (new dependency) | Minor | "The owner's choice - decision 29; not built" | OWN:499; FRL:796 |
| Decision 30 | Logging out or shutting down while the app is open | | recommendation "(a) now" | OWN:505, 607 |
| FR-778 | "Save a copy..." of a destruction certificate (privacy of paths; proof not travelling) | | "THE OWNER'S DECISION; not built" | FRL:864; OWN:1277, 1389 |
| FR-745 (2) | Follow a symbolic link at a linked file's path (point 1, a wrong sentence, is buildable) | Minor, choice | "a choice with a safety side" | FRL:830 |
| FR-681 | Let the researcher state an old copy is gone (recorded as stated, not verified) | Minor | "group B, the owner's word wanted" | FRL:750 |
| FR-705 | Whether locks should be audited (`key.unlock` is, a lock is not) | Minor | "for the owner's later list" | FRL:778 |
| FR-715 | Mac: blank sign-in window when a page cannot load; needs Mac-only code or a time limit | Minor | "group B, for the owner" | FRL:788 |
| Phase 2 first part | Which part of Phase 2 comes first (recommended: capture more, and on a schedule) | | "Waiting for you" | OWN:1398; PLAN:672-682 |
| GitHub access | Reply to attach the repository so GitHub's checks can be read | | "so I can read GitHub's checks again" | OWN:1394 |
| `main` for builds 18 and 19 | Owner's word to merge to `main`; `main` holds build 17 | | "Your word about `main`" | OWN:1395 |
| Mac build 17 checks | Owner's hands-on list for build 17 | | "your checks of Mac build 17" | OWN:1176, 1399 |
| Mac hands-on checklist (OWN part 4) | About 50 boxes: install, reader, watched folders, Zotero, search services, Find, sign-in window, extension, VoiceOver (FR-272, 334, 344-347, 353-354, 437, 455, 471, 438-441, 444, 450, 470, 478-483, 487, 492, 501-502, 505, 516, 533, 535, 538, 541, 551, 559, 569, 585, 589-590, 597, 608, 633) | | "Run the hands-on checklist on the Mac" | OWN:204-288; PLAN:667 |
| FR-302, FR-310, FR-323, FR-237, FR-289, FR-320, FR-343, FR-436, FR-458, FR-536, FR-551 | Smaller Mac or account checks: single-instance socket, Mac test job once, worker-bundle CI job on `main`, two unzips, PDF sharpness above 220%, OpenAlex key, deciding-speed feel, fake-IP network ranges | | "owner's Mac list"; "Tell us if your network uses such a tool" | TRI:97-143; FRL:402, 551, 662, 665 |
| PLAN 59 Tests pass on a Mac | Run suites on a Mac | | "held ... waits for the owner's word on macOS build minutes" | PLAN:559 |
| PLAN 37g Signing | Apple Developer account and credentials; needed before the app goes to anyone else | | "blocked" | PLAN:566; PLAN:667 |
| PLAN 37e (macOS 15) | Confirm minimum macOS version is 15 | | "one owner confirmation pending" | PLAN:564, 665 |
| PLAN 52/53 Review pages | Reply on the citation and colour review pages (8 citation entries flagged) | | "blocked ... waits for the owner's replies" | PLAN:654-655, 666 |
| PLAN R13 Reader: area highlights | Optional; then D23 | | "not started ... if the owner wants it" | PLAN:595 |
| PLAN 56 Close out | Last check of guide and notes, after the owner's answers | | "not started" | PLAN:658; OWN:419 |

## Table 3: Not built, later phases or explicitly out of scope

| No. | What it is | Severity | Status in the entry's words | Read at |
|---|---|---|---|---|
| FR group D, FR-001 to FR-616 (386 points) | The points sorted "leave, documented", e.g. FR-007 to FR-083 core minors, FR-084 to FR-092 service minors | | "D (386) left documented" (R362) | IDX:285; TRI:255-343 |
| FR-611 | Rolled-back audit anchor plus matching truncated log cannot be detected | accepted limit | "accepted limit" | FRL:203; PLAN:484 |
| FR-612 | Light-theme code chips at 2.8:1 contrast | accepted | "(accepted)" | FRL:393; PLAN:485 |
| FR-613 | Content-security policy allows inline styles | accepted | "(accepted)" | FRL:394; PLAN:486 |
| FR-614 | Five files over 1,000 lines not split on their own | | "Not to be split as a task of its own" | FRL:617; PLAN:487 |
| FR-615 | No general linting | | "Candidate for after Phase 1" | FRL:618; PLAN:488 |
| FR-619, 620, 621 | BibTeX parenthesis cut; brace-missing merges; hard link outside the library | Minor | "RULED: left, documented" (R365 c, R366 i, R368 d) | FRL:690-692 |
| FR-625, 626 | BibTeX `%` line with odd quote; cap sentence "too many references" | Minor | "Left." (group D, R374) | FRL:696-697 |
| FR-632, 637, 640, 653, 657, 659, 661, 662, 663, 664, 666, 667, 674, 675, 678, 679 | Listed minors of the whole-branch fix round | Minor | "group D" | FRL:704, 709, 712, 725, 729, 731, 733-736, 738-739, 745-746, 748-749 |
| FR-683, 684, 685, 687, 690, 694, 696, 697, 703, 704 | Further minors of the fix round | Minor | "group D" | FRL:752-754, 756, 760, 764, 766-767, 775, 777 |
| FR-656 | AI evidence quoting a co-author can verify a wrong author (FR-093, FR-095) | | "group D until AI fill is built" | FRL:728 |
| FR-738 (remainder) | A library already holding a change stuck by build 10 or older stays blocked; closing it was "ruled and withdrawn" | Important when it happens, rare | "ruled and withdrawn"; a backup is the way | FRL:822; OWN:610 |
| FR-749 (remainders) | Close waits without limit for a change being written; other leftovers | | "Still open under this number, by ruling" (R247 d) | FRL:834 |
| FR-760 (residual) | Id-less mark compared by computer name and last folder part | Minor | "RESIDUAL, accepted, not built" (R647) | FRL:845 |
| FR-752 / FR-649 as designed | Readable folder names; export holding real names | | "CHECKED - AS DESIGNED" (R646); "as designed" (R90 c) | FRL:837, 721 |
| Second backup folder | A backup beside its data; no second location in Phase 1 | | "Decided 2026-11-11: no second backup folder in Phase 1" | PLAN:661 |
| Intel Mac build | Apple Silicon only | | "not built" (R169) | PLAN:28, 564 |
| Whole channels (not in that piece) | Weekly channel recheck, translation, speaker names, YouTube's own captions, anything running while the app is closed, downloads continuing after a quit | | "Not in this piece, by the design" | OWN:1203 |
| Windows desktop app | Windows helpers, signing, Chromium local-network check, path checks | | "After Phase 1 (outline only)" | PLAN:674 |
| Phase 2 | Web snapshots, whole-site archive, scheduled profile monitoring, translation, speaker separation, cross-language search, research watches | | "Each phase gets its own plan when it starts" | PLAN:675, 682 |
| Phase 3 | Highlights on PDF, EPUB, web, video, images; codebook, coding, memos; REFI-QDA | | later phase | PLAN:676 |
| Phase 4 | Word add-in, Obsidian plugin, Scrivener scan, quote cards | | later phase | PLAN:677 |
| Phase 5 | Sync server, web and mobile app, agents; decide backups outside the library folder | | later phase | PLAN:678 |
| Phase 6 | Custom themes, collaborators and roles, analysis suite, native mobile, AI features | | later phase | PLAN:679 |

## Unsure

- **FR-001 to FR-616, per id.** Settled from TRI's groups and the rough-edges ruling (IDX:385-428), not id by id; I did not confirm that all 94 group B points and the 16 group C tests were built. TRI:162-231, 144-160; PLAN:648, 656.
- **FR-617 to FR-716 groups B and C (Table 1).** No ledger line I found says any was built, so they are listed as not built. PLAN:644 says "the points left are FR-634...FR-705", which may mean FR-617 to FR-633 were dealt with. Read FRL:688-705 and grep LEDGER.md for each.
- **FR-622 and FR-650.** Both need a Mac runner or Mac build (a test on the Mac runner; a hashed lock for the worker). I could not tell whether that counts as "without the owner". FRL:693, 722.
- **FR-655.** WB reviews' Minor points "to be sorted into groups"; not known whether sorted. FRL:727.
- **FR-756 remainder.** The line lists leftovers (review queue's own first read, source detail, new-project flow, others); OWN:840 and FRL:847 suggest most were built. FRL:841, 847.
- **Decision 12 (FR-575, FR-595).** Screens that wait for ever: later parts built a give-up (FR-750, FR-756), so it may be overtaken; no answer recorded. OWN:118-124; FRL:386, 389, 835, 841.
- **Decision 22 (looking titles up online).** FR-A12 was built with its own rule (FRL:715), but no line says it matches the owner's choice. OWN:310-314.
- **FR-543.** TRI puts it with the owner's group, but its text says "to be ruled then" and the owner has nothing to do. FRL:556; TRI:97-143.
- **FR-784 and FR-785.** Told "under way"; IDX:733 says FR-784 built and FR-785 investigated only. IDX:733; FRL:870-871.
- **FR-771.** The line still says "to be CHECKED"; taken as built in round 18 on the stated fact. FRL:856.
- **PLAN rows 649 and 656** still read "under way" though the ledger shows the known-gaps round built and merged. PLAN:649, 656; IDX:427-428.
- **PLAN lines 62-450** (the milestone task descriptions) were not read; only the status table, section 7, section 9 and section 10.
