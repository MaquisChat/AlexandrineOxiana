import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { startFetchProxy, type FetchProxy } from "./proxy.js";

// A seeded fuzz of what a stranger's server and a page can send (Ruling R855, point 1): nothing may make the proxy
// throw, reject unhandled or write anything; afterwards it still serves a good request. Every server is on 127.0.0.1.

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

/** A well-behaved page server. */
async function goodServer(): Promise<number> {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Length": "4" });
      res.end("good");
    });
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

const NAMES = ["Content-Length", "Transfer-Encoding", "Connection", "Upgrade", "Proxy-Authenticate", "Set-Cookie", "X-A", "Location", "Content-Type", "Keep-Alive", "Trailer", "Expect"];

/** One raw upstream answer: a status line, headers and a body, each possibly broken; then how the server ends. */
function randomAnswer(rnd: () => number): { text: string; ending: "end" | "destroy" | "keep" } {
  const eol = rnd() < 0.85 ? "\r\n" : pick(rnd, ["\n", "\r", "\r\r\n", ""]);
  const version = pick(rnd, ["HTTP/1.1", "HTTP/1.1", "HTTP/1.0", "HTTP/2", "ICY", "HTTP/1.1 ", "http/1.1", ""]);
  const status = pick(rnd, [
    () => String(Math.floor(rnd() * 1200)).padStart(3, "0"),
    () => String(Math.floor(rnd() * 10)),
    () => pick(rnd, ["200", "101", "204", "304", "407", "100", "099", "000", "999", "1000"]),
    () => randomBytes(rnd, 3, true),
  ])();
  const reason = rnd() < 0.5 ? pick(rnd, ["OK", "", "Fine", "O\x01K", "O\x7fK", "O\xe9K"]) : randomBytes(rnd, Math.floor(rnd() * 20), true);
  let text = `${version} ${status} ${reason}${eol}`;
  const headers = Math.floor(rnd() * 8);
  let chunked = false;
  for (let i = 0; i < headers; i++) {
    const name = rnd() < 0.8 ? pick(rnd, NAMES) : randomBytes(rnd, 1 + Math.floor(rnd() * 8), true);
    let value: string;
    if (name === "Content-Length") value = pick(rnd, ["0", "2", "10", "-1", "99999", "abc", "1, 2", ""]);
    else if (name === "Transfer-Encoding") {
      value = pick(rnd, ["chunked", "gzip, chunked", "identity", "chunked, chunked", "x"]);
      chunked = chunked || value.includes("chunked");
    } else if (rnd() < 0.05) value = "v".repeat(20_000 + Math.floor(rnd() * 20_000));
    else value = randomBytes(rnd, Math.floor(rnd() * 30), rnd() < 0.5);
    text += `${name}: ${value}${eol}`;
  }
  text += eol;
  const body = pick(rnd, [
    () => "",
    () => "hi",
    () => randomBytes(rnd, Math.floor(rnd() * 200), true),
    () => (chunked ? "2\r\nhi\r\n0\r\n\r\n" : "hi"),
    () => "zz\r\nbroken\r\n",
    () => "5\r\nhi\r\n",
    () => "2\r\nhi\r\n0\r\n\r\nafter the end",
  ])();
  return { text: text + body, ending: pick(rnd, ["end", "end", "destroy", "keep"] as const) };
}

describe("fuzz: what a stranger's server or a page can send", () => {
  it("1,000 raw upstream answers: nothing thrown, rejected or written; a good request is served afterwards", async () => {
    const { faults, spies } = watch();
    const rnd = generator(855_001);
    const answers = Array.from({ length: 1_000 }, () => randomAnswer(rnd));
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
    await inBatches(answers.length, 25, async (i) => {
      const upgrade = i % 10 === 0 ? "Upgrade: websocket\r\nConnection: Upgrade\r\n" : "Connection: close\r\n";
      const got = await exchange(p, Buffer.from(`GET http://fuzz.example:${rawPort}/${i} HTTP/1.1\r\nHost: fuzz.example\r\n${auth(p)}${upgrade}\r\n`), false);
      const line = got.split("\r\n")[0]!.slice(0, 12);
      statuses.set(line, (statuses.get(line) ?? 0) + 1);
    });
    const good = await exchange(p, Buffer.from(`GET http://good.example:${goodPort}/ HTTP/1.1\r\nHost: good.example\r\n${auth(p)}Connection: close\r\n\r\n`), false);
    expect(good.startsWith("HTTP/1.1 200 ")).toBe(true);
    expect(good.endsWith("good")).toBe(true);
    await new Promise((r) => setImmediate(r));
    expect(faults).toEqual([]);
    for (const s of spies) expect(s.mock.calls).toEqual([]);
    // The answers did reach the proxy in many shapes (not all refused before the upstream).
    expect(statuses.size).toBeGreaterThan(3);
  });

  it("1,000 raw client requests: nothing thrown, rejected or written; a good request is served afterwards", async () => {
    const { faults, spies } = watch();
    const rnd = generator(855_002);
    const goodPort = await goodServer();
    const p = await proxyOf({
      allowLoopback: false,
      maxBytes: 512 * 1024 * 1024,
      maxRequests: 100_000,
      resolve: async (h) => (h === "good.example" ? ["127.0.0.1"] : h === "inside.example" ? ["10.0.0.1"] : []),
      testOnlyPublicLoopbackPorts: [goodPort],
      testOnlyTimeouts: { idleMs: 300, connectMs: 1_000, headerMs: 1_000 },
    });
    const requests = Array.from({ length: 1_000 }, () => {
      const method =
        rnd() < 0.85 ? pick(rnd, ["GET", "POST", "CONNECT", "PUT", "HEAD", "OPTIONS", "DELETE"]) : pick(rnd, ["G\x01T", "", randomBytes(rnd, 1 + Math.floor(rnd() * 6), true)]);
      const target = pick(rnd, [
        `http://good.example:${goodPort}/${randomBytes(rnd, Math.floor(rnd() * 10), false).replace(/[\s#%]/gu, "x")}`,
        `good.example:${goodPort}`,
        "inside.example:443",
        "http://inside.example/",
        "http://10.0.0.1/",
        "http://nowhere.example/",
        "https://good.example/",
        "/relative",
        "*",
        `[::1]:${goodPort}`,
        "http://[fe80::1%25eth0]/",
        randomBytes(rnd, Math.floor(rnd() * 40), rnd() < 0.5),
        `http://good.example:${goodPort}/${"a".repeat(20_000)}`,
      ]);
      const version = rnd() < 0.85 ? pick(rnd, ["HTTP/1.1", "HTTP/1.0"]) : pick(rnd, ["HTTP/2.0", "HTTP/9", ""]);
      let head = `${method} ${target} ${version}\r\n`;
      if (rnd() < 0.7) head += `Host: ${rnd() < 0.8 ? "good.example" : pick(rnd, ["", "x y", randomBytes(rnd, 5, true)])}\r\n`;
      const auths = rnd();
      const credentials = auths < 0.6 ? "AUTH" : auths < 0.7 ? `Proxy-Authorization: Basic ${randomBytes(rnd, 20, true)}\r\n` : "";
      const headers = Math.floor(rnd() * 6);
      let extra = "";
      for (let i = 0; i < headers; i++) {
        const name = rnd() < 0.9 ? pick(rnd, [...NAMES, "Proxy-Connection", "Proxy-Authorization"]) : randomBytes(rnd, 1 + Math.floor(rnd() * 8), true);
        const value =
          name === "Content-Length"
            ? pick(rnd, ["0", "5", "-1", "99999", "x", "5, 5"])
            : name === "Upgrade"
              ? "websocket"
              : name === "Expect"
                ? "100-continue"
                : rnd() < 0.03
                  ? "v".repeat(20_000)
                  : randomBytes(rnd, Math.floor(rnd() * 30), rnd() < 0.1);
        extra += `${name}: ${value}\r\n`;
      }
      const body = pick(rnd, ["", "hello", randomBytes(rnd, Math.floor(rnd() * 300), true), "5\r\nhello\r\n0\r\n\r\n", "\r\n\r\nGET http://10.0.0.1/ HTTP/1.1\r\n\r\n"]);
      return { head, credentials, extra, body, end: rnd() < 0.8 };
    });
    await inBatches(requests.length, 25, async (i) => {
      const q = requests[i]!;
      const text = `${q.head}${q.credentials === "AUTH" ? auth(p) : q.credentials}${q.extra}\r\n${q.body}`;
      await exchange(p, Buffer.from(text, "latin1"), q.end);
    });
    const good = await exchange(p, Buffer.from(`GET http://good.example:${goodPort}/ HTTP/1.1\r\nHost: good.example\r\n${auth(p)}Connection: close\r\n\r\n`), false);
    expect(good.startsWith("HTTP/1.1 200 ")).toBe(true);
    await new Promise((r) => setImmediate(r));
    expect(faults).toEqual([]);
    for (const s of spies) expect(s.mock.calls).toEqual([]);
    expect(p.stats().requests).toBeGreaterThan(100);
  });
});
