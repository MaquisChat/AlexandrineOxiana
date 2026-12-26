import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { auditEvents, makeKit, makeProject, OPEN_GOV, PASS, plainOf, walk, type Kit } from "../export/test-kit.js";
import { createIndexSink, IndexHandle, search } from "../index/index.js";
import { AuditStore } from "../repo/audit-store.js";
import { seams, SimulatedCrash } from "../repo/testing.js";
import { readAssetText } from "../source-actions.js";
import { captureBrowserPage, PAGE_DECLARED } from "./browser-capture.js";
import { SNAPSHOT_CHARSET, SNAPSHOT_CSP } from "./html-strip.mjs";
import { capturePastedPage, NoPagePartsError, PagePlatformError } from "./page-capture.js";
import type { FetchedPage } from "./page-fetch/fetch.js";
import { addPageText } from "./page-text-backfill.js";
import { pageTextIdle, pageTextStats } from "./page-text.js";

const url = "https://example.org/start?token=aB3dE5fG7hJ9kL1mN3pQ5rS7tU9";
const gov = OPEN_GOV.replace("downloader]", "downloader, page_fetch]").replace(
  "requireLegalBasis: false", "defaultLegalBasis: { web-page: secret-page, social-media: secret-post }",
);
const html = `<html><head><meta name="citation_title" content="A field report">
<meta name="citation_author" content="Lima, Ana">
<meta name="citation_publication_date" content="2019/03/04">
<meta property="og:site_name" content="Field Notes Review">
<script>secretScript()</script></head>
<body onload="secretHandler()"><p>Field report body.</p><img src="https://example.org/p.png?token=secret-image"></body></html>`;
const deep = "<div>".repeat(2_010);
const pdf = () => Buffer.from("%PDF-1.7\nfixture");
function fetched(parts: Partial<FetchedPage>): FetchedPage {
  return {
    requestedUrl: url, finalUrl: "https://example.org/report;jsessionid=secret-id?access_token=secret-final#secret",
    browserVersion: "158.0.8127.107", title: "Browser title", redirects: 2, status: 404, notes: ["error-status"], ...parts,
  };
}

let kit: Kit;
beforeEach(async () => { kit = await makeKit(); });
afterEach(async () => {
  vi.restoreAllMocks();
  await pageTextIdle(kit.repo);
  await kit.close();
});

function save(id: string, parts: Partial<FetchedPage>, legalBasis?: string, stop = new AbortController().signal) {
  return capturePastedPage(kit.repo, id, url, { legalBasis, stop, fetch: async () => fetched(parts) });
}

it("creates one webpage with three dated originals, cleaned provenance and two decisions in one governed change", async () => {
  const p = await makeProject(kit, gov);
  const result = await save(p.id, { png: tinyPng(), pdf: pdf(), html });
  expect(result).toEqual({ sourceId: expect.any(String), parts: ["picture", "pdf", "html"], notes: ["error-status"], status: 404 });
  expect(kit.repo.listSourceIds(p.id)).toEqual([result.sourceId]);
  const sf = await kit.repo.getSource(p.id, result.sourceId);
  expect(sf.source).toMatchObject({
    type: "webpage", identifiers: { platform: "other", url: "https://example.org/report" },
    provenance: {
      captureMethod: "page_fetch", capturedAt: kit.clock.now.toISOString(), access: "public",
      legal: { status: "unknown", basis: "secret-page" }, identifiable: false, originalUrl: "https://example.org/start",
      tool: { name: "chrome-headless-shell", version: "158.0.8127.107" },
      platformSnapshot: {
        kind: "page-fetch", requestedUrl: "https://example.org/start", finalUrl: "https://example.org/report",
        status: 404, redirects: 2, driver: "playwright-core 1.65.1", viewport: "1280x800", notes: ["error-status"],
      },
    },
  });
  const files = sf.assets.filter(a => a.role === "original");
  expect(files.map(a => [a.kind, a.mime, a.path.split(" - ").at(-1)])).toEqual([
    ["screenshot", "image/png", "page screenshot 2026-11-10 UTC.png"],
    ["page-pdf", "application/pdf", "page PDF 2026-11-10 UTC.pdf"],
    ["html-snapshot", "text/html", "page snapshot 2026-11-10 UTC.html"],
  ]);
  for (const f of files) expect(sf.source.provenance.fileHashes[f.id]).toBe(f.sha256);
  expect(await readFile(join(kit.lib.root, files[0]!.path))).toEqual(tinyPng());
  expect(await readFile(join(kit.lib.root, files[1]!.path))).toEqual(pdf());
  const events = (await auditEvents(kit, p)).filter(e => e.details?.op === "source.create");
  expect(events.map(e => e.action)).toEqual(["capture", "store"]);
  for (const e of events) {
    expect(e.details).toMatchObject({ method: "page_fetch", legalCategory: "web-page", txn: events[0]!.details!.txn });
  }
  expect(JSON.stringify(events)).not.toMatch(/secret|example\.org|field report/i);
});

it("strips the snapshot, reads its declared details and derives the text from that original", async () => {
  const p = await makeProject(kit, gov);
  const result = await save(p.id, { html });
  expect(result.parts).toEqual(["html"]);
  await pageTextIdle(kit.repo);
  const sf = await kit.repo.getSource(p.id, result.sourceId);
  const snapshot = sf.assets.find(a => a.kind === "html-snapshot")!;
  const stored = await readFile(join(kit.lib.root, snapshot.path), "utf8");
  expect(stored).toContain("Field report body.");
  expect(stored).not.toMatch(/<script|onload|secret|\?token/i);
  expect(sf.source).toMatchObject({
    title: { variants: [{ value: "A field report" }] }, creators: [{ family: "Lima", given: "Ana" }],
    issued: "2019-03-04", container: { variants: [{ value: "Field Notes Review" }] },
  });
  expect(sf.fieldEvidence.map(e => [e.field, e.source])).toEqual(
    ["/title", "/creators", "/issued", "/container"].map(field => [field, PAGE_DECLARED]),
  );
  expect(sf.verification["/title"]).toBeDefined();
  const child = sf.assets.find(a => a.kind === "page-text")!;
  expect(child.derivation).toMatchObject({ parents: [snapshot.id], triggeredBy: "capture" });
  expect(await readAssetText(kit.repo, p.id, result.sourceId, child.id)).toContain("Field report body.");
});

it("keeps direct HTML over 5 Mi UTF-16 units and indexes the retained text", async () => {
  const word = "Herbariumqj";
  const visible = `Field notes from ${word} 漢.`;
  const paragraph = `<p>${visible}</p>`;
  const start = "<!--removable padding ";
  const end = `-->${paragraph}`;
  const units = 5 * 1024 * 1024 + 1;
  const html = `${start}${"x".repeat(units - start.length - end.length)}${end}`;
  expect(html).toHaveLength(units);

  const index = new IndexHandle(kit.lib.root);
  try {
    await kit.reopen({ index: createIndexSink(index, { root: kit.lib.root, keyRing: kit.ring }) });
    const p = await makeProject(kit, gov);
    await expect(captureBrowserPage(kit.repo, p.id, { url, html })).rejects.toThrow("html must be text of at most 5 MB");
    expect(kit.repo.listSourceIds(p.id)).toEqual([]);

    const { sourceId, parts } = await save(p.id, { html });
    expect(parts).toEqual(["html"]);
    await pageTextIdle(kit.repo);
    const sf = await kit.repo.getSource(p.id, sourceId);
    const snapshot = sf.assets.find(a => a.kind === "html-snapshot")!;
    const stored = await readFile(join(kit.lib.root, snapshot.path), "utf8");
    expect(stored).toContain(`<body>${paragraph}</body>`);
    expect(stored).not.toContain(start);
    const child = sf.assets.find(a => a.kind === "page-text")!;
    expect(child.derivation).toMatchObject({ parents: [snapshot.id] });
    expect(await readAssetText(kit.repo, p.id, sourceId, child.id)).toContain(visible);
    expect(search(index.db, { text: word }).items.map(i => i.id)).toEqual([sourceId]);
  } finally {
    await pageTextIdle(kit.repo);
    index.close();
  }
});

it.each([false, true])("reopens direct HTML still over 5 Mi UTF-16 units after cleanup without starting a text worker (encrypted=%s)", async encrypted => {
  // R1126, R1135: the last visible character is one unit beyond the browser limit.
  const limit = 5 * 1024 * 1024;
  const paragraph = `<p>${"0123456789abcdef ".repeat(256)}</p>`;
  const body = paragraph.repeat(Math.floor(limit / paragraph.length)).padEnd(limit, "Field notes. ") + (encrypted ? "漢" : "Z");
  const p = await makeProject(kit, gov, encrypted);
  const before = pageTextStats().started;
  const { sourceId, parts } = await save(p.id, { html: body });
  expect(parts).toEqual(["html"]);
  await pageTextIdle(kit.repo);
  expect(pageTextStats().started).toBe(before);

  if (encrypted) await kit.repo.lockProject(p.id);
  await kit.reopen();
  if (encrypted) await kit.repo.unlockProject(p.id, PASS);
  const sf = await kit.repo.getSource(p.id, sourceId);
  const expected = Buffer.from(`<html><head>${SNAPSHOT_CSP}${SNAPSHOT_CHARSET}</head><body>${body}</body></html>`);
  expect(sf.assets).toMatchObject([{ kind: "html-snapshot", role: "original", encrypted, bytes: expected.length }]);
  const snapshot = sf.assets[0]!;
  if (encrypted) expect(snapshot.path).toMatch(/\.enc$/);
  expect((await plainOf(kit, p, snapshot.path)).equals(expected)).toBe(true);
});

it("keeps a PDF alone after a scrub refusal without claiming the screenshot survived", async () => {
  const p = await makeProject(kit, gov);
  const result = await save(p.id, { pdf: pdf(), html: deep }, "  secret-given ");
  expect(result).toMatchObject({ parts: ["pdf"], htmlNote: "refused" });
  const sf = await kit.repo.getSource(p.id, result.sourceId);
  expect(sf.assets.map(a => a.kind)).toEqual(["page-pdf"]);
  expect(sf.source.title.variants[0]!.value).toBe("Browser title");
  expect(sf.source.provenance.legal.basis).toBe("secret-given");
  const events = (await auditEvents(kit, p)).filter(e => e.details?.op === "source.create");
  expect(events.map(e => e.details?.legalCategory)).toEqual(["given", "given"]);
  expect(JSON.stringify(events)).not.toContain("secret");
});

it("falls back to the cleaned final host and path when the page has no title", async () => {
  const p = await makeProject(kit, gov);
  const result = await save(p.id, { png: tinyPng(), title: "   " });
  expect(result.parts).toEqual(["picture"]);
  const sf = await kit.repo.getSource(p.id, result.sourceId);
  expect(sf.source.title.variants[0]!.value).toBe("example.org/report");
  expect(sf.source.folder).not.toContain("secret");
});

it.each([{}, { html: deep }, { html: "", png: Buffer.alloc(0), pdf: Buffer.alloc(0) }])("never creates an empty source %#", async parts => {
  const p = await makeProject(kit, gov);
  const before = await auditEvents(kit, p);
  await expect(save(p.id, parts)).rejects.toBeInstanceOf(NoPagePartsError);
  expect(kit.repo.listSourceIds(p.id)).toEqual([]);
  expect(await auditEvents(kit, p)).toEqual(before);
});

it("checks permission before invoking the browser", async () => {
  const p = await makeProject(kit);
  const fetch = vi.fn(async () => fetched({ png: tinyPng() }));
  await expect(capturePastedPage(kit.repo, p.id, url, { fetch, stop: new AbortController().signal })).rejects.toMatchObject({ action: "capture" });
  expect(fetch).not.toHaveBeenCalled();
});

it("refuses a social platform including redirects and DNS root dots", async () => {
  const p = await makeProject(kit, gov);
  const social = "https://www.youtube.com./watch?v=abc";
  const fetch = vi.fn(async () => fetched({ finalUrl: social, png: tinyPng() }));
  await expect(capturePastedPage(kit.repo, p.id, social, { fetch, stop: new AbortController().signal })).rejects.toBeInstanceOf(PagePlatformError);
  expect(fetch).not.toHaveBeenCalled();
  await expect(save(p.id, { finalUrl: social, png: tinyPng() })).rejects.toBeInstanceOf(PagePlatformError);
  expect(kit.repo.listSourceIds(p.id)).toEqual([]);
});

it.each(["capture", "store"])("Stop just after the %s audit entry respects the commit point", async action => {
  const p = await makeProject(kit, gov);
  const before = await auditEvents(kit, p);
  const cancel = new AbortController();
  const append = AuditStore.prototype.append;
  vi.spyOn(AuditStore.prototype, "append").mockImplementation(async function (this: AuditStore, input, onPlan) {
    const appended = await append.call(this, input, onPlan);
    if (input.action === action && input.details?.op === "source.create") cancel.abort();
    return appended;
  });
  const saving = save(p.id, { png: tinyPng() }, undefined, cancel.signal);
  if (action === "capture") {
    await expect(saving).rejects.toMatchObject({ end: "stopped" });
    expect(kit.repo.listSourceIds(p.id)).toEqual([]);
    expect(await auditEvents(kit, p)).toEqual(before);
  } else {
    const result = await saving;
    expect(kit.repo.listSourceIds(p.id)).toEqual([result.sourceId]);
    expect(result.parts).toEqual(["picture"]);
  }
  expect(cancel.signal.aborted).toBe(true);
});

it("takes the original address from the request and keeps a URL echoed as a page title clean", async () => {
  const p = await makeProject(kit, gov);
  const result = await save(p.id, {
    requestedUrl: "https://unrelated.example.org/", title: "Report at https://example.org/area?access_token=secret", png: tinyPng(),
  });
  const sf = await kit.repo.getSource(p.id, result.sourceId);
  expect(sf.source.folder).not.toContain("secret");
  expect(sf.source.title.variants[0]!.value).toBe("Report at https://example.org/area");
  expect(sf.source.provenance.originalUrl).toBe("https://example.org/start");
});

it("bounds a title taken from a long redirect path", async () => {
  const p = await makeProject(kit, gov);
  const result = await save(p.id, { finalUrl: "https://example.org/" + "a".repeat(800), title: "", png: tinyPng() });
  const sf = await kit.repo.getSource(p.id, result.sourceId);
  expect(sf.source.title.variants[0]!.value).toHaveLength(500);
});

it.each([
  ["//reader:SecretPass@example.org/login", "//example.org/login"],
  ["Error at /read;jsessionid=SecretPath", "Error at /read"],
  ["example.org/read?access_token=SecretQuery", "example.org/read"],
  ["Read /path?password=SecretQuery//more", "Read /path"],
  ["Error at /assets//read;jsessionid=SecretPath", "Error at /assets//read"],
  ["Error at https://example.org;jsessionid=SecretPath", "Error at https://example.org/"],
  ["Report at /read?session=12&token=word&password=SecretQuery#SecretHash", "Report at /read?session=12&token=word"],
  [`Notes at https://reader:SecretPass${"x".repeat(500)}@example.org/login`, "Notes at https://example.org/login"],
])("keeps address secrets out of readable titles and paths after locking %#", async (title, expected) => {
  const p = await makeProject(kit, gov, true);
  const { sourceId } = await save(p.id, { title, html: `<title>${title}</title><p>Article body.</p>` });
  await pageTextIdle(kit.repo);
  const sf = await kit.repo.getSource(p.id, sourceId);
  await kit.repo.lockProject(p.id);
  expect.soft((await walk(kit.lib.root)).filter(path => /secret/i.test(path))).toEqual([]);
  expect(sf.source.title.variants[0]!.value).toBe(expected);
  expect(JSON.stringify(sf.fieldEvidence)).not.toContain("Secret");
});

it("cleans a declared creator before name parsing, and cleans site and date quotes without changing ordinary titles", async () => {
  const p = await makeProject(kit, gov, true);
  const title = "Why now? C# and F# in 2026; issue #3";
  const { sourceId } = await save(p.id, { html: `<title>${title}</title>
    <meta name="citation_author" content="By https://reader:SecretPass,${"x".repeat(2000)}@example.org/by">
    <meta name="citation_publication_date" content="2019-03-04 /read;jsessionid=SecretDate">
    <meta property="og:site_name" content="Site at //example.org/read?password=SecretSite">
    <p>Article body.</p>` });
  await pageTextIdle(kit.repo);
  const sf = await kit.repo.getSource(p.id, sourceId);
  await kit.repo.lockProject(p.id);
  expect.soft((await walk(kit.lib.root)).filter(path => path.includes("Secret"))).toEqual([]);
  const creators = [{ given: "By", family: "https://example.org/by", role: "author" }];
  expect(sf.source.creators).toEqual(creators);
  expect(sf.source.title.variants[0]!.value).toBe(title);
  expect(sf.source.container?.variants[0]!.value).toBe("Site at //example.org/read");
  expect(sf.fieldEvidence.map(e => [e.field, e.value, e.quote])).toEqual([
    ["/title", title, title],
    ["/creators", creators, "By https://example.org/by"],
    ["/issued", "2019-03-04", "2019-03-04 /read"],
    ["/container", "Site at //example.org/read", "Site at //example.org/read"],
  ]);
});

it("backfilling text after a crash keeps only the original cleaned title evidence", async () => {
  const p = await makeProject(kit, gov, true);
  const title = "Error loading https://example.org/leaf;jsessionid=SecretFinal?password=SecretEnd#SecretHash";
  seams.crashAt = "before-marker-delete";
  try {
    await expect(save(p.id, { title, html: `<title>${title}</title><p>Article body.</p>` })).rejects.toBeInstanceOf(SimulatedCrash);
  } finally {
    delete seams.crashAt;
  }
  await kit.reopen();
  if (!kit.repo.isUnlocked(p.id)) await kit.repo.unlockProject(p.id, PASS);
  const [id] = kit.repo.listSourceIds(p.id);
  const before = await kit.repo.getSource(p.id, id!);
  const clean = "Error loading https://example.org/leaf";
  expect(before.fieldEvidence).toMatchObject([{ field: "/title", value: clean, quote: clean }]);
  expect(await addPageText(kit.repo, p.id, id!)).toBe("added");
  const after = await kit.repo.getSource(p.id, id!);
  expect(after.fieldEvidence).toEqual(before.fieldEvidence);
  expect(after.source.title).toEqual(before.source.title);
});

it("of a pasted page's several og:title the last one is its title (FR-1082)", async () => {
  const p = await makeProject(kit, gov);
  const { sourceId } = await save(p.id, { html: `<html><head><meta property="og:title" content="The first story"><meta property="og:title" content="The second story"></head><body><p>x</p></body></html>` });
  expect((await kit.repo.getSource(p.id, sourceId)).source.title.variants[0]!.value).toBe("The second story");
});
