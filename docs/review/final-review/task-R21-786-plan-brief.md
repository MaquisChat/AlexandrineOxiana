# Brief: design and plan "when the library's own disk stops answering, a screen says so" (FR-786)

You write ONE document: a short design followed by an implementation plan. You build nothing. Read-only on the code; the only file you write is the document.

## The project, in five lines
"Alexandrine Oxiana" is a local-first research workbench for social scientists (a Mac desktop app): pnpm 10 monorepo, Node 22, TypeScript strict ESM, Vitest; `packages/library` is the engine (governed, audited, crash-safe changes through a transaction marker; projects can be encrypted and LOCKED, after which nothing identifying stays in memory); `apps/library-service` (Fastify) serves it; `packages/ui` (React 19, MSW) is the interface; `apps/desktop` (Tauri 2) the shell. The owner is a researcher, not a programmer: every sentence on a screen is plain words. The code to plan against is the worktree `/home/user/AlexandrineOxiana/.claude/worktrees/reader-main` (branch `claude/pdf-reader-highlights`, commit 7a7125e = build request 20): read the code THERE. Nine other agents are building small items in other worktrees; you touch none of them.

## What rounds 19 and 20 built, and the gap they left on purpose
Read first, in full: `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-01-a-source-that-stops-answering.md` and `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-01-waiting-on-a-drive-is-said-and-can-be-stopped.md` (each with its section 6, the coordinator's rulings), then the list entry FR-786 and FR-749's "still open" in `/home/user/AlexandrineOxiana/docs/review/final-review/final-review-list.md`, then the house rules `/home/user/AlexandrineOxiana/.superpowers/sdd/PLAN/impl-common-reader.md`.

Round 19: a read of a file being BROUGHT IN from a drive that stops answering is given up only when someone asked for a stop. Round 20: after 30 seconds of such silence every screen says so (`SourceWaitNotice`, the event `source.wait`, `library.state.sourceWait`, `sourceWaitTracker` with `ownWrite()` / `nextRead()` in `packages/library/src/fs/source-stop.ts`), with "Stop waiting". The time the copy spends in its OWN write to the library's disk is deliberately not counted as the source's silence.

The gap (FR-786): when the LIBRARY'S OWN disk stops answering (a library kept on a network share or an external disk that went away), a change's own write does not return, every project's saving waits, and nothing says why. "Stop waiting" cannot help: the take-back writes to the same disk. Also listed there: the exiftool reads of the library's own copies (the viewing copy's check, the export's location check, the file check) are under no stop, and since round 20 a stuck one waits up to 120 seconds.

## The coordinator's direction (argue with it where the code says otherwise)
**Say it; promise nothing the app cannot do.**
1. The service knows when a write (or a read) of the library's own folder inside the running change has not returned for 30 seconds (`SOURCE_STALL_MS`; one number), and makes it known to the interface by what round 20 already built (the same event and state, a second kind of wait), not by a second mechanism.
2. Every screen says it in plain words that stay TRUE for a disk that is merely slow: "has not answered", never "is disconnected". What the person can check (the drive is connected, the network share is reachable). No "Stop waiting" button unless you can show a stop that works without writing to that disk.
3. What a LOCK, a CLOSE of the library and a QUIT then do, from the code: which of them wait, for how long, what each screen says meanwhile, and what is left on the disk when the app ends that way (the transaction marker makes the next open put it right: show it). Round 19 measured that a stuck file thread survives `process.exit` and the service then kills itself after its exit listeners; quitting ends stuck work after 95 seconds. Is a lock's promise ("nothing identifying stays in memory") kept while a write is stuck? Say exactly what stays and for how long.
4. Reads: when the disk is silent, the screens' own reads run into their limits ("The library service did not answer in time."). Is that sentence then true enough, and does the new notice make it clear? Do not redesign the screens' limits.
5. The exiftool reads of the library's own copies: which callers, what waits behind each, and whether the stop round 19 built can be handed to them cheaply.
6. The house rule on memory and logs: nothing identifying is kept or logged; the notice names the library's folder only as the app already shows it.

## What you must find out and write down (each with file:line)
A. Where a change writes to the library's disk, and which of those writes can be seen waiting (the copy's write through `ownWrite()`; the marker's lines; the audit log; renames; fsync): what is the smallest addition that lets the running turn report "the library's folder has not answered since <time>", and how it is cleared on every way out.
B. What waits behind a stuck own write today, and what each screen shows meanwhile (a save, a lock, an unlock, a close, a quit, a backup, a move; reads), as a table.
C. What the notice of round 20 needs to carry a second kind (the event's shape, the state, the component, its tests), and what must not change for the first kind.
D. What a lock, a close and a quit do, step by step, with the times.
E. What cannot be promised (for the owner's page): what only a real network share, a real external disk pulled out, and a real Mac can show; what a test here can hold still (a write held by an injected seam) and what it cannot.

## The document
Write it to `/home/user/AlexandrineOxiana/docs/superpowers/plans/2026-12-01-the-librarys-own-disk-not-answering.md` (the main checkout, a different branch from the code: write it there, commit nothing).
1. **The facts** (A–E), tables with file:line. Short.
2. **The design**: what the person sees and can do, case by case, with every new sentence word for word; what the engine, the service and the interface each gain; what stays as it is. Name what you would NOT build and why.
3. **Points for the coordinator's ruling**: each a real choice, with the options, what each costs and your recommendation. Put first anything where the direction above does not fit the code. Say plainly how large this is: if it is more than three tasks of one agent each, say what the smallest honest first piece is.
4. **The implementation plan**: tasks sized so that one agent builds one and another reviews it. For each: the files; the interfaces it consumes and produces (exact names, signatures, JSON shapes, sentences); the tests by name with what each asserts (tests first; a wait in a test goes through the injected clock, never a real sleep; a held promise is released when the test ends); what existing behaviour must not change and which existing test files prove it; the order and what can be built at the same time.
5. **Review focus**: the five ways this is most likely to go wrong for a person using it, each pinned to a task's test.

Keep it proportionate: the design a coordinator can rule on in one reading; the plan no longer than the code it describes.

## Report
Final message to the coordinator, at most 200 words: where the document is, the facts that surprised you, the points that need a ruling (one line each, with your recommendation), the tasks in one line each, and how large it is. Exactly one final message.
