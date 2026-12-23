import { execFileSync } from "node:child_process";
import { Writable } from "node:stream";
import { expect, it, onTestFinished, vi } from "vitest";
import { OUTPUT_LIMIT, writeFrame, type Body } from "../helper-frames.mjs";
import type { SandboxRequest } from "./sandbox.js";
import { HelperBudget, helperUsage, reserveHelperBytes, reserveInput, stringBytes } from "./sandbox-input.js";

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

it("measures escaped UTF-8 and streams the exact JSON without stringifying whole frames or large strings", () => {
  const req = fixture();
  const edge = "x".repeat(8191) + "🌳" + "\uDC00" + "\ud800" + "\u0000\n\b\f\t\r\\\"\u001f\u007f\u00ff\u07ff\u0800\u2028";
  req.locales[edge] = edge.repeat(20);
  req.items[0]!.title = edge.repeat(40);
  const want = expected(req);
  const stringify = JSON.stringify;
  let calls = 0;
  const spy = vi.spyOn(JSON, "stringify").mockImplementation((value: unknown) => {
    if (typeof value !== "string" && !Array.isArray(value)) throw new Error();
    const encoded = stringify(value);
    if (Buffer.byteLength(encoded) > 65536) throw new Error();
    calls++;
    return encoded;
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

it("preserves optional undefined as omission and allows direct language tags, empty frames and wide XML", () => {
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

it("refuses a wide style over 80 MiB without retaining it in RegExp.input", () => {
  const req = { ...fixture(), styleXml: "文".repeat(40 * MiB + 1) };
  let refused = false;
  /seed/.test("seed");
  try {
    reserveInput(req).release();
  } catch {
    refused = true;
  }
  // Inspect before any assertion can run another regex. Avoid diffing the whole XML.
  const seedUnchanged = RegExp.input === "seed";
  expect(refused).toBe(true);
  expect(helperUsage()).toBe(0);
  expect(seedUnchanged).toBe(true);
});

it.each([
  ["l1", "x".repeat(65536) + "\u00ff"],
  ["u16", "x".repeat(32768) + "\u0100"],
  ["u16", "x".repeat(32767) + "🌳"],
  ["u16", "\ud800x\udfff"],
] as const)("preserves %s style bytes without retaining the XML in RegExp.input (%#)", (encoding, styleXml) => {
  const req = { ...fixture(), styleXml };
  /seed/.test("seed");
  const input = reserveInput(req);
  const seedUnchanged = RegExp.input === "seed";
  onTestFinished(() => input.release());
  input.activate();
  expect(input.style.encoding).toBe(encoding);
  expect(bytesOf(input.style).toString(encoding === "l1" ? "latin1" : "utf16le")).toBe(styleXml);
  expect(seedUnchanged).toBe(true);
});

it("admits 80 MiB of style, prepare and render including escapes and punctuation, then refuses one more byte", () => {
  const req = fixture();
  req.styleXml = "文";
  req.items[0]!.title = "";
  const { prepare, render } = expected(req);
  const available = 80 * MiB - 2 - Buffer.byteLength(prepare) - Buffer.byteLength(render);
  req.items[0]!.title = "\u0000".repeat(Math.floor(available / 6)) + "x".repeat(available % 6);
  const input = reserveInput(req);
  onTestFinished(() => input.release());
  expect(input.style.length + input.prepare.length + input.render.length).toBe(80 * MiB);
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

it("refuses pressure before retaining a queue entry or starting a reply, then recovers", () => {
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
  expect(helperUsage()).toBe(before + 2 * MiB);
  const reply = 36 * MiB;
  expect(() => queued[0]!.reserveReply(reply + 1, reply + 1)).toThrow();
  expect(() => queued[1]!.reserveReply(reply + 2, reply / 2 + 1)).toThrow();
  expect(helperUsage()).toBe(before + 2 * MiB);
  queued[0]!.reserveReply(reply, reply);
  queued[1]!.reserveReply(reply, reply / 2);
  expect(helperUsage()).toBe(before + 2 * MiB + 5 * reply);
  queued.forEach((q) => q.release());
  expect(helperUsage()).toBe(0);
  expect(() => queued[0]!.activate()).toThrow();
});

it("transfers only the actual decoded reply once, without a double charge or unaccounted gap", () => {
  const input = reserveInput(fixture());
  const consumer = new HelperBudget();
  onTestFinished(() => { input.release(); consumer.release(); });
  input.activate();
  expect(() => input.transferReply(consumer, 300)).toThrow();
  input.reserveReply(600, 300);
  expect(() => input.reserveReply(600, 300)).toThrow();
  const release = reserveHelperBytes(384 * MiB - helperUsage());
  onTestFinished(release);
  expect(() => input.transferReply(consumer, OUTPUT_LIMIT + 1)).toThrow();
  expect(() => input.transferReply(consumer, 301)).toThrow();
  input.transferReply(consumer, 300);
  expect(helperUsage()).toBe(384 * MiB);
  expect(() => input.transferReply(consumer, 300)).toThrow();
  release();
  input.release();
  expect(helperUsage()).toBe(600);
  consumer.release();
  expect(helperUsage()).toBe(0);
});

it("includes per-record overhead and rejects invalid fields before any private copy", () => {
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

it("counts immutable item strings once through caller handoff, reply and cancellation", () => {
  const req = fixture();
  req.locales.items = "a locale named items";
  req.items = [{ id: "a", type: "book", title: "中", author: [{ family: "雪", given: "A" }], volume: undefined }];
  const bytes = 2 * "abook中雪A".length;
  const baseline = reserveInput(req);
  const queued = helperUsage();
  baseline.release();
  for (const success of [true, false]) {
    const consumer = new HelperBudget();
    consumer.grow(bytes + 1);
    const input = reserveInput(req, consumer);
    onTestFinished(() => { input.release(); consumer.release(); });
    expect(helperUsage()).toBe(queued + 1);
    input.activate();
    if (success) {
      input.reserveReply(2, 2);
      input.transferReply(consumer, 2);
      input.release();
      expect(helperUsage()).toBe(bytes + 1 + 4);
      consumer.release();
    } else {
      const active = helperUsage();
      consumer.release();
      expect(helperUsage()).toBe(active - 1);
      input.release();
    }
    expect(helperUsage()).toBe(0);
  }
});

it("refuses an uncharged caller handoff without dropping other reservations", () => {
  const consumer = new HelperBudget();
  consumer.grow(1);
  onTestFinished(() => consumer.release());
  expect(() => reserveInput(fixture(), consumer)).toThrow();
  expect(helperUsage()).toBe(1);
});

it("keeps the queued text without retaining large caller strings behind short slices", () => {
  // Collect in a clean process so no test framework references affect the measurement.
  const result = execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import { reserveInput, helperUsage } from ${JSON.stringify(new URL("./sandbox-input.ts", import.meta.url).href)};
    const slice = (c, size = 48) => c.repeat(3 * 1024 * 1024).slice(1, 1 + size);
    function sample() {
      return reserveInput({
        styleXml: slice("s"), lang: slice("l"), locales: { [slice("k")]: slice("v") },
        format: "text", kind: "citation", cites: [{ id: "a", locator: slice("p") }],
        items: [{ id: "a", type: "book", title: slice("t"), author: [{ family: slice("雪", 70_000) }] }],
      });
    }
    global.gc();
    const start = process.memoryUsage().heapUsed;
    const input = sample();
    global.gc();
    const held = process.memoryUsage().heapUsed - start;
    const charged = helperUsage();
    input.activate();
    const decode = body => JSON.parse(Buffer.concat([...body.chunks()]).toString());
    const prepare = decode(input.prepare);
    const render = decode(input.render);
    console.log(JSON.stringify({ held, charged, style: input.styleXml, lang: input.lang,
      locale: prepare.locales["k".repeat(48)], title: render.items[0].title,
      authorLength: render.items[0].author[0].family.length, locator: render.cites[0].locator }));
    input.release();
  `], { encoding: "utf8" });
  const sample = JSON.parse(result);
  expect(sample).toMatchObject({
    style: "s".repeat(48), lang: "l".repeat(48), locale: "v".repeat(48),
    title: "t".repeat(48), authorLength: 70_000, locator: "p".repeat(48),
  });
  expect(sample.held).toBeLessThan(sample.charged + 2 * MiB);
});

it("measures HTTP string values including quotes and every escaped control", () => {
  const controls = Array.from({ length: 32 }, (_, n) => String.fromCharCode(n)).join("");
  for (const value of ["", controls, '"\\', "Åא文🌳", "\ud800X\udfff"]) {
    const exact = Buffer.byteLength(JSON.stringify(value));
    expect(stringBytes(value, exact)).toBe(exact);
    expect(() => stringBytes(value, exact - 1)).toThrow();
  }
});

it("batches short items within 64 KiB even when a large or escaped entry interrupts the run", () => {
  const req = fixture();
  req.items = Array.from({ length: 2000 }, (_, n) => ({
    id: String(n), type: "book", title: "\u0001".repeat(n === 1000 ? 18000 : 60),
    issued: { "date-parts": [[2020, -Number.MAX_VALUE], [Number.MIN_VALUE]] },
  }));
  const want = expected(req).render;
  const input = reserveInput(req);
  onTestFinished(() => input.release());
  input.activate();
  const stringify = JSON.stringify;
  let batched = 0;
  const spy = vi.spyOn(JSON, "stringify").mockImplementation((value: unknown) => {
    if (Array.isArray(value) && value.length > 1) batched += value.length;
    const encoded = stringify(value);
    if (Buffer.byteLength(encoded) > 65536) throw new Error();
    return encoded;
  });
  try {
    const chunks = [...input.render.chunks()];
    spy.mockRestore();
    expect(Buffer.concat(chunks).toString()).toBe(want);
    expect(chunks.every((chunk) => chunk.length > 0 && chunk.length <= 65536)).toBe(true);
    expect(batched).toBeGreaterThan(1900);
  } finally {
    spy.mockRestore();
  }
});

it("allows for temporary V8 index keys while validating long arrays under pressure", () => {
  const req = fixture();
  req.items[0]!.issued = { "date-parts": [Array(100_000).fill(1)] };
  const release = reserveHelperBytes(381 * MiB);
  onTestFinished(release);
  expect(() => reserveInput(req)).toThrow();
  expect(helperUsage()).toBe(381 * MiB);
  release();
  const input = reserveInput(req);
  onTestFinished(() => input.release());
  expect(helperUsage()).toBeLessThan(3 * MiB);
  input.release();
  expect(helperUsage()).toBe(0);
});
