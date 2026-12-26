/**
 * A title or a name from a lookup service as plain text (FR-1038). Crossref asks publishers to keep the face markup of a
 * title (b, i, u, ovl, sup, sub, scp, tt), its formulas (MathML) and coded signs ("&amp;"); OpenAlex passes them on. A
 * "<" that begins no such tag is the title's own ("p < .05").
 */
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
 * (and after a comma or the like) a tag becomes a blank. A sub or sup hangs on what stands before it ("H<sub>2</sub>O").
 */
function withoutTags(s: string): string {
  const out: string[] = [];
  let before = "";
  let pos = 0;
  let blank = false;
  let hangs = false;
  const add = (text: string) => {
    if (!text) return;
    const words = WORD_END.test(before) ? WORD_START.test(text) : /[,;:!?]$/u.test(before) && /^\p{L}/u.test(text);
    if (blank && !hangs && words && !NO_SPACE.test(before) && !NO_SPACE.test(text.slice(0, 2))) out.push(" ");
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

export function plainText(raw: string): string {
  // Twice: a sign or a tag may have been coded once more ("&amp;amp;", "&lt;i&gt;").
  let s = raw;
  for (let i = 0; i < 2 && s.includes("&"); i++) s = decodeEntities(withoutTags(s));
  return clean(withoutTags(s));
}
