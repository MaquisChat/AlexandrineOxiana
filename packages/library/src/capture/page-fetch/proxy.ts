/**
 * The page browser's filtering proxy: EVERY connection of that browser goes through it (Ruling R851).
 *
 * For each request it resolves the host ITSELF (one lookup per connection, bounded in time), checks EVERY
 * address it got against the shell's rule (`addressAllowed`), and connects to the first checked address — by
 * the IP literal, never by the name, so that no second lookup can answer something else (rebinding). It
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
/** How long a connection (either side) may carry nothing before it is ended. */
export const PROXY_IDLE_TIMEOUT_MS = 30_000;
/** How long the proxy waits for its own lookup of a name; after it, the request is `unresolved`. */
export const PROXY_RESOLVE_TIMEOUT_MS = 10_000;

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
  /** TESTS ONLY: loopback addresses on these ports count as public, and these ports as page ports. */
  testOnlyPublicLoopbackPorts?: readonly number[];
  /** TESTS ONLY: these ports count as page ports (their addresses are checked as any other). */
  testOnlyExtraPorts?: readonly number[];
  /** TESTS ONLY: shortened time-outs. */
  testOnlyTimeouts?: { connectMs?: number; idleMs?: number; resolveMs?: number };
  /** TESTS ONLY: opens the upstream connection to the checked address in place of `net.connect`. */
  testOnlyConnect?: (ip: string, port: number) => net.Socket;
}

/** The parsed target of one request: the host as written (brackets removed) and the port. */
interface Target {
  host: string;
  port: number;
}

const REASON_403 = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
const REASON_407 = 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="page"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n';
const REASON_502 = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
const NOT_PASSED_ON = new Set(["proxy-authorization", "proxy-connection"]);

async function systemResolve(host: string): Promise<string[]> {
  const found = await lookup(host, { all: true });
  return found.map((a) => a.address);
}

/** Refuses any lookup: the upstream connection is always opened by an IP literal. */
const noLookup = ((_host: string, _o: unknown, cb: (err: Error) => void): void => cb(new Error("no lookup"))) as unknown as net.LookupFunction;

function defaultConnect(ip: string, port: number): net.Socket {
  return net.connect({ host: ip, port, lookup: noLookup, autoSelectFamily: false });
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
  const username = randomBytes(16).toString("hex");
  const password = randomBytes(16).toString("hex");
  const expected = createHash("sha256").update(`${username}:${password}`, "utf8").digest();
  const resolve = o.resolve ?? systemResolve;
  const connectUpstream = o.testOnlyConnect ?? defaultConnect;
  const publicLoopbackPorts = new Set(o.testOnlyPublicLoopbackPorts ?? []);
  const ports = new Set([...PAGE_FETCH_PORTS, ...publicLoopbackPorts, ...(o.testOnlyExtraPorts ?? [])]);
  const connectMs = o.testOnlyTimeouts?.connectMs ?? PROXY_CONNECT_TIMEOUT_MS;
  const idleMs = o.testOnlyTimeouts?.idleMs ?? PROXY_IDLE_TIMEOUT_MS;
  const resolveMs = o.testOnlyTimeouts?.resolveMs ?? PROXY_RESOLVE_TIMEOUT_MS;

  let closed = false;
  let requests = 0;
  let bytes = 0;
  let overflowed = false;
  let tooMany = false;
  const refused: Array<{ reason: Refusal; key: string | undefined; first: boolean }> = [];
  /** The first request for each address: its refusal, or null when it was let through. */
  const firstOutcome = new Map<string, Refusal | null>();
  const mainKeys = new Set<string>();
  const sockets = new Set<net.Socket>();
  const waits = new Set<() => void>();
  const counted = new WeakMap<net.Socket, number>();

  function track(s: net.Socket): void {
    if (closed) {
      s.destroy();
      return;
    }
    sockets.add(s);
    s.on("error", () => {});
    s.once("close", () => sockets.delete(s));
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
    if (bytes >= o.maxBytes) {
      overflowed = true;
      refused.push({ reason: "too-much-data", key: undefined, first: false });
      destroyAll();
    }
  }

  function decide(key: string | undefined, outcome: Refusal | null): void {
    let first = false;
    if (key !== undefined && !firstOutcome.has(key)) {
      firstOutcome.set(key, outcome);
      first = true;
    }
    if (outcome !== null) refused.push({ reason: outcome, key, first });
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
      const timer = setTimeout(cancel, resolveMs);
      waits.add(cancel);
      let answer: Promise<string[]>;
      try {
        answer = Promise.resolve(resolve(host));
      } catch {
        finish(undefined);
        return;
      }
      answer.then(
        (v) => finish(Array.isArray(v) && v.every((a) => typeof a === "string") ? [...v] : undefined),
        () => finish(undefined),
      );
    });
  }

  function allowed(ip: string, port: number): boolean {
    if (addressAllowed(ip, o.allowLoopback)) return true;
    // TESTS ONLY: a loopback address on one of these ports counts as public.
    return publicLoopbackPorts.has(port) && addressAllowed(ip, true);
  }

  /**
   * Everything before a connect: the count, the limits, the target, the port, the lookup and the rule.
   * Answers the checked address to connect to, or a refusal (already recorded), or "gone" when the proxy
   * closed or the client left meanwhile.
   */
  async function admit(key: string | undefined, target: Target | undefined, client: net.Socket): Promise<{ ip: string } | Refusal | "gone"> {
    requests++;
    if (overflowed) return "too-much-data";
    if (requests > o.maxRequests) {
      if (!tooMany) {
        tooMany = true;
        decide(key, "too-many-requests");
      }
      return "too-many-requests";
    }
    const refuse = (r: Refusal): Refusal => (decide(key, r), r);
    if (target === undefined) return refuse("scheme");
    if (!ports.has(target.port)) return refuse("port");
    // A zone id is never followed (and never looked up).
    if (target.host.includes("%")) return refuse("private-address");
    const ips = net.isIP(target.host) !== 0 ? [target.host] : await boundedResolve(target.host);
    if (closed || client.destroyed) return "gone";
    if (ips === undefined || ips.length === 0) return refuse("unresolved");
    if (!ips.every((ip) => allowed(ip, target.port))) return refuse("private-address");
    decide(key, null);
    return { ip: ips[0]! };
  }

  /** The upstream connection to the checked address, with its connect and idle time-outs. */
  function openUpstream(ip: string, port: number): net.Socket {
    const up = connectUpstream(ip, port);
    track(up);
    const timer = setTimeout(() => up.destroy(), connectMs);
    up.once("connect", () => clearTimeout(timer));
    up.once("close", () => clearTimeout(timer));
    up.setTimeout(idleMs, () => up.destroy());
    up.on("data", () => tally(up));
    return up;
  }

  /** Both ways, raw, counted; either side's end or idle time-out ends both. */
  function join(client: net.Socket, up: net.Socket, head: Buffer): void {
    client.setTimeout(idleMs, () => client.destroy());
    client.on("data", () => tally(client));
    const both = (): void => {
      client.destroy();
      up.destroy();
    };
    client.once("close", both);
    up.once("close", both);
    if (head.length > 0) up.write(head);
    client.pipe(up);
    up.pipe(client);
  }

  /** The raw head of a request passed on: origin-form, every header but the proxy's own. */
  function rawHead(req: http.IncomingMessage, url: URL): string {
    let text = `${req.method ?? "GET"} ${url.pathname}${url.search} HTTP/1.1\r\n`;
    for (const [name, value] of headerPairs(req.rawHeaders, url)) text += `${name}: ${value}\r\n`;
    return `${text}\r\n`;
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

  const server = http.createServer();
  server.timeout = idleMs;
  server.on("timeout", (s: net.Socket) => s.destroy());
  server.on("connection", (s: net.Socket) => track(s));
  // A request the parser cannot read: the fixed refusal, nothing recorded (its credentials are unknown).
  server.on("clientError", (_err: Error, s: net.Socket) => {
    if (s.writable) s.end(REASON_403);
    s.destroy();
  });
  server.on("error", () => {});

  server.on("request", (req: http.IncomingMessage, res: http.ServerResponse) => {
    res.sendDate = false;
    const client = req.socket;
    req.on("error", () => {});
    res.on("error", () => {});
    const answer = (status: number): void => {
      if (res.headersSent) {
        client.destroy();
        return;
      }
      const headers: Record<string, string> = { "Content-Length": "0", Connection: "close" };
      if (status === 407) headers["Proxy-Authenticate"] = 'Basic realm="page"';
      res.writeHead(status, headers);
      res.end();
    };
    tally(client);
    if (!authorized(req.headers["proxy-authorization"])) {
      answer(407);
      return;
    }
    const parsed = absoluteTarget(req.url ?? "");
    void admit(parsed === undefined ? undefined : keyOfUrl(parsed.url), parsed?.target, client).then((a) => {
      if (a === "gone") {
        client.destroy();
        return;
      }
      if (typeof a === "string") {
        answer(403);
        return;
      }
      const { url, target } = parsed!;
      const up = openUpstream(a.ip, target.port);
      let connected = false;
      up.once("close", () => {
        if (!connected) answer(502);
      });
      up.once("connect", () => {
        connected = true;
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
          createConnection: () => up,
        });
        out.on("error", () => {
          up.destroy();
          answer(502);
        });
        out.on("response", (upRes: http.IncomingMessage) => {
          upRes.on("error", () => client.destroy());
          upRes.on("data", () => tally(up));
          upRes.on("end", () => {
            tally(up);
            up.destroy();
          });
          if (closed || client.destroyed) {
            up.destroy();
            return;
          }
          res.writeHead(upRes.statusCode ?? 502, upRes.statusMessage, upRes.rawHeaders);
          upRes.pipe(res);
        });
        // The body is counted as it is passed on (a "data" listener before the pipe would drop it).
        req.on("data", () => tally(client));
        req.on("end", () => tally(client));
        req.pipe(out);
      });
    });
  });

  // An absolute-URI request with `Upgrade` (a WebSocket over plain http): the same checks, then raw both ways.
  server.on("upgrade", (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    tally(client);
    if (!authorized(req.headers["proxy-authorization"])) {
      client.end(REASON_407);
      return;
    }
    const parsed = absoluteTarget(req.url ?? "");
    void admit(parsed === undefined ? undefined : keyOfUrl(parsed.url), parsed?.target, client).then((a) => {
      if (a === "gone") {
        client.destroy();
        return;
      }
      if (typeof a === "string") {
        client.end(REASON_403);
        return;
      }
      const up = openUpstream(a.ip, parsed!.target.port);
      let connected = false;
      up.write(rawHead(req, parsed!.url));
      up.once("connect", () => {
        connected = true;
        join(client, up, head);
      });
      up.once("close", () => {
        if (!connected && !client.destroyed) client.end(REASON_502);
      });
    });
  });

  // A tunnel: the same checks on `host:port`; nothing inside is read or rewritten.
  server.on("connect", (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    tally(client);
    if (!authorized(req.headers["proxy-authorization"])) {
      client.end(REASON_407);
      return;
    }
    const target = authorityTarget(req.url ?? "");
    const key = target === undefined ? undefined : connectKey(target.host, target.port);
    void admit(key, target, client).then((a) => {
      if (a === "gone") {
        client.destroy();
        return;
      }
      if (typeof a === "string") {
        client.end(REASON_403);
        return;
      }
      const up = openUpstream(a.ip, target!.port);
      let connected = false;
      up.once("connect", () => {
        connected = true;
        if (closed || client.destroyed) {
          up.destroy();
          return;
        }
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        join(client, up, head);
      });
      up.once("close", () => {
        if (!connected && !client.destroyed) client.end(REASON_502);
      });
    });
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
      refused: refused.map((r) => ({ reason: r.reason, mainFrame: r.first && r.key !== undefined && mainKeys.has(r.key) })),
    }),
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
      mainKeys.add(key);
      return firstOutcome.get(key) ?? undefined;
    },
    close(): void {
      closed = true;
      server.close();
      destroyAll();
      for (const cancel of [...waits]) cancel();
    },
  };
}
