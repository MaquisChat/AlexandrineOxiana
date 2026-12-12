import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEID_GOV, PASS, auditEvents, makeKit, makeProject, plainOf, scratchFile, type Kit } from "../export/test-kit.js";
import { sourceTest } from "../fs/source-stop.js";
import { createIndexSink, IndexHandle, search } from "../index/index.js";
import { pauseBetweenSourceFilesForTests } from "../repo/sources.js";
import { captureBrowserPage, stripHtmlSnapshot } from "./browser-capture.js";
import type { LinkCapture } from "./link-capture.js";
import { addPageText, pagesWithoutText } from "./page-text-backfill.js";
import { PAGE_TEXT_TIMEOUT_MS, pageTextIdle, pageTextOf, pageTextTuning } from "./page-text.js";

const GOV = DEID_GOV.replace("downloader]", "downloader, browser_capture]");
const url = "https://www.instagram.com/p/C0FAKEPOST1/";
const html = await readFile(new URL("../../../../tests/fixtures/pages/instagram-post.html", import.meta.url), "utf8");
const snapshotHtml = await stripHtmlSnapshot(html);
const identifiers = { url, platform: "instagram" as const, platformPostId: "C0FAKEPOST1" };
const input = { url, html, legalBasis: "research" };
let kit: Kit;
let handle: IndexHandle | undefined;
beforeEach(async () => { kit = await makeKit("ao-social-page-"); });
afterEach(async () => {
  delete sourceTest.before;
  pauseBetweenSourceFilesForTests(undefined);
  await kit.lib.close();
  await pageTextIdle(kit.repo);
  handle?.close();
  handle = undefined;
  vi.restoreAllMocks();
  await kit.close();
});

async function older(projectId: string, originalUrl: string | null = url, snapshot = snapshotHtml) {
  const path = await scratchFile(kit, "snapshot.html", snapshot);
  return kit.repo.createSource(projectId, {
    projectIds: [projectId], type: "social-post", title: { variants: [{ lang: "und", kind: "original", value: "Edited" }] },
    creators: [], identifiers, caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
  }, [{ path, role: "original", handling: "copy", kind: "html-snapshot", ext: "html", mime: "text/html" }], {
    provenance: { captureMethod: "browser_capture", capturedAt: kit.clock.now.toISOString(), ...(originalUrl ? { originalUrl } : {}),
      tool: { name: "ao-browser-extension", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: true },
  });
}

it.each([false, true])("indexes only the standalone caption at capture and on a later press (encrypted %s)", async (encrypted) => {
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
  const p = await makeProject(kit, GOV, encrypted);
  const { sourceId } = await captureBrowserPage(kit.repo, p.id, input);
  await pageTextIdle(kit.repo);
  const old = await older(p.id);
  expect(await pagesWithoutText(kit.repo, p.id)).toEqual([old.source.id]);
  expect(await addPageText(kit.repo, p.id, old.source.id)).toBe("added");
  expect(await pagesWithoutText(kit.repo, p.id)).toEqual([]);
  for (const [id, triggeredBy] of [[sourceId, "capture"], [old.source.id, "researcher"]] as const) {
    const sf = await kit.repo.getSource(p.id, id);
    if (id === old.source.id) expect(sf.source).toEqual(old.source);
    expect(sf.fieldEvidence).toEqual([]);
    const [parent, child] = sf.assets;
    expect(child).toMatchObject({ kind: "page-text", encrypted, derivation: { parents: [parent!.id], params: { method: "social-post" }, triggeredBy } });
    expect(child!.path).not.toContain("social-post");
    const text = (await plainOf(kit, p, child!.path)).toString();
    expect(text).toContain("estuary");
    expect(text).not.toMatch(/colours|visitor|March|likes/);
    if (encrypted) expect((await readFile(join(kit.lib.root, child!.path))).toString()).not.toContain("estuary");
  }
  expect(search(handle.db, { projectId: p.id, text: "estuary" }).total).toBe(2);
  expect(search(handle.db, { projectId: p.id, text: "colours" }).total).toBe(0);
  expect((await auditEvents(kit, p)).filter((e) => e.details?.op === "asset.derive")).toHaveLength(2);
});

it("refuses to extract a caption from unstripped HTML saved as a snapshot", async () => {
  const p = await makeProject(kit, GOV);
  const post = await older(p.id, url, html);
  expect(await addPageText(kit.repo, p.id, post.source.id)).toBe("no-text");
});

it("rejects non-permalinks even after URL cleaning, unsupported posts and mixed identities", async () => {
  const p = await makeProject(kit, GOV);
  for (const address of [url + "liked_by/", url.replace("https:", "http:"), url.replace("www.", "user@www."), "https://www.tiktok.com/@a/video/12345"]) {
    await captureBrowserPage(kit.repo, p.id, { ...input, url: address });
  }
  await pageTextIdle(kit.repo);
  await older(p.id, url + "liked_by/");
  await older(p.id, url.replace("POST1", "POST2"));
  const post = await older(p.id);
  for (const change of [{ platformPostId: "other" }, { url: url + "liked_by/" }, { platform: "other" as const }]) {
    await kit.repo.updateSource(p.id, post.source.id, { identifiers: { ...identifiers, ...change } });
    expect(await pagesWithoutText(kit.repo, p.id)).toEqual([]);
  }
  await kit.repo.updateSource(p.id, post.source.id, { type: "webpage", identifiers: {} });
  expect(await addPageText(kit.repo, p.id, post.source.id)).toBe("gone");
  expect((await auditEvents(kit, p)).filter((e) => e.details?.op === "asset.derive")).toEqual([]);
});

it("cannot attach a post to a different browser page and make its replies that page's text", async () => {
  const p = await makeProject(kit, GOV);
  const post = await older(p.id);
  await kit.repo.updateSource(p.id, post.source.id, { type: "webpage", identifiers: {} });
  const linkCapture = { captureUrl: async () => ({ status: "created", sourceId: post.source.id }) } as unknown as LinkCapture;
  await captureBrowserPage(kit.repo, p.id, input, { linkCapture });
  await pageTextIdle(kit.repo);
  expect((await kit.repo.getSource(p.id, post.source.id)).assets.map((a) => a.kind)).toEqual(["html-snapshot", "html-snapshot"]);
});

it("rechecks the snapshot during the write and the post identity after reading", async () => {
  const p = await makeProject(kit, GOV);
  const sf = await older(p.id);
  const path = join(kit.lib.root, sf.assets[0]!.path);
  const add = () => addPageText(kit.repo, p.id, sf.source.id);
  pauseBetweenSourceFilesForTests(async () => { await writeFile(path, "changed"); });
  expect(await add()).toBe("unreadable");
  pauseBetweenSourceFilesForTests(undefined);
  await writeFile(path, snapshotHtml);
  let edited = false;
  sourceTest.before = async (_, file) => {
    if (file !== path || edited) return;
    edited = true;
    await kit.repo.updateSource(p.id, sf.source.id, { identifiers: { ...identifiers, platformPostId: "other" } });
  };
  expect(await add()).toBe("gone");
  expect(edited).toBe(true);
  expect((await kit.repo.getSource(p.id, sf.source.id)).assets).toHaveLength(1);
});

it("a lock and immediate unlock end the background read", async () => {
  const p = await makeProject(kit, GOV, true);
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  let reading = false;
  sourceTest.before = async (_, path) => {
    if (path.includes("/original/") && path.endsWith(".html.enc")) { reading = true; await wait; }
  };
  const { sourceId } = await captureBrowserPage(kit.repo, p.id, input);
  try {
    await vi.waitFor(() => expect(reading).toBe(true));
    await kit.repo.lockProject(p.id);
    await kit.repo.unlockProject(p.id, PASS);
  } finally { release(); }
  await pageTextIdle(kit.repo);
  expect(await pagesWithoutText(kit.repo, p.id)).toEqual([sourceId]);
});

it("a different live original cannot take the place of the capture's parent, even with identical bytes", async () => {
  const p = await makeProject(kit, GOV);
  const recheck = kit.repo.recheckSource.bind(kit.repo);
  vi.spyOn(kit.repo, "recheckSource").mockImplementationOnce(async (...args) => {
    const result = await recheck(...args);
    const sf = await kit.repo.getSource(p.id, args[1]);
    const parent = sf.assets[0]!;
    const { source } = sf;
    const replacement = { ...parent, id: source.id };
    const provenance = { ...source.provenance, fileHashes: { [replacement.id]: replacement.sha256 } };
    await writeFile(join(kit.lib.root, source.folder, "source.json"), JSON.stringify({
      ...sf, source: { ...source, provenance }, assets: [replacement],
    }));
    return result;
  });
  const { sourceId } = await captureBrowserPage(kit.repo, p.id, input);
  await pageTextIdle(kit.repo);
  expect(await pagesWithoutText(kit.repo, p.id)).toEqual([sourceId]);
  expect((await kit.repo.getSource(p.id, sourceId)).assets).toHaveLength(1);
});

it("refuses an older attachment lacking a provenance digest and a second live snapshot", async () => {
  const p = await makeProject(kit, GOV);
  const sf = await older(p.id);
  const path = join(kit.lib.root, sf.source.folder, "source.json");
  const { source } = sf;
  expect(await pagesWithoutText(kit.repo, p.id)).toEqual([source.id]);
  for (const fileHashes of [{}, { [sf.assets[0]!.id]: "0".repeat(64) }]) {
    await writeFile(path, JSON.stringify({ ...sf, source: { ...source, provenance: { ...source.provenance, fileHashes } } }));
    expect(await pagesWithoutText(kit.repo, p.id)).toEqual([]);
  }
  await writeFile(path, JSON.stringify(sf));
  await kit.repo.addOriginalAsset(p.id, source.id, {
    label: "Second", fromPath: await scratchFile(kit, "second.html", snapshotHtml), kind: "html-snapshot", ext: "html",
  });
  expect(await addPageText(kit.repo, p.id, source.id)).toBe("gone");
});

it("a post without an original URL must not become whole-page text after retyping", async () => {
  const p = await makeProject(kit, GOV);
  const sf = await older(p.id, null);
  await kit.repo.updateSource(p.id, sf.source.id, { type: "webpage", identifiers: {} });
  await addPageText(kit.repo, p.id, sf.source.id);
  expect((await kit.repo.getSource(p.id, sf.source.id)).assets.map((a) => a.kind)).toEqual(["html-snapshot"]);
});

it("a conflicting request URL cannot turn a standalone Instagram fixture into whole-page text", async () => {
  const p = await makeProject(kit, GOV);
  const { sourceId } = await captureBrowserPage(kit.repo, p.id, {
    ...input, url: "https://example.invalid/",
    extracted: { platform: "instagram", kind: "post", canonicalUrl: url, postId: identifiers.platformPostId },
  });
  await pageTextIdle(kit.repo);
  expect((await kit.repo.getSource(p.id, sourceId)).assets.map((a) => a.kind)).toEqual(["html-snapshot"]);
});

it.each([
  { platform: " INSTAGRAM " },
  { canonicalUrl: "https://www.instagram.com./p/post/?token=private" },
  { postId: "post" },
])("retains only a refusal for a transported post identity %j without HTML declarations", async (extracted) => {
  const p = await makeProject(kit, GOV);
  const { sourceId } = await captureBrowserPage(kit.repo, p.id, {
    ...input, url: "https://example.invalid/", html: "<p>Private reply</p>", extracted,
  });
  await pageTextIdle(kit.repo);
  const sf = await kit.repo.getSource(p.id, sourceId);
  expect(sf.assets.map((a) => a.kind)).toEqual(["html-snapshot"]);
  expect(JSON.stringify(sf.source.provenance)).not.toContain("token=private");
  expect(await addPageText(kit.repo, p.id, sourceId)).toBe("gone");
});

const article = `<article><p>${"A paragraph of ordinary words, with a reply. ".repeat(40)}</p></article>`;
it.each([false, true])("checks declared identities before generic extraction (force whole retry %s)", async (retry) => {
  if (retry) pageTextTuning.timeoutMs = 1;
  try {
    const ordinary = `<link rel="canonical" href="https://instagram.com.example.org/">
      <meta property="og:image" content="${url}"><!-- <meta name="og:url" content="${url}"> -->
      <a href="${url}">Post</a>${article}`;
    expect((await pageTextOf(ordinary))?.method).toBe(retry ? "whole-page" : "readability");
    for (const markup of [
      '<LINK REL="alternate Canoni&#99;al " HREF=" //WWW.Instagr&#97;m.com./p/one/ ">',
      '<meta property=" OG&#58;URL " content=" https://vm.tiktok.com./one ">',
      '<base href="https://youtube.com/"><meta NAME="og:url" content="/watch?v=one">',
    ]) expect.soft(await pageTextOf(markup + article)).toBeUndefined();
  } finally {
    pageTextTuning.timeoutMs = PAGE_TEXT_TIMEOUT_MS;
  }
});
