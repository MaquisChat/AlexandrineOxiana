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
import { APP_ORIGIN, distFileFor, expect, running, SpawnedServices, startService, test } from "./fixtures.js";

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

// FR-904: a failed pasted-page test is given the trace of its captures. A test that really failed would turn the run red,
// so this one only says that it will: its last step sets the expected status to "failed", and `app` is then taken down
// after a test that did not end as expected. The fixture below is automatic and does not use `app`, so the test tool takes
// it down after `app`. It first sets the expected status back, so that the report holds the test's true outcome, and then
// looks at what `app` attached. (This one test therefore passes with a service-log and a page-trace in the report.)
test.describe("the pasted-page trace of a failed test (FR-904)", () => {
  const failing = test.extend<{ lookedAtLast: void }>({
    lookedAtLast: [
      async ({}, use, testInfo) => {
        await use();
        testInfo.expectedStatus = "passed";
        // A step of the test itself failed, or a fixture could not be taken down: that failure stands alone.
        if (testInfo.status !== "passed") return;
        expect(testInfo.attachments.map((a) => a.name)).toEqual(["service-log", "page-trace"]);
        expect(testInfo.attachments[1]!.body?.toString("utf8")).toMatch(/^\[page-trace\] at=\d+ trace-on$/);
      },
      { auto: true },
    ],
    // The service of a pasted-page test says at its start that it traces. Nothing is captured, so no page has to be served.
    pastedPagePort: async ({}, use) => use(42231),
  });

  failing("a pasted-page test that did not end as expected is given the trace, after the service log", async ({ app }, testInfo) => {
    expect((await app.api("GET", "/libraries")).status).toBe(200);
    testInfo.expectedStatus = "failed";
  });
});

// FR-904, the other half of "like the service log": a pasted-page test that passed is given nothing, though its service
// traced. As above, the automatic fixture does not use `app`, so it looks after `app` has been taken down.
test.describe("the pasted-page trace of a test that passed (FR-904)", () => {
  const passing = test.extend<{ lookedAtLast: void }>({
    lookedAtLast: [
      async ({}, use, testInfo) => {
        await use();
        // A step of the test itself failed, or a fixture could not be taken down: then the attachments are due.
        if (testInfo.status !== "passed") return;
        expect(testInfo.attachments.map((a) => a.name)).toEqual([]);
      },
      { auto: true },
    ],
    pastedPagePort: async ({}, use) => use(42231),
  });

  passing("a pasted-page test that passed is given neither the service log nor the trace", async ({ app }) => {
    expect((await app.api("GET", "/libraries")).status).toBe(200);
    // The trace was on, so there was something to give.
    expect(app.log()).toMatch(/^\[stderr\] \[page-trace\] at=\d+ trace-on$/m);
  });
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
