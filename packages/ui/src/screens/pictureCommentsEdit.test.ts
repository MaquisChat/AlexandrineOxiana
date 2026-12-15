import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { GOVERNANCE_MAX_BYTES, editPictureComments } from "./governanceModel";

describe("editPictureComments", () => {
  it("creates the permission from absence and leaves an absent permission alone", () => {
    const text = "# Project rules\n";
    expect(editPictureComments(text, false)).toBe(text);
    const enabled = editPictureComments(text, true)!;
    expect(enabled).toContain("# Project rules");
    expect(parse(enabled)).toEqual({ consent: { instagramPictureComments: true } });
    expect(parse(editPictureComments(enabled, false)!)).toEqual({ consent: {} });
  });

  it("keeps comments and unrelated aliases while toggling and removes even an explicit false", () => {
    const text = [
      "consent:",
      "  requireStatus: &required true # Keep",
      "  # Reviewed",
      "  instagramPictureComments: false # Project decision",
      "audit: { enabled: *required }",
    ].join("\n");
    const enabled = editPictureComments(text, true)!;
    expect(enabled).toContain("instagramPictureComments: true # Project decision");
    expect(parse(enabled).consent.instagramPictureComments).toBe(true);
    for (const input of [text, enabled]) {
      const disabled = editPictureComments(input, false)!;
      expect(parse(disabled)).toEqual({ consent: { requireStatus: true }, audit: { enabled: true } });
      expect(disabled).toContain("# Keep");
      expect(disabled).toContain("# Reviewed");
      expect(disabled).toContain("# Project decision");
    }
  });

  const exception = (value: string) =>
    `exceptions:\n  - control: audit.enabled\n    value: ${value}\n    reason: Review\n    by: Ana\n    at: 2026-11-01T00:00:00Z`;
  it.each([
    ["permission shared with audit", "consent: { instagramPictureComments: &v true }\naudit: { enabled: *v }"],
    ["permission from audit", "audit: { enabled: &v true }\nconsent: { instagramPictureComments: *v }"],
    ["consent from an exception", `${exception("&v { instagramPictureComments: true }")}\nconsent: *v`],
    ["consent shared with an exception", `consent: &v { instagramPictureComments: true }\n${exception("*v")}`],
    ["permission named by an alias", `${exception("&v instagramPictureComments")}\nconsent: { *v : true }`],
  ])("refuses to edit %s", (_, text) => {
    expect(parse(text).consent.instagramPictureComments).toBe(true);
    expect(editPictureComments(text, false)).toBeNull();
    expect(editPictureComments(text.replace("true", "false"), true)).toBeNull();
  });

  it.each([
    ["invalid YAML", "consent: ["],
    ["duplicate keys", "consent: {}\nconsent: {}"],
    ["non-mapping root", "[]"],
    ["invalid consent", "consent: null"],
    ["consent without a value", "{ consent }"],
    ["invalid permission", 'consent: { instagramPictureComments: "true" }'],
    ["unresolved alias", "audit: *missing"],
    ["too many aliases", `protocol: { languages: [&v en, ${"*v, ".repeat(11)}] }`],
    ["oversized input", `#${"é".repeat(GOVERNANCE_MAX_BYTES / 2)}`],
  ])("refuses %s", (_, text) => {
    expect(editPictureComments(text, false)).toBeNull();
    expect(editPictureComments(text, true)).toBeNull();
  });

  it("refuses a change that would push the output over the byte limit", () => {
    const text = `#${"x".repeat(GOVERNANCE_MAX_BYTES - 2)}\n`;
    expect(editPictureComments(text, true)).toBeNull();
  });
});
