import { describe, expect, it } from "vitest";
import {
  defaultTemplates,
  derivedFileName,
  encName,
  originalFileName,
  pseudonymize,
  sanitizeSegment,
  sourceFolderName,
  withCollisionSuffix,
} from "./naming.js";
import { creatorNameTexts, likelyPairs, mergeHits, scrubNames, type Hit } from "./participant-names.js";

const bytes = (s: string) => new TextEncoder().encode(s).length;

/**
 * This thread's processor time in milliseconds, as packages/library/tests/thread-cpu.ts counts it (see its header
 * for why neither elapsed time nor `process.cpuUsage()` will do on a shared machine). Written here again because
 * that helper lies in another package. The time limits below count it, so that a busy machine does not turn them
 * red (FR-1279).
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

describe("sourceFolderName", () => {
  it("formats year, creator, title and short id", () => {
    expect(
      sourceFolderName({
        dateOrYear: "2025",
        primaryCreator: "Smith",
        shortTitle: "Title of Article",
        shortId: "a1b2",
      }),
    ).toBe("2025 Smith - Title of Article [a1b2]");
  });

  it("omits a missing date", () => {
    expect(sourceFolderName({ primaryCreator: "Smith", shortTitle: "T", shortId: "a1b2" })).toBe(
      "Smith - T [a1b2]",
    );
  });

  it("uses Unknown for a missing creator", () => {
    expect(sourceFolderName({ dateOrYear: "2025", shortTitle: "T", shortId: "a1b2" })).toBe(
      "2025 Unknown - T [a1b2]",
    );
  });

  it("sanitizes illegal characters in each part", () => {
    expect(
      sourceFolderName({ dateOrYear: "2025", primaryCreator: "A/B", shortTitle: "What?", shortId: "a1b2" }),
    ).toBe("2025 A-B - What- [a1b2]");
  });

  it("honours a custom template", () => {
    expect(
      sourceFolderName(
        { dateOrYear: "2025", primaryCreator: "Smith", shortTitle: "T", shortId: "a1b2" },
        { ...defaultTemplates, sourceFolder: "[{id}] {title}" },
      ),
    ).toBe("[a1b2] T");
  });
});

describe("FR-638: a source's folder never begins with a dot (the Finder would hide it)", () => {
  const TITLE_FIRST = { ...defaultTemplates, sourceFolder: "{title} [{id}]" };
  it("a creator or a title that begins with dots keeps its words, behind a visible mark", () => {
    expect(sourceFolderName({ primaryCreator: ".NET Foundation", shortTitle: "Runtime notes", shortId: "a1b2" })).toBe("_.NET Foundation - Runtime notes [a1b2]");
    expect(sourceFolderName({ shortTitle: ".hidden", shortId: "a1b2" }, TITLE_FIRST)).toBe("_.hidden [a1b2]");
    expect(sourceFolderName({ shortTitle: "...hidden", shortId: "a1b2" }, TITLE_FIRST)).toBe("_...hidden [a1b2]");
  });
  it("a dot inside the name stays as it is", () => {
    expect(sourceFolderName({ dateOrYear: "2025", primaryCreator: "Smith", shortTitle: ".hidden", shortId: "a1b2" })).toBe("2025 Smith - .hidden [a1b2]");
  });
  it("a title made only of dots gets the fallback name", () => {
    expect(sourceFolderName({ shortTitle: "...", shortId: "a1b2" }, TITLE_FIRST)).toBe("_ [a1b2]");
  });
  it("two names that now meet are kept apart by the collision rule; the original inside is named after the folder", () => {
    const a = sourceFolderName({ shortTitle: ".x", shortId: "a1b2" }, TITLE_FIRST);
    const b = sourceFolderName({ shortTitle: "_.x", shortId: "a1b2" }, TITLE_FIRST);
    expect(a).toBe(b);
    expect(withCollisionSuffix(b, (n) => n === a, { isFile: false })).toBe("_.x [a1b2] (2)");
    expect(originalFileName(sourceFolderName({ primaryCreator: ".NET", shortTitle: "T", shortId: "a1b2" }), "pdf")).toBe("_.NET - T.pdf");
  });
});

describe("originalFileName", () => {
  it("drops the [id] suffix and appends the extension", () => {
    expect(originalFileName("2025 Smith - Title [a1b2]", "pdf")).toBe("2025 Smith - Title.pdf");
  });

  it("leaves names without an id intact", () => {
    expect(originalFileName("Plain name", "pdf")).toBe("Plain name.pdf");
  });
});

describe("derivedFileName", () => {
  const base = {
    sourceName: "2026-03-14 P-014 - Reel - Receta",
    kind: "transcript",
    lang: "es",
    tool: "whisper-large-v3",
    modified: new Date("2026-11-09T20:02:00Z"),
    ext: "vtt",
    tz: "UTC",
  };

  it("formats all parts with the modified date", () => {
    expect(derivedFileName(base)).toBe(
      "2026-03-14 P-014 - Reel - Receta - transcript - es - whisper-large-v3 - modified 2026-11-09 2002.vtt",
    );
  });

  it("formats the date in the given time zone", () => {
    expect(derivedFileName({ ...base, tz: "Asia/Tokyo" })).toContain("modified 2026-11-10 0502.vtt");
  });

  it("formats midnight as 0000", () => {
    expect(derivedFileName({ ...base, modified: new Date("2026-11-09T00:05:00Z") })).toContain(
      "modified 2026-11-09 0005.vtt",
    );
  });

  it("omits language when absent", () => {
    expect(derivedFileName({ ...base, lang: undefined })).toBe(
      "2026-03-14 P-014 - Reel - Receta - transcript - whisper-large-v3 - modified 2026-11-09 2002.vtt",
    );
  });

  it("accepts a language pair", () => {
    expect(derivedFileName({ ...base, lang: "es-to-en" })).toContain(" - es-to-en - ");
  });

  it("sanitizes the tool", () => {
    expect(derivedFileName({ ...base, tool: "a/b:c" })).toContain(" - a-b-c - ");
  });

  it("matches the spec example for ocr", () => {
    expect(
      derivedFileName({ ...base, sourceName: "Base", kind: "ocr", lang: "en", tool: "tesseract-5", ext: "txt" }),
    ).toBe("Base - ocr - en - tesseract-5 - modified 2026-11-09 2002.txt");
  });

  it("keeps the whole name within 255 bytes", () => {
    const name = derivedFileName({ ...base, sourceName: "x".repeat(400) });
    expect(bytes(name)).toBeLessThanOrEqual(255);
    expect(name.endsWith("modified 2026-11-09 2002.vtt")).toBe(true);
  });
});

describe("sanitizeSegment", () => {
  it("preserves Arabic unchanged", () => {
    expect(sanitizeSegment("الطبخ في البيت")).toBe("الطبخ في البيت");
  });

  it("preserves Japanese unchanged", () => {
    expect(sanitizeSegment("家庭料理の記憶")).toBe("家庭料理の記憶");
  });

  it("normalizes NFD to NFC", () => {
    expect(sanitizeSegment("Café")).toBe("Café");
  });

  it("prefixes Windows reserved names", () => {
    expect(sanitizeSegment("CON")).toBe("_CON");
    expect(sanitizeSegment("com1")).toBe("_com1");
    expect(sanitizeSegment("NUL.txt")).toBe("_NUL.txt");
    expect(sanitizeSegment("CONSOLE")).toBe("CONSOLE");
  });

  it("replaces illegal characters", () => {
    expect(sanitizeSegment("a:b?c")).toBe("a-b-c");
    expect(sanitizeSegment('<>:"/\\|?*')).toBe("---------");
  });

  it("replaces control characters", () => {
    expect(sanitizeSegment("a\u0000b\u0085c\u007fd")).toBe("a-b-c-d");
  });

  it("collapses whitespace", () => {
    expect(sanitizeSegment("a   b\t\nc")).toBe("a b c");
  });

  it("strips trailing dots and spaces", () => {
    expect(sanitizeSegment("title. ")).toBe("title");
    expect(sanitizeSegment("title...")).toBe("title");
  });

  it("truncates long titles to 150 bytes with an ellipsis, on a grapheme boundary", () => {
    const out = sanitizeSegment("👩‍🔬".repeat(300));
    expect(bytes(out)).toBeLessThanOrEqual(150);
    expect(out.endsWith("…")).toBe(true);
    const body = out.slice(0, -1);
    expect(body.length).toBeGreaterThan(0);
    expect(body).toBe("👩‍🔬".repeat(body.length / "👩‍🔬".length));
  });

  it("truncates a 300-character ASCII title", () => {
    const out = sanitizeSegment("a".repeat(300));
    expect(bytes(out)).toBeLessThanOrEqual(150);
    expect(out.endsWith("…")).toBe(true);
  });

  it("respects a custom maxBytes including the ellipsis", () => {
    const out = sanitizeSegment("日本語のタイトルです", 13);
    expect(bytes(out)).toBeLessThanOrEqual(13);
    expect(out.endsWith("…")).toBe(true);
  });

  it("does not truncate text that fits", () => {
    expect(sanitizeSegment("a".repeat(150))).toBe("a".repeat(150));
  });
});

describe("withCollisionSuffix", () => {
  it("appends (2) before the extension", () => {
    expect(withCollisionSuffix("x.vtt", (n) => n === "x.vtt")).toBe("x (2).vtt");
  });

  it("counts up past existing suffixes", () => {
    const taken = new Set(["x.vtt", "x (2).vtt"]);
    expect(withCollisionSuffix("x.vtt", (n) => taken.has(n))).toBe("x (3).vtt");
  });

  it("returns the name unchanged when free", () => {
    expect(withCollisionSuffix("x.vtt", () => false)).toBe("x.vtt");
  });

  it("handles names without an extension", () => {
    expect(withCollisionSuffix("x", (n) => n === "x")).toBe("x (2)");
  });

  it("puts the suffix before the extension of .enc names", () => {
    expect(withCollisionSuffix("x.vtt.enc", (n) => n === "x.vtt.enc")).toBe("x (2).vtt.enc");
  });
});

describe("pseudonymize", () => {
  it("replaces a handle token", () => {
    expect(pseudonymize("2026-03-14 @maria.cocina - Reel", new Map([["@maria.cocina", "P-014"]]))).toBe(
      "2026-03-14 P-014 - Reel",
    );
  });

  it("does not match inside a longer handle", () => {
    const map = new Map([["@maria.cocina", "P-014"]]);
    expect(pseudonymize("@maria.cocinas - Reel", map)).toBe("@maria.cocinas - Reel");
    // The participant-name rule (R378 a): "x" is a word of its own, so the handle after it is replaced.
    expect(pseudonymize("x@maria.cocina", map)).toBe("xP-014");
  });

  it("is case-insensitive for handles", () => {
    expect(pseudonymize("@Maria.Cocina", new Map([["@maria.cocina", "P-014"]]))).toBe("P-014");
  });

  it("replaces every occurrence and several handles", () => {
    const map = new Map([
      ["@a", "P-001"],
      ["@ab", "P-002"],
    ]);
    expect(pseudonymize("@a and @ab and @a.", map)).toBe("P-001 and P-002 and P-001.");
  });

  it("returns text unchanged for an empty map", () => {
    expect(pseudonymize("@a", new Map())).toBe("@a");
  });
});

describe("encName", () => {
  it("appends .enc", () => {
    expect(encName("x.vtt")).toBe("x.vtt.enc");
  });
});

describe("255-byte limit on final on-disk names", () => {
  const long = {
    sourceName: "字".repeat(300),
    kind: "caption",
    lang: "es-to-en",
    tool: "whisper-large-v3",
    modified: new Date("2026-11-09T20:02:00Z"),
    ext: "vtt",
    tz: "UTC",
  };

  it("survives .enc and collision suffixes", () => {
    const name = derivedFileName(long);
    const enc = encName(name);
    expect(bytes(name)).toBeLessThanOrEqual(246);
    expect(bytes(enc)).toBeLessThanOrEqual(255);
    for (const taken of [new Set([enc]), new Set([enc, withCollisionSuffix(enc, (n) => n === enc)])]) {
      const out = withCollisionSuffix(enc, (n) => taken.has(n));
      expect(bytes(out)).toBeLessThanOrEqual(255);
      expect(out.endsWith(".vtt.enc")).toBe(true);
    }
    const many = new Set([enc]);
    for (let i = 2; i < 10; i++) many.add(withCollisionSuffix(enc, (n) => many.has(n)));
    const ten = withCollisionSuffix(enc, (n) => many.has(n));
    expect(ten).toContain(" (10).vtt.enc");
    expect(bytes(ten)).toBeLessThanOrEqual(255);
  });

  it("encName and withCollisionSuffix re-shrink arbitrary over-long names", () => {
    const raw = `${"x".repeat(251)}.vtt`;
    expect(bytes(encName(raw))).toBeLessThanOrEqual(255);
    expect(encName(raw).endsWith(".vtt.enc")).toBe(true);
    expect(bytes(withCollisionSuffix(raw, (n) => n === raw))).toBeLessThanOrEqual(255);
  });

  it("keeps original file names within the reserved budget", () => {
    expect(bytes(originalFileName(`${"字".repeat(300)} [a1b2]`, "pdf"))).toBeLessThanOrEqual(246);
  });
});

describe("withCollisionSuffix extensions", () => {
  it("treats .tar.gz as one extension", () => {
    expect(withCollisionSuffix("a.tar.gz", (n) => n === "a.tar.gz")).toBe("a (2).tar.gz");
    expect(withCollisionSuffix("a.tar.xz.enc", (n) => n === "a.tar.xz.enc")).toBe("a (2).tar.xz.enc");
  });

  it("does not split folder names when isFile is false", () => {
    expect(withCollisionSuffix("Report v2.0", (n) => n === "Report v2.0", { isFile: false })).toBe(
      "Report v2.0 (2)",
    );
  });

  it("treats up to 10 alphanumerics as an extension, more is not", () => {
    expect(withCollisionSuffix("a.markdown", (n) => n === "a.markdown")).toBe("a (2).markdown");
    expect(withCollisionSuffix("x.webarchive.enc", (n) => n === "x.webarchive.enc")).toBe(
      "x (2).webarchive.enc",
    );
    expect(withCollisionSuffix("a.tenletters", (n) => n === "a.tenletters")).toBe("a (2).tenletters");
    expect(withCollisionSuffix("a.elevenchars", (n) => n === "a.elevenchars")).toBe("a.elevenchars (2)");
  });
});

describe("template substitution", () => {
  it("does not rewrite placeholders inside substituted values", () => {
    expect(sourceFolderName({ shortTitle: "About {id} and {creator}", shortId: "a1b2" })).toBe(
      "Unknown - About {id} and {creator} [a1b2]",
    );
  });
});

describe("pseudonymize fails closed", () => {
  it("matches NFD text against NFC keys", () => {
    expect(pseudonymize("x @jose\u0301 y", new Map([["@jos\u00e9", "P-001"]]))).toBe("x P-001 y");
    expect(pseudonymize("x @jos\u00e9 y", new Map([["@jose\u0301", "P-001"]]))).toBe("x P-001 y");
  });

  it("folds accents: a handle written with a combining mark is the same handle (R378 a)", () => {
    expect(pseudonymize("@jose\u0301", new Map([["@jose", "P-001"]]))).toBe("P-001");
    expect(pseudonymize("@jose\u0301s", new Map([["@jose", "P-001"]]))).toBe("@jos\u00e9s");
  });

  it("ignores empty keys", () => {
    expect(pseudonymize("abc @a", new Map([["", "X"], ["@a", "P-1"]]))).toBe("abc P-1");
    expect(pseudonymize("abc", new Map([["", "X"]]))).toBe("abc");
  });

  it("replaces handles that only match through regex case folding", () => {
    // U+017F (long s) folds to "s" under /iu but toLowerCase() leaves it unchanged.
    expect(pseudonymize("@maſ", new Map([["@mas", "P-9"]]))).toBe("P-9");
  });
});

describe("sanitizeSegment bidi controls", () => {
  it("strips overrides and isolates but keeps LRM/RLM", () => {
    expect(sanitizeSegment("a‮b⁦c⁩d‪e")).toBe("abcde");
    expect(sanitizeSegment("a‎b‏c")).toBe("a‎b‏c");
  });
});

describe("originalFileName hardening", () => {
  it("prefixes reserved stems", () => {
    expect(originalFileName("CON [a1b2]", "pdf")).toBe("_CON.pdf");
  });

  it("sanitizes the extension", () => {
    expect(originalFileName("A [a1b2]", ".p/df")).toBe("A.p-df");
  });
});

describe("datedFileName", () => {
  it("names a dated file '<stem> - modified <YYYY-MM-DD HHmm>.<ext>' in the given time zone", async () => {
    const { datedFileName } = await import("./naming.js");
    const at = new Date("2026-11-10T09:05:00.000Z");
    expect(datedFileName("profile-snapshot", at, "json", "UTC")).toBe("profile-snapshot - modified 2026-11-10 0905.json");
    expect(datedFileName("capture", at, "md", "Asia/Tokyo")).toBe("capture - modified 2026-11-10 1805.md");
    expect(datedFileName("a/b:c", at, ".JSON", "UTC")).toBe("a-b-c - modified 2026-11-10 0905.json");
  });
});

describe("pseudonymize: the participant-name rule shared with citations (R378 a, FR-A10)", () => {
  // The map as sources.ts builds it for a creator: each name form → the creator's code.
  const lucia = new Map([
    ["Lucía", "P-002"],
    ["Fernández", "P-002"],
    ["Lucía Fernández", "P-002"],
    ["lucia.cocina", "P-002"],
  ]);

  it("C1: a name in a script written without spaces is replaced inside the run it is joined to", () => {
    const map = new Map([["王小明", "P-001"]]);
    expect(pseudonymize("王小明访谈录", map)).toBe("P-001访谈录");
    expect(pseudonymize("Interview 王小明", map)).toBe("Interview P-001");
    expect(pseudonymize("山田太郎さんへのインタビュー", new Map([["山田太郎", "P-005"]]))).toBe("P-005さんへのインタビュー");
    expect(pseudonymize("บทสัมภาษณ์สมชายใจดี", new Map([["สมชาย ใจดี", "P-006"]]))).not.toContain("สมชาย");
  });

  it("C1: a one-character name of such a script is replaced only as a whole run, never inside a longer one", () => {
    const map = new Map([["明", "P-007"]]);
    expect(pseudonymize("王小明访谈录", map)).toBe("王小明访谈录");
    expect(pseudonymize("Interview 明 2024", map)).toBe("Interview P-007 2024");
  });

  it("I1: accents, case and full-width forms are folded as in citations", () => {
    expect(pseudonymize("Entrevista a Lucia Fernandez", lucia)).toBe("Entrevista a P-002");
    expect(pseudonymize("ＬＵＣÍＡ talks", lucia)).toBe("P-002 talks");
    expect(pseudonymize("lucia_cocina video", lucia)).toBe("P-002 video");
    expect(pseudonymize("LUCÍA FERNÁNDEZ", lucia)).toBe("P-002");
  });

  it("whole words in Latin script: a name is not replaced inside a longer word", () => {
    expect(pseudonymize("Annual report", new Map([["Ann", "P-010"]]))).toBe("Annual report");
    expect(pseudonymize("Marianne at home", new Map([["Maria", "P-011"]]))).toBe("Marianne at home");
    expect(pseudonymize("Rosemary and Primrose", new Map([["Rose", "P-012"]]))).toBe("Rosemary and Primrose");
    expect(pseudonymize("Ann's annual report", new Map([["Ann", "P-010"]]))).toBe("P-010's annual report");
  });
});

describe("pseudonymize: word order (R378 a, FR-A10 I2)", () => {
  it("a name of two or more words is replaced reversed and as 'Family, Given'", () => {
    const map = new Map([["Maria Lopez", "P-003"]]);
    expect(pseudonymize("Lopez, Maria: her life; and LÓPEZ MARIA", map)).toBe("P-003: her life; and P-003");
    expect(pseudonymize("Fernández Ruiz, Lucía", new Map([["Lucía Fernández Ruiz", "P-014"]]))).toBe("P-014");
  });
});

describe("pseudonymize: linear in the text (FR-A10)", () => {
  it("a 100,000-character title with a map of 500 names is handled in well under a second", () => {
    const map = new Map<string, string>();
    for (let i = 0; i < 500; i++) {
      const code = `P-${String(i).padStart(3, "0")}`;
      map.set(i % 5 === 0 ? `王${String.fromCodePoint(0x4e00 + i)}明` : `Given${i} Family${i}`, code);
    }
    const chunk = "Lopez maria and Given7 the 王小明访谈录 FAMILY12, given12 annual ";
    const title = chunk.repeat(Math.ceil(100_000 / chunk.length)).slice(0, 100_000);
    const spent = threadCpu();
    const out = pseudonymize(title, map);
    expect(spent()).toBeLessThan(1000);
    expect(out).toContain("P-012");
    expect(out).not.toMatch(/family12/iu);
  }, 120_000);
});

describe("pseudonymize: Korean particles and honorifics (R380)", () => {
  const map = new Map([["김민수", "P-001"]]);

  it("a Hangul name of two or more syllables is replaced at the start of a run; the particle stays", () => {
    expect(pseudonymize("김민수의 인터뷰", map)).toBe("P-001의 인터뷰");
    expect(pseudonymize("김민수씨와의 대화", map)).toBe("P-001씨와의 대화");
    expect(pseudonymize("김민수 인터뷰", map)).toBe("P-001 인터뷰");
  });

  it("never in the middle or at the end of a longer run; a one-syllable name only as a run of its own", () => {
    expect(pseudonymize("박김민수 인터뷰", map)).toBe("박김민수 인터뷰");
    expect(pseudonymize("대화박김민수의", map)).toBe("대화박김민수의");
    const one = new Map([["민", "P-002"]]);
    expect(pseudonymize("민수의 인터뷰", one)).toBe("민수의 인터뷰");
    expect(pseudonymize("민 인터뷰", one)).toBe("P-002 인터뷰");
    // A name ending inside a syllable is not a prefix: "김미" is not at the start of "김민".
    expect(pseudonymize("김민의 이야기", new Map([["김미", "P-003"]]))).toBe("김민의 이야기");
  });

  it("family and given written apart: the allowance holds on the last word only", () => {
    const apart = new Map([["김 민수", "P-004"]]);
    expect(pseudonymize("김 민수의 인터뷰", apart)).toBe("P-004의 인터뷰");
    expect(pseudonymize("김씨 민수", apart)).toBe("김씨 민수");
  });

  it("a Latin-script name is still never matched at the start of a longer word", () => {
    expect(pseudonymize("Marianne and Marias", new Map([["Maria", "P-005"]]))).toBe("Marianne and Marias");
  });
});

describe("pseudonymize: linear with Hangul names (R380)", () => {
  it("100,000 characters of Hangul (one run, and short runs) with 500 Hangul names in well under a second", () => {
    const map = new Map<string, string>();
    for (let i = 0; i < 500; i++) map.set(`김${String.fromCodePoint(0xac00 + i * 3)}${String.fromCodePoint(0xb000 + i)}`, `P-${String(i).padStart(3, "0")}`);
    map.set("김민수", "P-999");
    const run = "김민수의대화".repeat(Math.ceil(50_000 / 6)).slice(0, 50_000);
    const words = "김민수씨와의 대화 ".repeat(Math.ceil(50_000 / 10)).slice(0, 50_000);
    const spent = threadCpu();
    const out = pseudonymize(run + " " + words, map);
    expect(spent()).toBeLessThan(1000);
    expect(out.startsWith("P-999의대화김민수의대화")).toBe(true);
    expect(out).toContain(" P-999씨와의 대화");
  }, 120_000);
});

describe("R387 (a): a name with an invisible character inside it (C1 of the FR-A10 review)", () => {
  // The map as sources.ts builds it for the creator Lucía Fernández.
  const lucia = new Map([
    ["Lucía", "P-002"],
    ["Fernández", "P-002"],
    ["Lucía Fernández", "P-002"],
  ]);
  const folder = (title: string, map: ReadonlyMap<string, string>) =>
    sourceFolderName({ dateOrYear: "2026", primaryCreator: "P-002", shortTitle: pseudonymize(title, map), shortId: "ab12" });

  it("bidi embeddings and isolates inside the name: the folder holds the code and no part of the name", () => {
    const t = "Entrevista a Lu‪cía Fer⁦nández";
    expect(pseudonymize(t, lucia)).toBe("Entrevista a P-002");
    const f = folder(t, lucia);
    expect(f).toBe("2026 P-002 - Entrevista a P-002 [ab12]");
    expect(f).not.toContain("Luc");
    expect(f).not.toContain("Fern");
  });

  it("a left-to-right mark and a soft hyphen inside the name", () => {
    for (const t of ["Entrevista a Luc‎ía Fernández", "Entrevista a Luc­ía Fernández"]) {
      expect(pseudonymize(t, lucia), JSON.stringify(t)).toBe("Entrevista a P-002");
      const f = folder(t, lucia);
      expect(f).not.toContain("Luc");
      expect(f).not.toContain("Fern");
    }
  });

  it("a zero-width space, joiner, word joiner or mark inside 'Maria'; an RLO-reversed 'airaM'", () => {
    const map = new Map([["Maria", "P-001"]]);
    for (const m of ["Ma­ria", "Ma​ria", "Ma‍ria", "Ma⁠ria", "Mar‎ia", "Ma﻿ria", "Ma᠎ria"]) {
      expect(pseudonymize(`Interview with ${m} today`, map), JSON.stringify(m)).toBe("Interview with P-001 today");
      expect(folder(`Interview with ${m}`, map)).not.toMatch(/ria/u);
    }
    const reversed = pseudonymize("Interview with ‮airaM‬ today", map);
    expect(reversed).not.toMatch(/aira/iu);
    expect(folder("Interview with ‮airaM‬", map)).not.toMatch(/aira/iu);
  });

  it("a Devanagari conjunct with a ZWJ, a Persian name with a ZWNJ, a bidi-wrapped handle", () => {
    expect(pseudonymize("क्‍षमा का साक्षात्कार", new Map([["क्षमा", "P-003"]]))).toBe("P-003 का साक्षात्कार");
    expect(pseudonymize("گفتگو با علی‌رضا", new Map([["علیرضا", "P-004"]]))).toBe("گفتگو با P-004");
    expect(pseudonymize("گفتگو با علیرضا", new Map([["علی‌رضا", "P-004"]]))).toBe("گفتگو با P-004");
    // The isolates at the edges of the handle stay around the code (R403 a); the folder sanitiser strips them.
    expect(pseudonymize("Video by ⁨@maria.cocina⁩", new Map([["@maria.cocina", "P-005"]]))).toBe("Video by ⁨P-005⁩");
  });

  it("the Hangul filler and the halfwidth filler inside a Hangul name fold away too", () => {
    const map = new Map([["김민수", "P-006"]]);
    expect(pseudonymize("김ㅤ민수의 인터뷰", map)).toBe("P-006의 인터뷰");
    expect(pseudonymize("김ﾠ민수 인터뷰", map)).toBe("P-006 인터뷰");
  });
});

describe("R387 (b): one function makes a name's forms, for folder names and citations alike (I1 of the FR-A10 review)", () => {
  it("a map entry written apart in a no-space script matches in either order, written together or apart", () => {
    expect(pseudonymize("太郎山田さん", new Map([["山田 太郎", "P-001"]]))).toBe("P-001さん");
    expect(pseudonymize("山田太郎さん", new Map([["山田 太郎", "P-001"]]))).toBe("P-001さん");
    expect(pseudonymize("小明王的故事", new Map([["王 小明", "P-002"]]))).toBe("P-002的故事");
    expect(pseudonymize("山田太郎さん", new Map([["太郎 山田", "P-003"]]))).toBe("P-003さん");
  });
});

describe("R387 (c): the folder replaces a lone given or family name of any length (as before FR-A10)", () => {
  // The map as sources.ts builds it for a creator: the pseudonym map, then each name form → code.
  const creatorMap = (key: string, code: string, given: string, family: string) =>
    new Map([[key, code], [family, code], [given, code], [`${given} ${family}`, code]]);

  it("a Han or kana given name alone is replaced; a one-character family name is not taken inside a run", () => {
    const wang = creatorMap("王小明", "P-001", "小明", "王");
    expect(pseudonymize("小明的故事", wang)).toBe("P-001的故事");
    expect(pseudonymize("王老师和小明", wang)).toBe("王老师和P-001");
    expect(pseudonymize("太郎の話", creatorMap("山田太郎", "P-002", "太郎", "山田"))).toBe("P-002の話");
  });

  it("a short Latin name alone is replaced in the folder (the citation keeps it: R88's floor)", () => {
    expect(pseudonymize("Li family history", creatorMap("Rose Li", "P-003", "Rose", "Li"))).toBe("P-003 family history");
  });
});

describe("R387 (e): partial names (I4 of the FR-A10 review)", () => {
  it("a run of two or more words of a name of three or more words, in order, is the name too", () => {
    const map = new Map([["Lucía Fernández Ruiz", "P-001"]]);
    expect(pseudonymize("Entrevista a Lucía Fernández", map)).toBe("Entrevista a P-001");
    expect(pseudonymize("Fernández Ruiz habla", map)).toBe("P-001 habla");
    expect(pseudonymize("Fernández, Lucía: memorias", map)).toBe("P-001: memorias");
    expect(pseudonymize("luciafernandez video", map)).toBe("P-001 video");
  });

  it("a run made only of short particles is not a name ('de la' of 'Juan de la Cruz')", () => {
    const map = new Map([["Juan de la Cruz", "P-002"]]);
    expect(pseudonymize("Historia de la ciudad", map)).toBe("Historia de la ciudad");
    // R403 (c): a run needs two words that stand alone, so "Juan de la" and "la Cruz" are not the name.
    expect(pseudonymize("Juan de la ciudad", map)).toBe("Juan de la ciudad");
    expect(pseudonymize("la Cruz del sur", map)).toBe("la Cruz del sur");
  });

  it("stated limit: words dropped from the middle ('Siti Ahmad' of 'Siti binti Ahmad') are not matched", () => {
    expect(pseudonymize("Siti Ahmad bercerita", new Map([["Siti binti Ahmad", "P-003"]]))).toBe("Siti Ahmad bercerita");
  });
});

describe("R387 (f): minor points of the FR-A10 review", () => {
  it("M1: a name's own exact form wins over another name's rotation or joined form, whatever the map's order", () => {
    for (const map of [
      new Map([["Maria Lopez", "P-001"], ["Lopez Maria", "P-002"]]),
      new Map([["Lopez Maria", "P-002"], ["Maria Lopez", "P-001"]]),
    ]) {
      expect(pseudonymize("Maria Lopez; Lopez Maria", map)).toBe("P-001; P-002");
    }
    for (const map of [
      new Map([["Ann Marie", "P-001"], ["Annmarie", "P-002"]]),
      new Map([["Annmarie", "P-002"], ["Ann Marie", "P-001"]]),
    ]) {
      expect(pseudonymize("Annmarie and Ann Marie", map)).toBe("P-002 and P-001");
    }
  });

  it("M2: the forms of a map are built once: 20 folder names with a map of 5,000 names", () => {
    const map = new Map<string, string>();
    for (let i = 0; i < 5_000; i++) map.set(`Given${i} Middle${i} Family${i}`, `P-${i}`);
    pseudonymize("warm up", map);
    const spent = threadCpu();
    for (let i = 0; i < 20; i++) expect(pseudonymize(`Interview ${i} with Middle${i} Family${i}`, map)).toBe(`Interview ${i} with P-${i}`);
    expect(spent()).toBeLessThan(1000);
    // The time limit covers the one build of the map's forms (the warm-up), timed apart from the calls.
  }, 120_000);

  it("M2: a map changed after use is read afresh (the cache is never stale)", () => {
    const map = new Map([["Maria Lopez", "P-001"]]);
    expect(pseudonymize("Rosa Diaz", map)).toBe("Rosa Diaz");
    map.set("Rosa Diaz", "P-002");
    expect(pseudonymize("Rosa Diaz", map)).toBe("P-002");
    map.set("Rosa Diaz", "P-003");
    expect(pseudonymize("Rosa Diaz", map)).toBe("P-003");
    map.delete("Rosa Diaz");
    expect(pseudonymize("Rosa Diaz", map)).toBe("Rosa Diaz");
  });

  it("M3: a name of several Hangul words is not taken where its last word ends inside a syllable ('김 미' in '김 민의')", () => {
    expect(pseudonymize("김 민의 이야기", new Map([["김 미", "P-001"]]))).toBe("김 민의 이야기");
  });

  it("M3: a final sigma is the same letter as sigma (ΝΙΚΟΣ = Νίκος)", () => {
    expect(pseudonymize("ΝΙΚΟΣ talks", new Map([["Νίκος", "P-001"]]))).toBe("P-001 talks");
    expect(pseudonymize("Νίκος talks", new Map([["ΝΙΚΟΣ", "P-001"]]))).toBe("P-001 talks");
  });

  it("M5: Arabic tatweel folds away; hiragana and katakana are one script", () => {
    expect(pseudonymize("مقابلة مـحـمـد", new Map([["محمد", "P-001"]]))).toBe("مقابلة P-001");
    expect(pseudonymize("ヤマダタロウの話", new Map([["やまだ たろう", "P-002"]]))).toBe("P-002の話");
    expect(pseudonymize("やまだたろうの話", new Map([["ヤマダ タロウ", "P-002"]]))).toBe("P-002の話");
  });

  it("M6: a Hangul name written apart equals the same name written together", () => {
    expect(pseudonymize("김 민수의 인터뷰", new Map([["김민수", "P-001"]]))).toBe("P-001의 인터뷰");
    expect(pseudonymize("김민수의 인터뷰", new Map([["김 민수", "P-001"]]))).toBe("P-001의 인터뷰");
  });
});

describe("R403 (a): an invisible character is both nothing and a boundary (C1 of the FR-A10 second review)", () => {
  const folder = (title: string, map: ReadonlyMap<string, string>) =>
    sourceFolderName({ dateOrYear: "2026", primaryCreator: "P-009", shortTitle: pseudonymize(title, map), shortId: "ab12" });
  const plain = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  // [entry, text, the name's parts that must not stay, the pseudonymised text]
  const table: Array<[string, string, RegExp, string]> = [
    ["Lucía", "Lucía​habla", /luc/u, "P-001​habla"],
    ["Maria Lopez", "Maria​Lopez​habla", /maria|lopez/u, "P-001​habla"],
    ["Ana", "Ana​Luis", /ana/u, "P-001​Luis"],
    ["Maria", "Maria‎שלום", /maria/u, "P-001‎שלום"],
    ["Maria", "#Maria⁠Day", /maria/u, "#P-001⁠Day"],
    ["Maria", "⁨Maria⁩⁨Lopez⁩", /maria/u, "⁨P-001⁩⁨Lopez⁩"],
  ];
  it.each(table)("%s in %j: replaced, and the folder name holds no part of it", (entry, text, parts, expected) => {
    const map = new Map([[entry, "P-001"]]);
    expect(pseudonymize(text, map)).toBe(expected);
    const f = folder(text, map);
    expect(f).toContain("P-001");
    expect(plain(f)).not.toMatch(parts);
  });

  it("the isolates around two names: each isolate is a boundary, so the folder never reads 'MariaLopez'", () => {
    const f = folder("⁨Maria⁩⁨Lopez⁩", new Map([["Maria", "P-001"], ["Lopez", "P-002"]]));
    expect(f).toBe("2026 P-009 - P-001P-002 [ab12]");
  });

  it("a Latin name still never matches inside a longer word without an invisible character", () => {
    expect(pseudonymize("Marianne", new Map([["Maria", "P-001"]]))).toBe("Marianne");
    expect(pseudonymize("Anabel habla", new Map([["Ana", "P-001"]]))).toBe("Anabel habla");
  });

  it("'Ana​bel': with the entry 'Anabel' the longer match wins; with 'Ana' only, 'Ana' is replaced and 'bel' kept", () => {
    expect(pseudonymize("Ana​bel habla", new Map([["Anabel", "P-001"], ["Ana", "P-002"]]))).toBe("P-001 habla");
    expect(pseudonymize("Ana​bel habla", new Map([["Ana", "P-002"], ["Anabel", "P-001"]]))).toBe("P-001 habla");
    // The price of treating the character as a boundary: "Ana" is found at the start of "Ana​bel".
    expect(pseudonymize("Ana​bel habla", new Map([["Ana", "P-002"]]))).toBe("P-002​bel habla");
  });

  it("the span replaced holds the invisible characters inside the name, not those at its edges", () => {
    expect(pseudonymize("x​Lu­cía​habla", new Map([["Lucía", "P-001"]]))).toBe("x​P-001​habla");
  });
});

describe("R427 (c): every format character (\\p{Cf}) inside a run of letters is a soft boundary (M5 of the FR-A10 third review)", () => {
  const folder = (title: string, map: ReadonlyMap<string, string>) =>
    sourceFolderName({ dateOrYear: "2026", primaryCreator: "P-009", shortTitle: pseudonymize(title, map), shortId: "ab12" });
  it.each([
    ["Ma\uFFFBria habla", "P-001 habla"],
    ["Ma\u0605ria habla", "P-001 habla"],
  ])("%j: replaced, and the folder name holds no part of the name", (text, expected) => {
    const map = new Map([["Maria", "P-001"]]);
    expect(pseudonymize(text, map)).toBe(expected);
    const f = folder(text, map);
    expect(f).toBe("2026 P-009 - P-001 habla [ab12]");
  });
});

describe("R403 (c): a part of a name stands for the name only when it could be a name by itself (I2, M1 of the FR-A10 second review)", () => {
  const texts = (c: Parameters<typeof creatorNameTexts>[0]) => creatorNameTexts(c).map((t) => t.text);

  it("a single word of a family name of several words is a lone form only when it stands alone (four letters; two no-space characters; two Hangul syllables)", () => {
    expect(texts({ given: "Juan", family: "de la Cruz" })).toEqual(["Juan de la Cruz", "de la Cruz", "cruz", "Juan"]);
    expect(texts({ given: "Jan", family: "van der Berg" })).toEqual(["Jan van der Berg", "van der Berg", "berg", "Jan"]);
    expect(texts({ given: "Lucía", family: "Fernández Ruiz" })).toEqual(["Lucía Fernández Ruiz", "Fernández Ruiz", "fernandez", "ruiz", "Lucía"]);
    // The family name as a whole and the given name as written are kept at any length (the folder's rule).
    expect(texts({ given: "Li", family: "de la O" })).toEqual(["Li de la O", "de la O", "Li"]);
  });

  it("a run of a longer name is a form only when at least two of its words stand alone", () => {
    for (const [entry, text] of [
      ["Maria de Lopez", "Ave Maria de Guadalupe"],
      ["Maria de Lopez", "Calle de Lopez"],
      ["Juan de la Cruz", "la Cruz Roja"],
      ["Juan de la Cruz", "San Juan de Dios"],
      ["Jan van der Berg", "Der Berg ruft"],
    ] as const) {
      expect(pseudonymize(text, new Map([[entry, "P-001"]])), `${entry} / ${text}`).toBe(text);
    }
    const lucia = new Map([["Lucía Fernández Ruiz", "P-001"]]);
    expect(pseudonymize("Entrevista a Lucía Fernández", lucia)).toBe("Entrevista a P-001");
    expect(pseudonymize("Fernández Ruiz habla", lucia)).toBe("P-001 habla");
  });
});

describe("R403 (d): merging the two lists of matches is one pass (M3 of the FR-A10 second review)", () => {
  /** A hit whose `start` and `end` count every read, so the work is counted, not timed. */
  const counted = (start: number, end: number, code: string, reads: { n: number }): Hit => ({
    get start() {
      reads.n++;
      return start;
    },
    get end() {
      reads.n++;
      return end;
    },
    code,
  });
  /** The review's shape: matches inside an override ("‮airaM airaM …"), with some plain matches among them. */
  const work = (n: number) => {
    const reads = { n: 0 };
    const hits: Hit[] = [];
    const extra: Hit[] = [];
    for (let k = 0; k < n; k++) {
      if (k % 10 === 0) hits.push(counted(k * 6, k * 6 + 5, "P-002", reads));
      extra.push(counted(k * 6, k * 6 + 5, "P-001", reads)); // overlaps the plain hit where there is one
    }
    const out = mergeHits(hits, extra);
    return { reads: reads.n, out };
  };

  it("keeps the plain matches, adds the others, left to right", () => {
    const { out } = work(20);
    expect(out).toHaveLength(20);
    expect(out.map((h) => h.code).join(" ")).toBe(Array.from({ length: 20 }, (_, k) => (k % 10 === 0 ? "P-002" : "P-001")).join(" "));
    expect(out.every((h, k) => k === 0 || out[k - 1]!.end <= h.start)).toBe(true);
  });

  it("the work grows linearly: doubling the matches doubles the reads", () => {
    const a = work(10_000).reads;
    const b = work(20_000).reads;
    const c = work(40_000).reads;
    expect(b / a).toBeLessThan(2.2);
    expect(c / b).toBeLessThan(2.2);
  });

  it("an override with 'airaM ' repeated: every name replaced", () => {
    const out = pseudonymize("\u202E" + "airaM ".repeat(2_000), new Map([["Maria", "P-001"]]));
    expect(out).not.toMatch(/aira/iu);
    expect(out.match(/P-001/gu)).toHaveLength(2_000);
  });
});

describe("R416: where names fold alike, the participant whose name is exactly what the text says gives the code", () => {
  const pena = new Map([["Ana Peña", "P-001"], ["Ana Pena", "P-002"]]);
  const penaRev = new Map([["Ana Pena", "P-002"], ["Ana Peña", "P-001"]]);

  it("Ana Peña / Ana Pena: each span takes its own participant's code, in either order of the map", () => {
    for (const map of [pena, penaRev]) {
      expect(pseudonymize("Entrevista a Ana Pena", map)).toBe("Entrevista a P-002");
      expect(pseudonymize("Entrevista a Ana Peña", map)).toBe("Entrevista a P-001");
      expect(pseudonymize("Ana Peña y Ana Pena", map)).toBe("P-001 y P-002");
      expect(pseudonymize("ANA PEÑA habla", map)).toBe("P-001 habla"); // case is folded by the strict key
      expect(pseudonymize("Ana Pe­na habla", map)).toBe("P-002 habla"); // invisible characters are removed by it
      expect(pseudonymize("Pena, Ana habla", map)).toBe("P-002 habla"); // a rotation: the rotated words' strict forms
      expect(pseudonymize("Peña, Ana habla", map)).toBe("P-001 habla");
    }
    // No candidate exact (other accents than either): the folded match, the first by the map's order.
    expect(pseudonymize("Ana Pêna habla", pena)).toBe("P-001 habla");
    expect(pseudonymize("Ana Pêna habla", penaRev)).toBe("P-002 habla");
  });

  it("Hương / Hường and ハナコ / バナコ", () => {
    const viet = new Map([["Lê Thị Hương", "P-001"], ["Lê Thị Hường", "P-002"]]);
    expect(pseudonymize("Phỏng vấn Lê Thị Hường", viet)).toBe("Phỏng vấn P-002");
    expect(pseudonymize("Phỏng vấn Lê Thị Hương", viet)).toBe("Phỏng vấn P-001");
    const kana = new Map([["ハナコ", "P-003"], ["バナコ", "P-004"]]);
    expect(pseudonymize("バナコの話", kana)).toBe("P-004の話");
    expect(pseudonymize("ハナコの話", kana)).toBe("P-003の話");
  });

  it("a single participant 'Lucía Fernández' still replaces 'Lucia Fernandez' (no exact candidate: the folded match)", () => {
    expect(pseudonymize("Entrevista a Lucia Fernandez", new Map([["Lucía Fernández", "P-005"]]))).toBe("Entrevista a P-005");
  });
});

describe("R440 (f): guards of the run filter", () => {
  it("inside a bidi override the run filter is not asked: a reversed run is still coded", () => {
    const text = "\u202Eaícul zednánref\u202C";
    const out = scrubNames(text, { map: new Map([["Lucía Fernández Ruiz", "P-005"]]) }, { runSpan: () => false });
    expect(out).toContain("P-005");
  });
});

describe("FR-698: the exact choice of R416 reaches separate name details and a lone family name", () => {
  // P-001 recorded by separate details (first name, last name), as participantNames lists them.
  const details = new Map([["Ana", "P-001"], ["Peña", "P-001"], ["Ana Pena", "P-002"]]);
  const detailsRev = new Map([["Ana Pena", "P-002"], ["Ana", "P-001"], ["Peña", "P-001"]]);
  // The mirror image: the accent is on the whole name, the details are plain.
  const mirror = new Map([["Ana", "P-001"], ["Pena", "P-001"], ["Ana Peña", "P-002"]]);

  it("(i) a name written exactly as one participant's separate details takes that participant's code", () => {
    for (const map of [details, detailsRev]) {
      expect(pseudonymize("Entrevista a Ana Peña", map)).toBe("Entrevista a P-001");
      expect(pseudonymize("Peña, Ana habla", map)).toBe("P-001 habla");
      expect(pseudonymize("Entrevista a Ana Pena", map)).toBe("Entrevista a P-002");
      expect(pseudonymize("Ana Peña y Ana Pena", map)).toBe("P-001 y P-002");
    }
    expect(pseudonymize("Entrevista a Ana Pena", mirror)).toBe("Entrevista a P-001");
    expect(pseudonymize("Entrevista a Ana Peña", mirror)).toBe("Entrevista a P-002");
  });

  it("R773 I2: a lone name in a source by Ana Pena (P-002) is her own code first, even where Ana Peña's spelling is exact; and the mirror image", () => {
    // The folder-name list of a source by Ana Pena (P-002): the map, then her creator texts.
    const list = new Map([["Ana Peña", "P-001"], ["Ana Pena", "P-002"], ["Pena", "P-002"], ["Ana", "P-002"]]);
    expect(pseudonymize("La familia Peña; Peña y Pena", list, ["P-002"])).toBe("La familia P-002; P-002 y P-002");
    const mirrorList = new Map([["Ana Pena", "P-001"], ["Ana Peña", "P-002"], ["Peña", "P-002"], ["Ana", "P-002"]]);
    expect(pseudonymize("La familia Pena; Peña y Pena", mirrorList, ["P-002"])).toBe("La familia P-002; P-002 y P-002");
    // A whole name is still chosen exactly, own participant or not (only a lone word takes the own code).
    expect(pseudonymize("Ana Peña y Ana Pena", list, ["P-002"])).toBe("P-001 y P-002");
  });

  it("(ii) where the source's own participant is not a candidate, the exact spelling picks the code of a lone family name", () => {
    // P-002 is known by a lone family name (a detail); the source belongs to P-003 (Wei Chen).
    const list = new Map([["Ana Peña", "P-001"], ["Pena", "P-002"], ["Wei Chen", "P-003"], ["Wei", "P-003"], ["Chen", "P-003"]]);
    for (const own of [["P-003"], []]) {
      expect(pseudonymize("La familia Peña; Peña y Pena", list, own)).toBe("La familia P-001; P-001 y P-002");
    }
    // Two separate details, each exact to one: the spelling decides between the two others.
    const two = new Map([["Peña", "P-001"], ["Pena", "P-002"], ["Wei Chen", "P-003"]]);
    expect(pseudonymize("Peña y Pena", two, ["P-003"])).toBe("P-001 y P-002");
    expect(pseudonymize("Peña y Pena", two, ["P-002"])).toBe("P-001 y P-002");
  });

  it("R773 I1: a span of two words is given only to a participant whose ONE-WORD names hold its words, never pooled across several names", () => {
    // P-002's words "Maria" (of "Maria Ruiz") and "lopez" (of a handle) are not a name "Maria Lopez".
    const pooled = new Map([["María López", "P-001"], ["Maria Ruiz", "P-002"], ["@lopez.fan", "P-002"]]);
    expect(pseudonymize("Entrevista a Maria Lopez", pooled)).toBe("Entrevista a P-001");
    // "Maria Lopez" is not a run of "Maria Ruiz Lopez" (R403 c: runs are contiguous).
    const inside = new Map([["María López", "P-001"], ["Maria Ruiz Lopez", "P-002"]]);
    expect(pseudonymize("Entrevista a Maria Lopez", inside)).toBe("Entrevista a P-001");
    // The other direction: separate one-word details still reach the participant they belong to (FR-698 i).
    const sep = new Map([["María López", "P-001"], ["Maria", "P-002"], ["Lopez", "P-002"]]);
    expect(pseudonymize("Entrevista a Maria Lopez", sep)).toBe("Entrevista a P-002");
    expect(pseudonymize("Entrevista a María López", sep)).toBe("Entrevista a P-001");
  });

  it("no name is left: a spelling exact to nobody is still replaced, by the folded match as before", () => {
    expect(pseudonymize("Entrevista a Ana Pêna", details)).toBe("Entrevista a P-002");
    expect(pseudonymize("La familia Pêña", new Map([["Ana Peña", "P-001"], ["Pena", "P-002"]]))).toBe("La familia P-002");
    expect(pseudonymize("ANA PEÑA", details)).toBe("P-001");
  });
});

describe("FR-699 (a): where text is matched against a name, the Turkish I, İ, ı and i are alike", () => {
  const isik = new Map([["Işık", "P-001"], ["Isik", "P-002"]]);
  const isikRev = new Map([["Isik", "P-002"], ["Işık", "P-001"]]);

  it("'IŞIK', 'Işık' and 'ışık' are the participant Işık; 'ISIK' and 'Isik' the participant Isik, in either order of the map", () => {
    for (const map of [isik, isikRev]) {
      expect(pseudonymize("IŞIK anlatıyor", map)).toBe("P-001 anlatıyor");
      expect(pseudonymize("Işık anlatıyor", map)).toBe("P-001 anlatıyor");
      expect(pseudonymize("ışık anlatıyor", map)).toBe("P-001 anlatıyor");
      expect(pseudonymize("İŞİK anlatıyor", map)).toBe("P-001 anlatıyor");
      expect(pseudonymize("ISIK anlatıyor", map)).toBe("P-002 anlatıyor");
      expect(pseudonymize("Isik anlatıyor", map)).toBe("P-002 anlatıyor");
    }
  });

  it("a name not Turkish still matches in capitals: 'DAVID' is David, not Dávid", () => {
    for (const map of [new Map([["David", "P-001"], ["Dávid", "P-002"]]), new Map([["Dávid", "P-002"], ["David", "P-001"]])]) {
      expect(pseudonymize("DAVID talks", map)).toBe("P-001 talks");
      expect(pseudonymize("DÁVID talks", map)).toBe("P-002 talks");
    }
  });
});

describe("FR-677: participants whose names fold alike are said as likely pairs; nothing is merged", () => {
  // R773 (I3): a pair is two codes and nothing else (no name leaves the library in it).
  const pair = (a: [string, string], b: [string, string]) => [a[1], b[1]];

  it("the entry's two pairs: accents, and a handle against a name", () => {
    expect(likelyPairs([["Lucía Fernández", "P-001"], ["Lucia Fernandez", "P-002"]])).toEqual([pair(["Lucía Fernández", "P-001"], ["Lucia Fernandez", "P-002"])]);
    expect(likelyPairs([["@maria.cocina", "P-003"], ["Maria Cocina", "P-004"]])).toEqual([pair(["@maria.cocina", "P-003"], ["Maria Cocina", "P-004"])]);
    // Voicing marks, and an older library's "김 민수" / "김민수".
    expect(likelyPairs([["ハナコ", "P-005"], ["バナコ", "P-006"]])).toHaveLength(1);
    expect(likelyPairs([["김 민수", "P-007"], ["김민수", "P-008"]])).toHaveLength(1);
  });

  it("three alike: each pair once", () => {
    expect(likelyPairs([["Lucía Fernández", "P-001"], ["Lucia Fernandez", "P-002"], ["LUCIA FERNÁNDEZ", "P-003"], ["Lucía Fernández", "P-001"]])).toEqual([
      pair(["Lucía Fernández", "P-001"], ["Lucia Fernandez", "P-002"]),
      pair(["Lucía Fernández", "P-001"], ["LUCIA FERNÁNDEZ", "P-003"]),
      pair(["Lucia Fernandez", "P-002"], ["LUCIA FERNÁNDEZ", "P-003"]),
    ]);
  });

  it("no pair for names that merely share a first name, nor for one participant's two spellings", () => {
    expect(likelyPairs([["Maria Cocina", "P-001"], ["Maria Lopez", "P-002"], ["Maria", "P-003"]])).toEqual([]);
    expect(likelyPairs([["Lucía Fernández", "P-001"], ["Lucia Fernandez", "P-001"]])).toEqual([]);
  });

  it("R773 (Minor 2): a handle written joined meets the name written apart: '@mariacocina' and 'Maria Cocina'", () => {
    expect(likelyPairs([["@mariacocina", "P-003"], ["Maria Cocina", "P-004"]])).toEqual([["P-003", "P-004"]]);
    expect(likelyPairs([["Maria Cocina", "P-004"], ["@mariacocina", "P-003"]])).toEqual([["P-004", "P-003"]]);
    // The other direction: another name is not paired.
    expect(likelyPairs([["@mariacocina", "P-003"], ["Maria Cocinas", "P-004"]])).toEqual([]);
  });

  it("R773 I3: a pair carries the two codes only, never a name", () => {
    const out = likelyPairs([["Lucía Fernández", "P-001"], ["Lucia Fernandez", "P-002"], ["@maria.cocina", "P-003"], ["Maria Cocina", "P-004"]]);
    expect(out).toEqual([["P-001", "P-002"], ["P-003", "P-004"]]);
    expect(JSON.stringify(out)).not.toMatch(/Luc|Fern|maria|Cocina/iu);
  });
});
