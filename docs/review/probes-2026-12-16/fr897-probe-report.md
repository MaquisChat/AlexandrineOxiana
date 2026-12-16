# fr897-probe — FR-897: a write through the index sink hides a change made outside the app

16 December 2026 UTC. Checkout `the probe checkout`, branch `wip/fr897-probe`, on base `e8beedbf`. Tests only: no product code, no existing test and no configuration was changed. Two commits, `12b363b6` and `d95535c2` (head). Nothing was pushed. No command was refused.

## In short

- **FR-897 is shown by a run.** Five of the six probe tests fail on today's code, each at the assertion that states the correct behaviour. The sixth passes and marks where the fault ends.
- It shows on both ways of opening a library: as the service opens it, after its staleness check at the open has run, and as the command-line tool opens it, which makes no staleness check at all.
- With the stamp refresh held back after the outside change (a temporary change to the test file's own helpers, not committed) all six tests pass. So the five failures come from the stamp refresh alone, and a repair can turn them green.
- Everything ran at the library level (`packages/library`). The service process, the desktop app and the `ao` program were not run. What a person would see is derived from the runs and from reading the code.
- Three neighbouring points came up (section 8). The heaviest: when the index file is gone, one writing command of the command-line tool makes a nearly empty index count as current.

## 1. What the list entry claims

FR-897 (review list line 1083), "A change made to a project's files outside the app can be hidden by a later stamp refresh"; found 9 December 2026 by FR-893's design proposal (decision 6); read from the code, older than FR-893, open:

- The sink's `stamp()` records a project's current stamp after each of its own writes, without knowing that the index was current before that write.
- So if a project's files changed without the sink (an edit outside the app, a restored folder), the next sink write in that project makes the index look current although it never saw that change.
- FR-893's mend covers the app's own writes during a rebuild, not this. "Not shown by a run. To examine; a remedy would be a stamp that only moves forward from the value it expects."

The code in question (the checkout's product code is the base's, `e8beedbf`):

- A project's stamp is the newest change id in its change log, or the manifest's time for a locked encrypted project (`packages/library/src/index/changes.ts:165-172`). The index counts as current when no "needs rebuild" mark is set and the stamps it has recorded equal the stamps read from the files (`isIndexStale`, `packages/library/src/index/rebuild.ts:684-690`).
- After each of its writes the sink calls `stamp()` (`packages/library/src/index/sink.ts:175-182`; called at lines 218, 229, 235, 247 and 272). For a project it knows, `recordProjectStamp` (lines 114-131) reads the project's stamp as it is at that moment and writes it over the recorded one (lines 115, 120-121). Nothing compares the recorded stamp with what the project's stamp was before the write.
- For a write the sink cannot place in a project, `stamp()` reads every project's stamp and records them all (lines 178-181). When no stamps are recorded yet, `recordProjectStamp` does the same (lines 124-130).
- The service holds the stamps back from the open until its staleness check has run (M6: `apps/library-service/src/state.ts:1044`, `:1059`, released at `:1144`). That check is made once, at the open (`:1114`). Every other rebuild the service starts is a forced one (`apps/library-service/src/routes/libraries.ts:609`, `:628`, `:662`). The library's reconnect step makes the check too (`packages/library/src/reconnect.ts:907-911`). I found no other caller outside tests.
- The command-line tool opens the index as it is and makes a sink with no hold and no staleness check (`apps/cli/src/session.ts:104`, `:108`). Only `ao rebuild-index` rebuilds (`apps/cli/src/commands/maintenance.ts:11-16`).

## 2. What I built

One new file beside the code, in the style of `rebuild-interrupted.test.ts` (the same imports, helpers of the same names and kind, `repoOver` and `track`, and the same way of making an outside change):

`packages/library/src/index/fr897-outside-change.test.ts` (208 lines; the only file in `git diff e8beedbf..HEAD --stat`).

All data is invented: one unencrypted project "P" with three sources titled "Harbour ledger", "Salt marsh survey" and "Tide tables".

How the tests are arranged:

- **Before each test:** a new library in a temporary folder, one project, three sources written through a sink. The index is current.
- **The outside change** (`madeElsewhere`): a second repository over the same library, opened with no index, creates a source titled "Made elsewhere". This is how the neighbouring tests C1 and M6 make one (`rebuild-interrupted.test.ts:208`, `:225`). The change is complete and well formed (files, change-log line, audit line). Only the index is not told.
- **The ordinary write** (`edit`): the publisher of the first source is changed through the repository whose sink feeds the index.
- **The question** (`seen`): does the index count as needing a rebuild (`isIndexStale`), and does a search for "elsewhere" find the source. The fault is the pair "counts as current, does not hold the change".
- **Two ways of opening**, each a small helper that copies what the product does and names the file it copies:
  - `openAsTheApp`: `openIndexChecked`, a sink whose stamps are held until the staleness check has run, then `rebuildIndexIfNeeded` (as `apps/library-service/src/state.ts:1044-1059`, `:1114`, `:1139-1145`).
  - `openAsTheCommandLine`: `new IndexHandle`, a sink with no hold, no check (as `apps/cli/src/session.ts:104-108`).

The six tests (describe: "FR-897: a change made outside the app is not hidden by a later write through the sink"):

| # | Test | What happens | Correct behaviour asserted |
|---|---|---|---|
| 1 | "the app has made its staleness check: an edit in the same project does not make the index count as current while it does not hold the change" | Open as the app: check done, index current. Outside change. Checked first: the index now counts as stale. Then one edit in the project through the app. | Not the pair "current, change not held". |
| 2 | "the next open of the library finds the change, whatever the app wrote in that project meanwhile" | As test 1, then the index is closed and the library is opened as the app again. | Search finds the outside source, and the project lists four sources. |
| 3 | "the command-line tool makes no staleness check: one write of it in that project does not hide the change from the app's next open" | Outside change with nothing open. Open as the tool (checked first: stale, change not held), one edit, close. Open as the app. | Search finds the outside source. |
| 4 | "a write the sink cannot place in a project refreshes every project's stamp: it does not hide the change either" | Open as the app. Outside change (checked first: stale). The sink is asked to remove a source it has no row for. | Not the pair "current, change not held". |
| 5 | "a project folder put back from an earlier copy: a later write does not keep a source listed whose files are gone" | The project folder is copied. A fourth source "Added later" is created and indexed. The folder is replaced by the copy (checked first: stale, "Added later" still found). Open as the tool, one edit, close. Open as the app. | Search no longer finds "Added later". |
| 6 | "a write in another project leaves the change to be found" | Open as the app, make a second project "Q". Outside change in "P". The app creates a source in "Q". Then the library is opened as the app again. | Not the pair; and the next open finds the outside source. |

Choices to know about:

- Tests 1, 2, 4 and 6 keep the app's repository open across the outside change, as a running app does. Its memory then does not hold the outside source. This is deliberate. A repair that took "the stamp I expect" from the repository's memory would leave tests 1 and 2 red: the value has to come from the files.
- Test 4 calls the sink directly (`removeSource("unknown-id")`), as `rebuild-concurrent-writes.test.ts:105` and `:118` do. That reaches the branch that refreshes every project's stamp (`sink.ts:178-181`) without the test having to know which governed change leads there.
- Test 6 is a guard, not a demonstration. A write in another project does not refresh this project's stamp, so the next open's check rebuilds and finds the change.
- Tests 1, 4 and 6 assert "not the pair (current, change not held)". Either kind of repair passes: one that keeps the index counting as stale, and one that indexes the change at once. This is the brief's "still marked as needing a rebuild, or the change is found by search".

## 3. What the runs showed

All runs went through `ao-check`, one at a time, in the foreground, one test file per run.

| # | Log | Command | Result |
|---|---|---|---|
| 01 | `session logs: fr897-probe-01-red.log` | `pnpm exec vitest run packages/library/src/index/fr897-outside-change.test.ts` (first content) | exit 1; 5 failed, 1 passed, 0 skipped |
| 02 | `session logs: fr897-probe-02-red.log` | same file, with one more precondition in test 4 and one comment (content of commit `12b363b6`) | exit 1; 5 failed, 1 passed, 0 skipped |
| 03 | `session logs: fr897-probe-03-typecheck.log` | `pnpm --filter @ao/library typecheck` | exit 0 |
| 04 | `session logs: fr897-probe-04-throwaway.log` | same test file plus five temporary checks X1 to X5 (not committed; section 8) | exit 1; 11 tests: 7 failed (the five committed ones, and X4 and X5, whose assertion was there only to print a value), 4 passed (test 6, X1, X2, X3) |
| 05 | `session logs: fr897-probe-05-red.log` | same test file, final content (committed half a minute later as `d95535c2`) | exit 1; 5 failed, 1 passed, 0 skipped |
| 06 | `session logs: fr897-probe-06-typecheck.log` | `pnpm --filter @ao/library typecheck`, final content | exit 0 |
| 07 | `session logs: fr897-probe-07-simulated-repair.log` | same test file, temporarily altered (not committed) so that the sinks leave the stamps alone after the outside change | exit 0; 6 passed, 0 failed, 0 skipped |
| 08 | `session logs: fr897-probe-08-red-final.log` | same test file, working tree equal to the head `d95535c2` | exit 1; 5 failed, 1 passed, 0 skipped |
| 09 | `session logs: fr897-probe-09-typecheck-final.log` | `pnpm --filter @ao/library typecheck`, working tree equal to the head | exit 0 |

**Tests 1 to 5 failed first and still fail. That is intended.** Test 6 passed from its first run: it did not fail first, it is a guard. The failures are the same in all five runs that contain the committed tests (logs 01, 02, 04, 05, 08). Messages and line numbers as in log 08:

1. Test 1, line 148: `AssertionError: expected { stale: false, found: false } to not deeply equal { stale: false, found: false }`. After one edit through the app the index counts as current and does not hold the outside source. Two lines earlier, before the edit, the same question had answered `{ stale: true, found: false }`.
2. Test 2, line 157: `AssertionError: expected +0 to be 1 // Object.is equality`. After the next open a search for the outside source finds nothing: the open's check said "current" and made no rebuild. (The assertion on line 158, four sources listed, was not reached.)
3. Test 3, line 168: `AssertionError: expected +0 to be 1 // Object.is equality`. The same after one edit made the tool's way: the app's next open does not rebuild.
4. Test 4, line 176: `AssertionError: expected { stale: false, found: false } to not deeply equal { stale: false, found: false }`. The refresh of every project's stamp hides the change too.
5. Test 5, line 194: `AssertionError: expected 1 to be +0 // Object.is equality`. "Added later", whose files are gone, is still found after the app's next open.
6. Test 6: passed.

Every precondition in the failing tests passed. Each test failed only where it states the correct behaviour.

**The stand-in for a repair (log 07).** To see whether the five failures come from the stamp refresh alone, and whether the tests can turn green at all, I changed the test file's own helpers for one run (not committed; the change is in appendix A). A flag is set when the test changes the files outside the sink. From then on both helpers' sinks leave the stamps alone, through the sink's existing `holdStamps` option. No product code was touched. Result: 6 passed, 0 failed, 0 skipped. With no stamp refresh after the outside change, the app's next open finds the index stale, rebuilds, finds the outside source (tests 2 and 3), lists four sources (test 2) and drops the source whose files are gone (test 5). This stand-in is not a repair, because the product cannot know when an outside change happened. It shows only that the tests measure the stamp refresh and nothing else.

## 4. What a person would see

**A source that came into a project's folder without the app's index being told (the folder was brought over or put back from a copy, or another program wrote into it) stays out of that project's list and out of search, although its files are in the folder, if anything else in that project is changed before the app next checks the folder at an open: by the app itself when it was open at the time, or by one `ao` command. From then on opening the library again does not bring it back and nothing says the list is incomplete; only "Rebuild library from folder" (or `ao rebuild-index`) puts it right. When a project folder was put back from an older copy the reverse shows: a source whose files are gone stays in the list.**

This follows from the runs at the library level and from two readings of the code: the project's list and its search are answered from the index (`apps/library-service/src/routes/sources.ts:185-206`), and the service makes its staleness check only at the open. The screens themselves were not run. In the put-back case the repository does report, at its open, that the audit log changed outside the app (section 8, X4); that warning is about the audit log and says nothing about the list.

The routes to it:

1. **The command-line tool** (tests 3 and 5). The library is not open in the app. The folder changes outside the app. Before the app is next opened, one `ao` command writes in that project. The app's next open then takes the index as current. Without that command the app's open would have rebuilt. The commands that open a library for writing are `import`, `capture`, `capture-profile`, `transcribe`, `recheck`, `export`, `zotero sync` and `project create` (`apps/cli/src/commands/common.ts:54`). I did not check one by one which of them make a sink write in an existing project; one that adds or changes a source does.
2. **The running app** (tests 1 and 2). The app is open and its check at the open is done. The folder changes outside the app. The person goes on working in that project. From the first change on, the index counts as current, and the next open makes no rebuild. Without that change the next open would have rebuilt.
3. **Every project at once** (test 4). A sink write that cannot be placed in a project refreshes all projects' stamps, so one such write hides outside changes in every project. From the code, a removal of a source the index has no row for goes this way (`sink.ts:229`), and so does any write whose project record the sink cannot read (`sink.ts:177-181`). Which actions of a person lead there I did not trace.

What limits it: a write in another project does not hide the change (test 6), and an outside change that no later write in the same project follows is found at the next open, which rebuilds.

## 5. How sure I am, and what remains unverified

Sure, because a run showed it, the same way in five runs:

- After an outside change that the staleness check sees, one sink write in the same project makes `isIndexStale` answer "current" while the index does not hold the change, and the next open made the service's way does not rebuild. This holds on the service's way of opening (after its check) and on the tool's way.
- The refresh of every project's stamp does the same to a project the write did not concern.
- A write in another project does not.
- Holding the stamp refresh back after the outside change removes all five failures (one run).

Read from the code, not run:

- That the service and the tool open the index as the two helpers do (the lines are in section 1). If either differs in a way I missed, the matching tests model it wrongly.
- That the project's list and search come from the index, and that this route tells the person nothing when a source is in the files and not in the index. The route adds a notice only while a rebuild runs or the index cannot be written (`routes/sources.ts:201-204`).
- That the service makes no staleness check after the open.
- That the tool, stopped between a change's commit and its index write, leaves the same state as an outside change: in the files, not in the index (`packages/library/src/repo/mutate.ts:672-682`: the files are committed first, the index is written after). The tool's next write in that project would then hide it in the same way.
- That link capture's duplicate check does not trust the stamp alone: it also asks that every source the repository knows has a row in the index (`packages/library/src/capture/link-capture.ts:266-305`). So that check is not misled once the repository has read the files again. I examined no other reader of the index.

Not verified at all:

- The service process, the desktop app and the `ao` program were not run. No screen was looked at. Counts shown elsewhere in the app, which may come from the files and not from the index, were not compared with the list.
- Which real events make an outside change that the staleness check can see. The stand-in is a second repository's complete change. A file edited by hand leaves the change log alone, so the check does not see it at all, with or without a later write (see also X3 in section 8). The app's own restore feeds the index itself (`packages/library/src/repo/restore.ts:890-896`) and is not this case; I did not examine it.
- A project folder put back while the app is open. Test 5 puts it back with nothing open and uses the tool's way of opening, so a repository that has just read the files.
- Encrypted projects (an unlock loads their content from the files and then refreshes the stamp, `sink.ts:268-274`) and locked ones (their stamp is the manifest's time).
- More than one device, synced folders, and file systems other than the Linux one the runs used.

## 6. The smallest repair I would expect

I would expect the repair in the sink's stamp step and in what a governed change hands to it: just before a governed change appends its own lines to a project's change log, the project's stamp is read from the files (not taken from the repository's memory), and after the change the sink moves that project's recorded stamp forward only if the recorded one equals that earlier value; otherwise it leaves the record as it is, so that the index goes on counting as stale and the next staleness check rebuilds. This is the list entry's own remedy, "a stamp that only moves forward from the value it expects". The two places that refresh every project's stamp at once (the branch for a write the sink cannot place in a project, `sink.ts:178-181`, and the first-time branch, `sink.ts:124-130`) would follow the same rule for each project, or stop moving the projects they cannot vouch for. That is library code: `packages/library/src/index/sink.ts`, the sink's interface (`packages/library/src/repo/state.ts:29`), the governed change (`packages/library/src/repo/mutate.ts`) and the few direct calls of the sink (`packages/library/src/repo/projects.ts:204`, `:325`; `packages/library/src/repo/restore.ts:890-896`), so the full process applies. It needs no change to the index's tables and no new words on a screen. With such a repair the command-line tool needs no check of its own for this fault, because its sink would leave the stamp alone and the app's next open would rebuild. Whether the running service should start a rebuild at once when the sink finds the mismatch, and not wait for the next open, is a choice for the design; the tests accept both. The existing test `packages/library/src/index/index.test.ts:469` ("keeps the index (and its freshness) current across mutations") stops a repair that simply never records a stamp.

## 7. Notes on the tests for whoever repairs

- **Tests 3 and 5 copy the tool's way of opening** into the helper `openAsTheCommandLine`; they do not call `apps/cli`. If the repair changes how the tool opens the index (`apps/cli/src/session.ts:104-108`), the helper has to follow, or the tests go on testing the old way. A repair in the sink needs no change to the helper.
- **Tests 1 and 2 leave the project's audit chain forked in the test data.** The app's repository, whose memory is older, writes after another repository wrote in the same project. The repository's next open then reports one integrity warning of kind `chain-broken` (seen in the temporary check X5, log 04). The tests assert on the index only, and log 07 shows that the rebuild still lists all four sources. If a repair made a governed change refuse to write when the files had moved under it (a different and larger change), tests 1 and 2 would fail at the edit and would need rewriting. Tests 3 and 5 show the same hiding without a forked chain.
- **Test 4** passes unchanged if the repair removes the refresh of every project's stamp or makes it follow the rule per project.
- The tests use no timers and no waits. The six take under two seconds together.

## 8. Noticed beside the entry

None of this is FR-897, and none of it is committed. Each point was shown by a temporary check in my own test file (log 04; the text is in appendix B), written as an assertion of today's outcome, so a pass confirms the reading. I searched the review list for the words "stamp", `indexErrors`, `openIndexChecked`, `IndexHandle`, `session.ts`, `newestProjectChangeId` and "command-line" together with "index", and found no entry for any of the three. I did not read the whole list.

- **X2 — the index file gone, then one write by the command-line tool: a nearly empty index counts as current.** Passed as written, so this is today's outcome. With `library.sqlite` removed, the tool's way of opening starts a new, empty index and does not mark it. The mark is set by `openIndexChecked` (`rebuild.ts:758`), which the tool does not use (`apps/cli/src/session.ts:104`). The first write finds no stamps recorded and records every project's current stamp (`sink.ts:124-130`). After one edit `isIndexStale` answers "current" and the project lists 1 of its 3 sources; `openIndexChecked` then reports no need to rebuild; the app's next open lists 1 of 3. What a person would see: after the index file was lost (a library copied or restored without it, for example) and one `ao` command that writes, the app shows only what that command touched, with no notice. From the code this holds for every project of the library, since the first-time branch records all projects' stamps. Had the app been opened first, it would have rebuilt. A repair that also changes the first-time branch could cover this; so could the tool opening the index through `openIndexChecked`. Neither was tried.
- **X1 — an own change whose index write failed is hidden by the next write in that project.** Passed as written. A source is created while the sink's `indexSource` is made to fail once (a spy in the test). The change is committed, the repository keeps one entry in `indexErrors` (`mutate.ts:676-682`), and the index counts as stale and does not hold the source. After the next edit in that project the index counts as current and still does not hold it; the next open does not find it either. Outside tests, the only reader of `indexErrors` in the service and the tool is `apps/library-service/src/state.ts:2018`, for what Find and acquire thinks of the index, and that count lives in memory only. So after such a failure the source stays out of the list until a rebuild is asked for. The repair of section 6 would cover it: the recorded stamp would no longer equal the expected one.
- **X3 — the staleness check sees only a new newest id in the newest month's change-log file.** Passed as written. A line whose id sorts before the newest one, added to the newest month's file, is not seen. A brand-new id in an older month's file is not seen. As a control, a brand-new id added to the newest month's file is seen. The cause is in `changes.ts:100-149`: the month files are read newest first (line 111) and the first file that holds any id answers (line 146). When this can happen in use (a second device whose clock is behind, a change dated into an earlier month) I did not examine. It matters for the repair's design: a stamp that only moves forward from the value it expects inherits these blind spots.
- **X4 and X5 — what the repository says in the tests' own situations.** After a project folder is put back from an earlier copy (test 5's situation), the repository's open reports one integrity warning of kind `truncated`. After the app's repository wrote following another repository's change (tests 1 and 2), the next open reports one of kind `chain-broken`, and `indexErrors` is empty. Both kinds are findings about the audit log, and both end with the words "the audit log changed outside the app" (`packages/library/src/repo/audit-store.ts:264`, `:275`). So the put-back case is not wholly silent: the repository notices that the folder went back. What a screen makes of that warning I did not examine, and the warning says nothing about the list.

## 9. For the coordinator to decide

1. FR-897's repair is the owner's choice. The list entry can now say "shown by a run" in place of "read from the code".
2. Whether X2, X1 and X3 become list entries of their own. X2 seems the one to list first.
3. Whether the refresh of every project's stamp (test 4) belongs to FR-897's acceptance or is listed apart.
4. The branch `wip/fr897-probe` carries five tests that fail by intention. It must not be joined to a line whose checks have to pass before the repair is there.

## 10. Housekeeping

- **Commits** on `wip/fr897-probe`, both with the two trailer lines: `12b363b6` (`12b363b61b539e56be8f37068bda4e4734266dc1`) "test(library): show a sink write hiding a change made outside the app", and `d95535c2` (`d95535c2fbdc84c353b1fd64e68be67e9908cea1`) "test(library): say why the app's repository stays open across the outside change" (one comment line in test 1).
- **Files changed:** `packages/library/src/index/fr897-outside-change.test.ts`, new. Nothing else in any checkout. This report is the only file I wrote in the project records.
- **Temporary changes to my own test file, twice, both undone:** the checks X1 to X5 for log 04, and the stand-in for a repair for log 07. Each time the file was put back from a copy and the working tree was confirmed equal to the head (`git diff --quiet`, empty `git status --short`). Logs 08 and 09 ran after the second restore, on the committed content. The working tree is clean.
- **Scratch files** (mine, outside every checkout): `session scratch: throwaway-block.ts.txt`, `session scratch: simulated-repair.diff`, `session scratch: fr897-outside-change.test.ts.keep` and `session scratch: fr897-outside-change.test.ts.keep2` (copies of the test file at `12b363b6` and at `d95535c2`). Their content that matters is in the appendices.
- No network use, no new dependency, no change to configuration, no new words on a screen. No push, stash, branch switch, rebase, reset or amend. No refusals.

## Appendix A — the temporary stand-in for a repair (log 07; not committed)

```diff
@@ -38,6 +38,8 @@ let folder: string;
 /** A source the app made: the one an ordinary edit changes. */
 let first: string;
 const handles: IndexHandle[] = [];
+/** THROW-AWAY (never committed): set when the test changes the files outside the sink; from then on the sinks leave the stamps alone. */
+let outside = false;
 
 function deps(): Deps {
   return {
@@ -84,7 +86,7 @@ async function openAsTheApp(): Promise<{ h: IndexHandle; sink: Sink; repo: Repo
   const c = await openIndexChecked(lib.root);
   const h = track(c.handle);
   let held = true;
-  const sink = createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => held });
+  const sink = createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => held || outside });
   const repo = await repoOver(sink);
   await rebuildIndexIfNeeded(h, ring, lib, { force: c.needsRebuild !== undefined, onChecked: () => { held = false; } });
   return { h, sink, repo };
@@ -93,12 +95,15 @@ async function openAsTheApp(): Promise<{ h: IndexHandle; sink: Sink; repo: Repo
 /** As the command-line tool opens one (apps/cli/src/session.ts): the index as it is, no hold and no staleness check. */
 async function openAsTheCommandLine(): Promise<{ h: IndexHandle; sink: Sink; repo: Repo }> {
   const h = track(new IndexHandle(lib.root));
-  const sink = createIndexSink(h, { root: lib.root, keyRing: ring });
+  const sink = createIndexSink(h, { root: lib.root, keyRing: ring }, { holdStamps: () => outside });
   return { h, sink, repo: await repoOver(sink) };
 }
 
 /** The change made outside the app: a source made in the project by something that feeds no index. */
-const madeElsewhere = async () => (await repoOver()).createSource(pid, draft("Made elsewhere"), files(), { provenance: prov() });
+const madeElsewhere = async () => {
+  outside = true;
+  return (await repoOver()).createSource(pid, draft("Made elsewhere"), files(), { provenance: prov() });
+};
 /** One ordinary edit in the project. */
 const edit = (repo: Repo) => repo.updateSource(pid, first, { publisher: "Port" });
@@ -107,6 +112,7 @@ const seen = async (h: IndexHandle) => ({ stale: await isIndexStale(lib.root, h.
 const HIDDEN = { stale: false, found: false };
 
 beforeEach(async () => {
+  outside = false;
   tmp = await mkdtemp(join(tmpdir(), "ao-fr897-"));
   ring = new KeyRing();
   lib = await createLibrary(join(tmp, "Lib"), "Lib", deps());
@@ -185,6 +191,7 @@ describe("FR-897: a change made outside the app is not hidden by a later write t
     // Put back outside the app: "Added later" is no longer in the files.
     await rm(folder, { recursive: true, force: true });
     await cp(copy, folder, { recursive: true });
+    outside = true;
     const tool = await openAsTheCommandLine();
     expect(await isIndexStale(lib.root, tool.h.db, ring)).toBe(true);
     expect(search(tool.h.db, { text: "later" }).total).toBe(1);
```

## Appendix B — the temporary checks X1 to X5 (log 04; not committed)

Appended to the test file for one run. Beside the file's own imports they needed `vi` from vitest, `appendFile` and `readdir` from `node:fs/promises`, and `newId` from `@ao/core`. X1 to X3 assert today's outcome, so a pass confirms the reading. X4 and X5 assert a value that cannot match, only to print what the repository reports: X4 printed `[ 'truncated' ]`, X5 printed `[ 'chain-broken' ]`.

```ts
describe("THROW-AWAY: neighbouring points of FR-897 (today's outcomes)", () => {
  it("X1: an own change whose index write failed is hidden by the next write in that project", async () => {
    const app = await openAsTheApp();
    vi.spyOn(app.sink, "indexSource").mockImplementationOnce(() => Promise.reject(new Error("index write failed")));
    await app.repo.createSource(pid, draft("Written unseen"), files(), { provenance: prov() });
    expect(app.repo.indexErrors).toHaveLength(1);
    expect({ stale: await isIndexStale(lib.root, app.h.db, ring), found: search(app.h.db, { text: "unseen" }).total }).toEqual({ stale: true, found: 0 });
    await edit(app.repo);
    expect({ stale: await isIndexStale(lib.root, app.h.db, ring), found: search(app.h.db, { text: "unseen" }).total }).toEqual({ stale: false, found: 0 });
    app.h.close();
    const again = await openAsTheApp();
    expect(search(again.h.db, { text: "unseen" }).total).toBe(0);
  });

  it("X2: the index file gone, then one write of the command-line tool: the app's next open takes the nearly empty index as current", async () => {
    for (const s of ["", "-wal", "-shm"]) await rm(join(lib.root, `library.sqlite${s}`), { force: true });
    const tool = await openAsTheCommandLine();
    expect(search(tool.h.db, { projectId: pid }).total).toBe(0);
    await edit(tool.repo);
    expect({ stale: await isIndexStale(lib.root, tool.h.db, ring), listed: search(tool.h.db, { projectId: pid }).total }).toEqual({ stale: false, listed: 1 });
    tool.h.close();
    const c = await openIndexChecked(lib.root);
    track(c.handle);
    expect(c.needsRebuild).toBeUndefined();
    c.handle.close();
    const app = await openAsTheApp();
    expect(search(app.h.db, { projectId: pid }).total).toBe(1);
  });

  it("X3: the staleness check sees only a new newest id in the newest month's log", async () => {
    const h = track(new IndexHandle(lib.root));
    expect(await isIndexStale(lib.root, h.db, ring)).toBe(false);
    const dir = join(folder, "changes");
    const logs = (await readdir(dir)).sort();
    expect(logs).toEqual(["2026-11.jsonl"]);
    const line = (id: string) => `${JSON.stringify({ id, at: NOW, author: "x", device: "d", projectId: pid, entity: { type: "source", id: newId() }, op: "delete" })}\n`;
    // (a) a line whose id sorts before the newest one already there
    await appendFile(join(dir, "2026-11.jsonl"), line("00000000-0000-7000-8000-000000000000"));
    expect(await isIndexStale(lib.root, h.db, ring)).toBe(false);
    // (b) a brand-new id, in an older month's file
    await writeFile(join(dir, "2026-10.jsonl"), line(newId()));
    expect(await isIndexStale(lib.root, h.db, ring)).toBe(false);
    // control: a brand-new id in the newest month's file is seen
    await appendFile(join(dir, "2026-11.jsonl"), line(newId()));
    expect(await isIndexStale(lib.root, h.db, ring)).toBe(true);
  });
});

describe("THROW-AWAY: what the repository says after the folder is put back (kinds only)", () => {
  it("X4: integrity warnings at the open after a project folder was put back from an earlier copy", async () => {
    const copy = join(tmp, "copy-of-P");
    await cp(folder, copy, { recursive: true });
    const before = await openAsTheCommandLine();
    await before.repo.createSource(pid, draft("Added later"), files(), { provenance: prov() });
    before.h.close();
    await rm(folder, { recursive: true, force: true });
    await cp(copy, folder, { recursive: true });
    const tool = await openAsTheCommandLine();
    expect(tool.repo.integrityWarnings.map((w) => w.kind)).toEqual(["THROW-AWAY: print the kinds"]);
  });

  it("X5: integrity warnings at the next open after the app wrote following another writer's change", async () => {
    const app = await openAsTheApp();
    await madeElsewhere();
    await edit(app.repo);
    expect(app.repo.indexErrors).toEqual([]);
    app.h.close();
    const again = await openAsTheApp();
    expect(again.repo.integrityWarnings.map((w) => w.kind)).toEqual(["THROW-AWAY: print the kinds"]);
  });
});
```
