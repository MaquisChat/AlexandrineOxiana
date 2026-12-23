// One process per warm imported style or one-shot HTML cleanup. A capped Worker runs the job,
// leaving this thread available to watch the parent and service both pipes.
import { isAbsolute } from "node:path";
import { Worker } from "node:worker_threads";
import { INPUT_LIMIT, outputBody, readFrames, stripOutputBody, writeFrame } from "./helper-frames.mjs";
import { validatePrepare, validateReceivedRender } from "./citation/sandbox-schema.mjs";

const stop = () => process.exit(1);
process.on("uncaughtException", stop);
process.on("unhandledRejection", stop);
process.stdin.on("error", stop).on("end", stop).on("close", stop);
process.stdout.on("error", stop).on("close", stop);

const [kind, workerPath, heap, citeprocFrom] = process.argv.slice(2);
const heapMb = Number(heap);
const parent = process.env.AO_HELPER_PARENT;
function checkParent() {
  if (parent !== String(process.ppid)) stop();
}
checkParent();
if (process.platform !== "win32") setInterval(checkParent, 1000);
if (kind === "cite") {
  if (process.argv.length !== 6 || !isAbsolute(citeprocFrom)) stop();
} else if (kind !== "strip" || process.argv.length !== 5) stop();
if (!isAbsolute(workerPath)) stop();
if (!Number.isFinite(heapMb) || heapMb < 16 || heapMb > Number.MAX_SAFE_INTEGER || String(heapMb) !== heap) stop();

let worker;
let id = 0;
let busy = true;
let closing = false;
let workerError;
let pending;
let styleBytes = 0;
let prepareBytes = 0;
const prepared = new Set();

// At most one answer and a following terminal event. An exit after a message
// cannot erase the answer even if its last chunk is still waiting for drain.
let writing = Promise.resolve();
function reply(op, body) {
  const current = id;
  writing = writing
    .then(() => writeFrame(process.stdout, kind, current, op, body))
    .then(() => { busy = false; }, stop);
}
function end(op) {
  if (closing) return;
  closing = true;
  reply(op);
  void writing.then(stop);
}
const failed = () => end("end-host");

function beginHeader() {
  // A request begun while busy cannot become valid by delaying its newline.
  if (closing || workerError || busy || (kind === "strip" && id !== 0)) throw new Error();
}

function accept(next, op, n) {
  if (closing || workerError || busy || next !== id + 1) return false;
  if (kind === "strip") {
    if (op !== "clean" || next !== 1) return false;
  } else if (!worker) {
    if (op !== "style") return false;
    styleBytes = n;
  } else {
    if (op !== "prepare" && op !== "render") return false;
    // A warm render may skip prepare. The service also checks the caller's
    // entire input, including the locale data skipped on that call.
    if (op === "prepare") prepareBytes = n;
    if (styleBytes + prepareBytes + (op === "render" ? n : 0) > INPUT_LIMIT) return false;
    if (op === "render") prepareBytes = 0;
  }
  busy = true;
  id = next;
  return true;
}

// Only these SnapshotRefused reasons can become specific refusals. Never
// forward a diagnostic (or a worker-supplied operation) through the pipe.
const refusals = new Map([
  ["too deeply nested", "depth"],
  ["too many elements", "elements"],
  ["too many attributes", "attributes"],
  ["too many attribute bytes", "attribute-bytes"],
  ["its markup does not settle", "unsettled"],
]);

function stripAnswer(message) {
  const count = Object.keys(message).length;
  if (message.ok === true && count === 2) {
    reply("html", stripOutputBody(message.html));
  } else if (message.ok === false && count === 3 && Object.hasOwn(message, "reason")) {
    if (message.refused === false && message.reason === undefined) return reply("failed");
    const op = refusals.get(message.reason);
    if (message.refused === true && op) return reply(op);
    failed();
  } else failed();
}

function answer(message) {
  if (closing) return;
  try {
    if (!pending || !message || Object.getPrototypeOf(message) !== Object.prototype) return failed();
    const { type, lang } = pending;
    pending = undefined;
    if (kind === "strip") return stripAnswer(message);
    if (message.id !== id) return failed();
    const keys = Object.keys(message);
    if (message.op === "out" && type === "render" && keys.length === 3) {
      reply("out", outputBody(message.out));
    } else if (message.op === "prepared" && type === "prepare" && keys.length === 2) {
      prepared.add(lang);
      reply("prepared");
    } else if (message.op === "refused" && keys.length === 2) {
      end("refused");
    } else failed();
  } catch {
    failed();
  }
}

function request({ op, body }) {
  if (closing || workerError) return;
  if (op === "style" || op === "clean") {
    if (op === "clean") pending = { type: op };
    worker = new Worker(workerPath, {
      workerData: op === "clean" ? { html: body } : { styleXml: body, citeprocFrom },
      resourceLimits: {
        maxOldGenerationSizeMb: heapMb,
        maxYoungGenerationSizeMb: Math.min(32, Math.max(1, Math.floor(heapMb / 4))),
        stackSizeMb: 4,
      },
      stdout: true,
      stderr: true,
    });
    worker.stdout.on("error", failed).resume();
    worker.stderr.on("error", failed).resume();
    worker.on("message", answer);
    worker.on("messageerror", failed);
    // An error can overtake an already posted message. Stop taking requests
    // now, but Node delivers all posted messages before the Worker's exit.
    worker.on("error", (e) => {
      workerError ??= e?.code === "ERR_WORKER_OUT_OF_MEMORY" ? "end-memory" : "end-error";
    });
    worker.on("exit", () => end(workerError ?? "end-exit"));
    if (op === "style") reply("ready");
    return;
  }

  const data = JSON.parse(body);
  if (op === "prepare") validatePrepare(data);
  else validateReceivedRender(data);
  // The sender uses JSON.stringify's field order and escaping. Parsing alone
  // would silently discard duplicate keys, including nested or escaped names.
  if (JSON.stringify(data) !== body) throw new Error();
  if (prepared.has(data.lang) !== (op === "render")) throw new Error();
  pending = { type: op, lang: data.lang };
  worker.postMessage({ id, type: op, ...data });
}

void readFrames(process.stdin, kind, accept, request, beginHeader).then(stop, () => {
  // Rejecting further input must not interrupt the pending answer or replace the worker error.
  if (!workerError) failed();
});
reply("hello");
