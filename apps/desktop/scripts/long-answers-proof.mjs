// FR-1071, part 1: does the Mac's web view give up a request that receives no byte for 60 seconds,
// and does one byte every 20 seconds keep it alive? Nobody has seen either on a Mac; the repair
// (part 2) depends on both. This program measures it on the machine it runs on. It is started only by
// .github/workflows/mac-long-answers.yml, on GitHub's Mac machines; nothing of it is shipped.
//
//   node long-answers-proof.mjs [--dir <folder>] [--out <file>]
//
// It starts one stand-in service a case on 127.0.0.1 (eleven; one port a case: a web view opens only a few
// connections to one address, and a queued case would be measured wrongly), compiles
// ../macos/long-answers-proof.swift into a small .app folder of its own under --dir, signs it ad hoc
// and runs it. That window loads a page at the app's own origin, tauri://localhost, under the app's
// content-security policy; the page asks all cases at the same time, as the app asks (a POST
// with an Authorization header and a JSON body, so with a preflight), and reports what came of each.
//
// The first run (macOS 15.8.3) cut the silent fetch (a) at 61 s and answered the silent
// XMLHttpRequest (e) at 90 s; macOS 26 cut nothing. The cases e2, e3, e4 and a2 ask whether that
// holds: XMLHttpRequest over 150 and 280 silent seconds, XMLHttpRequest read as JSON and with no
// limit of its own, and a fetch that carries a signal nobody fires.
//
// The lines it prints start `late-answers:`. It exits 0 when every case was measured, also when the
// fault is not there; 1 only when nothing usable was measured (no program, no message, a missing
// case, a failed control). It kills the window and removes its folder at the end, also after an
// error. It makes no request itself, and the page asks only 127.0.0.1.
//
// What the result means: the window links the same system web view as the app built on that machine,
// but it is a bare window and not the app. The result is "the engine does this".
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SWIFT = join(HERE, "..", "macos", "long-answers-proof.swift");
const TAURI_CONF = join(HERE, "..", "src-tauri", "tauri.conf.json");
const PROGRAM = "long-answers-proof";

/** The origins the library service takes for the desktop shell (apps/library-service/src/auth.ts, SHELL_ORIGINS). */
const SHELL_ORIGINS = new Set(["tauri://localhost", "http://tauri.localhost"]);

const LATE_TYPE = "application/x-ao-late+json";
const LATE_ANSWER = JSON.stringify({ status: 200, body: { ok: true } });
const PLAIN_ANSWER = JSON.stringify({ ok: true });

/**
 * The cases. Times are in the stand-in's seconds. `form`: plain (silence, then a whole answer), late
 * (the head and the first beat together, then the answer in part 2's late form) or lines (the head at
 * once, as part 2's stream repair sends it, then empty lines and one JSON line). `beats`: when a sign
 * of life is sent; `beat`: its bytes. `ask`: how the page asks: fetch, late and lines by fetch, read in
 * that form; fetch-signal by fetch with keepalive false and a signal that is never fired; xhr by
 * XMLHttpRequest, read as text, with a limit of an hour; xhr-json by XMLHttpRequest with responseType
 * json and timeout 0 (no limit), as a JSON answer would be read. Every way is a POST with an
 * Authorization header and a JSON body, so every case has a preflight.
 */
const every20 = [20, 40, 60, 80, 100, 120, 140];
export const CASES = [
  { name: "control", form: "plain", beats: [], answerAt: 45, ask: "fetch" },
  { name: "a", form: "plain", beats: [], answerAt: 90, ask: "fetch" },
  { name: "b", form: "late", beats: [20], beat: " ", answerAt: 150, ask: "late" },
  { name: "c", form: "late", beats: every20, beat: " ", answerAt: 150, ask: "late" },
  { name: "c2", form: "late", beats: every20, beat: " ".repeat(1024), answerAt: 150, ask: "late" },
  { name: "d", form: "lines", beats: every20, beat: "\n", answerAt: 150, ask: "lines" },
  { name: "e", form: "plain", beats: [], answerAt: 90, ask: "xhr" },
  { name: "e2", form: "plain", beats: [], answerAt: 150, ask: "xhr" },
  { name: "e3", form: "plain", beats: [], answerAt: 280, ask: "xhr" },
  { name: "e4", form: "plain", beats: [], answerAt: 150, ask: "xhr-json" },
  { name: "a2", form: "plain", beats: [], answerAt: 150, ask: "fetch-signal" },
];

/** The latest answer of all cases, in the stand-in's seconds: the window's limits follow it. */
export const LONGEST_S = Math.max(...CASES.map((c) => c.answerAt));

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

/**
 * Starts one stand-in service a case on 127.0.0.1, each on a free port. `unit` is the length of one
 * of the stand-in's seconds in ms (1000 on the Mac; the tests make it shorter). Returns the ports,
 * `counts()` (how often each case's POST arrived), `seen()` (for each POST, the second at which the
 * asker left before the answer was complete, or null) and `close()`.
 */
export async function startStandIns({ unit = 1000 } = {}) {
  const servers = [];
  const timers = new Set();
  const ports = {};
  const counts = {};
  const seen = {};
  const later = (at, fn) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, at * unit);
    timers.add(t);
    return t;
  };
  for (const c of CASES) {
    counts[c.name] = 0;
    seen[c.name] = [];
    const server = createServer((req, res) => {
      req.resume();
      // The origin, as apps/library-service/src/server.ts judges it for the shell; the preflight as it answers one.
      const origin = req.headers.origin;
      const cors = {};
      if (origin !== undefined) {
        if (!SHELL_ORIGINS.has(origin)) {
          res.writeHead(403, { "content-type": "application/json" });
          return res.end(JSON.stringify({ error: { code: "FORBIDDEN" } }));
        }
        cors["Access-Control-Allow-Origin"] = origin;
        cors.Vary = "Origin";
        if (req.method === "OPTIONS") {
          res.writeHead(204, { ...cors, "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE", "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Max-Age": "600" });
          return res.end();
        }
      }
      if (req.method !== "POST") {
        res.writeHead(405, cors);
        return res.end();
      }
      counts[c.name] += 1;
      const started = Date.now();
      const record = { leftAt: null };
      seen[c.name].push(record);
      const mine = [];
      res.on("close", () => {
        for (const t of mine) {
          clearTimeout(t);
          timers.delete(t);
        }
        if (!res.writableFinished) record.leftAt = Math.round(((Date.now() - started) / unit) * 10) / 10;
      });
      if (c.form === "plain") {
        mine.push(
          later(c.answerAt, () => {
            res.writeHead(200, { ...cors, "content-type": "application/json" });
            res.end(PLAIN_ANSWER);
          }),
        );
        return;
      }
      const head = c.form === "late" ? { ...cors, "content-type": LATE_TYPE, "cache-control": "no-store", "x-content-type-options": "nosniff" } : { ...cors, "content-type": "application/x-ndjson", "cache-control": "no-store" };
      if (c.form === "lines") {
        res.writeHead(200, head);
        res.flushHeaders();
      }
      for (const at of c.beats) {
        mine.push(
          later(at, () => {
            if (!res.headersSent) res.writeHead(200, head);
            res.write(c.beat);
          }),
        );
      }
      mine.push(
        later(c.answerAt, () => {
          if (!res.headersSent) res.writeHead(200, head);
          res.end(c.form === "late" ? LATE_ANSWER : `${PLAIN_ANSWER}\n`);
        }),
      );
    });
    servers.push(server);
    ports[c.name] = await listen(server);
  }
  return {
    ports,
    counts: () => ({ ...counts }),
    seen: () => JSON.parse(JSON.stringify(seen)),
    close: async () => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
      await Promise.all(
        servers.map(
          (s) =>
            new Promise((resolve) => {
              s.close(() => resolve());
              s.closeAllConnections();
            }),
        ),
      );
    },
  };
}

/** The script of the window's page (served as /proof.js, under script-src 'self'). */
export function pageScript(ports) {
  return `"use strict";
const PORTS = ${JSON.stringify(ports)};
const ASK = ${JSON.stringify(Object.fromEntries(CASES.map((c) => [c.name, c.ask])))};
const NAMES = Object.keys(ASK);
const started = performance.now();
const results = {};
function settle(name, outcome, note) {
  if (results[name]) return;
  results[name] = { outcome: outcome, seconds: Math.round((performance.now() - started) / 100) / 10, note: String(note) };
  const done = Object.keys(results).length === NAMES.length;
  const line = document.getElementById("state");
  if (line) line.textContent = Object.keys(results).length + " of " + NAMES.length;
  window.webkit.messageHandlers.proof.postMessage(JSON.stringify({ done: done, results: results }));
}
const why = (e) => (e && e.name ? e.name : "Error") + ": " + (e && e.message ? e.message : String(e));
const address = (name) => "http://127.0.0.1:" + PORTS[name] + "/v1/proof/" + name;
const body = JSON.stringify({ probe: true });
const READ = {
  fetch: (text) => JSON.parse(text).ok === true,
  late: (text) => {
    const o = JSON.parse(text);
    return o.status === 200 && o.body.ok === true;
  },
  lines: (text) => {
    const lines = text.split("\\n").filter((l) => l !== "");
    return lines.length === 1 && JSON.parse(lines[0]).ok === true;
  },
};
READ["fetch-signal"] = READ.fetch;
// The signals' owners, held to the end: nobody fires one.
const NEVER = [];
function viaFetch(name) {
  const headers = { Authorization: "Bearer proof-dummy", "Content-Type": "application/json" };
  if (ASK[name] === "late") headers.Accept = "application/json, application/x-ao-late+json";
  const init = { method: "POST", headers: headers, body: body };
  if (ASK[name] === "fetch-signal") {
    const never = new AbortController();
    NEVER.push(never);
    init.keepalive = false;
    init.signal = never.signal;
  }
  fetch(address(name), init)
    .then((res) =>
      res.text().then((text) => {
        if (!READ[ASK[name]](text)) throw new Error("another answer than the stand-in sends");
        return res.status;
      }),
    )
    .then(
      (status) => settle(name, "answered", status),
      (e) => settle(name, "cut", why(e)),
    );
}
function viaXhr(name) {
  const xhr = new XMLHttpRequest();
  xhr.open("POST", address(name));
  const json = ASK[name] === "xhr-json";
  if (json) {
    xhr.responseType = "json";
    xhr.timeout = 0;
  } else {
    xhr.timeout = 3600000;
  }
  xhr.setRequestHeader("Authorization", "Bearer proof-dummy");
  xhr.setRequestHeader("Content-Type", "application/json");
  xhr.onload = () => {
    let ok = false;
    try {
      ok = xhr.status === 200 && (json ? xhr.response !== null && xhr.response.ok === true : READ.fetch(xhr.responseText));
    } catch (e) {}
    settle(name, ok ? "answered" : "cut", ok ? xhr.status : "another answer than the stand-in sends");
  };
  xhr.onerror = () => settle(name, "cut", "XMLHttpRequest: error");
  xhr.ontimeout = () => settle(name, "cut", "XMLHttpRequest: timeout");
  xhr.onabort = () => settle(name, "cut", "XMLHttpRequest: abort");
  xhr.send(body);
}
for (const name of NAMES) {
  try {
    if (ASK[name] === "xhr" || ASK[name] === "xhr-json") viaXhr(name);
    else viaFetch(name);
  } catch (e) {
    settle(name, "cut", why(e));
  }
}
`;
}

const PAGE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>long answers</title></head>
<body><p id="state">0</p><script src="/proof.js"></script></body>
</html>
`;

/** The Info.plist of the small bundle. NSAllowsLocalNetworking as in the app's own (src-tauri/Info.plist): without it macOS refuses plain requests to a numeric address. */
export function infoPlist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>${PROGRAM}</string>
  <key>CFBundleIdentifier</key>
  <string>org.alexandrine-oxiana.long-answers-proof</string>
  <key>CFBundleName</key>
  <string>LongAnswersProof</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>CFBundleShortVersionString</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>15.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
`;
}

/** One plain line: no line break and no quotation mark of any kind (the lines go into a run's summary and into the records). */
const plain = (s) =>
  String(s)
    .replace(/["'`]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const measured = (r) => r !== null && typeof r === "object" && (r.outcome === "answered" || r.outcome === "cut") && typeof r.seconds === "number" && Number.isFinite(r.seconds);

/**
 * The lines for the run's summary, and what makes the run unusable. `page` is the page's last
 * message ({ done, results }), `counts` and `seen` are the stand-in's.
 * Returns { lines, errors }: a cut or an answered case is a result; no message, a case that was not
 * measured and a control that did not answer are errors.
 */
export function formatLines({ macos, webkit, image, page, counts = {}, seen = {} }) {
  const results = page !== null && typeof page === "object" && page.results !== null && typeof page.results === "object" ? page.results : {};
  const errors = [];
  if (!CASES.some((c) => measured(results[c.name]))) errors.push("no message with a measurement came from the page");
  const lines = [`late-answers: macOS ${macos ?? "unknown"}, WebKit ${webkit ?? "unknown"}, image ${image ?? "unknown"}`];
  const said = [];
  for (const c of CASES) {
    const r = results[c.name];
    const asked = `asked ${Number.isInteger(counts[c.name]) ? counts[c.name] : 0} time(s)`;
    if (!measured(r)) {
      if (errors.length === 0 || !/^no message/.test(errors[0])) errors.push(`case ${c.name} was not measured`);
      lines.push(`late-answers: ${c.name} not measured, ${asked}`);
      continue;
    }
    lines.push(`late-answers: ${c.name} ${r.outcome} after ${r.seconds} s, ${asked}`);
    if (r.note !== undefined && r.note !== "") said.push(`${c.name} ${r.note}`);
  }
  if (measured(results.control) && results.control.outcome !== "answered") errors.push("the control did not answer: the window could not reach the stand-in at all");
  if (said.length > 0) lines.push(`late-answers: the page said: ${said.join("; ")}`);
  const left = [];
  for (const c of CASES) {
    for (const s of Array.isArray(seen[c.name]) ? seen[c.name] : []) {
      if (s !== null && typeof s === "object" && typeof s.leftAt === "number") left.push(`${c.name} at ${s.leftAt} s`);
    }
  }
  if (left.length > 0) lines.push(`late-answers: the stand-in saw the page leave: ${left.join("; ")}`);
  return { lines: lines.map(plain), errors };
}

export function parseArgs(argv) {
  const o = { dir: tmpdir(), out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dir") o.dir = argv[++i];
    else if (a === "--out") o.out = argv[++i];
    else throw new Error(`unknown option ${a}`);
  }
  if (!o.dir) throw new Error("--dir needs a folder");
  return o;
}

/**
 * The time limits. The workflow gives the step 10 minutes: two slow tools (swiftc, codesign) and the
 * window's whole time must fit into it, or the step is killed before a line is written. The longest
 * case answers at 280 seconds; the window gives up by itself after 330 seconds (WINDOW_GIVES_UP_S,
 * the same number as in the Swift program); the limit here is for a window that hangs.
 */
export const TOOL_LIMIT_MS = 100000;
export const WINDOW_GIVES_UP_S = 330;
export const WINDOW_LIMIT_MS = 360000;

function tool(name, args) {
  const r = spawnSync(name, args, { encoding: "utf8", timeout: TOOL_LIMIT_MS });
  if (r.error) throw new Error(`${name} could not be started: ${r.error.code ?? r.error.message}`);
  if (r.status !== 0) throw new Error(`${name} ended with ${r.status ?? r.signal}: ${(r.stderr || r.stdout || "").trim().slice(-2000)}`);
  return (r.stdout ?? "").trim();
}

const quiet = (fn) => {
  try {
    return fn();
  } catch {
    return null;
  }
};

/** Runs the window until it ends by itself (it gives up after 330 seconds) or until `limitMs`; returns what it printed. */
function runWindow(program, env, limitMs, hold) {
  return new Promise((resolve) => {
    const child = spawn(program, [], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    hold.child = child;
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), limitMs);
    const end = (how) => {
      clearTimeout(timer);
      resolve({ out, err, how });
    };
    child.once("error", (e) => end(`not started (${e.code ?? e.message})`));
    child.once("close", (code, signal) => end(signal ? `signal ${signal}` : `exit ${code}`));
  });
}

async function measure(opts, hold) {
  if (process.platform !== "darwin") throw new Error("this measurement needs a Mac");
  const macos = `${quiet(() => tool("sw_vers", ["-productVersion"])) ?? "unknown"} (${quiet(() => tool("sw_vers", ["-buildVersion"])) ?? "unknown"})`;
  const image = `${process.env.ImageOS ?? "unknown"} ${process.env.ImageVersion ?? ""}`.trim();
  hold.standIns = await startStandIns({ unit: 1000 });
  hold.root = mkdtempSync(join(opts.dir, "ao-long-answers-"));
  const contents = join(hold.root, "LongAnswersProof.app", "Contents");
  const page = join(hold.root, "page");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(page);
  writeFileSync(join(contents, "Info.plist"), infoPlist());
  writeFileSync(join(page, "index.html"), PAGE_HTML);
  writeFileSync(join(page, "proof.js"), pageScript(hold.standIns.ports));
  // The program must lie inside the bundle and be started from there, or its Info.plist is not read.
  const program = join(contents, "MacOS", PROGRAM);
  tool("swiftc", ["-swift-version", "5", "-target", "arm64-apple-macos15.0", "-o", program, SWIFT]);
  tool("codesign", ["--force", "--sign", "-", join(hold.root, "LongAnswersProof.app")]);
  const csp = JSON.parse(readFileSync(TAURI_CONF, "utf8")).app.security.csp;
  const ran = await runWindow(program, { AO_PROOF_PAGE: page, AO_PROOF_CSP: csp }, WINDOW_LIMIT_MS, hold);
  const printed = ran.out.split("\n");
  const last = (prefix) => printed.filter((l) => l.startsWith(prefix)).at(-1)?.slice(prefix.length);
  let message = null;
  try {
    message = JSON.parse(last("late-answers-page: ") ?? "null");
  } catch {}
  const { lines, errors } = formatLines({ macos, webkit: last("late-answers-webkit: "), image, page: message, counts: hold.standIns.counts(), seen: hold.standIns.seen() });
  const window = printed.filter((l) => l.startsWith("late-answers-window: ")).map((l) => l.slice("late-answers-window: ".length));
  if (window.length > 0 || errors.length > 0) lines.push(plain(`late-answers: the window: ${[ran.how, ...window, ran.err.trim().slice(-600)].filter(Boolean).join("; ")}`));
  return { lines, errors };
}

/**
 * The whole run: measures, cleans up (also after an error), prints the lines and returns the exit
 * code, 0 when the measurement is usable and 1 when it is not. `measure` and `print` can be replaced,
 * so that the exit code and the cleanup can be tested off a Mac.
 */
export async function run(argv, { measure: measureWith = measure, print = (l) => console.log(l) } = {}) {
  const opts = parseArgs(argv);
  const hold = { child: null, standIns: null, root: null };
  let lines = [];
  let errors = [];
  try {
    ({ lines, errors } = await measureWith(opts, hold));
  } catch (e) {
    errors = [e?.message ?? String(e)];
  } finally {
    quiet(() => hold.child?.kill("SIGKILL"));
    await hold.standIns?.close().catch(() => {});
    if (hold.root) quiet(() => rmSync(hold.root, { recursive: true, force: true }));
  }
  for (const e of errors) lines.push(plain(`late-answers: NOT USABLE: ${e}`));
  for (const l of lines) print(l);
  if (opts.out) {
    try {
      writeFileSync(opts.out, `${lines.join("\n")}\n`);
    } catch (e) {
      console.error(`could not write ${opts.out}: ${e?.code ?? e}`);
    }
  }
  return errors.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`long-answers-proof: ${e?.message ?? e}`);
      process.exit(1);
    },
  );
}
