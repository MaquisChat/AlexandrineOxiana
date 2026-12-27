import { APP_ORIGIN, expect, libraryWithProject, test, type AppHarness, type Page } from "./fixtures.js";

// FR-929: hold only the header's count, after the service has answered. The empty
// project's real reply is used for the press. For wrapping, vary only its total.
async function openWithCountHeld(page: Page, app: AppHarness, total?: number) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  await page.route(
    (url) => url.origin === app.baseUrl && url.pathname.endsWith("/review") && url.searchParams.get("limit") === "0",
    async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      held = true;
      await released;
      if (total === undefined) return route.fulfill({ response });
      await route.fulfill({ response, json: { ...(await response.json()), total } });
    },
  );
  const library = "Channel library";
  const { projectId } = await libraryWithProject(app, page, { library, project: "Market study" });
  const header = page.locator("header").filter({ has: page.getByRole("heading", { level: 1, name: library }) });
  const governance = header.getByRole("link", { name: "Governance and records" });
  await expect.poll(() => held).toBe(true);
  await expect(governance).toBeVisible();
  await expect(header.getByRole("link", { name: /Review queue/ })).toHaveCount(0);
  await page.evaluate(async () => { await document.fonts.ready; });
  return { header, governance, release, projectId };
}

test("a count arriving during a press on Governance and records leaves the link under the pointer", async ({ page, app }) => {
  const { header, governance, release, projectId } = await openWithCountHeld(page, app);
  const before = (await governance.boundingBox())!;
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  release();
  await expect(header.getByRole("link", { name: "Review queue", exact: true })).toBeVisible();
  const after = await governance.boundingBox();
  await page.mouse.up();
  await expect(page.getByRole("region", { name: "Capture methods" })).toBeVisible();
  await expect(page).toHaveURL(`${APP_ORIGIN}/governance?project=${encodeURIComponent(projectId)}`);
  expect(after).toEqual(before);
});

test("a long review count keeps the wrapped header in place and preserves keyboard focus and order", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { header, governance, release } = await openWithCountHeld(page, app, 4_294_967_295);
  const find = header.getByRole("link", { name: "Find and acquire" });
  await find.focus();
  await page.keyboard.press("Tab");
  await expect(governance).toBeFocused();
  const before = await governance.boundingBox();
  release();
  const queue = header.getByRole("link", { name: "Review queue (4294967295 waiting)", exact: true });
  await expect(queue).toBeVisible();
  await expect(queue).toBeInViewport({ ratio: 1 });
  await expect(governance).toBeFocused();
  expect(await governance.boundingBox()).toEqual(before);
  await find.focus();
  await page.keyboard.press("Tab");
  await expect(queue).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(governance).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Capture methods" })).toBeVisible();
});

// FR-852 (6): the empty first-use area took all the height left over, as a band under the header.
for (const width of [1280, 390]) {
  test(`an open library with no notice has no empty band under its header, ${width} wide`, async ({ page, app }) => {
    await page.setViewportSize({ width, height: 900 });
    await libraryWithProject(app, page, { library: "Band library", project: "Band study" });
    await expect(page.getByRole("searchbox", { name: "Search sources" })).toBeVisible();
    const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
    const header = await box(".ao-library__header");
    const side = await box(".ao-library__side");
    const main = await box(".ao-library__main");
    // Whatever else stands between them (none, usually) is only as tall as its content.
    await expect(page.locator(".ao-library__banners, .ao-library__zotero, .ao-first-use-banner")).toHaveCount(0);
    const bottom = (b: { y: number; height: number }) => b.y + b.height;
    expect(Math.abs(side.y - bottom(header))).toBeLessThanOrEqual(1);
    expect(Math.abs(main.y - (width > 768 ? bottom(header) : bottom(side)))).toBeLessThanOrEqual(1);
    await expect(page.locator(".ao-first-use-live")).toHaveCount(1);
  });
}
