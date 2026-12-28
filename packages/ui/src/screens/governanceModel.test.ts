import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parseGovernance, parseGovernanceWithWarnings } from "@ao/core/governance/schema";
import * as model from "./governanceModel";
import { DEFAULTS, PASTED_PAGE_NEED, addException, belowProfile, captureNeeds, editPictureComments, hasException, isLooser, listText, listTyped, pageBasisBorrowed, opened, profileOnEntries, readConfig, readForProfile, readRules, removeIn, setIn, setManyIn, writeFilesBasis } from "./governanceModel";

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

  it("a value that is not a text stays in the lines that point to it when it is taken out, and is not written over (FR-1187)", () => {
    const before = "consent:\n  defaultLegalBasis:\n    manual-upload: &b [&c One, *c] # ours\n    web-page: *c\n    social-media: *b\n";
    expect(writeFilesBasis(before, null)).toBe("consent:\n  defaultLegalBasis:\n    web-page: One\n    social-media: [ One, One ]\n");
    expect(() => writeFilesBasis(before, "Public task")).toThrow(/something else/);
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

describe("a rules file with an empty or unusual line (FR-1170)", () => {
  const SECTIONS = ["residency", "processing", "identifiability", "consent", "retention", "audit", "encryption", "sharing", "protocol", "dmp"];
  const odd = ["", " text", " 5", " true", " []", " [a, b]", " [null]", " {}"];

  it.each([...SECTIONS, "profiles", "captureMethods", "acquireMethods", "exceptions", "vendors"].flatMap((name) => odd.map((v) => `${name}:${v}`)))("what a capture needs can be said: %s", (yaml) => {
    const cfg = readConfig(`${yaml}\n`);
    expect(captureNeeds(cfg, "2026-11-01")).toEqual(expect.any(Array));
    expect(pageBasisBorrowed(cfg)).toBe(false);
    expect(hasException(cfg, "audit.enabled", false)).toBe(false);
  });

  it.each(["protocol: {platforms: }", "protocol: {approvedFrom: 2026}", "protocol: {expires: [2026]}", "consent: {defaultLegalBasis: }", "consent: {defaultLegalBasis: [a]}", "consent: {defaultLegalBasis: {social-media: 5}}"])("nor does a line within a section stop it: %s", (yaml) => {
    expect(captureNeeds(readConfig(yaml), "2026-11-01")).toEqual(captureNeeds(readConfig(""), "2026-11-01"));
  });

  // FR-1187 3: a profile fills in an empty section or level, and nothing else reads an empty line differently for it.
  it("an empty level is not looser than any level, and is not below a profile", () => {
    expect([isLooser("encryption.atRest", "required", null), isLooser("sharing.locationMetadata", "strip", null)]).toEqual([false, false]);
    const cfg = readRules("profiles: [hipaa]\nencryption:\n  atRest:\nsharing:\n  locationMetadata:\n");
    expect([cfg.encryption.atRest, cfg.sharing.locationMetadata]).toEqual([null, null]);
    expect([belowProfile(cfg, "encryption.atRest", null), belowProfile(cfg, "sharing.locationMetadata", null)]).toEqual([null, null]);
  });

  it.each(["audit:\n", "encryption:\n", "audit: ~\n", "audit: text\n", "encryption: [ a ]\n"])("a section that is none is shown as the defaults: %j", (yaml) => {
    expect(readRules(yaml)).toEqual(readRules(""));
  });

  it.each([
    ["audit:\n", "audit", { enabled: null }],
    ["encryption: ~\n", "encryption", { atRest: null }],
    ["residency:\n", "residency", { allowed: [] }],
    ["sharing:\n", "sharing", { locationMetadata: null }],
    ["audit: text\n", "audit", DEFAULTS.audit],
    ["audit: [ a ]\n", "audit", DEFAULTS.audit],
    ["audit: {}\n", "audit", DEFAULTS.audit],
    ["", "audit", DEFAULTS.audit],
  ] as const)("read to turn a profile on, an empty section holds nothing, and any other is as the screen shows it: %j", (yaml, name, section) => {
    expect(readForProfile(yaml)[name]).toEqual(section);
  });

  it.each([
    ["hipaa", "encryption:\n  atRest:\nsharing:\n  locationMetadata:\n", [["encryption.atRest", "required"], ["sharing.locationMetadata", "strip"]]],
    ["hipaa", "encryption:\naudit:\nsharing:\nresidency:\n", [["encryption.atRest", "required"], ["audit.enabled", true], ["sharing.locationMetadata", "strip"]]],
    ["hipaa", "encryption: { atRest: banana }\nsharing: { locationMetadata: '' }\n", []],
    ["irb", "audit:\nidentifiability:\nprotocol:\n", [["protocol.requireBeforeCapture", true], ["identifiability.pseudonymizeFileNames", true], ["audit.enabled", true]]],
    ["dmp", "dmp:\nretention:\n", []],
  ] as const)("a profile turned on writes what it requires over an empty line, and only that: %s, %j", (profile, yaml, entries) => {
    expect(profileOnEntries(readForProfile(yaml), profile).slice(1)).toEqual(entries);
  });

  it("an empty section asks for what the defaults ask for", () => {
    const needs = (consent: string) => captureNeeds(readConfig(`captureMethods: [page_fetch]\n${consent}`), "2026-11-01");
    expect(needs("consent:\n")).toEqual(needs(""));
    expect(needs("")).toContain(PASTED_PAGE_NEED);
  });

  const around = (lines: string) => `# Rules reviewed by the ethics office\naudit: { enabled: true } # always\n${lines}# Kept for another program\nlocalNote: { a: 1 }\n`;
  it.each([
    ["an empty section", "consent:\n", "consent.requireStatus", true, "consent:\n  requireStatus: true\n"],
    ["an empty section with a comment", "consent: # to be agreed\n", "consent.requireStatus", true, "consent:\n  requireStatus: true\n  # to be agreed\n"],
    ["an empty section within a section", "consent:\n  defaultLegalBasis:\n  requireStatus: true # yes\n", "consent.defaultLegalBasis.web-page", "Public", "consent:\n  defaultLegalBasis:\n    web-page: Public\n  requireStatus: true # yes\n"],
    ["an empty list", "protocol:\n  platforms: # none yet\n  number: A1\n", "protocol.platforms", ["a"], "protocol:\n  platforms:\n    - a\n    # none yet\n  number: A1\n"],
    ["a value with an anchor that is used below", "protocol:\n  number: &n A1 # ours\ndmp:\n  repository: *n # the same\n", "protocol.number", "B2", "protocol:\n  number: B2 # ours\ndmp:\n  repository: A1 # the same\n"],
    ["an alias", "protocol:\n  number: &n A1 # ours\ndmp:\n  repository: *n # the same\n", "dmp.repository", "Zenodo", "protocol:\n  number: &n A1 # ours\ndmp:\n  repository: Zenodo # the same\n"],
    ["a list with an anchor, whose lines have comments", "processing:\n  ocr: &l\n    - local # here\n    - acme # agreed\n  translation: *l\n", "processing.ocr", ["local"], "processing:\n  ocr: &l\n    - local # here\n  translation:\n    - local # here\n    - acme # agreed\n"],
    ["a list that names one of its own entries twice", "processing:\n  ocr: [ &v acme, *v, local ]\n", "processing.ocr", ["acme", "local"], "processing:\n  ocr: [ &v acme, local ]\n"],
    ["a list with an entry that is an alias", "base: &g gdpr\nprofiles:\n  - *g # ours\n", "profiles", ["gdpr", "hipaa"], "base: &g gdpr\nprofiles:\n  - gdpr # ours\n  - hipaa\n"],
    ["a list whose entry repeats one that goes", "exceptions:\n  - &m { a: 1 }\n  - *m # mine\n  - { b: 2 }\n", "exceptions", [{ b: 2 }, { a: 1 }], "exceptions:\n  - { b: 2 }\n  - &m { a: 1 }\n"],
    ["a section that is an alias", "base: &c\n  requireStatus: true # yes\nconsent: *c # as above\n", "consent.requireStatus", false, "base: &c\n  requireStatus: true # yes\nconsent:\n  requireStatus: false # yes\n  # as above\n"],
    ["a section that another line repeats", "consent: &c\n  requireStatus: true # yes\nother: *c\n", "consent.requireStatus", false, "consent: &c\n  requireStatus: false # yes\nother:\n  requireStatus: true # yes\n"],
  ])("a field is set beside every other line as it was: %s", (_, before, path, value, after) => {
    expect(setIn(around(before), path, value)).toBe(around(after));
  });

  it.each([
    "consent:\n# Kept\naudit: {}\n",
    "consent:\n\n# Kept\naudit: {}\n",
    "consent:\n# Kept\n\naudit: {}\n",
    "consent:\n\n# Kept\n# two\n\n# More\naudit: {}\n",
    "consent: # its own\n# Kept\naudit: {}\n",
    "protocol:\n  platforms:\n# Kept\naudit: {}\n",
    "protocol:\n  platforms:\n  # Kept\n  number: A1\n",
    "protocol:\n  platforms:\n  # Kept\naudit: {}\n",
    "protocol:\n  platforms:\n  # Kept\n  # two\n\n  number: A1\n",
    "vendors:\n  - id:\n  # Kept\n  - id: b\n",
  ])("comments below an empty line stay where they are when something else is set: %j", (yaml) => {
    expect(setIn(`dmp:\n  repository: A\n${yaml}`, "dmp.repository", "B")).toBe(`dmp:\n  repository: B\n${yaml}`);
  });

  it("a comment further out than the lines around it stays between them", () => {
    expect(setIn("protocol:\n  platforms:\n# Kept\n  number: A1\naudit: {}\n", "protocol.number", "B2")).toBe("protocol:\n  platforms:\n  # Kept\n  number: B2\naudit: {}\n");
  });

  it.each([
    ["a text with an anchor", "consent:\n  defaultLegalBasis:\n    web-page: &b Public # ours\n    social-media: *b # too\n", "consent.defaultLegalBasis.web-page", "consent:\n  defaultLegalBasis:\n    social-media: Public # too\n"],
    ["a name with an anchor", "consent:\n  defaultLegalBasis:\n    &k web-page: Public\n    social-media: *k\n", "consent.defaultLegalBasis.web-page", "consent:\n  defaultLegalBasis:\n    social-media: web-page\n"],
    ["defaults that are an alias", "base: &d { web-page: Public, x: y }\nconsent:\n  defaultLegalBasis: *d\n", "consent.defaultLegalBasis.web-page", "base: &d { web-page: Public, x: y }\nconsent:\n  defaultLegalBasis: { x: y }\n"],
  ])("a field is emptied beside every other line as it was: %s", (_, before, path, after) => {
    expect(removeIn(around(before), path)).toBe(around(after));
  });

  it("emptied where there is nothing to empty, the file stays letter for letter as it is", () => {
    for (const text of ["", "# None yet\n", "consent:   # soon\n", "consent:  [a,b]\n", "consent:   text\n", "consent: {defaultLegalBasis:   }\n", "base: &c {a:   1}\nconsent:  *c\n"]) expect(removeIn(text, "consent.defaultLegalBasis.web-page")).toBe(text);
  });

  it("a section that holds something else is not written over", () => {
    for (const yaml of ["consent: text\n", "consent: [a]\n"]) {
      expect(() => setIn(yaml, "consent.requireStatus", true)).toThrow();
      expect(() => writeFilesBasis(yaml, "Public task")).toThrow();
      expect(writeFilesBasis(yaml, null)).toBe(yaml);
    }
  });

  it.each([
    ["an empty section", "consent:\n", "consent:\n  defaultLegalBasis:\n    manual-upload: Public task\n"],
    ["a section that is an alias", "base: &c { defaultLegalBasis: { manual-upload: Old } }\nconsent: *c\n", "base: &c { defaultLegalBasis: { manual-upload: Old } }\nconsent: { defaultLegalBasis: { manual-upload: Public task } }\n"],
  ])("the default for files a person adds is written into %s", (_, before, after) => {
    expect(writeFilesBasis(around(before), "Public task")).toBe(around(after));
  });

  it("the default for files a person adds is taken out of a section that is an alias", () => {
    expect(writeFilesBasis("base: &c { manual-upload: Old, x: y }\nconsent: { defaultLegalBasis: *c }\n", null)).toBe("base: &c { manual-upload: Old, x: y }\nconsent: { defaultLegalBasis: { x: y } }\n");
  });

  const e = { control: "audit.enabled", value: false, reason: "Approved", by: "Ana", at: "2026-11-01T00:00:00Z" };
  const written = "  - control: audit.enabled\n    value: false\n    reason: Approved\n    by: Ana\n    at: 2026-11-01T00:00:00Z\n";
  const one = "  # The first one\n  - control: encryption.atRest # agreed\n    value: off\n    reason: Because\n    by: &a Bo\n    at: 2026-10-01T00:00:00Z\n";
  it.each([
    ["no list", "", `exceptions:\n${written}`],
    ["an empty list", "exceptions:\n", `exceptions:\n${written}`],
    ["an empty list written out", "exceptions: []\n", `exceptions:\n${written}`],
    ["a list with comments and an anchor", `exceptions:\n${one}dmp:\n  repository: *a\n`, `exceptions:\n${one}${written}dmp:\n  repository: *a\n`],
  ])("an exception is added after those there are, which stay as they were: %s", (_, before, after) => {
    expect(addException(before, e)).toBe(after);
  });

  it("no exception is written over something else", () => {
    for (const yaml of ["exceptions: text\n", "exceptions: { a: 1 }\n"]) expect(() => addException(yaml, e)).toThrow();
  });

  it.each<[string, string, unknown]>([
    ["profiles: gdpr\n", "profiles", ["irb"]],
    ["processing:\n  ocr: { acme: true }\n", "processing.ocr", ["local"]],
    ["dmp:\n  repository: [ a ]\n", "dmp.repository", "Zenodo"],
    ["dmp:\n  repository: { a: 1 }\n", "dmp.repository", null],
    ["base: &b { a: 1 }\nprofiles: *b\n", "profiles", ["irb"]],
    ["consent:\n  defaultLegalBasis:\n    web-page:\n      - Public interest # ethics 12\n", "consent.defaultLegalBasis.web-page", "Consent"],
    ["consent:\n  defaultLegalBasis:\n    social-media: { a: 1 }\n", "consent.defaultLegalBasis.social-media", "Consent"],
    ["b: &b [ a ]\nconsent:\n  defaultLegalBasis:\n    reference-lookup: *b\n", "consent.defaultLegalBasis.reference-lookup", "Consent"],
  ])("a line that holds something else is not written over: %j", (yaml, path, value) => {
    expect(() => setIn(yaml, path, value)).toThrow();
  });

  it("a number at a default legal basis, shown as none, gives way to a text", () => {
    expect(setIn("consent:\n  defaultLegalBasis:\n    web-page: 6 # ours\n", "consent.defaultLegalBasis.web-page", "Consent")).toBe("consent:\n  defaultLegalBasis:\n    web-page: Consent # ours\n");
  });

  it.each<[string, string, string, (list: unknown[]) => unknown[], string]>([
    ["a mapping", "profiles:\n  - gdpr: true # agreed\n", "profiles", (l) => [...l, "hipaa"], "profiles:\n  - gdpr: true # agreed\n  - hipaa\n"],
    ["a mapping of more lines", "captureMethods:\n  # first\n  - a: 1 # mine\n    # more\n    b: 2\n  - manual_upload\n", "captureMethods", (l) => l.slice(0, 1), "captureMethods:\n  # first\n  - a: 1 # mine\n    # more\n    b: 2\n"],
    ["a list", "captureMethods:\n  - manual_upload\n  - - a # mine\n    - b\n", "captureMethods", (l) => l.slice(1), "captureMethods:\n  - - a # mine\n    - b\n"],
    ["two mappings, the first taken out", "profiles:\n  - a: 1 # one\n  - a: 2 # two\n", "profiles", (l) => l.slice(1), "profiles:\n  - a: 2 # two\n"],
    ["a mapping that points to an entry taken out", "profiles:\n  - &g gdpr\n  - a: *g # mine\n", "profiles", (l) => l.slice(1), "profiles:\n  - a: gdpr # mine\n"],
    ["a mapping that points to an entry that stays", "profiles:\n  - &g gdpr\n  - a: *g # mine\n  - irb\n", "profiles", (l) => l.slice(0, 2), "profiles:\n  - &g gdpr\n  - a: *g # mine\n"],
  ])("an entry of a list that is itself a mapping or a list stays letter for letter: %s", (_, before, path, change, after) => {
    const list = (readConfig(before) as unknown as Record<string, unknown[]>)[path]!;
    expect(setIn(before, path, change(list))).toBe(after);
  });

  it.each([
    ["a section", "a: &k consent\n\n# Ours\n*k : { requireStatus: false } # agreed\n", "consent.requireLegalBasis", false, "a: &k consent\n\n# Ours\nconsent: { requireStatus: false, requireLegalBasis: false } # agreed\n"],
    ["a field", "a: &k number\nprotocol:\n  *k : A1 # ours\n  expires: null\n", "protocol.number", "B2", "a: &k number\nprotocol:\n  number: B2 # ours\n  expires: null\n"],
  ])("%s whose name is an alias is changed where it stands", (_, before, path, value, after) => {
    expect(setIn(before, path, value)).toBe(after);
  });

  it("a field whose name is an alias is taken out", () => {
    expect(removeIn("a: &k web-page\nconsent:\n  defaultLegalBasis:\n    *k : Public\n    x: y\n", "consent.defaultLegalBasis.web-page")).toBe("a: &k web-page\nconsent:\n  defaultLegalBasis:\n    x: y\n");
  });

  it("the default for files is changed and taken out where its name is an alias", () => {
    const yaml = (line: string) => `a: &k manual-upload\nconsent:\n  defaultLegalBasis:\n${line}    x: y\n`;
    expect(writeFilesBasis(yaml("    *k : Old # ours\n"), "New")).toBe(yaml("    manual-upload: New # ours\n"));
    expect(writeFilesBasis(yaml("    *k : Old\n"), null)).toBe(yaml(""));
  });

  it("a line that the file names twice, once by an alias, is not changed", () => {
    const yaml = "a: &k consent\nconsent: { requireStatus: false }\n*k : { requireStatus: true }\n";
    expect(() => setIn(yaml, "consent.requireStatus", false)).toThrow();
    expect(() => removeIn(yaml, "consent.requireStatus")).toThrow();
  });

  it.each([
    ["in the section", "n1: &x one\nbase: &c { k: *x }\nn2: &x two\nconsent: *c\n", "n1: &x one\nbase: &c { k: *x }\nn2: &x two\nconsent: { k: one, requireStatus: false }\n"],
    // The YAML writer gives a name that is an alias its long form ("? *x").
    ["in a name", "n1: &x one\nbase: &c\n  *x : 1\nn2: &x two\nconsent: *c\n", "n1: &x one\nbase: &c\n  ? *x\n  : 1\nn2: &x two\nconsent:\n  one: 1\n  requireStatus: false\n"],
    ["further in, in a list", "n1: &x one\nm: &y [ *x ]\nbase: &c { k: *y }\nn2: &x two\nn3: &y 3\nconsent: *c\n", "n1: &x one\nm: &y [ *x ]\nbase: &c { k: *y }\nn2: &x two\nn3: &y 3\nconsent: { k: [ one ], requireStatus: false }\n"],
    // Used once, an anchor within the section still means the same line, so its alias stays as it was written.
    ["but one used once stays an alias", "n: &x [ one ]\nbase: &c { k: *x }\nconsent: *c\n", "n: &x [ one ]\nbase: &c { k: *x }\nconsent: { k: *x, requireStatus: false }\n"],
    ["but not without end, in one that holds itself", "c: &c { self: *c, k: 1 }\nconsent: *c\nn: &c 3\n", "c: &c { self: *c, k: 1 }\nconsent: { self: *c, k: 1, requireStatus: false }\nn: &c 3\n"],
    [
      "nor in two that hold each other",
      "a: &a\n  b: &b\n    up: *a\n    two: *b\nconsent: *a\nw: &a 3\nv: &b 4\n",
      "a: &a\n  b: &b\n    up: *a\n    two: *b\nconsent:\n  b:\n    up: *a\n    two:\n      up: *a\n      two: *b\n  requireStatus: false\nw: &a 3\nv: &b 4\n",
    ],
  ])("a section written out keeps its values where an anchor is used twice: %s", (_, before, after) => {
    expect(setIn(before, "consent.requireStatus", false)).toBe(after);
  });

  it.each<[string, unknown[], string, unknown[] | null]>([
    ["the same words, spaced otherwise", ["a", null, "a, b", { x: 1 }], " a ,a,b,, ", null],
    ["a name of two words before its parts", ["a", "a, b"], "a, b", ["a, b"]],
    ["the same name twice", ["a", "a"], "a", ["a"]],
    ["numbers and yes/no stay what they are", [5, true, "5"], "5, true, 5, c", [5, true, "5", "c"]],
    ["a line break, which the field does not hold", ["a\nb", "c"], "ab", ["a\nb"]],
    ["what is not shown, each behind what it stood behind", [{ x: 1 }, "a", [2], null, "b", ""], "c, b, a", [{ x: 1 }, "c", "b", "", "a", [2], null]],
    ["what is not shown, where the entry before it went", ["a", { x: 1 }, "b", { x: 2 }], "a, c", ["a", { x: 1 }, { x: 2 }, "c"]],
    ["emptied: an empty entry goes too, a mapping and a list stay", ["a", "", { x: 1 }, null, " , ", [2]], "", [{ x: 1 }, [2]]],
    ["nothing shown at all", [{ x: 1 }, { x: 2 }], "a", [{ x: 1 }, { x: 2 }, "a"]],
  ])("a list as the text typed in its field makes it (FR-1187): %s", (_, list, typed, next) => {
    expect(listTyped(list, typed)).toEqual(next);
    expect(listTyped(list, listText(list))).toBeNull();
  });

  it.each([
    ["a line above", "x: &v\n  5: a # inner\n", "    - *v # t\n    - local\n", "local, b", "    - *v # t\n    - local\n    - b\n"],
    ["an entry before it", "", "    - &v { a: 1 }\n    - *v # t\n    - local\n", "local, b", "    - &v { a: 1 }\n    - *v # t\n    - local\n    - b\n"],
    ["a part of an entry now behind it", "", "    - a\n    - { p: &v { 5: 1 } }\n    - b\n    - *v # t\n", "b, a", "    - b\n    - { 5: 1 } # t\n    - a\n    - { p: &v { 5: 1 } }\n"],
    ["a part of an entry now behind it, which points to a name taken out", "", "    - &g a\n    - c\n    - { p: &v { k: *g } }\n    - b\n    - *v # t\n", "b, c", "    - b\n    - { k: a } # t\n    - c\n    - { p: &v { k: a } }\n"],
    ["an entry that was before it and reads the same", "", "    - a\n    - &v { 5: 1 }\n    - b\n    - *v # t\n", "b, a", "    - b\n    - &v { 5: 1 }\n    - a\n    - *v # t\n"],
    ["a line whose name is used again", "x: &v { a: 1 }\n", "    - a\n    - *v # t\n    - b\n    - &v { a: 2 }\n", "b, a", "    - b\n    - &v { a: 2 }\n    - a\n    - { a: 1 } # t\n"],
    ["an entry now behind it, from inside", "", "    - a\n    - &v { 5: 1 }\n    - b\n    - { k: *v }\n", "b, a", "    - b\n    - { k: { 5: 1 } }\n    - a\n    - &v { 5: 1 }\n"],
    ["a name taken out, from inside", "", "    - &g a\n    - &v { k: *g }\n    - *v # t\n    - b\n", "b", "    - &v { k: a }\n    - *v # t\n    - b\n"],
    ["a value of a type of its own above", "x: &v !!binary aGVsbG8=\n", "    - *v # t\n    - local\n", "local, b", "    - *v # t\n    - local\n    - b\n"],
    ["nothing, a value of a type of its own", "", "    - !!binary aGVsbG8= # t\n    - !!timestamp 2026-01-01 # u\n    - local\n", "local, b", "    - !!binary aGVsbG8= # t\n    - !!timestamp 2026-01-01 # u\n    - local\n    - b\n"],
  ])("an entry the field cannot show stays as it is written, also where it points to %s (FR-1187)", (_, above, list, typed, after) => {
    const yaml = (l: string) => `${above}processing:\n  ocr:\n${l}`;
    const next = listTyped(readConfig(yaml(list)).processing["ocr"]!, typed)!;
    expect(setIn(yaml(list), "processing.ocr", next)).toBe(yaml(after));
  });

  it("a mapping that stays in a list does not count as added (FR-1187)", () => {
    for (const control of ["processing.ocr", "protocol.platforms"]) {
      expect(isLooser(control, [{ a: 1 }, "x"], [{ a: 1 }]), control).toBe(false);
      expect(isLooser(control, [{ a: 1 }, "x"], [{ a: 2 }]), control).toBe(true);
    }
  });

  it("the picture-comments edit leaves a comment below an empty line where it is", () => {
    const yaml = (added: string) => `consent:\n  requireStatus: true\n  defaultLegalBasis:\n${added}# Kept\naudit: {}\n`;
    expect(editPictureComments(yaml(""), true)).toBe(yaml("  instagramPictureComments: true\n"));
  });
});

describe("a whole number beyond 2^53 stays as it stands in the file when another line is saved (FR-1187)", () => {
  const BIG = "9007199254740993"; // 2^53 + 1: read as a number it is 9007199254740992
  const HUGE = `1${"0".repeat(400)}`; // too long for a number at all
  /** The lines with the big numbers as values, which every edit below leaves alone. */
  const VALUES = [
    `a: ${BIG} # counted by hand`,
    `neg: -${BIG}`,
    "hex: 0xfffffffffffffffff",
    "oct: 0o7777777777777777777777777",
    `list: [ ${BIG}, 5 ]`,
    `huge: ${HUGE}`,
    "  number: 12345678901234567890",
    `    value: ${BIG}`,
  ];
  const file = (key: string, comments: string) =>
    `# Rules reviewed by the ethics office\n${VALUES.slice(0, 6).join("\n")}\n${key}protocol:\n${VALUES[6]}\nexceptions:\n  - control: audit.enabled\n${VALUES[7]}\n    reason: Approved\n    by: Ana\n    at: 2026-11-01T00:00:00Z\nconsent:\n  requireStatus: true\n${comments}  defaultLegalBasis:\n    manual-upload: Shared\ndmp:\n  repository: Zenodo\n`;
  const KEY = `${BIG}: bigkey`;
  const TEXT = file(`${KEY}\n`, "");
  const kept = (out: string | null, lines = [...VALUES, KEY]) => {
    expect(out).toEqual(expect.any(String));
    for (const line of lines) expect.soft(out, line.slice(0, 40)).toContain(`${line}\n`);
  };
  const e = { control: "encryption.atRest", value: "optional", reason: "Approved", by: "Ana", at: "2026-11-02T00:00:00Z" };

  it.each<[string, (text: string) => string, string]>([
    ["setIn", (t) => setIn(t, "dmp.repository", "OSF"), "  repository: OSF\n"],
    ["setManyIn", (t) => setManyIn(t, [["dmp.repository", "OSF"], ["consent.requireStatus", false]]), "  requireStatus: false\n"],
    ["removeIn", (t) => removeIn(t, "dmp.repository"), "dmp: {}\n"],
    ["writeFilesBasis, a text", (t) => writeFilesBasis(t, "Public task"), "    manual-upload: Public task\n"],
    ["writeFilesBasis, taken out", (t) => writeFilesBasis(t, null), "  defaultLegalBasis: {}\n"],
    ["addException", (t) => addException(t, e), "  - control: encryption.atRest\n    value: optional\n"],
  ])("%s", (_, edit, changed) => {
    const out = edit(TEXT);
    expect(out).toContain(changed);
    expect(out).not.toBe(TEXT);
    kept(out);
    expect(out).not.toContain(".inf");
  });

  // This writer gives no text back for a file with a name that is not a text at the top level or in consent
  // (a number as a name there), so its file holds the big numbers as values only.
  it.each<[string, string, boolean, string]>([
    ["ticked", "", true, "  instagramPictureComments: true\n"],
    ["unticked", "  instagramPictureComments: true\n", false, "  requireStatus: true\n  defaultLegalBasis:\n"],
  ])("editPictureComments, %s", (_, line, enabled, changed) => {
    const text = file("", line);
    const out = editPictureComments(text, enabled);
    expect(out).toContain(changed);
    expect(out).not.toBe(text);
    kept(out, VALUES);
    expect(out).not.toContain(".inf");
    expect(editPictureComments(TEXT, true)).toBeNull();
  });

  it("a big number that another line points to is exact in both when the alias is written out", () => {
    const before = `consent: &c\n  requireStatus: true # yes\n  seen: ${BIG}\nother: *c\n`;
    expect(setIn(before, "consent.requireStatus", false)).toBe(`consent: &c\n  requireStatus: false # yes\n  seen: ${BIG}\nother:\n  requireStatus: true # yes\n  seen: ${BIG}\n`);
    const one = `protocol:\n  number: &n ${BIG} # ours\ndmp:\n  repository: *n # the same\n  embargo: none\n`;
    expect(setIn(one, "dmp.embargo", "one year")).toBe(one.replace("embargo: none", "embargo: one year"));
    expect(removeIn(one, "protocol.number")).toBe(`protocol: {}\ndmp:\n  repository: ${BIG} # the same\n  embargo: none\n`);
  });

  it("what was not rounded before is written as before", () => {
    const text = `safe: 9007199254740991\nprice: 1.50\nquoted: "${BIG}"\nfloat: !!float ${BIG}\nx: 1\n`;
    const out = setIn(text, "x", 5);
    expect(out).toBe(`safe: 9007199254740991\nprice: 1.50\nquoted: "${BIG}"\nfloat: !!float "${BIG}"\nx: 5\n`);
    expect(() => readConfig(out)).not.toThrow();
    // A number the edit itself sets is the one that is written, whatever stood there.
    expect(setIn(`x: ${BIG}\n`, "x", 5)).toBe("x: 5\n");
    expect(setIn("x: 5\n", "x", 2 ** 60)).toBe(`x: ${2 ** 60}\n`);
    expect(() => readConfig(setIn(TEXT, "dmp.repository", "OSF"))).not.toThrow();
  });

  it("a file that says it is YAML 1.1 is written as before where a leading nought means octal", () => {
    const sevens = "7".repeat(400);
    // Too long for a number, such an octal number came out as .inf before, and does so still: it is not read as
    // decimal and written as another number, which a second save would change again.
    const text = `%YAML 1.1\n---\noct: 0${sevens}\nneg: -0${sevens}\nfits: 0777777777777777777777\ndec: 0${"9".repeat(20)}\nplain: ${BIG}\nhex: 0xfffffffffffffffff\nx: 1\n`;
    const after = `%YAML 1.1\n---\noct: .inf\nneg: -.inf\nfits: 01000000000000000000000\ndec: ${"9".repeat(20)}\nplain: ${BIG}\nhex: 0xfffffffffffffffff\nx: 5\n`;
    const out = setIn(text, "x", 5);
    expect(out).toBe(after);
    expect(setIn(setIn(out, "x", 1), "x", 5)).toBe(after);
  });

  it("the document is as it was after it is written: numbers, which can be compared as before", () => {
    const written = (model as unknown as { written?: (doc: ReturnType<typeof opened>) => string }).written;
    expect(written).toEqual(expect.any(Function));
    const doc = opened(TEXT);
    const before = JSON.stringify(doc.toJS());
    expect(written!(doc)).toContain(`a: ${BIG} # counted by hand\n`);
    expect((doc.toJS() as { a: unknown }).a).toBe(9007199254740992);
    expect(JSON.stringify(doc.toJS())).toBe(before);
    // A value changed in place since the file was read is the one that is written.
    (doc.get("a", true) as { value: unknown }).value = 2 ** 60;
    expect(written!(doc)).toContain(`a: ${2 ** 60} # counted by hand\n`);
  });
});
