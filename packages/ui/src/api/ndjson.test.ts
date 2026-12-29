import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server, testClient, url, useMockService } from "../test/service";
import { ApiClientError, MAX_NDJSON_LINE_BYTES } from "./client";

useMockService();

const enc = new TextEncoder();
function chunks(parts: string[], opts: { gapMs?: number; hang?: boolean } = {}) {
  const stream = new ReadableStream<Uint8Array>({
    async start(c) {
      for (const p of parts) {
        c.enqueue(enc.encode(p));
        if (opts.gapMs) await new Promise((r) => setTimeout(r, opts.gapMs));
      }
      if (!opts.hang) c.close();
    },
  });
  return new HttpResponse(stream, { headers: { "content-type": "application/x-ndjson" } });
}

async function collect(gen: AsyncGenerator<unknown>) {
  const out: unknown[] = [];
  for await (const v of gen) out.push(v);
  return out;
}

/** A response whose body is these byte chunks as they are, then closed. */
function byteChunks(parts: Uint8Array[]) {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(p);
      c.close();
    },
  });
  return new HttpResponse(stream, { headers: { "content-type": "application/x-ndjson" } });
}

/** The bytes cut into pieces of `size`, wherever that falls: also in the middle of a character. */
function cut(bytes: Uint8Array, size: number): Uint8Array[] {
  const parts: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += size) parts.push(bytes.slice(i, i + size));
  return parts;
}

/** What the stream yielded, and the error that ended it (undefined: it ended well). */
async function drain(gen: AsyncGenerator<unknown>): Promise<{ out: unknown[]; code: string | undefined }> {
  const out: unknown[] = [];
  try {
    for await (const v of gen) out.push(v);
  } catch (err) {
    return { out, code: err instanceof ApiClientError ? err.code : `not an ApiClientError: ${String(err)}` };
  }
  return { out, code: undefined };
}

/** `{"x":"…"}` of exactly `total` bytes of UTF-8: `ch` repeated, padded with ASCII to the byte. */
function lineOf(total: number, ch: string): { text: string; value: string; bytes: Uint8Array } {
  const width = enc.encode(ch).length;
  const room = total - 8; // {"x":" and "}
  const n = Math.floor(room / width);
  const value = ch.repeat(n) + "p".repeat(room - n * width);
  const text = `{"x":"${value}"}`;
  const bytes = enc.encode(text);
  expect(bytes.length).toBe(total);
  return { text, value, bytes };
}

const NL = enc.encode("\n");
const ODD = 1021; // a prime: no two-, three- or four-byte character keeps to its borders
const SLOW = 20_000; // about a thousand chunks each, on a shared machine

describe("client.ndjson()", () => {
  it("yields each line, across chunk boundaries", async () => {
    server.use(http.post(url("/s"), () => chunks(['{"a":1}\n{"b"', ':2}\n'])));
    await expect(collect(testClient().ndjson("POST", "/s"))).resolves.toEqual([{ a: 1 }, { b: 2 }]);
  });

  it("removes its abort listener when it ends, so a long-lived signal does not collect them (41b1 M13)", async () => {
    server.use(http.post(url("/s"), () => chunks(['{"a":1}\n'])));
    const ac = new AbortController();
    let added = 0;
    let removed = 0;
    const add = ac.signal.addEventListener.bind(ac.signal);
    const remove = ac.signal.removeEventListener.bind(ac.signal);
    ac.signal.addEventListener = ((...a: Parameters<AbortSignal["addEventListener"]>) => {
      if (a[0] === "abort") added++;
      add(...a);
    }) as AbortSignal["addEventListener"];
    ac.signal.removeEventListener = ((...a: Parameters<AbortSignal["removeEventListener"]>) => {
      if (a[0] === "abort") removed++;
      remove(...a);
    }) as AbortSignal["removeEventListener"];
    for (let i = 0; i < 3; i++) await collect(testClient().ndjson("POST", "/s", { signal: ac.signal }));
    expect(added).toBeGreaterThan(0);
    // One listener of its own per call, each removed again (fetch adds and manages its own).
    expect(removed).toBe(3);
  });

  it("an abort returns quietly", async () => {
    server.use(http.post(url("/s"), () => chunks(['{"a":1}\n'], { hang: true })));
    const ac = new AbortController();
    const out: unknown[] = [];
    for await (const v of testClient().ndjson("POST", "/s", { signal: ac.signal })) {
      out.push(v);
      ac.abort();
    }
    expect(out).toEqual([{ a: 1 }]);
  });

  it("an abort while waiting for the next chunk returns quietly", async () => {
    server.use(http.post(url("/s"), () => chunks(['{"a":1}\n'], { hang: true })));
    const ac = new AbortController();
    const out: unknown[] = [];
    setTimeout(() => ac.abort(), 50);
    for await (const v of testClient().ndjson("POST", "/s", { signal: ac.signal })) out.push(v);
    expect(out).toEqual([{ a: 1 }]);
  });

  it("a stream that ends in the middle of a line is an error", async () => {
    server.use(http.post(url("/s"), () => chunks(['{"a":1}\n{"b":'])));
    await expect(collect(testClient().ndjson("POST", "/s"))).rejects.toBeInstanceOf(ApiClientError);
  });

  it("a whole line over 1 MB delivered in one chunk is refused", async () => {
    const line = `${JSON.stringify({ x: "y".repeat(MAX_NDJSON_LINE_BYTES) })}\n`;
    server.use(http.post(url("/s"), () => chunks([line])));
    await expect(collect(testClient().ndjson("POST", "/s"))).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("the cap counts bytes, not characters", async () => {
    // ~0.6 M characters, ~1.2 MB of UTF-8
    const line = `${JSON.stringify({ x: "é".repeat(600_000) })}\n`;
    expect(line.length).toBeLessThan(MAX_NDJSON_LINE_BYTES);
    server.use(http.post(url("/s"), () => chunks([line])));
    await expect(collect(testClient().ndjson("POST", "/s"))).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("an unfinished line growing past 1 MB is refused before the stream ends", async () => {
    const part = "z".repeat(400_000);
    server.use(http.post(url("/s"), () => chunks(['{"x":"', part, part, part], { hang: true })));
    await expect(collect(testClient().ndjson("POST", "/s"))).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("an unfinished line that arrives in small chunks is measured once, not again on every chunk (FR-161)", async () => {
    const { bytes, value } = lineOf(900_000, "y");
    const parts = [...cut(bytes, 1000), NL];
    server.use(http.post(url("/s"), () => byteChunks(parts)));
    // Counted by hand and not with a spy: a spy would keep every string it was given.
    const proto = TextEncoder.prototype;
    const original = proto.encode;
    let measured = 0;
    proto.encode = function (this: TextEncoder, input?: string) {
      measured += input?.length ?? 0;
      return original.call(this, input);
    };
    let got: { out: unknown[]; code: string | undefined };
    try {
      got = await drain(testClient().ndjson("POST", "/s"));
    } finally {
      proto.encode = original;
    }
    expect(got.code).toBeUndefined();
    expect(got.out).toHaveLength(1);
    expect((got.out[0] as { x: string }).x === value).toBe(true);
    // Once as it arrives and once as a finished line; before the repair it was several hundred times.
    expect(measured).toBeLessThan(10 * bytes.length);
  }, SLOW);

  it("the newline is looked for in the new text only, not in the whole unfinished line on every chunk (FR-161, FR-1238)", async () => {
    const { bytes, value } = lineOf(900_000, "y");
    const parts = [...cut(bytes, 1000), NL];
    server.use(http.post(url("/s"), () => byteChunks(parts)));
    // Counted by hand, as above: the characters every search for a newline was run over. Only searches of
    // strings are counted, and only for "\n": what else runs under the test does not search a megabyte for it.
    const proto = String.prototype;
    const original = proto.indexOf;
    let searched = 0;
    proto.indexOf = function (this: string, what: string, from?: number) {
      if (what === "\n") searched += this.length;
      return original.call(this, what, from);
    };
    let got: { out: unknown[]; code: string | undefined };
    try {
      got = await drain(testClient().ndjson("POST", "/s"));
    } finally {
      proto.indexOf = original;
    }
    expect(got.code).toBeUndefined();
    expect(got.out).toHaveLength(1);
    expect((got.out[0] as { x: string }).x === value).toBe(true);
    // Each chunk once, and the whole buffer once when the newline comes: about twice the line. Searching the
    // buffer on every chunk is about four hundred million characters.
    expect(searched).toBeGreaterThanOrEqual(bytes.length);
    expect(searched).toBeLessThan(10 * bytes.length);
  }, SLOW);

  describe("the 1 MB limit lies at the same byte however the line arrives (FR-161)", () => {
    const kinds: [string, string][] = [
      ["one-byte", "y"],
      ["two-byte", "é"],
      ["three-byte", "€"],
      ["four-byte", "😀"],
    ];

    it.each(kinds)("a line of exactly 1 MB of %s characters in small chunks is yielded", async (_name, ch) => {
      const { bytes, value } = lineOf(MAX_NDJSON_LINE_BYTES, ch);
      const parts = cut(bytes, ODD);
      // The cuts do fall inside characters (a part that begins with a continuation byte).
      if (ch !== "y") expect(parts.some((p) => (p[0]! & 0xc0) === 0x80)).toBe(true);
      // The newline comes alone, after the whole line has been held unfinished at its full size.
      server.use(http.post(url("/s"), () => byteChunks([...parts, NL])));
      const got = await drain(testClient().ndjson("POST", "/s"));
      expect(got.code).toBeUndefined();
      expect(got.out).toHaveLength(1);
      expect((got.out[0] as { x: string }).x === value).toBe(true);
    }, SLOW);

    it.each(kinds)("an unfinished line of 1 MB and one byte of %s characters in small chunks is refused", async (_name, ch) => {
      const { bytes } = lineOf(MAX_NDJSON_LINE_BYTES + 1, ch);
      // The stream is closed, not left hanging: a count that came out too low would end as a cut-off.
      server.use(http.post(url("/s"), () => byteChunks(cut(bytes, ODD))));
      await expect(drain(testClient().ndjson("POST", "/s"))).resolves.toEqual({ out: [], code: "PAYLOAD_TOO_LARGE" });
    }, SLOW);

    it("malformed bytes count as the three bytes each is read as, not as the one that was sent", async () => {
      // 0xFF is read as U+FFFD, three bytes of UTF-8.
      const over = new Uint8Array(349_526).fill(0xff); // 1,048,578 as read
      server.use(http.post(url("/s"), () => byteChunks(cut(over, ODD))));
      await expect(drain(testClient().ndjson("POST", "/s"))).resolves.toEqual({ out: [], code: "PAYLOAD_TOO_LARGE" });

      const under = new Uint8Array(349_525).fill(0xff); // 1,048,575 as read
      server.use(http.post(url("/s"), () => byteChunks(cut(under, ODD))));
      await expect(drain(testClient().ndjson("POST", "/s"))).resolves.toEqual({ out: [], code: "INTERNAL" });
    }, SLOW);

    it("after a finished line the count starts again at what follows the newline", async () => {
      const first = '{"a":1}\n';
      const after = (total: number) => {
        const rest = lineOf(total, "é").bytes;
        // The first chunk holds the finished line and the beginning of the next; the rest grows in small chunks.
        const head = new Uint8Array([...enc.encode(first), ...rest.slice(0, 501)]);
        return [head, ...cut(rest.slice(501), ODD)];
      };
      server.use(http.post(url("/s"), () => byteChunks(after(MAX_NDJSON_LINE_BYTES + 1))));
      await expect(drain(testClient().ndjson("POST", "/s"))).resolves.toEqual({ out: [{ a: 1 }], code: "PAYLOAD_TOO_LARGE" });

      // Exactly 1 MB after the newline is not refused: the stream then ends in the middle of the line.
      server.use(http.post(url("/s"), () => byteChunks(after(MAX_NDJSON_LINE_BYTES))));
      await expect(drain(testClient().ndjson("POST", "/s"))).resolves.toEqual({ out: [{ a: 1 }], code: "INTERNAL" });
    }, SLOW);

    it("finished lines of a chunk are yielded before its oversize rest is refused", async () => {
      const rest = lineOf(MAX_NDJSON_LINE_BYTES + 1, "y").bytes;
      const one = new Uint8Array([...enc.encode('{"a":1}\n{"b":2}\n'), ...rest]);
      server.use(http.post(url("/s"), () => byteChunks([one])));
      await expect(drain(testClient().ndjson("POST", "/s"))).resolves.toEqual({ out: [{ a: 1 }, { b: 2 }], code: "PAYLOAD_TOO_LARGE" });
    }, SLOW);

    // FR-1238, recorded, not judged right: this is the shape of the missing-files check when its list is long.
    // Progress lines, then the whole result as one last line, complete with its newline, above 1 MB: the lines
    // before it are yielded, the result is refused and never yielded.
    it("short lines, then a last complete line above 1 MB: the short lines are yielded and the last is refused (FR-1238)", async () => {
      const progress = [{ progress: { checked: 0, total: 8000 } }, { progress: { checked: 4000, total: 8000 } }, { progress: { checked: 8000, total: 8000 } }];
      const head = enc.encode(progress.map((p) => `${JSON.stringify(p)}\n`).join(""));
      const big = new Uint8Array([...lineOf(MAX_NDJSON_LINE_BYTES + 1, "y").bytes, ...NL]);
      // The big line whole in one chunk, newline and all: refused as a finished line.
      server.use(http.post(url("/s"), () => byteChunks([head, big])));
      await expect(drain(testClient().ndjson("POST", "/s"))).resolves.toEqual({ out: progress, code: "PAYLOAD_TOO_LARGE" });
      // A line of exactly 1 MB in the same place is yielded: the limit is on the line without its newline.
      const fits = lineOf(MAX_NDJSON_LINE_BYTES, "y");
      server.use(http.post(url("/s"), () => byteChunks([head, new Uint8Array([...fits.bytes, ...NL])])));
      const got = await drain(testClient().ndjson("POST", "/s"));
      expect(got.code).toBeUndefined();
      expect(got.out).toHaveLength(4);
      expect(got.out.slice(0, 3)).toEqual(progress);
      expect((got.out[3] as { x: string }).x === fits.value).toBe(true);
    }, SLOW);
  });
});

describe("client errors never echo the path or the token", () => {
  it("a bad path's message leaves the path out", () => {
    const token = "t".repeat(40);
    for (const bad of [`/x?${token}`, `/x#${token}`, `/x/%E0%A4%A${token}`, `x/${token}`]) {
      let msg = "";
      try {
        void testClient().request("GET", bad);
      } catch (err) {
        msg = (err as Error).message;
      }
      expect(msg, bad).not.toBe("");
      expect(msg).not.toContain(token);
      expect(msg).not.toContain("/x");
    }
  });
});
