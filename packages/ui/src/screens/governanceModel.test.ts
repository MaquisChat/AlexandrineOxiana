import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { PASTED_PAGE_NEED, captureNeeds, pageBasisBorrowed, readConfig, setManyIn } from "./governanceModel";

describe("governanceModel.setManyIn (R119: one parse per profile toggle)", () => {
  it("sets several controls in one edit, keeping comments", () => {
    const out = setManyIn("# reviewed\nencryption:\n  atRest: optional\n", [
      ["profiles", ["hipaa"]],
      ["encryption.atRest", "required"],
      ["sharing.locationMetadata", "strip"],
    ]);
    expect(out).toContain("# reviewed");
    expect(parse(out)).toEqual({ profiles: ["hipaa"], encryption: { atRest: "required" }, sharing: { locationMetadata: "strip" } });
  });
});

describe("default legal bases for captures", () => {
  it("a captureMethods key awaiting a value in the raw editor does not enable borrowing", () => {
    expect(pageBasisBorrowed(readConfig("captureMethods:\nconsent: {defaultLegalBasis: {social-media: Public}}"))).toBe(false);
  });

  const waiver = { control: "consent.requireLegalBasis", value: false, reason: "Approved study", by: "Ana", at: "2026-11-01T00:00:00Z" };
  it.each([
    ["no exception", [], true, true],
    ["approved exception", [waiver], true, false],
    ["blank approver", [{ ...waiver, by: "\u200b" }], true, true],
    ["blank reason", [{ ...waiver, reason: " " }], true, true],
    ["different value", [{ ...waiver, value: true }], true, true],
    ["no identifiable data", [], false, false],
  ] as const)("pasted addresses follow GDPR with %s while preserving the written setting", (_, exceptions, containsIdentifiable, needed) => {
    const cfg = readConfig(JSON.stringify({
      profiles: ["gdpr"], captureMethods: ["page_fetch"], consent: { requireLegalBasis: false },
      exceptions, identifiability: { containsIdentifiable },
    }));
    expect(captureNeeds(cfg, "2026-11-01").includes(PASTED_PAGE_NEED)).toBe(needed);
    expect(cfg.consent.requireLegalBasis).toBe(false);
  });

  it.each([
    ["", "", true, false, true],
    ["\u200b", "\u2800", true, false, true],
    ["Posts", "\u200b", true, true, false],
    ["Posts", "\ud800", true, true, false],
    ["Posts\udfff", "", true, false, true],
    ["", "🌍", true, false, false],
    ["Posts", "", false, false, false],
    ["Posts", "Pages", true, false, false],
    ["", "Pages", true, false, false],
  ] as const)("social %j, page %j, extension %j", (social, page, enabled, borrowed, needed) => {
    const cfg = readConfig(JSON.stringify({
      captureMethods: enabled ? ["browser_capture"] : ["downloader"],
      consent: { defaultLegalBasis: { "social-media": social, "web-page": page } },
    }));
    expect(captureNeeds(cfg, "2026-11-01").some((line) => line.includes("legal basis"))).toBe(needed);
    expect(pageBasisBorrowed(cfg)).toBe(borrowed);
  });
});
