import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { captureNeeds, pageBasisBorrowed, readConfig, setManyIn } from "./governanceModel";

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
