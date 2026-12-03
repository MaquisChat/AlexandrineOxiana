# Task P2S3-T3 fix round — second look

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2s3-t3`, fix round `f70e711..674d271`. I changed no product code and committed nothing. Each probe file was run and then removed by its exact name. Each mutation was applied alone and restored with `git checkout -- <file>`. My scratch files were removed by exact name. `git status --short` is empty.

**Verdict: READY WITH FIXES.**

The fix round does what the ten rulings ask. Nothing I sent made the proxy throw, reject or log. No probe reached a private address. The address rule agrees with the shell's Rust rule on every address I tried.

What remains:
- one Important finding about the browser, which belongs to Task 4 and NEEDS A RULING;
- six Minor findings, of which two (M1 and M3) are a few lines each and worth fixing in this task.

Counts: 0 Critical, 1 Important (NEEDS A RULING, Task 4), 6 Minor.

## Findings

### Important

**I1. The browser sends the proxy's user name and password to any web server that asks with a 401.** NEEDS A RULING (Task 4, not this task's code).
- **Probe.** Real Chromium, launched with the plan's arguments and `proxy: { server, username, password }` as plan line 61 chooses. The page went to a plain-http "public" origin whose `/auth401` route answers `401` with `WWW-Authenticate: Basic`. The browser asked again, this time with `Authorization: Basic <base64 of the proxy's user:password>`. The origin received that value, and it is exactly the proxy's credentials.
- **Cause.** Playwright 1.63 turns launch-level proxy credentials into `httpCredentials` with no origin (`authenticateProxyViaCredentials`). Its `Fetch.authRequired` handler then answers every challenge with them, the server's as well as the proxy's. The same would happen inside an https tunnel.
- **The 407 path is safe.** An origin's 407 reaches the browser as the fixed 502, and no dialog opens.
- **What a stranger's page gains today.** It learns this capture's proxy credentials. That gives it nothing new, because the proxy listens only on 127.0.0.1 and refuses every loopback target. But it removes the second lock (R851's random credentials) against any local process and against any later bypass.
- **Options:**
  - (a) Task 4 does not give the credentials to Playwright. It answers `Fetch.authRequired` itself through a CDP session: the credentials only when `authChallenge.source === "Proxy"`, and `CancelAuth` for a server's challenge.
  - (b) Accept it and record it for the final review.
- **Recommendation: (a).** Add a Task 4 browser test: an origin's 401 never receives an `Authorization` header.

### Minor

**M1. An upstream `101` with `Upgrade` sent to a plain request leaves the browser with no answer until the idle time-out (30 s).**
- Where: proxy.ts:464-466. On the plain path, the proxy answers 502 for an upstream close only before the connect.
- Node's client destroys the upstream socket when such an answer arrives. It emits no `error` and no `response`, so nothing ends the exchange.
- Probe: with the idle time-out shortened to 3 s, the client was closed with 0 bytes after 3,009 ms.
- What a page gains: nothing it could not get by staying silent. But ruling 1's "ends that one exchange" holds here only through the idle time-out.
- Fix: when `up` closes and `!res.headersSent`, call `x.fail()`.

**M2. A complete answer followed by stray bytes is lost whole.**
- This covers a `HEAD` answer that carries a body, and a `204` that carries a body. The client gets the connection closed with 0 bytes.
- Where: proxy.ts:390-400 and :481. `writeHead` has already stored the head. Then the parse error on the stray bytes reaches `x.fail`, and `x.fail` destroys the client before the head is written.
- A `304` with `Content-Length` and no body is fine.
- Robustness only.

**M3. The `NODE_ENV` gate can be bypassed through `Object.prototype`.**
- Where: proxy.ts:179, `const t = … ? o : {}`. Reads such as `t.testOnlyPublicLoopbackPorts` fall through to `Object.prototype`.
- Probe: with `NODE_ENV=production` and `Object.prototype.testOnlyPublicLoopbackPorts = [port]`, a loopback server on that port answered 200 through the proxy.
- What it needs: a prototype-pollution bug somewhere else in the same service process. A JSON merge is enough to set an array. With one, it becomes a route to a loopback service.
- Related: `o.allowLoopback`, `o.maxBytes` and `o.maxRequests` are read live. A caller that changes its options object after the start changes the rule. Probe: 403 before the change, a connect attempt after it.
- The module offers no switch of its own: neither an option, an environment variable, a header nor a property of the returned object.
- Fix: `Object.create(null)` for the production branch, and copy the needed fields once at the call.

**M4. The fuzz is mostly refused at the door.** (Check 8; this is test quality.)
- Upstream fuzz: of 1,000 answers, 986 end as the fixed 502 and only 12 are passed on to the client.
- Client fuzz: 168 of 1,000 requests get past Node's parser and the credentials, and only 5 reach an upstream. 881 get a 403, mostly from `clientError`.
- Its check `statuses.size > 3` would pass with almost nothing reaching `writeHead`.
- Recommendation: draw mostly valid frames with one fault each, and assert a minimum number of passed answers.

**M5. Two test gaps found by surviving mutations** (table below).
- **S21:** a 407 without `Proxy-Authenticate` is passed on, yet no test fails. Ruling 7 says a 407 is never passed on, but every 407 row carries the header.
- **S14:** with `tally(client)` removed from the start of the request handler, no test fails. Nothing pins that the head of a request answered 407 or 403 is counted.

**M6. Some request bytes are never counted, in bytes or in requests.**
- Node answers an HTTP/1.1 request without `Host` with its own `400`, before the proxy's handler runs (`requireHostHeader`).
- A request the parser refuses goes to `clientError`.
- Neither is tallied. Chrome always sends `Host`, so only a local process can do this, at most 16 KB a connection. Noted only.

## The points already ruled (R858), tested

- **The per-key cap.**
  - With `maxRequests: 50` and 300 refused requests, `stats().refused` held 51 entries. Keys 0 and 49 answer their refusal; keys 50 and 299 answer `undefined`.
  - **The largest memory is about 96 MB, not the 32 MB of the fix report.** The URL serializer percent-encodes `"`, `<`, `>`, `{`, `}` and the backtick, and Node's parser lets those characters in. A 16,000-character path becomes a key of 48,022 characters, and the cap is 2,000 keys. `stats().refused` holds the same strings.
  - **A page cannot use the cap to hide the pasted page's own key.** That request is the first. Its redirect hops are let through and take no room in the record, and a refused hop is recorded at once. No script of the page runs before then.
- **Non-101 answers to an upgrade.** About 60 answer shapes each got the fixed 502. Every 101 form got a `101` head written by the proxy, without `Proxy-Authenticate`.
- **`stats()` shape.** It is unchanged. No guarded fault added an entry.
- **The reason phrase.**
  - The `\x01`, `\x7f` and `\xe9` rows each reached the client as exactly `HTTP/1.1 200 OK` with `Content-Length: 2` and the body `hi`.
  - So did a phrase of 8,000 bytes of `\x80`, and a phrase with a NUL.
  - A status of 999 gives `HTTP/1.1 999 ` (empty phrase).
  - No byte of an upstream phrase can reach the status line: it is always `phraseOf(status)`.

## Check 1: what changed

- `git diff --stat 4f3a401..674d271` lists only the five page-fetch files. The lockfile, the package's `package.json` and its index are unchanged.
- The two tables copied from the Rust are untouched. Lines were only added to the test's plain CIDR lists and as a third table.
- Ruling 9 is not built: no NAT64 prefix work, no connection cap, Node's header size kept.
- **Removed or changed test lines:**
  - `HTTP/1.1 200 Fine` became `HTTP/1.1 200 OK`, as R858 rules.
  - In the old `isMainRefused` test, three answers changed from `private-address` or `undefined` to `too-many-requests`, and the `too-many-requests` entry is now `mainFrame: true`, as ruling 2 asks. The `stats().refused` assertion is still exact.
  - No assertion was weakened.

## Check 2: the handlers and their guard (proxy.ts)

| Handler | Guard |
|---|---|
| server `request` (:426), `upgrade` (:515), `connect` (:589) | shield over the whole body; `exchangeOf` before it cannot throw |
| server `clientError` (:418), `timeout` (:415), `connection` (:416) | shield |
| server `error` (:424) | no-op |
| `track`: socket `error` / `close` (:213-214) | no-op / shield |
| `own`: client `close`, upstream `close` (:224, :235) | shield |
| `boundedResolve`: timer, both `then` callbacks; the executor | shield; the `resolve` call in try; an executor throw rejects into the `admit` chain |
| `admit` chains, all three paths (:450, :526, :601) | shielded fulfilment, rejection handler `x.fail` |
| `openUpstream`: connect timer, `connect`, `close`, idle `setTimeout`, `data` (:344-348) | shield |
| `join`: client idle, `data`, client and upstream `close` (:358-361) | shield |
| plain path: `up` close and connect; `out` error and response; `upRes` error, data and end; `req` data and end | shield; `req` / `res` `error` no-ops |
| upgrade path: `out` error, response and upgrade; `up` connect and close | shield; `upRes` error no-op |
| stream `pipe` internals, Node's `connectionsCheckingInterval` | Node's own; no synchronous throw path found |
| `close()`, `stats()`, `isMainRefused()` | called by the app; `isMainRefused` parses inside a try |

No handler that runs on foreign input is unguarded.

**My own hostile inputs** (two probes, with spies on `uncaughtException`, `unhandledRejection`, every console method, stderr and `emitWarning`): zero events, zero console calls, the private listener 0 connections, no `Timeout` left after `close()`, and a good request still served. They covered:
- `HTTP/0.9` answers, `HTTP/2` prefaces and frames;
- 3,000 × `100` then a 200; `103` carrying `Proxy-Authenticate`; a `100` alone; a `101` with and without `Upgrade`; status 199, 999, 1000, 20 and -20;
- `204` / `304` / `HEAD` answers with a body;
- `Content-Length` twice (same and different values), as a list, negative, huge and `+2`;
- `Transfer-Encoding` twice, and with `Content-Length`; trailers, bad trailers, chunk extensions with control bytes, a huge chunk size;
- obsolete line folding; odd header-name bytes; NUL in a value; LF-only line ends; a 90 KB header; 3,000 headers;
- answers split one byte per packet; a reset at every byte offset 0 to 40 of a small answer; an answer sent before a 300 KB POST body;
- two answers on one connection;
- every one of these on the upgrade path as well;
- client requests:
  - a 16.4 KB request line, `OPTIONS *`, an `HTTP/2` preface;
  - an upgrade with a body, a CONNECT with a body;
  - requests pipelined after an accepted and after a refused CONNECT, and a private request pipelined after a good one (it got 403);
  - user info; an https absolute URI; `Transfer-Encoding` twice; a request sent one byte at a time; a half-close;
  - all 34 of Node's methods plus `PRI`, `FOO` and `QUERY`;
- five exchanges in flight during `close()`.

## Check 3: `isMainRefused`

- The reviewer's two probes, and the later-refusal case, pass in the tests and in my probe.
- Keys are consistent for default ports, upper case, trailing dots (kept as a different address), both IPv6 spellings, `http` against `https` (separate namespaces), fragments and queries.
- **One collision:** `CONNECT a%2eb:443` is looked up as `a%2eb` but recorded under `connect a.b:443`, so `isMainRefused("https://a.b/")` answers `unresolved`. Chrome never sends such an authority (it canonicalises hosts), so this is noted only.

## Check 4: the gate

- With `NODE_ENV` unset, `production`, `development`, `TEST`, ` test` and `test `, every option is without effect:
  - the loopback port and the extra port are refused as `port`;
  - `server.timeout` is 30,000 and `headersTimeout` 10,000;
  - the connect seam is called 0 times.
- The variable is read at each call.
- The bypass through `Object.prototype` is M3.

## Check 5: the seven ranges

- **Against the Rust rule.** I compared 200,872 addresses: 872 boundaries (first, last and both neighbours) of my own table of 20 IPv4 and 27 IPv6 ranges, each IPv4 one in six forms (plain, mapped, compatible and NAT64, in dotted and hex spelling), plus 200,000 seeded random addresses. The Rust `address_allowed` at 56dbf89 (copied by script, built with `rustc`, already carrying FR-829) and the port agree on all of them, with `allowLoopback` false and true. All 99 addresses of the three Rust tests agree too.
- **Against the old port.** The old port (f70e711) and the new one differ on 5,845 addresses. Every one goes from allowed (both ways) to refused (both ways), and every one lies inside the seven ranges or their mapped, compatible or NAT64 forms.

## Check 6: the earlier survivors, and the browser

- **The review's survivors are all killed now:**
  - R6: 1 test fails;
  - R9: 3;
  - R10: 2;
  - R17: 1;
  - R19: 1;
  - R23: 1.
- **The plain-http upstream ends when its client leaves:** M2 of the review is fixed, and my S16 run confirms it.
- **The header time-out** cuts a dribbled header. A slow but honest client loses a head that takes more than 10 s, and gets a 403. Chrome writes its head at once.
- **An upstream 407** gets the fixed 502 on the plain path and on the upgrade path. `Proxy-Authenticate` did not reach the client in a 200, a 101, a 103 or a trailer, in either letter case.
- **Through Chromium:**
  - the public page loaded with status 200;
  - the private server counted **0 connections** across 20 routes, and the UDP canary got 0 packets. The routes were img (name, literal, localhost, `[::1]`), script, stylesheet, preconnect, dns-prefetch, iframe, a 302 in an iframe, meta refresh, form post, fetch ×5 (including https), XHR, ws, wss, EventSource, sendBeacon, and WebRTC STUN and TURN-TCP;
  - the main frame to the private server came back as a 403 page, and `isMainRefused` answered `private-address`;
  - over https the navigation failed with `ERR_TUNNEL_CONNECTION_FAILED`, and `isMainRefused` answered `private-address`;
  - an origin's 407 came back as a 502 with no dialog. Its 401 leaks the credentials: see I1.

## Check 7: my own mutations

Each was applied alone, run, and restored.

| # | Mutation | Result |
|---|---|---|
| S1 | guard removed from the plain path's `admit` fulfilment | survived: equivalent today (nothing in it can throw on foreign input) |
| S2 | guard removed from the upgrade path's `out` upgrade handler | survived: equivalent today |
| S3 | guard removed from `clientError` | survived: equivalent today |
| S4 | the guard swallows the throw but writes no 502 | killed (4 tests) |
| S5 | the record's cap `<` becomes `<=` | killed (1) |
| S6 | held keys not updated once the cap is reached | killed (3) |
| S7 | gate removed for `resolveMs` only | killed (1) |
| S8 | 192.88.99.0/24 widened to /23 | killed (2) |
| S9 | 2001:2::/48 narrowed to /49 | killed (2) |
| S10 | 3fff::/20 narrowed to /21 | killed (2) |
| S11 | the `Proxy-Authenticate` filter made case-sensitive | killed (1) |
| S12 | the header time-out ignores the seam | killed (1) |
| S13 | `own` does not end an upstream whose client is already gone | survived: near-equivalent (`admit`'s "gone" check and the connect handler's check cover it) |
| S14 | the request head not tallied at the start of the request handler | **survived: test gap (M5).** The head of a 407 or 403 answer goes uncounted, at most 16 KB a request. |
| S15 | `tally` keeps counting after the overflow | killed (2) |
| S16 | `fail` does not destroy the upstream | survived: equivalent (`own` ends it when the client closes) |
| S17 | `passable` lower bound set to 0 | survived: equivalent (`writeHead` throws, and the guard answers 502) |
| S18 | `admit`'s "gone" check removed | killed (2) |
| S19 | `isMainRefused`: https default port taken as 80 | killed (1) |
| S20 | `too-much-data` counted in `stats()` on every request | killed (2) |
| S21 | a 407 passed on when it has no `Proxy-Authenticate` | **survived: test gap (M5).** Chrome would take it as the proxy's own 407 and fail the request. |
| S22 | `boundedResolve`'s `finished` guard removed | survived: equivalent |

Totals: 13 killed, 9 survived (7 equivalent, 2 test gaps).

## Check 8: the runs

Each file was run three times in the foreground at `nice -n 10`:

| File | Each run | Time |
|---|---|---|
| address.test.ts | 9/9 | 1.4 to 1.5 s |
| proxy.test.ts | 42/42 | 4.7 to 5.0 s |
| proxy-fuzz.test.ts | 2/2 | 2.3 to 2.8 s (the fuzz tests themselves take about 2 s) |

All are steady. Typecheck exits 0. How far the fuzz reaches is M4.

## Not checked

- macOS.
- The system resolver for names outside the hosts file (no DNS left this machine).
- IPv6 loopback (`::1`).
- How Chrome treats a `101` sent to a plain request (M1); I checked only that the proxy leaves the client waiting.
- Service workers in the browser: the plan blocks them, and I did not probe them.
- The real NAT64/DNS64 case (N2, not built).
- Timing of the credential comparison.
