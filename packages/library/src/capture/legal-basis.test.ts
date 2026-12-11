import { expect, it } from "vitest";
import { legalBasisFor } from "./legal-basis.js";

const policy = (defaults: Record<string, string>) => ({ consent: { defaultLegalBasis: defaults, requireStatus: false, requireLegalBasis: true } });
const both = policy({ "web-page": " Page ", "social-media": " Post " });

it("a basis supplied for this capture wins for either kind", () => {
  for (const kind of ["web-page", "social-media"] as const) {
    expect(legalBasisFor(both, kind, " Given ")).toEqual({ basis: "Given", category: "given" });
    expect(legalBasisFor(null, kind, " Given ")).toEqual({ basis: "Given", category: "given" });
  }
});

it("pages prefer their own basis and only pages can borrow", () => {
  expect(legalBasisFor(both, "web-page")).toEqual({ basis: "Page", category: "web-page" });
  expect(legalBasisFor(both, "social-media")).toEqual({ basis: "Post", category: "social-media" });
  expect(legalBasisFor(policy({ "social-media": " Post " }), "web-page")).toEqual({ basis: "Post", category: "social-media-borrowed" });
  expect(legalBasisFor(policy({ "web-page": " Page " }), "social-media")).toEqual({ category: "none" });
});

it.each(["\u200b\u0300\u2800", "\ud800", "text\udfff"])("invisible or malformed basis %# counts as blank in every position", (blank) => {
  expect(legalBasisFor(both, "web-page", blank)).toEqual({ basis: "Page", category: "web-page" });
  expect(legalBasisFor(policy({ "web-page": blank, "social-media": " Post " }), "web-page", blank)).toEqual({ basis: "Post", category: "social-media-borrowed" });
  for (const kind of ["web-page", "social-media"] as const) {
    for (const p of [null, undefined, policy({ "social-media": blank, "manual-upload": "Files" })]) {
      expect(legalBasisFor(p, kind, blank)).toEqual({ category: "none" });
    }
  }
});
