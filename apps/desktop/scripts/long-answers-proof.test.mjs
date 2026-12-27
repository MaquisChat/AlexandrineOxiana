// FR-1071, part 1: the proof that runs on GitHub's Mac machines (long-answers-proof.mjs, its window in
// ../macos/long-answers-proof.swift, its workflow .github/workflows/mac-long-answers.yml). The window
// itself needs a Mac; what is tested here is the stand-in service, the result lines and the workflow.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CASES, formatLines, infoPlist, pageScript, startStandIns } from "./long-answers-proof.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..");
const ORIGIN = "tauri://localhost";
// One of the stand-in's seconds lasts 10 ms here (1,000 ms on the Mac): the times divided by 100, so
// that a loaded test machine's late timer does not decide the outcome.
const UNIT = 10;

/**
 * A reader with the Mac's rule, on a raw socket: it gives up when `idle` units pass without one byte.
 * Resolves with { outcome: "answered" | "cut", units, head, body }.
 */
function ask(port, name, { idle = 60, method = "POST", headers = {} } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const chunks = [];
    const socket = connect(port, "127.0.0.1");
    let timer;
    const done = (outcome) => {
      clearTimeout(timer);
      socket.destroy();
      const raw = Buffer.concat(chunks).toString("utf8");
      const split = raw.indexOf("\r\n\r\n");
      resolve({ outcome, units: (Date.now() - started) / UNIT, head: split < 0 ? raw : raw.slice(0, split), body: split < 0 ? "" : raw.slice(split + 4) });
    };
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => done("cut"), idle * UNIT);
    };
    socket.on("connect", () => {
      const body = method === "POST" ? JSON.stringify({ probe: true }) : "";
      const lines = [`${method} /v1/proof/${name} HTTP/1.1`, `Host: 127.0.0.1:${port}`, "Connection: close", ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)];
      if (method === "POST") lines.push("Content-Type: application/json", `Content-Length: ${Buffer.byteLength(body)}`);
      socket.write(`${lines.join("\r\n")}\r\n\r\n${body}`);
      arm();
    });
    socket.on("data", (d) => {
      chunks.push(d);
      arm();
    });
    socket.on("end", () => done("answered"));
    socket.on("error", () => done("cut"));
  });
}

/** The payload of a chunked body: every chunk's bytes, joined. */
function unchunk(body) {
  let out = "";
  let rest = body;
  for (;;) {
    const nl = rest.indexOf("\r\n");
    if (nl < 0) return out;
    const size = Number.parseInt(rest.slice(0, nl), 16);
    if (!(size > 0)) return out;
    out += rest.slice(nl + 2, nl + 2 + size);
    rest = rest.slice(nl + 2 + size + 2);
  }
}

const POST_HEADERS = { Origin: ORIGIN, Authorization: "Bearer proof-dummy" };

describe("the stand-in service, read with the Mac's rule (no byte for 60: give up)", () => {
  let standIns;
  let results;
  const all = async () => {
    if (results) return results;
    standIns = await startStandIns({ unit: UNIT });
    const names = ["control", "a", "b", "c", "c2", "d"];
    const got = await Promise.all(names.map((n) => ask(standIns.ports[n], n, { headers: POST_HEADERS })));
    results = Object.fromEntries(names.map((n, i) => [n, got[i]]));
    return results;
  };
  after(async () => {
    await standIns?.close();
  });

  it("names the seven cases, each on a port of its own", async () => {
    await all();
    assert.deepEqual(CASES.map((c) => c.name), ["control", "a", "b", "c", "c2", "d", "e"]);
    const ports = CASES.map((c) => standIns.ports[c.name]);
    assert.equal(new Set(ports).size, 7, `seven different ports: ${ports}`);
    for (const p of ports) assert.ok(Number.isInteger(p) && p > 0);
  });

  it("control: silence, then the answer at 45, arrives", async () => {
    const r = (await all()).control;
    assert.equal(r.outcome, "answered");
    assert.ok(r.units >= 45 && r.units < 60, `at ${r.units}`);
    assert.match(r.head, /^HTTP\/1\.1 200 /);
    assert.match(r.head, /content-type: application\/json/i);
    assert.match(r.body, /\{"ok":true\}/);
  });

  it("a: silence until 90 is cut at 60, without one byte", async () => {
    const r = (await all()).a;
    assert.equal(r.outcome, "cut");
    assert.ok(r.units >= 60 && r.units < 90, `at ${r.units}`);
    assert.equal(r.head, "");
  });

  it("b: the head and one blank at 20, then silence until 150, is cut near 80", async () => {
    const r = (await all()).b;
    assert.equal(r.outcome, "cut");
    assert.ok(r.units >= 80 && r.units < 150, `at ${r.units}`);
    assert.match(r.head, /^HTTP\/1\.1 200 /);
    assert.match(r.head, /content-type: application\/x-ao-late\+json/i);
    assert.equal(unchunk(r.body), " ", "one blank and nothing more");
  });

  it("c: the same head and a blank every 20 carries the answer to 150, in the late form's exact headers", async () => {
    const r = (await all()).c;
    assert.equal(r.outcome, "answered");
    assert.ok(r.units >= 150, `at ${r.units}`);
    assert.match(r.head, /content-type: application\/x-ao-late\+json/i);
    assert.match(r.head, /cache-control: no-store/i);
    assert.match(r.head, /x-content-type-options: nosniff/i);
    const text = unchunk(r.body);
    assert.match(text, /^ {7}\{"status":200,"body":\{"ok":true\}\}$/, "seven blanks (20 to 140), then the answer");
    assert.deepEqual(JSON.parse(text), { status: 200, body: { ok: true } });
  });

  it("c2: as c, with 1,024 blanks a beat", async () => {
    const r = (await all()).c2;
    assert.equal(r.outcome, "answered");
    const text = unchunk(r.body);
    assert.equal(text.length - text.trimStart().length, 7 * 1024);
    assert.deepEqual(JSON.parse(text), { status: 200, body: { ok: true } });
  });

  it("d: a line stream with an empty line every 20 and one JSON line at 150 arrives", async () => {
    const r = (await all()).d;
    assert.equal(r.outcome, "answered");
    assert.ok(r.units >= 150, `at ${r.units}`);
    assert.match(r.head, /content-type: application\/x-ndjson/i);
    const lines = unchunk(r.body).split("\n");
    assert.deepEqual(lines.filter(Boolean), ['{"ok":true}']);
    assert.equal(lines.length, 9, "seven empty lines, the JSON line, and the end");
  });

  it("the stand-in saw the reader leave a and b before their answers, and not the others", async () => {
    await all();
    const seen = standIns.seen();
    assert.equal(seen.a.length, 1);
    assert.ok(seen.a[0].leftAt >= 55 && seen.a[0].leftAt < 90, JSON.stringify(seen.a));
    assert.ok(seen.b[0].leftAt >= 75 && seen.b[0].leftAt < 150, JSON.stringify(seen.b));
    for (const n of ["control", "c", "c2", "d"]) assert.equal(seen[n][0].leftAt, null, n);
  });
});

describe("the stand-in service, as the browser meets it", () => {
  let standIns;
  after(async () => {
    await standIns?.close();
  });
  const up = async () => (standIns ??= await startStandIns({ unit: 1 }));

  it("answers the preflight as the service does, for the app's own origin", async () => {
    const s = await up();
    const r = await ask(s.ports.c, "c", { method: "OPTIONS", headers: { Origin: ORIGIN, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type" } });
    assert.match(r.head, /^HTTP\/1\.1 204 /);
    assert.match(r.head, /access-control-allow-origin: tauri:\/\/localhost/i);
    assert.match(r.head, /vary: Origin/i);
    assert.match(r.head, /access-control-allow-methods: GET, POST, PUT, PATCH, DELETE/i);
    assert.match(r.head, /access-control-allow-headers: authorization, content-type/i);
    assert.match(r.head, /access-control-max-age: 600/i);
    assert.equal(s.counts().c, 0, "a preflight is not counted as the request");
  });

  it("the answer carries the allowed origin too, in the plain, the late and the stream form", async () => {
    const s = await up();
    for (const n of ["control", "c", "d"]) {
      const r = await ask(s.ports[n], n, { headers: POST_HEADERS, idle: 5000 });
      assert.equal(r.outcome, "answered", n);
      assert.match(r.head, /access-control-allow-origin: tauri:\/\/localhost/i, n);
      assert.match(r.head, /vary: Origin/i, n);
    }
  });

  it("refuses another origin, for the preflight and for the request, and does not name it as allowed", async () => {
    const s = await up();
    for (const method of ["OPTIONS", "POST"]) {
      const r = await ask(s.ports.a, "a", { method, headers: { Origin: "https://example.org" }, idle: 5000 });
      assert.match(r.head, /^HTTP\/1\.1 403 /, method);
      assert.doesNotMatch(r.head, /access-control-allow-origin/i, method);
    }
    assert.equal(s.counts().a, 0);
  });

  it("counts a second POST of the same case as 2", async () => {
    const s = await up();
    const before = s.counts().e;
    assert.equal(before, 0);
    await ask(s.ports.e, "e", { headers: POST_HEADERS, idle: 5000 });
    assert.equal(s.counts().e, 1);
    await ask(s.ports.e, "e", { headers: POST_HEADERS, idle: 5000 });
    assert.equal(s.counts().e, 2);
    assert.equal(s.counts().control, 1, "each case counts for itself");
  });
});

const PAGE = {
  done: true,
  results: {
    control: { outcome: "answered", seconds: 45.1, note: "200" },
    a: { outcome: "cut", seconds: 60.2, note: "TypeError: Load failed" },
    b: { outcome: "cut", seconds: 80.3, note: "TypeError: Load failed" },
    c: { outcome: "answered", seconds: 150.1, note: "200" },
    c2: { outcome: "answered", seconds: 150.2, note: "200" },
    d: { outcome: "answered", seconds: 150.3, note: "200" },
    e: { outcome: "answered", seconds: 90.1, note: "200" },
  },
};
const COUNTS = { control: 1, a: 1, b: 1, c: 1, c2: 1, d: 1, e: 1 };
const MACHINE = { macos: "15.7.2 (24G325)", webkit: "20621.3.11.10.2", image: "macos-15-arm64 20261215.0042" };
const without = (o, k) => Object.fromEntries(Object.entries(o).filter(([key]) => key !== k));

describe("formatLines", () => {
  it("writes the heading and one line a case, in the agreed form", () => {
    const { lines, errors } = formatLines({ ...MACHINE, page: PAGE, counts: { ...COUNTS, a: 2 } });
    assert.deepEqual(errors, []);
    assert.deepEqual(lines.slice(0, 8), [
      "late-answers: macOS 15.7.2 (24G325), WebKit 20621.3.11.10.2, image macos-15-arm64 20261215.0042",
      "late-answers: control answered after 45.1 s, asked 1 time(s)",
      "late-answers: a cut after 60.2 s, asked 2 time(s)",
      "late-answers: b cut after 80.3 s, asked 1 time(s)",
      "late-answers: c answered after 150.1 s, asked 1 time(s)",
      "late-answers: c2 answered after 150.2 s, asked 1 time(s)",
      "late-answers: d answered after 150.3 s, asked 1 time(s)",
      "late-answers: e answered after 90.1 s, asked 1 time(s)",
    ]);
    for (const l of lines) assert.match(l, /^late-answers: /);
  });

  it("an answered a is a result, not an error: the fault is then not on that machine", () => {
    const page = { done: true, results: { ...PAGE.results, a: { outcome: "answered", seconds: 90.1, note: "200" } } };
    const { lines, errors } = formatLines({ ...MACHINE, page, counts: COUNTS });
    assert.deepEqual(errors, []);
    assert.equal(lines[2], "late-answers: a answered after 90.1 s, asked 1 time(s)");
  });

  it("every case cut but the control is a result too", () => {
    const results = Object.fromEntries(Object.entries(PAGE.results).map(([k, v]) => [k, k === "control" ? v : { outcome: "cut", seconds: 60, note: "x" }]));
    assert.deepEqual(formatLines({ ...MACHINE, page: { done: true, results }, counts: COUNTS }).errors, []);
  });

  it("a missing case is an error, and its line says not measured", () => {
    const { lines, errors } = formatLines({ ...MACHINE, page: { done: false, results: without(PAGE.results, "c") }, counts: COUNTS });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /\bc\b/);
    assert.equal(lines[4], "late-answers: c not measured, asked 1 time(s)");
    assert.equal(lines[5], "late-answers: c2 answered after 150.2 s, asked 1 time(s)", "the others are still written");
  });

  it("a case with a word of its own or without a time is not measured", () => {
    for (const bad of [{ outcome: "maybe", seconds: 3, note: "" }, { outcome: "cut", seconds: "soon", note: "" }, { outcome: "cut", note: "" }, null, "cut"]) {
      const { lines, errors } = formatLines({ ...MACHINE, page: { done: true, results: { ...PAGE.results, d: bad } }, counts: COUNTS });
      assert.equal(errors.length, 1, JSON.stringify(bad));
      assert.equal(lines[6], "late-answers: d not measured, asked 1 time(s)");
    }
  });

  it("a failed control is an error: then nothing the others say can be used", () => {
    const page = { done: true, results: { ...PAGE.results, control: { outcome: "cut", seconds: 0.1, note: "TypeError: Load failed" } } };
    const { lines, errors } = formatLines({ ...MACHINE, page, counts: COUNTS });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /control/);
    assert.equal(lines[1], "late-answers: control cut after 0.1 s, asked 1 time(s)");
  });

  it("no message from the page, or an empty one, is an error for every case", () => {
    for (const page of [null, undefined, {}, { done: true }, { done: true, results: {} }, { results: null }]) {
      const { lines, errors } = formatLines({ ...MACHINE, page, counts: {} });
      assert.ok(errors.length >= 1, JSON.stringify(page));
      assert.match(errors[0], /no message/);
      assert.equal(lines.length, 8);
      assert.equal(lines[1], "late-answers: control not measured, asked 0 time(s)");
    }
  });

  it("adds what the page said of each case, and never holds a quotation mark", () => {
    const page = { done: true, results: { ...PAGE.results, a: { outcome: "cut", seconds: 60.2, note: 'TypeError: "Load failed"\nsecond `line`' } } };
    const { lines } = formatLines({ macos: '15 "x"', webkit: "1'2", image: "i\n2", page, counts: COUNTS, seen: { a: [{ leftAt: 60.1 }], b: [{ leftAt: 80.2 }, { leftAt: null }] } });
    assert.ok(lines.some((l) => /^late-answers: the page said: .*a TypeError: Load failed second line/.test(l)), lines.join("\n"));
    assert.ok(lines.some((l) => /^late-answers: the stand-in saw the page leave: a at 60\.1 s; b at 80\.2 s$/.test(l)), lines.join("\n"));
    for (const l of lines) {
      assert.doesNotMatch(l, /["'`\n\r]/);
    }
  });
});

describe("what the program hands to the window", () => {
  it("the page's script asks every case on its own port, as the app asks, and e with a limit of its own", () => {
    const ports = Object.fromEntries(CASES.map((c, i) => [c.name, 40000 + i]));
    const js = pageScript(ports);
    assert.match(js, /"c2":40004/);
    assert.match(js, /Authorization/);
    assert.match(js, /application\/json, application\/x-ao-late\+json/);
    assert.match(js, /new XMLHttpRequest\(\)/);
    assert.match(js, /\.timeout = 3600000\b/);
    assert.match(js, /webkit\.messageHandlers\.proof\.postMessage/);
    // It is served under the app's script-src 'self': it must be a script that parses, and it may ask nothing but 127.0.0.1.
    assert.doesNotThrow(() => new Function(js));
    const urls = js.match(/https?:\/\/[^/`"']+/g) ?? [];
    assert.ok(urls.length >= 1);
    for (const u of urls) assert.match(u, /^http:\/\/127\.0\.0\.1:/);
  });

  it("the page's script measures every case and reports done only when all seven have ended", async () => {
    const ports = Object.fromEntries(CASES.map((c, i) => [c.name, 40000 + i]));
    const posted = [];
    const asked = [];
    const fakeFetch = (url, init) => {
      asked.push({ url, init });
      const name = url.split("/").pop();
      if (name === "a" || name === "b") return Promise.reject(new TypeError("Load failed"));
      const text = name === "d" ? '\n\n{"ok":true}\n' : name === "control" ? '{"ok":true}' : '   {"status":200,"body":{"ok":true}}';
      return Promise.resolve({ status: 200, text: () => Promise.resolve(text) });
    };
    class FakeXhr {
      open(method, url) {
        asked.push({ url, init: { method, xhr: this } });
      }
      setRequestHeader() {}
      send() {
        queueMicrotask(() => {
          this.status = 200;
          this.responseText = '{"ok":true}';
          this.onload();
        });
      }
    }
    const window = { webkit: { messageHandlers: { proof: { postMessage: (m) => posted.push(JSON.parse(m)) } } } };
    new Function("window", "fetch", "XMLHttpRequest", "performance", "document", pageScript(ports))(window, fakeFetch, FakeXhr, performance, { getElementById: () => null });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(asked.length, 7);
    assert.equal(posted.length, 7, "one message as each case ends");
    assert.deepEqual(posted.map((p) => p.done), [false, false, false, false, false, false, true]);
    const last = posted.at(-1).results;
    assert.deepEqual(Object.keys(last).sort(), CASES.map((c) => c.name).sort());
    assert.deepEqual(Object.fromEntries(Object.entries(last).map(([k, v]) => [k, v.outcome])), { control: "answered", a: "cut", b: "cut", c: "answered", c2: "answered", d: "answered", e: "answered" });
    assert.equal(last.a.note, "TypeError: Load failed");
    assert.equal(typeof last.c.seconds, "number");
    const c = asked.find((q) => q.url.endsWith("/c"));
    assert.equal(c.url, "http://127.0.0.1:40003/v1/proof/c");
    assert.equal(c.init.method, "POST");
    assert.equal(c.init.headers.Accept, "application/json, application/x-ao-late+json");
    assert.equal(c.init.headers["Content-Type"], "application/json");
    assert.match(c.init.headers.Authorization, /^Bearer /);
    assert.equal(asked.find((q) => q.url.endsWith("/e")).init.xhr.timeout, 3600000);
    assert.deepEqual(formatLines({ ...MACHINE, page: posted.at(-1), counts: COUNTS }).errors, []);
  });

  it("the bundle's Info.plist allows plain requests to a numeric local address, under a name of its own", () => {
    const plist = infoPlist();
    assert.match(plist, /<key>NSAppTransportSecurity<\/key>\s*<dict>\s*<key>NSAllowsLocalNetworking<\/key>\s*<true\/>\s*<\/dict>/);
    assert.doesNotMatch(plist, /NSAllowsArbitraryLoads/);
    assert.match(plist, /<key>LSMinimumSystemVersion<\/key>\s*<string>15\.0<\/string>/);
    assert.match(plist, /<key>CFBundleExecutable<\/key>\s*<string>long-answers-proof<\/string>/);
    const id = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
    assert.ok(id, "an identifier");
    const app = JSON.parse(readFileSync(join(HERE, "..", "src-tauri", "tauri.conf.json"), "utf8")).identifier;
    assert.notEqual(id, app, "not the app's own identifier");
  });
});

describe("the window's program (macos/long-answers-proof.swift), as far as its text can be checked off a Mac", () => {
  const swift = () => readFileSync(join(HERE, "..", "macos", "long-answers-proof.swift"), "utf8");
  it("uses system frameworks only, serves the app's origin, and gives up by itself after 200 seconds", () => {
    const text = swift();
    const imports = [...text.matchAll(/^import (\w+)/gm)].map((m) => m[1]).sort();
    assert.deepEqual(imports, ["Cocoa", "WebKit"]);
    assert.match(text, /setURLSchemeHandler\(self, forURLScheme: "tauri"\)/);
    assert.match(text, /"tauri:\/\/localhost\/"/);
    assert.match(text, /Content-Security-Policy/);
    assert.match(text, /Bundle\(for: WKWebView\.self\)/);
    assert.match(text, /\.now\(\) \+ 200\b/);
    assert.doesNotMatch(text, /https?:\/\//, "it names no address of its own");
  });
  it("prints the lines the Node program reads", () => {
    const text = swift();
    for (const prefix of ["late-answers-webkit: ", "late-answers-page: ", "late-answers-window: "]) assert.ok(text.includes(prefix), prefix);
  });
});

describe("the workflow (.github/workflows/mac-long-answers.yml)", () => {
  const wf = () => readFileSync(join(REPO, ".github", "workflows", "mac-long-answers.yml"), "utf8");
  /** The lines of a top-level key's block, without comments and empty lines. */
  const block = (key) => {
    const lines = wf().split("\n");
    const start = lines.findIndex((l) => l === `${key}:` || l.startsWith(`${key}: `));
    assert.ok(start >= 0, `no top-level ${key}`);
    const end = lines.findIndex((l, i) => i > start && /^[A-Za-z]/.test(l));
    return lines.slice(start, end < 0 ? undefined : end).filter((l) => l.trim() && !/^\s*#/.test(l));
  };

  it("starts only on a push to the one branch: no tag, schedule, pull request or button", () => {
    assert.deepEqual(block("on"), ["on:", "  push:", "    branches:", '      - "wip/fr1071-mac-proof"']);
    assert.doesNotMatch(wf(), /^\s*(pull_request|pull_request_target|schedule|workflow_dispatch|workflow_call|workflow_run|tags|paths)\s*:/m);
  });

  it("reads only, holds no secret and no cache, and has a group of its own", () => {
    assert.deepEqual(block("permissions"), ["permissions:", "  contents: read"]);
    assert.equal((wf().match(/^\s*permissions:/gm) ?? []).length, 1, "no job widens it");
    const code = wf().split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
    assert.doesNotMatch(code, /secrets\./);
    assert.doesNotMatch(code, /GITHUB_TOKEN|github\.token/);
    assert.doesNotMatch(code, /actions\/cache|cache:/);
    const group = /^ {2}group: (\S+)/m.exec(block("concurrency").join("\n"))?.[1];
    assert.ok(group, "a concurrency group");
    const mac = readFileSync(join(REPO, ".github", "workflows", "desktop-macos.yml"), "utf8");
    const ci = readFileSync(join(REPO, ".github", "workflows", "ci.yml"), "utf8");
    assert.notEqual(group, "desktop-macos");
    assert.ok(!mac.includes(`group: ${group}`) && !ci.includes(`group: ${group}`), "not another workflow's group");
  });

  it("measures on macos-15 and macos-26, each to its end, with a time limit", () => {
    const jobs = block("jobs").join("\n");
    assert.match(jobs, /^ {8}runner: \[macos-15, macos-26\]$/m);
    assert.match(jobs, /^ {4}runs-on: \$\{\{ matrix\.runner \}\}$/m);
    assert.match(jobs, /^ {6}fail-fast: false$/m);
    assert.match(jobs, /^ {4}timeout-minutes: 10$/m);
    assert.equal((jobs.match(/^ {2}[\w-]+:$/gm) ?? []).length, 1, "one job");
    assert.doesNotMatch(jobs, /ubuntu|windows|self-hosted/);
  });

  it("uses one action only, the checkout pinned by the same full commit id as the Mac build, without keeping credentials", () => {
    const uses = [...wf().matchAll(/^\s*-?\s*uses: (\S+)/gm)].map((m) => m[1]);
    assert.equal(uses.length, 1);
    assert.match(uses[0], /^actions\/checkout@[0-9a-f]{40}$/);
    const mac = readFileSync(join(REPO, ".github", "workflows", "desktop-macos.yml"), "utf8");
    assert.ok(mac.includes(`uses: ${uses[0]} `), "the id the Mac build pins");
    assert.match(wf(), /uses: actions\/checkout@[0-9a-f]{40}[^\n]*\n(?: {8}[^\n]*\n)*? {10}persist-credentials: false$/m);
  });

  it("prints the machine, runs the program with the machine's own Node, and writes the lines to the summary unless cancelled", () => {
    const jobs = block("jobs").join("\n");
    assert.match(jobs, /sw_vers/);
    assert.match(jobs, /node --version/);
    assert.match(jobs, /run: node apps\/desktop\/scripts\/long-answers-proof\.mjs /);
    assert.match(jobs, /if: \$\{\{ !cancelled\(\) \}\}/);
    assert.match(jobs, /GITHUB_STEP_SUMMARY/);
    assert.doesNotMatch(jobs, /setup-node|pnpm|cargo|brew|npm /);
    assert.ok(existsSync(join(HERE, "long-answers-proof.mjs")));
  });
});

describe("what must not change, and what is not shipped", () => {
  it("the app's build copies neither new file", () => {
    for (const f of ["build-macos.mjs", "build-linux.mjs", "build-common.mjs", "build-sidecars.mjs", "launch-check.mjs"]) {
      assert.doesNotMatch(readFileSync(join(HERE, f), "utf8"), /long-answers-proof/, f);
    }
    for (const f of ["tauri.conf.json", "tauri.macos.conf.json"]) {
      assert.doesNotMatch(readFileSync(join(HERE, "..", "src-tauri", f), "utf8"), /long-answers|\bmacos\/|scripts\//, f);
    }
  });
  it("the package's test script runs this file", () => {
    const pkg = JSON.parse(readFileSync(join(HERE, "..", "package.json"), "utf8"));
    assert.match(pkg.scripts.test, /node --test [^&]*scripts\/long-answers-proof\.test\.mjs/);
  });
});
