import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  PROXY_CONNECT_TIMEOUT_MS,
  PROXY_HEADER_TIMEOUT_MS,
  PROXY_IDLE_TIMEOUT_MS,
  PROXY_RESOLVE_TIMEOUT_MS,
  startFetchProxy,
  type FetchProxy,
} from "./proxy.js";

// Every server here runs on 127.0.0.1. The "public" fixture is public only through the proxy's test-only
// option `testOnlyPublicLoopbackPorts`; the "private" fixture's port is merely allowed as a port
// (`testOnlyExtraPorts`), so the proxy refuses it by its ADDRESS, as it would refuse 192.168.1.1.

const opened: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of opened.splice(0).reverse()) await close();
});

interface Fixture {
  port: number;
  connections: number;
  localAddresses: string[];
  requests: Array<{ method: string; url: string; rawHeaders: string[] }>;
  upgrades: Array<{ url: string; rawHeaders: string[] }>;
}

/** An http server on 127.0.0.1 that counts its connections and answers a few fixed routes. */
async function fixture(): Promise<Fixture> {
  const f: Fixture = { port: 0, connections: 0, localAddresses: [], requests: [], upgrades: [] };
  const sockets = new Set<net.Socket>();
  const server = http.createServer((req, res) => {
    res.sendDate = false;
    f.requests.push({ method: req.method ?? "", url: req.url ?? "", rawHeaders: [...req.rawHeaders] });
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.url === "/redirect") {
        res.writeHead(302, { Location: "http://192.168.1.1/", "Content-Length": "0" });
        res.end();
      } else if (req.url?.startsWith("/headers")) {
        const body = JSON.stringify({ url: req.url, rawHeaders: req.rawHeaders, body: Buffer.concat(chunks).toString() });
        res.writeHead(200, "Fine", ["X-Custom", "a", "Set-Cookie", "one=1", "Set-Cookie", "two=2", "x-MiXeD", "v", "Content-Length", String(Buffer.byteLength(body))]);
        res.end(body);
      } else {
        const page = '<html><img src="http://10.0.0.1/i.png"><iframe src="http://169.254.169.254/"></iframe></html>';
        res.writeHead(200, { "Content-Type": "text/html", "Content-Length": String(page.length) });
        res.end(page);
      }
    });
  });
  server.on("connection", (s) => {
    f.connections++;
    f.localAddresses.push(s.localAddress ?? "");
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  server.on("upgrade", (req: http.IncomingMessage, s: net.Socket) => {
    f.upgrades.push({ url: req.url ?? "", rawHeaders: [...req.rawHeaders] });
    s.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  f.port = (server.address() as net.AddressInfo).port;
  opened.push(() => {
    for (const s of sockets) s.destroy();
    return new Promise((r) => server.close(r));
  });
  return f;
}

interface TcpFixture {
  port: number;
  connections: number;
  sockets: net.Socket[];
  received: number;
}

/** A plain TCP server on 127.0.0.1 (for tunnels): counts connections and bytes, does `onSocket` with each. */
async function tcpFixture(onSocket: (s: net.Socket) => void = () => {}): Promise<TcpFixture> {
  const f: TcpFixture = { port: 0, connections: 0, sockets: [], received: 0 };
  const server = net.createServer((s) => {
    f.connections++;
    f.sockets.push(s);
    s.on("data", (d: Buffer) => (f.received += d.length));
    s.on("error", () => {});
    onSocket(s);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  f.port = (server.address() as net.AddressInfo).port;
  opened.push(() => {
    for (const s of f.sockets) s.destroy();
    return new Promise((r) => server.close(r));
  });
  return f;
}

async function proxyOf(o: Parameters<typeof startFetchProxy>[0]): Promise<FetchProxy> {
  const p = await startFetchProxy(o);
  opened.push(() => p.close());
  return p;
}

function portOf(p: FetchProxy): number {
  return Number(new URL(p.server).port);
}

function auth(p: Pick<FetchProxy, "username" | "password">): string {
  return `Proxy-Authorization: Basic ${Buffer.from(`${p.username}:${p.password}`).toString("base64")}\r\n`;
}

/** Writes `text` to the proxy and collects everything until the proxy closes the connection. */
function exchange(p: FetchProxy, text: string | Buffer): Promise<string> {
  return new Promise((resolve) => {
    const s = net.connect(portOf(p), "127.0.0.1");
    const chunks: Buffer[] = [];
    s.on("data", (c: Buffer) => chunks.push(c));
    s.on("error", () => {});
    s.on("close", () => resolve(Buffer.concat(chunks).toString("latin1")));
    s.write(text);
  });
}

function get(p: FetchProxy, url: string, extra = "", withAuth = true): Promise<string> {
  const host = new URL(url).host;
  return exchange(p, `GET ${url} HTTP/1.1\r\nHost: ${host}\r\n${withAuth ? auth(p) : ""}${extra}Connection: close\r\n\r\n`);
}

/** A WebSocket handshake sent to the proxy as plain http. */
function ws(p: FetchProxy, url: string, extra = ""): Promise<string> {
  const host = new URL(url).host;
  return exchange(
    p,
    `GET ${url} HTTP/1.1\r\nHost: ${host}\r\n${auth(p)}${extra}Upgrade: websocket\r\nConnection: Upgrade\r\n` +
      "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
  );
}

function statusOf(response: string): number {
  return Number(/^HTTP\/1\.1 (\d{3})/.exec(response)?.[1] ?? 0);
}

/** Opens a CONNECT tunnel; answers the status, the socket, and the answer's head. */
function tunnel(p: FetchProxy, target: string, withAuth = true): Promise<{ status: number; socket: net.Socket; head: string }> {
  return new Promise((resolve) => {
    const s = net.connect(portOf(p), "127.0.0.1");
    s.on("error", () => {});
    let got = Buffer.alloc(0);
    const onData = (c: Buffer): void => {
      got = Buffer.concat([got, c]);
      const end = got.indexOf("\r\n\r\n");
      if (end < 0) return;
      s.off("data", onData);
      s.off("close", onClose);
      const rest = got.subarray(end + 4);
      if (rest.length > 0) s.unshift(rest);
      const head = got.subarray(0, end).toString("latin1");
      resolve({ status: statusOf(head), socket: s, head });
    };
    const onClose = (): void => resolve({ status: statusOf(got.toString("latin1")), socket: s, head: got.toString("latin1") });
    s.on("data", onData);
    s.on("close", onClose);
    s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${withAuth ? auth(p) : ""}\r\n`);
  });
}

function closed(s: net.Socket): Promise<void> {
  return new Promise((r) => (s.destroyed && s.closed ? r() : s.once("close", () => r())));
}

/** A resolver stand-in: a fixed table of answers, counting its calls. */
function table(answers: Record<string, string[] | (() => string[])>): { resolve: (h: string) => Promise<string[]>; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    resolve: (h: string) => {
      calls.push(h);
      const a = answers[h];
      if (a === undefined) return Promise.reject(new Error("not found"));
      return Promise.resolve(typeof a === "function" ? a() : a);
    },
  };
}

const LIMITS = { maxBytes: 100 * 1024 * 1024, maxRequests: 2_000 };

describe("the proxy's door", () => {
  it("listens on 127.0.0.1 only, on a port the system picks, with a random user name and password of at least 128 bits each", async () => {
    // Check the live sockets directly. A firewall can silently drop probes to other interfaces.
    const listen = vi.spyOn(net.Server.prototype, "listen");
    let a: FetchProxy;
    let b: FetchProxy;
    try {
      a = await proxyOf({ allowLoopback: false, ...LIMITS });
      b = await proxyOf({ allowLoopback: false, ...LIMITS });
      expect(listen).toHaveBeenCalledTimes(2);
      for (const [i, proxy] of [a, b].entries()) {
        expect(listen.mock.calls[i]![0]).toBe(0);
        const server = listen.mock.results[i]!.value as net.Server;
        expect(server.address()).toEqual({ address: "127.0.0.1", family: "IPv4", port: portOf(proxy) });
      }
    } finally {
      listen.mockRestore();
    }
    expect(a.server).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(portOf(a)).toBeGreaterThan(0);
    expect(portOf(a)).not.toBe(portOf(b));
    for (const v of [a.username, a.password, b.username, b.password]) expect(v).toMatch(/^[0-9a-f]{32,}$/);
    expect(new Set([a.username, a.password, b.username, b.password]).size).toBe(4);
    expect(statusOf(await get(a, a.server, "", false))).toBe(407);
  });

  it("without the proxy credentials: 407, nothing resolved", async () => {
    const r = table({ "site.example": ["93.184.216.34"] });
    const connects: string[] = [];
    const p = await proxyOf({
      allowLoopback: false,
      ...LIMITS,
      resolve: r.resolve,
      testOnlyConnect: (ip) => {
        connects.push(ip);
        return new net.Socket();
      },
      testOnlyTimeouts: { connectMs: 100 },
    });
    const basic = (s: string): string => `Proxy-Authorization: Basic ${Buffer.from(s).toString("base64")}\r\n`;
    const wrong = [
      "",
      basic(`${p.username}:${p.password.slice(0, -1)}`), // a prefix of the password
      basic(`${p.username}:${p.password}x`), // the password and more
      basic(`${p.username}:${p.password.slice(0, 16)}`),
      basic(`${p.username.slice(0, -1)}:${p.password}`),
      basic(`${p.password}:${p.username}`),
      basic(`${p.username}${p.password}`),
      `Proxy-Authorization: Bearer ${p.password}\r\n`,
      `Proxy-Authorization: Basic !!!\r\n`,
      `Authorization: Basic ${Buffer.from(`${p.username}:${p.password}`).toString("base64")}\r\n`,
    ];
    for (const header of wrong) {
      const plain = await exchange(p, `GET http://site.example/ HTTP/1.1\r\nHost: site.example\r\n${header}Connection: close\r\n\r\n`);
      expect(statusOf(plain), header).toBe(407);
      expect(plain).toMatch(/\r\nProxy-Authenticate: Basic realm="[^"]*"\r\n/i);
      expect(plain).not.toContain("site.example");
      const t = await exchange(p, `CONNECT site.example:443 HTTP/1.1\r\nHost: site.example:443\r\n${header}\r\n`);
      expect(statusOf(t), header).toBe(407);
      const ws = await exchange(p, `GET http://site.example/ HTTP/1.1\r\nHost: site.example\r\n${header}Upgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);
      expect(statusOf(ws), header).toBe(407);
    }
    expect(r.calls).toEqual([]);
    expect(connects).toEqual([]);
    expect(p.stats()).toEqual({ requests: 0, bytes: expect.any(Number), refused: [] });
    // With them, the same request is resolved and connected.
    const t = await tunnel(p, "site.example:443");
    t.socket.destroy();
    expect(r.calls).toEqual(["site.example"]);
    expect(connects).toEqual(["93.184.216.34"]);
  });
});

describe("the private-address rule at the proxy", () => {
  it("a redirect, a sub-resource, a frame and a WebSocket to a private address are refused at the proxy; the private server counts 0 connections", async () => {
    const pub = await fixture();
    const priv = await fixture();
    const r = table({ "public.example": ["127.0.0.1"], "intranet.example": ["127.0.0.1"], "metadata.example": ["169.254.169.254"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [pub.port], testOnlyExtraPorts: [priv.port] });
    const P = pub.port;
    const Q = priv.port;

    // The page itself is served.
    const page = await get(p, `http://public.example:${P}/`);
    expect(statusOf(page)).toBe(200);
    expect(page).toContain("<iframe");

    // A redirect to 192.168.1.1, followed through the proxy as a browser would.
    const redirect = await get(p, `http://public.example:${P}/redirect`);
    expect(statusOf(redirect)).toBe(302);
    const location = /\r\nLocation: (\S+)\r\n/i.exec(redirect)?.[1];
    expect(location).toBe("http://192.168.1.1/");
    expect(statusOf(await get(p, location!))).toBe(403);

    // Sub-resources (an image, a script's fetch) and frames.
    for (const url of [
      "http://10.0.0.1/i.png",
      "http://169.254.169.254/latest/meta-data/",
      `http://127.0.0.1:${Q}/fetch`,
      `http://intranet.example:${Q}/fetch`,
      "http://metadata.example/",
      "http://[::ffff:10.0.0.1]/frame",
      `http://[::1]:${Q}/frame`,
      `http://[::ffff:127.0.0.1]:${Q}/frame`,
    ]) {
      const answer = await get(p, url);
      expect(statusOf(answer), url).toBe(403);
      expect(answer.split("\r\n\r\n")[1], url).toBe("");
    }

    // A WebSocket: plain http through the proxy, and a tunnel to the private host.
    for (const url of [`http://intranet.example:${Q}/ws`, `http://127.0.0.1:${Q}/ws`, "http://10.0.0.1/ws"]) {
      expect(statusOf(await ws(p, url)), url).toBe(403);
    }
    for (const target of [`intranet.example:${Q}`, `127.0.0.1:${Q}`, "192.168.1.1:443", "[::1]:443", "metadata.example:443"]) {
      const t = await tunnel(p, target);
      expect(t.status, target).toBe(403);
      await closed(t.socket);
    }

    // A WebSocket inside a tunnel to the public host goes to the public host only, whatever its Host says.
    const t = await tunnel(p, `public.example:${P}`);
    expect(t.status).toBe(200);
    const answered = new Promise<string>((res) => t.socket.once("data", (c: Buffer) => res(c.toString())));
    t.socket.write(`GET /ws HTTP/1.1\r\nHost: intranet.example:${Q}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);
    expect(await answered).toMatch(/^HTTP\/1\.1 101/);
    t.socket.destroy();
    // And a plain WebSocket to the public host is passed on.
    expect(statusOf(await ws(p, `http://public.example:${P}/ws`))).toBe(101);

    expect(priv.connections).toBe(0);
    expect(pub.upgrades).toHaveLength(2);
    const reasons = p.stats().refused.map((x) => x.reason);
    expect(reasons).toHaveLength(17);
    expect(new Set(reasons)).toEqual(new Set(["private-address"]));
  });

  it("the same parts with allowLoopback true reach the private server (so that the count of 0 above can see a connection)", async () => {
    const priv = await fixture();
    const r = table({ "intranet.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: true, ...LIMITS, resolve: r.resolve, testOnlyExtraPorts: [priv.port] });
    expect(statusOf(await get(p, `http://intranet.example:${priv.port}/fetch`))).toBe(200);
    const t = await tunnel(p, `127.0.0.1:${priv.port}`);
    expect(t.status).toBe(200);
    t.socket.destroy();
    expect(priv.connections).toBe(2);
    // allowLoopback is loopback only.
    expect(statusOf(await get(p, "http://10.0.0.1/"))).toBe(403);
  });

  it("without the test-only ports every loopback address is refused when allowLoopback is false", async () => {
    const f = await fixture();
    const r = table({ "loop.example": ["127.0.0.1"], "loop6.example": ["::1"] });
    // The port allowed, the address not made public: refused by the address.
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyExtraPorts: [f.port] });
    for (const host of ["127.0.0.1", "127.9.9.9", "[::1]", "[::ffff:127.0.0.1]", "loop.example", "loop6.example"]) {
      expect(statusOf(await get(p, `http://${host}:${f.port}/`)), host).toBe(403);
      const t = await tunnel(p, `${host}:${f.port}`);
      expect(t.status, host).toBe(403);
      await closed(t.socket);
    }
    // Public loopback on one port is not public loopback on another.
    const q = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [f.port + 1 === 65536 ? f.port - 1 : f.port + 1], testOnlyExtraPorts: [f.port] });
    expect(statusOf(await get(q, `http://127.0.0.1:${f.port}/`))).toBe(403);
    // With no test option at all, the fixture's port is not a page port.
    const n = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve });
    expect(statusOf(await get(n, `http://127.0.0.1:${f.port}/`))).toBe(403);
    expect(n.stats().refused).toEqual([{ reason: "port", mainFrame: false }]);
    expect(statusOf(await get(n, "http://127.0.0.1/"))).toBe(403);
    expect(n.stats().refused[1]).toEqual({ reason: "private-address", mainFrame: false });
    expect(f.connections).toBe(0);
    expect(p.stats().refused.every((x) => x.reason === "private-address")).toBe(true);
    expect(p.stats().refused).toHaveLength(12);
  });

  it("a name that resolves public then private is connected only to the address that was checked", async () => {
    const f = await fixture();
    let calls = 0;
    const answers = (): string[] => (calls++ === 0 ? ["127.0.0.1"] : ["10.0.0.1"]);
    const r = table({ "rebind.example": answers });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [f.port], testOnlyTimeouts: { connectMs: 2_000 } });
    const first = await get(p, `http://rebind.example:${f.port}/headers?q=1`);
    expect(statusOf(first)).toBe(200);
    expect(r.calls).toEqual(["rebind.example"]);
    expect(f.connections).toBe(1);
    expect(f.localAddresses).toEqual(["127.0.0.1"]);
    // The Host header is the page's, not the address.
    const seen = f.requests[0]!;
    expect(seen.url).toBe("/headers?q=1");
    expect(seen.rawHeaders.slice(0, 2)).toEqual(["Host", `rebind.example:${f.port}`]);
    // The next connection is a new lookup, which now answers a private address: refused, not connected.
    expect(statusOf(await get(p, `http://rebind.example:${f.port}/`))).toBe(403);
    expect(r.calls).toHaveLength(2);
    expect(f.connections).toBe(1);

    // The same through a tunnel: one lookup, the tunnel to the checked address, nothing rewritten inside.
    const tcp = await tcpFixture((s) => s.on("data", (d: Buffer) => s.write(d)));
    let tcalls = 0;
    const r2 = table({ "rebind2.example": () => (tcalls++ === 0 ? ["127.0.0.1"] : ["10.0.0.1"]) });
    const remotes: string[] = [];
    const q = await proxyOf({
      allowLoopback: false,
      ...LIMITS,
      resolve: r2.resolve,
      testOnlyPublicLoopbackPorts: [tcp.port],
      testOnlyConnect: (ip, port) => {
        remotes.push(`${ip} ${port}`);
        return net.connect({ host: ip, port });
      },
    });
    const t = await tunnel(q, `rebind2.example:${tcp.port}`);
    expect(t.status).toBe(200);
    const echoed = new Promise<string>((res) => t.socket.once("data", (c: Buffer) => res(c.toString())));
    t.socket.write("GET / HTTP/1.1\r\nHost: rebind2.example\r\n\r\n");
    expect(await echoed).toBe("GET / HTTP/1.1\r\nHost: rebind2.example\r\n\r\n");
    expect(tcp.sockets[0]?.localAddress).toBe("127.0.0.1");
    expect(r2.calls).toEqual(["rebind2.example"]);
    expect(remotes).toEqual([`127.0.0.1 ${tcp.port}`]);
    t.socket.destroy();
  });

  it("a name with one private address among public ones is refused whole", async () => {
    const f = await fixture();
    const r = table({
      "mixed-a.example": ["127.0.0.1", "10.0.0.1"],
      "mixed-b.example": ["10.0.0.1", "127.0.0.1"],
      "mixed-c.example": ["127.0.0.1", "127.0.0.1", "fd00::1"],
      "mixed-d.example": ["::ffff:192.168.0.1", "127.0.0.1"],
      "mixed-e.example": ["127.0.0.1", "not an address"],
      "fine.example": ["127.0.0.1", "127.0.0.1"],
    });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [f.port] });
    for (const host of ["mixed-a.example", "mixed-b.example", "mixed-c.example", "mixed-d.example", "mixed-e.example"]) {
      expect(statusOf(await get(p, `http://${host}:${f.port}/`)), host).toBe(403);
      const t = await tunnel(p, `${host}:${f.port}`);
      expect(t.status, host).toBe(403);
      await closed(t.socket);
    }
    expect(f.connections).toBe(0);
    expect(p.stats().refused.map((x) => x.reason)).toEqual(Array(10).fill("private-address"));
    expect(statusOf(await get(p, `http://fine.example:${f.port}/`))).toBe(200);
    expect(f.connections).toBe(1);
  });

  it("tries the checked addresses of a name one after the other, plain and through a tunnel (R1170)", async () => {
    const f = await fixture(); // on 127.0.0.1 only: nobody answers at 127.0.0.9
    const r = table({ "two.example": ["127.0.0.9", "127.0.0.1"], "three.example": ["::1", "127.0.0.9", "127.0.0.1"], "none.example": ["127.0.0.9", "127.0.0.8"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [f.port] });
    expect(statusOf(await get(p, `http://two.example:${f.port}/`))).toBe(200);
    expect(statusOf(await get(p, `http://three.example:${f.port}/`))).toBe(200);
    const t = await tunnel(p, `two.example:${f.port}`);
    expect(t.status).toBe(200);
    t.socket.destroy();
    expect(statusOf(await get(p, `http://none.example:${f.port}/`))).toBe(502);
    expect(r.calls).toEqual(["two.example", "three.example", "two.example", "none.example"]); // one lookup each
    expect(p.stats().refused).toEqual([]);
  });

  it("gives each address but the last two seconds, or its share of the connect time-out if that is less (R1170)", async () => {
    const f = await fixture();
    const connect = vi.spyOn(net, "connect");
    try {
      const waits: unknown[] = [];
      for (const connectMs of [undefined, 1_000]) {
        const p = await proxyOf({
          allowLoopback: false, ...LIMITS, resolve: async () => ["127.0.0.9", "127.0.0.1"], testOnlyPublicLoopbackPorts: [f.port],
          ...(connectMs === undefined ? {} : { testOnlyTimeouts: { connectMs } }),
        });
        expect(statusOf(await get(p, `http://two.example:${f.port}/`))).toBe(200);
        const options = connect.mock.calls.map((c) => c[0] as unknown as net.TcpNetConnectOpts).filter((o) => typeof o === "object").at(-1)!;
        waits.push(options.autoSelectFamilyAttemptTimeout);
      }
      expect(waits).toEqual([2_000, 500]);
    } finally {
      connect.mockRestore();
    }
  });

  it("port 8080 and port 22 are refused; 80 and 443 pass", async () => {
    const tcp = await tcpFixture((s) => s.once("data", () => s.end("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")));
    const r = table({ "site.example": ["93.184.216.34"] });
    const connects: string[] = [];
    const p = await proxyOf({
      allowLoopback: false,
      ...LIMITS,
      resolve: r.resolve,
      testOnlyConnect: (ip, port) => {
        connects.push(`${ip} ${port}`);
        return net.connect(tcp.port, "127.0.0.1");
      },
    });
    for (const port of [8080, 22, 0, 65535, 81, 442, 444]) {
      expect(statusOf(await get(p, `http://site.example:${port}/`)), String(port)).toBe(403);
      const t = await tunnel(p, `site.example:${port}`);
      expect(t.status, String(port)).toBe(403);
      await closed(t.socket);
    }
    for (const target of ["site.example:65536", "site.example:", "site.example", "site.example:443x", "site.example:+443", "site.example:0443"]) {
      const t = await tunnel(p, target);
      expect(t.status, target).toBe(403);
      await closed(t.socket);
    }
    expect(r.calls).toEqual([]);
    expect(connects).toEqual([]);
    expect(p.stats().refused.slice(0, 14).every((x) => x.reason === "port")).toBe(true);

    expect(statusOf(await get(p, "http://site.example/"))).toBe(204);
    expect(statusOf(await get(p, "http://site.example:443/"))).toBe(204);
    for (const target of ["site.example:443", "site.example:80"]) {
      const t = await tunnel(p, target);
      expect(t.status, target).toBe(200);
      t.socket.destroy();
    }
    expect(connects).toEqual(["93.184.216.34 80", "93.184.216.34 443", "93.184.216.34 443", "93.184.216.34 80"]);
  });
});

describe("the check is on the resolved addresses, never on the text of the host", () => {
  async function recorder(answers: Record<string, string[] | (() => string[])>, o: Partial<Parameters<typeof startFetchProxy>[0]> = {}) {
    const r = table(answers);
    const connects: string[] = [];
    const tcp = await tcpFixture((s) => s.once("data", () => s.end("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")));
    const p = await proxyOf({
      allowLoopback: false,
      ...LIMITS,
      resolve: r.resolve,
      testOnlyConnect: (ip, port) => {
        connects.push(`${ip} ${port}`);
        return net.connect(tcp.port, "127.0.0.1");
      },
      ...o,
    });
    return { p, calls: r.calls, connects };
  }

  it("literal addresses are checked as they are, IPv4 and bracketed IPv6, mapped or not, without a lookup", async () => {
    const { p, calls, connects } = await recorder({});
    for (const url of ["http://10.0.0.1/", "http://[fd00::1]/", "http://[::ffff:10.0.0.1]/", "http://[::ffff:a00:1]/", "http://[64:ff9b::a00:1]/", "http://0.0.0.0/"]) {
      expect(statusOf(await get(p, url)), url).toBe(403);
    }
    for (const target of ["10.0.0.1:443", "[fd00::1]:443", "[::ffff:10.0.0.1]:443", "[::10.0.0.1]:443", "[fe80::1]:443"]) {
      const t = await tunnel(p, target);
      expect(t.status, target).toBe(403);
      await closed(t.socket);
    }
    expect(statusOf(await get(p, "http://93.184.216.34/"))).toBe(204);
    const t = await tunnel(p, "[2606:4700::1111]:443");
    expect(t.status).toBe(200);
    t.socket.destroy();
    expect(calls).toEqual([]);
    expect(connects).toEqual(["93.184.216.34 80", "2606:4700::1111 443"]);
  });

  it("the decimal, octal and hexadecimal spellings of 127.0.0.1 are refused as what the system's resolver makes of them", async () => {
    // No resolver stand-in: the system's (a numeric name is answered without asking any server).
    const connects: string[] = [];
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, testOnlyConnect: (ip, port) => (connects.push(`${ip} ${port}`), new net.Socket()) });
    for (const url of ["http://2130706433/", "http://0x7f.1/", "http://0177.0.0.1/", "http://127.1/", "http://0x7f000001/"]) {
      expect(statusOf(await get(p, url)), url).toBe(403);
    }
    for (const target of ["2130706433:443", "0x7f.1:443", "0177.0.0.1:443", "127.1:443", "0x7f000001:443"]) {
      const t = await tunnel(p, target);
      expect(t.status, target).toBe(403);
      await closed(t.socket);
    }
    expect(connects).toEqual([]);
    expect(new Set(p.stats().refused.map((x) => x.reason))).toEqual(new Set(["private-address"]));
  });

  it("an odd spelling is handed to the resolver, and its answer, not the text, decides", async () => {
    const { p, calls, connects } = await recorder({ "0x7f.1": ["93.184.216.34"], "0177.0.0.1": ["10.0.0.1"] });
    const t = await tunnel(p, "0x7f.1:443");
    expect(t.status).toBe(200);
    t.socket.destroy();
    const u = await tunnel(p, "0177.0.0.1:443");
    expect(u.status).toBe(403);
    expect(calls).toEqual(["0x7f.1", "0177.0.0.1"]);
    expect(connects).toEqual(["93.184.216.34 443"]);
  });

  it("localhost, localhost. and a name with a trailing dot are looked up and their answers checked", async () => {
    const { p, calls, connects } = await recorder({ localhost: ["127.0.0.1", "::1"], "localhost.": ["127.0.0.1"], "public.example.": ["93.184.216.34"], "local.example.": ["192.168.0.10"] });
    for (const host of ["localhost", "localhost.", "local.example."]) {
      expect(statusOf(await get(p, `http://${host}/`)), host).toBe(403);
      const t = await tunnel(p, `${host}:443`);
      expect(t.status, host).toBe(403);
      await closed(t.socket);
    }
    expect(statusOf(await get(p, "http://public.example./"))).toBe(204);
    expect(calls).toEqual(["localhost", "localhost", "localhost.", "localhost.", "local.example.", "local.example.", "public.example."]);
    expect(connects).toEqual(["93.184.216.34 80"]);
  });

  it("an IPv6 address with a zone id is refused, even a public one, and nothing is looked up", async () => {
    const { p, calls, connects } = await recorder({});
    for (const target of ["[fe80::1%eth0]:443", "[fe80::1%25eth0]:443", "[2606:4700::1111%eth0]:443", "[2606:4700::1111%251]:443"]) {
      const t = await tunnel(p, target);
      expect(t.status, target).toBe(403);
      await closed(t.socket);
    }
    for (const url of ["http://[fe80::1%25eth0]/", "http://[2606:4700::1111%25eth0]/"]) {
      expect(statusOf(await exchange(p, `GET ${url} HTTP/1.1\r\nHost: x\r\n${auth(p)}Connection: close\r\n\r\n`)), url).toBe(403);
    }
    expect(calls).toEqual([]);
    expect(connects).toEqual([]);
  });

  it("a name that resolves to no address, a resolver that throws, and one that never answers: unresolved, nothing connected", async () => {
    let release: (v: string[]) => void = () => {};
    const never = new Promise<string[]>((r) => (release = r));
    onTestFinished(() => release(["93.184.216.34"]));
    const calls: string[] = [];
    const connects: string[] = [];
    const p = await proxyOf({
      allowLoopback: false,
      ...LIMITS,
      resolve: (h) => {
        calls.push(h);
        if (h === "empty.example") return Promise.resolve([]);
        if (h === "throws.example") return Promise.reject(new Error("SERVFAIL for throws.example"));
        if (h === "sync-throws.example") throw new Error("boom");
        if (h === "garbage.example") return Promise.resolve("93.184.216.34" as unknown as string[]);
        return never;
      },
      testOnlyConnect: (ip, port) => (connects.push(`${ip} ${port}`), new net.Socket()),
      testOnlyTimeouts: { resolveMs: 200 },
    });
    for (const host of ["empty.example", "throws.example", "sync-throws.example", "garbage.example", "slow.example"]) {
      expect(statusOf(await get(p, `http://${host}/`)), host).toBe(403);
    }
    const t = await tunnel(p, "slow.example:443");
    expect(t.status).toBe(403);
    expect(p.stats().refused.map((x) => x.reason)).toEqual(Array(6).fill("unresolved"));
    // The late answer connects nothing.
    release(["93.184.216.34"]);
    await never;
    await new Promise((r) => setImmediate(r));
    expect(connects).toEqual([]);
    expect(calls).toHaveLength(6);
  });

  it("the resolver's wait is bounded by PROXY_RESOLVE_TIMEOUT_MS", () => {
    expect(PROXY_RESOLVE_TIMEOUT_MS).toBe(10_000);
  });
});

describe("what the proxy serves and passes on", () => {
  it("only CONNECT and absolute-URI requests with scheme http are served; the refusal names no host", async () => {
    const r = table({ "site.example": ["93.184.216.34"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyConnect: () => new net.Socket() });
    const a = auth(p);
    for (const head of [
      `GET /relative HTTP/1.1\r\nHost: site.example\r\n${a}`,
      `GET ftp://site.example/file HTTP/1.1\r\nHost: site.example\r\n${a}`,
      `GET https://site.example/ HTTP/1.1\r\nHost: site.example\r\n${a}`,
      `GET file:///etc/passwd HTTP/1.1\r\nHost: site.example\r\n${a}`,
      `POST ws://site.example/ HTTP/1.1\r\nHost: site.example\r\n${a}`,
      `GET * HTTP/1.1\r\nHost: site.example\r\n${a}`,
      `CONNECT /site.example:443 HTTP/1.1\r\nHost: site.example\r\n${a}`,
      `CONNECT http://site.example:443/ HTTP/1.1\r\nHost: site.example\r\n${a}`,
      `CONNECT user@site.example:443 HTTP/1.1\r\nHost: site.example\r\n${a}`,
      `CONNECT ::1:443 HTTP/1.1\r\nHost: site.example\r\n${a}`,
    ]) {
      const answer = await exchange(p, `${head}Connection: close\r\n\r\n`);
      expect(statusOf(answer), head).toBe(403);
      expect(answer.toLowerCase(), head).not.toContain("site.example");
    }
    // One the parser cannot read gets the same fixed refusal, and is not recorded.
    const unreadable = await exchange(p, `GET http:site.example/ HTTP/1.1\r\nHost: site.example\r\n${a}Connection: close\r\n\r\n`);
    expect(statusOf(unreadable)).toBe(403);
    expect(unreadable.toLowerCase()).not.toContain("site.example");
    expect(r.calls).toEqual([]);
    expect(p.stats().refused.map((x) => x.reason)).toEqual(Array(10).fill("scheme"));
  });

  it("a connect that fails answers 502 and nothing more", async () => {
    const dead = await tcpFixture();
    const deadPort = dead.port;
    // Close the fixture so its port refuses.
    await opened.pop()!();
    const r = table({ "site.example": ["93.184.216.34"] });
    const p = await proxyOf({
      allowLoopback: false,
      ...LIMITS,
      resolve: r.resolve,
      testOnlyConnect: () => net.connect(deadPort, "127.0.0.1"),
    });
    const plain = await get(p, "http://site.example/");
    expect(statusOf(plain)).toBe(502);
    expect(plain.toLowerCase()).not.toMatch(/site\.example|econnrefused|127\.0\.0\.1/);
    const t = await tunnel(p, "site.example:443");
    expect(t.status).toBe(502);
    expect(t.head.toLowerCase()).not.toMatch(/site\.example|econnrefused|127\.0\.0\.1/);
    expect(p.stats().refused).toEqual([]);
  });

  it("headers pass unchanged both ways except Proxy-Authorization and Proxy-Connection; the request line becomes origin-form", async () => {
    const f = await fixture();
    const r = table({ "site.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [f.port] });
    const body = "a=1&b=2";
    const answer = await exchange(
      p,
      `POST http://site.example:${f.port}/headers?x=1#frag HTTP/1.1\r\nHost: site.example:${f.port}\r\n${auth(p)}Proxy-Connection: keep-alive\r\n` +
        `X-Lower: 1\r\nx-MiXeD-Case: Two\r\nCookie: c=1\r\nAccept: */*\r\nAccept: text/html\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`,
    );
    expect(statusOf(answer)).toBe(200);
    const seen = f.requests[0]!;
    expect(seen.method).toBe("POST");
    expect(seen.url).toBe("/headers?x=1");
    expect(seen.rawHeaders).toEqual([
      "Host", `site.example:${f.port}`, "X-Lower", "1", "x-MiXeD-Case", "Two", "Cookie", "c=1", "Accept", "*/*", "Accept", "text/html",
      "Content-Length", String(body.length), "Connection", "close",
    ]);
    expect(JSON.parse(answer.split("\r\n\r\n")[1]!).body).toBe(body);
    const head = answer.split("\r\n\r\n")[0]!.split("\r\n");
    expect(head[0]).toBe("HTTP/1.1 200 OK"); // the proxy's own phrase, never the upstream's "Fine" (R858)
    expect(head.slice(1, 6)).toEqual(["X-Custom: a", "Set-Cookie: one=1", "Set-Cookie: two=2", "x-MiXeD: v", expect.stringMatching(/^Content-Length: \d+$/)]);
    expect(head.some((h) => /^date:/i.test(h))).toBe(false);
  });

  it("a request without a Host header is sent with the address's host, never the address it connects to", async () => {
    const f = await fixture();
    const r = table({ "site.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [f.port] });
    const answer = await exchange(p, `GET http://site.example:${f.port}/headers HTTP/1.0\r\n${auth(p)}\r\n`);
    expect(statusOf(answer.replace("HTTP/1.0", "HTTP/1.1"))).toBe(200);
    expect(f.requests[0]!.rawHeaders.slice(0, 2)).toEqual(["Host", `site.example:${f.port}`]);
  });
});

describe("limits, time-outs and the end", () => {
  it("after 100 MB the tunnel ends and stats().refused has too-much-data; after 2,000 requests, too-many-requests", async () => {
    const chunk = Buffer.alloc(256 * 1024, 7);
    const source = await tcpFixture((s) => {
      const pump = (): void => {
        while (!s.destroyed && s.write(chunk));
      };
      s.on("drain", pump);
      pump();
    });
    const quiet = await tcpFixture();
    const r = table({ "big.example": ["127.0.0.1"], "quiet.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [source.port, quiet.port] });
    const other = await tunnel(p, `quiet.example:${quiet.port}`);
    expect(other.status).toBe(200);
    const t = await tunnel(p, `big.example:${source.port}`);
    expect(t.status).toBe(200);
    let received = 0;
    t.socket.on("data", (c: Buffer) => (received += c.length));
    await Promise.all([closed(t.socket), closed(other.socket)]);
    expect(received).toBeLessThanOrEqual(LIMITS.maxBytes);
    expect(received).toBeGreaterThan(LIMITS.maxBytes - 4 * 1024 * 1024);
    expect(p.stats().bytes).toBeGreaterThanOrEqual(LIMITS.maxBytes);
    expect(p.stats().refused).toEqual([{ reason: "too-much-data", mainFrame: false }]);
    // After it, nothing more is served, and it is recorded once.
    expect(statusOf(await get(p, `http://big.example:${source.port}/`))).toBe(403);
    expect(p.stats().refused).toHaveLength(1);

    const q = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve });
    for (let i = 0; i < 2_000; i++) {
      const answer = await get(q, `http://big.example:8080/${i}`);
      if (statusOf(answer) !== 403) throw new Error(`request ${i}: ${statusOf(answer)}`);
    }
    expect(q.stats().requests).toBe(2_000);
    expect(q.stats().refused.every((x) => x.reason === "port")).toBe(true);
    expect(statusOf(await get(q, `http://big.example:8080/more`))).toBe(403);
    const t2 = await tunnel(q, "big.example:443");
    expect(t2.status).toBe(403);
    expect(q.stats().requests).toBe(2_002);
    expect(q.stats().refused.slice(2_000)).toEqual([{ reason: "too-many-requests", mainFrame: false }]);
    expect(r.calls).toEqual(["quiet.example", "big.example"]);
  });

  it("maxBytes counts both directions: an upload alone and a download alone each reach it", async () => {
    const sink = await tcpFixture();
    const chunk = Buffer.alloc(16 * 1024, 1);
    const source = await tcpFixture((s) => s.once("data", () => s.write(Buffer.alloc(200 * 1024, 2))));
    const r = table({ "sink.example": ["127.0.0.1"], "source.example": ["127.0.0.1"] });
    const limits = { maxBytes: 100 * 1024, maxRequests: 100 };
    const up = await proxyOf({ allowLoopback: false, ...limits, resolve: r.resolve, testOnlyPublicLoopbackPorts: [sink.port] });
    const t = await tunnel(up, `sink.example:${sink.port}`);
    expect(t.status).toBe(200);
    const writing = setInterval(() => t.socket.write(chunk), 1);
    await closed(t.socket);
    clearInterval(writing);
    expect(up.stats().refused).toEqual([{ reason: "too-much-data", mainFrame: false }]);
    expect(sink.received).toBeLessThan(limits.maxBytes + 64 * 1024);

    const down = await proxyOf({ allowLoopback: false, ...limits, resolve: r.resolve, testOnlyPublicLoopbackPorts: [source.port] });
    const d = await tunnel(down, `source.example:${source.port}`);
    expect(d.status).toBe(200);
    d.socket.write("x");
    await closed(d.socket);
    expect(down.stats().refused).toEqual([{ reason: "too-much-data", mainFrame: false }]);

    // Plain http counts the request's body too.
    const f = await fixture();
    const r2 = table({ "site.example": ["127.0.0.1"] });
    const plain = await proxyOf({ allowLoopback: false, ...limits, resolve: r2.resolve, testOnlyPublicLoopbackPorts: [f.port] });
    const big = "z".repeat(150 * 1024);
    await exchange(plain, `POST http://site.example:${f.port}/headers HTTP/1.1\r\nHost: site.example\r\n${auth(plain)}Content-Length: ${big.length}\r\nConnection: close\r\n\r\n${big}`);
    expect(plain.stats().refused).toEqual([{ reason: "too-much-data", mainFrame: false }]);
  });

  it("a connect that does not finish ends after the connect time-out (PROXY_CONNECT_TIMEOUT_MS = 10 s, shortened here)", async () => {
    expect(PROXY_CONNECT_TIMEOUT_MS).toBe(10_000);
    const r = table({ "site.example": ["93.184.216.34"] });
    const stalled: net.Socket[] = [];
    const p = await proxyOf({
      allowLoopback: false,
      ...LIMITS,
      resolve: r.resolve,
      testOnlyConnect: () => {
        const s = new net.Socket(); // never connects
        stalled.push(s);
        return s;
      },
      testOnlyTimeouts: { connectMs: 150 },
    });
    const started = Date.now();
    expect(statusOf(await get(p, "http://site.example/"))).toBe(502);
    const t = await tunnel(p, "site.example:443");
    expect(t.status).toBe(502);
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    expect(stalled).toHaveLength(2);
    expect(stalled.every((s) => s.destroyed)).toBe(true);
  });

  /**
   * The idle time-out case below. With `upstreamFirst`, the client keeps its half of the quiet tunnel open until the
   * quiet fixture's socket has closed, so that the fixture's "close" comes first, as it can on a busy runner (CI #533,
   * #534). Without it, both sockets usually close in the same turn of the event loop and the client's "close" comes first.
   */
  async function idleTimeOut(upstreamFirst: boolean): Promise<void> {
    expect(PROXY_IDLE_TIMEOUT_MS).toBe(30_000);
    const quiet = await tcpFixture();
    const echo = await tcpFixture((s) => s.on("data", (d: Buffer) => s.write(d)));
    const r = table({ "quiet.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [quiet.port, echo.port], testOnlyTimeouts: { idleMs: 300 } });
    const busy = await tunnel(p, `quiet.example:${echo.port}`);
    const started = Date.now();
    const t = await tunnel(p, `quiet.example:${quiet.port}`);
    expect(t.status).toBe(200);
    if (upstreamFirst) {
      await until(() => quiet.sockets.length === 1);
      t.socket.allowHalfOpen = true;
      quiet.sockets[0]!.once("close", () => t.socket.end());
    }
    const ping = setInterval(() => busy.socket.write("."), 50);
    await closed(t.socket);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    // The fixture's socket may have closed before the client's (CI #533, #534); `closed` sees that too.
    await closed(quiet.sockets[0]!);
    expect(busy.socket.destroyed).toBe(false);
    clearInterval(ping);
    await closed(busy.socket);
    // An upstream that never answers a plain request is ended too.
    const f = await tcpFixture();
    const q = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: table({ "mute.example": ["127.0.0.1"] }).resolve, testOnlyPublicLoopbackPorts: [f.port], testOnlyTimeouts: { idleMs: 300 } });
    const answer = await get(q, `http://mute.example:${f.port}/`);
    expect([0, 502]).toContain(statusOf(answer));
  }

  it("a tunnel that carries nothing ends after the idle time-out (PROXY_IDLE_TIMEOUT_MS = 30 s, shortened here), and a busy one does not", () => idleTimeOut(false));

  it("the same when the quiet fixture's socket closes before the client's (CI #533, #534)", () => idleTimeOut(true));

  it("close() stops listening and destroys every open socket, client and upstream side, before it returns; after it no byte moves", async () => {
    const chunk = Buffer.alloc(8 * 1024, 3);
    const source = await tcpFixture((s) => {
      const timer = setInterval(() => !s.destroyed && s.write(chunk), 5);
      s.on("close", () => clearInterval(timer));
    });
    const sink = await tcpFixture();
    let release: (v: string[]) => void = () => {};
    const held = new Promise<string[]>((r) => (release = r));
    onTestFinished(() => release(["127.0.0.1"]));
    const upstream: net.Socket[] = [];
    const asked: string[] = [];
    const p = await startFetchProxy({
      allowLoopback: false,
      ...LIMITS,
      resolve: (h) => (asked.push(h), h === "held.example" ? held : Promise.resolve(["127.0.0.1"])),
      testOnlyPublicLoopbackPorts: [source.port, sink.port],
      testOnlyConnect: (ip, port) => {
        const s = net.connect({ host: ip, port });
        upstream.push(s);
        return s;
      },
    });
    const down = await tunnel(p, `down.example:${source.port}`);
    const up = await tunnel(p, `up.example:${sink.port}`);
    expect([down.status, up.status]).toEqual([200, 200]);
    const writing = setInterval(() => !up.socket.destroyed && up.socket.write(chunk), 5);
    await new Promise<void>((r) => down.socket.once("data", () => r()));
    await new Promise<void>((r) => (sink.received > 0 ? r() : sink.sockets[0]!.once("data", () => r())));
    const pending = tunnel(p, `held.example:${sink.port}`);
    await new Promise<void>((r) => {
      const wait = (): void => void (asked.includes("held.example") ? r() : setImmediate(wait));
      wait();
    });

    p.close();
    expect(upstream).toHaveLength(2);
    expect(upstream.every((s) => s.destroyed)).toBe(true);
    const bytes = p.stats().bytes;
    const receivedBySink = sink.received;

    await Promise.all([closed(down.socket), closed(up.socket), closed(source.sockets[0]!), closed(sink.sockets[0]!)]);
    clearInterval(writing);
    const late = await pending;
    expect(late.status).toBe(0);
    release(["127.0.0.1"]);
    await held;
    await new Promise((r) => setImmediate(r));
    expect(upstream).toHaveLength(2);
    // The lookup that close() cut short is not recorded as anything.
    expect(p.stats().refused).toEqual([]);
    expect(p.stats().bytes).toBe(bytes);
    expect(sink.received).toBe(receivedBySink);
    expect(source.connections + sink.connections).toBe(2);
    // No new connection is accepted.
    const refused = await new Promise<boolean>((r) => {
      const s = net.connect(portOf(p), "127.0.0.1");
      s.on("connect", () => (s.destroy(), r(false)));
      s.on("error", () => r(true));
    });
    expect(refused).toBe(true);
    // A second close is harmless.
    p.close();
  });

  it("a client that leaves during the lookup: nothing is connected and nothing recorded", async () => {
    let release: (v: string[]) => void = () => {};
    const held = new Promise<string[]>((r) => (release = r));
    onTestFinished(() => release(["93.184.216.34"]));
    const asked: string[] = [];
    const connects: string[] = [];
    const p = await proxyOf({
      allowLoopback: false,
      ...LIMITS,
      resolve: (h) => (asked.push(h), held),
      testOnlyConnect: (ip, port) => (connects.push(`${ip} ${port}`), new net.Socket()),
    });
    const s = net.connect(portOf(p), "127.0.0.1");
    s.on("error", () => {});
    s.write(`CONNECT site.example:443 HTTP/1.1\r\nHost: site.example:443\r\n${auth(p)}\r\n`);
    await new Promise<void>((r) => {
      const wait = (): void => void (asked.length > 0 ? r() : setImmediate(wait));
      wait();
    });
    s.resetAndDestroy();
    await closed(s);
    // A barrier, not a sleep: by the time the proxy has answered a whole new exchange (accept, read, write),
    // it has read the reset that came before it.
    expect(statusOf(await exchange(p, "GET http://x.example/ HTTP/1.1\r\nHost: x.example\r\n\r\n"))).toBe(407);
    release(["93.184.216.34"]);
    await held;
    await new Promise((r) => setImmediate(r));
    expect(connects).toEqual([]);
    expect(p.stats()).toEqual({ requests: 1, bytes: expect.any(Number), refused: [] });
  });
});

describe("the page itself, and silence", () => {
  it("isMainRefused answers the most recent refusal recorded for exactly that address, and marks its refusals mainFrame", async () => {
    const f = await fixture();
    const r = table({ "site.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, maxBytes: LIMITS.maxBytes, maxRequests: 3, resolve: r.resolve, testOnlyPublicLoopbackPorts: [f.port] });
    expect(statusOf(await get(p, "http://10.0.0.1/page"))).toBe(403);
    const t = await tunnel(p, "192.168.1.1:443");
    expect(t.status).toBe(403);
    await closed(t.socket);
    expect(statusOf(await get(p, `http://site.example:${f.port}/fine`))).toBe(200);
    // Over the request limit: the address that was first served is now refused, and the refused one again.
    expect(statusOf(await get(p, `http://site.example:${f.port}/fine`))).toBe(403);
    expect(statusOf(await get(p, "http://10.0.0.1/page"))).toBe(403);

    expect(p.isMainRefused("http://10.0.0.1/page")).toBe("too-many-requests");
    expect(p.isMainRefused("http://10.0.0.1/page#part")).toBe("too-many-requests");
    expect(p.isMainRefused("http://10.0.0.1/other")).toBeUndefined();
    expect(p.isMainRefused("https://192.168.1.1/any/path?q=1")).toBe("private-address");
    expect(p.isMainRefused("https://192.168.1.1:8443/")).toBeUndefined();
    expect(p.isMainRefused(`http://site.example:${f.port}/fine`)).toBe("too-many-requests");
    expect(p.isMainRefused("not an address")).toBeUndefined();
    // too-many-requests is counted once in stats(), whatever the number of keys it was recorded under.
    expect(p.stats().refused).toEqual([
      { reason: "private-address", mainFrame: true },
      { reason: "private-address", mainFrame: true },
      { reason: "too-many-requests", mainFrame: true },
    ]);
  });

  it("isMainRefused: a tunnel refused after the name's answer turned private, and the request after the one that first hit maxRequests, answer their reasons", async () => {
    const tcp = await tcpFixture();
    let flips = 0;
    const r = table({
      "flip.example": () => (flips++ === 0 ? ["127.0.0.1"] : ["10.0.0.1"]),
      "a.example": ["127.0.0.1"],
      "b.example": ["127.0.0.1"],
      "c.example": ["127.0.0.1"],
    });
    const p = await proxyOf({ allowLoopback: false, maxBytes: LIMITS.maxBytes, maxRequests: 3, resolve: r.resolve, testOnlyPublicLoopbackPorts: [tcp.port] });
    const first = await tunnel(p, `flip.example:${tcp.port}`);
    expect(first.status).toBe(200);
    first.socket.destroy();
    // Let through first: nothing to answer yet.
    expect(p.isMainRefused(`https://flip.example:${tcp.port}/`)).toBeUndefined();
    const second = await tunnel(p, `flip.example:${tcp.port}`);
    expect(second.status).toBe(403);
    expect(p.isMainRefused(`https://flip.example:${tcp.port}/`)).toBe("private-address");
    // The third request is let through; the fourth is the first over the limit, the fifth the next.
    const third = await tunnel(p, `a.example:${tcp.port}`);
    expect(third.status).toBe(200);
    third.socket.destroy();
    expect(statusOf(await get(p, `http://b.example:${tcp.port}/`))).toBe(403);
    expect(statusOf(await get(p, `http://c.example:${tcp.port}/`))).toBe(403);
    expect(p.isMainRefused(`http://b.example:${tcp.port}/`)).toBe("too-many-requests");
    expect(p.isMainRefused(`http://c.example:${tcp.port}/`)).toBe("too-many-requests");
    // Refused for a private address first, then over the limit: the later one.
    expect((await tunnel(p, `flip.example:${tcp.port}`)).status).toBe(403);
    expect(p.isMainRefused(`https://flip.example:${tcp.port}/`)).toBe("too-many-requests");
    // A key never refused.
    expect(p.isMainRefused(`https://a.example:${tcp.port}/`)).toBeUndefined();
    expect(p.isMainRefused(`http://d.example:${tcp.port}/`)).toBeUndefined();
    expect(p.stats().refused).toEqual([
      { reason: "private-address", mainFrame: true },
      { reason: "too-many-requests", mainFrame: true },
    ]);
  });

  it("isMainRefused: a request refused because the byte limit was already reached answers too-much-data; the per-address record holds at most maxRequests addresses", async () => {
    const source = await tcpFixture((s) => s.once("data", () => s.write(Buffer.alloc(64 * 1024, 1))));
    const r = table({ "big.example": ["127.0.0.1"], "after.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, maxBytes: 32 * 1024, maxRequests: 100, resolve: r.resolve, testOnlyPublicLoopbackPorts: [source.port] });
    const t = await tunnel(p, `big.example:${source.port}`);
    t.socket.write("x");
    await closed(t.socket);
    expect(statusOf(await get(p, `http://after.example:${source.port}/`))).toBe(403);
    expect(p.isMainRefused(`http://after.example:${source.port}/`)).toBe("too-much-data");
    expect(p.isMainRefused(`https://big.example:${source.port}/`)).toBeUndefined();
    // The byte limit is in stats() once, as before (from the moment it was reached, not per request).
    expect(p.stats().refused).toEqual([{ reason: "too-much-data", mainFrame: false }]);

    // The bound: with maxRequests 2, two refused addresses are held; a third new one is not, an old one still changes.
    const q = await proxyOf({ allowLoopback: false, maxBytes: LIMITS.maxBytes, maxRequests: 2, resolve: r.resolve });
    expect(statusOf(await get(q, "http://10.0.0.1/one"))).toBe(403);
    expect(statusOf(await get(q, "http://10.0.0.1/two"))).toBe(403);
    expect(statusOf(await get(q, "http://10.0.0.1/three"))).toBe(403);
    expect(statusOf(await get(q, "http://10.0.0.1/one"))).toBe(403);
    expect(q.isMainRefused("http://10.0.0.1/one")).toBe("too-many-requests");
    expect(q.isMainRefused("http://10.0.0.1/two")).toBe("private-address");
    expect(q.isMainRefused("http://10.0.0.1/three")).toBeUndefined();
  });

  it("the proxy never logs a host or an address", async () => {
    const spies = [
      ...(["log", "info", "warn", "error", "debug", "trace"] as const).map((m) => vi.spyOn(console, m)),
      vi.spyOn(process.stdout, "write"),
      vi.spyOn(process.stderr, "write"),
      vi.spyOn(process, "emitWarning"),
    ];
    onTestFinished(() => spies.forEach((s) => s.mockRestore()));
    const f = await fixture();
    const reset = await tcpFixture((s) => s.once("data", () => s.resetAndDestroy()));
    const r = table({ "secret-host.example": ["127.0.0.1"], "private.example": ["10.9.8.7"], "throws.example": [] });
    const p = await proxyOf({ allowLoopback: false, maxBytes: 64 * 1024, maxRequests: 40, resolve: r.resolve, testOnlyPublicLoopbackPorts: [f.port, reset.port] });
    await get(p, `http://secret-host.example:${f.port}/headers`);
    await get(p, "http://private.example/");
    await get(p, "http://throws.example/");
    await get(p, "http://nowhere.example/");
    await get(p, "http://10.0.0.1/");
    await get(p, `http://secret-host.example:${reset.port}/`);
    await get(p, "http://secret-host.example:8080/");
    await get(p, "ftp://secret-host.example/");
    await exchange(p, "GARBAGE\r\n\r\n");
    await exchange(p, `GET http://secret-host.example/ HTTP/1.1\r\nHost: x\r\nContent-Length: nope\r\n${auth(p)}\r\n`);
    await get(p, "http://secret-host.example/", "", false);
    const t = await tunnel(p, `secret-host.example:${reset.port}`);
    t.socket.write("hello");
    await closed(t.socket);
    const u = await tunnel(p, `secret-host.example:${f.port}`);
    u.socket.resetAndDestroy();
    const v = await tunnel(p, `secret-host.example:${f.port}`);
    v.socket.write("x".repeat(80 * 1024));
    await closed(v.socket);
    p.close();
    await new Promise((res) => setImmediate(res));
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    expect(p.stats().refused.length).toBeGreaterThan(3);
  });
});

// ---------------------------------------------------------------------------------------------
// The review's round (Ruling R855).

/** Records every uncaught exception and unhandled rejection of the process for the rest of the test. */
function processFaults(): unknown[] {
  const seen: unknown[] = [];
  const record = (e: unknown): void => void seen.push(e);
  process.on("uncaughtException", record);
  process.on("unhandledRejection", record);
  onTestFinished(() => {
    process.off("uncaughtException", record);
    process.off("unhandledRejection", record);
  });
  return seen;
}

/** A raw TCP "server" that reads one request head and writes `answerFor(path)` as it is (latin1), then ends. */
async function rawUpstream(answerFor: (path: string) => string): Promise<TcpFixture> {
  return tcpFixture((s) => {
    let got = "";
    const onData = (d: Buffer): void => {
      got += d.toString("latin1");
      if (!got.includes("\r\n\r\n")) return;
      s.off("data", onData);
      const path = /^\S+ (\S+)/.exec(got)?.[1] ?? "";
      s.end(Buffer.from(answerFor(path), "latin1"));
    };
    s.on("data", onData);
  });
}

const FIXED_502 = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
const FIXED_403 = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

/** How many timers keep the process alive now (socket idle timers and unref'd ones are not counted). */
function liveTimers(): number {
  return process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
}

/** Waits (by turns of the event loop, not by time) until `done()` holds. */
function until(done: () => boolean): Promise<void> {
  return new Promise((r) => {
    const look = (): void => void (done() ? r() : setImmediate(look));
    look();
  });
}

/** Runs `fn` with NODE_ENV=production, restored afterwards. */
async function inProduction<T>(fn: () => Promise<T>): Promise<T> {
  const before = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = before;
  }
}

describe("a stranger's answer cannot make the proxy throw (C1)", () => {
  it("an answer whose status cannot be passed on gets the fixed 502, one with an odd reason phrase gets the proxy's own phrase; nothing is thrown or rejected", async () => {
    const faults = processFaults();
    const answers: Record<string, string> = {
      "/099": "HTTP/1.1 099 x\r\nContent-Length: 0\r\n\r\n",
      "/000": "HTTP/1.1 000 x\r\nContent-Length: 0\r\n\r\n",
      "/ctl": "HTTP/1.1 200 O\x01K\r\nContent-Length: 2\r\n\r\nhi",
      "/del": "HTTP/1.1 200 O\x7fK\r\nContent-Length: 2\r\n\r\nhi",
      "/latin": "HTTP/1.1 200 O\xe9K\r\nContent-Length: 2\r\n\r\nhi",
      // Found by the fuzz: Node's outgoing side throws on a Trailer header with a length-framed answer.
      "/trailer": "HTTP/1.1 200 OK\r\nTrailer: X-Sum\r\nContent-Length: 2\r\n\r\nhi",
      "/good": "HTTP/1.1 200 Fine\r\nContent-Length: 2\r\n\r\nhi",
    };
    const up = await rawUpstream((path) => answers[path] ?? "");
    const r = table({ "site.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [up.port] });
    for (const path of ["/099", "/000", "/trailer"]) {
      expect(await get(p, `http://site.example:${up.port}${path}`), path).toBe(FIXED_502);
    }
    // The upstream's reason phrase is never passed on, and no answer is refused for it (R858): the proxy writes the
    // standard phrase for the status, and the headers and body arrive intact.
    for (const path of ["/ctl", "/del", "/latin", "/good"]) {
      const answer = await get(p, `http://site.example:${up.port}${path}`);
      const [head, body] = answer.split("\r\n\r\n") as [string, string];
      const lines = head.split("\r\n");
      expect(lines[0], path).toBe("HTTP/1.1 200 OK");
      expect(lines, path).toContain("Content-Length: 2");
      expect(body, path).toBe("hi");
      expect(lines[0], path).not.toMatch(/[\x01\x7f\xe9]|Fine/u);
    }
    await new Promise((res) => setImmediate(res));
    expect(faults).toEqual([]);
  });
});

describe("the test-only options are inert outside tests (R853, point 2)", () => {
  it("testOnlyPublicLoopbackPorts: with NODE_ENV=production the loopback port is refused", async () => {
    const f = await fixture();
    const r = table({ "site.example": ["127.0.0.1"] });
    // In a test run the option works (so that the refusal below is the gate's doing).
    const t = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [f.port] });
    expect(statusOf(await get(t, `http://site.example:${f.port}/`))).toBe(200);
    const before = f.connections;
    await inProduction(async () => {
      const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [f.port], testOnlyExtraPorts: [f.port] });
      expect(statusOf(await get(p, `http://site.example:${f.port}/`))).toBe(403);
      const tun = await tunnel(p, `site.example:${f.port}`);
      expect(tun.status).toBe(403);
      await closed(tun.socket);
    });
    expect(f.connections).toBe(before);
  });

  it("testOnlyExtraPorts: with NODE_ENV=production the extra port is refused", async () => {
    const f = await fixture();
    const r = table({ "site.example": ["127.0.0.1"] });
    const t = await proxyOf({ allowLoopback: true, ...LIMITS, resolve: r.resolve, testOnlyExtraPorts: [f.port] });
    expect(statusOf(await get(t, `http://site.example:${f.port}/`))).toBe(200);
    const before = f.connections;
    await inProduction(async () => {
      const p = await proxyOf({ allowLoopback: true, ...LIMITS, resolve: r.resolve, testOnlyExtraPorts: [f.port] });
      expect(statusOf(await get(p, `http://site.example:${f.port}/`))).toBe(403);
      expect(p.stats().refused).toEqual([{ reason: "port", mainFrame: false }]);
    });
    expect(f.connections).toBe(before);
  });

  it("testOnlyTimeouts: with NODE_ENV=production the real time-outs are armed", async () => {
    let release: (v: string[]) => void = () => {};
    const held = new Promise<string[]>((res) => (release = res));
    onTestFinished(() => release([]));
    const realConnect = net.connect.bind(net) as (...a: unknown[]) => net.Socket;
    const stalled: net.Socket[] = [];
    vi.spyOn(net, "connect").mockImplementation(((...a: unknown[]) => {
      const first = a[0] as { host?: string } | number;
      if (typeof first === "object" && first.host === "93.184.216.34") {
        const s = new net.Socket(); // never connects
        stalled.push(s);
        return s;
      }
      return realConnect(...a);
    }) as typeof net.connect);
    const timers = vi.spyOn(globalThis, "setTimeout");
    const servers = vi.spyOn(http, "createServer");
    onTestFinished(() => void vi.restoreAllMocks());
    const asked: string[] = [];
    await inProduction(async () => {
      const p = await proxyOf({
        allowLoopback: false,
        ...LIMITS,
        resolve: (h) => (asked.push(h), held),
        testOnlyTimeouts: { connectMs: 5, idleMs: 5, resolveMs: 5, headerMs: 5 },
      });
      const server = servers.mock.results.at(-1)!.value as http.Server;
      expect(server.timeout).toBe(PROXY_IDLE_TIMEOUT_MS);
      expect(server.headersTimeout).toBe(PROXY_HEADER_TIMEOUT_MS);
      // The lookup's wait.
      timers.mockClear();
      const s = net.connect(portOf(p), "127.0.0.1");
      s.on("error", () => {});
      s.write(`CONNECT slow.example:443 HTTP/1.1\r\nHost: slow.example:443\r\n${auth(p)}\r\n`);
      await until(() => asked.length > 0);
      expect(timers.mock.calls.map((c) => c[1])).toContain(PROXY_RESOLVE_TIMEOUT_MS);
      expect(timers.mock.calls.map((c) => c[1])).not.toContain(5);
      // The connect's wait and the upstream's idle time-out.
      timers.mockClear();
      const pending = tunnel(p, "93.184.216.34:443");
      await until(() => stalled.length > 0);
      expect(timers.mock.calls.map((c) => c[1])).toContain(PROXY_CONNECT_TIMEOUT_MS);
      expect(timers.mock.calls.map((c) => c[1])).not.toContain(5);
      expect(stalled[0]!.timeout).toBe(PROXY_IDLE_TIMEOUT_MS);
      p.close();
      s.destroy();
      await pending;
    });
  });

  it("testOnlyConnect: with NODE_ENV=production the seam is not called; the system's connect is", async () => {
    const realConnect = net.connect.bind(net) as (...a: unknown[]) => net.Socket;
    const outward: unknown[] = [];
    vi.spyOn(net, "connect").mockImplementation(((...a: unknown[]) => {
      const first = a[0] as { host?: string } | number;
      if (typeof first === "object" && first.host === "93.184.216.34") {
        outward.push(first);
        return new net.Socket(); // never connects: nothing leaves this machine
      }
      return realConnect(...a);
    }) as typeof net.connect);
    onTestFinished(() => void vi.restoreAllMocks());
    const seam = vi.fn(() => new net.Socket());
    await inProduction(async () => {
      const p = await proxyOf({ allowLoopback: false, ...LIMITS, testOnlyConnect: seam });
      const pending = tunnel(p, "93.184.216.34:443");
      await until(() => outward.length > 0);
      expect(seam).not.toHaveBeenCalled();
      expect(outward).toEqual([expect.objectContaining({ host: "93.184.216.34", port: 443 })]);
      p.close();
      await pending;
    });
  });
});

describe("limits and time-outs, each alone (M1, M2, M3)", () => {
  it("the byte limit's edge: exactly maxBytes ends the connections, one byte less does not", async () => {
    const K = 48 * 1024;
    const source = await tcpFixture((s) => s.once("data", () => s.write(Buffer.alloc(K, 5))));
    const r = table({ "edge.example": ["127.0.0.1"] });
    const run = async (maxBytes: number): Promise<{ p: FetchProxy; received: number; socket: net.Socket }> => {
      const p = await proxyOf({ allowLoopback: false, maxBytes, maxRequests: 10, resolve: r.resolve, testOnlyPublicLoopbackPorts: [source.port] });
      const t = await tunnel(p, `edge.example:${source.port}`);
      expect(t.status).toBe(200);
      let received = 0;
      await new Promise<void>((done) => {
        t.socket.on("data", (c: Buffer) => {
          received += c.length;
          if (received >= K) done();
        });
        t.socket.once("close", () => done());
        t.socket.write("x");
      });
      return { p, received, socket: t.socket };
    };
    // Measured: what the whole exchange counts.
    const measured = await run(LIMITS.maxBytes);
    expect(measured.received).toBe(K);
    const total = measured.p.stats().bytes;
    measured.socket.destroy();
    // Exactly at the limit: ended, the last bytes not passed on.
    const at = await run(total);
    expect(at.received).toBeLessThan(K);
    await closed(at.socket);
    expect(at.p.stats().refused).toEqual([{ reason: "too-much-data", mainFrame: false }]);
    // One byte under it (the limit one more): everything passed on, nothing ended.
    const under = await run(total + 1);
    expect(under.received).toBe(K);
    expect(under.p.stats()).toEqual({ requests: 1, bytes: total, refused: [] });
    expect(under.socket.destroyed).toBe(false);
    under.socket.destroy();
  });

  it("the upstream's idle time-out alone: a silent upstream is ended while its client stays busy", async () => {
    const mute = await tcpFixture();
    const r = table({ "mute.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [mute.port], testOnlyTimeouts: { idleMs: 400 } });
    const s = net.connect(portOf(p), "127.0.0.1");
    s.on("error", () => {});
    let got = "";
    s.on("data", (c: Buffer) => (got += c.toString("latin1")));
    s.write(`GET http://mute.example:${mute.port}/ HTTP/1.1\r\nHost: mute.example\r\n${auth(p)}\r\n`);
    await until(() => mute.received > 0);
    // The client keeps its own side busy: the next request's header, one byte every 50 ms.
    s.write("GET http://mute.example/ HTTP/1.1\r\nX-Slow: ");
    const busy = setInterval(() => !s.destroyed && s.write("a"), 50);
    onTestFinished(() => clearInterval(busy));
    await closed(s);
    clearInterval(busy);
    expect(got.startsWith(FIXED_502)).toBe(true);
  });

  it("the client's idle time-out alone: a client that sends nothing, and one waiting on a lookup, are ended", async () => {
    let release: (v: string[]) => void = () => {};
    const held = new Promise<string[]>((res) => (release = res));
    onTestFinished(() => release([]));
    const asked: string[] = [];
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: (h) => (asked.push(h), held), testOnlyTimeouts: { idleMs: 300 } });
    const started = Date.now();
    const silent = net.connect(portOf(p), "127.0.0.1");
    silent.on("error", () => {});
    await closed(silent);
    // Well before the header time-out (10 s) and the lookup's (10 s).
    expect(Date.now() - started).toBeLessThan(5_000);
    const waiting = await (async () => {
      const t0 = Date.now();
      const answer = await get(p, "http://slow.example/");
      return { answer, ms: Date.now() - t0 };
    })();
    expect(asked).toEqual(["slow.example"]);
    expect(waiting.answer).toBe("");
    expect(waiting.ms).toBeLessThan(5_000);
  });

  it("no timer of the proxy is left after a lookup has answered, nor after close() during one", async () => {
    const f = await fixture();
    let release: (v: string[]) => void = () => {};
    const held = new Promise<string[]>((res) => (release = res));
    onTestFinished(() => release([]));
    const asked: string[] = [];
    const p = await proxyOf({
      allowLoopback: false,
      ...LIMITS,
      resolve: (h) => (asked.push(h), h === "held.example" ? held : Promise.resolve(["127.0.0.1"])),
      testOnlyPublicLoopbackPorts: [f.port],
    });
    const before = liveTimers();
    expect(statusOf(await get(p, `http://site.example:${f.port}/`))).toBe(200);
    const t = await tunnel(p, `site.example:${f.port}`);
    expect(t.status).toBe(200);
    t.socket.destroy();
    await closed(t.socket);
    expect(liveTimers()).toBe(before);
    const pending = get(p, `http://held.example:${f.port}/`);
    await until(() => asked.includes("held.example"));
    expect(liveTimers()).toBe(before + 1);
    p.close();
    expect(liveTimers()).toBe(before);
    await pending;
  });

  it("a client that left before the connect finished: nothing is sent upstream", async () => {
    const f = await tcpFixture();
    let up: net.Socket | undefined;
    const r = table({ "site.example": ["93.184.216.34"] });
    const p = await proxyOf({
      allowLoopback: false,
      ...LIMITS,
      resolve: r.resolve,
      testOnlyConnect: () => (up = new net.Socket()), // connected below, by the test, after the client left
    });
    const s = net.connect(portOf(p), "127.0.0.1");
    s.on("error", () => {});
    s.write(`GET http://site.example/ HTTP/1.1\r\nHost: site.example\r\n${auth(p)}\r\n`);
    await until(() => up !== undefined);
    s.resetAndDestroy();
    await closed(s);
    // A barrier, not a sleep: once the proxy has answered a whole new exchange it has read the reset before it.
    expect(statusOf(await exchange(p, "GET http://x.example/ HTTP/1.1\r\nHost: x.example\r\n\r\n"))).toBe(407);
    // The connect finishes now (a destroyed socket connects again when asked to).
    up!.connect(f.port, "127.0.0.1");
    await until(() => f.connections === 1);
    await closed(f.sockets[0]!);
    expect(f.received).toBe(0);
  });

  it("on the plain-http path a client that leaves ends its upstream at once, not at the idle time-out", async () => {
    const mute = await tcpFixture();
    const r = table({ "mute.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [mute.port] });
    const s = net.connect(portOf(p), "127.0.0.1");
    s.on("error", () => {});
    s.write(`GET http://mute.example:${mute.port}/ HTTP/1.1\r\nHost: mute.example\r\n${auth(p)}\r\n`);
    await until(() => mute.received > 0);
    const started = Date.now();
    s.destroy();
    await closed(mute.sockets[0]!);
    expect(Date.now() - started).toBeLessThan(PROXY_IDLE_TIMEOUT_MS / 3);
  });

  it("a header block that never ends is cut after the header time-out (PROXY_HEADER_TIMEOUT_MS = 10 s, shortened here)", async () => {
    expect(PROXY_HEADER_TIMEOUT_MS).toBe(10_000);
    const r = table({ "site.example": ["93.184.216.34"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyTimeouts: { headerMs: 400 } });
    const s = net.connect(portOf(p), "127.0.0.1");
    s.on("error", () => {});
    const started = Date.now();
    s.write("GET http://site.example/ HTTP/1.1\r\nX-Slow: ");
    const dribble = setInterval(() => !s.destroyed && s.write("a"), 50);
    onTestFinished(() => clearInterval(dribble));
    await closed(s);
    clearInterval(dribble);
    const ms = Date.now() - started;
    expect(ms).toBeGreaterThanOrEqual(350);
    expect(ms).toBeLessThan(5_000);
    expect(r.calls).toEqual([]);
  });
});

describe("an upstream cannot ask for the proxy's credentials (M4)", () => {
  it("an upstream 407 gets the fixed 502; Proxy-Authenticate from an upstream never reaches the client, plain or upgrade", async () => {
    const answers: Record<string, string> = {
      "/407": 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="up"\r\nContent-Length: 0\r\n\r\n',
      "/200": 'HTTP/1.1 200 OK\r\nX-Before: 1\r\nProxy-Authenticate: Basic realm="up"\r\nproxy-authenticate: Basic realm="again"\r\nX-After: 2\r\nContent-Length: 2\r\n\r\nhi',
      "/ws": 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nProxy-Authenticate: Basic realm="up"\r\n\r\n',
      "/ws407": 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="up"\r\nContent-Length: 0\r\n\r\n',
    };
    const up = await rawUpstream((path) => answers[path] ?? "");
    const r = table({ "site.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [up.port] });
    expect(await get(p, `http://site.example:${up.port}/407`)).toBe(FIXED_502);
    const fine = await get(p, `http://site.example:${up.port}/200`);
    const fineHead = fine.split("\r\n\r\n")[0]!.split("\r\n");
    expect(fineHead.slice(0, 4)).toEqual(["HTTP/1.1 200 OK", "X-Before: 1", "X-After: 2", "Content-Length: 2"]);
    expect(fine).not.toMatch(/proxy-authenticate/i);
    const ws101 = await ws(p, `http://site.example:${up.port}/ws`);
    expect(ws101.split("\r\n\r\n")[0]!.split("\r\n")).toEqual(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade"]);
    expect(await ws(p, `http://site.example:${up.port}/ws407`)).toBe(FIXED_502);
    expect(up.connections).toBe(4);
  });
});

// ---------------------------------------------------------------------------------------------
// The second look's round (Ruling R865).

/** `work`, or "late" when it has not settled within `ms` (a bound on the wait, not a sleep). */
function within<T>(ms: number, work: Promise<T>): Promise<T | "late"> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Runs `fn` with `Object.prototype[name]` set to `value` (as a polluted prototype would carry it), removed afterwards. */
async function withPrototype<T>(name: string, value: unknown, fn: () => Promise<T>): Promise<T> {
  Object.defineProperty(Object.prototype, name, { value, configurable: true, writable: true, enumerable: false });
  try {
    return await fn();
  } finally {
    delete (Object.prototype as Record<string, unknown>)[name];
  }
}

/** Options without some of their fields, as a caller that left them out (so that a prototype's could show through). */
function without(o: Parameters<typeof startFetchProxy>[0], ...names: string[]): Parameters<typeof startFetchProxy>[0] {
  const copy: Record<string, unknown> = { ...o };
  for (const n of names) delete copy[n];
  return copy as unknown as Parameters<typeof startFetchProxy>[0];
}

/** `net.connect` mocked for one host: a socket that never connects (nothing leaves this machine); the calls recorded. */
function stallConnectsTo(host: string): unknown[] {
  const realConnect = net.connect.bind(net) as (...a: unknown[]) => net.Socket;
  const outward: unknown[] = [];
  vi.spyOn(net, "connect").mockImplementation(((...a: unknown[]) => {
    const first = a[0] as { host?: string } | number;
    if (typeof first === "object" && first.host === host) {
      outward.push(first);
      return new net.Socket();
    }
    return realConnect(...a);
  }) as typeof net.connect);
  onTestFinished(() => void vi.restoreAllMocks());
  return outward;
}

describe("an upstream that closes before any answer head was written (R865, M1)", () => {
  it("an upstream 101 with Upgrade sent to a plain request reaches the client as the fixed 502 within a second, the idle time-out at its real value", async () => {
    const faults = processFaults();
    const up = await rawUpstream(() => "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    const r = table({ "site.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [up.port] });
    expect(await within(1_000, get(p, `http://site.example:${up.port}/plain`))).toBe(FIXED_502);
    expect(up.connections).toBe(1);
    // The proxy still serves.
    const f = await fixture();
    const q = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [f.port] });
    expect(statusOf(await get(q, `http://site.example:${f.port}/`))).toBe(200);
    expect(statusOf(await get(p, `http://site.example:${up.port}/again`))).toBe(502);
    await new Promise((res) => setImmediate(res));
    expect(faults).toEqual([]);
  });
});

describe("the options are read once, and nothing through a prototype (R865, M3)", () => {
  it("testOnlyPublicLoopbackPorts on Object.prototype, NODE_ENV=production: the loopback target is refused", async () => {
    const f = await fixture();
    const outward = stallConnectsTo("127.0.0.1");
    const r = table({ "site.example": ["127.0.0.1"] });
    await inProduction(() =>
      withPrototype("testOnlyPublicLoopbackPorts", [f.port, 80], async () => {
        const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve });
        expect(statusOf(await get(p, `http://site.example:${f.port}/`))).toBe(403);
        expect(statusOf(await get(p, "http://site.example/"))).toBe(403);
        expect(p.stats().refused).toEqual([
          { reason: "port", mainFrame: false },
          { reason: "private-address", mainFrame: false },
        ]);
      }),
    );
    expect(f.connections).toBe(0);
    expect(outward).toEqual([]);
  });

  it("testOnlyExtraPorts on Object.prototype, NODE_ENV=production: the extra port is refused", async () => {
    const f = await fixture();
    const r = table({ "site.example": ["127.0.0.1"] });
    await inProduction(() =>
      withPrototype("testOnlyExtraPorts", [f.port], async () => {
        const p = await proxyOf({ allowLoopback: true, ...LIMITS, resolve: r.resolve });
        expect(statusOf(await get(p, `http://site.example:${f.port}/`))).toBe(403);
        expect(p.stats().refused).toEqual([{ reason: "port", mainFrame: false }]);
      }),
    );
    expect(f.connections).toBe(0);
  });

  it("testOnlyTimeouts on Object.prototype, NODE_ENV=production: the real time-outs are armed", async () => {
    const servers = vi.spyOn(http, "createServer");
    onTestFinished(() => void vi.restoreAllMocks());
    await inProduction(() =>
      withPrototype("testOnlyTimeouts", { connectMs: 5, idleMs: 5, resolveMs: 5, headerMs: 5 }, async () => {
        await proxyOf({ allowLoopback: false, ...LIMITS });
        const server = servers.mock.results.at(-1)!.value as http.Server;
        expect(server.timeout).toBe(PROXY_IDLE_TIMEOUT_MS);
        expect(server.headersTimeout).toBe(PROXY_HEADER_TIMEOUT_MS);
      }),
    );
  });

  it("in a test run too, a test-only time-out left out by the caller is not taken from Object.prototype", async () => {
    const servers = vi.spyOn(http, "createServer");
    onTestFinished(() => void vi.restoreAllMocks());
    await withPrototype("headerMs", 5, async () => {
      await proxyOf({ allowLoopback: false, ...LIMITS, testOnlyTimeouts: { idleMs: 300 } });
      const server = servers.mock.results.at(-1)!.value as http.Server;
      expect(server.timeout).toBe(300);
      expect(server.headersTimeout).toBe(PROXY_HEADER_TIMEOUT_MS);
    });
  });

  it("testOnlyConnect on Object.prototype, NODE_ENV=production: the seam is not called", async () => {
    const outward = stallConnectsTo("93.184.216.34");
    const seam = vi.fn(() => new net.Socket());
    await inProduction(() =>
      withPrototype("testOnlyConnect", seam, async () => {
        const p = await proxyOf({ allowLoopback: false, ...LIMITS });
        const pending = tunnel(p, "93.184.216.34:443");
        await until(() => outward.length > 0 || seam.mock.calls.length > 0);
        expect(seam).not.toHaveBeenCalled();
        p.close();
        await pending;
      }),
    );
  });

  it("allowLoopback, maxBytes and maxRequests on Object.prototype, NODE_ENV=production: none of them counts (a limit left out: no start)", async () => {
    const outward = stallConnectsTo("127.0.0.1");
    await inProduction(async () => {
      // allowLoopback left out by the caller, true on the prototype: loopback still refused.
      await withPrototype("allowLoopback", true, async () => {
        const p = await proxyOf(without({ allowLoopback: false, ...LIMITS }, "allowLoopback"));
        expect(statusOf(await get(p, "http://127.0.0.1/"))).toBe(403);
        expect(p.stats().refused).toEqual([{ reason: "private-address", mainFrame: false }]);
      });
      // A limit left out by the caller, a valid one on the prototype: the start is refused (R872), the prototype not read.
      for (const name of ["maxRequests", "maxBytes"]) {
        await withPrototype(name, 5, async () => {
          await expect(startFetchProxy(without({ allowLoopback: false, ...LIMITS }, name))).rejects.toThrow(TypeError);
        });
      }
    });
    expect(outward).toEqual([]);
  });

  it("a caller that changes its options object after the start changes nothing", async () => {
    const f = await fixture();
    const r = table({ "site.example": ["127.0.0.1"] });
    const o = { allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyExtraPorts: [f.port] };
    const p = await proxyOf(o);
    o.allowLoopback = true;
    o.testOnlyExtraPorts = [];
    expect(statusOf(await get(p, `http://site.example:${f.port}/`))).toBe(403);
    expect(p.stats().refused).toEqual([{ reason: "private-address", mainFrame: false }]);
    expect(f.connections).toBe(0);

    // The limits: maxRequests raised and maxBytes lowered after the start count for nothing.
    const q0 = { allowLoopback: false, maxBytes: LIMITS.maxBytes, maxRequests: 1, resolve: r.resolve };
    const q = await proxyOf(q0);
    q0.maxRequests = 1_000;
    q0.maxBytes = 1;
    expect(statusOf(await get(q, "http://10.0.0.1/one"))).toBe(403);
    expect(statusOf(await get(q, "http://10.0.0.1/two"))).toBe(403);
    expect(q.stats().refused).toEqual([
      { reason: "private-address", mainFrame: false },
      { reason: "too-many-requests", mainFrame: false },
    ]);
  });
});

/** Every key the proxy records a refusal under while `fn` runs: the per-address record and `stats().refused`. */
async function recordedKeys(fn: () => Promise<void>): Promise<{ perKey: Map<string, number>; refusedKeys: string[] }> {
  const reasons = new Set(["private-address", "port", "unresolved", "too-many-requests", "too-much-data", "scheme"]);
  const perKey = new Map<string, number>();
  const refusedKeys: string[] = [];
  const realSet = Map.prototype.set;
  const realPush = Array.prototype.push;
  // Wrapped by hand (a spy would record every call of the whole process); restored in finally.
  Map.prototype.set = function (this: Map<unknown, unknown>, k: unknown, v: unknown) {
    if (this !== perKey && typeof k === "string" && typeof v === "string" && reasons.has(v)) realSet.call(perKey, k, k.length);
    return realSet.call(this, k, v);
  } as typeof Map.prototype.set;
  Array.prototype.push = function (this: unknown[], ...items: unknown[]) {
    if (this !== refusedKeys) {
      for (const it of items) {
        if (typeof it === "object" && it !== null && "reason" in it && "key" in it && typeof (it as { key: unknown }).key === "string") {
          realPush.call(refusedKeys, (it as { key: string }).key);
        }
      }
    }
    return realPush.apply(this, items);
  };
  try {
    await fn();
  } finally {
    Map.prototype.set = realSet;
    Array.prototype.push = realPush;
  }
  return { perKey, refusedKeys };
}

describe("the record of refusals is bounded in characters (R865, point 3)", () => {
  const LONG = 2_048;
  const SHORTENED = LONG + 1 + 64;

  it("a long pasted address answers its own refusal; two long keys that differ only after character 2,048 stay apart", async () => {
    const p = await proxyOf({ allowLoopback: false, maxBytes: LIMITS.maxBytes, maxRequests: 2 });
    const a = `http://10.0.0.1/${"a".repeat(3_000)}1`;
    const b = `http://10.0.0.1/${"a".repeat(3_000)}2`;
    const c = `http://10.0.0.1/${"a".repeat(3_000)}3`;
    expect(statusOf(await get(p, a))).toBe(403);
    expect(statusOf(await get(p, b))).toBe(403);
    // The third request is one too many: recorded under b only.
    expect(statusOf(await get(p, b))).toBe(403);
    expect(p.isMainRefused(a)).toBe("private-address");
    expect(p.isMainRefused(b)).toBe("too-many-requests");
    expect(p.isMainRefused(c)).toBeUndefined();
    expect(p.isMainRefused(`${a}#fragment`)).toBe("private-address");
    expect(p.stats().refused).toEqual([
      { reason: "private-address", mainFrame: true },
      { reason: "private-address", mainFrame: true },
      { reason: "too-many-requests", mainFrame: true },
    ]);
    // A long CONNECT authority too.
    const host = `${"h".repeat(60)}.`.repeat(40) + "example";
    const q = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: table({ [host]: ["10.0.0.1"] }).resolve });
    const t = await tunnel(q, `${host}:443`);
    expect(t.status).toBe(403);
    await closed(t.socket);
    expect(q.isMainRefused(`https://${host}/`)).toBe("private-address");
  });

  it("the worst case (maxRequests 50, keys of 48,000 characters) holds at most 50 × (2,048 + 65) characters in the per-address record", async () => {
    const p = await proxyOf({ allowLoopback: false, maxBytes: LIMITS.maxBytes, maxRequests: 50 });
    // `<` is let in by the parser and percent-encoded by the URL serializer: 16,000 of them make 48,000 characters.
    const address = (i: number): string => `http://10.0.0.1/${i}/${"<".repeat(16_000)}`;
    const { perKey, refusedKeys } = await recordedKeys(async () => {
      for (let i = 0; i < 60; i++) expect(statusOf(await get(p, address(i))), String(i)).toBe(403);
    });
    expect(Math.min(...[...perKey.keys()].map((k) => k.length))).toBe(SHORTENED);
    expect(perKey.size).toBe(50);
    expect([...perKey.values()].reduce((s, n) => s + n, 0)).toBeLessThanOrEqual(50 * SHORTENED);
    // stats().refused: the 50 refused for their address and the first one too many (counted once).
    expect(refusedKeys).toHaveLength(51);
    expect(refusedKeys.every((k) => k.length === SHORTENED)).toBe(true);
    expect(p.isMainRefused(address(0))).toBe("private-address");
    expect(p.isMainRefused(address(49))).toBe("private-address");
    expect(p.isMainRefused(address(50))).toBeUndefined();
    expect(p.stats().refused).toHaveLength(51);
  });
});

describe("two test gaps of the second look (R865, M5)", () => {
  it("passes on 200 KB of header lines, but not 300 KB, plain and upgrade (R1170)", async () => {
    const lines = (kb: number) => Array.from({ length: kb }, (_, i) => `Set-Cookie: c${i}=${"x".repeat(1_004 - String(i).length)}\r\n`).join("");
    const up = await rawUpstream((path) => (path.startsWith("/ws")
      ? `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n${lines(Number(path.slice(3)))}\r\n`
      : `HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n${lines(Number(path.slice(1)))}\r\n`));
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: async () => ["127.0.0.1"], testOnlyPublicLoopbackPorts: [up.port] });
    for (const [kb, plain, upgrade] of [[200, 200, 101], [300, 502, 502]] as const) {
      const answer = await get(p, `http://site.example:${up.port}/${kb}`);
      expect(statusOf(answer)).toBe(plain);
      expect(answer.match(/set-cookie: /gi)?.length ?? 0).toBe(plain === 200 ? kb : 0);
      expect(statusOf(await ws(p, `http://site.example:${up.port}/ws${kb}`))).toBe(upgrade);
    }
  });

  /** An upstream that keeps the head of each request it received and answers it (101 for an upgrade, else an empty 200). */
  async function keepingUpstream(): Promise<TcpFixture & { heads: string[] }> {
    const heads: string[] = [];
    const up = await tcpFixture((s) => {
      let got = "";
      const onData = (d: Buffer): void => {
        got += d.toString("latin1");
        if (!got.includes("\r\n\r\n")) return;
        s.off("data", onData);
        heads.push(got);
        s.end(/^upgrade:/im.test(got)
          ? "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"
          : "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      };
      s.on("data", onData);
    });
    return Object.assign(up, { heads });
  }
  /** The cookies a browser sends back, in its shape: one long line. */
  const cookieLine = (bytes: number): string => `Cookie: ${"x".repeat(bytes)}\r\n`;
  const cookieOf = (head: string | undefined): string => /^cookie: (.*)\r$/im.exec(head ?? "")?.[1] ?? "";

  it.each([20_000, 200 * 1024])("passes on a request whose head has %d bytes of cookies, whole, plain, upgrade and CONNECT (R1170, FR-1190)", async (size) => {
    const up = await keepingUpstream();
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: async () => ["127.0.0.1"], testOnlyPublicLoopbackPorts: [up.port] });
    expect(statusOf(await get(p, `http://site.example:${up.port}/plain`, cookieLine(size)))).toBe(200);
    expect(up.heads[0]).toMatch(/^GET \/plain HTTP\/1\.1\r\n/);
    expect(cookieOf(up.heads[0])).toBe("x".repeat(size));
    expect(statusOf(await ws(p, `http://site.example:${up.port}/ws`, cookieLine(size)))).toBe(101);
    expect(up.heads[1]).toMatch(/^GET \/ws HTTP\/1\.1\r\n/);
    expect(cookieOf(up.heads[1])).toBe("x".repeat(size));
    // As many lines of 1 KB as make the same size.
    const lines = Array.from({ length: Math.floor(size / 1024) }, (_, i) => `X-Line-${i}: ${"y".repeat(1_000)}\r\n`).join("");
    expect(statusOf(await get(p, `http://site.example:${up.port}/lines`, lines))).toBe(200);
    expect(up.heads[2]?.match(/^x-line-\d+: y{1000}\r$/gim)?.length).toBe(Math.floor(size / 1024));
    // A tunnel's own head is read by the proxy and not passed on.
    const connect = await exchange(p, `CONNECT site.example:${up.port} HTTP/1.1\r\nHost: site.example:${up.port}\r\n${auth(p)}${cookieLine(size)}\r\nGET / HTTP/1.1\r\n\r\n`);
    expect(statusOf(connect)).toBe(200);
    expect(up.connections).toBe(4);
    expect(p.stats().refused).toEqual([]);
  });

  it("cuts a request whose head is over 256 KB, without an answer that could pass for the site's: plain, upgrade and CONNECT (R1170, FR-1190)", async () => {
    const up = await keepingUpstream();
    const asked: string[] = [];
    const p = await proxyOf({
      allowLoopback: false, ...LIMITS, resolve: async (h) => (asked.push(h), ["127.0.0.1"]), testOnlyPublicLoopbackPorts: [up.port],
    });
    const long = cookieLine(300 * 1024);
    expect(await get(p, `http://site.example:${up.port}/plain`, long)).toBe("");
    expect(await ws(p, `http://site.example:${up.port}/ws`, long)).toBe("");
    expect(await exchange(p, `CONNECT site.example:${up.port} HTTP/1.1\r\nHost: site.example:${up.port}\r\n${auth(p)}${long}\r\n`)).toBe("");
    expect(asked).toEqual([]);
    expect(up.connections).toBe(0);
    expect(p.stats().refused).toEqual([]);
    // The proxy still works, and the same request with a head it reads is answered.
    expect(statusOf(await get(p, `http://site.example:${up.port}/plain`, cookieLine(1_000)))).toBe(200);
  });

  // Each shape has its own handler in the proxy, and each must count the head before anything else.
  it.each(["plain", "upgrade", "CONNECT"] as const)("counts a long request head towards the limit of bytes before the site is reached: %s (FR-1190)", async (shape) => {
    const up = await keepingUpstream();
    const asked: string[] = [];
    const p = await proxyOf({
      allowLoopback: false, maxBytes: 100 * 1024, maxRequests: LIMITS.maxRequests,
      resolve: async (h) => (asked.push(h), ["127.0.0.1"]), testOnlyPublicLoopbackPorts: [up.port],
    });
    const long = cookieLine(150 * 1024);
    const answer =
      shape === "plain" ? get(p, `http://site.example:${up.port}/plain`, long)
      : shape === "upgrade" ? ws(p, `http://site.example:${up.port}/ws`, long)
      : exchange(p, `CONNECT site.example:${up.port} HTTP/1.1\r\nHost: site.example:${up.port}\r\n${auth(p)}${long}\r\n`);
    expect(await answer).toBe("");
    expect(p.stats().refused).toEqual([{ reason: "too-much-data", mainFrame: false }]);
    expect(p.stats().bytes).toBeGreaterThanOrEqual(150 * 1024);
    expect(up.connections).toBe(0);
    expect(asked).toEqual([]);
  });

  it("an upstream 407 WITHOUT Proxy-Authenticate gets the fixed 502, plain and upgrade", async () => {
    const answers: Record<string, string> = {
      "/407": "HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n",
      "/ws407": "HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n",
    };
    const up = await rawUpstream((path) => answers[path] ?? "");
    const r = table({ "site.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [up.port] });
    expect(await get(p, `http://site.example:${up.port}/407`)).toBe(FIXED_502);
    expect(await ws(p, `http://site.example:${up.port}/ws407`)).toBe(FIXED_502);
    expect(up.connections).toBe(2);
  });

  it("the head of a request answered 407 (wrong credentials) and of one answered 403 (a refused target) is counted", async () => {
    const p = await proxyOf({ allowLoopback: false, ...LIMITS });
    const wrong = `GET http://10.0.0.1/ HTTP/1.1\r\nHost: 10.0.0.1\r\nProxy-Authorization: Basic eDp5\r\nConnection: close\r\n\r\n`;
    expect(statusOf(await exchange(p, wrong))).toBe(407);
    expect(p.stats().bytes).toBe(Buffer.byteLength(wrong));
    const refusedTarget = `GET http://10.0.0.1/ HTTP/1.1\r\nHost: 10.0.0.1\r\n${auth(p)}Connection: close\r\n\r\n`;
    expect(statusOf(await exchange(p, refusedTarget))).toBe(403);
    expect(p.stats().bytes).toBe(Buffer.byteLength(wrong) + Buffer.byteLength(refusedTarget));
  });
});

describe("bytes the parser refuses on a connection whose answer is under way (FR-830, R872)", () => {
  /** A proxy whose lookup stays open until the test ends, with what it was asked and what it connected to. */
  async function heldProxy(): Promise<{ p: FetchProxy; asked: string[]; connects: string[]; finish: () => Promise<void> }> {
    let release: (v: string[]) => void = () => {};
    const held = new Promise<string[]>((r) => (release = r));
    onTestFinished(() => release(["93.184.216.34"]));
    const asked: string[] = [];
    const connects: string[] = [];
    const p = await proxyOf({
      allowLoopback: false,
      ...LIMITS,
      resolve: (h) => (asked.push(h), held),
      testOnlyConnect: (ip, port) => (connects.push(`${ip} ${port}`), new net.Socket()),
    });
    const finish = async (): Promise<void> => {
      release(["93.184.216.34"]);
      await held;
      await new Promise((r) => setImmediate(r));
    };
    return { p, asked, connects, finish };
  }

  it("more bytes behind a request that says it closes, in the same write, while the lookup is open: the connection is only ended", async () => {
    const { p, asked, connects, finish } = await heldProxy();
    const answer = await exchange(
      p,
      `GET http://site.example/ HTTP/1.1\r\nHost: site.example\r\n${auth(p)}Connection: close\r\n\r\n` +
        "GET http://10.0.0.1/ HTTP/1.1\r\nHost: 10.0.0.1\r\n\r\n",
    );
    expect(answer).toBe("");
    await finish();
    expect(connects).toEqual([]);
    expect(asked).toEqual(["site.example"]);
    expect(p.stats()).toEqual({ requests: 1, bytes: expect.any(Number), refused: [] });
  });

  it("the same with the extra byte in a later write", async () => {
    const { p, asked, connects, finish } = await heldProxy();
    const s = net.connect(portOf(p), "127.0.0.1");
    const chunks: Buffer[] = [];
    s.on("data", (c: Buffer) => chunks.push(c));
    s.on("error", () => {});
    const gone = closed(s);
    s.write(`GET http://site.example/ HTTP/1.1\r\nHost: site.example\r\n${auth(p)}Connection: close\r\n\r\n`);
    await new Promise<void>((r) => {
      const wait = (): void => void (asked.length > 0 ? r() : setImmediate(wait));
      wait();
    });
    s.write("x");
    await gone;
    expect(Buffer.concat(chunks).toString("latin1")).toBe("");
    await finish();
    expect(connects).toEqual([]);
    expect(asked).toEqual(["site.example"]);
    expect(p.stats()).toEqual({ requests: 1, bytes: expect.any(Number), refused: [] });
  });

  it("more bytes behind a request answered 407: no second status line follows the 407", async () => {
    const p = await proxyOf({ allowLoopback: false, ...LIMITS });
    const answer = await exchange(
      p,
      "GET http://site.example/ HTTP/1.1\r\nHost: site.example\r\nProxy-Authorization: Basic eDp5\r\nConnection: close\r\n\r\n" +
        "GET http://10.0.0.1/ HTTP/1.1\r\nHost: 10.0.0.1\r\n\r\n",
    );
    expect(answer).not.toContain("403");
    expect(statusOf(answer)).toBe(407);
    expect(answer.split("HTTP/1.1 ").length - 1).toBe(1);
    expect(p.stats().refused).toEqual([]);
  });

  it("an answer half sent, then bytes the parser cannot read: the half body is the last thing on the connection", async () => {
    const up = await tcpFixture((s) => s.once("data", () => s.write("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nhalf-")));
    const r = table({ "site.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [up.port] });
    const s = net.connect(portOf(p), "127.0.0.1");
    let got = "";
    let sent = false;
    s.on("error", () => {});
    const gone = closed(s);
    s.on("data", (c: Buffer) => {
      got += c.toString("latin1");
      if (!sent && got.endsWith("\r\n\r\nhalf-")) {
        sent = true;
        s.write("\x01 garbage\r\n\r\n");
      }
    });
    s.write(`GET http://site.example:${up.port}/ HTTP/1.1\r\nHost: site.example:${up.port}\r\n${auth(p)}\r\n`);
    await gone;
    expect(sent).toBe(true);
    expect(got).not.toContain("403");
    expect(statusOf(got)).toBe(200);
    expect(got.endsWith("\r\n\r\nhalf-")).toBe(true);
    expect(got.split("HTTP/1.1 ").length - 1).toBe(1);
  });

  it("two requests in one write, the first answered and the second still open, then bytes the parser cannot read: the first answer alone", async () => {
    // The upstream answers /1 and leaves /2 open, whether the two come on one connection or on two.
    const up = await tcpFixture((s) => {
      let head = "";
      s.on("data", (d: Buffer) => {
        head += d.toString("latin1");
        for (let i = head.indexOf("\r\n\r\n"); i >= 0; i = head.indexOf("\r\n\r\n")) {
          if (head.slice(0, i).startsWith("GET /1 ")) s.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
          head = head.slice(i + 4);
        }
      });
    });
    const r = table({ "site.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [up.port] });
    const s = net.connect(portOf(p), "127.0.0.1");
    let got = "";
    let sent = false;
    s.on("error", () => {});
    const gone = closed(s);
    s.on("data", (c: Buffer) => {
      got += c.toString("latin1");
      if (!sent && got.endsWith("\r\n\r\nok")) {
        sent = true;
        // The first answer's own close comes in the proxy's turns after its last byte; the second answer is open all the while.
        setImmediate(() => setImmediate(() => setImmediate(() => setImmediate(() => s.write("\x01 garbage\r\n\r\n")))));
      }
    });
    const one = (path: string): string => `GET http://site.example:${up.port}${path} HTTP/1.1\r\nHost: site.example:${up.port}\r\n${auth(p)}\r\n`;
    s.write(one("/1") + one("/2"));
    await gone;
    expect(sent).toBe(true);
    expect(got).not.toContain("403");
    expect(statusOf(got)).toBe(200);
    expect(got.endsWith("\r\n\r\nok")).toBe(true);
    expect(got.split("HTTP/1.1 ").length - 1).toBe(1);
    expect(p.stats().requests).toBe(2);
  });

  // Two more causes of the same kind, named here so that they are not taken for new ones: a client that
  // ends its side before its request's body is whole, and a request for a private address that says it
  // closes and has bytes behind it. Neither is recorded, before or after; neither gets an answer now.
  it("a client that ends its side before its request's body is whole, while the lookup is open: the connection is only ended", async () => {
    const { p, asked, connects, finish } = await heldProxy();
    const s = net.connect(portOf(p), "127.0.0.1");
    const chunks: Buffer[] = [];
    s.on("data", (c: Buffer) => chunks.push(c));
    s.on("error", () => {});
    const gone = closed(s);
    s.write(`POST http://site.example/ HTTP/1.1\r\nHost: site.example\r\n${auth(p)}Content-Length: 10\r\n\r\nabc`);
    await new Promise<void>((r) => {
      const wait = (): void => void (asked.length > 0 ? r() : setImmediate(wait));
      wait();
    });
    s.end();
    await gone;
    expect(Buffer.concat(chunks).toString("latin1")).toBe("");
    await finish();
    expect(connects).toEqual([]);
    expect(asked).toEqual(["site.example"]);
    expect(p.stats()).toEqual({ requests: 1, bytes: expect.any(Number), refused: [] });
  });

  it("a request for a private address that says it closes, with bytes behind it in the same write: no answer, nothing recorded, nothing reached", async () => {
    const r = table({ "site.example": ["10.0.0.1"] });
    const connects: string[] = [];
    const p = await proxyOf({
      allowLoopback: false,
      ...LIMITS,
      resolve: r.resolve,
      testOnlyConnect: (ip, port) => (connects.push(`${ip} ${port}`), new net.Socket()),
    });
    const answer = await exchange(p, `GET http://site.example/ HTTP/1.1\r\nHost: site.example\r\n${auth(p)}Connection: close\r\n\r\njunk`);
    expect(answer).toBe("");
    await new Promise((res) => setImmediate(res));
    expect(r.calls).toEqual(["site.example"]);
    expect(connects).toEqual([]);
    expect(p.stats()).toEqual({ requests: 1, bytes: expect.any(Number), refused: [] });
  });

  it("control: a request the parser cannot read, with nothing under way, gets the whole fixed refusal", async () => {
    const r = table({ "site.example": ["93.184.216.34"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyConnect: () => new net.Socket() });
    expect(await exchange(p, `GET http:site.example/ HTTP/1.1\r\nHost: site.example\r\n${auth(p)}Connection: close\r\n\r\n`)).toBe(FIXED_403);
    expect(r.calls).toEqual([]);
    expect(p.stats().refused).toEqual([]);
  });

  it("control: bytes the parser cannot read after a finished answer on a kept connection get the fixed refusal", async () => {
    const up = await rawUpstream(() => "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
    const r = table({ "site.example": ["127.0.0.1"] });
    const p = await proxyOf({ allowLoopback: false, ...LIMITS, resolve: r.resolve, testOnlyPublicLoopbackPorts: [up.port] });
    const s = net.connect(portOf(p), "127.0.0.1");
    let got = "";
    let sent = false;
    s.on("error", () => {});
    const gone = closed(s);
    s.on("data", (c: Buffer) => {
      got += c.toString("latin1");
      if (!sent && got.endsWith("\r\n\r\nok")) {
        sent = true;
        // The answer's own close comes in the proxy's turns after its last byte: two turns of this process are behind it.
        setImmediate(() => setImmediate(() => s.write("\x01 garbage\r\n\r\n")));
      }
    });
    s.write(`GET http://site.example:${up.port}/ HTTP/1.1\r\nHost: site.example:${up.port}\r\n${auth(p)}\r\n`);
    await gone;
    expect(sent).toBe(true);
    expect(statusOf(got)).toBe(200);
    expect(got.endsWith(`ok${FIXED_403}`)).toBe(true);
  });
});

describe("the proxy refuses to start without its two limits (R872)", () => {
  const BAD: Array<[string, unknown]> = [
    ["undefined", undefined],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["0", 0],
    ["-1", -1],
    ["1.5", 1.5],
    ['"5"', "5"],
  ];

  /** Expects the start to reject with a TypeError naming `name` and nothing else, and to leave nothing listening. */
  async function refusedStart(o: Parameters<typeof startFetchProxy>[0], name: string, label: string): Promise<void> {
    const servers = vi.spyOn(http, "createServer");
    const handles = process.getActiveResourcesInfo().length;
    try {
      const err = await startFetchProxy(o).then(
        (p) => (p.close(), undefined),
        (e: unknown) => e,
      );
      expect(err, label).toBeInstanceOf(TypeError);
      expect((err as TypeError).message, label).toContain(name);
      expect((err as TypeError).message, label).not.toMatch(/\d/u);
      expect(servers, label).not.toHaveBeenCalled();
      expect(process.getActiveResourcesInfo().length, label).toBe(handles);
    } finally {
      servers.mockRestore();
    }
  }

  it("rejects with a TypeError for each limit left out, undefined, NaN, Infinity, 0, -1, 1.5 or a string; nothing listens", async () => {
    const faults = processFaults();
    for (const name of ["maxBytes", "maxRequests"]) {
      await refusedStart(without({ allowLoopback: false, ...LIMITS }, name), name, `${name} left out`);
      for (const [label, value] of BAD) {
        await refusedStart({ allowLoopback: false, ...LIMITS, [name]: value } as unknown as Parameters<typeof startFetchProxy>[0], name, `${name} = ${label}`);
      }
    }
    // The smallest valid limits start.
    const p = await proxyOf({ allowLoopback: false, maxBytes: 1, maxRequests: 1 });
    expect(p.server).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    await new Promise((res) => setImmediate(res));
    expect(faults).toEqual([]);
  });

  it("a limit left out while Object.prototype holds a valid one: still rejected, in production and in a test run", async () => {
    for (const name of ["maxBytes", "maxRequests"]) {
      await withPrototype(name, 5, async () => {
        await refusedStart(without({ allowLoopback: false, ...LIMITS }, name), name, `${name} on the prototype, test run`);
        await inProduction(() => refusedStart(without({ allowLoopback: false, ...LIMITS }, name), name, `${name} on the prototype, production`));
      });
    }
  });
});
