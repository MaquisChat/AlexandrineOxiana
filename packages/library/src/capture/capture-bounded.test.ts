import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { helperUsage } from "../citation/sandbox-input.js";
import * as format from "../crypto/format.js";
import { DEID_GOV, makeKit, makeProject, plainOf, type Kit } from "../export/test-kit.js";
import { readBoundedStripFrames, stripOutputBody, type BoundedHtml, type BoundedStripFrame } from "../helper-frames.mjs";
import * as helpers from "../helper-process.js";
import { LibraryClosedError, ProjectLockedError } from "../repo/errors.js";
import * as io from "../repo/io.js";
import * as browser from "./browser-capture.js";
import { stripHtml } from "./html-strip.mjs";
import type { LinkCapture } from "./link-capture.js";
import { capturePastedPage } from "./page-capture.js";
import { PAGE_TEXT_MAX_HTML_CHARS, pageTextIdle, pageTextStats } from "./page-text.js";
import { StripPool } from "./strip-pool.js";

vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof fs>();
  return { ...real, writeFile: vi.fn(real.writeFile) };
});
vi.mock("./browser-capture.js", async (orig) => {
  const real = await orig<typeof browser>();
  return { ...real, cleanHtml: vi.fn(real.cleanHtml) };
});

const { pageDeclared, startCaptureText, writeCaptureFile } = browser;
const GOV = DEID_GOV.replace("downloader]", "downloader, browser_capture, page_fetch]");
const key = { key: Buffer.alloc(32, 1), keyId: "12345678-1234-1234-1234-123456789abc" };
const READ = 512 * 1024;
const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** The reader's own reply for `text`, with every range read from it. */
async function bounded(text: string): Promise<{ html: BoundedHtml; reads: [number, number][] }> {
  const body = stripOutputBody(text);
  const frames: BoundedStripFrame[] = [];
  await readBoundedStripFrames(
    Readable.from([Buffer.from(`1 strip 1 html ${body.encoding} ${body.length}\n`), ...body.chunks()]), 0, () => true, (f) => frames.push(f));
  const made = frames[0]?.body;
  if (!made || typeof made === "string") throw new Error("expected bounded HTML");
  const reads: [number, number][] = [];
  return { reads, html: { length: made.length, slice: (start, end) => (reads.push([start, end]), made.slice(start, end)) } };
}
const units = (reads: [number, number][]) => reads.reduce((n, [start, end]) => n + end - start, 0);

let kit: Kit;
beforeEach(async () => { kit = await makeKit("ao-bounded-"); });
afterEach(async () => {
  vi.restoreAllMocks();
  await kit.lib.close();
  await pageTextIdle(kit.repo);
  await kit.close();
});

describe("writeCaptureFile", () => {
  const sizes = [1, 64 * 1024 - 1, 64 * 1024, 64 * 1024 + 1, READ - 1, READ, READ + 1, PAGE_TEXT_MAX_HTML_CHARS, PAGE_TEXT_MAX_HTML_CHARS + 1];
  // Surrogates sit across both the 64 KiB output and the 512 Ki read boundaries.
  const wide = (n: number) => {
    const at = new Map([[0, "\udc00"], [64 * 1024 - 1, "🙂"], [READ - 1, "🖋"], [2 * READ - 1, "\ud800"], [3 * READ - 1, "\ud800"], [3 * READ, "\ud83d"], [3 * READ + 1, "\ude42"]]);
    let out = "";
    while (out.length < n) {
      const next = at.get(out.length);
      const stop = Math.min(n, ...[...at.keys()].filter((k) => k > out.length));
      out += next ?? "漢a".repeat(Math.ceil((stop - out.length) / 2)).slice(0, stop - out.length);
    }
    return out.slice(0, n);
  };
  const samples = [["Latin-1", (n: number) => "aé<ÿ".repeat(Math.ceil(n / 4)).slice(0, n)], ["UTF-16", wide]] as const;

  describe.each([false, true])("encrypted=%s", (encrypted) => {
    it.each(samples)("%s: the bytes of the string path, each unit read once", async (_name, make) => {
      for (const n of sizes) {
        const text = make(n);
        const { html, reads } = await bounded(text);
        const files = [];
        for (const [name, data] of [["string", text], ["bounded", html]] as const) {
          const path = join(kit.tmp, `${name}-${n}`);
          await writeCaptureFile("project", encrypted ? key : null, path, data);
          files.push(await fs.readFile(path));
        }
        expect(files[1]!.length).toBe(files[0]!.length);
        const plain = await Promise.all(files.map((raw) => encrypted ? io.decryptBytes(() => key.key, raw) : raw));
        expect(plain.map(sha)).toEqual([sha(Buffer.from(text, "utf8")), sha(Buffer.from(text, "utf8"))]);
        // One unit a boundary may be read again (the first half of a pair cut there), which can leave a short last read.
        expect(units(reads)).toBeLessThanOrEqual(n + reads.length - 1);
        expect(reads.length).toBeLessThanOrEqual(Math.ceil(n / READ) + 1);
      }
    }, 60_000);

    it("keeps the guard before the first write", async () => {
      const seal = vi.spyOn(format, "encryptStream");
      const { html, reads } = await bounded("é".repeat(3 * READ));
      const closed = new LibraryClosedError();
      const path = join(kit.tmp, "guarded");
      const write = vi.mocked(fs.writeFile);
      write.mockClear();
      const guard = vi.fn(() => {
        expect(write).not.toHaveBeenCalled();
        // Plain text is read only once the guard lets the file open; sealing has ended.
        if (encrypted) expect(seal.mock.results[0]?.value).toMatchObject({ readableEnded: true });
        expect(reads).toHaveLength(encrypted ? 3 : 0);
        throw closed;
      });
      await expect(writeCaptureFile("project", encrypted ? key : null, path, html, guard)).rejects.toBe(closed);
      expect(guard).toHaveBeenCalledOnce();
      expect(write).not.toHaveBeenCalled();
      await expect(fs.stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it("reads the next slice only as the writer takes the last one", async () => {
    const { html, reads } = await bounded("é".repeat(3 * READ));
    let seen = 0;
    vi.mocked(fs.writeFile).mockImplementationOnce(async (_path, data) => {
      for (const part of data as Iterable<Buffer>) {
        seen += part.length;
        expect(part.buffer.byteLength).toBeLessThanOrEqual(64 * 1024);
        expect(reads).toHaveLength(Math.ceil(seen / (2 * READ)));
      }
    });
    await writeCaptureFile("project", null, join(kit.tmp, "lazy"), html);
    expect(seen).toBe(6 * READ);
  });

  it("answers a wiped key as a locked project before reading", async () => {
    const { html } = await bounded("é".repeat(READ));
    const guard = vi.fn();
    await expect(writeCaptureFile("project", { ...key, key: Buffer.alloc(32) }, join(kit.tmp, "wiped"), html, guard)).rejects.toBeInstanceOf(ProjectLockedError);
    expect(guard).not.toHaveBeenCalled();
  });
});

describe("pageDeclared", () => {
  // A fetched page can echo the address it was asked for, with its credentials.
  const head = '<html><head><meta name="citation_title" content="Déclaré 漢 https://user:secret@example.org/a"><meta name="citation_author" content="Lima, Ana"><meta name="citation_date" content="2019/03/04">';
  const site = '<meta property="og:site_name" content="Site">';
  it.each([
    ["short", head + site],
    ["ending at the scan's end", head + " ".repeat(READ - head.length - site.length) + site],
    ["cut by the scan's end", head + " ".repeat(READ - head.length - site.length + 1) + site],
    ["beyond the scan", head + " ".repeat(READ) + site + "x".repeat(PAGE_TEXT_MAX_HTML_CHARS)],
  ])("gives the string path's details, %s", async (name, text) => {
    for (const method of [undefined, "page_fetch"] as const) {
      const { html, reads } = await bounded(text);
      const found = pageDeclared(html, "2026-11-10T09:30:00.000Z", method);
      expect(found).toEqual(pageDeclared(text, "2026-11-10T09:30:00.000Z", method));
      expect(found.title).toBe(`Déclaré 漢 https://${method ? "" : "user:secret@"}example.org/a`);
      if (method) expect(JSON.stringify(found)).not.toContain("secret");
      expect(found.site).toBe(name === "short" || name.startsWith("ending") ? "Site" : undefined);
      expect(reads).toEqual([[0, Math.min(text.length, READ)]]);
    }
  });
});

describe("startCaptureText", () => {
  const id = "C0FAKEPOST1";
  const post = `https://www.instagram.com/p/${id}/`;
  const PAGE = `<html><head><title>Page</title></head><body><p>${"Boundedword among ordinary words. ".repeat(40)}</p></body></html>`;
  const fixture = new URL("../../../../tests/fixtures/pages/instagram-post.html", import.meta.url);

  async function saved(html: string, social: boolean) {
    const p = await makeProject(kit, GOV);
    const path = join(kit.tmp, "page.html");
    await fs.writeFile(path, html);
    const sf = await kit.repo.createSource(p.id, {
      projectIds: [p.id], type: social ? "social-post" : "webpage", title: { variants: [{ lang: "und", kind: "original", value: "Saved" }] }, creators: [],
      identifiers: social ? { url: post, platform: "instagram", platformPostId: id } : { url: "https://example.org/page" },
      caseAttributes: {}, availability: { status: "available" }, collectionIds: [], tagIds: [], participantIds: [],
    }, [{ path, role: "original", handling: "copy", kind: "html-snapshot", ext: "html", mime: "text/html" }], {
      provenance: { captureMethod: "browser_capture", capturedAt: kit.clock.now.toISOString(), originalUrl: social ? post : "https://example.org/page",
        tool: { name: "test", version: "1" }, fileHashes: {}, legal: { status: "public" }, identifiable: true },
    });
    return { p, sf };
  }

  it.each([[false, "created"], [false, "attached"], [true, "created"]] as const)("social=%s, %s: the string path's text up to Guard A, none above it", async (social, how) => {
    const page = social ? await browser.stripHtmlSnapshot(await fs.readFile(fixture, "utf8")) : PAGE;
    for (const above of [0, 1]) {
      // Attribute padding is cheap for the page's reader and adds no text.
      const text = page.replace("</body>", (end) => `<i class="${"x".repeat(PAGE_TEXT_MAX_HTML_CHARS + above - page.length - 16)}"></i>${end}`);
      expect(text.length).toBe(PAGE_TEXT_MAX_HTML_CHARS + above);
      const texts = [];
      for (const kind of ["string", "bounded"]) {
        const { p, sf } = await saved(text, social);
        const { html, reads } = await bounded(text);
        const before = pageTextStats().started;
        const done = startCaptureText(kit.repo, p.id, sf.source.id, kind === "string" ? text : html, kit.repo.lockStopOf(p.id),
          how === "created" ? { created: sf } : { attached: sf.assets[0]! });
        // Nothing is read once the job is queued.
        const queued = reads.length;
        await done;
        expect(reads).toHaveLength(queued);
        const made = (await kit.repo.getSource(p.id, sf.source.id)).assets.filter((a) => a.kind === "page-text");
        texts.push(made.map((a) => [a.sha256, a.derivation?.params]));
        expect(made).toHaveLength(above ? 0 : 1);
        if (above) {
          expect(pageTextStats().started).toBe(before);
          expect(reads).toEqual([]);
        }
      }
      expect(texts[1]).toEqual(texts[0]);
    }
  }, 120_000);
});

describe("a pasted page", () => {
  it.each([false, true])("stores the same file and details from bounded HTML (encrypted=%s)", async (encrypted) => {
    const text = `<html><head><title>Títle 漢</title></head><body>${"é🙂".repeat(1.2 * 1024 * 1024)}</body></html>`;
    const p = await makeProject(kit, GOV, encrypted);
    const found = [];
    for (const html of [text, (await bounded(text)).html]) {
      vi.mocked(browser.cleanHtml).mockResolvedValueOnce(html);
      const r = await capturePastedPage(kit.repo, p.id, "https://example.org/page", {
        stop: new AbortController().signal,
        fetch: () => Promise.resolve({ requestedUrl: "https://example.org/page", finalUrl: "https://example.org/page", browserVersion: "1", status: 200, redirects: 0, notes: [], title: "", html: "x" }),
      });
      await pageTextIdle(kit.repo);
      const sf = await kit.repo.getSource(p.id, r.sourceId);
      expect(sf.assets).toHaveLength(1);
      const asset = sf.assets[0]!;
      expect(asset).toMatchObject({ encrypted, sha256: sha(text), bytes: Buffer.byteLength(text) });
      expect(sha(await plainOf(kit, p, asset.path))).toBe(asset.sha256);
      found.push([sf.source.title, sf.fieldEvidence.map((e) => [e.field, e.value, e.quote]), r.parts]);
    }
    expect(found[1]).toEqual(found[0]);
  }, 60_000);
});

/** Stands in for the cleaner's process with one reply, and exits when it is killed. */
function answerWith(body: string | BoundedHtml, wireBytes: number) {
  vi.spyOn(helpers, "startHelper").mockImplementationOnce(() => {
    let exit!: () => void;
    const exited = new Promise<void>((resolve) => { exit = resolve; });
    return {
      pid: 1, exited, dead: false, kill: exit, ref() {}, unref() {},
      request: async (_op, _body, _send, reserve) => {
        reserve?.(wireBytes, body.length);
        return { id: 1, op: "html", body };
      },
    } as helpers.Helper<BoundedStripFrame>;
  });
}

/**
 * A bounded reply from the pool to the stored files and text. The real cleaner's reply stays as bytes only above Guard A,
 * as in the last case here, so a stand-in for its process gives the shorter one.
 */
describe.each([
  ["pasted", false], ["pasted", true], ["created", false], ["created", true], ["merged", false], ["merged", true],
] as const)("a %s page (encrypted=%s)", (how, encrypted) => {
  const url = "https://example.org/page";
  async function capture(projectId: string, html: string) {
    if (how === "pasted") {
      return capturePastedPage(kit.repo, projectId, url, {
        stop: new AbortController().signal,
        fetch: async () => ({ requestedUrl: url, finalUrl: url, browserVersion: "1", status: 200, redirects: 0, notes: [], title: "", html }),
      });
    }
    if (how === "created") return browser.captureBrowserPage(kit.repo, projectId, { url, html });
    const { sourceId } = await browser.captureBrowserPage(kit.repo, projectId, { url, screenshotPng: tinyPng().toString("base64") });
    const linkCapture = { captureUrl: async () => ({ status: "created", sourceId }) } as unknown as LinkCapture;
    return browser.captureBrowserPage(kit.repo, projectId, { url, html }, { linkCapture });
  }

  it("keeps a bounded reply whole, with its text up to Guard A and none above it", async () => {
    const p = await makeProject(kit, GOV, encrypted);
    const body = `<p>${"Boundedword 漢 among ordinary words. ".repeat(40)}</p>`;
    const page = (padding: number) => `<html><head><title>Títle 漢</title></head><body>${body}<i class="${"x".repeat(padding)}"></i></body></html>`;
    const below = page(PAGE_TEXT_MAX_HTML_CHARS - page(0).length);
    const above = page(PAGE_TEXT_MAX_HTML_CHARS);
    expect(stripHtml(above).length).toBeGreaterThan(3 * 1024 * 1024); // The real cleaner's reply stays as bytes.
    const texts = [];
    const run = vi.spyOn(StripPool.prototype, "run");
    for (const [given, reply] of [[below, below], [below, (await bounded(below)).html], [above, undefined]] as const) {
      run.mockClear();
      if (reply !== undefined) answerWith(reply, 2 * below.length);
      const { sourceId } = await capture(p.id, given);
      const [answer] = run.mock.results;
      expect(typeof (await answer!.value as BoundedStripFrame).body).toBe(reply === below ? "string" : "object");
      await pageTextIdle(kit.repo);
      const { assets } = await kit.repo.getSource(p.id, sourceId);
      const want = given === above ? stripHtml(above) : below;
      const saved = assets.find((a) => a.kind === "html-snapshot")!;
      expect(saved).toMatchObject({ encrypted, sha256: sha(want), bytes: Buffer.byteLength(want) });
      const stored = await plainOf(kit, p, saved.path);
      expect(sha(stored)).toBe(saved.sha256);
      expect(stored.equals(Buffer.from(want))).toBe(true);
      const made = assets.filter((a) => a.kind === "page-text");
      expect(made).toHaveLength(given === above ? 0 : 1);
      for (const text of made) {
        expect(text).toMatchObject({ encrypted, derivation: { parents: [saved.id] } });
        texts.push((await plainOf(kit, p, text.path)).toString());
      }
    }
    expect(texts[1]).toContain("Boundedword 漢 among ordinary words.");
    expect(texts[1]).toBe(texts[0]);
    await vi.waitFor(() => expect(helperUsage()).toBe(0));
  }, 60_000);
});
