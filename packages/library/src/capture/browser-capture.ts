/**
 * Browser capture (spec 5.1; Task 30 route `POST /capture/browser`, consumed by the Task 31
 * extension): the page as the researcher sees it — a full-page screenshot (PNG) and the HTML
 * snapshot (scripts removed by the extension) — stored as originals with provenance
 * `browser_capture`, and what the extension read from the page stored as `page-dom` field evidence.
 *
 * With `alsoDownload`, the link is first captured with the downloader (link capture, Task 17); the
 * screenshot and HTML are then added to that same source (their capture method evaluated and
 * audited) and the `page-dom` evidence joins its `platform-json` evidence, so the recheck compares
 * the two (disagreements become `conflict`). If the download fails, the page is still stored as its
 * own browser-captured source and the download's outcome is reported.
 *
 * Everything goes through the governed repository; the inputs are written only to a private work
 * folder under the library's `.tmp/` (0700, swept if the process dies), sealed with the project's key
 * in an encrypted project (FR-821).
 *
 * SECURITY (R101, binding for Tasks 33/34): a stored HTML snapshot is only ever rendered in a
 * sandboxed iframe (no allow-scripts, no allow-same-origin, CSP script-src 'none', separate origin
 * or blob), never in the app's webview. See cleanHtml.
 */
import { createHash, randomUUID } from "node:crypto";
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import { type Asset, Creator, EdtfLite, MultiText, cleanAddress, eventDay, recheckSourceFile, type FieldEvidence, type Provenance, type SourceDraft, type SourceFile } from "@ao/core";
import { captureBasis } from "@ao/core/blank";
import { WEB_PAGE_BASIS_CAPTURE_NOTE } from "@ao/shared";
import { HelperBudget } from "../citation/sandbox-input.js";
import { extractHtmlString, MAX_METADATA_SCAN } from "../extract/html.js";
import type { BoundedHtml, BoundedStripFrame } from "../helper-frames.mjs";
import { closingSignal, isClosed } from "../library.js";
import { InvalidInputError, LibraryClosedError, ProjectLockedError, isLockedRefusal } from "../repo/errors.js";
import { encryptBytes, makeInside } from "../repo/io.js";
import { addCapturedOriginal, projectDataKey, repoClock, repoLibrary, updateSourceRechecked, type Repo } from "../repo/repo.js";
import { browserCaptureDefaults } from "../repo/sources.js";
import { activeTemp } from "../tmp-registry.js";
import type { DerivedTextInput } from "../repo/assets.js";
import { PAGE_TEXT_KIND, PAGE_TEXT_MAX_HTML_CHARS, type PageText, pageTextJob, pageTextNeeded, pageTextOf } from "./page-text.js";
import { captureChunks, sealCaptureChunks, wholeHtml } from "./capture-file.js";
import { cleanPageMetadata } from "./page-capture-metadata.js";
import { instagramPermalink, socialAddress, socialIdentity } from "./page-parent.js";
import { classifyUrl } from "./platforms.js";
import { stripSnapshot } from "./snapshot.js";
import { StripPool, StripPoolError, TIMEOUT_MS } from "./strip-pool.js";
import type { CaptureOutcome, LinkCapture } from "./link-capture.js";

export const BROWSER_CAPTURE_LIMITS = {
  /** Decoded screenshot bytes. */
  screenshotBytes: 25 * 1024 * 1024,
  /** HTML snapshot characters (R101 N2). */
  htmlChars: 5 * 1024 * 1024,
  /** Each extracted text field. */
  fieldChars: 20_000,
} as const;

export interface ExtractedPage {
  platform?: string;
  kind?: string;
  canonicalUrl?: string;
  postId?: string;
  handle?: string;
  displayName?: string;
  caption?: string;
  postedAt?: string;
  counts?: { likes?: number; comments?: number; views?: number; shares?: number };
  mediaUrls?: string[];
}

export interface BrowserCaptureInput {
  url: string;
  extracted?: ExtractedPage;
  /** The full-page screenshot, PNG, base64. */
  screenshotPng?: string;
  /** The page's HTML snapshot. */
  html?: string;
  /** The page moved inside itself since it was loaded: its head may speak of the page before (FR-1082). */
  movedInside?: boolean;
  legalBasis?: string;
}

export interface BrowserCaptureResult {
  sourceId: string;
  /** Only when this new page borrowed the social-media basis. */
  legalNote?: string;
  /** Why the page's HTML was not stored (its screenshot was), if so. */
  htmlNote?: string;
  /** "created": a browser-captured source; "merged": added to the source the downloader made. */
  status: "created" | "merged";
  /** The downloader's outcome, when `alsoDownload` was asked for. */
  download?: CaptureOutcome;
}

/** The numbers of a post the extension may read, each only where the page gives the whole number (never "12.4K"). */
const COUNTS = ["likes", "comments", "views", "shares"] as const;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const text = (v: unknown, max: number = BROWSER_CAPTURE_LIMITS.fieldChars): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;

/** Validates the request; TypeError with a plain message when something is wrong. */
function validate(input: BrowserCaptureInput): { url: URL; permalink: string | undefined; png?: Buffer; html?: string; moved: boolean; ex: ExtractedPage } {
  let url: URL;
  let permalink: string | undefined;
  try {
    const raw = String(input.url);
    permalink = instagramPermalink(raw);
    url = new URL(raw);
  } catch {
    throw new InvalidInputError("url must be a web address");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new InvalidInputError("url must be an http(s) address");
  let png: Buffer | undefined;
  if (input.screenshotPng !== undefined) {
    if (typeof input.screenshotPng !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(input.screenshotPng)) throw new InvalidInputError("screenshotPng must be base64");
    png = Buffer.from(input.screenshotPng, "base64");
    if (png.length > BROWSER_CAPTURE_LIMITS.screenshotBytes) throw new InvalidInputError("the screenshot is too large");
    if (!png.subarray(0, 8).equals(PNG_MAGIC)) throw new InvalidInputError("the screenshot must be a PNG image");
  }
  if (input.html !== undefined && (typeof input.html !== "string" || input.html.length > BROWSER_CAPTURE_LIMITS.htmlChars)) throw new InvalidInputError("html must be text of at most 5 MB");
  if (!png && !input.html) throw new InvalidInputError("a screenshot or the page's HTML is needed");
  // What the extension read goes through the same stripping as a platform snapshot (R41/R42, R99 I8).
  const e = stripSnapshot((input.extracted ?? {}) as Record<string, unknown>);
  const ex: ExtractedPage = {};
  for (const k of ["platform", "kind", "canonicalUrl", "postId", "handle", "displayName", "caption", "postedAt"] as const) {
    const v = text(e[k]);
    if (v) ex[k] = v;
  }
  const counts = e.counts && typeof e.counts === "object" ? (e.counts as Record<string, unknown>) : {};
  for (const k of COUNTS) {
    const n = counts[k];
    if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0) (ex.counts ??= {})[k] = n;
  }
  return { url, permalink, ...(png ? { png } : {}), ...(input.html ? { html: input.html } : {}), moved: input.movedInside === true, ex };
}

const DAY = /^(\d{4}-\d{2}-\d{2})/;
const MOMENT = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?) ?(?:Z|([+-]\d{2}):?(\d{2}))$/;

/**
 * The UTC day of a page's date that has a time and a zone (FR-1085), as the video tool gives the same post's; undefined
 * for a date without them, which stays as the page wrote it, for one that is no moment (2019-02-30), and for one whose UTC
 * day lies outside the four-digit years (9999-12-31T23:59:59-05:00), which the source model would refuse.
 */
function utcDay(v: string): string | undefined {
  const m = MOMENT.exec(v.trim());
  if (!m || !EdtfLite.safeParse(m[1]).success) return undefined;
  const at = Date.parse(`${m[1]}T${m[2]}${m[3] ? `${m[3]}:${m[4]}` : "Z"}`);
  return Number.isNaN(at) ? undefined : DAY.exec(new Date(at).toISOString())?.[1];
}

/**
 * The day of the extension's `postedAt`, read from the page, so a stranger's value too (Ruling R879): kept only if the
 * source model's own date check accepts it (2019-02-30 is no day), else as if the extension gave no date. One rule for
 * the created path's draft and for the evidence of both paths.
 */
function extensionDay(ex: ExtractedPage): string | undefined {
  const day = ex.postedAt ? DAY.exec(ex.postedAt)?.[1] : undefined;
  return day && EdtfLite.safeParse(day).success ? (utcDay(ex.postedAt!) ?? day) : undefined;
}

/** The account the extension read: its handle and shown name, or the shown name alone where the page gives no handle (FR-1083). */
function extensionAuthor(ex: ExtractedPage): Creator[] | undefined {
  if (ex.handle) return [{ handle: ex.handle, ...(ex.displayName ? { literal: ex.displayName } : {}), role: "author" }];
  return ex.displayName ? [{ literal: ex.displayName, role: "author" }] : undefined;
}

/**
 * The numbers as the page showed them, each with the (UTC) day it was read (FR-1085): kept in the page's own record beside
 * its provenance, since a like or a view belongs to a day. The addresses of the page's media are not kept: they end after
 * some hours.
 */
function pageCounts(ex: ExtractedPage, at: string): Record<string, { value: number; on: string }> | undefined {
  const all = Object.entries(ex.counts ?? {});
  return all.length ? Object.fromEntries(all.map(([k, value]) => [k, { value, on: at.slice(0, 10) }])) : undefined;
}

/** The page's data as `page-dom` field evidence (only what the extension read; nothing guessed). */
function pageEvidence(ex: ExtractedPage, at: string): FieldEvidence[] {
  const src = { kind: "page-dom" as const, provider: "browser-extension" };
  const out: FieldEvidence[] = [];
  if (ex.caption) out.push({ field: "/title", value: ex.caption.split("\n")[0]!.slice(0, 500), source: src, quote: ex.caption.slice(0, 2000), at });
  const author = extensionAuthor(ex);
  if (author) out.push({ field: "/creators", value: author, source: src, at });
  const day = extensionDay(ex);
  if (day) out.push({ field: "/issued", value: day, source: src, at });
  return out;
}

/** The mark a source keeps when its page had moved inside itself: a later reading of its HTML leaves the same details out. */
export const movedInsideOf = (p: Provenance): boolean =>
  !!p.platformSnapshot && typeof p.platformSnapshot === "object" && "movedInside" in p.platformSnapshot && p.platformSnapshot.movedInside === true;

/** The source of the details a saved page declares itself (stage 2, Task 3): `page-dom` evidence, told apart from the extension's. */
export const PAGE_DECLARED = { kind: "page-dom", provider: "page-declared" } as const;
/** A declared value's quote (the meta value as found), and a declared title and site (R875): at most this many UTF-16 units. */
const DECLARED_QUOTE_CHARS = 500;
const DECLARED_TEXT_CHARS = 500;

/** At most `max` UTF-16 units, never ending in half a surrogate pair. */
export function cutUnits(s: string, max: number): string {
  const t = s.slice(0, max);
  return s.length > max && /[\uD800-\uDBFF]$/u.test(t) ? t.slice(0, -1) : t;
}

interface PageDeclared {
  title?: string;
  creators?: Creator[];
  issued?: string;
  site?: string;
  evidence: FieldEvidence[];
}

/**
 * Stage 2, Task 3 (Ruling R862): the title, authors, date and site the page declares, read from its STRIPPED HTML by the
 * one HTML reader (`extractHtmlString`: the same cleaning and limits as an imported HTML file's; no text is made here,
 * R847), each also as `PAGE_DECLARED` evidence whose quote is the value as found, cut at DECLARED_QUOTE_CHARS. A page's
 * values are a stranger's text: kept as text, never logged. `moved`: the page moved inside itself since it was loaded
 * (FR-1082), so of the title, the authors and the date only the title of its window is taken.
 */
export function pageDeclared(strippedHtml: string | BoundedHtml, at: string, method?: Provenance["captureMethod"], moved = false): PageDeclared {
  // Without its body text the reader looks no further than this prefix.
  const html = typeof strippedHtml === "string" ? strippedHtml : strippedHtml.slice(0, Math.min(strippedHtml.length, MAX_METADATA_SCAN));
  const x = extractHtmlString(html, "page.html", { text: false, movedInside: moved, cleanMetadata: method === "page_fetch" ? cleanPageMetadata : undefined });
  const q = x.declared ?? {};
  // Ruling R877 (C1): a declared value never makes the capture fail. Each value is kept only if the source model's own
  // check of its field accepts it, as the import does (`import/resolve.ts`, EdtfLite); one it refuses is dropped with its
  // evidence. Of the model's checks only the date's can refuse a value the reader gives (`names.ts` `ymd` takes any day
  // 1 to 31 of any month: 2019-02-30); title and site are free strings (MultiText) and creators free-string Creators,
  // checked all the same so that a later tightening of the model drops a value instead of refusing the page.
  const title = x.title ? cutUnits(x.title, DECLARED_TEXT_CHARS) : undefined;
  const site = x.site ? cutUnits(x.site, DECLARED_TEXT_CHARS) : undefined;
  const text = (v: string | undefined) => (v && MultiText.safeParse({ variants: [{ lang: "und", kind: "original", value: v }] }).success ? v : undefined);
  const keptTitle = text(title);
  const keptSite = text(site);
  const creators = x.creators?.length && Creator.array().safeParse(x.creators).success ? x.creators : undefined;
  // The same rule as for the extension's own reading of that date (`extensionDay`), or the two would contradict each other.
  const day = (q.issued && utcDay(q.issued)) || x.issued;
  const issued = day && EdtfLite.safeParse(day).success ? day : undefined;
  const evidence: FieldEvidence[] = [];
  const add = (field: string, value: unknown, quote: string) => evidence.push({ field, value, source: { ...PAGE_DECLARED }, quote: cutUnits(quote, DECLARED_QUOTE_CHARS), at });
  if (keptTitle && q.title) add("/title", keptTitle, q.title);
  if (creators && q.creators) add("/creators", creators, q.creators.join("; "));
  if (issued && q.issued) add("/issued", issued, q.issued);
  if (keptSite && q.site) add("/container", keptSite, q.site);
  return {
    ...(keptTitle ? { title: keptTitle } : {}),
    ...(creators ? { creators } : {}),
    ...(issued ? { issued } : {}),
    ...(keptSite ? { site: keptSite } : {}),
    evidence,
  };
}

/** FR-821: both browser capture paths seal each original before its first write. */
export async function writeCaptureFile(projectId: string, key: ReturnType<typeof projectDataKey>, path: string, data: Buffer | string | BoundedHtml, beforeWrite?: () => void) {
  let bytes = captureChunks(data);
  if (key) {
    try {
      bytes = typeof bytes === "string" || Buffer.isBuffer(bytes) ? await encryptBytes(key.key, key.keyId, bytes) : await sealCaptureChunks(key.key, key.keyId, bytes);
    } catch (err) {
      // A lock landing now wipes the key: answered as for a locked project, as link capture does (FR-700).
      throw isLockedRefusal(err) ? new ProjectLockedError(projectId) : err;
    }
  }
  beforeWrite?.(); // Sealing may have outlived the session.
  await fsp.writeFile(path, bytes, { mode: 0o600 });
}

/** Stores the page; with `linkCapture`, the downloader runs first and the page joins its source. */
export async function captureBrowserPage(
  repo: Repo,
  projectId: string,
  input: BrowserCaptureInput,
  opts: { linkCapture?: LinkCapture } = {},
): Promise<BrowserCaptureResult> {
  const v = validate(input);
  const stop = repo.lockStopOf(projectId);
  const lib = repoLibrary(repo);
  const closing = closingSignal(lib);
  // R546: the repository guards entry to each storage turn. Guard the work outside those turns too.
  const check = () => {
    stop.throwIfAborted();
    if (isClosed(lib) || closing?.aborted) throw new LibraryClosedError();
  };
  check();
  const given = captureBasis(input.legalBasis);
  // Check the exact text both paths receive. A cut may remove the only visible character.
  const basis = given ? captureBasis(cutUnits(given, 2000)) : undefined;
  try {
    return await chargingHtml((charge) => storeBrowserPage(repo, projectId, v, basis, opts.linkCapture, stop, closing, check, charge));
  } finally {
    // Check after cleanup too. Even if the session also closed, a lock followed by an unlock still wins.
    check();
  }
}

async function storeBrowserPage(
  repo: Repo,
  projectId: string,
  v: ReturnType<typeof validate>,
  legalBasis: string | undefined,
  linkCapture: LinkCapture | undefined,
  stop: AbortSignal,
  closing: AbortSignal | undefined,
  check: () => void,
  charge: HtmlCharge,
): Promise<BrowserCaptureResult> {
  const { url, png, ex } = v;
  const c = classifyUrl(url.href);
  // A DNS root dot does not change the browser's platform. Keep the original cleaned
  // address for provenance, and leave the downloader's input and eligibility alone.
  if (url.hostname.endsWith(".")) {
    const normalized = new URL(url.href);
    normalized.hostname = url.hostname.slice(0, -1);
    c.platform = classifyUrl(normalized.href).platform;
  }
  // Extension identity can veto generic extraction, never authorize a post or
  // change the platform used for governance. Persist only the veto for backfill.
  const conflict = c.platform === "other" && (!!ex.postId || socialAddress(ex.canonicalUrl) ||
    /^(instagram|tiktok|youtube)$/i.test(ex.platform ?? "") || /^(post|reel|carousel|story-highlight)$/i.test(ex.kind ?? ""));
  let html: string | BoundedHtml | undefined;
  let htmlNote: string | undefined;
  if (v.html !== undefined) {
    try {
      html = await cleanHtml(v.html, charge.consumer, closing ? AbortSignal.any([stop, closing]) : stop);
    } catch (err) {
      // The HTML is refused; the screenshot (if any) is still the page as seen (R104).
      if (!(err instanceof HtmlSnapshotRefusedError) || !png) throw err;
      htmlNote = err.message;
    }
  }
  // FR-821 (R30, R50): in an encrypted project the page's files wait in the work folder sealed with the project's key, in
  // its one file format, as link capture's do; the store takes them as already sealed. A locked project throws
  // ProjectLockedError here, before anything is written.
  check();
  const key = projectDataKey(repo, projectId);
  const root = repoLibrary(repo).root;
  const name = `capture-${randomUUID()}`;
  const work = join(root, ".tmp", name);
  activeTemp.add(name);
  try {
    await makeInside(root, work, 0o700);
    check();
    const files: Array<{ path: string; kind: string; ext: string; mime: string; label: string }> = [];
    if (png) {
      const p = join(work, "screenshot.png");
      await writeCaptureFile(projectId, key, p, png, check);
      check();
      files.push({ path: p, kind: "screenshot", ext: "png", mime: "image/png", label: "page screenshot" });
    }
    if (html) {
      const p = join(work, "page.html");
      await writeCaptureFile(projectId, key, p, html, check);
      check();
      files.push({ path: p, kind: "html-snapshot", ext: "html", mime: "text/html", label: "page snapshot" });
    }
    const at = repoClock(repo)().toISOString(); // the repository's clock, one reading for what is stored and labelled (FR-807)
    const evidence = pageEvidence(ex, at);
    const social = c.platform !== "other";
    // Stage 2, Task 3 (R862): a web page's own declared details, used only where its source is created (a merge below
    // changes none of the existing source's fields). A social post keeps what the extension read.
    const declared = html && !social ? pageDeclared(html, at, undefined, v.moved) : undefined;
    // FR-928: the staged HTML is now needed only for its text. Where it can have none (Guard A, or not a page or post
    // that gets text, `pageTextApplies`), let it and its charge go: the download below can last minutes.
    if (html && (html.length > PAGE_TEXT_MAX_HTML_CHARS || conflict || (social && c.platform !== "instagram"))) {
      html = undefined;
      charge.consumer.release();
    }

    let download: CaptureOutcome | undefined;
    if (linkCapture) {
      download = await linkCapture.captureUrl(projectId, url.href, { transcribe: "project-default", ...(legalBasis ? { legalBasis } : {}) });
      check();
      if (download.sourceId && download.status !== "failed") {
        const sourceId = download.sourceId;
        let attached: Asset | undefined;
        for (const f of files) {
          const asset = await addCapturedOriginal(repo, projectId, sourceId, { fromPath: f.path, kind: f.kind, ext: f.ext, mime: f.mime, label: `${f.label} ${eventDay(at)}`, ...(key ? { fromEncrypted: true } : {}) }, "browser_capture", {
            platform: c.platform,
          });
          if (f.kind === "html-snapshot") attached = asset;
          check();
        }
        if (evidence.length) {
          await updateSourceRechecked(repo, projectId, sourceId, {}, {
            fieldEvidence: (cur) => [...cur.fieldEvidence, ...evidence],
            verification: (next) => recheckSourceFile(next, {}).verification,
          });
          check();
        }
        // Later attachments have no standalone provenance hash. Never authorize post text from them.
        if (html && attached && c.platform === "other" && !conflict) charge.until(startCaptureText(repo, projectId, sourceId, html, stop, { attached }));
        return { sourceId, status: "merged", download, ...(htmlNote ? { htmlNote } : {}) };
      }
    }

    // A source of its own, captured in the browser.
    // The title (and so the folder name) from the CLEANED address: a `;jsessionid=…` in the path never reaches it (R391 a).
    const shown = URL.canParse(c.canonicalUrl) ? new URL(c.canonicalUrl) : undefined;
    const title =
      declared?.title || ex.caption?.split("\n")[0]?.slice(0, 500) || (c.postId ? `${c.platform} post ${c.postId}` : shown ? shown.hostname + shown.pathname : url.hostname);
    const day = extensionDay(ex) ?? declared?.issued;
    const draft: SourceDraft = {
      projectIds: [projectId],
      type: social ? "social-post" : "webpage",
      title: { variants: [{ lang: "und", kind: "original", value: title }] },
      creators: extensionAuthor(ex) ?? declared?.creators ?? [],
      ...(day ? { issued: day } : {}),
      ...(declared?.site ? { container: { variants: [{ lang: "und", kind: "original" as const, value: declared.site }] } } : {}),
      // The platform from the URL ("other" for a web page), so a protocol's platform list applies (R99 I8).
      identifiers: { url: c.canonicalUrl || cleanAddress(url.href), platform: c.platform, ...(c.postId ? { platformPostId: c.postId } : {}) },
      caseAttributes: {},
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    };
    const counts = pageCounts(ex, at);
    const snapshot = {
      ...(conflict ? { genericPageText: false } : {}),
      // Classification can erase a suffix such as /liked_by/. Retain the refusal, never the raw address.
      ...(c.platform === "instagram" && c.kind === "post" && v.permalink !== c.postId ? { instagramPermalink: false } : {}),
      ...(v.moved && !social ? { movedInside: true } : {}),
      ...(counts ? { pageCounts: counts } : {}),
    };
    const provenance: Provenance = {
      captureMethod: "browser_capture",
      capturedAt: at,
      // Never the address as given (R391 f).
      originalUrl: c.canonicalUrl || cleanAddress(url.href),
      ...(Object.keys(snapshot).length ? { platformSnapshot: snapshot } : {}),
      tool: { name: "ao-browser-extension", version: "1" },
      fileHashes: {},
      legal: { status: "unknown", ...(legalBasis ? { basis: legalBasis } : {}) },
      identifiable: true, // resolved with the basis from the effective rules in the store's turn
      access: "signed-in-session",
    };
    const browser: { stop: AbortSignal; borrowed?: boolean } = { stop };
    const sf: SourceFile = await repo.createSource(
      projectId,
      draft,
      files.map((f) => ({ path: f.path, role: "original" as const, handling: "copy" as const, kind: f.kind, ext: f.ext, mime: f.mime, ...(key ? { encrypted: true } : {}) })),
      { provenance, fieldEvidence: declared ? [...evidence, ...declared.evidence] : evidence, [browserCaptureDefaults]: browser },
    );
    check();
    await repo.recheckSource(projectId, sf.source.id);
    check();
    if (html) charge.until(startCaptureText(repo, projectId, sf.source.id, html, stop, { created: sf }));
    return { sourceId: sf.source.id, status: "created", ...(download ? { download } : {}), ...(htmlNote ? { htmlNote } : {}), ...(browser.borrowed ? { legalNote: WEB_PAGE_BASIS_CAPTURE_NOTE } : {}) };
  } finally {
    await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
    activeTemp.delete(name);
  }
}

/**
 * Stage 2, Task 2: the page's text from its STRIPPED HTML (`pageTextOf`), as a derived asset of its html-snapshot
 * original, in a second governed change after the source exists (`addDerivedText`, triggeredBy "capture"). Only for the
 * sources `pageTextNeeded` names (Open point A).
 *
 * Ruling R847 (1, 3): started here and made AFTER the capture's answer, as a page-text job of the open library
 * (`pageTextJob`; `pageTextIdle` waits for it): nothing is added to the answer. The job carries the library's close and,
 * for an encrypted project, the project's lock stop (`lockStopOf`): at either its worker ends at once and nothing is
 * stored (`addDerivedText` refuses a locked project or a closed library as the second guard). Whatever goes wrong, the
 * source stays without its text and the later press finds it by `pageTextNeeded`. Nothing of the page or of an error is
 * logged. `created` (the source as just created) lets the job take its place in the queue at once.
 * The promise covers this job through any derived write. Capture answers without awaiting it.
 *
 * FR-928: bounded HTML longer than PAGE_TEXT_MAX_HTML_CHARS starts no job. Guard A (`runExtraction`) gives neither a web
 * page nor a post any text above that length, so a job could store nothing and would only keep the body. Shorter HTML is
 * made a string here, as its worker needs one; the job never holds the bounded value.
 */
export function startCaptureText(
  repo: Repo, projectId: string, sourceId: string, strippedHtml: string | BoundedHtml, stop: AbortSignal,
  origin: { created: SourceFile } | { attached: Asset },
): Promise<void> {
  if (typeof strippedHtml !== "string") {
    if (strippedHtml.length > PAGE_TEXT_MAX_HTML_CHARS) return Promise.resolve();
    return startCaptureText(repo, projectId, sourceId, wholeHtml(strippedHtml), stop, origin);
  }
  return pageTextJob(repo, stop, async (signal) => {
    const sf = "created" in origin ? origin.created : await repo.getSource(projectId, sourceId);
    const parent = pageTextNeeded(sf);
    if (!parent) return;
    if (sf.source.type === "social-post") {
      const social = socialIdentity(sf);
      if ("created" in origin && social && createHash("sha256").update(strippedHtml).digest("hex") === parent.sha256) {
        const { deriveSavedPage } = await import("./page-text-backfill.js");
        await deriveSavedPage(repo, projectId, sourceId, signal, { parent, social });
      }
      return;
    }
    // Never lend the newly attached HTML to an older snapshot missing its own child.
    if ("attached" in origin && (parent.id !== origin.attached.id || parent.sha256 !== origin.attached.sha256 ||
        parent.path !== origin.attached.path || createHash("sha256").update(strippedHtml).digest("hex") !== parent.sha256)) return;
    const made = await pageTextOf(strippedHtml, signal);
    if (!made || signal.aborted) return;
    await repo.addDerivedText(projectId, sourceId, pageTextInput(parent, made, repoClock(repo)().toISOString(), "capture"), signal);
  });
}

/** A capture and a later press produce the same local derivation, distinguished by who asked. */
export function pageTextInput(parent: Asset, made: PageText, at: string, triggeredBy: "capture" | "researcher"): DerivedTextInput {
  return {
    text: made.text,
    kind: PAGE_TEXT_KIND,
    tool: made.method === "social-post" ? PAGE_TEXT_KIND : made.method,
    derivation: { parents: [parent.id], operation: "page-text", provider: "ao-library", ranAt: "local", params: { method: made.method }, at, triggeredBy },
  };
}

// ------------------------------------------------------------------------------------------
// HTML snapshot stripping (R41/R42 applied to markup; R101 N1/N2, R102 N4)

/** The time budget of one snapshot, from the moment it has a place (R107): the pool's own number, 20 s (FR-985). */
export const HTML_STRIP_TIMEOUT_MS = TIMEOUT_MS;
/**
 * The heap cap of the cleaner's worker, in its own process (FR-928). The service's `--max-old-space-size` does not reach
 * it, so the cap is the same in the desktop app and in a source checkout. A strip that grows without end, or asks for
 * more in one piece than V8 can give, ends only that process.
 */
const HTML_STRIP_HEAP_MB = 512;
export { PLACES as HTML_STRIP_MAX_WORKERS, RETRY_MS as HTML_STRIP_RETRY_AFTER_TIMEOUT_MS, WAITING as HTML_STRIP_MAX_WAITING } from "./strip-pool.js";
/** Test seam: the limits in force (HTML_STRIP_TIMEOUT_MS, HTML_STRIP_HEAP_MB). */
export const htmlStripTuning = { timeoutMs: HTML_STRIP_TIMEOUT_MS, heapMb: HTML_STRIP_HEAP_MB };

/** The page's HTML was not stored (too large or deep, or markup that does not settle); the screenshot still is. */
export class HtmlSnapshotRefusedError extends InvalidInputError {
  override name = "HtmlSnapshotRefusedError";
}

/** Shared by every capture of the service. */
const pool = new StripPool(htmlStripTuning);

/**
 * Places in use (each until its process has gone), the most seen at once, processes alive, pages waiting, and processes
 * started so far (tests, diagnostics).
 */
export function htmlStripStats(): { active: number; alive: number; peak: number; queued: number; started: number } {
  return pool.stats();
}

const NOT_PROCESSED = "The page's HTML could not be processed, so only its screenshot was kept.";
const NOT_CLEANED: Record<StripPoolError["reason"], string> = {
  busy: "The service is busy, so the page's HTML was not kept; its screenshot was.",
  timeout: "The page's HTML could not be processed in time, so only its screenshot was kept.",
  recent: "The page's HTML ran out of time recently, so only its screenshot was kept.",
  failed: NOT_PROCESSED,
};
/** The reasons of the cleaner's own refusals (html-strip.mjs), which its process sends as these names (helper-host.mjs). */
const REFUSED = new Map([
  ["depth", "too deeply nested"],
  ["elements", "too many elements"],
  ["attributes", "too many attributes"],
  ["attribute-bytes", "too many attribute bytes"],
  ["unsettled", "its markup does not settle"],
]);

/** What a capture does with its cleaned HTML's charge: `consumer` holds it, `until` keeps it for a job after the answer. */
export interface HtmlCharge {
  consumer: HelperBudget;
  until(job: Promise<void>): void;
}

/**
 * FR-928: the cleaned HTML counts against the shared helper memory from the cleaner's reply until its last use has
 * ended: `capture` (sealing, staging, the page's declared details, the store) and the page text job it started, if any.
 * `capture` may release it sooner. The answer never waits for that job.
 */
export async function chargingHtml<T>(capture: (charge: HtmlCharge) => Promise<T>): Promise<T> {
  const consumer = new HelperBudget();
  let text: Promise<void> | undefined;
  try {
    return await capture({ consumer, until: (job) => { text = job; } });
  } finally {
    if (text) void text.then(() => consumer.release());
    else consumer.release();
  }
}

/**
 * The page's HTML as stored (html-strip.mjs: pre-scan limits, parse5 to a fixpoint, CSP meta first in its head), made in
 * a process of its own (StripPool, FR-928) so that neither a large or adversarial page nor one that runs out of memory
 * can block or end the service. At most HTML_STRIP_MAX_WORKERS run at once and HTML_STRIP_MAX_WAITING more wait, for a
 * place or for shared helper memory that other work holds; each has HTML_STRIP_TIMEOUT_MS from its start, and a page
 * that ran out of time is refused at once for HTML_STRIP_RETRY_AFTER_TIMEOUT_MS (R107). HtmlSnapshotRefusedError when
 * not kept; a cleaner missing from the installation is reported as such.
 * `consumer` is charged for the result, which stays as bytes when it is long. When `stop` ends the capture while the
 * page waits or is being cleaned, this ends at once with its reason.
 *
 * Archived snapshots are only ever rendered in a sandboxed iframe — no allow-scripts, no
 * allow-same-origin, CSP `script-src 'none'`, served from a separate origin or a blob — never in
 * the app's webview (R101, binding for Tasks 33/34). This stripping is defence in depth.
 */
export async function cleanHtml(html: string, consumer: HelperBudget, stop?: AbortSignal): Promise<string | BoundedHtml> {
  let frame: BoundedStripFrame;
  try {
    frame = await pool.run(html, consumer, stop);
  } catch (err) {
    throw err instanceof StripPoolError ? new HtmlSnapshotRefusedError(NOT_CLEANED[err.reason]) : err;
  }
  if (frame.op === "html" && frame.body !== undefined) return frame.body;
  const reason = REFUSED.get(frame.op);
  throw new HtmlSnapshotRefusedError(reason ? `The page's HTML was not kept (${reason}); its screenshot was.` : NOT_PROCESSED);
}

/** `cleanHtml` as one string, however long, for tests and tools. The captures keep a long page as bytes. */
export function stripHtmlSnapshot(html: string): Promise<string> {
  return chargingHtml(async ({ consumer }) => {
    const cleaned = await cleanHtml(html, consumer);
    return typeof cleaned === "string" ? cleaned : wholeHtml(cleaned);
  });
}
