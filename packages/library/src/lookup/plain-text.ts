/**
 * A title or a name from a lookup service as plain text (FR-1038). Crossref asks publishers to keep the face markup of a
 * title (b, i, u, ovl, sup, sub, scp, tt), its formulas (MathML) and coded signs ("&amp;"); OpenAlex passes them on. A
 * "<" that begins no such tag is the title's own ("p < .05").
 */
import { normalizeTitle } from "@ao/core";
import { clean, decodeEntities } from "../extract/names.js";

/** Group 1: an end tag's slash. Group 2: sub or sup. Group 3: any other face tag, or a formula as a whole. */
const TAG =
  /<(\/?)(?:(su[bp])|(b|i|u|ovl|scp|tt|(?:mml:)?math)|mml:[a-z][\w-]*|m(?:i|n|o|s|text|row|frac|sqrt|root|style|sub|sup|subsup|under|over|underover|multiscripts|prescripts|table|tr|td|space|padded|phantom|fenced|enclose|error|action))(?:\s+[\w:.-]+\s*=\s*(?:"[^"<>]*"|'[^'<>]*'))*\s*\/?>/giu;
const WORD_END = /[\p{L}\p{M}\p{N}&]$/u;
const WORD_START = /^[\p{L}\p{N}&]/u;
/** Scripts written without blanks. */
export const NO_SPACE = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/**
 * The text without the tags. Crossref drops the blanks around a tag ("The Chinese<i>Hukou</i>System"): between two words
 * (and after a comma or the like) a tag becomes `between`. A sub or sup hangs on what stands before it ("H<sub>2</sub>O").
 */
function withoutTags(s: string, between: string): string {
  const out: string[] = [];
  let before = "";
  let pos = 0;
  let blank = false;
  let hangs = false;
  const add = (text: string) => {
    if (!text) return;
    const words = WORD_END.test(before) ? WORD_START.test(text) : /[,;:!?]$/u.test(before) && /^\p{L}/u.test(text);
    if (blank && !hangs && words && !NO_SPACE.test(before) && !NO_SPACE.test(text.slice(0, 2))) out.push(between);
    out.push(text);
    before = text.slice(-2);
    blank = hangs = false;
  };
  for (const m of s.matchAll(TAG)) {
    add(s.slice(pos, m.index));
    pos = m.index + m[0].length;
    if (m[2]) hangs ||= !m[1];
    else if (m[3]) blank = true;
  }
  add(s.slice(pos));
  return out.join("");
}

/** Stands where a tag was between two words, until it is known whether they are one (a private-use character). */
const MARK = "\uE000";
/** Most parts of one word that tags have cut it into. */
const MAX_PARTS = 8;

/**
 * Whether `a` and `b`, parted by a tag only, may be one word. Not where a small letter meets a capital: a file's own title
 * may have lost its blanks as Crossref's did ("The ChineseHukouSystem"), so it proves nothing there. After "Mc" or "Mac" it
 * does: a name is written so. (`a`: the parts of the word so far.)
 */
const mayBeOne = (a: string, b: string) => /[\p{L}\p{M}\p{N}]$/u.test(a) && /^[\p{L}\p{N}]/u.test(b) && !(/\p{Ll}\p{M}*$/u.test(a) && /^\p{Lu}/u.test(b) && !/(?:^|\P{L})Ma?c$/u.test(a));

/** The marks as blanks, but none within a word that `known` writes as one ("Latin<i>x</i>" beside "Latinx"). */
function withBlanks(s: string, known: ReadonlySet<string>): string {
  const whole = (parts: string[]): string => {
    const out: string[] = [];
    for (let i = 0; i < parts.length; ) {
      // Only letters and digits make one word ("Race &<i>Class</i>" is no "class").
      let n = 1;
      while (n < MAX_PARTS && i + n < parts.length && mayBeOne(parts.slice(i, i + n).join(""), parts[i + n]!)) n++;
      while (n > 1 && !known.has(normalizeTitle(parts.slice(i, i + n).join("")))) n--;
      out.push(parts.slice(i, i + n).join(""));
      i += n;
    }
    return out.join(" ");
  };
  return s
    .split(/(\s+)/u)
    .map((w) => (w.includes(MARK) ? whole(w.split(MARK)) : w))
    .join("");
}

function plain(raw: string, between: string): string {
  // Twice: a sign or a tag may have been coded once more ("&amp;amp;", "&lt;i&gt;").
  let s = raw;
  for (let i = 0; i < 2 && s.includes("&"); i++) s = decodeEntities(withoutTags(s, between));
  return withoutTags(s, between);
}

/** `words`: what the item's own title or the typed line says; a word it writes as one is not cut where a tag stood in it. */
export function plainText(raw: string, words?: string): string {
  if (!words) return clean(plain(raw, " "));
  return clean(withBlanks(plain(raw, MARK), new Set(normalizeTitle(words).split(" "))));
}

/** A person's name: a tag inside it is no blank ("M<scp>c</scp>Rivers"). */
export const plainName = (raw: string): string => clean(plain(raw, ""));
