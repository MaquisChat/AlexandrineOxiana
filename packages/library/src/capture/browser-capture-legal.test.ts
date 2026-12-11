/**
 * R415 d (FR-A11 review 2 M3): browser capture tests its legal basis with core's one `blank()`, so an
 * invisible basis (a zero-width space) is none — neither the request's nor the project's default is stored.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { OPEN_GOV, PASS, addSource, auditEvents, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { PolicyDeniedError, ProjectLockedError } from "../repo/errors.js";
import { seams } from "../repo/testing.js";
import { setProjectTimeZone } from "../repo/repo.js";
import type { WorkerClient } from "../worker-client.js";
import { createLinkCapture, type LinkCapture } from "./link-capture.js";
import { captureBrowserPage } from "./browser-capture.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-browser-legal-");
});
afterEach(async () => {
  vi.restoreAllMocks();
  delete seams.failAuditAppendFor;
  await kit.close();
});

const GOV = OPEN_GOV.replace("downloader]", "downloader, browser_capture]");
const PAGE = "https://example.org/privatepage";
const POST = "https://www.instagram.com/p/AbCdEf12345/";
const screenshotPng = tinyPng().toString("base64");
const NOTE = "This page was saved under the project's legal basis for social media, because none is set for web pages yet. Set one on the project's Governance screen in the app.";
const rules = (defaults: Record<string, string>) => GOV
  .replace("containsIdentifiable: false", "containsIdentifiable: true")
  .replace("requireLegalBasis: false", "requireLegalBasis: true\n  defaultLegalBasis: " + JSON.stringify(defaults));
const social = { "social-media": "secretPost" };
const both = { ...social, "web-page": "secretPage" };

describe("the basis of a new browser source", () => {
  it.each([
    { url: PAGE, defaults: both, given: "\u200b", basis: "secretPage", category: "web-page" },
    { url: PAGE, defaults: social, given: " ", basis: "secretPost", category: "social-media-borrowed" },
    { url: PAGE, defaults: { ...social, "web-page": "\u200b" }, given: "\u0300", basis: "secretPost", category: "social-media-borrowed" },
    { url: PAGE, defaults: { ...social, "web-page": "\ud800" }, given: " ", basis: "secretPost", category: "social-media-borrowed" },
    { url: PAGE, defaults: social, given: " secretGiven ", basis: "secretGiven", category: "given" },
    { url: POST, defaults: both, given: "", basis: "secretPost", category: "social-media" },
    { url: POST, defaults: both, given: " secretGiven ", basis: "secretGiven", category: "given" },
  ])("$url, $defaults, $given → $category, one governed change and no basis in its audit", async ({ url, defaults, given, basis, category }) => {
    const p = await makeProject(kit, rules(defaults), true);
    const before = await kit.repo.getGovernance(p.id);
    const count = (await auditEvents(kit, p)).length;
    // Neither the extracted platform nor injected audit details can choose the category.
    const input = { url, screenshotPng, legalBasis: given, extracted: { platform: url === PAGE ? "instagram" : "other", caption: "secretTitle" }, legalCategory: "secretFake" };
    const create = kit.repo.createSource.bind(kit.repo);
    vi.spyOn(kit.repo, "createSource").mockImplementation((id, draft, files, opts) => {
      const forged = { ...opts, auditDetails: { txn: "secretFake", legalCategory: "secretFake" }, legalCategory: "given" };
      return create(id, draft, files, forged);
    });
    const r = await captureBrowserPage(kit.repo, p.id, input);
    expect(r).toEqual({ sourceId: expect.any(String), status: "created", ...(category === "social-media-borrowed" ? { legalNote: NOTE } : {}) });
    const sf = await kit.repo.getSource(p.id, r.sourceId);
    expect(sf.source.type).toBe(url === PAGE ? "webpage" : "social-post");
    expect(sf.source.provenance.legal).toEqual({ status: "unknown", basis });
    expect(sf.source.provenance.identifiable).toBe(true);
    expect(await kit.repo.getGovernance(p.id)).toEqual(before);
    const events = (await auditEvents(kit, p)).slice(count);
    expect(JSON.stringify(events)).not.toMatch(/secret|privatepage|AbCdEf12345/);
    const created = events.filter((e) => e.details?.op === "source.create");
    expect(created.map((e) => e.action)).toEqual(["capture", "store"]);
    expect(created.map((e) => e.details?.legalCategory)).toEqual([category, category]);
    expect(created[0]!.details?.txn).toEqual(expect.any(String));
    expect(created[1]!.details?.txn).toBe(created[0]!.details?.txn);
  });

  it.each([PAGE, POST, "https://www.instagram.com./p/AbCdEf12345/", "https://M.YOUTUBE.COM%2E/watch?v=AbCdEf12345", "https://vm.tiktok.com。/AbCdEf12345/"])("no usable default for %s: one audited denial, no source", async (url) => {
    const p = await makeProject(kit, rules(url === PAGE ? {} : { "web-page": "secretPage" }), true);
    const count = (await auditEvents(kit, p)).length;
    await expect(captureBrowserPage(kit.repo, p.id, { url, screenshotPng })).rejects.toBeInstanceOf(PolicyDeniedError);
    expect(kit.repo.listSourceIds(p.id)).toEqual([]);
    const events = (await auditEvents(kit, p)).slice(count);
    expect(events).toMatchObject([{ action: "store", decision: { result: "deny" }, details: { op: "source.create", legalCategory: "none" } }]);
    expect(JSON.stringify(events)).not.toMatch(/secret|privatepage|AbCdEf12345/);
  });

  it.each([
    { host: "www.instagram.com.", platform: "instagram", basis: "secretPost" },
    { host: "www.instagram.com.example.org.", platform: "other", basis: "secretPage" },
  ])("classifies $host for storage without rewriting the downloader input or provenance", async ({ host, platform, basis }) => {
    const p = await makeProject(kit, rules(both), true);
    const url = "https://" + host + "/p/AbCdEf12345/";
    const captureUrl = vi.fn(async () => ({ status: "failed" }));
    const r = await captureBrowserPage(kit.repo, p.id, { url, screenshotPng }, { linkCapture: { captureUrl } as unknown as LinkCapture });
    expect(captureUrl).toHaveBeenCalledExactlyOnceWith(p.id, url, { transcribe: "project-default" });
    const { source } = await kit.repo.getSource(p.id, r.sourceId);
    expect(source.identifiers.platform).toBe(platform);
    expect(source.provenance.originalUrl).toBe(url);
    expect(source.provenance.legal.basis).toBe(basis);
  });

  it.each(['consent:\n  defaultLegalBasis: { web-page: "privateSecret"\n', 'consent:\n  requireLegalBasis: "privateSecret"\n'])("invalid governance %# exposes no diagnostic in the refusal or audit", async (yaml) => {
    const p = await makeProject(kit, rules(both), true);
    await writeFile(join(kit.lib.root, p.folder, "governance.yaml"), yaml);
    const count = (await auditEvents(kit, p)).length;
    const reason = "Policy could not be evaluated";
    await expect(captureBrowserPage(kit.repo, p.id, { url: PAGE, screenshotPng, legalBasis: "secretGiven" })).rejects.toMatchObject({ reason, action: "capture" });
    expect(kit.repo.listSourceIds(p.id)).toEqual([]);
    const events = (await auditEvents(kit, p)).slice(count);
    expect(events).toMatchObject([{ action: "capture", decision: { result: "deny", reason }, details: { op: "source.create", legalCategory: "given" } }]);
    expect(JSON.stringify(events)).not.toMatch(/secret|privatepage|governance\.yaml/iu);
  });

  it.each([PAGE, POST, "https://www.instagram.com/photographer/"])("malformed defaults authorize neither download nor browser storage of %s", async (url) => {
    const p = await makeProject(kit, rules({ "web-page": "\ud800", "social-media": "secret\udfff" }), true);
    const submit = vi.fn().mockRejectedValue(new Error("unexpected download"));
    const linkCapture = createLinkCapture({ repo: kit.repo, worker: { submit } as unknown as WorkerClient });
    await expect(captureBrowserPage(kit.repo, p.id, { url, screenshotPng }, { linkCapture })).rejects.toBeInstanceOf(PolicyDeniedError);
    expect(submit).not.toHaveBeenCalled();
    expect(kit.repo.listSourceIds(p.id)).toEqual([]);
    expect((await auditEvents(kit, p)).at(-1)).toMatchObject({ action: "store", decision: { result: "deny" }, details: { op: "source.create", legalCategory: "none" } });
  });

  it("reads the default in force at store, even if it changed while the page was being prepared", async () => {
    const p = await makeProject(kit, rules(social), true);
    const { sha256 } = await kit.repo.getGovernance(p.id);
    const create = kit.repo.createSource.bind(kit.repo);
    vi.spyOn(kit.repo, "createSource").mockImplementationOnce(async (...args) => {
      await kit.repo.setGovernance(p.id, rules(both), { baseSha256: sha256, reason: "Set a page default" });
      return create(...args);
    });
    const r = await captureBrowserPage(kit.repo, p.id, { url: PAGE, screenshotPng });
    expect(r).not.toHaveProperty("legalNote");
    expect((await kit.repo.getSource(p.id, r.sourceId)).source.provenance.legal.basis).toBe("secretPage");
  });

  it("a lock and unlock before the store still stop this capture", async () => {
    const p = await makeProject(kit, rules(social), true);
    const create = kit.repo.createSource.bind(kit.repo);
    vi.spyOn(kit.repo, "createSource").mockImplementationOnce(async (...args) => {
      await kit.repo.lockProject(p.id);
      await kit.repo.unlockProject(p.id, PASS);
      return create(...args);
    });
    await expect(captureBrowserPage(kit.repo, p.id, { url: PAGE, screenshotPng })).rejects.toBeInstanceOf(ProjectLockedError);
    expect(kit.repo.listSourceIds(p.id)).toEqual([]);
  });

  it("an audit append failure rolls the borrowed capture back", async () => {
    const p = await makeProject(kit, rules(social), true);
    const before = await auditEvents(kit, p);
    seams.failAuditAppendFor = p.id;
    await expect(captureBrowserPage(kit.repo, p.id, { url: PAGE, screenshotPng })).rejects.toThrow("simulated audit append failure");
    expect(kit.repo.listSourceIds(p.id)).toEqual([]);
    expect(await auditEvents(kit, p)).toEqual(before);
  });

  it("a merged post keeps its own provenance and the downloader never receives a page default", async () => {
    const p = await makeProject(kit, rules(both), true);
    const post = await addSource(kit, p, { type: "social-post", title: "Post", identifiable: true });
    const captureUrl = vi.fn(async () => ({ status: "duplicate", sourceId: post.source.id }));
    const r = await captureBrowserPage(kit.repo, p.id, { url: POST, screenshotPng }, { linkCapture: { captureUrl } as unknown as LinkCapture });
    expect(captureUrl).toHaveBeenCalledWith(p.id, POST, { transcribe: "project-default" });
    expect(r.status).toBe("merged");
    expect(r).not.toHaveProperty("legalNote");
    expect((await kit.repo.getSource(p.id, r.sourceId)).source.provenance).toEqual(post.source.provenance);
  });
});

describe("browser capture: a blank legal basis is none (R415 d)", () => {
  it.each(["\u200b".repeat(1999) + "\u{E0100}x", "\u200b".repeat(2000) + "x", "\ud800", "text\udfff"])("a blank after clipping or malformed basis %# reaches neither downloader nor store", async (legalBasis) => {
    const p = await makeProject(kit, rules({}), true);
    const captureUrl = vi.fn(async () => ({ status: "failed" }));
    await expect(captureBrowserPage(kit.repo, p.id, { url: POST, screenshotPng, legalBasis }, { linkCapture: { captureUrl } as unknown as LinkCapture })).rejects.toBeInstanceOf(PolicyDeniedError);
    expect(captureUrl).toHaveBeenCalledExactlyOnceWith(p.id, POST, { transcribe: "project-default" });
    expect(kit.repo.listSourceIds(p.id)).toEqual([]);
  });

  it("preserves a whole pair and drops a split pair at the legal basis limit", async () => {
    const p = await makeProject(kit, rules({}), true);
    const basis = "a".repeat(1997) + "🌍";
    const r = await captureBrowserPage(kit.repo, p.id, { url: PAGE, screenshotPng, legalBasis: basis + "🌍" });
    expect((await kit.repo.getSource(p.id, r.sourceId)).source.provenance.legal.basis).toBe(basis);
  });

  it("a zero-width-space basis in the request is not stored", async () => {
    const open = await makeProject(kit, GOV);
    const r = await captureBrowserPage(kit.repo, open.id, { url: "https://example.org/a", screenshotPng: tinyPng().toString("base64"), legalBasis: "​" });
    const sf = await kit.repo.getSource(open.id, r.sourceId);
    expect(sf.source.provenance.legal).toEqual({ status: "unknown" });
  });
  it("a zero-width-space project default is not stored; a real one is, trimmed", async () => {
    const blankDefault = await makeProject(kit, GOV.replace("requireLegalBasis: false", 'requireLegalBasis: false\n  defaultLegalBasis: { social-media: "\\u200b" }'));
    const r = await captureBrowserPage(kit.repo, blankDefault.id, { url: "https://example.org/b", screenshotPng: tinyPng().toString("base64") });
    expect((await kit.repo.getSource(blankDefault.id, r.sourceId)).source.provenance.legal).toEqual({ status: "unknown" });
    const r2 = await captureBrowserPage(kit.repo, blankDefault.id, { url: "https://example.org/c", screenshotPng: tinyPng().toString("base64"), legalBasis: "  public task  " });
    expect((await kit.repo.getSource(blankDefault.id, r2.sourceId)).source.provenance.legal).toEqual({ status: "unknown", basis: "public task" });
  });
});

describe("FR-807, decision 37 (c): a page joined to a downloaded source is labelled with the UTC day it was captured, saying so", () => {
  // Neither the project's time zone nor the computer's enters (R824) (at 10:30 UTC on 3 December it is the 4th in Kiritimati, the 2nd in Pago Pago).
  for (const c of [
    { what: "a Pago Pago computer, the project set to Pacific/Kiritimati", at: "2026-12-03T10:30:00.000Z", tz: "Pacific/Pago_Pago", zone: "Pacific/Kiritimati", day: "2026-12-03 UTC" },
    { what: "a Kiritimati computer, the project set to Pacific/Pago_Pago", at: "2026-12-03T10:30:00.000Z", tz: "Pacific/Kiritimati", zone: "Pacific/Pago_Pago", day: "2026-12-03 UTC" },
    { what: "a Chicago computer at 20:00 on 3 December", at: "2026-12-04T02:00:00.000Z", tz: "America/Chicago", zone: null, day: "2026-12-04 UTC" },
  ]) {
    it(`${c.what}: "page screenshot ${c.day}"`, async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(c.at) });
      onTestFinished(() => void vi.useRealTimers());
      kit.clock.now = new Date(c.at);
      await kit.reopen({ tz: c.tz });
      const p = await makeProject(kit, GOV);
      if (c.zone) await setProjectTimeZone(kit.repo, p.id, c.zone);
      const sf = await addSource(kit, kit.repo.getProject(p.id), { title: "A post" });
      // The downloader's part is stood in for: it names the source the page joins.
      const linkCapture = { captureUrl: async () => ({ status: "created", sourceId: sf.source.id }) } as unknown as LinkCapture;
      const r = await captureBrowserPage(kit.repo, p.id, { url: "https://example.org/post", screenshotPng: tinyPng().toString("base64") }, { linkCapture });
      expect(r.status).toBe("merged");
      const shot = (await kit.repo.getSource(p.id, sf.source.id)).assets.find((a) => a.kind === "screenshot")!;
      expect(shot.path.slice(shot.path.lastIndexOf("/") + 1)).toMatch(new RegExp(` - page screenshot ${c.day}\\.png$`, "u"));
    });
  }
});

describe("FR-807: a browser capture reads the repository's clock, once, for what it stores and what it labels", () => {
  it("the page's label day and the stored instants come from the repository's clock, not the real one", async () => {
    const at = "2026-12-04T02:00:00.000Z"; // 20:00 on 3 December in Chicago, the 4th in UTC; the real clock is elsewhere
    kit.clock.now = new Date(at);
    await kit.reopen({ tz: "America/Chicago" });
    const p = await makeProject(kit, GOV);
    const sf = await addSource(kit, kit.repo.getProject(p.id), { title: "A post" });
    const linkCapture = { captureUrl: async () => ({ status: "created", sourceId: sf.source.id }) } as unknown as LinkCapture;
    const r = await captureBrowserPage(kit.repo, p.id, { url: "https://example.org/post", screenshotPng: tinyPng().toString("base64") }, { linkCapture });
    expect(r.status).toBe("merged");
    const shot = (await kit.repo.getSource(p.id, sf.source.id)).assets.find((a) => a.kind === "screenshot")!;
    expect(shot.path.slice(shot.path.lastIndexOf("/") + 1)).toMatch(/ - page screenshot 2026-12-04 UTC\.png$/u);
    // A page captured on its own: its source's capture instant is the same clock's.
    const own = await captureBrowserPage(kit.repo, p.id, { url: "https://example.org/other", screenshotPng: tinyPng().toString("base64") });
    expect((await kit.repo.getSource(p.id, own.sourceId!)).source.provenance.capturedAt).toBe(at);
  });
});
