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
import type { FieldEvidence, SourceFile } from "@ao/core";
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
    const r = await captureBrowserPage(kit.repo, p.id, { url: URL_, screenshotPng: PNG, html: FULL }, { linkCapture });
    expect(r).toMatchObject({ status: "merged", sourceId: post.source.id });
    await pageTextIdle(kit.repo);
    const sf = await kit.repo.getSource(p.id, post.source.id);
    expect([sf.source.title, sf.source.creators, sf.source.issued, sf.source.container]).toEqual([post.source.title, post.source.creators, post.source.issued, post.source.container]);
    expect(declaredOf(sf)).toEqual([]);
    expect(sf.fieldEvidence).toEqual(post.fieldEvidence);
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
  it("a title of 10,000 characters: the title as an imported HTML file would have it, its quote cut at 500", async () => {
    const long = `${"Wordy title ".repeat(900).slice(0, 9_999)}z`;
    expect(long).toHaveLength(10_000);
    const html = page(meta("citation_title", long));
    const { sf } = await capture(html);
    const imported = extractHtmlString(await stripHtmlSnapshot(html), "page.html", { text: false }).title!;
    expect(titleOf(sf)).toBe(imported);
    expect(titleOf(sf)).toHaveLength(10_000);
    const [t] = declaredOf(sf);
    expect(t!.value).toBe(imported);
    expect(t!.quote).toBe(long.slice(0, 500));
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

describe("Ruling R862 (5): an encrypted project's declared values are sealed with the source", () => {
  const RARE_T = "Qzxtitlewordvk";
  const RARE_S = "Qzxsitewordvk";
  it("after the capture no declared value is in any file under the library in the clear, nor in library.sqlite, -wal or -shm", async () => {
    const html = page(meta("citation_title", `A page about ${RARE_T}`) + meta("og:site_name", `The ${RARE_S} Site`, "property") + meta("citation_author", "Ana Lima"));
    const { p, sf } = await capture(html, {}, true);
    expect(titleOf(sf)).toBe(`A page about ${RARE_T}`);
    expect(sf.source.container?.variants[0]?.value).toBe(`The ${RARE_S} Site`);
    expect(declaredOf(sf)).toHaveLength(3);
    // The index holds them in memory while the project is open.
    expect(search(handle.db, { text: RARE_T }).items.map((i) => i.id)).toEqual([sf.source.id]);
    handle.db.pragma("wal_checkpoint(TRUNCATE)");
    // R32: an encrypted project's folder and file names keep their readable short title (the manifest and the index name
    // them), so the folder's name, and its files' shared stem, are masked first, as the index's own raw-bytes tests do;
    // nothing else may hold the declared values.
    const folder = sf.source.folder;
    const stem = folder.slice(folder.lastIndexOf("/") + 1).replace(/\s*\[[^\]]*\](?: \(\d+\))?\s*$/u, "");
    expect(stem).toContain(RARE_T); // the premise: the title's word is in the folder's name
    const holds = (raw: Buffer) => {
      const t = raw.toString("utf8").split(folder).join("<folder>").split(stem).join("<stem>");
      return t.includes(RARE_T) || t.includes(RARE_S);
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
    // The site's word is in no folder name: it is nowhere at all in the clear.
    for (const rel of await walk(kit.lib.root)) expect((await readFile(join(kit.lib.root, rel)).catch(() => Buffer.alloc(0))).includes(RARE_S), rel).toBe(false);
    kit.repo.lockProject(p.id);
    expect(search(handle.db, { text: RARE_T }).total).toBe(0);
    expect(logged.filter((l) => l.includes(RARE_T) || l.includes(RARE_S))).toEqual([]);
  });
});
