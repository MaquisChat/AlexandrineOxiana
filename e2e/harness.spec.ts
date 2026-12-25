/**
 * The harness itself (R130): the built UI is served under the desktop shell's origin with app paths
 * falling back to index.html, the connection is handed over the shell's way and not left on window,
 * and the page cannot reach anything but its own origin and the service.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_ORIGIN, attachPageAtFailure, distFileFor, expect, pageAtFailure, running, SpawnedServices, startService, test, type Page } from "./fixtures.js";

test.describe("service start-up that fails", () => {
  let root: string;
  test.beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ao-e2e-start-"));
  });
  test.afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("no ready line in time: the child and what it started are killed before the error", async () => {
    // Stands in for a service stuck in start-up that has already started a helper process.
    const stuck = "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log('PIDS ' + process.pid + ' ' + c.pid); setInterval(() => {}, 1000);";
    const err = await startService(root, { command: [process.execPath, "-e", stuck], readyTimeoutMs: 1500 }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/did not print AO_SERVICE_READY within 1500 ms/);
    const m = /PIDS (\d+) (\d+)/.exec((err as Error).message);
    expect(m, "the stuck process reported its pids").not.toBeNull();
    await expect.poll(() => [Number(m![1]), Number(m![2])].filter(running), { timeout: 10_000 }).toEqual([]);
  });

  test("a service still starting when the test ends is killed with what it started, and none can start after", async () => {
    // A service stuck in start-up (as one still starting when a test times out) with a helper process;
    // it writes its pids where the test can read them.
    const pids = join(root, "pids");
    const stuck = `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); require('node:fs').writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + c.pid); setInterval(() => {}, 1000);`;
    const spawned = new SpawnedServices();
    const starting = startService(root, { command: [process.execPath, "-e", stuck], readyTimeoutMs: 60_000, onSpawn: (c) => spawned.track(c) }).catch((e: Error) => e);
    await expect.poll(() => existsSync(pids) && readFileSync(pids, "utf8").includes(" "), { timeout: 10_000 }).toBe(true);
    const [service, helper] = readFileSync(pids, "utf8").split(" ").map(Number) as [number, number];
    // Teardown: the starting service is reported and killed with its helper.
    const killed = await spawned.close();
    expect(killed).toEqual([expect.stringMatching(new RegExp(`pid ${service}\\b.*still running at teardown`))]);
    await expect.poll(() => [service, helper].filter(running), { timeout: 10_000 }).toEqual([]);
    expect(await starting).toBeInstanceOf(Error);
    // After teardown began, a service that is spawned (e.g. by a restart still running) is killed at once.
    const late = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    spawned.track(late);
    await expect.poll(() => running(late.pid!), { timeout: 10_000 }).toBe(false);
  });

  test("a command that cannot be started is an error, not a crash", async () => {
    const err = await startService(root, { command: [join(root, "no-such-program")], readyTimeoutMs: 5000 }).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/could not be started|exited before it was ready/);
  });
});

test("app paths load the app; a missing asset or a path outside the build is not found", async ({ page }) => {
  await page.goto(`${APP_ORIGIN}/library`);
  await expect(page.getByRole("heading", { level: 1, name: "Choose a library" })).toBeVisible();
  // (The app's CSP allows no fetch to its own origin, so the browser asks by navigating.)
  expect((await page.goto(`${APP_ORIGIN}/assets/not-built.js`))?.status()).toBe(404);
  expect(distFileFor("/../../../package.json").status).toBe(404);
  expect(distFileFor("/%2e%2e/%2e%2e/package.json").status).toBe(404);
  expect(distFileFor("/import/review")).toMatchObject({ status: 200, file: expect.stringMatching(/index\.html$/) });
});

test("the page takes the connection once: no token is left on window", async ({ page, app }) => {
  await expect(page.getByRole("heading", { level: 1, name: "Choose a library" })).toBeVisible();
  expect(await page.evaluate(() => "__AO_SERVICE__" in window)).toBe(false);
  const html = await page.content();
  expect(html.includes(app.token)).toBe(false);
});

test("the media worker would run the fake capture tools, never the real ones", async ({ app }) => {
  // The fakes answer --version with these (packages/library/tests/fixtures/fake-tools); the real
  // gallery-dl in the worker's venv and any real yt-dlp report other versions.
  const r = await app.api<{ versions: { yt_dlp: string | null; gallery_dl: string | null } }>("GET", "/tools/versions");
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.versions).toMatchObject({ yt_dlp: "2026.10.22", gallery_dl: "1.30.10" });
});

test("a restart relaunches the service on the same settings: a new token, the page handed the new connection, the old one refused", async ({ page, app, blocked }) => {
  const created = await app.api("POST", "/libraries", { path: join(app.librariesDir, "Restart library"), name: "Restart library" });
  expect(created.status).toBe(200);
  const before = { port: app.port, token: app.token };
  let ranWhileStopped = false;
  await app.restart(async () => {
    ranWhileStopped = true;
    // Stopped: nothing answers on the old port.
    await expect(fetch(`http://127.0.0.1:${before.port}/libraries`)).rejects.toThrow();
  });
  expect(ranWhileStopped).toBe(true);
  // (The port is the system's choice and may come back the same; the token never does.)
  expect(app.token).not.toBe(before.token);
  const oldToken = await fetch(`${app.baseUrl}/libraries`, { headers: { authorization: `Bearer ${before.token}` } });
  expect(oldToken.status, "the new service refuses the old token").toBe(401);
  // The settings survived: the library is known and, as on a relaunch of the app, the library that
  // was open is open again (D5: remembered in the settings folder, which the restart keeps).
  const listed = await app.api<{ libraries: Array<{ name: string }>; current?: { name: string } }>("GET", "/libraries");
  expect(listed.body.libraries.map((l) => l.name)).toEqual(["Restart library"]);
  expect(listed.body.current?.name).toBe("Restart library");
  await page.goto(`${APP_ORIGIN}/`);
  await expect(page.getByRole("heading", { level: 1, name: "Restart library" })).toBeVisible();
  expect(await page.evaluate(() => "__AO_SERVICE__" in window)).toBe(false);
  // The page cannot reach the old address any more (when the new service did not get the same port).
  if (app.port !== before.port) {
    const old = await page.evaluate(async (url) => fetch(url).then(() => "reached", () => "refused"), `http://127.0.0.1:${before.port}/libraries`);
    expect(old).toBe("refused");
    expect(blocked).toEqual([`http://127.0.0.1:${before.port}/libraries`]);
    blocked.length = 0;
  }
});

test("a request to anywhere but the app and its service is refused", async ({ page, app, blocked }) => {
  // The app's CSP already refuses other sites; another loopback port is what it would let through.
  // (A low port such as 1 would be refused by WebKit's own list of unsafe ports, before the harness sees it.)
  const elsewhere = `http://127.0.0.1:${app.port < 65535 ? app.port + 1 : app.port - 1}/`;
  const outcome = await page.evaluate(async (url) => {
    try {
      await fetch(url);
      return "reached";
    } catch {
      return "refused";
    }
  }, elsewhere);
  expect(outcome).toBe("refused");
  expect(blocked).toEqual([elsewhere]);
  blocked.length = 0; // seen and expected here; any other test fails on a refused request
});

// FR-981: a failed test's report says what its page showed. (No service is needed: a page of the browser's own.)
test.describe("what the page showed when a test failed (FR-981)", () => {
  /** A page shaped like the Capture screen's two forms: a labelled field and a button that is switched off. */
  const CAPTURE_LIKE = '<h1>Capture</h1><label for="l">Links, one per line</label><textarea id="l"></textarea><button disabled>Capture profile</button>';

  test("the page's state is written down: its address, the focused control with its text cursor, each control's name, value and place, and what is switched off; a page that is gone gives a sentence, never an error", async ({ browser }) => {
    const page = await browser.newPage();
    try {
      await page.setContent(CAPTURE_LIKE);
      await page.getByRole("textbox", { name: "Links, one per line" }).fill("https://example.test/a");
      const state = await pageAtFailure(page);
      const lines = state.split("\n");
      expect(lines).toContain("address: about:blank");
      expect(lines).toContain("scrolled: 0");
      // Whether the page itself has focus is the browser's own answer: either one is a line that can be read.
      expect(state).toMatch(/^the page has focus: (yes|no)$/m);
      // The focused control by tag, id and label; the text cursor stands after the 22 characters entered.
      expect(lines).toContain('focused: textarea#l "Links, one per line", text cursor 22 to 22 of 22');
      // Every control, one per line: parts of the line, not the whole of it (the marks between them are the test tool's).
      const field = lines.find((l) => l.includes('textbox "Links, one per line"')) ?? "";
      expect(field).toMatch(/\[box=[^\]]+\]/);
      expect(field).toContain("https://example.test/a");
      // The test tool marks the focused control "[active]" only while the page itself has focus.
      expect(field.includes("[active]")).toBe(lines.includes("the page has focus: yes"));
      const button = lines.find((l) => l.includes('button "Capture profile"')) ?? "";
      expect(button).toContain("[disabled]");
      expect(button).toMatch(/\[box=[^\]]+\]/);

      await page.close();
      const gone = await pageAtFailure(page);
      expect(gone).toMatch(/could not be read: \S/);
      expect(gone).not.toContain("textbox");
    } finally {
      await page.close();
    }
  });

  test("a page that no longer answers is not waited for: each read is given up after five seconds, and the report says so", async ({ browser, browserName }) => {
    test.skip(browserName !== "chromium", "The page is kept busy by a script that never ends; that such a page can still be closed was seen in Chromium only.");
    test.setTimeout(30_000);
    const page = await browser.newPage();
    try {
      await page.setContent(CAPTURE_LIKE);
      // Busy for good: nothing asked of the page after this is answered. (The call itself ends when the page is closed.)
      void page.evaluate(() => { for (;;); }).catch(() => undefined);
      const began = Date.now();
      const state = await pageAtFailure(page);
      expect(Date.now() - began).toBeLessThan(15_000);
      expect(state).toMatch(/^address: about:blank\nWhere the page is scrolled and what has focus could not be read: no answer in 5000 ms\n\nThe page's controls could not be read: \S/);
    } finally {
      await page.close();
    }
  });

  test("only a test that did not end as expected has its page's state attached, as text named page-at-failure; one that did is not touched; an attachment that cannot be made is not a second failure", async ({ browser }) => {
    const attached: Array<{ name: string; contentType: string | undefined; body: string }> = [];
    type Ended = Parameters<typeof attachPageAtFailure>[1];
    const ended = (status: Ended["status"], expectedStatus: Ended["expectedStatus"]): Ended => ({
      status,
      expectedStatus,
      attach: async (name, options) => void attached.push({ name, contentType: options?.contentType, body: String(options?.body) }),
    });
    // Ended as expected (passed; failed where a defect is expected; skipped): nothing of the page is asked for, so
    // such a test is not slowed, and nothing is attached.
    const asked: string[] = [];
    const untouched = new Proxy({}, { get: (_, key) => void asked.push(String(key)) }) as Page;
    await attachPageAtFailure(untouched, ended("passed", "passed"));
    await attachPageAtFailure(untouched, ended("failed", "failed"));
    await attachPageAtFailure(untouched, ended("skipped", "skipped"));
    expect(asked).toEqual([]);
    expect(attached).toEqual([]);

    const page = await browser.newPage();
    try {
      await page.setContent(CAPTURE_LIKE);
      // Failed or timed out: the page's state, as text (so it travels inside the JSON report, as the service log does).
      await attachPageAtFailure(page, ended("failed", "passed"));
      await attachPageAtFailure(page, ended("timedOut", "passed"));
      expect(attached.map((a) => [a.name, a.contentType])).toEqual([["page-at-failure", "text/plain"], ["page-at-failure", "text/plain"]]);
      for (const a of attached) expect(a.body).toContain('button "Capture profile"');
      // The attachment cannot be made: the test's own failure stands alone.
      const refused: Ended = { ...ended("failed", "passed"), attach: async () => Promise.reject(new Error("no attachment can be made")) };
      await expect(attachPageAtFailure(page, refused)).resolves.toBeUndefined();
      // The page is gone (the test closed it, or the browser stopped): still attached, saying so.
      await page.close();
      await attachPageAtFailure(page, ended("failed", "passed"));
      expect(attached).toHaveLength(3);
      expect(attached[2]!.body).toMatch(/could not be read: \S/);
    } finally {
      await page.close();
    }
  });
});
