# Task P2S3-T3 second fix round (Ruling R865) — report

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2s3-t3`, branch `p2s3-t3-address-proxy`, from 674d271. Not pushed.

**Status: DONE_WITH_CONCERNS.** One item is under NEEDS A RULING. It was found by the new fuzz, it is already in 674d271, and nothing was fixed for it. **Head commit: d1f7b3b.**

## Commits
Each has the brief's subject line and the two trailers.
- f82e9b3: rulings 1, 2, 3 and 5 (product and tests).
- 139878e: one more test for ruling 2: a nested test-only time-out is not taken from a prototype. It kills K10.
- d1f7b3b: ruling 4, the fuzz.

`git diff --stat 674d271..HEAD` lists three files of the folder and nothing else:
- proxy.ts: +52 / −13
- proxy.test.ts: +290, nothing removed
- proxy-fuzz.test.ts: rewritten, +293 / −87

Other things that did not change:
- address.ts and address.test.ts are untouched, so the two Rust tables and the seven ranges are untouched.
- No dependency was added.
- Nothing new is exported. `KEY_CHARS`, `boundedKey` and `settingsOf` are internal to the module.
- Nothing under `docs/` was touched.

## Per ruling (paths in `packages/library/src/capture/page-fetch/`)

### 1 (M1): an upstream that closes before any answer head was written
- **Built:** proxy.ts:501-505. On the plain path, the upstream's `close` handler is now `if (!res.headersSent) x.fail();`. It used to be `if (!connected) answer(502)`, and the `connected` flag was removed.
- So a failed connect still gets the fixed 502, and so does an answer that Node's client swallows without an event (a `101` with `Upgrade` to a plain request).
- Once a head has been written, nothing changes.
- **Test:** proxy.test.ts:1463, "an upstream 101 with Upgrade sent to a plain request reaches the client as the fixed 502 within a second, the idle time-out at its real value".
  - The proxy is built without `testOnlyTimeouts`.
  - The test checks `within(1_000, get(...)) === FIXED_502`.
  - The proxy still serves afterwards, and no `uncaughtException` or `unhandledRejection` fires.
- **Seen failing first:** `expected 'late' to be 'HTTP/1.1 502 …'`.

### 2 (M3): the options are read once, never through a prototype
**Built:**
- `settingsOf(o)` (proxy.ts:169) copies the fields into `Object.create(null)`, each only if `Object.hasOwn(o, name)`:
  - always: `allowLoopback`, `resolve`, `maxBytes`, `maxRequests`;
  - only when `process.env.NODE_ENV === "test"` at the call: `testOnlyPublicLoopbackPorts`, `testOnlyExtraPorts`, `testOnlyConnect`, and `testOnlyTimeouts`. The time-outs object is copied field by field (`connectMs`, `idleMs`, `resolveMs`, `headerMs`), own fields only, into another null-prototype object.
- `startFetchProxy` calls it once (proxy.ts:213) and never reads `o` again.
- `allowLoopback` is `t.allowLoopback === true` (:214). `maxBytes` and `maxRequests` are held in local constants (used at :288, :301, :360). The rule uses the copy (:343).
- `resolve` is copied as well, because it is a field the proxy needs. The ruling names "the fields it needs".

**Tests** (proxy.test.ts:1480-1630). Each sets the property on `Object.prototype` with `defineProperty`, non-enumerable, and deletes it in `finally`. Each `production` test sets `NODE_ENV=production` and restores it.
- `testOnlyPublicLoopbackPorts` = [fixture port, 80], production. The fixture port is refused as `port`, and port 80 on loopback as `private-address`. The fixture counts 0 connections, and `net.connect` is mocked so nothing is dialled.
- `testOnlyExtraPorts`, production: refused as `port`.
- `testOnlyTimeouts`, production: `server.timeout` is 30 000 and `headersTimeout` is 10 000.
- In a test run, `Object.prototype.headerMs = 5` with the caller's own `testOnlyTimeouts: { idleMs: 300 }`: `headersTimeout` stays 10 000.
- `testOnlyConnect`, production: the seam is not called.
- `allowLoopback = true`, `maxRequests = 0` and `maxBytes = 1` on the prototype, each with the caller leaving that field out, production. `127.0.0.1` and `10.0.0.1` are refused as `private-address`, not as too many and not as too much data.
- After the start the caller sets `allowLoopback = true` and `testOnlyExtraPorts = []`: still refused as `private-address`, with 0 connections. In the same test, raising `maxRequests` from 1 to 1 000 and lowering `maxBytes` to 1 after the start change nothing: the second request is `too-many-requests`.

**Seen failing first (on f82e9b3's tests before the product change):**
- `expected 200 to be 403` (PublicLoopbackPorts, ExtraPorts, after-start);
- `expected 5 to be 30000` (Timeouts);
- the spy was called (Connect);
- `expected 502 to be 403` (allowLoopback on the prototype).

### 3: the record of refusals is bounded in characters
**Built:**
- `boundedKey(key)` (proxy.ts:189-194). A key longer than `KEY_CHARS = 2_048` becomes `key.slice(0, 2048) + "#" + sha256(key).hex`, which is 2,113 characters.
- `decide` (:299-301) bounds the key before both the per-key record and `stats().refused`.
- `isMainRefused` (:709) bounds the key it looks up, and the one it adds to `mainKeys`, in the same way.
- A shortened key cannot equal a real one: a key of 2,048 or fewer characters is kept as it is, and a longer one is always shortened.

**Tests** (proxy.test.ts:1633-1682):
- A long pasted address answers its own refusal, and also with a `#fragment`.
- Two addresses that differ only after character 2,048:
  - `a` is refused as `private-address`;
  - `b` is refused as `private-address`, then as `too-many-requests`;
  - `c` is never asked.
  - They answer `private-address`, `too-many-requests` and `undefined`.
  - `stats().refused` is exact, with `mainFrame` true.
- A long CONNECT authority (about 2,450 characters) answers its refusal.
- **The worst case:** `maxRequests: 50`, and 60 requests whose keys are 48,018 characters (16,000 `<`, percent-encoded).
  - The per-key record holds 50 keys of exactly 2,113 characters, at most 50 × 2,113 in all.
  - `stats().refused` holds 51 keys, each 2,113 characters (see the note below).
  - Addresses 0 and 49 answer `private-address`; address 50 answers `undefined`.
  - The keys are read by wrapping `Map.prototype.set` and `Array.prototype.push` by hand for the length of the requests, restored in `finally`. There is no product seam.

**Seen failing first:**
- `expected 48018 to be 2113` (the worst case);
- the collision test was seen failing through mutation K12 (the hash left out).

**Note on the bound.** The ruling says "at most 50 × (2,048 + 65) characters per record". The per-key record meets that. `stats().refused` holds `maxRequests + 1` keyed entries: the 50 refused for their address, and the first `too-many-requests`, which is counted once with its key, as R858 measured (51 entries). So its bound is 51 × 2,113, and the test asserts that. I did not change what `stats().refused` counts.

### 4 (M4): the fuzz reaches the handlers
`proxy-fuzz.test.ts` was rewritten. The seeds are fixed (865 001 for the upstream, 865 002 for the client) and named in each test's title, because printing would trip the test's own stdout spy.
- **Upstream:**
  - 30% of answers are wholly valid: a common status, valid headers, and a body framed by length, chunks or the close; a 101 for every tenth case, which is sent as an upgrade.
  - The other 70% are valid with exactly one fault, from 23 named faults:
    - a status out of range; a 407; an odd reason phrase; a broken version;
    - a bad header name; a control byte in a value; a very long line;
    - `Content-Length` too large, too small or invalid; `Content-Length` with `Transfer-Encoding`; two different lengths;
    - broken chunk framing; bytes after the end; an early close in the body or in the head;
    - `Proxy-Authenticate`; `Trailer` with a length; a 1xx first; obsolete folding; LF-only line ends;
    - a 101 with `Upgrade`; a body on a 204.
- **Client:**
  - 30% of requests are wholly valid: a plain request (`/c<n>` path), a CONNECT carrying an inner `GET /c<n>`, or a WebSocket upgrade.
  - The other 70% have exactly one of 23 named faults.
  - The good server records each case number it receives.
- **Asserted floors:**
  - upstream: at least 400 of 1,000 passed on and at least 200 of 1,000 the fixed 502;
  - client: at least 400 of 1,000 reached an upstream.
- **The existing assertions stay:** no fault events, no console, stdout, stderr or `emitWarning` calls, the good request served, `statuses.size > 3`, and `stats().requests > 100`.

| | passed on / reached | fixed 502 | refused at the door / other |
|---|---|---|---|
| upstream, before (old generator, same counting) | 12 | 986 | 2 closed |
| upstream, after | **500** | **410** | 90 closed |
| client, before | 4 reached | — | 403: 881, 407: 72, 400: 25, 100: 12, 200: 5, 502: 3, none: 2 |
| client, after | **498** reached | — | 403: 406, 407: 64, 400: 20, none: 19 (first status lines: 200: 380, 101: 85, 100: 26) |

- All 330 wholly valid upstream answers were passed on, and all 289 wholly valid requests reached the upstream.
- **Sanity mutation:** with the guard removed from the plain upstream `response` handler, the upstream fuzz fails with 33 uncaught exceptions.
- Time: 0.8 to 0.9 s and 0.5 s for the two tests.
- The fuzz found one behaviour of the existing code: see NEEDS A RULING 1.

### 5 (M5): two test gaps
- **Upstream 407 without `Proxy-Authenticate`** (proxy.test.ts:1685). The plain path and the upgrade path each get exactly `FIXED_502`. Mutation S21 fails it (1 test).
- **The head of a request answered 407 and of one answered 403 is counted** (proxy.test.ts:1698). `stats().bytes` equals the exact byte length of the 407 request, then the sum of both. Mutation S14 (`tally(client)` removed at the start of the request handler) fails it (1 test).

## Mutations
Each was applied alone to proxy.ts, the file was run, and it was restored with `git checkout -- <file>`. The script is `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/t3fix2/mutate.py`.

| # | Mutation | Tests failed |
|---|---|---|
| K1 | the 502 only after the idle time-out (the old `connected` check put back) | 1 (M1 test) |
| K2 | the copy made with `{}` | 5 (all the prototype tests) |
| K3 | `testOnlyConnect` read from the caller's object | 12 (see note) |
| K4 | `testOnlyExtraPorts` read from the caller's object | 2 |
| K5 | `maxRequests` read live (`o.maxRequests`) | 2 |
| K6 | `maxBytes` read live | 2 |
| K7 | `allowLoopback` read live | 2 |
| K8 | `Object.hasOwn` replaced by `in` | 1 |
| K9 | the `NODE_ENV` gate removed from the copy | 4 |
| K10 | nested `testOnlyTimeouts` fields read with `in` | 0 at first; **1** after the test of 139878e |
| K11 | the long key stored whole in `stats().refused` | 2 |
| K12 | the hash left out (two long keys collide) | 2 |
| K13 | `isMainRefused` does not shorten | 2 |
| K14 | the per-key record not shortened | 2 |
| S21 | a 407 passed on when it has no `Proxy-Authenticate` | 1 |
| S14 | the request head not tallied at the start of the request handler | 1 |
| F2′ | guard removed from the plain upstream `response` handler (fuzz file) | 1 (33 uncaught) |

**Note on K3:** the existing R853 `testOnlyConnect` test fails first. Its `until(() => outward.length > 0)` then never resolves and keeps scheduling `setImmediate`, which makes later tests in the file time out. That loop is in an existing test and appears only under this mutation. My new prototype test waits for either the seam or `net.connect`, so it always ends.

## Changed lines of tests that existed at 674d271
- **proxy.test.ts:** none. Lines were only added.
- **proxy-fuzz.test.ts** (rewritten):
  - Removed: the old generators, `NAMES`, `randomAnswer`, and the inline client request generator.
  - Replaced by `validAnswer` with `ANSWER_FAULTS` and `validRequest` with `REQUEST_FAULTS`.
  - Both test titles changed. They now name the seed and "valid but for one fault each".
  - The seeds changed from 855 001 / 855 002 to 865 001 / 865 002.
  - `goodServer()` now takes a `reached` set and has an `upgrade` handler. It answers as before.
  - The client test's `exchange(...)` result is now read and counted.
  - Every old assertion is kept unchanged: `faults` empty, every spy uncalled, the good request starts with `HTTP/1.1 200 ` (and, upstream, ends with `good`), `statuses.size > 3`, and `p.stats().requests > 100`. Two new floor assertions were added.

## NEEDS A RULING
1. **Data after a request's own `Connection: close` aborts that request with the fixed 403.** Found by the fuzz, client seed 865 002. The case is "a private request pipelined after"; 18 of 32 such cases got this.
   - **What happens.** A valid plain request carries `Connection: close` and is followed by more bytes on the same connection (in the fuzz, a second request). Node's parser refuses the extra bytes ("data after Connection: close") and emits `clientError`.
   - The proxy's `clientError` handler (proxy.ts, `server.on("clientError", …)`) writes its fixed 403 and destroys the socket, while the first request is still waiting for its lookup.
   - The first request therefore never reaches its server, and the client gets a 403.
   - **Reproduced** with a probe on loopback, removed by its exact name: `GET http://good.example:<p>/c1` with `Connection: close`, then `GET http://10.0.0.1/` → `HTTP/1.1 403`, nothing reached. The same POST → 403. Without `Connection: close` and as an upgrade, the first request reaches its server.
   - **Identical on 674d271.** I put 674d271's proxy.ts in place, ran the probe, and restored the file with `git checkout`. So this round did not cause it.
   - **What it costs.**
     - No private address is reached, nothing is thrown, and nothing is logged.
     - Only a client that breaks HTTP/1.1 can cause it, and only against its own connection. A browser never sends data after its own `Connection: close`, and Chrome does not pipeline.
     - Node's default `clientError` writes its 400 only when no response is pending (`!socket._httpMessage`). The proxy's handler writes even when one is.
   - **Options:**
     - (a) accept and list it;
     - (b) in `clientError`, write the 403 only when no response is pending on that socket, otherwise only destroy it.
   - **Recommendation: (a).** Fixed nothing, as the brief says.
   - Related, also on 674d271: a private request pipelined after a good keep-alive request gets no 403 of its own. The client gets the 200, then the connection ends at the idle time-out. Robustness only.
2. **The bound of `stats().refused` is `maxRequests + 1` keys** (51 × 2,113 in the worst case), not 50 × 2,113. See ruling 3. Recommendation: accept, since this is the count R858 accepted.
3. **A caller that leaves out `maxBytes` or `maxRequests`** (the types require both) now gets no limit. Every comparison with `undefined` is false. Before this round, a value on `Object.prototype` would have been used. The ruling says nothing is read through a prototype, so I did not invent a default. If wanted, a missing or non-number limit could fail closed (refuse everything). Recommendation: leave it to the types.

## Runs
The test runs, each alone, in the foreground, at `nice -n 10`:

| File | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| address.test.ts | 9/9, 1.35 s | 9/9, 1.37 s | 9/9, 1.57 s |
| proxy.test.ts | 54/54, 4.70 s | 54/54, 4.79 s | 54/54, 4.95 s |
| proxy-fuzz.test.ts | 2/2, 1.96 s | 2/2, 1.97 s | 2/2, 1.90 s |

- All runs are steady. The fuzz tests take 0.5 to 0.9 s each.
- `nice -n 10 pnpm --filter @ao/library typecheck`: exit 0.
- `git status --short`: empty.

**Scratch files.** They are all in my own session scratchpad, `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/t3fix2/`. The probe test file I put in the worktree folder (`probe-fix2.test.ts`) was removed by its exact name.

## Follow-up (Ruling R872)

R872 accepted NEEDS A RULING 1 and 2 as they are. For point 3, it asked for one change: a missing limit fails closed. That change is commit **cdb8009** (`fix(library): the page proxy refuses to start without its two limits (stage 3, T3; R872)`), with the two trailers. It is not pushed, and `git status --short` is empty.

### What was built (proxy.ts)
- **`limitOf(s, name)`** (proxy.ts:192) checks one limit. It reads the field from the null-prototype copy made by `settingsOf`, so only the caller's own field counts.
- The value must be a number with `Number.isSafeInteger(v) && v > 0`. Otherwise `limitOf` throws `TypeError("<field> must be a positive safe integer")`. The message names the field and gives no value.
- **Where it is called:** proxy.ts:225-226, right after `settingsOf`. That is before the credentials and before `http.createServer`, so nothing exists that would need closing. Because `startFetchProxy` is async, the throw becomes a rejection.
- **Typing:** `maxBytes` and `maxRequests` are now plain `number`s. The three `!` assertions are gone (:299, :312, :371).
- No default was invented.

### Tests (proxy.test.ts:1703ff, "the proxy refuses to start without its two limits (R872)")
1. **Each bad value is refused.** For each field, the start rejects with a `TypeError` when the field is left out, `undefined`, `NaN`, `Infinity`, `0`, `-1`, `1.5` or `"5"`. Each time the test also checks:
   - the message contains the field's name and no digit;
   - `http.createServer` was never called;
   - `process.getActiveResourcesInfo().length` is unchanged;
   - no `uncaughtException` or `unhandledRejection` fired.
   - A control case: `maxBytes: 1, maxRequests: 1` does start.
2. **A valid value on the prototype is not used.** For each field, `Object.prototype[field] = 5` is set non-enumerable and removed in `finally`, and the caller leaves the field out. The start still rejects in a test run and with `NODE_ENV=production`, and both runs make the same checks.
- **Seen failing first,** before the product change: `maxBytes left out: expected undefined to be an instance of TypeError`, and the same for the prototype case.

### Changed lines of existing tests
These are in proxy.test.ts, in the test at :1552 ("allowLoopback, maxBytes and maxRequests on Object.prototype…").
- Its title gains "(a limit left out: no start)".
- **Removed:** two blocks.
  - `withPrototype("maxRequests", 0, …)`: start without `maxRequests`, then `get http://10.0.0.1/` → 403 and `refused` = `[private-address]`.
  - `withPrototype("maxBytes", 1, …)`: the same for `maxBytes`.
- **Replaced by** (:1561-1566): for `maxRequests` and `maxBytes`, `withPrototype(name, 5, …)` with `expect(startFetchProxy(without(…, name))).rejects.toThrow(TypeError)`.
- The `allowLoopback` block of the same test is unchanged.

### Mutations
Each was applied alone, run, and restored with `git checkout -- <file>`. The script is `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/t3fix2/mutate2.py`.

| # | Mutation | Tests failed |
|---|---|---|
| L1 | the check removed (the old behaviour) | 3 |
| L2 | the check reads the caller's object (`limitOf(o, …)`, a plain read) | 2 |
| L3 | `v < 0` (that is, `>= 0`) in place of `> 0` | 1 |
| L4 | the check on `maxBytes` only | 3 |

**A slip, corrected.** Before cdb8009, my first L1 run's `git checkout -- proxy.ts` restored the committed file and removed my uncommitted change. I re-applied the change, saw `proxy.test.ts` pass 56/56 and the typecheck exit 0, committed, and only then ran the mutations.

### Runs
Each test run was alone, in the foreground, at `nice -n 10`:

| File | Runs | Result | Time |
|---|---|---|---|
| proxy.test.ts | 3 | 56/56 each | 4.72 s, 5.05 s, 4.79 s |
| proxy-fuzz.test.ts | 1 | 2/2 | 1.80 s |
| address.test.ts | 1 | 9/9 | 1.42 s |

- The typecheck exits 0.
- **One earlier time-out.** In the run that showed the new tests failing, before the product change, the existing test "a tunnel that carries nothing ends after the idle time-out…" timed out at 120 s once. That test comes earlier in the file than anything I changed. It passed in all five later runs of the file, so I take it as load on the shared machine.
