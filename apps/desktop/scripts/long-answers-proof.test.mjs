// FR-1071, part 1: the proof that runs on GitHub's Mac machines (long-answers-proof.mjs, its window in
// ../macos/long-answers-proof.swift, its workflow .github/workflows/mac-long-answers.yml). The window
// itself needs a Mac; what is tested here is the stand-in service, the result lines, the workflow, the
// exit code and the cleanup (with a stand-in for the measurement), and the text of the Mac path.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CASES, formatLines, infoPlist, LONGEST_S, pageScript, run, startStandIns, TOOL_LIMIT_MS, WINDOW_GIVES_UP_S, WINDOW_LIMIT_MS } from "./long-answers-proof.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..");
const ORIGIN = "tauri://localhost";
// One of the stand-in's seconds lasts 10 ms here (1,000 ms on the Mac): the times divided by 100, so
// that a loaded test machine's late timer does not decide the outcome.
const UNIT = 10;

/**
 * A reader with the Mac's rule, on a raw socket: it gives up when `idle` units pass without one byte.
 * Resolves with { outcome: "answered" | "cut", units, firstAt, head, body }; firstAt is when the first
 * byte came, or null.
 */
function ask(port, name, { idle = 60, method = "POST", headers = {} } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const chunks = [];
    let firstAt = null;
    const socket = connect(port, "127.0.0.1");
    let timer;
    const done = (outcome) => {
      clearTimeout(timer);
      socket.destroy();
      const raw = Buffer.concat(chunks).toString("utf8");
      const split = raw.indexOf("\r\n\r\n");
      resolve({ outcome, units: (Date.now() - started) / UNIT, firstAt, head: split < 0 ? raw : raw.slice(0, split), body: split < 0 ? "" : raw.slice(split + 4) });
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
      firstAt ??= (Date.now() - started) / UNIT;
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
    const names = CASES.map((c) => c.name);
    const got = await Promise.all(names.map((n) => ask(standIns.ports[n], n, { headers: POST_HEADERS })));
    results = Object.fromEntries(names.map((n, i) => [n, got[i]]));
    return results;
  };
  after(async () => {
    await standIns?.close();
  });

  it("names the eleven cases, each on a port of its own, and the first seven as they were", async () => {
    await all();
    assert.deepEqual(CASES.map((c) => c.name), ["control", "a", "b", "c", "c2", "d", "e", "e2", "e3", "e4", "a2"]);
    const every20 = [20, 40, 60, 80, 100, 120, 140];
    assert.deepEqual(CASES.slice(0, 7), [
      { name: "control", form: "plain", beats: [], answerAt: 45, ask: "fetch" },
      { name: "a", form: "plain", beats: [], answerAt: 90, ask: "fetch" },
      { name: "b", form: "late", beats: [20], beat: " ", answerAt: 150, ask: "late" },
      { name: "c", form: "late", beats: every20, beat: " ", answerAt: 150, ask: "late" },
      { name: "c2", form: "late", beats: every20, beat: " ".repeat(1024), answerAt: 150, ask: "late" },
      { name: "d", form: "lines", beats: every20, beat: "\n", answerAt: 150, ask: "lines" },
      { name: "e", form: "plain", beats: [], answerAt: 90, ask: "xhr" },
    ]);
    const ports = CASES.map((c) => standIns.ports[c.name]);
    assert.equal(new Set(ports).size, 11, `eleven different ports: ${ports}`);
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

  it("d sends its head at once, as the stream repair does; b and c send theirs with the first beat at 20", async () => {
    const r = await all();
    assert.ok(r.d.firstAt !== null && r.d.firstAt < 15, `d at ${r.d.firstAt}`);
    for (const n of ["b", "c", "c2"]) assert.ok(r[n].firstAt >= 20 && r[n].firstAt < 40, `${n} at ${r[n].firstAt}`);
    assert.equal(r.a.firstAt, null);
  });

  it("e: the same silence until 90 as a, so that only the page's way of asking differs; this reader cuts it at 60", async () => {
    const r = (await all()).e;
    assert.equal(r.outcome, "cut");
    assert.ok(r.units >= 60 && r.units < 90, `at ${r.units}`);
    assert.equal(r.head, "");
    const { name: _a, ask: askA, ...a } = CASES.find((c) => c.name === "a");
    const { name: _e, ask: askE, ...e } = CASES.find((c) => c.name === "e");
    assert.deepEqual(e, a, "the stand-in treats e exactly as a");
    assert.ok(e.answerAt > 60);
    assert.deepEqual([askA, askE], ["fetch", "xhr"]);
  });

  it("e2, e3, e4 and a2: silence and a whole plain answer, at 150, 280, 150 and 150; only the page's way of asking differs", async () => {
    const r = await all();
    const of = (n) => CASES.find((c) => c.name === n);
    assert.deepEqual(of("e2"), { name: "e2", form: "plain", beats: [], answerAt: 150, ask: "xhr" });
    assert.deepEqual(of("e3"), { name: "e3", form: "plain", beats: [], answerAt: 280, ask: "xhr" });
    assert.deepEqual(of("e4"), { name: "e4", form: "plain", beats: [], answerAt: 150, ask: "xhr-json" });
    assert.deepEqual(of("a2"), { name: "a2", form: "plain", beats: [], answerAt: 150, ask: "fetch-signal" });
    assert.equal(LONGEST_S, 280);
    for (const n of ["e2", "e3", "e4", "a2"]) {
      assert.equal(r[n].outcome, "cut", n);
      assert.ok(r[n].units >= 60 && r[n].units < 150, `${n} at ${r[n].units}`);
      assert.equal(r[n].head, "", `${n}: not one byte before the answer`);
    }
  });

  it("a patient reader gets e3's whole answer at 280, and not before", async () => {
    const s = await startStandIns({ unit: UNIT });
    try {
      const r = await ask(s.ports.e3, "e3", { headers: POST_HEADERS, idle: 100000 });
      assert.equal(r.outcome, "answered");
      assert.ok(r.units >= 280 && r.units < 400, `at ${r.units}`);
      assert.ok(r.firstAt >= 280, `first byte at ${r.firstAt}`);
      assert.match(r.head, /content-type: application\/json/i);
      assert.match(r.body, /\{"ok":true\}/);
      assert.equal(s.seen().e3[0].leftAt, null);
    } finally {
      await s.close();
    }
  });

  it("the stand-in saw the reader leave the silent cases and b before their answers, and not the others", async () => {
    await all();
    const seen = standIns.seen();
    assert.equal(seen.a.length, 1);
    assert.ok(seen.a[0].leftAt >= 55 && seen.a[0].leftAt < 90, JSON.stringify(seen.a));
    assert.ok(seen.e[0].leftAt >= 55 && seen.e[0].leftAt < 90, JSON.stringify(seen.e));
    assert.ok(seen.b[0].leftAt >= 75 && seen.b[0].leftAt < 150, JSON.stringify(seen.b));
    for (const n of ["e2", "e3", "e4", "a2"]) assert.ok(seen[n][0].leftAt >= 55 && seen[n][0].leftAt < 150, `${n} ${JSON.stringify(seen[n])}`);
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
    e2: { outcome: "answered", seconds: 150.4, note: "200" },
    e3: { outcome: "answered", seconds: 280.1, note: "200" },
    e4: { outcome: "answered", seconds: 150.5, note: "200" },
    a2: { outcome: "cut", seconds: 60.3, note: "TypeError: Load failed" },
  },
};
const COUNTS = { control: 1, a: 1, b: 1, c: 1, c2: 1, d: 1, e: 1, e2: 1, e3: 1, e4: 1, a2: 1 };
const MACHINE = { macos: "15.7.2 (24G325)", webkit: "20621.3.11.10.2", image: "macos-15-arm64 20261215.0042" };
const without = (o, k) => Object.fromEntries(Object.entries(o).filter(([key]) => key !== k));

describe("formatLines", () => {
  it("writes the heading and one line a case, in the agreed form", () => {
    const { lines, errors } = formatLines({ ...MACHINE, page: PAGE, counts: { ...COUNTS, a: 2 } });
    assert.deepEqual(errors, []);
    assert.deepEqual(lines.slice(0, 12), [
      "late-answers: macOS 15.7.2 (24G325), WebKit 20621.3.11.10.2, image macos-15-arm64 20261215.0042",
      "late-answers: control answered after 45.1 s, asked 1 time(s)",
      "late-answers: a cut after 60.2 s, asked 2 time(s)",
      "late-answers: b cut after 80.3 s, asked 1 time(s)",
      "late-answers: c answered after 150.1 s, asked 1 time(s)",
      "late-answers: c2 answered after 150.2 s, asked 1 time(s)",
      "late-answers: d answered after 150.3 s, asked 1 time(s)",
      "late-answers: e answered after 90.1 s, asked 1 time(s)",
      "late-answers: e2 answered after 150.4 s, asked 1 time(s)",
      "late-answers: e3 answered after 280.1 s, asked 1 time(s)",
      "late-answers: e4 answered after 150.5 s, asked 1 time(s)",
      "late-answers: a2 cut after 60.3 s, asked 1 time(s)",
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

  it("each new case missing is an error too: a window that gave up before the longest one is not usable", () => {
    for (const n of ["e2", "e3", "e4", "a2"]) {
      const { lines, errors } = formatLines({ ...MACHINE, page: { done: false, results: without(PAGE.results, n) }, counts: COUNTS });
      assert.deepEqual(errors, [`case ${n} was not measured`]);
      assert.ok(lines.includes(`late-answers: ${n} not measured, asked 1 time(s)`), n);
    }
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
      assert.equal(lines.length, 12);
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
    assert.match(js, /\.timeout = 0;/);
    assert.match(js, /\.responseType = "json";/);
    assert.match(js, /"e4":"xhr-json"/);
    assert.match(js, /"a2":"fetch-signal"/);
    assert.match(js, /\.keepalive = false;/);
    assert.doesNotMatch(js, /\.abort\(/, "nobody fires the signal");
    assert.match(js, /webkit\.messageHandlers\.proof\.postMessage/);
    // It is served under the app's script-src 'self': it must be a script that parses, and it may ask nothing but 127.0.0.1.
    assert.doesNotThrow(() => new Function(js));
    const urls = js.match(/https?:\/\/[^/`"']+/g) ?? [];
    assert.ok(urls.length >= 1);
    for (const u of urls) assert.match(u, /^http:\/\/127\.0\.0\.1:/);
  });

  it("the page's script measures every case and reports done only when all eleven have ended", async () => {
    const ports = Object.fromEntries(CASES.map((c, i) => [c.name, 40000 + i]));
    const posted = [];
    const asked = [];
    const fakeFetch = (url, init) => {
      asked.push({ url, init });
      const name = url.split("/").pop();
      if (name === "a" || name === "b" || name === "a2") return Promise.reject(new TypeError("Load failed"));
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
          // As the browser: with responseType json there is no text to read, only the parsed answer.
          if (this.responseType === "json") {
            this.response = { ok: true };
            Object.defineProperty(this, "responseText", {
              get() {
                throw new Error("InvalidStateError");
              },
            });
          } else {
            this.responseText = '{"ok":true}';
          }
          this.onload();
        });
      }
    }
    const window = { webkit: { messageHandlers: { proof: { postMessage: (m) => posted.push(JSON.parse(m)) } } } };
    new Function("window", "fetch", "XMLHttpRequest", "performance", "document", pageScript(ports))(window, fakeFetch, FakeXhr, performance, { getElementById: () => null });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(asked.length, 11);
    assert.equal(posted.length, 11, "one message as each case ends");
    assert.deepEqual(posted.map((p) => p.done), [...Array(10).fill(false), true]);
    const last = posted.at(-1).results;
    assert.deepEqual(Object.keys(last).sort(), CASES.map((c) => c.name).sort());
    assert.deepEqual(Object.fromEntries(Object.entries(last).map(([k, v]) => [k, v.outcome])), { control: "answered", a: "cut", b: "cut", c: "answered", c2: "answered", d: "answered", e: "answered", e2: "answered", e3: "answered", e4: "answered", a2: "cut" });
    assert.equal(last.a.note, "TypeError: Load failed");
    assert.equal(typeof last.c.seconds, "number");
    const c = asked.find((q) => q.url.endsWith("/c"));
    assert.equal(c.url, "http://127.0.0.1:40003/v1/proof/c");
    assert.equal(c.init.method, "POST");
    assert.equal(c.init.headers.Accept, "application/json, application/x-ao-late+json");
    assert.equal(c.init.headers["Content-Type"], "application/json");
    assert.match(c.init.headers.Authorization, /^Bearer /);
    const xhrOf = (n) => asked.find((q) => q.url.endsWith(`/${n}`)).init.xhr;
    for (const n of ["e", "e2", "e3"]) {
      assert.equal(xhrOf(n).timeout, 3600000, n);
      assert.equal(xhrOf(n).responseType, undefined, `${n} is read as text`);
    }
    assert.equal(xhrOf("e4").timeout, 0, "e4 sets no limit, and says so");
    assert.equal(xhrOf("e4").responseType, "json");
    assert.equal(asked.find((q) => q.url.endsWith("/e3")).url, "http://127.0.0.1:40008/v1/proof/e3");
    const a2 = asked.find((q) => q.url.endsWith("/a2")).init;
    assert.equal(a2.method, "POST");
    assert.equal(a2.keepalive, false);
    assert.ok(a2.signal instanceof AbortSignal && a2.signal.aborted === false, "a signal that nobody fired");
    assert.match(a2.headers.Authorization, /^Bearer /);
    assert.equal(a2.headers["Content-Type"], "application/json");
    assert.equal(a2.body, JSON.stringify({ probe: true }));
    const a = asked.find((q) => q.url.endsWith("/a")).init;
    assert.ok(!("signal" in a) && !("keepalive" in a), "a asks as before");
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
  it("uses system frameworks only, serves the app's origin, and gives up by itself after 330 seconds", () => {
    const text = swift();
    const imports = [...text.matchAll(/^import (\w+)/gm)].map((m) => m[1]).sort();
    assert.deepEqual(imports, ["Cocoa", "WebKit"]);
    assert.match(text, /setURLSchemeHandler\(self, forURLScheme: "tauri"\)/);
    assert.match(text, /"tauri:\/\/localhost\/"/);
    assert.match(text, /Content-Security-Policy/);
    assert.match(text, /Bundle\(for: WKWebView\.self\)/);
    assert.deepEqual([...text.matchAll(/\.now\(\) \+ (\d+)\b/g)].map((m) => Number(m[1])), [WINDOW_GIVES_UP_S], "one limit, the program's number");
    assert.ok(text.includes(`gave up after ${WINDOW_GIVES_UP_S} s`));
    assert.doesNotMatch(text, /https?:\/\//, "it names no address of its own");
  });
  it("prints the lines the Node program reads", () => {
    const text = swift();
    for (const prefix of ["late-answers-webkit: ", "late-answers-page: ", "late-answers-window: "]) assert.ok(text.includes(prefix), prefix);
  });
  it("listens under the name the page posts to", () => {
    const name = /messageHandlers\.(\w+)\.postMessage/.exec(pageScript({}))?.[1];
    assert.equal(name, "proof");
    assert.ok(swift().includes(`userContentController.add(self, name: "${name}")`));
  });
});

describe("the Mac path of the program, as far as it can be checked off a Mac", () => {
  const code = () =>
    readFileSync(join(HERE, "long-answers-proof.mjs"), "utf8")
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join("\n");

  it("puts the program inside the bundle's Contents/MacOS, compiles it for arm64 and macOS 15, signs the bundle and starts that same program", () => {
    const text = code();
    assert.ok(text.includes('const contents = join(hold.root, "LongAnswersProof.app", "Contents");'));
    assert.ok(text.includes('writeFileSync(join(contents, "Info.plist"), infoPlist());'));
    assert.ok(text.includes('const program = join(contents, "MacOS", PROGRAM);'));
    assert.equal((text.match(/\bprogram = /g) ?? []).length, 1, "one place only");
    assert.ok(text.includes('tool("swiftc", ["-swift-version", "5", "-target", "arm64-apple-macos15.0", "-o", program, SWIFT]);'));
    assert.ok(text.includes('tool("codesign", ["--force", "--sign", "-", join(hold.root, "LongAnswersProof.app")]);'));
    assert.match(text, /await runWindow\(program, \{ AO_PROOF_PAGE: page, AO_PROOF_CSP: csp \}, WINDOW_LIMIT_MS, hold\)/);
    assert.ok(text.indexOf('tool("swiftc"') < text.indexOf('tool("codesign"') && text.indexOf('tool("codesign"') < text.indexOf("await runWindow(program"));
  });

  it("two slow tools and the window's whole time stay inside the step's time limit, and the window gives up before it is killed", () => {
    const step = /timeout-minutes: (\d+)\n\s+run: node apps\/desktop\/scripts\/long-answers-proof\.mjs /.exec(readFileSync(join(REPO, ".github", "workflows", "mac-long-answers.yml"), "utf8"))?.[1];
    assert.ok(step, "the step has a limit of its own");
    assert.ok(2 * TOOL_LIMIT_MS + WINDOW_LIMIT_MS <= Number(step) * 60000 - 30000, `${2 * TOOL_LIMIT_MS + WINDOW_LIMIT_MS} ms against ${step} min`);
    assert.ok(TOOL_LIMIT_MS >= 90000, "a compile takes under a minute; leave it room");
    assert.ok(WINDOW_GIVES_UP_S >= LONGEST_S + 30, `the longest case (${LONGEST_S} s) ends well before the window gives up`);
    assert.ok(WINDOW_LIMIT_MS >= WINDOW_GIVES_UP_S * 1000 + 20000, "the window gives up by itself before it is killed");
    assert.ok(code().includes("spawnSync(name, args, { encoding: \"utf8\", timeout: TOOL_LIMIT_MS })"));
  });

  describe("run, with a stand-in for the measurement", () => {
    const usable = { lines: ["late-answers: macOS x, WebKit y, image z", "late-answers: control answered after 45 s, asked 1 time(s)"], errors: [] };
    const go = async (measure, argv = []) => {
      const printed = [];
      const code = await run(argv, { measure, print: (l) => printed.push(l) });
      return { code, printed };
    };

    it("ends with 0 when the measurement is usable, and prints its lines", async () => {
      const { code, printed } = await go(async () => usable);
      assert.equal(code, 0);
      assert.deepEqual(printed, usable.lines);
    });

    it("ends with 1 when the measurement names an error, and says so after the lines", async () => {
      const { code, printed } = await go(async () => ({ lines: [...usable.lines], errors: ["case c was not measured"] }));
      assert.equal(code, 1);
      assert.deepEqual(printed, [...usable.lines, "late-answers: NOT USABLE: case c was not measured"]);
    });

    it("ends with 1 when the measurement fails, kills the window, closes the stand-ins and removes the folder", async () => {
      const dir = mkdtempSync(join(tmpdir(), "ao-proof-test-"));
      try {
        let root;
        let killed = null;
        let closed = 0;
        const { code, printed } = await go(
          async (opts, hold) => {
            assert.equal(opts.dir, dir);
            root = mkdtempSync(join(opts.dir, "ao-long-answers-"));
            hold.root = root;
            hold.child = { kill: (signal) => (killed = signal) };
            hold.standIns = { close: async () => void (closed += 1) };
            throw new Error("swiftc ended with 1: no such module");
          },
          ["--dir", dir],
        );
        assert.equal(code, 1);
        assert.deepEqual(printed, ["late-answers: NOT USABLE: swiftc ended with 1: no such module"]);
        assert.equal(killed, "SIGKILL");
        assert.equal(closed, 1);
        assert.ok(root && !existsSync(root), "the folder is gone");
        assert.ok(existsSync(dir), "and only that folder");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("removes the folder after a usable measurement too", async () => {
      const dir = mkdtempSync(join(tmpdir(), "ao-proof-test-"));
      try {
        let root;
        const { code } = await go(
          async (opts, hold) => {
            root = mkdtempSync(join(opts.dir, "ao-long-answers-"));
            hold.root = root;
            return usable;
          },
          ["--dir", dir],
        );
        assert.equal(code, 0);
        assert.ok(root && !existsSync(root));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("off a Mac the real measurement ends with 1 and leaves nothing behind", { skip: process.platform === "darwin" }, async () => {
      const dir = mkdtempSync(join(tmpdir(), "ao-proof-test-"));
      try {
        const printed = [];
        assert.equal(await run(["--dir", dir], { print: (l) => printed.push(l) }), 1);
        assert.equal(printed.length, 1);
        assert.match(printed[0], /^late-answers: NOT USABLE: /);
        assert.deepEqual(readdirSync(dir), []);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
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
    const job = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(jobs)?.[1]);
    const steps = [...jobs.matchAll(/^ {8}timeout-minutes: (\d+)$/gm)].map((m) => Number(m[1]));
    assert.deepEqual(steps, [3, 1, 10, 1], "every step has a limit");
    assert.ok(job > steps.reduce((x, y) => x + y, 0), `the job's ${job} minutes hold all steps' limits`);
    assert.equal(job, 16);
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
