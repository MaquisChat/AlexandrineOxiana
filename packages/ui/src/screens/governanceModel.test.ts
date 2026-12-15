import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { DEFAULTS, PASTED_PAGE_NEED, captureNeeds, isLooser, pageBasisBorrowed, readConfig, removeIn, setIn, setManyIn } from "./governanceModel";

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

describe("Instagram picture-post comments", () => {
  const control = "consent.instagramPictureComments";

  it.each([
    [undefined, true, true],
    [false, true, true],
    [true, false, false],
    [true, undefined, false],
    [true, true, false],
    [false, false, false],
    [false, undefined, false],
    [undefined, false, false],
    [undefined, undefined, false],
    [null, true, true],
    ["true", true, true],
    [1, true, true],
    [[], true, true],
    [{}, true, true],
    [false, "true", false],
  ])("classifies a change from %j to %j as loosening: %j", (previous, next, looser) => {
    expect(isLooser(control, previous, next)).toBe(looser);
  });

  it.each(["consent.requireLegalBasis", "audit.enabled"])("keeps true stricter for %s", (otherControl) => {
    expect(isLooser(otherControl, true, false)).toBe(true);
    expect(isLooser(otherControl, false, true)).toBe(false);
  });

  it("preserves absence in the defaults and reads explicit booleans as written", () => {
    expect(DEFAULTS.consent).not.toHaveProperty("instagramPictureComments");
    expect(readConfig("# Project rules\n").consent).not.toHaveProperty("instagramPictureComments");
    expect(readConfig("consent:\n  instagramPictureComments: true\n").consent).toHaveProperty("instagramPictureComments", true);
    expect(readConfig("consent:\n  instagramPictureComments: false\n").consent).toHaveProperty("instagramPictureComments", false);
  });

  it("keeps an in-memory opt-in local to one read and reports the loosening", () => {
    const before = readConfig("");
    const after = readConfig("profiles: []");
    try {
      after.consent.instagramPictureComments = true;
      expect(isLooser(control, before.consent.instagramPictureComments, after.consent.instagramPictureComments)).toBe(true);
      expect(DEFAULTS.consent).not.toHaveProperty("instagramPictureComments");
      expect(before.consent).not.toHaveProperty("instagramPictureComments");
      expect(readConfig("").consent).not.toHaveProperty("instagramPictureComments");
    } finally {
      delete DEFAULTS.consent.instagramPictureComments;
    }
  });

  it("preserves invalid raw consent values for validation", () => {
    expect(readConfig("consent: null").consent).toBeNull();
    expect(readConfig('consent: { instagramPictureComments: "true" }').consent.instagramPictureComments).toBe("true");
  });

  it("sets and removes the permission while preserving other rules and comments", () => {
    const original = [
      "# Project rules",
      "consent:",
      "  requireLegalBasis: true # Required for this project",
      "encryption:",
      "  atRest: required # Keep encrypted",
      "",
    ].join("\n");
    const enabled = setIn(original, control, true);
    expect(parse(enabled)).toEqual({
      consent: { requireLegalBasis: true, instagramPictureComments: true },
      encryption: { atRest: "required" },
    });
    expect(enabled).toContain("# Project rules");
    expect(enabled).toContain("requireLegalBasis: true # Required for this project");
    expect(enabled).toContain("atRest: required # Keep encrypted");
    expect(removeIn(enabled, control)).toBe(original);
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
