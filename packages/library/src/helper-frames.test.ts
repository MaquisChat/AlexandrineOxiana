import { constants } from "node:buffer";
import { EventEmitter } from "node:events";
import { PassThrough, Readable } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { PAGE_TEXT_MAX_CHARS, PAGE_TEXT_MAX_HTML_CHARS } from "./capture/page-text.js";
import {
  needsUtf16, outputBody, PAGE_INPUT_UNITS, PAGE_OUTPUT_UNITS, pageInputBody, pageOutputBody, pagePostBody, readFrames, stripInputBody, stripOutputBody, STRIP_OUTPUT_LIMIT, STRIP_SLICE_LIMIT, STRIP_STRING_LIMIT,
  writeFrame, type Body, type Frame, readBoundedStripFrames, type BoundedStripFrame,
} from "./helper-frames.mjs";

const inputBytes = 80 * 1024 * 1024;
const outputBytes = 36 * 1024 * 1024;

function collect(stream: NodeJS.ReadableStream, frames: Frame[] = [], accept = (_id: number, _op: string, _n: number) => true) {
  return readFrames(stream, "cite", accept, (f) => frames.push(f)).then(() => frames);
}

function body(encoding: Body["encoding"], bytes: Buffer): Body {
  return { encoding, length: bytes.length, *chunks() { if (bytes.length) yield bytes; } };
}

it.each([["", false], ["A\0ÿ", false], ["ÿĀ", true], ["A\ud800", true]])(
  "detects whether %j needs UTF-16 without updating RegExp.input",
  (input, expected) => {
    /seed/.test("seed");
    const wide = needsUtf16(input);
    expect(RegExp.input).toBe("seed");
    expect(wide).toBe(expected);
  },
);

describe("citation pipe frames", () => {
  it("reads byte by byte, keeps lone surrogates and separates concatenated messages", async () => {
    const bytes = Buffer.concat([
      Buffer.from("1 cite 0 hello none 0\n1 cite 1 style l1 3\n\n\0ÿ", "latin1"),
      Buffer.from("1 cite 2 prepare json 4\n\"é\"1 cite 3 out u16 8\n"),
      Buffer.from("\ud800A🖋", "utf16le"),
      Buffer.from("1 cite 4 out l1 0\n1 cite 4 end-exit none 0\n"),
    ]);
    const expected = [
      { id: 0, op: "hello" }, { id: 1, op: "style", body: "\n\0ÿ" },
      { id: 2, op: "prepare", body: '"é"' }, { id: 3, op: "out", body: "\ud800A🖋" },
      { id: 4, op: "out", body: "" }, { id: 4, op: "end-exit" },
    ];
    expect(await collect(Readable.from([...bytes].map((b) => Buffer.of(b))))).toEqual(expected);
    expect(await collect(Readable.from([bytes]))).toEqual(expected);
  });

  it.each([
    "2 cite 1 ready none 0\n", "1 page 1 ready none 0\n", "1 cite 1 ready none 0\r\n",
    "1  cite 1 ready none 0\n", "1 cîté 1 ready none 0\n", "1 cite 1 ready none 0 x\n",
    "1 cite 00 ready none 0\n", "1 cite -1 ready none 0\n", "1 cite 4294967296 ready none 0\n",
    "1 cite 0 ready none 0\n", "1 cite 1 hello none 0\n", "1 cite 1 ready none 00\n",
    "1 cite 1 ready none 1\n", "1 cite 1 ready l1 0\n", "1 cite 1 nope none 0\n",
    "1 cite 1 out none 0\n", "1 cite 1 out u16 1\n", "1 cite 1 out u16 0\n",
    "1 cite 1 render l1 2\n", "1 cite 1 prepare json 0\n", "1 cite 1 style json 2\n",
    `1 cite 1 style l1 ${inputBytes + 1}\n`, `1 cite 1 style u16 ${inputBytes + 2}\n`,
    `1 cite 1 prepare json ${inputBytes + 1}\n`, `1 cite 1 render json ${inputBytes + 1}\n`,
    `1 cite 1 out l1 ${outputBytes + 1}\n`, `1 cite 1 out u16 ${outputBytes + 2}\n`,
    "a".repeat(128),
  ])("rejects an invalid header before waiting for the body (%#)", async (header) => {
    const pipe = new PassThrough();
    const accept = vi.fn(() => false);
    const done = collect(pipe, [], accept);
    pipe.write(Buffer.from(header, "latin1"));
    await expect(done).rejects.toThrow();
    expect(accept).not.toHaveBeenCalled();
    pipe.destroy();
  });

  it.each([
    `style l1 ${inputBytes}`, `style u16 ${inputBytes}`, `prepare json ${inputBytes}`,
    `render json ${inputBytes}`, `out l1 ${outputBytes}`, `out u16 ${outputBytes}`,
  ])("admits the trial boundary (%s)", async (header) => {
    const accept = vi.fn(() => false);
    await expect(collect(Readable.from([Buffer.from(`1 cite 1 ${header}\n`)]), [], accept)).rejects.toThrow();
    expect(accept).toHaveBeenCalledOnce();
  });

  it("checks the phase and id as soon as the complete valid header arrives", async () => {
    const pipe = new PassThrough();
    const accept = vi.fn(() => false);
    const done = collect(pipe, [], accept);
    pipe.write(`1 cite 4294967295 out l1 ${outputBytes}\n`);
    await expect(done).rejects.toThrow();
    expect(accept).toHaveBeenCalledWith(4294967295, "out", outputBytes, "l1");
    pipe.destroy();
  });

  it.each([
    "1 cite 1", "1 cite 1 out l1 2\nx", "1 cite 1 out u16 2\na\0",
    "1 cite 1 prepare json 2\n\xc0\x80", "1 cite 1 render json 3\n\xed\xa0\x80",
  ])("rejects truncation, noncanonical wide text and invalid UTF-8 (%#)", async (data) => {
    const frames: Frame[] = [];
    await expect(collect(Readable.from([Buffer.from(data, "latin1")]), frames)).rejects.toThrow();
    expect(frames).toEqual([]);
  });

  it("never retracts prior output or accepts any byte following a terminal event", async () => {
    const frames: Frame[] = [];
    await expect(collect(Readable.from([Buffer.from("1 cite 1 prepared none 0\n1 cite 1 end-error none 0\n!")]), frames)).rejects.toThrow();
    expect(frames).toEqual([{ id: 1, op: "prepared" }, { id: 1, op: "end-error" }]);
  });

  it("writes exact headers and bodies including empty text", async () => {
    const pipe = new PassThrough();
    const done = collect(pipe);
    await writeFrame(pipe, "cite", 1, "style", body("l1", Buffer.from([255])));
    await writeFrame(pipe, "cite", 2, "render", body("json", Buffer.from("{}")));
    await writeFrame(pipe, "cite", 2, "out", body("l1", Buffer.alloc(0)));
    await writeFrame(pipe, "cite", 2, "end-memory");
    pipe.end();
    expect(await done).toEqual([
      { id: 1, op: "style", body: "ÿ" }, { id: 2, op: "render", body: "{}" },
      { id: 2, op: "out", body: "" }, { id: 2, op: "end-memory" },
    ]);
  });

  it("rejects unsupported combinations before writing, and checks encoder lengths and chunks", async () => {
    const pipe = new PassThrough();
    const data = vi.fn();
    pipe.on("data", data);
    const small = body("l1", Buffer.of(65));
    await expect(writeFrame(pipe, "cite", 0, "out", small)).rejects.toThrow();
    await expect(writeFrame(pipe, "cite", 1, "prepared", small)).rejects.toThrow();
    await expect(writeFrame(pipe, "cite", 1, "out", { ...small, length: outputBytes + 1 })).rejects.toThrow();
    expect(data).not.toHaveBeenCalled();
    for (const length of [0, 2]) await expect(writeFrame(pipe, "cite", 1, "out", { ...small, length })).rejects.toThrow();
    await expect(writeFrame(pipe, "cite", 1, "out", body("l1", Buffer.alloc(65537)))).rejects.toThrow();
    pipe.destroy();
  });

  it("streams 36 MiB of Latin-1 output and refuses one more byte before encoding", async () => {
    const text = "é".repeat(outputBytes);
    const pipe = new PassThrough();
    let bytes = 0;
    pipe.on("data", (chunk: Buffer) => { bytes += chunk.length; });
    await writeFrame(pipe, "cite", 1, "out", outputBody(text));
    expect(bytes).toBe(Buffer.byteLength(`1 cite 1 out l1 ${outputBytes}\n`) + outputBytes);
    pipe.destroy();
    expect(() => outputBody(text + "x")).toThrow();
  });

  it("waits for both drain and callback before advancing and cancels on close", async () => {
    const callbacks: Array<(error?: Error) => void> = [];
    const pipe = Object.assign(new EventEmitter(), {
      write: (_: unknown, cb: (error?: Error) => void) => { callbacks.push(cb); return false; },
    });
    const chunks = vi.fn(function* () { yield Buffer.of(65); yield Buffer.of(66); });
    const done = writeFrame(pipe as unknown as NodeJS.WritableStream, "cite", 1, "style", { encoding: "l1", length: 2, chunks });
    callbacks[0]!();
    await tick();
    expect(chunks).not.toHaveBeenCalled();
    pipe.emit("drain");
    await tick();
    pipe.emit("drain");
    await tick();
    expect(callbacks).toHaveLength(2);
    callbacks[1]!();
    await tick();
    expect(callbacks).toHaveLength(3);
    pipe.emit("close");
    await expect(done).rejects.toThrow();
    expect(pipe.listenerCount("drain")).toBe(0);
    callbacks[2]!();
  });

  it("absorbs callback plus stream errors and drops exception contents", async () => {
    const pipe = Object.assign(new EventEmitter(), {
      write: (_: unknown, cb: (error?: Error) => void) => {
        queueMicrotask(() => { cb(new Error("private")); pipe.emit("error", new Error("private")); });
        return false;
      },
    });
    const done = writeFrame(pipe as unknown as NodeJS.WritableStream, "cite", 0, "hello");
    await expect(done).rejects.not.toThrow(/private/);
    const read = new PassThrough();
    const receiving = collect(read);
    read.destroy(new Error("private"));
    await expect(receiving).rejects.not.toThrow(/private/);
  });

  it.each(["callback", "throw"])("reports a write %s before any later exit without disclosing details", async (mode) => {
    const failed = vi.fn();
    const pipe = Object.assign(new EventEmitter(), {
      write: (_: unknown, done: (error?: Error) => void) => {
        if (mode === "throw") throw new Error("private");
        done(new Error("private"));
        return false;
      },
    });
    const sent = writeFrame(pipe as unknown as NodeJS.WritableStream, "cite", 0, "hello", undefined, failed);
    const observed = failed.mock.calls.slice();
    await expect(sent).rejects.not.toThrow(/private/);
    expect(observed).toEqual([[]]);
  });
});

describe("bounded strip replies", () => {
  const guard = 3 * 1024 * 1024;
  const maxRead = 524288;

  it("matches the page text guard and keeps the documented slice limit", () => {
    expect(STRIP_STRING_LIMIT).toBe(PAGE_TEXT_MAX_HTML_CHARS);
    expect(STRIP_STRING_LIMIT).toBe(guard);
    expect(STRIP_SLICE_LIMIT).toBe(maxRead);
  });

  async function collectStrip(chunks: Buffer[], limit = guard) {
    const frames: BoundedStripFrame[] = [];
    await readBoundedStripFrames(Readable.from(chunks), limit, () => true, frame => frames.push(frame));
    return frames;
  }

  for (const [encoding, codec, last] of [["l1", "latin1", "ÿ"], ["u16", "utf16le", "漢"]] as const) {
    it(`keeps strings through Guard A in ${encoding} and leaves the ordinary reader unchanged`, async () => {
      for (const units of [guard - 1, guard, guard + 1]) {
        const text = "x".repeat(units - 1) + last;
        const body = Buffer.from(text, codec);
        const chunks = [Buffer.from(`1 strip 1 html ${encoding} ${body.length}\n`), body];
        if (units <= guard) {
          expect((await collectStrip(chunks))[0]?.body).toBe(text);
        } else {
          const frames: Frame[] = [];
          await readFrames(Readable.from(chunks), "strip", () => true, frame => frames.push(frame));
          expect(frames[0]?.body).toBe(text);
        }
      }
    });

    it(`retains a private ${encoding} reply above Guard A and decodes only the requested ranges`, async () => {
      const bytes = Buffer.from("x".repeat(guard) + last, codec);
      const header = Buffer.from(`1 strip 1 html ${encoding} ${bytes.length}\n`);
      const decode = vi.spyOn(Buffer.prototype, "toString");
      try {
        const [frame] = await collectStrip([header.subarray(0, 1), header.subarray(1), bytes.subarray(0, -1), bytes.subarray(-1)]);
        bytes.fill(0);
        const view = frame?.body;
        if (!view || typeof view === "string") throw new Error("expected bounded HTML");
        const tail = view.slice(guard, guard + 1);
        const prefix = view.slice(0, maxRead);
        const reads = decode.mock.results.map(result => result.value.length);
        decode.mockRestore();
        expect(reads).toEqual([header.length - 1, 1, maxRead]);
        expect(view.length).toBe(guard + 1);
        expect(Object.isFrozen(view)).toBe(true);
        expect(Reflect.ownKeys(view).sort()).toEqual(["length", "slice"]);
        expect(tail).toBe(last);
        expect(prefix).toBe("x".repeat(maxRead));
        expect(view.slice(view.length, view.length)).toBe("");
        for (const [start, end] of [
          [-1, 0], [2, 1], [0, maxRead + 1], [guard, guard + 2], [0.1, 1], [0, 1.1], [NaN, 1], [0, NaN],
          [0, Infinity], [Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER + 1],
        ] as const) expect(() => view.slice(start, end)).toThrow(RangeError);
      } finally {
        decode.mockRestore();
      }
    });
  }

  it.each([["l1", "latin1", "short ÿ"], ["u16", "utf16le", "short 漢"]] as const)(
    "copies a retained %s body that shares a chunk with its header into exactly its own buffer", async (encoding, codec, text) => {
      const body = Buffer.from(text, codec);
      const chunk = Buffer.concat([Buffer.from(`1 strip 1 html ${encoding} ${body.length}\n`), body]);
      const [frame] = await collectStrip([chunk], 0);
      chunk.fill(0);
      const view = frame?.body;
      if (!view || typeof view === "string") throw new Error("expected bounded HTML");
      const decode = vi.spyOn(Buffer.prototype, "toString");
      try {
        const copy = view.slice(0, view.length);
        const backing = decode.mock.contexts.map(bytes => (bytes as Buffer).buffer.byteLength);
        expect(copy).toBe(text);
        expect(backing).toEqual([body.length]);
      } finally {
        decode.mockRestore();
      }
    },
  );

  it("preserves split and lone surrogates between adjacent bodyless frames", async () => {
    const text = "\ud800A🖋\udc00";
    const bytes = Buffer.concat([
      Buffer.from(`1 strip 0 hello none 0\n1 strip 1 html u16 ${text.length * 2}\n`),
      Buffer.from(text, "utf16le"), Buffer.from("1 strip 1 end-exit none 0\n"),
    ]);
    const frames = await collectStrip([...bytes].map(b => Buffer.of(b)), 0);
    expect(frames.map(f => [f.id, f.op])).toEqual([[0, "hello"], [1, "html"], [1, "end-exit"]]);
    const view = frames[1]?.body;
    if (!view || typeof view === "string") throw new Error("expected bounded HTML");
    for (let i = 0; i < text.length; i++) expect(view.slice(i, i + 1)).toBe(text[i]);
    expect(view.slice(2, 4)).toBe("🖋");
  });

  it("keeps requests, empty HTML and citation outputs as strings", async () => {
    const frames = await collectStrip([Buffer.from("1 strip 1 clean u16 2\n\0\x011 strip 1 html l1 0\n")], 0);
    expect(frames).toEqual([{ id: 1, op: "clean", body: "Ā" }, { id: 1, op: "html", body: "" }]);
    expect(await collect(Readable.from([Buffer.from("1 cite 1 out l1 1\nx")]))).toEqual([{ id: 1, op: "out", body: "x" }]);
  });

  it.each([
    "1 cite 1 out l1 1\na", "1 strip 1 html u16 3\na\0b", "1 strip 1 html u16 4\nÿ\0A\0",
    "1 strip 1 html l1 2\na", "1 strip 1 html u16 2\na", "1 strip 1 html l1",
  ])("rejects wrong kinds, malformed, noncanonical and truncated replies (%#)", async wire => {
    const frame = vi.fn();
    const pipe = Readable.from([Buffer.from(wire, "latin1")]);
    await expect(readBoundedStripFrames(pipe, 0, () => true, frame)).rejects.toThrow();
    expect(frame).not.toHaveBeenCalled();
  });

  it.each([STRIP_OUTPUT_LIMIT, STRIP_OUTPUT_LIMIT + 1])(
    "notifies on the first byte and checks wire size and admission before allocation (%i bytes)", async size => {
      const pipe = new PassThrough();
      const start = vi.fn();
      const accept = vi.fn(() => false);
      const done = readBoundedStripFrames(pipe, 0, accept, vi.fn(), start);
      pipe.write("1");
      expect(start).toHaveBeenCalledOnce();
      expect(accept).not.toHaveBeenCalled();
      const attempts: string[] = [];
      const spies = (["allocUnsafe", "allocUnsafeSlow"] as const).map(name => {
        const allocate = Buffer[name];
        return vi.spyOn(Buffer, name).mockImplementation(n => {
          if (n >= STRIP_OUTPUT_LIMIT) {
            attempts.push(name);
            throw new Error();
          }
          return allocate(n);
        });
      });
      try {
        pipe.write(` strip 1 html l1 ${size}\n`);
        await expect(done).rejects.toThrow();
      } finally {
        for (const spy of spies) spy.mockRestore();
        pipe.destroy();
      }
      expect(attempts).toEqual([]);
      expect(start).toHaveBeenCalledOnce();
      expect(accept.mock.calls).toEqual(size === STRIP_OUTPUT_LIMIT ? [[1, "html", size, "l1"]] : []);
    },
  );

  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid string thresholds (%#)", async limit => {
    await expect(collectStrip([], limit)).rejects.toThrow(RangeError);
  });
});

describe("one-shot strip pipe frames", () => {
  const replyBytes = 48 * 1024 * 1024;

  it.each([stripInputBody, stripOutputBody])("does not retain wide text in RegExp.input when forming a body (%#)", makeBody => {
    /seed/.test("seed");
    const encoded = makeBody("ÿĀ");
    expect(RegExp.input).toBe("seed");
    expect(encoded.encoding).toBe("u16");
  });

  it("does not retain decoded HTML in RegExp.input", async () => {
    const bytes = Buffer.concat([Buffer.from("1 strip 1 html u16 4\n"), Buffer.from("ÿĀ", "utf16le")]);
    let subject: string | undefined;
    let decoded: string | undefined;
    await readFrames(Readable.from([bytes]), "strip", () => {
      // Seed after the header match and inspect before returning from the frame callback.
      /seed/.test("seed");
      return true;
    }, frame => {
      subject = RegExp.input;
      decoded = frame.body;
    });
    expect(subject).toBe("seed");
    expect(decoded).toBe("ÿĀ");
  });

  it("decodes fragmented text and separates a final event from the answer", async () => {
    const bytes = Buffer.concat([
      Buffer.from("1 strip 0 hello none 0\n1 strip 1 html u16 8\n"),
      Buffer.from("\ud800A🖋", "utf16le"),
      Buffer.from("1 strip 1 end-exit none 0\n"),
    ]);
    const frames: Frame[] = [];
    await readFrames(Readable.from([...bytes].map((b) => Buffer.of(b))), "strip", () => true, f => frames.push(f));
    expect(frames).toEqual([
      { id: 0, op: "hello" }, { id: 1, op: "html", body: "\ud800A🖋" }, { id: 1, op: "end-exit" },
    ]);
  });

  it.each([
    "depth", "elements", "attributes", "attribute-bytes", "unsettled", "failed",
    "end-error", "end-exit", "end-memory", "end-host",
  ])("round trips the bodyless %s", async op => {
    const pipe = new PassThrough();
    const frames: Frame[] = [];
    const done = readFrames(pipe, "strip", () => true, f => frames.push(f));
    await writeFrame(pipe, "strip", 1, op);
    pipe.end();
    await done;
    expect(frames).toEqual([{ id: 1, op }]);
  });

  it("keeps large direct inputs, Latin-1 bytes, empty text and split pairs intact", async () => {
    const wide = "x".repeat(32767) + "🖋" + "x".repeat(10 * 1024 * 1024 - 32768);
    for (const text of ["", "ÿ\n\0", wide]) {
      const pipe = new PassThrough();
      const frames: Frame[] = [];
      const done = readFrames(pipe, "strip", () => true, f => frames.push(f));
      const input = stripInputBody(text);
      expect(input.encoding).toBe(text === wide ? "u16" : "l1");
      expect(input.length).toBe(text.length * (text === wide ? 2 : 1));
      await writeFrame(pipe, "strip", 1, "clean", input);
      pipe.end();
      await done;
      expect(frames).toEqual([{ id: 1, op: "clean", body: text }]);
    }
  });

  it.each([
    "1 cite 0 hello none 0", "1 cite 1 clean l1 0", "1 strip 1 style l1 0", "1 strip 1 ready none 0",
    "1 strip 0 clean l1 0", "1 strip 2 html l1 0", "1 strip 2 end-memory none 0", "1 strip 0 failed none 0",
    "1 strip 1 hello none 0", "1 strip 1 clean none 0", "1 strip 1 html json 2", "1 strip 1 clean u16 3",
    "1 strip 1 html u16 0", "1 strip 1 refused none 0", "1 strip 1 failed l1 0", "1 strip 1 depth l1 1",
    `1 strip 1 html l1 ${replyBytes + 1}`, `1 strip 1 html u16 ${replyBytes + 2}`,
    `1 strip 1 clean l1 ${constants.MAX_STRING_LENGTH + 1}`, `1 strip 1 clean u16 ${2 * constants.MAX_STRING_LENGTH + 2}`,
  ])("rejects a malformed header before admission (%s)", async header => {
    const accept = vi.fn(() => false);
    await expect(readFrames(Readable.from([Buffer.from(header + "\n")]), "strip", accept, vi.fn())).rejects.toThrow();
    expect(accept).not.toHaveBeenCalled();
  });

  it.each([
    `clean l1 ${constants.MAX_STRING_LENGTH}`, `clean u16 ${2 * constants.MAX_STRING_LENGTH}`,
    `html l1 ${replyBytes}`, `html u16 ${replyBytes}`,
  ])("offers valid boundaries for admission before allocation (%s)", async fields => {
    const accept = vi.fn(() => false);
    const pipe = Readable.from([Buffer.from(`1 strip 1 ${fields}\n`)]);
    await expect(readFrames(pipe, "strip", accept, vi.fn())).rejects.toThrow();
    expect(accept).toHaveBeenCalledOnce();
  });

  it("rejects wrong kinds, noncanonical wide bodies and truncated replies", async () => {
    await expect(collect(Readable.from([Buffer.from("1 strip 0 hello none 0\n")]))).rejects.toThrow();
    for (const data of ["1 strip 1 clean u16 2\na\0", "1 strip 1 html l1 2\na"]) {
      const frame = vi.fn();
      await expect(readFrames(Readable.from([Buffer.from(data)]), "strip", () => true, frame)).rejects.toThrow();
      expect(frame).not.toHaveBeenCalled();
    }
  });

  it("bounds replies in canonical wire bytes, separately from citations", async () => {
    expect(STRIP_OUTPUT_LIMIT).toBe(replyBytes);
    expect(stripOutputBody("ÿ".repeat(replyBytes)).length).toBe(replyBytes);
    expect(stripOutputBody("漢".repeat(replyBytes / 2)).length).toBe(replyBytes);
    expect(() => stripOutputBody("漢".repeat(replyBytes / 2 + 1))).toThrow();
    expect(() => stripOutputBody("a".repeat(replyBytes + 1))).toThrow();
    const pipe = new PassThrough();
    const data = vi.fn();
    pipe.on("data", data);
    const forged = { ...body("l1", Buffer.of(1)), length: replyBytes + 1 };
    await expect(writeFrame(pipe, "strip", 1, "html", forged)).rejects.toThrow();
    await expect(writeFrame(pipe, "strip", 1, "prepared")).rejects.toThrow();
    expect(data).not.toHaveBeenCalled();
    pipe.destroy();
  });
});

describe("page text pipe frames", () => {
  const input = 3 * 1024 * 1024;
  const output = 1_000_000;

  it("keeps the page text's own limits", () => {
    expect(PAGE_INPUT_UNITS).toBe(PAGE_TEXT_MAX_HTML_CHARS);
    expect(PAGE_INPUT_UNITS).toBe(input);
    expect(PAGE_OUTPUT_UNITS).toBe(PAGE_TEXT_MAX_CHARS);
    expect(PAGE_OUTPUT_UNITS).toBe(output);
  });

  async function collectPage(chunks: Buffer[]) {
    const frames: Frame[] = [];
    await readFrames(Readable.from(chunks), "page", () => true, f => frames.push(f));
    return frames;
  }

  it("reads an attempt's frames byte by byte", async () => {
    const bytes = Buffer.concat([
      Buffer.from("1 page 0 hello none 0\n1 page 1 start none 0\n1 page 1 loaded none 0\n1 page 2 post l1 4\nA_-9"),
      Buffer.from("1 page 2 ready none 0\n1 page 3 social u16 8\n"), Buffer.from("\ud800A🖋", "utf16le"),
      Buffer.from("1 page 3 social-post l1 1\n\xff1 page 3 end-exit none 0\n", "latin1"),
    ]);
    expect(await collectPage([...bytes].map(b => Buffer.of(b)))).toEqual([
      { id: 0, op: "hello" }, { id: 1, op: "start" }, { id: 1, op: "loaded" }, { id: 2, op: "post", body: "A_-9" },
      { id: 2, op: "ready" }, { id: 3, op: "social", body: "\ud800A🖋" }, { id: 3, op: "social-post", body: "ÿ" },
      { id: 3, op: "end-exit" },
    ]);
  });

  it.each([
    "start", "loaded", "ready", "null-whole", "null-social", "failed", "end-error", "end-exit", "end-memory", "end-host",
  ])("round trips the bodyless %s and refuses it with a body", async op => {
    const pipe = new PassThrough();
    const frames: Frame[] = [];
    const done = readFrames(pipe, "page", () => true, f => frames.push(f));
    await writeFrame(pipe, "page", 2, op);
    await expect(writeFrame(pipe, "page", 2, op, body("l1", Buffer.of(65)))).rejects.toThrow();
    pipe.end();
    await done;
    expect(frames).toEqual([{ id: 2, op }]);
  });

  it.each([
    "1 page 0 start none 0", "1 page 4 social l1 1", "1 page 4 end-exit none 0", "1 page 1 hello none 0",
    "1 page 1 style l1 1", "1 page 1 clean l1 1", "1 page 1 html l1 1", "1 page 1 refused none 0",
    "1 page 2 post none 0", "1 page 2 post l1 0", "1 page 2 post u16 2", "1 page 2 post json 2",
    `1 page 2 post l1 ${constants.MAX_STRING_LENGTH + 1}`,
    ...["article", "whole", "social"].flatMap(op => [
      `1 page 2 ${op} none 0`, `1 page 2 ${op} json 2`, `1 page 2 ${op} u16 0`, `1 page 2 ${op} u16 3`,
      // Units, not bytes: narrow text stops at half the wide text's bytes.
      `1 page 2 ${op} l1 ${input + 1}`, `1 page 2 ${op} u16 ${2 * input + 2}`,
    ]),
    ...["readability", "whole-page", "social-post"].flatMap(op => [
      `1 page 2 ${op} none 0`, `1 page 2 ${op} l1 0`, `1 page 2 ${op} u16 0`, `1 page 2 ${op} u16 3`,
      `1 page 2 ${op} l1 ${output + 1}`, `1 page 2 ${op} u16 ${2 * output + 2}`,
    ]),
  ])("rejects a malformed header before admission (%s)", async header => {
    const accept = vi.fn(() => false);
    await expect(readFrames(Readable.from([Buffer.from(header + "\n")]), "page", accept, vi.fn())).rejects.toThrow();
    expect(accept).not.toHaveBeenCalled();
  });

  it.each([
    "post l1 1", ...["article", "whole", "social"].flatMap(op => [`${op} l1 0`, `${op} l1 ${input}`, `${op} u16 ${2 * input}`]),
    ...["readability", "whole-page", "social-post"].flatMap(op => [`${op} l1 1`, `${op} l1 ${output}`, `${op} u16 ${2 * output}`]),
  ])("offers valid boundaries for admission before allocation (%s)", async fields => {
    const accept = vi.fn(() => false);
    const pipe = Readable.from([Buffer.from(`1 page 2 ${fields}\n`)]);
    await expect(readFrames(pipe, "page", accept, vi.fn())).rejects.toThrow();
    expect(accept).toHaveBeenCalledOnce();
  });

  it("bounds the bodies in units, whatever their width", () => {
    for (const [makeBody, units] of [[pageInputBody, input], [pageOutputBody, output]] as const) {
      expect(makeBody("ÿ".repeat(units))).toMatchObject({ encoding: "l1", length: units });
      expect(makeBody("漢".repeat(units))).toMatchObject({ encoding: "u16", length: 2 * units });
      for (const c of ["ÿ", "漢"]) expect(() => makeBody(c.repeat(units + 1))).toThrow();
    }
    expect(pageInputBody("")).toMatchObject({ encoding: "l1", length: 0 });
    expect(() => pageOutputBody("")).toThrow();
  });

  it("takes only a post's own characters", () => {
    const post = pagePostBody("DA_b-9");
    expect(post).toMatchObject({ encoding: "l1", length: 6 });
    expect(Buffer.concat([...post.chunks()]).toString()).toBe("DA_b-9");
    for (const id of ["", "a/b", "a b", "a\n", "é", "漢"]) expect(() => pagePostBody(id)).toThrow();
  });

  it("keeps a page of the greatest size intact, without holding it in RegExp.input", async () => {
    const text = "x".repeat(32767) + "🖋" + "x".repeat(input - 32769);
    const pipe = new PassThrough();
    const frames: Frame[] = [];
    let subject: string | undefined;
    const done = readFrames(pipe, "page", () => { /seed/.test("seed"); return true; }, f => {
      subject = RegExp.input;
      frames.push(f);
    });
    await writeFrame(pipe, "page", 2, "article", pageInputBody(text));
    pipe.end();
    await done;
    expect(subject).toBe("seed");
    expect(frames[0]?.body === text).toBe(true);
  });

  it("keeps the three kinds apart", async () => {
    await expect(collectPage([Buffer.from("1 strip 0 hello none 0\n")])).rejects.toThrow();
    await expect(collect(Readable.from([Buffer.from("1 page 0 hello none 0\n")]))).rejects.toThrow();
    const pipe = new PassThrough();
    const data = vi.fn();
    pipe.on("data", data);
    await expect(writeFrame(pipe, "cite", 1, "start")).rejects.toThrow();
    await expect(writeFrame(pipe, "strip", 1, "article", body("l1", Buffer.of(65)))).rejects.toThrow();
    expect(data).not.toHaveBeenCalled();
    pipe.destroy();
  });
});
