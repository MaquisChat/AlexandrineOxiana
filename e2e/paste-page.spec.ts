import type { Locator } from "@playwright/test";
import type { SourceFile } from "../packages/core/src/model/source.js";
import { WEB_PAGE_BASIS_LABEL } from "../packages/shared/src/api/governance.js";
import { PAGE_CAPTURE_TEXT as t } from "../packages/shared/src/api/page-capture.js";
import type { ToolsResponse } from "../packages/shared/src/api/tools.js";
import { APP_ORIGIN, expect, libraryWithProject, test as base, type AppHarness, type Page } from "./fixtures.js";
import { PASTED_AUTHOR, PASTED_PUBLICATION_DATE, PASTED_RARE_WORD, PASTED_TITLE, startPastedSite } from "./pasted-site.js";

const WEB_BASIS = "Public task for synthetic web research";
const COPY_NOTICE = "While this job runs, the app keeps a temporary, unencrypted copy in a private folder on this computer. It removes the copy when the job ends or you lock the project.";
// R1060 and R1068: name the committed files and report only what the result establishes.
const SAVED = [t.picture, t.pdf, t.html];
const BLOCKED = "Some parts of the page were blocked.";

const test = base.extend<{ site: Awaited<ReturnType<typeof startPastedSite>> }>({
  site: async ({}, use) => {
    const site = await startPastedSite();
    try {
      await use(site);
    } finally {
      await site.close();
    }
  },
  pastedPagePort: async ({ site }, use) => use(site.port),
  // FR-991: the /tools handler of openCapture may still be reading an answer when a test ends; its routes are
  // taken off the page before the context closes, and what a handler still running throws after that is dropped.
  page: async ({ page }, use) => {
    await use(page);
    await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
  },
});

test.skip(({ browserName }) => browserName !== "chromium", "The pasted-page rehearsal runs in Chromium.");

async function openCapture(app: AppHarness, page: Page, rules: "off" | "on" | "social-only") {
  // The service fixture supplies a local browser. Reflect it in the existing catalogue entry
  // so the UI never needs a download. All capture, status and source traffic goes to the service.
  await page.route(`${app.baseUrl}/tools`, async route => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch({ maxRedirects: 0 });
    if (!response.ok()) return route.fulfill({ response });
    const catalogue = await response.json() as ToolsResponse;
    const browser = catalogue.tools.find(tool => tool.id === "page-browser");
    if (!browser) throw new Error("The tool catalogue is missing page-browser");
    Object.assign(browser, { installed: true, managed: true, usable: true, updateAvailable: false });
    await route.fulfill({ response, json: catalogue });
  });
  const { projectId } = await libraryWithProject(app, page, {
    library: "Pasted pages library",
    project: "Marsh survey",
    passphrase: "Synthetic project passphrase",
    governanceYaml: `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: true
encryption:
  atRest: required
processing:
  metadata_lookup: []
captureMethods: [${rules === "off" ? "manual_upload" : "page_fetch"}]
consent:
  requireLegalBasis: true
  defaultLegalBasis:
    social-media: Public task for synthetic post research
${rules === "social-only" ? "" : `    web-page: ${WEB_BASIS}`}
`,
  });
  const capture = page.getByRole("link", { name: "Capture from the web" });
  await capture.click();
  const panel = page.getByRole("region", { name: t.heading, exact: true });
  return {
    projectId, panel, capture,
    address: panel.getByRole("textbox", { name: t.label, exact: true }),
    basis: panel.getByRole("textbox", { name: t.legalBasis, exact: true }),
    save: panel.getByRole("button", { name: t.save, exact: true }),
  };
}

async function sources(app: AppHarness, projectId: string) {
  const result = await app.api<{ total: number; items: { id: string }[] }>("GET", `/projects/${projectId}/sources`);
  expect(result.status).toBe(200);
  return result.body;
}

async function expectSavedParts(panel: Locator, expected: string[]) {
  const saved = panel.getByRole("link", { name: t.show, exact: true });
  const failure = panel.getByRole("alert").filter({ visible: true });
  await expect(saved.or(failure).first(), "Wait for a saved capture or a failure alert").toBeVisible({ timeout: 60_000 });
  expect(await failure.allInnerTexts(), "The capture showed a failure alert").toEqual([]);
  expect(await panel.getByRole("listitem").allInnerTexts()).toEqual(expected);
}

test("opt in, save the article, open its picture and PDF and find it by a body word", async ({ app, page, site }) => {
  const { projectId, panel, capture, address, basis, save } = await openCapture(app, page, "off");
  const back = page.getByRole("link", { name: "Back to library" });

  await test.step("Governance requires a reason to allow pasted addresses", async () => {
    await expect(panel.getByText(t.off, { exact: true })).toBeVisible();
    await expect(address).toHaveCount(0);
    await back.click();
    await page.getByRole("link", { name: "Governance and records" }).click();
    const methods = page.getByRole("region", { name: "Capture methods" });
    const pasted = methods.getByRole("checkbox", { name: /^Pasted addresses:/ });
    await expect(pasted).not.toBeChecked();
    await expect(methods.getByText(COPY_NOTICE, { exact: true })).toBeVisible();
    await expect(methods.getByRole("textbox", { name: WEB_PAGE_BASIS_LABEL, exact: true })).toHaveValue(WEB_BASIS);
    await pasted.click();
    const reason = page.getByRole("dialog", { name: "Record a reason" });
    await reason.getByRole("textbox", { name: "Reason", exact: true }).fill("Save public field reports for the survey");
    await reason.getByRole("textbox", { name: "Approved by", exact: true }).fill("Mira Vale");
    await reason.getByRole("button", { name: "Record reason" }).click();
    await expect(pasted).toBeChecked();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
    await back.click();
    await capture.click();
  });

  await test.step("the page loads its lazy image but cannot reach the second server", async () => {
    await address.fill(site.article);
    await expect(basis).toHaveCount(0);
    const [start] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && r.url() === `${app.baseUrl}/projects/${projectId}/page-capture`),
      save.click(),
    ]);
    expect(start.status()).toBe(202);
    expect(start.request().postDataJSON()).toEqual({ url: site.article });
    await expectSavedParts(panel, [...SAVED, BLOCKED]);
    await expect(panel.getByText(BLOCKED, { exact: true })).toBeVisible();
    expect(site.lazyRequests()).toBeGreaterThan(0);
    expect(site.privateRequests()).toBe(0);
  });

  await test.step("the web-page default and the declared article details are stored with the originals", async () => {
    const list = await sources(app, projectId);
    expect(list.total).toBe(1);
    const sourceId = list.items[0]!.id;
    // Text is derived after capture, so wait for its own commit before searching.
    await expect.poll(async () => {
      const record = await app.api<SourceFile>("GET", `/projects/${projectId}/sources/${sourceId}`);
      expect(record.status).toBe(200);
      const { source, assets, fieldEvidence } = record.body;
      return {
        type: source.type, issued: source.issued,
        method: source.provenance.captureMethod, basis: source.provenance.legal.basis,
        assets: assets.map(({ kind, role, encrypted }) => ({ kind, role, encrypted })),
        declarations: fieldEvidence.map(e => [e.field, e.quote, e.source.provider]),
      };
    }).toEqual({
      type: "webpage", issued: PASTED_PUBLICATION_DATE, method: "page_fetch", basis: WEB_BASIS,
      assets: expect.arrayContaining(["screenshot", "page-pdf", "html-snapshot", "page-text"].map(kind =>
        ({ kind, encrypted: true, role: kind === "page-text" ? "derived" : "original" }))),
      declarations: expect.arrayContaining([
        ["/title", PASTED_TITLE, "page-declared"],
        ["/creators", PASTED_AUTHOR, "page-declared"],
        ["/issued", PASTED_PUBLICATION_DATE, "page-declared"],
      ]),
    });
  });

  await test.step("Show it in the library opens the picture and Read the PDF opens the rendered article", async () => {
    await panel.getByRole("link", { name: t.show }).click();
    const details = page.getByRole("region", { name: "Source details" });
    await expect(details.getByRole("heading", { name: PASTED_TITLE, exact: true })).toBeVisible();
    await expect(details.getByText("Fen, Talia", { exact: true })).toBeVisible();
    await expect(details.getByText(PASTED_PUBLICATION_DATE, { exact: true })).toBeVisible();
    const picture = details.getByRole("img", { name: /^Page screenshot:/ });
    await expect(picture).toBeVisible();
    const size = await picture.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      return { width: img.naturalWidth, height: img.naturalHeight };
    });
    // Allow room for a scrollbar in the 1280 × 800 viewport. The lazy image is below the fold.
    expect(size.width).toBeGreaterThanOrEqual(1200);
    expect(size.width).toBeLessThanOrEqual(1280);
    expect(size.height).toBeGreaterThan(800);
    await details.getByRole("link", { name: "Read the PDF", exact: true }).click();
    const first = page.getByRole("region", { name: /^Page 1 of / });
    await expect(first.locator("canvas")).toBeVisible();
    await expect(first.locator(".ao-reader-text-layer")).toContainText(PASTED_RARE_WORD);
  });

  await test.step("a word found only in the body brings the page back into the search results", async () => {
    await back.click();
    const search = page.getByRole("searchbox", { name: "Search sources" });
    const article = page.getByRole("table", { name: "Sources" }).getByRole("button", { name: PASTED_TITLE, exact: true });
    await expect(article).toBeVisible();
    await search.fill("absentmarshword");
    await expect(page.getByText("0 sources", { exact: true })).toBeVisible();
    await expect(article).toHaveCount(0);
    await search.fill(PASTED_RARE_WORD);
    await expect(article).toBeVisible();
    expect(site.privateRequests()).toBe(0);
  });
});

test("a short 403 page is saved with the status and a link to the browser extension", async ({ app, page, site }) => {
  const { projectId, panel, address, save } = await openCapture(app, page, "on");
  await address.fill(site.consent);
  await save.click();
  await expectSavedParts(panel, [
    ...SAVED, t.errorStatus.replace("{status}", "403"), t.looksBlocked,
  ]);
  const extension = panel.getByRole("link", { name: "use the browser extension", exact: true });
  await expect(extension).toBeVisible();
  await expect(extension).toHaveAttribute("href", "/settings/extension");

  const list = await sources(app, projectId);
  expect(list.total).toBe(1);
  expect(list.items).toHaveLength(1);
  const sourceId = list.items[0]!.id;
  // Text extraction commits separately after the saved result appears.
  await expect.poll(async () => {
    const record = await app.api<SourceFile>("GET", `/projects/${projectId}/sources/${sourceId}`);
    expect(record.status).toBe(200);
    return record.body.assets.map(({ kind, role, encrypted, derivation }) => ({
      kind, role, encrypted, method: derivation?.params.method,
    }));
  }).toContainEqual({ kind: "page-text", role: "derived", encrypted: true, method: "whole-page" });
});

test("Stop while the page is still loading leaves no source", async ({ app, page, site }) => {
  const { projectId, panel, address, save } = await openCapture(app, page, "on");
  await address.fill(site.slow);
  await save.click();
  await expect.poll(site.slowRequests).toBeGreaterThan(0);
  await expect(panel.getByText(t.opening, { exact: true })).toBeVisible();
  await expect(panel.getByText(COPY_NOTICE, { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: t.stop, exact: true }).click();
  await expect(panel.getByRole("alert")).toHaveText(t.stopped);
  await expect(save).toBeEnabled();
  expect(await sources(app, projectId)).toMatchObject({ total: 0, items: [] });
});

test("a social-media default alone cannot authorize a pasted page", async ({ app, page, site }) => {
  const { projectId, panel, address, basis, save } = await openCapture(app, page, "social-only");
  const endpoint = new URL(`/projects/${projectId}/page-capture`, app.baseUrl);
  let capturePosts = 0;
  page.on("request", request => {
    if (request.method() !== "POST") return;
    const url = new URL(request.url());
    if (url.origin === endpoint.origin && url.pathname === endpoint.pathname) capturePosts += 1;
  });
  await address.fill(site.slow);
  await expect(basis).toHaveValue("");
  await save.click();
  await expect(panel.getByRole("alert")).toHaveText(t.legalRequired);
  await expect(basis).toBeFocused();

  // The form catches the omission locally. Verify the service also refuses before opening the page.
  const refusal = await fetch(endpoint, {
    method: "POST", redirect: "error",
    headers: { authorization: `Bearer ${app.token}`, origin: APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ url: site.slow }),
  });
  expect(refusal.status).toBe(403);
  expect(await refusal.json()).toMatchObject({
    error: { code: "POLICY_DENIED", reason: "Record a legal basis for identifiable data before storing it" },
  });
  expect(site.slowRequests()).toBe(0);
  expect(await sources(app, projectId)).toMatchObject({ total: 0, items: [] });
  expect(capturePosts, "The form must reject the missing legal basis before posting").toBe(0);
});

// FR-991: the fixture that takes the routes off the page must not turn a test that closed its own page into a failure.
test("a test that closes its page itself still ends without an error", async ({ app, page }) => {
  await openCapture(app, page, "on");
  await page.close();
});
