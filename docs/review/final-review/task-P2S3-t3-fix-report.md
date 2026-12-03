# Task P2S3-T3 fix round (Ruling R855) — report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2s3-t3`, branch `p2s3-t3-address-proxy`. This round started from f70e711. Not pushed.

**Status: DONE_WITH_CONCERNS.** The concerns are listed under NEEDS A RULING below. Head commit is **b019f1b**.

## Commits
Each commit has the brief's subject line and its two trailers.
- f6f413b: ruling 8, the seven special ranges.
- c9f171e: rulings 1 to 7.
- dc1d104: the seeded fuzz file.
- b019f1b: a fixed test row for the fuzz's finding (a `Trailer` header).

`git diff --stat 4f3a401..HEAD` lists five files:
- address.ts (126 lines)
- address.test.ts (266)
- proxy.ts (677)
- proxy.test.ts (1409)
- proxy-fuzz.test.ts (265): the fifth file, which the brief allows for the fuzz.

The lockfile is unchanged. No dependency was added, nothing is exported from the package index, nothing is logged, and nothing under `docs/` or any Rust file was touched. `git status --short` is empty.

## Per ruling (all paths are in `packages/library/src/capture/page-fetch/`)

### 1 (C1): nothing a server or a page sends makes the proxy throw

**The helper is `shield(fail, fn)`** (proxy.ts:82).
- It runs `fn`. A synchronous throw, or a rejection of the promise `fn` returns, calls `fail`. `fail` is guarded too, so it can never throw. Nothing is thrown on, left unhandled or logged.
- Each exchange gets its `fail` from `exchangeOf(client, res?)` (proxy.ts:380):
  - for plain http, the fixed 502 if no headers were sent yet, otherwise the client is destroyed;
  - for a tunnel or an upgrade, the fixed 502 if nothing was written to the raw client yet, otherwise the client is destroyed.
  - In both cases the upstream is destroyed.
- The answers' shape does not change. `stats()` keeps its shape and adds no entry or field for a guarded fault. That is my reading of "counted in stats() as nothing new a page can read" (see NEEDS A RULING 3).

**Every place `shield` wraps:**
- **Server:** `request`, `connect`, `upgrade`, `clientError`, `timeout` and `connection`. `error` is a no-op.
- **Upstream socket** (`openUpstream`): the connect timer callback, `connect`, `close`, the idle `setTimeout` callback and `data`. `error` is the no-op that `track` installs.
- **Each exchange's upstream:**
  - `connect`, `close` (the 502 before connect);
  - the outgoing request's `error`, `response` and `upgrade`;
  - the upstream answer's `error`, `data` and `end`.
- **Client side:** the request body's `data` and `end`. In `join`: the client's idle callback, `data`, and both `close` handlers.
- **Bookkeeping:** `track` close, and `own` close for both the client and the upstream.
- **The lookup:** its timer and both `then` callbacks.
- **Promise chains:** every `admit(...)` chain has a shielded fulfilment handler and a rejection handler that calls `fail`.

**The answer's status and reason phrase** (`passable`, proxy.ts:104; used at :490).
- A status is passed on only if it is an integer from 100 to 999 and is not 407.
- The reason phrase is passed on only if it is all tab, space and visible ASCII.
- Anything else gets the fixed 502, so the browser never gets a substituted phrase. This is the "simplest safe form" the ruling asked me to choose. It is stricter than Node's own check, which also accepts bytes 0x80 to 0xff.
- The fixed answers now always pass their reason explicitly (`FIXED_REASON`). This matters because after a failed `writeHead`, Node keeps the bad `statusMessage` for any later call that names no reason.

**Tests**
- `a stranger's answer cannot make the proxy throw (C1)` uses a raw TCP upstream that sends the reviewer's four answers, `200 O\xe9K` and the fuzz's `Trailer` answer. It spies on `uncaughtException` and `unhandledRejection`.
  - Each answer gets exactly `FIXED_502`, no event fires, and a good answer is served afterwards.
  - On f70e711 it failed: `/099` got `''`.
- `proxy-fuzz.test.ts` has two seeded tests, both with the two event spies and spies on the console, stdout, stderr and `emitWarning`:
  - 1,000 raw upstream answers: random status lines, control bytes, 20 to 40 KB header lines, wrong `Content-Length`, broken chunk framing, bytes after the end, early close or reset. Every tenth one is sent as an upgrade.
  - 1,000 raw client requests: random methods, targets, versions, header names and values, bodies and half-closes.
  - Each ends with a good request served. Each file run took 1.3 to 1.6 s.
  - On f70e711 the upstream fuzz failed (14 uncaught exceptions). The client fuzz passed there: it found no fault on the client side.

**What the fuzz found beyond the four answers.** An upstream answer with a `Trailer` header and length-framed content makes Node's `writeHead` throw `ERR_HTTP_TRAILER_INVALID` ("Trailers are invalid with this transfer encoding"). `passable` does not cover this. The guard does: it answers the fixed 502. It is now a fixed row of the C1 test (b019f1b). Nothing else came up.

### 2 (I1): `isMainRefused`
- **The record.** `lastRefusal: Map<key, Refusal>` (proxy.ts:256 `decide`) keeps the most recent refusal for each key. A let-through is not recorded.
- **Every refusal that has a key is recorded under it**, including:
  - each `too-many-requests`;
  - each request refused because the byte limit was already reached (`too-much-data`, in `admit`).
- **`stats().refused` counts as before.** `too-many-requests` is counted once (the first time) and `too-much-data` once (when the limit is reached, with no key).
- **`mainFrame`** is true for any refusal whose key was asked about. The "first outcome only" condition is gone.
- **The bound.** The map holds at most `maxRequests` keys:
  - A refusal under a key already held always updates it.
  - A new key is added only while fewer than `maxRequests` are held.
  - The brief's claim that the number of keys is bounded by `maxRequests` was not true by itself, because requests past the limit can name new keys without end. It is now true by construction. See NEEDS A RULING 1.
- **The contract**, as written in the function's comment (proxy.ts:647ff):

  > The most recent refusal recorded for this address (plain http: the exact address without its fragment; https: the host and port of the CONNECT), or undefined when none was. CONTRACT for the caller (Task 4): ask only after the browser reported that the main-frame navigation FAILED, or that it was answered with status 403 on plain http; the answer is then the reason. A page that loaded is never asked about, so a later refused tunnel to the same host cannot turn it into a refused page. Every address asked about marks its refusals `mainFrame` in `stats().refused`.

- **Tests:**
  - The reviewer's two probes: a second tunnel refused after `flip.example` turned private, and the request after the one that first hit `maxRequests`.
  - A key let through first and refused later.
  - A key refused for a private address first and over the limit later answers the later refusal.
  - Keys never refused answer `undefined`.
  - `too-much-data` per key.
  - The bound.
  - Each failed first on f70e711: `expected undefined to be 'private-address'` and `expected undefined to be 'too-much-data'`.
- **Existing test changed:** the old `isMainRefused answers the refusal of the first request …` is now `… the most recent refusal …`. Under this ruling, `http://10.0.0.1/page` and the `site.example` address now answer `too-many-requests`, and the `too-many-requests` entry is `mainFrame: true`.

### 3 (R853 point 2): the `NODE_ENV` gate
- `const t = process.env.NODE_ENV === "test" ? o : {}` is read inside `startFetchProxy` (proxy.ts:173). Every `testOnly*` option is read from `t`, including the new `testOnlyTimeouts.headerMs`. The options' comment says so.
- Four tests run with `NODE_ENV=production`, restored in `finally`:
  - **PublicLoopbackPorts:** refused, and the fixture counts no new connection. A control in test mode gets 200.
  - **ExtraPorts:** refused as `port`, with a control.
  - **Timeouts:** the armed values are read without waiting:
    - `server.timeout` is 30 000 and `server.headersTimeout` is 10 000, read from the server returned by a spy on `http.createServer`;
    - the resolve timer and the connect timer are 10 000, read from a `setTimeout` spy, and the value 5 is never seen;
    - the upstream socket's `timeout` is 30 000.
  - **Connect:** the seam is never called. `net.connect` is called with `93.184.216.34:443`. `net.connect` is mocked to a socket that never connects, so nothing leaves the machine.
- All four failed first on f70e711.

### 4 (M1): tests for the surviving mutations
- **R6:** the byte limit's edge. The test measures what the whole exchange counts (T). With `maxBytes = T` the tunnel ends, the last bytes are not passed on, and `too-much-data` is recorded. With `T + 1`, every byte passes, nothing is refused, and the socket stays open.
- **R9:** the upstream's idle time-out alone. The upstream is silent while the client keeps its own side busy by dribbling the header of a pipelined next request. The answer is the fixed 502.
- **R10:** the client's idle time-out alone. A client that sends nothing, and one waiting on a lookup that never answers, are both ended in under 5 s. Otherwise the 10 s header or lookup time-out would end them.
- **R17 and R23:** after a lookup has answered, and after `close()` during a held lookup, `process.getActiveResourcesInfo()` shows the same number of `Timeout` entries as before. The held lookup shows +1 while pending. No product seam and no sleep are used.
- **R19:** the client leaves before the connect finishes. The test then completes the connect on the seam's socket; a destroyed socket connects again when asked. The upstream receives 0 bytes.
- These tests pass on f70e711 by design (they guard lines that already existed). Each one kills its mutation in the table below.

### 5 (M2): a client that leaves ends its upstream
`own(client, up)` (proxy.ts:212) keeps one set of upstreams per client socket, with one `close` listener per client. Listeners therefore never pile up on a kept-alive or pipelining connection, and Node prints no listener warning. Test: the mute upstream sees its connection closed at once after the client leaves (under 10 s, against the 30 s idle time-out). It timed out on f70e711.

### 6 (M3): the header time-out
- `PROXY_HEADER_TIMEOUT_MS = 10_000` is exported (proxy.ts:26).
- It is set as `http.createServer({ headersTimeout, connectionsCheckingInterval })` (proxy.ts:403).
- **What Node needs for it to be enforced promptly:** Node checks `headersTimeout` only every `connectionsCheckingInterval`, which defaults to 30 s. It is set to `headerMs / 10`, so 1 s in production. That interval timer is unreferenced and is cleared by `server.close()`.
- A header cut this way gets the fixed 403 through `clientError`.
- Test: with `headerMs` 400, a header dribbled every 50 ms is cut after 350 ms to 5 s, and nothing is looked up. It failed first on f70e711.

### 7 (M4): an upstream 407
- On the plain path, a 407 gets the fixed 502 (proxy.ts:490). `Proxy-Authenticate` is removed from every other answer (`withoutProxyAuthenticate`).
- **The upgrade path was changed so that it can see the upstream's answer.**
  - The request now goes through `http.request` on the checked socket, as on the plain path. Before, a raw head was written and piped.
  - On `upgrade` (a 101), the proxy writes `HTTP/1.1 101 <reason>` itself. It passes the headers without `Proxy-Authenticate`; if any name is not a token, or any value holds CR, LF or NUL, the answer is the fixed 502.
  - It then pipes raw both ways as before. The client's bytes after the head are written after the 101.
  - **Any non-101 answer to an upgrade gets the fixed 502**, a 407 included.
- Test: an upstream 407 gets `FIXED_502`; a 200 carrying two `Proxy-Authenticate` headers loses both; a 101 loses its `Proxy-Authenticate`; an upgrade answered 407 gets `FIXED_502`. It failed first on f70e711.

### 8 (N1): seven special ranges
- **Code:** `address.ts:79` has 192.88.99.0/24. `address.ts:112` (`special`) has `100::/64` and `100:0:0:1::/64`, `2001:2::/48`, `2001:10::/28`, `3fff::/20` and `5f00::/16`, each with a comment naming it. The module and function comments say these are refused ahead of the shell (FR-829).
- **Tests:**
  - A third table, `addressAllowed — the special ranges in the shell's rule from FR-829 on`, has exactly the brief's rows. Every inside row is also refused with `allowLoopback` true, and the two IPv6 forms of 192.88.99.1 are refused.
  - The two Rust tables are unchanged.
  - The seeded comparison's plain lists have the seven ranges too.
  - Seen failing first: 3 tests.
- **No "outside" row is refused by an existing rule.** The brief's rows needed no ruling.

### 9 and 10
N2, M5 and the header size limit were not built. Everything else in point 10 holds: no dependency, the lockfile unchanged, only the allowed files, nothing exported, nothing logged.

## Interface changes
- **New export:** `PROXY_HEADER_TIMEOUT_MS`.
- **New option field:** `FetchProxyOptions.testOnlyTimeouts.headerMs`. It counts only under `NODE_ENV=test`.
- **All `testOnly*` options** are now ignored unless `NODE_ENV === "test"`.
- **`isMainRefused`** answers the most recent refusal, not the first outcome.
- **`stats().refused[].mainFrame`** is true for every refusal of a key that was asked about.
- **Answer behaviour:**
  - an upstream answer with a bad status, a non-ASCII or control reason phrase, or status 407 now gets the fixed 502;
  - `Proxy-Authenticate` from an upstream is dropped;
  - a non-101 answer to an upgrade request gets the fixed 502;
  - the proxy writes the 101 head itself.
- **Internal:** the server's timeout is set with `server.setTimeout(idleMs)` (same effect as before). `rawHead` was removed.

## Mutation table
Each mutation was applied alone, run, and restored with `git checkout -- <file>`. The script is `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/t3fix/mutate.py`.

| # | Mutation | Result |
|---|---|---|
| F1 | `writeHead` guard (`passable`) removed | killed (C1 test; the guard still answers 502 for the four, but `O\xe9K` passes) |
| F2 | `shield` removed from the plain upstream `response` handler | killed (C1 test's `Trailer` row, and the upstream fuzz) |
| F3 | F1 and F2 together | killed (C1 test, fuzz) |
| F4 | per-key record keeps the first refusal | killed (3 isMainRefused tests) |
| F5 | `too-many-requests` recorded per key only the first time | killed (3 tests) |
| F6 | `too-much-data` not recorded per key | killed |
| F7 | gate removed: testOnlyPublicLoopbackPorts | killed |
| F8 | gate removed: testOnlyExtraPorts | killed |
| F9 | gate removed: testOnlyTimeouts | killed |
| F10 | gate removed: testOnlyConnect | killed (8 tests; the production test waits in vain) |
| F11 | gate read at module load | killed (4 tests) |
| F12 | upstream 407 passed on | killed |
| F13 | `Proxy-Authenticate` passed on in the upgrade's 101 | killed |
| F14 | `Proxy-Authenticate` passed on, plain path | killed |
| F15 | header time-out not set | killed (2 tests) |
| F16 | `connectionsCheckingInterval` left at Node's 30 s | killed |
| F17 | client's close not tied to the upstream (`own` a no-op) | killed |
| R6 | byte limit `>` for `>=` | killed |
| R9 | upstream idle time-out never armed | killed (3 tests, including "alone") |
| R10 | server timeout not set | killed (2 tests) |
| R17 | `close()` does not cancel pending lookups | killed |
| R23 | resolve timer not cleared on answer | killed |
| R19 | plain connect ignores a client that left | killed |
| N1a | 100::/64 narrowed by one bit (/65) | killed |
| N1b | 100::/64 widened by one bit (/63) | **survived: equivalent.** The /63 is exactly the union with 100:0:0:1::/64, which is also refused. Widening either of the pair by one bit changes nothing. |
| N1c | 100:0:0:1::/64 narrowed by one bit | killed |
| N1d | 2001:2::/48 widened by one bit (/47) | killed |
| N1e | 3fff::/20 widened (/19) | killed |
| N1f | 192.88.99.0/24 dropped | killed (3 tests) |
| N1g | 5f00::/16 dropped | killed |

## NEEDS A RULING
1. **The bound on the per-key record.**
   - The ruling says the number of keys is bounded by `maxRequests`. It also says every refusal, including the ones past the limit, is recorded under its key. Past the limit, requests can name new keys without end, so both cannot hold as written.
   - Built: at most `maxRequests` keys (proxy.ts:256). Held keys always update, and a new key past that size is not recorded. In the worst case (2,000 keys of up to 16 KB of URL each) that is about 32 MB.
   - The cost: if the first `maxRequests` requests all have distinct refused keys, the main frame's later key answers `undefined`. The main frame is normally the first request, so this should be rare.
   - Options:
     - (a) as built;
     - (b) a larger fixed cap (for example 2 × `maxRequests`);
     - (c) evict the oldest key.
   - Recommendation: (a).
2. **A non-101 answer to an upgrade request now gets the fixed 502**, where it used to be passed raw. Passing it on would mean re-framing a body that Node's parser has already decoded. A WebSocket handshake fails in the browser either way, and Chrome lets no page set `Upgrade` on any other request. Recommendation: accept.
3. **"Counted in stats() as nothing new a page can read."** I read this as: the shape of `stats()` stays as the plan fixes it, and a guarded fault adds no entry. No counter was added. If a count is wanted, it would be a new field (an interface change) and needs a ruling.
4. **The reason phrase rule is stricter than Node's.** Only tab, space and visible ASCII pass. A reason with bytes 0x80 to 0xff, which Node accepts, also gets the 502. Recommendation: accept, as the simplest safe form.

## Runs
- **address.test.ts**, three times: `Tests 9 passed (9)` each run (1.3 to 1.9 s).
- **proxy.test.ts**, three times: `Tests 42 passed (42)` each run (4.8 to 5.1 s).
- **proxy-fuzz.test.ts**, three times: `Tests 2 passed (2)` each run (1.8 to 2.3 s). Steady.
- **Typecheck** (`nice -n 10 pnpm --filter @ao/library typecheck`): `tsc -p tsconfig.json`, no errors.
- **What went wrong and how I handled it:**
  - My first test run on f70e711 used the full 120 s per-test time-out. The tool moved it to the background; I stopped it and ran again in the foreground with a 15 s per-test time-out, only to see the failures.
  - To see the fuzz fail first, I copied f70e711's proxy.ts into place and restored it with `git checkout -- <file>`.
- **Scratch files** are only in my own session scratchpad: `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/t3fix/`.

## Follow-up (Ruling R858)

Head commit **674d271**, one commit after b019f1b. Not pushed. `git status --short` is empty.

R858 accepted points 1 to 3 as built. Point 4 changed, and this commit builds the change.

**What the proxy now writes as the reason phrase.**
- The upstream's reason phrase is never passed on, and no answer is refused because of its phrase.
- The proxy writes `phraseOf(status)`: `http.STATUS_CODES[status]` (Node's own phrase), or the empty string when Node has none (for example 599).
- Both are plain ASCII, so `writeHead` cannot refuse them. An empty reason gives a status line like `HTTP/1.1 599 `, which is valid HTTP.
- The upgrade's 101 head is written as `HTTP/1.1 101 Switching Protocols`.

**Code changes** (proxy.ts):
- `passable(status)` checks the status only (100 to 999).
- `phraseOf` sits beside it.
- The plain path writes `writeHead(status, phraseOf(status), …)`.
- The upgrade path dropped its phrase check.
- These still get the fixed 502, as before: a status outside 100 to 999, a 407, and anything `writeHead` still refuses (the `Trailer` row).

**Tests changed**
- The C1 test's rows `O\x01K`, `O\x7fK` and `O\xe9K` now expect a 200, and so does `/good` ("Fine"). For each one the test checks:
  - the status line is exactly `HTTP/1.1 200 OK`, with none of the upstream's phrase bytes;
  - `Content-Length: 2` is there;
  - the body `hi` arrives intact.
- The rows `099`, `000` and `Trailer` are unchanged. The 407 row lives in the M4 test, also unchanged.
- **Existing test changed:** "headers pass unchanged both ways …" expected `HTTP/1.1 200 Fine`. It now expects `HTTP/1.1 200 OK`, the proxy's own phrase.
- Both changed tests failed first on b019f1b:
  - `/ctl` got `HTTP/1.1 502 Bad Gateway`;
  - the headers test got `HTTP/1.1 200 Fine`.

**Mutations**, each alone, restored with `git checkout -- <file>`:

| # | Mutation | Result |
|---|---|---|
| G1 | upstream phrase passed on again | killed (C1 test, at the `\x01` row: `writeHead` throws and the guard gives 502; and the headers test) |
| G2 | the phrase check put back (visible ASCII only) | killed (C1 test) |

For G2, the loop stops at its first failing row, which is `\x01`. The `\xe9` row would fail under G2 too, since that check refuses `\xe9`, but this run did not get as far as that row.

**Runs**
- `proxy.test.ts`, three times: 42/42 each run (4.7 to 5.0 s).
- `proxy-fuzz.test.ts`, three times: 2/2 each run (2.3 to 2.5 s), with no uncaught exception, rejection or console output. Steady.
- `address.test.ts`, once: 9/9.
- `nice -n 10 pnpm --filter @ao/library typecheck`: exit 0.
