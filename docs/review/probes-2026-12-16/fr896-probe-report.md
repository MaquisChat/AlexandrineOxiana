# FR-896 probe: job rows the worker client writes while the index is rebuilt

Report of the agent `fr896-probe`. Light process, tests only. Nothing was repaired.

| | |
|---|---|
| Checkout | `the probe checkout`, branch `wip/fr896-probe` |
| Commit | `dc73996718f1debc0d8c9a83ada327364c865775`, on base `e8beedbf`: `test(library): show job rows written during an index rebuild are lost at its swap` |
| File added | `packages/library/src/index/rebuild-job-rows.test.ts` (293 lines, 21 tests). Nothing else was created or changed. |
| On today's code | 12 tests fail (they state the correct behaviour), 9 pass (guards). The typecheck of `@ao/library` passes. |
| Not done | Nothing was pushed. No command was refused. No run met a busy machine (exit 75) or the time limit (exit 124). |

## Findings in short

1. **The first half of the claim shows.** A job row that the worker client writes while a rebuild pass is under way goes into the old index file and is gone once the new file is in its place. Eleven tests fail on this: each place where the client writes a row, at two moments of the pass, and one of them at a third moment. Afterwards the index counts as current: one pass ran, no rebuild mark is left, and the staleness check answers "not stale".
2. **The window is wider than the entry says.** It opens when the pass reads the project's job journal, which the walk does before it reads any source. It closes when the new file is open. It is not only the short time between the end of the walk and the swap.
3. **The second half does not show as worded.** A row write at the closed moment does not fail. It is silently skipped, and the row is lost in the same way. Nothing throws (five passing guards).
4. **A different thing does fail, from the same cause. The entry does not name it.** The resumption of pending jobs (`resumePending`) keeps the index connection it took at its start. If a swap closes that connection before the resumption reaches a locked encrypted project, the resumption throws `The database connection is not open` and resumes no job at all. One test fails on this.
5. **A person sees nothing of the lost rows.** No screen and no route reads the `jobs` table. What the app shows of a job comes from the job journal and the service's memory, and the journal was right in every run. The failed resumption of point 4 is the only thing a person could notice, and only in a narrow coincidence.

## Words used here

- **Index:** the search index file `library.sqlite`. **Handle:** the object (`IndexHandle`) through which the app reaches the index's current connection.
- **Pass:** one rebuild of the index. It reads the library's folders into a new file (**the walk**), then closes the live file, moves the new file into its place and opens it (**the swap**). **The closed moment** is the time between the close and the opening.
- **Job journal:** `<Project>/jobs/journal.jsonl`, the record of the states of a media-helper job. **Row:** the copy of a job's newest state in the index's `jobs` table. The journal is the record and the row a cache (`job-journal.ts`, lines 10 to 11).
- **Worker client:** the part of the library (`worker-client.ts`) that sends jobs to the media helper and records their states.
- **Sink:** the path every other index write takes. Since FR-893's repair (R991) its writes are counted on the handle and wait while a swap is under way, and a counted write during a pass makes another pass run.

## What the list entry claims

FR-896, review list line 1079 (read from the code on 9 December, not shown by a run):

- `worker-client.ts` (about lines 1539 to 1612, and `refreshJobRows`) writes a job's rows into the index file directly, outside the sink.
- A write between a pass's walk and its swap goes into the old file and is lost.
- A write at the closed moment fails.
- No stamp sees an append to a job's journal.
- What a person would see was not examined.

## What I built

One test file beside the rebuild tests, in their style and with their helpers. It contains no product change and no new seam.

### Seams used (all existing; none was missing)

| Moment of the pass | Seam | What holds there |
|---|---|---|
| while the pass walks the folders | the first progress call `onProgress(0, total)` of `rebuildIndexIfNeeded` (`rebuild.ts:657`) | every project's job journal has been read (`rebuild.ts:617`), no source yet |
| between the walk and the swap | `rebuild.beforeRename` (`rebuild.ts:423`) | the new file is complete and closed, the old file is still the live one |
| while the index is closed for the swap | `rebuild.afterClose` (`rebuild.ts:444`) | the live connection is closed (`:443`), the new file is not yet in place (`:455`) |

Also used: `makeKit`, `makeProject`, `addSource` (`export/test-kit.ts`), the stand-in worker `stubWorker` on the loopback (`worker-testing.ts`), and `vi.spyOn` on `handle.withLiveDb` and on `repo.listProjects`, only to observe (the neighbouring tests spy on handle methods in the same way). Data is invented: one source with a made-up title and a three-byte stand-in image.

The client is made as the service makes it: it is given the handle, not a connection (`apps/library-service/src/state.ts:138` and `:2202`).

### The five writes

One case for each place where the client writes a row, named by what leads to it:

| Case | Place in `worker-client.ts` | Journal afterwards |
|---|---|---|
| a job run from start to end | `transition` (row at line 1574), three times: queued, running, done | done |
| the end of a job that was running | `transition` (1574), as a change of a state the walk has already read | done |
| a pending job run again | `claim` (1539), then `transition` (1574) | done |
| a pending job cancelled | `cancelPendingJob` (1611 to 1612) | cancelled |
| the first record of a job under an id its caller chose | `appendFirst` (1551) | queued |

### How a test is built

Each row test arranges one write, runs one forced rebuild (as the service runs one) with the write begun at the chosen moment, and then asserts two things in this order: the job journal holds the expected state, and the row holds the same state. Each test also checks its own placement: the index is open when a "walk" or "between" write begins, and closed when a "closed moment" write begins. A failed row assertion prints what the index says of itself (number of passes, rebuild mark, staleness); these are printed, never asserted.

The closed-moment tests do not require the write to end inside the closed moment. The pass goes on once the write has ended, or once a write has asked the handle for its live connection while the index is closed (seen by the spy on `withLiveDb`). On today's code no write of the client asks, so each write ends inside the closed moment; the messages say so ("index closed as the write ended"). The second condition is there for the repair: if the client's writes are later made to wait at the handle's gate, the test must not wait for a write that waits for the pass.

### The groups of tests

- **A job row written between the walk and the swap** (5 tests) and **while the index is closed for the swap** (5 tests): the five writes at each moment. Red.
- **A job row written while the pass walks the folders** (1 test): a whole job run after the walk has read the journals. Red.
- **What holds as the code stands** (9 tests, green): the five writes at the closed moment throw nothing and reach the journal; a job of an unlocked encrypted project has its row right after the swap, at both moments; the next resumption of pending jobs puts a lost row of a plain project right; a resumption begun during the closed moment runs its pending job, with a locked project in the list.
- **The connection a resumption of pending jobs begins with** (1 test): the resumption is begun between the walk and the swap and has listed the projects (so it has taken its connection) before the pass goes on to the swap; a plain project comes before a locked encrypted one in the list. Red.

## What the runs showed

Every run went through `ao-check`, in the foreground, one test file per run.

| Log name | Command after `--` | Exit | What it printed |
|---|---|---|---|
| `fr896-probe-00-baseline-neighbour` | `pnpm exec vitest run packages/library/src/index/rebuild-concurrent-writes.test.ts` (untouched checkout) | 0 | 1 file passed; 47 tests passed, 0 failed, none skipped |
| `fr896-probe-01-first` | `pnpm exec vitest run packages/library/src/index/rebuild-job-rows.test.ts` (first version, 20 tests) | 1 | 12 failed, 8 passed, none skipped |
| `fr896-probe-02-diag` | the same file with three temporary tests that only printed (see below) | 1 | 12 failed, 11 passed, none skipped (23) |
| `fr896-probe-03-final` | the same file as committed (21 tests) | 1 | 12 failed, 9 passed, none skipped |
| `fr896-probe-04-typecheck` | `pnpm --filter @ao/library typecheck` | 0 | `tsc -p tsconfig.json`, no error |
| `fr896-probe-05-again` | the same file, after the commit | 1 | 12 failed, 9 passed, none skipped |

The twelve failures were the same tests with the same assertions in all four runs of the file. None depends on timing: each write is placed by a seam.

### Each test on today's code

All twelve red tests failed at their first run (`fr896-probe-01-first`). Tests 13 to 20 passed at their first run, the same one. The messages below are those of the committed file (`fr896-probe-03-final`).

| # | Test | Today | Message |
|---|---|---|---|
| 1 | between the walk and the swap > a job run from start to end: the row says what the journal says after the swap | FAILS | `row as the write ended: done; 1 pass(es); mark: none; counts as stale: false: expected undefined to be 'done'` |
| 2 | between the walk and the swap > the end of a job that was running: … | FAILS | `row as the write ended: done; 1 pass(es); mark: none; counts as stale: false: expected 'running' to be 'done'` |
| 3 | between the walk and the swap > a pending job run again: … | FAILS | `row as the write ended: done; 1 pass(es); mark: none; counts as stale: false: expected 'queued' to be 'done'` |
| 4 | between the walk and the swap > a pending job cancelled: … | FAILS | `row as the write ended: cancelled; 1 pass(es); mark: none; counts as stale: false: expected 'queued' to be 'cancelled'` |
| 5 | between the walk and the swap > the first record of a job under an id its caller chose: … | FAILS | `row as the write ended: queued; 1 pass(es); mark: none; counts as stale: false: expected undefined to be 'queued'` |
| 6 | while the index is closed for the swap > a job run from start to end: … | FAILS | `index closed as the write ended; 1 pass(es); mark: none; counts as stale: false: expected undefined to be 'done'` |
| 7 | while the index is closed for the swap > the end of a job that was running: … | FAILS | `index closed as the write ended; 1 pass(es); mark: none; counts as stale: false: expected 'running' to be 'done'` |
| 8 | while the index is closed for the swap > a pending job run again: … | FAILS | `index closed as the write ended; 1 pass(es); mark: none; counts as stale: false: expected 'queued' to be 'done'` |
| 9 | while the index is closed for the swap > a pending job cancelled: … | FAILS | `index closed as the write ended; 1 pass(es); mark: none; counts as stale: false: expected 'queued' to be 'cancelled'` |
| 10 | while the index is closed for the swap > the first record of a job under an id its caller chose: … | FAILS | `index closed as the write ended; 1 pass(es); mark: none; counts as stale: false: expected undefined to be 'queued'` |
| 11 | while the pass walks the folders > a job run from start to end: … | FAILS | `row as the write ended: done; 1 pass(es); mark: none; counts as stale: false: expected undefined to be 'done'` |
| 12 | the connection a resumption of pending jobs begins with > a swap that closes it does not stop the resumption: the pending job still runs | FAILS | `Expected: "resumed"`, `Received: "failed: The database connection is not open"` |
| 13 to 17 | what holds as the code stands > (each of the five writes) while the index is closed for the swap: nothing fails, and the journal has it | passes | |
| 18 | what holds as the code stands > a job of an unlocked encrypted project run between the walk and the swap: the row says what the journal says after the swap | passes | |
| 19 | what holds as the code stands > a job of an unlocked encrypted project run while the index is closed for the swap: … | passes | |
| 20 | what holds as the code stands > after a pass during which a job ran, the next resumption of pending jobs leaves its row as the journal has it | passes | |
| 21 | what holds as the code stands > a resumption of pending jobs begun while the index is closed for the swap runs the pending job, a locked project listed too | passes | |

Every test name begins with `FR-896: a job row written …`, `FR-896: what holds as the code stands` or `FR-896: the connection …`; the full names are in the structured result.

Notes on the history of two tests:

- Test 12 failed in the first run with the message `expected TypeError: The database connection is not… to not be an instance of Error`. I reworded its assertion so that the message is plain; the fault it shows is the same.
- Test 21 was added last, as a guard. It passed at its first run (`fr896-probe-03-final`).

### The temporary run (`fr896-probe-02-diag`)

For one run the file held three extra tests that asserted nothing and printed what they saw. They are not in the committed file. They printed:

- An unlocked encrypted project, a job run between the walk and the swap: `old file: done`, `new file, after the swap: none`, `new file, before the reload: none`, `new file, after the reload: done`.
- A plain project, the same: `old file: done`, `new file: none`, `after the resumption: done`.
- The stack of the failure of test 12: `TypeError: The database connection is not open`, at `Database.prepare`, at `WorkerClient.resumePending (packages/library/src/worker-client.ts:557:31)`.

## What a person would see

**Of the lost rows a person sees nothing: no screen reads them, and the state the app shows for a job (for example a transcription) comes from the job's journal file, which was right in every run. One thing can be noticed, in a narrow coincidence: the library holds a locked encrypted project, a job of the media helper was cut off earlier, and a rebuild of the index puts its new file in place in the short time in which the app goes through the projects to pick such jobs up again (this can happen at a start of the app). Then no interrupted job is started again at that point: an interrupted transcription stays shown as waiting, and a new one for the same recording is refused, until the app is started again or the person cancels it.**

Neither fault touches search results, sources or notes: the rows concerned are the job rows only.

## How it happens (places in the code)

1. The client asks the handle for its connection at each row write: `db()` (`worker-client.ts:1501` to `1504`) gives the handle's connection when it is open, and nothing otherwise. Each of the four writes appends to the journal first and then, in one step with no wait in between, takes the connection and writes the row: `claim` (1537 to 1539), `appendFirst` (1549 to 1551), `transition` (1571 to 1574), `cancelPendingJob` (1610 to 1612).
2. These writes are not counted on the handle and do not wait at the swap's gate. The pass decides whether a write overlapped it from the handle's counts alone (`rebuild.ts:460`), finds none, and deletes the rebuild mark (`:461`).
3. The pass fills the new file's `jobs` table from the journals as the walk read them (`rebuild.ts:617`, written at `:672`). Job rows are never copied from the old file (`rebuild.ts:54` to `61`).
4. No stamp moves. A project's stamp is the newest id in its change log, or the time of its manifest when it is locked (`changes.ts:153` to `169`). An append to a job journal changes neither, so the staleness check stays quiet. This part of the entry is right.
5. At the closed moment `db()` gives nothing, so the row write is skipped. That is why nothing fails there.
6. `refreshJobRows` (`job-journal.ts:581` to `594`) is not a source of loss. It reads a journal and makes the rows match it, as one step with this process's appends. It is what puts a lost row right: the client calls it in `resumePending` (`worker-client.ts:564` and `:658`), and the reload of an unlocked encrypted project calls it (`sink.ts:93`), which every pass runs after its swap (`rebuild.ts:467`).
7. The resumption: `resumePending` takes the connection once (`worker-client.ts:543`) and uses it after waits, in two places. The upgrade of rows from before the journal (`:544`) swallows a failure. The read for a locked project (`:557`) does not: on a connection that a swap has closed meanwhile it throws, and the whole call rejects before any job is run. (The handle opens a new connection after the swap; the one taken at the start stays closed.)
8. In the service this call runs as background work of the kind `worker-resume` (`state.ts:2228` to `2244`). A rejection is only logged, as `work failed` (`state.ts:681`). Nothing calls it again until the helper is attached again (the next start of the app, or a restart of the helper) or, for one project, until that project is unlocked.
9. When passes run in the service: the open that attaches the helper also starts the index check, which runs a pass when the index is stale or marked (`state.ts:1114`, the attach at `:1400`). Later in a session a pass runs after a pending write is closed or resolved (`routes/libraries.ts:609` and `:628`) and when a person asks for "Rebuild library from folder" (`routes/libraries.ts:656` to `669`). So a job of the helper can be at work during a pass at any time, not only at the start.

### How long a wrong row lasts

- In an unlocked encrypted project: no time worth naming. The reload after the swap puts it right (tests 18 and 19, and the temporary run).
- In a plain project: until the next resumption of pending jobs (test 20), the next pass, or the job's next recorded step, since each step writes the whole row again.

## How sure I am, and what is not verified

- **The lost rows: sure.** The runs are placed by seams and gave the same eleven failures four times. Each test checks its placement and checks the journal before the row.
- **Skipped, not failed, at the closed moment: sure for a write begun in the closed moment** (run). For a write begun earlier whose row step falls into the closed moment it follows from point 1 above (connection taken and used in one step); that case was read, not run.
- **The failed resumption: sure that it happens as placed** (four runs, the stack names line 557). How often the coincidence occurs in real use was not measured. I expect it to be rare: the swap is one instant and has to fall inside one short loop. It needs a locked encrypted project in the library, and it only matters when a job is waiting to be picked up.
- **"A person sees nothing of the rows" rests on reading, not on a run of the app.** I searched the product code of the apps and packages for SQL on the `jobs` table. Its only readers are `worker-client.ts:557`, `syncJobRows` (`job-journal.ts:619`) and the upgrade of old rows (`job-journal.ts:681`). The list read at `:557` is part of what `resumePending` returns, and both product callers drop what it returns (`state.ts:2236`, `worker-client.ts:480`).
- **What a person sees after a failed resumption was read, not run.** The state shown for a source's transcription is the one the service holds, else the journal's newest record (`apps/library-service/src/routes/transcription.ts:30` to `35`). A pending record that nothing runs is given as queued and waiting (`apps/library-service/src/transcriptions.ts:75` to `84`). A new transcription of the same source is refused while one is pending (`routes/transcription.ts:62` to `64`). The person can cancel the pending one (`routes/transcription.ts:85` to `108`). Other kinds of job were not examined. One example: an interrupted capture is normally recorded as failed by the resumption (`worker-client.ts:574` to `586`), which a failed resumption does not reach.
- **No run was made at the level of the service.** The brief's seams are the library's. The log line and the route's answers are from reading.
- **Read only, beside the claim:** after any pass, a locked project has no job rows in the new file at all, by design (`rebuild.ts:54` to `61`; the one exception is rows from before the journal that still wait for their upgrade). So the read at `:557` finds nothing for it after a rebuild, whatever is decided here.
- **A limit of the closed-moment tests:** their signal that a write is waiting assumes a repair would make the client wait at the handle's gate (`withLiveDb`). A repair that waits by other means would need that signal adjusted.

## The smallest repair I would expect

For the lost rows I would expect the smallest repair in the rebuild, not in the worker client: right after the swap, where a pass already reloads each unlocked encrypted project and so makes its job rows match its journal again, make the job rows of every other project with a readable journal match its journal too. Tests 18 and 19 show that this step is enough where it already runs. The step that makes rows match a journal already runs as one unit with the client's appends to that journal, so a row written a moment later is not overwritten by an older reading. It would cover both the write during the pass and the write skipped at the closed moment, turn the eleven red row tests green, and leave `worker-client.ts` alone. The other way, in the manner of FR-893's repair, is to send the client's four row writes through the handle's counted and gated path; that changes `worker-client.ts` (full process by the entry's own rule) and makes a job step during a pass a reason for another pass, with FR-898's limit of passes behind it, so I would not expect it to be the smaller one. The failed resumption needs its own small change, and that one is in `worker-client.ts`: the read for a locked project, and the upgrade of old rows before it, should use the connection that is live at that moment and not the one taken at the start.

## For the coordinator to decide

1. **The rows: repair or accept.** The table is a cache whose only reader hands its result to nobody. If the fault is accepted, tests 1 to 11 must be dropped or rewritten as a statement of what is accepted before this file can join the working branch; they are red on purpose.
2. **The failed resumption: keep it under FR-896 or list it on its own.** It has the same cause (the client uses the index outside the sink) but it is not in the entry, and it is the only part a person can notice. Its repair touches `worker-client.ts`.
3. **The wording of the entry.** Three corrections follow from the runs: a write at the closed moment is skipped, not failed; the window opens when the walk reads the job journal, not when the walk ends; `refreshJobRows` is the step that puts rows right, not one that loses them.
4. **Whether a run at the level of the service is wanted** for what a person sees. It was outside this brief.

## What I could not do

Nothing was blocked. No command was refused. Nothing outside the one new test file seemed to need a change.

## Logs

All in `session logs: `:

- `fr896-probe-00-baseline-neighbour.log`
- `fr896-probe-01-first.log`
- `fr896-probe-02-diag.log`
- `fr896-probe-03-final.log`
- `fr896-probe-04-typecheck.log`
- `fr896-probe-05-again.log`
