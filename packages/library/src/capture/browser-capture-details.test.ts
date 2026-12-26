/**
 * Stage 2, Task 3 (Ruling R862): a web page saved with the browser extension, as a source of its own, takes its title,
 * authors, date and site from what the page declares (`extractHtmlString` over the STRIPPED HTML, the same reader and the
 * same cleaning and limits as an imported HTML file), each also recorded as field evidence `PAGE_DECLARED` with the meta
 * value as found as its quote (at most 500 UTF-16 units, never half a surrogate pair). The extension's own `page-dom`
 * evidence stays beside it, so the recheck flags a disagreement. The draft: the declared title, else the extension's
 * caption, else the address; creators and date the declared ones only when the extension gave none; the site as the
 * container. Only the created path: a capture that merges into an existing source changes none of its fields. A social
 * post takes none (see the report). An encrypted project's declared values are sealed with the source. Nothing of the
 * page is turned into text on the main thread (R847: markupToText is counted) and nothing of it reaches a log.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { EdtfLite, type FieldEvidence, type SourceFile } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { OPEN_GOV, addSource, makeKit, makeProject, walk, type Kit } from "../export/test-kit.js";
import { extractHtmlString } from "../extract/html.js";
import { INDEX_FILE, IndexHandle, createIndexSink, search } from "../index/index.js";
import { PAGE_DECLARED, captureBrowserPage, stripHtmlSnapshot } from "./browser-capture.js";
import type { CaptureOutcome, LinkCapture } from "./link-capture.js";
import { pageTextIdle } from "./page-text.js";

/** R847: every call of markupToText on the main thread is counted; none is allowed in any test here. */
const mainThread = vi.hoisted(() => ({ markupToText: 0 }));
vi.mock("../extract/markup-text.mjs", async (orig) => {
  const mod = await orig<typeof import("../extract/markup-text.mjs")>();
  return {
    ...mod,
    markupToText: (...a: Parameters<typeof mod.markupToText>) => {
      mainThread.markupToText++;
      return mod.markupToText(...a);
    },
  };
});

const GOV = OPEN_GOV.replace("downloader]", "downloader, browser_capture]");
const PNG = tinyPng().toString("base64");
const URL_ = "https://example.org/a-page";

const meta = (name: string, content: string, attr = "name") => `<meta ${attr}="${name}" content="${content}">`;
const page = (head: string, body = "<p>Some words of the page.</p>") => `<html><head>${head}</head><body>${body}</body></html>`;
const FULL = page(
  `<title>Markets and Morals | Field Notes</title>` +
    meta("citation_title", "Markets &amp; Morals in the Field") +
    meta("citation_author", "Lima, Ana") +
    meta("citation_author", "Bo Chen") +
    meta("citation_publication_date", "2019/03/04") +
    meta("og:site_name", "Field Notes Review", "property"),
);

let kit: Kit;
let handle: IndexHandle;
const logged: string[] = [];
beforeEach(async () => {
  kit = await makeKit("ao-browser-details-");
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
  logged.length = 0;
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
      logged.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : typeof x === "string" ? x : JSON.stringify(x))).join(" "));
    });
  }
});
afterEach(async () => {
  await kit.lib.close();
  await pageTextIdle(kit.repo);
  vi.restoreAllMocks();
  handle.close();
  await kit.close();
  const calls = mainThread.markupToText;
  mainThread.markupToText = 0;
  expect(calls).toBe(0);
});

const declaredOf = (sf: SourceFile): FieldEvidence[] => sf.fieldEvidence.filter((e) => e.source.provider === "page-declared");
const titleOf = (sf: SourceFile) => sf.source.title.variants[0]!.value;

async function capture(html: string, extra: Record<string, unknown> = {}, encrypted = false) {
  const p = await makeProject(kit, GOV, encrypted);
  const r = await captureBrowserPage(kit.repo, p.id, { url: URL_, screenshotPng: PNG, html, ...extra });
  expect(r.status).toBe("created");
  await pageTextIdle(kit.repo);
  return { p, r, sf: await kit.repo.getSource(p.id, r.sourceId) };
}

describe("a saved page's details from what it declares", () => {
  it("PAGE_DECLARED is page-dom evidence from the provider page-declared", () => {
    expect(PAGE_DECLARED).toEqual({ kind: "page-dom", provider: "page-declared" });
  });

  it("a captured page with citation_title, two citation_author, citation_publication_date and og:site_name gets them, each with page-declared evidence", async () => {
    const { sf } = await capture(FULL);
    expect(sf.source.type).toBe("webpage");
    expect(titleOf(sf)).toBe("Markets & Morals in the Field");
    expect(sf.source.creators).toEqual([
      { family: "Lima", given: "Ana", role: "author" },
      { given: "Bo", family: "Chen", role: "author" },
    ]);
    expect(sf.source.issued).toBe("2019-03-04");
    expect(sf.source.container).toEqual({ variants: [{ lang: "und", kind: "original", value: "Field Notes Review" }] });
    const ev = declaredOf(sf);
    expect(ev.map((e) => [e.field, e.value, e.quote])).toEqual([
      ["/title", "Markets & Morals in the Field", "Markets & Morals in the Field"],
      [
        "/creators",
        [
          { family: "Lima", given: "Ana", role: "author" },
          { given: "Bo", family: "Chen", role: "author" },
        ],
        "Lima, Ana; Bo Chen",
      ],
      ["/issued", "2019-03-04", "2019/03/04"],
      ["/container", "Field Notes Review", "Field Notes Review"],
    ]);
    for (const e of ev) expect(e.source).toEqual(PAGE_DECLARED);
    // Checked against their evidence: none is a conflict, none is missing.
    for (const f of ["/title", "/creators", "/issued", "/container"]) expect(sf.verification[f]?.status, f).not.toMatch(/conflict|unverified/u);
    // The site is indexed in the container column: a search for it finds the page.
    expect(search(handle.db, { text: "Review" }).items.map((i) => i.id)).toEqual([sf.source.id]);
  });

  it("a page declaring nothing keeps today's title from the address and gets no page-declared evidence", async () => {
    const { sf } = await capture(page(""));
    expect(titleOf(sf)).toBe("example.org/a-page");
    expect(sf.source.creators).toEqual([]);
    expect(sf.source.issued).toBeUndefined();
    expect(sf.source.container).toBeUndefined();
    expect(declaredOf(sf)).toEqual([]);
    expect(sf.fieldEvidence).toEqual([]);
  });

  it("a page with only a <title> takes it, as an imported HTML file does", async () => {
    const { sf } = await capture(page("<title>Only &lt;the&gt; title</title>"));
    expect(titleOf(sf)).toBe("Only <the> title");
    expect(declaredOf(sf).map((e) => [e.field, e.value, e.quote])).toEqual([["/title", "Only <the> title", "Only <the> title"]]);
  });

  it("the extension's caption and a different declared title: the declared one is the title, and the recheck shows a conflict", async () => {
    const { sf } = await capture(FULL, { extracted: { caption: "What the extension read\nA second line" } });
    expect(titleOf(sf)).toBe("Markets & Morals in the Field");
    const v = sf.verification["/title"]!;
    expect(v.status).toBe("conflict");
    expect(v.values).toEqual(
      expect.arrayContaining([
        { value: "What the extension read", source: { kind: "page-dom", provider: "browser-extension" } },
        { value: "Markets & Morals in the Field", source: PAGE_DECLARED },
      ]),
    );
    expect(v.values).toHaveLength(2);
    // The extension's evidence stays beside the page's.
    expect(sf.fieldEvidence.filter((e) => e.field === "/title").map((e) => e.source.provider)).toEqual(["browser-extension", "page-declared"]);
  });

  it("the extension's caption with no declared title stays the title, as today", async () => {
    const { sf } = await capture(page(meta("og:site_name", "Site Name", "property")), { extracted: { caption: "The caption" } });
    expect(titleOf(sf)).toBe("The caption");
    expect(declaredOf(sf).map((e) => e.field)).toEqual(["/container"]);
  });

  it("the extension's author and date stay the draft's; the page's are evidence beside them", async () => {
    const { sf } = await capture(FULL, { extracted: { handle: "@ana", displayName: "Ana L", postedAt: "2020-01-02T10:00:00Z" } });
    expect(sf.source.creators).toEqual([{ handle: "@ana", literal: "Ana L", role: "author" }]);
    expect(sf.source.issued).toBe("2020-01-02");
    expect(declaredOf(sf).map((e) => e.field)).toEqual(["/title", "/creators", "/issued", "/container"]);
  });

  it("a capture that merges into an existing source (the downloader's) changes none of its fields and adds no page-declared evidence", async () => {
    const p = await makeProject(kit, GOV);
    const post = await addSource(kit, kit.repo.getProject(p.id), { title: "A title the researcher edited", issued: "2001", container: "Their container" });
    const linkCapture = { captureUrl: async () => ({ status: "created", sourceId: post.source.id }) as CaptureOutcome } as unknown as LinkCapture;
    // The extension's caption makes the merge's own evidence branch run (R877, M1): only its evidence joins the source.
    const r = await captureBrowserPage(kit.repo, p.id, { url: URL_, screenshotPng: PNG, html: FULL, extracted: { caption: "What the extension read" } }, { linkCapture });
    expect(r).toMatchObject({ status: "merged", sourceId: post.source.id });
    await pageTextIdle(kit.repo);
    const sf = await kit.repo.getSource(p.id, post.source.id);
    expect([sf.source.title, sf.source.creators, sf.source.issued, sf.source.container]).toEqual([post.source.title, post.source.creators, post.source.issued, post.source.container]);
    expect(declaredOf(sf)).toEqual([]);
    expect(sf.fieldEvidence.slice(0, post.fieldEvidence.length)).toEqual(post.fieldEvidence);
    expect(sf.fieldEvidence.slice(post.fieldEvidence.length).map((e) => [e.field, e.value, e.source])).toEqual([
      ["/title", "What the extension read", { kind: "page-dom", provider: "browser-extension" }],
    ]);
    expect(sf.assets.map((a) => a.kind)).toEqual(expect.arrayContaining(["screenshot", "html-snapshot"]));
  });

  it("a social post saved with the extension takes none of the page's declared details", async () => {
    const p = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, p.id, { url: "https://www.instagram.com/p/ABC123/", screenshotPng: PNG, html: FULL, extracted: { caption: "The post's caption" } });
    await pageTextIdle(kit.repo);
    const sf = await kit.repo.getSource(p.id, r.sourceId);
    expect(sf.source.type).toBe("social-post");
    expect(titleOf(sf)).toBe("The post's caption");
    expect(sf.source.container).toBeUndefined();
    expect(declaredOf(sf)).toEqual([]);
  });
});

describe("Ruling R862 (3): a page's declared values are a stranger's text", () => {
  it("a title and a site of 10,000 characters: each cut at 500 (R875), the evidence's value the stored value, the quote cut at 500", async () => {
    const long = `${"Wordy title ".repeat(900).slice(0, 9_999)}z`;
    const site = `${"Long site name ".repeat(700).slice(0, 9_999)}s`;
    expect([long.length, site.length]).toEqual([10_000, 10_000]);
    const html = page(meta("citation_title", long) + meta("og:site_name", site, "property"));
    const { sf } = await capture(html);
    // The import's reader still gives the whole title (only the capture cuts it).
    const imported = extractHtmlString(await stripHtmlSnapshot(html), "page.html", { text: false }).title!;
    expect(imported).toHaveLength(10_000);
    expect(titleOf(sf)).toBe(imported.slice(0, 500));
    expect(sf.source.container?.variants[0]?.value).toBe(site.slice(0, 500));
    const [t, c] = declaredOf(sf);
    expect([t!.field, t!.value, t!.quote]).toEqual(["/title", titleOf(sf), long.slice(0, 500)]);
    expect([c!.field, c!.value, c!.quote]).toEqual(["/container", site.slice(0, 500), site.slice(0, 500)]);
  });

  it("a declared title and site cut at 500 never end in half a surrogate pair", async () => {
    const head = "Some words ".repeat(50).slice(0, 499);
    const { sf } = await capture(page(meta("citation_title", `${head}\u{1F600} more`) + meta("og:site_name", `${head}\u{1F600} more`, "property")));
    expect(titleOf(sf)).toBe(head);
    expect(sf.source.container?.variants[0]?.value).toBe(head);
    expect(declaredOf(sf).map((e) => e.value)).toEqual([head, head]);
  });

  it("a quote cut at 500 UTF-16 units never ends in half a surrogate pair", async () => {
    const head = "Some words ".repeat(50).slice(0, 499);
    const { sf } = await capture(page(meta("citation_title", `${head}\u{1F600} and more words after it`)));
    const [t] = declaredOf(sf);
    expect(t!.quote).toBe(head);
    expect(t!.quote).toHaveLength(499);
    const exact = "Other words ".repeat(50).slice(0, 498);
    const { sf: sf2 } = await capture(page(meta("citation_title", `${exact}\u{1F600} more words`)));
    expect(declaredOf(sf2)[0]!.quote).toBe(`${exact}\u{1F600}`);
  });

  it("a value with tags and entities is text: decoded once, its characters kept, never markup", async () => {
    const html = page(
      meta("citation_title", "&lt;b&gt;Bold&lt;/b&gt; claims &amp;amp; &quot;quotes&quot; <i>x</i>") + meta("og:site_name", "&#60;img src=x onerror=alert(1)&#62; Site", "property"),
    );
    const { sf } = await capture(html);
    expect(titleOf(sf)).toBe('<b>Bold</b> claims &amp; "quotes" <i>x</i>');
    expect(sf.source.container?.variants[0]?.value).toBe("<img src=x onerror=alert(1)> Site");
    expect(declaredOf(sf).map((e) => e.quote)).toEqual(['<b>Bold</b> claims &amp; "quotes" <i>x</i>', "<img src=x onerror=alert(1)> Site"]);
  });

  it("a value with control characters: they become spaces, in the value and in its quote; a value of nothing else is no value", async () => {
    const html = page(meta("citation_title", "Title\u0001with\u0007control\u001b characters\u007f here") + meta("og:site_name", "\u0001\u0002 &#9;", "property") + meta("citation_author", "\u0003"));
    const { sf } = await capture(html);
    expect(titleOf(sf)).toBe("Title with control characters here");
    expect(declaredOf(sf).map((e) => [e.field, e.quote])).toEqual([["/title", "Title with control characters here"]]);
    expect(sf.source.container).toBeUndefined();
    expect(sf.source.creators).toEqual([]);
  });

  it("forty citation_author tags: all forty are the creators (the reader keeps at most 500, MAX_CREATORS in extract/html.ts)", async () => {
    const names = Array.from({ length: 40 }, (_, i) => `Author${String.fromCharCode(65 + (i % 26))}${i} Family${i}`);
    const { sf } = await capture(page(meta("citation_title", "A paper with many authors") + names.map((n) => meta("citation_author", n)).join("")));
    expect(sf.source.creators).toHaveLength(40);
    expect(sf.source.creators[39]).toEqual({ given: names[39]!.split(" ")[0], family: "Family39", role: "author" });
    const c = declaredOf(sf).find((e) => e.field === "/creators")!;
    expect(c.value).toEqual(sf.source.creators);
    expect(c.quote).toBe(names.join("; ").slice(0, 500));
  });

  it("a citation_publication_date that is not a date: no issued, no evidence for it", async () => {
    const { sf } = await capture(page(meta("citation_title", "A dated page") + meta("citation_publication_date", "sometime soon")));
    expect(sf.source.issued).toBeUndefined();
    expect(declaredOf(sf).map((e) => e.field)).toEqual(["/title"]);
  });
});

describe("Ruling R877 (C1): a declared value never makes the capture fail", () => {
  it.each(["2019-02-30", "2021-04-31", "2019/02/29"])("a declared date %s that is no calendar day: the page is saved, with no issued and no /issued evidence", async (date) => {
    const { sf } = await capture(page(meta("citation_title", "A page with a bad date") + meta("citation_publication_date", date)));
    expect(sf.assets.map((a) => a.kind).sort()).toEqual(expect.arrayContaining(["html-snapshot", "screenshot"]));
    expect(sf.source.issued).toBeUndefined();
    expect(sf.fieldEvidence.filter((e) => e.field === "/issued")).toEqual([]);
    expect(declaredOf(sf).map((e) => e.field)).toEqual(["/title"]);
  });

  it("with the extension's own day the day stays, and the bad declared date leaves no evidence (M7)", async () => {
    const { sf } = await capture(page(meta("citation_publication_date", "2019-02-30")), { extracted: { postedAt: "2020-01-02T10:00:00Z" } });
    expect(sf.source.issued).toBe("2020-01-02");
    expect(sf.fieldEvidence.filter((e) => e.field === "/issued").map((e) => e.source.provider)).toEqual(["browser-extension"]);
  });

  it("2020/02/29 (a leap day) is kept", async () => {
    const { sf } = await capture(page(meta("citation_publication_date", "2020/02/29")));
    expect(sf.source.issued).toBe("2020-02-29");
    expect(declaredOf(sf).map((e) => [e.field, e.value, e.quote])).toEqual([["/issued", "2020-02-29", "2020/02/29"]]);
  });

  /** A small seeded generator (mulberry32): the same 300 pages on every run. */
  const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const PIECES = ["\u0000", "\u0001", "\u001b", "\u007f", "\uD800", "\uDC00", "\uDBFF\uDFFF", "\u{1F600}", " ", "\t", "\n", "&amp;", "&#0;", "&#xD800;", "&lt;b&gt;", "<", ">", "'", "/", "..", ":", "-", ".", ",", "0", "9", "2019", "02", "30", "13", "00", "D:", "Z", "T", "x", "Word", "é", "名", "\u202E"];
  const DATES = ["2019-02-30", "2019-13-01", "0000-00-00", "9999/99/99", "2019-00-10", "1999-02-29", "2100-02-29", "D:20190230", "31 Feb 2019", "Feb 30, 2019", "2019-2-31", "2019.04.31", "--", "0", "  ", ""];
  const attr = (v: string) => v.replace(/&(?![#a-z0-9]+;)/giu, "&amp;").replace(/"/gu, "&quot;");
  function randomText(r: () => number): string {
    const kind = r();
    if (kind < 0.08) return "";
    if (kind < 0.16) return " ".repeat(1 + Math.floor(r() * 5));
    if (kind < 0.24) return "Long ".repeat(200 + Math.floor(r() * 3000));
    let out = "";
    const n = 1 + Math.floor(r() * 25);
    for (let i = 0; i < n; i++) out += PIECES[Math.floor(r() * PIECES.length)]!;
    return out;
  }
  const randomDate = (r: () => number) => (r() < 0.5 ? DATES[Math.floor(r() * DATES.length)]! : randomText(r));

  it.each(Array.from({ length: 12 }, (_, index) => index))("300 random pages (batch %i, 25 each): every one is saved, nothing throws, nothing is logged", async (batch) => {
    const p = await makeProject(kit, GOV);
    const part = Math.floor(batch / 2);
    const firstPage = (batch % 2) * 25;
    const r = rng(877_000 + part);
    let kept = 0;
    let declaredSeen = 0;
    for (let i = 0; i < firstPage + 25; i++) {
      const authors = Array.from({ length: Math.floor(r() * 4) }, () => meta("citation_author", attr(randomText(r)))).join("");
      const html = page(meta("citation_title", attr(randomText(r))) + authors + meta("citation_publication_date", attr(randomDate(r))) + meta("og:site_name", attr(randomText(r)), "property"));
      // Advance the same seed through the first half before capturing the second half.
      if (i < firstPage) continue;
      const res = await captureBrowserPage(kit.repo, p.id, { url: `${URL_}/${part}-${i}`, screenshotPng: PNG, html });
      expect(res.status).toBe("created");
      const sf = await kit.repo.getSource(p.id, res.sourceId);
      if (res.htmlNote === undefined) {
        expect(sf.assets.map((a) => a.kind)).toEqual(expect.arrayContaining(["html-snapshot", "screenshot"]));
        kept++;
      } else {
        // Not this task's: the page cleaner itself cannot take this HTML (parse5 8.0.1 throws on two lone low surrogates in
        // a row in an attribute, see the report), so only the screenshot is kept, as before this task. The page is saved.
        expect(sf.assets.map((a) => a.kind)).toEqual(["screenshot"]);
        await expect(stripHtmlSnapshot(html)).rejects.toThrow();
      }
      declaredSeen += declaredOf(sf).length;
      if (sf.source.issued !== undefined) expect(EdtfLite.safeParse(sf.source.issued).success).toBe(true);
      expect(titleOf(sf).length).toBeLessThanOrEqual(500);
      for (const e of declaredOf(sf)) {
        expect(e.quote!.length).toBeLessThanOrEqual(500);
        if (e.field === "/title") expect(e.value).toBe(titleOf(sf));
        if (e.field === "/container") expect(e.value).toBe(sf.source.container?.variants[0]?.value);
        if (e.field === "/issued") expect(e.value).toBe(sf.source.issued);
      }
    }
    await pageTextIdle(kit.repo);
    expect(logged).toEqual([]);
    // The pages did reach the reader: most kept their HTML, and declared values were taken.
    expect(kept).toBeGreaterThanOrEqual(13);
    expect(declaredSeen).toBeGreaterThan(0);
  });
});

describe("Ruling R879: an impossible day read by the extension (postedAt) never fails a capture", () => {
  const BAD = "2019-02-30T10:00:00Z";
  const issuedEvidence = (sf: SourceFile) => sf.fieldEvidence.filter((e) => e.field === "/issued");

  it("a web page saved with postedAt 2019-02-30: saved, no issued, no /issued evidence", async () => {
    const { sf } = await capture(page(meta("citation_title", "A page")), { extracted: { postedAt: BAD } });
    expect(sf.assets.map((a) => a.kind)).toEqual(expect.arrayContaining(["html-snapshot", "screenshot"]));
    expect(sf.source.issued).toBeUndefined();
    expect(issuedEvidence(sf)).toEqual([]);
  });

  it("a social post saved with postedAt 2019-02-30: saved, no issued, no /issued evidence", async () => {
    const p = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, p.id, { url: "https://www.instagram.com/p/ABC123/", screenshotPng: PNG, html: FULL, extracted: { caption: "A post", postedAt: BAD } });
    await pageTextIdle(kit.repo);
    const sf = await kit.repo.getSource(p.id, r.sourceId);
    expect(sf.source.type).toBe("social-post");
    expect(sf.assets.map((a) => a.kind)).toEqual(expect.arrayContaining(["html-snapshot", "screenshot"]));
    expect(sf.source.issued).toBeUndefined();
    expect(issuedEvidence(sf)).toEqual([]);
  });

  it("a moment whose UTC day lies outside the calendar's four-digit years keeps the day as written", async () => {
    for (const [postedAt, day] of [["9999-12-31T23:59:59-05:00", "9999-12-31"], ["0000-01-01T00:00:00+01:00", "0000-01-01"]] as const) {
      const { sf } = await capture(page(meta("citation_title", "A page")), { extracted: { postedAt } });
      expect(sf.source.issued).toBe(day);
      expect(issuedEvidence(sf).map((e) => e.value)).toEqual([day]);
    }
  });

  it("the same web page with a valid declared date takes that date, with page-declared evidence only", async () => {
    const { sf } = await capture(page(meta("citation_title", "A page") + meta("citation_publication_date", "2018-07-09")), { extracted: { postedAt: BAD } });
    expect(sf.source.issued).toBe("2018-07-09");
    expect(issuedEvidence(sf).map((e) => [e.value, e.source])).toEqual([["2018-07-09", PAGE_DECLARED]]);
  });

  it("a merge with postedAt 2019-02-30 adds no /issued evidence and leaves the source's date alone", async () => {
    const p = await makeProject(kit, GOV);
    const post = await addSource(kit, kit.repo.getProject(p.id), { title: "A post", issued: "2001" });
    const linkCapture = { captureUrl: async () => ({ status: "created", sourceId: post.source.id }) as CaptureOutcome } as unknown as LinkCapture;
    const r = await captureBrowserPage(kit.repo, p.id, { url: URL_, screenshotPng: PNG, html: FULL, extracted: { caption: "A post", postedAt: BAD } }, { linkCapture });
    expect(r.status).toBe("merged");
    await pageTextIdle(kit.repo);
    const sf = await kit.repo.getSource(p.id, post.source.id);
    expect(sf.source.issued).toBe("2001");
    expect(issuedEvidence(sf)).toEqual(issuedEvidence(post));
    expect(sf.fieldEvidence.slice(post.fieldEvidence.length).map((e) => e.field)).toEqual(["/title"]);
  });
});

describe("Ruling R862 (5): an encrypted project's declared values are sealed with the source", () => {
  const RARE_T = "Qzxtitlewordvk";
  const RARE_S = "Qzxsitewordvk";
  const RARE_A = "Qzxsurnamevk"; // the first author's surname: in the folder's and files' names (R32, R877 I1)
  const RARE_B = "Qzxsecondvk"; // a second author's name: nowhere in the clear
  const DATE = "1987-06-05"; // the date: in the names, as for an import
  it("after the capture no declared value is in any file under the library in the clear, nor in library.sqlite, -wal or -shm", async () => {
    const html = page(
      meta("citation_title", `A page about ${RARE_T}`) +
        meta("og:site_name", `The ${RARE_S} Site`, "property") +
        meta("citation_author", `${RARE_A}, Ana`) +
        meta("citation_author", `Bea ${RARE_B}`) +
        meta("citation_publication_date", DATE),
    );
    const { p, sf } = await capture(html, {}, true);
    expect(titleOf(sf)).toBe(`A page about ${RARE_T}`);
    expect(sf.source.container?.variants[0]?.value).toBe(`The ${RARE_S} Site`);
    expect(declaredOf(sf)).toHaveLength(4);
    expect(sf.source.issued).toBe(DATE);
    // The index holds them in memory while the project is open.
    expect(search(handle.db, { text: RARE_T }).items.map((i) => i.id)).toEqual([sf.source.id]);
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    // R32: an encrypted project's folder and file names keep their readable short title (the manifest and the index name
    // them), so the folder's name, and its files' shared stem, are masked first, as the index's own raw-bytes tests do;
    // nothing else may hold the declared values.
    const folder = sf.source.folder;
    const stem = folder.slice(folder.lastIndexOf("/") + 1).replace(/\s*\[[^\]]*\](?: \(\d+\))?\s*$/u, "");
    // The premise: the title's word, the first author's surname and the date are in the folder's name.
    for (const w of [RARE_T, RARE_A, DATE]) expect(stem).toContain(w);
    expect(stem).not.toContain(RARE_B);
    const holds = (raw: Buffer) => {
      const t = raw.toString("utf8").split(folder).join("<folder>").split(stem).join("<stem>");
      return [RARE_T, RARE_S, RARE_A, RARE_B, DATE].some((w) => t.includes(w));
    };
    const holders: string[] = [];
    for (const rel of await walk(kit.lib.root)) {
      const raw = await readFile(join(kit.lib.root, rel)).catch(() => undefined);
      if (raw && holds(raw)) holders.push(rel);
    }
    expect(holders).toEqual([]);
    for (const s of ["", "-wal", "-shm"]) {
      const raw = await readFile(join(kit.lib.root, INDEX_FILE + s)).catch(() => Buffer.alloc(0));
      expect(holds(raw), INDEX_FILE + s).toBe(false);
    }
    // The site's word and the second author's name (in no name) are nowhere at all in the clear, index files included.
    for (const rel of await walk(kit.lib.root)) {
      const raw = await readFile(join(kit.lib.root, rel)).catch(() => Buffer.alloc(0));
      expect(raw.includes(RARE_S) || raw.includes(RARE_B), rel).toBe(false);
    }
    // The surname and the date are in the clear only where the names are: the manifest and the index's folder column.
    for (const w of [RARE_A, DATE]) {
      for (const rel of await walk(kit.lib.root)) {
        if ((await readFile(join(kit.lib.root, rel)).catch(() => Buffer.alloc(0))).includes(w)) expect(rel, w).toMatch(/(^|\/)manifest\.json$|^library\.sqlite/u);
      }
    }
    kit.repo.lockProject(p.id);
    expect(search(handle.db, { text: RARE_T }).total).toBe(0);
    expect(logged.filter((l) => l.includes(RARE_T) || l.includes(RARE_S))).toEqual([]);
  });
});

describe("a page that moved inside itself since it was loaded (FR-1082)", () => {
  const extracted = { platform: "web", kind: "page", caption: "Markets and Morals | Field Notes" };

  it("title from its window, no author and no date from its head; the site stays, and the source keeps the mark", async () => {
    const { sf } = await capture(FULL, { movedInside: true, extracted });
    expect(titleOf(sf)).toBe("Markets and Morals | Field Notes");
    expect(sf.source.creators).toEqual([]);
    expect(sf.source.issued).toBeUndefined();
    expect(sf.source.container?.variants[0]!.value).toBe("Field Notes Review");
    expect(declaredOf(sf).map((e) => e.field)).toEqual(["/title", "/container"]);
    expect(sf.source.provenance.platformSnapshot).toEqual({ movedInside: true });
  });

  it("a social post keeps no mark: nothing of it is read from the head", async () => {
    const p = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, p.id, { url: "https://www.youtube.com/watch?v=FAKEvid0002", screenshotPng: PNG, html: FULL, movedInside: true, extracted: { caption: "The second film" } });
    expect((await kit.repo.getSource(p.id, r.sourceId)).source.provenance.platformSnapshot).toBeUndefined();
  });

  it("without the mark, as an older extension sends it, the head counts as before and nothing is noted", async () => {
    const { sf } = await capture(FULL, { extracted });
    expect(titleOf(sf)).toBe("Markets & Morals in the Field");
    expect(sf.source.creators).toHaveLength(2);
    expect(sf.source.provenance.platformSnapshot).toBeUndefined();
  });
});

it("a post without a handle has the shown channel name as its author, in the source and as evidence (FR-1083)", async () => {
  const p = await makeProject(kit, GOV);
  const save = async (extracted: Record<string, unknown>) => {
    const r = await captureBrowserPage(kit.repo, p.id, { url: "https://www.youtube.com/watch?v=FAKEvid0001", screenshotPng: PNG, extracted });
    const sf = await kit.repo.getSource(p.id, r.sourceId);
    return [sf.source.creators, sf.fieldEvidence.filter((e) => e.field === "/creators").map((e) => e.value)];
  };
  const named = [{ literal: "Coast Lab Example", role: "author" }];
  expect(await save({ displayName: "Coast Lab Example" })).toEqual([named, [named]]);
  const both = [{ handle: "coastlab.example", literal: "Coast Lab Example", role: "author" }];
  expect(await save({ handle: "coastlab.example", displayName: "Coast Lab Example" })).toEqual([both, [both]]);
  expect(await save({})).toEqual([[], []]);
});

describe("the numbers a page showed (FR-1085)", () => {
  const save = async (extracted: Record<string, unknown>, url = "https://www.tiktok.com/@riverwatch.example/video/7300000000000000001") => {
    const p = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, p.id, { url, screenshotPng: PNG, extracted });
    return kit.repo.getSource(p.id, r.sourceId);
  };

  it("are kept with the capture, each with its day; the addresses of the media are not", async () => {
    const sf = await save({ caption: "Herons", counts: { likes: 1204, comments: 0, views: 48213, shares: 1050 }, mediaUrls: ["https://media.example/ends-in-hours.jpg"] });
    const on = "2026-11-10"; // the kit's clock
    expect(sf.source.provenance.platformSnapshot).toEqual({ pageCounts: { likes: { value: 1204, on }, comments: { value: 0, on }, views: { value: 48213, on }, shares: { value: 1050, on } } });
    expect(JSON.stringify(sf)).not.toContain("ends-in-hours");
    // They decide nothing: the same details are checked as without them.
    expect(sf.verification).toEqual((await save({ caption: "Herons" })).verification);
  });

  it("anything that is no whole number is left out, and nothing is noted when no number is left", async () => {
    const sf = await save({ caption: "Herons", counts: { likes: "12.4K", comments: -1, views: 1.5, shares: 7, saves: 3 } });
    expect(sf.source.provenance.platformSnapshot).toEqual({ pageCounts: { shares: { value: 7, on: "2026-11-10" } } });
    for (const counts of [{ likes: null }, "many", null, undefined]) expect((await save({ caption: "Herons", counts })).source.provenance.platformSnapshot).toBeUndefined();
  });

  it("stand beside the refusal an Instagram address may carry", async () => {
    const sf = await save({ caption: "Herons", counts: { likes: 3 } }, "https://www.instagram.com/p/C0FAKEPOST1/liked_by/");
    expect(sf.source.provenance.platformSnapshot).toEqual({ instagramPermalink: false, pageCounts: { likes: { value: 3, on: "2026-11-10" } } });
  });
});

describe("a page's date with a time and a zone is kept as its UTC day (FR-1085)", () => {
  const cases = [
    ["2026-02-01T20:00:00-08:00", "2026-02-02"],
    ["2026-02-01T09:00:00-08:00", "2026-02-01"],
    ["2026-02-01T03:00:00.000+0900", "2026-01-31"],
    ["2026-01-31T23:59:59Z", "2026-01-31"],
    // Without a time, or with a time of no stated zone: as written.
    ["2026-02-01", "2026-02-01"],
    ["2026-02-01T23:30:00", "2026-02-01"],
  ] as const;

  it("as the extension read it from a post", async () => {
    const p = await makeProject(kit, GOV);
    for (const [postedAt, day] of cases) {
      const r = await captureBrowserPage(kit.repo, p.id, { url: "https://www.youtube.com/watch?v=FAKEvid0001", screenshotPng: PNG, extracted: { caption: "A film", postedAt } });
      const sf = await kit.repo.getSource(p.id, r.sourceId);
      expect([sf.source.issued, ...sf.fieldEvidence.filter((e) => e.field === "/issued").map((e) => e.value)], postedAt).toEqual([day, day]);
    }
  });

  it("as the page declares it: both readings agree, and the quote stays what the page wrote", async () => {
    for (const [postedAt, day] of cases) {
      const { sf } = await capture(page(meta("citation_title", "A page") + meta("article:published_time", postedAt, "property")), { extracted: { postedAt } });
      expect(sf.source.issued, postedAt).toBe(day);
      expect(sf.fieldEvidence.filter((e) => e.field === "/issued").map((e) => [e.value, e.quote]), postedAt).toEqual([[day, undefined], [day, postedAt]]);
      expect(sf.verification["/issued"]?.status).not.toBe("conflict");
    }
  });

  it("an impossible day with a zone stays no date", async () => {
    expect((await capture(page(meta("article:published_time", "2019-02-30T23:00:00-05:00", "property")))).sf.source.issued).toBeUndefined();
  });
});
