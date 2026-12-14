import { classifyUrl, type Asset, type SourceFile } from "@ao/core";

export const PAGE_TEXT_KIND = "page-text";
type PageRecord = Pick<SourceFile, "source" | "assets">;

/** Validate before URL parsing or classification can turn a different route into a post. */
export function instagramPermalink(url: string | undefined): string | undefined {
  return url?.match(/^https:\/\/(?:www\.)?instagram\.com\/p\/([A-Za-z0-9_-]+)\/?$/)?.[1];
}

/** Old browser captures kept only the cleaned original address. The worker must independently
 * confirm both the page canonical and the one article's permalink in this exact snapshot. */
export function socialIdentity({ source }: PageRecord) {
  const { originalUrl, platformSnapshot, captureMethod } = source.provenance;
  if (captureMethod !== "browser_capture" || source.type !== "social-post") return;
  if (platformSnapshot && typeof platformSnapshot === "object" && "instagramPermalink" in platformSnapshot &&
      platformSnapshot.instagramPermalink === false) return;
  const postId = instagramPermalink(originalUrl);
  const ids = source.identifiers;
  if (postId && ids?.platform === "instagram" && ids.platformPostId === postId && instagramPermalink(ids.url) === postId) {
    return { postId, originalUrl, url: ids.url };
  }
}

export function socialAddress(url: string | undefined): boolean {
  if (!url || !URL.canParse(url, "https://example.invalid/")) return false;
  const address = new URL(url, "https://example.invalid/");
  address.hostname = address.hostname.replace(/\.$/, "");
  return classifyUrl(address.href).platform !== "other";
}

/** Retyping a post or clearing its editable identifiers cannot authorize whole-page extraction. */
export function pageTextApplies(sf: PageRecord): boolean {
  const { type, provenance, identifiers } = sf.source;
  if (type === "social-post") return !!socialIdentity(sf);
  const snapshot = provenance.platformSnapshot;
  if (snapshot && typeof snapshot === "object" && "genericPageText" in snapshot && snapshot.genericPageText === false) return false;
  return type === "webpage" && (provenance.captureMethod === "browser_capture" || provenance.captureMethod === "page_fetch") &&
    !identifiers?.platformPostId && (!identifiers?.platform || identifiers.platform === "other") &&
    !socialAddress(provenance.originalUrl) && !socialAddress(identifiers?.url);
}

/** A browser original without a live text child. A post must have one unambiguous managed original. */
export function pageTextNeeded(sf: PageRecord): Asset | undefined {
  if (!pageTextApplies(sf)) return undefined;
  const live = sf.assets.filter((a) => a.status !== "destroyed");
  const parent = live.find((a) => a.role === "original" && a.kind === "html-snapshot" && !live.some((c) => c.kind === PAGE_TEXT_KIND && (c.derivation?.parents ?? []).includes(a.id)));
  if (parent && sf.source.type === "social-post" &&
      (!uniqueSnapshot(sf, parent) || sf.source.provenance.fileHashes[parent.id] !== parent.sha256)) return;
  return parent;
}

function uniqueSnapshot(sf: PageRecord, parent: Asset): boolean {
  return !parent.linked && !sf.assets.some((a) => a !== parent &&
    (a.id === parent.id || (a.status !== "destroyed" && a.kind === "html-snapshot" && a.role === "original")));
}

/** An older source has no way to attribute declarations to one of several snapshots. */
export function olderPageParent(sf: PageRecord): Asset | undefined {
  const parent = pageTextNeeded(sf);
  return parent && uniqueSnapshot(sf, parent) ? parent : undefined;
}
