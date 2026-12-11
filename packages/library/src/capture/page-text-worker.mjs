// Makes one saved page's text off the main event loop (stage 2, Task 2; Ruling R847 (2)). The page comes in by message
// and the text goes out by message: nothing is read from or written to a file here. The parent caps its heap and time.
// Mode "article": Readability's article, else (none, or shorter than minChars) the whole page's text in this same run.
// Mode "whole": only the whole page's text (the second run, after a first that ran out of time or memory or failed).
// The whole page's text is the ONE markupToText (extract/markup-text.mjs), cut at maxChars never inside a character.
import { parentPort } from "node:worker_threads";
import { markupToText } from "../extract/markup-text.mjs";
import { articleText, cut } from "./page-text-dom.mjs";

parentPort.once("message", (m) => {
  let reply;
  try {
    const html = String(m.html);
    const article = m.mode === "article" ? articleText(html, { minChars: m.minChars, maxChars: m.maxChars }) : null;
    if (article !== null) reply = { ok: true, text: article, method: "readability" };
    else {
      const whole = cut(markupToText(html, m.maxChars), m.maxChars);
      reply = { ok: true, text: whole || null, method: "whole-page" };
    }
  } catch {
    // Never the error itself: it may quote the page.
    reply = { ok: false };
  }
  parentPort.postMessage(reply);
});
