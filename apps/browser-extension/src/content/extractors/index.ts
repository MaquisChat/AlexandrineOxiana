/**
 * extractPage(doc, url): what the page shows, per platform. The page kind and post id come from the
 * address; every other field is read through selectors.json, and a field the selectors do not find
 * exactly is left out (never guessed).
 */
import defaultSelectors from "../selectors.json";
import type { ExtractedPage } from "../../types.js";
import { validateSelectors, type SelectorsConfig } from "../selectors-schema.js";
import { absoluteUrl, canonicalOn, readAll, readCommon } from "./engine.js";
import { extractGeneric } from "./generic.js";
import { instagram } from "./instagram.js";
import type { PageIdentity, PlatformExtractor } from "./platform.js";
import { tiktok } from "./tiktok.js";
import { youtube } from "./youtube.js";

export const PLATFORM_EXTRACTORS: readonly PlatformExtractor[] = [instagram, tiktok, youtube];

/** The service takes at most 500 links per capture request. */
export const MAX_POST_LINKS = 500;

let bundled: SelectorsConfig | undefined;
const bundledSelectors = (): SelectorsConfig => (bundled ??= validateSelectors(defaultSelectors));

export function platformFor(url: string): PlatformExtractor | undefined {
  const u = absoluteUrl(url, url);
  return u ? PLATFORM_EXTRACTORS.find((p) => p.hosts.includes(u.hostname)) : undefined;
}

/** `canonical` when it names the same page as the address (same kind, post id and account); else undefined. */
function sameItem(platform: PlatformExtractor, canonical: string | undefined, id: PageIdentity): string | undefined {
  const c = canonical ? platform.identify(new URL(canonical)) : undefined;
  if (!c || c.kind !== id.kind || c.postId !== id.postId) return undefined;
  if (id.postId === undefined && c.handle?.toLowerCase() !== id.handle?.toLowerCase()) return undefined;
  if (id.postId === undefined && id.handle === undefined && c.canonical !== id.canonical) return undefined;
  return canonical;
}

/** Words in an address that only say where the reader came from; pages take them out of it themselves. */
const TRACKING = /^(?:utm_[^=]*|fbclid|gclid|igsh|igshid|mc_cid|mc_eid)(?:=|$)/i;

/** What an address says about which page it is: without tracking words, a closing slash and the part after "#", unless the site holds its pages there ("#/…", "#!…"). */
function whichPage(address: string): string | undefined {
  const u = absoluteUrl(address, address);
  if (!u) return undefined;
  const query = u.search.slice(1).split("&").filter((p) => p && !TRACKING.test(p));
  const { hash } = new URL(address);
  return `${u.origin}${u.pathname.replace(/\/$/, "")}?${query.join("&")}${/^#[/!]\/?[^/]/.test(hash) ? hash : ""}`;
}

/**
 * Whether the page moved inside itself since it was loaded: its address is no longer that of the page it was loaded as.
 * Its head may then still speak of the page before. Not known → not moved.
 */
export function movedInside(url: string, loadedUrl: string | undefined): boolean {
  const now = whichPage(url);
  const first = loadedUrl ? whichPage(loadedUrl) : undefined;
  return !!now && !!first && now !== first;
}

/** `loadedUrl`: the address the browser loaded this document with; a page that moves inside its site keeps it (FR-1082). */
export function extractPage(doc: Document, url: string, selectors: SelectorsConfig = bundledSelectors(), loadedUrl?: string): ExtractedPage {
  const u = absoluteUrl(url, url);
  const platform = platformFor(url);
  const id = u && platform?.identify(u);
  if (!u || !platform) return extractGeneric(doc, url, selectors, movedInside(url, loadedUrl));
  if (!id) return { platform: platform.name, kind: "page", canonicalUrl: u.href, mediaUrls: [] };

  const page = selectors.platforms[platform.name].pages[id.kind];
  const canonical = sameItem(platform, canonicalOn(doc, url, page, platform.hosts), id);
  const first = loadedUrl ? absoluteUrl(loadedUrl, loadedUrl) : undefined;
  const loaded = canonical !== undefined || (first !== undefined && platform.hosts.includes(first.hostname) && sameItem(platform, first.href, id) !== undefined);
  const common = readCommon(doc, url, page, { ...(id.postId ? { postId: id.postId } : {}), ...(id.handle ? { handle: id.handle } : {}), loaded });
  const handle = common.handle ?? id.handle;
  return {
    platform: platform.name,
    kind: id.kind,
    canonicalUrl: canonical ?? id.canonical,
    ...(id.postId ? { postId: id.postId } : {}),
    ...(handle ? { handle } : {}),
    ...(common.displayName ? { displayName: common.displayName } : {}),
    ...(common.caption ? { caption: common.caption } : {}),
    ...(common.postedAt ? { postedAt: common.postedAt } : {}),
    ...(common.counts ? { counts: common.counts } : {}),
    mediaUrls: common.mediaUrls,
  };
}

/** Whether the link stands in a card that links to accounts of which none is the page's own (`Alternative.card`). */
function othersCard(platform: PlatformExtractor, link: Element, card: string, url: string, own: readonly PageIdentity[]): boolean {
  const accounts = Array.from(link.closest(card)?.querySelectorAll("a[href]") ?? []).flatMap((a) => {
    const to = absoluteUrl(a.getAttribute("href") ?? undefined, url);
    const id = to && platform.hosts.includes(to.hostname) ? platform.identify(to) : undefined;
    return id && id.postId === undefined ? [id] : [];
  });
  const isOwn = (a: PageIdentity) => own.some((o) => a.canonical === o.canonical || (a.handle !== undefined && a.handle.toLowerCase() === o.handle?.toLowerCase()));
  return accounts.length > 0 && !accounts.some(isOwn);
}

/** Links to posts currently in the page (profile pages), in page order, deduplicated, on the platform only. */
export function collectPostLinks(doc: ParentNode, url: string, selectors: SelectorsConfig = bundledSelectors(), seen: Set<string> = new Set()): string[] {
  const u = absoluteUrl(url, url);
  const platform = platformFor(url);
  const id = u && platform?.identify(u);
  if (!platform || !id) return [];
  const page = selectors.platforms[platform.name].pages[id.kind];
  const alts = page?.postLinks ?? [];
  // The page's canonical link may name the account in its other form (a channel's number beside its name).
  const canonical = canonicalOn(doc, url, page, platform.hosts);
  const named = canonical ? platform.identify(new URL(canonical)) : undefined;
  const own = named && named.kind === id.kind && (named.handle === undefined || id.handle === undefined) ? [id, named] : [id];
  const out: string[] = [];
  for (const alt of alts) {
    const { card } = alt;
    for (const href of readAll(doc, alt, card ? { skip: (el) => othersCard(platform, el, card, url, own) } : {})) {
      if (seen.size >= MAX_POST_LINKS) return out;
      const target = absoluteUrl(href, url);
      const link = target && platform.postLink(target);
      if (link && !seen.has(link)) {
        seen.add(link);
        out.push(link);
      }
    }
  }
  return out;
}
