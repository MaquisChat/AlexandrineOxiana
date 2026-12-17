// The build's check of the saved page's text worker (stage 2, Task 2; Ruling R847 (2)), kept apart from build.mjs so a
// test can run it (page-text-probe.test.mjs): a fresh node process starts the worker, without the parent's options, hands
// it one page and prints its answer. It follows the worker's handshake as the service does (page-text.ts, FR-928 R1101
// Guard B): the worker's first message must be its loaded report ({ loaded: true }); only then is it handed the page, and
// its next message is the answer. Any other first message, or an end before the answer, fails the probe with the reason.
import { execFileSync } from "node:child_process";

/**
 * The build's two probes: the first run's mode on a small article (jsdom and Readability), and the second run's, which
 * makes only the whole page's text (markupToText). `word` must be in the answer's text.
 */
export const PAGE_TEXT_PROBES = [
  { mode: "article", method: "readability", word: "Probewordqb", html: `<article><h1>Probe</h1><p>${"Probewordqb sits among ordinary words. ".repeat(30)}</p></article>` },
  { mode: "whole", method: "whole-page", word: "Probewholeqb & its list", html: `<html><body><ul><li>Probewholeqb &amp; its list</li><li>${"ordinary words ".repeat(10)}</li></ul></body></html>` },
];

/** The message that hands the worker `probe`'s page, as the service hands it one. */
export const probeMessage = (probe) => ({ html: probe.html, mode: probe.mode, minChars: 500, maxChars: 1000000 });

/** Whether `answer` is the one `probe` expects: its method, and its word in the text. */
export const probeAnswered = (probe, answer) =>
  answer?.ok === true && answer.method === probe.method && typeof answer.text === "string" && answer.text.includes(probe.word);

const probeScript = (workerFile, message) => `import { Worker } from "node:worker_threads";
const w = new Worker(${JSON.stringify(workerFile)}, { stdout: true, stderr: true, execArgv: [] });
w.stdout.resume();
w.stderr.resume();
const fail = (why) => { process.stderr.write(why + "\\n"); process.exit(3); };
let loaded = false;
let answered = false;
w.on("message", (m) => {
  if (answered) return;
  if (!loaded) {
    if (m?.loaded !== true) fail("its first message is not its loaded report: " + String(JSON.stringify(m)).slice(0, 200));
    loaded = true;
    w.postMessage(${JSON.stringify(message)});
    return;
  }
  answered = true;
  process.stdout.write(JSON.stringify(m));
  void w.terminate();
});
w.once("error", (e) => fail("it failed: " + String(e?.message ?? e).slice(0, 200)));
w.once("exit", (code) => { if (!answered) fail("it ended (" + code + ") before it answered" + (loaded ? "" : " or reported loaded")); });`;

/**
 * Runs the worker at `workerFile` on `message` in a fresh node process started in `cwd`, and returns its answer. Throws
 * when that process fails (the reason is in the error's `stderr`).
 */
export function runPageTextProbe(workerFile, message, { cwd, timeoutMs = 60_000 }) {
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", probeScript(workerFile, message)], { cwd, stdio: "pipe", timeout: timeoutMs }).toString("utf8"));
}
