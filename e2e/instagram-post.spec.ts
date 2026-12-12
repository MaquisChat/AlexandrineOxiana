import { readFile } from "node:fs/promises";
import type { SourceFile } from "../packages/core/src/model/source.js";
import { EXTENSION_ORIGIN, expect, libraryWithProject, pairExtension, test } from "./fixtures.js";

const RULES = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: true
encryption:
  atRest: required
processing:
  metadata_lookup: []
captureMethods: [browser_capture]
consent:
  requireLegalBasis: true
  defaultLegalBasis:
    social-media: Public task for synthetic post research
`;
const PROJECT = "Synthetic post research";
const URL_POST = "https://www.instagram.com/p/C0FAKEPOST1/";
const TITLE = "instagram post C0FAKEPOST1";
const FIXTURE = new URL("../tests/fixtures/pages/instagram-post.html", import.meta.url);

test("a saved Instagram caption is searchable in an unlocked encrypted project", async ({ page, app, browserName }) => {
  test.skip(browserName !== "chromium", "This rehearsal uses the Chromium extension origin");
  const { projectId } = await libraryWithProject(app, page, {
    library: "Saved Instagram post library",
    project: PROJECT,
    governanceYaml: RULES,
    passphrase: "Synthetic project passphrase",
  });
  const token = await pairExtension(app);
  // Keep the caption term exclusive to the article body and leave extension-extracted fields empty.
  const html = (await readFile(FIXTURE, "utf8")).replace(/<title>[^<]*<\/title>/, "<title>Synthetic Instagram post</title>");
  const sourcesPath = `/projects/${projectId}/sources`;

  const sourceId = await test.step("save the synthetic post through the paired extension route", async () => {
    const response = await fetch(`${app.baseUrl}/capture/browser`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        origin: EXTENSION_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ projectId, url: URL_POST, html, alsoDownload: false }),
    });
    const body = await response.text();
    expect(response.status, body).toBe(200);
    const saved = JSON.parse(body) as { sourceId: string; status: string };
    expect(saved.status).toBe("created");
    return saved.sourceId;
  });

  const search = page.getByRole("searchbox", { name: "Search sources" });
  const post = page.getByRole("table", { name: "Sources" }).getByRole("button", { name: TITLE, exact: true });
  await test.step("the caption is saved as encrypted page text and finds the post in the Library", async () => {
    // Derivation runs after the capture answers. Wait before starting the Library's search.
    await expect.poll(async () => {
      const result = await app.api<SourceFile>("GET", `${sourcesPath}/${sourceId}`);
      return result.body.assets?.find((asset) => asset.kind === "page-text");
    }).toMatchObject({ encrypted: true });
    await page.reload();
    await expect(post).toBeVisible();
    await search.fill("Lovely");
    await expect(page.getByText("0 sources", { exact: true })).toBeVisible();
    await search.fill("estuary");
    await expect(post).toBeVisible();
  });

  await test.step("the reply author's handle does not find the post", async () => {
    await search.fill("another.visitor.example");
    await expect(page.getByText("0 sources", { exact: true })).toBeVisible();
    await search.fill("estuary");
    await expect(post).toBeVisible();
  });

  await test.step("locking the project removes the caption hit", async () => {
    await page.getByRole("button", { name: "Lock project" }).click();
    await expect(page.getByRole("region", { name: `${PROJECT} is locked` })).toBeVisible();
    await expect(post).toHaveCount(0);
    const result = await app.api("GET", `${sourcesPath}?text=estuary`);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ total: 0, items: [] });
  });
});
