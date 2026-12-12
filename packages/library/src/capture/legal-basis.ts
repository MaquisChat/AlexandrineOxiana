import type { GovernanceConfig } from "@ao/core";
import { captureBasis } from "@ao/core/blank";

export const WEB_PAGE_LEGAL_CATEGORY = "web-page";
export const SOCIAL_MEDIA_LEGAL_CATEGORY = "social-media";
export type LegalChoice = { basis?: string; category: "given" | "web-page" | "social-media" | "social-media-borrowed" | "none" };

/** A page may use a project's older social-media default. Posts never use a page default (R833). */
export function legalBasisFor(policy: Pick<GovernanceConfig, "consent"> | null | undefined, kind: "web-page" | "social-media", given?: string): LegalChoice {
  const explicit = captureBasis(given);
  if (explicit) return { basis: explicit, category: "given" };
  const defaults = policy?.consent.defaultLegalBasis;
  const own = captureBasis(defaults?.[kind]);
  if (own) return { basis: own, category: kind };
  if (kind === WEB_PAGE_LEGAL_CATEGORY) {
    const borrowed = captureBasis(defaults?.[SOCIAL_MEDIA_LEGAL_CATEGORY]);
    if (borrowed) return { basis: borrowed, category: "social-media-borrowed" };
  }
  return { category: "none" };
}

/** Pasted addresses have their own permission. Only extension pages can borrow the older social default. */
export function pastedPageBasis(policy: Pick<GovernanceConfig, "consent"> | null | undefined, given?: string): LegalChoice {
  const explicit = captureBasis(given);
  if (explicit) return { basis: explicit, category: "given" };
  const page = captureBasis(policy?.consent.defaultLegalBasis?.[WEB_PAGE_LEGAL_CATEGORY]);
  return page ? { basis: page, category: WEB_PAGE_LEGAL_CATEGORY } : { category: "none" };
}
