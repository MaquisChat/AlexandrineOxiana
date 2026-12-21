import { Writable } from "node:stream";
import { expect, it, onTestFinished, vi } from "vitest";
import { INPUT_LIMIT, OUTPUT_LIMIT, writeFrame, type Body } from "../helper-frames.mjs";
import type { SandboxRequest } from "./sandbox.js";
import { HelperBudget, helperUsage, reserveHelperBytes } from "./sandbox-input.js";

const MiB = 1024 * 1024;

function fixture(): SandboxRequest {
  return {
    styleXml: "<style/>",
    locales: { "en-US": "en", ["__proto__"]: "key", constructor: "value", "0": "1", "22": "2", '\uD800"': "\n" },
    lang: "xx".repeat(100), format: "rtf", kind: "citation",
    items: [
      { id: "i", type: "book", title: "Title", author: [{ given: "A", family: "B" }, { literal: "C" }],
        issued: { "date-parts": [[1, -4, 2.6], [], [0, 1e-17]] } },
      { id: "2", type: "chapter", editor: undefined },
    ],
    cites: [{ id: "2", locator: "x".repeat(200), label: "a" }, { id: "i", label: undefined }],
  };
}

function expected(req: SandboxRequest) {
  const { lang, locales, kind, format, items, cites } = req;
  return {
    prepare: JSON.stringify({ lang, locales }),
    render: JSON.stringify({ kind, lang, format, items, cites }),
  };
}

function bytesOf(body: Body) {
  const chunks = [...body.chunks()];
  expect(chunks.every((chunk) => chunk.length > 0 && chunk.length <= 65536)).toBe(true);
  const data = Buffer.concat(chunks);
  expect(data.length).toBe(body.length);
  return data;
}

it("measures escaped UTF-8 and streams the exact JSON without stringifying whole objects or large strings", async () => {
  const { reserveInput } = await import("./sandbox-input.js");
  const req = fixture();
  const edge = "x".repeat(8191) + "🌳" + "\uDC00" + "\ud800" + "\u0000\n\b\f\t\r\\\"\u001f\u007f\u00ff\u07ff\u0800\u2028";
  req.locales[edge] = edge.repeat(20);
  req.items[0]!.title = edge.repeat(40);
  const want = expected(req);
  const stringify = JSON.stringify;
  let calls = 0;
  const spy = vi.spyOn(JSON, "stringify").mockImplementation((value: unknown) => {
    if (typeof value !== "string" || value.length > 65536) throw new Error();
    calls++;
    return stringify(value);
  });
  try {
    const input = reserveInput(req);
    onTestFinished(() => input.release());
    const before = calls;
    input.activate();
    const prepare = Buffer.concat([...input.prepare.chunks()]);
    const render = Buffer.concat([...input.render.chunks()]);
    spy.mockRestore();
    expect(before).toBe(0);
    expect(prepare.length).toBe(input.prepare.length);
    expect(render.length).toBe(input.render.length);
    expect(prepare.toString()).toBe(want.prepare);
    expect(render.toString()).toBe(want.render);
    expect(input.prepare.encoding).toBe("json");
    expect(input.render.encoding).toBe("json");
  } finally {
    spy.mockRestore();
  }
});

it("sends the original style, locale, name, date and locator despite equal-size edits during a blocked write", async () => {
  const { reserveInput } = await import("./sandbox-input.js");
  const req = fixture();
  req.styleXml = "ø".repeat(90000) + "\ud800";
  req.items[0]!.title = "A".repeat(180000);
  const want = expected(req);
  const style = req.styleXml;
  const input = reserveInput(req);
  onTestFinished(() => input.release());
  input.activate();
  const sent: Buffer[] = [];
  let resume!: () => void;
  let blocked!: () => void;
  const paused = new Promise<void>((resolve) => { blocked = resolve; });
  const pipe = new Writable({
    highWaterMark: 1,
    write(chunk: Buffer, _, done) {
      sent.push(chunk);
      if (sent.length === 2) {
        resume = done;
        blocked();
      } else done();
    },
  });
  const sending = writeFrame(pipe, "cite", 3, "render", input.render);
  await paused;
  expect(sent).toHaveLength(2);
  req.lang = "yy".repeat(100);
  req.styleXml = "x".repeat(style.length);
  req.locales["en-US"] = "fr";
  req.items[0]!.author![1]!.literal = "D";
  req.items[0]!.issued!["date-parts"][0]![0] = 2;
  req.cites![0]!.locator = "y".repeat(200);
  resume();
  await sending;
  expect(Buffer.concat(sent.slice(1)).toString()).toBe(want.render);
  expect(bytesOf(input.prepare).toString()).toBe(want.prepare);
  expect(input.lang).toBe("xx".repeat(100));
  expect(input.styleXml).toBe(style);
  expect(input.style.encoding).toBe("u16");
  expect(bytesOf(input.style).toString("utf16le")).toBe(style);
});

it("preserves optional undefined as omission and allows direct language tags, empty frames and wide XML", async () => {
  const { reserveInput } = await import("./sandbox-input.js");
  for (const styleXml of ["", "à".repeat(1100000), "x".repeat(1100000) + "文"]) {
    const req = { ...fixture(), styleXml, kind: "bibliography" as const, cites: undefined };
    const input = reserveInput(req);
    onTestFinished(() => input.release());
    input.activate();
    const wide = styleXml.endsWith("文");
    expect(input.style.encoding).toBe(wide ? "u16" : "l1");
    expect(bytesOf(input.style).toString(wide ? "utf16le" : "latin1")).toBe(styleXml);
    expect(bytesOf(input.render).toString()).toBe(expected(req).render);
    input.release();
  }
});

it("stops at the combined style, prepare and render trial limit including escapes and punctuation", async () => {
  const { reserveInput } = await import("./sandbox-input.js");
  const req = fixture();
  req.styleXml = "文";
  req.items[0]!.title = "";
  const { prepare, render } = expected(req);
  const available = INPUT_LIMIT - 2 - Buffer.byteLength(prepare) - Buffer.byteLength(render);
  req.items[0]!.title = "\u0000".repeat(Math.floor(available / 6)) + "x".repeat(available % 6);
  const input = reserveInput(req);
  onTestFinished(() => input.release());
  expect(input.style.length + input.prepare.length + input.render.length).toBe(INPUT_LIMIT);
  input.activate();
  let count = 0;
  for (const chunk of input.render.chunks()) {
    if (chunk.length > 65536 || chunk.length === 0) throw new Error();
    count += chunk.length;
  }
  expect(count).toBe(input.render.length);
  input.release();
  req.locales["en-US"] += "x";
  expect(() => reserveInput(req)).toThrow();
  expect(helperUsage()).toBe(0);
});

it("refuses pressure before retaining a queue entry or starting a reply, then recovers", async () => {
  const { reserveInput } = await import("./sandbox-input.js");
  const empty = { ...fixture(), styleXml: "", items: [], cites: [], locales: {} };
  const queued = Array.from({ length: 10 }, () => reserveInput(empty));
  onTestFinished(() => queued.forEach((q) => q.release()));
  const before = helperUsage();
  expect(before).toBeGreaterThan(0);
  const release = reserveHelperBytes(384 * MiB - before);
  onTestFinished(release);
  expect(() => reserveInput(empty)).toThrow();
  expect(() => queued[0]!.activate()).toThrow();
  expect(helperUsage()).toBe(384 * MiB);
  release();
  queued[0]!.activate();
  queued[1]!.activate();
  expect(helperUsage()).toBeGreaterThanOrEqual(before + 6 * OUTPUT_LIMIT);
  queued.forEach((q) => q.release());
  expect(helperUsage()).toBe(0);
  expect(() => queued[0]!.activate()).toThrow();
});

it("transfers only the actual decoded reply once, without a double charge or unaccounted gap", async () => {
  const { reserveInput } = await import("./sandbox-input.js");
  const input = reserveInput(fixture());
  const consumer = new HelperBudget();
  onTestFinished(() => { input.release(); consumer.release(); });
  input.activate();
  const release = reserveHelperBytes(384 * MiB - helperUsage());
  onTestFinished(release);
  expect(() => input.transferReply(consumer, OUTPUT_LIMIT + 1)).toThrow();
  input.transferReply(consumer, 300);
  expect(helperUsage()).toBe(384 * MiB);
  expect(() => input.transferReply(consumer, 300)).toThrow();
  release();
  input.release();
  expect(helperUsage()).toBe(600);
  consumer.release();
  expect(helperUsage()).toBe(0);
});

it("includes per-record overhead and rejects invalid fields before any private copy", async () => {
  const { reserveInput } = await import("./sandbox-input.js");
  const req = fixture();
  req.items[0]!.author = Array(5000).fill({});
  const input = reserveInput(req);
  onTestFinished(() => input.release());
  expect(helperUsage()).toBeGreaterThan(5000 * 64);
  input.release();
  req.items[0]!.issued!["date-parts"][0]!.push(NaN);
  expect(() => reserveInput(req)).toThrow();
  expect(helperUsage()).toBe(0);
});
