/**
 * The schema of selectors.json, checked every time the file is loaded (R110). The file is the only
 * place CSS selectors live, so a platform's markup change is fixed by editing it, not the code; a
 * file that does not match this schema is refused as a whole rather than half-used.
 *
 * Hand-written rather than a JSON-Schema library: such libraries compile validators with
 * `new Function`, which the extension's CSP (script-src 'self') forbids.
 */

export const PLATFORMS = ["instagram", "tiktok", "youtube", "generic"] as const;
export type PlatformName = (typeof PLATFORMS)[number];

/** The page kinds each platform's extractor knows. */
export const KINDS: Record<PlatformName, readonly string[]> = {
  instagram: ["post", "profile"],
  tiktok: ["video", "profile"],
  youtube: ["video", "channel"],
  generic: ["page"],
};

export const FIELDS = ["canonicalUrl", "handle", "displayName", "caption", "postedAt", "likes", "comments", "views", "shares", "mediaUrls"] as const;
export type FieldName = (typeof FIELDS)[number];

/** One way of reading a field: the first alternative that yields a valid value wins. */
export interface Alternative {
  /** `{postId}` and `{handle}` stand for the id and the account in the page's address; without it the alternative yields nothing. */
  css: string;
  /** "text" (default) or "attr:<name>" for a safe attribute. */
  read?: string;
  /** A regular expression with one capture group applied to what was read; no match → nothing. */
  pattern?: string;
  /**
   * For markup that names no post and that a move inside the site leaves behind: read only when the page's canonical
   * link, or the address the page was loaded with, names the post that is shown (FR-1082).
   */
  loaded?: boolean;
  /**
   * Several elements may match: the last one's value counts ("last": a page that repeats a head entry), or the value they
   * give counts if it is one and the same ("same": links to one account beside others that the pattern refuses).
   */
  pick?: "last" | "same";
  /** Post links only: the card one stands in. A card that links to channels, none of them the page's own, is passed over. */
  card?: string;
}

export interface PageSelectors {
  fields: Partial<Record<FieldName, Alternative[]>>;
  /** Profile pages: the links to individual posts (profile as I scroll). */
  postLinks?: Alternative[];
}

export interface PlatformSelectors {
  pages: Record<string, PageSelectors>;
}

export interface SelectorsConfig {
  version: 1;
  platforms: Record<PlatformName, PlatformSelectors>;
}

export class SelectorsError extends Error {
  constructor(path: string, problem: string) {
    super(`selectors.json ${path}: ${problem}`);
    this.name = "SelectorsError";
  }
}

const SAFE_ATTRS = new Set(["content", "datetime", "href", "src", "poster", "title", "alt", "aria-label", "itemprop", "dir"]);
const DATA_ATTR = /^data-[a-z0-9-]{1,40}$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function onlyKeys(o: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new SelectorsError(path, `unknown key "${k}"`);
}

/** CSS syntax check where a DOM is available (the page, tests); elsewhere only basic sanity. */
function checkCss(css: string, path: string): void {
  if (css.trim() === "" || css.length > 500) throw new SelectorsError(`${path}.css`, "must be a CSS selector of 1–500 characters");
  if (typeof document !== "undefined" && typeof document.createDocumentFragment === "function") {
    try {
      document.createDocumentFragment().querySelector(css);
    } catch {
      throw new SelectorsError(`${path}.css`, `"${css}" is not a valid CSS selector`);
    }
  }
}

/** Characters tried when asking whether two single-character atoms can match the same thing. */
const SAMPLE_CHARS: string[] = (() => {
  const out: string[] = [];
  for (let c = 0; c < 256; c++) out.push(String.fromCharCode(c));
  for (const c of ["\u0660", "\u2003", "\u2028", "\u3000", "\ufeff", "\u3042", "\u20ac", "\u0430", "\u4e00"]) out.push(c);
  return out;
})();

/** Whether two atoms can match a common character; a group (several characters) is assumed to. */
function atomsOverlap(a: { src: string; group: boolean }, b: { src: string; group: boolean }): boolean {
  if (a.group || b.group) return true;
  let ra: RegExp, rb: RegExp;
  try {
    ra = new RegExp(`^(?:${a.src})$`);
    rb = new RegExp(`^(?:${b.src})$`);
  } catch {
    return true;
  }
  return SAMPLE_CHARS.some((c) => ra.test(c) && rb.test(c));
}

/**
 * Why `src` could backtrack catastrophically, or undefined:
 *  - a backreference;
 *  - a repeated group that contains a quantifier ("(a+)+", "(?:x*)*", "(a{1,5})+", "(a?){25}");
 *  - a repeated group that contains alternation ("(a|aa)+", "(?:\w|\d)+", "(.|\s)*") (R116);
 *  - two adjacent unbounded quantifiers whose atoms can match the same character ("\s*\s*") (R116).
 * Repeated = *, +, {n,}, {n,m} with m > 1, or {n} with n > 1; unbounded = *, + or {n,}.
 *
 * Those rules alone still let polynomial and exponential shapes through (41a I4: "a*b?a*b?a*$",
 * "(?:a*)(?:a*)$", "a?a?…a?aa…a"), because an optional atom or a group hides the overlap. So the
 * work a pattern can ever do is also bounded outright, whatever it is matched against:
 *  - it must start with "^" and have no alternatives (|) outside a group, so it is tried at the
 *    start of the value only (no new attempt at each of up to 20,000 positions);
 *  - it has at most one unbounded quantifier, anywhere (lookarounds included);
 *  - its bounded quantifiers and grouped alternatives allow at most MAX_COMBINATIONS combinations
 *    (a {n,m} counts m − n + 1, a ? counts 2, a group with k alternatives counts k).
 * Backtracking then tries at most input length × MAX_COMBINATIONS configurations from one start:
 * a few milliseconds on the 20,000 characters a pattern sees (MAX_PATTERN_INPUT, R112).
 */
export const MAX_COMBINATIONS = 256;

export function unsafePatternReason(src: string): string | undefined {
  type Frame = { start: number; quantified: boolean; alternation: boolean; alternatives: number; prev?: { src: string; group: boolean } };
  const groups: Frame[] = [{ start: -1, quantified: false, alternation: false, alternatives: 1 }];
  let unboundedCount = 0;
  let combinations = 1;
  const quantifierAt = (i: number): { len: number; repeats: boolean; unbounded: boolean; choices: number } | undefined => {
    const c = src[i];
    if (c === "*" || c === "+") return { len: src[i + 1] === "?" ? 2 : 1, repeats: true, unbounded: true, choices: 1 };
    if (c === "?") return { len: src[i + 1] === "?" ? 2 : 1, repeats: false, unbounded: false, choices: 2 };
    const m = c === "{" ? /^\{(\d+)(,(\d*))?\}\??/.exec(src.slice(i)) : null;
    if (m) {
      const unbounded = m[2] !== undefined && m[3] === "";
      const lo = Number(m[1]);
      const hi = m[2] === undefined ? lo : Number(m[3]);
      return { len: m[0].length, repeats: unbounded || Number(m[3] || m[1]) > 1, unbounded, choices: unbounded ? 1 : Math.max(1, hi - lo + 1) };
    }
    return undefined;
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    const start = i;
    let inner: Frame | undefined; // the group just closed
    if (c === "\\") {
      const n = src[i + 1] ?? "";
      if (/[1-9]/.test(n) || (n === "k" && src[i + 2] === "<")) return "backreferences are not allowed";
      i += 2;
    } else if (c === "[") {
      i++;
      if (src[i] === "^") i++;
      // In JavaScript a "]" right after "[" or "[^" closes the class ("[]" matches nothing, "[^]"
      // anything), unlike POSIX. Refused rather than guessed at (41a N3): a literal "]" is "\]".
      if (src[i] === "]") return "an empty character class ([] or [^]) is not allowed; write a literal ] as \\]";
      while (i < src.length && src[i] !== "]") i += src[i] === "\\" ? 2 : 1;
      if (i >= src.length) return "an unterminated character class is not allowed";
      i++;
    } else if (c === "(") {
      groups.push({ start: i, quantified: false, alternation: false, alternatives: 1 });
      i++;
      const head = /^\?(:|=|!|<=|<!|<[A-Za-z_][A-Za-z0-9_]*>)/.exec(src.slice(i));
      if (head) i += head[0].length;
      continue;
    } else if (c === ")") {
      inner = groups.pop();
      if (!inner || groups.length === 0) return "unbalanced parentheses";
      combinations *= inner.alternatives;
      i++;
    } else {
      i++;
      if (c === "|" || c === "^" || c === "$") {
        const top = groups[groups.length - 1]!;
        if (c === "|") {
          top.alternation = true;
          top.alternatives++;
        }
        top.prev = undefined; // nothing is adjacent across these
        continue;
      }
    }
    const top = groups[groups.length - 1]!;
    const atomStart = inner ? inner.start : start;
    const atom = { src: src.slice(atomStart, i), group: inner !== undefined };
    if (inner) {
      // What the closed group contains is contained by the enclosing one too.
      if (inner.quantified) top.quantified = true;
      if (inner.alternation) top.alternation = true;
    }
    const q = quantifierAt(i);
    if (q) {
      if (q.repeats && inner?.quantified) return "nested quantifiers are not allowed";
      if (q.repeats && inner?.alternation) return "a repeated group with alternatives (|) is not allowed";
      top.quantified = true;
      i += q.len;
      if (q.unbounded) unboundedCount++;
      combinations *= q.choices;
      if (q.unbounded && top.prev && atomsOverlap(top.prev, atom)) return "adjacent unbounded quantifiers over overlapping characters are not allowed";
      top.prev = q.unbounded ? atom : undefined;
    } else {
      top.prev = undefined;
    }
  }
  if (groups.length !== 1) return "unbalanced parentheses";
  if (!src.startsWith("^")) return "a pattern that does not start with ^ is not allowed (it would be tried at every position of the value)";
  if (groups[0]!.alternation) return "alternatives (|) outside a group are not allowed (each would be tried at every position)";
  if (unboundedCount > 1) return "more than one unbounded quantifier (*, + or {n,}) in a pattern is not allowed";
  if (combinations > MAX_COMBINATIONS) return `bounded quantifiers and alternatives allowing more than ${MAX_COMBINATIONS} combinations are not allowed`;
  return undefined;
}

function checkPattern(pattern: string, path: string): void {
  const unsafe = unsafePatternReason(pattern);
  if (unsafe) throw new SelectorsError(`${path}.pattern`, unsafe);
  let re: RegExp;
  try {
    re = new RegExp(pattern);
  } catch {
    throw new SelectorsError(`${path}.pattern`, "is not a valid regular expression");
  }
  // Exactly one capture group: what it captures is the value.
  const groups = new RegExp(`${re.source}|`).exec("")!.length - 1;
  if (groups !== 1) throw new SelectorsError(`${path}.pattern`, "needs exactly one capture group");
}

function alternatives(v: unknown, path: string): Alternative[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > 10) throw new SelectorsError(path, "must be a list of 1–10 alternatives");
  return v.map((a, i) => {
    const p = `${path}[${i}]`;
    if (!isObject(a)) throw new SelectorsError(p, "must be an object");
    onlyKeys(a, ["css", "read", "pattern", "loaded", "pick", "card"], p);
    if (typeof a.css !== "string") throw new SelectorsError(`${p}.css`, "must be text");
    checkCss(a.css, p);
    const out: Alternative = { css: a.css };
    if (a.read !== undefined) {
      if (typeof a.read !== "string") throw new SelectorsError(`${p}.read`, "must be text");
      const attr = a.read.startsWith("attr:") ? a.read.slice(5) : undefined;
      if (a.read !== "text" && !(attr && (SAFE_ATTRS.has(attr) || DATA_ATTR.test(attr)))) throw new SelectorsError(`${p}.read`, `"${a.read}" must be "text" or "attr:" with a plain attribute`);
      out.read = a.read;
    }
    if (a.pattern !== undefined) {
      if (typeof a.pattern !== "string" || a.pattern.length > 300) throw new SelectorsError(`${p}.pattern`, "must be text of at most 300 characters");
      checkPattern(a.pattern, p);
      out.pattern = a.pattern;
    }
    if (a.loaded !== undefined) {
      if (typeof a.loaded !== "boolean") throw new SelectorsError(`${p}.loaded`, "must be true or false");
      out.loaded = a.loaded;
    }
    if (a.pick !== undefined) {
      if (a.pick !== "last" && a.pick !== "same") throw new SelectorsError(`${p}.pick`, 'must be "last" or "same"');
      out.pick = a.pick;
    }
    if (a.card !== undefined) {
      if (typeof a.card !== "string") throw new SelectorsError(`${p}.card`, "must be text");
      checkCss(a.card, `${p}.card`);
      out.card = a.card;
    }
    return out;
  });
}

/** Checks `raw` against the schema; returns it typed, or throws SelectorsError naming the problem. */
export function validateSelectors(raw: unknown): SelectorsConfig {
  if (!isObject(raw)) throw new SelectorsError("(root)", "must be an object");
  onlyKeys(raw, ["$comment", "version", "platforms"], "(root)");
  if (raw.version !== 1) throw new SelectorsError("version", "must be 1");
  if (!isObject(raw.platforms)) throw new SelectorsError("platforms", "must be an object");
  onlyKeys(raw.platforms, PLATFORMS, "platforms");
  const platforms = {} as Record<PlatformName, PlatformSelectors>;
  for (const name of PLATFORMS) {
    const pl = raw.platforms[name];
    const path = `platforms.${name}`;
    if (!isObject(pl)) throw new SelectorsError(path, "is missing");
    onlyKeys(pl, ["pages"], path);
    if (!isObject(pl.pages)) throw new SelectorsError(`${path}.pages`, "must be an object");
    onlyKeys(pl.pages, KINDS[name], `${path}.pages`);
    const pages: Record<string, PageSelectors> = {};
    for (const [kind, pg] of Object.entries(pl.pages)) {
      const pp = `${path}.pages.${kind}`;
      if (!isObject(pg)) throw new SelectorsError(pp, "must be an object");
      onlyKeys(pg, ["fields", "postLinks"], pp);
      if (!isObject(pg.fields)) throw new SelectorsError(`${pp}.fields`, "must be an object");
      onlyKeys(pg.fields, FIELDS, `${pp}.fields`);
      const fields: PageSelectors["fields"] = {};
      for (const [f, alts] of Object.entries(pg.fields)) fields[f as FieldName] = alternatives(alts, `${pp}.fields.${f}`);
      pages[kind] = { fields, ...(pg.postLinks !== undefined ? { postLinks: alternatives(pg.postLinks, `${pp}.postLinks`) } : {}) };
    }
    platforms[name] = { pages };
  }
  return { version: 1, platforms };
}
