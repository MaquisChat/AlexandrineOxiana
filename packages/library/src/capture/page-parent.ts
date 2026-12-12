import type { Asset, SourceFile } from "@ao/core";

export const PAGE_TEXT_KIND = "page-text";
type PageRecord = Pick<SourceFile, "source" | "assets">;

/**
 * Which sources get a page text: Open point A, answer (a) — a web page (type `webpage`) saved with the browser
 * extension (`browser_capture`). A social post saved with the extension gets none. Answer (b) would be a change of this
 * function alone (and its test).
 */
export function pageTextApplies(sf: PageRecord): boolean {
  return sf.source.type === "webpage" && sf.source.provenance.captureMethod === "browser_capture";
}

/** The webpage's browser_capture `html-snapshot` original that has no `page-text` child yet; undefined when none. */
export function pageTextNeeded(sf: PageRecord): Asset | undefined {
  if (!pageTextApplies(sf)) return undefined;
  const live = sf.assets.filter((a) => a.status !== "destroyed");
  return live.find((a) => a.role === "original" && a.kind === "html-snapshot" && !live.some((c) => c.kind === PAGE_TEXT_KIND && (c.derivation?.parents ?? []).includes(a.id)));
}

/** An older source has no way to attribute declarations to one of several snapshots. */
export function olderPageParent(sf: PageRecord): Asset | undefined {
  const parent = pageTextNeeded(sf);
  if (!parent || parent.linked) return undefined;
  const { platform, platformPostId } = sf.source.identifiers;
  if (platformPostId || (platform && platform !== "other")) return undefined;
  if (sf.assets.some((a) => a !== parent && (a.id === parent.id || (a.status !== "destroyed" && a.kind === "html-snapshot" && a.role === "original")))) return undefined;
  return parent;
}

/** The same local derivation for a capture and a later press. */
export function pageDerivation(parent: string, method: string, at: string, triggeredBy: "capture" | "researcher"): NonNullable<Asset["derivation"]> {
  return { parents: [parent], operation: "page-text", provider: "ao-library", ranAt: "local", params: { method }, at, triggeredBy };
}
