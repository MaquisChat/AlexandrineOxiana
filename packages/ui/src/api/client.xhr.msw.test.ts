/**
 * FR-1071: the plain requests asked by XMLHttpRequest (`plainByXhr`), here by the test environment's own XMLHttpRequest
 * against the mocked service: what the service is sent and how its answers are told.
 *
 * Nothing here gives a request up, lets its limit pass or breaks an answer off part-way: this environment's
 * XMLHttpRequest, as the mocked service drives it, does not end a waiting request on `abort()`, never fires `timeout`,
 * and never ends an answer that breaks off. Those are in client.xhr.test.ts (a stand-in) and, with a real browser and
 * the real service, in e2e/long-waits-xhr.spec.ts.
 */
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { LIBRARY_HEADER } from "@ao/shared";
import { ApiClientError, createClient } from "./client";
import { BASE, TOKEN, server, url, useMockService } from "../test/service";

useMockService();

const api = () => createClient(BASE, TOKEN, { plainByXhr: true });
/** Fails the test if `fetch` is asked: these requests go by XMLHttpRequest. */
const noFetch = () =>
  createClient(BASE, TOKEN, {
    plainByXhr: true,
    fetch: (() => {
      throw new Error("fetch was asked");
    }) as unknown as typeof fetch,
  });

describe("FR-1071: plain requests by XMLHttpRequest against the mocked service", () => {
  it("a GET: the token and Accept in the headers, no Content-Type, the answer's JSON (not Latin-1 text)", async () => {
    let seen: Headers | undefined;
    let search = "";
    server.use(
      http.get(url("/projects/p1/sources"), ({ request }) => {
        seen = request.headers;
        search = new URL(request.url).search;
        return HttpResponse.json({ items: [{ title: "żółw – 東京" }] });
      }),
    );
    await expect(noFetch().request("GET", "/projects/p1/sources", { query: { text: "a b" } })).resolves.toEqual({ items: [{ title: "żółw – 東京" }] });
    expect(seen?.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen?.get("accept")).toBe("application/json");
    expect(seen?.get("content-type")).toBeNull();
    expect(seen?.get(LIBRARY_HEADER)).toBeNull();
    expect(search).toBe("?text=a+b");
  });

  it("a POST: Content-Type exactly application/json, the library named, the body's text", async () => {
    let seen: Headers | undefined;
    let text = "";
    server.use(
      http.post(url("/projects"), async ({ request }) => {
        seen = request.headers;
        text = await request.text();
        return HttpResponse.json({ ok: true }, { status: 201 });
      }),
    );
    const body = { name: "Żółw", paths: ["/a/b.pdf"] };
    await expect(noFetch().request("POST", "/projects", { body, library: "lib-1" })).resolves.toEqual({ ok: true });
    expect(seen?.get("content-type")).toBe("application/json");
    expect(seen?.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen?.get(LIBRARY_HEADER)).toBe("lib-1");
    expect(text).toBe(JSON.stringify(body));
  });

  it("a refusal is the service's own error, with its status and reason", async () => {
    server.use(http.put(url("/x"), () => HttpResponse.json({ error: { code: "LOCKED", message: "The project is locked.", reason: "locked" } }, { status: 423 })));
    const err = await api()
      .request("PUT", "/x", { body: {} })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect(err).toMatchObject({ status: 423, code: "LOCKED", message: "The project is locked.", reason: "locked" });
  });

  it("a 204 gives undefined", async () => {
    server.use(http.delete(url("/x"), () => new HttpResponse(null, { status: 204 })));
    await expect(api().request("DELETE", "/x")).resolves.toBeUndefined();
  });

  it("a request that fails, and one nothing answers, are told as by fetch: could not be reached", async () => {
    server.use(http.get(url("/down"), () => HttpResponse.error()));
    const viaFetch = await createClient(BASE, TOKEN)
      .request("GET", "/down")
      .catch((e: unknown) => e);
    const viaXhr = await api()
      .request("GET", "/down")
      .catch((e: unknown) => e);
    expect(viaXhr).toBeInstanceOf(ApiClientError);
    expect(viaXhr).toMatchObject({ status: 0, code: "UNAVAILABLE", message: (viaFetch as ApiClientError).message });
    expect((viaFetch as ApiClientError).status).toBe(0);

    const unhandled = await api()
      .request("GET", "/no-handler-for-this")
      .catch((e: unknown) => e);
    expect(unhandled).toMatchObject({ status: 0, code: "UNAVAILABLE", message: (viaFetch as ApiClientError).message });
  });
});
