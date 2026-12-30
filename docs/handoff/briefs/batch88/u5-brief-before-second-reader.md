# u5 — FR-1108 (2): the index keeps tables for collections, tags, participants, sessions and consents that nothing reads and no change keeps true

Worktree `/home/user/wt/n-h`, branch `wip/fr1108-index-entities`, start `c4c0e0431` (clean at planning; nothing after the
start commit). All line numbers below were read in the code at that commit, in that worktree. Planner: nothing was
changed in the worktree. One probe was run outside it (below).

Records read: `/home/user/wt/work/docs/review/final-review/final-review-list.md:2476-2484` (FR-1108; point (2) is in
line 2478), `:3246-3250` (FR-1220 (1): the rebuild after an unlock used to mend (2) and no longer does),
`/home/user/wt/work/docs/handoff/LEDGER.md:6417` ("Whether the index tables that nothing reads are kept is decided
later (FR-1108 (2))": no owner named, no word at stake), `docs/handoff/briefs/batch82/m7.md:117-120` (a test there holds
that making a collection calls no sink method, and says FR-1108 (2) leaves that open).

## What is wrong, and how a person meets it

The index file `library.sqlite` has five tables of a project's own records: `collections`, `tags`, `participants`,
`sessions`, `consents` (`packages/library/src/index/migrations/0001.sql:78-83, 85-90, 106-110, 112-116, 118-126`), and
five in-memory twins for an unlocked encrypted project (`packages/library/src/index/db.ts:438-446`), plus the view
`v_tags` (`db.ts:474-476`).

- They are written by one function, `indexProjectEntities` (`db.ts:885-904`), which only inserts or replaces. It has two
  callers: the whole indexing of a plain project (`packages/library/src/index/rebuild.ts:680`) and the load at an unlock
  of an encrypted one (`packages/library/src/index/sink.ts:60`).
- No change writes or removes a row: making, renaming or deleting a collection, a tag, a participant, a session or a
  consent calls no sink method for them. Since FR-897 such a change still moves the project's stamp, so no later opening
  rebuilds. For a plain project the file therefore keeps the state of the last whole rebuild: the code of a participant
  deleted since, a consent row deleted since (scope, dates, withdrawal time), an old collection name. A whole rebuild
  writes a new file, so it is the only thing that clears them.
- Nothing reads them. Checked by a search over `packages`, `apps`, `scripts`, `services` for the table names after
  FROM/JOIN/INTO/UPDATE and for `v_tags`, `t_collections`, `t_tags`, `t_participants`, `t_sessions`, `t_consents`: the
  only hits are `db.ts` itself, the migration, and `packages/library/src/index/index.test.ts:596, 826, 861-866, 877`.
  The Python worker does not open the index.
- **One correction to the scout's finding** ("nothing reads these tables"): the in-memory twins have one use.
  `purgeProject` counts the rows it deletes from them into `held` (`db.ts:851-855`), and `held > 0` decides whether the
  note "dropped by a sharer's lock" is written (`db.ts:863`, FR-1042), which decides whether `sharerUnlocked` reloads
  the project (`sink.ts:382`). See "The one behaviour that moves" below.

A person does not see any of this on a screen: no list, no search, no count comes from these tables. What a person can
meet is on disk: after deleting a participant or a consent in a plain project, the code and the consent's row are still
in `library.sqlite` (readable with any SQLite tool, and carried along by a move or a copy of the library folder) until
some whole rebuild. Marked data code for that reason; otherwise low worth.

## The choice, and why (b)

The entry leaves two repairs open: (a) write and delete the rows with every change, or (b) take the tables out. This
brief chooses **(b)**. Reasons, read in the code:

1. (a) keeps personal data (participant codes, consent rows) in a cache for no reader. The files are the record
   (`db.ts:2-3`); the smallest amount in the index is none.
2. (a) cannot be done on today's schema: `main.tags` has no project column (`0001.sql:85-90`), so a deleted tag of one
   plain project cannot be told from the same tag listed by another. (a) needs a migration too, plus a sink method and
   a call in every change of `repo/collections.ts` (`:20, 105, 151, 177, 272`) and `repo/fieldwork.ts` (`:31, 64, 103, 209, 253,
   315, 427, 748, 782`), each to be held by tests.
3. (a) breaks a guard on purpose strict: `rebuild-concurrent-writes.test.ts:173` (`m7.md:117-120`: making a collection
   begins exactly one index write).
   (b) leaves it true.
4. (b) is safe towards an older version of the app meeting a newer index: the old code writes these tables only in a
   whole rebuild, which makes a new file by its own migrations (tables present), and in memory at an unlock (its own
   TEMP tables). The old `v_tags` view is never queried.

## The repair (b), smallest sound form

1. **New migration** `packages/library/src/index/migrations/0006.sql` (no other worktree or branch has a `0006.sql`;
   checked over all worktrees and local branches): a comment in the style of `0003.sql`, then
   `DROP TABLE IF EXISTS collections; … tags; … participants; … sessions; … consents;`. Nothing else: **no**
   `needsRebuild` mark (`0002.sql:32`, `0004.sql:14` are the pattern to avoid here), no change to `projectStamps`. Then an
   existing index is opened, loses the five tables, and is taken for as current as before: no rebuild, so the notice
   "Index rebuilding …" shows nowhere new. Do not edit `0001.sql`–`0005.sql` (their comments included): a rebuild's new
   file is made by all migrations in order, 0001 creates, 0006 drops.
   `apps/library-service/scripts/build.mjs:276-277` copies every `NNNN.sql`; nothing to change there.
2. **The words leave the file.** `openIndexScrubbed` sets `secure_delete = ON` before `migrate` (`db.ts:209, 211`) and
   scrubs the log after (`db.ts:222`). Planner's probe (`/tmp/claude-0/s/034442023933/scratchpad/batch88/u5-probe.mjs`,
   log `u5-probe.log`; a scratch database made from migrations 0001–0005, 3000 participant rows and a collection name):
   with `secure_delete = ON` the dropped rows' words are in neither the file nor the log after the checkpoint; with it
   OFF they stay in the file. So no VACUUM is needed. Bound to state, not to repair: while another program holds the
   index open the open's scrub is "busy" and owed (`db.ts:153-166`), and until it succeeds the old pages are still in
   the main file; that is FR-833's existing bound.
3. **`db.ts`**: remove `indexProjectEntities` (`:885-904`); the five TEMP tables (`:438-446`); `v_tags` (`:474-476`);
   the `Store` fields `collections`, `tagTable`, `participants`, `sessions`, `consents` with their comment (`:500-505`)
   and their values (`:511-512, 518-519`; keep `colls` and `tags`, which are `source_collections` / `source_tags` and
   are read by search); in `purgeProject` the two deletes at `:851-855` (the `held` count then is the number of the
   project's sources in memory). Then the imports that fall unused at `:15` (`ConsentRecord`, `Collection`,
   `Participant`, `Session`, `Tag` — check each, `Project` and the others stay). Correct the comments that name the
   tables: `db.ts:6-7` (header), `:841`-`:845` only if it speaks of them (it does not today), `sink.ts:28` and
   `sink.ts:137` (comments only; `holdsAnotherProject`'s query at `sink.ts:139-147` does not read these tables and must
   not change).
4. **Callers**: `rebuild.ts:680` (the line goes; `prot` stays, it is used below) and the import at `rebuild.ts:16`;
   `sink.ts:60` and the import at `sink.ts:10`. `packages/library/src/index/index.ts` does not export the function.
5. **ADR**: `docs/adr/0007-index.md:13` (in the worktree; a document, not a screen) says "collection and tag names,
   participants, sessions and consents live only in the … TEMP schema". After the repair these are not in the index at
   all, in either store; change that sentence to say so, and add one line that schema 6 dropped the five tables with no
   rebuild. Do not touch `/home/user/wt/work/docs` (the records are the coordinator's).

### The one behaviour that moves (say it in the report; the coordinator lists it)

`purgeProject(…, "sharer")` writes its note only when `held > 0`. Today an unlocked encrypted project B that shares its
key with A, was loaded, and holds **no source row in memory but at least one collection, tag, participant, session or
consent row** gets the note at A's lock, and at A's next unlock `sharerUnlocked` reloads B and re-stamps it
(`sink.ts:377-385`). After the repair B is treated as an encrypted project with nothing in memory is treated today: no
note, no reload, no stamp write. That is the case of a project with no source at all, or one whose every source failed
to be read at the load. Nothing a person reads differs (no row that any query reads was dropped, so none is owed), and
B's kept stamp is the one from before the lock, as for an empty project today. `packages/library/src/repo/
shared-key-lock.test.ts` has no collection or fieldwork record in it, so it should stay green untouched; run it.
If the builder finds a way in which this case changes an answer of the service or makes an opening rebuild, stop at
that point: keep the five TEMP tables and the two deletes at `db.ts:851-855` exactly as they are (write `t_*` only,
`indexProjectEntities` reduced to its TEMP half, `v_tags` still removed), and report that the in-memory half of (2)
stays open with the reason.

## Tests first

Write these before the product change and see them red on `c4c0e0431` (one aotest slot, one script; named files only).
New file `packages/library/src/index/fr1108-entity-tables.test.ts`; synthetic words only (e.g. participant code
`P-ZEBRAFINCH-77`, collection `Quagga Marsh Notes`, consent scope `dunlin-recordings`, a tag name attached to no source
— names attached to a source could reach other tables; check that the words are in no source record).

- **E1 (the fault, as found)**: a plain project made through the repository (governed changes), with a collection, a
  project tag, a participant, a session and a consent; whole rebuild; checkpoint; the raw bytes of `library.sqlite`,
  `-wal`, `-shm` (as `rawIndexBytes`, `index.test.ts:535-545`) hold none of the words. Red today (the rebuild writes
  them).
- **E2 (existing index files)**: an index made as the previous version made it — migrations 0001–0005 applied by hand
  with `schemaVersion` "5" (the helper pattern at `destroyed-text.test.ts:238-250` or `comments-index.test.ts:121-122`),
  rows with the words in all five tables, at least one row in `sources`, and `projectStamps` set — then opened by
  today's code: `schemaVersion` is "6"; `main.sqlite_master` has none of the five tables; the raw bytes hold none of the
  words after the open; **`needsRebuild` is not set** and `projectStamps` is byte for byte what it was. Fill enough rows
  to span several pages (the probe used 3000), or the test proves little.
- **E3 (no rebuild at the next opening)**: through `openLibrary` (the pattern of
  `packages/library/src/open-library.test.ts:302` or `fr1108-locked-after-unlocked.test.ts`): a library with a plain
  project and a current schema-5 index (build it with the old tables present: open, rebuild, close, then by hand set
  `schemaVersion` back to "5" and re-create the five tables with a row each); the next opening reports no need to
  rebuild and builds nothing, and Find still lists the project's source. This is the guard that the notice shows
  nowhere new; plant `INSERT … 'needsRebuild'` into `0006.sql` once to see it red, restore, `git diff` empty.
- **E4 (change after the repair)**: delete the participant and the consent, rename the collection, through the
  repository; the raw bytes hold neither the old nor the new words; the project's stamp moved as before (FR-897).
- **E5 (encrypted)**: an unlocked encrypted project with the same records: after the unlock's load, `temp.sqlite_master`
  has none of `t_collections`, `t_tags`, `t_participants`, `t_sessions`, `t_consents`, and no `v_tags`; search and
  `findSourceBy` answer as before.
- **E6 (the behaviour that moves)**: two encrypted projects of one key (the set-up of `shared-key-lock.test.ts`), B
  loaded with a collection and no source: lock A, unlock A; B's `droppedWithSharer` is false, the kept stamps are
  unchanged by the pair, and a following opening rebuilds nothing. Record today's answer first (today: note written,
  reload runs) so the report can state the difference exactly.

Existing tests that must change with the repair (tests, not screens):
`index.test.ts:135-147` (version "5" → "6"; the five names leave the "required tables" list and join the
`not.toContain` line), `:1180`, `destroyed-text.test.ts:291`, `comments-index.test.ts:128` (each "5" → "6"; better: the
newest migration's number, as `job-journal.test.ts:356-358` does); `index.test.ts:596` and `:826` (drop the
`t_collections` / `t_tags` reads); `index.test.ts:847-868` ("3: purge removes the project's tags …") and `:870-883`
("3b: a tag id listed by two …") test only the removed rows and go, with the import at `:29`. Say in the report which
tests were removed and that E5 stands in their place.

Run, in aotest, named files: the new file; `src/index/index.test.ts`; `src/index/destroyed-text.test.ts`;
`src/index/comments-index.test.ts`; `src/index/comments-load.test.ts`; `src/job-journal.test.ts`;
`src/index/fr1108-locked-after-unlocked.test.ts` (its `persistent()` at `:190-200` walks every table of `main`, so it
follows the drop by itself); `src/index/fr1108-held-change.test.ts`; `src/index/fr913-fr916-stamps.test.ts`;
`src/index/fr897-outside-change.test.ts`; `src/index/rebuild-concurrent-writes.test.ts`;
`src/repo/shared-key-lock.test.ts`; `src/open-library.test.ts`; `src/resources.test.ts`; the test m7 named
(`src/index/rebuild-concurrent-writes.test.ts:173`, `begun + 1`). Not `repo/lock-mid-read.test.ts`. Then `pnpm -r typecheck | grep "error TS"`.

Planted faults for the reviewer (restore each, `git diff` empty): 0006 without one of the five drops (E2 red);
`secure_delete` moved after `migrate` in `db.ts:209-211` (E2's raw-bytes line red); a `needsRebuild` insert in 0006
(E3 red); `rebuild.ts:680` put back with the old function (E1 red).

## What must not change

- No word on any screen, in any error, notice or log line a person reads. None is touched by this plan; if one would
  be, leave that part out and say so.
- No rebuild that did not run before: 0006 sets no mark and moves no stamp. The "Index rebuilding" notice and Find's
  wait appear exactly where they did.
- `source_collections`, `source_tags` and their views (`db.ts:436-437, 481-484`): search by collection or tag reads
  them. `projects`, `sources`, `review_items`, `jobs`, the full-text tables: untouched.
- The order in `openIndexScrubbed` (`db.ts:209-222`): `secure_delete` before `migrate`, scrub after.
- The stamps code (`sink.ts:114-222`, `changes.ts`), `mayStamp`, `holdsAnotherProject`'s query, `inherits`.
- The repository's changes themselves (`repo/collections.ts`, `repo/fieldwork.ts`): no call added, none removed; they
  stay governed, audited and crash-safe as they are. The index is a cache; the migration runs in one transaction and
  records its version with it (`db.ts:389-393`), so a crash in it leaves schema 5 whole and the next open repeats it.
- Old migration files and their comments.

## Left out, and why

- (a), writing the rows with each change: larger, keeps data no one reads, needs a schema change for tags anyway.
- FR-1108 (1) (G23 (2)) and (3); FR-1220: other points, other owners' answers.
- A VACUUM or a shrink of the file after the drop: the freed pages are zeroed; the file keeps its size until a rebuild.
- The bound in "The words leave the file" (a second program holding the index): FR-833's, already listed.
- The copy of an old index that a damaged-index repair sets aside (FR-1220 (9), (10)) can still hold the old tables;
  the app never reads it, and it goes at the next destruction or rebuild. To be listed by the coordinator, not built.
- Records in `/home/user/wt/work/docs`: the builder proposes the entry text for FR-1108 (2) in the report (repaired by
  removal; the behaviour that moves; the bounds above) and writes nothing there.
