# Brief: design and plan "a library whose folder is gone is noticed and said" (FR-795)

You write ONE document: a short design followed by an implementation plan. You build nothing. Read-only on the code; the only file you write is the document.

## The project, in five lines
"Alexandrine Oxiana" is a local-first research workbench for social scientists (a Mac desktop app): pnpm 10 monorepo, Node 22, TypeScript strict ESM, Vitest; `packages/library` is the engine (governed, audited, crash-safe changes through a transaction marker; projects can be encrypted and LOCKED, after which nothing identifying stays in memory); `apps/library-service` (Fastify) serves it; `packages/ui` (React 19, MSW) is the interface; `apps/desktop` (Tauri 2) the shell. The owner is a researcher, not a programmer: every sentence on a screen is plain words. The owner downloads whole video channels, so a large library on an EXTERNAL DISK is a likely way of working. The code to plan against is the worktree `/home/user/AlexandrineOxiana/.claude/worktrees/reader-main` (commit 7a7125e = build request 20): read the code THERE. Other agents are building in other worktrees; you touch none of them.

## What exists, and the gap
Read first, in full: `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-01-the-librarys-own-disk-not-answering.md` (FR-786: the facts A–E, the design, and section 6, the coordinator's rulings). That piece is being built now: a probe `watchLibraryFolder` (a `stat` of `<library>/library.json` every 5 s; SILENT after 30 s without an answer; **an error is an answer**), an event and a state key `libraryFolder`, and the notice's sentences L1 and L2. It is for a folder that does not ANSWER. Take its interfaces as given; propose additions, not changes.

The gap (FR-795, found by that design): a library folder that is GONE — an external disk pulled out or switched off, a network share unmounted, the folder renamed or moved in the Finder — makes calls FAIL at once, which is not silence. Nothing notices: `watchAvailability` (`packages/library/src/reconnect.ts` about :1348–1415) polls `library.json` and would make the library read-only "offline", it is exported and started nowhere in the service, and its probe has no limit; so the banner "Offline — reconnecting when … returns" (`packages/ui/src/components/StatusBanner.tsx` about :260) is never shown. A change then fails into the roll-back's warnings, and screens show their own failures.

## The coordinator's direction (argue with it where the code says otherwise)
**Notice it, say it, write nothing while it is gone, and come back by itself when the SAME library returns.**
1. The service learns that the folder is gone from the probe FR-786 builds (an error from its `stat`: say which errors mean "gone" and which do not), not from a second poller. Say whether `watchAvailability` should be started as it is, joined with the new probe, or retired.
2. Every screen says it, in plain words that are true for each cause (unplugged, unmounted, renamed): the library's folder cannot be found; what to check; that the app goes on by itself when it is back. Use the existing banner and its words if they are true; propose every sentence word for word.
3. While it is gone: what must be refused, and how (the engine's read-only "offline" state: what it refuses today, with which sentence; do reads fail honestly?). No change may half-run: what happens to a change that was running when the disk went (the marker, the take-back that cannot write, the warning at the next open), to the queues (downloads, captures, bulk import, watched folders, the Zotero sync), to the backup's schedule. Do not redesign them: say what each does today and what the smallest honest behaviour is.
4. When a folder is back at that path: is it the SAME library (its `library.json` id; the lock file; a marker left by the interrupted change)? What must run before writes are allowed again (the recovery that an open runs?). If it is a DIFFERENT library or the same one changed elsewhere meanwhile: what then.
5. The locked projects' keys and everything identifying in memory while the disk is gone: what stays, and what a lock does then.
6. Quit and close while it is gone: do they return promptly (calls fail rather than hang)?
7. The next start of the app when the last library's folder is not there: what the chooser shows today, and whether that is enough.
8. Nothing identifying in a log, an event or the state; the notice names the folder only as the app already shows it.

## What you must find out and write down (each with file:line)
A. What happens TODAY, step by step, when the folder disappears: during a change (each kind of write of FR-786's table A, now failing instead of hanging), between changes, during a read, during a download or a transcription; what each screen shows; what is in memory afterwards; what the next open does. A table.
B. `watchAvailability` and the engine's "offline" state: what they do, what calls them, their tests, why nothing starts them (search the ledger: `grep -n -i "watchAvailability\|offline" /home/user/AlexandrineOxiana/docs/handoff/LEDGER-INDEX.md`).
C. The banner and the interface's knowledge of "offline": where the state would arrive, what the screens do with a read-only library today.
D. What a test here can hold (a library folder renamed away and back under a test's temp root; an injected `stat`) and what only a real disk and a real Mac can show (a volume that unmounts under open file handles; `/Volumes/<name>` appearing as an empty folder; a second disk mounted under the same name; the Mac's sleep).

## The document
Write it to `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-01-a-library-folder-that-is-gone.md` (the main checkout, a different branch from the code: write it there, commit nothing).
1. **The facts** (A–D), tables with file:line. Short.
2. **The design**: what the person sees and can do, case by case, with every new sentence word for word; what the engine, the service and the interface each gain; what stays as it is. Name what you would NOT build and why.
3. **Points for the coordinator's ruling**: each a real choice, with the options, what each costs and your recommendation. Put first anything where the direction above does not fit the code. Say plainly how large this is, and what the smallest honest first piece is (for example: the notice alone, with no change to what is refused).
4. **The implementation plan**: tasks sized so that one agent builds one and another reviews it. For each: the files; the interfaces it consumes and produces (exact names, signatures, JSON shapes, sentences); the tests by name with what each asserts (tests first; a wait in a test goes through an injected clock, never a real sleep; a held promise is released when the test ends); what existing behaviour must not change and which existing test files prove it; the order and what can be built at the same time; what it needs from FR-786's tasks T1–T3.
5. **Review focus**: the five ways this is most likely to go wrong for a person using it, each pinned to a task's test.

Keep it proportionate: the design a coordinator can rule on in one reading; the plan no longer than the code it describes.

## Report
Final message to the coordinator, at most 200 words: where the document is, the facts that surprised you, the points that need a ruling (one line each, with your recommendation), the tasks in one line each, and how large it is. Exactly one final message.
