/**
 * Stage 2, Task 3: `extractHtmlString(html, fileName)` is the one reader of an HTML page's declared details;
 * `extractHtml(path)` reads the file and calls it, so an imported HTML file and a saved page are read alike. New: `site`
 * (og:site_name, then citation_publisher, then dc.publisher) and `declared` (the meta values as found behind the title,
 * the creators, the date and the site), both for a saved page only: the dispatcher drops them, so an import is unchanged.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractHtml, extractHtmlString } from "./html.js";
import { extractMetadata } from "./index.js";

let tmp: string;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-extract-html-"));
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const PAGES: Record<string, string> = {
  "citation.html":
    `<html lang="de"><head><title>Ignored title</title>` +
    `<meta name="citation_title" content="Markets &amp; Morals"><meta name="citation_author" content="Lima, Ana">` +
    `<meta name="citation_author" content="Bo Chen"><meta name="citation_publication_date" content="2019/03/04">` +
    `<meta name="citation_doi" content="10.5555/ao.t3"><meta property="og:site_name" content="Field Notes Review">` +
    `<meta name="citation_publisher" content="A Publisher"></head><body><p>Body words here.</p></body></html>`,
  "dublin.html":
    `<html><head><title>T</title><meta name="DC.title" content="Dublin Title"><meta name="DC.creator" content="Ana Lima">` +
    `<meta name="DC.date" content="2001"><meta name="DC.publisher" content="Dublin Press"></head><body>x</body></html>`,
  "og.html":
    `<html><head><title>Plain &lt;Title&gt;</title><meta property="og:title" content="Open Graph Title">` +
    `<meta property="article:published_time" content="2024-05-06T10:00:00Z"></head><body><p>Some text</p></body></html>`,
  "title-only.html": `<html><head><title>Plain &lt;Title&gt;</title></head><body>x</body></html>`,
  "nothing.html": `<html><body><p>Only a body.</p></body></html>`,
};

describe("extractHtmlString", () => {
  it("extractHtmlString reads citation_*, Dublin Core, OpenGraph and <title> as extractHtml(path) does, plus site from og:site_name", async () => {
    for (const [name, html] of Object.entries(PAGES)) {
      const path = join(tmp, name);
      await writeFile(path, html);
      expect(extractHtmlString(html, name), name).toEqual(await extractHtml(path));
    }
    const c = extractHtmlString(PAGES["citation.html"]!, "citation.html");
    expect(c).toMatchObject({
      title: "Markets & Morals",
      creators: [
        { family: "Lima", given: "Ana", role: "author" },
        { given: "Bo", family: "Chen", role: "author" },
      ],
      issued: "2019-03-04",
      language: "de",
      site: "Field Notes Review",
      text: "Body words here.",
    });
    expect(extractHtmlString(PAGES["og.html"]!, "og.html")).toMatchObject({ title: "Open Graph Title", issued: "2024-05-06" });
    expect(extractHtmlString(PAGES["title-only.html"]!, "title-only.html").title).toBe("Plain <Title>");
  });

  it("site: og:site_name first, then citation_publisher, then dc.publisher; none when the page names none", () => {
    expect(extractHtmlString(PAGES["citation.html"]!, "p.html").site).toBe("Field Notes Review");
    const pub = PAGES["citation.html"]!.replace(/<meta property="og:site_name"[^>]*>/u, "");
    expect(extractHtmlString(pub, "p.html").site).toBe("A Publisher");
    expect(extractHtmlString(PAGES["dublin.html"]!, "p.html").site).toBe("Dublin Press");
    expect(extractHtmlString(PAGES["og.html"]!, "p.html").site).toBeUndefined();
    expect(extractHtmlString(PAGES["nothing.html"]!, "p.html").site).toBeUndefined();
  });

  it("declared: the meta values as found (entities decoded, cleaned) behind the title, the creators, the date and the site", () => {
    expect(extractHtmlString(PAGES["citation.html"]!, "p.html").declared).toEqual({
      title: "Markets & Morals",
      creators: ["Lima, Ana", "Bo Chen"],
      issued: "2019/03/04",
      site: "Field Notes Review",
    });
    // The <title> is what the page declares when no meta title looks like one.
    expect(extractHtmlString(PAGES["title-only.html"]!, "p.html").declared).toEqual({ title: "Plain <Title>" });
    expect(extractHtmlString(PAGES["nothing.html"]!, "p.html").declared).toBeUndefined();
    // A date that is not a date: no issued, and nothing declared for it.
    const notDate = `<html><head><meta name="citation_title" content="A Real Title Here"><meta name="citation_publication_date" content="sometime soon"></head></html>`;
    const x = extractHtmlString(notDate, "p.html");
    expect(x.issued).toBeUndefined();
    expect(x.declared).toEqual({ title: "A Real Title Here" });
    // A value that is empty once cleaned is no value.
    const blank = `<html><head><meta name="citation_title" content=" &#9; \u0001 "><meta property="og:site_name" content="\u0002 "></head></html>`;
    const b = extractHtmlString(blank, "p.html");
    expect([b.title, b.site, b.declared]).toEqual([undefined, undefined, undefined]);
  });

  it("with { text: false } no text is made (a saved page's text is made in a worker, R847)", () => {
    const x = extractHtmlString(PAGES["citation.html"]!, "p.html", { text: false });
    expect(x.text).toBeUndefined();
    expect(x.title).toBe("Markets & Morals");
  });

  it("the dispatcher drops site and declared: an imported HTML file's details are as before", async () => {
    const path = join(tmp, "dispatch.html");
    await writeFile(path, PAGES["citation.html"]!);
    const m = await extractMetadata(path, "text/html");
    expect(m).not.toHaveProperty("site");
    expect(m).not.toHaveProperty("declared");
    expect(m).not.toHaveProperty("rawTitles");
    expect(m.title).toBe("Markets & Morals");
  });
});

it("of several og:title the last one counts; a citation title still comes first (FR-1082)", () => {
  const og = `<meta property="og:title" content="The first story"><meta property="og:title" content="The second story">`;
  expect(extractHtmlString(`<html><head><title>T</title>${og}</head></html>`, "page.html")).toMatchObject({ title: "The second story", declared: { title: "The second story" } });
  expect(extractHtmlString(`<html><head>${og}<meta name="citation_title" content="A cited story"></head></html>`, "page.html").title).toBe("A cited story");
});

it("a page that moved inside itself has no author, whichever tag names one (FR-1082)", () => {
  for (const name of ["citation_author", "dc.creator", "dcterms.creator", "author"]) {
    const html = `<html><head><title>The second story</title><meta name="${name}" content="Ana Lima"></head><body>x</body></html>`;
    expect(extractHtmlString(html, "page.html").creators, name).toHaveLength(1);
    expect(extractHtmlString(html, "page.html", { movedInside: true }), name).not.toHaveProperty("creators");
  }
});
