/**
 * Parent side of the style, HTML cleanup and page text helpers (FR-928, FR-949). One caller at a time.
 * The pool owns deadlines and slot admission. A call may settle well before the PID
 * is reaped and its pipes close. Only `exited` releases that physical place.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { wakeHelperWaiters } from "./citation/sandbox-input.js";
import {
  readBoundedStripFrames, readFrames, STRIP_STRING_LIMIT, writeFrame, type Body, type BoundedStripFrame, type Frame,
  type Kind,
} from "./helper-frames.mjs";
import {
  CITATION_SANDBOX, HTML_CLEANER, PAGE_TEXT_READER, ResourceMissingError, citeprocRequireFrom, helperFile,
  helperHostUrl, helperReadRoots, htmlStripWorkerUrl, jobLauncherPath, pageTextWorkerUrl, resourceRoots, sandboxWorkerUrl,
} from "./resources.js";

/**
 * A page helper serves one attempt: `start` (no body, answered `loaded` once its modules are in), then `article` or
 * `whole`, or for a social post `post` (answered `ready`) and `social`. The answer to the page retires the process.
 */
type PageRequest = "start" | "post" | "article" | "whole" | "social";
type Request = "style" | "prepare" | "render" | "clean" | PageRequest;
type ReserveReply = (bytes: number, units: number) => void;

/** A cleaner's HTML above STRIP_STRING_LIMIT stays as bytes. A citation reply is always a string. */
export interface Helper<Reply extends BoundedStripFrame = Frame> {
  readonly pid: number | undefined;
  readonly exited: Promise<void>;
  readonly dead: boolean;
  /** Every request but `start` needs a body. */
  request(op: Request, body?: Body, shouldSend?: () => boolean, reserveReply?: ReserveReply): Promise<Reply>;
  kill(): void;
  ref(): void;
  unref(): void;
}

export class HelperError extends Error {
  constructor(readonly reason: "resources" | "error" = "resources", readonly memory = false) {
    super("The citation style renderer stopped.");
    this.name = "HelperError";
  }
}

/** Test only (R47). A false return withholds the write until the pool cancels the call. */
export const helperSeams: { beforeSend?: (op: string, pid: number, body?: Body) => boolean | void } = {};

const native = process.platform === "linux" || process.platform === "darwin";
const localeKeys = [
  "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "LC_COLLATE", "LC_MESSAGES",
  "LC_TIME", "LC_NUMERIC", "LC_MONETARY", "TZ",
  ...(process.platform === "win32" ? ["SYSTEMROOT", "WINDIR"] : []),
];

// Each is looked up at its launch, so that a test can put another worker in its place.
const parts = {
  cite: { label: CITATION_SANDBOX, workerUrl: () => sandboxWorkerUrl() },
  strip: { label: HTML_CLEANER, workerUrl: () => htmlStripWorkerUrl() },
  page: { label: PAGE_TEXT_READER, workerUrl: () => pageTextWorkerUrl() },
};

/** The answers a page helper may give to each request. Those with text are the three named for its method. */
const pageAnswers: Record<PageRequest, readonly string[]> = {
  start: ["loaded"],
  post: ["ready"],
  article: ["readability", "whole-page", "null-whole", "failed"],
  whole: ["whole-page", "null-whole", "failed"],
  social: ["social-post", "null-social", "failed"],
};
const pageTexts = ["readability", "whole-page", "social-post"];

function helperCommand(heapMb: number, kind: Kind) {
  if (!Object.hasOwn(parts, kind)) throw new HelperError();
  if (!Number.isFinite(heapMb) || heapMb < 16 || heapMb > Number.MAX_SAFE_INTEGER) throw new HelperError();
  const { label, workerUrl } = parts[kind];
  const host = helperFile(fileURLToPath(helperHostUrl(kind)), label);
  const worker = helperFile(fileURLToPath(workerUrl()), label);
  const anchor = kind === "cite" ? [citeprocRequireFrom()] : [];
  const roots = helperReadRoots(kind);
  if (roots.some((root) => !isAbsolute(root) || root.includes("*")) || anchor.some((p) => !isAbsolute(p))) {
    throw new HelperError();
  }
  const permitted = (path: string) => roots.some((root) => path.startsWith(root + sep));
  const launcher = native ? helperFile(jobLauncherPath(), label) : undefined;
  if (!permitted(host) || !permitted(worker) || (launcher && resourceRoots().layout === "bundle" && !permitted(launcher))) {
    throw new ResourceMissingError(label);
  }
  helperFile(process.execPath, label);
  const parent = String(process.pid);
  const env: NodeJS.ProcessEnv = Object.create(null);
  for (const key of localeKeys) if (process.env[key] !== undefined) env[key] = process.env[key];
  env.AO_HELPER_PARENT = parent;
  // Node copies this from the service behind the caller's back unless the key is present.
  env.NODE_V8_COVERAGE = undefined;
  const args = [
    ...(launcher ? ["--helper", parent, process.execPath] : []),
    "--permission", ...roots.map((root) => "--allow-fs-read=" + root),
    "--allow-worker", "--disable-warning=SecurityWarning",
    // jsdom's selector engine compiles functions. Without them it quietly turns to another one.
    ...(kind === "page" ? [] : ["--disallow-code-generation-from-strings"]),
    host, kind, worker, String(heapMb), ...anchor,
  ];
  return { file: launcher ?? process.execPath, args, cwd: dirname(host), env };
}

/** An answer to a page ends its helper, so a third request can only follow a post. */
function pageAllows(sent: number, op: Request): boolean {
  if (sent === 0) return op === "start";
  if (sent === 1) return op === "post" || op === "article" || op === "whole";
  return op === "social";
}

const live = new Set<() => void>();
let stopped = false;

export function helpersStopped(): boolean {
  return stopped;
}

/** Service shutdown is permanent. An explicit pool shutdown alone may reopen. */
export function stopHelperAdmissions(): void {
  stopped = true;
  wakeHelperWaiters(); // A page that waits for memory ends now.
}

// endService runs exit listeners synchronously on the forced path too. Do not rely
// on another tick, an awaited pool shutdown, or a previous attempt having succeeded.
process.once("exit", () => {
  stopHelperAdmissions();
  for (const kill of live) kill();
});

export function startHelper(heapMb: number, kind?: "cite" | "page"): Helper;
export function startHelper(heapMb: number, kind: Kind): Helper<BoundedStripFrame>;
export function startHelper(heapMb: number, kind: Kind = "cite"): Helper<BoundedStripFrame> {
  let child: ChildProcess;
  try {
    if (stopped) throw new HelperError();
    const { file, args, cwd, env } = helperCommand(heapMb, kind);
    child = spawn(file, args, {
      cwd, env, windowsHide: true, shell: false, detached: false,
      stdio: native ? ["pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
    });
  } catch (e) {
    if (e instanceof ResourceMissingError) throw e;
    throw new HelperError();
  }

  // An asynchronous spawn failure may have no exit event at all. No PID was
  // created, so the error itself confirms completion in this case only.
  if (child.pid === undefined) {
    const exited = new Promise<void>((done) => {
      child.on("error", () => done());
      child.once("close", () => done());
      // EMFILE can leave even the stdio array uninitialized in Node 22.
      for (const pipe of child.stdio ?? []) {
        pipe?.on("error", () => {});
        pipe?.destroy();
      }
    });
    return {
      pid: undefined, dead: true, exited,
      request: () => Promise.reject(new HelperError()), kill() {}, ref() {}, unref() {},
    };
  }
  return kind === "strip" ? supervise(child, child.pid, kind, readStrip) : supervise(child, child.pid, kind, kind === "page" ? readPage : readCite);
}

type ReadReplies<Reply> = (
  stream: NodeJS.ReadableStream, accept: Parameters<typeof readFrames>[2],
  onFrame: (frame: Reply) => void, onHeaderStart: () => void,
) => Promise<void>;

const readCite: ReadReplies<Frame> = (stream, ...calls) => readFrames(stream, "cite", ...calls);
const readPage: ReadReplies<Frame> = (stream, ...calls) => readFrames(stream, "page", ...calls);
const readStrip: ReadReplies<BoundedStripFrame> = (stream, ...calls) =>
  readBoundedStripFrames(stream, STRIP_STRING_LIMIT, ...calls);

interface Pending<Reply> {
  op: Request;
  body: Body | undefined;
  shouldSend?: () => boolean;
  reserveReply?: ReserveReply;
  resolve: (frame: Reply) => void;
  reject: (error: HelperError) => void;
  dispatched?: boolean;
  offered?: boolean;
  response?: Reply;
}

function supervise<Reply extends BoundedStripFrame>(
  child: ChildProcess, pid: number, kind: Kind, readReplies: ReadReplies<Reply>,
): Helper<Reply> {
  let gone = false;
  let closed = false;
  function signal() {
    if (gone) return;
    try {
      child.kill("SIGKILL");
    } catch {
      // A denied kill never frees a slot. Keep waiting for the PID.
    }
  }
  live.add(signal);
  const [input, output, errors, status] = child.stdio;
  const pipes = new Set(child.stdio.filter((pipe) => pipe != null));
  let complete!: () => void;
  const exited = new Promise<void>((resolve) => { complete = resolve; });
  let readDone = false;
  let writing = false;
  let failure: HelperError | undefined;
  let pending: Pending<Reply> | undefined;
  let spawned = false;
  let launched = !native;
  let hello = false;
  let prepared = false;
  let id = 0;
  let headerId = 0;
  let expected: "hello" | Request | "terminal" = "hello";
  let inputClosed = false;

  function unavailable() {
    return gone || inputClosed || !!failure || expected === "terminal";
  }

  // An exit or early stdin close can cancel a callback after the host has
  // received all the bytes. In that case stdout still decides the outcome.
  function draining() {
    return expected === "terminal" || (pending?.offered && (gone || inputClosed));
  }

  function references(method: "ref" | "unref") {
    child[method]();
    for (const pipe of pipes) {
      // Node's stdio pipes are sockets, typed only as Readable/Writable.
      (pipe as { ref?: () => void; unref?: () => void })[method]?.();
    }
  }

  function finish() {
    if (!gone || !closed || pipes.size || !readDone || writing) return;
    if (pending) retire();
    live.delete(signal);
    queueMicrotask(complete); // after any answer queued by deliver()
  }

  function retire(error = new HelperError()) {
    if (failure) return;
    failure = error;
    references("ref");
    // A complete reply may already be waiting for the final write callback.
    // Let the writer finish (or observe the cancellation) before releasing it.
    if (!pending?.response) {
      pending?.reject(error);
      pending = undefined;
    }
    signal();
    // Cancels the reader's partial body and the writer's callback/drain waits.
    for (const pipe of pipes) pipe.destroy();
  }

  function fail() {
    retire();
  }

  function writeFailed() {
    if (!draining()) fail();
  }

  function deliver() {
    if (!pending?.response) return;
    const { response, resolve } = pending;
    const last = kind === "strip" || (kind === "page" && response.op !== "loaded" && response.op !== "ready");
    // A helper cannot be reused until the send settles. A one-shot's last answer can
    // be delivered immediately and cancel the send. finish() still waits for it.
    if (writing && !last) return;
    pending = undefined;
    if (response.op === "prepared") prepared = true;
    // Keep this first complete answer, but let a protocol failure in the same
    // read mark the helper dead before the caller can dispatch another request.
    queueMicrotask(() => resolve(response));
    if (last) retire();
    else if (response.op === "refused") retire(new HelperError("error"));
  }

  function dispatch() {
    const call = pending;
    if (!call || call.dispatched || !spawned || !launched || !hello || unavailable()) return;
    function check() {
      if (unavailable() || stopped || call?.shouldSend?.() === false) throw new HelperError();
    }
    try {
      if (process.env.NODE_ENV === "test" && helperSeams.beforeSend?.(call.op, pid, call.body) === false) return;
      check();
      call.dispatched = true;
      const { body } = call;
      call.offered = !body?.length;
      const guarded: Body | undefined = body && {
        encoding: body.encoding, length: body.length,
        *chunks() {
          let remaining = body.length;
          for (const chunk of body.chunks()) {
            check();
            remaining -= chunk.byteLength;
            if (remaining === 0) call!.offered = true;
            yield chunk;
          }
        },
      };
      writing = true;
      void writeFrame(input!, kind, ++id, call.op, guarded, writeFailed).then(() => {
        writing = false;
        deliver();
        finish();
      }, () => {
        writing = false;
        writeFailed();
        deliver();
        finish();
      });
    } catch {
      writing = false;
      fail();
    }
  }

  function beginHeader() {
    // Never let a later request claim a header already in the pipe. Between
    // calls or before the last chunk only a terminal event can be valid.
    headerId = id;
    if (!hello) expected = "hello";
    else expected = pending?.offered && !pending.response ? pending.op : "terminal";
  }

  function accept(replyId: number, op: string, bytes: number, encoding: string): boolean {
    if (failure || replyId !== headerId) return false;
    if (op.startsWith("end-")) return true; // codec has already checked the four allowed names
    switch (expected) {
      case "hello": return op === "hello";
      case "terminal": return false;
      case "style": return op === "ready";
      case "prepare": return op === "prepared" || op === "refused";
      case "clean":
      case "render":
        if (expected === "clean") {
          if (op !== "html") return ["depth", "elements", "attributes", "attribute-bytes", "unsettled", "failed"].includes(op);
        } else if (op !== "out") return op === "refused";
        // The codec has checked the limit and encoding, but hasn't allocated the body yet.
        pending!.reserveReply?.(bytes, encoding === "u16" ? bytes / 2 : bytes);
        return true;
      default:
        if (!pageAnswers[expected].includes(op)) return false;
        if (pageTexts.includes(op)) pending!.reserveReply?.(bytes, encoding === "u16" ? bytes / 2 : bytes);
        return true;
    }
  }

  function receive(frame: Reply) {
    switch (frame.op) {
      case "hello":
        hello = true;
        // An empty clean request and a page's start have no body. Check for any
        // unsolicited header in the hello chunk before offering even its first byte.
        if (kind !== "cite") queueMicrotask(dispatch);
        else dispatch();
        return;
      case "end-error":
      case "end-exit": return retire(new HelperError("error"));
      case "end-memory": return retire(new HelperError("resources", true));
      case "end-host": return fail();
      default:
        pending!.response = frame;
        deliver();
    }
  }

  child.on("error", fail);
  child.once("close", () => {
    closed = true;
    finish();
  });
  child.once("exit", () => {
    gone = true;
    references("ref");
    // There may still be a complete answer in stdout at this point.
    input?.destroy();
    finish();
  });
  for (const pipe of pipes) {
    pipe.on("error", pipe === input ? writeFailed : fail);
    pipe.once("close", () => {
      pipes.delete(pipe);
      if (pipe === status && !launched) fail();
      if (pipe === input && !gone && !failure) {
        inputClosed = true;
        if (draining()) {
          references("ref");
          signal();
        } else fail();
      }
      finish();
    });
  }
  child.once("spawn", () => {
    spawned = true;
    dispatch();
  });
  if (!input || !output || !errors || (native && !status)) {
    readDone = true;
    fail();
  } else {
    errors.resume(); // Never retain or forward a diagnostic, even on failure.
    if (native) {
      status!.on("data", fail);
      status!.once("end", () => {
        launched = true;
        dispatch();
      });
    }
    void readReplies(output, accept, receive, beginHeader).then(() => {
      readDone = true;
      if (!gone || launched) fail();
      finish();
    }, () => {
      readDone = true;
      fail();
      finish();
    });
  }

  return {
    pid, exited,
    get dead() { return unavailable(); },
    request(op, body, shouldSend, reserveReply) {
      if (unavailable() || stopped) return Promise.reject(failure ?? new HelperError());
      const allowed = kind === "strip" ? id === 0 && op === "clean"
        : kind === "page" ? pageAllows(id, op) && (body === undefined) === (op === "start")
        : id === 0 ? op === "style" : op === "prepare" || (op === "render" && prepared);
      if (pending || id === 0xffffffff || !allowed) {
        fail();
        return Promise.reject(new HelperError());
      }
      references("ref");
      return new Promise((resolve, reject) => {
        pending = { op, body, shouldSend, reserveReply, resolve, reject };
        dispatch();
      });
    },
    kill: fail,
    ref: () => references("ref"),
    unref: () => {
      if (hello && launched && !pending && !unavailable()) references("unref");
    },
  };
}
