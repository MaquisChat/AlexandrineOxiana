// The build's check of the saved page's text (stage 2, Task 2; Ruling R847 (2); FR-928), kept apart from build.mjs so a
// test can run it (page-text-probe.test.mjs). It starts the folder's own launcher and helper host with the service's
// flags, and speaks to the host as the service does, written out here apart from the library's own code: the host's
// greeting, the request to load, its loaded report (R1101), only then the page, and its answer. One helper makes one
// page's text. Success or failure, the helper is ended, and the probe settles only when it is gone and its pipes closed.
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * The build's two probes: the first run's mode on a small article (jsdom and Readability), and the second run's, which
 * makes only the whole page's text (markupToText). `word` must be in the answer's text.
 */
export const PAGE_TEXT_PROBES = [
  { mode: "article", method: "readability", word: "Probewordqb", html: `<article><h1>Probe</h1><p>${"Probewordqb sits among ordinary words. ".repeat(30)}</p></article>` },
  { mode: "whole", method: "whole-page", word: "Probewholeqb & its list", html: `<html><body><ul><li>Probewholeqb &amp; its list</li><li>${"ordinary words ".repeat(10)}</li></ul></body></html>` },
];

/** Whether `answer` is the one `probe` expects: its method, and its word in the text. */
export const probeAnswered = (probe, answer) =>
  answer?.op === probe.method && typeof answer.text === "string" && answer.text.includes(probe.word);

const posix = process.platform === "linux" || process.platform === "darwin";
/** Far more than any probe's answer. Never gather more than this, even from a broken folder. */
const MOST = 64 * 1024;

/** The built folder's parts. Node's permissions compare real paths. */
function shippedParts(folder) {
  const app = realpathSync(folder);
  return {
    launcher: posix ? join(app, "ao-job-launcher") : undefined,
    host: join(app, "workers", "helper-host.mjs"),
    worker: join(app, "workers", "page-text-worker.mjs"),
    roots: [app],
  };
}

function start({ launcher, host, worker, roots }) {
  const parent = String(process.pid);
  const stdio = ["pipe", "pipe", "pipe"];
  if (posix) {
    // Launcher status, then the two inherited descriptors the launcher must close.
    stdio.push("pipe", ...Array(142).fill("ignore"));
    stdio[142] = stdio[145] = 1;
  }
  return spawn(launcher ?? process.execPath, [
    ...(launcher ? ["--helper", parent, process.execPath] : []),
    // Without --disallow-code-generation-from-strings, as the service starts this helper: jsdom's selectors need it.
    "--permission", ...roots.map((root) => "--allow-fs-read=" + root), "--allow-worker", "--disable-warning=SecurityWarning",
    host, "page", worker, "512",
  ], {
    cwd: dirname(host), stdio, windowsHide: true, shell: false, detached: false,
    env: { LANG: "C.UTF-8", TZ: "UTC", AO_HELPER_PARENT: parent, NODE_V8_COVERAGE: undefined },
  });
}

/** One request without a body, or with one in Latin-1 (every probe's page is). */
const frame = (id, op, body) => `1 page ${id} ${op} ${body === undefined ? "none 0\n" : `l1 ${body.length}\n${body}`}`;

/**
 * Has the helper of the built `folder` make the text of `probe`'s page, and returns its answer ({ op, text }, and the
 * `pid` it had). Throws the reason in plain words when it does not (with the `pid`, if it started). `parts` stands in
 * for the folder's own (tests).
 */
export async function runPageTextProbe(folder, probe, { timeoutMs = 60_000, parts = shippedParts(folder) } = {}) {
  const post = probe.postId === undefined ? [] : [{ op: "post", body: probe.postId, reply: "ready" }];
  const steps = [{ op: "start", reply: "loaded" }, ...post, { op: probe.mode, body: probe.html }];
  const child = start(parts);
  return new Promise((resolve, reject) => {
    let failure;
    let answer;
    let launched = !posix;
    let id = 0; // The request sent last. Step `id - 1` is its own, and 0 waits for the greeting.
    let got = Buffer.alloc(0);

    const timer = setTimeout(() => fail(`it did not answer within ${timeoutMs} ms`), timeoutMs);
    function fail(why) {
      if (failure !== undefined) return;
      failure = why;
      child.kill("SIGKILL");
      for (const pipe of child.stdio ?? []) pipe?.destroy();
    }
    function send() {
      const { op, body } = steps[id++];
      // Keep stdin open. Its end tells the host that its parent has gone.
      child.stdin.write(frame(id, op, body), "latin1");
    }
    const waiting = () =>
      id === 0 ? "it greeted" : id === 1 ? "it reported loaded" : "it answered";

    function read() {
      if (failure !== undefined || answer) return;
      const last = id === steps.length;
      const newline = got.indexOf(10);
      if (newline < 0) return;
      const header = got.toString("latin1", 0, newline);
      const end = /^1 page \d end-(error|exit|memory|host) none 0$/.exec(header);
      // The host gives up on a worker whose messages are not in order.
      if (end) {
        if (id === 1 && end[1] === "host") return fail("its first message is not its loaded report");
        return fail(`it ended (${end[1]}) before ${waiting()}`);
      }
      if (!last) {
        const expected = id === 0 ? frame(0, "hello") : frame(id, steps[id - 1].reply);
        if (got.toString("latin1") !== expected) {
          return fail(id === 0 ? "its greeting is not a page helper's" : `its reply is not its ${steps[id - 1].reply} report`);
        }
        if (!launched) return;
        got = Buffer.alloc(0);
        return send();
      }
      const fields = /^1 page (\d) ([a-z-]+) (none|l1|u16) (0|[1-9]\d{0,5})$/.exec(header);
      const [, from, op, encoding, count] = fields ?? [];
      const length = Number(count);
      if (Number(from) !== id || (encoding === "none") !== (length === 0) || length > MOST) return fail("its answer is malformed");
      const bytes = got.subarray(newline + 1);
      if (bytes.length < length) return;
      answer = { op, text: length ? bytes.toString(encoding === "u16" ? "utf16le" : "latin1", 0, length) : undefined, pid: child.pid };
      got = bytes.subarray(length);
      child.kill("SIGKILL"); // An answer ends its helper, as in the service.
    }

    child.on("error", () => fail("it could not be started"));
    child.once("close", () => {
      clearTimeout(timer);
      if (failure === undefined && !answer) failure = `it ended before ${waiting()}`;
      // Only the host's own end may follow the answer, whole or cut short.
      if (failure === undefined && !frame(id, "end-exit").startsWith(got.toString("latin1"))) failure = "it wrote more than its answer";
      if (failure === undefined) resolve(answer);
      else reject(Object.assign(new Error(failure), { pid: child.pid }));
    });
    // A helper that has gone is reported by its close.
    for (const pipe of child.stdio ?? []) pipe?.on("error", () => {});
    if (!child.pid) return;
    child.stdio[3]?.on("data", () => fail("the launcher could not start it")).once("end", () => {
      launched = true;
      read();
    });
    child.stderr.on("data", (d) => fail(`it wrote to its standard error: ${String(d).slice(0, 500)}`));
    child.stdout.on("data", (d) => {
      if (got.length + d.length > 2 * MOST) return fail("it wrote more than its answer");
      got = Buffer.concat([got, d]);
      read();
    });
  });
}
