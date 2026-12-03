// Makes one saved page's article text off the main event loop (stage 2, Task 2). The page comes in by message and the
// text goes out by message: nothing is read from or written to a file here. The parent caps its heap and time.
import { parentPort } from "node:worker_threads";
import { articleText } from "./page-text-dom.mjs";

parentPort.once("message", (m) => {
  let reply;
  try {
    reply = { ok: true, text: articleText(String(m.html), { minChars: m.minChars, maxChars: m.maxChars }) };
  } catch {
    // Never the error itself: it may quote the page.
    reply = { ok: false };
  }
  parentPort.postMessage(reply);
});
