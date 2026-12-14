import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auditEvents, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { PolicyDeniedError, ProjectLockedError } from "../repo/errors.js";
import * as repository from "../repo/repo.js";
import { preflightPastedPage } from "../source-actions.js";
import { legalBasisFor, pastedPageBasis } from "./legal-basis.js";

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

it("pasted pages take a visible given basis or their own default and never borrow", () => {
  expect(pastedPageBasis(both, " Given ")).toEqual({ category: "given", basis: "Given" });
  expect(pastedPageBasis(null)).toEqual({ category: "none" });
  for (const blank of ["\u200b\u0300\u2800", "\u202e", "\ud800", "text\udfff"]) {
    expect(pastedPageBasis(both, blank)).toEqual({ category: "web-page", basis: "Page" });
    expect(pastedPageBasis(policy({ "web-page": blank, "social-media": "Post" }), blank)).toEqual({ category: "none" });
  }
});

describe("pasted page preflight", () => {
  let kit: Kit;
  const url = "https://private.example/article?token=query-secret";
  const rules = (methods: string, defaults = "social-media: social-secret") =>
    `captureMethods: [${methods}]
identifiability: { containsIdentifiable: true }
consent: { requireLegalBasis: true, defaultLegalBasis: { ${defaults} } }
`;
  beforeEach(async () => { kit = await makeKit(); });
  afterEach(async () => { vi.restoreAllMocks(); await kit.close(); });

  it("refuses a locked project before either policy decision", async () => {
    const p = await makeProject(kit, rules("browser_capture"), true);
    kit.repo.lockProject(p.id);
    const before = await auditEvents(kit, p);
    await expect(preflightPastedPage(kit.repo, p.id, url)).rejects.toBeInstanceOf(ProjectLockedError);
    expect(await auditEvents(kit, p)).toEqual(before);
  });

  it.each([
    [rules("browser_capture, downloader"), undefined, "capture", "Capture method page_fetch is not enabled for this project"],
    [rules("page_fetch") + "protocol: { platforms: [youtube] }", "given-secret", "capture", "Platform other is outside approved protocol scope"],
    [rules("page_fetch"), "\u200b", "store", "Record a legal basis for identifiable data before storing it"],
  ])("checks permission before storage, auditing only one private refusal %#", async (yaml, given, action, reason) => {
    const p = await makeProject(kit, yaml, true);
    const before = (await auditEvents(kit, p)).length;
    const refusal = preflightPastedPage(kit.repo, p.id, url, given);
    await expect(refusal).rejects.toBeInstanceOf(PolicyDeniedError);
    await expect(refusal).rejects.toMatchObject({ action, reason });
    const events = (await auditEvents(kit, p)).slice(before);
    expect(events).toMatchObject([{ action, decision: { result: "deny" }, details: { op: "capture.preflight" } }]);
    expect(JSON.stringify(events)).not.toMatch(/private\.example|query-secret|given-secret|social-secret/);
  });

  it("honours a revocation queued between the capture and store checks", async () => {
    const p = await makeProject(kit, rules("page_fetch"), true);
    const { sha256 } = await kit.repo.getGovernance(p.id);
    // setGovernance reads the rules before joining the write queue. Finish the edit
    // after capture is allowed and before preflight can request the store decision.
    const authorize = repository.authorizeProcessing;
    vi.spyOn(repository, "authorizeProcessing").mockImplementationOnce(async (...args) => {
      expect(args[2].action).toBe("capture");
      const allowed = await authorize(...args);
      await kit.repo.setGovernance(p.id, rules(""), { baseSha256: sha256 });
      return allowed;
    });
    const check = preflightPastedPage(kit.repo, p.id, url, "given-secret");
    await expect(check).rejects.toMatchObject({ action: "capture", reason: "Capture method page_fetch is not enabled for this project" });
    const events = (await auditEvents(kit, p)).filter((e) => e.details?.op === "capture.preflight");
    expect(events).toMatchObject([{ action: "capture", decision: { result: "deny" }, details: { legalCategory: "given" } }]);
    expect(JSON.stringify(events)).not.toMatch(/private\.example|query-secret|given-secret|social-secret/);
  });

  it("returns the chosen basis without auditing either allow", async () => {
    const p = await makeProject(kit, rules("page_fetch", 'web-page: " Page ", social-media: Post'), true);
    const before = await auditEvents(kit, p);
    await expect(preflightPastedPage(kit.repo, p.id, url)).resolves.toEqual({ basis: "Page", category: "web-page" });
    await expect(preflightPastedPage(kit.repo, p.id, url, " Given ")).resolves.toEqual({ basis: "Given", category: "given" });
    expect(await auditEvents(kit, p)).toEqual(before);
  });
});
