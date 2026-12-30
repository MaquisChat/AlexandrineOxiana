import { describe, expect, it } from "vitest";
import { pseudonymize } from "./naming.js";
import { hitsBy, nameForms, scrubNames, type Hit, type NameForm, type NameSet, type ScrubOptions } from "./participant-names.js";

/**
 * FR-678: which names are tried at a place in the text is chosen by a tree over the names' units. These tests hold
 * (1) the cost: many names that share a first unit no longer cost each place of the text their number, and
 * (2) the result: the tree finds, for every text, exactly the hits of the old way (every name of the first unit
 *     tried), which stays in the file as the reference (`hitsBy(…, "scan")`).
 * Which of two names that tie gives the code (FR-1236 (4)) is held in two places: the cases made by hand say the
 * rule (the first of the map), and the seeded comparison of ties ("FR-1236", below the random comparison) holds that
 * the tree and the reference agree on thousands of them; the random comparison of seed 678 does not hold it.
 */

/**
 * This thread's processor time in milliseconds, as packages/library/tests/thread-cpu.ts counts it (see its header
 * for why neither elapsed time nor `process.cpuUsage()` will do on a shared machine). Written here again because
 * that helper lies in another package.
 */
function threadCpu(): () => number {
  const start = process.threadCpuUsage();
  return () => {
    const spent = process.threadCpuUsage(start);
    return (spent.user + spent.system) / 1000;
  };
}

// FR-1290 (1): holds the copy of the clock above. The same block stands in naming.test.ts and in participant-names.compare.test.ts.
describe("threadCpu, this file's copy of the clock", () => {
  it("counts the thread's own work in milliseconds, from where it was started", () => {
    const before = process.threadCpuUsage();
    const own = threadCpu();
    const from = process.threadCpuUsage();
    let d = process.threadCpuUsage(from);
    while (d.user + d.system < 200_000) d = process.threadCpuUsage(from); // 200 ms of work, whatever else runs
    const ownMs = own();
    const around = process.threadCpuUsage(before);
    expect(ownMs).toBeGreaterThanOrEqual(200);
    expect(ownMs).toBeLessThan(400); // a clock that says twice the truth says 400 or more
    // The clock was started between `before` and `from` and read between `d` and `around`, so its answer lies
    // between those two, which are equal or a step of the thread clock apart, seldom two (Linux moves it in steps of up to a few milliseconds; about 4 ms where measured): a clock that is a little fast or slow is caught too; in a run where a step falls between the two, only an error of about 2 per cent or more for each such step.
    expect(ownMs).toBeGreaterThanOrEqual((d.user + d.system) / 1000);
    expect(ownMs).toBeLessThanOrEqual((around.user + around.system) / 1000);
    // The thread has now worked 200 ms or more: a clock started here has seen none of it.
    expect(threadCpu()()).toBeLessThan(100);
  }, 120_000);

  it("does not count the time the thread waits", () => {
    const own = threadCpu();
    const woken = Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); // 300 ms asleep, no work
    const ownMs = own();
    expect(woken).toBe("timed-out");
    expect(ownMs).toBeLessThan(100);
  }, 120_000);
});

/** The measured times, printed for the record of a run. */
const tell = (...ms: number[]): void => console.log(`[fr678] ${expect.getState().currentTestName}: ${ms.map((m) => Math.round(m)).join(", ")} ms`);

const code = (k: number): string => `P-${String(k).padStart(4, "0")}`;
/** 2,000 different characters, none of them 王 (U+738B) or 小 (U+5C0F). */
const other = (k: number): string => String.fromCodePoint(0x4e00 + k);
/** Hangul syllables without a final consonant. */
const syl = (k: number): string => String.fromCodePoint(0xac00 + 28 * k);

function wangMap(count: number): Map<string, string> {
  const map = new Map<string, string>();
  for (let k = 0; k < count; k++) map.set(`王${other(k)}`, code(k));
  return map;
}

describe("FR-678: names that share a first unit do not cost each place of the text their number", () => {
  it("2,000 names beginning 王 over a run of 200,000 王", () => {
    const map = wangMap(2_000);
    const text = "王".repeat(200_000);
    pseudonymize("warm up", map); // the one build of the map's forms, apart from the matching
    const spent = threadCpu();
    const out = pseudonymize(text, map);
    const ms = spent();
    tell(ms);
    expect(out).toBe(text);
    // Measured on the machine this was written on: about 6,700 ms with every name tried, about 80 ms with the tree.
    expect(ms).toBeLessThan(1_500);
  }, 120_000);

  it("the same names are found where they stand: at the start, in the middle and as the very last two characters", () => {
    const map = wangMap(2_000);
    const run = "王".repeat(50_000);
    const text = `王${other(7)}${run}王${other(1_999)}${run}王${other(0)}`;
    pseudonymize("warm up", map);
    const spent = threadCpu();
    const out = pseudonymize(text, map);
    const ms = spent();
    tell(ms);
    expect(out).toBe(`${code(7)}${run}${code(1_999)}${run}${code(0)}`);
    expect(ms).toBeLessThan(1_000); // about 4,000 ms with every name tried, about 60 ms with the tree
  }, 120_000);

  it("two shared units: 2,000 names beginning 王小 over 王小王小…", () => {
    const map = new Map<string, string>();
    for (let k = 0; k < 2_000; k++) map.set(`王小${other(k)}`, code(k));
    const run = "王小".repeat(15_000);
    const text = `${run}王小${other(1_234)}${run}`;
    pseudonymize("warm up", map);
    const spent = threadCpu();
    const out = pseudonymize(text, map);
    const ms = spent();
    tell(ms);
    expect(out).toBe(`${run}${code(1_234)}${run}`);
    expect(ms).toBeLessThan(500); // about 1,700 ms with every name tried, about 40 ms with the tree
  }, 120_000);

  it("a shared first word: 2,000 names 'Maria FamilyN' over 'maria and maria and …'", () => {
    const map = new Map<string, string>();
    for (let k = 0; k < 2_000; k++) map.set(`Maria Family${k}`, code(k));
    const run = "maria and ".repeat(20_000);
    const text = `${run}MARIA, family77 ${run}Family1999 Maria`;
    pseudonymize("warm up", map);
    const spent = threadCpu();
    const out = pseudonymize(text, map);
    const ms = spent();
    tell(ms);
    expect(out).toBe(`${run}${code(77)} ${run}${code(1_999)}`);
    expect(ms).toBeLessThan(500); // about 2,600 ms with every name tried, about 45 ms with the tree
  }, 120_000);

  it("Hangul written apart: 2,000 names '김 XY' over '김 가 김 가 …' and, by the prefix rule, over '김 가나의 …'", () => {
    const map = new Map<string, string>();
    for (let k = 0; k < 2_000; k++) map.set(`김 ${syl(k % 40)}${syl(Math.floor(k / 40))}`, code(k));
    const gana = 42 * 40; // "김 가나": 가 is syl(0), 나 is syl(42)
    expect(`김 ${syl(0)}${syl(42)}`).toBe("김 가나");
    pseudonymize("warm up", map);
    const apart = "김 가 ".repeat(20_000);
    const spentApart = threadCpu();
    const outApart = pseudonymize(apart, map);
    const msApart = spentApart();
    tell(msApart);
    expect(outApart).toBe(apart);
    expect(msApart).toBeLessThan(500); // the two texts together about 1,600 ms with every name tried; about 35 and 15 ms with the tree
    const longer = "김 가나의 ".repeat(5_000);
    const spentLonger = threadCpu();
    const outLonger = pseudonymize(longer, map);
    const msLonger = spentLonger();
    tell(msLonger);
    expect(outLonger).toBe(`${code(gana)}의 `.repeat(5_000));
    expect(msLonger).toBeLessThan(500);
  }, 120_000);

  it("the reference is still the old way: on 2,000 names 王X over 20,000 王 it spends at least five times the tree's time", () => {
    const names: NameSet = { map: wangMap(2_000) };
    const text = "王".repeat(20_000);
    hitsBy("warm up", names, {}, "tree");
    const spentTree = threadCpu();
    const tree = hitsBy(text, names, {}, "tree");
    const msTree = spentTree();
    const spentScan = threadCpu();
    const scan = hitsBy(text, names, {}, "scan");
    const msScan = spentScan();
    tell(msTree, msScan);
    expect(tree).toEqual([]);
    expect(scan).toEqual([]);
    expect(msScan).toBeGreaterThanOrEqual(200);
    expect(msScan).toBeGreaterThanOrEqual(5 * msTree);
  }, 120_000);

  it("the reference is the old way in the second reading too, of a text inside a bidi override", () => {
    // Read as written the text holds no name's first word ("airam", "dna"); only the reversed reading of the
    // override's content ("maria and maria and … maria family77") meets the 4,000 names that begin "maria".
    // So the time of the reference here is the time of that second reading alone. (4,000 names, not 2,000: both
    // ways read and reverse the text, which is most of the tree's time; measured about 150 ms against 2,500 ms.)
    const map = new Map<string, string>();
    for (let k = 0; k < 4_000; k++) map.set(`Maria Family${k}`, code(k));
    const names: NameSet = { map };
    const shown = `${"maria and ".repeat(20_000)}maria family77`;
    const text = `\u202E${[...shown].reverse().join("")}`;
    hitsBy("warm up", names, {}, "tree");
    const spentTree = threadCpu();
    const tree = hitsBy(text, names, {}, "tree");
    const msTree = spentTree();
    const spentScan = threadCpu();
    const scan = hitsBy(text, names, {}, "scan");
    const msScan = spentScan();
    tell(msTree, msScan);
    expect(tree).toEqual([{ start: 1, end: 15, code: code(77) }]);
    expect(scan).toEqual(tree);
    expect(msScan).toBeGreaterThanOrEqual(200);
    expect(msScan).toBeGreaterThanOrEqual(5 * msTree);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------------------------
// The comparison: the tree against the reference, on texts and names made from a small alphabet, so that shared
// first units, shared longer beginnings, names that begin other names and ties happen all the time.

/** A seeded generator of its own (mulberry32): the cases are the same in every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const SEED = 678;
/** The number of name sets drawn; each is compared on TEXTS_PER_CASE texts. */
const CASES = 5_000;
const TEXTS_PER_CASE = 4;

const CJK = ["王", "小", "明", "山", "田"];
const HANGUL = ["김", "민", "수", "의"];
const JAMO = ["ㄱ", "ㅏ"];
const LATIN = ["a", "b", "c", "d", "Ana", "bel", "maria", "lópez", "MARIA", "López", "A", "B"];
const DIGITS = ["1", "2", "24"];
const SEPARATORS = [" ", " ", " ", " ", ",", ".", "_", "@", ", "];
const SOFT = ["\u200B", "\u00AD", "\u2068", "\u2069", "\u3164"];
const RLO = "\u202E";
const PDF = "\u202C";
const SOFT_ANY = /[\u200B\u00AD\u2068\u2069\u3164]/u;
const HANGUL_CHAR = /\p{Script=Hangul}/u;

interface Draw {
  next: () => number;
  int: (lo: number, hi: number) => number;
  of: <T>(list: readonly T[]) => T;
  chance: (p: number) => boolean;
}
function draw(seed: number): Draw {
  const next = seeded(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  return { next, int, of: (list) => list[int(0, list.length - 1)]!, chance: (p) => next() < p };
}

/** One word: one to three pieces of one script (Latin with a digit now and then). */
function word(d: Draw): string {
  const kind = d.next();
  if (kind < 0.3) return Array.from({ length: d.int(1, 3) }, () => d.of(CJK)).join("");
  if (kind < 0.55) return Array.from({ length: d.int(1, 3) }, () => d.of(d.chance(0.1) ? JAMO : HANGUL)).join("");
  if (kind < 0.62) return d.of(DIGITS);
  const w = Array.from({ length: d.int(1, 2) }, () => d.of(LATIN)).join("");
  return d.chance(0.15) ? w + d.of(DIGITS) : w;
}

/** Soft characters put inside `s` here and there. */
function softened(d: Draw, s: string, p: number): string {
  const cps = [...s];
  return cps.map((c, k) => (k > 0 && d.chance(p) ? d.of(SOFT) + c : c)).join("");
}

function name(d: Draw, maxWords: number): string {
  const ws = Array.from({ length: d.int(1, maxWords) }, () => word(d));
  let s = ws.join(d.chance(0.85) ? " " : d.of([",", ".", "_", ", "]));
  if (d.chance(0.08)) s = `@${s}`;
  if (d.chance(0.05)) s = softened(d, s, 0.3);
  return s;
}

interface Case {
  names: NameSet;
  kind: string;
  opts: ScrubOptions;
  optKind: string;
  /** The names as written, for making texts that hold them. */
  written: string[];
}

function makeCase(d: Draw): Case {
  const big = d.chance(0.06);
  const count = big ? d.int(7, 40) : d.int(1, 6);
  const maxWords = big ? 5 : 3;
  const repeated = d.chance(0.5) ? d.int(2, 3) : 0;
  const map = new Map<string, string>();
  const written: string[] = [];
  for (let k = 0; k < count; k++) {
    const n = name(d, maxWords);
    map.set(n, repeated ? code(d.int(1, repeated)) : code(k + 1));
    written.push(n);
  }
  const forms: NameForm[] = [];
  const creators = d.int(1, 3);
  const formTexts: string[] = [];
  for (let k = 0; k < creators; k++) {
    const given = name(d, 2);
    const family = name(d, 2);
    const handle = d.chance(0.3) ? `@${word(d)}` : undefined;
    forms.push(...nameForms({ given, family, ...(handle ? { handle } : {}) }, repeated ? code(d.int(1, repeated)) : code(50 + k)));
    formTexts.push(`${given} ${family}`, given, family, ...(handle ? [handle] : []));
  }
  const kinds = ["map", "forms", "both"] as const;
  const kind = d.of(kinds);
  const whole = d.chance(0.5);
  const names: NameSet = {
    ...(kind !== "forms" ? { map } : {}),
    ...(kind !== "map" ? { forms } : {}),
    ...(whole ? { noSingleNames: true } : {}),
  };
  const own = new Set([code(d.int(1, 3)), code(50)]);
  const cut = d.int(0, 12);
  const optSets: Array<[string, ScrubOptions]> = [
    ["plain", {}],
    ["floor", { bareMinLength: 4 }],
    ["floor+own", { bareMinLength: 4, own }],
    ["splitDigits", { splitDigits: true }],
    ["own", { own }],
    ["runSpan none", { runSpan: () => false }],
    // As citations ask (csl-map.ts, R437 a): a run counts only where its span crosses a place in the text.
    ["runSpan by span", { runSpan: (start, end) => start < cut && end > cut + 1 }],
  ];
  const [optKind, opts] = d.of(optSets);
  return {
    names,
    kind: `${kind}${whole ? ", no single names" : ""}`,
    opts,
    optKind,
    written: [...(kind !== "forms" ? written : []), ...(kind !== "map" ? formTexts : [])],
  };
}

/** A name as a text may say it: as written, turned round, run together, with soft characters, with a Hangul ending. */
function said(d: Draw, n: string): string {
  let ws = n.split(/[ ,._]+/u).filter(Boolean);
  const how = d.next();
  if (how < 0.2 && ws.length > 1) ws = [...ws.slice(1), ws[0]!];
  else if (how < 0.3) ws = [...ws].reverse();
  let s = how >= 0.3 && how < 0.5 ? n : ws.join(d.chance(0.25) ? "" : d.chance(0.3) ? d.of(SOFT) : d.of(SEPARATORS));
  if (d.chance(0.3)) s = softened(d, s, 0.4);
  if (d.chance(0.25)) s += d.of(["의", "의김", "수", "ㄱ"]);
  if (d.chance(0.1)) s = s.toUpperCase();
  return s;
}

function makeText(d: Draw, c: Case): string {
  let out = "";
  const chunks = d.int(1, 14);
  for (let k = 0; k < chunks; k++) {
    const what = d.next();
    let chunk: string;
    if (what < 0.45 && c.written.length) chunk = said(d, d.of(c.written));
    else if (what < 0.5 && c.written.length) chunk = RLO + [...said(d, d.of(c.written))].reverse().join("") + (d.chance(0.7) ? PDF : "");
    else chunk = d.chance(0.2) ? softened(d, word(d), 0.5) : word(d);
    const between = d.next();
    out += chunk + (between < 0.6 ? d.of(SEPARATORS) : between < 0.8 ? d.of(SOFT) : between < 0.9 ? "" : d.of(SEPARATORS) + d.of(SOFT));
  }
  // The last chunk now and then ends the text with nothing after it.
  return d.chance(0.5) ? out.trimEnd().replace(/[\u200B\u00AD\u2068\u2069\u3164,._@ ]+$/u, "") : out;
}

describe("FR-678: the tree finds exactly what trying every name of the first unit finds", () => {
  it(`${CASES * TEXTS_PER_CASE} comparisons from seed ${SEED}`, () => {
    const d = draw(SEED);
    const byOpt = new Map<string, number>();
    const byKind = new Map<string, number>();
    let comparisons = 0;
    let withHit = 0;
    let withTwo = 0;
    let hangulPrefix = 0; // a hit of two or more words that ends inside a run of Hangul (R380, the last word as a prefix)
    let acrossSoft = 0; // a hit whose span holds a soft character
    let override = 0; // a text with a bidi override in which a name is found
    const spent = threadCpu();
    for (let k = 0; k < CASES; k++) {
      const c = makeCase(d);
      for (let t = 0; t < TEXTS_PER_CASE; t++) {
        const text = makeText(d, c);
        const tree = hitsBy(text, c.names, c.opts, "tree");
        const scan = hitsBy(text, c.names, c.opts, "scan");
        if (JSON.stringify(tree) !== JSON.stringify(scan)) {
          // Said with the case, so that a difference can be read: `toEqual` alone would not show the names.
          expect({ text, names: c.names, opts: c.optKind, hits: tree }).toEqual({ text, names: c.names, opts: c.optKind, hits: scan });
        }
        comparisons++;
        byOpt.set(c.optKind, (byOpt.get(c.optKind) ?? 0) + 1);
        byKind.set(c.kind, (byKind.get(c.kind) ?? 0) + 1);
        if (tree.length) withHit++;
        if (tree.length >= 2) withTwo++;
        if (tree.length && text.includes(RLO)) override++;
        const prefixHit = (h: Hit) =>
          h.end < text.length && HANGUL_CHAR.test(text[h.end]!) && HANGUL_CHAR.test(text[h.end - 1]!) && /[ ,._@]/u.test(text.slice(h.start, h.end));
        if (tree.some(prefixHit)) hangulPrefix++;
        if (tree.some((h) => SOFT_ANY.test(text.slice(h.start, h.end)))) acrossSoft++;
      }
    }
    const ms = spent();
    const counts = { comparisons, withHit, withTwo, hangulPrefix, acrossSoft, override, ms: Math.round(ms), byOpt: Object.fromEntries(byOpt), byKind: Object.fromEntries(byKind) };
    console.log(`[fr678] ${JSON.stringify(counts)}`);
    // Not empty-handed: floors far below what the seed gives (printed above), in proportion to the number of cases.
    const part = (share: number) => Math.floor(comparisons * share);
    expect(comparisons).toBe(CASES * TEXTS_PER_CASE);
    expect(withHit).toBeGreaterThanOrEqual(part(0.4));
    expect(withTwo).toBeGreaterThanOrEqual(part(0.3));
    expect(hangulPrefix).toBeGreaterThanOrEqual(part(0.03));
    expect(acrossSoft).toBeGreaterThanOrEqual(part(0.25));
    expect(override).toBeGreaterThanOrEqual(part(0.15));
    expect(byOpt.size).toBe(7);
    for (const n of byOpt.values()) expect(n).toBeGreaterThanOrEqual(part(0.1));
    expect(byKind.size).toBe(6);
    for (const n of byKind.values()) expect(n).toBeGreaterThanOrEqual(part(0.12));
  }, 600_000);
});

// FR-1236 (4): the order among ties. Where two names of one first unit read the same letters with the same end and
// the same number of units, the order in which they are tried gives the code. The comparison above hardly ever draws
// such a tie with two different codes (the tree's sort back into the list's order can be turned round or removed
// and it stays green), so this generator makes them on purpose: one run of letters joined by soft characters, cut
// into words in several ways, each cut another participant. Every case is compared with the map in its order and
// with its entries in reverse order. A seed of its own: the cases of seed 678 above are not moved.
const TIE_SEED = 1236;
const TIE_CASES = 12_000;
const TIE_ALPHABETS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["latin", ["a", "b", "c", "d", "e"]],
  ["hangul", HANGUL],
  ["latin and digits", ["a", "b", "1", "2"]],
  // A last word of Hangul alone is also tried by the Hangul prefix rule, a mixed one is not: ties between the two.
  ["hangul and latin", ["김", "민", "a", "b"]],
];

/** `letters` cut into `k` words at random places. */
function cutInto(d: Draw, letters: readonly string[], k: number): string[] {
  const places = new Set<number>();
  while (places.size < k - 1) places.add(d.int(1, letters.length - 1));
  const out: string[] = [];
  let w = "";
  letters.forEach((c, i) => {
    if (places.has(i)) {
      out.push(w);
      w = "";
    }
    w += c;
  });
  out.push(w);
  return out;
}

describe("FR-1236: among names that tie, the tree gives the code the reference gives, in both orders of the map", () => {
  it(`${TIE_CASES} cases of names cut from the same soft-joined letters, from seed ${TIE_SEED}`, () => {
    const d = draw(TIE_SEED);
    const own = new Set([code(1)]);
    const optSets: Array<[string, ScrubOptions]> = [
      ["plain", {}],
      ["splitDigits", { splitDigits: true }],
      ["floor", { bareMinLength: 4 }],
      ["own", { own }],
      ["runSpan none", { runSpan: () => false }],
    ];
    const same = (a: Hit[], b: Hit[]): boolean => JSON.stringify(a) === JSON.stringify(b);
    const count = (m: Map<string, number>, key: string): void => void m.set(key, (m.get(key) ?? 0) + 1);
    const cases = new Map<string, number>(); // by alphabet, by option set, by shape of the text
    const deciding = new Map<string, number>();
    let all = 0;
    let decides = 0; // the two orders of the map give different hits by the reference: a tie that gives the code
    let draws = 0;
    const spent = threadCpu();
    while (all < TIE_CASES) {
      draws++;
      const [alphabet, letters] = d.of(TIE_ALPHABETS);
      const run = Array.from({ length: d.int(3, 7) }, () => d.of(letters));
      const first = run.slice(0, d.int(1, 2));
      const rest = run.slice(first.length);
      if (rest.length < 3) continue; // too few letters for two different cuts
      const k = d.int(2, Math.min(4, rest.length - 1));
      const written: string[] = [];
      const cuts = d.int(2, 4);
      for (let m = 0; m < cuts; m++) written.push([first.join(""), ...cutInto(d, rest, k)].join(" "));
      // Now and then a name of another number of words, which no tie is with.
      if (d.chance(0.3)) written.push([first.join(""), ...cutInto(d, rest, d.int(1, rest.length))].join(" "));
      const entries = [...new Set(written)].map((n, i): [string, string] => [n, code(i + 1)]);
      const joined = d.chance(0.3) ? `${first.join("")} ${rest.join(d.of(SOFT))}` : run.join(d.of(SOFT));
      const shape = d.next();
      let body = joined;
      let shapeKind = "plain text";
      if (shape < 0.1) {
        body = RLO + [...joined].reverse().join("") + PDF;
        shapeKind = "bidi override";
      } else if (shape < 0.2 && alphabet === "hangul") {
        body = `${joined}의`;
        shapeKind = "hangul ending";
      }
      const text = `${d.chance(0.5) ? "x " : ""}${body}${d.chance(0.5) ? " y" : ""}`;
      const [optKind, opts] = d.of(optSets);
      const hits: Hit[][] = [];
      for (const order of [entries, [...entries].reverse()]) {
        const names: NameSet = { map: new Map(order) };
        const tree = hitsBy(text, names, opts, "tree");
        const scan = hitsBy(text, names, opts, "scan");
        if (!same(tree, scan)) {
          // Said with the case, so that a difference can be read.
          expect({ text, names: order, opts: optKind, hits: tree }).toEqual({ text, names: order, opts: optKind, hits: scan });
        }
        hits.push(scan);
      }
      all++;
      const keys = [alphabet, optKind, shapeKind];
      for (const key of keys) count(cases, key);
      if (!same(hits[0]!, hits[1]!)) {
        decides++;
        for (const key of keys) count(deciding, key);
      }
    }
    const ms = spent();
    console.log(
      `[fr1236] ${JSON.stringify({ cases: all, draws, decides, ms: Math.round(ms), byKind: Object.fromEntries(cases), deciding: Object.fromEntries(deciding) })}`,
    );
    // Not empty-handed: floors far below what the seed gives (printed above), in proportion.
    expect(all).toBe(TIE_CASES);
    expect(decides).toBeGreaterThanOrEqual(Math.floor(all * 0.4));
    expect(cases.size).toBe(TIE_ALPHABETS.length + optSets.length + 3);
    for (const [key, n] of cases) {
      expect(n, key).toBeGreaterThanOrEqual(key === "hangul ending" ? 200 : key === "bidi override" ? 600 : 1_500);
      expect(deciding.get(key) ?? 0, key).toBeGreaterThanOrEqual(Math.floor(n * 0.3));
    }
  }, 600_000);
});

describe("FR-678: cases made by hand, the tree and the reference alike", () => {
  const both = (text: string, names: NameSet, opts: ScrubOptions = {}): Hit[] => {
    const tree = hitsBy(text, names, opts, "tree");
    expect(tree).toEqual(hitsBy(text, names, opts, "scan"));
    return tree;
  };
  const Z = "\u200B";

  it("a tie decides the code: two names of three words read from the same soft-joined letters, the first of the map wins", () => {
    // "a​b​c​d" is "a b cd" and also "a bc d": the same end, the same number of words.
    const text = `a${Z}b${Z}c${Z}d`;
    const one = new Map([["a b cd", "P-001"], ["a bc d", "P-002"]]);
    const two = new Map([["a bc d", "P-002"], ["a b cd", "P-001"]]);
    expect(both(text, { map: one })).toEqual([{ start: 0, end: text.length, code: "P-001" }]);
    expect(both(text, { map: two })).toEqual([{ start: 0, end: text.length, code: "P-002" }]);
    expect(scrubNames(`x ${text} y`, { map: one })).toBe("x P-001 y");
    expect(scrubNames(`x ${text} y`, { map: two })).toBe("x P-002 y");
  });

  it("more ties, each in both orders of the map", () => {
    const ties: Array<[text: string, first: string, second: string]> = [
      [`a${Z}b${Z}c`, "a b c", "a bc"], // not a tie: three words win over two
      [`ana${Z}bel${Z}a${Z}b`, "ana bela b", "ana bel ab"],
      [`x${Z}a${Z}b${Z}c${Z}d${Z}e`, "x a bc de", "x ab c de"],
      [`x${Z}a${Z}b${Z}c${Z}d${Z}e`, "x ab cd e", "x a bcd e"],
      [`maria${Z}lo${Z}pez${Z}a`, "maria lo peza", "maria lopez a"],
      [`m a${Z}b${Z}c${Z}d`, "m a bcd", "m abc d"],
      [`m a${Z}b${Z}c${Z}d`, "m ab cd", "m a bcd"],
      [`1${Z}a${Z}b${Z}2`, "1 a b2", "1 ab 2"],
      [`a${Z}b${Z}c${Z}d${Z}e${Z}f`, "a b cdef", "a bcde f"],
      [`a${Z}b${Z}c${Z}d${Z}e${Z}f`, "a bc def", "a bcd ef"],
    ];
    for (const [text, first, second] of ties) {
      const threeWins = first === "a b c";
      const ab = both(text, { map: new Map([[first, "P-001"], [second, "P-002"]]) });
      const ba = both(text, { map: new Map([[second, "P-002"], [first, "P-001"]]) });
      expect(ab).toEqual([{ start: 0, end: text.length, code: "P-001" }]);
      expect(ba).toEqual([{ start: 0, end: text.length, code: threeWins ? "P-001" : "P-002" }]);
    }
  });

  it("a longer word read across a soft boundary is not passed by for the shorter one found first", () => {
    const map = new Map([["Ana Bel", "P-001"], ["Ana Belén Ruiz", "P-002"]]);
    expect(scrubNames(`Ana Bel${Z}én Ruiz`, { map })).toBe("P-002");
    expect(both(`Ana Bel${Z}én Ruiz`, { map })).toHaveLength(1);
    expect(scrubNames(`Ana Bel${Z}én Ruis`, { map })).toBe(`P-001${Z}én Ruis`);
    both(`Ana Bel${Z}én Ruis`, { map });
  });

  it("Korean: the last word of a name written apart begins a longer run, also across a soft boundary and a filler", () => {
    const map = new Map([["김 민수", "P-001"], ["김 민", "P-002"], ["김 수민 의", "P-003"]]);
    expect(scrubNames("김 민수의 책", { map })).toBe("P-001의 책");
    expect(scrubNames("김 민수는", { map })).toBe("P-001는");
    expect(scrubNames("김 민\u3164수의", { map })).toBe("P-001의");
    expect(scrubNames(`김 민수${Z}의`, { map })).toBe(`P-001${Z}의`);
    expect(scrubNames("김 민의", { map })).toBe("P-002의");
    expect(scrubNames("김 수민 의견", { map })).toBe("P-003견"); // the last word of a name of several syllables, however short
    for (const t of ["김 민수의 책", "김 민수는", "김 민\u3164수의", `김 민수${Z}의`, "김 민의", "김 수민 의견", "김 수민 의", "ㄱ 김 민수ㅏ"]) both(t, { map });
  });

  it("a name's last unit at the very end of the text, and a first unit at the last token", () => {
    const map = new Map([["王小明", "P-001"], ["Maria Lopez", "P-002"], ["田", "P-003"], ["Ana", "P-004"]]);
    expect(scrubNames("见 王小明", { map })).toBe("见 P-001");
    expect(scrubNames("with Maria Lopez", { map })).toBe("with P-002");
    expect(scrubNames("with Maria", { map })).toBe("with Maria");
    expect(scrubNames("见 王小", { map })).toBe("见 王小");
    expect(scrubNames("山 田", { map })).toBe("山 P-003");
    expect(scrubNames("and Ana", { map })).toBe("and P-004");
    for (const t of ["见 王小明", "with Maria Lopez", "with Maria", "见 王小", "山 田", "and Ana", "王", "maria"]) both(t, { map });
  });

  it("names that begin other names: the longest read wins, each still found alone", () => {
    const map = new Map([["王", "P-001"], ["王王", "P-002"], ["王王王", "P-003"], ["王王王王 山", "P-004"]]);
    expect(scrubNames("a 王王王 b 王王 c 王 d 王王王王 e 王王王王山", { map })).toBe("a P-003 b P-002 c P-001 d P-003王 e P-004");
    both("a 王王王 b 王王 c 王 d 王王王王 e 王王王王山", { map });
  });

  it("a map's names and a caller's forms keep their own trees: on the same length the map wins", () => {
    const map = new Map([["Maria Lopez", "P-001"], ["Maria Ruiz Soto", "P-003"]]);
    const forms = nameForms("Maria Lopez Ruiz", "P-002");
    expect(scrubNames("Maria Lopez; Maria Lopez Ruiz; Maria Ruiz Soto", { map, forms })).toBe("P-001; P-002; P-003");
    expect(scrubNames("Maria Lopez; Maria Lopez Ruiz; Maria Ruiz Soto", { forms })).toBe("P-002; P-002; Maria Ruiz Soto");
    expect(scrubNames("Maria Lopez; Maria Lopez Ruiz; Maria Ruiz Soto", { map })).toBe("P-001; P-001 P-003 P-003"); // "Ruiz; Maria" is a run of the third name, turned round
    for (const names of [{ map, forms }, { forms }, { map }]) both("Maria Lopez; Maria Lopez Ruiz; Maria Ruiz Soto", names);
  });

  it("a name of 50,000 characters is found (no depth of calls grows with a name's length)", () => {
    const long = "字".repeat(50_000);
    const map = new Map([[long, "P-001"], ["字字山", "P-002"]]);
    const text = `见 ${long} 山 字字山`;
    expect(scrubNames(text, { map })).toBe("见 P-001 山 P-002");
    expect(both(text, { map })).toHaveLength(2);
  }, 120_000);
});
