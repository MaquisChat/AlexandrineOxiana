# t3: FR-1263, one bad line of a review file stops every rebuild of the index

Worktree `/home/user/wt/n-c`, branch `wip/fr1263-review-line-rebuild`, start `c4c0e0431` (clean at planning time, no
earlier attempt). All line numbers below were read in the code at that commit. The planner changed no code and ran
nothing; every statement is "by reading" unless it says "run".

Record: `/home/user/wt/work/docs/review/final-review/final-review-list.md`, heading `### FR-1263` (line 3456). Read only.

## 1. What is wrong

The record of a project's review queue is `<Project>/review/pending.jsonl` (`packages/library/src/repo/review.ts:22`),
one entry per line, append only, the newest line per id wins.

- The one reader of its lines, `parseReviewFile` (`review.ts:509-524`), takes any line that parses as JSON, has a string
  `id` and the project's `projectId` (`:517`). Nothing else is looked at.
- The index's table demands more (`packages/library/src/index/migrations/0001.sql:137-146`): `kind` NOT NULL and one of
  `'import'`, `'verification'`; `status` NOT NULL and one of `'pending'`, `'resolved'`; `created_at` NOT NULL.
- A rebuild collects a row for every entry (`packages/library/src/index/rebuild.ts:657-661`, inside a try that only
  guards the reading) and writes them all after the walk, unguarded: `for (const r of reviewRows) upsertReviewItem(db, r);`
  (`rebuild.ts:724`; the insert is `packages/library/src/index/db.ts:907-911`). One row that the table refuses throws, the
  new index file is never swapped in, the rebuild fails for the whole library.
- A restore writes the copy's review rows the same way (`packages/library/src/repo/restore.ts:937`, through
  `readReviewEntries`, `review.ts:485-489`); the throw is caught at `restore.ts:944-946` and noted as
  `{ op: "project.restored" }` in `core.indexErrors`; the copy then has no stamp, the index counts as behind, and the
  next opening rebuilds, which fails as above.

So a line that lacks `kind`, `status` or `createdAt`, and also (the record does not say this; the schema does) a line
whose `kind` or `status` is some other word, breaks the rebuild. The app writes no such line (`appendReviewEntry`,
`review.ts:447-475`, fills all three); a hand, a sync tool or another program can.

### How a person meets it (the record says "nothing is shown to a person"; the code says otherwise, by reading)

- Every rebuild fails: the one at an opening when the index is behind, and the button "Rebuild library from folder".
  `apps/library-service/src/state.ts:1295-1302` then sets the index status to failed with the existing sentence
  `The library's search index could not be rebuilt. Your sources are safe in the library folder; try "Rebuild library
  from folder" again.` Trying again never helps. Find and acquire's duplicate check reads the index as "needs-rebuild"
  (`state.ts:2255-2260`). The command line's `rebuild-index` (`apps/cli/src/commands/maintenance.ts:13-28`) ends with
  the raw error.
- The queue's screen, when the hand-made line has `status: "pending"` and the `sourceId` of a source that is there but
  no `kind` or no `createdAt`: `listProjectReview` (`packages/library/src/import/bulk/review.ts:67-76`) lists it, and
  `entryOut` (`apps/library-service/src/routes/review.ts:99-126`) sends it with `kind` undefined: a half-shown row,
  counted in the total. Not run.
- Any later change that settles entries of that source appends a new line made from the half entry
  (`{ ...e, status: "resolved" }`, `review.ts:179`, `:290`, `:331`, `:371`) and asks the index for a row that it
  refuses (`review.ts:501-502`; noted in `core.indexErrors` at `packages/library/src/repo/mutate.ts:722-727`): the
  index is behind after every such change.
- A bad line that carries the id of a good entry replaces that entry for every reader (`byId.set`, `review.ts:518`).

## 2. The repair (smallest sound one)

One place: `parseReviewFile`, the condition at `review.ts:517`. A line is a review entry only if, besides `id` and
`projectId`, it has

1. `kind` equal to `"verification"` or `"import"`,
2. `status` equal to `"pending"` or `"resolved"`,
3. `createdAt` of type string.

Otherwise it takes the existing path of a line that cannot be read: the existing `throw` inside the `try`, caught at
`:519-522`, `skipped++`. (That error's text is never shown or logged; add no new message string, reuse the throw.)
Update the function's comment (`:505-508`) and say there why: these are what the index's table demands (0001.sql).

Second part, to include ONLY if a red test shows the same failure (a rebuild that throws): `sourceId` and `batchId`,
when present and truthy, must be strings. By reading: `reviewRow` (`review.ts:427-443`) passes a truthy `sourceId` or
`batchId` on as it is, and better-sqlite3 refuses to bind an object, an array or a boolean, so `{"sourceId":{}}` should
stop the rebuild in the same way. Prove it red first; if it is not red, leave it out and say so.

Why the parser and not the two index writers:

- Every reader of the file's entries goes through it. There are exactly two callers: `readReviewEntries`
  (`review.ts:488`) and the rebuild (`rebuild.ts:659`). So the line is skipped for all of them at once: the index, the
  restore's rows, the queue's screen and its total, the counts, the import report, the decisions. It cannot be half-shown
  in one place and absent in another, and no change can append a line derived from it.
- The file is append only (`tx.appendLine`, `review.ts:497`, `:499`, is the only write): the skipped line stays in the
  file byte for byte. Nothing deletes or rewrites it.
- A bad line with the id of a good entry no longer replaces it: the last good line of that id stays in force.
- The rebuild already has a place for skipped lines of this file: `rebuild.ts:661` puts
  `{ folder: "<project>/review/pending.jsonl", message: "<n> unreadable line(s) skipped" }` into `result.errors`. The bad
  line joins that count with no new code.

Do NOT wrap `rebuild.ts:724` or `restore.ts:937` in a catch per row. After this repair a row that the table refuses
there means a fault of the disk or the schema, and that must go on failing loudly: a swallowed one would publish a half
index as complete.

No change to `reviewRow`, `upsertReviewItem`, the schema, `restore.ts`, `rebuild.ts`, any route, any screen.

### Readers checked (by reading), and what each does once the line is skipped

| Reader | Place | After the repair |
|---|---|---|
| Rebuild | `index/rebuild.ts:655-666`, `:724` | good lines indexed; the line counted in `result.errors` |
| Restore's index rows | `repo/restore.ts:937` | good lines indexed, nothing noted, the copy is stamped |
| Restore's copy of the file | `repo/restore.ts:625-642`, `:799-840` | reads raw lines, not entries: the bad line is copied into the copy with its ids mapped, as today. Not touched by this repair |
| Queue's screen, total | `import/bulk/review.ts:46-48`, `:67-76`; `apps/library-service/src/routes/review.ts:167-179` | not listed, not counted |
| "Needs review" mark of a list row | `apps/library-service/src/routes/sources.ts:137-143` (reads the index) | no row, no mark: agrees with the queue |
| Decisions, bulk edit, look up again | `import/bulk/review.ts:99`; `import/look-again.ts:156`, `:352`, `:458` | the id is not found: the existing "not found" answer |
| Import report, undo, carry | `import/bulk/report.ts:216`; `undo.ts:103`, `:129`, `:709`; `carry.ts:196` | not counted, not touched |
| Settling entries in a change | `repo/review.ts:177`, `:228`, `:286`, `:298`, `:319`, `:357`; `import-ops.ts:193` | never sees it, appends nothing for it |
| Held files | `repo/review.ts:600`, `:716`, `:733` | not counted |
| Late withdrawal flags | `repo/fieldwork.ts:634`, `:683` | see the note below |
| Audit log's reasons | `repo/repo.ts:2236` | reads `reason` of a decided entry by id; a skipped line gives "no longer there", the existing answer |
| Incomplete last line | `repo/incomplete-lines.ts:62-64` | looks at the tail only; a whole bad line is not its matter |
| Backup, move | `export/backup.ts:879` and the move copy the file's bytes | unchanged |

Note on `fieldwork.ts:663-664`: a file whose ONLY lines are bad now reads as an empty list there (today as a list of
one). The code then either holds back or begins a list by appending; it never rewrites. Read `:560-600` and `:663-664`
and say in your report what it does in that case; do not change it.

Old rows: a rebuild carries every row of the old index over first (`rebuild.ts:596-602`, `:717-722`), then the files'
rows replace them. A row written earlier for the id of a now skipped line therefore stays. That is how the rebuild
treats any line that has gone (older than this step); note it, do not change it.

## 3. What a person sees differently, and the words

No word is added, changed or removed in any file. Two things change in what appears, both by existing words in their
existing places; the builder must report both plainly, and the reviewer decides whether the first needs the owner:

1. After a rebuild of a library that holds such a line, `result.errors` has one item for that file. That count is
   already shown: the button's result adds the existing clause `1 folder could not be read and was left out; check the
   verification report.` (`packages/ui/src/components/RebuildIndex.tsx:64`), the command line prints the existing
   `  1 source(s) could not be read.` and exits with failure (`apps/cli/src/commands/maintenance.ts:23-26`), and the
   service's developer log writes the existing warning with the count (`apps/library-service/src/state.ts:1271`).
   Before the repair the person had the failure sentence instead. This is exactly what an unparsable line of the same
   file gives today. The clause's wording ("folder", "verification report") fits a line badly; that is older and the
   owner's (see section 6).
   If the reviewer rules that this clause may not appear here, the fallback is: `parseReviewFile` returns a third
   number for these lines (not added to `skipped`), and the rebuild ignores it. Then nothing reports the line anywhere.
   Do not build the fallback unless told.
2. A hand-made line with `status: "pending"`, a present `sourceId` and no `kind` or `createdAt` is no longer a row of the
   queue's screen and no longer in its total. That is the task's demand (not half-shown).

Reporting gap for the owner (no words exist; add none): a restore reports nothing about a skipped line
(`readReviewEntries` drops the count, `review.ts:488`); the queue's screen says nothing; no audit entry is written; the
person cannot learn which line or why.

## 4. Tests first (each red before the repair, except where marked)

New file `packages/library/src/index/fr1263-review-line.test.ts` (or cases added to the FR-1008 block of
`packages/library/src/index/fr913-fr916-stamps.test.ts:698`, whose helpers `openAsTheApp`, `withEntries`, `reviewRows`
fit; your choice, say which). Synthetic data only. Bad lines are appended to the file with `appendFile`, as a hand
would.

- T1 rebuild, plain project: two good entries made by the app (one pending, one decided), a second project with a
  source. Append, each in its own case or a table: no `kind`; no `status`; no `createdAt`; `kind: "other"`;
  `status: "open"`; `createdAt: null`; `createdAt: 5`. Expect: `rebuildIndex` resolves; the project's review rows are
  exactly the two good ones; the other project's source is indexed and found; `isIndexStale` is false;
  `result.errors` holds exactly one item for `<folder>/review/pending.jsonl` with the count of bad lines in the existing
  message; the file's bytes are the same as before the rebuild.
- T2 restore: back the project up with a bad line in it, restore. Expect: `repo.indexErrors` is `[]`; the copy's rows are
  the two good ones under the copy's ids; the index is not stale; the original's file bytes unchanged; the copy's file
  still has as many lines as the original's (the bad one kept).
- T3 same id: a bad line appended with the id of the good pending entry. Expect: the queue still lists that entry, the
  index row is still `pending` after a rebuild.
- T4 queue and changes: a line `{ id, projectId, sourceId: <a source that is there>, status: "pending" }` without `kind`.
  Expect: `listProjectReview` total and items without it (red today: it is listed); then remove that source (or another
  change that settles its entries): the file's old bytes are a prefix of the new file, no new line carries the bad id,
  `repo.indexErrors` stays `[]`.
- T5 encrypted project, key present: a sealed bad line (`sealLine` with the project's key, purpose as `review.ts`
  uses; `repo/restore-sealed-purposes.test.ts:229` shows a hand-made sealed line). Same expectations as T1. And the
  existing rule holds: a wiped key still throws `KeyNotAvailableError` (`review.ts:520`), not a skip.
- T6 second part: `sourceId: {}`, `batchId: []`, `sourceId: true` with the three fields good. Red today or left out.
- Guard, green before and after: an entry as the app writes it, with unknown extra fields and without `fields` or
  `reasons`, is still read (the repair must not get stricter than the index).

Planted faults after the repair (restore each, `git diff` clean): drop each of the three conditions in turn; drop the
allowed-words check of `kind`, of `status`; make the skip not count. Each must turn a named test red.

Existing tests to run (named files, through aotest, several per slot): `packages/library/src/index/fr913-fr916-stamps.test.ts`,
`index/index.test.ts`, `review-resolution.test.ts`, `repo/review-held.test.ts`, `repo/review-held.linked.test.ts`,
`repo/fieldwork.test.ts`, `repo/audit-reasons.test.ts`, `repo/restore-sealed-purposes.test.ts`, `export/backup.test.ts`,
`import/look-again.test.ts`, `import/in-library.test.ts`, `import/attach.test.ts`, `capture/link-capture.test.ts`
(may need tools that are missing here), `apps/library-service/src/look-up-again.test.ts`, and the service's review
route tests. A test fixture that writes a review line by hand without the three fields would now be skipped: none was
found by search, but if one turns red, that is the cause; report it, do not loosen the rule. Then the typecheck.

## 5. What must not change

- No word on any screen, in any error shown to a person, in the command line's output; no new message string.
- The file: never rewritten, never trimmed; the bad line stays.
- A wiped key is "locked", never a skipped line (`review.ts:520`).
- Entries the app writes, old ones too (without `cause`, `fields`, `reasons`, with fields a newer build added), are read
  as before.
- Restore's handling of the file's lines, the rebuild's carrying of old rows, `rebuild.ts:724` and `restore.ts:937`
  unguarded, the schema, the routes.
- No new audit op, no new log line.

## 6. Left out, and why (for the report and the records)

- Telling the person which line was skipped and why: needs words. Gap for the owner.
- The clause "folder could not be read … check the verification report" and the command line's "source(s) could not be
  read" used for a line of the review file: older wording that fits badly; the owner's.
- A restore that says nothing of a skipped line: no channel without words.
- An old index row left for the id of a skipped line after a rebuild: the rebuild's older way with every vanished line.
- Entries that are complete for the index but lack `fields` or `reasons`: readers already guard (`e.fields ?? {}`,
  `e.reasons ?? []`), not this entry.
- The job journal's reader (`rebuild.ts:668-675`) was not examined for the same kind of fault: not this entry; say so.
- The records in `/home/user/wt/work/docs` are read only: give the text for FR-1263 in the report.
