// Independent check of the shipped host, launcher, page text worker, jsdom and Readability. The caller instruments
// disposable copies of both entry points to check their permissions. The exchange itself is page-text-probe.mjs, which
// the build runs too. Here every kind of request is made, and each answer must be exact.
import { PAGE_TEXT_PROBES, runPageTextProbe } from "./page-text-probe.mjs";

const [article, whole] = PAGE_TEXT_PROBES;
const answers = [
  ["readability", `Probe\n\n${"Probewordqb sits among ordinary words. ".repeat(30).trim()}`],
  ["whole-page", `Probewholeqb & its list\n${"ordinary words ".repeat(10).trim()}`],
];

// A synthetic post in the layout that the caption reader knows.
const post = `<!doctype html><html lang="en"><head><link rel="canonical" href="https://www.instagram.com/p/DA_b-9/"></head>
<body><main role="main"><article><ul class="_a9z6"><li><div class="_a9zr"><h1 class="_ap3a" dir="auto">Smoke tide &#28526;<br>at noon</h1></div></li></ul>
<div><a href="/p/DA_b-9/"><time datetime="2026-01-01T00:00:00Z">1 d</time></a></div></article></main></body></html>`;

/** Each check: a request as page-text-probe.mjs takes it, and the whole `answer` [method, text] expected. */
export const PAGE_SMOKES = [
  { ...article, answer: answers[0] },
  { ...whole, answer: answers[1] },
  { mode: "social", postId: "DA_b-9", html: post, answer: ["social-post", "Smoke tide 潮\nat noon"] },
  { mode: "article", html: "<p></p>", answer: ["null-whole"] },
];

/** Makes every check in `app`, one helper after another, and returns their PIDs. `parts` as in the probe (tests). */
export async function probePage(app, parts) {
  const pids = [];
  try {
    for (const smoke of PAGE_SMOKES) {
      const { op, text, pid } = await runPageTextProbe(app, smoke, { timeoutMs: 10_000, ...(parts ? { parts } : {}) });
      const [method, words] = smoke.answer;
      if (op !== method || text !== words) throw new Error();
      pids.push(pid);
    }
  } catch {
    // Never the helper's own words.
    throw new Error("page text helper probe failed");
  }
  return pids;
}
