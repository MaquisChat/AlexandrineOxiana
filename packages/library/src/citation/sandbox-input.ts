import { createHash, type Hash } from "node:crypto";
import { getHeapStatistics } from "node:v8";
import { INPUT_LIMIT, OUTPUT_LIMIT, needsUtf16, type Body } from "../helper-frames.mjs";
import { splitRequest, validatePrepare, validateRender } from "./sandbox-schema.mjs";
import type { SandboxRequest } from "./sandbox.js";

// FR-928 trial allowances for service data. Count external buffers too. Check
// actual V8 headroom separately, since other work also uses the service heap.
const MiB = 1024 * 1024;
const IN_FLIGHT_LIMIT = 384 * MiB;
const HEADROOM = 128 * MiB;
let inFlight = 0;

export function helperUsage(): number {
  return inFlight;
}

let waiters = new Set<() => void>();
let waking = false;

/** Calls `retry` once, after any charge has next been given back or helper work has been stopped. */
export function onHelperRelease(retry: () => void): void {
  waiters.add(retry);
}

/** In a turn of its own, so whoever gives back a charge can first take the next one it needs, as before. */
export function wakeHelperWaiters(): void {
  if (waking || !waiters.size) return;
  waking = true;
  queueMicrotask(() => {
    const due = waiters;
    waiters = new Set();
    waking = false;
    for (const retry of due) retry();
  });
}

/** Keep a charge until all of its work and writes have finished, including on disconnect. */
export class HelperBudget {
  #bytes = 0;
  #released = false;

  get charged(): number {
    return this.#bytes;
  }

  grow(bytes: number): void {
    if (bytes + HEADROOM > getHeapStatistics().total_available_size) throw new Error();
    this.charge(bytes);
  }

  /** Counts against the allowance alone, for work that puts little on the V8 heap (strip-pool.ts). */
  charge(bytes: number): void {
    if (this.#released || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > IN_FLIGHT_LIMIT - inFlight) throw new Error();
    this.#bytes += bytes;
    inFlight += bytes;
  }

  shrink(bytes: number): void {
    if (this.#released || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.#bytes) throw new Error();
    this.#bytes -= bytes;
    inFlight -= bytes;
    if (bytes) wakeHelperWaiters();
  }

  /** The same bytes change hands synchronously, with no growth or second charge. */
  transferTo(other: HelperBudget, bytes: number): void {
    if (other.#released || this.#released || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.#bytes) throw new Error();
    this.#bytes -= bytes;
    other.#bytes += bytes;
  }

  release(): void {
    if (this.#released) return;
    this.shrink(this.#bytes);
    this.#released = true;
  }
}

export function reserveHelperBytes(bytes: number): () => void {
  const budget = new HelperBudget();
  budget.grow(bytes);
  return () => budget.release();
}

export interface ReservedInput {
  readonly styleXml: string;
  readonly lang: string;
  readonly localeKey: string;
  readonly itemCount: number;
  readonly style: Body;
  readonly prepare: Body;
  readonly render: Body;
  activate(): void;
  reserveReply(bytes: number, units: number): void;
  transferReply(consumer: HelperBudget, units: number): void;
  release(): void;
}

const CHUNK = 64 * 1024;
const SEGMENT = 8192; // Even six-byte JSON escapes fit in a chunk, including quotes.
const ENTRY_BYTES = 4096; // Queue entry, promises, descriptors and closures.
const ACTIVE_BYTES = MiB; // Pipe and encoding scratch. Reserve the reply at its header.

function pair(s: string, index: number): boolean {
  const a = s.charCodeAt(index);
  const b = s.charCodeAt(index + 1);
  return a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff;
}

// Exact byte count for well-formed JSON.stringify strings in UTF-8, including
// the quotes. Don't create an escaped string to find out that it won't fit.
export function stringBytes(s: string, room: number): number {
  if (s.length + 2 > room) throw new Error();
  let n = 2;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 34 || c === 92) n += 2;
    else if (c < 32) n += c === 8 || c === 9 || c === 10 || c === 12 || c === 13 ? 2 : 6;
    else if (c < 128) n++;
    else if (c < 2048) n += 2;
    else if (c < 0xd800 || c > 0xdfff) n += 3;
    else if (pair(s, i)) {
      n += 4;
      i++;
    } else n += 6;
    if (n > room) throw new Error();
  }
  return n;
}

class Measure {
  constructor(private readonly sharedItems: boolean) {}

  wire = 0;
  shared = 0;
  retained = ENTRY_BYTES;
  readonly scratch = new HelperBudget();
  private indexBytes = 0;

  // Estimates for the private copy, including array slots and record fields
  // even for empty values. Immutable strings may be shared but still count.
  visit = (value: string | number | object, key: string | undefined, comma: boolean, inItem: boolean): void => {
    if (comma) this.wire++;
    if (key !== undefined) {
      this.wire += 1 + stringBytes(key, INPUT_LIMIT - this.wire);
      this.retained += 48 + key.length * 2;
    }
    if (typeof value === "string") {
      this.wire += stringBytes(value, INPUT_LIMIT - this.wire);
      this.retained += 24;
      if (inItem && this.sharedItems) this.shared += value.length * 2;
      else this.retained += value.length * 2;
    } else if (typeof value === "number") {
      this.wire += String(value).length;
    } else {
      this.wire += 2; // [ ] or { }
      this.retained += Array.isArray(value) ? 64 + value.length * 24 : 128;
      // Checking an array for unexpected properties with for-in can cost
      // about 32 bytes per index on Node 22. Only one such loop runs at once.
      if (Array.isArray(value) && value.length * 48 > this.indexBytes) {
        this.scratch.grow(value.length * 48 - this.indexBytes);
        this.indexBytes = value.length * 48;
      }
    }
    // Scratch is gone before the private copy starts.
    if (this.wire > INPUT_LIMIT || this.retained > IN_FLIGHT_LIMIT - inFlight + this.indexBytes) throw new Error();
  };
}

// The schema bounds recursion and has already excluded getters, holes and
// proxies. Copy mutable containers, omitting undefined only on optional fields.
// No structuredClone staging buffer or list of all serialized tokens.
type Data = string | number | Data[] | { [key: string]: Data };

// A small substring can keep its entire backing string alive. Copy through
// one bounded scratch buffer per request, preserving every UTF-16 code unit
// even if a surrogate pair crosses a chunk boundary.
export function compact(value: string, scratch: Buffer, hash?: Hash): string {
  const step = scratch.length / 2;
  if (hash) {
    scratch.writeUInt32LE(value.length);
    hash.update(scratch.subarray(0, 4));
  }
  let text = "";
  for (let start = 0; start < value.length; start += step) {
    const part = value.length <= step ? value : value.slice(start, start + step);
    const bytes = scratch.write(part, "utf16le");
    if (bytes !== part.length * 2) throw new Error();
    hash?.update(scratch.subarray(0, bytes));
    text += scratch.toString("utf16le", 0, bytes);
  }
  return text;
}

// FR-964: fingerprint every length-prefixed tag and XML value from the private
// copy buffer. Use wire order so even a large map needs no sorted key list.
// Reordering a direct caller's entries can therefore cost a fresh preparation.
function copyLocales(source: Record<string, string>, scratch: Buffer) {
  const hash = createHash("sha256");
  const locales: Record<string, string> = Object.create(null); // Includes "__proto__".
  for (const key in source) {
    if (!Object.hasOwn(source, key)) continue;
    const name = compact(key, scratch, hash);
    locales[name] = compact(source[key]!, scratch, hash);
  }
  return { locales, localeKey: hash.digest("hex") };
}

function copy(value: unknown, scratch?: Buffer, root?: "sharedItems"): Data {
  if (typeof value === "string") return scratch ? compact(value, scratch) : value;
  if (typeof value === "number") return value;
  if (Array.isArray(value)) {
    const out = new Array<Data>(value.length);
    for (let i = 0; i < value.length; i++) out[i] = copy(value[i], scratch);
    return out;
  }
  const fields = value as Record<string, unknown>;
  const out: Record<string, Data> = {};
  for (const key in fields) {
    if (!Object.hasOwn(fields, key) || fields[key] === undefined) continue;
    out[key] = copy(fields[key], root === "sharedItems" && key === "items" ? undefined : scratch);
  }
  return out;
}

function* quoted(s: string): Generator<string> {
  if (s.length <= SEGMENT) {
    yield JSON.stringify(s);
    return;
  }
  yield '"';
  for (let at = 0; at < s.length;) {
    let end = Math.min(s.length, at + SEGMENT);
    if (pair(s, end - 1)) end--;
    yield JSON.stringify(s.slice(at, end)).slice(1, -1);
    at = end;
  }
  yield '"';
}

// Use the native encoder for bounded runs of short array entries. An upper
// bound avoids scanning long strings twice. Allow six bytes per UTF-16 unit,
// punctuation, and more than the longest finite JS number representation.
function remaining(value: Data, room: number): number {
  if (typeof value === "string") return room - 2 - value.length * 6;
  if (typeof value === "number") return room - 26;
  room -= 2;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length && room > 0; i++) room = remaining(value[i]!, room - 1);
  } else {
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      room = remaining(value[key]!, room - 4 - key.length * 6);
      if (room <= 0) break;
    }
  }
  return room;
}

function* tokens(value: Data): Generator<string> {
  if (typeof value === "string") yield* quoted(value);
  else if (typeof value === "number") yield String(value);
  else if (Array.isArray(value)) {
    yield "[";
    for (let i = 0; i < value.length;) {
      if (i) yield ",";
      let end = i;
      let room = CHUNK - 2;
      while (end < value.length) {
        room = remaining(value[end]!, room - 1);
        if (room <= 0) break;
        end++;
      }
      if (end === i) {
        yield* tokens(value[i]!); // A large entry streams in smaller pieces.
        i++;
      } else {
        yield JSON.stringify(value.slice(i, end)).slice(1, -1);
        i = end;
      }
    }
    yield "]";
  } else {
    yield "{";
    let comma = false;
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      if (comma) yield ",";
      yield* quoted(key);
      yield ":";
      yield* tokens(value[key]!);
      comma = true;
    }
    yield "}";
  }
}

// One bounded chunk per pull. writeFrame waits for both the write callback
// and any required drain before requesting another.
function* json(value: Data, length: number): Generator<Uint8Array> {
  let chunk = Buffer.allocUnsafe(Math.min(length, CHUNK));
  let sent = 0;
  let used = 0;
  for (const token of tokens(value)) {
    const size = Buffer.byteLength(token);
    if (size > CHUNK || sent + used + size > length) throw new Error();
    if (used + size > chunk.length) {
      yield chunk.subarray(0, used);
      sent += used;
      chunk = Buffer.allocUnsafe(Math.min(length - sent, CHUNK));
      used = 0;
    }
    if (chunk.write(token, used) !== size) throw new Error();
    used += size;
  }
  if (sent + used !== length) throw new Error();
  if (used) yield chunk.subarray(0, used);
}

function* xml(value: string, wide: boolean): Generator<Uint8Array> {
  const step = wide ? CHUNK / 2 : CHUNK;
  for (let i = 0; i < value.length; i += step) {
    yield Buffer.from(value.slice(i, i + step), wide ? "utf16le" : "latin1");
  }
}

interface Snapshot {
  styleXml: string;
  lang: string;
  localeKey: string;
  itemCount: number;
  prepare: Data;
  render: Data;
}

function reservation(
  budget: HelperBudget, data: Snapshot | undefined, wide: boolean,
  style: number, prepare: number, render: number, shared: number, owner?: HelperBudget,
): ReservedInput {
  let active = false;
  let replyUnits: number | undefined;
  let transferred = false;
  function peek(): Snapshot {
    if (!data) throw new Error();
    return data;
  }
  function body(op: "style" | "prepare" | "render", length: number): Body {
    return {
      encoding: op === "style" ? (wide ? "u16" : "l1") : "json",
      length,
      *chunks() {
        if (!active) throw new Error();
        const chunks = op === "style" ? xml(peek().styleXml, wide) : json(peek()[op], length);
        for (const chunk of chunks) {
          if (!data) throw new Error();
          yield chunk;
        }
      },
    };
  }
  return {
    get styleXml() { return peek().styleXml; },
    get lang() { return peek().lang; },
    get localeKey() { return peek().localeKey; },
    get itemCount() { return peek().itemCount; },
    style: body("style", style),
    prepare: body("prepare", prepare),
    render: body("render", render),
    activate() {
      if (active) throw new Error();
      budget.grow(ACTIVE_BYTES);
      active = true;
    },
    reserveReply(bytes, units) {
      if (!active || replyUnits !== undefined || !Number.isSafeInteger(units) || units < 0 ||
          bytes > OUTPUT_LIMIT || (bytes !== units && bytes !== 2 * units)) throw new Error();
      budget.grow(bytes + 2 * units);
      replyUnits = units;
    },
    transferReply(consumer, units) {
      if (replyUnits === undefined || units !== replyUnits || transferred) throw new Error();
      if (owner && owner !== consumer) throw new Error();
      budget.transferTo(consumer, shared + 2 * units);
      transferred = true;
    },
    release() {
      data = undefined;
      budget.release();
    },
  };
}

/** Validate, size, reserve and snapshot in one turn before joining the pool. */
export function reserveInput(req: SandboxRequest, consumer?: HelperBudget): ReservedInput {
  const { styleXml, prepare, render } = splitRequest(req);
  if (styleXml.length > INPUT_LIMIT) throw new Error();
  const wide = needsUtf16(styleXml);
  const style = styleXml.length * (wide ? 2 : 1);
  if (style > INPUT_LIMIT) throw new Error();
  const size = new Measure(consumer !== undefined);
  size.wire = style;
  size.retained += 2 * styleXml.length;
  let prepared: number;
  try {
    validatePrepare(prepare, size.visit);
    prepared = size.wire - style;
    validateRender(render, size.visit);
  } finally {
    size.scratch.release();
  }
  const budget = new HelperBudget();
  const scratchBytes = Math.min(CHUNK, size.wire * 2);
  budget.grow(size.retained + scratchBytes);
  try {
    const scratch = Buffer.allocUnsafe(scratchBytes);
    const lang = compact(prepare.lang, scratch);
    const { locales, localeKey } = copyLocales(prepare.locales, scratch);
    const data = {
      styleXml: compact(styleXml, scratch), lang, localeKey,
      prepare: { lang, locales },
      itemCount: render.items.length,
      render: copy(render, scratch, consumer ? "sharedItems" : undefined),
    };
    budget.shrink(scratchBytes);
    const input = reservation(budget, data, wide, style, prepared, size.wire - prepared - style, size.shared, consumer);
    // A governed caller has already charged the immutable CSL item values.
    // Keep that charge here through cancellation even if its response closes.
    consumer?.transferTo(budget, size.shared);
    return input;
  } catch {
    budget.release();
    throw new Error();
  }
}
