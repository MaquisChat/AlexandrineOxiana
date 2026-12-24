// FR-928: the build's probe of the saved page's text (page-text-probe.mjs) speaks to the shipped helper as the service
// does. It waits for the helper's loaded report, only then hands it the page, and reads the answer after it. CI #571: a
// probe that took the worker's first message (its report) as the answer failed the service folder's build, and with it
// every desktop build.
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { helperHostUrl, helperReadRoots, jobLauncherPath, pageTextWorkerUrl } from "../../../packages/library/src/resources.js";
import { PAGE_TEXT_PROBES, probeAnswered, runPageTextProbe } from "./page-text-probe.mjs";

const posix = process.platform === "linux" || process.platform === "darwin";
const [ARTICLE] = PAGE_TEXT_PROBES;

function folder(name) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), name)));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The parts in the source tree: the real launcher and host, with `worker` or the real one. */
function sourceParts(worker = fileURLToPath(pageTextWorkerUrl()), extra = []) {
  return { launcher: posix ? jobLauncherPath() : undefined, host: fileURLToPath(helperHostUrl("page")), worker, roots: [...helperReadRoots("page"), ...extra] };
}

/** The real host with a worker script in place of the real one: `body` after the import of parentPort. */
function seam(body) {
  const dir = folder("ao page-text-probe ");
  const file = join(dir, "worker.mjs");
  writeFileSync(file, `import { parentPort } from "node:worker_threads";\n${body}\n`);
  return sourceParts(file, [dir]);
}

/** The error the probe gives, or undefined when it answers. */
const failure = (app, opts) => runPageTextProbe(app, ARTICLE, opts).then(() => undefined, (err) => err);

function expectGone(pid) {
  expect(pid).toBeGreaterThan(1);
  if (posix) expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
}

const answer = (text) => JSON.stringify({ ok: true, method: "readability", text });
const good = answer(`${ARTICLE.word} ${"pad ".repeat(60)}`);

describe("the build's probe of the saved page's text follows the real helper's handshake (FR-928, R1101)", () => {
  it.each(PAGE_TEXT_PROBES.map((p) => [p.mode, p]))("the real helper passes it in its %s mode", async (_mode, probe) => {
    const got = await runPageTextProbe("", probe, { parts: sourceParts() });
    expect(got.op).toBe(probe.method);
    expect(probeAnswered(probe, got)).toBe(true);
    expectGone(got.pid);
  }, 120_000);

  it("a worker whose first message is not its loaded report fails it, with that reason", async () => {
    // An answer the probe would accept, posted before the report.
    const parts = seam(`parentPort.postMessage(${good});
parentPort.once("message", () => parentPort.postMessage(${good}));
parentPort.postMessage({ loaded: true });`);
    const err = await failure("", { parts });
    expect(err?.message).toContain("loaded report");
    expectGone(err.pid);
  });

  it("the page is handed to the worker only after its loaded report", async () => {
    // A worker that loads for 300 ms and answers nonsense to a page that comes before its report.
    const parts = seam(`let reported = false;
parentPort.on("message", () => parentPort.postMessage(reported ? ${good} : { ok: false, early: true }));
setTimeout(() => { reported = true; parentPort.postMessage({ loaded: true }); }, 300);`);
    // This worker stays alive after its answer, so the probe has to end it.
    const got = await runPageTextProbe("", ARTICLE, { parts });
    expect(got.op).toBe("readability");
    expectGone(got.pid);
  });

  it("a worker that ends before it answers fails it, with that reason", async () => {
    const parts = seam(`parentPort.postMessage({ loaded: true });
parentPort.once("message", () => process.exit(0));`);
    const err = await failure("", { parts });
    expect(err?.message).toContain("ended");
    expectGone(err.pid);
  });

  it("a worker that ends before its loaded report fails it, with that reason", async () => {
    const err = await failure("", { parts: seam("process.exit(0);") });
    expect(err?.message).toMatch(/ended.*loaded/);
  });

  it("a worker that never answers is ended when the time is up", async () => {
    const parts = seam(`parentPort.postMessage({ loaded: true });\nparentPort.on("message", () => {});`);
    const err = await failure("", { parts, timeoutMs: 3000 });
    expect(err?.message).toContain("3000 ms");
    expectGone(err.pid);
  });
});

const wire = (op, id, text) => `1 page ${id} ${op} ${text === undefined ? "none 0\n" : `l1 ${text.length}\n${text}`}`;
const HELLO = wire("hello", 0);

/** A folder laid out as the build lays it out, with a host that only checks how it was started and plays `script`. */
function shipped(script) {
  const app = folder("probe 中 ");
  const workers = join(app, "workers");
  mkdirSync(workers);
  if (posix) copyFileSync(jobLauncherPath(), join(app, "ao-job-launcher"));
  writeFileSync(join(workers, "page-text-worker.mjs"), "");
  writeFileSync(join(workers, "helper-host.mjs"), `
    import assert from "node:assert/strict";
    assert.deepEqual(process.execArgv, ["--permission", "--allow-fs-read=" + ${JSON.stringify(app)}, "--allow-worker", "--disable-warning=SecurityWarning"]);
    assert.deepEqual(process.argv.slice(2), ["page", ${JSON.stringify(join(workers, "page-text-worker.mjs"))}, "512"]);
    assert.equal(process.cwd(), ${JSON.stringify(workers)});
    assert.deepEqual({ ...process.env }, { LANG: "C.UTF-8", TZ: "UTC", AO_HELPER_PARENT: String(process.ppid) });
    const say = (s) => process.stdout.write(s, "latin1");
    const steps = ${JSON.stringify(script)};
    let input = "";
    // Each step is [what must have come in since the last one, what to say then], said in two pieces.
    function next() {
      if (!steps.length || input.length < steps[0][0].length) return;
      const [wanted, reply] = steps.shift();
      assert.equal(input, wanted);
      input = "";
      const half = reply.length >> 1;
      say(reply.slice(0, half));
      setTimeout(() => { assert.equal(input, ""); say(reply.slice(half)); }, 15);
    }
    process.stdin.setEncoding("latin1").on("data", (d) => { input += d; next(); }).on("end", () => process.exit(1));
    next();
  `);
  return app;
}
const START = wire("start", 1);
const LOADED = wire("loaded", 1);
const PAGE = wire("article", 2, ARTICLE.html);
const TEXT = `${ARTICLE.word} and more`;
const DONE = wire("readability", 2, TEXT);

describe("the probe starts the shipped folder's helper with the service's flags and reads it strictly", () => {
  it("sends each request only after the whole reply before it, and ends the helper", async () => {
    const got = await runPageTextProbe(shipped([["", HELLO], [START, LOADED], [PAGE, DONE]]), ARTICLE);
    expect(got).toMatchObject({ op: "readability", text: TEXT });
    expectGone(got.pid);
  });

  it("accepts the helper's own end after its answer", async () => {
    const app = shipped([["", HELLO], [START, LOADED], [PAGE, DONE + wire("end-exit", 2)]]);
    expect(await runPageTextProbe(app, ARTICLE)).toMatchObject({ op: "readability", text: TEXT });
  });

  const POST = [["", HELLO], [START, LOADED], [wire("post", 2, "DA_b-9"), wire("ready", 2)]];
  const social = { mode: "social", postId: "DA_b-9", html: "<p>x</p>", method: "social-post", word: "at noon" };

  it("hands over a post's id before its page, and decodes wide text", async () => {
    const text = "潮 at noon";
    const reply = `1 page 3 social-post u16 ${text.length * 2}\n${Buffer.from(text, "utf16le").toString("latin1")}`;
    const got = await runPageTextProbe(shipped([...POST, [wire("social", 3, social.html), reply]]), social);
    expect(got).toMatchObject({ op: "social-post", text });
    expect(probeAnswered(social, got)).toBe(true);
  });

  it("reads an answer without text as such", async () => {
    const got = await runPageTextProbe(shipped([...POST, [wire("social", 3, social.html), wire("null-social", 3)]]), social);
    expect(got).toMatchObject({ op: "null-social", text: undefined });
    expect(probeAnswered(social, got)).toBe(false);
  });

  it.each([
    ["another kind's greeting", [["", HELLO.replace("page", "strip")]]],
    ["a report nobody asked for", [["", HELLO + LOADED]]],
    ["an answer with the report", [["", HELLO], [START, LOADED + DONE]]],
    ["an answer to another request", [["", HELLO], [START, LOADED], [PAGE, DONE.replace("page 2", "page 1")]]],
    ["words after the answer", [["", HELLO], [START, LOADED], [PAGE, DONE + "private"]]],
    ["an answer beyond the probe's size", [["", HELLO], [START, LOADED], [PAGE, `1 page 2 readability l1 100000\n`]]],
    ["a malformed answer", [["", HELLO], [START, LOADED], [PAGE, "readability\n"]]],
  ])("refuses %s and ends the helper", async (_name, script) => {
    const err = await failure(shipped(script), { timeoutMs: 10_000 });
    expect(err).toBeDefined();
    expect(err.message).not.toContain("ms"); // Refused at once, not when the time was up.
    expectGone(err.pid);
  });

  it("names what the helper wrote to its standard error", async () => {
    const app = shipped([]);
    writeFileSync(join(app, "workers", "helper-host.mjs"), 'process.stderr.write("synthetic trouble"); setInterval(() => {}, 1000);');
    const err = await failure(app);
    expect(err?.message).toContain("synthetic trouble");
    expectGone(err.pid);
  });

  it.skipIf(!posix)("refuses a launcher that reports a failure, despite a good transcript", async () => {
    const app = shipped([["", HELLO], [START, LOADED], [PAGE, DONE]]);
    writeFileSync(join(app, "ao-job-launcher"), '#!/bin/sh\nprintf x >&3\nexec 3>&-\nshift 2\nexec "$@"\n');
    expect((await failure(app))?.message).toContain("launcher");
  });

  it("fails when a part of the folder is missing", async () => {
    const app = shipped([["", HELLO], [START, LOADED], [PAGE, DONE]]);
    rmSync(join(app, "workers", "helper-host.mjs"));
    expect(await failure(app)).toBeInstanceOf(Error);
    if (posix) {
      rmSync(join(app, "ao-job-launcher"));
      expect((await failure(app))?.message).toContain("could not be started");
    }
    rmSync(app, { recursive: true });
    expect(await failure(app)).toBeInstanceOf(Error);
  });
});
