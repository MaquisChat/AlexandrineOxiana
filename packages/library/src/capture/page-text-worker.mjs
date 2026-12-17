// Makes one saved page's text off the main event loop (stage 2, Task 2; Ruling R847 (2)). The page comes in by message
// and the text goes out by message: nothing is read from or written to a file here. The parent caps its heap and time.
// Mode "article": Readability's article, else (none, or shorter than minChars) the whole page's text in this same run.
// Mode "whole": only the whole page's text (the second run, after a first that ran out of time or memory or failed).
// The whole page's text is the ONE markupToText (extract/markup-text.mjs), cut at maxChars never inside a character.
// FR-928 (R1101) Guard B: once its imports are loaded, it reports so ({ loaded: true }); the parent hands it the page only
// then, and does not end it before that report unless it never comes (terminate() while jsdom's ES modules are being
// instantiated ends the whole process). So every module it needs is imported here, statically, never lazily, and the
// report stays the last thing it does at load, its first message (page-text.test.ts checks that it loads no module after).
import { parentPort } from "node:worker_threads";
import { markupToText } from "../extract/markup-text.mjs";
import { articleText, cut, socialPostText } from "./page-text-dom.mjs";

parentPort.once("message", (m) => {
  let reply;
  try {
    const html = String(m.html);
    if (m.mode === "social-post") {
      reply = { ok: true, text: socialPostText(html, m.postId, m.maxChars), method: "social-post" };
    } else if (m.mode === "article" || m.mode === "whole") {
      const article = articleText(html, { minChars: m.minChars, maxChars: m.maxChars, wholeOnly: m.mode === "whole" });
      if (article === undefined) reply = { ok: true, text: null, method: "whole-page" };
      else if (article !== null) reply = { ok: true, text: article, method: "readability" };
      else {
        const whole = cut(markupToText(html, m.maxChars), m.maxChars);
        reply = { ok: true, text: whole || null, method: "whole-page" };
      }
    } else reply = { ok: false };
  } catch {
    // Never the error itself: it may quote the page.
    reply = { ok: false };
  }
  parentPort.postMessage(reply);
});
parentPort.postMessage({ loaded: true });
