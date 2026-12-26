import { describe, expect, it } from "vitest";
import type { FieldEvidence, SourceDraft, SourceFile } from "../model/index.js";
import { sourceName } from "./checks.js";
import { TITLE_AGREE, normalizeTitle, titleNumbers, titleSimilarity, titlesAgree } from "./evidence.js";
import type { LookupEvidence } from "./evidence.js";
import { REQUIRED_FIELDS, applyVerification, recheckSourceFile, verifyDraft } from "./recheck.js";

const AT = "2026-11-09T10:00:00.000Z";
const mt = (value: string) => ({ variants: [{ lang: "en", kind: "original" as const, value }] });

function draft(over: Record<string, unknown> = {}): SourceDraft {
  return {
    projectIds: [],
    type: "article-journal",
    title: mt("Rivers of Memory"),
    creators: [{ family: "Okafor", given: "Ada", role: "author" }],
    container: mt("Journal of Oral History"),
    issued: "2020",
    identifiers: {},
    caseAttributes: {},
    availability: { status: "available" },
    collectionIds: [],
    tagIds: [],
    participantIds: [],
    ...over,
  } as unknown as SourceDraft;
}

function ev(field: string, value: unknown, kind: string, extra: Record<string, unknown> = {}): FieldEvidence {
  const { provider, quote } = extra as { provider?: string; quote?: string };
  return { field, value, source: { kind, ...(provider ? { provider } : {}) }, ...(quote ? { quote } : {}), at: AT } as FieldEvidence;
}

const TEXT = "Rivers of Memory: oral histories. By Ada Okafor, 2020.";

describe("normalizeTitle / titleSimilarity", () => {
  it("a blank more or less makes no other title: a service's tag stands for a blank or for nothing (FR-1038)", () => {
    expect(titleSimilarity("The Upland Hamra Trade at 50", "The UplandHamraTrade at 50")).toBe(1);
    expect(titlesAgree("T he D istinction of Upland Towns", "The Distinction of Upland Towns")).toBe(true);
    // The numbers must still match.
    expect(titlesAgree("Upland Towns, Report 2 3", "Upland Towns, Report 23")).toBe(false);
    expect(titlesAgree("Upland Towns", "Upland Rivers")).toBe(false);
  });
  it("normalizes accents, case, punctuation and whitespace", () => {
    expect(normalizeTitle("  Café—Société:  Étude! ")).toBe("cafesociete etude");
  });
  it("is 1 for equal titles, 0 for disjoint, and Dice-like in between", () => {
    expect(titleSimilarity("Rivers of Memory", "rivers of memory!")).toBe(1);
    expect(titleSimilarity("alpha beta", "gamma delta")).toBe(0);
    expect(titleSimilarity("a b c", "a b d")).toBeCloseTo(2 / 3);
    expect(titleSimilarity("", "")).toBe(0);
    expect(titleSimilarity("…", "—")).toBe(0);
  });
  it("uses character bigrams for scripts written without spaces", () => {
    expect(titleSimilarity("河流的记忆研究", "河流的记忆研究")).toBe(1);
    const s = titleSimilarity("河流的记忆研究", "河流的记忆调查");
    expect(s).toBeGreaterThan(0.5);
    expect(s).toBeLessThan(1);
    expect(titleSimilarity("河流的记忆", "山脉的故事")).toBeLessThan(0.3);
  });
});

describe("FR-695 (R425): two titles whose numbers differ do not agree, however similar the rest", () => {
  const B = "The Social History of Labour and Migration in the Northern Provinces";
  const differ: Array<[string, string]> = [
    [`${B}, Volume 1`, `${B}, Volume 2`],
    [`${B}, Vol. II`, `${B}, Vol. III`],
    ["Annual Labour and Migration in the Northern Provinces Report 2019", "Annual Labour and Migration in the Northern Provinces Report 2020"],
    [`${B}, Part One`, `${B}, Part Two`],
    [`${B}, Book Three`, `${B}, Book Fourth`],
    [`${B}, Volume 1`, B],
  ];
  const still: Array<[string, string]> = [
    [`${B} – Volume 2`, `${B.toUpperCase()} - volume 2`],
    ["COVID-19 and the Labour of Care in the Northern Provinces: A Study of Families", "Covid-19 and the labour of care in the northern provinces — a study of families"],
    [`${B}, Volume 2: Sources`, `${B}, Volume 2`],
    ["Elizabeth II and the Making of the Modern Commonwealth of Nations in Africa", "Elizabeth II and the making of the modern Commonwealth of Nations in Africa"],
    ["Elizabeth II and the Making of the Modern Commonwealth of Nations in Africa", "Elizabeth and the Making of the Modern Commonwealth of Nations in Africa"],
    ["Labour, Migration and the Family Economy in the Twentieth Century in Northern Italy", "Labour, Migration and the Family Economy in the Twentieth Century in Southern Italy"],
  ];

  it("the pairs were similar enough to agree before; now they do not", () => {
    for (const [a, b] of differ) {
      expect([a, b, titleSimilarity(a, b) >= TITLE_AGREE]).toEqual([a, b, true]);
      expect([a, b, titlesAgree(a, b)]).toEqual([a, b, false]);
    }
  });

  it("the same title with another dash or case, COVID-19 on both sides, a subtitle cut after the same numbers, a roman numeral after a name: still agree", () => {
    for (const [a, b] of still) expect([a, b, titlesAgree(a, b)]).toEqual([a, b, true]);
  });

  it("the numbers: digit runs anywhere, roman and spelled-out numbers only after a volume word", () => {
    expect(titleNumbers("Report 2019, 2nd edition, COVID-19")).toEqual(["2019", "2", "19"]);
    expect(titleNumbers("Vol. II, Part Three, Book twelfth, Teil iv, No. 007")).toEqual(["2", "3", "12", "4", "7"]);
    expect(titleNumbers("Elizabeth II and the One Who Stayed")).toEqual([]);
  });

  it("R766 (M1 a): a volume word written without a space before its numeral is split, so the numeral counts", () => {
    const differs: Array<[string, string]> = [
      [`${B}, Vol.II`, `${B}, Vol.III`],
      [`${B}, No.3`, `${B}, No.4`],
      [`${B}, pt.1`, `${B}, pt.2`],
      [`${B}, Pt.IV`, `${B}, Pt.VI`],
    ];
    for (const [a, b] of differs) {
      expect([a, b, titleSimilarity(a, b) >= TITLE_AGREE]).toEqual([a, b, true]);
      expect([a, b, titlesAgree(a, b)]).toEqual([a, b, false]);
    }
    expect(titleNumbers("Vol.II, No.three, pt.iv")).toEqual(["2", "3", "4"]);
    // The same value written both ways agrees.
    expect(titlesAgree(`${B}, Vol.II`, `${B}, Vol.2`)).toBe(true);
    expect(titlesAgree(`${B}, Vol.II`, `${B}, VOL.II`)).toBe(true);
  });

  it("R766 (M1 b): digits of every script count by their value", () => {
    expect(titleNumbers("Report ٢٠١٩")).toEqual(["2019"]);
    expect(titleNumbers("Report २०२०")).toEqual(["2020"]);
    expect(titleNumbers("Report ০০৭")).toEqual(["7"]);
    const differs: Array<[string, string]> = [
      [`${B} ٢٠١٩`, `${B} ٢٠٢٠`],
      [`${B} २०१९`, `${B} २०२०`],
      [`${B} ٢٠١٩`, `${B} 2020`],
    ];
    for (const [a, b] of differs) {
      expect([a, b, titleSimilarity(a, b) >= TITLE_AGREE]).toEqual([a, b, true]);
      expect([a, b, titlesAgree(a, b)]).toEqual([a, b, false]);
    }
    const agree: Array<[string, string]> = [
      [`${B} ٢٠١٩`, `${B} 2019`],
      [`${B} २०१९`, `${B} 2019`],
      [`${B} ٢٠١٩`, `${B} २०१९`],
    ];
    for (const [a, b] of agree) expect([a, b, titlesAgree(a, b)]).toEqual([a, b, true]);
  });

  it("R766 (M2): after a volume word only a well-formed roman numeral from I to XXXIX counts; other words do not", () => {
    const IT = "Storia sociale del lavoro e della migrazione nelle province settentrionali";
    expect(titleNumbers(`${IT}, parte di un progetto comune`)).toEqual([]);
    expect(titleNumbers("Part Mix and Vol. CD and Book Dim and No. Mi")).toEqual([]);
    // "Parte di …" on both sides, and on one side only: agree.
    expect(titlesAgree(`${IT}, parte di un progetto comune`, `${IT.toUpperCase()}, PARTE DI UN PROGETTO COMUNE`)).toBe(true);
    expect(titleSimilarity(`${IT}, parte di un progetto comune`, `${IT}, di un progetto comune`)).toBeGreaterThanOrEqual(TITLE_AGREE);
    expect(titlesAgree(`${IT}, parte di un progetto comune`, `${IT}, di un progetto comune`)).toBe(true);
    // A real numeral still counts.
    expect(titleNumbers("Part IV, Volume XXXIX, Book ix")).toEqual(["4", "39", "9"]);
    expect(titlesAgree(`${B}, Part IV`, `${B}, Part VI`)).toBe(false);
    // Accepted (R766): "XL" and above are not read as numbers after a volume word.
    expect(titleNumbers("Volume XL")).toEqual([]);
  });

  it("core's corroboration: a trusted source's title that differs by its volume is a conflict, not a slight difference; two such sources do not corroborate", () => {
    const d = draft({ title: mt(`${B}, Volume 1`) });
    const r = verifyDraft(d, [ev("/title", `${B}, Volume 2`, "lookup", { provider: "crossref" })], {});
    expect(r.fields["/title"]!.status).toBe("conflict");
    const same = verifyDraft(d, [ev("/title", `${B}, Volume 1`, "embedded"), ev("/title", `${B}, volume 1.`, "lookup", { provider: "crossref" })], {});
    expect(same.fields["/title"]!.status).toBe("verified");
  });

  it("the DOI check: a DOI whose work's title differs only by its volume is not verified", () => {
    const d = draft({ title: mt(`${B}, Volume 1`), identifiers: { doi: "10.5555/v1" } });
    const lookups: LookupEvidence[] = [{ provider: "crossref", matchedIdentifier: "10.5555/v1", title: `${B}, Volume 2` }];
    expect(verifyDraft(d, [], { lookups }).fields["/identifiers/doi"]!.status).toBe("unverified");
  });
});

describe("REQUIRED_FIELDS", () => {
  it("lists the required pointers", () => {
    expect(REQUIRED_FIELDS["article-journal"]).toEqual(["/title", "/creators", "/issued", "/container"]);
    expect(REQUIRED_FIELDS["social-post"]).toEqual(["/title", "/creators", "/issued", "/identifiers/platformPostId", "/identifiers/url"]);
    expect(REQUIRED_FIELDS.video).toEqual(REQUIRED_FIELDS["social-post"]);
    expect(REQUIRED_FIELDS["field-photo"]).toEqual(["/issued"]);
  });
});

describe("grounding: title", () => {
  it("verifies a title found in the document text", () => {
    const r = verifyDraft(draft(), [ev("/title", "Rivers of Memory", "embedded")], { documentText: TEXT });
    expect(r.fields["/title"]!.status).toBe("verified");
  });
  it("only searches the first 20,000 characters", () => {
    const r = verifyDraft(draft(), [ev("/title", "Rivers of Memory", "filename")], { documentText: "x ".repeat(10_001) + TEXT });
    expect(r.fields["/title"]!.status).toBe("unverified");
  });
  it("verifies a title found in the platform caption", () => {
    const d = draft({ type: "social-post", title: mt("Market day in Accra") });
    const r = verifyDraft(d, [ev("/title", "Market day in Accra", "platform-json")], { platformSnapshot: { caption: "Market day in Accra!! #ghana" } });
    expect(r.fields["/title"]!.status).toBe("verified");
  });
  it("verifies when two independent sources agree at similarity >= 0.9", () => {
    const evs = [ev("/title", "Rivers of Memory", "embedded"), ev("/title", "Rivers of memory.", "lookup", { provider: "crossref" })];
    expect(verifyDraft(draft(), evs, {}).fields["/title"]!.status).toBe("verified");
  });
  it("counts same kind and provider once (lookup/crossref twice is single-source)", () => {
    const evs = [ev("/title", "Rivers of Memory", "lookup", { provider: "crossref" }), ev("/title", "Rivers of Memory", "lookup", { provider: "crossref" })];
    expect(verifyDraft(draft(), evs, {}).fields["/title"]!.status).toBe("single-source");
  });
  it("counts two lookup providers as independent", () => {
    const evs = [ev("/title", "Rivers of Memory", "lookup", { provider: "crossref" }), ev("/title", "Rivers of Memory", "lookup", { provider: "openalex" })];
    expect(verifyDraft(draft(), evs, {}).fields["/title"]!.status).toBe("verified");
  });
  it("matches CJK titles in the document text", () => {
    const d = draft({ title: { variants: [{ lang: "zh", kind: "original", value: "河流的记忆" }] } });
    const r = verifyDraft(d, [ev("/title", "河流的记忆", "ocr")], { documentText: "第一章 河流的记忆 口述史" });
    expect(r.fields["/title"]!.status).toBe("verified");
  });
});

describe("filename-only evidence", () => {
  it("is unverified and needs review, with a plain sentence", () => {
    const r = verifyDraft(draft(), [ev("/title", "Rivers of Memory", "filename")], { documentText: "Completely different words here." });
    expect(r.fields["/title"]!.status).toBe("unverified");
    expect(r.overall).toBe("needs-review");
    expect(r.reasons).toContain("Title from the file name could not be found in the document text.");
  });
  it("is grounded by another rule when the text contains it", () => {
    const r = verifyDraft(draft(), [ev("/title", "Rivers of Memory", "filename")], { documentText: TEXT });
    expect(r.fields["/title"]!.status).toBe("verified");
  });
});

describe("grounding: creators", () => {
  it("verifies when every family name is in the document text", () => {
    const r = verifyDraft(draft(), [ev("/creators", [{ family: "Okafor", role: "author" }], "embedded")], { documentText: TEXT });
    expect(r.fields["/creators"]!.status).toBe("verified");
  });
  it("verifies via snapshot uploader fields for social handles", () => {
    const d = draft({ type: "social-post", creators: [{ handle: "@Ama_K", role: "uploader" }] });
    const r = verifyDraft(d, [ev("/creators", d.creators, "platform-json")], { platformSnapshot: { uploader_id: "ama_k" } });
    expect(r.fields["/creators"]!.status).toBe("verified");
  });
  it("where the platform names the account, its number is not its handle (FR-1030)", () => {
    const snap = { platformSnapshot: { uploader_id: "2815873", owner_username: "river.person" } };
    const status = (handle: string) => verifyDraft(draft({ type: "social-post", creators: [{ handle, role: "uploader" }] }), [], snap).fields["/creators"]!;
    expect(status("@River.Person")).toMatchObject({ status: "verified", checks: ["platform-handle"] });
    expect(status("2815873")).toMatchObject({ status: "conflict", reason: 'The handle "2815873" does not match the account recorded by the platform.' });
  });
  it("is single-source for one trustworthy source with no grounding", () => {
    const r = verifyDraft(draft(), [ev("/creators", [{ family: "Okafor", role: "author" }], "zotero")], {});
    expect(r.fields["/creators"]!.status).toBe("single-source");
  });
  it("verifies with a second independent source", () => {
    const c = [{ family: "Okafor", role: "author" }];
    const r = verifyDraft(draft(), [ev("/creators", c, "embedded"), ev("/creators", c, "refman")], {});
    expect(r.fields["/creators"]!.status).toBe("verified");
  });
  it("does not trust ai or filename alone", () => {
    const c = [{ family: "Okafor", role: "author" }];
    expect(verifyDraft(draft(), [ev("/creators", c, "filename")], {}).fields["/creators"]!.status).toBe("unverified");
  });
});

describe("platform identity", () => {
  const url = "https://www.youtube.com/watch?v=abc123";
  const snap = { id: "abc123", timestamp: 1_604_880_000, uploader_id: "@Ama_K" }; // 2020-11-09 UTC
  const base = () => draft({
    type: "video", title: mt("T"), issued: "2020-11-09",
    creators: [{ handle: "ama_k", role: "channel" }],
    identifiers: { platformPostId: "abc123", url },
  });
  const evs = (d: SourceDraft) => [
    ev("/identifiers/platformPostId", "abc123", "platform-json"),
    ev("/identifiers/url", url, "platform-json"),
    ev("/issued", d.issued, "platform-json"),
    ev("/creators", d.creators, "platform-json"),
  ];
  it("verifies matching id, url, date and handle (handle case/@ ignored)", () => {
    const d = base();
    const r = verifyDraft(d, evs(d), { platformSnapshot: snap });
    for (const f of ["/identifiers/platformPostId", "/identifiers/url", "/issued", "/creators"]) expect(r.fields[f]!.status, f).toBe("verified");
  });
  it("flags a post id that differs from the snapshot id", () => {
    const d = base();
    const r = verifyDraft(d, evs(d), { platformSnapshot: { ...snap, id: "zzz" } });
    expect(r.fields["/identifiers/platformPostId"]!.status).toBe("conflict");
  });
  it("flags a post id not present in the url", () => {
    const d = draft({ ...base(), identifiers: { platformPostId: "abc123", url: "https://www.youtube.com/watch?v=other" } });
    const r = verifyDraft(d, [], { platformSnapshot: snap });
    expect(r.fields["/identifiers/platformPostId"]!.status).toBe("conflict");
  });
  it("flags a date one day off the snapshot timestamp", () => {
    const d = draft({ ...base(), type: "social-post", issued: "2020-11-10" });
    const r = verifyDraft(d, evs(d), { platformSnapshot: snap });
    expect(r.fields["/issued"]!.status).toBe("conflict");
    expect(r.overall).toBe("needs-review");
  });
  it("compares dates at the precision of the less precise value, and accepts upload_date", () => {
    const d1 = draft({ ...base(), issued: "2020" });
    expect(verifyDraft(d1, evs(d1), { platformSnapshot: snap }).fields["/issued"]!.status).toBe("verified");
    const d2 = draft({ ...base(), issued: "2020-11-09" });
    expect(verifyDraft(d2, evs(d2), { platformSnapshot: { id: "abc123", upload_date: "20201109" } }).fields["/issued"]!.status).toBe("verified");
    const d3 = draft({ ...base(), issued: "2021-01" });
    expect(verifyDraft(d3, evs(d3), { platformSnapshot: snap }).fields["/issued"]!.status).toBe("conflict");
  });
  it("flags a handle that differs from the snapshot uploader", () => {
    const d = draft({ ...base(), creators: [{ handle: "someone_else", role: "channel" }] });
    const r = verifyDraft(d, evs(d), { platformSnapshot: snap });
    expect(r.fields["/creators"]!.status).toBe("conflict");
  });
});

describe("identifier integrity", () => {
  const withDoi = () => draft({ identifiers: { doi: "10.1000/xyz" } });
  const lookup = (title: string): LookupEvidence => ({ provider: "crossref", matchedIdentifier: "10.1000/xyz", title });
  it("verifies a DOI whose lookup title matches", () => {
    const r = verifyDraft(withDoi(), [], { lookups: [lookup("Rivers of memory")] });
    expect(r.fields["/identifiers/doi"]!.status).toBe("verified");
  });
  it("verifies when the lookup title matches the document text instead", () => {
    const d = draft({ title: mt("Something else"), identifiers: { doi: "10.1000/xyz" } });
    const r = verifyDraft(d, [], { documentText: TEXT, lookups: [lookup("Rivers of Memory")] });
    expect(r.fields["/identifiers/doi"]!.status).toBe("verified");
  });
  it("flags a DOI that resolves to a different work", () => {
    const r = verifyDraft(withDoi(), [], { lookups: [lookup("Quantum chromodynamics on a lattice")] });
    expect(r.fields["/identifiers/doi"]!.status).toBe("conflict");
    expect(r.fields["/identifiers/doi"]!.reason).toMatch(/different work/);
  });
  it("flags an ISBN that fails its checksum, accepts a valid one", () => {
    const bad = verifyDraft(draft({ type: "book", identifiers: { isbn: ["9780306406158"] } }), [], {});
    expect(bad.fields["/identifiers/isbn"]!.status).toBe("conflict");
    const ok = verifyDraft(draft({ type: "book", identifiers: { isbn: ["978-0-306-40615-7", "0306406152"] } }), [ev("/identifiers/isbn", ["9780306406157"], "embedded")], {});
    expect(ok.fields["/identifiers/isbn"]!.status).not.toBe("conflict");
  });
});

describe("cross-source conflict", () => {
  it("distinguishes a declared title from the extension's reading of the web page", () => {
    const caption = ev("/title", "Birds of the Arctic", "page-dom", { provider: "browser-extension" });
    const declared = ev("/title", "Rivers of Memory", "page-dom", { provider: "page-declared" });
    const title = verifyDraft(draft(), [caption, declared], {}).fields["/title"]!;
    expect(title.status).toBe("conflict");
    expect(title.reason).toContain('"Birds of the Arctic" (from the web page)');
    expect(title.reason).toContain('"Rivers of Memory" (from the details the page declares)');
    expect(sourceName(ev("/title", "A", "page-dom"))).toBe("the web page");
    expect(sourceName(ev("/title", "A", "lookup", { provider: "page-declared" }))).toBe("an online lookup (page-declared)");
  });
  it("flags very different titles and lists both values and sources", () => {
    const evs = [ev("/title", "Rivers of Memory", "embedded"), ev("/title", "Quantum chromodynamics", "lookup", { provider: "crossref" })];
    const f = verifyDraft(draft(), evs, {}).fields["/title"]!;
    expect(f.status).toBe("conflict");
    expect(f.values).toHaveLength(2);
    expect(f.values!.map((v) => v.source.kind).sort()).toEqual(["embedded", "lookup"]);
  });
  it("flags years differing by more than 1 but not by 1", () => {
    const far = verifyDraft(draft(), [ev("/issued", "2020", "embedded"), ev("/issued", "2023-05", "zotero")], {});
    expect(far.fields["/issued"]!.status).toBe("conflict");
    const near = verifyDraft(draft(), [ev("/issued", "2020", "embedded"), ev("/issued", "2021", "zotero")], {});
    expect(near.fields["/issued"]!.checks).not.toContain("cross-source");
  });
  it("flags a different first-creator family", () => {
    const evs = [ev("/creators", [{ family: "Okafor", role: "author" }], "embedded"), ev("/creators", [{ family: "Mensah", role: "author" }], "zotero")];
    expect(verifyDraft(draft(), evs, {}).fields["/creators"]!.status).toBe("conflict");
  });
  it("uses lookups from the context as a source", () => {
    const d = draft({ identifiers: { doi: "10.1000/xyz" } });
    const f = verifyDraft(d, [ev("/title", "Rivers of Memory", "embedded")], { lookups: [{ provider: "crossref", matchedIdentifier: "10.1000/xyz", title: "Totally unrelated words" }] }).fields["/title"]!;
    expect(f.status).toBe("conflict");
  });
});

describe("AI-produced values", () => {
  it("is unverified without a quote", () => {
    const r = verifyDraft(draft(), [ev("/title", "Rivers of Memory", "ai")], { documentText: TEXT });
    expect(r.fields["/title"]!.status).toBe("unverified");
  });
  it("is unverified when the quote is not in the text", () => {
    const r = verifyDraft(draft(), [ev("/title", "Rivers of Memory", "ai", { quote: "A made up sentence" })], { documentText: TEXT });
    expect(r.fields["/title"]!.status).toBe("unverified");
  });
  it("is verified when the quote is in the text (normalized)", () => {
    const r = verifyDraft(draft(), [ev("/title", "Rivers of Memory", "ai", { quote: "RIVERS of memory: oral histories" })], { documentText: TEXT });
    expect(r.fields["/title"]!.status).toBe("verified");
  });
  it("accepts a quote found in the platform snapshot", () => {
    const r = verifyDraft(draft(), [ev("/title", "Rivers of Memory", "ai", { quote: "Rivers of Memory" })], { platformSnapshot: { title: "Rivers of Memory" } });
    expect(r.fields["/title"]!.status).toBe("verified");
  });
});

describe("user evidence and overall", () => {
  it("user evidence is user-confirmed even when other rules would conflict", () => {
    const evs = [ev("/title", "Quantum", "embedded"), ev("/title", "Rivers of Memory", "user")];
    expect(verifyDraft(draft(), evs, { documentText: "nothing" }).fields["/title"]!.status).toBe("user-confirmed");
  });
  it("is ok when required fields are verified or single-source", () => {
    const evs = [
      ev("/title", "Rivers of Memory", "embedded"), ev("/creators", draft().creators, "embedded"),
      ev("/issued", "2020", "embedded"), ev("/container", mt("Journal of Oral History"), "embedded"),
    ];
    const r = verifyDraft(draft(), evs, { documentText: TEXT });
    expect(r.overall).toBe("ok");
    expect(r.reasons).toEqual([]);
  });
  it("a missing required field needs review", () => {
    const r = verifyDraft(draft({ container: undefined }), [], {});
    expect(r.fields["/container"]!.status).toBe("unverified");
    expect(r.overall).toBe("needs-review");
  });
  it("reasons never contain more than 80 characters of a value", () => {
    const long = "word ".repeat(200);
    const r = verifyDraft(draft({ title: mt(long) }), [ev("/title", long, "embedded"), ev("/title", "different", "zotero")], {});
    expect(r.reasons.length).toBeGreaterThan(0);
    expect(r.reasons.some((x) => x.includes(long.slice(0, 70)))).toBe(true);
    for (const s of r.reasons) expect(s).not.toContain(long.slice(0, 81));
  });
});

describe("never throws on odd input", () => {
  it("handles missing and non-string values", () => {
    const odd = { type: "article-journal", title: 42, creators: "nope", issued: { x: 1 }, identifiers: { doi: 7, isbn: "x" } } as unknown as SourceDraft;
    const evs = [{ field: "/title", value: { weird: true }, source: { kind: "ai" }, at: AT }, null, { field: 3 }] as unknown as FieldEvidence[];
    let r!: ReturnType<typeof verifyDraft>;
    expect(() => { r = verifyDraft(odd, evs, { documentText: 5 as unknown as string, platformSnapshot: "x" as unknown as Record<string, unknown> }); }).not.toThrow();
    expect(r.overall).toBe("needs-review");
    expect(() => verifyDraft(null as unknown as SourceDraft, null as unknown as FieldEvidence[], null as never)).not.toThrow();
    expect(() => verifyDraft({} as SourceDraft, [], {})).not.toThrow();
  });
});

describe("applyVerification", () => {
  it("caps confidence at 0.6 when needs-review, else unchanged", () => {
    expect(applyVerification(0.97, { fields: {}, overall: "needs-review", reasons: [] })).toBe(0.6);
    expect(applyVerification(0.4, { fields: {}, overall: "needs-review", reasons: [] })).toBe(0.4);
    expect(applyVerification(0.97, { fields: {}, overall: "ok", reasons: [] })).toBe(0.97);
  });
});

describe("recheckSourceFile", () => {
  const file = (): SourceFile => ({
    formatVersion: 1,
    source: { ...draft(), id: "x", folder: "f", citationKey: "k", provenance: { platformSnapshot: undefined } } as never,
    assets: [],
    annotations: [],
    fieldEvidence: [ev("/title", "Rivers of Memory", "filename"), ev("/issued", "2020", "user")],
    verification: { "/issued": { status: "user-confirmed", checks: ["user"] }, "/title": { status: "verified", checks: [] } },
  });
  it("recomputes verification from stored evidence", () => {
    const out = recheckSourceFile(file(), { documentText: "unrelated" });
    expect(out.verification["/title"]!.status).toBe("unverified");
  });
  it("preserves user-confirmed statuses exactly", () => {
    const f = file();
    const out = recheckSourceFile(f, {});
    expect(out.verification["/issued"]).toEqual({ status: "user-confirmed", checks: ["user"] });
  });
  it("drops a stale user-confirmed entry when the value changed since the user evidence", () => {
    const f = file();
    f.fieldEvidence = [ev("/issued", "2019", "user")];
    const out = recheckSourceFile(f, {});
    expect(out.verification["/issued"]!.status).not.toBe("user-confirmed");
  });
  it("keeps user-confirmed when the user evidence still matches the value", () => {
    const f = file();
    f.fieldEvidence = [ev("/issued", "2020", "user")];
    expect(recheckSourceFile(f, {}).verification["/issued"]).toEqual({ status: "user-confirmed", checks: ["user"] });
  });
  it("is pure: does not mutate the input", () => {
    const f = file();
    const before = JSON.stringify(f);
    const out = recheckSourceFile(f, { documentText: "unrelated" });
    expect(JSON.stringify(f)).toBe(before);
    expect(out).not.toBe(f);
  });
});

describe("review round 1: evidence must support the current value", () => {
  it("C1: a draft title the evidence does not support is a conflict, even with two agreeing-with-each-other sources", () => {
    const d = draft({ title: mt("Hallucinated Title") });
    const one = verifyDraft(d, [ev("/title", "Rivers of Memory", "embedded")], {});
    expect(one.fields["/title"]!.status).toBe("conflict");
    expect(one.fields["/title"]!.values!.length).toBe(1);
    expect(one.fields["/title"]!.values![0]!.source.kind).toBe("embedded");
    expect(one.fields["/title"]!.current).toEqual(mt("Hallucinated Title"));
    const two = verifyDraft(d, [ev("/title", "Rivers of Memory", "embedded"), ev("/title", "Rivers of Memory", "zotero")], {});
    expect(two.fields["/title"]!.status).toBe("conflict");
    expect(two.overall).toBe("needs-review");
  });
  it("C1: disagreeing filename or ai evidence alone is unverified, not conflict", () => {
    const d = draft({ title: mt("Hallucinated Title") });
    expect(verifyDraft(d, [ev("/title", "Rivers of Memory", "filename")], {}).fields["/title"]!.status).toBe("unverified");
    expect(verifyDraft(d, [ev("/title", "Rivers of Memory", "ai", { quote: "Rivers of Memory" })], { documentText: TEXT }).fields["/title"]!.status).toBe("unverified");
  });
  it("C2: a lookup for a different DOI is not evidence for this draft", () => {
    const d = draft({ identifiers: { doi: "10.1000/xyz" } });
    const other: LookupEvidence = { provider: "crossref", matchedIdentifier: "10.9999/other", title: "Quantum chromodynamics" };
    const r = verifyDraft(d, [ev("/title", "Rivers of Memory", "embedded")], { lookups: [other] });
    expect(r.fields["/title"]!.status).toBe("single-source");
    expect(r.fields["/identifiers/doi"]).toBeUndefined();
  });
  it("C2: a lookup without matchedIdentifier counts only when its value agrees with the draft", () => {
    const e = [ev("/title", "Rivers of Memory", "embedded")];
    const agreeing = verifyDraft(draft(), e, { lookups: [{ provider: "crossref", title: "Rivers of Memory" }] });
    expect(agreeing.fields["/title"]!.status).toBe("verified");
    const unrelated = verifyDraft(draft(), e, { lookups: [{ provider: "crossref", title: "Quantum chromodynamics" }] });
    expect(unrelated.fields["/title"]!.status).toBe("single-source");
  });
  it("C3: an AI quote must contain the value", () => {
    const d = draft({ title: mt("Quantum Physics") });
    const r = verifyDraft(d, [ev("/title", "Quantum Physics", "ai", { quote: "oral histories" })], { documentText: "Rivers of Memory: oral histories of the river." });
    expect(r.fields["/title"]!.status).toBe("unverified");
    const dd = draft({ issued: "1999" });
    const r2 = verifyDraft(dd, [ev("/issued", "1999", "ai", { quote: "the" })], { documentText: "the oral histories" });
    expect(r2.fields["/issued"]!.status).toBe("unverified");
    const r3 = verifyDraft(dd, [ev("/issued", "1999", "ai", { quote: "the oral histories" })], { documentText: "the oral histories" });
    expect(r3.fields["/issued"]!.status).toBe("unverified");
    const r4 = verifyDraft(dd, [ev("/issued", "1999", "ai", { quote: "published in 1999 by" })], { documentText: "first published in 1999 by Okafor" });
    expect(r4.fields["/issued"]!.status).toBe("verified");
  });
  it("C3: a quote shorter than 3 tokens is not enough", () => {
    const r = verifyDraft(draft(), [ev("/title", "Rivers of Memory", "ai", { quote: "Rivers of" })], { documentText: TEXT });
    expect(r.fields["/title"]!.status).toBe("unverified");
  });
  it("I4: short titles and names are not grounded inside longer words", () => {
    const d = draft({ title: mt("Re") });
    expect(verifyDraft(d, [ev("/title", "Re", "filename")], { documentText: "There is nothing here" }).fields["/title"]!.status).toBe("unverified");
    const d2 = draft({ title: mt("River stories") });
    expect(verifyDraft(d2, [ev("/title", "River stories", "filename")], { documentText: "Rivers stories everywhere" }).fields["/title"]!.status).toBe("unverified");
    const d3 = draft({ creators: [{ family: "Li", role: "author" }] });
    expect(verifyDraft(d3, [ev("/creators", d3.creators, "filename")], { documentText: "a list of things" }).fields["/creators"]!.status).toBe("unverified");
    expect(verifyDraft(d3, [ev("/creators", d3.creators, "filename")], { documentText: "by Li, 2020" }).fields["/creators"]!.status).toBe("unverified");
  });
  it("I5: user evidence for an old value does not confirm a changed value", () => {
    const d = draft({ title: mt("New title here") });
    const r = verifyDraft(d, [ev("/title", "Old title here", "user")], {});
    expect(r.fields["/title"]!.status).not.toBe("user-confirmed");
  });
  it("normalizeTitle keeps kana voicing marks", () => {
    expect(normalizeTitle("バス")).not.toBe(normalizeTitle("ハス"));
    expect(titleSimilarity("バス", "ハス")).toBeLessThan(0.9);
  });
  it("dates accept ? and ~ qualifiers and ISO timestamps; unparseable dates are unverified", () => {
    const evs = (v: string) => [ev("/issued", v, "embedded")];
    expect(verifyDraft(draft({ issued: "2020?" }), evs("2020?"), {}).fields["/issued"]!.status).toBe("single-source");
    expect(verifyDraft(draft({ issued: "2020-05-01T10:00:00Z" }), evs("2020-05-01"), {}).fields["/issued"]!.status).toBe("single-source");
    const bad = verifyDraft(draft({ issued: "last spring" }), evs("last spring"), {});
    expect(bad.fields["/issued"]!.status).toBe("unverified");
    expect(bad.fields["/issued"]!.reason).toMatch(/not in a form/);
  });
  it("literal creators in 'Family, Given' form compare by family name", () => {
    const d = draft({ creators: [{ literal: "Okafor, Ada", role: "author" }] });
    const r = verifyDraft(d, [ev("/creators", [{ family: "Okafor", role: "author" }], "embedded"), ev("/creators", [{ family: "Okafor", role: "author" }], "zotero")], {});
    expect(r.fields["/creators"]!.status).toBe("verified");
  });
});

describe("review round 2", () => {
  const okaforMensah = [{ family: "Okafor", role: "author" }, { family: "Mensah", role: "author" }];
  it("creators agree only as a full ordered list (fabricated co-author)", () => {
    const d = draft({ creators: [{ family: "Okafor", role: "author" }, { family: "Fabricated", role: "author" }] });
    const r = verifyDraft(d, [ev("/creators", okaforMensah, "embedded")], {});
    expect(r.fields["/creators"]!.status).toBe("conflict");
    const r2 = verifyDraft(d, [ev("/creators", okaforMensah, "embedded"), ev("/creators", okaforMensah, "zotero")], { documentText: "Okafor" });
    expect(r2.fields["/creators"]!.status).toBe("conflict");
    const r3 = verifyDraft(d, [ev("/creators", okaforMensah, "filename")], {});
    expect(r3.fields["/creators"]!.status).toBe("unverified");
  });
  it("cross-source creators conflict on a differing co-author, not on given-name forms", () => {
    const c = verifyDraft(draft({ creators: okaforMensah }), [ev("/creators", okaforMensah, "embedded"), ev("/creators", [okaforMensah[0]], "zotero")], {});
    expect(c.fields["/creators"]!.checks).toContain("cross-source");
    const lit = draft({ creators: [{ literal: "Ada Okafor", role: "author" }] });
    const ok = verifyDraft(lit, [ev("/creators", [{ family: "Okafor", given: "Ada", role: "author" }], "embedded"), ev("/creators", [{ literal: "Okafor, Ada", role: "author" }], "zotero")], {});
    expect(ok.fields["/creators"]!.status).toBe("verified");
  });
  it("AI quote must name every creator", () => {
    const d = draft({ creators: okaforMensah });
    const ai = (quote: string) => verifyDraft(d, [ev("/creators", okaforMensah, "ai", { quote })], { documentText: "by Okafor and Mensah, 2020 edition" }).fields["/creators"]!.status;
    expect(ai("by Okafor and Mensah")).toBe("verified");
    expect(ai("by Okafor and others")).toBe("unverified");
  });
  it("user-confirmed needs strict agreement", () => {
    const st = (field: string, d: SourceDraft, value: unknown) => verifyDraft(d, [ev(field, value, "user")], {}).fields[field]!.status;
    expect(st("/title", draft({ title: mt("Rivers of Memory") }), "Rivers of Memory")).toBe("user-confirmed");
    expect(st("/title", draft({ title: mt("Rivers of Memories") }), "Rivers of Memory")).not.toBe("user-confirmed");
    expect(st("/creators", draft({ creators: okaforMensah }), [okaforMensah[0]])).not.toBe("user-confirmed");
    expect(st("/issued", draft({ issued: "2020-05-01" }), "2020")).not.toBe("user-confirmed");
  });
  it("recheck drops a prior user-confirmed when no user evidence exists", () => {
    const f: SourceFile = {
      formatVersion: 1,
      source: { ...draft(), id: "x", folder: "f", citationKey: "k", provenance: {} } as never,
      assets: [], annotations: [],
      fieldEvidence: [ev("/title", "Rivers of Memory", "ai")],
      verification: { "/title": { status: "user-confirmed", checks: ["user"] } },
    };
    expect(recheckSourceFile(f, {}).verification["/title"]!.status).not.toBe("user-confirmed");
  });
  it("only real user evidence ever carries kind user", () => {
    const d = draft({ title: mt("Hallucinated Title") });
    const r = verifyDraft(d, [ev("/title", "Rivers of Memory", "embedded")], {});
    expect(JSON.stringify(r.fields)).not.toContain('"kind":"user"');
  });
  it("halfwidth kana keep voicing marks", () => {
    expect(normalizeTitle("ﾊﾞｽ")).toBe(normalizeTitle("バス"));
    expect(normalizeTitle("ﾊﾞｽ")).not.toBe(normalizeTitle("ﾊｽ"));
  });
  it("impossible dates are unverified", () => {
    const r = verifyDraft(draft({ issued: "2020-13-45" }), [ev("/issued", "2020-13-45", "embedded")], {});
    expect(r.fields["/issued"]!.status).toBe("unverified");
  });
  it("url and post id compare case-sensitively", () => {
    const d = draft({ type: "video", identifiers: { platformPostId: "AbC", url: "https://x.test/v/AbC" } });
    const r = verifyDraft(d, [ev("/identifiers/url", "https://x.test/v/abc", "platform-json")], {});
    expect(r.fields["/identifiers/url"]!.status).toBe("conflict");
  });
  it("mixed Latin+CJK needles respect Latin word boundaries", () => {
    const d = draft({ title: { variants: [{ lang: "zh", kind: "original", value: "AI時代" }] } });
    expect(verifyDraft(d, [ev("/title", "AI時代", "filename")], { documentText: "OpenAI時代 の物語" }).fields["/title"]!.status).toBe("unverified");
    expect(verifyDraft(d, [ev("/title", "AI時代", "filename")], { documentText: "the AI時代 の物語" }).fields["/title"]!.status).toBe("verified");
  });
});

describe("review round 3", () => {
  const cr = (c: unknown[], d: Record<string, unknown> = {}, evKind = "embedded", text?: string) =>
    verifyDraft(draft({ creators: c, ...d }), [ev("/creators", c, evKind)], { documentText: text }).fields["/creators"]!.status;
  it("comma-less organisation literals are compared whole, not by last word", () => {
    const org = [{ literal: "Fake Research Organization", role: "author" }];
    expect(cr(org, {}, "filename", "Report by the World Health Organization, 2020")).toBe("unverified");
    expect(cr([{ literal: "World Health Organization", role: "author" }], {}, "filename", "Report by the World Health Organization, 2020")).toBe("verified");
    const d = draft({ creators: [{ literal: "Ghost Writer", role: "author" }] });
    expect(verifyDraft(d, [ev("/creators", [{ literal: "Real Writer", role: "author" }], "embedded")], {}).fields["/creators"]!.status).toBe("conflict");
  });
  it("literal vs structured names agree only when given and family both match", () => {
    const agreeWith = (lit: string, struct: Record<string, unknown>) =>
      verifyDraft(draft({ creators: [{ literal: lit, role: "author" }] }), [ev("/creators", [{ ...struct, role: "author" }], "embedded")], {}).fields["/creators"]!.status;
    expect(agreeWith("山田 太郎", { family: "山田", given: "太郎" })).toBe("single-source");
    expect(agreeWith("Ada Okafor", { family: "Okafor", given: "Ada" })).toBe("single-source");
    expect(agreeWith("Ada Okafor", { family: "Okafor" })).toBe("conflict");
  });
  it("given names must match when both are present; a handle does not rescue a family mismatch", () => {
    const base = [{ family: "Okafor", given: "Ada", role: "author" }];
    expect(cr(base, {}, "embedded")).toBe("single-source");
    const d = draft({ creators: base });
    expect(verifyDraft(d, [ev("/creators", [{ family: "Okafor", given: "Bola", role: "author" }], "embedded")], {}).fields["/creators"]!.status).toBe("conflict");
    const h = draft({ creators: [{ family: "Okafor", handle: "@ada", role: "author" }] });
    expect(verifyDraft(h, [ev("/creators", [{ family: "Mensah", handle: "ada", role: "author" }], "embedded")], {}).fields["/creators"]!.status).toBe("conflict");
  });
  it("strict user-confirmed: identifier arrays set-equal, title variants equal, creators exact", () => {
    const st = (field: string, d: SourceDraft, v: unknown) => verifyDraft(d, [ev(field, v, "user")], {}).fields[field]?.status;
    const book = (isbn: string[]) => draft({ type: "book", identifiers: { isbn } });
    expect(st("/identifiers/isbn", book(["9780306406157", "0306406152"]), ["9780306406157"])).not.toBe("user-confirmed");
    expect(st("/identifiers/isbn", book(["978-0-306-40615-7"]), ["9780306406157"])).toBe("user-confirmed");
    const two = { variants: [...mt("Rivers of Memory").variants, { lang: "fr", kind: "translated", value: "Rivieres de memoire" }] };
    expect(st("/title", draft({ title: two }), mt("Rivers of Memory"))).not.toBe("user-confirmed");
    expect(st("/title", draft({ title: two }), two)).toBe("user-confirmed");
    const c1 = [{ family: "Okafor", given: "Ada", role: "author" }];
    expect(st("/creators", draft({ creators: [{ family: "Okafor", given: "Bola", role: "author" }] }), c1)).not.toBe("user-confirmed");
    expect(st("/creators", draft({ creators: [{ literal: "Okafor, Ada", role: "author" }] }), c1)).not.toBe("user-confirmed");
    expect(st("/creators", draft({ creators: c1 }), c1)).toBe("user-confirmed");
  });
  it("integrity checks override user-confirmed", () => {
    const d = draft({ type: "book", identifiers: { isbn: ["9780306406158"] } });
    expect(verifyDraft(d, [ev("/identifiers/isbn", ["9780306406158"], "user")], {}).fields["/identifiers/isbn"]!.status).toBe("conflict");
    const doi = draft({ identifiers: { doi: "10.1000/xyz" } });
    const r = verifyDraft(doi, [ev("/identifiers/doi", "10.1000/xyz", "user")], { lookups: [{ provider: "crossref", matchedIdentifier: "10.1000/xyz", title: "Quantum chromodynamics on a lattice" }] });
    expect(r.fields["/identifiers/doi"]!.status).toBe("conflict");
  });
  it("near-match titles are unverified, 'differs slightly from the source'", () => {
    const d = draft({ title: mt("one two three four five six seven eight nine ten") });
    const r = verifyDraft(d, [ev("/title", "one two three four five six seven eight nine tenn", "embedded")], {});
    expect(near(r)).toBe(true);
    function near(x: ReturnType<typeof verifyDraft>) { return x.fields["/title"]!.status === "unverified" && /differs slightly from the source/.test(x.fields["/title"]!.reason!); }
  });
  it("a date more precise than every source is unverified", () => {
    const r = verifyDraft(draft({ issued: "2020-05-01" }), [ev("/issued", "2020", "embedded")], {});
    expect(r.fields["/issued"]!.status).toBe("unverified");
    expect(r.fields["/issued"]!.reason).toMatch(/more precise than any source/);
    expect(verifyDraft(draft({ issued: "2020" }), [ev("/issued", "2020-05-01", "embedded")], {}).fields["/issued"]!.status).toBe("single-source");
  });
  it("AI-quoted values obey the minimum-length rule", () => {
    const d = draft({ title: mt("Re") });
    const r = verifyDraft(d, [ev("/title", "Re", "ai", { quote: "Re: the oral histories" })], { documentText: "Re: the oral histories of rivers" });
    expect(r.fields["/title"]!.status).toBe("unverified");
  });
  it("other text fields compare case/punctuation-insensitively; ISSN and URL canonicalised", () => {
    const pub = draft({ type: "book", publisher: "Oxford University Press" });
    expect(verifyDraft(pub, [ev("/publisher", "oxford university press.", "embedded")], {}).fields["/publisher"]!.status).toBe("single-source");
    const issn = draft({ identifiers: { issn: "1234-567x" } });
    expect(verifyDraft(issn, [ev("/identifiers/issn", "1234567X", "embedded")], {}).fields["/identifiers/issn"]!.status).toBe("single-source");
    const url = draft({ identifiers: { url: "https://Example.com/Path?Q=1" } });
    expect(verifyDraft(url, [ev("/identifiers/url", "https://example.com/Path?Q=1", "embedded")], {}).fields["/identifiers/url"]!.status).toBe("single-source");
    expect(verifyDraft(url, [ev("/identifiers/url", "https://example.com/path?q=1", "embedded")], {}).fields["/identifiers/url"]!.status).toBe("conflict");
  });
  it("creatorsText shows the whole literal; ISO times are validated", () => {
    const d = draft({ creators: [{ literal: "Fake Research Organization", role: "author" }] });
    const r = verifyDraft(d, [ev("/creators", [{ literal: "World Health Organization", role: "author" }], "embedded")], {});
    expect(r.reasons.join(" ")).toContain("Fake Research Organization");
    expect(verifyDraft(draft({ issued: "2020-05-01T99:99:00Z" }), [ev("/issued", "2020-05-01", "embedded")], {}).fields["/issued"]!.status).toBe("unverified");
  });
});

describe("review round 4", () => {
  const VALID = "9780306406157";
  const INVENTED = "9781234567897"; // passes the checksum, but no source lists it
  const book = (isbn: string[]) => draft({ type: "book", publisher: "P", identifiers: { isbn } });
  const stored = (source: SourceDraft, evidence: FieldEvidence[], field: string): SourceFile => ({
    formatVersion: 1,
    source: { ...source, id: "x", folder: "f", citationKey: "k", provenance: {} } as never,
    assets: [],
    annotations: [],
    fieldEvidence: evidence,
    verification: { [field]: { status: "user-confirmed", checks: ["user"] } },
  });

  it("B1: recheck does not keep user-confirmed for an ISBN that fails its checksum", () => {
    const sf = stored(book(["9780306406158"]), [ev("/identifiers/isbn", ["9780306406158"], "user")], "/identifiers/isbn");
    const v = recheckSourceFile(sf, {}).verification["/identifiers/isbn"]!;
    expect(v.status).toBe("conflict");
    expect(v.checks).toEqual(["isbn-checksum"]);
  });
  it("B2: recheck does not keep user-confirmed for a DOI that a new lookup resolves to a different work", () => {
    const sf = stored(draft({ identifiers: { doi: "10.1000/xyz" } }), [ev("/identifiers/doi", "10.1000/xyz", "user")], "/identifiers/doi");
    const lookups: LookupEvidence[] = [{ provider: "crossref", matchedIdentifier: "10.1000/xyz", title: "Quantum chromodynamics on a lattice" }];
    const v = recheckSourceFile(sf, { lookups }).verification["/identifiers/doi"]!;
    expect(v.status).toBe("conflict");
    expect(v.checks).toEqual(["doi-lookup"]);
    // Without the lookup nothing contradicts the user, so the stored entry is kept.
    expect(recheckSourceFile(sf, {}).verification["/identifiers/doi"]!.status).toBe("user-confirmed");
  });

  it("A1: an identifier list is supported only when the source lists every value", () => {
    const r = verifyDraft(book([VALID, INVENTED]), [ev("/identifiers/isbn", [VALID], "embedded")], {});
    const v = r.fields["/identifiers/isbn"]!;
    expect(v.status).toBe("unverified");
    expect(v.reason).toContain(INVENTED);
    expect(v.reason).not.toContain(VALID);
    expect(verifyDraft(book([VALID]), [ev("/identifiers/isbn", [VALID, "0306406152"], "embedded")], {}).fields["/identifiers/isbn"]!.status).toBe("single-source");
    expect(verifyDraft(book([VALID]), [ev("/identifiers/isbn", ["978-0-306-40615-7"], "embedded")], {}).fields["/identifiers/isbn"]!.status).toBe("single-source");
    expect(verifyDraft(book([INVENTED]), [ev("/identifiers/isbn", [VALID], "embedded")], {}).fields["/identifiers/isbn"]!.status).toBe("conflict");
  });
  it("A2: two sources verify an identifier list only when both list every value", () => {
    const st = (isbn: string[], a: string[], b: string[]) =>
      verifyDraft(book(isbn), [ev("/identifiers/isbn", a, "embedded"), ev("/identifiers/isbn", b, "zotero")], {}).fields["/identifiers/isbn"]!;
    expect(st([VALID, INVENTED], [VALID], [VALID]).status).toBe("unverified");
    expect(st([VALID, INVENTED], [VALID], [VALID]).reason).toContain(INVENTED);
    expect(st([VALID, INVENTED], [VALID, INVENTED], [VALID]).status).toBe("single-source");
    expect(st([VALID, INVENTED], [VALID, INVENTED], [INVENTED, VALID]).status).toBe("verified");
    expect(st([VALID], [VALID], [VALID, INVENTED]).status).toBe("verified");
    expect(st([VALID], [VALID, "0306406152"], [VALID, INVENTED]).status).toBe("single-source");
    // Each value has a source, but no source lists them all: not enough.
    const split = st([VALID, INVENTED], [VALID], [INVENTED]);
    expect(split.status).toBe("unverified");
    expect(split.reason).toMatch(/no single source lists all/);
  });
  it("A: the names of unsupported identifiers are clipped in the reason", () => {
    const long = "9".repeat(200);
    const d = draft({ identifiers: { isbn: undefined, custom: [VALID, long] } });
    const v = verifyDraft(d, [ev("/identifiers/custom", [VALID], "embedded")], {}).fields["/identifiers/custom"]!;
    expect(v.status).toBe("unverified");
    expect(v.reason).not.toContain("9".repeat(81));
  });
  it("A: an AI quote must contain every value of an identifier list", () => {
    const text = "Published 2020. ISBN 978-0-306-40615-7 (hardback), printed in Lagos.";
    const ai = (isbn: string[]) =>
      verifyDraft(book(isbn), [ev("/identifiers/isbn", isbn, "ai", { quote: "ISBN 978-0-306-40615-7 (hardback)" })], { documentText: text }).fields["/identifiers/isbn"]!.status;
    expect(ai([VALID])).toBe("verified");
    expect(ai([VALID, INVENTED])).toBe("unverified");
  });

  it("D4: an AI date quote must state every component of the date", () => {
    const ai = (issued: string, quote: string, more: FieldEvidence[] = []) =>
      verifyDraft(draft({ issued }), [ev("/issued", issued, "ai", { quote }), ...more], { documentText: `Preface. ${quote} the press.` }).fields["/issued"]!;
    const d4 = ai("2020-05-17", "first published in 2020 by", [ev("/issued", "2020", "embedded")]);
    expect(d4.status).toBe("unverified");
    expect(d4.reason).toMatch(/does not clearly state/);
    expect(ai("2020-05-01", "first published 2020 by").status).toBe("unverified");
    expect(ai("2020", "first published in 2020 by").status).toBe("verified");
    expect(ai("2020-05", "first published in 2020 by").status).toBe("unverified");
    // the day must be stated too
    expect(ai("2020-05-17", "first published in May 2020 by").status).toBe("unverified");
    expect(ai("2020-05-17", "first published on 18 May 2020 by").status).toBe("unverified");
    expect(ai("2020-05-17", "first published on 17 June 2020 by").status).toBe("unverified");
    expect(ai("2020-05-17", "first published on 17 May 2021 by").status).toBe("unverified");
    // components scattered through the quote are not a date expression
    expect(ai("2020-05-17", "volume 17 of the series may appear in 2020 by").status).toBe("unverified");
    expect(ai("2020-05", "the results may change in 2020 by").status).toBe("unverified");
    expect(ai("2020-10-03", "found in 3 out of 2020 items by").status).toBe("unverified");
    expect(ai("2020-05-17", "between May 17 and June 3, 2020 by").status).toBe("unverified");
  });
  it("D4: recognises dates written with numbers or month names in common languages", () => {
    const ok = (issued: string, quote: string) =>
      verifyDraft(draft({ issued }), [ev("/issued", issued, "ai", { quote })], { documentText: `Preface. ${quote} and more.` }).fields["/issued"]!.status;
    for (const q of [
      "first published on 17 May 2020", "first published May 17, 2020", "published on the 17th of May, 2020", "published 17 May, 2020 online",
      "publicado el 17 de mayo de 2020", "publicado em 17 de maio de 2020", "publié le 17 mai 2020", "erschienen am 17. Mai 2020",
      "published on 2020-05-17 online", "published on 2020/05/17 online", "published on 17.05.2020 online", "published on 5/17/2020 online", "2020年5月17日 発行",
    ]) expect([q, ok("2020-05-17", q)]).toEqual([q, "verified"]);
    for (const [issued, q] of [
      ["2020-03", "publicado em março de 2020"], ["2020-08", "paru en août 2020 chez"], ["2020-03", "erschienen im März 2020 bei"],
      ["2020-12", "publié en décembre 2020 chez"], ["2020-01", "publicado en enero de 2020"], ["2020-05", "first published May 17, 2020"],
      ["2020-09", "first published Sept. 2020 by"], ["2020-05", "first published 05/2020 by"], ["2020", "first published May 17, 2020"],
      ["2020-05-01", "publié le 1er mai 2020"],
    ] as const) expect([q, ok(issued, q)]).toEqual([q, "verified"]);
    // 05/06/2020 could be 5 June or May 6: too ambiguous to back either
    expect(ok("2020-06-05", "published on 05/06/2020 online")).toBe("unverified");
    expect(ok("2020-05-06", "published on 05/06/2020 online")).toBe("unverified");
  });

  it("C15: a matching handle supports an added family name only for social posts and videos", () => {
    const creators = [{ family: "Fabricated", handle: "real", role: "author" }];
    const evs = [ev("/creators", [{ handle: "real" }], "embedded")];
    const plain = verifyDraft(draft({ creators }), evs, {}).fields["/creators"]!;
    expect(plain.status).toBe("conflict");
    expect(plain.reason).toContain('"Fabricated (@real)"');
    expect(plain.reason).toContain('"@real"');
    expect(verifyDraft(draft({ type: "social-post", creators }), evs, {}).fields["/creators"]!.status).toBe("single-source");
    expect(verifyDraft(draft({ type: "video", creators }), evs, {}).fields["/creators"]!.status).toBe("single-source");
    // two sources that only share the handle do not make it verified either
    const two = [ev("/creators", [{ handle: "real" }], "embedded"), ev("/creators", [{ handle: "real" }], "zotero")];
    expect(verifyDraft(draft({ creators }), two, {}).fields["/creators"]!.status).toBe("conflict");
    // identical handle-only records still agree for any type
    expect(verifyDraft(draft({ type: "webpage", creators: [{ handle: "@real", role: "author" }] }), evs, {}).fields["/creators"]!.status).toBe("single-source");
    // a platform snapshot handle does not verify an added family name outside social types
    const snap = { platformSnapshot: { uploader_id: "real" } };
    expect(verifyDraft(draft({ creators }), [], snap).fields["/creators"]!.status).not.toBe("verified");
    expect(verifyDraft(draft({ type: "video", creators }), [], snap).fields["/creators"]!.status).toBe("verified");
  });

  it("reasons show given names, so an initial against a full given name reads clearly (and stays a conflict)", () => {
    const d = draft({ creators: [{ family: "Okafor", given: "A.", role: "author" }] });
    const v = verifyDraft(d, [ev("/creators", [{ family: "Okafor", given: "Ada", role: "author" }], "embedded")], {}).fields["/creators"]!;
    expect(v.status).toBe("conflict");
    expect(v.reason).toContain('"Okafor, A."');
    expect(v.reason).toContain('"Okafor, Ada"');
    const x = verifyDraft(draft({ creators: [{ family: "Okafor", given: "Ada", role: "author" }, { literal: "World Health Organization", role: "author" }, { handle: "@ada", role: "author" }] }), [
      ev("/creators", [{ family: "Okafor", given: "Ada" }], "embedded"), ev("/creators", [{ family: "Mensah", given: "Kofi" }], "zotero"),
    ], {}).fields["/creators"]!;
    expect(x.reason).toContain('"Okafor, Ada" (from');
    expect(x.reason).toContain('"Mensah, Kofi" (from');
  });

  it("a value that no longer matches what the researcher confirmed, with nothing else behind it, is unverified (not silent)", () => {
    const r = verifyDraft(book([VALID, INVENTED]), [ev("/identifiers/isbn", [VALID], "user")], {});
    expect(r.fields["/identifiers/isbn"]!.status).toBe("unverified");
    expect(r.fields["/identifiers/isbn"]!.reason).toMatch(/no longer matches the value the researcher confirmed/);
  });
});

describe("review round 5", () => {
  const aiDate = (issued: string, quote: string) =>
    verifyDraft(draft({ issued }), [ev("/issued", issued, "ai", { quote })], { documentText: `Front matter. ${quote} end.` }).fields["/issued"]!.status;

  it("a volume, issue or page number next to a month is not the day", () => {
    expect(aiDate("2020-05-03", "Vol. 12, No. 3, May 2020, pp. 1-20")).toBe("unverified");
    expect(aiDate("2020-05-12", "Volume 12 May 2020 issue")).toBe("unverified");
    expect(aiDate("2020-05-17", "page 17 of May 2020 newsletter")).toBe("unverified");
    expect(aiDate("2020-05-03", "Nr. 3 Mai 2020 der Zeitschrift")).toBe("unverified");
    expect(aiDate("2020-05-03", "núm. 3 de mayo de 2020")).toBe("unverified");
    expect(aiDate("2020-05-03", "issue 3, May 2020 of the journal")).toBe("unverified");
    expect(aiDate("2020-05", "Heft 5/2020 der Zeitschrift")).toBe("unverified");
    expect(aiDate("2020-05-17", "doi 10.1101/2020.05.17.123456 preprint")).toBe("unverified");
    expect(aiDate("2020-05", "the results may 2020 vary")).toBe("unverified");
    // the month and year of a masthead are still stated
    expect(aiDate("2020-05", "Vol. 12, No. 3, May 2020, pp. 1-20")).toBe("verified");
    expect(aiDate("2020-05", "Volume 12 May 2020 issue")).toBe("verified");
  });
  it("keeps the usual written date forms", () => {
    for (const q of [
      "first published May 17, 2020 by", "first published 17 May 2020 by", "erschienen am 17. Mai 2020 bei", "publicado el 17 de mayo de 2020",
      "received 17 May 2020; accepted 2 July 2020", "Sunday, 17 May 2020", "published on the 17th of May, 2020", "publié le 17 mai 2020 chez",
      "publicado em 17 de maio de 2020", "posted May the 17th, 2020 online",
    ]) expect([q, aiDate("2020-05-17", q)]).toEqual([q, "verified"]);
    expect(aiDate("2020-06-05", "published 5 June, 2020 online")).toBe("verified");
    expect(aiDate("2020-06-05", "June 5th 2020 edition")).toBe("verified");
    expect(aiDate("2020-05", "May, 2020 edition of")).toBe("verified");
    expect(aiDate("2020-05-01", "publié le 1er mai 2020")).toBe("verified");
  });

  it("C18: an AI creator quote must show the given name, or the initial next to the family name", () => {
    const ai = (given: string, quote: string) => {
      const creators = [{ family: "Okafor", given, role: "author" }];
      return verifyDraft(draft({ creators }), [ev("/creators", creators, "ai", { quote })], { documentText: `Intro. ${quote} end.` }).fields["/creators"]!.status;
    };
    expect(ai("Bola", "written by A. Okafor in 2020")).toBe("unverified");
    expect(ai("Bola", "written by Okafor in 2020")).toBe("unverified");
    expect(ai("Ada", "written by A. Okafor in 2020")).toBe("unverified");
    expect(ai("B.", "written by A. Okafor in 2020")).toBe("unverified");
    expect(ai("A.", "a paper written by Okafor in 2020")).toBe("unverified"); // "a" is there, but not next to the name
    expect(ai("Ada", "written by Ada Okafor in 2020")).toBe("verified");
    expect(ai("Ada", "written by Okafor, Ada in 2020")).toBe("verified");
    expect(ai("A.", "written by A. Okafor in 2020")).toBe("verified");
    expect(ai("A", "written by Okafor, A. in 2020")).toBe("verified");
    expect(ai("A. B.", "written by A.B. Okafor in 2020")).toBe("verified");
  });

  describe("every original or romanized title variant must be supported", () => {
    const tv = (vs: [string, string][]) => ({ variants: vs.map(([kind, value]) => ({ lang: kind === "original" ? "es" : "en", kind, value })) });
    const fake = tv([["original", "Ríos inventados de la nada"], ["translated", "Rivers of Memory"]]);
    const real = tv([["original", "Ríos de la memoria"], ["translated", "Rivers of Memory"]]);
    const DOC = "Rivers of Memory by A. Okafor";
    it("G4: evidence for the translation does not support a fabricated original", () => {
      const v = verifyDraft(draft({ title: fake }), [ev("/title", mt("Rivers of Memory"), "embedded")], {}).fields["/title"]!;
      expect(v.status).toBe("conflict");
      expect(verifyDraft(draft({ title: real }), [ev("/title", "Ríos de la memoria", "embedded")], {}).fields["/title"]!.status).toBe("single-source");
      expect(verifyDraft(draft({ container: fake }), [ev("/container", "Rivers of Memory", "embedded")], {}).fields["/container"]!.status).toBe("conflict");
    });
    it("G5: an AI quote of the translation does not verify a fabricated original", () => {
      const r = verifyDraft(draft({ title: fake }), [ev("/title", fake, "ai", { quote: DOC })], { documentText: DOC });
      expect(r.fields["/title"]!.status).toBe("unverified");
      const ok = verifyDraft(draft({ title: real }), [ev("/title", real, "ai", { quote: "Ríos de la memoria, por A. Okafor" })], { documentText: "Ríos de la memoria, por A. Okafor" });
      expect(ok.fields["/title"]!.status).toBe("verified");
    });
    it("G6: the translation found in the text does not ground a fabricated original", () => {
      expect(verifyDraft(draft({ title: fake }), [ev("/title", fake, "filename")], { documentText: DOC }).fields["/title"]!.status).toBe("unverified");
      expect(verifyDraft(draft({ title: fake }), [ev("/title", fake, "filename")], { platformSnapshot: { title: DOC } }).fields["/title"]!.status).toBe("unverified");
      expect(verifyDraft(draft({ title: real }), [ev("/title", real, "filename")], { documentText: "Ríos de la memoria. Okafor." }).fields["/title"]!.status).toBe("verified");
    });
    it("a romanized variant no source gives is named, and the title is unverified", () => {
      const t = { variants: [{ lang: "ja", kind: "original", value: "記憶の川" }, { lang: "ja-Latn", kind: "romanized", value: "Kioku no kawa" }] };
      const v = verifyDraft(draft({ title: t }), [ev("/title", "記憶の川", "embedded")], {}).fields["/title"]!;
      expect(v.status).toBe("unverified");
      expect(v.reason).toContain("Kioku no kawa");
      expect(v.reason).not.toContain("記憶の川");
      expect(verifyDraft(draft({ title: t }), [ev("/title", t, "embedded")], {}).fields["/title"]!.status).toBe("single-source");
    });
  });

  it("K1: a given name with a handle does not match a handle-only record outside social types", () => {
    const creators = [{ given: "Invented", handle: "real", role: "author" }];
    const evs = [ev("/creators", [{ handle: "real" }], "embedded")];
    expect(verifyDraft(draft({ type: "webpage", creators }), evs, {}).fields["/creators"]!.status).toBe("conflict");
    expect(verifyDraft(draft({ type: "social-post", creators }), evs, {}).fields["/creators"]!.status).toBe("single-source");
    expect(verifyDraft(draft({ type: "webpage", creators }), [], { platformSnapshot: { uploader_id: "real" } }).fields["/creators"]?.status).not.toBe("verified");
    // identical given-only records agree; same family with a different handle does not
    expect(verifyDraft(draft({ creators: [{ given: "Ada", role: "author" }] }), [ev("/creators", [{ given: "Ada" }], "embedded")], {}).fields["/creators"]!.status).toBe("single-source");
    const h = draft({ type: "webpage", creators: [{ family: "Okafor", handle: "fake", role: "author" }] });
    expect(verifyDraft(h, [ev("/creators", [{ family: "Okafor", handle: "real" }], "embedded")], {}).fields["/creators"]!.status).toBe("conflict");
  });
});

describe("task 17 rulings", () => {
  const aiDate = (issued: string, quote: string) =>
    verifyDraft(draft({ issued }), [ev("/issued", issued, "ai", { quote })], { documentText: `Front matter. ${quote} end.` }).fields["/issued"]!.status;

  it("number labels (number, nos, #, Jg, with or without a colon), dash page ranges and a preceding bare number are not the day", () => {
    expect(aiDate("2020-05-03", "VOLUME 45 NUMBER 3 MAY 2020")).toBe("unverified");
    expect(aiDate("2020-05-03", "Vol. 45 #3 May 2020")).toBe("unverified");
    expect(aiDate("2020-05-03", "Issue: 3 May 2020")).toBe("unverified");
    expect(aiDate("2020-05-17", "pp. 5–17 May 2020")).toBe("unverified");
    expect(aiDate("2020-05-17", "pp. 5—17 May 2020")).toBe("unverified");
    expect(aiDate("2020-05-03", "Vol 12 3 May 2020")).toBe("unverified");
    expect(aiDate("2020-05-03", "Nos. 3 May 2020")).toBe("unverified");
    expect(aiDate("2020-05-03", "Jg. 3 Mai 2020")).toBe("unverified");
    expect(aiDate("2020-05-03", "Vol.: 3 May 2020")).toBe("unverified");
  });
  it("plain written dates still verify", () => {
    expect(aiDate("2020-05-17", "May 17, 2020")).toBe("verified");
    expect(aiDate("2020-05-17", "17 May 2020")).toBe("verified");
    expect(aiDate("2020-05-17", "received 17 May 2020; accepted 2 July 2020")).toBe("verified");
  });

  describe("platform dates that disagree with each other", () => {
    const url = "https://www.youtube.com/watch?v=abc123";
    const d = draft({ type: "video", title: mt("T"), issued: "2020-11-09", creators: [{ handle: "ama_k", role: "channel" }], identifiers: { platformPostId: "abc123", url } });
    const evs = [ev("/issued", "2020-11-09", "platform-json"), ev("/issued", "2021-03-01", "platform-json")];
    it("timestamp and upload_date more than a day apart are a conflict", () => {
      const r = verifyDraft(d, evs, { platformSnapshot: { id: "abc123", timestamp: 1_604_880_000, upload_date: "20210301" } });
      expect(r.fields["/issued"]!.status).toBe("conflict");
      expect(r.fields["/issued"]!.reason).toMatch(/platform/i);
      expect(r.overall).toBe("needs-review");
    });
    it("a one-day difference (time zones) still verifies", () => {
      const r = verifyDraft(d, [ev("/issued", "2020-11-09", "platform-json")], { platformSnapshot: { id: "abc123", timestamp: 1_604_880_000, upload_date: "20201110" } });
      expect(r.fields["/issued"]!.status).toBe("verified");
    });
  });
});

describe("bibliographic fields (R87)", () => {
  it("are verified like other text fields: two sources agreeing, dash forms ignored", () => {
    const d = draft({ volume: "42", page: "115-134" });
    const evs = [
      ev("/volume", "42", "refman"),
      ev("/volume", "42", "lookup", { provider: "crossref" }),
      ev("/page", "115–134", "lookup", { provider: "crossref" }),
      ev("/page", "115-134", "refman"),
    ];
    const r = verifyDraft(d, evs, {});
    expect(r.fields["/volume"]!.status).toBe("verified");
    expect(r.fields["/page"]!.status).toBe("verified");
  });
  it("a disagreeing source is reported with the field's name", () => {
    const r = verifyDraft(draft({ issue: "3" }), [ev("/issue", "4", "lookup", { provider: "crossref" })], {});
    expect(r.fields["/issue"]!.status).not.toBe("verified");
    expect(r.fields["/issue"]!.reason).toMatch(/^Issue recorded here/u);
  });
});

describe("an old Zotero value is not a claim (Z6, R236 c)", () => {
  const z = (field: string, value: unknown) => ev(field, value, "zotero", { provider: "zotero-web" });

  it("only the newest Zotero value of a field counts; earlier ones are history", () => {
    const r = verifyDraft(draft({ volume: "4" }), [z("/volume", "3"), z("/volume", "4")], {});
    expect(r.fields["/volume"]!.status).toBe("single-source");
    const t = verifyDraft(draft({ title: mt("A wholly different title") }), [z("/title", "Rivers of Memory"), z("/title", "A wholly different title")], {});
    expect(t.fields["/title"]!.status).toBe("single-source");
  });

  it("the newest Zotero value disagreeing is still a conflict, naming that value only", () => {
    const r = verifyDraft(draft({ volume: "12" }), [z("/volume", "3"), z("/volume", "4")], {});
    expect(r.fields["/volume"]).toMatchObject({ status: "conflict", values: [{ value: "4" }] });
    expect(r.fields["/volume"]!.reason).toContain('"4"');
    expect(r.fields["/volume"]!.reason).not.toContain('"3"');
  });

  it("a field Zotero cleared (its newest value empty) has no Zotero claim at all", () => {
    const r = verifyDraft(draft({ volume: "3" }), [z("/volume", "3"), z("/volume", null)], {});
    expect(r.fields["/volume"]).toBeUndefined();
  });

  it("other kinds of evidence keep every value as a claim (a page captured twice)", () => {
    const r = verifyDraft(draft({ volume: "4" }), [ev("/volume", "3", "page-dom"), ev("/volume", "4", "page-dom")], {});
    expect(r.fields["/volume"]!.status).toBe("conflict");
  });

  it("I5: the researcher's own evidence settles a Zotero conflict only when it is newer than Zotero's newest value", () => {
    const conflict = { status: "conflict", checks: ["zotero-update"], reason: "Zotero now has a different value; you changed it here.", values: [{ value: "Z2", source: { kind: "zotero", provider: "zotero-web" } }], current: mt("Mine") };
    const at = (fieldEvidence: FieldEvidence[]) =>
      ({ source: { ...draft({ title: mt("Mine") }), id: "s" }, fieldEvidence, verification: { "/title": conflict } }) as unknown as SourceFile;
    // An older "keep mine" (recorded before Zotero's Z2, even in the same second): the conflict stands.
    const older = at([z("/title", "Z1"), ev("/title", mt("Mine"), "user"), z("/title", "Z2")]);
    expect(recheckSourceFile(older, {}).verification["/title"]).toEqual(conflict);
    // A confirm after it: settled.
    const newer = at([z("/title", "Z1"), z("/title", "Z2"), ev("/title", mt("Mine"), "user")]);
    expect(recheckSourceFile(newer, {}).verification["/title"]!.status).toBe("user-confirmed");
  });

  it("a recheck keeps a Zotero conflict as recorded while its two values are unchanged", () => {
    const sf = {
      source: { ...draft({ volume: "12" }), id: "s" },
      fieldEvidence: [z("/volume", "3"), z("/volume", "4")],
      verification: { "/volume": { status: "conflict", checks: ["zotero-update"], reason: "Zotero now has a different value; you changed it here.", values: [{ value: "4", source: { kind: "zotero", provider: "zotero-web" } }], current: "12" } },
    } as unknown as SourceFile;
    expect(recheckSourceFile(sf, {}).verification["/volume"]).toEqual(sf.verification["/volume"]);
    // The value here changed since: the fresh check speaks.
    const moved = { ...sf, source: { ...sf.source, volume: "4" } } as unknown as SourceFile;
    expect(recheckSourceFile(moved, {}).verification["/volume"]!.status).toBe("single-source");
  });
});
