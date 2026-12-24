import { constants, isUtf8 } from "node:buffer";
import { setImmediate as yieldTurn } from "node:timers/promises";

// Trial budgets for citations. The caller checks the combined style + prepare + render size.
export const INPUT_LIMIT = 80 * 1024 * 1024;
export const OUTPUT_LIMIT = 36 * 1024 * 1024;

// Bound the final HTML including CSP. A direct request may exceed the browser
// limit, so only require that its decoded body can be a JavaScript string.
export const STRIP_OUTPUT_LIMIT = 48 * 1024 * 1024;
// Longest cleaner reply the parent decodes into one string, in UTF-16 units. It
// equals Guard A (PAGE_TEXT_MAX_HTML_CHARS), above which no page text is taken.
export const STRIP_STRING_LIMIT = 3 * 1024 * 1024;
// Most units one slice of a longer reply may decode.
export const STRIP_SLICE_LIMIT = 512 * 1024;
const stripEmpty = new Set(["depth", "elements", "attributes", "attribute-bytes", "unsettled", "failed"]);

// A saved page and its text, in UTF-16 units: Guard A (PAGE_TEXT_MAX_HTML_CHARS) and PAGE_TEXT_MAX_CHARS.
export const PAGE_INPUT_UNITS = 3 * 1024 * 1024;
export const PAGE_OUTPUT_UNITS = 1_000_000;
const pageEmpty = new Set(["start", "loaded", "ready", "null-whole", "null-social", "failed"]);
const pageInputs = new Set(["article", "whole", "social"]);
const pageOutputs = new Set(["readability", "whole-page", "social-post"]);
const lastId = { cite: 0xffffffff, strip: 1, page: 3 };

const terminal = new Set(["end-error", "end-exit", "end-memory", "end-host"]);
const line = /^1 (cite|strip|page) (0|[1-9][0-9]*) ([a-z-]+) (none|l1|u16|json) (0|[1-9][0-9]*)$/u;

function valid(kind, id, op, encoding, length) {
  if (kind !== "cite" && kind !== "strip" && kind !== "page") return false;
  if (!Number.isInteger(id) || id < 0 || id > lastId[kind]) return false;
  if (!Number.isInteger(length) || length < 0 || (kind === "cite" && length > INPUT_LIMIT)) return false;
  const empty = encoding === "none" && length === 0;
  if (terminal.has(op)) return empty;
  if (op === "hello") return id === 0 && empty;
  if (!id) return false;
  const text = encoding === "l1" || (encoding === "u16" && length > 0 && length % 2 === 0);
  if (kind === "strip") {
    if (op === "clean") return text && length <= constants.MAX_STRING_LENGTH * (encoding === "u16" ? 2 : 1);
    if (op === "html") return text && length <= STRIP_OUTPUT_LIMIT;
    return stripEmpty.has(op) && empty;
  }
  if (kind === "page") {
    if (op === "post") return encoding === "l1" && length > 0 && length <= constants.MAX_STRING_LENGTH;
    const units = encoding === "u16" ? length / 2 : length;
    if (pageInputs.has(op)) return text && units <= PAGE_INPUT_UNITS;
    if (pageOutputs.has(op)) return text && length > 0 && units <= PAGE_OUTPUT_UNITS;
    return pageEmpty.has(op) && empty;
  }
  switch (op) {
    case "ready":
    case "prepared":
    case "refused":
      return empty;
    case "prepare":
    case "render":
      return encoding === "json" && length > 0;
    case "style":
    case "out":
      if (op === "out" && length > OUTPUT_LIMIT) return false;
      return text;
    default:
      return false;
  }
}

// A successful regex match would keep the entire body alive in RegExp.input.
export function needsUtf16(text) {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0xff) return true;
  }
  return false;
}

function decode(encoding, bytes) {
  if (encoding === "l1") return bytes.toString("latin1");
  if (encoding === "u16") {
    const value = bytes.toString("utf16le");
    if (!needsUtf16(value)) throw new Error();
    return value;
  }
  if (!isUtf8(bytes)) throw new Error();
  return bytes.toString("utf8");
}

// Keep only the completed wire body, outside the parser's stream closure.
function boundedHtml(encoding, bytes) {
  const wide = encoding === "u16";
  if (wide) {
    // Canonical UTF-16LE requires at least one unit outside Latin-1.
    let high = 1;
    while (high < bytes.length && bytes[high] === 0) high += 2;
    if (high >= bytes.length) throw new Error();
  }
  const width = wide ? 2 : 1;
  const length = bytes.length / width;
  return Object.freeze({
    length,
    slice(start, end) {
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
          start < 0 || end < start || end > length || end - start > STRIP_SLICE_LIMIT) throw new RangeError();
      return bytes.toString(wide ? "utf16le" : "latin1", start * width, end * width);
    },
  });
}

// A failed write can report both a callback error and a later stream error.
// Leave one stateless sink on each of these private pipes through close.
const watched = new WeakSet();
function watch(stream) {
  if (!watched.has(stream)) {
    stream.on("error", () => {});
    watched.add(stream);
  }
}

export function readFrames(stream, kind, accept, onFrame, onHeaderStart) {
  return parseFrames(stream, kind, accept, onFrame, onHeaderStart, Infinity);
}

export function readBoundedStripFrames(stream, stringLimit, accept, onFrame, onHeaderStart) {
  if (!Number.isSafeInteger(stringLimit) || stringLimit < 0) return Promise.reject(new RangeError());
  return parseFrames(stream, "strip", accept, onFrame, onHeaderStart, stringLimit);
}

function parseFrames(stream, kind, accept, onFrame, onHeaderStart, stringLimit) {
  return new Promise((resolve, reject) => {
    const header = Buffer.allocUnsafe(128);
    let used = 0;
    let pending;
    let ended = false;

    function finish(ok) {
      stream.off("data", data);
      stream.off("error", fail);
      stream.off("close", fail);
      stream.off("end", eof);
      pending = undefined;
      if (ok) resolve();
      else reject(new Error());
    }
    const fail = () => finish(false);
    const eof = () => finish(!used && !pending);

    function data(chunk) {
      try {
        if (!(chunk instanceof Uint8Array)) throw new Error();
        let offset = 0;
        while (offset < chunk.length) {
          if (ended) throw new Error();
          if (!pending) {
            if (used === 0) onHeaderStart?.();
            const b = chunk[offset++];
            if (b !== 10) {
              if (used === header.length - 1) throw new Error();
              header[used++] = b;
              continue;
            }
            // ASCII decoding would mask the high bits of malformed headers.
            const fields = line.exec(header.toString("latin1", 0, used));
            if (!fields || fields[1] !== kind) throw new Error();
            used = 0;
            const [, , , op, encoding] = fields;
            const id = Number(fields[2]);
            const n = Number(fields[5]);
            if (!valid(kind, id, op, encoding, n) || !accept(id, op, n, encoding)) throw new Error();
            if (encoding === "none") {
              ended = terminal.has(op);
              onFrame({ id, op });
              continue;
            }
            const bounded = op === "html" && n / (encoding === "u16" ? 2 : 1) > stringLimit;
            // Keep retained bodies off the shared buffer pool even for small thresholds.
            const bytes = bounded ? Buffer.allocUnsafeSlow(n) : Buffer.allocUnsafe(n);
            pending = { id, op, encoding, bounded, bytes, offset: 0 };
          }
          const { id, op, encoding, bounded, bytes } = pending;
          const count = Math.min(chunk.length - offset, bytes.length - pending.offset);
          bytes.set(chunk.subarray(offset, offset + count), pending.offset);
          pending.offset += count;
          offset += count;
          if (pending.offset === bytes.length) {
            pending = undefined;
            onFrame({ id, op, body: bounded ? boundedHtml(encoding, bytes) : decode(encoding, bytes) });
          }
        }
      } catch {
        fail();
      }
    }

    watch(stream);
    stream.on("error", fail);
    stream.on("close", fail);
    stream.on("end", eof);
    stream.on("data", data);
    if (stream.destroyed) fail();
  });
}

// The caller owns serialization. On any failure discard the pipe, since a partial
// frame may already have escaped. Never pull a new chunk until the last was consumed.
export async function writeFrame(stream, kind, id, op, body, onWriteError) {
  let cancel;
  let stopped = false;
  const stop = () => {
    stopped = true;
    cancel?.();
  };

  async function send(bytes) {
    if (stopped || stream.destroyed || stream.writableEnded) throw new Error();
    let drained = false;
    let complete = false;
    let advance;
    const onDrain = () => {
      drained = true;
      if (complete) advance();
    };
    try {
      await new Promise((resolve, reject) => {
        advance = resolve;
        cancel = reject;
        stream.on("drain", onDrain);
        // Record callback errors and throws in event order. A later exit can
        // cancel the pipe before the rejection reaches the supervisor.
        const failed = () => {
          reject();
          if (!stopped && cancel === reject) onWriteError?.();
        };
        try {
          const ok = stream.write(bytes, (err) => {
            if (complete || stopped || cancel !== reject) return;
            complete = true;
            if (err) failed();
            else if (drained) resolve();
          });
          if (ok) onDrain();
        } catch {
          failed();
        }
      });
      if (stopped) throw new Error();
    } finally {
      cancel = undefined;
      stream.off("drain", onDrain);
    }
  }

  try {
    const encoding = body === undefined ? "none" : body.encoding;
    const length = body === undefined ? 0 : body.length;
    if (!valid(kind, id, op, encoding, length) || (body && encoding === "none")) throw new Error();
    watch(stream);
    stream.on("error", stop);
    stream.on("close", stop);
    stream.on("finish", stop);
    await send(Buffer.from(`1 ${kind} ${id} ${op} ${encoding} ${length}\n`));
    if (body === undefined) return;
    let total = 0;
    let count = 0;
    for (const chunk of body.chunks()) {
      if (!(chunk instanceof Uint8Array) || !chunk.length || chunk.length > 65536) throw new Error();
      total += chunk.length;
      if (total > length) throw new Error();
      await send(chunk);
      if (++count % 16 === 0 && total < length) {
        await yieldTurn();
        if (stopped) throw new Error();
      }
    }
    if (total !== length) throw new Error();
  } catch {
    throw new Error();
  } finally {
    stream.off("error", stop);
    stream.off("close", stop);
    stream.off("finish", stop);
  }
}

// Check the result inside the worker before cloning it, and in the host again
// before offering it to the pipe. A split in a surrogate pair is lossless here.
export function outputBody(text) {
  return textBody(text, OUTPUT_LIMIT);
}

export function stripInputBody(text) {
  return textBody(text, 2 * constants.MAX_STRING_LENGTH);
}

export function stripOutputBody(text) {
  return textBody(text, STRIP_OUTPUT_LIMIT);
}

export function pagePostBody(postId) {
  if (typeof postId !== "string" || !/^[A-Za-z0-9_-]+$/.test(postId)) throw new Error();
  return textBody(postId, constants.MAX_STRING_LENGTH);
}

export function pageInputBody(html) {
  return unitsBody(html, PAGE_INPUT_UNITS);
}

export function pageOutputBody(text) {
  if (text === "") throw new Error();
  return unitsBody(text, PAGE_OUTPUT_UNITS);
}

// Counted in units, as the page's own limits are, not in wire bytes.
function unitsBody(text, limit) {
  if (typeof text !== "string" || text.length > limit) throw new Error();
  return textBody(text, 2 * limit);
}

function textBody(text, limit) {
  if (typeof text !== "string" || text.length > limit) throw new Error();
  const wide = needsUtf16(text);
  const length = text.length * (wide ? 2 : 1);
  if (length > limit) throw new Error();
  return {
    encoding: wide ? "u16" : "l1",
    length,
    *chunks() {
      const step = wide ? 32768 : 65536;
      for (let i = 0; i < text.length; i += step) {
        yield Buffer.from(text.slice(i, i + step), wide ? "utf16le" : "latin1");
      }
    },
  };
}
