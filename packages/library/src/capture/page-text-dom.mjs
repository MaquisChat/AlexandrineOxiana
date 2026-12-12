// A saved page's article text (stage 2, Task 2): Mozilla Readability over a jsdom document. Plain JavaScript (no build
// step) so it runs in a worker_threads Worker (page-text-worker.mjs).
//
// Nothing of the page is ever executed or fetched (R50): the document is built with `url: "about:blank"`, WITHOUT
// `runScripts` (no script, no event handler, no javascript: address runs) and WITHOUT `resources` (no stylesheet,
// frame, image or script is loaded: jsdom's no-op loader), and with a VirtualConsole that has no listener — jsdom's
// default would forward a page's CSS and markup errors to the process's console, and nothing of a page may reach a log.
// What leaves here is plain text, never an HTML string.
import { Readability } from "@mozilla/readability";
import { JSDOM, VirtualConsole } from "jsdom";

function savedPageDom(html) {
  return new JSDOM(html, { url: "about:blank", virtualConsole: new VirtualConsole() });
}

/** Elements whose content is never text of the page. */
const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "TITLE", "SVG", "MATH", "IFRAME", "OBJECT", "EMBED"]);
/** Elements that stand on lines of their own: paragraphs, headings, list items, table rows, blocks. */
const BLOCK = new Set([
  "P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "UL", "OL", "DL", "DT", "DD", "TR", "TABLE", "BLOCKQUOTE", "PRE",
  "SECTION", "ARTICLE", "MAIN", "HEADER", "FOOTER", "ASIDE", "NAV", "FIGURE", "FIGCAPTION", "HR", "ADDRESS", "DETAILS", "SUMMARY",
]);

/**
 * The text of `root`, block-aware: blocks and `br` give line breaks; walked without recursion (a page nested thousands
 * deep cannot exhaust the stack); stops gathering once well past `maxChars`.
 */
export function blockText(root, maxChars) {
  const parts = [];
  let length = 0;
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (node === "\n") {
      parts.push("\n");
      continue;
    }
    if (node.nodeType === 3) {
      parts.push(node.data);
      length += node.data.length;
      if (length > maxChars * 2) break;
      continue;
    }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) continue;
    const name = node.nodeName.toUpperCase();
    if (SKIP.has(name)) continue;
    if (name === "BR") {
      parts.push("\n");
      continue;
    }
    const block = BLOCK.has(name);
    if (block) {
      parts.push("\n");
      stack.push("\n");
    }
    for (let c = node.lastChild; c; c = c.previousSibling) stack.push(c);
  }
  return clean(parts.join(""));
}

/** As extract/names.ts cleanText: control characters and runs of spaces become one space; at most one blank line. */
function clean(s) {
  return s
    .replace(/\r\n?/gu, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/gu, " ")
    .replace(/[^\S\n]+/gu, " ")
    .replace(/ ?\n ?/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/**
 * Readability's article text of `html`, or null when there is no article of at least `minChars` characters (the caller
 * then takes the whole page's text). At most `maxChars` characters, never cut inside a character.
 */
export function articleText(html, { minChars, maxChars }) {
  const dom = savedPageDom(html);
  try {
    const article = new Readability(dom.window.document, { charThreshold: minChars, serializer: (el) => el }).parse();
    if (!article || !article.content || typeof article.content !== "object") return null;
    const text = cut(blockText(article.content, maxChars), maxChars);
    return text.length >= minChars ? text : null;
  } finally {
    dom.window.close();
  }
}

/** `s` cut at `max` UTF-16 units, one less where the cut would split a surrogate pair. */
export function cut(s, max) {
  if (s.length <= max) return s;
  const code = s.charCodeAt(max - 1);
  return s.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

function only(root, selector) {
  const nodes = root.querySelectorAll(selector);
  return nodes.length === 1 ? nodes[0] : null;
}

// The fixture has no alternate content on the path to the heading. A sibling inside
// the first item could be a reply author, even when the heading itself looks right.
function soleContent(parent, child) {
  return Array.from(parent.childNodes).every((n) => n === child || (n.nodeType === 3 && !n.data.trim()));
}

/** R1040 A(b): only the synthetic Instagram /p/ layout has evidence so far. Fail closed on drift. */
export function socialPostText(html, postId, maxChars) {
  if (typeof postId !== "string" || !/^[A-Za-z0-9_-]+$/.test(postId)) return null;
  const path = `/p/${postId}`;
  const matchesPath = (value) => value === path || value === path + "/";
  const matchesUrl = (value) => {
    const match = /^https:\/\/(?:www\.)?instagram\.com(\/.*)$/.exec(value);
    return !!match && matchesPath(match[1]);
  };
  const dom = savedPageDom(html);
  try {
    const doc = dom.window.document;
    const canonical = only(doc, 'link[rel~="canonical" i]');
    if (!canonical || canonical.parentElement !== doc.head || !matchesUrl(canonical.getAttribute("href"))) return null;
    if (doc.querySelector("base[href]")) return null;
    for (const meta of doc.querySelectorAll('meta[property="og:url" i], meta[name="og:url" i]')) {
      if (!matchesUrl(meta.getAttribute("content"))) return null;
    }

    const main = only(doc, "main");
    const article = only(doc, "article");
    if (!main || main.parentElement !== doc.body || !article || article.parentElement !== main) return null;
    const time = only(article, "time");
    if (!time?.getAttribute("datetime")?.trim() || only(article, ":scope > div > a[href]") !== time.parentElement) return null;
    const href = time.parentElement.getAttribute("href");
    if (!matchesPath(href) && !matchesUrl(href)) return null;

    const list = only(article, "ul");
    const heading = only(article, "h1");
    if (!list?.matches("ul._a9z6") || list.parentElement !== article || !heading?.matches("h1._ap3a")) return null;
    const first = list.firstElementChild;
    const wrapper = heading.parentElement;
    if (!first?.matches("li") || !wrapper.matches("div._a9zr") || wrapper.parentElement !== first) return null;
    if (!soleContent(first, wrapper) || !soleContent(wrapper, heading)) return null;
    const checked = new Set();
    for (const node of [heading, time]) {
      for (let el = node; el && !checked.has(el); el = el.parentElement) {
        checked.add(el);
        if (el.matches("[hidden], [inert], [aria-hidden], [style]")) return null;
        const css = dom.window.getComputedStyle(el);
        if (css.display === "none" || css.visibility === "hidden" || css.visibility === "collapse" || css.opacity === "0") return null;
      }
    }
    for (const child of heading.childNodes) {
      if (child.nodeType !== 3 && !(child.nodeName === "BR" && !child.attributes.length)) return null;
    }
    return cut(blockText(heading, maxChars), maxChars) || null;
  } finally {
    dom.window.close();
  }
}
