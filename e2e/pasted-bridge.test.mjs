// node --test e2e/pasted-bridge.test.mjs
// No browser, service or network. Each test runs in this test file's own process.
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const origin = "http://127.0.0.1:42231";
const env = { NODE_ENV: "test", AO_TEST_PAGE_PORT: "42231", AO_TEST_PAGE_LOOPBACK: "1" };
Object.assign(process.env, env);
// Match scripts/dev.mjs: Node preloads the bridge before tsx registers.
const bridge = await import("./pasted-bridge.mjs");
const { register } = await import("tsx/esm/api");
register();

test("preload refuses to start outside the explicit test fixture", async () => {
  for (const change of [
    { NODE_ENV: "production" }, { NODE_ENV: undefined }, { AO_TEST_PAGE_LOOPBACK: undefined },
    ...[undefined, "", "443", "42231.0", "42231\n", "1e4", "0", "-1", "65536"].map(AO_TEST_PAGE_PORT => ({ AO_TEST_PAGE_PORT })),
  ]) {
    const probe = spawnSync(process.execPath, ["--import", "./e2e/pasted-bridge.mjs", "--eval", ""], {
      env: { ...env, ...change }, encoding: "utf8",
    });
    assert.equal(probe.status, 1);
    assert.match(probe.stderr, /Invalid pasted page fixture/);
  }
});

test("the two imports link without registerHooks on earlier Node 22 releases", () => {
  for (const tsxFirst of [false, true]) {
    const probe = spawnSync(process.execPath, ["--input-type=module", "--eval", `
      import assert from "node:assert/strict";
      import Module, { syncBuiltinESMExports } from "node:module";
      Module.registerHooks = undefined;
      syncBuiltinESMExports();

      const registerTsx = async () => { (await import("tsx/esm/api")).register(); };
      if (${tsxFirst}) await registerTsx();
      const bridge = await import("./e2e/pasted-bridge.mjs");
      if (!${tsxFirst}) await registerTsx();
      await import("./packages/library/src/capture/page-fetch/fetch.ts");
      assert.throws(() => bridge.checkFixture("${origin}/article"), /not linked/);
      await import("./apps/library-service/src/routes/page-capture.ts");
      bridge.checkFixture("${origin}/article");
    `], { env, encoding: "utf8" });
    assert.equal(probe.status, 0, probe.stderr);
  }
});

test("the bridge is restricted to the page route and the driver's own proxy import", async () => {
  assert.throws(() => bridge.checkFixture(origin + "/article"), /not linked/);
  await import("../apps/library-service/src/routes/page-capture.ts");
  const fixture = await import("./pasted-bridge-library.mjs");
  const library = await import("../packages/library/src/index.ts");
  assert.notEqual(fixture.fetchPage, library.fetchPage);
  assert.notEqual(fixture.checkBrowserBeforeStart, library.checkBrowserBeforeStart);
  assert.equal(fixture.capturePastedPage, library.capturePastedPage);
  assert.equal(fixture.preflightPastedPage, library.preflightPastedPage);
  assert.equal(fixture.PageFetchEnded, library.PageFetchEnded);
  bridge.checkFixture(origin + "/article");
});

test("only the exact article origin is accepted before starting the real driver", async () => {
  await import("../apps/library-service/src/routes/page-capture.ts");
  const fixture = await import("./pasted-bridge-library.mjs");
  for (const url of [
    "https://127.0.0.1:42231/", "http://127.0.0.1:42232/", "http://127.0.0.1/", "http://127.1:42231/",
    "http://localhost:42231/", "http://127.0.0.2:42231/", "http://fixture.invalid:42231/",
    origin + "@fixture.invalid/", "http://name@127.0.0.1:42231/", "invalid",
  ]) {
    await assert.rejects(fixture.fetchPage(url, {}), /Invalid pasted page address/);
  }
});

test("subrequests cannot resolve a host or dial another IP or port, including normal web ports", async () => {
  const { proxyOptions } = bridge;
  const calls = [];
  const options = proxyOptions({ maxRequests: 2000, maxBytes: 123, allowLoopback: true }, (...args) => calls.push(args));
  assert.equal(options.allowLoopback, false);
  assert.deepEqual(options.testOnlyPublicLoopbackPorts, [42231]);
  assert.equal(options.maxRequests, 2000);
  assert.equal(options.maxBytes, 123);
  assert.deepEqual(await options.resolve("fixture.invalid"), []);
  for (const [ip, port] of [["127.0.0.1", 80], ["127.0.0.1", 42232], ["127.0.0.2", 42231], ["::1", 42231], ["192.0.2.1", 443]]) {
    assert.throws(() => options.testOnlyConnect(ip, port), /Outside pasted page fixture/);
  }
  options.testOnlyConnect("127.0.0.1", 42231);
  assert.deepEqual(calls, [[42231, "127.0.0.1"]]);
});

test("ordinary app fixtures keep their launch, even with the page variables in the environment", async () => {
  const { pastedService } = await import("./fixtures.ts");
  assert.deepEqual(pastedService(undefined), {});
  for (const bad of ["42231", NaN, 0, 80, 1.2, 65536]) {
    assert.throws(() => pastedService(bad), /Invalid pasted page port/);
  }
  const active = pastedService(42231);
  assert.deepEqual(active.command, [process.execPath, "--max-old-space-size=512", "--import", new URL("./pasted-bridge.mjs", import.meta.url).href, "scripts/dev.mjs"]);
  assert.equal(active.env.AO_TEST_PAGE_LOOPBACK, "1");
  assert.equal(active.env.AO_TEST_PAGE_PORT, "42231");
  assert.equal(active.env.AO_TEST_PAGE_NO_SANDBOX, process.platform === "linux" ? "1" : undefined);
  assert.equal(active.env.AO_PAGE_BROWSER_BIN, undefined);
});

test("the service uses the runner's browser cache after changing directories", async (t) => {
  const { pastedService } = await import("./fixtures.ts");
  const original = process.env;
  t.after(() => { process.env = original; });
  const base = resolve("runner");
  for (const [cwd, path, expected] of [
    [base, "cache", resolve(base, "cache")],
    [undefined, "cache", resolve("cache")],
    [base, "0", "0"],
    [base, resolve("cache"), resolve("cache")],
    [base, undefined, undefined],
  ]) {
    process.env = { ...original, INIT_CWD: cwd, PLAYWRIGHT_BROWSERS_PATH: path };
    assert.equal(pastedService(42231).env.PLAYWRIGHT_BROWSERS_PATH, expected);
    assert.deepEqual(pastedService(undefined), {});
  }
});
