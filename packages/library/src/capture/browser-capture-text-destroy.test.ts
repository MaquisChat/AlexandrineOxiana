/**
 * Stage 2 join: the destruction mends of FR-832 (R859: the plan is checked inside the change and made again when a
 * derived file arrived meanwhile) and FR-833 (R863, R868: the live index forgets a destroyed text at the destruction
 * itself, and no `library.sqlite*` file keeps its words), proved for a saved page's text (kind `page-text`, made by the
 * page's background text job after the capture), as they were proved for OCR text in retention-plan-stale.test.ts and
 * index/destroyed-text.test.ts. Probe P1 of the second look (task-P2S2-t2-second-look, finding F1) is test 3 here.
 */
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Asset, Project } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { OPEN_GOV, makeKit, makeProject, plainOf, walk, type Kit } from "../export/test-kit.js";
import { INDEX_FILE, IndexHandle, createIndexSink, search } from "../index/index.js";
import { DestroyedParentError } from "../repo/errors.js";
import { destroyRaw, retentionSeams } from "../retention.js";
import { captureBrowserPage } from "./browser-capture.js";
import { PAGE_TEXT_TIMEOUT_MS, pageTextIdle, pageTextTuning } from "./page-text.js";
import { holdPageTextWorkers, type HeldPageTextWorker } from "./page-text-testing.js";

const GOV = OPEN_GOV.replace("downloader]", "downloader, browser_capture]");
const para = (word: string) => `<p>${`${word} sits among the ordinary words of a long paragraph, `.repeat(30)}</p>`;
/** A page whose article holds `word` (the real worker's text holds it); `tag` names the page to a held worker. */
const page = (word: string, tag = "none") =>
  `<html><head><title>A page</title></head><body><nav><a href="/">Menu</a></nav>` +
  `<article><h1>Heading Tag${tag}</h1>${para(word)}${para("Second")}</article></body></html>`;
const PNG = tinyPng().toString("base64");
const input = (html: string) => ({ url: "https://example.org/a-page", screenshotPng: PNG, html });

let kit: Kit;
let handle: IndexHandle;
let held: HeldPageTextWorker | undefined;
beforeEach(async () => {
  kit = await makeKit("ao-page-text-destroy-");
  handle = new IndexHandle(kit.lib.root);
  await kit.reopen({ index: createIndexSink(handle, { root: kit.lib.root, keyRing: kit.ring }) });
});
afterEach(async () => {
  retentionSeams.betweenPlanAndChange = undefined;
  await held?.release();
  await kit.lib.close(); // ends every text job of the library at once
  await pageTextIdle(kit.repo);
  await held?.dispose();
  held = undefined;
  pageTextTuning.timeoutMs = PAGE_TEXT_TIMEOUT_MS;
  vi.restoreAllMocks();
  handle.close();
  await kit.close();
});

const abs = (rel: string) => join(kit.lib.root, ...rel.split("/"));
const found = (p: Project, text: string) => search(handle.db, { projectId: p.id, text }).items.map((i) => i.id);
const pageTexts = async (p: Project, sid: string) => (await kit.repo.getSource(p.id, sid)).assets.filter((a) => a.kind === "page-text");
const htmlOf = async (p: Project, sid: string) => (await kit.repo.getSource(p.id, sid)).assets.find((a) => a.kind === "html-snapshot")!;
const statusOf = async (p: Project, sid: string, id: string) => (await kit.repo.getSource(p.id, sid)).assets.find((a) => a.id === id)?.status;
async function certIds(p: Project, path: string): Promise<string[]> {
  const rel = path.slice(kit.lib.root.length + 1).split("\\").join("/");
  const cert = JSON.parse((await plainOf(kit, p, rel)).toString("utf8")) as { assets: Array<{ assetId: string }> };
  return cert.assets.map((a) => a.assetId).sort();
}

/** `word` as it was written and as the full-text index folds it, each in UTF-8 and in UTF-16LE. */
const formsOf = (word: string) =>
  [word, word.toLowerCase()].flatMap((w) => [
    { name: `${w} utf8`, bytes: Buffer.from(w, "utf8") },
    { name: `${w} utf16le`, bytes: Buffer.from(w, "utf16le") },
  ]);
/** Each file in the library's folder whose name starts with library.sqlite (the index and its side files), with the forms of `word` its bytes hold. */
async function indexFilesHolding(word: string): Promise<string[]> {
  const names = (await readdir(kit.lib.root)).filter((n) => n.startsWith(INDEX_FILE));
  expect(names).toContain(INDEX_FILE);
  const out: string[] = [];
  for (const n of names) {
    const raw = await readFile(join(kit.lib.root, n)).catch(() => undefined);
    for (const f of formsOf(word)) if (raw?.includes(f.bytes)) out.push(`${n}: ${f.name}`);
  }
  return out;
}
/** Files under `dir` (the library's folder by default) whose bytes hold any form of `word`. */
async function filesHolding(word: string, dir = kit.lib.root): Promise<string[]> {
  const out: string[] = [];
  for (const rel of await walk(dir)) {
    const raw = await readFile(join(dir, ...rel.split("/"))).catch(() => undefined);
    if (raw && formsOf(word).some((f) => raw.includes(f.bytes))) out.push(rel);
  }
  return out;
}

describe("FR-833 for a saved page's text: a destruction with derived files clears it from the live index", () => {
  it("1. plain project: the page-text is destroyed, its file gone, the certificate names it, the live index no longer finds it, no library.sqlite* file holds its bytes", async () => {
    const W = "Pelmorquixant";
    const p = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, p.id, input(page(W)));
    expect(r.status).toBe("created");
    await pageTextIdle(kit.repo);
    const html = await htmlOf(p, r.sourceId);
    const texts = await pageTexts(p, r.sourceId);
    expect(texts).toHaveLength(1);
    const t = texts[0]!;
    expect(await readFile(abs(t.path), "utf8")).toContain(W);
    expect(found(p, W)).toEqual([r.sourceId]);
    // The check below can see the word: it is in the index's bytes before.
    expect(await indexFilesHolding(W)).not.toEqual([]);

    const res = await destroyRaw(kit.repo, p.id, [html.id], "tester", { includeDerived: true });
    expect(kit.repo.indexErrors).toEqual([]);
    for (const a of [html, t]) {
      expect(await statusOf(p, r.sourceId, a.id), a.kind).toBe("destroyed");
      expect(existsSync(abs(a.path)), a.kind).toBe(false);
    }
    expect(await certIds(p, res.certificatePath)).toEqual([html.id, t.id].sort());
    // The live index, with no rebuild in between.
    expect(found(p, W)).toEqual([]);
    expect(found(p, "page")).toEqual([r.sourceId]); // the source itself is still found, by its title
    // No checkpoint made here: the destruction made it.
    expect(await indexFilesHolding(W)).toEqual([]);
  });

  it("2. encrypted, unlocked project: the page-text is destroyed, the certificate names it, the in-memory index no longer finds it", async () => {
    const W = "Sealvorquintel";
    const p = await makeProject(kit, GOV, true);
    const r = await captureBrowserPage(kit.repo, p.id, input(page(W)));
    await pageTextIdle(kit.repo);
    const html = await htmlOf(p, r.sourceId);
    const [t] = await pageTexts(p, r.sourceId);
    expect(t).toMatchObject({ encrypted: true });
    expect(found(p, W)).toEqual([r.sourceId]);

    const res = await destroyRaw(kit.repo, p.id, [html.id], "tester", { includeDerived: true });
    expect(kit.repo.indexErrors).toEqual([]);
    expect(await statusOf(p, r.sourceId, t!.id)).toBe("destroyed");
    expect(existsSync(abs(t!.path))).toBe(false);
    expect(await certIds(p, res.certificatePath)).toEqual([html.id, t!.id].sort());
    expect(found(p, W)).toEqual([]);
    expect(found(p, "page")).toEqual([r.sourceId]);
    // As retention-plan-stale.test.ts checks an encrypted project: nothing under the library holds the word, sealed or plain.
    expect(await filesHolding(W)).toEqual([]);
  });
});

describe("FR-832 for a saved page's text: a text stored between the destruction's plan and its change (probe P1)", () => {
  it("3. the destruction plans again; the late page-text is destroyed and gone, the certificate names it, the live index does not find it", async () => {
    const W = "Latequorvexil"; // the held worker's text is "Heldtextqh <tag> pad …"
    held = await holdPageTextWorkers();
    const p = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, p.id, input(page("Plainword", W)));
    await held.beating(`${W}:article`);
    const html = await htmlOf(p, r.sourceId);
    expect(await pageTexts(p, r.sourceId)).toEqual([]);
    let late: Asset | undefined;
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => {
      attempts.push(attempt);
      if (attempt !== 0) return;
      // The plan is made (without a page-text); the text job now runs to its end and stores the text.
      await held!.release();
      await pageTextIdle(kit.repo);
      [late] = await pageTexts(p, r.sourceId);
      expect(late).toBeDefined();
      expect(await readFile(abs(late!.path), "utf8")).toContain(W);
      expect(found(p, W)).toEqual([r.sourceId]);
    };
    const res = await destroyRaw(kit.repo, p.id, [html.id], "tester", { includeDerived: true });
    expect(attempts).toEqual([0, 1]);
    expect(kit.repo.indexErrors).toEqual([]);
    for (const a of [html, late!]) {
      expect(await statusOf(p, r.sourceId, a.id), a.kind).toBe("destroyed");
      expect(existsSync(abs(a.path)), a.kind).toBe(false);
    }
    expect(await certIds(p, res.certificatePath)).toEqual([html.id, late!.id].sort());
    expect(found(p, W)).toEqual([]);
    expect(await indexFilesHolding(W)).toEqual([]);
  });

  it("4. a text job that finishes after the destruction has returned stores nothing: the store is refused, search does not find the word, nothing of it under .tmp", async () => {
    const W = "Afterquorvexil";
    held = await holdPageTextWorkers();
    const p = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, p.id, input(page("Plainword", W)));
    await held.beating(`${W}:article`);
    const html = await htmlOf(p, r.sourceId);
    const res = await destroyRaw(kit.repo, p.id, [html.id], "tester", { includeDerived: true });
    expect(await certIds(p, res.certificatePath)).toEqual([html.id]);
    const stored = vi.spyOn(kit.repo, "addDerivedText");
    await held.release();
    await pageTextIdle(kit.repo);
    expect(stored).toHaveBeenCalledTimes(1);
    await expect(stored.mock.results[0]!.value).rejects.toBeInstanceOf(DestroyedParentError);
    expect(await pageTexts(p, r.sourceId)).toEqual([]);
    expect(found(p, W)).toEqual([]);
    expect(await filesHolding(W, join(kit.lib.root, ".tmp"))).toEqual([]);
  });
});

describe("without 'include derived files': what a page-text does today (pinned for the coordinator's ruling)", () => {
  it("5. only the html-snapshot is destroyed and named; the page-text stays live, its file stays, and search still finds its word", async () => {
    const W = "Keptquorvexil";
    const p = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, p.id, input(page(W)));
    await pageTextIdle(kit.repo);
    const html = await htmlOf(p, r.sourceId);
    const [t] = await pageTexts(p, r.sourceId);
    expect(t!.derivation!.parents).toEqual([html.id]);
    const attempts: number[] = [];
    retentionSeams.betweenPlanAndChange = async ({ attempt }) => void attempts.push(attempt);
    const res = await destroyRaw(kit.repo, p.id, [html.id], "tester");
    expect(attempts).toEqual([0]);
    expect(await statusOf(p, r.sourceId, html.id)).toBe("destroyed");
    expect(existsSync(abs(html.path))).toBe(false);
    expect(await certIds(p, res.certificatePath)).toEqual([html.id]);
    expect(await statusOf(p, r.sourceId, t!.id)).toBeUndefined();
    expect(await readFile(abs(t!.path), "utf8")).toContain(W);
    expect(found(p, W)).toEqual([r.sourceId]);
  });
});
