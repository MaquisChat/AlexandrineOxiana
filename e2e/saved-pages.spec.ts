import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { SourceFile } from "../packages/core/src/model/source.js";
import { PAGE_DECLARED_EVIDENCE_NAME } from "../packages/core/src/verify/checks.js";
import {
  SOCIAL_MEDIA_BASIS_LABEL,
  WEB_PAGE_BASIS_BORROWED_TEXT,
  WEB_PAGE_BASIS_CAPTURE_NOTE,
  WEB_PAGE_BASIS_GOVERNANCE_WARNING,
  WEB_PAGE_BASIS_LABEL,
  WEB_PAGE_BASIS_REASON_PREFIX,
} from "../packages/shared/src/api/governance.js";
import { PAGE_TEXT_TEXT } from "../packages/shared/src/api/sources.js";
import { APP_ORIGIN, EXTENSION_ORIGIN, OPEN_RULES, expect, gotoWhenQuiet, libraryWithProject, pairExtension, test, type AppHarness } from "./fixtures.js";
import { LIBRARY_DIR } from "./paths.js";

const TITLE = "Measuring the Spring Tide";
const AUTHOR = "Mira Vale";
const SITE = "The Estuary Journal";
const BODY_WORD = "nerithoscope";
const ARTICLE_FIXTURE = new URL("../tests/fixtures/pages/article.html", import.meta.url);
const OLDER_WORD = "pelagometer";
const DECLARED_DATE = "2024-03-25";
const EDITED_TITLE = "Tide measurements for the west bank";
const EDITED_CREATOR = { family: "Reed", given: "Avery", role: "author" } as const;
const SOCIAL_BASIS = "Public task for social-media research";
const WEB_BASIS = "Public task for collecting web pages";
const RULES = OPEN_RULES + `captureMethods: [browser_capture]
consent:
  requireStatus: true
  requireLegalBasis: true
  defaultLegalBasis:
    social-media: ${SOCIAL_BASIS}
`;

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
  const html = await readFile(ARTICLE_FIXTURE, "utf8");
  const globalNotice = page.getByRole("status").getByText(WEB_PAGE_BASIS_BORROWED_TEXT, { exact: true });
  const governanceWarning = page.getByText(WEB_PAGE_BASIS_GOVERNANCE_WARNING, { exact: true });

  const sourceId = await test.step("saving from the paired extension reports the borrowed basis", async () => {
    const saved = await savePage(app, token, projectId, "https://estuary.example.invalid/spring-tide", html);
    expect(saved.legalNote).toBe(WEB_PAGE_BASIS_CAPTURE_NOTE);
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
      await expect(evidence.getByText(PAGE_DECLARED_EVIDENCE_NAME, { exact: true })).toBeVisible();
      await expect(evidence).toContainText(value);
      await check.getByRole("button", { name: "Close", exact: true }).click();
    }
    await details.getByRole("button", { name: "Close", exact: true }).click();
  });

  await test.step("recording and saving a web-page default clears both notices", async () => {
    await page.getByRole("link", { name: "Governance and records" }).click();
    await expect(governanceWarning).toBeVisible();
    const webSources = page.getByRole("group", { name: "How sources may come in from the web" });
    await expect(webSources.getByRole("textbox", { name: SOCIAL_MEDIA_BASIS_LABEL, exact: true })).toHaveValue(SOCIAL_BASIS);
    const basis = webSources.getByRole("textbox", { name: WEB_PAGE_BASIS_LABEL, exact: true });
    await expect(basis).toHaveValue("");
    await basis.fill(WEB_BASIS);
    await basis.press("Tab");
    const reason = page.getByRole("dialog", { name: "Record a reason" });
    await expect(reason).toContainText(`${WEB_PAGE_BASIS_REASON_PREFIX}${WEB_BASIS}”`);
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

/**
 * Reproduces an ordinary HTML-only capture before page text and declared metadata were derived.
 * The service is stopped so the library's own store can write the archived snapshot and index.
 */
function plantOlderSavedPage(app: AppHarness, libraryPath: string, projectId: string, html: string): string {
  const helper = fileURLToPath(new URL("./plant-older-saved-page.mjs", import.meta.url));
  const result = spawnSync(process.execPath, ["--import", "tsx", helper], {
    cwd: LIBRARY_DIR,
    env: {
      ...process.env,
      AO_E2E_PLANT: JSON.stringify({
        root: app.root, configDir: app.configDir, libraryPath, projectId, html,
        editedTitle: EDITED_TITLE, editedCreator: EDITED_CREATOR,
      }),
    },
    encoding: "utf8",
    timeout: 60_000,
  });
  if (result.status !== 0) throw new Error(`Planting the older saved page failed: ${result.error ?? result.stderr}`);
  return result.stdout.trim();
}

test("the Library makes an older saved page searchable and records its declarations alongside researcher edits", async ({ page, app }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "This rehearsal runs in Chromium");
  const { libraryPath, projectId } = await libraryWithProject(app, page, {
    library: "Older saved pages library",
    project: "Estuary archive",
    governanceYaml: OPEN_RULES + "captureMethods: [browser_capture]\n",
  });
  const html = (await readFile(ARTICLE_FIXTURE, "utf8"))
    .replace(BODY_WORD, OLDER_WORD)
    .replace("</head>", `  <meta name="citation_publication_date" content="${DECLARED_DATE}">\n</head>`);
  let sourceId = "";
  await app.restart(async () => {
    sourceId = plantOlderSavedPage(app, libraryPath, projectId, html);
  });
  // GET /libraries waits for the restarted service to finish reopening the last library.
  const libraries = await app.api<{ current?: { name: string } }>("GET", "/libraries");
  expect(libraries.status).toBe(200);
  expect(libraries.body.current?.name).toBe("Older saved pages library");
  await gotoWhenQuiet(page, `${APP_ORIGIN}/?project=${encodeURIComponent(projectId)}`);
  const readRecord = async () => {
    const answer = await app.api<SourceFile>("GET", `/projects/${projectId}/sources/${sourceId}`);
    expect(answer.status).toBe(200);
    return answer.body;
  };
  const before = await readRecord();
  expect(before.assets.map((asset) => asset.kind)).toEqual(["html-snapshot"]);
  expect(before.fieldEvidence).toEqual([]);
  expect(before.source.title.variants[0]?.value).toBe(EDITED_TITLE);
  expect(before.source.creators).toEqual([EDITED_CREATOR]);
  expect(before.source.container).toBeUndefined();
  expect(before.source.issued).toBeUndefined();

  const search = page.getByRole("searchbox", { name: "Search sources" });
  const table = page.getByRole("table", { name: "Sources" });
  const result = table.getByRole("button", { name: EDITED_TITLE, exact: true });
  const missing = page.getByText(PAGE_TEXT_TEXT.missing(1), { exact: true });
  const button = page.getByRole("button", { name: PAGE_TEXT_TEXT.button, exact: true });
  await test.step("the older page is in the Library but its body word is absent from search", async () => {
    await expect(missing).toBeVisible();
    await expect(page.getByText(PAGE_TEXT_TEXT.description, { exact: true })).toBeVisible();
    await expect(button).toBeVisible();
    await expect(result).toHaveCount(1);
    await search.fill(OLDER_WORD);
    await expect(page.getByText("0 sources", { exact: true })).toBeVisible();
    await expect(result).toHaveCount(0);
  });

  await test.step("one press makes the word searchable and leaves one source", async () => {
    await button.click();
    await expect(page.getByText(PAGE_TEXT_TEXT.finished(1), { exact: true })).toBeVisible();
    await expect(missing).toBeHidden();
    await expect(button).toBeHidden();
    await expect(search).toHaveValue(OLDER_WORD);
    await expect(result).toHaveCount(1);
    await expect(page.getByText("1 source", { exact: true })).toBeVisible();
  });

  await test.step("the stored original, researcher edits and all four declaration values are present", async () => {
    const list = await app.api<{ total: number }>("GET", `/projects/${projectId}/sources`);
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(1);
    const after = await readRecord();
    expect(after.source).toMatchObject({
      id: before.source.id,
      title: before.source.title,
      creators: before.source.creators,
      provenance: before.source.provenance,
    });
    expect(after.source.container).toBeUndefined();
    expect(after.source.issued).toBeUndefined();
    expect(after.assets.filter((asset) => asset.kind === "html-snapshot")).toEqual(before.assets);
    expect(after.assets.filter((asset) => asset.kind === "page-text")).toEqual([
      expect.objectContaining({
        role: "derived",
        derivation: expect.objectContaining({ parents: [before.assets[0]?.id], triggeredBy: "researcher" }),
      }),
    ]);
    expect(after.fieldEvidence).toHaveLength(4);
    const declarations = [
      ["/title", TITLE, TITLE],
      ["/creators", AUTHOR, [{ family: "Vale", given: "Mira", role: "author" }]],
      ["/issued", DECLARED_DATE, DECLARED_DATE],
      ["/container", SITE, SITE],
    ] as const;
    for (const [field, quote, value] of declarations) {
      expect(after.fieldEvidence).toContainEqual(expect.objectContaining({
        field, quote, value, source: { kind: "page-dom", provider: "page-declared" },
      }));
    }

    await result.click();
    const details = page.getByRole("region", { name: "Source details" });
    await expect(details.getByRole("heading", { name: EDITED_TITLE, exact: true })).toBeVisible();
    await expect(details.getByText("Reed, Avery", { exact: true })).toBeVisible();
    for (const [field, quote] of [["Title", TITLE], ["Container (journal or site name)", SITE]] as const) {
      await details.getByRole("button", { name: `${field}:` }).click();
      const check = page.getByRole("dialog", { name: `${field}: evidence`, exact: true });
      const evidence = check.getByRole("list", { name: `Evidence for ${field}` }).getByRole("listitem");
      await expect(evidence.getByText(PAGE_DECLARED_EVIDENCE_NAME, { exact: true })).toBeVisible();
      await expect(evidence).toContainText(quote);
      await check.getByRole("button", { name: "Close", exact: true }).click();
    }
  });
});
