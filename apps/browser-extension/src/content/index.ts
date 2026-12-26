/**
 * The content script, injected only when the user clicks a capture button (scripting.executeScript,
 * on the tab the popup was opened on; no persistent content scripts). It installs one object in the
 * extension's isolated world that the background calls step by step:
 *  - collect(selectors): extracted fields + the HTML snapshot (scripts removed here; the service
 *    strips again, authoritatively);
 *  - the screenshot's page-side steps (measure, scroll, hide fixed bars, restore);
 *  - profile as I scroll: start / status / stop.
 */
import type { ExtractedPage } from "../types.js";
import { extractPage, movedInside } from "./extractors/index.js";
import { copyWithParts } from "./page-copy.js";
import { ProfileCollector, ProfileOverlay } from "./profile-scroll.js";
import { PageScroller, type PageMetrics, type ScrolledTo } from "./screenshot.js";
import { validateSelectors } from "./selectors-schema.js";

/** The service refuses HTML snapshots over 5 MB characters. */
export const MAX_HTML_CHARS = 5 * 1024 * 1024;

/** What a tab holds that shows a PDF, or a picture, a film or a sound by itself (FR-1087). */
const NO_WEB_PAGE = /^(?:application\/pdf$|(?:image|video|audio)\/)/i;

const URL_ATTRS = ["href", "src", "action", "formaction", "xlink:href", "poster", "data", "background"];

/**
 * document.documentElement.outerHTML of a copy without scripts, event handlers or javascript: URLs. The text of open
 * components and of frames of the same origin stands in it as ordinary elements (page-copy.ts).
 * The copy lives in an inert document (no browsing context): a copy made inside the live page would
 * start fetching its images, video and audio again (R112).
 */
export function snapshotHtml(doc: Document): string {
  const root = copyWithParts(doc);
  for (const el of Array.from(root.querySelectorAll("script, noscript"))) el.remove();
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const a of Array.from(el.attributes)) {
      const name = a.name.toLowerCase();
      if (name.startsWith("on")) el.removeAttribute(a.name);
      else if (URL_ATTRS.includes(name) && /^\s*(javascript|vbscript):/i.test(a.value)) el.removeAttribute(a.name);
    }
  }
  return `<!DOCTYPE html>\n${root.outerHTML}`;
}

/** The address this document was loaded with: the browser keeps it when the page moves inside its site. */
function loadedAddress(win: Window): string | undefined {
  const name = win.performance?.getEntriesByType?.("navigation")[0]?.name;
  return name && URL.canParse(name) ? name : undefined;
}

/**
 * When no next step of a screenshot comes for so long, the page is put back without being asked: the extension's worker
 * was stopped or reloaded in the middle.
 */
export const SCREENSHOT_STEP_LONGEST_MS = 30_000;

export interface Collected {
  url: string;
  extracted: ExtractedPage;
  /** Only when it did: the page moved inside itself since it was loaded, so the head of `html` may be the page before's. */
  movedInside?: true;
  html?: string;
  htmlNote?: string;
}

export interface ProfileState {
  active: boolean;
  count: number;
  /** The page left the profile it started on: nothing more is noted (Finish or Cancel). */
  left?: boolean;
}

export interface ContentApi {
  collect(selectors: unknown): Collected;
  screenshotStart(): PageMetrics;
  screenshotScroll(y: number): Promise<ScrolledTo>;
  screenshotHideFixed(): void;
  screenshotRestore(): void;
  profileStart(selectors: unknown): ProfileState;
  profileStatus(): ProfileState;
  profileStop(): string[];
}

export interface PageMessenger {
  finish(urls: string[]): Promise<{ ok: boolean; message: string } | undefined>;
  cancel(): void;
}

export function createContentApi(win: Window, messenger: PageMessenger): ContentApi {
  let scroller: PageScroller | undefined;
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  let profile: { collector: ProfileCollector; overlay: ProfileOverlay } | undefined;

  const endProfile = (): string[] => {
    if (!profile) return [];
    const urls = profile.collector.stop();
    profile.overlay.remove();
    profile = undefined;
    return urls;
  };

  const endScreenshot = (): void => {
    clearTimeout(giveUp);
    scroller?.restore();
    scroller = undefined;
  };
  const stepTaken = (): void => {
    clearTimeout(giveUp);
    giveUp = setTimeout(endScreenshot, SCREENSHOT_STEP_LONGEST_MS);
  };

  return {
    collect(selectors) {
      // The background says of an error that begins so what it says of a page it may not read (errorText).
      if (NO_WEB_PAGE.test(win.document.contentType)) throw new Error("Cannot access a web page: this tab shows a file by itself.");
      const s = validateSelectors(selectors);
      const doc = win.document;
      const url = win.location.href;
      const loaded = loadedAddress(win);
      const read = { url, extracted: extractPage(doc, url, s, loaded), ...(movedInside(url, loaded) ? { movedInside: true as const } : {}) };
      const html = snapshotHtml(doc);
      return html.length <= MAX_HTML_CHARS ? { ...read, html } : { ...read, htmlNote: "The page's HTML is larger than 5 MB, so only the screenshot was kept." };
    },
    screenshotStart() {
      endScreenshot();
      scroller = new PageScroller(win);
      stepTaken();
      return scroller.metrics();
    },
    screenshotScroll(y) {
      if (!scroller) throw new Error("No screenshot in progress.");
      stepTaken();
      return scroller.scrollTo(y);
    },
    screenshotHideFixed() {
      scroller?.hideFixed();
    },
    screenshotRestore: endScreenshot,
    profileStart(selectors) {
      const s = validateSelectors(selectors);
      if (!profile) {
        const overlay = new ProfileOverlay(win.document, {
          finish: () => {
            const p = profile;
            if (!p) return;
            profile = undefined;
            const urls = p.collector.stop();
            p.overlay.done(`Sending ${urls.length} link${urls.length === 1 ? "" : "s"}…`);
            const close = (text: string) => {
              p.overlay.done(text);
              setTimeout(() => p.overlay.remove(), 8000);
            };
            messenger.finish(urls).then(
              (r) => close(r?.message ?? "Sent."),
              () => close("The extension could not be reached. Open it to try again."),
            );
          },
          cancel: () => {
            endProfile();
            messenger.cancel();
          },
        });
        const collector = new ProfileCollector(win.document, win, win.location.href, s, (n) => overlay.setCount(n, collector.full), {
          onLeave: (n) => overlay.warn(`This page is no longer the profile you started on, so nothing more is noted. ${n} link${n === 1 ? "" : "s"} noted: Finish sends them, Cancel drops them.`),
        });
        profile = { collector, overlay };
        collector.start();
      }
      return { active: true, count: profile.collector.count };
    },
    profileStatus() {
      return { active: !!profile, count: profile?.collector.count ?? 0, ...(profile?.collector.left ? { left: true } : {}) };
    },
    profileStop: endProfile,
  };
}

declare global {
  // eslint-disable-next-line no-var
  var __aoCapture: ContentApi | undefined;
}
