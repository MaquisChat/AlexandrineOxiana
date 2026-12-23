import { constants } from "node:buffer";
import { EventEmitter } from "node:events";
import { PassThrough, Readable } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import {
  needsUtf16, outputBody, readFrames, stripInputBody, stripOutputBody, STRIP_OUTPUT_LIMIT, writeFrame, type Body, type Frame,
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
