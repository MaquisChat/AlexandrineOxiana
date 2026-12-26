/**
 * Any other site: the page's own metadata (canonical link, Open Graph title/image, publication time). A page that moved
 * inside itself (`moved`) gives its address and its window's title alone: its head may be the page before's (FR-1082).
 */
import type { ExtractedPage } from "../../types.js";
import type { SelectorsConfig } from "../selectors-schema.js";
import { absoluteUrl, canonicalOn, readCommon } from "./engine.js";

export function extractGeneric(doc: Document, url: string, selectors: SelectorsConfig, moved = false): ExtractedPage {
  const page = selectors.platforms.generic.pages.page;
  const here = absoluteUrl(url, url);
  if (moved) return { platform: "web", kind: "page", canonicalUrl: here?.href ?? url, ...(doc.title ? { caption: doc.title } : {}), mediaUrls: [] };
  const common = readCommon(doc, url, page);
  return {
    platform: "web",
    kind: "page",
    // A canonical link is accepted only on the page's own host.
    canonicalUrl: canonicalOn(doc, url, page, here ? [here.hostname] : []) ?? here?.href ?? url,
    ...(common.caption ? { caption: common.caption } : {}),
    ...(common.postedAt ? { postedAt: common.postedAt } : {}),
    mediaUrls: common.mediaUrls,
  };
}
