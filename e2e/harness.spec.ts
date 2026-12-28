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

test.describe("the environment every service starts with", () => {
  let root: string;
  test.beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ao-e2e-env-"));
  });
  test.afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  // Stands in for the service: prints the two values it was started with, then the ready line, and stays.
  const standIn = "console.log('ENV ' + process.env.NODE_ENV + ' ' + process.env.AO_SECRETS + ' ' + process.env.AO_ZOTERO_API_ORIGIN); console.log('AO_SERVICE_READY port=1'); setInterval(() => {}, 1000);";

  /** Starts the stand-in with what a spec passes and returns the line it printed; the stand-in is gone on return. */
  async function envLine(env?: Record<string, string>): Promise<string | undefined> {
    const spawned = new SpawnedServices();
    try {
      const svc = await startService(root, { command: [process.execPath, "-e", standIn], readyTimeoutMs: 20_000, onSpawn: (c) => spawned.track(c), ...(env ? { env } : {}) });
      const pid = svc.child.pid!;
      await spawned.close();
      await expect.poll(() => running(pid), { timeout: 10_000 }).toBe(false);
      return svc.log.find((l) => l.startsWith("ENV "));
    } finally {
      await spawned.close();
    }
  }

  test("keys are kept in memory: no service a test starts reaches this computer's password store (FR-523)", async () => {
    // The runner's own environment decides nothing: its AO_ variables do not reach the service.
    const before = process.env.AO_SECRETS;
    process.env.AO_SECRETS = "keyring";
    try {
      expect(await envLine()).toBe("ENV test memory undefined");
      // What a spec adds for its service (the `serviceEnv` fixture) comes on top and does not drop it.
      expect(await envLine({ AO_ZOTERO_API_ORIGIN: "http://127.0.0.1:9" })).toBe("ENV test memory http://127.0.0.1:9");
    } finally {
      if (before === undefined) delete process.env.AO_SECRETS;
      else process.env.AO_SECRETS = before;
    }
  });
});

// FR-523: the test above starts a stand-in, so it cannot tell whether the real service is given the switch too. This one
// asks the real service, in a way that does not depend on the machine: only the store in memory forgets a key on a restart.
test("the real service keeps a key in memory only: a restart forgets it (FR-523)", async ({ app }) => {
  const path = "/secrets/openalex-api-key";
  // A service that has just started with the store in memory holds no key. Anything else (a key of this machine's own
  // store, or no store at all) ends the test here, before anything is written.
  expect(await app.api("GET", path)).toEqual({ status: 200, body: { stored: false } });
  let forgotten = false;
  try {
    expect(await app.api("PUT", path, { apiKey: "synthetic-key-0000000000000000" })).toEqual({ status: 200, body: { stored: true } });
    expect(await app.api("GET", path)).toEqual({ status: 200, body: { stored: true } });
    await app.restart();
    expect(await app.api("GET", path)).toEqual({ status: 200, body: { stored: false } });
    forgotten = true;
  } finally {
    // Only when the switch did not reach the service: the synthetic key written above is taken out again.
    if (!forgotten) await app.api("DELETE", path).catch(() => undefined);
  }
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

// FR-981: a failed test's report says what its page showed. (The first three need no service: a page of the browser's
// own. The last one goes through the `page` fixture itself.)
test.describe("what the page showed when a test failed (FR-981)", () => {
  /**
   * A page shaped like the Capture screen's two forms: a labelled field and a button that is switched off. It has a
   * doctype, as the app's page has. (Without one, how far down the page is scrolled could also be asked of its body, which
   * says 0 on the app's page.)
   */
  const CAPTURE_LIKE = '<!doctype html><h1>Capture</h1><label for="l">Links, one per line</label><textarea id="l"></textarea><button disabled>Capture profile</button>';

  test("the page's state is written down: its address, how far down it is scrolled, whether it has focus, the focused control with both ends of its text cursor, each control's name, value and place, and what is switched off; a page that is gone or cannot be asked gives a sentence, never an error", async ({ browser }) => {
    const page = await browser.newPage();
    try {
      // (With three more controls, which take no text, and taller than the window, so that it can be scrolled.)
      await page.setContent(`${CAPTURE_LIKE}<button aria-label="Clear the links">x</button><button> Capture\n<b>links</b> </button><a href="#top">Back to library</a><div style="height: 3000px"></div>`);
      const links = page.getByRole("textbox", { name: "Links, one per line" });
      await links.fill("https://example.test/a");
      const state = await pageAtFailure(page);
      const lines = state.split("\n");
      expect(lines).toContain("address: about:blank");
      expect(lines).toContain("scrolled: 0");
      // Whether the page itself has focus is the browser's own answer: either one is a line that can be read.
      expect(state).toMatch(/^the page has focus: (yes|no)$/m);
      expect(state).toMatch(/^the page's selection: (None|(Caret|Range) in \S+)$/m);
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

      // Scrolled down, with a part of the text selected: how far down (not sideways), and both ends of the text cursor.
      await links.evaluate((area: HTMLTextAreaElement) => area.setSelectionRange(3, 9));
      await page.evaluate(() => window.scrollTo(0, 300));
      const moved = (await pageAtFailure(page)).split("\n");
      expect(moved).toContain("scrolled: 300");
      expect(moved).toContain('focused: textarea#l "Links, one per line", text cursor 3 to 9 of 22');

      // The field empty, as it is when entered text has no effect: its text cursor is written down too.
      const focusedLine = async () => (await pageAtFailure(page)).split("\n").find((l) => l.startsWith("focused: "));
      await links.evaluate((area: HTMLTextAreaElement) => void (area.value = ""));
      expect(await focusedLine()).toBe('focused: textarea#l "Links, one per line", text cursor 0 to 0 of 0');
      // The page's text cursor taken away while the field keeps the focus: the field answers as before, the page does not.
      await page.evaluate(() => window.getSelection()!.removeAllRanges());
      expect(await focusedLine()).toBe('focused: textarea#l "Links, one per line", text cursor 0 to 0 of 0');
      expect((await pageAtFailure(page)).split("\n")).toContain("the page's selection: None");

      // A control that takes no text: the name in its aria-label, else a button's or a link's own words, and nothing about
      // a text cursor. When no control has focus, the page's body, without the words of the whole page.
      await page.getByRole("button", { name: "Clear the links" }).focus();
      expect(await focusedLine()).toBe('focused: button "Clear the links"');
      await page.getByRole("button", { name: "Capture links" }).focus();
      expect(await focusedLine()).toBe('focused: button "Capture links"');
      await page.getByRole("link", { name: "Back to library" }).focus();
      expect(await focusedLine()).toBe('focused: a "Back to library"');
      await page.getByRole("link", { name: "Back to library" }).blur();
      expect(await focusedLine()).toBe("focused: body");

      // A page without focus is written down as one. (The test tool has both engines act as if a page always had it, so
      // this page is made to say "no".)
      await page.evaluate(() => void (document.hasFocus = () => false));
      expect((await pageAtFailure(page)).split("\n")).toContain("the page has focus: no");

      // The page is gone: each part says for itself why it could not be read, in the order of a page that could.
      await page.close();
      const gone = await pageAtFailure(page);
      expect(gone).toMatch(/^address: about:blank\nWhere the page is scrolled and what has focus could not be read: .*has been closed[^]*\n\nThe page's controls could not be read: .*has been closed/);
      expect(gone).not.toContain("textbox");

      // A page that cannot even be asked (the call itself throws): one sentence with the reason.
      const unusable = { evaluate: () => { throw new Error("this page cannot be asked"); } } as unknown as Page;
      expect(await pageAtFailure(unusable)).toBe("The page's state could not be read: this page cannot be asked");
    } finally {
      await page.close();
    }
  });

  test("a page that no longer answers is not waited for: both reads are given up after the same five seconds, and the report says so", async ({ browser, browserName }) => {
    test.skip(browserName !== "chromium", "The page is kept busy by a script that never ends; that such a page can still be closed was seen in Chromium only.");
    test.setTimeout(30_000);
    const page = await browser.newPage();
    try {
      await page.setContent(CAPTURE_LIKE);
      // Busy for good: nothing asked of the page after this is answered. (The call itself ends when the page is closed.)
      void page.evaluate(() => { for (;;); }).catch(() => undefined);
      const began = Date.now();
      const state = await pageAtFailure(page);
      // (One after the other, the two would take ten seconds.)
      expect(Date.now() - began).toBeLessThan(9_000);
      expect(state).toMatch(/^address: about:blank\nWhere the page is scrolled and what has focus could not be read: no answer in 5000 ms\n\nThe page's controls could not be read: .*5000 ?ms/);
    } finally {
      await page.close();
    }
  });

  test("only a test that did not end as expected has its page's state attached, the whole of it, as text named page-at-failure; one that did is not touched; an attachment that cannot be made is not a second failure", async ({ browser }) => {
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
      // A long page: its state is nearly 70,000 characters. (The Capture screen's has been 10,000 to 11,500, the
      // Governance screen's 22,000.) The last field's value is longer than any line of theirs.
      const ROWS = 1_000;
      const LAST = "the last value ".repeat(30).trim();
      await page.setContent(`${CAPTURE_LIKE}${"<button>Remove from this list</button>".repeat(ROWS)}<input aria-label="The last field" value="${LAST}">`);
      // Failed or timed out: the page's state, as text (so it travels inside the JSON report, as the service log does).
      await attachPageAtFailure(page, ended("failed", "passed"));
      await attachPageAtFailure(page, ended("timedOut", "passed"));
      expect(attached.map((a) => [a.name, a.contentType])).toEqual([["page-at-failure", "text/plain"], ["page-at-failure", "text/plain"]]);
      for (const a of attached) {
        expect(a.body).toContain('button "Capture profile"');
        expect(a.body.split('button "Remove from this list"').length - 1).toBe(ROWS);
        expect(a.body).toMatch(new RegExp(`textbox "The last field".*: ${LAST}$`));
      }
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

  // The call in the `page` fixture itself. A test that really failed would turn the run red, so this one only says that
  // it will: its last step sets the expected status to "failed", and `page` and `app` are then taken down after a test
  // that did not end as expected. The fixture below is automatic. The test tool sets such fixtures up before the ones a
  // test names and takes fixtures down in the opposite order, so this one comes after `page` and `app`. It first sets
  // the expected status back, so that the report holds the test's true outcome, and then looks at what the two
  // attached. (This one test therefore passes with a page-at-failure and a service-log in the report.)
  const LIBRARY_NAME = "Synthetic";
  const wired = test.extend<{ lookedAtLast: void }>({
    lookedAtLast: [
      async ({}, use, testInfo) => {
        await use();
        testInfo.expectedStatus = "passed";
        // A step of the test itself failed, or a fixture could not be taken down: that failure stands alone.
        if (testInfo.status !== "passed") return;
        // The page's state comes first: it was read and attached before `app` stopped the service and attached its log.
        expect(testInfo.attachments.map((a) => a.name).filter((name) => name === "page-at-failure" || name === "service-log")).toEqual(["page-at-failure", "service-log"]);
        const state = testInfo.attachments.find((a) => a.name === "page-at-failure")?.body?.toString("utf8") ?? "";
        // The app's page as the test left it, with both of its parts read: first where it stands and what has focus,
        // line by line, then its controls, the field with its value and the screen's last one among them.
        const end = LIBRARY_NAME.length;
        expect(state.split("\n").slice(0, 6)).toEqual([
          `address: ${APP_ORIGIN}/`,
          "scrolled: 0",
          expect.stringMatching(/^the page has focus: (yes|no)$/),
          expect.stringMatching(new RegExp(`^focused: input#\\S+ "New library name", text cursor ${end} to ${end} of ${end}$`)),
          expect.stringMatching(/^the page's selection: (None|(Caret|Range) in \S+)$/),
          "",
        ]);
        expect(state).toContain('heading "Choose a library"');
        expect(state).toMatch(new RegExp(`textbox "New library name".*: ${LIBRARY_NAME}$`, "m"));
        expect(state).toContain('link "About and third-party notices"');
        expect(state).not.toContain("could not be read");
      },
      { auto: true },
    ],
  });

  wired("the page fixture attaches its page's state after a test that did not end as expected, before the service is stopped, also when the page is slow to answer", async ({ page }, testInfo) => {
    await expect(page.getByRole("heading", { level: 1, name: "Choose a library" })).toBeVisible();
    const name = page.getByRole("textbox", { name: "New library name" });
    await name.fill(LIBRARY_NAME);
    await expect(name).toHaveValue(LIBRARY_NAME);
    // Slow to answer for a while: a read that the fixture did not wait for would be answered after the service stopped.
    void page.evaluate(() => { const began = Date.now(); while (Date.now() - began < 1_500); }).catch(() => undefined);
    testInfo.expectedStatus = "failed";
  });
});
