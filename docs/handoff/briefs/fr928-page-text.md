> Draft of 23 December 2026 UTC, from reading the code only. Starts after the HTML cleaner migration passes.

# FR-928, third helper: page text in its own process

**Implementation brief, 23 December 2026 UTC.** Read against `wip/fr928-bounded-join` at `0361f731`. Paths start at `packages/library/src` unless stated. Written from reading only, so points marked *check* are unproven. **Start only when HTML cleaner wiring has passed review.** That work edits the same shared files, so re-read the line numbers then. Full process: failing test first, two independent reviews, second looks. No new words, limit or refusal. Guard A stays at 3,145,728 units (R1105, R1113).

## 1. Frames to add (`helper-frames.mjs`, `.d.mts`)

Kind `page`. One process does one attempt. IDs: 1 `start`, 2 `post` (social only), then the page as 2 or 3.

| Request | Body | Allowed answers |
|---|---|---|
| `start` | none | `loaded` (none), only after the inner worker's `{ loaded: true }` |
| `post` | `l1`, 1 or more units, `[A-Za-z0-9_-]+` | `ready` (none) |
| `article` | text, 0 to 3 Mi units | `readability`, `whole-page`, `null-whole`, `failed` |
| `whole` | same | `whole-page`, `null-whole`, `failed` |
| `social` | same | `social-post`, `null-social`, `failed` |

- `readability`, `whole-page` and `social-post` carry 1 to 1,000,000 units (`l1` up to 1,000,000 bytes, `u16` up to 2,000,000). Every other answer has no body.
- Check **units**, not only bytes: `l1` input stops at 3 Mi bytes, `u16` at 6 Mi. `valid()` (line 21) and the header pattern (line 19) list kinds by name. `INPUT_LIMIT` is citation only. Page IDs stop at 3.
- Name the limits `PAGE_INPUT_UNITS` and `PAGE_OUTPUT_UNITS`. Pin them by test to `PAGE_TEXT_MAX_HTML_CHARS` and `PAGE_TEXT_MAX_CHARS`, as `helper-frames.test.ts:205` pins `STRIP_STRING_LIMIT`. Add `pageInputBody` and `pageOutputBody`.
- Use the plain `readFrames`. Page text never needs `BoundedHtml`.

## 2. Host (`helper-host.mjs`)

- Arguments: `page workerPath heap`, same count as `strip` (lines 22-24).
- `start` creates the Worker **without** `workerData`. The existing `capture/page-text-worker.mjs` keeps its algorithm and message shape. Only its Guard B comment changes.
- `beginHeader` and `accept` (55-78) need a page phase: loading, loaded, post held, page sent. `article` and `whole` are valid only at ID 2 with no post, `social` only at ID 3 after one.
- On the page, post `{ html, mode, minChars: 500, maxChars: 1000000 }`, with `postId` for social only. Wire `social` is worker mode `"social-post"`.
- Map answers strictly: exact keys, the method allowed for that mode, 1 to 1,000,000 units, null only for a non-Readability method. This moves `methodOk` and `textOk` (`capture/page-text.ts:254-257`) into the host. `{ ok: false }` becomes `failed`. Anything else is `end-host`. Never forward an exception.
- A message before `loaded`, or a second one, is a protocol failure.

## 3. Supervisor (`helper-process.ts`)

- Extend `Kind`, `Request`, `helperCommand` (49), `startHelper` (102), `accept` (299) and `request` (394).
- **Bodyless requests are not possible today.** `request` requires a `Body`, and `writeFrame` rejects a body whose encoding is `none` (`helper-frames.mjs:238`). Make the body optional and pass `undefined` through. Mark such a call offered before writing. Still run `shouldSend` first.
- `deliver()` (236-248) treats `cite` as reusable and `strip` as one-shot. Page is both: `loaded` and `ready` must wait for the write to settle, as `cite` does. The final answer is delivered at once and retires the process, as `strip` does. Test on "final answer", not on kind.
- Use the queued dispatch after `hello` (324), so an unsolicited header in the same chunk is caught.
- Call `reserveReply` before the three text answers are allocated.
- Pass the body as a third argument to `helperSeams.beforeSend`. Tests need the page's tag, and a child cannot report it (section 7).

## 4. Launch and read roots (`resources.ts`)

- Keep the existing words "the saved page's text reader" (line 211) as a constant used for all missing page files.
- **Bundle.** One root, the service folder. jsdom and Readability stay outside the bundle (`build.mjs:83`). Check both resolve inside the real folder, as `processorRoots` does for citeproc.
- **Source.** Grant `src` plus each needed package. A walk of the installed manifests found 46 packages including jsdom, Readability, parse5 and entities, without jsdom's unused optional peer `@noble/hashes`. Walk `dependencies` from jsdom's real folder. Grant both the link and the real path. Two versions of `whatwg-mimetype` are needed. `canvas`, `bufferutil` and `utf-8-validate` are absent and optional.
- Do not reuse the `dependency()` export check in `cleanerRoots` (135-152). It accepts only a `default` export, and several of these packages have `import`, `require` or `node` branches. Never widen to the whole pnpm store.
- **Flag.** Leave out `--disallow-code-generation-from-strings` for page, as contract Q7 allows. Selector matching compiles functions (`@asamuzakjp/nwsapi/src/nwsapi.js:1553`). `@asamuzakjp/dom-selector` catches the failure (line 116) and falls back to another engine, so the flag could change results or speed without an error. Adopt it only after a separate comparison. All other permission flags stay.
- Inner heap 512 MiB (R1113), replacing `PAGE_TEXT_HEAP_MB = 256`.

## 5. Pool (new `capture/page-text-pool.ts`, called by `capture/page-text.ts`)

`StripPool` cannot be reused. It has no abort signal, remembers time-outs and never retries. Copy its place-until-`exited` rule.

| Count | Meaning |
|---|---|
| `active` | Jobs granted a place and not yet settled, including a retry wait. Falls at once on a stop. |
| `occupied` | Places held, at most 2, until the process and its pipes are finished. |
| `alive` | Real PIDs not yet exited. |
| `queued`, `peak`, `started` | As today. `started` counts processes that got a PID. |

- Two places, eight FIFO waiters, the next gets no text. Admit against `occupied`. Serve waiters on a microtask, so jobs stopped together have left the queue first.
- Attempt 1: 15 s for article or social. The clock starts before resolving and launching, and covers loading and sending. Any failure except a stop allows one `whole` attempt with a fresh 10 s, started only after attempt 1's `exited`. No retry for social posts or a valid null.
- Keep Guard A before queueing (296) and the earlier capture check (`capture/browser-capture.ts:417`).
- A missing resource or failed launch gives `undefined`, as today.

## 6. Stop, lock, close, move and quit

- On abort, synchronously: leave the queue, refuse further chunks through `shouldSend`, kill, drop `active`, settle `undefined`. The place stays occupied until exit. The retry wait must end at once on a stop.
- Check the signal after every await and before each send, retry and settlement. Never revive a stopped job after an unlock.
- `pageTextJob`, `runPageTextJob`, `pageTextIdle` and `disposePageText` keep their meaning. They wait for jobs, not processes. A move sees `active` 0 at the copy (`apps/library-service/src/state.ts:1689`). A child may still be exiting then, but it has no write permission.
- Quit is covered by the registry's exit listener (`helper-process.ts:95`). Parent loss is covered by the host.
- `capture/page-text-backfill.ts` needs no change of behaviour. Its signal already covers read, text and write.

**Deleted (Guard B):** `PAGE_TEXT_LOAD_HOLD_MS`, `pageTextTuning.loadHoldMs`, `held`, `JobWorker`, `inWorker` and the direct `Worker` use in `page-text.ts`, plus the matching comments. "No page before loaded" stays, now as a frame rule.

## 7. Tests

**Seam (`capture/page-text-testing.ts`).** The held worker keeps its flag files, but a BroadcastChannel cannot cross processes and a child cannot write files. Replace beats with parent evidence:

| Today | New |
|---|---|
| `beating(tag:mode)`, `count` | page frame offered, seen through `beforeSend` with its body |
| `loading(n)`, `loadingNow` | `start` sent and `loaded` not yet received, by PID |
| `posted(threadId)` | operations sent, by PID |
| `quietAfter` | that PID has exited, or is still alive |

The seam resolver must also grant its folder. Use `realpathSync`, as links in temporary paths broke five earlier tests (R1140). Keep the exact `mkdtemp` line, which `repo/restore-sealed-purposes.test.ts:52,95` exempts by pattern.

**Port**
- `capture/page-text.test.ts`: R847 cases, retries, malformed answers, output silence, limits, emoji edge and hostile pages. The heap case becomes 512. Keep the 256 and 512 MiB heap runs near the page limit.
- Guard B block (from 807): keep each promise as "ends at once, page never sent, place held until exit, at most two alive, second attempt only after the first exits". Keep the slow module graph as proof that a kill during loading leaves the service running. Drop the hold-limit cases and the posted-by-thread case.
- `capture/social-post-text.test.ts`: replace the `data:` worker (68) with a file, because `helperCommand` needs a real path. After an abort expect `active` 0 and `occupied` 2, not `held` 2.
- `browser-capture-text`, `browser-capture-text-destroy`, `page-text-backfill` and service `server.test.ts:1051`: new seam calls, same outcomes.

**Add:** pool unit tests with fake helpers, a page host test, a real launch test, and roots tests with an external store, a missing package and a relocated folder with spaces. Also a 48 MB step allocation that ends only the helper, lock then unlock, a blocked send, and a stop during the retry wait. `seams-inert.test.ts` has no page-text or helper case today, so add one there.

**Build and smoke (`apps/library-service/scripts/`)**
- `page-text-probe.mjs`: replace its Worker script with the shipped launcher, host and flags, speaking frames as `strip-smoke.mjs` does. Kill and await `close` on success **and** failure. This closes FR-954(1). Counted retirement closes FR-954(2). Keep article, whole-page and error cases.
- `citation-smoke.mjs:39-52` refuses any helper that is not `cite` or `strip`, so the full smoke **will fail** until it knows `page`. Its flag list and `verify()` (99) also assume the code-generation flag. Make that per kind.

## 8. Parallel tasks with disjoint files

| Task | Files | Needs |
|---|---|---|
| A Frames | `helper-frames.{mjs,d.mts,test.ts}` | none |
| B Roots | `resources.ts`, `resources.test.ts`, `helper-resources.test.ts` | none |
| C Host | `helper-host.mjs`, new `helper-page-host.test.ts` | A |
| D Supervisor | `helper-process.{ts,test.ts}`, new `helper-page-launch.test.ts` | A, B |
| E Pool | new `capture/page-text-pool.{ts,test.ts}` (fakes) | D's agreed types |
| F Packaging | `build.mjs`, `page-text-probe*`, `citation-smoke*`, `smoke.mjs`, new `page-smoke.mjs` | B, C |
| G Wiring | `capture/page-text.ts`, `page-text-testing.ts`, `page-text.test.ts`, `social-post-text.test.ts`, worker comment, `seams-inert.test.ts` | C, D, E |
| H Callers | the other three capture test files, `server.test.ts` | G |

Order: A and B, then C, D and E, then F and G, then H. Fix the interfaces in sections 1, 3 and 5 first, so E can start at once on fakes. Reviews and full verification run after the join, verification alone.

## 9. Memory beside the other two helpers

One shared trial of 384 MiB, with 128 MiB of V8 headroom (`citation/sandbox-input.ts:10-11`). Estimates from the constants, not measurements:

| Load | Charge |
|---|---|
| Cleaner: ten 5 Mi wide inputs | about 100 MiB |
| Cleaner: two active places, 50 MiB each | 100 MiB |
| Page: ten 3 Mi wide inputs | 60 MiB |
| Page: two active, 1 MiB pipe + 2 MB wire + 2 MB string | about 10 MiB |
| Two retained 48 MiB cleaner replies | 96 MiB |

That is about 366 MiB before any citation, so all maximums together can exceed the trial.

- **Avoid double charging.** A captured page is already a retained string. If cleaner wiring keeps its charge until the text job ends, transfer or share it. Do not charge again. Backfill has no such owner, so charge its string once.
- JavaScript strings cannot change, and the caller keeps the page through the job. The pool needs no private copy, unlike the cleaner. Confirm no large parent string is pinned.
- Reserve pipe and reply room before launch. Release only after `exited` and the caller's use of the text.
- Six inner heaps of 512 MiB allow 3 GiB of old space, plus six hosts. Repeat the R1150 combined run with real page helpers, plain and encrypted, and record the service's heap, external memory and total RSS.

## 10. Risks

1. **Budget refusal would lose text that is made today.** `HelperBudget.grow` throws on the budget or on low headroom (`citation/sandbox-input.ts:24-29`). Nothing wakes a job when room returns. If measurement hits this, make the page job wait for room, which needs a small release hook in that file. Do not ship the refusal.
2. **Many read grants.** Source launches could need roughly 100 path arguments, resolved synchronously on the service thread each time. Measure. Cache only a complete success. Bundles are unaffected.
3. **Load time.** An earlier prototype took about 502 ms with permissions against 430 ms in-process. It counts inside the 15 s and 10 s. *Check* on a loaded two-core machine.
4. **Different young heap.** The host caps the young generation at 32 MiB (`helper-host.mjs:132`). The current page worker sets none. *Check* 60,000-element and near-limit pages for lost text.
5. **Optional modules.** `canvas` and the two `ws` add-ons are looked up outside the granted roots. The code catches any lookup error (`jsdom/lib/jsdom/utils.js:102`, `ws/lib/buffer-util.js:126`), so a permission refusal should be harmless.
6. **Capacity during retirement.** A stopped job's place now stays taken until exit, usually briefly. A full queue in that moment gives no text. Guard B already does this while loading.
7. **Mac and Windows** remain unproven, as for the other helpers.

## 11. Corrections to the reviewed draft

- It does not say that bodyless requests need a supervisor change, or that smoke refuses unknown helpers.
- Cleaner replies above Guard A now stay as bytes and start no text job. Raising Guard A later must also change `STRIP_STRING_LIMIT`, the new page limits and this memory table.
- The current pool charges 50 MiB per active cleaner, not the 97 MiB in the cleaner brief.

## 12. For the owner

**Nothing blocks the start.** The 512 MiB heap and the later 8 Mi trial are already approved (R1113), and leaving out the code-generation flag follows the contract. Ask only if measurement shows that supported pages would lose their text, or that a limit or concurrency must change. After all three helpers pass, the 8 Mi trial needs fresh memory figures: ten wide pages would then hold about 160 MiB.
