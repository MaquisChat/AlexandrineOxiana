// Linear-time markup tokens and the text of markup (R52), in plain JavaScript (no build step) so that a worker thread
// can load the ONE implementation (Ruling R847 (2): a saved page's whole text is made by `markupToText` inside the page
// text worker, page-text-worker.mjs). The TypeScript modules re-export it: `tokens` from extract/scan.ts,
// `markupToText`, `decodeEntities` and `cleanText` from extract/names.ts. Moved here unchanged.

const isNameStart = (c) => !!c && /[A-Za-z_:]/u.test(c);

/** What one scan has learnt about the rest of the input, so nothing is searched twice: `noGt`, no '>' at or after this
 * index; `noQuote[q]`, no such quote character at or after the index. */

const isSpace = (c) => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";

/**
 * Index of the '>' ending the tag that starts at `lt`, skipping quoted attribute values (only a
 * quote right after '=' opens one; an unclosed one is ignored); -1 when no '>' follows at all.
 * Linear: the input after a failed search is remembered in `memo` and never searched again.
 */
function tagEnd(s, lt, memo) {
  let i = lt + 1;
  for (;;) {
    if (i >= memo.noGt) return -1;
    const gt = s.indexOf(">", i);
    if (gt < 0) {
      memo.noGt = i;
      return -1;
    }
    let q = -1;
    for (let k = i; k < gt; k++) {
      const c = s[k];
      if (c !== '"' && c !== "'") continue;
      let j = k - 1;
      while (j > lt && isSpace(s[j])) j--;
      if (s[j] === "=") {
        q = k;
        break;
      }
    }
    if (q < 0) return gt;
    const qc = s[q];
    const close = q + 1 >= (memo.noQuote[qc] ?? Infinity) ? -1 : s.indexOf(qc, q + 1);
    if (close < 0) {
      memo.noQuote[qc] = Math.min(memo.noQuote[qc] ?? Infinity, q + 1);
      return gt; // unclosed quote: treat it as text
    }
    i = close + 1;
  }
}

/** Tokens of `s` (text, start/end/self-closing tags); comments, PIs and doctypes are dropped, CDATA is text. */
export function* tokens(s) {
  const memo = { noGt: Infinity, noQuote: {} };
  let pos = 0;
  const n = s.length;
  while (pos < n) {
    const lt = s.indexOf("<", pos);
    if (lt < 0) {
      yield { kind: "text", text: s.slice(pos) };
      return;
    }
    if (lt > pos) yield { kind: "text", text: s.slice(pos, lt) };
    if (s.startsWith("<!--", lt)) {
      const e = s.indexOf("-->", lt + 4);
      if (e < 0) return;
      pos = e + 3;
      continue;
    }
    if (s.startsWith("<![CDATA[", lt)) {
      const e = s.indexOf("]]>", lt + 9);
      if (e < 0) return;
      yield { kind: "text", text: s.slice(lt + 9, e) };
      pos = e + 3;
      continue;
    }
    if (s[lt + 1] === "!" || s[lt + 1] === "?") {
      const e = s.indexOf(">", lt + 2);
      if (e < 0) return;
      pos = e + 1;
      continue;
    }
    const end = s[lt + 1] === "/";
    const nameAt = lt + (end ? 2 : 1);
    if (!isNameStart(s[nameAt])) {
      yield { kind: "text", text: "<" };
      pos = lt + 1;
      continue;
    }
    const gt = tagEnd(s, lt, memo);
    if (gt < 0) {
      // A '<' that never closes ("if a<b then") is text; the scan carries on.
      yield { kind: "text", text: "<" };
      pos = lt + 1;
      continue;
    }
    let i = nameAt;
    while (i < gt && !/[\s/>]/u.test(s[i])) i++;
    const name = s.slice(nameAt, i);
    const self = !end && s[gt - 1] === "/";
    const attrs = s.slice(i, self ? gt - 1 : gt);
    const colon = name.lastIndexOf(":");
    yield { kind: "tag", name, local: (colon >= 0 ? name.slice(colon + 1) : name).toLowerCase(), attrs, end, self, start: lt, stop: gt + 1 };
    pos = gt + 1;
  }
}

/** Decodes the common named and numeric XML/HTML character references. */
export function decodeEntities(s) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
  return s.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|[a-z]{1,32});/giu, (whole, ref) => {
    if (ref[0] === "#") {
      const cp = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
    }
    return named[ref.toLowerCase()] ?? whole;
  });
}

const SKIP = new Set(["script", "style", "noscript", "template", "svg", "math", "head", "title"]);
/** Start tags that end an unterminated <head> (pages with no </head> and no <body>). */
const BODY_START = new Set(["body", "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "article", "main", "section", "table", "ul", "ol"]);
const BREAK_AFTER = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "blockquote", "section", "article", "pre", "dd", "dt"]);

/**
 * Text content of markup: drops script/style/head-only elements and tags, decodes entities, keeps
 * paragraph and line breaks (cleanText). Linear in the input (scan.ts); stops collecting once
 * `maxChars` characters of text have been gathered.
 */
export function markupToText(markup, maxChars = Number.POSITIVE_INFINITY) {
  const parts = [];
  let length = 0;
  let skipping;
  for (const t of tokens(markup)) {
    if (t.kind === "tag") {
      if (skipping) {
        if (t.end && t.local === skipping) skipping = undefined;
        else if (skipping === "head" && !t.end && BODY_START.has(t.local)) skipping = undefined;
        if (skipping || t.end) continue;
      }
      if (!t.end && !t.self && SKIP.has(t.local)) skipping = t.local;
      else if (t.local === "br" || (t.end && BREAK_AFTER.has(t.local))) parts.push("\n");
      continue;
    }
    if (skipping) continue;
    parts.push(t.text);
    length += t.text.length;
    if (length > maxChars * 2) break;
  }
  return cleanText(decodeEntities(parts.join("")));
}

/**
 * Body text: control characters and runs of spaces/tabs become one space, single line breaks are
 * kept, and at most one blank line separates paragraphs.
 */
export function cleanText(s) {
  return s
    .replace(/\r\n?/gu, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/gu, " ")
    .replace(/[^\S\n]+/gu, " ")
    .replace(/ ?\n ?/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}
