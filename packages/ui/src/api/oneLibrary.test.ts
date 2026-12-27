/**
 * FR-1198: the client can name the library a request was made for (the header `x-ao-library`), and `namingLibrary`
 * gives a screen a client that names its library on every request that belongs to the open library.
 */
import { describe, expect, it, vi } from "vitest";
import { LIBRARY_HEADER } from "@ao/shared";
import { ApiClientError, createClient, type ApiClient } from "./client";
import { governanceApi } from "./governance";
import { namingLibrary } from "./oneLibrary";
import { mayBeEncrypted, withProjectKinds } from "./projectKinds";

const BASE = "http://127.0.0.1:4317";
const TOKEN = "t".repeat(40);
const CLOSED = { code: "LIBRARY_CLOSED", message: "That library has been closed, so nothing was changed.", reason: "other-library" };

interface Sent {
  method: string;
  path: string;
  library: string | null;
  headers: Record<string, string>;
}
/** A service that notes what it is sent; `answer` decides each answer (default: `{}`). */
function service(answer: (s: Sent) => Response | undefined = () => undefined) {
  const sent: Sent[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const s = { method: init?.method ?? "GET", path: new URL(String(input)).pathname, library: headers[LIBRARY_HEADER] ?? null, headers };
    sent.push(s);
    // One whole line of JSON, as bytes: read by request(), ndjson() and bytes() alike.
    return answer(s) ?? new Response(new TextEncoder().encode("{}\n"), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { sent, client: createClient(BASE, TOKEN, { fetch: fetchImpl }) };
}
const refusal = () => new Response(JSON.stringify({ error: CLOSED }), { status: 409, headers: { "content-type": "application/json" } });
const drain = async (g: AsyncGenerator<unknown>) => {
  for await (const _ of g) void _;
};

describe("the client names a library when asked to (FR-1198)", () => {
  it("request, ndjson and bytes send the header; without `library` none is sent, and nothing else of the request changes", async () => {
    const { sent, client } = service();
    await client.request("POST", "/projects/p1/consents/c1/withdraw", { body: { reason: "x" }, library: "lib-a" });
    await client.request("POST", "/projects/p1/consents/c1/withdraw", { body: { reason: "x" } });
    await drain(client.ndjson("POST", "/libraries/rebuild-index", { library: "lib-a" }));
    await drain(client.ndjson("POST", "/libraries/rebuild-index"));
    await client.bytes("/projects/p1/sources/s/assets/a/content", { library: "lib-a" });
    await client.bytes("/projects/p1/sources/s/assets/a/content");
    expect(sent.map((s) => s.library)).toEqual(["lib-a", null, "lib-a", null, "lib-a", null]);
    for (const i of [0, 2, 4]) {
      const { [LIBRARY_HEADER]: _named, ...rest } = sent[i]!.headers;
      expect(rest).toEqual(sent[i + 1]!.headers);
    }
    expect(sent[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("only a text of 1 to 64 visible ASCII characters is sent; anything else counts as none (the request still goes)", async () => {
    const { sent, client } = service();
    const unsafe = ["", "x".repeat(65), "lib a", "lib\na", "lib\u00e9", "lib\u0000", "\u007f", 7, null, {}, ["lib-a"]];
    for (const library of unsafe) await client.request("GET", "/projects", { library: library as string });
    for (const library of unsafe) await client.bytes("/projects/p1/x", { library: library as string });
    expect(sent).toHaveLength(unsafe.length * 2);
    expect(sent.map((s) => s.library)).toEqual(sent.map(() => null));
    await client.request("GET", "/projects", { library: "y".repeat(64) });
    await client.request("GET", "/projects", { library: "0190f0f0-0000-7000-8000-00000000000a" });
    await client.request("GET", "/projects", { library: "!~" });
    expect(sent.slice(-3).map((s) => s.library)).toEqual(["y".repeat(64), "0190f0f0-0000-7000-8000-00000000000a", "!~"]);
  });
});

describe("namingLibrary (FR-1198)", () => {
  it("names the requests that belong to the open library, by whole path parts, and no others", async () => {
    const { sent, client } = service();
    const named = namingLibrary(client, { library: () => "lib-a" });
    const belong = [
      "/projects",
      "/projects/p1/participants",
      "/workspace-tags",
      "/workspace-tags/t1",
      "/cite",
      "/cite/preview",
      "/jobs",
      "/jobs/retry",
      "/zotero/sync",
      "/zotero/sync/status",
      "/libraries/audit",
      "/libraries/audit/verify",
      "/libraries/pending-writes",
      "/libraries/pending-writes/w1/discard",
      "/libraries/recovery-warnings",
      "/libraries/rebuild-index",
    ];
    const others = [
      "/libraries",
      "/libraries/open",
      "/libraries/close",
      "/libraries/reconnect",
      "/libraries/locate",
      "/libraries/move",
      "/libraries/auditor",
      "/libraries/audit-x",
      "/settings/appearance",
      "/tools",
      "/styles",
      "/events",
      "/projectsx",
      "/projects-old/p1",
      "/citeproc",
      "/jobsx",
      "/zotero/syncx",
      "/zotero",
      "/find/screen",
    ];
    for (const path of [...belong, ...others]) {
      await named.request("GET", path);
      await named.request("POST", path, { body: {} });
    }
    const by = (path: string) => sent.filter((s) => s.path === path).map((s) => s.library);
    for (const path of belong) expect(by(path), path).toEqual(["lib-a", "lib-a"]);
    for (const path of others) expect(by(path), path).toEqual([null, null]);
    sent.length = 0;
    await drain(named.ndjson("POST", "/libraries/rebuild-index"));
    await drain(named.ndjson("POST", "/libraries/locate"));
    await named.bytes("/projects/p1/sources/s/assets/a/content");
    await named.bytes("/settings/fonts/f1");
    expect(sent.map((s) => s.library)).toEqual(["lib-a", null, "lib-a", null]);
  });

  it("names the library held at the moment of each call; none yet, or one that is not safe to send: no header", async () => {
    const { sent, client } = service();
    let library: string | undefined;
    const named = namingLibrary(client, { library: () => library });
    await named.request("GET", "/projects/p1/consents");
    library = "lib-a";
    await named.request("GET", "/projects/p1/consents");
    library = "lib b";
    await named.request("GET", "/projects/p1/consents");
    library = "lib-b";
    await named.request("GET", "/projects/p1/consents", { query: { limit: 1 } });
    expect(sent.map((s) => s.library)).toEqual([null, "lib-a", null, "lib-b"]);
  });

  it("a library the caller names itself is sent as given, and its refusal is the caller's own", async () => {
    const refused = vi.fn();
    const { sent, client } = service((s) => (s.library === "lib-z" ? refusal() : undefined));
    const api = namingLibrary(client, { library: () => "lib-a", refused });
    await expect(api.request("GET", "/projects/p1/participants", { library: "lib-z" })).rejects.toMatchObject(CLOSED);
    await expect(drain(api.ndjson("POST", "/libraries/rebuild-index", { library: "lib-z" }))).rejects.toMatchObject(CLOSED);
    await expect(api.bytes("/projects/p1/x", { library: "lib-z" })).rejects.toMatchObject(CLOSED);
    expect(sent.map((s) => s.library)).toEqual(["lib-z", "lib-z", "lib-z"]);
    expect(refused).not.toHaveBeenCalled();
  });

  it("`reads: false` leaves GET requests and file reads unnamed; changes are named", async () => {
    const { sent, client } = service();
    const named = namingLibrary(client, { library: () => "lib-a", reads: false });
    await named.request("GET", "/projects/p1/consents");
    await named.bytes("/projects/p1/sources/s/assets/a/content");
    await drain(named.ndjson("GET", "/jobs"));
    await named.request("POST", "/projects/p1/consents", { body: {} });
    await named.request("DELETE", "/projects/p1/participants/x");
    await drain(named.ndjson("POST", "/libraries/rebuild-index"));
    expect(sent.map((s) => s.library)).toEqual([null, null, null, "lib-a", "lib-a", "lib-a"]);
  });

  it("an answer that another library is open calls `refused` once for that request, and the error is thrown on unchanged", async () => {
    const { client } = service((s) => (s.library === "lib-a" ? refusal() : undefined));
    const refused = vi.fn();
    const named = namingLibrary(client, { library: () => "lib-a", refused });
    const err = await named.request("POST", "/projects/p1/consents/c/withdraw", { body: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect(err).toMatchObject({ status: 409, code: "LIBRARY_CLOSED", reason: "other-library", message: CLOSED.message });
    expect(refused).toHaveBeenCalledTimes(1);
    await expect(named.bytes("/projects/p1/x")).rejects.toMatchObject({ reason: "other-library" });
    expect(refused).toHaveBeenCalledTimes(2);
    await expect(drain(named.ndjson("POST", "/libraries/rebuild-index"))).rejects.toMatchObject({ reason: "other-library" });
    expect(refused).toHaveBeenCalledTimes(3);
  });

  it("`refused` is not called for another refusal, for a request that was not named, or without a library", async () => {
    const answers: Record<string, () => Response> = {
      "/projects/p1/a": () => new Response(JSON.stringify({ error: { code: "LIBRARY_CLOSED", message: CLOSED.message } }), { status: 409 }),
      "/projects/p1/b": () => new Response(JSON.stringify({ error: { code: "CONFLICT", message: "x", reason: "other-library" } }), { status: 409 }),
      "/libraries/open": refusal,
      "/projects/p1/c": refusal,
    };
    const { client } = service((s) => answers[s.path]?.());
    const refused = vi.fn();
    let library: string | undefined = "lib-a";
    const named = namingLibrary(client, { library: () => library, refused });
    await expect(named.request("POST", "/projects/p1/a")).rejects.toMatchObject({ code: "LIBRARY_CLOSED" });
    await expect(named.request("POST", "/projects/p1/b")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(named.request("POST", "/libraries/open")).rejects.toMatchObject({ reason: "other-library" });
    library = undefined;
    await expect(named.request("POST", "/projects/p1/c")).rejects.toMatchObject({ reason: "other-library" });
    expect(refused).not.toHaveBeenCalled();
    // Without `refused` the error is thrown as it is.
    await expect(namingLibrary(client, { library: () => "lib-a" }).request("GET", "/projects/p1/c")).rejects.toMatchObject({ reason: "other-library" });
  });

  it("a bad path throws before anything is sent, as the client's own request and bytes do", () => {
    const { sent, client } = service();
    const named = namingLibrary(client, { library: () => "lib-a" });
    expect(() => named.request("GET", "/projects?x=1")).toThrow(/must start with/);
    expect(() => named.request("GET", "projects")).toThrow(/must start with/);
    expect(() => named.bytes("/projects#x")).toThrow(/must start with/);
    expect(sent).toEqual([]);
  });

  it("the methods work taken off the client, and the rest of the client is the one given", async () => {
    const { sent, client } = service();
    const named = namingLibrary(client, { library: () => "lib-a" });
    const { request, ndjson, bytes } = named;
    await request("GET", "/projects/p1/audit");
    await drain(ndjson("POST", "/libraries/rebuild-index"));
    await bytes("/projects/p1/x");
    expect(sent.map((s) => s.library)).toEqual(["lib-a", "lib-a", "lib-a"]);
    expect(named.events).toBe(client.events);
    expect(named.mediaUrl).toBe(client.mediaUrl);
    // The api modules take `request` off the client they are given.
    await governanceApi(named).participants("p1");
    expect(sent.at(-1)).toMatchObject({ path: "/projects/p1/participants", library: "lib-a" });
  });

  it("calls the client it was given, so the app's note of the projects' kinds still sees every list", async () => {
    const { client } = service((s) => (s.path === "/projects" ? new Response(JSON.stringify({ projects: [{ id: "p1", encrypted: false }] }), { status: 200 }) : undefined));
    const app: ApiClient = withProjectKinds(client);
    expect(mayBeEncrypted(app, "p1")).toBe(true);
    await namingLibrary(app, { library: () => "lib-a" }).request("GET", "/projects");
    expect(mayBeEncrypted(app, "p1")).toBe(false);
  });
});

/** FR-1209: the parts of a stored file (the reader's PDF) name the library too. */
describe("byteRange names the library (FR-1209)", () => {
  const DOC = "/projects/p1/sources/s1/assets/a1/document";
  /** Answers a `Range` request with exactly the bytes asked for, of a file of 100 bytes. */
  const part = (s: Sent): Response | undefined => {
    const m = /^bytes=(\d+)-(\d+)$/.exec(s.headers.range ?? "");
    if (!m) return undefined;
    const [a, b] = [Number(m[1]), Number(m[2])];
    return new Response(new Uint8Array(b - a + 1), { status: 206, headers: { "content-range": `bytes ${a}-${b}/100`, "content-length": String(b - a + 1) } });
  };

  it("the client sends the header with `library`, none without, and nothing else of the request changes", async () => {
    const { sent, client } = service(part);
    const got = await client.byteRange(DOC, 0, 9, { library: "lib-a" });
    expect(got).toMatchObject({ start: 0, end: 9, total: 100 });
    await client.byteRange(DOC, 0, 9);
    for (const library of ["", "lib a", "x".repeat(65), 7, null]) await client.byteRange(DOC, 0, 9, { library: library as string });
    expect(sent.map((s) => s.library)).toEqual(["lib-a", null, null, null, null, null, null]);
    const { [LIBRARY_HEADER]: _named, ...rest } = sent[0]!.headers;
    expect(rest).toEqual(sent[1]!.headers);
    expect(rest).toMatchObject({ range: "bytes=0-9", authorization: `Bearer ${TOKEN}` });
  });

  it("namingLibrary names a part of a file of the open library, at the moment of the call, and no other path", async () => {
    const { sent, client } = service(part);
    let library: string | undefined;
    const named = namingLibrary(client, { library: () => library });
    await named.byteRange(DOC, 0, 9);
    library = "lib-a";
    const onAnswer = vi.fn();
    const ctl = new AbortController();
    expect(await named.byteRange(DOC, 5, 14, { signal: ctl.signal, onAnswer })).toMatchObject({ start: 5, end: 14, total: 100 });
    expect(onAnswer).toHaveBeenCalledTimes(1);
    await named.byteRange("/settings/fonts/f1", 0, 9);
    await named.byteRange("/projectsx/p1/document", 0, 9);
    library = "lib-b";
    const { byteRange } = named;
    await byteRange(DOC, 0, 9);
    expect(sent.map((s) => s.library)).toEqual([null, "lib-a", null, null, "lib-b"]);
    expect(sent[1]!.headers.range).toBe("bytes=5-14");
  });

  it("`reads: false` leaves it unnamed, and a library the caller names itself is sent as given", async () => {
    const { sent, client } = service((s) => (s.library === "lib-z" ? refusal() : part(s)));
    const refused = vi.fn();
    await namingLibrary(client, { library: () => "lib-a", reads: false, refused }).byteRange(DOC, 0, 9);
    await expect(namingLibrary(client, { library: () => "lib-a", refused }).byteRange(DOC, 0, 9, { library: "lib-z" })).rejects.toMatchObject(CLOSED);
    expect(sent.map((s) => s.library)).toEqual([null, "lib-z"]);
    expect(refused).not.toHaveBeenCalled();
  });

  it("an answer that another library is open calls `refused` once with the library named, before the caller hears of it, and the error is thrown on unchanged", async () => {
    const { client } = service((s) => (s.library === "lib-a" ? refusal() : part(s)));
    const order: string[] = [];
    const named = namingLibrary(client, { library: () => "lib-a", refused: (n) => order.push(`refused ${n}`) });
    const err = await named.byteRange(DOC, 0, 9).catch((e: unknown) => {
      order.push("caller");
      return e;
    });
    expect(err).toBeInstanceOf(ApiClientError);
    expect(err).toMatchObject({ status: 409, code: "LIBRARY_CLOSED", reason: "other-library", message: CLOSED.message });
    expect(order).toEqual(["refused lib-a", "caller"]);
  });

  it("`refused` is not called for another failure of a named part", async () => {
    const { client } = service((s) => (s.path === DOC ? new Response(JSON.stringify({ error: { code: "LIBRARY_CLOSED", message: CLOSED.message } }), { status: 409 }) : undefined));
    const refused = vi.fn();
    const named = namingLibrary(client, { library: () => "lib-a", refused });
    await expect(named.byteRange(DOC, 0, 9)).rejects.toMatchObject({ code: "LIBRARY_CLOSED" });
    // An answer that is not the part asked for.
    await expect(named.byteRange("/projects/p1/other", 0, 9)).rejects.toMatchObject({ status: 502 });
    expect(refused).not.toHaveBeenCalled();
  });

  it("bad arguments reject (they do not throw) and nothing is sent, as the client's own byteRange does", async () => {
    const { sent, client } = service(part);
    const named = namingLibrary(client, { library: () => "lib-a" });
    const tries = [() => named.byteRange("/projects?x=1", 0, 9), () => named.byteRange("projects", 0, 9), () => named.byteRange(DOC, 9, 0), () => named.byteRange(DOC, -1, 4)];
    for (const t of tries) {
      const p = t();
      expect(p).toBeInstanceOf(Promise);
      await expect(p).rejects.toThrow();
    }
    expect(sent).toEqual([]);
  });
});
