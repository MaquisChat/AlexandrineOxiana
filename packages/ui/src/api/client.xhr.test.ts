/**
 * FR-1071: the plain requests asked by XMLHttpRequest (`plainByXhr`), with a stand-in XMLHttpRequest the test drives.
 * (The page's test environment cannot stand in here: its XMLHttpRequest neither aborts nor times out; the requests it
 * can carry are in client.xhr.msw.test.ts.) Where an outcome has a counterpart on the `fetch` path, the same answer is
 * put through a client on `fetch` and the two are compared: no sentence is quoted here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIBRARY_HEADER } from "@ao/shared";
import { ApiClientError, PLAIN_REQUEST_LIMIT_MS, createClient, type ClientOptions } from "./client";
import { namingLibrary } from "./oneLibrary";

const TOKEN = "t".repeat(40) + "SECRET";
const BASE = "http://127.0.0.1:4317";

type Listener = () => void;

/** What the client may use of an XMLHttpRequest, recorded; the test says what the service does. */
class FakeXhr {
  static made: FakeXhr[] = [];
  /** Set by a test: `send` throws. */
  static sendThrows = false;
  method = "";
  url = "";
  headers: Array<[string, string]> = [];
  body: unknown = undefined;
  sent = false;
  timeout = 0;
  responseType = "";
  readyState = 0;
  status = 0;
  response: ArrayBuffer | null = null;
  aborts = 0;
  credentialsSet = 0;
  /** Everything registered or set on `upload`. */
  onUpload: string[] = [];
  upload: object;
  private listeners = new Map<string, Set<Listener>>();
  private credentials = false;

  constructor() {
    FakeXhr.made.push(this);
    const seen = this.onUpload;
    this.upload = new Proxy(
      { addEventListener: (type: string) => void seen.push(type) },
      {
        set: (_t, key) => {
          seen.push(String(key));
          return true;
        },
      },
    );
  }

  get withCredentials(): boolean {
    return this.credentials;
  }
  set withCredentials(v: boolean) {
    this.credentialsSet++;
    this.credentials = v;
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
    this.readyState = 1;
  }
  setRequestHeader(name: string, value: string): void {
    this.headers.push([name, value]);
  }
  send(body?: unknown): void {
    if (FakeXhr.sendThrows) throw new Error("send failed");
    this.sent = true;
    this.body = body;
  }
  abort(): void {
    this.aborts++;
    this.status = 0;
    this.readyState = 4;
    this.fire("readystatechange");
    this.fire("abort");
    this.readyState = 0;
  }
  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }
  private fire(type: string): void {
    const on = (this as unknown as Record<string, unknown>)[`on${type}`];
    if (typeof on === "function") (on as Listener).call(this);
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn.call(this);
  }

  // ---- what the service (or the network) does ----

  /** The answer has begun: its status is readable. */
  begins(status: number): void {
    this.status = status;
    this.readyState = 2;
    this.fire("readystatechange");
  }
  /** The answer arrived whole. */
  loads(status: number, text = ""): void {
    if (this.readyState < 2) this.begins(status);
    this.response = new TextEncoder().encode(text).buffer as ArrayBuffer;
    this.readyState = 4;
    this.fire("readystatechange");
    this.fire("load");
  }
  /** The network failed, or the limit passed: the status reads 0 again, as in a browser. */
  breaks(how: "error" | "timeout"): void {
    this.status = 0;
    this.response = null;
    this.readyState = 4;
    this.fire("readystatechange");
    this.fire(how);
  }
}

const theOne = (): FakeXhr => {
  expect(FakeXhr.made).toHaveLength(1);
  return FakeXhr.made[0]!;
};
const headerNames = (x: FakeXhr) => x.headers.map(([n]) => n.toLowerCase()).sort();
const headerOf = (x: FakeXhr, name: string) => x.headers.find(([n]) => n.toLowerCase() === name.toLowerCase())?.[1];

/** How a request ended, as a screen could tell. */
type Told = { value: unknown } | { status: number; code: string; message: string; reason: string | undefined } | { thrown: unknown };
async function told(p: Promise<unknown>): Promise<Told> {
  try {
    return { value: await p };
  } catch (err) {
    if (err instanceof ApiClientError) return { status: err.status, code: err.code, message: err.message, reason: err.reason };
    return { thrown: err };
  }
}
/** Lets the promise chains of both paths run out. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const byXhr = (o: ClientOptions = {}) => createClient(BASE, TOKEN, { ...o, plainByXhr: true });
/** A client on the `fetch` path whose every request is answered by `respond`. */
function byFetch(respond: (init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchFn = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return respond(init);
  }) as unknown as typeof fetch;
  return { api: onlyByFetch(createClient(BASE, TOKEN, { fetch: fetchFn })), calls, fetchFn };
}
/** A client that is to ask by `fetch`: a request of it that makes an XMLHttpRequest fails there and then. */
function onlyByFetch(api: ReturnType<typeof createClient>): ReturnType<typeof createClient> {
  const request: typeof api.request = (method, path, o) => {
    const before = FakeXhr.made.length;
    const p = api.request(method, path, o);
    if (FakeXhr.made.length !== before) {
      void p.catch(() => undefined);
      throw new Error("a client without the option made an XMLHttpRequest");
    }
    return p as never;
  };
  return { ...api, request };
}
/** The statuses whose answer has no body at all (a `Response` cannot be made with one). */
const NO_BODY = [204, 205, 304];
const jsonAnswer = (text: string, status: number) => new Response(NO_BODY.includes(status) ? null : text, { status, headers: { "content-type": "application/json" } });
/** An answer whose head arrived and whose body then breaks off. */
const brokenAnswer = (status: number) =>
  new Response(
    new ReadableStream({
      start: (c) => c.error(new TypeError("broken")),
    }),
    { status },
  );

beforeEach(() => {
  FakeXhr.made = [];
  FakeXhr.sendThrows = false;
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FR-1071: a plain request asked by XMLHttpRequest", () => {
  it("GET: the same address and headers as by fetch, no body, the limit of its own, nothing else set", async () => {
    const f = byFetch(() => jsonAnswer("[]", 200));
    await f.api.request("GET", "/projects/p1/sources", { query: { text: "x y", n: 3 } });

    const p = byXhr().request("GET", "/projects/p1/sources", { query: { text: "x y", n: 3 } });
    const x = theOne();
    expect(x.method).toBe("GET");
    expect(x.url).toBe(f.calls[0]!.url);
    expect(x.url).not.toContain(TOKEN);
    expect(headerNames(x)).toEqual(["accept", "authorization"]);
    expect(headerOf(x, "authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headerOf(x, "accept")).toBe("application/json");
    for (const [n, v] of x.headers) expect(new Headers(f.calls[0]!.init.headers).get(n)).toBe(v);
    expect(x.sent).toBe(true);
    expect(x.body === undefined || x.body === null).toBe(true);
    expect(PLAIN_REQUEST_LIMIT_MS).toBe(3_600_000);
    expect(x.timeout).toBe(PLAIN_REQUEST_LIMIT_MS);
    expect(x.responseType).toBe("arraybuffer");
    expect(x.withCredentials).toBe(false);
    expect(x.credentialsSet).toBe(0);
    expect(x.onUpload).toEqual([]);
    x.loads(200, "[]");
    await expect(p).resolves.toEqual([]);
  });

  it.each(["PUT", "POST", "PATCH", "DELETE"] as const)("%s with a body: Content-Type application/json and the body's text as by fetch", async (method) => {
    const body = { theme: "dark", note: "żółw – 東京", n: [1, 2] };
    const f = byFetch(() => jsonAnswer("{}", 200));
    await f.api.request(method, "/settings/appearance", { body });

    const p = byXhr().request(method, "/settings/appearance", { body });
    const x = theOne();
    expect(x.method).toBe(method);
    expect(headerNames(x)).toEqual(["accept", "authorization", "content-type"]);
    expect(headerOf(x, "content-type")).toBe("application/json");
    expect(x.body).toBe(JSON.stringify(body));
    expect(x.body).toBe(f.calls[0]!.init.body);
    x.loads(200, "{}");
    await p;
  });

  it("names the library when it may be sent, and not otherwise", async () => {
    const api = byXhr();
    void api.request("GET", "/projects", { library: "lib-1" }).catch(() => undefined);
    void api.request("GET", "/projects", { library: "not sendable\n" }).catch(() => undefined);
    void api.request("GET", "/projects").catch(() => undefined);
    expect(FakeXhr.made).toHaveLength(3);
    const [named, bad, none] = FakeXhr.made as [FakeXhr, FakeXhr, FakeXhr];
    expect(headerNames(named)).toEqual(["accept", "authorization", LIBRARY_HEADER.toLowerCase()].sort());
    expect(headerOf(named, LIBRARY_HEADER)).toBe("lib-1");
    expect(headerNames(bad)).toEqual(["accept", "authorization"]);
    expect(headerNames(none)).toEqual(["accept", "authorization"]);
    for (const x of FakeXhr.made) x.loads(200, "[]");
  });

  it("through a screen's naming client, another library's refusal is told as by fetch", async () => {
    const refusal = JSON.stringify({ error: { code: "LIBRARY_CLOSED", message: "Another library is open.", reason: "other-library" } });
    const fRefused: string[] = [];
    const f = byFetch(() => jsonAnswer(refusal, 409));
    const viaFetch = await told(namingLibrary(f.api, { library: () => "lib-1", refused: (n) => fRefused.push(n) }).request("GET", "/projects"));

    const xRefused: string[] = [];
    const p = told(namingLibrary(byXhr(), { library: () => "lib-1", refused: (n) => xRefused.push(n) }).request("GET", "/projects"));
    const x = theOne();
    expect(headerOf(x, LIBRARY_HEADER)).toBe("lib-1");
    x.loads(409, refusal);
    const viaXhr = await p;
    expect(viaXhr).toEqual(viaFetch);
    expect(viaXhr).toMatchObject({ status: 409, code: "LIBRARY_CLOSED", reason: "other-library" });
    expect(xRefused).toEqual(fRefused);
    expect(xRefused).toEqual(["lib-1"]);
  });

  describe("every answer is told as by fetch", () => {
    const ERR = JSON.stringify({ error: { code: "LOCKED", message: "The project is locked." } });
    const ERR_REASON = JSON.stringify({ error: { code: "VALIDATION", message: "Not like this.", reason: "too-long" } });
    const answers: Array<[string, number, string]> = [
      ["200 with JSON", 200, JSON.stringify({ a: 1, text: "żółw – 東京 – 😀" })],
      ["200 with a JSON null", 200, "null"],
      ["201 with JSON", 201, '{"id":"x"}'],
      ["200 with JSON after a byte order mark", 200, '\ufeff{"a":1}'],
      ["204", 204, ""],
      ["200 with an empty body", 200, ""],
      ["200 with a body that is not JSON", 200, "<html>no</html>"],
      ["205 with an empty body", 205, ""],
      ["423 with the service's error", 423, ERR],
      ["400 with the service's error and a reason", 400, ERR_REASON],
      ["409 with an error whose reason is not a text", 409, JSON.stringify({ error: { code: "CONFLICT", message: "No.", reason: 7 } })],
      ["500 with a body that is not JSON", 500, "oops"],
      ["500 with an empty body", 500, ""],
      ["404 with JSON that is not the service's error", 404, JSON.stringify({ error: { code: 5 } })],
      ["404 with a JSON null", 404, "null"],
      ["304 with nothing", 304, ""],
    ];
    it.each(answers)("%s", async (_name, status, text) => {
      const viaFetch = await told(byFetch(() => jsonAnswer(text, status)).api.request("POST", "/x", { body: { q: 1 } }));
      const p = told(byXhr().request("POST", "/x", { body: { q: 1 } }));
      theOne().loads(status, text);
      expect(await p).toEqual(viaFetch);
      expect("thrown" in viaFetch).toBe(false);
    });

    it("a 204 gives undefined", async () => {
      const p = byXhr().request("DELETE", "/x");
      theOne().loads(204);
      await expect(p).resolves.toBeUndefined();
    });

    it.each(["error", "timeout"] as const)("%s before the answer began: could not be reached, as a fetch that fails", async (how) => {
      const viaFetch = await told(
        byFetch(() => {
          throw new TypeError("Load failed");
        }).api.request("GET", "/x"),
      );
      const p = told(byXhr().request("GET", "/x"));
      theOne().breaks(how);
      const viaXhr = await p;
      expect(viaXhr).toEqual(viaFetch);
      expect(viaXhr).toMatchObject({ status: 0, code: "UNAVAILABLE" });
    });

    it.each([
      [200, "error"],
      [200, "timeout"],
      [201, "error"],
      [423, "error"],
      [423, "timeout"],
      [500, "error"],
    ] as const)("the answer began with %i, then %s: as a fetch whose body breaks off", async (status, how) => {
      const viaFetch = await told(byFetch(() => brokenAnswer(status)).api.request("GET", "/x"));
      const p = told(byXhr().request("GET", "/x"));
      const x = theOne();
      x.begins(status);
      x.breaks(how);
      const viaXhr = await p;
      expect(viaXhr).toEqual(viaFetch);
      expect(viaXhr).toMatchObject({ status, code: "INTERNAL" });
    });

    it.each([200, 423] as const)("the answer began with %i, then the caller gives up: as by fetch", async (status) => {
      const fc = new AbortController();
      const viaFetch = await told(
        byFetch(() => {
          // The head arrived; the body never does, and breaks off when the caller gives up.
          const body = new ReadableStream({
            start: (c) => fc.signal.addEventListener("abort", () => c.error(fc.signal.reason)),
          });
          queueMicrotask(() => queueMicrotask(() => fc.abort()));
          return new Response(body, { status });
        }).api.request("GET", "/x", { signal: fc.signal }),
      );
      const c = new AbortController();
      const p = told(byXhr().request("GET", "/x", { signal: c.signal }));
      const x = theOne();
      x.begins(status);
      c.abort();
      const viaXhr = await p;
      expect(viaXhr).toEqual(viaFetch);
      expect(viaXhr).toMatchObject({ status, code: "INTERNAL" });
      expect(x.aborts).toBe(1);
    });

    it.each(["error", "timeout"] as const)("the answer began with 204, then %s: undefined, as by fetch (a 204 has no body to break off)", async (how) => {
      const viaFetch = await told(byFetch(() => jsonAnswer("", 204)).api.request("DELETE", "/x"));
      const p = told(byXhr().request("DELETE", "/x"));
      const x = theOne();
      x.begins(204);
      x.breaks(how);
      const viaXhr = await p;
      expect(viaXhr).toEqual(viaFetch);
      expect(viaXhr).toEqual({ value: undefined });
    });

    it("the answer began with 204, then the caller gives up: undefined, as by fetch", async () => {
      const fc = new AbortController();
      const viaFetch = await told(
        byFetch(() => {
          queueMicrotask(() => queueMicrotask(() => fc.abort()));
          return jsonAnswer("", 204);
        }).api.request("DELETE", "/x", { signal: fc.signal }),
      );
      const c = new AbortController();
      const remove = vi.spyOn(c.signal, "removeEventListener");
      const p = told(byXhr().request("DELETE", "/x", { signal: c.signal }));
      const x = theOne();
      x.begins(204);
      c.abort();
      const viaXhr = await p;
      expect(viaXhr).toEqual(viaFetch);
      expect(viaXhr).toEqual({ value: undefined });
      expect(x.aborts).toBe(1);
      expect(remove.mock.calls.filter(([t]) => t === "abort")).toHaveLength(1);
    });

    it("a load with status 0 is told as could not be reached, never as HTTP 0", async () => {
      const viaFetch = await told(
        byFetch(() => {
          throw new TypeError("Load failed");
        }).api.request("GET", "/x"),
      );
      const p = told(byXhr().request("GET", "/x"));
      theOne().loads(0, "{}");
      expect(await p).toEqual(viaFetch);
    });

    it("the request ended by the browser itself (not by the caller) is told as could not be reached", async () => {
      const p = told(byXhr().request("GET", "/x"));
      theOne().abort();
      expect(await p).toMatchObject({ status: 0, code: "UNAVAILABLE" });
    });
  });

  describe("the caller gives up", () => {
    it("before the request: the signal's own reason, as by fetch, and no XMLHttpRequest is made", async () => {
      const c = new AbortController();
      c.abort();
      const realFetch = await told(onlyByFetch(createClient(BASE, TOKEN)).request("GET", "/x", { signal: c.signal }));
      const viaXhr = await told(byXhr().request("GET", "/x", { signal: c.signal }));
      expect(FakeXhr.made).toHaveLength(0);
      expect(viaXhr).toEqual({ thrown: c.signal.reason });
      expect((viaXhr as { thrown: unknown }).thrown).toBe(c.signal.reason);
      expect((realFetch as { thrown: unknown }).thrown).toBe(c.signal.reason);
    });

    it("while waiting: rejects at once with the signal's reason, ends the request, and lets go of the signal", async () => {
      const c = new AbortController();
      const add = vi.spyOn(c.signal, "addEventListener");
      const remove = vi.spyOn(c.signal, "removeEventListener");
      const p = told(byXhr().request("POST", "/x", { body: {}, signal: c.signal }));
      const x = theOne();
      expect(add.mock.calls.filter(([t]) => t === "abort")).toHaveLength(1);
      expect(remove).not.toHaveBeenCalled();
      let ended = false;
      void p.then(() => (ended = true));
      c.abort();
      await settle();
      expect(ended).toBe(true);
      const out = await p;
      expect((out as { thrown: unknown }).thrown).toBe(c.signal.reason);
      expect((c.signal.reason as Error).name).toBe("AbortError");
      expect(x.aborts).toBe(1);
      const listener = add.mock.calls.find(([t]) => t === "abort")![1];
      // Once: the request's own report of its end, which follows, is not taken for a second end.
      expect(remove.mock.calls.filter(([t, fn]) => t === "abort" && fn === listener)).toHaveLength(1);
    });

    it("with a reason of the caller's own: that very object", async () => {
      const mine = new Error("the screen was left");
      const c = new AbortController();
      const p = told(byXhr().request("GET", "/x", { signal: c.signal }));
      c.abort(mine);
      expect(await p).toEqual({ thrown: mine });
      expect(((await p) as { thrown: unknown }).thrown).toBe(mine);
    });

    it("an answer that arrives after the caller gave up changes nothing", async () => {
      const c = new AbortController();
      const p = told(byXhr().request("GET", "/x", { signal: c.signal }));
      const x = theOne();
      c.abort();
      const first = await p;
      x.loads(200, '{"late":true}');
      x.breaks("error");
      await settle();
      expect(await p).toBe(first);
      expect((first as { thrown: unknown }).thrown).toBe(c.signal.reason);
    });

    it.each([
      ["an answer", (x: FakeXhr) => x.loads(200, "{}")],
      ["a refusal", (x: FakeXhr) => x.loads(423, "{}")],
      ["a failure", (x: FakeXhr) => x.breaks("error")],
      ["the limit", (x: FakeXhr) => x.breaks("timeout")],
    ] as const)("a signal that lives on is let go of after %s, and its later abort does nothing", async (_name, end) => {
      const c = new AbortController();
      const add = vi.spyOn(c.signal, "addEventListener");
      const remove = vi.spyOn(c.signal, "removeEventListener");
      const p = told(byXhr().request("GET", "/x", { signal: c.signal }));
      const x = theOne();
      end(x);
      const first = await p;
      const listener = add.mock.calls.find(([t]) => t === "abort")![1];
      expect(remove.mock.calls.filter(([t, fn]) => t === "abort" && fn === listener)).toHaveLength(1);
      c.abort();
      await settle();
      expect(x.aborts).toBe(0);
      expect(await p).toBe(first);
    });
  });

  it("settles once: whatever comes after the first end is ignored", async () => {
    const c = new AbortController();
    const remove = vi.spyOn(c.signal, "removeEventListener");
    const p = byXhr().request<{ n: number }>("GET", "/x", { signal: c.signal });
    const x = theOne();
    const seen: unknown[] = [];
    void p.then(
      (v) => seen.push(v),
      (e) => seen.push(e),
    );
    x.loads(200, '{"n":1}');
    x.breaks("error");
    x.breaks("timeout");
    x.loads(500, "no");
    await settle();
    expect(seen).toEqual([{ n: 1 }]);
    expect(remove).toHaveBeenCalledTimes(1);

    const q = told(byXhr().request("GET", "/y"));
    const y = FakeXhr.made[1]!;
    y.breaks("error");
    y.loads(200, '{"n":2}');
    expect(await q).toMatchObject({ status: 0, code: "UNAVAILABLE" });
  });

  it("a request that cannot even be sent is told as could not be reached, as a fetch that throws", async () => {
    const viaFetch = await told(
      byFetch(() => {
        throw new Error("no");
      }).api.request("GET", "/x"),
    );
    FakeXhr.sendThrows = true;
    const c = new AbortController();
    const remove = vi.spyOn(c.signal, "removeEventListener");
    const viaXhr = await told(byXhr().request("GET", "/x", { signal: c.signal }));
    expect(viaXhr).toEqual(viaFetch);
    expect(viaXhr).toMatchObject({ status: 0, code: "UNAVAILABLE" });
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("a bad path still throws before anything is made", () => {
    expect(() => byXhr().request("GET", "/x?y=1")).toThrow();
    expect(() => byXhr().request("GET", `/x/${TOKEN}`)).toThrow();
    expect(FakeXhr.made).toHaveLength(0);
  });

  it("without the option nothing changes: fetch is asked and no XMLHttpRequest is made", async () => {
    const f = byFetch(() => jsonAnswer("[]", 200));
    await f.api.request("GET", "/libraries");
    await f.api.request("PUT", "/settings/appearance", { body: { theme: "dark" } });
    expect(f.calls).toHaveLength(2);
    const off = onlyByFetch(createClient(BASE, TOKEN, { fetch: f.fetchFn, plainByXhr: false }));
    await off.request("GET", "/libraries");
    expect(f.calls).toHaveLength(3);
    expect(FakeXhr.made).toHaveLength(0);
  });

  it.each([
    ["the web view's platform", "MacIntel", undefined],
    ["a browser's userAgentData", "", { platform: "macOS" }],
  ] as const)("without the option a Mac changes nothing in the client itself (%s): the browser's own fetch is asked", async (_name, platform, userAgentData) => {
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue(platform);
    if (userAgentData) Object.defineProperty(window.navigator, "userAgentData", { value: userAgentData, configurable: true });
    try {
      const asked: string[] = [];
      vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
        asked.push(String(input));
        return jsonAnswer("[]", 200);
      });
      // No stand-in handed in and no option: the client as every caller but the page's own makes it.
      for (const api of [createClient(BASE, TOKEN), createClient(BASE, TOKEN, {}), createClient(BASE, TOKEN, { plainByXhr: false })]) {
        const p = api.request("GET", "/libraries");
        expect(FakeXhr.made).toHaveLength(0);
        await expect(p).resolves.toEqual([]);
        const q = api.request("PUT", "/settings/appearance", { body: { theme: "dark" } });
        expect(FakeXhr.made).toHaveLength(0);
        await q;
      }
      expect(asked).toHaveLength(6);
    } finally {
      vi.restoreAllMocks();
      delete (window.navigator as { userAgentData?: unknown }).userAgentData;
    }
  });

  it("with the option the streams and the file reads are still asked by fetch, the plain request not", async () => {
    const calls: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      const u = new URL(String(input));
      calls.push(u.pathname);
      if (u.pathname === "/events" || u.pathname === "/lines") return new Response(new ReadableStream({ start: (c) => c.close() }));
      if (u.pathname === "/range") return new Response(new Uint8Array([1, 2, 3, 4]), { status: 206, headers: { "content-range": "bytes 0-3/10" } });
      return new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "image/png" } });
    }) as unknown as typeof fetch;
    const api = byXhr({ fetch: fetchFn });
    for await (const _ of api.events()) void _;
    for await (const _ of api.ndjson("POST", "/lines", { body: {} })) void _;
    expect((await api.bytes("/picture")).size).toBe(2);
    expect((await api.byteRange("/range", 0, 3)).bytes.length).toBe(4);
    expect(calls).toEqual(["/events", "/lines", "/picture", "/range"]);
    expect(FakeXhr.made).toHaveLength(0);

    const p = api.request("GET", "/libraries");
    expect(calls).toHaveLength(4);
    theOne().loads(200, "[]");
    await expect(p).resolves.toEqual([]);
  });
});
