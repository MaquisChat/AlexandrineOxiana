# Brief x1 — FR-088: the fetch of the pinned test files has no retry

Chain A, step x1. Worktree `/home/user/wt/n-a`, branch `wip/fr088-fetch-retry`, start `315f7fb70` (clean at the
time of writing: no uncommitted work, no commit after the start). All line numbers below were read in that worktree
at `315f7fb70`. The scout's paths name `/home/user/wt/rv9660`; the lines are the same, work in `n-a` only.

Records (read only): `/home/user/wt/work/docs/review/final-review/final-review-list.md` lines 215-217 (FR-088 and
its two "Not touched" notes), `:3739-3743` (FR-1311), `:3765-3769` (FR-1316);
`/home/user/wt/work/docs/handoff/LEDGER.md:6652` (R1186 chain C) and `:6674` (R1187 chain E);
`/home/user/wt/work/docs/review/open-decisions-2026-12-25.md:1597` (G26 (5)) and `:1637` (G27 (13)).

## 1. What is wrong, and who meets it

Developers only; nothing a person using the app meets. No screen, no sentence of the app.

`scripts/fetch-fixtures.mjs` fetches five pinned files (`FIXTURES`, `:18-53`) from three outside sites.
`fetchOne` (`:65-99`) makes exactly one request for a file that is neither in the worktree's folder nor in the
second copy: `get(f.url, { signal: AbortSignal.timeout(60_000) })` at `:88`. There is no loop. One failure of
any kind ends that file:

- a thrown request (`:89-91`) gives `SKIP <name>: download failed (offline?): <code or message>`;
- an answer that is not ok (`:92`) gives `SKIP <name>: HTTP <status>`;
- wrong bytes (`:95`) give `SKIP <name>: sha256 mismatch (got <hash>); file not saved`.

The main block (`:101-111`) counts the SKIP lines and ends with exit 1 when `CI` is `true` (`:110`), exit 0
otherwise. So on GitHub one reset connection, one 503 or one cut-off body ends the job at the step "Pinned test
fixtures" (`.github/workflows/ci.yml:72-73`, `:359-360`; `.github/workflows/desktop-macos.yml:278-280`) before
any test, whenever the restored folder is not whole (first run, a removed cache entry, a new pin). Locally the
tests that need the file skip.

Confirmed open by reading the whole script: no `setTimeout`, no loop, no second request anywhere.

## 2. Two things the scout's finding did not say (the code decides)

**(a) The Mac step has a limit of 5 minutes** (`desktop-macos.yml:279`, `timeout-minutes: 5`; the workflow test
holds it, `scripts/fetch-fixtures.test.mjs:96,99`). Today the worst case is 5 files x 60 s = 300 s, already at
the limit. "3 tries" with a fresh 60 s each would make it 15 minutes: a site that hangs (the outage of
FR-1311) would then have the step killed by GitHub in the middle, with no SKIP line for the file in hand,
instead of ending by itself. So the repair must not lengthen the time a file may take. Do it with **one 60 s
clock for all tries of one file**: create the `AbortSignal.timeout` once per file, pass the same signal to every
try, and begin no new try once it has fired. A request that hangs for the whole 60 s is then tried once, exactly
as today. The only overrun is a pause that was already running when the clock fired (at most 2 s per file with
the numbers below). The scout's count "five existing tests ... would sleep" is three calls, not five: `:44`,
`:45`, `:56` reach `get` with a failure; `:28`, `:36`, `:67` never reach it.

**(b) The body is read outside the `try`** (`:93`, `await res.arrayBuffer()`). By reading, not run: a
connection that breaks after the headers, or the 60 s clock firing while the body comes, makes `fetchOne`
reject; the top-level `await` at `:105` then ends the script with a stack and exit 1, locally too, although the
header comment (`:5`) promises a SKIP and exit 0. That is an older fault of its own. For this step: **try again
on it like on a thrown request, and when the tries are used up throw the same error as today.** Do not turn it
into a SKIP line: that would put a line where a stack stands today, and nobody approved that. Report it for the
list (see 8).

## 3. The smallest sound repair

Only `scripts/fetch-fixtures.mjs` and `scripts/fetch-fixtures.test.mjs`. No workflow file, no README, no
`package.json`.

In `fetchOne`, lines `:86-95` become a bounded loop. Lines `:66-85` (the two kept copies) and `:96-98` (`put`,
`keep`, the `ok` line) stay as they are; a kept copy still makes no request.

- Numbers: at most **3 tries** per file, pauses of **1 s then 2 s** (a module constant, for example
  `const PAUSES = [1_000, 2_000]`). Not higher: a fresh machine with no network walks five files, each failing
  at once, and then waits 5 x 3 s = 15 s more than today before exit 0. The time limit per file stays 60 s in
  total (2 (a)).
- New options beside `get`: `wait` (default: a `setTimeout` promise; called with the milliseconds) and `limit`
  (default `60_000`, the clock of 2 (a)), so tests neither sleep nor wait a minute.
- Try again on: a thrown request; an answer with status 429 or 500-599; a body that cannot be read (2 (b)); a
  sha256 mismatch. **Never** on other statuses (404, 403, 410 and so on: asked once, as today). Before trying
  again after an answer that is not ok, give its body back (`await res.body?.cancel()` inside a `try`), so the
  connection is not held.
- No `Retry-After` reading, no jitter, no growing table of codes. Keep it at about twenty lines.
- When the tries are used up, or the clock has fired (check it both before the pause and after it), the result
  is **the line of the last failure, built exactly as today**: same three templates, same
  `err?.cause?.code ?? err?.message ?? err`, same order of checks. For the body case: rethrow that error.
- Nothing is printed for a try that failed and was repeated. No new console line of any kind. `ok` lines are
  unchanged (`ok <name> (<n> bytes)`, `ok (cached) <name>`); a file fetched at the second try gives the plain
  `ok` line.
- A file with wrong bytes is still never written (`put` only after the hash matches).
- The header comment (`:2-7`) may gain half a sentence that a failed request is tried again a few times within
  the same minute. Comments only; no model name.

A shape that keeps the "which line" rule in one place (a sketch, the builder may write it otherwise):

```js
const signal = AbortSignal.timeout(limit);
for (let n = 0; ; n++) {
  const r = await once(signal); // { buf } | { line, again } | { error, again: true }
  if (r.buf) { put(out, f.name, r.buf); keep(r.buf); return `ok ${f.name} (${r.buf.length} bytes)`; }
  const stop = !r.again || n === PAUSES.length || signal.aborted;
  if (!stop) await wait(PAUSES[n]);
  if (stop || signal.aborted) { if (r.error) throw r.error; return r.line; }
}
```

## 4. Tests first

All in `scripts/fetch-fixtures.test.mjs` (node:test; 8 tests there now), beside the existing `fetchOne` tests
(`:23-69`). Write them before the repair and run them on the old code: 1-4 and 6 must be red there (the old
code ignores `wait` and `limit`), 5 and 7 are green on the old code and hold what must not change. Every new
call passes a `wait` that records its argument and does not sleep, and a `get` that counts its calls.

1. First call throws, second answers the right bytes: `ok invented.bin (18 bytes)`, 2 calls, `wait` called
   once with the first pause; the file is in `out` and in `cache`.
2. First answers 503 (and once 429), second right: the same.
3. First answers wrong bytes, second right: the same; nothing with the wrong bytes was ever in `out`.
4. Every call fails, for each of the three kinds: exactly 3 calls, 2 pauses (1000, 2000), and the **whole line
   equal** to today's: `SKIP invented.bin: download failed (offline?): fetch failed`,
   `SKIP invented.bin: HTTP 503`, `SKIP invented.bin: sha256 mismatch (got <hash of the wrong bytes>); file not saved`.
   Use `assert.equal`, not a pattern: the existing tests only match the beginning (`:44`, `:45`, `:56`).
5. A 404 is asked once, no pause, `SKIP invented.bin: HTTP 404`.
6. The body cannot be read (a `Response` over a `ReadableStream` whose `start` calls `controller.error(...)`),
   then a right answer: `ok`. And the same for every call: `assert.rejects` with that error after 3 calls.
   (On the old code the second half is green after 1 call; that is the proof of 2 (b), say in the report
   whether it was so.)
7. The clock: with `limit: 1` and a `wait` that really waits about 20 ms, a failing `get` is called once and
   the line is the line of that failure (not a timeout line). And with a `get` that only rejects when its
   signal fires: one call, `download failed`.

Then add `wait` (not sleeping) to the three existing failing calls (`:44`, `:45`, `:56`), or leave them and
accept 3 s each; the first is better. Do not change what they assert.

Planted faults after the repair, each restored and `git diff` checked: `PAUSES` emptied (1-3 red); 404 also
tried again (5 red); the check of the clock removed (7 red); the last line after a mismatch replaced by the
`download failed` line (4 red); `put` moved before the hash check (3 red).

Runs, through `/home/user/bin/aotest` from the worktree root, one script per slot, logs
`/tmp/claude-0/s/034442023933/scratchpad/batch91/x1-*.log`:
`node --test scripts/fetch-fixtures.test.mjs`, and once at the end
`node --test apps/desktop/scripts/build-macos.test.mjs` (it reads the Mac workflow; must be untouched).
The script itself writes into the worktree's own `tests/fixtures/downloaded` (the folder is fixed, `:15`) and
would ask the outside sites for whatever is missing. So do not run it, unless that folder or the second copy
(`~/.cache/ao-test-fixtures`) already holds all five files: then it prints five `ok (cached)` lines and asks
nothing, which shows the kept path unchanged. No internet in any case.
Typecheck is not touched by `.mjs` files under `scripts/` (no tsconfig names them); run
`pnpm -r typecheck | grep "error TS"` once only if anything else changed. There is no lint or format command.

## 5. What must not change

- The three SKIP lines and the two `ok` lines, letter for letter, and when each is said after the last try.
- The exit rule (`:103-110`): exit 1 only with `CI=true` and a SKIP; otherwise exit 0.
- A right file in the worktree's folder or in the second copy makes no request (`:79-85`; test `:52-69`).
- Wrong bytes are never saved; the `.part` then rename of `put` (`:58-63`).
- `FIXTURES` (pins, URLs, names), `tests/fixtures/ATTRIBUTION.md`, the three workflow steps and their names,
  the Mac step's `timeout-minutes: 5`, the workflow text tests (`:71-130`).
- The signature stays compatible: `fetchOne(f, { out, cache, get })` still works; the default `get` is `fetch`.
- No README sentence: `services/media-worker/README.md:32` ("a fixture that cannot be fetched makes
  `pnpm fetch-fixtures` fail") and `README.md:38` stay true.

## 6. What to leave out, and why

- The body-read failure as a SKIP line (2 (b)): a line in a new place; report it instead.
- More time or more tries: the Mac step's 5 minutes (2 (a)); a local offline run must stay short.
- `Retry-After`, per-site rules, a retry around the whole script or in the workflow files: not needed for
  short failures, and the workflows cannot be run here.
- An outage of hours: not helped by this, by design. FR-1311 open point (1) stays open.
- FR-1316 (2) to (8) and FR-1329: other entries.
- Records: `docs` is read only for this step; the coordinator writes the mark.

## 7. Side effect to name in the report

The restore steps are keyed by the hash of this script (`ci.yml:69`, `:356`; `desktop-macos.yml:275`). After
the change the first run finds no exact key, takes the older folder through `restore-keys: test-fixtures-`,
fetches nothing if that folder is whole, and saves it once under the new key. Not provable here.

## 8. Whether it is free, and what the report must carry

- Free by the rules: a developers' script, its console lines unchanged, no heading G1 to G27 asks about a
  retry (G26 (5) and G27 (13) are information about the kept folder). The words "Left out: ... a retry (FR-088
  stays open and carries a note)" of R1186 chain C read as outside that order, not as a ruling against a retry:
  the entry says "Open" twice and FR-1311 ends with it open. If the coordinator reads it as deliberate, the
  step is dropped; nothing else hangs on it.
- For the list, new: 2 (b), with "by reading" or "run" as test 6 showed on the old code.
- For the FR-088 mark: tries and pauses as built, the one-minute clock per file and why (Mac limit), what is
  not helped (long outages; other 4xx), the 15 s more of a local offline run on a machine with no second copy,
  the cache key (7), "not seen on GitHub".
