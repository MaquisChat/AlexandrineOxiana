# Task P2S3-T3 report — the address rule and the filtering proxy

Worktree `/home/user/AlexandrineOxiana/.claude/worktrees/p2s3-t3`, branch `p2s3-t3-address-proxy`, base `r24-join` (4f3a401). Not pushed.

**Status: DONE_WITH_CONCERNS** (concerns: the NEEDS A RULING items below). Head commit **f70e711**.

Commits (each ends with the two trailers from the brief):
- d0769dd: the address rule and its tests
- 2eaed64: the proxy and its tests
- b0ab75c: removed a redundant zone-id line in the proxy (a mutation showed no test depended on it, because the rule itself refuses zone ids)
- f70e711: a test for a client that leaves during the lookup; the two sleeps in the tests replaced by barriers

`git diff --stat 4f3a401..HEAD` shows the four files only (address.ts 110, address.test.ts 229, proxy.ts 493, proxy.test.ts 961). The lockfile is unchanged, no dependency was added, nothing is exported from the package index, and `git status --short` is empty.

## What was built (file:line), ruling by ruling

`packages/library/src/capture/page-fetch/address.ts`
- `PAGE_FETCH_PORTS` is frozen `[80, 443]` (:17).
- `addressAllowed(ip, allowLoopback)` (:88) is the shell's `address_allowed`, ported line by line, with `v4Allowed` doing the work of `v4_allowed`. Rust's predicates are spelled out:
  - `is_loopback` is 127/8 (v4) and ::1 (v6).
  - `is_private` is 10/8, 172.16/12 and 192.168/16.
  - `is_link_local` is 169.254/16.
  - `is_unspecified` is 0.0.0.0 (v4) and :: (v6).
  - `is_multicast` is 224/4 (v4) and ff00::/8 (v6).
  - `is_broadcast` is 255.255.255.255.
  - `to_ipv4_mapped` is ::ffff:0:0/96 only.
  - The checks run in the same order as the Rust: mapped first, then loopback, then fc00::/7, fe80::/10, fec0::/10, then the transition forms, then compatible (::/96) and 64:ff9b::/96 by the IPv4 rule.
- The input is ONE address in standard text. Anything else returns false, as Rust's `parse::<IpAddr>()` would refuse it: a name, decimal/octal/hex/short IPv4 spellings, a zone id, brackets, a port. That includes `%` in `v6Segments`.

`packages/library/src/capture/page-fetch/proxy.ts`
- **R1 (no browser, no playwright).** Nothing of the kind exists. The tests are plain Node raw-socket clients: absolute-URI GET, CONNECT, a 302 followed through the proxy, and `Upgrade: websocket` both as plain http and inside a tunnel.
- **R2 (resolved addresses, not host text).**
  - `admit` (:232): a strict IP literal (`net.isIP`) is checked as it is. Anything else, including `0x7f.1`, `2130706433`, `localhost.` and trailing-dot names, goes to the resolver, and EVERY answer must pass (`ips.every`, :249).
  - For absolute URIs the WHATWG URL parser already turns numeric spellings into dotted IPv4. For CONNECT the raw text goes to the resolver.
  - Zone ids are refused by the rule.
  - An empty, failed, malformed or late answer gives `unresolved`. The wait is bounded by `PROXY_RESOLVE_TIMEOUT_MS = 10_000` (:24, :205).
- **R3 (one lookup, connect to it).**
  - There is one `boundedResolve` per request.
  - `openUpstream(ip)` (:255) connects to `ips[0]`, the IP literal. `defaultConnect` (:78) passes a `lookup` that refuses any lookup.
  - Plain http connects first and then hands the connected socket to `http.request({createConnection})`, with no agent and the client's own `Host`. Each request gets a fresh upstream, so nothing is reused.
  - Nothing inside a tunnel is read or rewritten.
- **R4 (only CONNECT and absolute-URI http, on the page ports).** `authorityTarget` (:83) and `absoluteTarget` (:92) parse the target. Anything else is refused as `scheme`. A port outside the set is refused as `port`, before any lookup. The fixed answers are 403, 407 and 502, with no body and no host (:65-67). A request the parser cannot read gets the same 403 from `clientError` (:307) and is NOT recorded, because its credentials are unknown.
- **R5 (credentials).**
  - The user name and password are `randomBytes(16)` hex each (:121-122).
  - `authorized` (:184) compares sha256 digests with `timingSafeEqual`.
  - Without credentials the answer is 407 with `Proxy-Authenticate`, before anything is counted, resolved or connected.
  - The proxy listens on `127.0.0.1:0` (:456).
- **R6 (close).** `close()` (:486) stops listening, destroys every tracked socket (client and upstream) and cancels pending lookups, all synchronously. `admit` re-checks after the lookup (:247), and `track` destroys any socket that arrives after close.
- **R7 (limits).**
  - `tally` (:161) counts `bytesRead` deltas of client and upstream sockets, so both directions are counted. At `maxBytes` it records `too-much-data` once and `destroyAll()`; later requests get 403 and no new record.
  - `maxRequests` (:235) counts every authenticated request and CONNECT, records `too-many-requests` once and refuses the rest.
  - `PROXY_CONNECT_TIMEOUT_MS = 10_000` (:20, applied at :258) and `PROXY_IDLE_TIMEOUT_MS = 30_000` (:22, applied at :261, :268 and `server.timeout` :303).
- **R8 (silence).** There is no console or logger anywhere, and every socket, request, response and server error handler swallows its error. Only `Proxy-Authorization` and `Proxy-Connection` are dropped (`NOT_PASSED_ON` :68). `Host` is added only when the client sent none, and `res.sendDate = false`.
- **R9 (`isMainRefused`).** At :472; see the next section.
- **R10 (the loopback seam).** `allowLoopback` is a parameter only, and no environment variable is read. The test-only options are `testOnlyPublicLoopbackPorts`, `testOnlyExtraPorts`, `testOnlyTimeouts` and `testOnlyConnect` (:41ff). A test proves that every loopback address is refused when `allowLoopback` is false and the seam is not given.
- **R11.** Four files only; see the diff stat above.

## How `isMainRefused` decides
- The proxy keeps the outcome of the FIRST request for each address key: its refusal, or "let through".
- The keys are:
  - plain http: the absolute URL without its fragment;
  - CONNECT: `connect <host>:<port>`, with the host normalised by the URL parser.
- `isMainRefused(url)` turns the url into the same key (an `https:` url maps to the CONNECT key for its host and port, default 443) and answers that first outcome. It also marks the key as the main one: `stats().refused[i].mainFrame` is true exactly for the first-request refusal of a key passed to `isMainRefused`, worked out when `stats()` is read.
- **What Task 4 must pass:** the address it navigated to and, if it follows redirects of the main frame, each address in that redirect chain (any answer means the page itself was refused).
- Limitation: for https the proxy sees only host:port, so any refused tunnel to that host:port counts as "the page" if it was the first request for that host.

## Tests (all written first; each seen failing)
- `address.test.ts` has 8 tests.
  - Seen failing first against a stub `addressAllowed = () => true` with an unfrozen port list: 7 failed, and the 8th, the self-check of the plain reference, passed as intended.
  - Both Rust tables are copied row for row.
  - There are tests for what is not an address and for hex case and the long form.
  - The property check covers 12,000 IPv4 and 24,000 IPv6 verdicts from fixed seeds, against a CIDR-list reimplementation. IPv6 is checked in long and compressed spellings, including the embedded IPv4 forms.
- `proxy.test.ts` has 27 tests.
  - Seen failing first against a stub `startFetchProxy` that throws: 25 failed; the constant check passed.
  - The plan's nine names are present, plus tests for each ruling: door/listening; 407 (ten wrong headers, the prefix and the extension of the password included); the control with `allowLoopback` true; loopback without the seam; literals; numeric spellings through the system resolver; odd spellings decided by the resolver's answer; localhost and trailing dots; zone ids; unresolved/throws/never answers; scheme; 502; headers both ways; the missing Host header; both directions of `maxBytes`; connect time-out; idle time-out; `close()`; the client that leaves during the lookup; `isMainRefused`; silence.
  - The test added after a mutation survived (the client that leaves during the lookup) was seen failing under mutation M24.

## Time-outs and how each is tested
| Constant | Value | Test (seam) |
|---|---|---|
| `PROXY_CONNECT_TIMEOUT_MS` | 10_000 | `testOnlyConnect` returns a socket that never connects, with `connectMs: 150`. Both plain and CONNECT answer 502, and the stalled sockets are destroyed. |
| `PROXY_IDLE_TIMEOUT_MS` | 30_000 | `idleMs: 300`. A silent tunnel closes on both sides, while a busy tunnel next to it stays open. A plain request to a mute upstream is ended too. |
| `PROXY_RESOLVE_TIMEOUT_MS` | 10_000 (my name: the brief asked for "a bounded wait: name the constant") | `resolveMs: 200` with a resolver that never answers gives `unresolved`, and the late answer connects nothing. |

## Mutation table (each applied alone, run, restored with `git checkout -- <file>`)
| # | Mutation | Result | Caught by |
|---|---|---|---|
| M1 | 100.64/10 mask 0xc0 changed to 0xe0 | killed | first table + both property checks |
| M2 | 172.16/12 read as /13 | killed | first table + property checks |
| M3 | 198.18/15 read as /16 | killed | second table + property checks |
| M4 | fc00::/7 read as /8 | killed | first table + IPv6 property check |
| M5 | IPv4-mapped not unwrapped | killed | 4 address tests |
| M6 | 64:ff9b::/96 not unwrapped | killed | tables + IPv6 property check |
| M7 | only the first resolved address checked | killed | "one private among public ones" |
| M8 | tunnel connects to the name | killed | 9 proxy tests (rebinding among them) |
| M9 | credentials: decoded text accepted when it is a prefix (`startsWith`) | killed | 407 test |
| M10 | upstream sockets not tracked, so `close()` leaves them | killed | close() test |
| M11 | tunnel upload not counted (bytes one way) | killed | both-directions test |
| M12 | port check skipped for CONNECT | killed | port test |
| M13 | request limit `>` changed to `>=` | killed | 2,000-request test, isMainRefused test |
| M14 | Proxy-Authorization passed on | killed | headers test |
| M15 | listens on 0.0.0.0 | killed | door test |
| M16 | isMainRefused keeps the latest outcome, not the first | killed | isMainRefused test |
| M17 | no resolve time-out | killed | unresolved test |
| M18 | no connect time-out | killed | connect time-out test |
| M19 | no idle time-out on the client side of a tunnel | killed | idle test |
| M20 | byte limit ends only the socket that reached it | killed | 100 MB test (the quiet second tunnel) |
| M21 | proxy's own `%` check removed | **survived**. The line was redundant (the rule refuses zone ids), so it was removed in b0ab75c. | — |
| M23 | zone id accepted by the rule | killed | address "not an address" test and proxy zone-id test |
| M24 | no re-check after the lookup | killed (after f70e711) | close() test and the leave-during-lookup test |
| M25 | a socket error logged with `console.warn` | killed | silence test |
| M26 | name looked up before credentials are checked | killed | 407 test |

## Departures from the plan, and why
1. **Extra test-only options.** Besides `testOnlyPublicLoopbackPorts` (R10), I added:
   - `testOnlyExtraPorts`, so that the "private" loopback fixture is refused by its ADDRESS and not by its port;
   - `testOnlyTimeouts`, for the shortened seams R7 asks for;
   - `testOnlyConnect`, which replaces `net.connect` and receives the checked ip and port. A connect that never finishes cannot be made reliably on loopback, and this also lets "public" addresses such as 93.184.216.34 be tested without the network.

   None of them is read from the environment.
2. **Plain http goes out as HTTP/1.1** in origin-form. Node's own framing headers can differ (for example `Connection: close` when the client sent none, or chunked framing for a close-delimited answer). Everything else passes unchanged; the headers test pins this.
3. **`stats().requests` counts only authenticated requests.** A browser first sends without credentials, gets 407 and retries. Counting the 407s would double the count and let an unauthenticated caller use up the limit.
4. **A request the parser cannot read** gets the fixed 403 and is not recorded (see R4 above).
5. The plan's Step 4 runs `pnpm -r typecheck`. Per the brief, only `@ao/library` was typechecked.

## NEEDS A RULING
1. **Test-only options without a `NODE_ENV=test` gate.**
   - The standing rule (R47) is that a test-only switch is honoured only under `NODE_ENV=test`. R851 point 10 says this task reads no environment variable.
   - Found: the four `testOnly*` options of `startFetchProxy` (proxy.ts:41ff) are honoured whenever they are passed.
   - Options:
     - (a) leave it so: they are function options, not switches a user can reach, and Task 4 must simply never pass them;
     - (b) ignore them unless `process.env.NODE_ENV === "test"`.
   - **Recommendation: (a).** Have Task 4's reviewer check that production code passes none of them.
2. **The name of the resolve time-out.** The brief only says "name the constant". I chose `PROXY_RESOLVE_TIMEOUT_MS = 10_000` (the Rust bounds its lookup by the idle limit). Please confirm the name and the value.
3. **What `isMainRefused` keys on for https.** As described above, only host:port is visible. Task 4 should pass the requested address and each main-frame redirect. Please confirm this contract.
4. **`allowLoopback` is still loopback only.** A literal 127.0.0.1 is allowed with `allowLoopback` true, as the shell's rule does (the plan's R289 a). The plan's Global Constraint ties it to `NODE_ENV=test` with `AO_TEST_PAGE_LOOPBACK=1`, which belongs to Task 4. Nothing to change here; noted for Task 4.

## Runs
- `NODE_OPTIONS="--use-openssl-ca" nice -n 10 pnpm --filter @ao/library exec vitest run src/capture/page-fetch/address.test.ts --testTimeout 120000`, three times: `Tests 8 passed (8)` each run (about 1.35 s).
- Same command for `proxy.test.ts`, three times: `Tests 27 passed (27)` each run (3.2–3.4 s). They are steady.
- `nice -n 10 pnpm --filter @ao/library typecheck`: `tsc -p tsconfig.json`, no errors.
- Scratch files (the mutation script and three small experiments) are in my own session scratchpad folder `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/t3/`, not in any shared folder.
