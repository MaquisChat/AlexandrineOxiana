/**
 * R415 d (FR-A11 review 2 M3): the import's shared check reads the project's default legal basis with
 * core's one `blank()`, so an invisible one (a zero-width space) is none.
 *
 * FR-845: whether a new file is refused only because no default legal basis is set for it.
 */
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LOCATION_NEEDS_ENCRYPTION, LOCATION_REFUSAL, type Project } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPEN_GOV, auditEvents, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { ProjectLockedError } from "../repo/errors.js";
import type { MutateRequest } from "../repo/mutate.js";
import { whyRefused, wouldRefuse } from "../repo/repo.js";
import { missingDefaultBasis, onlyDefaultMissing, storeInputs } from "./common.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-import-common-");
});
afterEach(async () => {
  await kit.close();
});

const withDefault = (basis: string) => OPEN_GOV.replace("requireLegalBasis: false", `requireLegalBasis: false\n  defaultLegalBasis: { manual-upload: "${basis}" }`);

describe("storeInputs: a blank default legal basis is none (R415 d)", () => {
  it("a zero-width space, a filler or a lone combining mark gives no basis", async () => {
    for (const basis of ["\\u200b", "\\u3164", "\\u0301"]) {
      const p = await makeProject(kit, withDefault(basis));
      expect(await storeInputs(kit.repo, p.id), basis).toEqual({ identifiable: false });
    }
  });
  it("a real one is given, trimmed", async () => {
    const p = await makeProject(kit, withDefault("  consent (Art. 6(1)(a)) "));
    expect(await storeInputs(kit.repo, p.id)).toEqual({ identifiable: false, legalBasis: "consent (Art. 6(1)(a))" });
  });
});

/** A project as the "New project" box makes it: identifiable information, every rule at its default, no default legal basis. */
const USUAL = "consent:\n  requireLegalBasis: true\n";
/** The same rules where the project is not encrypted and may be so. */
const PLAIN = `${USUAL}identifiability:\n  pseudonymizeFileNames: false\nencryption:\n  atRest: optional\n`;
const NO_BASIS = "Record a legal basis for identifiable data before storing it";
const setRules = (p: Project, yaml: string) => writeFile(join(kit.lib.root, p.folder, "governance.yaml"), yaml);

describe("the rules' own reason, asked without an audit entry (FR-845)", () => {
  const file = (legalBasis?: string): MutateRequest[] => [
    { action: "capture", capture: { method: "manual_upload" } },
    { action: "store", store: { identifiable: true, hasLocation: false, ...(legalBasis ? { legalBasis } : {}) } },
  ];

  it("says the engine's sentence, or null when the file may come in; wouldRefuse says the same as yes or no; nothing is written", async () => {
    const p = await makeProject(kit, USUAL, true);
    const before = await auditEvents(kit, p);
    expect(await whyRefused(kit.repo, p.id, file())).toBe(NO_BASIS);
    expect(await wouldRefuse(kit.repo, p.id, file())).toBe(true);
    expect(await whyRefused(kit.repo, p.id, file("consent"))).toBeNull();
    expect(await wouldRefuse(kit.repo, p.id, file("consent"))).toBe(false);
    await setRules(p, "captureMethods: [");
    expect(await whyRefused(kit.repo, p.id, file("consent"))).toBe("Policy could not be evaluated");
    expect(await auditEvents(kit, p)).toEqual(before);
  });
});

describe("onlyDefaultMissing: a new file is refused only because no default legal basis is set for it (FR-845)", () => {
  const upload = { method: "manual_upload" as const };
  const missing = (p: Project, file: Parameters<typeof onlyDefaultMissing>[3] = upload, category = "manual-upload") => onlyDefaultMissing(kit.repo, p.id, category, file);

  it("is said for a usual project, for each kind of import, and writes nothing", async () => {
    const p = await makeProject(kit, USUAL, true);
    const before = await auditEvents(kit, p);
    expect(await missing(p)).toBe(true);
    expect(await missing(p, { method: "zotero_import" }, "zotero-import")).toBe(true);
    expect(await missing(p, { method: "refman_import" }, "refman-import")).toBe(true);
    expect(await missing(p, { method: "calibre_import" }, "calibre-import")).toBe(true);
    expect(await missing(p, { method: "device_import" }, "device-import")).toBe(true);
    expect(await auditEvents(kit, p)).toEqual(before);
  });

  it("is not said when a default stands, whatever else the rules refuse; one of invisible characters is none", async () => {
    const basis = (text: string) => `${USUAL}  defaultLegalBasis: { manual-upload: "${text}" }\n`;
    const p = await makeProject(kit, basis("consent"), true);
    expect(await missing(p)).toBe(false);
    await setRules(p, `${basis("consent")}captureMethods: [zotero_import]\n`);
    expect(await missing(p)).toBe(false);
    await setRules(p, basis("\\u200b"));
    expect(await missing(p)).toBe(true);
  });

  it("looks at the default of its own kind of import: one set for another kind does not count", async () => {
    const only = (category: string) => `${USUAL}  defaultLegalBasis: { ${category}: "consent" }\n`;
    const p = await makeProject(kit, only("manual-upload"), true);
    const both = async () => [await missing(p), await missing(p, { method: "zotero_import" }, "zotero-import")];
    expect(await both()).toEqual([false, true]);
    await setRules(p, only("zotero-import"));
    expect(await both()).toEqual([true, false]);
  });

  it("the mark never throws: for a project locked before it is worked out there is none, so the refusal itself is what is said", async () => {
    const p = await makeProject(kit, USUAL, true);
    expect(await missingDefaultBasis(kit.repo, p.id, "manual-upload", upload)).toBe("manual-upload");
    kit.repo.lockProject(p.id);
    await expect(missing(p)).rejects.toThrow(ProjectLockedError);
    expect(await missingDefaultBasis(kit.repo, p.id, "manual-upload", upload)).toBeUndefined();
  });

  it("is not said when the requirement is off, nor for a file that identifies nobody", async () => {
    const off = await makeProject(kit, "consent:\n  requireLegalBasis: false\n", true);
    expect(await missing(off)).toBe(false);
    const nobody = await makeProject(kit, `${USUAL}identifiability:\n  containsIdentifiable: false\n`, true);
    expect(await missing(nobody)).toBe(false);
    // A file that identifies a person whatever the project holds (a signed form): the default is missing for it.
    expect(await missing(nobody, { ...upload, identifiable: true })).toBe(true);
  });

  it("is not said when the rules cannot be read, or are not there", async () => {
    const p = await makeProject(kit, USUAL, true);
    await setRules(p, "captureMethods: [");
    expect(await missing(p)).toBe(false);
    await rm(join(kit.lib.root, p.folder, "governance.yaml"));
    expect(await missing(p)).toBe(false);
  });

  it("is not said while a protocol number is missing or an approval has not started; once that is settled, it is", async () => {
    const p = await makeProject(kit, `profiles: [irb]\n${USUAL}`, true);
    expect(await missing(p)).toBe(false);
    await setRules(p, `profiles: [irb]\n${USUAL}protocol:\n  number: "2026-17"\n  approvedFrom: "2026-11-12"\n`);
    expect(await missing(p)).toBe(false);
    kit.clock.now = new Date("2026-11-12T09:30:00.000Z");
    expect(await missing(p)).toBe(true);
  });

  it("is not said where this way of adding files is switched off", async () => {
    const p = await makeProject(kit, `${USUAL}captureMethods: [zotero_import]\n`, true);
    expect(await missing(p)).toBe(false);
    expect(await missing(p, { method: "zotero_import" }, "zotero-import")).toBe(true);
  });

  it("is not said for a photo refused for its location, basis or not, nor where the project must be encrypted and is not", async () => {
    const photo = { ...upload, hasLocation: true };
    const p = await makeProject(kit, PLAIN);
    const store = { identifiable: true, hasLocation: true, legalBasis: "consent" };
    expect(await whyRefused(kit.repo, p.id, [{ action: "store", store }])).toBe(LOCATION_NEEDS_ENCRYPTION);
    expect(await missing(p)).toBe(true); // a file without a location, in the same project
    expect(await missing(p, photo)).toBe(false);
    expect(await missing(p, { ...photo, locationUnread: true })).toBe(false);
    await setRules(p, PLAIN.replace("atRest: optional", 'atRest: "off"'));
    expect(await whyRefused(kit.repo, p.id, [{ action: "store", store }])).toBe(LOCATION_REFUSAL);
    expect(await missing(p)).toBe(true);
    expect(await missing(p, photo)).toBe(false);
    // Where the rules keep locations, the default is all that is missing for the photo too.
    await setRules(p, `${PLAIN}sharing:\n  locationMetadata: keep\n`);
    expect(await missing(p, photo)).toBe(true);
    await setRules(p, PLAIN.replace("atRest: optional", "atRest: required"));
    expect(await missing(p)).toBe(false);
  });
});
