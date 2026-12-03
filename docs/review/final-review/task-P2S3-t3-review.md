# Task P2S3-T3 — adversarial review (address rule and filtering proxy)

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2s3-t3`, range `4f3a401..f70e711`. I changed no product code and committed nothing. Every probe file was removed by its exact name, every mutation was restored with `git checkout -- <file>`, and `git status --short` is empty.

**Verdict: NOT READY.** The fix is small. There is one Critical finding: any web server the page touches can crash the service process. Fix C1 and add its test, and the change is ready. The address rule itself held against everything I tried, and no probe reached a private address.

Counts: 1 Critical, 1 Important, 5 Minor, 2 NEEDS A RULING (both are gaps in the shell's own rule, not faults of the port).

## Findings

### Critical

**C1. A stranger's server can crash the service with one plain-http answer.**
- Where: `proxy.ts:378`, `res.writeHead(upRes.statusCode ?? 502, upRes.statusMessage, upRes.rawHeaders)`. It runs inside the upstream `response` handler, and nothing catches its throw.
- What triggers it: Node's client parser accepts some answers that `writeHead` then refuses:
  - a status below 100 (`HTTP/1.1 099 x` or `HTTP/1.1 000 x`) throws `ERR_HTTP_INVALID_STATUS_CODE`;
  - a control character in the reason phrase (`200 O\x01K`, `200 O\x7fK`) throws `ERR_INVALID_CHAR`.
- Probe: a raw TCP "public" upstream sent each answer to an absolute-URI GET through the proxy. The probe's `process.on("uncaughtException")` listener caught the error 4 times out of 4, and the client got no answer.
- What it reaches: in the app's one service process, an uncaught exception takes the whole app down. Any pasted page, or any image or script inside it, can do this at will.
- Header values with DEL are refused by the parser first (the client gets a 502), so they are safe. Client-side request headers with control characters get a 403 from `clientError`, also safe.
- Fix:
  - Guard the `writeHead`: either check that the status is between 100 and 999 and that the reason phrase is valid, or wrap the call in try/catch. On failure, answer 502 if nothing has been sent yet, otherwise destroy the client.
  - Better: also catch any synchronous throw in the `connect` and `response` handlers. `http.request` at :356 could throw the same way if a future Node accepts a header value that its outgoing check refuses.
  - Add a test with the four answers above and an `uncaughtException` spy.

### Important

**I1. `isMainRefused` can report a refused page as fine, or a fine page as refused** (answering ruled point 3). The code is at proxy.ts:175-182, :235-241 and :472-485.
- Only the FIRST outcome per key is kept. Some refusals are never recorded per key:
  - `too-much-data` is never recorded per key (:234);
  - `too-many-requests` is recorded only once in total (:236-239).
- Probe results:
  - (a) A CONNECT to `flip.example:443` was let through, then a second CONNECT to the same name was refused when the resolver's answer became private. `isMainRefused("https://flip.example/")` answered `undefined`.
  - (b) With `maxRequests: 3`, the fourth request (b) recorded `too-many-requests`. The fifth (c) was refused with nothing recorded, and `isMainRefused("http://c.example/")` answered `undefined`.
- The reverse also follows from the same code (by reading). Suppose a sub-resource's tunnel to the page's own https host:port is refused first, for example by a resolver time-out (`unresolved`), and the main frame later loads. Then `isMainRefused` reports the page as refused.
- What it reaches: no network. It decides which ending and sentence Task 4 shows: a refused page shown as "loaded with an error", or a loaded page shown as refused.
- Through the real browser, a refused plain-http main frame arrives as an ordinary page with status 403. Task 4 therefore cannot tell it from the origin's own 403 except through `isMainRefused`, which makes this contract the only signal.
- NEEDS A RULING. Options:
  - (a) Record every refusal under its key, and have `isMainRefused` answer the LAST refusal for a main key, recording `too-much-data` and `too-many-requests` per key too;
  - (b) keep first-outcome and have Task 4 also treat a navigation error or a 403 as "refused" when any refusal exists for the key;
  - (c) accept as is.
- **Recommendation: (a).** It is a few lines.

### Minor

- **M1. Seven of my 24 mutations survived** (see the table):
  - R6: the byte limit's boundary.
  - R9 and R10: each of the two idle time-outs alone. Each covers for the other, so the test cannot see one go missing.
  - R17 and R23: a resolve timer survives `close()` or an answer, for up to 10 s. No test pins "no timer keeps the process alive".
  - R19: the plain-http connect handler ignores a client that left. The request is then still sent to the checked upstream after the client has gone. The address was checked, so this is a test gap rather than a hole.
  - R18: `track` after close, which is effectively equivalent.
- **M2. In the plain-http path, a client that leaves after its request went upstream does not end the upstream** (proxy.ts:344-385, found by reading). Nothing ties the client's `close` to `up`. The upstream lingers until its own idle time-out (30 s) or `close()`. Bounded, but a page that cancels many requests holds that many sockets.
- **M3. A header block that never ends is bounded only by Node's defaults:** 16 KB `maxHeaderSize`, and a `headersTimeout` of 60 s that is not set explicitly. Its bytes are not counted toward `maxBytes`. Probe: a header dribbled every 100 ms with a 400 ms idle setting was still open after 5 s. I recommend setting `server.headersTimeout` to a named constant.
- **M4. An upstream 407 with `Proxy-Authenticate` is passed to the browser unchanged** (probe A). For plain http, Chrome may take it as the PROXY's challenge. I did not try this in the browser. The likely effect is a failed page, not a leak. Consider answering 502 for an upstream 407.
- **M5. There is no cap on simultaneous client connections.** 2,000 slow clients were held at a cost of 17 MB RSS, all ended by `close()`, while a second proxy still served. Only local processes can reach the port, and Chrome itself caps its connections per proxy. Noted only.

### NEEDS A RULING (the shell's own rule; not the port's fault)

**N1. Special-purpose ranges that `address_allowed` (Rust and port alike) lets through.** Each was confirmed at its first and last address by probe.
- IPv4:
  - 192.88.99.0/24, the deprecated 6to4 relay anycast: could reach a 6to4 relay;
  - 192.31.196.0/24, 192.52.193.0/24 and 192.175.48.0/24: globally reachable by IANA, harmless.
- IPv6:
  - 100::/64 (discard-only) and 100:0:0:1::/64 (dummy prefix);
  - 2001:1::/48 (PCP, TURN and DNS-SD anycast) and 2001:2::/48 (benchmarking);
  - 2001:3::/32, 2001:4:112::/48, 2001:20::/28, 2001:30::/28 and 2620:4f:8000::/48: globally reachable;
  - 2001:10::/28 (deprecated ORCHID);
  - 3fff::/20 (documentation, RFC 9637);
  - 5f00::/16 (SRv6 SIDs).
- What they could reach: on a home network, normally nothing. In a lab or operator network that routes benchmarking, documentation or SRv6 space (2001:2::/48, 3fff::/20, 5f00::/16), a local device.
- Recommendation: add 192.88.99.0/24, 100::/64, 2001:2::/48, 2001:10::/28, 3fff::/20 and 5f00::/16 to the shell's rule and the port in one change, with rows in both tables. The cost is near zero.

**N2. DNS64 with a network-specific NAT64 prefix** (by reading; it cannot be probed on loopback).
- On an IPv6-only network whose DNS64 uses a prefix other than 64:ff9b::/96, a name whose A record is 192.168.1.1 comes back as `<prefix>::c0a8:101`. The rule sees an ordinary public IPv6 address, and the NAT64 gateway then connects to 192.168.1.1 on its IPv4 side. In an enterprise NAT64 that side can be the office network.
- The shell has the same gap.
- Options:
  - (a) accept and list it for the final review;
  - (b) learn the local prefix (RFC 7050, `ipv4only.arpa`) and apply the IPv4 rule to the embedded address.
- **Recommendation: (a) now, (b) later.**

## Press points: what I proved

1. **The rule against an independent source.**
   - My own table had 18 IPv4 and 23 IPv6 special-purpose ranges, from the IANA registries and Rust's std documentation.
   - I checked the first and last address of each range, with `allowLoopback` false and true, plus the neighbours outside each range, plus 17 embedded forms (mapped, compatible, NAT64, SIIT).
   - Zero mismatches. The ranges the shell lets through are listed under N1.
2. **Parser differentials.**
   - 29 hand-picked odd spellings, plus 20,000 random IPv6 spellings with random `::` placement, upper case, leading zeros and dotted IPv4 tails, compared against the canonical form: 0 throws and 0 differences.
   - The proxy treats a host as a literal only when `net.isIP` says so. Everything else goes to the resolver, and only the resolver's answer is checked and connected to, by IP literal with lookups disabled.
   - Through the proxy, every numeric, octal, hexadecimal, short, trailing-dot, mapped and `[::1]` spelling of loopback was refused, both as an absolute URI and as CONNECT. The private listener counted 0 connections.
   - No spelling connected anywhere other than where it was checked.
3. **Every request on a connection is checked.**
   - Keep-alive: an allowed request then a private one got 200 then 403. Pipelined allowed, private, private got 200, 403, close. Private connections: 0.
   - When the URI and the `Host` header disagree, the URI is checked and connected to, and the upstream sees the client's `Host` unchanged.
   - Refused: user info, backslash, fragment before `@`, encoded dot, empty host, ports 0, 65536 and `80abc`.
   - `Transfer-Encoding` together with `Content-Length` got 403. `Expect: 100-continue` works.
   - Inside a tunnel the bytes are opaque, by construction (a raw pipe to the checked address).
4. **What leaves toward strangers' servers.**
   - `Proxy-Authorization` (any case, duplicated) and `Proxy-Connection` never reached the upstream, on the plain path or the upgrade path.
   - Nothing is added (`Via`, `X-Forwarded-For` and `Forwarded` are all absent).
   - The fixed answers are constants.
5. **DNS.**
   - One lookup per request. A resolver that flips its answer was connected only to its first, checked answer, and later calls were refused.
   - Refused, nothing connected: trailing space or newline, a zone id, an empty string, a name, a non-array, a number, leading zeros, a NUL, an object, a public address mixed with a private one, a mapped private address, a NAT64 private address.
   - The resolver receives the name lowercased and keeps a trailing dot. Non-ASCII in the request line is refused by the parser.
   - Throw, hang and empty answers were already covered by the builder's tests.
6. **Credentials and listener.**
   - The proxy listens on 127.0.0.1 only.
   - Answered 407 with nothing resolved or connected: a missing header, Bearer, a 16 KB value, a password with a NUL appended, a corrupted value. The same holds for CONNECT and upgrade without credentials.
   - Case and whitespace variants of `Basic` are accepted, which is harmless.
7. **close() and the limits.**
   - 200 start/close cycles leaked no handles.
   - A close during an in-flight connect connected nothing, both through the seam and in a 20-tunnel race with the real `net.connect`.
   - `maxBytes` is enforced through an upgrade, and the headers of unauthenticated requests are counted.
   - 2,000 slow clients: see M5. Leftover timers: see M1.
8. **It never crashes the service.** It does crash it, by C1. Apart from that, resets, half-closes and destroys of the client at six moments across five request kinds, during the lookup, during a half-written header, mid-body upstream resets and during `close()` were all silent: nothing uncaught, nothing logged.
9. **Through a real browser** (Chromium through the proxy, with the plan's arguments).
   - The fixture page loaded with status 200.
   - The private server counted **0 connections** after all of these: img, script, stylesheet, preconnect, dns-prefetch, iframe, a 302 in an iframe, meta refresh, form post, `fetch` (also to `localhost:P`, `[::1]:P` and https), XHR, WebSocket, EventSource, sendBeacon, a service worker (and its fetch), WebRTC with STUN on a UDP canary (0 packets) and TURN over TCP at the private port.
   - The proxy recorded 17 private-address refusals. A main-frame navigation to the private server came back as a page with status 403, and `isMainRefused` answered `private-address`.
   - Nothing bypassed the proxy. The `::1` canary could not bind (this machine has no IPv6 loopback).
10. **The tests themselves.** 24 mutations of my own (table below): 17 killed, 7 survived. Three runs of each test file: address 8/8 and proxy 27/27 every time (proxy 3.2-3.7 s), so they are steady. Typecheck is clean.

## Mutation table (each alone, restored with `git checkout -- <file>`)

| # | Mutation | Result |
|---|---|---|
| R1 | `ips.every` → `ips.some` | killed |
| R2 | a literal host let through without the check | killed (6 tests) |
| R3 | `Proxy-Connection` passed on | killed |
| R4 | upgrade path skips credentials | killed |
| R5 | CONNECT skips credentials | killed |
| R6 | byte limit `>` instead of `>=` | **survived** |
| R7 | upstream socket bytes not counted | killed |
| R8 | refused-by-port requests not counted toward `maxRequests` | killed |
| R9 | upstream idle time-out never armed | **survived** |
| R10 | `server.timeout` not set | **survived** |
| R11 | 240/4 read as `> 240` | killed |
| R12 | 192.0.2/24 dropped | killed |
| R13 | 198.51.100 → .101 | killed |
| R14 | fec0::/10 not refused | killed |
| R15 | SIIT not refused | killed |
| R16 | IPv4-compatible ::/96 not unwrapped | killed |
| R17 | `close()` does not cancel pending lookups | **survived** |
| R18 | `track()` accepts sockets after close | **survived** (near-equivalent) |
| R19 | plain-http connect ignores close or a client that left | **survived** |
| R20 | `Host` always added from the URL | killed |
| R21 | 8080 a page port | killed |
| R22 | mapped 127/8 not unwrapped | killed |
| R23 | resolve timer not cleared on answer | **survived** |
| R24 | connect timer not cleared on connect | killed |

## Not checked

- The real system resolver for names outside the hosts file (I sent no DNS queries off this machine); punycode and 254-character names reached only the stand-in resolver.
- IPv6 loopback bypass: there is no `::1` on this machine.
- An upstream 407 in the real browser (M4).
- DNS64/NAT64 behaviour (N2).
- Timing measurements of the credential comparison: it is constant-time by construction (sha256 digests compared with `timingSafeEqual`), not measured.
- macOS.
