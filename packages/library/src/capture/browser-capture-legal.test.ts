/**
 * R415 d (FR-A11 review 2 M3): browser capture tests its legal basis with core's one `blank()`, so an
 * invisible basis (a zero-width space) is none — neither the request's nor the project's default is stored.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { OPEN_GOV, addSource, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { setProjectTimeZone } from "../repo/repo.js";
import type { LinkCapture } from "./link-capture.js";
import { captureBrowserPage } from "./browser-capture.js";

let kit: Kit;
beforeEach(async () => {
  kit = await makeKit("ao-browser-legal-");
});
afterEach(async () => {
  await kit.close();
});

const GOV = OPEN_GOV.replace("downloader]", "downloader, browser_capture]");

describe("browser capture: a blank legal basis is none (R415 d)", () => {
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

describe("FR-807: a page joined to a downloaded source is labelled with the day it was captured as the researcher reads it", () => {
  for (const c of [
    { what: "a Chicago computer at 20:00 on 3 December", at: "2026-12-04T02:00:00.000Z", tz: "America/Chicago", zone: null, day: "2026-12-03" },
    { what: "an Auckland computer at 08:00 on 4 December", at: "2026-12-03T19:00:00.000Z", tz: "Pacific/Auckland", zone: null, day: "2026-12-04" },
    { what: "a Chicago computer, the project set to Pacific/Auckland", at: "2026-12-04T02:00:00.000Z", tz: "America/Chicago", zone: "Pacific/Auckland", day: "2026-12-04" },
    { what: "a Chicago computer at the spring change", at: "2027-03-14T07:59:57.000Z", tz: "America/Chicago", zone: null, day: "2027-03-14" },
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
    const at = "2026-12-04T02:00:00.000Z"; // 20:00 on 3 December in Chicago; the real clock is elsewhere
    kit.clock.now = new Date(at);
    await kit.reopen({ tz: "America/Chicago" });
    const p = await makeProject(kit, GOV);
    const sf = await addSource(kit, kit.repo.getProject(p.id), { title: "A post" });
    const linkCapture = { captureUrl: async () => ({ status: "created", sourceId: sf.source.id }) } as unknown as LinkCapture;
    const r = await captureBrowserPage(kit.repo, p.id, { url: "https://example.org/post", screenshotPng: tinyPng().toString("base64") }, { linkCapture });
    expect(r.status).toBe("merged");
    const shot = (await kit.repo.getSource(p.id, sf.source.id)).assets.find((a) => a.kind === "screenshot")!;
    expect(shot.path.slice(shot.path.lastIndexOf("/") + 1)).toMatch(/ - page screenshot 2026-12-03\.png$/u);
    // A page captured on its own: its source's capture instant is the same clock's.
    const own = await captureBrowserPage(kit.repo, p.id, { url: "https://example.org/other", screenshotPng: tinyPng().toString("base64") });
    expect((await kit.repo.getSource(p.id, own.sourceId!)).source.provenance.capturedAt).toBe(at);
  });
});
