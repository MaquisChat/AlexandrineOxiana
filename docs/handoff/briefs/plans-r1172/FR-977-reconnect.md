# FR-977 follow-up (FR-1105 (1)): a move finished through "Reconnect" says once that a change was recorded late

> Written 25 December 2026 UTC by a planner and corrected after a second reader's check. R1172 decides: D2 yes, D1 no. "(session folder)" was a folder on that session's machine and is gone.

A brief for a builder who has seen none of this. Read it all before you write a line.

- **Base:** `the worktree b-a977`, branch `wip/fr977-finish-cut-move`, commit `0bf8f26a` (over `038f6ce3`, which it follows with tests only: `move.test.ts`, `repo/attention.test.ts`, `seams-inert.test.ts`). Every `file:line` is at that commit. The branch may move: find each place by the quoted code. Records: `the worktree work`, R1171 and FR-1105.
- **Marks:** `[V]` was run: the service's real code at `0bf8f26a`, in scratch copies, driven by small programs on made-up libraries (as built; with section 4; with section 5), or `git` and `grep`. `[R]` read. `[I]` inferred. No test, build or typecheck of the repository was run.
- **The owner's word** (decision A3, answer a; R1170): "After such a move you read once: “Changes to {project} that could not be recorded at the time were recorded in the audit log of {project} now. They are marked as recorded late.” That sentence exists."
- **The ruling** (R1171 (5) b, under R1168 (5)): "a move finished through "Reconnect" shows the existing sentence about a change recorded late, once". No word is added or changed. One existing sentence shows at one new moment (section 9).

## 1. In short
- A change whose audit entry could not be written waits as a note. The next opening for writing writes the entry late and says so once. "Reconnect" opens the library twice: its first opening writes the late entry and tells nobody; its second, the one the person works in, finds nothing left to say. `[R]`
- So after a move that was cut short and is finished through "Reconnect", only "The move of this library to this folder had not finished. …" shows. The builder's test holds that as "where things stand" (`apps/library-service/src/move-finish.test.ts:943-959`). `[R]`
- The change (section 4): `reconnect()` hands on what its own opening recorded late; the route sets it on the library handle; the state shows it for that session, by the project's name. About 15 lines in three files. The new lines write nothing. One condition keeps it to a Reconnect that finished a move, as the ruling says.
- **Two decisions come before the build.** D1 (section 6): show the sentence after a Reconnect with no move behind it too? For the owner; the plan says no until answered. **D2 (section 5): keep the sentence when the Reconnect that finished the move is overtaken or fails?** For the coordinator. Section 4 alone loses it there. Recommended: yes, because the owner's answer says "you read once" and ordinary use gets there.

## 2. How the state gets its warnings, and why Reconnect drops this one
1. An opening of the repo collects its warnings in a list: `packages/library/src/repo/repo.ts:718-928`; read through `:179-181`. `[R]`
2. A writable opening delivers each project's waiting notes when the project's log verifies: `repo.ts:885-894`. `settleAttention` writes the late entry and then removes the note (`packages/library/src/repo/attention.ts:456-478`; one entry for each note, also after a cut, `:392-445`). If it settled any, the opening raises `audit-recorded-late` for that project (`repo.ts:889-893`). No other place raises the kind. `[V]` by grep, `[R]`
3. The service's state lists two things (`apps/library-service/src/state.ts:3142-3170`): the warnings of the session's own repo, each with its project's name (`:3147-3159`), and the session's notes, always as project `*` with the name "library" (`:3160-3168`). `[R]`
4. A session note is set by `noteOpening(lib, note)`: one note for each library handle (`state.ts:619`, `:624-626`). `adopt` makes the session's own opening (`state.ts:1065-1071`) and takes the note up (`:1115-1119`). Two callers set a note: `state.ts:614` and `apps/library-service/src/routes/libraries.ts:229`. `[V]` by grep
5. The screen makes one banner for each listed warning, from its kind and the project's name: `packages/ui/src/components/StatusBanner.tsx:459-471`, the sentence at `:187-188`; the banners stand on the library's main screen (`packages/ui/src/screens/Library.tsx:988`). `[R]`
6. "open", the app's start, a folder that came back and the move's own end each make ONE ordinary opening, the session's: `routes/libraries.ts:179-181`; `state.ts:1265`, `:1275`; `state.ts:2653`, `:2663`; `routes/libraries.ts:472`, `:489`. The kind is then in the session's repo, and it shows. `[R]`
7. "Reconnect" (`routes/libraries.ts:215-241`) makes TWO. Line `:226` finishes the move; the finishing's own opening leaves the notes (`packages/library/src/move.ts:1262`, FR-977). Line `:227` calls `reconnect()`, which opens a repo of its own when the library is writable (`packages/library/src/reconnect.ts:811-818`). That opening delivers the notes and raises the kind. `reconnect()` uses the repo only to write `library.reconnect` (`:860-863`) and never reads its warnings: the word `integrityWarnings` does not occur in `reconnect.ts`. `[V]` by grep. Line `:230` adopts: the session's opening finds no note and raises nothing. Only the finishing's note (`:229`) reaches the state. `[R]`
8. The late entry is not lost. It is in the project's audit log, and the audit screen marks it "recorded late" on every path (`packages/ui/src/screens/AuditLog.tsx:82-88`). Only the banner is missing. `[R]`

## 3. It is not only this kind
Reconnect's first opening is private: nobody reads its warnings. What a writable opening reports ONCE (it mends or records the thing at once, so the next opening does not find it) is lost there. What stands while its cause lasts is found again by the session's opening. What is kept until dismissed comes back from the library's file (`packages/library/src/repo/kept-warnings.ts:38`, `:123-160`). `[R]`; which kind falls in which row is `[I]`, except row A, which was run `[V]`. The number after a kind is the line of its sentence in `packages/ui/src/components/StatusBanner.tsx`; the sentences of the lost kinds are written out in sections 9 and 10.

| Kinds an opening can report | "open", app start, folder back | "create" | the move's own end | "Reconnect" for writing |
|---|---|---|---|---|
| A. `audit-recorded-late` 187 (`repo.ts:889`) | shown | cannot arise | shown (FR-977) | **lost**, with one exception: when this reconnect's own `library.reconnect` entry could not be written, the session's opening records that one late and shows the sentence `[V]` |
| B. the audit log against this computer's record, mended at once: `anchor-missing` 104, `head-mismatch` 101, `truncated` 102, `empty` 103 (`repo.ts:842-865`; the library's own log `repo/library-audit.ts:163-178`), `anchors-unreadable` 105 (`repo.ts:656-675`) | shown | shown (only `anchors-unreadable` can arise) | lost when a move's own opening meets it | **lost** |
| C. tidied at once: `trimmed-incomplete-audit-line` 136 (`repo.ts:942-961`), `recovery-warnings-set-aside` 166 (`kept-warnings.ts:139`), `recovery-staging-discarded` 173 (`repo/projects.ts:574`) | shown | cannot arise | lost when a move's own opening meets it | **lost** |
| D. kept until dismissed: `rolled-back-incomplete-write` 130, `interrupted-change-closed` 159 | shown | – | shown | shown, if the record of kept warnings could be written; **lost** if that write failed or the record is of a newer format (`kept-warnings.ts:149`, `:157`): then it is for the one opening only |
| E. standing: `chain-broken` 100, `incomplete-audit-line-pending` 137, `invalid-txn-marker` 131, `txn-recovery-skipped-audit-unverifiable` 134, `incomplete-write-pending` 132, `destroy-incomplete` 168, `project-record-damaged` 229, `project-record-unreadable` 232, `recovery-staging-unverifiable` 175 | shown | – | shown | shown |
| E2. raised afresh by each opening: `audit-append-failed-at-open` 138 (`repo.ts:899-908`) | shown | – | shown | shown if the session's opening fails too; not shown if it succeeds, and rightly: the project then takes changes |
| F. the finishing's notes: `move-finished-at-opening` 111, the `move-not-finished…` and `move-cannot-finish…` kinds 112-129 and 219-227 | shown | – | – | shown |
| F2. `watched-folders-unreadable` 108, raised whenever a session starts its watches (`state.ts:1401-1404`, `:1513-1520`) | shown | shown `[I]` | shown | shown |
| G. raised by reading a source's files, also by an open hook (`repo.ts:919-926`, `consent-docs.ts:204`): `annotations-unreadable` 144, `annotations-hash-mismatch` 145, `source-change-unfinished` 150 (and `-read-only` 154); and the projects' standing warnings, read from disk (for example `audit-unrecorded` 177, `permissions-not-set` 185) | shown | – | shown | shown: the session reads the same files again `[I]` |

- A Reconnect that opens read-only makes no opening of its own (`reconnect.ts:811`): nothing is lost there. A move's own openings are private in the same way: the audit step (`move.ts:1637`), the finishing (`move.ts:1262`), a split's opening of the old library (`move.ts:1516-1519`), delete-old-copy (`move.ts:1914`). The library's own tests hold one such case: the finishing records `audit.anchor-missing`, and nothing reads the warning (`packages/library/src/move.test.ts:2253-2255`). `[R]`
- Rows B and C are existing sentences that would show at new moments. They go to the owner (section 10). **Do not build them.** The code of section 4 hands on kind A only; test L1 holds that.

## 4. The change (without D2)
Three files. Write the tests of section 7 first.

**4.1 `packages/library/src/reconnect.ts`.** In `ReconnectResult`, after `warnings` (`:761`), the field; after the block that opens the repo (after `:818`, before `if (library.readOnlyReason === "newer-format")`), the two lines:
```ts
  /** What this reconnect's own opening recorded late, one entry for each project (FR-977 follow-up): for the caller to say, since that opening's repo is not handed on. Absent: nothing. */
  recordedLate?: Array<{ projectId: string; kind: "audit-recorded-late"; detail: string }>;
// in reconnect(), after :818
    const late = (repo?.integrityWarnings ?? []).flatMap((w) => (w.kind === "audit-recorded-late" ? [{ projectId: w.projectId, kind: w.kind, detail: w.detail }] : []));
    if (late.length > 0) result.recordedLate = late;
```

**4.2 `apps/library-service/src/state.ts`**, four places:
```ts
// OpeningNote (:180-185): one more optional field
  /** The project the note is about (a change a reconnect's own opening recorded late). Absent: the library as a whole. */
  projectId?: string;
// :619 and :624-626: several notes for one handle, in the order they were set
  private readonly openingNotes = new WeakMap<Library, OpeningNote[]>();
  noteOpening(lib: Library, note: OpeningNote): void {
    this.openingNotes.set(lib, [...(this.openingNotes.get(lib) ?? []), note]);
  }
// adopt (:1115-1119)
    const notes = this.openingNotes.get(lib);
    if (notes) {
      this.openingNotes.delete(lib);
      // Said once: a note carried for a project is dropped when this session's own opening says the same of it.
      const said = (n: OpeningNote) => n.projectId !== undefined && repo.integrityWarnings.some((w) => w.kind === n.kind && w.projectId === n.projectId);
      s.sessionWarnings = [...(s.sessionWarnings ?? []), ...notes.filter((n) => !said(n))];
    }
// integrityWarnings() (:3161-3162): a note about a project carries its id and its name
        projectId: w.projectId ?? "*",
        project: w.projectId === undefined ? "library" : (names.get(w.projectId) ?? "a project"),
```

**4.3 `apps/library-service/src/routes/libraries.ts`.** Import `MOVE_FINISHED_AT_OPENING` beside `bibliographiesFor` (`:40`). Before `:229`:
```ts
      // FR-977 follow-up (owner's decision A3): a move finished here says once what this reconnect recorded late.
      if (note?.kind === MOVE_FINISHED_AT_OPENING) {
        for (const w of r.recordedLate ?? []) state.noteOpening(r.library, w);
      }
      if (note) state.noteOpening(r.library, note);   // :229, unchanged
```

- The order matters: the late record first, then the finishing, as after "open" (there the repo's warnings come first, `state.ts:3146-3169`).
- The route's answer is built field by field (`:233-240`): do not add the new field to it. Nothing else changes: not `repo.ts`, `attention.ts`, `move.ts`, the screens or `@ao/shared`.
- `[V]` These lines, put into the real code, give what sections 7 and 9 say. A strict typecheck of them passed on stand-in types only.

## 5. Where "once" is kept, and decision D2
- The carried notes live in the session (`sessionWarnings`), in no file. They end when the library is closed, another is opened or the service stops. The banner stays while that session lasts and does not come back: the same "once" as after "open" today.
- The next opening, by any way, finds no note: the note's file was removed once the late entry was safe on disk (`attention.ts:456-478`). So it raises nothing. The audit log holds one late entry for each note, written by `reconnect()`'s own opening exactly as today. `[V]` for close and open, a second Reconnect, and a restart.
- One corner: the late entry is written; then the `library.reconnect` entry of the same project cannot be written and becomes a note (`repo.ts:1097-1129`); the session's opening records that one late and raises the kind itself. The `said` line keeps the sentence from standing twice at once. Test S4.
- **What section 4 does not do.** If the Reconnect that finished the move is overtaken by another, or fails and is tried again, the sentence is **never shown**, and "The move … had not finished. …" is lost too: the notes hang on a handle that is closed, the second Reconnect finds no journal any more (`state.ts:643`) or waited for the shared finishing (`:638-642`), and so has no finishing note either. A change that still waits is then recorded in silence. `[V]` (a second Reconnect 5 to 180 ms after the first; one made to fail at `adopt`; one after a finishing whose projects were not opened yet). The built branch does the same: nothing gets worse, but "you read once" is not kept. Ordinary use gets there: "Stop waiting" and then "Reconnect" sends a second request, which overtakes one still in hand; "Wait for the drive" tries again by itself after "not found" or "drive offline" (`LibraryNotFound.tsx:29`, `:109-134`).

**D2, for the coordinator: build the memory below instead of 4.2's list and 4.3's condition?** The state remembers, by library id and in memory only, that a move was finished here and what a dropped opening recorded late; the next adoption for writing says it and forgets it. About 30 lines in the same three files. It writes nothing. **If the answer is no, FR-1105 (2) stays open and the records must say that the sentence is lost there.** With D2 build this:

`reconnect.ts`: in place of the result's field, an option in `ReconnectOptions` (after `signal`), and in place of the second of the two lines the call:
```ts
  /** Told at once what this reconnect's own opening recorded late (FR-977 follow-up), so that it is known also when the reconnect then fails or is overtaken. */
  onRecordedLate?: (late: Array<{ projectId: string; kind: "audit-recorded-late"; detail: string }>) => void;
    if (late.length > 0) opts.onRecordedLate?.(late);
```
`routes/libraries.ts:227`: add `onRecordedLate: (late) => state.recordedLate(libraryId, late)` to the options. Line `:229` stays; no import, no condition.
`state.ts`: the field `projectId` and the lines of `integrityWarnings()` as in 4.2; `openingNotes` and `noteOpening` stay as they are; and
```ts
// after `finishing` (:621)
  /** Moves finished here and not yet said: by library id, what was recorded late since. In memory only; used up by the adoption that says it. */
  private readonly finishedUnsaid = new Map<string, OpeningNote[]>();
  /** What an opening that may yet be dropped recorded late: kept only while a finished move waits to be said, once for each project. */
  recordedLate(libraryId: string, warnings: ReadonlyArray<{ projectId: string; kind: string; detail: string }>): void {
    const waiting = this.finishedUnsaid.get(libraryId);
    if (!waiting) return;
    for (const w of warnings) {
      if (w.kind === "audit-recorded-late" && !waiting.some((n) => n.projectId === w.projectId)) waiting.push({ projectId: w.projectId, kind: w.kind, detail: w.detail });
    }
  }
// finishUnfinishedMove, in place of :649; put right the comment at :628-634
        const id = await readFile(joinPath(key, "library.json"), "utf8").then((x) => (JSON.parse(x) as { libraryId?: unknown }).libraryId).catch(() => undefined);
        if (typeof id !== "string") return { kind: MOVE_FINISHED_AT_OPENING, detail: "" };
        this.finishedUnsaid.set(id, []);
        return undefined; // said by the next adoption for writing (`adopt`), whichever opening that is
// adopt, first line of the block at :1110 (the session's own opening is dropped after it recorded)
      this.recordedLate(lib.id, repo.integrityWarnings);
// adopt, after :1119. Not for a read-only library: an opening being dropped can still be recording at that moment.
    const unsaid = lib.mode === "read-write" ? this.finishedUnsaid.get(lib.id) : undefined;
    if (unsaid) {
      this.finishedUnsaid.delete(lib.id);
      const said = (n: OpeningNote) => repo.integrityWarnings.some((w) => w.kind === n.kind && w.projectId === n.projectId);
      s.sessionWarnings = [...(s.sessionWarnings ?? []), ...unsaid.filter((n) => !said(n)), { kind: MOVE_FINISHED_AT_OPENING, detail: "" }];
    }
```
- `[V]` With these lines every case of section 9 gives the same as section 4, and both sentences also show, once, after each of the lost cases above and after an "open" that was dropped. Of 132 runs with a second opening 5 to 194 ms after the first, 3 still showed nothing in the end: the first was overtaken after it had become the session, in the last moments before its answer. That window stays; so does a stop of the service.
- **What D2 also changes on the screen:** "The move … had not finished. …" and the late sentence then show at the next opening for writing also when that is an "open", after a dropped one (lost today). And when a finished library opens read-only right after the finishing, the first of them waits for the next opening for writing, where today it shows at once.

## 6. Reconnect with no move behind it, and decision D1
- **Today:** a waiting change is recorded late by `reconnect()`'s opening, and no banner shows `[V]`, except when this reconnect's own entry could not be written (section 3, row A). The plain way to get there: a Reconnect that opens read-only, because another computer has the library, keeps one `library.reconnect` entry for each project on this computer (`reconnect.ts:864-910`). A later Reconnect for writing records them all late, in silence `[R]`. The same library opened by "open" shows one banner for each project.
- **Is it the promise the app keeps at "open"?** Half of it. The standing sentences promise the recording "the next time the library is opened with write access" (`StatusBanner.tsx:177-178`, `:183-184`), and Reconnect keeps that. The telling is kept at "open" only. Ruling R154 (b) says "the interface is told when one appears" (`docs/handoff/LEDGER.md:510`). **With section 4 or 5 as written:** nothing changes off the move.
- **D1, for the owner.** Without the condition in 4.3 the code is the same line, and this begins to show: after ANY Reconnect that opens for writing and records a waiting change late, the same sentence, once, one banner for each such project. That moment is in neither decision A3 ("After such a move") nor R1171 (5) b. It is O1 in section 10. The builder must not drop the condition by himself.
- The condition of 4.3 also leaves silent, after a move: (a) a move that finished, but whose new place could not be opened at its end (`routes/libraries.ts:479-486`) and is then reconnected; (b) a finishing by an opening that was overtaken or failed before it opened the projects. D2 mends (b), not (a). D1 mends both, but not the loss of section 5. If D1 is taken without D2: delete the condition and its import, and change test S2 as section 7 says. If both are taken, ask for the lines first: the memory must then also hold what was recorded with no move behind it.

## 7. Tests first
Commit the tests alone, run them, and see each fail or pass as written here. If one does not, stop and report; do not bend it to fit. The test commit does not pass the typecheck (`recordedLate` and `projectId` are not there yet), so push it together with the fix. What is said of S1, S2, S4 and S5 on the built branch and after was run on the real code with the same steps, though not as Vitest tests `[V]`. Synthetic data only: the helpers named below make it.

**`apps/library-service/src/move-finish.test.ts`**, in the block "FR-977: a note waiting in a project when a move fails late" (`:892-960`). In `stateOf` (`:124`) widen the element type of `integrityWarnings` by `projectId?: string; project?: string`. Add beside `kindsNow` (`:125`): `const saidNow = () => (stateOf().integrityWarnings ?? []).map((w) => [w.kind, w.projectId, w.project]);`

- **S1, the test at `:943-959` changes.** Delete the comment `:943-945`. New name: "through Reconnect the move is finished too; the waiting change is recorded late, and that is said once, by the project's name, beside the finishing". Replace `:955` by
  `expect(saidNow()).toEqual([["audit-recorded-late", pid, "Study"], ["move-finished-at-opening", "*", "library"]]);`
  Keep `:956-958`. Then add:
  ```ts
    expect(Object.keys(r.json)).not.toContain("recordedLate");
    // Once: the next opening says nothing of it and records nothing more; nor does a second Reconnect.
    expect((await call({ method: "POST", url: "/libraries/close" })).status).toBe(200);
    expect((await call({ method: "POST", url: "/libraries/open", body: { path: dest } })).json.mode).toBe("read-write");
    expect([kindsNow(), await lateEntries(dest)]).toEqual([[], 1]);
    expect((await call({ method: "POST", url: "/libraries/reconnect", body: { path: dest, libraryId } })).status).toBe(200);
    expect([kindsNow(), await lateEntries(dest)]).toEqual([[], 1]);
  ```
  On the built branch it fails at the replaced line: only `["move-finished-at-opening", "*", "library"]` is there.
- **S2, new:** "Reconnect with no move behind it: a waiting change is recorded late, once, and nothing is said of it". Put above it: "Not a promise, only where things stand: the owner has not been asked about this moment (FR-1105)." Steps: `start()`, `libraryWithSources()`, `waitingNote(path, pid)`, Reconnect at `path`. Expect status 200, mode `read-write`, `kindsNow()` `[]`, `lateEntries(path)` 1, the project's marks `[]`. It passes on the built branch and holds the condition of 4.3. (If D1 is taken: expect `saidNow()` to be `[["audit-recorded-late", pid, "Study"]]`, then the "once" lines of S1 at `path`; it then fails on the built branch.)
- **S3, new:** "Reconnect of an ordinary library says nothing, and its answer has no new field". No note, no move. Expect 200, `kindsNow()` `[]`, no key `recordedLate` in the answer. Passes on the built branch. `[I]`
- **S4, new:** "said once: a note carried for a project is dropped when the session's own opening says the same of it". After `start()`, `libraryWithSources()`, `waitingNote(path, pid)` and a `POST /libraries/close` (200):
  ```ts
    const lib = await svc!.state.openLibrary(path);
    svc!.state.noteOpening(lib, { kind: "audit-recorded-late", detail: "", projectId: pid });
    await svc!.state.adopt(lib);
    expect(saidNow()).toEqual([["audit-recorded-late", pid, "Study"]]);
    expect(await lateEntries(path)).toBe(1);
  ```
  On the built branch it fails: a second entry `["audit-recorded-late", "*", "library"]` follows. **With D2** use instead: a cut move with the note waiting; `await svc!.state.finishUnfinishedMove(dest)`; `openLibrary(dest)`; `svc!.state.recordedLate(lib.id, [{ projectId: pid, kind: "audit-recorded-late", detail: "" }])`; `adopt(lib)`. Expect the late sentence for "Study" once, then the move's.
- **S5, new:** "two projects with a waiting change each: both are said, by name, once". Give `waitingNote` two more parameters, the folder and the note's id (defaults "Study" and `id`), and `lateEntries` the id. Add a project "Field" (`POST /projects`) and a note with an id of its own there. Cut move, Reconnect. Expect `saidNow()` to be `[["audit-recorded-late", fieldId, "Field"], ["audit-recorded-late", pid, "Study"], ["move-finished-at-opening", "*", "library"]]` (the order of the folder names), one late entry for each note, then `[]` after close and open. Fails on the built branch: only the move's notice.
- **Only with D2** (all four fail on the built branch and with section 4 alone; the steps were run `[V]`). Each: a note waiting, a cut move, then as told; expect the late sentence for "Study" and the move's, one late entry, and `[]` after close and open.
  - **S6** "a Reconnect that fails after its own opening, then a second": wrap `svc!.state.adopt` so that its first call closes the handle and throws, and puts the real one back. Answers 500 and 200.
  - **S7** "two Reconnects in flight": in the first `adopt` put the real one back, make `finishUnfinishedMove` wait until the first has answered, send the second Reconnect, wait until `opts.stillWanted()` is false, then call the real `adopt`. Answers 409 and 200. No timers to guess.
  - **S8** "an open dropped after its own opening, then Reconnect": in the first `adopt` pass a `stillWanted` that is true the first time and false after. The open answers 500 in this set-up.
  - **S9** "a read-only opening between does not use it up": `await svc!.state.finishUnfinishedMove(dest)`; another device takes the lock (`acquireLock(dest, deviceDeps(join(tmp, "config-b")))`); Reconnect: read-only, `kindsNow()` `[]`; release the lock; Reconnect: both sentences.
- **Unchanged, and they must stay green:** `:285-292` (Reconnect after a cut move with no waiting change: only `move-finished-at-opening`), `:912-924` ("open"), `:926-941` (the move's own end).

**`packages/library/src/reconnect.test.ts`**, in the block "Task 50: reconnect and relink are never silent…" (`:1026`):

- **L1, new:** "reconnect: what its own opening recorded late is in the result, by project, and nothing else it found; the audit log is as before".
  ```ts
    const { lib, pid, folder } = await fixture();
    await lib.close();
    seams.failAuditAppendFor = pid;
    const first = await reconnect(lib.root, lib.id, mkDeps(), { keyRing: ring });
    expect(first.recordedLate).toBeUndefined(); // nothing waited
    expect(await attentionOf(lib.root, folder)).toHaveLength(1);
    await first.library.close();
    seams.failAuditAppendFor = undefined;
    // Something else for the opening to find and mend: this computer's record of the audit logs is gone.
    await rm(join(tmp, "config", "audit-anchors.json"), { force: true });
    const second = await reconnect(lib.root, lib.id, mkDeps(), { keyRing: ring });
    open.push(second.library);
    expect(second.recordedLate).toEqual([{ projectId: pid, kind: "audit-recorded-late", detail: expect.any(String) }]);
    const log = await auditOf(lib.root, folder);
    expect(log.some((e) => e.action === "audit.anchor-missing")).toBe(true);
    expect(log.filter((e) => e.action === "library.reconnect").map((e) => e.details?.recordedLate !== undefined)).toEqual([true, false]);
    expect(await attentionOf(lib.root, folder)).toEqual([]);
  ```
  The last `filter` line holds the order as it is today: the late entry first, then this reconnect's own. On the built branch the test fails at `second.recordedLate` (undefined); the lines after it pass there. `[I]` as written; that the missing record gives `audit.anchor-missing`, and that nothing of it is shown, was run through the service `[V]`. **With D2** collect what `onRecordedLate` is told in an array, and check that array in place of `first.recordedLate` and `second.recordedLate`.
- **L2, one line** in the existing test at `:1052-1069`, after `:1057`: `expect(r.recordedLate).toBeUndefined();` A read-only reconnect hands on nothing. Passes on the built branch. With D2: `onRecordedLate` was not called.
- **L3, only with D2:** "what was recorded late is told also when the reconnect is then overtaken": a project with a waiting note; `reconnect(…, { signal: ac.signal, onRecordedLate: (w) => { got = w; ac.abort(new Error("superseded")); } })`. Expect it to reject with "superseded", `got` to name the project, and no note left. `[V]` steps run.

## 8. Planted faults for a reviewer, each with the test that must catch it
- In 4.3: P1 the new lines left out → S1. P2 the notes set after `adopt` → S1. P3 the condition removed → S2. P4 the condition turned round (`!==`) → S1, S2. P12 the new field put into the route's answer → S1, S3.
- In 4.2: P5 `noteOpening` keeps only the last note → S1. P6 id and name left as `*` and "library" → S1. P7 the `said` line removed → S4. P8 notes kept on the state by folder and never dropped → S1 (the "once" lines).
- In 4.1: P9 every warning handed on, with no test of the kind → L1. P10 an empty list handed on when nothing was late → L1 (`first`), L2. P11 the two lines replaced by "leave the notes to the next opening" → L1 (the result, the order, the note still there). P13 only the first entry handed on (`late.slice(0, 1)`, or `r.recordedLate?.[0]` in the route) → S5.
- With D2, P2 to P5 and P8 fall away; P1 (the option not passed) → S1. In their place `[V]` each was planted: Q1 the line at `:1110` left out → S8. Q2 the memory used up by a read-only opening → S9. Q3 `finishedUnsaid.delete` left out → S1, S5 to S9 (the "once" lines). Q4 the call moved to the end of `reconnect()` → L3. P7 → S4 in its D2 form. By reading: Q5 `recordedLate` also with no finished move → S2.

## 9. What a person sees
1. **New.** A move was cut short, a change was waiting, and the person reconnects the library at its new place ("Library not found": "Reconnect", "Use this library", "Wait for the drive"; `packages/ui/src/screens/LibraryNotFound.tsx:79`, `:116`). On the library's main screen two banners stand: "Changes to {project} that could not be recorded at the time were recorded in the audit log of {project} now. They are marked as recorded late." and "The move of this library to this folder had not finished. It was finished when the library was opened here; nothing was lost." Today only the second. One banner for each project in which something was recorded late, as after "open" `[V]`. After the library is closed and opened again, neither.
   **The sentence also shows when nothing was recorded late, but only file permissions were set again** `[V]`: a settled `permissions-not-set` mark is counted in the same warning (`attention.ts:423-444`, `:470-477`; `repo.ts:886-893`), its entry is `library.permissions-restricted` and carries no mark "recorded late", so "They are marked as recorded late" is not true of it. It takes a library moved from a disk that cannot set permissions to one that can. "Open" and the move's own end already behave so. Do not build a distinction here (O5).
2. Unchanged: the same move finished by "open" or at the app's start (both sentences); a move that is not cut short (the first sentence at its end); Reconnect after a cut move with nothing waiting (the second sentence only); Reconnect with no move behind it (no banner for a waiting change, except the one of section 3, row A); a Reconnect that cannot finish the move (its "has not finished" sentence, read-only). The audit screen marks the late entry on every path. The answer of `POST /libraries/reconnect` has the same fields.
3. No screen's code changes, so no screen test and no browser run: the banner is made as before (`StatusBanner.tsx:459-471`) and its sentence is held at `packages/ui/src/components/StatusBanner.test.tsx:130`.
4. Only with D2: the two sentences of point 1 also after a Reconnect that was overtaken or failed, and the other changes named at the end of section 5. Without D2 the person reads neither there, as today.
5. Only if D1 is taken: after any Reconnect for writing that records a waiting change late, the first sentence of point 1, once.

## 10. For the owner: listed, not built
- **O1.** Reconnect with no move behind it. A waiting change is recorded late there and nothing is said. Should the sentence of A3 show there too, once, as it does after "open"? (Section 6. One condition less.)
- **O2.** Through "Reconnect" for writing, five sentences about the audit log never show, though what was found is written into the log. After "open" each shows. So a log changed outside the app is found and recorded, and the person is not told. `[I]` They are: "The audit log may have been changed outside the app ({project}): this computer has no record to check it against. It is checked from now on." · "The audit log of {project} does not match the record this computer keeps of it. It may have been changed outside the app; check the verification report." · "The audit log of {project} is shorter than this computer's record of it: recent entries may have been removed outside the app." · "The audit log of {project} is empty although this computer has a record of it. It may have been replaced outside the app." · "This computer's record of the audit logs could not be read, so they could not be checked this time. Nothing in the library was changed."
- **O3.** Three more never show through "Reconnect" for writing: "The last entry of an audit log in {project} was cut off by a crash and has been removed. The removal is recorded." · "The library's record of earlier warnings about interrupted changes could not be read, so some of those warnings may not be shown again. The damaged record is kept in the library's work folder." · "A key file waiting to be put in place in {project} was not the one recorded when its recovery code was issued, so it was removed and not used. {project}'s recovery code and passphrase are unchanged." `[I]`
- **O4.** The openings a move makes for itself drop the sentences of O2 and O3 in the same way (section 3). O2 to O4 are older than FR-977. A grep of the list for "reconnect" finds no entry for them: FR-1105 names the recorded-late sentence only. `[V]` They want an entry.
- **O5.** The late sentence for file permissions that were only set again (section 9, point 1). The same sentence at the same kind of moment as after "open", older than this change. No entry for it was found in the list of faults or the open decisions `[V]` (grep). The coordinator should list it.

## 11. Risks; the audit log, the lock, data
- **Audit log, lock, data: not touched.** The new lines read a list in memory and pass notes in memory. They write no file, add no audit entry, take or release no lock, and change no file of the library. `[R]` The audit log is entry for entry what it is today on every path (L1). A cut at any step leaves what a cut leaves today. It is a visible change inside decision A3, not a change of a library.
- **The window** is decision D2 (section 5); without it FR-1105 (2) stays open for every path. `reconnect()` writes the late entry at its opening, and the check of the files and of the index follow (`reconnect.ts:823-836`) before the route adopts: on a slow drive with a large library that can be long.
- **One banner for each project.** After an earlier Reconnect that could not finish the move, every project has an entry kept on this computer. The Reconnect that finishes the move then shows one banner for each project, and the move's. The same shows after "open" today. `[I]` **FR-1105 (3)**, and the permissions case of section 9, then show through Reconnect as they do after "open": the sentence for the move's own entry, which carries no mark; accepted there. And the kind is raised also when a note's entry was already in the log (`attention.ts:396`); older.
- **The other way, for the coordinator to know:** Reconnect leaves the notes to the session's opening: one option on `ReconnectOptions`, `openRepoForMove` in place of `openRepo` at `reconnect.ts:813` when it is set, passed by the route only for the finished note (known at `:226`, before the call). It can be kept to a move by the same condition as 4.3. About four lines, no new field and no `said` rule, and nothing is lost while the private opening is under way, because the note stays on disk. `[V]` by the checker: the same sentences, once, one late entry. Its price is the order in the audit log on this one path: `library.move`, `library.reconnect`, then the late entry, where today the late entry stands before `library.reconnect`. That touches the audit log: the full process with two adversarial reviewers. A second, overtaking Reconnect is still silent with it, unless the finishing is remembered as in D2. Not chosen, because section 4 leaves the log as it is. If it is chosen, the option's comment must say that it is for the finishing of a move, not for outside callers.
- **Work in flight** `[V]` (git, 25 December): among the worktrees under `/home/user/wt` only `b-basislib` (`wip/fr845-refusal-cause`) has an uncommitted change in the three product files, 8 lines in `state.ts` at `:1503`, away from these places. The repair round of A7 is to put right a comment at `reconnect.ts:1025-1026` (R1171 (7)), away from these lines.

## 12. Commands
Build on the tip of `wip/fr977-finish-cut-move` after its second look (R1171 (5)). From inside your worktree, tests only through the ticket tool, offline. Keep the logs in your own scratch folder.

```
/home/user/bin/aotest <logfile> pnpm exec vitest run apps/library-service/src/move-finish.test.ts
/home/user/bin/aotest <logfile> pnpm exec vitest run packages/library/src/reconnect.test.ts
/home/user/bin/aotest <logfile> pnpm exec vitest run apps/library-service/src/library-back.test.ts apps/library-service/src/overlapping-opens.test.ts apps/library-service/src/fieldwork-governance.test.ts apps/library-service/src/device-notices.test.ts
/home/user/bin/aotest <logfile> pnpm --filter @ao/library typecheck
/home/user/bin/aotest <logfile> pnpm --filter @ao/library-service typecheck
```

1. Tests only. Run the first two commands. S1, S4, S5 and L1 (with D2 also S6 to S9 and L3) must fail as section 7 says; S2, S3, L2 and the unchanged tests must pass.
2. The change of section 4 (or of section 5, if D2 is yes). Run all five commands: all green. Then plant P7, P9 and P13 yourself, and P3 (with D2: Q1 and Q2), one at a time; see the named test fail; take each out again. Two commits (tests, then fix), pushed together. Report with `[V]`, `[R]`, `[I]` and the commit. The whole suite is run when the branch is joined.

## 13. Not established
- No test of the repository was run, and the new lines were not typechecked in the repository. S3, L1 and L2 as written, and the planted faults P1 to P13, are by reading.
- Rows B to G of section 3 for each single kind, and "create" with an unreadable record.
- How often a Reconnect meets a waiting change in real use, how often two are in flight, and whether the owner reads "once" as once for each session.
- That no existing test expects `finishUnfinishedMove` to return the note of a finished move (needed only for D2). A grep finds the name in the two product files alone `[V]`; the suites were not run with it.

Size: small. Risk: low. Touches the audit log, the lock or data: no, with section 4 and with D2.

## Corrections from the check
A fresh reader ran the first version on the real code. Each finding was looked at again in the code; all hold.

- **The loss after an overtaken or failed Reconnect** was only named as a window at the end. It is now decision D2 (section 5), with exact lines that were run, and tests S6 to S9 and L3. Found while doing it: a read-only opening must not use up the memory (S9, Q2).
- **"The other way"** was put aside for a wrong reason ("cannot be kept to a move without more code"). Section 11 states the true trade.
- **Tests:** two projects with a waiting change each (S5, P13); no planned test had them. What was run is now marked `[V]`, and the doubts about S4 and the missing record are settled.
- **What a person sees:** the sentence also shows when only file permissions were set again (section 9, O5). The table of section 3: rows A, D, E and F corrected, E2, F2 and G added; "no banner" now names its exception.
- **Base and scope:** the base is `0bf8f26a`; D1 is the owner's, and the builder may not drop the condition.

## Ruling of the coordinator, 25 December 2026, 17:55 UTC

Two reviewers showed that the memory of section 5, kept by the library's id alone, lets another writable copy of the library in another folder show both sentences. **The folder that was finished is kept beside the id** (its real path). Only an opening for writing of that same folder says the sentences and uses them up. Test first: finish a move, let that opening fail, open a copy with the same id elsewhere (nothing is said), then the finished folder (both sentences, once). If that folder is renamed in between, nothing is said; that is accepted.
