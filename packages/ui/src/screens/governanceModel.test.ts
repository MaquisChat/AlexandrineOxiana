import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parseGovernance, parseGovernanceWithWarnings } from "@ao/core/governance/schema";
import { DEFAULTS, PASTED_PAGE_NEED, captureNeeds, isLooser, pageBasisBorrowed, readConfig, removeIn, setIn, setManyIn, writeFilesBasis } from "./governanceModel";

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

describe("the default legal basis for files a person adds themselves (FR-845)", () => {
  /** A rules file with `lines` under the default legal bases, between two that belong to other sources. */
  const rules = (lines: string) => `# Rules reviewed by the ethics office
consent:
  requireLegalBasis: true # needed
  # Agreed with the data protection officer
  defaultLegalBasis:
    social-media: Public # posts
${lines}    reference-lookup: Research
# Kept for another program
localNote: { a: 1 }
`;
  const bases = (yaml: string) => readConfig(yaml).consent.defaultLegalBasis;

  it.each([
    ["the old name alone", "{manual_upload: Old}", "Old"],
    ["both names", "{manual_upload: Old, manual-upload: New}", "New"],
    ["both names, the new one of invisible characters", '{manual_upload: Old, manual-upload: "\\u200b"}', "\u200b"],
    ["the new name alone", "{manual-upload: New}", "New"],
    ["neither", "{social-media: Public}", undefined],
  ])("reads the text in use as the rules engine does: %s", (_, lines, inUse) => {
    const yaml = `consent: {defaultLegalBasis: ${lines}}`;
    expect(bases(yaml)?.["manual-upload"]).toBe(inUse);
    expect(parseGovernance(yaml).consent.defaultLegalBasis["manual-upload"]).toBe(inUse);
  });

  it.each([
    ["consent: null", null],
    ["consent: [manual_upload]", ["manual_upload"]],
    ["consent: {defaultLegalBasis: }", { ...DEFAULTS.consent, defaultLegalBasis: null }],
    ["consent: {defaultLegalBasis: manual_upload}", { ...DEFAULTS.consent, defaultLegalBasis: "manual_upload" }],
    ["consent: {defaultLegalBasis: [manual_upload]}", { ...DEFAULTS.consent, defaultLegalBasis: ["manual_upload"] }],
  ])("reads a section of another kind as it is written: %s", (yaml, consent) => {
    expect(readConfig(yaml).consent).toEqual(consent);
  });

  it.each([
    ["no such line", rules(""), rules("").replace("Research\n", "Research\n    manual-upload: Public task\n")],
    ["a line of its own", rules("    # Our own files\n    manual-upload: Consent form # since May\n"), rules("    # Our own files\n    manual-upload: Public task # since May\n")],
    ["a line under the old name", rules("    # Our own files\n    manual_upload: Consent form # since May\n"), rules("    # Our own files\n    manual-upload: Public task # since May\n")],
    ["both names", rules("    manual_upload: Old form\n    # Our own files\n    manual-upload: Consent form # since May\n"), rules("    # Our own files\n    manual-upload: Public task # since May\n")],
    ["an empty file", "", "consent:\n  defaultLegalBasis:\n    manual-upload: Public task\n"],
    ["a file of comments", "# To be filled in\n", "# To be filled in\n\nconsent:\n  defaultLegalBasis:\n    manual-upload: Public task\n"],
    ["other rules only", "encryption:\n  atRest: optional\n", "encryption:\n  atRest: optional\nconsent:\n  defaultLegalBasis:\n    manual-upload: Public task\n"],
    ["defaults not filled in", "consent:\n  defaultLegalBasis:\n  requireStatus: true\n", "consent:\n  defaultLegalBasis:\n    manual-upload: Public task\n  requireStatus: true\n"],
    ["defaults not filled in, with a comment", "consent:\n  defaultLegalBasis: # to be agreed\n  requireStatus: true\n", "consent:\n  defaultLegalBasis:\n    manual-upload: Public task\n    # to be agreed\n  requireStatus: true\n"],
    ["a comment on a line of its own before the text", "consent:\n  defaultLegalBasis:\n    manual-upload:\n      # why\n      Old\n", "consent:\n  defaultLegalBasis:\n    manual-upload:\n      # why\n      Public task\n"],
  ])("writes the one line and keeps every other, comments included: %s", (_, before, after) => {
    expect(writeFilesBasis(before, "Public task")).toBe(after);
  });

  it.each([
    ["a line of its own", rules("    manual-upload: Consent form # since May\n")],
    ["a line under the old name", rules("    manual_upload: Consent form # since May\n")],
    ["both names", rules("    manual_upload: Old form\n    manual-upload: Consent form\n")],
  ])("emptied, the text is under neither name, and every other line is kept: %s", (_, before) => {
    expect(writeFilesBasis(before, null)).toBe(rules(""));
  });

  it("emptied where there is nothing to empty, the file stays letter for letter as it is", () => {
    for (const text of ["", "# None yet\n", "consent: {defaultLegalBasis: {social-media:   Public}}", rules("").replace("true #", "true    #")]) expect(writeFilesBasis(text, null)).toBe(text);
  });

  it.each([
    "Public task: GDPR Art. 6(1)(e)",
    'The office said "yes", and \'no\' later',
    "Public task # agreed in May",
    "# Public task",
    "%YAML 1.2",
    "100 % consent",
    "manual_upload: Old",
    "- a\\n- b",
    "{a: [b, c]}",
    "| literal",
    "---",
    "&anchor *alias !!int 5",
    "null",
    "2026-05-01",
    "\u0645\u0647\u0645\u0629 \u0639\u0627\u0645\u0629: \u0627\u0644\u0645\u0627\u062f\u0629 6 # (1)",
    "\u{1f30d}\u200b tab\there",
    `${"Public task: Art. 6 # ".repeat(90)}end`,
    "x".repeat(2000),
  ])("a text %# that looks like something else to YAML comes back as typed, and nothing beside it changes", (typed) => {
    for (const before of ["", "consent: {defaultLegalBasis: {social-media: Public}}\n", "consent:\n  defaultLegalBasis:\n    manual_upload: Old # since May\n    social-media: Public\n"]) {
      const { config, warnings } = parseGovernanceWithWarnings(writeFilesBasis(before, typed));
      expect(config.consent.defaultLegalBasis).toEqual({ ...(before && { "social-media": "Public" }), "manual-upload": typed });
      expect(warnings).toEqual([]);
    }
  });

  it.each([
    ["a text", "    manual-upload: &b Shared # ours\n    web-page: *b # as above\n    social-media: *b\n", "    web-page: Shared # as above\n    social-media: Shared\n"],
    ["a text under the old name", "    manual_upload: &b Shared # ours\n    web-page: *b # as above\n    social-media: *b\n", "    web-page: Shared # as above\n    social-media: Shared\n"],
    ["the old name's text, used by the new one too", "    manual_upload: &b Shared\n    manual-upload: *b # ours\n    web-page: *b\n", "    web-page: Shared\n"],
    ["an anchor of the same name set again further down", "    manual-upload: &b Shared # ours\n    web-page: *b\n    social-media: &b Other\n    reference-lookup: *b\n", "    web-page: Shared\n    social-media: &b Other\n    reference-lookup: *b\n"],
    ["a value that is not a text", "    manual-upload: &b [&c One, *c] # ours\n    web-page: *c\n    social-media: *b\n", "    web-page: One\n    social-media: [ One, One ]\n"],
  ])("a value other lines point to stays in them when it is changed or taken out here: %s", (_, lines, others) => {
    const file = (l: string) => `consent:\n  defaultLegalBasis:\n${l}`;
    expect(writeFilesBasis(file(lines), null)).toBe(file(others));
    expect(writeFilesBasis(file(lines), "Public task")).toBe(file(`    manual-upload: Public task # ours\n${others}`));
  });

  it.each([
    ["the new name", "    &k manual-upload: Shared # ours\n    web-page: *k # as above\n", "manual-upload", "    &k manual-upload: Public task # ours\n    web-page: *k # as above\n"],
    ["the old name", "    &k manual_upload: Shared # ours\n    web-page: *k # as above\n", "manual_upload", "    &k manual-upload: Public task # ours\n    web-page: manual_upload # as above\n"],
    ["the new name of both", "    manual_upload: Old\n    &k manual-upload: Shared # ours\n    web-page: *k # as above\n", "manual-upload", "    &k manual-upload: Public task # ours\n    web-page: *k # as above\n"],
    ["the old name of both", "    &k manual_upload: Old\n    manual-upload: Shared # ours\n    web-page: *k # as above\n", "manual_upload", "    manual-upload: Public task # ours\n    web-page: manual_upload # as above\n"],
  ])("a name another line points to stays in it when the text is changed or taken out here: %s", (_, lines, name, changed) => {
    const file = (l: string) => `consent:\n  defaultLegalBasis:\n${l}`;
    expect.soft(writeFilesBasis(file(lines), "Public task")).toBe(file(changed));
    expect(writeFilesBasis(file(lines), null)).toBe(file(`    web-page: ${name} # as above\n`));
  });

  it("defaults not filled in that another line points to are filled in here alone", () => {
    expect(writeFilesBasis("consent:\n  defaultLegalBasis: &d\nretention: *d\n", "Public task")).toBe("consent:\n  defaultLegalBasis:\n    manual-upload: Public task\nretention:\n");
  });

  it("refuses a file that is too large, holds an error or expands too many aliases, as every other edit does", () => {
    expect(() => writeFilesBasis(`# ${"x".repeat(64 * 1024)}`, "Public task")).toThrow(/larger than 64 KB/);
    expect(() => writeFilesBasis("consent: {", "Public task")).toThrow();
    expect(() => writeFilesBasis("a: &a [x, x]\nb: &b [*a, *a, *a, *a]\nc: &c [*b, *b, *b, *b]\nd: [*c, *c, *c, *c, *c, *c]\n", "Public task")).toThrow(/alias/);
    // A value that holds itself has no end to write out for the line that points to it.
    expect(() => writeFilesBasis("consent: {defaultLegalBasis: {manual-upload: &b [*b], web-page: *b}}\n", null)).toThrow(/alias/);
  });
});
