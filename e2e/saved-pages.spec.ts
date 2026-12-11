import { readFile } from "node:fs/promises";
import { WEB_PAGE_BASIS_BORROWED_TEXT } from "../packages/shared/src/api/governance.js";
import { EXTENSION_ORIGIN, OPEN_RULES, expect, libraryWithProject, pairExtension, test, type AppHarness } from "./fixtures.js";

const TITLE = "Measuring the Spring Tide";
const AUTHOR = "Mira Vale";
const SITE = "The Estuary Journal";
const BODY_WORD = "nerithoscope";
const SOCIAL_BASIS = "Public task for social-media research";
const WEB_BASIS = "Public task for collecting web pages";
const RULES = OPEN_RULES + `captureMethods: [browser_capture]
consent:
  requireStatus: true
  requireLegalBasis: true
  defaultLegalBasis:
    social-media: ${SOCIAL_BASIS}
`;

const LEGAL_NOTE = "This page was saved under the project's legal basis for social media, because none is set for web pages yet. Set one on the project's Governance screen in the app.";
const GOVERNANCE_WARNING = "Web pages saved with the browser extension are recorded under the social-media basis above, because no basis for web pages is set. The extension says so with each page. Set a basis for web pages to stop this.";
const WEB_BASIS_LABEL = "Default legal basis for web pages saved with the browser extension (recorded with each page that gives none)";
const SOCIAL_BASIS_LABEL = "Default legal basis for social-media captures (recorded with each capture that gives none)";
const EVIDENCE_NAME = "the details the page declares";

async function savePage(app: AppHarness, token: string, projectId: string, url: string, html: string) {
  const response = await fetch(`${app.baseUrl}/capture/browser`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      origin: EXTENSION_ORIGIN,
      "content-type": "application/json",
    },
    body: JSON.stringify({ projectId, url, html, alsoDownload: false }),
  });
  const body = await response.text();
  expect(response.status, body).toBe(200);
  const saved = JSON.parse(body) as { sourceId: string; status: string; legalNote?: string };
  expect(saved.status).toBe("created");
  return saved;
}

test("a saved page is searchable and the borrowed-basis notices clear when its own default is set", async ({ page, app }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "This scenario uses the Chromium extension origin");
  const { projectId } = await libraryWithProject(app, page, {
    library: "Saved pages library",
    project: "Estuary research",
    governanceYaml: RULES,
  });
  const token = await pairExtension(app);
  const html = await readFile(new URL("../tests/fixtures/pages/article.html", import.meta.url), "utf8");
  const globalNotice = page.getByRole("status").getByText(WEB_PAGE_BASIS_BORROWED_TEXT, { exact: true });
  const governanceWarning = page.getByText(GOVERNANCE_WARNING, { exact: true });

  const sourceId = await test.step("saving from the paired extension reports the borrowed basis", async () => {
    const saved = await savePage(app, token, projectId, "https://estuary.example.invalid/spring-tide", html);
    expect(saved.legalNote).toBe(LEGAL_NOTE);
    await expect(globalNotice).toBeVisible();
    return saved.sourceId;
  });

  await test.step("a search for a body word finds the page and its details show the declared evidence", async () => {
    // Page-text is derived asynchronously after the save answers. Wait for that work before searching.
    await expect.poll(async () => {
      const result = await app.api<{ assets: Array<{ kind: string }> }>("GET", `/projects/${projectId}/sources/${sourceId}`);
      return result.body.assets?.map((asset) => asset.kind);
    }).toContain("page-text");
    await page.reload();
    const search = page.getByRole("searchbox", { name: "Search sources" });
    const source = page.getByRole("table", { name: "Sources" }).getByRole("button", { name: TITLE, exact: true });
    await expect(source).toBeVisible();
    await search.fill("absentword");
    await expect(page.getByText("0 sources", { exact: true })).toBeVisible();
    await search.fill(BODY_WORD);
    await source.click();

    const details = page.getByRole("region", { name: "Source details" });
    await expect(details.getByRole("heading", { name: TITLE, exact: true })).toBeVisible();
    await expect(details.getByText("Vale, Mira", { exact: true })).toBeVisible();
    await expect(details.getByText(SITE, { exact: true })).toBeVisible();
    const declaredFields = [
      ["Title", TITLE],
      ["Creators", AUTHOR],
      ["Container (journal or site name)", SITE],
    ] as const;
    for (const [field, value] of declaredFields) {
      await details.getByRole("button", { name: `${field}: Single source`, exact: true }).click();
      const check = page.getByRole("dialog", { name: `${field}: evidence`, exact: true });
      const evidence = check.getByRole("list", { name: `Evidence for ${field}` }).getByRole("listitem");
      await expect(evidence.getByText(EVIDENCE_NAME, { exact: true })).toBeVisible();
      await expect(evidence).toContainText(value);
      await check.getByRole("button", { name: "Close", exact: true }).click();
    }
    await details.getByRole("button", { name: "Close", exact: true }).click();
  });

  await test.step("recording and saving a web-page default clears both notices", async () => {
    await page.getByRole("link", { name: "Governance and records" }).click();
    await expect(governanceWarning).toBeVisible();
    const webSources = page.getByRole("group", { name: "How sources may come in from the web" });
    await expect(webSources.getByRole("textbox", { name: SOCIAL_BASIS_LABEL, exact: true })).toHaveValue(SOCIAL_BASIS);
    const basis = webSources.getByRole("textbox", { name: WEB_BASIS_LABEL, exact: true });
    await expect(basis).toHaveValue("");
    await basis.fill(WEB_BASIS);
    await basis.press("Tab");
    const reason = page.getByRole("dialog", { name: "Record a reason" });
    await expect(reason).toContainText(`Setting the default legal basis for web pages to “${WEB_BASIS}”`);
    await reason.getByRole("textbox", { name: "Reason", exact: true }).fill("Document the approved basis for saving study sources");
    await reason.getByRole("textbox", { name: "Approved by", exact: true }).fill("Mira Vale");
    await reason.getByRole("button", { name: "Record reason" }).click();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
    await expect(governanceWarning).toBeHidden();
    await page.getByRole("link", { name: "Back to library" }).click();
    await expect(page.getByRole("searchbox", { name: "Search sources" })).toBeVisible();
    await expect(globalNotice).toBeHidden();
  });

  await test.step("a second page is created without the borrowed-basis note", async () => {
    const saved = await savePage(app, token, projectId, "https://estuary.example.invalid/next-tide", html);
    expect(saved).not.toHaveProperty("legalNote");
  });
});
