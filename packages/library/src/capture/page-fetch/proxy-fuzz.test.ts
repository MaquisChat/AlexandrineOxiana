import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { startFetchProxy, type FetchProxy } from "./proxy.js";

// A seeded fuzz of what a stranger's server and a page can send (Ruling R855, point 1): nothing may make the proxy
// throw, reject unhandled or write anything; afterwards it still serves a good request. Every server is on 127.0.0.1.
// The cases are drawn mostly as VALID answers and requests with exactly one fault each, and some wholly valid, so
// that they reach the proxy's handlers rather than being refused at the door; each test asserts how many did
// (Ruling R865, point 4). The seeds are fixed and named in the tests' titles.

const UPSTREAM_SEED = 865_001;
const CLIENT_SEED = 865_002;

const opened: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of opened.splice(0).reverse()) await close();
});

function generator(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every uncaught exception, unhandled rejection, console call, write to stdout/stderr and warning in the test. */
function watch(): { faults: unknown[]; spies: Array<{ mock: { calls: unknown[] } }> } {
  const faults: unknown[] = [];
  const record = (e: unknown): void => void faults.push(e);
  process.on("uncaughtException", record);
  process.on("unhandledRejection", record);
  const spies = [
    ...(["log", "info", "warn", "error", "debug", "trace"] as const).map((m) => vi.spyOn(console, m)),
    vi.spyOn(process.stdout, "write"),
    vi.spyOn(process.stderr, "write"),
    vi.spyOn(process, "emitWarning"),
  ];
  onTestFinished(() => {
    process.off("uncaughtException", record);
    process.off("unhandledRejection", record);
    spies.forEach((s) => s.mockRestore());
  });
  return { faults, spies };
}

async function listen(server: net.Server): Promise<number> {
  const sockets = new Set<net.Socket>();
  server.on("connection", (s: net.Socket) => {
    sockets.add(s);
    s.on("error", () => {});
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  opened.push(() => {
    for (const s of sockets) s.destroy();
    return new Promise((r) => server.close(r));
  });
  return (server.address() as net.AddressInfo).port;
}

/** A well-behaved page server; the case number of every request (path `/c<n>…`) that reaches it goes into `reached`. */
async function goodServer(reached = new Set<number>()): Promise<number> {
  const note = (url: string | undefined): void => {
    const m = /^\/c(\d+)/.exec(url ?? "");
    if (m !== null) reached.add(Number(m[1]));
  };
  const server = http.createServer((req, res) => {
    note(req.url);
    req.on("error", () => {});
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Length": "4" });
      res.end("good");
    });
  });
  server.on("upgrade", (req: http.IncomingMessage, s: net.Socket) => {
    note(req.url);
    s.on("error", () => {});
    s.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
  });
  server.on("clientError", (_e, s: net.Socket) => s.destroy());
  return listen(server);
}

async function proxyOf(o: Parameters<typeof startFetchProxy>[0]): Promise<FetchProxy> {
  const p = await startFetchProxy(o);
  opened.push(() => p.close());
  return p;
}

function auth(p: FetchProxy): string {
  return `Proxy-Authorization: Basic ${Buffer.from(`${p.username}:${p.password}`).toString("base64")}\r\n`;
}

const FIXED_502 = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

/** Writes `bytes` to the proxy (then half-closes when `end`) and collects everything until the connection closes. */
function exchange(p: FetchProxy, bytes: Buffer, end: boolean): Promise<string> {
  return new Promise((resolve) => {
    const s = net.connect(Number(new URL(p.server).port), "127.0.0.1");
    const chunks: Buffer[] = [];
    s.on("data", (c: Buffer) => chunks.push(c));
    s.on("error", () => {});
    s.on("close", () => resolve(Buffer.concat(chunks).toString("latin1")));
    s.write(bytes);
    if (end) s.end();
  });
}

async function inBatches(count: number, size: number, one: (i: number) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < count; i += size) {
    await Promise.all(Array.from({ length: Math.min(size, count - i) }, (_, k) => one(i + k)));
  }
}

function pick<T>(rnd: () => number, list: readonly T[]): T {
  return list[Math.floor(rnd() * list.length)]!;
}

function randomBytes(rnd: () => number, length: number, controls: boolean): string {
  let s = "";
  for (let i = 0; i < length; i++) s += String.fromCharCode(controls ? Math.floor(rnd() * 256) : 0x20 + Math.floor(rnd() * 95));
  return s;
}

/** Visible characters that need no escaping in a path or a header value. */
function word(rnd: () => number, length: number): string {
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789-_.";
  let s = "";
  for (let i = 0; i < length; i++) s += letters[Math.floor(rnd() * letters.length)];
  return s;
}

/** Counts by name. */
function tally(): { add: (name: string) => void; of: (name: string) => number; all: Record<string, number> } {
  const all: Record<string, number> = {};
  return { add: (name) => void (all[name] = (all[name] ?? 0) + 1), of: (name) => all[name] ?? 0, all };
}

// ---------------------------------------------------------------------------------------------
// The upstream's answers.

interface AnswerParts {
  version: string;
  status: string;
  reason: string;
  eol: string;
  headers: Array<[string, string]>;
  body: string;
  /** Bytes sent before the answer (an informational answer). */
  before: string;
  /** Cut the text after this many characters (an answer that ends in its head). */
  cut: number | undefined;
  ending: "end" | "destroy" | "keep";
}

const STATUSES = [200, 200, 200, 201, 204, 301, 302, 304, 404, 410, 500, 503];

/** A valid answer: to an upgrade a 101, otherwise a common status with a body framed by length, chunks or the close. */
function validAnswer(rnd: () => number, upgrade: boolean): AnswerParts {
  const a: AnswerParts = { version: "HTTP/1.1", status: "200", reason: "OK", eol: "\r\n", headers: [], body: "", before: "", cut: undefined, ending: "end" };
  if (upgrade) {
    a.status = "101";
    a.reason = "Switching Protocols";
    a.headers.push(["Upgrade", "websocket"], ["Connection", "Upgrade"], ["Sec-WebSocket-Accept", `${word(rnd, 27)}=`]);
    return a;
  }
  const status = pick(rnd, STATUSES);
  a.status = String(status);
  a.reason = http.STATUS_CODES[status] ?? "";
  a.headers.push(["Content-Type", pick(rnd, ["text/html", "text/plain; charset=utf-8", "application/json"])]);
  for (let i = Math.floor(rnd() * 4); i > 0; i--) a.headers.push([pick(rnd, ["X-A", "Set-Cookie", "Cache-Control", "Vary", "ETag"]), word(rnd, 1 + Math.floor(rnd() * 20))]);
  if (status === 301 || status === 302) a.headers.push(["Location", `http://good.example/${word(rnd, 5)}`]);
  if (status === 204 || status === 304) return a;
  const body = word(rnd, Math.floor(rnd() * 200));
  const framing = rnd();
  if (framing < 0.7) {
    a.headers.push(["Content-Length", String(body.length)]);
    a.body = body;
    a.ending = rnd() < 0.8 ? "end" : "keep";
  } else if (framing < 0.9) {
    a.headers.push(["Transfer-Encoding", "chunked"]);
    const half = Math.floor(body.length / 2);
    a.body = [body.slice(0, half), body.slice(half)]
      .filter((c) => c.length > 0)
      .map((c) => `${c.length.toString(16)}\r\n${c}\r\n`)
      .join("") + "0\r\n\r\n";
    a.ending = rnd() < 0.8 ? "end" : "keep";
  } else {
    a.body = body; // framed by the close
  }
  return a;
}

function setHeader(a: AnswerParts, name: string, value: string): void {
  a.headers = a.headers.filter(([n]) => n.toLowerCase() !== name.toLowerCase());
  a.headers.push([name, value]);
}

/** Exactly one fault each. */
const ANSWER_FAULTS: Record<string, (a: AnswerParts, rnd: () => number) => void> = {
  "status out of range": (a, rnd) => void (a.status = pick(rnd, ["099", "000", "1000", "20", "-20", randomBytes(rnd, 3, true)])),
  "status 407": (a, rnd) => {
    a.status = "407";
    a.reason = "Proxy Authentication Required";
    if (rnd() < 0.5) a.headers.push(["Proxy-Authenticate", 'Basic realm="up"']);
  },
  "odd reason phrase": (a, rnd) => void (a.reason = randomBytes(rnd, 1 + Math.floor(rnd() * 30), true).replace(/[\r\n]/gu, "\x01")),
  "broken version": (a, rnd) => void (a.version = pick(rnd, ["HTTP/2", "ICY", "http/1.1", "HTTP/1.1 ", "", "HTTP/1.1\x00", "HTTP/1.2x"])),
  "bad header name": (a, rnd) => a.headers.splice(Math.floor(rnd() * (a.headers.length + 1)), 0, [`X${pick(rnd, ["\x01", " ", "\x7f", "(", "\xe9", "@"])}Y`, "v"]),
  "control byte in a header value": (a, rnd) => a.headers.push(["X-Ctl", `a${pick(rnd, ["\x00", "\x01", "\x1f", "\x7f", "\x0b"])}b`]),
  "a very long header line": (a, rnd) => a.headers.push(["X-Long", "v".repeat(20_000 + Math.floor(rnd() * 20_000))]),
  "Content-Length too large": (a, rnd) => setHeader(a, "Content-Length", String(a.body.length + 1 + Math.floor(rnd() * 100))),
  "Content-Length too small": (a, rnd) => {
    if (a.body.length === 0) a.body = word(rnd, 10);
    setHeader(a, "Content-Length", String(Math.floor(rnd() * a.body.length)));
  },
  "Content-Length invalid": (a, rnd) => setHeader(a, "Content-Length", pick(rnd, ["abc", "-1", "1, 2", "+2", "", "0x10", "99999999999999999999"])),
  "Content-Length and Transfer-Encoding": (a) => {
    a.headers.push(["Content-Length", String(a.body.length)], ["Transfer-Encoding", "chunked"]);
  },
  "two different Content-Lengths": (a) => a.headers.push(["Content-Length", String(a.body.length)], ["Content-Length", String(a.body.length + 3)]),
  "broken chunk framing": (a, rnd) => {
    setHeader(a, "Transfer-Encoding", "chunked");
    a.headers = a.headers.filter(([n]) => n !== "Content-Length");
    a.body = pick(rnd, ["zz\r\nbroken\r\n", "5\r\nhi\r\n", "2\r\nhi\r\n0\r\nX-T\x01: 1\r\n\r\n", "2;\x01\r\nhi\r\n0\r\n\r\n", "fffffffffffffffff\r\nhi"]);
  },
  "bytes after the end": (a, rnd) => void (a.body += pick(rnd, ["after the end", "HTTP/1.1 200 OK\r\n\r\n", "\x00\x01\x02"])),
  "early close in the body": (a) => {
    a.headers = a.headers.filter(([n]) => n !== "Content-Length");
    a.headers.push(["Content-Length", String(a.body.length + 50)]);
    a.ending = "destroy";
  },
  "early close in the head": (a, rnd) => {
    a.cut = 5 + Math.floor(rnd() * 40);
    a.ending = pick(rnd, ["end", "destroy"] as const);
  },
  "Proxy-Authenticate header": (a) => a.headers.push(["Proxy-Authenticate", 'Basic realm="up"']),
  "Trailer header with Content-Length": (a) => {
    a.headers = a.headers.filter(([n]) => n !== "Transfer-Encoding");
    a.body = "hi";
    setHeader(a, "Content-Length", "2");
    a.headers.push(["Trailer", "X-Sum"]);
  },
  "an informational answer first": (a, rnd) => void (a.before = pick(rnd, ["HTTP/1.1 100 Continue\r\n\r\n", "HTTP/1.1 103 Early Hints\r\nLink: </s.css>; rel=preload\r\n\r\n", "HTTP/1.1 102 Processing\r\n\r\n"])),
  "obsolete line folding": (a) => a.headers.push(["X-Fold", "a\r\n b"]),
  "LF-only line ends": (a) => void (a.eol = "\n"),
  "a 101 with Upgrade": (a) => {
    a.status = "101";
    a.reason = "Switching Protocols";
    a.headers = [["Upgrade", "websocket"], ["Connection", "Upgrade"]];
    a.body = "";
  },
  "a body on a 204": (a) => {
    a.status = "204";
    a.reason = "No Content";
    setHeader(a, "Content-Length", "2");
    a.body = "hi";
  },
};

function answerText(a: AnswerParts): string {
  let text = `${a.version} ${a.status} ${a.reason}${a.eol}`;
  for (const [n, v] of a.headers) text += `${n}: ${v}${a.eol}`;
  text += a.eol + a.body;
  if (a.cut !== undefined) text = text.slice(0, Math.min(a.cut, text.length - 1));
  return a.before + text;
}

// ---------------------------------------------------------------------------------------------
// The page's requests.

interface RequestParts {
  method: string;
  target: string;
  version: string;
  headers: Array<[string, string]>;
  body: string;
  end: boolean;
}

const REQUEST_FAULTS: Record<string, (q: RequestParts, rnd: () => number, i: number, ctx: { port: number; auth: string }) => void> = {
  "control byte in the method": (q, rnd) => void (q.method = pick(rnd, ["G\x01T", "", "GET\x00", "P OST"])),
  "an unknown method": (q, rnd) => void (q.method = pick(rnd, ["FOO", "get", "BREW", "G-ET"])),
  "a relative or other-scheme target": (q, rnd, i) =>
    void (q.target = q.method === "CONNECT" ? pick(rnd, ["/x", "good.example", "http://good.example:80/"]) : pick(rnd, [`/c${i}`, "https://good.example/", "ftp://good.example/", "*", `ws://good.example/c${i}`])),
  "a private target": (q, rnd, _i, _ctx) =>
    void (q.target = q.method === "CONNECT" ? pick(rnd, ["inside.example:443", "10.0.0.1:443", "[::1]:443"]) : pick(rnd, ["http://10.0.0.1/", "http://inside.example/", "http://[::1]/", "http://169.254.169.254/"])),
  "a port not allowed": (q) => void (q.target = q.method === "CONNECT" ? "good.example:8080" : "http://good.example:8080/"),
  "no credentials": (q) => void (q.headers = q.headers.filter(([n]) => n !== "Proxy-Authorization")),
  "wrong credentials": (q, rnd) => {
    q.headers = q.headers.filter(([n]) => n !== "Proxy-Authorization");
    q.headers.push(["Proxy-Authorization", `Basic ${Buffer.from(`${word(rnd, 8)}:${word(rnd, 8)}`).toString("base64")}`]);
  },
  "no Host header": (q) => void (q.headers = q.headers.filter(([n]) => n !== "Host")),
  "bad header name": (q, rnd) => q.headers.push([`X${pick(rnd, ["\x01", " ", "\x7f", "(", "@"])}Y`, "v"]),
  "control byte in a header value": (q, rnd) => q.headers.push(["X-Ctl", `a${pick(rnd, ["\x00", "\x01", "\x7f"])}b`]),
  "a very long header": (q) => q.headers.push(["X-Long", "v".repeat(20_000)]),
  "a very long target": (q) => void (q.method === "CONNECT" ? (q.target = `${"a".repeat(20_000)}.example:443`) : (q.target += "a".repeat(20_000))),
  "Content-Length larger than the body": (q, rnd) => {
    q.headers = q.headers.filter(([n]) => n !== "Content-Length");
    q.body = word(rnd, 5);
    q.headers.push(["Content-Length", "50"]);
    q.end = true;
  },
  "Content-Length invalid": (q, rnd) => q.headers.push(["Content-Length", pick(rnd, ["x", "-1", "5, 6", "+5"])]),
  "a private request pipelined after": (q, _rnd, _i, ctx) => void (q.body += `GET http://10.0.0.1/ HTTP/1.1\r\nHost: 10.0.0.1\r\n${ctx.auth}\r\n`),
  "broken chunked body": (q) => {
    q.headers = q.headers.filter(([n]) => n !== "Content-Length");
    q.headers.push(["Transfer-Encoding", "chunked"]);
    q.body = "zz\r\nhello\r\n";
  },
  "Expect: 100-continue": (q) => q.headers.push(["Expect", "100-continue"]),
  "HTTP/1.0": (q) => void (q.version = "HTTP/1.0"),
  "a garbage version": (q, rnd) => void (q.version = pick(rnd, ["HTTP/2.0", "HTTP/9", "", "HTTP/1.1x"])),
  "Proxy-Connection and a second Proxy-Authorization": (q, _rnd, _i, ctx) => {
    q.headers.push(["Proxy-Connection", "keep-alive"], ["Proxy-Authorization", ctx.auth.slice("Proxy-Authorization: ".length, -2)]);
  },
  "half-close after the request": (q) => void (q.end = true),
  "an upgrade with a body": (q, rnd) => {
    q.headers.push(["Upgrade", "websocket"], ["Connection", "Upgrade"]);
    q.headers = q.headers.filter(([n, v]) => !(n === "Connection" && v === "close"));
    q.body += word(rnd, 10);
  },
  "a fragment and odd characters in the target": (q) => void (q.method === "CONNECT" ? (q.target = `good.example:${q.target.split(":")[1]}#x`) : (q.target += `"<>{}\`#frag`)),
};

function validRequest(rnd: () => number, i: number, ctx: { port: number; auth: string }): RequestParts {
  const authValue = ctx.auth.slice("Proxy-Authorization: ".length, -2);
  const kind = rnd();
  if (kind < 0.2) {
    const authority = `good.example:${ctx.port}`;
    return {
      method: "CONNECT",
      target: authority,
      version: "HTTP/1.1",
      headers: [["Host", authority], ["Proxy-Authorization", authValue]],
      body: `GET /c${i} HTTP/1.1\r\nHost: good.example\r\nConnection: close\r\n\r\n`,
      end: false,
    };
  }
  const url = `http://good.example:${ctx.port}/c${i}/${word(rnd, Math.floor(rnd() * 12))}${rnd() < 0.3 ? `?q=${word(rnd, 6)}` : ""}`;
  const q: RequestParts = { method: "GET", target: url, version: "HTTP/1.1", headers: [["Host", `good.example:${ctx.port}`], ["Proxy-Authorization", authValue]], body: "", end: false };
  for (let k = Math.floor(rnd() * 4); k > 0; k--) q.headers.push([pick(rnd, ["Accept", "User-Agent", "Cookie", "X-A", "Accept-Language"]), word(rnd, 1 + Math.floor(rnd() * 20))]);
  if (kind < 0.3) {
    q.headers.push(["Upgrade", "websocket"], ["Connection", "Upgrade"], ["Sec-WebSocket-Version", "13"], ["Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ=="]);
    return q;
  }
  q.method = pick(rnd, ["GET", "GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH", "HEAD"]);
  if (q.method === "POST" || q.method === "PUT" || q.method === "PATCH") {
    q.body = word(rnd, Math.floor(rnd() * 300));
    q.headers.push(["Content-Length", String(q.body.length)]);
  }
  q.headers.push(["Connection", "close"]);
  return q;
}

function requestText(q: RequestParts): string {
  let text = `${q.method} ${q.target} ${q.version}\r\n`;
  for (const [n, v] of q.headers) text += `${n}: ${v}\r\n`;
  return `${text}\r\n${q.body}`;
}

describe("fuzz: what a stranger's server or a page can send", () => {
  it(`1,000 raw upstream answers, valid but for one fault each (seed ${UPSTREAM_SEED}): nothing thrown, rejected or written; most reach the handlers; a good request is served afterwards`, async () => {
    const { faults, spies } = watch();
    const rnd = generator(UPSTREAM_SEED);
    const faultNames = Object.keys(ANSWER_FAULTS);
    const answers = Array.from({ length: 1_000 }, (_, i) => {
      const a = validAnswer(rnd, i % 10 === 0);
      const fault = rnd() < 0.3 ? "none" : pick(rnd, faultNames);
      if (fault !== "none") ANSWER_FAULTS[fault]!(a, rnd);
      return { text: answerText(a), ending: a.ending, fault };
    });
    const raw = net.createServer((s) => {
      let got = "";
      const onData = (d: Buffer): void => {
        got += d.toString("latin1");
        if (!got.includes("\r\n\r\n")) return;
        s.off("data", onData);
        const i = Number(/^\S+ \/(\d+)/.exec(got)?.[1] ?? -1);
        const a = answers[i];
        if (a === undefined) return void s.destroy();
        s.write(Buffer.from(a.text, "latin1"));
        if (a.ending === "end") s.end();
        else if (a.ending === "destroy") s.destroy();
      };
      s.on("data", onData);
    });
    const rawPort = await listen(raw);
    const goodPort = await goodServer();
    const p = await proxyOf({
      allowLoopback: false,
      maxBytes: 512 * 1024 * 1024,
      maxRequests: 100_000,
      resolve: async (h) => (h === "fuzz.example" || h === "good.example" ? ["127.0.0.1"] : []),
      testOnlyPublicLoopbackPorts: [rawPort, goodPort],
      testOnlyTimeouts: { idleMs: 300, connectMs: 1_000 },
    });
    const statuses = new Map<string, number>();
    const outcome = tally();
    const byFault = tally();
    await inBatches(answers.length, 25, async (i) => {
      const upgrade = i % 10 === 0 ? "Upgrade: websocket\r\nConnection: Upgrade\r\n" : "Connection: close\r\n";
      const got = await exchange(p, Buffer.from(`GET http://fuzz.example:${rawPort}/${i} HTTP/1.1\r\nHost: fuzz.example\r\n${auth(p)}${upgrade}\r\n`), false);
      const line = got.split("\r\n")[0]!.slice(0, 12);
      statuses.set(line, (statuses.get(line) ?? 0) + 1);
      const kind = got === FIXED_502 ? "fixed 502" : got.startsWith("HTTP/1.1 ") ? "passed on" : "closed";
      outcome.add(kind);
      byFault.add(`${answers[i]!.fault}: ${kind}`);
    });
    const good = await exchange(p, Buffer.from(`GET http://good.example:${goodPort}/ HTTP/1.1\r\nHost: good.example\r\n${auth(p)}Connection: close\r\n\r\n`), false);
    expect(good.startsWith("HTTP/1.1 200 ")).toBe(true);
    expect(good.endsWith("good")).toBe(true);
    await new Promise((r) => setImmediate(r));
    expect(faults).toEqual([]);
    for (const s of spies) expect(s.mock.calls).toEqual([]);
    // The answers did reach the proxy in many shapes (not all refused before the upstream).
    expect(statuses.size).toBeGreaterThan(3);
    // How far they reached: at least 40% passed on to the client, at least 20% the fixed 502 (R865, point 4).
    const seen = `seed ${UPSTREAM_SEED}: ${JSON.stringify(outcome.all)} ${JSON.stringify(byFault.all)}`;
    expect(outcome.of("passed on"), seen).toBeGreaterThanOrEqual(400);
    expect(outcome.of("fixed 502"), seen).toBeGreaterThanOrEqual(200);
  });

  it(`1,000 raw client requests, valid but for one fault each (seed ${CLIENT_SEED}): nothing thrown, rejected or written; most reach an upstream; a good request is served afterwards`, async () => {
    const { faults, spies } = watch();
    const rnd = generator(CLIENT_SEED);
    const reached = new Set<number>();
    const goodPort = await goodServer(reached);
    const p = await proxyOf({
      allowLoopback: false,
      maxBytes: 512 * 1024 * 1024,
      maxRequests: 100_000,
      resolve: async (h) => (h === "good.example" ? ["127.0.0.1"] : h === "inside.example" ? ["10.0.0.1"] : []),
      testOnlyPublicLoopbackPorts: [goodPort],
      testOnlyTimeouts: { idleMs: 300, connectMs: 1_000, headerMs: 1_000 },
    });
    const ctx = { port: goodPort, auth: auth(p) };
    const faultNames = Object.keys(REQUEST_FAULTS);
    const requests = Array.from({ length: 1_000 }, (_, i) => {
      const q = validRequest(rnd, i, ctx);
      const fault = rnd() < 0.3 ? "none" : pick(rnd, faultNames);
      if (fault !== "none") REQUEST_FAULTS[fault]!(q, rnd, i, ctx);
      return { text: requestText(q), end: q.end, fault };
    });
    const outcome = tally();
    const byFault = tally();
    await inBatches(requests.length, 25, async (i) => {
      const q = requests[i]!;
      const got = await exchange(p, Buffer.from(q.text, "latin1"), q.end);
      const status = /^HTTP\/1\.1 (\d{3})/.exec(got)?.[1] ?? "none";
      outcome.add(status);
      byFault.add(`${q.fault}: ${reached.has(i) ? "reached" : status}`);
    });
    const good = await exchange(p, Buffer.from(`GET http://good.example:${goodPort}/ HTTP/1.1\r\nHost: good.example\r\n${auth(p)}Connection: close\r\n\r\n`), false);
    expect(good.startsWith("HTTP/1.1 200 ")).toBe(true);
    await new Promise((r) => setImmediate(r));
    expect(faults).toEqual([]);
    for (const s of spies) expect(s.mock.calls).toEqual([]);
    expect(p.stats().requests).toBeGreaterThan(100);
    // How far they reached: at least 40% reached an upstream (R865, point 4).
    const seen = `seed ${CLIENT_SEED}: reached ${reached.size} ${JSON.stringify(outcome.all)} ${JSON.stringify(byFault.all)}`;
    expect(reached.size, seen).toBeGreaterThanOrEqual(400);
  });
});
