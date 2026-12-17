// FR-928 (R1101) Guard B: the build's probe of the saved page's text worker (page-text-probe.mjs) follows the worker's
// handshake, as the service does (packages/library/src/capture/page-text.ts): it waits for the worker's loaded report
// ({ loaded: true }), only then hands it the page, and reads the answer after it. CI #571: a probe that took the
// worker's first message (its report) as the answer failed the service folder's build, and with it every desktop build.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { PAGE_TEXT_PROBES, probeAnswered, probeMessage, runPageTextProbe } from "./page-text-probe.mjs";

/** The real worker, in the source tree (the build bundles this file into workers/page-text-worker.mjs). */
const WORKER = fileURLToPath(new URL("../../../packages/library/src/capture/page-text-worker.mjs", import.meta.url));
const LIBRARY = fileURLToPath(new URL("../../../packages/library", import.meta.url));
const [ARTICLE] = PAGE_TEXT_PROBES;

const dirs = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A worker script in place of the real one: `body` after the import of parentPort. */
function seam(body) {
  const d = mkdtempSync(join(tmpdir(), "ao-page-text-probe-"));
  dirs.push(d);
  const file = join(d, "worker.mjs");
  writeFileSync(file, `import { parentPort } from "node:worker_threads";\n${body}\n`);
  return { file, dir: d };
}

/** The probe's failure (the error it throws), or undefined when it returns. */
function failure(file, cwd) {
  try {
    runPageTextProbe(file, probeMessage(ARTICLE), { cwd });
    return undefined;
  } catch (err) {
    return err;
  }
}

const answer = (text) => JSON.stringify({ ok: true, method: "readability", text });

describe("the build's probe of the saved page's text worker follows its handshake (FR-928, R1101)", () => {
  it.each(PAGE_TEXT_PROBES.map((p) => [p.mode, p]))("the real worker passes it in its %s mode", (_mode, probe) => {
    const got = runPageTextProbe(WORKER, probeMessage(probe), { cwd: LIBRARY });
    // At 64f06582 the probe read the worker's report, { loaded: true }, as its answer.
    expect(got).toMatchObject({ ok: true, method: probe.method });
    expect(probeAnswered(probe, got)).toBe(true);
  }, 120_000);

  it("a worker whose first message is not its loaded report fails it, with that reason", () => {
    // An answer the probe would accept, posted before the report.
    const { file, dir } = seam(`parentPort.postMessage(${answer(`${ARTICLE.word} ${"pad ".repeat(60)}`)});
parentPort.once("message", () => parentPort.postMessage(${answer(`${ARTICLE.word} ${"pad ".repeat(60)}`)}));
parentPort.postMessage({ loaded: true });`);
    const err = failure(file, dir);
    expect(err).toBeDefined();
    expect(String(err.stderr)).toContain("loaded report");
  });

  it("the page is handed to the worker only after its loaded report", () => {
    // A worker that loads for 300 ms and answers nonsense to a page that comes before its report.
    const { file, dir } = seam(`let reported = false;
parentPort.on("message", () => parentPort.postMessage(reported ? ${answer(`${ARTICLE.word} ${"pad ".repeat(60)}`)} : { ok: false, early: true }));
setTimeout(() => { reported = true; parentPort.postMessage({ loaded: true }); }, 300);`);
    expect(runPageTextProbe(file, probeMessage(ARTICLE), { cwd: dir })).toMatchObject({ ok: true, method: "readability" });
  });

  it("a worker that ends before it answers fails it, with that reason", () => {
    const { file, dir } = seam(`parentPort.postMessage({ loaded: true });
parentPort.once("message", () => process.exit(0));`);
    const err = failure(file, dir);
    expect(err).toBeDefined();
    expect(String(err.stderr)).toContain("ended");
  });
});
