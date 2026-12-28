/**
 * FR-1071: on a Mac the page asks its plain requests by XMLHttpRequest with a limit of its own, because the Mac's web
 * view gives up a `fetch` that receives nothing for a minute. Here the page is told it runs on a Mac before it loads
 * (the browser's own platform, as `onAMac` reads it) and meets the real service: the real preflight, the real headers,
 * a refusal, and a read given up by leaving its screen. The streams and the file reads stay on `fetch`.
 *
 * What is NOT shown here: that a long wait is no longer cut (only a Mac's web view cuts it).
 *
 *   pnpm e2e -- --app-only long-waits-xhr.spec.ts --trace off --project chromium
 */
import { APP_ORIGIN, expect, libraryWithProject, test } from "./fixtures.js";

/** A test fixture, not a secret of anyone's. */
const PASSPHRASE = "correct horse battery staple river";
const LIBRARY = "Long waits library";
const PROJECT = "Slow answers";

interface Asked {
  method: string;
  path: string;
  type: string;
}

test("on a Mac the plain requests go by XMLHttpRequest, the event stream by fetch; a change, a refusal and a read given up work as before", async ({ page, app, browserName }) => {
  // For the report: what this browser says of its platform by itself (the scenario does not depend on it).
  const own = await page.evaluate(() => {
    const n = navigator as Navigator & { userAgentData?: { platform?: string } };
    return { platform: n.platform, userAgentData: n.userAgentData?.platform ?? null };
  });
  console.log(`[long-waits-xhr] ${browserName}: navigator.platform = ${JSON.stringify(own.platform)}, userAgentData.platform = ${JSON.stringify(own.userAgentData)}`);

  // From the next load on, the page is on a Mac: no userAgentData, and the platform the Mac's web view reports.
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "userAgentData", { get: () => undefined, configurable: true });
    Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel", configurable: true });
  });

  const service = () => new URL(app.baseUrl).host;
  const asked: Asked[] = [];
  const failed: Array<Asked & { error: string }> = [];
  const refused: Array<Asked & { status: number }> = [];
  const seen = (r: { method(): string; url(): string; resourceType(): string }): Asked | undefined => {
    const u = new URL(r.url());
    // A preflight is the browser's own request, not the page's.
    return u.host === service() && r.method() !== "OPTIONS" ? { method: r.method(), path: u.pathname, type: r.resourceType() } : undefined;
  };
  let recording = false;
  page.on("request", (r) => {
    const a = seen(r);
    if (recording && a) asked.push(a);
  });
  page.on("requestfailed", (r) => {
    const a = seen(r);
    if (recording && a) failed.push({ ...a, error: r.failure()?.errorText ?? "" });
  });
  page.on("response", (res) => {
    const a = seen(res.request());
    if (recording && a && res.status() >= 400) refused.push({ ...a, status: res.status() });
  });
  // The requests of the page loaded before the init script (not on a Mac) are not counted: recording starts with the
  // document that `libraryWithProject` loads.
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) recording = true;
  });

  let projectId = "";
  await test.step("open a library with an encrypted project; the page says it is on a Mac", async () => {
    ({ projectId } = await libraryWithProject(app, page, { library: LIBRARY, project: PROJECT, passphrase: PASSPHRASE }));
    expect(await page.evaluate(() => [navigator.platform, "userAgentData" in navigator ? (navigator as { userAgentData?: unknown }).userAgentData : undefined])).toEqual(["MacIntel", undefined]);
    await expect(page.getByRole("searchbox", { name: "Search sources" })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  await test.step("the lists were read by XMLHttpRequest, with the service's own preflight", async () => {
    const lists = asked.filter((a) => a.method === "GET" && (a.path === "/projects" || a.path === `/projects/${projectId}/sources`));
    expect(lists.map((a) => a.path)).toEqual(expect.arrayContaining(["/projects", `/projects/${projectId}/sources`]));
    for (const a of lists) expect(a, JSON.stringify(a)).toMatchObject({ type: "xhr" });
  });

  await test.step("a refusal is told with its own sentence: a wrong passphrase", async () => {
    await page.getByRole("button", { name: "Lock project" }).click();
    const unlockScreen = page.getByRole("region", { name: `${PROJECT} is locked` });
    await expect(unlockScreen).toBeVisible();
    await unlockScreen.getByLabel("Passphrase or recovery code").fill("not the passphrase");
    await unlockScreen.getByRole("button", { name: "Unlock" }).click();
    await expect(unlockScreen.getByRole("alert")).toHaveText("That passphrase didn't unlock this project. Nothing was changed.", { timeout: 30_000 });
    expect(refused.length, JSON.stringify(refused)).toBeGreaterThan(0);
    const unlock = refused.filter((r) => r.method === "POST" && r.path === `/projects/${projectId}/unlock`);
    expect(unlock, JSON.stringify(refused)).toHaveLength(1);
    expect(unlock[0]).toMatchObject({ type: "xhr" });
    // A change, with a body: the right passphrase unlocks.
    await unlockScreen.getByLabel("Passphrase or recovery code").fill(PASSPHRASE);
    await unlockScreen.getByRole("button", { name: "Unlock" }).click();
    await expect(unlockScreen).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByRole("searchbox", { name: "Search sources" })).toBeVisible();
    expect((await app.api<{ projects: Array<{ unlocked: boolean }> }>("GET", "/projects")).body.projects[0]).toMatchObject({ unlocked: true });
  });

  await test.step("a change: the dark theme is saved by a PUT with a JSON body, and stays after a reload", async () => {
    await page.getByRole("link", { name: "Appearance" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Appearance" })).toBeVisible();
    const saved = page.waitForResponse((r) => r.url() === `${app.baseUrl}/settings/appearance` && r.request().method() === "PUT" && r.ok());
    await page.getByRole("group", { name: "Color theme" }).getByRole("radio", { name: "Dark" }).check();
    const res = await saved;
    expect(res.request().resourceType()).toBe("xhr");
    expect(res.request().postData()).toBe(JSON.stringify({ theme: "dark" }));
    const headers = await res.request().allHeaders();
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["authorization"]).toBe(`Bearer ${app.token}`);
    expect(headers["accept"]).toBe("application/json");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect((await app.api<{ theme: string }>("GET", "/settings/appearance")).body.theme).toBe("dark");
  });

  await test.step("a read still waiting when its screen is left is given up, and nothing is said of it", async () => {
    await page.getByRole("link", { name: "Back to library" }).click();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY })).toBeVisible();
    // The researcher's name is read by the Appearance screen; here its answer is held back until the screen is left.
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    let heldCount = 0;
    await page.route(`${app.baseUrl}/settings/researcher`, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      heldCount++;
      await held;
      await route.continue().catch(() => undefined); // the page gave the request up meanwhile
    });
    const before = failed.length;
    await page.getByRole("link", { name: "Appearance" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Appearance" })).toBeVisible();
    await expect.poll(() => heldCount).toBe(1);
    await page.getByRole("link", { name: "Back to library" }).click();
    await expect(page.getByRole("heading", { level: 1, name: LIBRARY })).toBeVisible();
    // The page itself ended the request: the one plain request that "failed" in this scenario. (A screen's event stream
    // is ended the same way when the screen is left; it is on fetch and not counted.)
    const givenUp = () => failed.slice(before).filter((f) => f.path !== "/events").map((f) => `${f.method} ${f.path} ${f.type}`);
    await expect.poll(givenUp).toEqual(["GET /settings/researcher xhr"]);
    release();
    await page.unroute(`${app.baseUrl}/settings/researcher`);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("searchbox", { name: "Search sources" })).toBeVisible();
  });

  await test.step("every plain request went by XMLHttpRequest, the event stream by fetch, and none failed but the one given up", async () => {
    expect(page.url().startsWith(APP_ORIGIN)).toBe(true);
    const streams = asked.filter((a) => a.path === "/events");
    expect(streams.length).toBeGreaterThan(0);
    for (const s of streams) expect(s, JSON.stringify(s)).toMatchObject({ method: "GET", type: "fetch" });
    // The file reads (pictures, fonts, document ranges) and the line streams stay on fetch; everything else is plain.
    const byFetch = asked.filter((a) => a.type === "fetch" && a.path !== "/events");
    for (const a of byFetch) expect(a.path, JSON.stringify(a)).toMatch(/^\/fonts\/|\/file$|\/files\/|\/thumbnail|\/libraries\/(move|integrity|locate)$/);
    const plain = asked.filter((a) => a.type === "xhr");
    expect(plain.length).toBeGreaterThan(8);
    expect(asked.filter((a) => a.type !== "xhr" && a.type !== "fetch"), JSON.stringify(asked)).toEqual([]);
    for (const m of ["GET", "POST", "PUT"]) expect(plain.some((a) => a.method === m), `a ${m} by XMLHttpRequest`).toBe(true);
    expect(failed.filter((f) => f.path !== "/settings/researcher" && f.path !== "/events"), JSON.stringify(failed)).toEqual([]);
    expect(failed.filter((f) => f.path === "/settings/researcher")).toHaveLength(1);
  });
});
