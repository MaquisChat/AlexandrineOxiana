/**
 * The page browser's filtering proxy: EVERY connection of that browser goes through it (Ruling R851).
 *
 * For each request it resolves the host ITSELF (one lookup per connection, bounded in time), checks EVERY
 * address it got against the shell's rule (`addressAllowed`), and connects to the checked addresses, one after
 * the other until one answers — never by the name, so that no second lookup can answer something else (rebinding). It
 * serves only `CONNECT host:port` (a tunnel: no TLS interception, nothing rewritten inside) and absolute-URI
 * requests with scheme `http` (each on a fresh upstream connection; `Upgrade` passed through after the same
 * checks); only to `PAGE_FETCH_PORTS`. It listens on 127.0.0.1 only and asks for a random user name and
 * password. Its answers carry no detail (403 refused, 407 credentials, 502 the connect failed); the reasons
 * stay in `stats().refused`. It logs nothing, ever: socket errors are swallowed.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import http from "node:http";
import net from "node:net";
import { addressAllowed, PAGE_FETCH_PORTS } from "./address.js";

/** How long a connect to the checked address may take. */
export const PROXY_CONNECT_TIMEOUT_MS = 10_000;
/** How long one checked address may take when the name has more of them to try; the last one has the rest of the time. */
const NEXT_ADDRESS_MS = 2_000;
/** How long a connection (either side) may carry nothing before it is ended. */
export const PROXY_IDLE_TIMEOUT_MS = 30_000;
/** How long the proxy waits for its own lookup of a name; after it, the request is `unresolved`. */
export const PROXY_RESOLVE_TIMEOUT_MS = 10_000;
/** How long a request's header block may take to arrive before the connection is cut. */
export const PROXY_HEADER_TIMEOUT_MS = 10_000;

export type Refusal = "private-address" | "port" | "unresolved" | "too-many-requests" | "too-much-data" | "scheme";
export interface ProxyStats {
  requests: number;
  bytes: number;
  refused: Array<{ reason: Refusal; mainFrame: boolean }>;
}
export interface FetchProxy {
  server: string;
  username: string;
  password: string;
  stats(): ProxyStats;
  isMainRefused(url: string): Refusal | undefined;
  /** Consult on receipt of a plain HTTP 502, before any subresources load. */
  isBadGateway?(url: string): boolean;
  close(): void;
}

export interface FetchProxyOptions {
  allowLoopback: boolean;
  /** The proxy's own lookup: every address of the name. Defaults to the system's (`dns.lookup`, all). */
  resolve?: (host: string) => Promise<string[]>;
  /** Bytes received from both sides, over all connections; reaching it ends every connection. */
  maxBytes: number;
  /** Requests and CONNECTs; the ones after it are refused. */
  maxRequests: number;
  // Every option named `testOnly…` is IGNORED unless `process.env.NODE_ENV === "test"` when `startFetchProxy` is
  // called (R853, point 2): nothing a product passes by mistake can weaken the rule. Every option is read once, at
  // that call, from the caller's own fields only (R865).
  /** TESTS ONLY: loopback addresses on these ports count as public, and these ports as page ports. */
  testOnlyPublicLoopbackPorts?: readonly number[];
  /** TESTS ONLY: these ports count as page ports (their addresses are checked as any other). */
  testOnlyExtraPorts?: readonly number[];
  /** TESTS ONLY: shortened time-outs. */
  testOnlyTimeouts?: { connectMs?: number; idleMs?: number; resolveMs?: number; headerMs?: number };
  /** TESTS ONLY: opens the upstream connection to the first checked address in place of `net.connect`. */
  testOnlyConnect?: (ip: string, port: number) => net.Socket;
}

/** The parsed target of one request: the host as written (brackets removed) and the port. */
interface Target {
  host: string;
  port: number;
}

/** The header lines of a site's plain http answer, together: as much as the browser itself takes (Node's own limit is 16 KB). */
const ANSWER_HEADER_BYTES = 256 * 1024;
/** The head of a browser's request: as much, since the browser sends back in one request the cookies a site set in one answer (FR-1190). */
const REQUEST_HEADER_BYTES = ANSWER_HEADER_BYTES;

const REASON_403 = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
const REASON_407 = 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="page"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n';
const REASON_502 = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
const NOT_PASSED_ON = new Set(["proxy-authorization", "proxy-connection"]);
const FIXED_REASON = { 403: "Forbidden", 407: "Proxy Authentication Required", 502: "Bad Gateway" } as const;
/** A header name as HTTP allows it (a token). */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u;

/**
 * The one guard of every handler that runs on foreign input (R855, C1): runs `fn`; a synchronous throw, or a
 * rejection of the promise it returns, ends that one exchange through `fail` (itself guarded) and is neither
 * thrown on, left unhandled nor logged.
 */
function shield<A extends unknown[]>(fail: () => void, fn: (...a: A) => unknown): (...a: A) => void {
  const end = (): void => {
    try {
      fail();
    } catch {
      // nothing more to end
    }
  };
  return (...a: A): void => {
    try {
      const r = fn(...a);
      if (r instanceof Promise) r.then(undefined, end);
    } catch {
      end();
    }
  };
}

/** Whether an upstream answer's status may be passed on: 100 to 999 (anything else gets the fixed 502). */
function passable(status: number): boolean {
  return Number.isInteger(status) && status >= 100 && status <= 999;
}

/**
 * The reason phrase the proxy writes for a status: Node's own for it, or empty when Node has none (both are plain
 * ASCII, so `writeHead` cannot refuse them). The upstream's phrase is never passed on, and no answer is refused for
 * it (R858).
 */
function phraseOf(status: number): string {
  return http.STATUS_CODES[status] ?? "";
}

/** Raw header pairs without `Proxy-Authenticate`: an origin never asks the browser for the proxy's credentials. */
function withoutProxyAuthenticate(raw: readonly string[]): string[] {
  const kept: string[] = [];
  for (const [name, value] of pairsOf(raw)) if (name.toLowerCase() !== "proxy-authenticate") kept.push(name, value);
  return kept;
}

function pairsOf(raw: readonly string[]): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i + 1 < raw.length; i += 2) pairs.push([raw[i]!, raw[i + 1]!]);
  return pairs;
}

async function systemResolve(host: string): Promise<string[]> {
  const found = await lookup(host, { all: true });
  return found.map((a) => a.address);
}

/** Refuses any lookup: the upstream connection is always opened by an IP literal. */
const noLookup = ((_host: string, _o: unknown, cb: (err: Error) => void): void => cb(new Error("no lookup"))) as unknown as net.LookupFunction;

/** Connects to `ips`, which are all checked. Node tries them in turn; its lookup is answered here, with these alone. */
function defaultConnect(ips: readonly string[], port: number, connectMs: number): net.Socket {
  if (ips.length === 1) return net.connect({ host: ips[0]!, port, lookup: noLookup, autoSelectFamily: false });
  const checked = ips.map((address) => ({ address, family: net.isIP(address) }));
  return net.connect({
    host: "checked.invalid",
    port,
    lookup: (_host, _o, cb) => cb(null, checked),
    autoSelectFamily: true,
    autoSelectFamilyAttemptTimeout: Math.min(NEXT_ADDRESS_MS, Math.ceil(connectMs / ips.length)),
  });
}

/** `CONNECT` authority-form: `host:port` or `[v6]:port`; the port a plain decimal number up to 65535 (then checked). */
function authorityTarget(authority: string): Target | undefined {
  const m = /^(?:\[([^\]\s/@]+)\]|([^:[\]\s/@]+)):(0|[1-9]\d{0,4})$/u.exec(authority);
  if (m === null) return undefined;
  const port = Number(m[3]);
  if (port > 65535) return undefined;
  return { host: (m[1] ?? m[2]!).toLowerCase(), port };
}

/** An absolute URI with scheme http; undefined for anything else (a relative URI, another scheme). */
function absoluteTarget(raw: string): { target: Target; url: URL } | undefined {
  if (!/^http:\/\//iu.test(raw)) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" || url.hostname === "") return undefined;
  const host = url.hostname.replace(/^\[(.*)\]$/u, "$1");
  return { target: { host, port: url.port === "" ? 80 : Number(url.port) }, url };
}

/**
 * The options as the proxy uses them, copied ONCE when it starts (R865, M3) into an object with no prototype: only
 * the caller's own fields (`Object.hasOwn`), never a value found on a prototype, so that neither a polluted
 * `Object.prototype` nor a later change of the caller's object changes the rule. The `testOnly…` fields are copied
 * only when `process.env.NODE_ENV === "test"` at that call (R853, point 2).
 */
function settingsOf(o: FetchProxyOptions): Partial<FetchProxyOptions> {
  const s = Object.create(null) as Record<string, unknown>;
  const from = o as unknown as Record<string, unknown>;
  const copy = (name: keyof FetchProxyOptions): void => {
    if (Object.hasOwn(from, name)) s[name] = from[name];
  };
  for (const name of ["allowLoopback", "resolve", "maxBytes", "maxRequests"] as const) copy(name);
  if (process.env.NODE_ENV === "test") {
    for (const name of ["testOnlyPublicLoopbackPorts", "testOnlyExtraPorts", "testOnlyConnect"] as const) copy(name);
    const timeouts = from.testOnlyTimeouts;
    if (Object.hasOwn(from, "testOnlyTimeouts") && typeof timeouts === "object" && timeouts !== null) {
      const t = Object.create(null) as Record<string, unknown>;
      for (const name of ["connectMs", "idleMs", "resolveMs", "headerMs"]) if (Object.hasOwn(timeouts, name)) t[name] = (timeouts as Record<string, unknown>)[name];
      s.testOnlyTimeouts = t;
    }
  }
  return s as Partial<FetchProxyOptions>;
}

/**
 * A limit from the copied options (the caller's own field only): a positive safe integer, or the start is refused
 * with a TypeError that names the field (R872).
 */
function limitOf(s: Partial<FetchProxyOptions>, name: "maxBytes" | "maxRequests"): number {
  const v: unknown = s[name];
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) throw new TypeError(`${name} must be a positive safe integer`);
  return v;
}

/** A recorded key longer than this is kept as its first `KEY_CHARS` characters, `#` and the SHA-256 of the whole (hex). */
const KEY_CHARS = 2_048;

/** The key as it is recorded and looked up (R865, point 3): bounded in characters, still distinct per address. */
function boundedKey(key: string): string {
  return key.length > KEY_CHARS ? `${key.slice(0, KEY_CHARS)}#${createHash("sha256").update(key, "utf8").digest("hex")}` : key;
}

function keyOfUrl(url: URL): string {
  const u = new URL(url.href);
  u.hash = "";
  return u.href;
}

function connectKey(host: string, port: number): string {
  try {
    const u = new URL(`http://${host.includes(":") ? `[${host}]` : host}/`);
    return `connect ${u.hostname}:${port}`;
  } catch {
    return `connect ${host}:${port}`;
  }
}

export async function startFetchProxy(o: FetchProxyOptions): Promise<FetchProxy> {
  // Read once, now (not when the module was loaded); the test-only options only in a test run (R853, point 2; R865).
  const t = settingsOf(o);
  // Both limits are required (R872): without them the proxy does not start (fails closed, no default invented).
  const maxBytes = limitOf(t, "maxBytes");
  const maxRequests = limitOf(t, "maxRequests");
  const allowLoopback = t.allowLoopback === true;
  const username = randomBytes(16).toString("hex");
  const password = randomBytes(16).toString("hex");
  const expected = createHash("sha256").update(`${username}:${password}`, "utf8").digest();
  const resolve = t.resolve ?? systemResolve;
  const testConnect = t.testOnlyConnect;
  const publicLoopbackPorts = new Set(t.testOnlyPublicLoopbackPorts ?? []);
  const ports = new Set([...PAGE_FETCH_PORTS, ...publicLoopbackPorts, ...(t.testOnlyExtraPorts ?? [])]);
  const connectMs = t.testOnlyTimeouts?.connectMs ?? PROXY_CONNECT_TIMEOUT_MS;
  const idleMs = t.testOnlyTimeouts?.idleMs ?? PROXY_IDLE_TIMEOUT_MS;
  const resolveMs = t.testOnlyTimeouts?.resolveMs ?? PROXY_RESOLVE_TIMEOUT_MS;
  const headerMs = t.testOnlyTimeouts?.headerMs ?? PROXY_HEADER_TIMEOUT_MS;

  let closed = false;
  let requests = 0;
  let bytes = 0;
  let overflowed = false;
  let tooMany = false;
  const refused: Array<{ reason: Refusal; key: string | undefined }> = [];
  /** The most recent refusal of each address (at most `maxRequests` addresses). */
  const lastRefusal = new Map<string, Refusal>();
  const badGateways = new Set<string>();
  const mainKeys = new Set<string>();
  const sockets = new Set<net.Socket>();
  const waits = new Set<() => void>();
  const counted = new WeakMap<net.Socket, number>();
  /** The upstream sockets opened for each client socket: ended when that client leaves. */
  const upstreamsOf = new WeakMap<net.Socket, Set<net.Socket>>();
  /** How many answers are under way on each client socket: asked for, and not yet closed. */
  const pending = new WeakMap<net.Socket, number>();

  function track(s: net.Socket): void {
    if (closed) {
      s.destroy();
      return;
    }
    sockets.add(s);
    s.on("error", () => {});
    s.once("close", shield(() => s.destroy(), () => sockets.delete(s)));
  }

  /** Ties `up` to `client`: when the client leaves, its upstream is ended at once (R855, M2). */
  function own(client: net.Socket, up: net.Socket): void {
    let set = upstreamsOf.get(client);
    if (set === undefined) {
      const mine = new Set<net.Socket>();
      set = mine;
      upstreamsOf.set(client, mine);
      client.once("close", shield(() => client.destroy(), () => {
        for (const u of [...mine]) u.destroy();
        mine.clear();
      }));
    }
    if (client.destroyed) {
      up.destroy();
      return;
    }
    const held = set;
    held.add(up);
    up.once("close", shield(() => up.destroy(), () => held.delete(up)));
  }

  function destroyAll(): void {
    for (const s of [...sockets]) s.destroy();
    sockets.clear();
  }

  /** Counts what `s` has received since it was last counted; ends everything at the limit. */
  function tally(s: net.Socket): void {
    const now = s.bytesRead;
    const before = counted.get(s) ?? 0;
    if (now <= before) return;
    counted.set(s, now);
    if (overflowed) return;
    bytes += now - before;
    if (bytes >= maxBytes) {
      overflowed = true;
      refused.push({ reason: "too-much-data", key: undefined });
      destroyAll();
    }
  }

  /**
   * Records a refusal under its address (the most recent one wins; a new address only while fewer than
   * `maxRequests` are held) and, when `count`, in `stats().refused`; a long key in both as `boundedKey` makes it.
   */
  function decide(address: string | undefined, outcome: Refusal, count: boolean): void {
    const key = address === undefined ? undefined : boundedKey(address);
    if (key !== undefined && (lastRefusal.has(key) || lastRefusal.size < maxRequests)) lastRefusal.set(key, outcome);
    if (count) refused.push({ reason: outcome, key });
  }

  function authorized(header: string | undefined): boolean {
    const m = typeof header === "string" ? /^Basic +([A-Za-z0-9+/]+={0,2}) *$/iu.exec(header) : null;
    const given = createHash("sha256")
      .update(m === null ? Buffer.alloc(0) : Buffer.from(m[1]!, "base64"))
      .digest();
    // Equal-length digests, compared in constant time; a missing header compares too (and fails).
    return timingSafeEqual(given, expected) && m !== null;
  }

  /** The proxy's own lookup, bounded: undefined when it fails, answers no list, or does not answer in time. */
  function boundedResolve(host: string): Promise<string[] | undefined> {
    return new Promise((done) => {
      let finished = false;
      const finish = (v: string[] | undefined): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        waits.delete(cancel);
        done(v);
      };
      const cancel = (): void => finish(undefined);
      const timer = setTimeout(shield(cancel, cancel), resolveMs);
      waits.add(cancel);
      let answer: Promise<string[]>;
      try {
        answer = Promise.resolve(resolve(host));
      } catch {
        finish(undefined);
        return;
      }
      answer.then(
        shield(cancel, (v: unknown) => finish(Array.isArray(v) && v.every((a) => typeof a === "string") ? [...(v as string[])] : undefined)),
        shield(cancel, () => finish(undefined)),
      );
    });
  }

  function allowed(ip: string, port: number): boolean {
    if (addressAllowed(ip, allowLoopback)) return true;
    // TESTS ONLY: a loopback address on one of these ports counts as public.
    return publicLoopbackPorts.has(port) && addressAllowed(ip, true);
  }

  /**
   * Everything before a connect: the count, the limits, the target, the port, the lookup and the rule.
   * Answers the checked addresses to connect to, or a refusal (already recorded), or "gone" when the proxy
   * closed or the client left meanwhile.
   */
  async function admit(key: string | undefined, target: Target | undefined, client: net.Socket): Promise<{ ips: string[] } | Refusal | "gone"> {
    requests++;
    // The two limits are in stats() once each (a page cannot grow it), and under every address they refuse.
    if (overflowed) {
      decide(key, "too-much-data", false);
      return "too-much-data";
    }
    if (requests > maxRequests) {
      decide(key, "too-many-requests", !tooMany);
      tooMany = true;
      return "too-many-requests";
    }
    const refuse = (r: Refusal): Refusal => (decide(key, r, true), r);
    if (target === undefined) return refuse("scheme");
    if (!ports.has(target.port)) return refuse("port");
    // A literal is checked as it is (one with a zone id is refused by the rule); anything else is looked up.
    const ips = net.isIP(target.host) !== 0 ? [target.host] : await boundedResolve(target.host);
    if (closed || client.destroyed) return "gone";
    if (ips === undefined || ips.length === 0) return refuse("unresolved");
    if (!ips.every((ip) => allowed(ip, target.port))) return refuse("private-address");
    return { ips };
  }

  /** The upstream connection to one of the checked addresses, with its connect and idle time-outs; tied to its client. */
  function openUpstream(ips: string[], port: number, client: net.Socket): net.Socket {
    const up = testConnect ? testConnect(ips[0]!, port) : defaultConnect(ips, port, connectMs);
    track(up);
    own(client, up);
    const end = (): void => void up.destroy();
    const timer = setTimeout(shield(end, end), connectMs);
    up.once("connect", shield(end, () => clearTimeout(timer)));
    up.once("close", shield(end, () => clearTimeout(timer)));
    up.setTimeout(idleMs, shield(end, end));
    up.on("data", shield(end, () => tally(up)));
    return up;
  }

  /** Both ways, raw, counted; either side's end or idle time-out ends both. */
  function join(client: net.Socket, up: net.Socket, head: Buffer, fail: () => void): void {
    const both = (): void => {
      client.destroy();
      up.destroy();
    };
    client.setTimeout(idleMs, shield(both, both));
    client.on("data", shield(fail, () => tally(client)));
    client.once("close", shield(both, both));
    up.once("close", shield(both, both));
    if (head.length > 0) up.write(head);
    client.pipe(up);
    up.pipe(client);
  }

  function headerPairs(raw: readonly string[], url: URL): Array<[string, string]> {
    const pairs: Array<[string, string]> = [];
    let hasHost = false;
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const name = raw[i]!;
      const lower = name.toLowerCase();
      if (NOT_PASSED_ON.has(lower)) continue;
      if (lower === "host") hasHost = true;
      pairs.push([name, raw[i + 1]!]);
    }
    if (!hasHost) pairs.unshift(["Host", url.host]);
    return pairs;
  }

  /**
   * One exchange's way out: the fixed 502 when nothing was sent to the client yet, otherwise both sides
   * destroyed. For a plain request `res` is its answer; for a tunnel or an upgrade, `sent` says whether
   * anything was written to the raw client socket. Never throws.
   */
  function exchangeOf(client: net.Socket, res?: http.ServerResponse): { up: net.Socket | undefined; sent: boolean; fail: () => void } {
    const x = {
      up: undefined as net.Socket | undefined,
      sent: false,
      fail: (): void => {
        try {
          x.up?.destroy();
          if (res !== undefined) {
            if (res.headersSent || client.destroyed) client.destroy();
            else {
              res.writeHead(502, "Bad Gateway", { "Content-Length": "0", Connection: "close" });
              res.end();
            }
          } else if (!x.sent && client.writable) client.end(REASON_502);
          else client.destroy();
        } catch {
          client.destroy();
        }
      },
    };
    return x;
  }

  const server = http.createServer({
    maxHeaderSize: REQUEST_HEADER_BYTES,
    // A header block that never ends is cut (R855, M3); Node checks its connections against it this often.
    headersTimeout: headerMs,
    connectionsCheckingInterval: Math.max(1, Math.floor(headerMs / 10)),
  });
  server.setTimeout(idleMs);
  server.on("timeout", (s: net.Socket) => shield(() => s.destroy(), () => s.destroy())());
  server.on("connection", (s: net.Socket) => shield(() => s.destroy(), () => track(s))());
  // A request the parser cannot read: the fixed refusal, nothing recorded (its credentials are unknown).
  // One with more header lines than the proxy reads (REQUEST_HEADER_BYTES; very many cookies) is a browser's own and gets no answer at all:
  // the browser would show the refusal as the site's page (FR-1077).
  // With an answer pending or half sent on that connection nothing is written, the connection is only ended (FR-830, R872).
  server.on("clientError", (err: NodeJS.ErrnoException, s: net.Socket) =>
    shield(() => s.destroy(), () => {
      if (s.writable && err.code !== "HPE_HEADER_OVERFLOW" && (pending.get(s) ?? 0) === 0) s.end(REASON_403);
      s.destroy();
    })(),
  );
  server.on("error", () => {});

  server.on("request", (req: http.IncomingMessage, res: http.ServerResponse) => {
    const client = req.socket;
    pending.set(client, (pending.get(client) ?? 0) + 1);
    res.once("close", () => pending.set(client, Math.max(0, (pending.get(client) ?? 1) - 1)));
    const x = exchangeOf(client, res);
    // Only admitted exchanges have a key. Distinguish our own fixed 502
    // from a site's answer without trusting any header supplied by the site.
    let key: string | undefined;
    res.once("finish", () => {
      if (key !== undefined && res.statusCode === 502 && !originAnswered) badGateways.add(key);
    });
    let originAnswered = false;
    shield(x.fail, () => {
      res.sendDate = false;
      req.on("error", () => {});
      res.on("error", () => {});
      const answer = (status: 403 | 407 | 502): void => {
        if (res.headersSent || client.destroyed) {
          client.destroy();
          return;
        }
        const headers: Record<string, string> = { "Content-Length": "0", Connection: "close" };
        if (status === 407) headers["Proxy-Authenticate"] = 'Basic realm="page"';
        res.writeHead(status, FIXED_REASON[status], headers);
        res.end();
      };
      tally(client);
      if (!authorized(req.headers["proxy-authorization"])) {
        answer(407);
        return;
      }
      const parsed = absoluteTarget(req.url ?? "");
      const admitted = admit(parsed === undefined ? undefined : keyOfUrl(parsed.url), parsed?.target, client);
      admitted.then(
        shield(x.fail, (a: Awaited<typeof admitted>) => {
          if (a === "gone") {
            client.destroy();
            return;
          }
          if (typeof a === "string") {
            answer(403);
            return;
          }
          const { url, target } = parsed!;
          key = boundedKey(keyOfUrl(url));
          const up = openUpstream(a.ips, target.port, client);
          x.up = up;
          // An upstream that closes before any answer head was written ends the exchange at once (R865, M1): a failed
          // connect, and an answer Node's client swallows without an event (a 101 with Upgrade to a plain request).
          up.once("close", shield(x.fail, () => {
            if (!res.headersSent) x.fail();
          }));
          up.once("connect", shield(x.fail, () => {
            if (closed || client.destroyed) {
              up.destroy();
              return;
            }
            // Connected to the checked address already: the request only writes into this socket.
            const out = http.request({
              method: req.method,
              path: `${url.pathname}${url.search}`,
              headers: headerPairs(req.rawHeaders, url).flat(),
              setHost: false,
              maxHeaderSize: ANSWER_HEADER_BYTES,
              createConnection: () => up,
            });
            out.on("error", shield(x.fail, () => x.fail()));
            out.on("response", shield(x.fail, (upRes: http.IncomingMessage) => {
              upRes.on("error", shield(x.fail, () => client.destroy()));
              upRes.on("data", shield(x.fail, () => tally(up)));
              upRes.on("end", shield(x.fail, () => {
                tally(up);
                up.destroy();
              }));
              if (closed || client.destroyed) {
                up.destroy();
                return;
              }
              const status = upRes.statusCode ?? 0;
              // A status that cannot be passed on, and an origin asking for proxy credentials.
              if (!passable(status) || status === 407) {
                x.fail();
                return;
              }
              res.writeHead(status, phraseOf(status), withoutProxyAuthenticate(upRes.rawHeaders));
              originAnswered = true;
              if (key !== undefined) badGateways.delete(key);
              upRes.pipe(res);
            }));
            // The body is counted as it is passed on (a "data" listener before the pipe would drop it).
            req.on("data", shield(x.fail, () => tally(client)));
            req.on("end", shield(x.fail, () => tally(client)));
            req.pipe(out);
          }));
        }),
        () => x.fail(),
      );
    })();
  });

  // An absolute-URI request with `Upgrade` (a WebSocket over plain http): the same checks; the upstream's 101 is
  // read and passed on without Proxy-Authenticate, then raw both ways; any other answer gets the fixed 502.
  server.on("upgrade", (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    const x = exchangeOf(client);
    shield(x.fail, () => {
      tally(client);
      if (!authorized(req.headers["proxy-authorization"])) {
        x.sent = true;
        client.end(REASON_407);
        return;
      }
      const parsed = absoluteTarget(req.url ?? "");
      const admitted = admit(parsed === undefined ? undefined : keyOfUrl(parsed.url), parsed?.target, client);
      admitted.then(
        shield(x.fail, (a: Awaited<typeof admitted>) => {
          if (a === "gone") {
            client.destroy();
            return;
          }
          if (typeof a === "string") {
            x.sent = true;
            client.end(REASON_403);
            return;
          }
          const { url, target } = parsed!;
          const up = openUpstream(a.ips, target.port, client);
          x.up = up;
          let connected = false;
          up.once("connect", shield(x.fail, () => {
            connected = true;
            if (closed || client.destroyed) {
              up.destroy();
              return;
            }
            const out = http.request({
              method: req.method,
              path: `${url.pathname}${url.search}`,
              headers: headerPairs(req.rawHeaders, url).flat(),
              setHost: false,
              maxHeaderSize: ANSWER_HEADER_BYTES,
              createConnection: () => up,
            });
            out.on("error", shield(x.fail, () => x.fail()));
            out.on("response", shield(x.fail, (upRes: http.IncomingMessage) => {
              upRes.on("error", () => {});
              x.fail();
            }));
            out.on("upgrade", shield(x.fail, (upRes: http.IncomingMessage, upSocket: net.Socket, upHead: Buffer) => {
              if (closed || client.destroyed || upSocket !== up) {
                x.fail();
                return;
              }
              let text = `HTTP/1.1 101 ${phraseOf(101)}\r\n`;
              for (const [name, value] of pairsOf(withoutProxyAuthenticate(upRes.rawHeaders))) {
                if (!HEADER_NAME.test(name) || /[\r\n\0]/u.test(value)) {
                  x.fail();
                  return;
                }
                text += `${name}: ${value}\r\n`;
              }
              x.sent = true;
              client.write(`${text}\r\n`, "latin1");
              if (upHead.length > 0) client.write(upHead);
              join(client, up, head, x.fail);
            }));
            out.end();
          }));
          up.once("close", shield(x.fail, () => {
            if (!connected && !client.destroyed) x.fail();
          }));
        }),
        () => x.fail(),
      );
    })();
  });

  // A tunnel: the same checks on `host:port`; nothing inside is read or rewritten.
  server.on("connect", (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    const x = exchangeOf(client);
    shield(x.fail, () => {
      tally(client);
      if (!authorized(req.headers["proxy-authorization"])) {
        x.sent = true;
        client.end(REASON_407);
        return;
      }
      const target = authorityTarget(req.url ?? "");
      const key = target === undefined ? undefined : connectKey(target.host, target.port);
      const admitted = admit(key, target, client);
      admitted.then(
        shield(x.fail, (a: Awaited<typeof admitted>) => {
          if (a === "gone") {
            client.destroy();
            return;
          }
          if (typeof a === "string") {
            x.sent = true;
            client.end(REASON_403);
            return;
          }
          const up = openUpstream(a.ips, target!.port, client);
          x.up = up;
          let connected = false;
          up.once("connect", shield(x.fail, () => {
            connected = true;
            if (closed || client.destroyed) {
              up.destroy();
              return;
            }
            x.sent = true;
            client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
            join(client, up, head, x.fail);
          }));
          up.once("close", shield(x.fail, () => {
            if (!connected && !client.destroyed) x.fail();
          }));
        }),
        () => x.fail(),
      );
    })();
  });

  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", fail);
      done();
    });
  });
  const port = (server.address() as net.AddressInfo).port;

  return {
    server: `http://127.0.0.1:${port}`,
    username,
    password,
    stats: () => ({
      requests,
      bytes,
      refused: refused.map((r) => ({ reason: r.reason, mainFrame: r.key !== undefined && mainKeys.has(r.key) })),
    }),
    isBadGateway(address: string): boolean {
      try { return badGateways.has(boundedKey(keyOfUrl(new URL(address)))); }
      catch { return false; }
    },
    /**
     * The most recent refusal recorded for this address (plain http: the exact address without its fragment;
     * https: the host and port of the CONNECT), or undefined when none was. CONTRACT for the caller (Task 4): ask
     * only after the browser reported that the main-frame navigation FAILED, or that it was answered with status
     * 403 on plain http; the answer is then the reason. A page that loaded is never asked about, so a later refused
     * tunnel to the same host cannot turn it into a refused page. Every address asked about marks its refusals
     * `mainFrame` in `stats().refused`.
     */
    isMainRefused(address: string): Refusal | undefined {
      let url: URL;
      try {
        url = new URL(address);
      } catch {
        return undefined;
      }
      let key: string;
      if (url.protocol === "https:") key = connectKey(url.hostname.replace(/^\[(.*)\]$/u, "$1"), url.port === "" ? 443 : Number(url.port));
      else if (url.protocol === "http:") key = keyOfUrl(url);
      else return undefined;
      key = boundedKey(key);
      mainKeys.add(key);
      return lastRefusal.get(key);
    },
    close(): void {
      closed = true;
      server.close();
      destroyAll();
      for (const cancel of [...waits]) cancel();
    },
  };
}
