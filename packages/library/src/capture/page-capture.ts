import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { cleanAddress, eventDay, isWebAddress, type SourceDraft } from "@ao/core";
import { clean } from "../extract/names.js";
import type { BoundedHtml } from "../helper-frames.mjs";
import { makeInside } from "../repo/io.js";
import { projectDataKey, repoClock, repoLibrary, type Repo } from "../repo/repo.js";
import { browserCaptureDefaults, pageLabel, type SourceInputFile } from "../repo/sources.js";
import { checkCaptureAllowed, preflightPastedPage } from "../source-actions.js";
import { activeTemp } from "../tmp-registry.js";
import {
  chargingHtml, cleanHtml, cutUnits, type HtmlCharge, HtmlSnapshotRefusedError, pageDeclared, startCaptureText, writeCaptureFile,
} from "./browser-capture.js";
import { cleanPageMetadata } from "./page-capture-metadata.js";
import { PageFetchEnded, type FetchedPage, type PageNote } from "./page-fetch/fetch.js";
import { socialAddress } from "./page-parent.js";

export interface PastedPageResult {
  sourceId: string;
  notes: PageNote[];
  status: number;
  parts: ("picture" | "pdf" | "html")[];
  htmlNote?: "refused";
}

export class NoPagePartsError extends Error {
  override name = "NoPagePartsError";
}

export class PagePlatformError extends Error {
  override name = "PagePlatformError";
}

function checkPageAddress(url: string) {
  const address = URL.parse(url);
  if (!address || !["http:", "https:"].includes(address.protocol) || address.username || address.password) {
    throw new PageFetchEnded("no-answer");
  }
  // A redirect cannot turn a platform capture into a generic page.
  if (socialAddress(url)) throw new PagePlatformError();
}

/** The fetch callback hands over its buffers. The service also checks permission before reserving its browser slot. */
export async function capturePastedPage(repo: Repo, projectId: string, url: string, o: {
  legalBasis?: string;
  fetch: (stop: AbortSignal) => Promise<FetchedPage>;
  stop: AbortSignal;
}): Promise<PastedPageResult> {
  const lock = repo.lockStopOf(projectId);
  const stop = AbortSignal.any([lock, o.stop]);
  const given = o.legalBasis;
  let page: FetchedPage | undefined;
  try {
    stop.throwIfAborted();
    if (!isWebAddress(url)) throw new PageFetchEnded("no-answer");
    checkPageAddress(url);
    // Never pass a preflight default to the store as a supplied basis.
    await preflightPastedPage(repo, projectId, url, given);
    stop.throwIfAborted();
    page = await o.fetch(stop);
    stop.throwIfAborted();
    checkPageAddress(page.finalUrl);
    await checkCaptureAllowed(repo, projectId, [url], ["page_fetch"]);
    stop.throwIfAborted();
    const fetched = page;
    return await chargingHtml((charge) => storePage(repo, projectId, url, fetched, given, stop, lock, charge));
  } catch (error) {
    lock.throwIfAborted();
    if (o.stop.aborted) throw new PageFetchEnded("stopped");
    throw error;
  } finally {
    page?.png?.fill(0);
    page?.pdf?.fill(0);
  }
}

async function storePage(
  repo: Repo, projectId: string, url: string, page: FetchedPage,
  given: string | undefined, stop: AbortSignal, lock: AbortSignal, charge: HtmlCharge,
): Promise<PastedPageResult> {
  let html: string | BoundedHtml | undefined;
  let refused = false;
  if (page.html) {
    try {
      html = await cleanHtml(page.html, charge.consumer, stop);
    } catch (error) {
      if (!(error instanceof HtmlSnapshotRefusedError)) throw error;
      // The extension's refusal sentences assume a screenshot survived. Here only the actual parts can say that.
      refused = true;
    }
  }
  stop.throwIfAborted();
  if (!page.png?.length && !page.pdf?.length && !html) throw new NoPagePartsError();

  const at = repoClock(repo)().toISOString();
  const declared = html ? pageDeclared(html, at, "page_fetch") : undefined;
  const requestedUrl = cleanAddress(url);
  const finalUrl = cleanAddress(page.finalUrl);
  const shown = new URL(finalUrl);
  const title = declared?.title || cutUnits(cleanPageMetadata(clean(page.title)) || shown.hostname + shown.pathname, 500);
  const text = (value: string) => ({ variants: [{ lang: "und", kind: "original" as const, value }] });
  const draft: SourceDraft = {
    projectIds: [projectId], type: "webpage", title: text(title), creators: declared?.creators ?? [],
    ...(declared?.issued ? { issued: declared.issued } : {}),
    ...(declared?.site ? { container: text(declared.site) } : {}),
    identifiers: { url: finalUrl, platform: "other" }, caseAttributes: {}, availability: { status: "available" },
    collectionIds: [], tagIds: [], participantIds: [],
  };

  const key = projectDataKey(repo, projectId);
  const name = `capture-${randomUUID()}`;
  const root = repoLibrary(repo).root;
  const work = join(root, ".tmp", name);
  const files: SourceInputFile[] = [];
  const parts: PastedPageResult["parts"] = [];
  const put = async (part: typeof parts[number], data: Buffer | string | BoundedHtml, kind: string, ext: string, mime: string, label: string) => {
    stop.throwIfAborted();
    const path = join(work, `page.${ext}`);
    await writeCaptureFile(projectId, key, path, data, () => stop.throwIfAborted());
    files.push({
      path, kind, ext, mime, role: "original", handling: "copy", [pageLabel]: `${label} ${eventDay(at)}`,
      ...(key ? { encrypted: true } : {}),
    });
    parts.push(part);
  };
  activeTemp.add(name);
  try {
    await makeInside(root, work, 0o700);
    if (page.png?.length) await put("picture", page.png, "screenshot", "png", "image/png", "page screenshot");
    if (page.pdf?.length) await put("pdf", page.pdf, "page-pdf", "pdf", "application/pdf", "page PDF");
    if (html) await put("html", html, "html-snapshot", "html", "text/html", "page snapshot");
    stop.throwIfAborted();

    const { status, redirects, notes } = page;
    const sf = await repo.createSource(projectId, draft, files, {
      provenance: {
        captureMethod: "page_fetch", capturedAt: at, originalUrl: requestedUrl, access: "public",
        tool: { name: "chrome-headless-shell", version: page.browserVersion },
        fileHashes: {}, legal: { status: "unknown", ...(given ? { basis: given } : {}) }, identifiable: true,
        platformSnapshot: {
          kind: "page-fetch", requestedUrl, finalUrl, status, redirects, driver: "playwright-core 1.65.1", viewport: "1280x800", notes,
        },
      },
      fieldEvidence: declared?.evidence ?? [],
      [browserCaptureDefaults]: { stop },
    });

    // Both audit entries are durable. A late Stop or failed follow-up must not report that nothing was stored.
    const sourceId = sf.source.id;
    if (!lock.aborted) {
      await repo.recheckSource(projectId, sourceId).catch(() => {});
      if (html && !lock.aborted) charge.until(startCaptureText(repo, projectId, sourceId, html, lock, { created: sf }));
    }
    return { sourceId, parts, status, notes, ...(refused ? { htmlNote: "refused" as const } : {}) };
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
    activeTemp.delete(name);
  }
}
